-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125090000_phase_1_1_2_3_2_explicit_activity_mode_and_scoring_consistency.sql
-- Phase 1.1.2.3.2: Explicit Activity Mode Enforcement, Scoring Harmonization & Attempt Limit Consistency
-- Forward-only migration. Preserves all historical migrations & student progress.
-- ==============================================================================

-- ==============================================================================
-- 1. COMPLETE ACTIVITY REGISTRY CLASSIFICATION
-- Audit every existing classroom_problems record and explicitly classify each:
-- - The 7 multiplayer team challenges: 'classroom'
-- - The solo practice challenges: 'solo'
-- ==============================================================================

-- Ensure eligibility_mode column exists
ALTER TABLE public.classroom_problems
  ADD COLUMN IF NOT EXISTS eligibility_mode TEXT NOT NULL DEFAULT 'both'
  CHECK (eligibility_mode IN ('solo', 'classroom', 'both'));

-- Explicitly classify the 7 canonical multiplayer challenges as classroom-only
UPDATE public.classroom_problems
SET eligibility_mode = 'classroom'
WHERE id IN (
  'fraction-team-1',
  'grid-collab-1',
  'symmetry-team-1',
  'optics-pred-1',
  'abacus-relay-1',
  'coord-def-1',
  'numline-race-1'
);

-- Explicitly classify solo activities as solo-only
UPDATE public.classroom_problems
SET eligibility_mode = 'solo'
WHERE id IN (
  'fraction-solo-1',
  'symmetry-solo-1',
  'optics-solo-1',
  'abacus-solo-1'
);

-- Explicitly insert any remaining registered curriculum activities with exact classification
INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
VALUES
  ('fraction-team-1', 'fraction-zirna', 'Collaborative Fraction Division (1/4)', '4:1', 100, 3, 'classroom'),
  ('grid-collab-1', 'fraction-grid', 'Collaborative Grid Challenge (75% Target)', '75', 100, 3, 'classroom'),
  ('symmetry-team-1', 'symmetry-match', 'Team Symmetry Reflection', '1,3,4,6,11', 100, 3, 'classroom'),
  ('optics-pred-1', 'optics-lab', 'Biconvex Lens at 2f Prediction', '30', 100, 3, 'classroom'),
  ('abacus-relay-1', 'abacus-math', 'Abacus Three-Stage Relay (348 + 275)', '623', 100, 3, 'classroom'),
  ('coord-def-1', 'coordinate-defense', 'Quadrant II Artillery Defense (-4, +6)', '-4,6', 100, 3, 'classroom'),
  ('numline-race-1', 'number-line-cruiser', 'Signed Integer Team Race (-3 + 8 - 4)', '1', 100, 3, 'classroom'),
  ('fraction-solo-1', 'fraction-zirna', 'Solo Pizza Fraction (1/2)', '2:1', 100, 3, 'solo'),
  ('symmetry-solo-1', 'symmetry-match', 'Solo Symmetry Mirror', '1,2', 100, 3, 'solo'),
  ('optics-solo-1', 'optics-lab', 'Solo Optics Focal Check', '20', 100, 3, 'solo'),
  ('abacus-solo-1', 'abacus-math', 'Solo Abacus Counting', '50', 100, 3, 'solo')
ON CONFLICT (id) DO UPDATE SET
  eligibility_mode = EXCLUDED.eligibility_mode,
  expected_answer = EXCLUDED.expected_answer,
  points = EXCLUDED.points,
  module_id = EXCLUDED.module_id,
  title = EXCLUDED.title;

-- ==============================================================================
-- 2. HARDEN public.student_activity_attempts TABLE
-- ==============================================================================

ALTER TABLE public.student_activity_attempts
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'solo'
  CHECK (mode IN ('solo', 'classroom'));

-- Allow session-specific max_attempts to be NULL to fall back to problem-level max_attempts
ALTER TABLE public.classroom_session_problems
  ALTER COLUMN max_attempts DROP NOT NULL;

