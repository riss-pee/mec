-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration: Phase 1.1.2.3.3
-- Final Activity Authorization, Unified Classroom Scoring & Authoritative Metrics
-- 
-- 1. Fail-closed activity registry: NOT NULL, no default on eligibility_mode,
--    migration verification asserting all records classified into solo/classroom/both.
-- 2. Repair historical attempt classification: backfill session-linked attempts
--    to 'classroom', preserve solo records, retain all historical XP & completions.
-- 3. Unified classroom scoring and student XP: submit_classroom_score strictly
--    requires canonical p_attempt_id, authoritatively evaluates answer once,
--    and atomically updates classroom teams, participant stats, and student XP ledger.
-- 4. Symmetric completion eligibility validation in record_learning_activity:
--    revalidates mode against current problem eligibility (rejecting transitions).
-- 5. Authoritative progress metrics: get_student_progress_summary computes
--    points strictly from xp_award_ledger and separates attempted/completed/failed.
-- ==============================================================================

-- ==============================================================================
-- 1. FAIL-CLOSED ACTIVITY REGISTRY CLASSIFICATION
-- ==============================================================================

-- Ensure check constraint on eligibility_mode exists
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'classroom_problems_eligibility_mode_check'
  ) THEN
    ALTER TABLE public.classroom_problems
      ADD CONSTRAINT classroom_problems_eligibility_mode_check
      CHECK (eligibility_mode IN ('solo', 'classroom', 'both'));
  END IF;
END $$;

-- Drop default so future inserts MUST explicitly choose an eligibility mode
ALTER TABLE public.classroom_problems
  ALTER COLUMN eligibility_mode DROP DEFAULT;

-- Ensure eligibility_mode is NOT NULL
ALTER TABLE public.classroom_problems
  ALTER COLUMN eligibility_mode SET NOT NULL;

-- Verification assertion: fail migration if any unclassified problems exist
DO $$
DECLARE
  v_unclassified_count INT;
BEGIN
  SELECT COUNT(*) INTO v_unclassified_count
  FROM public.classroom_problems
  WHERE eligibility_mode IS NULL OR eligibility_mode NOT IN ('solo', 'classroom', 'both');

  IF v_unclassified_count > 0 THEN
    RAISE EXCEPTION 'Migration verification failed: % classroom_problems records are unclassified or invalid.', v_unclassified_count;
  END IF;
END $$;

-- ==============================================================================
-- 2. REPAIR HISTORICAL ATTEMPT CLASSIFICATION
-- ==============================================================================

-- Backfill historical attempts that possess an authentic classroom session_id to 'classroom'
UPDATE public.student_activity_attempts
SET mode = 'classroom',
    updated_at = timezone('utc'::text, now())
WHERE session_id IS NOT NULL
  AND mode != 'classroom';

-- Preserve solo attempts without session_id as 'solo'
UPDATE public.student_activity_attempts
SET mode = 'solo',
    updated_at = timezone('utc'::text, now())
WHERE session_id IS NULL
  AND mode != 'solo';

-- Ensure classroom_score_submissions references attempt_id
ALTER TABLE public.classroom_score_submissions
  ADD COLUMN IF NOT EXISTS attempt_id UUID REFERENCES public.student_activity_attempts(id);

-- ==============================================================================
-- 3. UNIFIED CLASSROOM SCORING & LEARNING XP RPC: submit_classroom_score
--    Strictly requires canonical server-issued p_attempt_id
--    Evaluates answer authoritatively ONCE
--    Atomically updates teams, session participants, student attempt,
--    and awards XP to xp_award_ledger & profile points in ONE transaction.
-- ==============================================================================

