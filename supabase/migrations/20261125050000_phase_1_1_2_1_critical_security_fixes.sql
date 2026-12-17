-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125050000_phase_1_1_2_1_critical_security_fixes.sql
-- Phase 1.1.2.1 Critical Security Remediation Round
-- Forward-only migration. Preserves all historical migrations.
-- ==============================================================================

-- ==============================================================================
-- 1. CRITICAL-01: CRYPTOGRAPHIC/LOGICAL JWT-TO-SESSION BINDING
-- ==============================================================================

-- Extract exact session_id bound into the signed Supabase Auth JWT app_metadata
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

  v_sid := NULLIF(trim(COALESCE(
    v_claims->'app_metadata'->>'current_session_id',
    v_claims->>'student_session_id',
    ''
  )), '');

  IF v_sid IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN v_sid::uuid;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

-- Strict session binding check: verifies the EXACT session bound to the caller's JWT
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
      AND s.id = v_jwt_session_id
      AND p.role = 'student'
      AND p.status = 'active'
      AND s.revoked_at IS NULL
      AND s.expires_at > v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.has_active_student_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_active_student_session(UUID) TO authenticated;

-- Revoke ONLY the caller's current bound session on single-device logout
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
  WHERE id = v_jwt_session_id
    AND student_id = auth.uid()
    AND revoked_at IS NULL;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_my_current_student_session() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_my_current_student_session() TO authenticated;

