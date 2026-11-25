-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125040000_phase_1_1_2_security_hardening.sql
-- Phase 1.1.2 Security Remediation (Priorities 1 - 6)
-- Forward-only migration. Preserves all prior migrations.
-- ==============================================================================

-- ==============================================================================
-- PRIORITY 6: ALIGN CANONICAL SERVER-SIDE MULTIPLAYER PROBLEM ANSWERS
-- ==============================================================================
INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points)
VALUES
  ('fraction-team-1', 'fraction-zirna', 'Collaborative Fraction Division (1/4)', '4:1', 100),
  ('grid-collab-1', 'fraction-grid', 'Collaborative Grid Challenge (75% Target)', '75', 100),
  ('symmetry-team-1', 'symmetry-match', 'Team Symmetry Reflection', '1,3,4,6,11', 100),
  ('optics-pred-1', 'optics-lab', 'Biconvex Lens at 2f Prediction', '30', 100),
  ('abacus-relay-1', 'abacus-math', 'Abacus Three-Stage Relay (348 + 275)', '623', 100),
  ('coord-def-1', 'coordinate-defense', 'Quadrant II Artillery Defense (-4, +6)', '-4,6', 100),
  ('numline-race-1', 'number-line-cruiser', 'Signed Integer Team Race (-3 + 8 - 4)', '1', 100)
ON CONFLICT (id) DO UPDATE SET
  expected_answer = EXCLUDED.expected_answer,
  title = EXCLUDED.title,
  points = EXCLUDED.points;

