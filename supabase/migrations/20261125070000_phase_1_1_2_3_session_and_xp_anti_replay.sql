-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125070000_phase_1_1_2_3_session_and_xp_anti_replay.sql
-- Phase 1.1.2.3: Session Authorization Closure, Legacy RPC Revocation & XP Anti-Replay
-- Forward-only migration. Preserves all historical migrations & student progress.
-- ==============================================================================

-- ==============================================================================
-- 1. CRITICAL-01: REMOVE LEGACY SESSION FALLBACK & HARDEN SESSION BINDING
-- ==============================================================================

-- Revoke all legacy unbound student_sessions rows safely
UPDATE public.student_sessions
SET revoked_at = timezone('utc'::text, now())
WHERE auth_session_id IS NULL AND revoked_at IS NULL;

-- Harden bind_student_auth_session: reject rebinding to a different Auth session,
-- reject revoked/expired/mismatched sessions, allow idempotent identical binding
CREATE OR REPLACE FUNCTION public.bind_student_auth_session(
  p_session_id UUID,
  p_student_id UUID,
  p_auth_session_id UUID
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sess RECORD;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF p_session_id IS NULL OR p_student_id IS NULL OR p_auth_session_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT * INTO v_sess
  FROM public.student_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_sess.student_id != p_student_id OR v_sess.revoked_at IS NOT NULL OR v_sess.expires_at <= v_now THEN
    RETURN false;
  END IF;

  IF v_sess.auth_session_id IS NOT NULL THEN
    IF v_sess.auth_session_id = p_auth_session_id THEN
      RETURN true;
    END IF;
    RAISE EXCEPTION 'Session is already bound to a different Auth session.';
  END IF;

  UPDATE public.student_sessions
  SET auth_session_id = p_auth_session_id
  WHERE id = p_session_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.bind_student_auth_session(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_student_auth_session(UUID, UUID, UUID) TO service_role;

-- Strict per-session authorization: ONLY exact auth_session_id match (zero legacy fallback)
CREATE OR REPLACE FUNCTION public.has_active_student_session(p_student_id UUID)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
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

-- Strict current-session revocation: ONLY exact auth_session_id match (zero legacy fallback)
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
  SET revoked_at = timezone('utc'::text, now())
  WHERE student_id = auth.uid()
    AND auth_session_id IS NOT NULL
    AND auth_session_id = v_jwt_session_id
    AND revoked_at IS NULL;

  RETURN FOUND;
END;
$$;

-- ==============================================================================
-- 2. CRITICAL-02: REVOKE LEGACY PUBLIC SESSION RPC PERMISSIONS
-- ==============================================================================

REVOKE ALL ON FUNCTION public.authenticate_student(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authenticate_student(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.issue_student_session(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_student_session(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.verify_student_session(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_student_session(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_student_session(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_student_session(TEXT) TO service_role;

-- ==============================================================================
-- 3. CRITICAL-03 & SEC 5-6: SERVER-CONTROLLED ACTIVITY ATTEMPTS & XP ANTI-REPLAY
-- ==============================================================================

ALTER TABLE public.classroom_problems
  ADD COLUMN IF NOT EXISTS max_attempts INT NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  ADD COLUMN IF NOT EXISTS attempt_ttl_minutes INT NOT NULL DEFAULT 30 CHECK (attempt_ttl_minutes BETWEEN 1 AND 180);

CREATE TABLE IF NOT EXISTS public.student_activity_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  activity_id TEXT NOT NULL REFERENCES public.classroom_problems(id),
  module_id TEXT NOT NULL,
  session_id UUID REFERENCES public.classroom_sessions(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'completed', 'failed', 'expired')),
  attempt_number INT NOT NULL DEFAULT 1,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  expires_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  is_correct BOOLEAN,
  xp_awarded INT NOT NULL DEFAULT 0 CHECK (xp_awarded BETWEEN 0 AND 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_attempts_student_activity
  ON public.student_activity_attempts (student_id, activity_id, session_id, status);

ALTER TABLE public.student_activity_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_activity_attempts FROM anon, authenticated, public;

CREATE POLICY "Students view own attempts; admins view all"
  ON public.student_activity_attempts FOR SELECT TO authenticated
  USING (auth.uid() = student_id OR public.is_admin());

-- Link XP award ledger strictly 1:1 to a server-issued attempt
ALTER TABLE public.xp_award_ledger
  ADD COLUMN IF NOT EXISTS attempt_id UUID UNIQUE REFERENCES public.student_activity_attempts(id) ON DELETE RESTRICT;

-- Server-side attempt issuance RPC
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
  v_existing RECORD;
  v_attempt_count INT;
  v_attempt_id UUID;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_expires TIMESTAMPTZ;
  v_clean_module TEXT := trim(COALESCE(p_module_id, ''));
  v_clean_activity TEXT := trim(COALESCE(p_activity_id, ''));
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

  -- If classroom session specified, validate session, module, membership, and assignment
  IF p_session_id IS NOT NULL THEN
    SELECT * INTO v_sess FROM public.classroom_sessions WHERE id = p_session_id AND status = 'active';
    IF NOT FOUND OR v_sess.module_id != v_clean_module THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom session is not active for this module.');
    END IF;
    IF NOT public.is_session_member(p_session_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Caller is not a participant in this classroom session.');
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.classroom_session_problems
      WHERE session_id = p_session_id AND problem_id = v_clean_activity
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Activity is not assigned to this classroom session.');
    END IF;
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
      'attemptNumber', v_existing.attempt_number
    );
  END IF;

  -- Enforce max_attempts limit
  SELECT COUNT(*) INTO v_attempt_count
  FROM public.student_activity_attempts
  WHERE student_id = v_user_id
    AND activity_id = v_clean_activity
    AND session_id IS NOT DISTINCT FROM p_session_id;

  IF v_attempt_count >= v_prob.max_attempts THEN
    RETURN jsonb_build_object('success', false, 'error', 'Maximum attempt limit reached for this activity.');
  END IF;

  v_expires := v_now + make_interval(mins => v_prob.attempt_ttl_minutes);

  INSERT INTO public.student_activity_attempts (
    student_id, activity_id, module_id, session_id, status, attempt_number, issued_at, expires_at
  ) VALUES (
    v_user_id, v_clean_activity, v_clean_module, p_session_id, 'issued', v_attempt_count + 1, v_now, v_expires
  )
  RETURNING id INTO v_attempt_id;

  RETURN jsonb_build_object(
    'success', true,
    'attemptId', v_attempt_id,
    'expiresAt', v_expires,
    'attemptNumber', v_attempt_count + 1
  );
END;
$$;

REVOKE ALL ON FUNCTION public.issue_learning_attempt(TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_learning_attempt(TEXT, TEXT, UUID) TO authenticated;

-- Drop legacy 4-arg record_learning_activity so client-generated completion_ids cannot bypass attempts
DROP FUNCTION IF EXISTS public.record_learning_activity(TEXT, TEXT, TEXT, TEXT);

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
  v_score INT;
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

  IF v_attempt.session_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.classroom_sessions WHERE id = v_attempt.session_id AND status = 'active')
       OR NOT public.is_session_member(v_attempt.session_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Classroom session is no longer active for this attempt.');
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
  v_score := CASE WHEN v_is_correct THEN 100 ELSE 0 END;
  v_xp_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(200, v_prob.points)) ELSE 0 END;

  IF NOT v_is_correct THEN
    -- Section 5: Record incorrect attempt WITHOUT inflating daily challenges, minutes, XP ledger, or achievements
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
      v_user_id, v_attempt.module_id, v_attempt.module_id, v_prob.title || ' (Attempt)', 0, 100, 0, 'classroom', v_now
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
    v_user_id, v_attempt.module_id, v_attempt.module_id, v_prob.title, 100, 100, v_xp_awarded, 'classroom', v_now
  ) RETURNING id INTO v_act_id;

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
