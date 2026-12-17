-- ==============================================================================
-- PHASE 1.1.2.3.8: LOCK HIERARCHY RECONCILIATION & CONCURRENCY EVIDENCE CLOSURE
-- ==============================================================================

-- 1. Explicit Migration Preflight Check for Duplicate Non-Null Attempt IDs
-- Policy:
-- - Detect any duplicate non-null attempt_id values in classroom_score_submissions.
-- - Abort the transaction explicitly before index creation if duplicates exist.
-- - Provide structured diagnostic including duplicate attempt IDs, row counts, and submission IDs.
-- - Preserve 100% of historical submissions without data deletion or silent merging.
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

-- Create unique index safely once preflight verification has succeeded
CREATE UNIQUE INDEX IF NOT EXISTS uq_classroom_score_submissions_attempt
  ON public.classroom_score_submissions (attempt_id)
  WHERE attempt_id IS NOT NULL;


-- 2. NULL-Safe Platform-Wide XP Reconciliation Routine
-- Protected by table-level locks against concurrent live scoring operations.
DO $$
DECLARE
  r RECORD;
  v_ledger_sum INTEGER;
  v_diff INTEGER;
  v_chunk INTEGER;
  v_step INTEGER;
  v_points INTEGER;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_unsynced_count INTEGER := 0;
  v_unsynced_details TEXT := '';
BEGIN
  -- Strict lock order across tables: profiles (Level 7) before xp_award_ledger (Level 8)
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE;

  FOR r IN SELECT id, points, role FROM public.profiles WHERE role = 'student' LOOP
    v_points := COALESCE(r.points, 0);

    SELECT COALESCE(SUM(xp_awarded), 0)::INTEGER
    INTO v_ledger_sum
    FROM public.xp_award_ledger
    WHERE student_id = r.id;

    v_diff := v_points - v_ledger_sum;
    v_step := 0;

    -- Positive adjustment: Profile points exceed ledger sum (chunked <= 200 XP per check constraint)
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
        'reconcile-p11238-pos-' || r.id || '-' || v_step || '-' || extract(epoch from v_now)::text,
        'system',
        'historical-reconciliation',
        v_chunk,
        'admin_adjustment'
      ) ON CONFLICT DO NOTHING;
      v_diff := v_diff - v_chunk;
    END LOOP;

    -- Negative adjustment: Ledger sum exceeds profile points (chunked >= -500 XP per check constraint)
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
        'reconcile-p11238-neg-' || r.id || '-' || v_step || '-' || extract(epoch from v_now)::text,
        'system',
        'historical-reconciliation',
        v_chunk,
        'admin_adjustment'
      ) ON CONFLICT DO NOTHING;
      v_diff := v_diff - v_chunk;
    END LOOP;
  END LOOP;

  -- Verification Assertion: Zero discrepancy across all student accounts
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
END $$;


