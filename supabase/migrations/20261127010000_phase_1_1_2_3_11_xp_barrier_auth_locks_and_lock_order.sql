-- ==============================================================================
-- Migration: 20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql
-- Phase: 1.1.2.3.11 — XP Reconciliation Deadlock Closure, Authorization-State Serialization & Final PostgreSQL Verification
--
-- Core Remediations:
-- 1. XP Reconciliation Barrier & Unified Table/Row Order:
--    - Adds shared advisory XP barrier pg_advisory_xact_lock_shared(1001, 1) across all XP writers
--      (submit_classroom_score, record_learning_activity, admin_adjust_student_xp), 100% compatible
--      between concurrent students/activities while strictly serializing against
--      run_xp_reconciliation()'s exclusive pg_advisory_xact_lock(1001, 1) (acquired before any table lock).
--    - Maintains consistent profiles (FOR UPDATE) -> xp_award_ledger (INSERT) ordering and
--      ledger-first subtransaction writes.
-- 2. Profile Suspension Serialization:
--    - admin_update_user_status() explicitly locks target profile FOR UPDATE before updating
--      status and revoking student_sessions (using clock_timestamp()).
--    - issue_learning_attempt() locks public.profiles FOR SHARE (after classroom/problem locks)
--      and revalidates active status under lock.
-- 3. Student Session Revocation Serialization:
--    - Converts has_active_student_session() from STABLE/now() to VOLATILE/clock_timestamp().
--    - issue_learning_attempt(), submit_classroom_score(), and record_learning_activity() explicitly
--      lock the matching bound public.student_sessions row FOR SHARE and check revoked_at/expires_at
--      against clock_timestamp().
--    - revoke_my_current_student_session(), revoke_all_my_student_sessions(), and revoke_student_session()
--      stamp revoked_at via clock_timestamp().
-- 4. Eliminate Issue/Completion Lock Inversion:
--    - record_learning_activity() and submit_classroom_score() now lock classroom_problems FOR SHARE
--      BEFORE locking student_activity_attempts FOR UPDATE (matching issue_learning_attempt()).
--    - record_learning_activity() acquires the same per-activity solo advisory lock as solo issuance.
-- ==============================================================================

-- 1. Preflight Diagnostics for Duplicate Non-Null Attempt IDs
DO $$
DECLARE
  v_dup_count INTEGER := 0;
  v_dup_records RECORD;
  v_diag TEXT := '';
BEGIN
  SELECT COUNT(*) INTO v_dup_count
  FROM (
    SELECT attempt_id
    FROM public.classroom_score_submissions
    WHERE attempt_id IS NOT NULL
    GROUP BY attempt_id
    HAVING COUNT(*) > 1
  ) dups;

  IF v_dup_count > 0 THEN
    FOR v_dup_records IN
      SELECT attempt_id, COUNT(*) as row_count, array_agg(id) as submission_ids
      FROM public.classroom_score_submissions
      WHERE attempt_id IS NOT NULL
      GROUP BY attempt_id
      HAVING COUNT(*) > 1
    LOOP
      v_diag := v_diag || 'Attempt [' || v_dup_records.attempt_id::text || '] has ' || v_dup_records.row_count || ' rows (Submission IDs: ' || v_dup_records.submission_ids::text || '); ';
    END LOOP;

    RAISE EXCEPTION 'MIGRATION_ABORTED_PREFLIGHT_DUPLICATES: Found % duplicate attempt IDs in classroom_score_submissions: %', v_dup_count, v_diag;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_classroom_score_submissions_attempt
  ON public.classroom_score_submissions (attempt_id)
  WHERE attempt_id IS NOT NULL;

-- 2. Fix has_active_student_session(): VOLATILE + clock_timestamp() (never stale STABLE/now() snapshot)
CREATE OR REPLACE FUNCTION public.has_active_student_session(p_student_id UUID)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_jwt_session_id UUID := public.current_jwt_session_id();
BEGIN
  IF p_student_id IS NULL OR v_jwt_session_id IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.student_sessions s ON s.student_id = p.id
    WHERE p.id = p_student_id
      AND s.auth_session_id IS NOT NULL
      AND s.auth_session_id = v_jwt_session_id
      AND p.role = 'student'
      AND p.status = 'active'
      AND s.revoked_at IS NULL
      AND s.expires_at > v_now
  );
END;
$$;