-- Update issue_student_session to return sessionId for JWT app_metadata binding
CREATE OR REPLACE FUNCTION public.issue_student_session(
  p_username TEXT,
  p_pin TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_auth JSONB;
  v_raw_token TEXT;
  v_token_hash TEXT;
  v_session_id UUID;
  v_expires_at TIMESTAMPTZ := timezone('utc'::text, now()) + INTERVAL '4 hours';
  v_student_id UUID;
BEGIN
  v_auth := public.authenticate_student(p_username, p_pin);
  IF NOT COALESCE((v_auth->>'success')::boolean, false) THEN
    RETURN v_auth;
  END IF;

  v_student_id := (v_auth->'profile'->>'id')::uuid;
  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := encode(digest(v_raw_token, 'sha256'), 'hex');

  INSERT INTO public.student_sessions (student_id, token_hash, expires_at)
  VALUES (v_student_id, v_token_hash, v_expires_at)
  RETURNING id INTO v_session_id;

  RETURN jsonb_build_object(
    'success', true,
    'sessionId', v_session_id,
    'sessionToken', v_raw_token,
    'expiresAt', v_expires_at,
    'profile', v_auth->'profile'
  );
END;
$$;

-- ==============================================================================
-- 2. HIGH-01 & HIGH-04: HARDENED IP PARSER, PROXY TRUST & ZERO STATE LEAKAGE
-- ==============================================================================

-- Use PostgreSQL native inet parser; only trust edge-set cf-connecting-ip (never arbitrary X-Forwarded-For)
CREATE OR REPLACE FUNCTION public.extract_trusted_client_ip()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_headers JSON;
  v_candidate TEXT;
  v_parsed INET;
BEGIN
  BEGIN
    v_headers := current_setting('request.headers', true)::json;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;

  IF v_headers IS NULL THEN
    RETURN NULL;
  END IF;

  v_candidate := NULLIF(trim(v_headers->>'cf-connecting-ip'), '');
  IF v_candidate IS NULL THEN
    RETURN NULL;
  END IF;

  BEGIN
    v_parsed := v_candidate::inet;
    RETURN host(v_parsed);
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;
END;
$$;

-- Remove lockout message leakage: return uniform generic error for all auth failures
CREATE OR REPLACE FUNCTION public.authenticate_student(
  p_username TEXT,
  p_pin TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cred RECORD;
  v_profile RECORD;
  v_rl RECORD;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_max_attempts INT := 5;
  v_lockout_interval INTERVAL := INTERVAL '15 minutes';
  v_clean_username TEXT;
  v_clean_pin TEXT;
  v_bucket_key TEXT;
  v_client_ip TEXT;
  v_generic_error CONSTANT TEXT := 'Invalid username or PIN code.';
BEGIN
  v_clean_username := lower(trim(COALESCE(p_username, '')));
  v_clean_pin := trim(COALESCE(p_pin, ''));

  IF v_clean_username = '' OR v_clean_pin = '' THEN
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  v_client_ip := public.extract_trusted_client_ip();
  IF v_client_ip IS NOT NULL THEN
    v_bucket_key := 'student_auth:ip:' || v_client_ip;
  ELSE
    v_bucket_key := 'student_auth:acct:' || left(v_clean_username, 64);
  END IF;

  INSERT INTO public.auth_rate_limits (bucket_key, attempt_count, window_start)
  VALUES (v_bucket_key, 0, v_now)
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT * INTO v_rl FROM public.auth_rate_limits WHERE bucket_key = v_bucket_key FOR UPDATE;

  IF v_rl.blocked_until IS NOT NULL AND v_rl.blocked_until > v_now THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  IF v_rl.window_start < (v_now - INTERVAL '5 minutes') THEN
    UPDATE public.auth_rate_limits
    SET attempt_count = 1, window_start = v_now, blocked_until = NULL
    WHERE bucket_key = v_bucket_key;
  ELSE
    UPDATE public.auth_rate_limits
    SET attempt_count = attempt_count + 1,
        blocked_until = CASE WHEN attempt_count + 1 >= 30 THEN v_now + INTERVAL '5 minutes' ELSE NULL END
    WHERE bucket_key = v_bucket_key;
  END IF;

  IF v_clean_pin !~ '^[0-9]{4,8}$' THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  SELECT * INTO v_cred
  FROM public.student_credentials
  WHERE lower(username) = v_clean_username
  FOR UPDATE;

  IF NOT FOUND THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  -- Locked accounts return indistinguishable generic error
  IF v_cred.locked_until IS NOT NULL AND v_cred.locked_until > v_now THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_cred.student_id;

  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  IF v_cred.pin_hash = crypt(v_clean_pin, v_cred.pin_hash) THEN
    UPDATE public.student_credentials
    SET failed_attempts = 0,
        locked_until = NULL,
        last_login_at = v_now,
        updated_at = v_now
    WHERE id = v_cred.id;

    RETURN jsonb_build_object(
      'success', true,
      'profile', jsonb_build_object(
        'id', v_profile.id,
        'username', v_profile.username,
        'email', v_profile.email,
        'displayName', v_profile.display_name,
        'nickname', COALESCE(v_profile.nickname, v_profile.display_name),
        'role', v_profile.role,
        'status', v_profile.status,
        'avatar', v_profile.avatar,
        'avatarId', v_profile.avatar_id,
        'schoolName', v_profile.school_name,
        'grade', v_profile.grade,
        'rollNumber', v_profile.roll_number,
        'classroomId', v_profile.classroom_id,
        'teacherId', v_profile.teacher_id,
        'streakDays', v_profile.streak_days,
        'longestStreak', v_profile.longest_streak,
        'points', v_profile.points,
        'totalLearningMinutes', v_profile.total_learning_minutes,
        'createdAt', v_profile.created_at,
        'isGuest', false,
        'isFirstLogin', v_profile.is_first_login
      )
    );
  ELSE
    UPDATE public.student_credentials
    SET failed_attempts = failed_attempts + 1,
        last_failed_at = v_now,
        locked_until = CASE WHEN failed_attempts + 1 >= v_max_attempts THEN v_now + v_lockout_interval ELSE NULL END,
        updated_at = v_now
    WHERE id = v_cred.id;

    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;
END;
$$;

-- ==============================================================================
-- 3. CRITICAL-02: HARDEN ACCOUNT DELETION STATE MACHINE (SERVICE-ROLE FINALIZATION)
-- ==============================================================================

-- Expand account_deletion_jobs status constraint to explicit state machine
ALTER TABLE public.account_deletion_jobs
  DROP CONSTRAINT IF EXISTS account_deletion_jobs_status_check;

ALTER TABLE public.account_deletion_jobs
  ADD CONSTRAINT account_deletion_jobs_status_check
  CHECK (status IN ('requested', 'pending_auth_deletion', 'auth_deleted', 'finalized', 'failed_retryable', 'pending_auth_delete', 'failed_auth_delete', 'completed'));

CREATE OR REPLACE FUNCTION public.admin_begin_user_deletion(
  p_user_id UUID,
  p_reason TEXT DEFAULT 'Account deletion requested by administrator.'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_target RECORD;
  v_job RECORD;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_user_id IS NULL OR p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Invalid deletion target.';
  END IF;

  SELECT * INTO v_job FROM public.account_deletion_jobs WHERE target_user_id = p_user_id FOR UPDATE;
  IF FOUND THEN
    IF v_job.status IN ('finalized', 'completed') THEN
      RETURN jsonb_build_object('status', 'already_completed', 'jobId', v_job.id, 'targetUserId', p_user_id);
    END IF;

    IF v_job.target_role::text = 'admin' AND NOT EXISTS (
      SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_super_admin = true
    ) THEN
      RAISE EXCEPTION 'Super-administrator permission required to delete an administrator account.';
    END IF;

    UPDATE public.account_deletion_jobs
    SET status = 'pending_auth_deletion',
        requested_by = auth.uid(),
        attempts = attempts + 1,
        updated_at = v_now
    WHERE id = v_job.id;

    RETURN jsonb_build_object('status', 'retry_ready', 'jobId', v_job.id, 'targetUserId', p_user_id, 'attempts', v_job.attempts + 1);
  END IF;

  SELECT id, email, display_name, role INTO v_target
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user account not found.';
  END IF;

  IF v_target.role::text = 'admin' AND NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_super_admin = true
  ) THEN
    RAISE EXCEPTION 'Super-administrator permission required to delete an administrator account.';
  END IF;

  UPDATE public.profiles SET status = 'suspended', updated_at = v_now WHERE id = p_user_id;
  UPDATE public.student_sessions SET revoked_at = v_now WHERE student_id = p_user_id AND revoked_at IS NULL;

  INSERT INTO public.account_deletion_jobs (
    target_user_id, target_email, target_display_name, target_role, requested_by, status, attempts, created_at, updated_at
  ) VALUES (
    p_user_id, v_target.email, v_target.display_name, v_target.role, auth.uid(), 'pending_auth_deletion', 1, v_now, v_now
  )
  RETURNING * INTO v_job;

  PERFORM public.log_admin_audit_event(
    'USER_DELETION_INITIATED',
    format('User: %s (%s)', v_target.display_name, p_user_id),
    COALESCE(p_reason, 'Account deletion initiated.'),
    'flagged'
  );

  RETURN jsonb_build_object('status', 'ready', 'jobId', v_job.id, 'targetUserId', p_user_id, 'attempts', 1);
END;
$$;

-- Revoke public/authenticated EXECUTE on failure-recording & finalization RPCs (service_role ONLY)
DROP FUNCTION IF EXISTS public.admin_record_deletion_failure(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.admin_record_deletion_failure(
  p_job_id UUID,
  p_error TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.account_deletion_jobs
  SET status = 'failed_retryable',
      last_error = left(COALESCE(p_error, 'Auth deletion failed'), 500),
      updated_at = timezone('utc'::text, now())
  WHERE id = p_job_id AND status NOT IN ('finalized', 'completed');

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_record_deletion_failure(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_record_deletion_failure(UUID, TEXT) TO service_role;

DROP FUNCTION IF EXISTS public.admin_finalize_user_deletion(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.admin_finalize_user_deletion(
  p_job_id UUID,
  p_actor_admin_id UUID,
  p_reason TEXT DEFAULT 'Account permanently deleted by administrator.'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job RECORD;
  v_actor RECORD;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF p_job_id IS NULL OR p_actor_admin_id IS NULL THEN
    RAISE EXCEPTION 'Deletion job ID and acting administrator ID are required.';
  END IF;

  SELECT * INTO v_job FROM public.account_deletion_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deletion job not found.';
  END IF;

  -- Verify job belongs to the acting administrator
  IF v_job.requested_by != p_actor_admin_id THEN
    RAISE EXCEPTION 'Unauthorized: Deletion job does not match acting administrator.';
  END IF;

  -- Verify acting administrator authority
  SELECT id, display_name, email, role, status, is_super_admin INTO v_actor
  FROM public.profiles
  WHERE id = p_actor_admin_id;

  IF NOT FOUND OR v_actor.role != 'admin' OR v_actor.status != 'active' THEN
    RAISE EXCEPTION 'Access Denied: Active administrator authority required.';
  END IF;

  IF v_job.target_role::text = 'admin' AND NOT COALESCE(v_actor.is_super_admin, false) THEN
    RAISE EXCEPTION 'Super-administrator permission required to finalize administrator deletion.';
  END IF;

  -- Idempotent return if already finalized
  IF v_job.status IN ('finalized', 'completed') THEN
    RETURN true;
  END IF;

  -- Independently confirm Supabase Auth user no longer exists before finalizing
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_job.target_user_id) THEN
    RAISE EXCEPTION 'Cannot finalize deletion: Target Auth user still exists.';
  END IF;

  UPDATE public.account_deletion_jobs
  SET status = 'auth_deleted',
      updated_at = v_now
  WHERE id = p_job_id;

  DELETE FROM public.classroom_members WHERE student_id = v_job.target_user_id;
  DELETE FROM public.student_sessions WHERE student_id = v_job.target_user_id;
  DELETE FROM public.student_credentials WHERE student_id = v_job.target_user_id;
  DELETE FROM public.profiles WHERE id = v_job.target_user_id;

  UPDATE public.account_deletion_jobs
  SET status = 'finalized',
      last_error = NULL,
      completed_at = v_now,
      updated_at = v_now
  WHERE id = p_job_id;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, admin_name, action, target_resource, details, ip_address, status
  ) VALUES (
    v_actor.id,
    v_actor.email,
    v_actor.display_name,
    'USER_DELETED_PERMANENTLY',
    format('User: %s (%s)', COALESCE(v_job.target_display_name, 'Unknown'), v_job.target_user_id),
    COALESCE(p_reason, 'Account and associated learning records deleted per administrator action.'),
    NULL,
    'flagged'
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_finalize_user_deletion(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_finalize_user_deletion(UUID, UUID, TEXT) TO service_role;

-- ==============================================================================
-- 4. CRITICAL-03 & HIGH-02: SESSION-BOUND PROBLEMS, ATTEMPT LIMITS & CONCURRENCY-SAFE TEAMS
-- ==============================================================================

ALTER TABLE public.classroom_session_problems
  ADD COLUMN IF NOT EXISTS module_id TEXT,
  ADD COLUMN IF NOT EXISTS max_attempts INT NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 5);

-- Auto-assign module problems when creating a classroom session
CREATE OR REPLACE FUNCTION public.create_classroom_session(
  p_title TEXT,
  p_module_id TEXT,
  p_module_name TEXT,
  p_mode session_game_mode,
  p_difficulty session_difficulty_tier,
  p_duration_minutes INT,
  p_classroom_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_host_id UUID := auth.uid();
  v_host_profile RECORD;
  v_code TEXT;
  v_session_id UUID;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF v_host_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create a classroom session.';
  END IF;

  SELECT display_name, role INTO v_host_profile
  FROM public.profiles
  WHERE id = v_host_id AND status = 'active';

  IF NOT FOUND OR (v_host_profile.role NOT IN ('teacher', 'admin')) THEN
    RAISE EXCEPTION 'Unauthorized: Only verified teachers or administrators can host multiplayer sessions.';
  END IF;

  LOOP
    v_code := 'ZIRNA-' || floor(1000 + random() * 9000)::text;
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.classroom_sessions
      WHERE code = v_code AND status IN ('lobby', 'active')
    );
  END LOOP;

  INSERT INTO public.classroom_sessions (
    classroom_id, host_id, code, title, module_id, module_name,
    mode, difficulty, status, duration_minutes, target_score,
    challenge_goal_target, challenge_goal_progress, created_at
  ) VALUES (
    p_classroom_id, v_host_id, v_code, trim(p_title), trim(p_module_id), trim(p_module_name),
    p_mode, p_difficulty, 'lobby', GREATEST(5, LEAST(120, COALESCE(p_duration_minutes, 15))), 500,
    20, 0, v_now
  )
  RETURNING id INTO v_session_id;

  INSERT INTO public.teams (session_id, team_id, name, color, score, accuracy, completed_challenges)
  VALUES
    (v_session_id, 'alpha', 'Team Alpha', '#F87171', 0, 100, 0),
    (v_session_id, 'beta', 'Team Beta', '#38BDF8', 0, 100, 0),
    (v_session_id, 'gamma', 'Team Gamma', '#06D6A0', 0, 100, 0),
    (v_session_id, 'delta', 'Team Delta', '#FFD166', 0, 100, 0);

  INSERT INTO public.session_participants (
    session_id, user_id, display_name, avatar, team_id,
    is_ready, individual_score, answers_submitted, accuracy_pct, joined_at
  ) VALUES (
    v_session_id, v_host_id, v_host_profile.display_name || ' (Host)', '🦉', 'alpha',
    true, 0, 0, 100, v_now
  );

  -- Assign only canonical problems belonging to this session's module
  INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
  SELECT v_session_id, cp.id, cp.module_id, cp.expected_answer, cp.points, 1
  FROM public.classroom_problems cp
  WHERE cp.module_id = trim(p_module_id)
  ON CONFLICT (session_id, problem_id) DO NOTHING;

  RETURN jsonb_build_object(
    'sessionId', v_session_id,
    'code', v_code,
    'title', p_title,
    'hostId', v_host_id,
    'hostName', v_host_profile.display_name,
    'moduleId', p_module_id,
    'moduleName', p_module_name,
    'mode', p_mode,
    'difficulty', p_difficulty,
    'status', 'lobby',
    'durationMinutes', p_duration_minutes,
    'createdAt', v_now
  );
END;
$$;

-- Concurrency-safe join_classroom_session (FOR UPDATE lock on session row)
CREATE OR REPLACE FUNCTION public.join_classroom_session(
  p_code TEXT,
  p_display_name TEXT,
  p_avatar TEXT,
  p_preferred_team team_code DEFAULT NULL -- Ignored for students
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_profile RECORD;
  v_participant_id UUID;
  v_assigned_team team_code;
  v_user_id UUID := auth.uid();
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_clean_code TEXT;
  v_clean_name TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to join a classroom session.');
  END IF;

  SELECT id, display_name, role, status INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id;

  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active student accounts may join classroom sessions.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session has expired or been revoked. Please sign in again.');
  END IF;

  v_clean_code := upper(trim(COALESCE(p_code, '')));
  v_clean_name := trim(COALESCE(NULLIF(trim(p_display_name), ''), v_profile.display_name, 'Learner'));

  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Session code is required.');
  END IF;

  -- Lock parent session row FOR UPDATE so concurrent joins serialize balanced allocation
  SELECT * INTO v_session
  FROM public.classroom_sessions
  WHERE code = v_clean_code AND status IN ('lobby', 'active')
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'No active session found with this code. Verify code with your teacher.');
  END IF;

  SELECT id, team_id INTO v_participant_id, v_assigned_team
  FROM public.session_participants
  WHERE session_id = v_session.id AND user_id = v_user_id;

  IF NOT FOUND THEN
    SELECT team_id INTO v_assigned_team
    FROM (
      SELECT t.team_id, COUNT(sp.id) as cnt
      FROM (VALUES ('alpha'::team_code), ('beta'::team_code), ('gamma'::team_code), ('delta'::team_code)) as t(team_id)
      LEFT JOIN public.session_participants sp ON sp.session_id = v_session.id AND sp.team_id = t.team_id
      GROUP BY t.team_id
      ORDER BY cnt ASC, t.team_id ASC
      LIMIT 1
    ) sub;

    INSERT INTO public.session_participants (
      session_id, user_id, display_name, avatar, team_id,
      is_ready, individual_score, answers_submitted, accuracy_pct, joined_at
    ) VALUES (
      v_session.id, v_user_id, v_clean_name, COALESCE(NULLIF(trim(p_avatar), ''), '🚀'), v_assigned_team,
      true, 0, 0, 100, v_now
    )
    RETURNING id INTO v_participant_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'sessionId', v_session.id,
    'code', v_session.code,
    'title', v_session.title,
    'moduleId', v_session.module_id,
    'moduleName', v_session.module_name,
    'mode', v_session.mode,
    'difficulty', v_session.difficulty,
    'status', v_session.status,
    'participant', jsonb_build_object(
      'id', v_participant_id,
      'displayName', v_clean_name,
      'avatar', COALESCE(NULLIF(trim(p_avatar), ''), '🚀'),
      'teamId', v_assigned_team,
      'joinedAt', v_now
    )
  );
END;
$$;

-- Host teacher override for team assignment
CREATE OR REPLACE FUNCTION public.teacher_assign_participant_team(
  p_session_id UUID,
  p_participant_id UUID,
  p_team_id team_code
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR p_session_id IS NULL OR p_participant_id IS NULL OR p_team_id IS NULL THEN
    RAISE EXCEPTION 'Invalid parameters.';
  END IF;

  IF NOT (public.is_admin() OR (public.is_teacher() AND public.is_session_host(p_session_id))) THEN
    RAISE EXCEPTION 'Unauthorized: Only the active session host or administrator can reassign teams.';
  END IF;

  UPDATE public.session_participants
  SET team_id = p_team_id
  WHERE id = p_participant_id AND session_id = p_session_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participant not found in session.';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.teacher_assign_participant_team(UUID, UUID, team_code) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teacher_assign_participant_team(UUID, UUID, team_code) TO authenticated;

-- Strict submit_classroom_score: NO global fallback, enforces session problem & module match & attempt limits
CREATE OR REPLACE FUNCTION public.submit_classroom_score(
  p_session_id UUID,
  p_team_id team_code,
  p_problem_id TEXT,
  p_answer TEXT,
  p_submission_id TEXT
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
  v_attempts_used INT;
  v_is_correct BOOLEAN;
  v_points_awarded INT;
  v_clean_problem_id TEXT;
  v_clean_answer TEXT;
  v_clean_submission_id TEXT;
  v_new_completed INT;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to submit classroom scores.');
  END IF;

  SELECT id, role, status INTO v_profile FROM public.profiles WHERE id = v_user_id;
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only active student accounts may submit scores.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked. Please sign in again.');
  END IF;

  v_clean_problem_id := trim(COALESCE(p_problem_id, ''));
  v_clean_answer := trim(COALESCE(p_answer, ''));
  v_clean_submission_id := trim(COALESCE(p_submission_id, ''));

  IF p_session_id IS NULL OR p_team_id IS NULL OR v_clean_problem_id = '' OR v_clean_answer = '' OR v_clean_submission_id = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Malformed scoring parameters.');
  END IF;

  SELECT * INTO v_session FROM public.classroom_sessions WHERE id = p_session_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Session is not currently active for scoring.');
  END IF;

  -- Lock participant row FOR UPDATE to serialize concurrent attempts for this participant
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

  -- Idempotency check on submission_id
  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE session_id = p_session_id AND participant_id = v_part.id AND submission_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate submission rejected.');
  END IF;

  -- Strictly require problem to be assigned to THIS session AND belong to THIS session's module (no global fallback)
  SELECT * INTO v_sess_prob
  FROM public.classroom_session_problems
  WHERE session_id = p_session_id AND problem_id = v_clean_problem_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Problem is not assigned to this classroom session.');
  END IF;

  IF COALESCE(v_sess_prob.module_id, v_session.module_id) != v_session.module_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Problem does not belong to this session module.');
  END IF;

  -- Transactional attempt limit enforcement
  SELECT COUNT(*) INTO v_attempts_used
  FROM public.classroom_score_submissions
  WHERE session_id = p_session_id
    AND participant_id = v_part.id
    AND problem_id = v_clean_problem_id;

  IF v_attempts_used >= v_sess_prob.max_attempts THEN
    RETURN jsonb_build_object('success', false, 'error', 'Attempt limit reached for this problem.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE session_id = p_session_id
      AND participant_id = v_part.id
      AND problem_id = v_clean_problem_id
      AND is_correct = true
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Problem already solved by this participant.');
  END IF;

  v_is_correct := (lower(v_clean_answer) = lower(trim(v_sess_prob.expected_answer)));
  v_points_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_sess_prob.points)) ELSE 0 END;

  INSERT INTO public.classroom_score_submissions (
    session_id, participant_id, user_id, submission_id, problem_id,
    submitted_answer, is_correct, points_awarded, created_at
  ) VALUES (
    p_session_id, v_part.id, v_user_id, v_clean_submission_id, v_clean_problem_id,
    v_clean_answer, v_is_correct, v_points_awarded, v_now
  );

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

  RETURN jsonb_build_object(
    'success', true,
    'isCorrect', v_is_correct,
    'pointsAwarded', v_points_awarded,
    'teamScore', v_team.score + v_points_awarded,
    'challengeGoalProgress', v_session.challenge_goal_progress + (CASE WHEN v_is_correct THEN 1 ELSE 0 END)
  );
END;
$$;

-- ==============================================================================
-- 5. HIGH-03: HARDEN REALTIME AUTHORIZATION (ACTIVE STATUS + SESSION STATE + BINDING)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.can_access_session_realtime(p_topic TEXT)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_profile RECORD;
  v_session_id_text TEXT;
  v_session_id UUID;
BEGIN
  IF v_user_id IS NULL OR p_topic IS NULL THEN
    RETURN false;
  END IF;

  SELECT role, status INTO v_profile FROM public.profiles WHERE id = v_user_id;
  IF NOT FOUND OR v_profile.status != 'active' THEN
    RETURN false;
  END IF;

  IF v_profile.role = 'admin' THEN
    RETURN true;
  END IF;

  IF p_topic NOT LIKE 'classroom_session_%' THEN
    RETURN false;
  END IF;

  v_session_id_text := substring(p_topic FROM '^classroom_session_([0-9a-fA-F-]{36})$');
  IF v_session_id_text IS NULL THEN
    RETURN false;
  END IF;

  v_session_id := v_session_id_text::uuid;

  -- Session must be lobby or active
  IF NOT EXISTS (
    SELECT 1 FROM public.classroom_sessions
    WHERE id = v_session_id AND status IN ('lobby', 'active')
  ) THEN
    RETURN false;
  END IF;

  IF v_profile.role = 'teacher' THEN
    RETURN public.is_session_host(v_session_id);
  END IF;

  IF v_profile.role = 'student' THEN
    RETURN public.has_active_student_session(v_user_id) AND public.is_session_member(v_session_id);
  END IF;

  RETURN false;
END;
$$;