-- 3. Canonical update_classroom_session_lifecycle with Session Row Lock (Level 1)
CREATE OR REPLACE FUNCTION public.update_classroom_session_lifecycle(
  p_session_id UUID,
  p_new_status session_lifecycle_status
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_user_id UUID := auth.uid();
BEGIN
  IF p_session_id IS NULL OR p_new_status IS NULL THEN
    RAISE EXCEPTION 'Invalid parameters: Session ID and new status are required.';
  END IF;

  -- LEVEL 1: Lock classroom_sessions row exclusively to serialize status transitions
  SELECT * INTO v_session
  FROM public.classroom_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target classroom session not found.';
  END IF;

  IF v_session.host_id != v_user_id AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Only the session host or platform administrator can transition session states.';
  END IF;

  UPDATE public.classroom_sessions
  SET status = p_new_status,
      ended_at = CASE WHEN p_new_status = 'completed' THEN timezone('utc'::text, now()) ELSE ended_at END
  WHERE id = p_session_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.update_classroom_session_lifecycle(UUID, session_lifecycle_status) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_classroom_session_lifecycle(UUID, session_lifecycle_status) TO authenticated;


-- 4. Canonical issue_learning_attempt following Reconciled Lock Hierarchy
-- Hierarchy:
--   Level 1: classroom_sessions (shared check for classroom mode)
--   Level 4: classroom_session_problems (shared check for assignment)
--   Level 5: student_activity_attempts (expiration, anti-replay, limit check)
--   Level 6: classroom_problems (shared check for registration & eligibility)
--   Level 7: profiles (validation without unnecessary row lock)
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
  v_prob RECORD;
  v_sess RECORD;
  v_sess_prob RECORD;
  v_existing RECORD;
  v_attempt_count INT;
  v_max_attempts INT;
  v_attempt_id UUID;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_expires TIMESTAMPTZ;
  v_clean_module TEXT := trim(COALESCE(p_module_id, ''));
  v_clean_activity TEXT := trim(COALESCE(p_activity_id, ''));
  v_clean_mode TEXT := lower(trim(COALESCE(p_mode, '')));
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to start a learning attempt.');
  END IF;

  -- 1. Validate explicit mode parameter
  IF v_clean_mode NOT IN ('solo', 'classroom') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Explicit activity mode must be either "solo" or "classroom".');
  END IF;

  -- 2. Verify active student identity (non-locking read avoids holding unrelated exclusive locks)
  SELECT id, role, status INTO v_profile FROM public.profiles WHERE id = v_user_id;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts may request rewardable attempts.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  -- 3. LEVEL 6: Fetch registered problem definition
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_clean_activity AND module_id = v_clean_module;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Activity is not registered for this module.');
  END IF;

  -- 4. Validate requested mode against activity's eligibility_mode
  IF v_clean_mode = 'solo' THEN
    IF v_prob.eligibility_mode = 'classroom' THEN
      RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in a classroom session.');
    END IF;
    IF p_session_id IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Solo mode cannot accept a classroom session ID.');
    END IF;
    v_max_attempts := v_prob.max_attempts;
  ELSIF v_clean_mode = 'classroom' THEN
    IF v_prob.eligibility_mode = 'solo' THEN
      RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in solo mode.');
    END IF;
    IF p_session_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom mode requires an active classroom session ID.');
    END IF;

    -- LEVEL 1: Validate active classroom session
    SELECT * INTO v_sess
    FROM public.classroom_sessions
    WHERE id = p_session_id AND status = 'active';

    IF NOT FOUND OR v_sess.module_id != v_clean_module THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom session is not active for this module.');
    END IF;

    IF NOT public.is_session_member(p_session_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Caller is not an active participant in this classroom session.');
    END IF;

    -- LEVEL 4: Validate session-specific problem assignment
    SELECT * INTO v_sess_prob
    FROM public.classroom_session_problems
    WHERE session_id = p_session_id AND problem_id = v_clean_activity;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity is not assigned to this classroom session.');
    END IF;

    -- Session attempt limit precedence: COALESCE(session_max_attempts, global_max_attempts)
    v_max_attempts := COALESCE(v_sess_prob.max_attempts, v_prob.max_attempts);
  END IF;

  -- 5. LEVEL 5: Expire stale issued attempts for this student + activity + session + mode
  UPDATE public.student_activity_attempts
  SET status = 'expired', updated_at = v_now
  WHERE student_id = v_user_id
    AND activity_id = v_clean_activity
    AND session_id IS NOT DISTINCT FROM p_session_id
    AND mode = v_clean_mode
    AND status = 'issued'
    AND expires_at <= v_now;

  -- Reject if already completed for this student + activity + session + mode (anti-replay)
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

  -- Return existing active unexpired issued attempt (idempotency, cannot switch mode)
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

  -- Enforce max_attempts limit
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


-- 5. Canonical submit_classroom_score() with Strict Reconciled Lock Order
-- Lock Hierarchy:
--   Level 1: classroom_sessions (FOR UPDATE)
--   Level 2: session_participants (FOR UPDATE)
--   Level 3: teams (FOR UPDATE)
--   Level 4: classroom_session_problems (FOR UPDATE)
--   Level 5: student_activity_attempts (FOR UPDATE)
--   Level 6: classroom_problems (FOR SHARE)
--   Level 7: profiles (FOR UPDATE)
--   Level 8: xp_award_ledger / classroom_score_submissions / learning_activity (Savepoint)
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
  v_profile RECORD;
  v_session RECORD;
  v_team RECORD;
  v_part RECORD;
  v_sess_prob RECORD;
  v_prob RECORD;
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
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  -- 1. Authentication check
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to submit classroom scores.');
  END IF;

  IF p_session_id IS NULL OR p_team_id IS NULL OR v_clean_problem_id = '' OR v_clean_answer = '' OR v_clean_submission_id = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Malformed scoring parameters.');
  END IF;

  -- 2. Canonical server-issued attempt ID is mandatory
  IF p_attempt_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authoritative learning attempt ID is required for score submission.');
  END IF;

  -- 3. LEVEL 1: classroom_sessions FOR UPDATE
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

  -- 4. LEVEL 2: session_participants FOR UPDATE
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

  -- 5. LEVEL 3: teams FOR UPDATE
  SELECT * INTO v_team
  FROM public.teams
  WHERE session_id = p_session_id AND team_id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Target team does not exist in this session.');
  END IF;

  -- 6. LEVEL 4: classroom_session_problems FOR UPDATE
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

  -- 7. LEVEL 5: student_activity_attempts FOR UPDATE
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

  -- Check submission idempotency upfront for this session & participant
  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE session_id = p_session_id AND participant_id = v_part.id AND submission_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate submission rejected.');
  END IF;

  IF v_attempt.status != 'issued' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Attempt is no longer active (' || v_attempt.status || ').');
  END IF;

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

  -- 8. LEVEL 6: classroom_problems FOR SHARE
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_clean_problem_id
  FOR SHARE;

  IF NOT FOUND THEN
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

  -- 9. LEVEL 7: profiles FOR UPDATE
  SELECT id, role, status, points INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only active student accounts may submit scores.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked. Please sign in again.');
  END IF;

  -- Upfront idempotency & conflict checks
  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE attempt_id = p_attempt_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Classroom submission conflict: Attempt already submitted.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger
    WHERE attempt_id = p_attempt_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded for this attempt.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger
    WHERE student_id = v_user_id AND completion_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded with this submission ID.');
  END IF;

  -- 10. Attempt limit enforcement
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

  -- 11. Authoritative answer evaluation
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_sess_prob.expected_answer)));
  v_points_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_sess_prob.points)) ELSE 0 END;

  -- 12. LEVEL 8: Subtransaction savepoint mutation block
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

    -- Record classroom submission
    INSERT INTO public.classroom_score_submissions (
      session_id, participant_id, user_id, submission_id, problem_id,
      submitted_answer, is_correct, points_awarded, attempt_id, created_at
    ) VALUES (
      p_session_id, v_part.id, v_user_id, v_clean_submission_id, v_clean_problem_id,
      v_clean_answer, v_is_correct, v_points_awarded, p_attempt_id, v_now
    );

    -- Recompute team accuracy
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


