-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125080000_phase_1_1_2_3_1_classroom_activity_and_progress_closure.sql
-- Phase 1.1.2.3.1: Classroom Activity Authorization & Progress Metrics Closure
-- Forward-only migration. Preserves all historical migrations & student progress.
-- ==============================================================================

-- ==============================================================================
-- 1. CRITICAL-01: ACTIVITY ELIGIBILITY MODEL (SOLO vs CLASSROOM vs BOTH)
-- ==============================================================================

-- Add eligibility_mode column to classroom_problems
ALTER TABLE public.classroom_problems
  ADD COLUMN IF NOT EXISTS eligibility_mode TEXT NOT NULL DEFAULT 'both'
  CHECK (eligibility_mode IN ('solo', 'classroom', 'both'));

-- Add solo activities for standard practice
INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, eligibility_mode)
VALUES
  ('fraction-solo-1', 'fraction-zirna', 'Solo Pizza Fraction (1/2)', '2:1', 100, 'solo'),
  ('symmetry-solo-1', 'symmetry-match', 'Solo Symmetry Mirror', '1,2', 100, 'solo'),
  ('optics-solo-1', 'optics-lab', 'Solo Optics Focal Check', '20', 100, 'solo'),
  ('abacus-solo-1', 'abacus-math', 'Solo Abacus Counting', '50', 100, 'solo')
ON CONFLICT (id) DO UPDATE SET
  eligibility_mode = EXCLUDED.eligibility_mode;

-- Add mode column to student_activity_attempts for explicit lifecycle tracking
ALTER TABLE public.student_activity_attempts
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'solo'
  CHECK (mode IN ('solo', 'classroom'));

