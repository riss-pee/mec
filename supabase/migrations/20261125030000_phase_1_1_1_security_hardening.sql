-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125030000_phase_1_1_1_security_hardening.sql
-- Phase 1.1.1 Critical Security Remediation (Priorities 1 - 7)
-- Forward-only migration. Preserves all prior migrations.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
ALTER TYPE public.user_role_type ADD VALUE IF NOT EXISTS 'admin';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS classroom_id UUID REFERENCES public.classrooms(id) ON DELETE SET NULL;

-- ==============================================================================
-- PRIORITY 1: SERVER-AUTHORITATIVE CLASSROOM PROBLEMS & ANTI-CHEAT SCORING
-- ==============================================================================

-- 1A. Server-side problem registry (expected answers never exposed to client roles)
CREATE TABLE IF NOT EXISTS public.classroom_problems (
  id TEXT PRIMARY KEY,
  module_id TEXT NOT NULL,
  title TEXT NOT NULL,
  expected_answer TEXT NOT NULL,
  points INT NOT NULL CHECK (points BETWEEN 1 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.classroom_problems ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.classroom_problems FROM anon, authenticated, public;

DROP POLICY IF EXISTS "Disallow direct reads on classroom_problems" ON public.classroom_problems;
CREATE POLICY "Disallow direct reads on classroom_problems"
  ON public.classroom_problems FOR SELECT TO anon, authenticated USING (false);

-- Seed canonical multiplayer challenge problems
INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points)
VALUES
  ('fraction-team-1', 'fraction-zirna', 'Collaborative Fraction Division (1/4)', '4:1', 100),
  ('grid-collab-1', 'fraction-grid', 'Collaborative Grid Target (3/5)', '0.6', 100),
  ('symmetry-team-1', 'symmetry-match', 'Team Symmetry Reflection', 'symmetric', 100),
  ('optics-pred-1', 'optics-lab', 'Biconvex Lens at 2f Prediction', '30', 100),
  ('abacus-relay-1', 'abacus-math', 'Soroban Bead Relay', '42', 100),
  ('coord-def-1', 'coordinate-defense', 'Coordinate Vector Defense', '3,4', 100),
  ('numline-race-1', 'number-line-cruiser', 'Number Line Cruiser Sprint', '-3', 100)
ON CONFLICT (id) DO NOTHING;

-- 1B. Session-specific assigned problems (teacher/admin managed)
CREATE TABLE IF NOT EXISTS public.classroom_session_problems (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.classroom_sessions(id) ON DELETE CASCADE,
  problem_id TEXT NOT NULL,
  expected_answer TEXT NOT NULL,
  points INT NOT NULL CHECK (points BETWEEN 1 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE(session_id, problem_id)
);

ALTER TABLE public.classroom_session_problems ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.classroom_session_problems FROM anon, authenticated, public;

-- 1C. Idempotent score submissions ledger (prevents duplicate submissions & tracks rate)
CREATE TABLE IF NOT EXISTS public.classroom_score_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.classroom_sessions(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES public.session_participants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  submission_id TEXT NOT NULL,
  problem_id TEXT NOT NULL,
  submitted_answer TEXT NOT NULL,
  is_correct BOOLEAN NOT NULL,
  points_awarded INT NOT NULL CHECK (points_awarded BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_classroom_score_submission UNIQUE (session_id, participant_id, submission_id)
);

CREATE INDEX IF NOT EXISTS idx_score_submissions_rate
  ON public.classroom_score_submissions (participant_id, created_at DESC);

ALTER TABLE public.classroom_score_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.classroom_score_submissions FROM anon, authenticated, public;

-- ==============================================================================
-- PRIORITY 2: SESSION MEMBERSHIP HELPERS & HARDENED PARTICIPANT / SESSION RLS
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.is_session_host(p_session_id UUID)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
BEGIN
  IF auth.uid() IS NULL OR p_session_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.classroom_sessions
    WHERE id = p_session_id AND host_id = auth.uid()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_session_member(p_session_id UUID)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
BEGIN
  IF auth.uid() IS NULL OR p_session_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.session_participants
    WHERE session_id = p_session_id AND user_id = auth.uid()
  );
END;
$$;

-- Unique constraint preventing a user from joining the same session multiple times
CREATE UNIQUE INDEX IF NOT EXISTS uq_session_participant_user
  ON public.session_participants (session_id, user_id)
  WHERE user_id IS NOT NULL;

-- Drop ALL legacy permissive policies on session_participants
DROP POLICY IF EXISTS "Anyone can view session participants" ON public.session_participants;
DROP POLICY IF EXISTS "Authenticated or guest can join session" ON public.session_participants;
DROP POLICY IF EXISTS "Participants can update own answers" ON public.session_participants;
DROP POLICY IF EXISTS "Public read session participants" ON public.session_participants;
DROP POLICY IF EXISTS "Participants can update own profile state" ON public.session_participants;

-- Strict participant visibility: only session members, host, or admin
CREATE POLICY "Session members, hosts, and admins can view participants"
  ON public.session_participants
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR public.is_session_host(session_id)
    OR public.is_session_member(session_id)
  );

-- Disallow direct client INSERT/UPDATE/DELETE on session_participants (use narrow RPCs)
CREATE POLICY "Only admins can directly insert participants"
  ON public.session_participants
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY "Only admins can directly update participants"
  ON public.session_participants
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "Only admins or hosts can delete participants"
  ON public.session_participants
  FOR DELETE
  TO authenticated
  USING (public.is_admin() OR public.is_session_host(session_id));

REVOKE ALL ON public.session_participants FROM anon;

-- Drop legacy permissive policies on teams
DROP POLICY IF EXISTS "Anyone can view session teams" ON public.teams;
DROP POLICY IF EXISTS "Hosts or service can update team scores" ON public.teams;
DROP POLICY IF EXISTS "Public read session teams" ON public.teams;
DROP POLICY IF EXISTS "Disallow direct team score updates" ON public.teams;

CREATE POLICY "Session members, hosts, and admins can view teams"
  ON public.teams
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR public.is_session_host(session_id)
    OR public.is_session_member(session_id)
  );