-- 6. Canonical record_learning_activity() with Strict Reconciled Lock Order
-- Lock Hierarchy:
--   Level 5: student_activity_attempts (FOR UPDATE)
--   Level 6: classroom_problems (FOR SHARE)
--   Level 7: profiles (FOR UPDATE)
--   Level 8: xp_award_ledger / learning_activity (Savepoint)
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
  v_profile RECORD;
  v_attempt RECORD;
  v_prob RECORD;
  v_is_correct BOOLEAN;
  v_xp_awarded INT;
  v_clean_answer TEXT := trim(COALESCE(p_answer, ''));
  v_clean_comp_id TEXT := trim(COALESCE(p_completion_id, ''));
  v_ledger_id UUID;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to submit learning activity.');
  END IF;

  IF p_attempt_id IS NULL OR v_clean_answer = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Valid attempt ID and answer are required.');
  END IF;

  -- LEVEL 5: Lock attempt row first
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

  IF v_attempt.expires_at <= v_now THEN
    UPDATE public.student_activity_attempts
    SET status = 'expired', updated_at = v_now
    WHERE id = p_attempt_id;
    RETURN jsonb_build_object('success', false, 'error', 'Activity attempt has expired.');
  END IF;

  -- LEVEL 6: Lock registered problem definition in shared mode
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_attempt.activity_id AND module_id = v_attempt.module_id
  FOR SHARE;

  IF NOT FOUND THEN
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

  -- LEVEL 7: Lock caller profile
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts can earn learning XP.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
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

  -- Evaluate answer
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_prob.expected_answer)));
  v_xp_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_prob.points)) ELSE 0 END;

  -- LEVEL 8: Subtransaction savepoint mutation block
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