-- ==============================================================================
-- PRIORITY 2: AUTHORITATIVE STUDENT SESSION VERIFICATION & REVOCATION HELPERS
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.has_active_student_session(p_student_id UUID)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF p_student_id IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.student_sessions s ON s.student_id = p.id
    WHERE p.id = p_student_id
      AND p.role = 'student'
      AND p.status = 'active'
      AND s.revoked_at IS NULL
      AND s.expires_at > v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.has_active_student_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_active_student_session(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_all_my_student_sessions()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.student_sessions
  SET revoked_at = timezone('utc'::text, now())
  WHERE student_id = auth.uid() AND revoked_at IS NULL;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_all_my_student_sessions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_all_my_student_sessions() TO authenticated;

-- ==============================================================================
-- PRIORITY 1 & 5: HARDEN join_classroom_session & submit_classroom_score
-- Enforce active student role/status + active student_session + balanced teams
-- ==============================================================================

-- Drop old 4-arg signature and replace with balanced-only 3-arg + legacy-safe overload
DROP FUNCTION IF EXISTS public.join_classroom_session(TEXT, TEXT, TEXT, team_code);

CREATE OR REPLACE FUNCTION public.join_classroom_session(
  p_code TEXT,
  p_display_name TEXT,
  p_avatar TEXT,
  p_preferred_team team_code DEFAULT NULL -- Ignored for students; retained only for signature compatibility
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

  -- Priority 1: Explicitly require active student profile and active student session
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

  SELECT * INTO v_session
  FROM public.classroom_sessions
  WHERE code = v_clean_code AND status IN ('lobby', 'active');

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'No active session found with this code. Verify code with your teacher.');
  END IF;

  -- Priority 5: Prevent team switching on repeated joins; always return existing team if already joined
  SELECT id, team_id INTO v_participant_id, v_assigned_team
  FROM public.session_participants
  WHERE session_id = v_session.id AND user_id = v_user_id;

  IF NOT FOUND THEN
    -- Ignore client-supplied p_preferred_team; enforce server-balanced assignment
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

REVOKE ALL ON FUNCTION public.join_classroom_session(TEXT, TEXT, TEXT, team_code) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_classroom_session(TEXT, TEXT, TEXT, team_code) TO authenticated;

-- Priority 1: Enforce active student profile + active student session in submit_classroom_score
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
  -- 1. Require verified authenticated active student with active non-revoked session
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required to submit classroom scores.');
  END IF;

  SELECT id, role, status INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id;

  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only active student accounts may submit scores.');
  END IF;

  IF NOT public.has_active_student_session(v_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student session expired or revoked. Please sign in again.');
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

  -- 10. Server-side answer evaluation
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

-- Enforce active profile status on narrow participant RPCs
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

  IF NOT public.has_active_student_session(auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized: Active student session required.';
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

  IF NOT public.has_active_student_session(auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized: Active student session required.';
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

-- ==============================================================================
-- PRIORITY 4: HARDEN AUTHENTICATION RATE LIMITING (NO SHARED FALLBACK BUCKET)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.extract_trusted_client_ip()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_headers JSON;
  v_candidate TEXT;
BEGIN
  BEGIN
    v_headers := current_setting('request.headers', true)::json;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;

  IF v_headers IS NULL THEN
    RETURN NULL;
  END IF;

  -- Prefer single-value proxy header from Cloudflare / Supabase gateway
  v_candidate := NULLIF(trim(v_headers->>'cf-connecting-ip'), '');
  IF v_candidate IS NULL THEN
    -- Use first hop only if strictly matching valid IPv4 or IPv6 characters
    v_candidate := NULLIF(trim(split_part(v_headers->>'x-forwarded-for', ',', 1)), '');
  END IF;

  IF v_candidate IS NOT NULL AND (
    v_candidate ~ '^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$'
    OR v_candidate ~ '^[0-9a-fA-F:]{2,45}$'
  ) THEN
    RETURN v_candidate;
  END IF;

  RETURN NULL;
END;
$$;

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

  -- Priority 4: Trusted IP extraction; if unavailable/spoofed, scope throttle bucket per-username
  -- (never use a single shared global bucket that could DoS all students)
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

  IF v_clean_pin !~ '^[0-9]{4,8}$' THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', 'Invalid username or PIN code.');
  END IF;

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

-- ==============================================================================
-- PRIORITY 3: RECOVERABLE, IDEMPOTENT ACCOUNT DELETION WORKFLOW
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.account_deletion_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id UUID NOT NULL UNIQUE,
  target_email TEXT,
  target_display_name TEXT,
  target_role user_role_type,
  requested_by UUID NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_auth_delete', 'failed_auth_delete', 'completed')),
  last_error TEXT,
  attempts INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  completed_at TIMESTAMPTZ
);

ALTER TABLE public.account_deletion_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_deletion_jobs FROM anon, authenticated, public;

-- Step 1: Begin/Retry Deletion (suspends user, revokes sessions, creates/updates idempotent job)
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

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Administrators cannot delete their own account.';
  END IF;

  -- Check if an existing deletion job already exists (idempotent retry support)
  SELECT * INTO v_job FROM public.account_deletion_jobs WHERE target_user_id = p_user_id FOR UPDATE;
  IF FOUND THEN
    IF v_job.status = 'completed' THEN
      RETURN jsonb_build_object('status', 'already_completed', 'targetUserId', p_user_id);
    END IF;

    IF v_job.target_role::text = 'admin' AND NOT EXISTS (
      SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_super_admin = true
    ) THEN
      RAISE EXCEPTION 'Super-administrator permission required to delete an administrator account.';
    END IF;

    UPDATE public.account_deletion_jobs
    SET status = 'pending_auth_delete',
        attempts = attempts + 1,
        updated_at = v_now
    WHERE target_user_id = p_user_id;

    RETURN jsonb_build_object('status', 'retry_ready', 'targetUserId', p_user_id, 'attempts', v_job.attempts + 1);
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

  -- Immediately suspend profile and revoke active sessions before external auth deletion
  UPDATE public.profiles SET status = 'suspended', updated_at = v_now WHERE id = p_user_id;
  UPDATE public.student_sessions SET revoked_at = v_now WHERE student_id = p_user_id AND revoked_at IS NULL;

  INSERT INTO public.account_deletion_jobs (
    target_user_id, target_email, target_display_name, target_role, requested_by, status, attempts, created_at, updated_at
  ) VALUES (
    p_user_id, v_target.email, v_target.display_name, v_target.role, auth.uid(), 'pending_auth_delete', 1, v_now, v_now
  );

  PERFORM public.log_admin_audit_event(
    'USER_DELETION_INITIATED',
    format('User: %s (%s)', v_target.display_name, p_user_id),
    COALESCE(p_reason, 'Account deletion initiated.'),
    'flagged'
  );

  RETURN jsonb_build_object('status', 'ready', 'targetUserId', p_user_id, 'attempts', 1);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_begin_user_deletion(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_begin_user_deletion(UUID, TEXT) TO authenticated;

-- Step 2A: Record Auth Deletion Failure (preserves profile in suspended state for safe retry)
CREATE OR REPLACE FUNCTION public.admin_record_deletion_failure(
  p_user_id UUID,
  p_error TEXT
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

  UPDATE public.account_deletion_jobs
  SET status = 'failed_auth_delete',
      last_error = left(COALESCE(p_error, 'Auth deletion failed'), 500),
      updated_at = timezone('utc'::text, now())
  WHERE target_user_id = p_user_id AND status != 'completed';

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_record_deletion_failure(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_record_deletion_failure(UUID, TEXT) TO authenticated;

-- Step 2B: Finalize Application Record Deletion after Auth User is deleted (idempotent)
CREATE OR REPLACE FUNCTION public.admin_finalize_user_deletion(
  p_user_id UUID,
  p_reason TEXT DEFAULT 'Account permanently deleted by administrator.'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job RECORD;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  SELECT * INTO v_job FROM public.account_deletion_jobs WHERE target_user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deletion job not initialized for user.';
  END IF;

  -- Idempotent: if already completed, return true without duplicating audit records
  IF v_job.status = 'completed' THEN
    RETURN true;
  END IF;

  DELETE FROM public.student_sessions WHERE student_id = p_user_id;
  DELETE FROM public.student_credentials WHERE student_id = p_user_id;
  DELETE FROM public.profiles WHERE id = p_user_id;

  UPDATE public.account_deletion_jobs
  SET status = 'completed',
      last_error = NULL,
      completed_at = v_now,
      updated_at = v_now
  WHERE target_user_id = p_user_id;

  PERFORM public.log_admin_audit_event(
    'USER_DELETED_PERMANENTLY',
    format('User: %s (%s)', COALESCE(v_job.target_display_name, 'Unknown'), p_user_id),
    COALESCE(p_reason, 'Account and associated learning records deleted per administrator action.'),
    'flagged'
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_finalize_user_deletion(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_finalize_user_deletion(UUID, TEXT) TO authenticated;