CREATE POLICY "Only admins can directly modify teams"
  ON public.teams
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

REVOKE ALL ON public.teams FROM anon;

-- Drop legacy permissive policies on classroom_sessions
DROP POLICY IF EXISTS "Public read sessions by code" ON public.classroom_sessions;
DROP POLICY IF EXISTS "Public read active classroom sessions" ON public.classroom_sessions;
DROP POLICY IF EXISTS "Hosts can create and manage sessions" ON public.classroom_sessions;

CREATE POLICY "Session members, hosts, and admins can view sessions"
  ON public.classroom_sessions
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR host_id = auth.uid()
    OR public.is_session_member(id)
  );

REVOKE ALL ON public.classroom_sessions FROM anon;

-- Narrow RPCs for permitted participant updates (no score/team/session tampering)
CREATE OR REPLACE FUNCTION public.set_participant_ready(
  p_session_id UUID,
  p_is_ready BOOLEAN
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR p_session_id IS NULL OR p_is_ready IS NULL THEN
    RAISE EXCEPTION 'Invalid request parameters.';
  END IF;

  UPDATE public.session_participants
  SET is_ready = p_is_ready
  WHERE session_id = p_session_id AND user_id = auth.uid();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participant record not found for current user in this session.';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.set_participant_ready(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_participant_ready(UUID, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_participant_display(
  p_session_id UUID,
  p_display_name TEXT,
  p_avatar TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean_name TEXT;
BEGIN
  IF auth.uid() IS NULL OR p_session_id IS NULL THEN
    RAISE EXCEPTION 'Authentication and session ID are required.';
  END IF;

  v_clean_name := trim(COALESCE(p_display_name, ''));
  IF length(v_clean_name) < 1 OR length(v_clean_name) > 60 THEN
    RAISE EXCEPTION 'Display name must be between 1 and 60 characters.';
  END IF;

  UPDATE public.session_participants
  SET display_name = v_clean_name,
      avatar = COALESCE(NULLIF(trim(p_avatar), ''), avatar)
  WHERE session_id = p_session_id AND user_id = auth.uid();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participant record not found for current user in this session.';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.update_participant_display(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_participant_display(UUID, TEXT, TEXT) TO authenticated;

-- Harden join_classroom_session: require authenticated active user, derive identity from auth.uid()
CREATE OR REPLACE FUNCTION public.join_classroom_session(
  p_code TEXT,
  p_display_name TEXT,
  p_avatar TEXT,
  p_preferred_team team_code DEFAULT NULL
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

  SELECT id, display_name, status INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id;

  IF NOT FOUND OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only active accounts may join classroom sessions.');
  END IF;

  v_clean_code := upper(trim(COALESCE(p_code, '')));
  v_clean_name := trim(COALESCE(NULLIF(trim(p_display_name), ''), v_profile.display_name, 'Learner'));

  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Session code is required.');
  END IF;

  SELECT * INTO v_session
  FROM public.classroom_sessions
  WHERE code = v_clean_code AND status IN ('lobby', 'active');

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'No active session found with this code. Verify code with your teacher.');
  END IF;

  -- Return existing participant if already joined (prevents duplicate entries / team hopping)
  SELECT id, team_id INTO v_participant_id, v_assigned_team
  FROM public.session_participants
  WHERE session_id = v_session.id AND user_id = v_user_id;

  IF NOT FOUND THEN
    IF p_preferred_team IN ('alpha', 'beta', 'gamma', 'delta') THEN
      v_assigned_team := p_preferred_team;
    ELSE
      SELECT team_id INTO v_assigned_team
      FROM (
        SELECT t.team_id, COUNT(sp.id) as cnt
        FROM (VALUES ('alpha'::team_code), ('beta'::team_code), ('gamma'::team_code), ('delta'::team_code)) as t(team_id)
        LEFT JOIN public.session_participants sp ON sp.session_id = v_session.id AND sp.team_id = t.team_id
        GROUP BY t.team_id
        ORDER BY cnt ASC, random()
        LIMIT 1
      ) sub;
    END IF;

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

REVOKE ALL ON FUNCTION public.join_classroom_session(TEXT, TEXT, TEXT, team_code) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_classroom_session(TEXT, TEXT, TEXT, team_code) TO authenticated;

-- Replace insecure submit_classroom_score (drop old signature, create server-validated version)
DROP FUNCTION IF EXISTS public.submit_classroom_score(UUID, team_code, INT, BOOLEAN, UUID);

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
  v_session RECORD;
  v_team RECORD;
  v_part RECORD;
  v_expected_answer TEXT;
  v_problem_points INT;
  v_is_correct BOOLEAN;
  v_points_awarded INT;
  v_recent_count INT;
  v_last_submission TIMESTAMPTZ;
  v_clean_problem_id TEXT;
  v_clean_answer TEXT;
  v_clean_submission_id TEXT;
  v_new_completed INT;
  v_new_accuracy INT;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  -- 1. Require verified authenticated user
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to submit classroom scores.');
  END IF;

  -- 2. Reject NULL or malformed parameters
  v_clean_problem_id := trim(COALESCE(p_problem_id, ''));
  v_clean_answer := trim(COALESCE(p_answer, ''));
  v_clean_submission_id := trim(COALESCE(p_submission_id, ''));

  IF p_session_id IS NULL OR p_team_id IS NULL OR v_clean_problem_id = '' OR v_clean_answer = '' OR v_clean_submission_id = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Malformed scoring parameters.');
  END IF;

  IF length(v_clean_submission_id) > 128 OR length(v_clean_answer) > 256 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Scoring parameter length exceeds allowed limit.');
  END IF;

  -- 3. Verify active session
  SELECT * INTO v_session
  FROM public.classroom_sessions
  WHERE id = p_session_id AND status = 'active';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Session is not currently active for scoring.');
  END IF;

  -- 4. Derive participant strictly from auth.uid() and verify membership
  SELECT * INTO v_part
  FROM public.session_participants
  WHERE session_id = p_session_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Caller is not a participant in this session.');
  END IF;

  -- 5. Verify participant belongs to the specified team
  IF v_part.team_id != p_team_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Participant cannot submit scores for another team.');
  END IF;

  -- 6. Verify team exists in this session
  SELECT * INTO v_team
  FROM public.teams
  WHERE session_id = p_session_id AND team_id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Target team does not exist in this session.');
  END IF;

  -- 7. Duplicate submission prevention (idempotency check)
  IF EXISTS (
    SELECT 1 FROM public.classroom_score_submissions
    WHERE session_id = p_session_id
      AND participant_id = v_part.id
      AND submission_id = v_clean_submission_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate submission rejected.');
  END IF;

  -- 8. Submission rate limiting (max 20/min, min 1s cooldown)
  SELECT COUNT(*), MAX(created_at) INTO v_recent_count, v_last_submission
  FROM public.classroom_score_submissions
  WHERE participant_id = v_part.id
    AND created_at > (v_now - INTERVAL '1 minute');

  IF v_recent_count >= 20 OR (v_last_submission IS NOT NULL AND v_last_submission > (v_now - INTERVAL '1 second')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Rate limit exceeded. Please wait before submitting again.');
  END IF;

  -- 9. Server-side problem & expected answer lookup
  SELECT expected_answer, points INTO v_expected_answer, v_problem_points
  FROM public.classroom_session_problems
  WHERE session_id = p_session_id AND problem_id = v_clean_problem_id;

  IF NOT FOUND THEN
    SELECT expected_answer, points INTO v_expected_answer, v_problem_points
    FROM public.classroom_problems
    WHERE id = v_clean_problem_id;
  END IF;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unknown or unassigned problem identifier.');
  END IF;

  -- 10. Server-side answer evaluation (never trust client p_is_correct or p_points)
  v_is_correct := (lower(v_clean_answer) = lower(trim(v_expected_answer)));
  v_points_awarded := CASE WHEN v_is_correct THEN GREATEST(0, LEAST(100, v_problem_points)) ELSE 0 END;

  -- 11. Record submission
  INSERT INTO public.classroom_score_submissions (
    session_id, participant_id, user_id, submission_id, problem_id,
    submitted_answer, is_correct, points_awarded, created_at
  ) VALUES (
    p_session_id, v_part.id, v_user_id, v_clean_submission_id, v_clean_problem_id,
    v_clean_answer, v_is_correct, v_points_awarded, v_now
  );

  -- 12. Atomic updates to team, session, and participant
  v_new_completed := v_team.completed_challenges + CASE WHEN v_is_correct THEN 1 ELSE 0 END;
  v_new_accuracy := CASE
    WHEN (v_new_completed + CASE WHEN v_is_correct THEN 0 ELSE 1 END) > 0
    THEN round((v_new_completed::numeric / (v_new_completed + CASE WHEN v_is_correct THEN 0 ELSE 1 END)::numeric) * 100)
    ELSE 100
  END;

  UPDATE public.teams
  SET score = score + v_points_awarded,
      completed_challenges = v_new_completed,
      accuracy = v_new_accuracy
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

REVOKE ALL ON FUNCTION public.submit_classroom_score(UUID, team_code, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_classroom_score(UUID, team_code, TEXT, TEXT, TEXT) TO authenticated;

-- ==============================================================================
-- PRIORITY 3 & 4: STUDENT AUTHENTICATION, RATE LIMITING, PROVISIONING & SESSIONS
-- ==============================================================================

-- 3A. Request-level throttling table beyond per-account lockout
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  attempt_count INT NOT NULL DEFAULT 0,
  window_start TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  blocked_until TIMESTAMPTZ
);

ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_rate_limits FROM anon, authenticated, public;

-- 4A. Short-lived server-issued student sessions (revoked on logout or suspension)
CREATE TABLE IF NOT EXISTS public.student_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_student_sessions_student ON public.student_sessions (student_id);
ALTER TABLE public.student_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_sessions FROM anon, authenticated, public;

-- 3B. Hardened authenticate_student: strict role='student', status='active', FOR UPDATE,
--     indistinguishable error messages, numeric PIN format, global throttling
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
BEGIN
  v_clean_username := lower(trim(COALESCE(p_username, '')));
  v_clean_pin := trim(COALESCE(p_pin, ''));

  IF v_clean_username = '' OR v_clean_pin = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Username and PIN code are required.');
  END IF;

  -- Global/IP-bucket throttling (max 30 attempts per 5 minutes per IP or global bucket)
  BEGIN
    v_client_ip := NULLIF(trim(split_part(current_setting('request.headers', true)::json->>'x-forwarded-for', ',', 1)), '');
    IF v_client_ip IS NULL THEN
      v_client_ip := NULLIF(trim(current_setting('request.headers', true)::json->>'cf-connecting-ip'), '');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_client_ip := NULL;
  END;

  v_bucket_key := 'student_auth:' || COALESCE(v_client_ip, 'untrusted_ip');

  INSERT INTO public.auth_rate_limits (bucket_key, attempt_count, window_start)
  VALUES (v_bucket_key, 0, v_now)
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT * INTO v_rl FROM public.auth_rate_limits WHERE bucket_key = v_bucket_key FOR UPDATE;

  IF v_rl.blocked_until IS NOT NULL AND v_rl.blocked_until > v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Too many authentication requests. Please try again later.');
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

  -- Enforce numeric PIN format (4-8 digits) without leaking account existence
  IF v_clean_pin !~ '^[0-9]{4,8}$' THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', 'Invalid username or PIN code.');
  END IF;

  -- Lock credential row FOR UPDATE to prevent concurrent lockout bypass
  SELECT * INTO v_cred
  FROM public.student_credentials
  WHERE lower(username) = v_clean_username
  FOR UPDATE;

  IF NOT FOUND THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', 'Invalid username or PIN code.');
  END IF;

  IF v_cred.locked_until IS NOT NULL AND v_cred.locked_until > v_now THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Too many incorrect attempts. Account locked for 15 minutes.'
    );
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_cred.student_id;

  -- Explicitly require role = 'student' AND status = 'active'.
  -- Do NOT emit distinguishable status/role errors to prevent username enumeration.
  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', 'Invalid username or PIN code.');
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

    IF v_cred.failed_attempts + 1 >= v_max_attempts THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Too many incorrect attempts. Account locked for 15 minutes.'
      );
    END IF;

    RETURN jsonb_build_object('success', false, 'error', 'Invalid username or PIN code.');
  END IF;
END;
$$;

-- 3C. Hardened provision_student_credential: active admin OR assigned active teacher; target must be student; numeric PIN
CREATE OR REPLACE FUNCTION public.provision_student_credential(
  p_student_id UUID,
  p_username TEXT,
  p_pin TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_student RECORD;
  v_clean_username TEXT;
  v_clean_pin TEXT;
  v_is_assigned_teacher BOOLEAN := false;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  v_clean_username := lower(trim(COALESCE(p_username, '')));
  v_clean_pin := trim(COALESCE(p_pin, ''));

  IF v_clean_username = '' OR v_clean_username !~ '^[a-z0-9._-]{3,50}$' THEN
    RAISE EXCEPTION 'Invalid student username format.';
  END IF;

  IF v_clean_pin !~ '^[0-9]{4,8}$' THEN
    RAISE EXCEPTION 'Student PIN must be 4 to 8 numeric digits.';
  END IF;

  -- Verify target exists and is strictly a student
  SELECT id, role, teacher_id, classroom_id INTO v_student
  FROM public.profiles
  WHERE id = p_student_id;

  IF NOT FOUND OR v_student.role != 'student' THEN
    RAISE EXCEPTION 'Target account is not a valid student profile.';
  END IF;

  IF NOT public.is_admin() THEN
    IF NOT public.is_teacher() THEN
      RAISE EXCEPTION 'Unauthorized: Only active teachers or administrators can provision student credentials.';
    END IF;

    SELECT (
      v_student.teacher_id = v_caller_id
      OR EXISTS (
        SELECT 1 FROM public.classrooms c
        WHERE c.id = v_student.classroom_id AND c.teacher_id = v_caller_id
      )
      OR EXISTS (
        SELECT 1 FROM public.classroom_members cm
        JOIN public.classrooms c ON c.id = cm.classroom_id
        WHERE cm.student_id = p_student_id AND c.teacher_id = v_caller_id
      )
    ) INTO v_is_assigned_teacher;

    IF NOT v_is_assigned_teacher THEN
      RAISE EXCEPTION 'Unauthorized: Teachers may only provision credentials for students in their assigned classrooms.';
    END IF;
  END IF;

  INSERT INTO public.student_credentials (
    student_id, username, pin_hash, created_at, updated_at
  ) VALUES (
    p_student_id, v_clean_username, crypt(v_clean_pin, gen_salt('bf', 10)), now(), now()
  )
  ON CONFLICT (student_id) DO UPDATE SET
    username = v_clean_username,
    pin_hash = crypt(v_clean_pin, gen_salt('bf', 10)),
    failed_attempts = 0,
    locked_until = NULL,
    updated_at = now();

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.provision_student_credential(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_student_credential(UUID, TEXT, TEXT) TO authenticated;

-- 3D. Hardened reset_student_pin: requires active admin OR active assigned teacher; numeric PIN; target must be student
CREATE OR REPLACE FUNCTION public.reset_student_pin(
  p_student_id UUID,
  p_new_pin TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_student RECORD;
  v_is_assigned_teacher BOOLEAN := false;
  v_clean_pin TEXT;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  v_clean_pin := trim(COALESCE(p_new_pin, ''));
  IF v_clean_pin !~ '^[0-9]{4,8}$' THEN
    RAISE EXCEPTION 'Student PIN must be 4 to 8 numeric digits.';
  END IF;

  SELECT id, role, username, teacher_id, classroom_id INTO v_student
  FROM public.profiles
  WHERE id = p_student_id;

  IF NOT FOUND OR v_student.role != 'student' THEN
    RAISE EXCEPTION 'Target account is not a valid student profile.';
  END IF;

  IF NOT public.is_admin() THEN
    IF NOT public.is_teacher() THEN
      RAISE EXCEPTION 'Unauthorized: Only active teachers or administrators can reset student PINs.';
    END IF;

    SELECT (
      v_student.teacher_id = v_caller_id
      OR EXISTS (
        SELECT 1 FROM public.classrooms c
        WHERE c.id = v_student.classroom_id AND c.teacher_id = v_caller_id
      )
      OR EXISTS (
        SELECT 1 FROM public.classroom_members cm
        JOIN public.classrooms c ON c.id = cm.classroom_id
        WHERE cm.student_id = p_student_id AND c.teacher_id = v_caller_id
      )
    ) INTO v_is_assigned_teacher;

    IF NOT v_is_assigned_teacher THEN
      RAISE EXCEPTION 'Unauthorized: You do not have permission to reset credentials for this student.';
    END IF;
  END IF;

  -- Upsert handles legacy students whose PINs were not previously migrated
  INSERT INTO public.student_credentials (
    student_id, username, pin_hash, failed_attempts, locked_until, created_at, updated_at
  ) VALUES (
    p_student_id,
    lower(trim(COALESCE(v_student.username, 'student_' || left(p_student_id::text, 8)))),
    crypt(v_clean_pin, gen_salt('bf', 10)),
    0, NULL, now(), now()
  )
  ON CONFLICT (student_id) DO UPDATE SET
    pin_hash = crypt(v_clean_pin, gen_salt('bf', 10)),
    failed_attempts = 0,
    locked_until = NULL,
    updated_at = now();

  -- Revoke any active sessions so old credentials cannot persist
  UPDATE public.student_sessions
  SET revoked_at = now()
  WHERE student_id = p_student_id AND revoked_at IS NULL;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.reset_student_pin(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reset_student_pin(UUID, TEXT) TO authenticated;

-- 4B. Server-issued short-lived student session RPCs (complements Edge Function JWT exchange)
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
  VALUES (v_student_id, v_token_hash, v_expires_at);

  RETURN jsonb_build_object(
    'success', true,
    'sessionToken', v_raw_token,
    'expiresAt', v_expires_at,
    'profile', v_auth->'profile'
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.issue_student_session(TEXT, TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.verify_student_session(
  p_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_token_hash TEXT;
  v_sess RECORD;
  v_profile RECORD;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF p_token IS NULL OR length(trim(p_token)) < 32 THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Invalid session token.');
  END IF;

  v_token_hash := encode(digest(trim(p_token), 'sha256'), 'hex');

  SELECT * INTO v_sess
  FROM public.student_sessions
  WHERE token_hash = v_token_hash;

  IF NOT FOUND OR v_sess.revoked_at IS NOT NULL OR v_sess.expires_at <= v_now THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Student session expired or revoked.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_sess.student_id;
  IF NOT FOUND OR v_profile.status != 'active' OR v_profile.role != 'student' THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Student account is no longer active.');
  END IF;

  RETURN jsonb_build_object(
    'valid', true,
    'studentId', v_profile.id,
    'expiresAt', v_sess.expires_at
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.verify_student_session(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.revoke_student_session(
  p_token TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_token_hash TEXT;
BEGIN
  IF p_token IS NULL OR trim(p_token) = '' THEN
    RETURN false;
  END IF;
  v_token_hash := encode(digest(trim(p_token), 'sha256'), 'hex');
  UPDATE public.student_sessions
  SET revoked_at = timezone('utc'::text, now())
  WHERE token_hash = v_token_hash AND revoked_at IS NULL;
  RETURN FOUND;
END;
$$;

GRANT EXECUTE ON FUNCTION public.revoke_student_session(TEXT) TO anon, authenticated;

-- ==============================================================================
-- PRIORITY 5: SECURE REALTIME AUTHORIZATION
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.can_access_session_realtime(p_topic TEXT)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
DECLARE
  v_session_id_text TEXT;
  v_session_id UUID;
BEGIN
  IF auth.uid() IS NULL OR p_topic IS NULL THEN
    RETURN false;
  END IF;

  IF public.is_admin() THEN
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
  RETURN public.is_session_host(v_session_id) OR public.is_session_member(v_session_id);
END;
$$;

REVOKE ALL ON FUNCTION public.can_access_session_realtime(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_session_realtime(TEXT) TO authenticated;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'realtime' AND table_name = 'messages'
  ) THEN
    EXECUTE 'ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Authorized session members can receive realtime" ON realtime.messages';
    EXECUTE 'CREATE POLICY "Authorized session members can receive realtime" ON realtime.messages FOR SELECT TO authenticated USING (public.can_access_session_realtime(realtime.topic()))';
    EXECUTE 'DROP POLICY IF EXISTS "Authorized session members can send realtime" ON realtime.messages';
    EXECUTE 'CREATE POLICY "Authorized session members can send realtime" ON realtime.messages FOR INSERT TO authenticated WITH CHECK (public.can_access_session_realtime(realtime.topic()))';
  END IF;
END $$;

-- ==============================================================================
-- PRIORITY 6 & 7: ADMIN HARDENING, SUPER-ADMIN RBAC & ATOMIC OPERATIONS
-- ==============================================================================

-- 6A. Super-administrator flag for sensitive role escalation
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN NOT NULL DEFAULT false;

-- 7A. Classroom status column (so updateClassroomStatus persists real state)
ALTER TABLE public.classrooms
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'archived', 'flagged'));

-- 6B. Hardened table privileges on admin_audit_logs (no UPDATE, DELETE, TRUNCATE, INSERT by clients)
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.admin_audit_logs FROM anon, authenticated, public;

-- 6C. Restrict generic audit creation: internal SECURITY DEFINER helper only
REVOKE ALL ON FUNCTION public.log_admin_audit_event(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.log_admin_audit_event(
  p_action TEXT,
  p_target_resource TEXT,
  p_details TEXT,
  p_status TEXT DEFAULT 'success'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_admin_profile RECORD;
  v_log_id UUID;
  v_client_ip TEXT := NULL;
  v_xff TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only authenticated administrators can generate security audit records.';
  END IF;

  SELECT display_name, email INTO v_admin_profile
  FROM public.profiles
  WHERE id = v_admin_id AND role = 'admin' AND status = 'active';

  IF NOT FOUND OR v_admin_profile.email IS NULL OR trim(v_admin_profile.email) = '' OR v_admin_profile.display_name IS NULL THEN
    RAISE EXCEPTION 'Administrator identity could not be verified from profile records.';
  END IF;

  -- Extract client IP strictly from trusted proxy headers; never fabricate an IP
  BEGIN
    v_xff := current_setting('request.headers', true)::json->>'x-forwarded-for';
    IF v_xff IS NOT NULL AND trim(v_xff) != '' THEN
      v_client_ip := NULLIF(trim(split_part(v_xff, ',', 1)), '');
    END IF;
    IF v_client_ip IS NULL THEN
      v_client_ip := NULLIF(trim(current_setting('request.headers', true)::json->>'cf-connecting-ip'), '');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_client_ip := NULL;
  END;

  INSERT INTO public.admin_audit_logs (
    admin_id,
    admin_email,
    admin_name,
    action,
    target_resource,
    details,
    ip_address,
    status
  ) VALUES (
    v_admin_id,
    v_admin_profile.email,
    v_admin_profile.display_name,
    p_action,
    p_target_resource,
    p_details,
    v_client_ip,
    CASE WHEN p_status IN ('success', 'flagged', 'denied') THEN p_status ELSE 'success' END
  )
  RETURNING id INTO v_log_id;

  RETURN v_log_id;
END;
$$;

-- Keep internal-only execution on log_admin_audit_event
REVOKE ALL ON FUNCTION public.log_admin_audit_event(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- 6D. Update admin_update_user_status to also revoke student_sessions on suspension
CREATE OR REPLACE FUNCTION public.admin_update_user_status(
  p_user_id UUID,
  p_new_status TEXT,
  p_reason TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_status TEXT;
  v_target_name TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_new_status NOT IN ('active', 'suspended', 'pending_approval') THEN
    RAISE EXCEPTION 'Invalid account status specified.';
  END IF;

  SELECT status, display_name INTO v_old_status, v_target_name
  FROM public.profiles
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user profile not found.';
  END IF;

  UPDATE public.profiles
  SET status = p_new_status,
      updated_at = timezone('utc'::text, now())
  WHERE id = p_user_id;

  IF p_new_status != 'active' THEN
    UPDATE public.student_sessions
    SET revoked_at = timezone('utc'::text, now())
    WHERE student_id = p_user_id AND revoked_at IS NULL;
  END IF;

  PERFORM public.log_admin_audit_event(
    CASE WHEN p_new_status = 'suspended' THEN 'USER_SUSPENDED' ELSE 'USER_STATUS_CHANGE' END,
    format('User: %s (%s)', v_target_name, p_user_id),
    format('Status changed from %s to %s. Reason: %s', v_old_status, p_new_status, COALESCE(p_reason, 'No reason provided.')),
    CASE WHEN p_new_status = 'suspended' THEN 'flagged' ELSE 'success' END
  );

  RETURN true;
END;
$$;

-- 6E. Harden admin_update_user_role: super-admin required for admin escalation/demotion
CREATE OR REPLACE FUNCTION public.admin_update_user_role(
  p_user_id UUID,
  p_new_role user_role_type,
  p_reason TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_role user_role_type;
  v_target_name TEXT;
  v_caller_super BOOLEAN := false;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Administrators cannot modify their own role.';
  END IF;

  SELECT role, display_name INTO v_old_role, v_target_name
  FROM public.profiles
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user profile not found.';
  END IF;

  IF p_new_role::text = 'admin' OR v_old_role::text = 'admin' THEN
    SELECT COALESCE(is_super_admin, false) INTO v_caller_super
    FROM public.profiles
    WHERE id = auth.uid();

    IF NOT v_caller_super THEN
      RAISE EXCEPTION 'Super-administrator permission required to grant or revoke admin roles.';
    END IF;
  END IF;

  UPDATE public.profiles
  SET role = p_new_role,
      updated_at = timezone('utc'::text, now())
  WHERE id = p_user_id;

  PERFORM public.log_admin_audit_event(
    'USER_ROLE_CHANGED',
    format('User: %s (%s)', v_target_name, p_user_id),
    format('Role changed from %s to %s. Reason: %s', v_old_role, p_new_role, COALESCE(p_reason, 'No reason provided.')),
    'success'
  );

  RETURN true;
END;
$$;

-- 6F. Atomic Classroom Status Update RPC
CREATE OR REPLACE FUNCTION public.admin_update_classroom_status(
  p_classroom_id UUID,
  p_status TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_classroom_name TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_status NOT IN ('active', 'archived', 'flagged') THEN
    RAISE EXCEPTION 'Invalid classroom status.';
  END IF;

  SELECT name INTO v_classroom_name FROM public.classrooms WHERE id = p_classroom_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Classroom not found.';
  END IF;

  UPDATE public.classrooms
  SET status = p_status
  WHERE id = p_classroom_id;

  PERFORM public.log_admin_audit_event(
    'CLASSROOM_STATUS_UPDATED',
    format('Classroom: %s (%s)', v_classroom_name, p_classroom_id),
    format('Status set to %s. %s', p_status, COALESCE(p_reason, '')),
    CASE WHEN p_status = 'flagged' THEN 'flagged' ELSE 'success' END
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_classroom_status(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_classroom_status(UUID, TEXT, TEXT) TO authenticated;

-- 6G. Atomic Module Config Update RPC
CREATE OR REPLACE FUNCTION public.admin_update_module_config(
  p_module_id TEXT,
  p_updates JSONB
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  UPDATE public.module_configs
  SET is_active = COALESCE((p_updates->>'isActive')::boolean, is_active),
      is_featured = COALESCE((p_updates->>'isFeatured')::boolean, is_featured),
      title = COALESCE(NULLIF(trim(p_updates->>'title'), ''), title),
      description = COALESCE(NULLIF(trim(p_updates->>'description'), ''), description),
      updated_at = timezone('utc'::text, now())
  WHERE id = p_module_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Module configuration not found.';
  END IF;

  PERFORM public.log_admin_audit_event(
    'MODULE_CONFIG_UPDATED',
    format('Module: %s', p_module_id),
    format('Admin modified module configuration.'),
    'success'
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_module_config(TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_module_config(TEXT, JSONB) TO authenticated;

-- 6H. Atomic Privacy Request Status Update RPC
CREATE OR REPLACE FUNCTION public.admin_update_privacy_request(
  p_request_id UUID,
  p_status TEXT,
  p_admin_notes TEXT DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_status NOT IN ('pending', 'reviewing', 'completed', 'rejected') THEN
    RAISE EXCEPTION 'Invalid privacy request status.';
  END IF;

  UPDATE public.privacy_requests
  SET status = p_status,
      admin_notes = COALESCE(p_admin_notes, admin_notes),
      resolved_at = timezone('utc'::text, now()),
      resolved_by = auth.uid()
  WHERE id = p_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Privacy request not found.';
  END IF;

  PERFORM public.log_admin_audit_event(
    'PRIVACY_REQUEST_' || upper(p_status),
    format('Request: %s', p_request_id),
    COALESCE(p_admin_notes, format('Status updated to %s', p_status)),
    'success'
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_privacy_request(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_privacy_request(UUID, TEXT, TEXT) TO authenticated;

-- 6I. Atomic Platform Settings Update RPC
CREATE OR REPLACE FUNCTION public.admin_update_platform_settings(
  p_settings JSONB
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  UPDATE public.platform_settings
  SET maintenance_mode = COALESCE((p_settings->>'maintenanceMode')::boolean, maintenance_mode),
      public_registration_open = COALESCE((p_settings->>'publicRegistrationOpen')::boolean, public_registration_open),
      guest_access_enabled = COALESCE((p_settings->>'guestAccessEnabled')::boolean, guest_access_enabled),
      strict_child_privacy = COALESCE((p_settings->>'strictChildPrivacy')::boolean, strict_child_privacy),
      system_notice_text = COALESCE(p_settings->>'systemNoticeText', system_notice_text),
      system_notice_active = COALESCE((p_settings->>'systemNoticeActive')::boolean, system_notice_active),
      updated_at = timezone('utc'::text, now())
  WHERE id = 'global_config';

  PERFORM public.log_admin_audit_event(
    'PLATFORM_SETTINGS_UPDATED',
    'GLOBAL_CONFIG',
    'Updated global platform configuration settings.',
    'success'
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_platform_settings(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_settings(JSONB) TO authenticated;

-- 6J. Atomic Account Deletion RPC (deletes credentials, sessions, profile & logs audit in 1 transaction)
CREATE OR REPLACE FUNCTION public.admin_delete_user_account(
  p_user_id UUID,
  p_reason TEXT DEFAULT 'Account deleted by administrator.'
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

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Administrators cannot delete their own account.';
  END IF;

  SELECT id, display_name, role INTO v_target
  FROM public.profiles
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user account not found.';
  END IF;

  IF v_target.role::text = 'admin' THEN
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_super_admin = true) THEN
      RAISE EXCEPTION 'Super-administrator permission required to delete an administrator account.';
    END IF;
  END IF;

  DELETE FROM public.student_sessions WHERE student_id = p_user_id;
  DELETE FROM public.student_credentials WHERE student_id = p_user_id;
  DELETE FROM public.profiles WHERE id = p_user_id;

  PERFORM public.log_admin_audit_event(
    'USER_DELETED_PERMANENTLY',
    format('User: %s (%s)', v_target.display_name, p_user_id),
    COALESCE(p_reason, 'Account and associated learning records deleted per administrator action.'),
    'flagged'
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_user_account(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_user_account(UUID, TEXT) TO authenticated;
