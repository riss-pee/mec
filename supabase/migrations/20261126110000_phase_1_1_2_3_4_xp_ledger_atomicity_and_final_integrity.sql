-- ==============================================================================
-- PHASE 1.1.2.3.4: XP Ledger Atomicity, Direct Module Validation & Score Consistency
-- Migration: 20261126110000_phase_1_1_2_3_4_xp_ledger_atomicity_and_final_integrity.sql
-- ==============================================================================

-- 1. Ensure profiles.points default is 0 for newly created profiles
ALTER TABLE public.profiles
  ALTER COLUMN points SET DEFAULT 0;

-- 2. Add attempt_id to classroom_score_submissions if not already present
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'classroom_score_submissions'
      AND column_name = 'attempt_id'
  ) THEN
    ALTER TABLE public.classroom_score_submissions
      ADD COLUMN attempt_id UUID REFERENCES public.student_activity_attempts(id) ON DELETE SET NULL;
  END IF;
END $$;

-- 3. Add unique constraint or index on (student_id, attempt_id) in xp_award_ledger
CREATE UNIQUE INDEX IF NOT EXISTS uq_xp_award_ledger_student_attempt
  ON public.xp_award_ledger (student_id, attempt_id)
  WHERE attempt_id IS NOT NULL;

-- 4. Reconcile any existing profiles.points discrepancies with xp_award_ledger
DO $$
DECLARE
  r RECORD;
  v_ledger_sum INTEGER;
  v_diff INTEGER;
BEGIN
  FOR r IN SELECT id, points FROM public.profiles WHERE points > 0 LOOP
    SELECT COALESCE(SUM(xp_awarded), 0)::INTEGER
    INTO v_ledger_sum
    FROM public.xp_award_ledger
    WHERE student_id = r.id;

    IF v_ledger_sum != r.points THEN
      v_diff := r.points - v_ledger_sum;
      INSERT INTO public.xp_award_ledger (
        student_id,
        completion_id,
        module_id,
        activity_id,
        xp_awarded,
        source
      ) VALUES (
        r.id,
        'historical-reconciliation-' || r.id || '-' || extract(epoch from clock_timestamp())::text,
        'system',
        'historical-reconciliation',
        v_diff,
        'admin_adjustment'
      ) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
END $$;

-- 5. Hardened submit_classroom_score()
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

  -- 2. Canonical server-issued attempt ID is mandatory
  IF p_attempt_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authoritative learning attempt ID is required for score submission.');
  END IF;

  -- 3. Session status and membership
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

  -- 4. Submission idempotency check (reject duplicate submission_id before attempt status)
  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE session_id = p_session_id AND participant_id = v_part.id AND submission_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate submission rejected.');
  END IF;

  -- 5. Lock attempt row FOR UPDATE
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

  IF v_attempt.module_id != v_session.module_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Attempt was issued for a different module.');
  END IF;

  -- 6. Direct problem registry & assignment validation
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_clean_problem_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Registered activity definition not found.');
  END IF;

  IF v_prob.eligibility_mode = 'solo' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in solo mode.');
  END IF;

  -- Direct cross-module check
  IF v_prob.module_id != v_session.module_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Problem does not belong to this session module.');
  END IF;

  SELECT * INTO v_sess_prob
  FROM public.classroom_session_problems
  WHERE session_id = p_session_id AND problem_id = v_clean_problem_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Problem is not assigned to this classroom session.');
  END IF;

  IF v_sess_prob.module_id IS NULL OR v_sess_prob.module_id != v_session.module_id OR v_sess_prob.module_id != v_prob.module_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Assignment module metadata is invalid or inconsistent with session module.');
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

  -- 8. Authoritative answer evaluation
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

  -- 10. Recompute team accuracy from classroom_score_submissions history
  SELECT COUNT(*), COUNT(*) FILTER (WHERE s.is_correct)
  INTO v_team_total_subs, v_team_correct_subs
  FROM public.classroom_score_submissions s
  JOIN public.session_participants p ON s.participant_id = p.id
  WHERE s.session_id = p_session_id AND p.team_id = p_team_id;

  v_team_accuracy := CASE
    WHEN v_team_total_subs > 0 THEN round((v_team_correct_subs::numeric / v_team_total_subs::numeric) * 100)
    ELSE 100
  END;

  v_new_completed := v_team.completed_challenges + CASE WHEN v_is_correct THEN 1 ELSE 0 END;

  UPDATE public.teams
  SET score = score + v_points_awarded,
      completed_challenges = v_new_completed,
      accuracy = v_team_accuracy
  WHERE session_id = p_session_id AND team_id = p_team_id;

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
    -- Award XP strictly via ledger FIRST with unique conflict handling
    BEGIN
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
      ) ON CONFLICT (student_id, completion_id) DO NOTHING
      RETURNING id INTO v_ledger_id;
    EXCEPTION
      WHEN unique_violation THEN
        v_ledger_id := NULL;
    END;

    IF v_ledger_id IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'XP ledger conflict: Award already recorded or duplicate completion rejected.',
        'pointsAwarded', 0,
        'xpAwarded', 0,
        'teamScore', v_team.score,
        'teamAccuracy', v_team_accuracy,
        'attemptId', p_attempt_id
      );
    END IF;

    -- Update attempt status
    UPDATE public.student_activity_attempts
    SET status = 'completed', updated_at = v_now
    WHERE id = p_attempt_id;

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
    'teamAccuracy', v_team_accuracy,
    'challengeGoalProgress', v_session.challenge_goal_progress + (CASE WHEN v_is_correct THEN 1 ELSE 0 END),
    'attemptId', p_attempt_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_classroom_score(UUID, team_code, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_classroom_score(UUID, team_code, TEXT, TEXT, TEXT, UUID) TO authenticated;

-- 6. Hardened record_learning_activity()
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
  v_ledger_id UUID;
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

  -- Revalidate current eligibility against permanently recorded attempt mode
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

  -- Evaluate answer
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_prob.expected_answer)));
  v_xp_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_prob.points)) ELSE 0 END;

  IF v_is_correct THEN
    -- Award XP strictly via ledger FIRST with unique violation handling
    BEGIN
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
      ) ON CONFLICT (student_id, completion_id) DO NOTHING
      RETURNING id INTO v_ledger_id;
    EXCEPTION
      WHEN unique_violation THEN
        v_ledger_id := NULL;
    END;

    IF v_ledger_id IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'XP ledger conflict: Award already recorded or duplicate completion rejected.',
        'pointsAwarded', 0,
        'xpAwarded', 0,
        'attemptId', p_attempt_id
      );
    END IF;

    -- Update attempt status
    UPDATE public.student_activity_attempts
    SET status = 'completed', updated_at = v_now
    WHERE id = p_attempt_id;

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
    'pointsAwarded', v_xp_awarded,
    'xpAwarded', v_xp_awarded,
    'attemptId', p_attempt_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) TO authenticated;