-- 3. Revocation & Suspension Paths with Explicit Row Locks & clock_timestamp()
CREATE OR REPLACE FUNCTION public.revoke_my_current_student_session()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_jwt_session_id UUID := public.current_jwt_session_id();
BEGIN
  IF auth.uid() IS NULL OR v_jwt_session_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.student_sessions
  SET revoked_at = clock_timestamp()
  WHERE student_id = auth.uid()
    AND auth_session_id IS NOT NULL
    AND auth_session_id = v_jwt_session_id
    AND revoked_at IS NULL;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_my_current_student_session() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_my_current_student_session() TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_all_my_student_sessions()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.student_sessions
  SET revoked_at = clock_timestamp()
  WHERE student_id = auth.uid() AND revoked_at IS NULL;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_all_my_student_sessions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_all_my_student_sessions() TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_student_session(
  p_token TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_token_hash TEXT;
BEGIN
  IF p_token IS NULL OR trim(p_token) = '' THEN
    RETURN false;
  END IF;
  v_token_hash := encode(digest(trim(p_token), 'sha256'), 'hex');
  UPDATE public.student_sessions
  SET revoked_at = clock_timestamp()
  WHERE token_hash = v_token_hash AND revoked_at IS NULL;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_student_session(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_student_session(TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_update_user_status(
  p_user_id UUID,
  p_new_status TEXT,
  p_reason TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_status TEXT;
  v_target_name TEXT;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_new_status NOT IN ('active', 'suspended', 'pending_approval') THEN
    RAISE EXCEPTION 'Invalid account status specified.';
  END IF;

  -- Lock profile row explicitly before updating status and revoking child sessions
  SELECT status, display_name INTO v_old_status, v_target_name
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user profile not found.';
  END IF;

  UPDATE public.profiles
  SET status = p_new_status,
      updated_at = v_now
  WHERE id = p_user_id;

  IF p_new_status != 'active' THEN
    UPDATE public.student_sessions
    SET revoked_at = v_now
    WHERE student_id = p_user_id AND revoked_at IS NULL;
  END IF;

  PERFORM public.log_admin_audit_event(
    CASE WHEN p_new_status = 'suspended' THEN 'USER_SUSPENDED' ELSE 'USER_STATUS_CHANGE' END,
    format('User: %s (%s)', v_target_name, p_user_id),
    format('Status changed from %s to %s. Reason: %s', v_old_status, p_new_status, COALESCE(p_reason, 'No reason provided.')),
    CASE WHEN p_new_status = 'suspended' THEN 'flagged' ELSE 'success' END
  );

  RETURN true;
END;
$$;

-- 4. XP Reconciliation & Admin XP Adjustment with Exclusive/Shared XP Barrier (1001, 1)
CREATE OR REPLACE FUNCTION public.run_xp_reconciliation(
  p_tag TEXT DEFAULT 'p112311'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r RECORD;
  v_points INTEGER;
  v_ledger_sum INTEGER;
  v_diff INTEGER;
  v_chunk INTEGER;
  v_step INTEGER;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_clean_tag TEXT := COALESCE(NULLIF(trim(p_tag), ''), 'p112311');
  v_unsynced_count INTEGER := 0;
  v_unsynced_details TEXT := '';
  v_adjustments_written INTEGER := 0;
BEGIN
  -- Acquire exclusive XP reconciliation barrier FIRST before holding any table locks
  -- Prevents table-lock deadlock with concurrent XP writers holding shared (1001, 1)
  PERFORM pg_advisory_xact_lock(1001, 1);

  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE;

  FOR r IN SELECT id, points, role FROM public.profiles WHERE role = 'student' ORDER BY id LOOP
    v_points := COALESCE(r.points, 0);

    SELECT COALESCE(SUM(xp_awarded), 0)::INTEGER
    INTO v_ledger_sum
    FROM public.xp_award_ledger
    WHERE student_id = r.id;

    v_diff := v_points - v_ledger_sum;
    v_step := 0;

    WHILE v_diff > 0 LOOP
      v_chunk := LEAST(v_diff, 200);
      v_step := v_step + 1;
      INSERT INTO public.xp_award_ledger (
        student_id,
        completion_id,
        module_id,
        activity_id,
        xp_awarded,
        source
      ) VALUES (
        r.id,
        'reconcile-' || v_clean_tag || '-pos-' || r.id || '-' || v_step || '-' || extract(epoch from v_now)::text,
        'system',
        'historical-reconciliation',
        v_chunk,
        'admin_adjustment'
      ) ON CONFLICT DO NOTHING;
      v_adjustments_written := v_adjustments_written + 1;
      v_diff := v_diff - v_chunk;
    END LOOP;

    WHILE v_diff < 0 LOOP
      v_chunk := GREATEST(v_diff, -500);
      v_step := v_step + 1;
      INSERT INTO public.xp_award_ledger (
        student_id,
        completion_id,
        module_id,
        activity_id,
        xp_awarded,
        source
      ) VALUES (
        r.id,
        'reconcile-' || v_clean_tag || '-neg-' || r.id || '-' || v_step || '-' || extract(epoch from v_now)::text,
        'system',
        'historical-reconciliation',
        v_chunk,
        'admin_adjustment'
      ) ON CONFLICT DO NOTHING;
      v_adjustments_written := v_adjustments_written + 1;
      v_diff := v_diff - v_chunk;
    END LOOP;
  END LOOP;

  FOR r IN
    SELECT p.id, COALESCE(p.points, 0) AS safe_points, COALESCE(SUM(l.xp_awarded), 0) AS safe_ledger
    FROM public.profiles p
    LEFT JOIN public.xp_award_ledger l ON l.student_id = p.id
    WHERE p.role = 'student'
    GROUP BY p.id, p.points
  LOOP
    IF r.safe_points != r.safe_ledger THEN
      v_unsynced_count := v_unsynced_count + 1;
      v_unsynced_details := v_unsynced_details || ' [Student ' || r.id || ': profile=' || r.safe_points || ', ledger=' || r.safe_ledger || ']';
    END IF;
  END LOOP;

  IF v_unsynced_count > 0 THEN
    RAISE EXCEPTION 'RECONCILIATION_VERIFICATION_FAILED: % student profile(s) remain unsynchronized:%', v_unsynced_count, v_unsynced_details;
  END IF;

  RETURN jsonb_build_object('success', true, 'adjustmentsWritten', v_adjustments_written, 'executedAt', v_now);
END;
$$;

REVOKE ALL ON FUNCTION public.run_xp_reconciliation(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_xp_reconciliation(TEXT) TO service_role;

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
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_delta IS NULL OR p_delta < -500 OR p_delta > 200 THEN
    RAISE EXCEPTION 'XP adjustment delta out of allowed bounds (-500 to 200).';
  END IF;

  -- Shared XP barrier compatible with concurrent XP writers, serializes against reconciliation
  PERFORM pg_advisory_xact_lock_shared(1001, 1);

  SELECT id, display_name, points INTO v_target
  FROM public.profiles
  WHERE id = p_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found.';
  END IF;

  INSERT INTO public.xp_award_ledger (
    student_id, completion_id, module_id, activity_id, xp_awarded, source
  ) VALUES (
    p_student_id, 'adj_' || gen_random_uuid()::text, 'admin', 'manual-adjustment', p_delta, 'admin_adjustment'
  );

  UPDATE public.profiles
  SET points = GREATEST(0, COALESCE(points, 0) + p_delta),
      updated_at = v_now
  WHERE id = p_student_id;

  PERFORM public.log_admin_audit_event(
    'STUDENT_XP_ADJUSTED',
    format('Student: %s (%s)', v_target.display_name, p_student_id),
    format('Adjusted XP by %s. Reason: %s', p_delta, COALESCE(p_reason, 'No reason provided.')),
    'success'
  );

  RETURN true;
END;
$$;

-- Execute authoritative reconciliation during migration
DO $$
BEGIN
  PERFORM public.run_xp_reconciliation('p112311');
END $$;

-- 5. Canonical issue_learning_attempt() with Profile Suspension & Session Revocation Serialization Locks
-- Lock order (Classroom):
--   0. Preliminary non-locking discovery checks
--   1. classroom_sessions (FOR SHARE)
--   2. session_participants (FOR SHARE)
--   3. classroom_session_problems (FOR SHARE)
--   4. pg_advisory_xact_lock(user:activity:session:classroom)
--   5. classroom_problems (FOR SHARE) + authoritative revalidation
--   6. profiles (FOR SHARE) + revalidation of active status
--   7. student_sessions (FOR SHARE) + revalidation of bound session & clock_timestamp() expiry
--   8. student_activity_attempts mutations using refreshed clock_timestamp()
--
-- Lock order (Solo):
--   0. Preliminary non-locking discovery checks
--   1. pg_advisory_xact_lock(user:activity:solo:solo)
--   2. classroom_problems (FOR SHARE) + authoritative revalidation
--   3. profiles (FOR SHARE) + revalidation of active status
--   4. student_sessions (FOR SHARE) + revalidation of bound session & clock_timestamp() expiry
--   5. student_activity_attempts mutations using refreshed clock_timestamp()
CREATE OR REPLACE FUNCTION public.issue_learning_attempt(
  p_module_id TEXT,
  p_activity_id TEXT,
  p_mode TEXT,
  p_session_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_jwt_session_id UUID := public.current_jwt_session_id();
  v_profile RECORD;
  v_student_sess RECORD;
  v_prob_prelim RECORD;
  v_prob RECORD;
  v_sess RECORD;
  v_part RECORD;
  v_sess_prob RECORD;
  v_existing RECORD;
  v_attempt_count INTEGER := 0;
  v_max_attempts INTEGER := 3;
  v_attempt_id UUID;
  v_now TIMESTAMPTZ;
  v_expires TIMESTAMPTZ;
  v_clean_module TEXT;
  v_clean_activity TEXT;
  v_clean_mode TEXT;
  v_lock_key BIGINT;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to request an activity attempt.');
  END IF;

  v_clean_module := NULLIF(lower(trim(COALESCE(p_module_id, ''))), '');
  v_clean_activity := NULLIF(lower(trim(COALESCE(p_activity_id, ''))), '');
  v_clean_mode := NULLIF(lower(trim(COALESCE(p_mode, ''))), '');

  -- 1. Strict NULL & contract parameter validation
  IF v_clean_module IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Valid module ID is required.');
  END IF;

  IF v_clean_activity IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Valid activity ID is required.');
  END IF;

  IF v_clean_mode IS NULL
     OR v_clean_mode NOT IN ('solo', 'classroom') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid activity mode requested. Mode must be either "solo" or "classroom".');
  END IF;

  -- 2. Preliminary NON-LOCKING checks (fail fast before acquiring any locks)
  SELECT id, role, status INTO v_profile FROM public.profiles WHERE id = v_user_id;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts may request rewardable attempts.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  SELECT id, module_id, eligibility_mode INTO v_prob_prelim
  FROM public.classroom_problems
  WHERE id = v_clean_activity AND module_id = v_clean_module;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Activity is not registered for this module.');
  END IF;

  IF v_prob_prelim.eligibility_mode IS NULL
     OR v_prob_prelim.eligibility_mode NOT IN ('solo', 'classroom', 'both') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Activity eligibility classification is invalid.');
  END IF;

  IF v_clean_mode = 'solo' THEN
    IF v_prob_prelim.eligibility_mode = 'classroom' THEN
      RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in a classroom session.');
    END IF;
    IF p_session_id IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Solo mode cannot accept a classroom session ID.');
    END IF;
  ELSE
    IF v_prob_prelim.eligibility_mode = 'solo' THEN
      RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in solo mode.');
    END IF;
    IF p_session_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom mode requires an active classroom session ID.');
    END IF;
  END IF;

  -- 3. Authoritative Lock Acquisition Sequence
  IF v_clean_mode = 'classroom' THEN
    SELECT * INTO v_sess
    FROM public.classroom_sessions
    WHERE id = p_session_id
    FOR SHARE;

    IF NOT FOUND OR v_sess.status != 'active' OR v_sess.module_id != v_clean_module THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom session is not active for this module.');
    END IF;

    SELECT * INTO v_part
    FROM public.session_participants
    WHERE session_id = p_session_id AND user_id = v_user_id
    FOR SHARE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Caller is not an active participant in this classroom session.');
    END IF;

    SELECT * INTO v_sess_prob
    FROM public.classroom_session_problems
    WHERE session_id = p_session_id AND problem_id = v_clean_activity
    FOR SHARE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity is not assigned to this classroom session.');
    END IF;

    IF v_sess_prob.module_id IS NOT NULL AND v_sess_prob.module_id != v_sess.module_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'Assignment module metadata is invalid or inconsistent with session module.');
    END IF;

    v_lock_key := ('x' || substr(md5(v_user_id::text || ':' || v_clean_activity || ':' || p_session_id::text || ':' || v_clean_mode), 1, 16))::bit(64)::bigint;
    PERFORM pg_advisory_xact_lock(v_lock_key);

    SELECT * INTO v_prob
    FROM public.classroom_problems
    WHERE id = v_clean_activity AND module_id = v_clean_module
    FOR SHARE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity is not registered for this module.');
    END IF;

    IF v_prob.eligibility_mode IS NULL
       OR v_prob.eligibility_mode NOT IN ('solo', 'classroom', 'both') THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity eligibility classification is invalid.');
    END IF;

    IF v_prob.eligibility_mode = 'solo' THEN
      RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in solo mode.');
    END IF;

    IF v_prob.module_id != v_sess.module_id OR (v_sess_prob.module_id IS NOT NULL AND v_sess_prob.module_id != v_prob.module_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity module identity mismatch.');
    END IF;

    v_max_attempts := COALESCE(v_sess_prob.max_attempts, v_prob.max_attempts);
  ELSE
    v_lock_key := ('x' || substr(md5(v_user_id::text || ':' || v_clean_activity || ':solo:' || v_clean_mode), 1, 16))::bit(64)::bigint;
    PERFORM pg_advisory_xact_lock(v_lock_key);

    SELECT * INTO v_prob
    FROM public.classroom_problems
    WHERE id = v_clean_activity AND module_id = v_clean_module
    FOR SHARE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity is not registered for this module.');
    END IF;

    IF v_prob.eligibility_mode IS NULL
       OR v_prob.eligibility_mode NOT IN ('solo', 'classroom', 'both') THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity eligibility classification is invalid.');
    END IF;

    IF v_prob.eligibility_mode = 'classroom' THEN
      RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in a classroom session.');
    END IF;

    v_max_attempts := v_prob.max_attempts;
  END IF;

  -- 4. Authoritative Authorization-State Locks: profiles (FOR SHARE) -> student_sessions (FOR SHARE)
  --    Under PostgreSQL Read Committed, if suspension or revocation held the row lock and commits,
  --    FOR SHARE re-fetches the updated committed tuple and rejects immediately.
  SELECT id, role, status INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id
  FOR SHARE;

  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts may request rewardable attempts.');
  END IF;

  IF v_jwt_session_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  SELECT * INTO v_student_sess
  FROM public.student_sessions
  WHERE student_id = v_user_id
    AND auth_session_id IS NOT NULL
    AND auth_session_id = v_jwt_session_id
  FOR SHARE;

  v_now := clock_timestamp();
  IF NOT FOUND OR v_student_sess.revoked_at IS NOT NULL OR v_student_sess.expires_at <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  -- 5. Attempt Lifecycle & Insertion (clock_timestamp() refreshed after locks)
  v_now := clock_timestamp();

  UPDATE public.student_activity_attempts
  SET status = 'expired', updated_at = v_now
  WHERE student_id = v_user_id
    AND activity_id = v_clean_activity
    AND session_id IS NOT DISTINCT FROM p_session_id
    AND mode = v_clean_mode
    AND status = 'issued'
    AND expires_at <= v_now;

  IF EXISTS (
    SELECT 1 FROM public.student_activity_attempts
    WHERE student_id = v_user_id
      AND activity_id = v_clean_activity
      AND session_id IS NOT DISTINCT FROM p_session_id
      AND mode = v_clean_mode
      AND status = 'completed'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Activity already completed for this round.');
  END IF;

  SELECT * INTO v_existing
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id
    AND activity_id = v_clean_activity
    AND session_id IS NOT DISTINCT FROM p_session_id
    AND mode = v_clean_mode
    AND status = 'issued'
    AND expires_at > v_now
  ORDER BY issued_at DESC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'attemptId', v_existing.id,
      'expiresAt', v_existing.expires_at,
      'attemptNumber', v_existing.attempt_number,
      'maxAttempts', v_max_attempts,
      'mode', v_existing.mode
    );
  END IF;

  SELECT COUNT(*) INTO v_attempt_count
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id
    AND activity_id = v_clean_activity
    AND session_id IS NOT DISTINCT FROM p_session_id
    AND mode = v_clean_mode;

  IF v_attempt_count >= v_max_attempts THEN
    RETURN jsonb_build_object('success', false, 'error', 'Maximum attempt limit reached for this activity.');
  END IF;

  v_expires := v_now + make_interval(mins => v_prob.attempt_ttl_minutes);

  INSERT INTO public.student_activity_attempts (
    student_id, activity_id, module_id, session_id, status, mode, attempt_number, issued_at, expires_at
  ) VALUES (
    v_user_id, v_clean_activity, v_clean_module, p_session_id, 'issued', v_clean_mode, v_attempt_count + 1, v_now, v_expires
  )
  RETURNING id INTO v_attempt_id;

  RETURN jsonb_build_object(
    'success', true,
    'attemptId', v_attempt_id,
    'expiresAt', v_expires,
    'attemptNumber', v_attempt_count + 1,
    'maxAttempts', v_max_attempts,
    'mode', v_clean_mode
  );
END;
$$;

REVOKE ALL ON FUNCTION public.issue_learning_attempt(TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_learning_attempt(TEXT, TEXT, TEXT, UUID) TO authenticated;

-- 6. Unified submit_classroom_score() with:
--    classroom_problems (FOR SHARE) BEFORE student_activity_attempts (FOR UPDATE),
--    shared XP reconciliation barrier (1001, 1),
--    and locked profiles (FOR UPDATE) -> student_sessions (FOR SHARE).
CREATE OR REPLACE FUNCTION public.submit_classroom_score(
  p_session_id UUID,
  p_team_id team_code,
  p_problem_id TEXT,
  p_answer TEXT,
  p_submission_id TEXT,
  p_attempt_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_jwt_session_id UUID := public.current_jwt_session_id();
  v_profile RECORD;
  v_student_sess RECORD;
  v_session RECORD;
  v_team RECORD;
  v_part RECORD;
  v_sess_prob RECORD;
  v_prob RECORD;
  v_prob_found BOOLEAN := false;
  v_attempt RECORD;
  v_attempts_used INT;
  v_is_correct BOOLEAN;
  v_points_awarded INT;
  v_clean_problem_id TEXT := trim(COALESCE(p_problem_id, ''));
  v_clean_answer TEXT := trim(COALESCE(p_answer, ''));
  v_clean_submission_id TEXT := trim(COALESCE(p_submission_id, ''));
  v_new_completed INT;
  v_effective_max_attempts INT;
  v_team_accuracy INT := 0;
  v_team_total_subs INT := 0;
  v_team_correct_subs INT := 0;
  v_ledger_id UUID;
  v_now TIMESTAMPTZ;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to submit classroom scores.');
  END IF;

  IF p_session_id IS NULL OR p_team_id IS NULL OR v_clean_problem_id = '' OR v_clean_answer = '' OR v_clean_submission_id = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Malformed scoring parameters.');
  END IF;

  IF p_attempt_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authoritative learning attempt ID is required for score submission.');
  END IF;

  -- Classroom hierarchy: sessions -> participants -> teams -> session_problems
  SELECT * INTO v_session
  FROM public.classroom_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Target classroom session does not exist.');
  END IF;

  IF v_session.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Session is not currently active for scoring.');
  END IF;

  SELECT * INTO v_part
  FROM public.session_participants
  WHERE session_id = p_session_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Caller is not a participant in this session.');
  END IF;

  IF v_part.team_id != p_team_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Participant cannot submit scores for another team.');
  END IF;

  SELECT * INTO v_team
  FROM public.teams
  WHERE session_id = p_session_id AND team_id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Target team does not exist in this session.');
  END IF;

  SELECT * INTO v_sess_prob
  FROM public.classroom_session_problems
  WHERE session_id = p_session_id AND problem_id = v_clean_problem_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Problem is not assigned to this classroom session.');
  END IF;

  IF v_sess_prob.module_id IS NULL OR v_sess_prob.module_id != v_session.module_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Assignment module metadata is invalid or inconsistent with session module.');
  END IF;

  -- Lock classroom_problems (FOR SHARE) strictly BEFORE student_activity_attempts (FOR UPDATE)
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_clean_problem_id
  FOR SHARE;
  v_prob_found := FOUND;

  SELECT * INTO v_attempt
  FROM public.student_activity_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid or nonexistent learning attempt ID.');
  END IF;

  IF v_attempt.student_id != v_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Attempt belongs to another student.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE session_id = p_session_id AND participant_id = v_part.id AND submission_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate submission rejected.');
  END IF;

  IF v_attempt.status != 'issued' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Attempt is no longer active (' || v_attempt.status || ').');
  END IF;

  v_now := clock_timestamp();
  IF v_attempt.expires_at <= v_now THEN
    UPDATE public.student_activity_attempts
    SET status = 'expired', updated_at = v_now
    WHERE id = p_attempt_id;
    RETURN jsonb_build_object('success', false, 'error', 'Activity attempt has expired.');
  END IF;

  IF v_attempt.mode != 'classroom' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot submit classroom score for solo attempt.');
  END IF;

  IF v_attempt.session_id IS DISTINCT FROM p_session_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Attempt is bound to a different classroom session.');
  END IF;

  IF v_attempt.activity_id != v_clean_problem_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Attempt is bound to a different activity.');
  END IF;

  IF v_attempt.module_id != v_session.module_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Attempt was issued for a different module.');
  END IF;

  IF NOT v_prob_found THEN
    RETURN jsonb_build_object('success', false, 'error', 'Registered activity definition not found.');
  END IF;

  IF v_prob.eligibility_mode = 'solo' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in solo mode.');
  END IF;

  IF v_prob.module_id != v_session.module_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Problem does not belong to this session module.');
  END IF;

  IF v_sess_prob.module_id != v_prob.module_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Assignment module does not match problem module.');
  END IF;

  -- Shared XP barrier strictly BEFORE profiles (FOR UPDATE) -> student_sessions (FOR SHARE)
  PERFORM pg_advisory_xact_lock_shared(1001, 1);

  SELECT id, role, status, points INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only active student accounts may submit scores.');
  END IF;

  IF v_jwt_session_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked. Please sign in again.');
  END IF;

  SELECT * INTO v_student_sess
  FROM public.student_sessions
  WHERE student_id = v_user_id
    AND auth_session_id IS NOT NULL
    AND auth_session_id = v_jwt_session_id
  FOR SHARE;

  v_now := clock_timestamp();
  IF NOT FOUND OR v_student_sess.revoked_at IS NOT NULL OR v_student_sess.expires_at <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked. Please sign in again.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions WHERE attempt_id = p_attempt_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Classroom submission conflict: Attempt already submitted.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger WHERE attempt_id = p_attempt_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded for this attempt.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger WHERE student_id = v_user_id AND completion_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded with this submission ID.');
  END IF;

  v_effective_max_attempts := COALESCE(v_sess_prob.max_attempts, v_prob.max_attempts);

  SELECT COUNT(*) INTO v_attempts_used
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id
    AND activity_id = v_clean_problem_id
    AND session_id = p_session_id
    AND mode = 'classroom'
    AND status IN ('completed', 'failed');

  IF v_attempts_used >= v_effective_max_attempts THEN
    RETURN jsonb_build_object('success', false, 'error', 'Maximum attempt limit reached for this activity.');
  END IF;

  v_is_correct := (lower(v_clean_answer) = lower(trim(v_sess_prob.expected_answer)));
  v_points_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_sess_prob.points)) ELSE 0 END;

  -- Savepoint-protected atomic scoring writes (ledger-first for winning XP)
  BEGIN
    IF v_is_correct THEN
      INSERT INTO public.xp_award_ledger (
        student_id, completion_id, module_id, activity_id, xp_awarded, source, attempt_id
      ) VALUES (
        v_user_id,
        v_clean_submission_id,
        v_session.module_id,
        v_clean_problem_id,
        v_points_awarded,
        'classroom_score',
        p_attempt_id
      ) RETURNING id INTO v_ledger_id;

      UPDATE public.student_activity_attempts
      SET status = 'completed', updated_at = v_now
      WHERE id = p_attempt_id;

      UPDATE public.profiles
      SET points = points + v_points_awarded,
          updated_at = v_now
      WHERE id = v_user_id;

      INSERT INTO public.learning_activity (
        user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
      ) VALUES (
        v_user_id,
        v_session.module_id,
        v_session.module_name,
        v_sess_prob.problem_id,
        100,
        100,
        v_points_awarded,
        'classroom',
        v_now
      );

      UPDATE public.classroom_sessions
      SET challenge_goal_progress = challenge_goal_progress + 1
      WHERE id = p_session_id;

      v_new_completed := v_team.completed_challenges + 1;
    ELSE
      UPDATE public.student_activity_attempts
      SET status = 'failed', updated_at = v_now
      WHERE id = p_attempt_id;

      INSERT INTO public.learning_activity (
        user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
      ) VALUES (
        v_user_id,
        v_session.module_id,
        v_session.module_name,
        v_sess_prob.problem_id,
        0,
        100,
        0,
        'classroom',
        v_now
      );

      v_new_completed := v_team.completed_challenges;
    END IF;

    INSERT INTO public.classroom_score_submissions (
      session_id, participant_id, user_id, submission_id, problem_id,
      submitted_answer, is_correct, points_awarded, attempt_id, created_at
    ) VALUES (
      p_session_id, v_part.id, v_user_id, v_clean_submission_id, v_clean_problem_id,
      v_clean_answer, v_is_correct, v_points_awarded, p_attempt_id, v_now
    );

    SELECT COUNT(*), COUNT(*) FILTER (WHERE s.is_correct)
    INTO v_team_total_subs, v_team_correct_subs
    FROM public.classroom_score_submissions s
    JOIN public.session_participants p ON s.participant_id = p.id
    WHERE s.session_id = p_session_id AND p.team_id = p_team_id;

    v_team_accuracy := CASE
      WHEN v_team_total_subs > 0 THEN round((v_team_correct_subs::numeric / v_team_total_subs::numeric) * 100)
      ELSE 100
    END;

    UPDATE public.teams
    SET score = score + v_points_awarded,
        completed_challenges = v_new_completed,
        accuracy = v_team_accuracy
    WHERE session_id = p_session_id AND team_id = p_team_id;

    UPDATE public.session_participants
    SET individual_score = individual_score + v_points_awarded,
        answers_submitted = answers_submitted + 1,
        accuracy_pct = round(
          ((SELECT COUNT(*) FROM public.classroom_score_submissions s WHERE s.participant_id = v_part.id AND s.is_correct)::numeric
          / GREATEST(1, v_part.answers_submitted + 1)::numeric) * 100
        )
    WHERE id = v_part.id;

  EXCEPTION
    WHEN unique_violation THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'XP ledger or submission conflict: Award already recorded or duplicate completion rejected.',
        'pointsAwarded', 0,
        'xpAwarded', 0,
        'teamScore', v_team.score,
        'teamAccuracy', v_team.accuracy,
        'attemptId', p_attempt_id
      );
  END;

  RETURN jsonb_build_object(
    'success', true,
    'isCorrect', v_is_correct,
    'pointsAwarded', v_points_awarded,
    'xpAwarded', v_points_awarded,
    'teamScore', v_team.score + v_points_awarded,
    'teamAccuracy', v_team_accuracy,
    'challengeGoalProgress', v_session.challenge_goal_progress + (CASE WHEN v_is_correct THEN 1 ELSE 0 END),
    'attemptId', p_attempt_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_classroom_score(UUID, team_code, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_classroom_score(UUID, team_code, TEXT, TEXT, TEXT, UUID) TO authenticated;

-- 7. Unified record_learning_activity() eliminating issue/completion lock inversion:
--    0. Non-locking preliminary read on student_activity_attempts
--    1. pg_advisory_xact_lock(user:activity:solo:solo)
--    2. classroom_problems (FOR SHARE) strictly BEFORE student_activity_attempts
--    3. student_activity_attempts (FOR UPDATE)
--    4. pg_advisory_xact_lock_shared(1001, 1) XP barrier
--    5. profiles (FOR UPDATE)
--    6. student_sessions (FOR SHARE)
--    7. Savepoint-protected ledger-first atomic XP/attempt/profile writes
CREATE OR REPLACE FUNCTION public.record_learning_activity(
  p_attempt_id UUID,
  p_answer TEXT,
  p_completion_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_jwt_session_id UUID := public.current_jwt_session_id();
  v_profile RECORD;
  v_student_sess RECORD;
  v_attempt_prelim RECORD;
  v_attempt RECORD;
  v_prob RECORD;
  v_prob_found BOOLEAN := false;
  v_is_correct BOOLEAN;
  v_xp_awarded INT;
  v_clean_answer TEXT := trim(COALESCE(p_answer, ''));
  v_clean_comp_id TEXT := trim(COALESCE(p_completion_id, ''));
  v_ledger_id UUID;
  v_lock_key BIGINT;
  v_now TIMESTAMPTZ;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to submit learning activity.');
  END IF;

  IF p_attempt_id IS NULL OR v_clean_answer = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Valid attempt ID and answer are required.');
  END IF;

  -- Preliminary NON-LOCKING read to discover activity & reject invalid callers/modes before locking
  SELECT id, student_id, activity_id, module_id, mode, session_id
  INTO v_attempt_prelim
  FROM public.student_activity_attempts
  WHERE id = p_attempt_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Activity attempt not found.');
  END IF;

  IF v_attempt_prelim.student_id != v_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Attempt belongs to another student.');
  END IF;

  IF v_attempt_prelim.mode = 'classroom' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Classroom attempts must be submitted via submit_classroom_score.');
  ELSIF v_attempt_prelim.mode != 'solo' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Attempt recorded with invalid mode.');
  END IF;

  -- Step 1: Same per-activity solo advisory lock as issue_learning_attempt(solo)
  v_lock_key := ('x' || substr(md5(v_user_id::text || ':' || v_attempt_prelim.activity_id || ':solo:solo'), 1, 16))::bit(64)::bigint;
  PERFORM pg_advisory_xact_lock(v_lock_key);

  -- Step 2: Lock classroom_problems (FOR SHARE) strictly BEFORE student_activity_attempts (FOR UPDATE)
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_attempt_prelim.activity_id AND module_id = v_attempt_prelim.module_id
  FOR SHARE;
  v_prob_found := FOUND;

  -- Step 3: Lock student_activity_attempts (FOR UPDATE) & revalidate under lock
  SELECT * INTO v_attempt
  FROM public.student_activity_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Activity attempt not found.');
  END IF;

  IF v_attempt.student_id != v_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Attempt belongs to another student.');
  END IF;

  IF v_attempt.status != 'issued' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Attempt is no longer active (' || v_attempt.status || ').');
  END IF;

  v_now := clock_timestamp();
  IF v_attempt.expires_at <= v_now THEN
    UPDATE public.student_activity_attempts
    SET status = 'expired', updated_at = v_now
    WHERE id = p_attempt_id;
    RETURN jsonb_build_object('success', false, 'error', 'Activity attempt has expired.');
  END IF;

  IF NOT v_prob_found THEN
    RETURN jsonb_build_object('success', false, 'error', 'Registered activity definition not found.');
  END IF;

  IF v_attempt.mode = 'solo' THEN
    IF v_attempt.session_id IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Corrupted attempt: Solo attempt cannot reference a session.');
    END IF;
    IF v_prob.eligibility_mode = 'classroom' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity eligibility changed to classroom-only.');
    END IF;
  ELSIF v_attempt.mode = 'classroom' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Classroom attempts must be submitted via submit_classroom_score.');
  ELSE
    RETURN jsonb_build_object('success', false, 'error', 'Attempt recorded with invalid mode.');
  END IF;

  -- Step 4: Shared XP barrier strictly BEFORE profiles (FOR UPDATE) -> student_sessions (FOR SHARE)
  PERFORM pg_advisory_xact_lock_shared(1001, 1);

  -- Step 5: Lock caller profile FOR UPDATE
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts can earn learning XP.');
  END IF;

  -- Step 6: Lock bound student_sessions row FOR SHARE
  IF v_jwt_session_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  SELECT * INTO v_student_sess
  FROM public.student_sessions
  WHERE student_id = v_user_id
    AND auth_session_id IS NOT NULL
    AND auth_session_id = v_jwt_session_id
  FOR SHARE;

  v_now := clock_timestamp();
  IF NOT FOUND OR v_student_sess.revoked_at IS NOT NULL OR v_student_sess.expires_at <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  -- Preflight idempotency checks
  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger WHERE attempt_id = p_attempt_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded for this attempt.');
  END IF;

  IF v_clean_comp_id != '' AND EXISTS (
    SELECT 1 FROM public.xp_award_ledger WHERE student_id = v_user_id AND completion_id = v_clean_comp_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded with this completion ID.');
  END IF;

  v_is_correct := (lower(v_clean_answer) = lower(trim(v_prob.expected_answer)));
  v_xp_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_prob.points)) ELSE 0 END;

  -- Step 7: Savepoint-protected atomic mutations (ledger-first on winning completion)
  BEGIN
    IF v_is_correct THEN
      INSERT INTO public.xp_award_ledger (
        student_id, completion_id, module_id, activity_id, xp_awarded, source, attempt_id
      ) VALUES (
        v_user_id,
        COALESCE(NULLIF(v_clean_comp_id, ''), p_attempt_id::text),
        v_attempt.module_id,
        v_attempt.activity_id,
        v_xp_awarded,
        'activity',
        p_attempt_id
      ) RETURNING id INTO v_ledger_id;

      UPDATE public.student_activity_attempts
      SET status = 'completed', updated_at = v_now
      WHERE id = p_attempt_id;

      UPDATE public.profiles
      SET points = points + v_xp_awarded,
          updated_at = v_now
      WHERE id = v_user_id;

      INSERT INTO public.learning_activity (
        user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
      ) VALUES (
        v_user_id,
        v_attempt.module_id,
        v_attempt.module_id,
        v_attempt.activity_id,
        100,
        100,
        v_xp_awarded,
        'practice',
        v_now
      );
    ELSE
      UPDATE public.student_activity_attempts
      SET status = 'failed', updated_at = v_now
      WHERE id = p_attempt_id;

      INSERT INTO public.learning_activity (
        user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
      ) VALUES (
        v_user_id,
        v_attempt.module_id,
        v_attempt.module_id,
        v_attempt.activity_id,
        0,
        100,
        0,
        'practice',
        v_now
      );
    END IF;

  EXCEPTION
    WHEN unique_violation THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'XP ledger conflict: Duplicate attempt or completion rejected.',
        'code', 'XP_LEDGER_CONFLICT'
      );
  END;

  RETURN jsonb_build_object(
    'success', true,
    'isCorrect', v_is_correct,
    'xpAwarded', v_xp_awarded,
    'pointsEarned', v_xp_awarded,
    'attemptId', p_attempt_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) TO authenticated;
