-- ==============================================================================
-- Migration: 20261127020000_phase_1_1_2_3_13_admin_xp_accounting_and_acl_hardening.sql
-- Phase: 1.1.2.3.13 — Administrative XP Accounting Integrity & Final ACL Hardening
--
-- Narrowly scoped remediations:
-- 1. Fix admin_adjust_student_xp() accounting & role validation:
--    - Preserves shared XP reconciliation advisory barrier pg_advisory_xact_lock_shared(1001, 1)
--      before acquiring profiles FOR UPDATE.
--    - Verifies target profile exists and has role = 'student'.
--    - Computes zero-floored effective adjustment (v_applied_delta = v_new_points - v_current_points)
--      and writes v_applied_delta (never unbounded p_delta) to BOTH xp_award_ledger and profiles.points.
--    - Records both requested p_delta and applied v_applied_delta in admin_audit_logs.details.
-- 2. Harden SECURITY DEFINER execute ACLs:
--    - Revokes unintended PUBLIC / anon EXECUTE privileges on admin_update_user_status(),
--      admin_adjust_student_xp(), admin_terminate_session(), admin_update_user_role(),
--      and create_classroom_session(), granting EXECUTE strictly to authenticated.
--    - Preserves internal IF NOT public.is_admin() enforcement and all existing concurrency locks.
-- ==============================================================================

-- 1. Fix administrative XP adjustment accounting with zero-floor ledger parity
CREATE OR REPLACE FUNCTION public.admin_adjust_student_xp(
  p_student_id UUID,
  p_delta INT,
  p_reason TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_target RECORD;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_current_points INTEGER;
  v_new_points INTEGER;
  v_applied_delta INTEGER;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_delta IS NULL OR p_delta < -500 OR p_delta > 200 THEN
    RAISE EXCEPTION 'XP adjustment delta out of allowed bounds (-500 to 200).';
  END IF;

  -- Preserve shared XP reconciliation barrier prior to locking profiles/ledger
  PERFORM pg_advisory_xact_lock_shared(1001, 1);

  SELECT id, display_name, points, role INTO v_target
  FROM public.profiles
  WHERE id = p_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found.';
  END IF;

  IF v_target.role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only student accounts can receive XP adjustments (target role: %).', v_target.role;
  END IF;

  v_current_points := GREATEST(0, COALESCE(v_target.points, 0));
  v_new_points := GREATEST(0, v_current_points + p_delta);
  v_applied_delta := v_new_points - v_current_points;

  INSERT INTO public.xp_award_ledger (
    student_id, completion_id, module_id, activity_id, xp_awarded, source
  ) VALUES (
    p_student_id, 'adj_' || gen_random_uuid()::text, 'admin', 'manual-adjustment', v_applied_delta, 'admin_adjustment'
  );

  UPDATE public.profiles
  SET points = v_new_points,
      updated_at = v_now
  WHERE id = p_student_id;

  PERFORM public.log_admin_audit_event(
    'STUDENT_XP_ADJUSTED',
    format('Student: %s (%s)', v_target.display_name, p_student_id),
    format(
      'Requested XP delta: %s; Applied XP delta: %s (balance: %s -> %s). Reason: %s',
      p_delta,
      v_applied_delta,
      v_current_points,
      v_new_points,
      COALESCE(p_reason, 'No reason provided.')
    ),
    'success'
  );

  RETURN true;
END;
$$;

-- Reconcile any pre-existing historical ledger discrepancy before closing migration
DO $$
BEGIN
  PERFORM public.run_xp_reconciliation('p112313');
END $$;

-- 2. Harden SECURITY DEFINER execute privileges (revoke PUBLIC & anon)
REVOKE ALL ON FUNCTION public.admin_adjust_student_xp(UUID, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_adjust_student_xp(UUID, INT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_update_user_status(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_user_status(UUID, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_terminate_session(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_terminate_session(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_update_user_role(UUID, public.user_role_type, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_user_role(UUID, public.user_role_type, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.create_classroom_session(TEXT, TEXT, TEXT, public.session_game_mode, public.session_difficulty_tier, INTEGER, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_classroom_session(TEXT, TEXT, TEXT, public.session_game_mode, public.session_difficulty_tier, INTEGER, UUID) TO authenticated;