-- ==============================================================================
-- 3. EXPLICIT ACTIVITY MODE CONTRACT: issue_learning_attempt RPC
--    p_mode is MANDATORY ('solo' or 'classroom')
--    Validates requested mode against classroom_problems.eligibility_mode
--    Classroom mode requires valid active session, student membership, assigned problem
--    Applies COALESCE(session_max_attempts, global_max_attempts)
-- ==============================================================================

-- Drop previous 3-arg overload to avoid ambiguity
DROP FUNCTION IF EXISTS public.issue_learning_attempt(TEXT, TEXT, UUID);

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

  -- 2. Verify active student identity
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_user_id FOR UPDATE;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts may request rewardable attempts.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  -- 3. Fetch registered problem definition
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

    -- Validate active classroom session
    SELECT * INTO v_sess
    FROM public.classroom_sessions
    WHERE id = p_session_id AND status = 'active';

    IF NOT FOUND OR v_sess.module_id != v_clean_module THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom session is not active for this module.');
    END IF;

    IF NOT public.is_session_member(p_session_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Caller is not an active participant in this classroom session.');
    END IF;

    -- Validate session-specific problem assignment
    SELECT * INTO v_sess_prob
    FROM public.classroom_session_problems
    WHERE session_id = p_session_id AND problem_id = v_clean_activity;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity is not assigned to this classroom session.');
    END IF;

    -- Session attempt limit precedence: COALESCE(session_max_attempts, global_max_attempts)
    v_max_attempts := COALESCE(v_sess_prob.max_attempts, v_prob.max_attempts);
  END IF;

  -- Expire stale issued attempts for this student + activity + session + mode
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

-- ==============================================================================
-- 4. COMPLETION REVALIDATION & SCORING CONSISTENCY: record_learning_activity RPC
--    Revalidates mode, session active, membership, assignment, and attempt limits
--    Atomically records to xp_award_ledger, learning_activity, and profile points
--    Failed attempts record status = 'failed' with 0 XP and NEVER increment completed counts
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
  v_effective_max_attempts INT;
  v_attempt_usage_count INT;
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

  -- Revalidate activity registration
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_attempt.activity_id AND module_id = v_attempt.module_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Registered activity definition not found.');
  END IF;

  v_effective_max_attempts := v_prob.max_attempts;

  -- Revalidate mode-specific constraints at completion time
  IF v_attempt.mode = 'solo' THEN
    IF v_attempt.session_id IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Corrupted attempt: Solo attempt cannot reference a session.');
    END IF;
    IF v_prob.eligibility_mode = 'classroom' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity eligibility changed to classroom-only.');
    END IF;
  ELSIF v_attempt.mode = 'classroom' THEN
    IF v_attempt.session_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Corrupted attempt: Classroom attempt missing session.');
    END IF;

    -- Revalidate session is still active
    SELECT * INTO v_sess
    FROM public.classroom_sessions
    WHERE id = v_attempt.session_id AND status = 'active';

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom session is no longer active for this attempt.');
    END IF;

    -- Revalidate caller is still an active participant
    IF NOT public.is_session_member(v_attempt.session_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Caller is no longer an active participant in this classroom session.');
    END IF;

    -- Revalidate problem is still assigned to session
    SELECT * INTO v_sess_prob
    FROM public.classroom_session_problems
    WHERE session_id = v_attempt.session_id AND problem_id = v_attempt.activity_id;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity is no longer assigned to this classroom session.');
    END IF;

    -- Re-evaluate attempt limits with precedence: COALESCE(session_max_attempts, global_max_attempts)
    v_effective_max_attempts := COALESCE(v_sess_prob.max_attempts, v_prob.max_attempts);

    SELECT COUNT(*) INTO v_attempt_usage_count
    FROM public.student_activity_attempts
    WHERE student_id = v_user_id
      AND activity_id = v_attempt.activity_id
      AND session_id = v_attempt.session_id
      AND mode = 'classroom';

    IF v_attempt_usage_count > v_effective_max_attempts THEN
      RETURN jsonb_build_object('success', false, 'error', 'Session attempt limit exceeded for this activity.');
    END IF;
  ELSE
    RETURN jsonb_build_object('success', false, 'error', 'Invalid attempt mode.');
  END IF;

  v_clean_completion := COALESCE(NULLIF(trim(COALESCE(p_completion_id, '')), ''), 'att_' || p_attempt_id::text);
  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger
    WHERE student_id = v_user_id AND (attempt_id = p_attempt_id OR completion_id = v_clean_completion)
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate XP award rejected.');
  END IF;

  v_is_correct := (lower(v_clean_answer) = lower(trim(v_prob.expected_answer)));
  v_xp_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(200, v_prob.points)) ELSE 0 END;

  IF NOT v_is_correct THEN
    -- Record incorrect attempt: status = 'failed', score = 0, points_earned = 0
    -- NEVER increments daily challenges, minutes, profile points, or unlocks achievements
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
      CASE WHEN v_attempt.mode = 'classroom' THEN 'classroom' ELSE 'fractions' END,
      v_now
    ) RETURNING id INTO v_act_id;

    RETURN jsonb_build_object(
      'success', true,
      'attemptId', p_attempt_id,
      'activityId', v_act_id,
      'isCorrect', false,
      'score', 0,
      'xpAwarded', 0,
      'totalPoints', v_profile.points,
      'mode', v_attempt.mode
    );
  END IF;

  -- Correct completion: atomically finalize attempt, ledger, activity log, daily streak, points, achievements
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
    v_user_id, p_attempt_id, v_clean_completion, v_attempt.module_id, v_attempt.activity_id, v_xp_awarded,
    CASE WHEN v_attempt.mode = 'classroom' THEN 'classroom' ELSE 'activity' END,
    v_now
  );

  INSERT INTO public.learning_activity (
    user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
  ) VALUES (
    v_user_id, v_attempt.module_id, v_attempt.module_id, v_prob.title, 100, 100, v_xp_awarded,
    CASE WHEN v_attempt.mode = 'classroom' THEN 'classroom' ELSE 'fractions' END,
    v_now
  ) RETURNING id INTO v_act_id;

  -- Only correct completions increment challenges_count and estimated learning minutes (5 min increment)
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
    'totalPoints', v_profile.points + v_xp_awarded,
    'mode', v_attempt.mode
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_learning_activity(UUID, TEXT, TEXT) TO authenticated;