-- Drop old 5-arg signature to guarantee no legacy bypass route remains
DROP FUNCTION IF EXISTS public.submit_classroom_score(UUID, team_code, TEXT, TEXT, TEXT);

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
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to submit classroom scores.');
  END IF;

  -- 1. Active student account and active student session verification
  SELECT id, role, status INTO v_profile FROM public.profiles WHERE id = v_user_id FOR UPDATE;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only active student accounts may submit scores.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked. Please sign in again.');
  END IF;

  IF p_session_id IS NULL OR p_team_id IS NULL OR v_clean_problem_id = '' OR v_clean_answer = '' OR v_clean_submission_id = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Malformed scoring parameters.');
  END IF;

  -- 2. Canonical server-issued attempt ID is mandatory (no legacy route bypassing attempt lifecycle)
  IF p_attempt_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authoritative learning attempt ID is required for score submission.');
  END IF;

  -- 3. Session status, membership and submission idempotency revalidation
  SELECT * INTO v_session FROM public.classroom_sessions WHERE id = p_session_id AND status = 'active';
  IF NOT FOUND THEN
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

  -- Submission idempotency check (reject replay of same submission_id first)
  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE session_id = p_session_id AND participant_id = v_part.id AND submission_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate submission rejected.');
  END IF;

  -- 4. Lock attempt row FOR UPDATE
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

  -- 6. Problem assignment & eligibility revalidation
  SELECT * INTO v_sess_prob
  FROM public.classroom_session_problems
  WHERE session_id = p_session_id AND problem_id = v_clean_problem_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Problem is not assigned to this classroom session.');
  END IF;

  IF COALESCE(v_sess_prob.module_id, v_session.module_id) != v_session.module_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Problem does not belong to this session module.');
  END IF;

  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_clean_problem_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Registered activity definition not found.');
  END IF;

  IF v_prob.eligibility_mode = 'solo' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in solo mode.');
  END IF;

  -- 7. Attempt limit enforcement: COALESCE(session_max_attempts, global_max_attempts)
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

  -- 8. Authoritative answer evaluation (ONCE)
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_sess_prob.expected_answer)));
  v_points_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_sess_prob.points)) ELSE 0 END;

  -- 9. Record submission audit
  INSERT INTO public.classroom_score_submissions (
    session_id, participant_id, user_id, submission_id, problem_id,
    submitted_answer, is_correct, points_awarded, attempt_id, created_at
  ) VALUES (
    p_session_id, v_part.id, v_user_id, v_clean_submission_id, v_clean_problem_id,
    v_clean_answer, v_is_correct, v_points_awarded, p_attempt_id, v_now
  );

  -- 10. Update classroom team score & accuracy
  v_new_completed := v_team.completed_challenges + CASE WHEN v_is_correct THEN 1 ELSE 0 END;

  UPDATE public.teams
  SET score = score + v_points_awarded,
      completed_challenges = v_new_completed,
      accuracy = CASE
        WHEN (v_new_completed + CASE WHEN v_is_correct THEN 0 ELSE 1 END) > 0
        THEN round((v_new_completed::numeric / (v_new_completed + CASE WHEN v_is_correct THEN 0 ELSE 1 END)::numeric) * 100)
        ELSE 100
      END
  WHERE id = v_team.id;

  IF v_is_correct THEN
    UPDATE public.classroom_sessions
    SET challenge_goal_progress = challenge_goal_progress + 1
    WHERE id = p_session_id;
  END IF;

  UPDATE public.session_participants
  SET individual_score = individual_score + v_points_awarded,
      answers_submitted = answers_submitted + 1,
      accuracy_pct = round(
        ((SELECT COUNT(*) FROM public.classroom_score_submissions s WHERE s.participant_id = v_part.id AND s.is_correct)::numeric
        / GREATEST(1, v_part.answers_submitted + 1)::numeric) * 100
      )
  WHERE id = v_part.id;

  -- 11. Authoritative Student XP & Attempt Completion (ONE atomic lifecycle)
  IF v_is_correct THEN
    UPDATE public.student_activity_attempts
    SET status = 'completed', updated_at = v_now
    WHERE id = p_attempt_id;

    -- Award XP strictly via ledger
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
    ) ON CONFLICT (student_id, completion_id) DO NOTHING;

    -- Atomically update lifetime profile points
    UPDATE public.profiles
    SET points = points + v_points_awarded,
        updated_at = v_now
    WHERE id = v_user_id;

    -- Record authoritative learning_activity entry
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
  ELSE
    -- Failed attempt: status = 'failed', 0 XP awarded, 0 points in profile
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
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'isCorrect', v_is_correct,
    'pointsAwarded', v_points_awarded,
    'xpAwarded', v_points_awarded,
    'teamScore', v_team.score + v_points_awarded,
    'challengeGoalProgress', v_session.challenge_goal_progress + (CASE WHEN v_is_correct THEN 1 ELSE 0 END),
    'attemptId', p_attempt_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_classroom_score(UUID, team_code, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_classroom_score(UUID, team_code, TEXT, TEXT, TEXT, UUID) TO authenticated;

-- ==============================================================================
-- 4. HARDENED COMPLETION ELIGIBILITY VALIDATION: record_learning_activity RPC
--    Strictly for solo activities; classroom attempts MUST use submit_classroom_score
--    Revalidates eligibility against recorded attempt mode (rejects transitions)
-- ==============================================================================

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
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to submit learning activity.');
  END IF;

  IF p_attempt_id IS NULL OR v_clean_answer = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Valid attempt ID and answer are required.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_user_id FOR UPDATE;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts can earn learning XP.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  -- Lock attempt row FOR UPDATE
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

  -- Revalidate activity registration & eligibility
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_attempt.activity_id AND module_id = v_attempt.module_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Registered activity definition not found.');
  END IF;

  -- Revalidate current eligibility against the attempt's permanently recorded mode
  IF v_attempt.mode = 'solo' THEN
    IF v_attempt.session_id IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Corrupted attempt: Solo attempt cannot reference a session.');
    END IF;
    IF v_prob.eligibility_mode = 'classroom' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity eligibility changed to classroom-only.');
    END IF;
  ELSIF v_attempt.mode = 'classroom' THEN
    -- Classroom attempts must be unified through submit_classroom_score
    RETURN jsonb_build_object('success', false, 'error', 'Classroom attempts must be submitted via submit_classroom_score.');
  ELSE
    RETURN jsonb_build_object('success', false, 'error', 'Attempt recorded with invalid mode.');
  END IF;

  -- Evaluate answer
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_prob.expected_answer)));
  v_xp_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_prob.points)) ELSE 0 END;

  IF v_is_correct THEN
    UPDATE public.student_activity_attempts
    SET status = 'completed', updated_at = v_now
    WHERE id = p_attempt_id;

    -- Award XP strictly via ledger
    INSERT INTO public.xp_award_ledger (
      student_id, completion_id, module_id, activity_id, xp_awarded, source, attempt_id
    ) VALUES (
      v_user_id,
      COALESCE(p_completion_id, p_attempt_id::text),
      v_prob.module_id,
      v_prob.id,
      v_xp_awarded,
      'activity',
      p_attempt_id
    ) ON CONFLICT (student_id, completion_id) DO NOTHING;

    -- Update lifetime profile points
    UPDATE public.profiles
    SET points = points + v_xp_awarded,
        updated_at = v_now
    WHERE id = v_user_id;

    INSERT INTO public.learning_activity (
      user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
    ) VALUES (
      v_user_id,
      v_prob.module_id,
      v_prob.title,
      v_prob.title,
      100,
      100,
      v_xp_awarded,
      'solo',
      v_now
    );
  ELSE
    -- Failed solo attempt: status = 'failed', 0 XP
    UPDATE public.student_activity_attempts
    SET status = 'failed', updated_at = v_now
    WHERE id = p_attempt_id;

    INSERT INTO public.learning_activity (
      user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
    ) VALUES (
      v_user_id,
      v_prob.module_id,
      v_prob.title,
      v_prob.title,
      0,
      100,
      0,
      'solo',
      v_now
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'isCorrect', v_is_correct,
    'xpAwarded', v_xp_awarded,
    'score', CASE WHEN v_is_correct THEN 100 ELSE 0 END,
    'attemptId', p_attempt_id,
    'mode', 'solo',
    'totalPoints', v_profile.points + v_xp_awarded
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) TO authenticated;

