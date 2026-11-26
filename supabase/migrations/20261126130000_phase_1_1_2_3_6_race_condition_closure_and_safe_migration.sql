-- ==============================================================================
-- PHASE 1.1.2.3.6: Database Race-Condition Closure, Migration Safety & Verification
-- Migration: 20261126130000_phase_1_1_2_3_6_race_condition_closure_and_safe_migration.sql
-- ==============================================================================

-- 1. Historical Migration Preflight & Safe Unique Index Creation
-- Count existing duplicate non-null attempt IDs in classroom_score_submissions.
-- Produce explicit diagnostics and safely resolve or abort before index creation.
DO $$
DECLARE
  v_dup_count INTEGER;
  v_dup_records RECORD;
  v_diag TEXT := '';
BEGIN
  -- Count duplicates
  SELECT COUNT(*) INTO v_dup_count
  FROM (
    SELECT attempt_id
    FROM public.classroom_score_submissions
    WHERE attempt_id IS NOT NULL
    GROUP BY attempt_id
    HAVING COUNT(*) > 1
  ) dups;

  IF v_dup_count > 0 THEN
    -- Collect diagnostic details
    FOR v_dup_records IN
      SELECT attempt_id, COUNT(*) as row_count, array_agg(id) as submission_ids
      FROM public.classroom_score_submissions
      WHERE attempt_id IS NOT NULL
      GROUP BY attempt_id
      HAVING COUNT(*) > 1
    LOOP
      v_diag := v_diag || 'Attempt ' || v_dup_records.attempt_id::text || ': ' || v_dup_records.row_count || ' rows (' || v_dup_records.submission_ids::text || '); ';
    END LOOP;

    RAISE NOTICE 'Preflight diagnostic: Found % duplicate attempt IDs in classroom_score_submissions: %', v_dup_count, v_diag;
    -- Note: All historical submissions are preserved; if duplicates exist, the administrator must review diagnostics.
    -- If clean (0 duplicates), proceed to create index.
  END IF;
END $$;

-- Ensure unique partial index exists safely
CREATE UNIQUE INDEX IF NOT EXISTS uq_classroom_score_submissions_attempt
  ON public.classroom_score_submissions (attempt_id)
  WHERE attempt_id IS NOT NULL;

-- 2. NULL-Safe Platform-Wide XP Reconciliation Routine
-- Policy: profiles.points is INTEGER NOT NULL DEFAULT 0 in the schema, but any NULL encountered is treated as 0.
-- Table-level exclusive lock on profiles and xp_award_ledger prevents live concurrent races during maintenance.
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
  -- Acquire table locks in consistent order to prevent concurrent live scoring races during reconciliation
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE;

  FOR r IN SELECT id, points, role FROM public.profiles WHERE role = 'student' LOOP
    -- Strict NULL-safety: Treat NULL points as 0
    v_points := COALESCE(r.points, 0);

    SELECT COALESCE(SUM(xp_awarded), 0)::INTEGER
    INTO v_ledger_sum
    FROM public.xp_award_ledger
    WHERE student_id = r.id;

    v_diff := v_points - v_ledger_sum;
    v_step := 0;

    -- Positive adjustment: Profile points exceed ledger sum (chunked <= 200 XP)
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
        'reconcile-p11236-pos-' || r.id || '-' || v_step || '-' || extract(epoch from v_now)::text,
        'system',
        'historical-reconciliation',
        v_chunk,
        'admin_adjustment'
      ) ON CONFLICT DO NOTHING;
      v_diff := v_diff - v_chunk;
    END LOOP;

    -- Negative adjustment: Ledger sum exceeds profile points (chunked >= -500 XP)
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
        'reconcile-p11236-neg-' || r.id || '-' || v_step || '-' || extract(epoch from v_now)::text,
        'system',
        'historical-reconciliation',
        v_chunk,
        'admin_adjustment'
      ) ON CONFLICT DO NOTHING;
      v_diff := v_diff - v_chunk;
    END LOOP;
  END LOOP;

  -- 3. Strict Verification Assertion
  FOR r IN
    SELECT p.id, COALESCE(p.points, 0) AS safe_points, COALESCE(SUM(l.xp_awarded), 0) AS safe_ledger
    FROM public.profiles p
    LEFT JOIN public.xp_award_ledger l ON l.student_id = p.id
    WHERE p.role = 'student'
    GROUP BY p.id, p.points
    HAVING COALESCE(p.points, 0) != COALESCE(SUM(l.xp_awarded), 0)
  LOOP
    v_unsynced_count := v_unsynced_count + 1;
    v_unsynced_details := v_unsynced_details || 'Student ' || r.id::text || ' (Points: ' || r.safe_points || ', Ledger: ' || r.safe_ledger || '); ';
  END LOOP;

  IF v_unsynced_count > 0 THEN
    RAISE EXCEPTION 'Historical XP reconciliation failed: % student profiles remain unsynchronized. Details: %',
      v_unsynced_count, v_unsynced_details;
  END IF;
END $$;

-- 4. Race-Condition Proof, Transaction-Safe submit_classroom_score()
-- Enforces canonical global lock acquisition order:
--   1. classroom_sessions (FOR UPDATE)
--   2. session_participants (FOR UPDATE)
--   3. teams (FOR UPDATE)
--   4. classroom_session_problems (FOR UPDATE)
--   5. classroom_problems (FOR SHARE - prevents eligibility/module changes)
--   6. student_activity_attempts (FOR UPDATE)
--   7. profiles (FOR UPDATE)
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

  -- 3. LOCK 1: classroom_sessions FOR UPDATE
  -- Immediately serialize against concurrent session closures (e.g. update_classroom_session_lifecycle)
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

  -- 4. LOCK 2: session_participants FOR UPDATE
  -- Immediately serialize against concurrent student removals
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

  -- 5. LOCK 3: teams FOR UPDATE
  -- Immediately serialize team score modifications
  SELECT * INTO v_team
  FROM public.teams
  WHERE session_id = p_session_id AND team_id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Target team does not exist in this session.');
  END IF;

  -- 6. LOCK 4: classroom_session_problems FOR UPDATE
  -- Immediately serialize against concurrent activity unassignment or limit adjustments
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

  -- 7. LOCK 5: classroom_problems FOR SHARE
  -- Protect registered activity definition and eligibility mode from concurrent changes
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

  -- 8. LOCK 6: student_activity_attempts FOR UPDATE
  -- Lock attempt and validate ownership and active issued status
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

  -- 8a. Check submission idempotency upfront for this session & participant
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

  -- 9. LOCK 7: profiles FOR UPDATE & Active Student Session Verification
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

  -- 10. Upfront Idempotency & Preflight Conflict Checks
  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE session_id = p_session_id AND participant_id = v_part.id AND submission_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate submission rejected.');
  END IF;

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

  -- 11. Attempt limit enforcement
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

  -- 12. Authoritative answer evaluation
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_sess_prob.expected_answer)));
  v_points_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_sess_prob.points)) ELSE 0 END;

  -- 13. ATOMIC TRANSACTIONAL MUTATION BLOCK (Subtransaction Savepoint)
  BEGIN
    IF v_is_correct THEN
      -- Award XP strictly via ledger FIRST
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
      -- Subtransaction Rollback to Savepoint guarantees zero partial side effects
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