-- ==============================================================================
-- 5. PROGRESS METRICS CLOSURE: get_student_progress_summary RPC
--    Computes total attempts issued, successful completions, failed attempts,
--    total XP reconciled strictly with xp_award_ledger, and bounded learning minutes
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
  v_total_failed INT := 0;
  v_total_xp INT := 0;
  v_estimated_minutes INT := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_user_id;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Active student profile required.');
  END IF;

  -- 1. Total attempts issued
  SELECT COUNT(*) INTO v_total_attempted
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id;

  -- 2. Successful completions (score > 0 and status = 'completed')
  SELECT COUNT(*) INTO v_total_completed
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id AND status = 'completed';

  -- 3. Failed attempts
  SELECT COUNT(*) INTO v_total_failed
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id AND status = 'failed';

  -- 4. Total XP reconciled with xp_award_ledger
  SELECT COALESCE(SUM(xp_awarded), 0) INTO v_total_xp
  FROM public.xp_award_ledger
  WHERE student_id = v_user_id;

  -- 5. Estimated learning minutes: 5 minutes per successful completion
  v_estimated_minutes := v_total_completed * 5;

  RETURN jsonb_build_object(
    'success', true,
    'userId', v_user_id,
    'totalChallengesAttempted', v_total_attempted,
    'totalChallengesCompleted', v_total_completed,
    'totalChallengesFailed', v_total_failed,
    'totalPoints', v_total_xp,
    'profilePoints', v_profile.points,
    'estimatedLearningMinutes', v_estimated_minutes,
    'isEstimated', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_progress_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_progress_summary() TO authenticated;
