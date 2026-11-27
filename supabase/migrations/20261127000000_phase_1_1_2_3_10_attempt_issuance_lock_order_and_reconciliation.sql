-- ==============================================================================
-- Migration: 20261127000000_phase_1_1_2_3_10_attempt_issuance_lock_order_and_reconciliation.sql
-- Phase: 1.1.2.3.10 — Authenticated RPC Concurrency, Lock-Order Correction & Final Attempt Issuance Verification
--
-- Core Remediations:
-- 1. Correct issue_learning_attempt() lock acquisition order:
--    - Classroom mode:
--        (preliminary non-locking discovery check)
--        1. classroom_sessions (FOR SHARE)
--        2. session_participants (FOR SHARE)
--        3. classroom_session_problems (FOR SHARE)
--        4. pg_advisory_xact_lock(key)
--        5. classroom_problems (FOR SHARE) + authoritative revalidation
--        6. student_activity_attempts mutations & clock_timestamp() expiry calc
--    - Solo mode:
--        (preliminary non-locking discovery check)
--        1. pg_advisory_xact_lock(key)
--        2. classroom_problems (FOR SHARE) + authoritative revalidation
--        3. student_activity_attempts mutations & clock_timestamp() expiry calc
-- 2. Explicit NULL/empty parameter validation in issue_learning_attempt()
--    including explicit v_clean_mode IS NULL OR v_clean_mode NOT IN ('solo', 'classroom').
-- 3. Refresh v_now via clock_timestamp() after advisory lock acquisition so
--    expiration & TTL are calculated from actual issuance time.
-- 4. Factor authoritative XP reconciliation into public.run_xp_reconciliation(TEXT)
--    restricted to service_role and invoke it from migration preflight/reconcile block
--    so concurrency tests execute the genuine reconciliation procedure.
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

-- 2. Authoritative Unique Partial Index on Attempt ID
CREATE UNIQUE INDEX IF NOT EXISTS uq_classroom_score_submissions_attempt
  ON public.classroom_score_submissions (attempt_id)
  WHERE attempt_id IS NOT NULL;

-- 3. Callable Authoritative XP Reconciliation Procedure (service_role only)
CREATE OR REPLACE FUNCTION public.run_xp_reconciliation(
  p_tag TEXT DEFAULT 'p112310'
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
  v_clean_tag TEXT := COALESCE(NULLIF(trim(p_tag), ''), 'p112310');
  v_unsynced_count INTEGER := 0;
  v_unsynced_details TEXT := '';
  v_adjustments_written INTEGER := 0;
BEGIN
  -- Serialize against concurrent live scoring operations at Level 7 -> Level 8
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

-- Execute authoritative reconciliation during migration
DO $$
BEGIN
  PERFORM public.run_xp_reconciliation('p112310');
END $$;

-- 4. Canonical issue_learning_attempt() with Corrected Lock Order & NULL/Timestamp Fixes
-- Classroom mode lock order:
--   0. Preliminary non-locking discovery read on classroom_problems
--   1. classroom_sessions (FOR SHARE)
--   2. session_participants (FOR SHARE)
--   3. classroom_session_problems (FOR SHARE)
--   4. Per-activity advisory issuance lock: pg_advisory_xact_lock(key)
--   5. classroom_problems (FOR SHARE) + authoritative revalidation
--   6. student_activity_attempts mutations using refreshed clock_timestamp()
--
-- Solo mode lock order:
--   0. Preliminary non-locking discovery read on classroom_problems
--   1. Per-activity advisory issuance lock: pg_advisory_xact_lock(key)
--   2. classroom_problems (FOR SHARE) + authoritative revalidation
--   3. student_activity_attempts mutations using refreshed clock_timestamp()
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
  v_profile RECORD;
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

  -- 2. Initial snapshot validation of caller student profile and active session
  SELECT id, role, status INTO v_profile FROM public.profiles WHERE id = v_user_id;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts may request rewardable attempts.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  -- 3. Preliminary NON-LOCKING lookup of activity registration & eligibility
  --    Holds zero locks; authoritative FOR SHARE lock & revalidation occur below in strict lock order.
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

  -- 4. Authoritative Lock Acquisition Order
  IF v_clean_mode = 'classroom' THEN
    -- Step 1: Lock classroom_sessions (FOR SHARE) before participant or assignment
    SELECT * INTO v_sess
    FROM public.classroom_sessions
    WHERE id = p_session_id
    FOR SHARE;

    IF NOT FOUND OR v_sess.status != 'active' OR v_sess.module_id != v_clean_module THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom session is not active for this module.');
    END IF;

    -- Step 2: Lock session_participants (FOR SHARE) before assignment
    SELECT * INTO v_part
    FROM public.session_participants
    WHERE session_id = p_session_id AND user_id = v_user_id
    FOR SHARE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Caller is not an active participant in this classroom session.');
    END IF;

    -- Step 3: Lock classroom_session_problems (FOR SHARE) before advisory & activity definition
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

    -- Step 4: Per-activity advisory issuance lock (held until transaction finishes)
    v_lock_key := ('x' || substr(md5(v_user_id::text || ':' || v_clean_activity || ':' || p_session_id::text || ':' || v_clean_mode), 1, 16))::bit(64)::bigint;
    PERFORM pg_advisory_xact_lock(v_lock_key);

    -- Step 5: Lock classroom_problems (FOR SHARE) & authoritatively revalidate under lock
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
    -- Solo mode: Advisory issuance lock before activity definition lock & attempt mutations
    v_lock_key := ('x' || substr(md5(v_user_id::text || ':' || v_clean_activity || ':solo:' || v_clean_mode), 1, 16))::bit(64)::bigint;
    PERFORM pg_advisory_xact_lock(v_lock_key);

    -- Authoritative Level 6 lock on classroom_problems & revalidation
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

  -- Revalidate student profile status and active bound session after acquiring locks
  SELECT id, role, status INTO v_profile FROM public.profiles WHERE id = v_user_id;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts may request rewardable attempts.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  -- 5. Refresh v_now using clock_timestamp() after acquiring advisory lock
  --    Ensures expiry checks and new attempt expiration use actual issuance time, not wait-start time.
  v_now := clock_timestamp();

  -- Step 6: Attempt records and related mutations under advisory + authorization locks
  UPDATE public.student_activity_attempts
  SET status = 'expired', updated_at = v_now
  WHERE student_id = v_user_id
    AND activity_id = v_clean_activity
    AND session_id IS NOT DISTINCT FROM p_session_id
    AND mode = v_clean_mode
    AND status = 'issued'
    AND expires_at <= v_now;

  -- Reject if already completed for this round (anti-replay)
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

  -- Idempotency: Return existing active unexpired issued attempt if present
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

  -- Count total previous attempts under the advisory lock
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