-- ==============================================================================
-- 2. CRITICAL-01 & CRITICAL-02: HARDEN issue_learning_attempt
--    - Enforce eligibility mode constraints (classroom requires active session)
--    - Enforce session-specific attempt limits from classroom_session_problems
--    - Revalidate student membership and session status
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.issue_learning_attempt(
  p_module_id TEXT,
  p_activity_id TEXT,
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
  v_target_mode TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to start a learning attempt.');
  END IF;

  -- Lock profile row to serialize concurrent attempt issuance
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_user_id FOR UPDATE;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts may request rewardable attempts.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_clean_activity AND module_id = v_clean_module;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Activity is not registered for this module.');
  END IF;

  -- CRITICAL-01: Activity eligibility mode enforcement
  IF v_prob.eligibility_mode = 'classroom' AND p_session_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'This activity requires an active classroom session.');
  END IF;

  IF v_prob.eligibility_mode = 'solo' AND p_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'This activity can only be taken in solo mode.');
  END IF;

  v_target_mode := CASE WHEN p_session_id IS NOT NULL THEN 'classroom' ELSE 'solo' END;
  v_max_attempts := v_prob.max_attempts;

  -- If classroom session specified, validate session, module, membership, and assignment
  IF p_session_id IS NOT NULL THEN
    SELECT * INTO v_sess FROM public.classroom_sessions WHERE id = p_session_id AND status = 'active';
    IF NOT FOUND OR v_sess.module_id != v_clean_module THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom session is not active for this module.');
    END IF;

    IF NOT public.is_session_member(p_session_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Caller is not an active participant in this classroom session.');
    END IF;

    -- CRITICAL-02: Fetch session-specific problem configuration and override attempt limit
    SELECT * INTO v_sess_prob
    FROM public.classroom_session_problems
    WHERE session_id = p_session_id AND problem_id = v_clean_activity;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity is not assigned to this classroom session.');
    END IF;

    -- Session-specific max_attempts takes precedence over global default
    v_max_attempts := COALESCE(v_sess_prob.max_attempts, v_prob.max_attempts);
  END IF;

  -- Expire stale issued attempts for this student+activity+session
  UPDATE public.student_activity_attempts
  SET status = 'expired', updated_at = v_now
  WHERE student_id = v_user_id
    AND activity_id = v_clean_activity
    AND session_id IS NOT DISTINCT FROM p_session_id
    AND status = 'issued'
    AND expires_at <= v_now;

  -- Reject if already completed for this round/solo scope (prevents unlimited XP replay)
  IF EXISTS (
    SELECT 1 FROM public.student_activity_attempts
    WHERE student_id = v_user_id
      AND activity_id = v_clean_activity
      AND session_id IS NOT DISTINCT FROM p_session_id
      AND status = 'completed'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Activity already completed for this round.');
  END IF;

  -- Return existing active unexpired issued attempt instead of minting unlimited attempts
  SELECT * INTO v_existing
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id
    AND activity_id = v_clean_activity
    AND session_id IS NOT DISTINCT FROM p_session_id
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

  -- Enforce max_attempts limit (using session-specific override if present)
  SELECT COUNT(*) INTO v_attempt_count
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id
    AND activity_id = v_clean_activity
    AND session_id IS NOT DISTINCT FROM p_session_id;

  IF v_attempt_count >= v_max_attempts THEN
    RETURN jsonb_build_object('success', false, 'error', 'Maximum attempt limit reached for this activity.');
  END IF;

  v_expires := v_now + make_interval(mins => v_prob.attempt_ttl_minutes);

  INSERT INTO public.student_activity_attempts (
    student_id, activity_id, module_id, session_id, status, mode, attempt_number, issued_at, expires_at
  ) VALUES (
    v_user_id, v_clean_activity, v_clean_module, p_session_id, 'issued', v_target_mode, v_attempt_count + 1, v_now, v_expires
  )
  RETURNING id INTO v_attempt_id;

  RETURN jsonb_build_object(
    'success', true,
    'attemptId', v_attempt_id,
    'expiresAt', v_expires,
    'attemptNumber', v_attempt_count + 1,
    'maxAttempts', v_max_attempts,
    'mode', v_target_mode
  );
END;
$$;

REVOKE ALL ON FUNCTION public.issue_learning_attempt(TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_learning_attempt(TEXT, TEXT, UUID) TO authenticated;

-- ==============================================================================
-- 3. CRITICAL-02 & CRITICAL-03: HARDEN record_learning_activity
--    - Revalidate session state at completion time
--    - Revalidate participant membership at completion time
--    - Revalidate problem assignment & session-specific attempt limits
--    - Harmonize scoring: failed answer records 0 XP, failed attempt, 0 completed challenges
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
  v_sess RECORD;
  v_sess_prob RECORD;
  v_session_max_attempts INT;
  v_attempts_count INT;
  v_is_correct BOOLEAN;
  v_xp_awarded INT;
  v_clean_answer TEXT := trim(COALESCE(p_answer, ''));
  v_clean_completion TEXT;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_today DATE := (timezone('utc'::text, now()))::date;
  v_act_id UUID;
  v_mod_count INT;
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

  -- Lock attempt row FOR UPDATE to serialize concurrent submissions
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

  -- Revalidate classroom session if attempt was bound to one
  IF v_attempt.session_id IS NOT NULL THEN
    SELECT * INTO v_sess
    FROM public.classroom_sessions
    WHERE id = v_attempt.session_id AND status = 'active';

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom session is no longer active for this attempt.');
    END IF;

    IF NOT public.is_session_member(v_attempt.session_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Caller is no longer an active participant in this classroom session.');
    END IF;

    SELECT * INTO v_sess_prob
    FROM public.classroom_session_problems
    WHERE session_id = v_attempt.session_id AND problem_id = v_attempt.activity_id;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity is no longer assigned to this classroom session.');
    END IF;

    v_session_max_attempts := v_sess_prob.max_attempts;
    SELECT COUNT(*) INTO v_attempts_count
    FROM public.student_activity_attempts
    WHERE student_id = v_user_id
      AND activity_id = v_attempt.activity_id
      AND session_id = v_attempt.session_id;

    IF v_attempts_count > v_session_max_attempts THEN
      RETURN jsonb_build_object('success', false, 'error', 'Session attempt limit exceeded for this activity.');
    END IF;
  END IF;

  v_clean_completion := COALESCE(NULLIF(trim(COALESCE(p_completion_id, '')), ''), 'att_' || p_attempt_id::text);
  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger
    WHERE student_id = v_user_id AND (attempt_id = p_attempt_id OR completion_id = v_clean_completion)
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate XP award rejected.');
  END IF;

  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_attempt.activity_id AND module_id = v_attempt.module_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Registered activity definition not found.');
  END IF;

  v_is_correct := (lower(v_clean_answer) = lower(trim(v_prob.expected_answer)));
  v_xp_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(200, v_prob.points)) ELSE 0 END;

  IF NOT v_is_correct THEN
    -- Record incorrect attempt: status='failed', score=0, points_earned=0.
    -- Does NOT increment daily challenges_count, daily minutes_spent, profile learning minutes, or achievements.
    UPDATE public.student_activity_attempts
    SET status = 'failed',
        submitted_at = v_now,
        is_correct = false,
        xp_awarded = 0,
        updated_at = v_now
    WHERE id = p_attempt_id;

    INSERT INTO public.learning_activity (
      user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
    ) VALUES (
      v_user_id, v_attempt.module_id, v_attempt.module_id, v_prob.title || ' (Attempt)', 0, 100, 0,
      CASE WHEN v_attempt.session_id IS NOT NULL THEN 'classroom' ELSE 'fractions' END,
      v_now
    ) RETURNING id INTO v_act_id;

    RETURN jsonb_build_object(
      'success', true,
      'attemptId', p_attempt_id,
      'activityId', v_act_id,
      'isCorrect', false,
      'score', 0,
      'xpAwarded', 0,
      'totalPoints', v_profile.points
    );
  END IF;

  -- Correct completion: atomically finalize attempt, ledger, activity log, daily streak, points, and achievements
  UPDATE public.student_activity_attempts
  SET status = 'completed',
      submitted_at = v_now,
      completed_at = v_now,
      is_correct = true,
      xp_awarded = v_xp_awarded,
      updated_at = v_now
  WHERE id = p_attempt_id;

  INSERT INTO public.xp_award_ledger (
    student_id, attempt_id, completion_id, module_id, activity_id, xp_awarded, source, created_at
  ) VALUES (
    v_user_id, p_attempt_id, v_clean_completion, v_attempt.module_id, v_attempt.activity_id, v_xp_awarded, 'activity', v_now
  );

  INSERT INTO public.learning_activity (
    user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
  ) VALUES (
    v_user_id, v_attempt.module_id, v_attempt.module_id, v_prob.title, 100, 100, v_xp_awarded,
    CASE WHEN v_attempt.session_id IS NOT NULL THEN 'classroom' ELSE 'fractions' END,
    v_now
  ) RETURNING id INTO v_act_id;

  -- Only completed activities increment challenges_count and estimated learning minutes (5 min increment)
  INSERT INTO public.daily_activity (user_id, activity_date, challenges_count, minutes_spent)
  VALUES (v_user_id, v_today, 1, 5)
  ON CONFLICT (user_id, activity_date) DO UPDATE SET
    challenges_count = daily_activity.challenges_count + 1,
    minutes_spent = daily_activity.minutes_spent + 5;

  UPDATE public.profiles
  SET points = points + v_xp_awarded,
      total_learning_minutes = total_learning_minutes + 5,
      updated_at = v_now
  WHERE id = v_user_id;

  -- Server-side achievement evaluation
  INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
  VALUES (v_user_id, 'first-steps', 1, true, v_now)
  ON CONFLICT (user_id, achievement_id) DO NOTHING;

  SELECT COUNT(*) INTO v_mod_count
  FROM public.xp_award_ledger
  WHERE student_id = v_user_id AND module_id = v_attempt.module_id AND xp_awarded > 0;

  IF v_attempt.module_id = 'fraction-zirna' THEN
    INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
    VALUES (v_user_id, 'fraction-master', LEAST(5, v_mod_count), v_mod_count >= 5, CASE WHEN v_mod_count >= 5 THEN v_now ELSE NULL END)
    ON CONFLICT (user_id, achievement_id) DO UPDATE SET
      progress = LEAST(5, EXCLUDED.progress),
      is_unlocked = (user_achievements.is_unlocked OR EXCLUDED.is_unlocked),
      unlocked_at = COALESCE(user_achievements.unlocked_at, EXCLUDED.unlocked_at);
  ELSIF v_attempt.module_id = 'symmetry-match' THEN
    INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
    VALUES (v_user_id, 'geometry-explorer', LEAST(5, v_mod_count), v_mod_count >= 5, CASE WHEN v_mod_count >= 5 THEN v_now ELSE NULL END)
    ON CONFLICT (user_id, achievement_id) DO UPDATE SET
      progress = LEAST(5, EXCLUDED.progress),
      is_unlocked = (user_achievements.is_unlocked OR EXCLUDED.is_unlocked),
      unlocked_at = COALESCE(user_achievements.unlocked_at, EXCLUDED.unlocked_at);
  ELSIF v_attempt.module_id = 'optics-lab' THEN
    INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
    VALUES (v_user_id, 'physics-investigator', LEAST(5, v_mod_count), v_mod_count >= 5, CASE WHEN v_mod_count >= 5 THEN v_now ELSE NULL END)
    ON CONFLICT (user_id, achievement_id) DO UPDATE SET
      progress = LEAST(5, EXCLUDED.progress),
      is_unlocked = (user_achievements.is_unlocked OR EXCLUDED.is_unlocked),
      unlocked_at = COALESCE(user_achievements.unlocked_at, EXCLUDED.unlocked_at);
  ELSIF v_attempt.module_id = 'abacus-math' THEN
    INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
    VALUES (v_user_id, 'mental-math-champion', LEAST(5, v_mod_count), v_mod_count >= 5, CASE WHEN v_mod_count >= 5 THEN v_now ELSE NULL END)
    ON CONFLICT (user_id, achievement_id) DO UPDATE SET
      progress = LEAST(5, EXCLUDED.progress),
      is_unlocked = (user_achievements.is_unlocked OR EXCLUDED.is_unlocked),
      unlocked_at = COALESCE(user_achievements.unlocked_at, EXCLUDED.unlocked_at);
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'attemptId', p_attempt_id,
    'activityId', v_act_id,
    'isCorrect', true,
    'score', 100,
    'xpAwarded', v_xp_awarded,
    'totalPoints', v_profile.points + v_xp_awarded
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) TO authenticated;

-- ==============================================================================
-- 4. HIGH-01 & HIGH-02: AUTHORITATIVE STUDENT PROGRESS & METRICS AGGREGATION RPC
--    Disentangles total challenges attempted vs completed.
--    Reconciles total XP strictly with xp_award_ledger.
--    Calculates estimated learning time strictly from server ledger.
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
  v_profile RECORD;
  v_total_attempted INT := 0;
  v_total_completed INT := 0;
  v_total_xp INT := 0;
  v_estimated_minutes INT := 0;
  v_recent_activities JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_user_id;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Active student profile required.');
  END IF;

  -- 1. Total attempted challenges from student_activity_attempts
  SELECT COUNT(*) INTO v_total_attempted
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id;

  -- 2. Total completed challenges (only successful completions with score > 0 / completed status)
  SELECT COUNT(*) INTO v_total_completed
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id AND status = 'completed';

  -- 3. Total XP earned strictly from authoritative ledger
  SELECT COALESCE(SUM(xp_awarded), 0) INTO v_total_xp
  FROM public.xp_award_ledger
  WHERE student_id = v_user_id;

  -- 4. Estimated learning minutes: server-calculated based on completed challenges (5 min per completion)
  v_estimated_minutes := v_total_completed * 5;

  RETURN jsonb_build_object(
    'success', true,
    'userId', v_user_id,
    'totalChallengesAttempted', v_total_attempted,
    'totalChallengesCompleted', v_total_completed,
    'totalPoints', v_total_xp,
    'profilePoints', v_profile.points,
    'estimatedLearningMinutes', v_estimated_minutes,
    'isEstimated', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_progress_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_progress_summary() TO authenticated;
