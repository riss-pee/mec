-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125060000_phase_1_1_2_2_session_and_progress_integrity.sql
-- Phase 1.1.2.2: Native Auth Session Binding & Server-Authoritative XP / Progress
-- Forward-only migration. Preserves all historical migrations & student progress.
-- ==============================================================================

-- ==============================================================================
-- 1. CRITICAL-01: NATIVE SUPABASE AUTH SESSION BINDING (NO MUTABLE app_metadata)
-- ==============================================================================

ALTER TABLE public.student_sessions
  ADD COLUMN IF NOT EXISTS auth_session_id UUID UNIQUE;

-- Service-role-only RPC to bind a student_sessions row to the exact GoTrue auth.sessions id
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
BEGIN
  IF p_session_id IS NULL OR p_student_id IS NULL OR p_auth_session_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.student_sessions
  SET auth_session_id = p_auth_session_id
  WHERE id = p_session_id
    AND student_id = p_student_id
    AND revoked_at IS NULL;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.bind_student_auth_session(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_student_auth_session(UUID, UUID, UUID) TO service_role;

-- Read ONLY the native Supabase Auth per-session `session_id` claim (never mutable app_metadata)
CREATE OR REPLACE FUNCTION public.current_jwt_session_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_claims JSON;
  v_sid TEXT;
BEGIN
  BEGIN
    v_claims := NULLIF(current_setting('request.jwt.claims', true), '')::json;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;

  IF v_claims IS NULL THEN
    RETURN NULL;
  END IF;

  v_sid := NULLIF(trim(COALESCE(v_claims->>'session_id', '')), '');
  IF v_sid IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN v_sid::uuid;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

-- Strict per-session validation using native auth_session_id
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
      AND (s.auth_session_id = v_jwt_session_id OR (s.auth_session_id IS NULL AND s.id = v_jwt_session_id))
      AND p.role = 'student'
      AND p.status = 'active'
      AND s.revoked_at IS NULL
      AND s.expires_at > v_now
  );
END;
$$;

-- Revoke ONLY the caller's current individual session on single-device logout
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
    AND (auth_session_id = v_jwt_session_id OR (auth_session_id IS NULL AND id = v_jwt_session_id))
    AND revoked_at IS NULL;

  RETURN FOUND;
END;
$$;

-- ==============================================================================
-- 2. CRITICAL-02: PROTECT PROFILE PRIVILEGED COLUMNS & PROGRESS TABLES
-- ==============================================================================

-- Trigger (SECURITY INVOKER): prevent non-admin direct updates to role, status, points, streaks, teacher/classroom links
-- Runs as SECURITY INVOKER so current_user reflects the calling role ('authenticated'/'anon') vs SECURITY DEFINER RPCs ('postgres')
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Allow trusted server/admin operations; block direct client column tampering
  IF current_user IN ('authenticated', 'anon') AND NOT public.is_admin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.is_super_admin IS DISTINCT FROM OLD.is_super_admin
       OR NEW.points IS DISTINCT FROM OLD.points
       OR NEW.streak_days IS DISTINCT FROM OLD.streak_days
       OR NEW.longest_streak IS DISTINCT FROM OLD.longest_streak
       OR NEW.total_learning_minutes IS DISTINCT FROM OLD.total_learning_minutes
       OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id
       OR NEW.classroom_id IS DISTINCT FROM OLD.classroom_id THEN
      RAISE EXCEPTION 'Unauthorized: Privileged profile and progress fields cannot be modified directly.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_privileged_columns ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileged_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_privileged_columns();

-- Harden learning_activity RLS: disallow direct client INSERT/UPDATE/DELETE
DROP POLICY IF EXISTS "Users insert own activity" ON public.learning_activity;
DROP POLICY IF EXISTS "Users view own activity" ON public.learning_activity;

CREATE POLICY "Users and admins can view learning activity"
  ON public.learning_activity FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "Only admins or server RPCs can insert learning activity"
  ON public.learning_activity FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY "Only admins can modify learning activity"
  ON public.learning_activity FOR UPDATE TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Only admins can delete learning activity"
  ON public.learning_activity FOR DELETE TO authenticated
  USING (public.is_admin());

-- Harden daily_activity RLS: disallow direct client writes
DROP POLICY IF EXISTS "Users view and log daily activity" ON public.daily_activity;

CREATE POLICY "Users and admins can view daily activity"
  ON public.daily_activity FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "Only admins can directly modify daily activity"
  ON public.daily_activity FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Harden user_achievements RLS: disallow direct client writes