-- ==============================================================================
-- 5. AUTHORITATIVE PROGRESS METRICS RPC: get_student_progress_summary
--    Strict ledger-derived lifetime points; separates attempted, completed, failed
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_student_progress_summary()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_attempted INT;
  v_completed INT;
  v_failed INT;
  v_points BIGINT;
  v_estimated_mins INT;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  -- Lifetime points strictly calculated from ledger
  SELECT COALESCE(SUM(xp_awarded), 0) INTO v_points
  FROM public.xp_award_ledger
  WHERE student_id = v_user_id;

  -- Attempted challenges count: all attempts ever issued for this student
  SELECT COUNT(*) INTO v_attempted
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id;

  -- Completed challenges count: successful completed attempts
  SELECT COUNT(*) INTO v_completed
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id AND status = 'completed';

  -- Failed challenges count: attempts marked failed
  SELECT COUNT(*) INTO v_failed
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id AND status = 'failed';

  -- Estimated learning time: 5 minutes per completed challenge
  v_estimated_mins := v_completed * 5;

  RETURN jsonb_build_object(
    'success', true,
    'totalChallengesAttempted', v_attempted,
    'totalChallengesCompleted', v_completed,
    'totalChallengesFailed', v_failed,
    'totalPoints', v_points,
    'estimatedLearningMinutes', v_estimated_mins,
    'isEstimated', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_progress_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_progress_summary() TO authenticated;
