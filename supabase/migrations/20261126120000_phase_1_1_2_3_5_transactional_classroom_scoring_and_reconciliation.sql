-- ==============================================================================
-- PHASE 1.1.2.3.5: Transactional Classroom Scoring, XP Reconciliation & Idempotency
-- Migration: 20261126120000_phase_1_1_2_3_5_transactional_classroom_scoring_and_reconciliation.sql
-- ==============================================================================

-- 1. Ensure unique index on classroom_score_submissions (attempt_id)
-- Guarantees at database index level that each canonical attempt can have at most one submission
CREATE UNIQUE INDEX IF NOT EXISTS uq_classroom_score_submissions_attempt
  ON public.classroom_score_submissions (attempt_id)
  WHERE attempt_id IS NOT NULL;

-- 2. Full Platform-Wide Historical XP Reconciliation
-- Reconciles EVERY profile (not just points > 0) with xp_award_ledger
-- Supports positive and negative administrative adjustments within schema bounds [-500, 200]
DO $$
DECLARE
  r RECORD;
  v_ledger_sum INTEGER;
  v_diff INTEGER;
  v_chunk INTEGER;
  v_step INTEGER;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  FOR r IN SELECT id, points FROM public.profiles LOOP
    SELECT COALESCE(SUM(xp_awarded), 0)::INTEGER
    INTO v_ledger_sum
    FROM public.xp_award_ledger
    WHERE student_id = r.id;

    v_diff := r.points - v_ledger_sum;
    v_step := 0;

    -- Positive adjustment: Profile points exceed ledger sum (e.g. historical unbacked points)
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
        'reconciliation-pos-' || r.id || '-' || v_step || '-' || extract(epoch from v_now)::text,
        'system',
        'historical-reconciliation',
        v_chunk,
        'admin_adjustment'
      ) ON CONFLICT DO NOTHING;
      v_diff := v_diff - v_chunk;
    END LOOP;

    -- Negative adjustment: Ledger sum exceeds profile points (e.g. zero-point profiles with nonzero ledger)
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
        'reconciliation-neg-' || r.id || '-' || v_step || '-' || extract(epoch from v_now)::text,
        'system',
        'historical-reconciliation',
        v_chunk,
        'admin_adjustment'
      ) ON CONFLICT DO NOTHING;
      v_diff := v_diff - v_chunk;
    END LOOP;
  END LOOP;
END $$;

-- Verification assertion: Assert that EVERY profile's points strictly equals its ledger sum
DO $$
DECLARE
  v_mismatch RECORD;
BEGIN
  FOR v_mismatch IN
    SELECT p.id, p.points, COALESCE(SUM(l.xp_awarded), 0) AS ledger_sum
    FROM public.profiles p
    LEFT JOIN public.xp_award_ledger l ON l.student_id = p.id
    GROUP BY p.id, p.points
    HAVING p.points != COALESCE(SUM(l.xp_awarded), 0)
  LOOP
    RAISE EXCEPTION 'Reconciliation verification failed: Student % points (%) does not match ledger sum (%)',
      v_mismatch.id, v_mismatch.points, v_mismatch.ledger_sum;
  END LOOP;
END $$;

-- 3. Hardened, Fully Atomic submit_classroom_score()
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

  -- 2. Active student account and active student session verification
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

  -- 3. Canonical server-issued attempt ID is mandatory
  IF p_attempt_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authoritative learning attempt ID is required for score submission.');
  END IF;

  -- 4. Session status and participant team membership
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

  -- 5. Submission idempotency check (reject duplicate submission_id in this session before attempt status)
  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE session_id = p_session_id AND participant_id = v_part.id AND submission_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate submission rejected.');
  END IF;

  -- 6. Lock attempt row FOR UPDATE and check attempt status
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

  -- 7. Upfront Idempotency & Conflict Checks (Zero Side-Effects)
  -- Check 7a: Attempt has already produced a classroom score submission
  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE attempt_id = p_attempt_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Classroom submission conflict: Attempt already submitted.');
  END IF;

  -- Check 7b: Attempt has already produced an XP award in the ledger
  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger
    WHERE attempt_id = p_attempt_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded for this attempt.');
  END IF;

  -- Check 7c: Completion ID already used in XP award ledger by this student (e.g. cross-session reuse)
  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger
    WHERE student_id = v_user_id AND completion_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded with this submission ID.');
  END IF;

  -- 8. Direct problem registry & assignment validation
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_clean_problem_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Registered activity definition not found.');
  END IF;

  IF v_prob.eligibility_mode = 'solo' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in solo mode.');
  END IF;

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

  -- 9. Attempt limit enforcement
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

  -- 10. Authoritative answer evaluation
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_sess_prob.expected_answer)));
  v_points_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_sess_prob.points)) ELSE 0 END;

  -- 11. ATOMIC TRANSACTIONAL MUTATION BLOCK
  -- Any unique violation or failure inside this block automatically triggers ROLLBACK TO SAVEPOINT
  BEGIN
    -- 11a. Award XP strictly via ledger FIRST if correct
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

      -- Mark attempt completed
      UPDATE public.student_activity_attempts
      SET status = 'completed', updated_at = v_now
      WHERE id = p_attempt_id;

      -- Atomically update lifetime profile points
      UPDATE public.profiles
      SET points = points + v_points_awarded,
          updated_at = v_now
      WHERE id = v_user_id;

      -- Record authoritative learning_activity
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

      -- Increment classroom session challenge goal progress
      UPDATE public.classroom_sessions
      SET challenge_goal_progress = challenge_goal_progress + 1
      WHERE id = p_session_id;

      v_new_completed := v_team.completed_challenges + 1;
    ELSE
      -- Incorrect submission: marked as failed attempt, 0 XP, 0 points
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

    -- 11b. Record submission audit
    INSERT INTO public.classroom_score_submissions (
      session_id, participant_id, user_id, submission_id, problem_id,
      submitted_answer, is_correct, points_awarded, attempt_id, created_at
    ) VALUES (
      p_session_id, v_part.id, v_user_id, v_clean_submission_id, v_clean_problem_id,
      v_clean_answer, v_is_correct, v_points_awarded, p_attempt_id, v_now
    );

    -- 11c. Recompute team accuracy from submission history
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

    -- 11d. Update participant individual score and accuracy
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
      -- Automatic ROLLBACK TO SAVEPOINT occurs here:
      -- No submission record, no team score, no participant score, no session progress, no XP, no attempt mutation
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

-- 4. Hardened, Fully Atomic record_learning_activity()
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

  -- Upfront idempotency checks
  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger WHERE attempt_id = p_attempt_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded for this attempt.');
  END IF;

  IF p_completion_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.xp_award_ledger WHERE student_id = v_user_id AND completion_id = p_completion_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'XP ledger conflict: Award already recorded with this completion ID.');
  END IF;

  -- Revalidate activity registration & eligibility
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_attempt.activity_id AND module_id = v_attempt.module_id;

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

  -- Evaluate answer
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_prob.expected_answer)));
  v_xp_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_prob.points)) ELSE 0 END;

  BEGIN
    IF v_is_correct THEN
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

  EXCEPTION
    WHEN unique_violation THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'XP ledger conflict: Award already recorded or duplicate completion rejected.',
        'pointsAwarded', 0,
        'xpAwarded', 0,
        'attemptId', p_attempt_id
      );
  END;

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