DROP POLICY IF EXISTS "Users view own unlocked achievements" ON public.user_achievements;

CREATE POLICY "Users and admins can view achievements"
  ON public.user_achievements FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "Only admins can directly modify user achievements"
  ON public.user_achievements FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- ==============================================================================
-- 3. APPEND-ONLY XP AWARD LEDGER & SERVER-AUTHORITATIVE PROGRESS RPC
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.xp_award_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  completion_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  xp_awarded INT NOT NULL CHECK (xp_awarded BETWEEN -500 AND 200),
  source TEXT NOT NULL CHECK (source IN ('activity', 'classroom_score', 'admin_adjustment')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_xp_award_completion UNIQUE (student_id, completion_id)
);

CREATE INDEX IF NOT EXISTS idx_xp_ledger_student ON public.xp_award_ledger (student_id, created_at DESC);

ALTER TABLE public.xp_award_ledger ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.xp_award_ledger FROM anon, authenticated, public;

CREATE POLICY "Students view own XP ledger; admins view all"
  ON public.xp_award_ledger FOR SELECT TO authenticated
  USING (auth.uid() = student_id OR public.is_admin());

-- Server-authoritative learning activity & XP recording RPC
CREATE OR REPLACE FUNCTION public.record_learning_activity(
  p_module_id TEXT,
  p_activity_id TEXT,
  p_answer TEXT,
  p_completion_id TEXT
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
  v_is_correct BOOLEAN;
  v_xp_awarded INT;
  v_score INT;
  v_clean_module TEXT;
  v_clean_activity TEXT;
  v_clean_answer TEXT;
  v_clean_completion TEXT;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_today DATE := (timezone('utc'::text, now()))::date;
  v_act_id UUID;
  v_mod_count INT;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to record learning progress.');
  END IF;

  -- Lock student profile row to serialize concurrent XP awards
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_user_id FOR UPDATE;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts can earn learning XP.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked.');
  END IF;

  v_clean_module := trim(COALESCE(p_module_id, ''));
  v_clean_activity := trim(COALESCE(p_activity_id, ''));
  v_clean_answer := trim(COALESCE(p_answer, ''));
  v_clean_completion := trim(COALESCE(p_completion_id, ''));

  IF v_clean_module = '' OR v_clean_activity = '' OR v_clean_answer = '' OR v_clean_completion = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid activity completion parameters.');
  END IF;

  -- Replay / idempotency check
  IF EXISTS (
    SELECT 1 FROM public.xp_award_ledger
    WHERE student_id = v_user_id AND completion_id = v_clean_completion
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate activity completion rejected.');
  END IF;

  -- Validate activity belongs to the specified module in server catalog
  SELECT * INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_clean_activity AND module_id = v_clean_module;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Activity is not registered for this module.');
  END IF;

  -- Server-side correctness & XP calculation
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_prob.expected_answer)));
  v_score := CASE WHEN v_is_correct THEN 100 ELSE 0 END;
  v_xp_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(200, v_prob.points)) ELSE 0 END;

  -- 1. Append to immutable XP ledger
  INSERT INTO public.xp_award_ledger (
    student_id, completion_id, module_id, activity_id, xp_awarded, source, created_at
  ) VALUES (
    v_user_id, v_clean_completion, v_clean_module, v_clean_activity, v_xp_awarded, 'activity', v_now
  );

  -- 2. Record activity log
  INSERT INTO public.learning_activity (
    user_id, module_id, module_title, activity_name, score, max_score, points_earned, category, created_at
  ) VALUES (
    v_user_id, v_clean_module, v_clean_module, v_prob.title, v_score, 100, v_xp_awarded, 'classroom', v_now
  ) RETURNING id INTO v_act_id;

  -- 3. Update daily streak activity
  INSERT INTO public.daily_activity (user_id, activity_date, challenges_count, minutes_spent)
  VALUES (v_user_id, v_today, 1, 5)
  ON CONFLICT (user_id, activity_date) DO UPDATE SET
    challenges_count = daily_activity.challenges_count + 1,
    minutes_spent = daily_activity.minutes_spent + 5;

  -- 4. Update authoritative points on profile
  UPDATE public.profiles
  SET points = points + v_xp_awarded,
      total_learning_minutes = total_learning_minutes + 5,
      updated_at = v_now
  WHERE id = v_user_id;

  -- 5. Server-side achievement evaluation
  IF v_is_correct THEN
    INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
    VALUES (v_user_id, 'first-steps', 1, true, v_now)
    ON CONFLICT (user_id, achievement_id) DO NOTHING;

    SELECT COUNT(*) INTO v_mod_count
    FROM public.xp_award_ledger
    WHERE student_id = v_user_id AND module_id = v_clean_module AND xp_awarded > 0;

    IF v_clean_module = 'fraction-zirna' THEN
      INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
      VALUES (v_user_id, 'fraction-master', LEAST(5, v_mod_count), v_mod_count >= 5, CASE WHEN v_mod_count >= 5 THEN v_now ELSE NULL END)
      ON CONFLICT (user_id, achievement_id) DO UPDATE SET
        progress = LEAST(5, EXCLUDED.progress),
        is_unlocked = (user_achievements.is_unlocked OR EXCLUDED.is_unlocked),
        unlocked_at = COALESCE(user_achievements.unlocked_at, EXCLUDED.unlocked_at);
    ELSIF v_clean_module = 'symmetry-match' THEN
      INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
      VALUES (v_user_id, 'geometry-explorer', LEAST(5, v_mod_count), v_mod_count >= 5, CASE WHEN v_mod_count >= 5 THEN v_now ELSE NULL END)
      ON CONFLICT (user_id, achievement_id) DO UPDATE SET
        progress = LEAST(5, EXCLUDED.progress),
        is_unlocked = (user_achievements.is_unlocked OR EXCLUDED.is_unlocked),
        unlocked_at = COALESCE(user_achievements.unlocked_at, EXCLUDED.unlocked_at);
    ELSIF v_clean_module = 'optics-lab' THEN
      INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
      VALUES (v_user_id, 'physics-investigator', LEAST(5, v_mod_count), v_mod_count >= 5, CASE WHEN v_mod_count >= 5 THEN v_now ELSE NULL END)
      ON CONFLICT (user_id, achievement_id) DO UPDATE SET
        progress = LEAST(5, EXCLUDED.progress),
        is_unlocked = (user_achievements.is_unlocked OR EXCLUDED.is_unlocked),
        unlocked_at = COALESCE(user_achievements.unlocked_at, EXCLUDED.unlocked_at);
    ELSIF v_clean_module = 'abacus-math' THEN
      INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked, unlocked_at)
      VALUES (v_user_id, 'mental-math-champion', LEAST(5, v_mod_count), v_mod_count >= 5, CASE WHEN v_mod_count >= 5 THEN v_now ELSE NULL END)
      ON CONFLICT (user_id, achievement_id) DO UPDATE SET
        progress = LEAST(5, EXCLUDED.progress),
        is_unlocked = (user_achievements.is_unlocked OR EXCLUDED.is_unlocked),
        unlocked_at = COALESCE(user_achievements.unlocked_at, EXCLUDED.unlocked_at);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'activityId', v_act_id,
    'isCorrect', v_is_correct,
    'score', v_score,
    'xpAwarded', v_xp_awarded,
    'totalPoints', v_profile.points + v_xp_awarded
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_learning_activity(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_learning_activity(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- Admin-only audited XP adjustment & ledger reconciliation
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
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_delta IS NULL OR p_delta < -500 OR p_delta > 200 THEN
    RAISE EXCEPTION 'XP adjustment delta out of allowed bounds (-500 to 200).';
  END IF;

  SELECT id, display_name, points INTO v_target FROM public.profiles WHERE id = p_student_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found.';
  END IF;

  INSERT INTO public.xp_award_ledger (
    student_id, completion_id, module_id, activity_id, xp_awarded, source
  ) VALUES (
    p_student_id, 'adj_' || gen_random_uuid()::text, 'admin', 'manual-adjustment', p_delta, 'admin_adjustment'
  );

  UPDATE public.profiles
  SET points = GREATEST(0, points + p_delta),
      updated_at = timezone('utc'::text, now())
  WHERE id = p_student_id;

  PERFORM public.log_admin_audit_event(
    'STUDENT_XP_ADJUSTED',
    format('Student: %s (%s)', v_target.display_name, p_student_id),
    format('XP delta: %s. Reason: %s', p_delta, COALESCE(p_reason, 'Administrative adjustment')),
    'success'
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_adjust_student_xp(UUID, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_adjust_student_xp(UUID, INT, TEXT) TO authenticated;
