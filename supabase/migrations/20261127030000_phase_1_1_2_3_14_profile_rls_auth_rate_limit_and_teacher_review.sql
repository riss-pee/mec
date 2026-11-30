-- ============================================================================
-- Zirna STEM Studio — Phase 1.1.2.3.14
-- Profile Privacy RLS, Hardened Student Auth Rate Limiting & Atomic Teacher Review
--
-- Scope:
--   1. CRITICAL-01: Remove unrestricted public profile SELECT disclosure;
--      revoke profile table access from anon & PUBLIC; enforce row-scoped
--      authenticated policies for self, assigned teachers, and admins.
--   2. HIGH-02: Harden student-auth IP propagation, independent IP & account
--      rate-limit buckets (with deterministic FOR UPDATE locking), bounded
--      anti-weaponization cooldowns, reset on valid login, and safe logging
--      into auth_security_events (never logging PINs or secret hashes).
--   3. MEDIUM-01: Atomic, auditable admin_review_teacher_application() RPC
--      replacing split client-side updates to teacher_applications & profiles.
--
-- Preserves all Phase 1.1.2.3.11-3.13 XP ledger, attempt issuance,
-- authorization locks, and reconciliation invariants.
-- ============================================================================

-- ============================================================================
-- 1. CRITICAL-01: Profile Privacy & Least-Privilege RLS
-- ============================================================================

DROP POLICY IF EXISTS "Public read profiles" ON public.profiles;
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
DROP POLICY IF EXISTS "Admins can view all profiles" ON public.profiles;
DROP POLICY IF EXISTS "Teachers can view assigned students" ON public.profiles;

REVOKE ALL ON public.profiles FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

-- Recursion-safe helper evaluating explicit teacher -> student assignment.
CREATE OR REPLACE FUNCTION public.is_teacher_of_student(p_student_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles s
    WHERE s.id = p_student_id
      AND s.role = 'student'
      AND (
        s.teacher_id = auth.uid()
        OR EXISTS (
          SELECT 1
          FROM public.classrooms c
          WHERE c.id = s.classroom_id
            AND c.teacher_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1
          FROM public.classroom_members cm
          JOIN public.classrooms c ON c.id = cm.classroom_id
          WHERE cm.student_id = s.id
            AND c.teacher_id = auth.uid()
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION public.is_teacher_of_student(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_teacher_of_student(UUID) TO authenticated;

CREATE POLICY "Users can view own profile"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

CREATE POLICY "Admins can view all profiles"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

CREATE POLICY "Teachers can view assigned students"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (
    public.is_teacher()
    AND role = 'student'
    AND public.is_teacher_of_student(id)
  );

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);


-- ============================================================================
-- 2. HIGH-02: Auth Security Events & Hardened Student Authentication
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.auth_security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  event_type TEXT NOT NULL,
  bucket_key TEXT,
  username TEXT,
  student_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  client_ip TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_auth_security_events_created_at
  ON public.auth_security_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_security_events_type
  ON public.auth_security_events (event_type);

ALTER TABLE public.auth_security_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.auth_security_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.auth_security_events TO authenticated;
GRANT ALL ON public.auth_security_events TO service_role;

DROP POLICY IF EXISTS "Admins can view auth security events" ON public.auth_security_events;
CREATE POLICY "Admins can view auth security events"
  ON public.auth_security_events
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Strict single-IP header extraction fallback (ignores arbitrary X-Forwarded-For chains).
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
    v_candidate := NULLIF(trim(v_headers->>'x-real-ip'), '');
  END IF;

  IF v_candidate IS NULL OR position(',' IN v_candidate) > 0 THEN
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

-- Replace 2-argument overloads cleanly so no unhardened signature remains callable.
DROP FUNCTION IF EXISTS public.issue_student_session(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.authenticate_student(TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.authenticate_student(
  p_username TEXT,
  p_pin TEXT,
  p_client_ip TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cred RECORD;
  v_profile RECORD;
  v_ip_rl RECORD;
  v_acct_rl RECORD;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_cred_threshold INT := 5;
  v_ip_threshold INT := 30;
  v_acct_threshold INT := 12;
  v_window_interval INTERVAL := INTERVAL '5 minutes';
  v_ip_block_interval INTERVAL := INTERVAL '5 minutes';
  v_acct_cooldown_interval INTERVAL := INTERVAL '2 minutes';
  v_clean_username TEXT;
  v_clean_pin TEXT;
  v_resolved_ip TEXT := NULL;
  v_ip_bucket TEXT := NULL;
  v_acct_bucket TEXT;
  v_bucket_iter TEXT;
  v_next_fails INT;
  v_cooldown INTERVAL;
  v_generic_error CONSTANT TEXT := 'Invalid username or PIN code.';
BEGIN
  v_clean_username := lower(trim(COALESCE(p_username, '')));
  v_clean_pin := trim(COALESCE(p_pin, ''));

  IF v_clean_username = '' OR v_clean_pin = '' THEN
    PERFORM crypt(COALESCE(NULLIF(v_clean_pin, ''), '000000'), '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  -- Validate explicit edge-supplied single IP strictly via INET; fallback only to trusted single-IP header.
  IF NULLIF(trim(COALESCE(p_client_ip, '')), '') IS NOT NULL
     AND position(',' IN p_client_ip) = 0 THEN
    BEGIN
      v_resolved_ip := host(trim(p_client_ip)::inet);
    EXCEPTION WHEN OTHERS THEN
      v_resolved_ip := NULL;
    END;
  END IF;

  IF v_resolved_ip IS NULL THEN
    v_resolved_ip := public.extract_trusted_client_ip();
  END IF;

  IF v_resolved_ip IS NOT NULL THEN
    v_ip_bucket := 'student_auth:ip:' || v_resolved_ip;
  END IF;
  v_acct_bucket := 'student_auth:acct:' || left(v_clean_username, 64);

  -- Create both isolated buckets as needed (never use a shared global untrusted bucket).
  IF v_ip_bucket IS NOT NULL THEN
    INSERT INTO public.auth_rate_limits (bucket_key, attempt_count, window_start)
    VALUES (v_ip_bucket, 0, v_now)
    ON CONFLICT (bucket_key) DO NOTHING;
  END IF;

  INSERT INTO public.auth_rate_limits (bucket_key, attempt_count, window_start)
  VALUES (v_acct_bucket, 0, v_now)
  ON CONFLICT (bucket_key) DO NOTHING;

  -- Lock active rate-limit bucket rows in deterministic lexicographical order (deadlock-free).
  FOR v_bucket_iter IN
    SELECT bucket_key
    FROM public.auth_rate_limits
    WHERE bucket_key IN (v_acct_bucket, COALESCE(v_ip_bucket, v_acct_bucket))
    ORDER BY bucket_key
    FOR UPDATE
  LOOP
    -- Row locked cleanly in canonical order
  END LOOP;

  IF v_ip_bucket IS NOT NULL THEN
    SELECT * INTO v_ip_rl FROM public.auth_rate_limits WHERE bucket_key = v_ip_bucket;
    IF v_ip_rl.blocked_until IS NOT NULL AND v_ip_rl.blocked_until > v_now THEN
      PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
      INSERT INTO public.auth_security_events (event_type, bucket_key, username, client_ip, details)
      VALUES (
        'STUDENT_AUTH_BLOCKED_ATTEMPT',
        v_ip_bucket,
        left(v_clean_username, 64),
        v_resolved_ip,
        jsonb_build_object('reason', 'ip_rate_limit', 'blocked_until', v_ip_rl.blocked_until)
      );
      RETURN jsonb_build_object('success', false, 'error', v_generic_error);
    END IF;
  END IF;

  SELECT * INTO v_acct_rl FROM public.auth_rate_limits WHERE bucket_key = v_acct_bucket;
  IF v_acct_rl.blocked_until IS NOT NULL AND v_acct_rl.blocked_until > v_now THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    INSERT INTO public.auth_security_events (event_type, bucket_key, username, client_ip, details)
    VALUES (
      'STUDENT_AUTH_BLOCKED_ATTEMPT',
      v_acct_bucket,
      left(v_clean_username, 64),
      v_resolved_ip,
      jsonb_build_object('reason', 'account_cooldown', 'blocked_until', v_acct_rl.blocked_until)
    );
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  -- Increment isolated IP bucket (when trusted single IP is known).
  IF v_ip_bucket IS NOT NULL THEN
    IF v_ip_rl.window_start < (v_now - v_window_interval) THEN
      UPDATE public.auth_rate_limits
      SET attempt_count = 1, window_start = v_now, blocked_until = NULL
      WHERE bucket_key = v_ip_bucket;
    ELSE
      UPDATE public.auth_rate_limits
      SET attempt_count = attempt_count + 1,
          blocked_until = CASE
            WHEN attempt_count + 1 >= v_ip_threshold THEN v_now + v_ip_block_interval
            ELSE NULL
          END
      WHERE bucket_key = v_ip_bucket;

      IF v_ip_rl.attempt_count + 1 >= v_ip_threshold THEN
        INSERT INTO public.auth_security_events (event_type, bucket_key, username, client_ip, details)
        VALUES (
          'STUDENT_AUTH_IP_BLOCKED',
          v_ip_bucket,
          left(v_clean_username, 64),
          v_resolved_ip,
          jsonb_build_object('attempt_count', v_ip_rl.attempt_count + 1, 'block_minutes', 5)
        );
      END IF;
    END IF;
  END IF;

  -- Increment isolated per-account bucket (short bounded cooldown prevents attacker DoS weaponization).
  IF v_acct_rl.window_start < (v_now - v_window_interval) THEN
    UPDATE public.auth_rate_limits
    SET attempt_count = 1, window_start = v_now, blocked_until = NULL
    WHERE bucket_key = v_acct_bucket;
  ELSE
    UPDATE public.auth_rate_limits
    SET attempt_count = attempt_count + 1,
        blocked_until = CASE
          WHEN attempt_count + 1 >= v_acct_threshold THEN v_now + v_acct_cooldown_interval
          ELSE NULL
        END
    WHERE bucket_key = v_acct_bucket;

    IF v_acct_rl.attempt_count + 1 >= v_acct_threshold THEN
      INSERT INTO public.auth_security_events (event_type, bucket_key, username, client_ip, details)
      VALUES (
        'STUDENT_AUTH_ACCT_RATE_LIMITED',
        v_acct_bucket,
        left(v_clean_username, 64),
        v_resolved_ip,
        jsonb_build_object('attempt_count', v_acct_rl.attempt_count + 1, 'cooldown_seconds', 120)
      );
    END IF;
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

  IF v_cred.locked_until IS NOT NULL AND v_cred.locked_until > v_now THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    INSERT INTO public.auth_security_events (event_type, bucket_key, username, student_id, client_ip, details)
    VALUES (
      'STUDENT_AUTH_COOLDOWN_ACTIVE',
      v_acct_bucket,
      left(v_clean_username, 64),
      v_cred.student_id,
      v_resolved_ip,
      jsonb_build_object('locked_until', v_cred.locked_until)
    );
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_cred.student_id;

  IF NOT FOUND OR v_profile.role != 'student' OR v_profile.status != 'active' THEN
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;

  IF v_cred.pin_hash = crypt(v_clean_pin, v_cred.pin_hash) THEN
    -- Reset credential lockout state and per-account rate-limit bucket on legitimate login.
    UPDATE public.student_credentials
    SET failed_attempts = 0,
        locked_until = NULL,
        last_failed_at = NULL,
        last_login_at = v_now,
        updated_at = v_now
    WHERE id = v_cred.id;

    UPDATE public.auth_rate_limits
    SET attempt_count = 0,
        blocked_until = NULL,
        window_start = v_now
    WHERE bucket_key = v_acct_bucket;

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
    v_next_fails := v_cred.failed_attempts + 1;
    -- Short bounded progressive cooldown (30s..120s max) rather than 15m+ lockout weaponization.
    IF v_next_fails >= 8 THEN
      v_cooldown := INTERVAL '120 seconds';
    ELSIF v_next_fails >= v_cred_threshold THEN
      v_cooldown := INTERVAL '30 seconds';
    ELSE
      v_cooldown := NULL;
    END IF;

    UPDATE public.student_credentials
    SET failed_attempts = v_next_fails,
        last_failed_at = v_now,
        locked_until = CASE WHEN v_cooldown IS NOT NULL THEN v_now + v_cooldown ELSE NULL END,
        updated_at = v_now
    WHERE id = v_cred.id;

    INSERT INTO public.auth_security_events (event_type, bucket_key, username, student_id, client_ip, details)
    VALUES (
      CASE WHEN v_cooldown IS NOT NULL THEN 'STUDENT_AUTH_CREDENTIAL_COOLDOWN' ELSE 'STUDENT_AUTH_FAILED' END,
      v_acct_bucket,
      left(v_clean_username, 64),
      v_cred.student_id,
      v_resolved_ip,
      jsonb_build_object(
        'failed_attempts', v_next_fails,
        'cooldown_seconds', COALESCE(EXTRACT(EPOCH FROM v_cooldown)::INT, 0)
      )
    );

    RETURN jsonb_build_object('success', false, 'error', v_generic_error);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.issue_student_session(
  p_username TEXT,
  p_pin TEXT,
  p_client_ip TEXT DEFAULT NULL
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
  v_auth := public.authenticate_student(p_username, p_pin, p_client_ip);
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

REVOKE ALL ON FUNCTION public.authenticate_student(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authenticate_student(TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.issue_student_session(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_student_session(TEXT, TEXT, TEXT) TO service_role;


-- ============================================================================
-- 3. MEDIUM-01: Atomic & Auditable Teacher Application Review RPC
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_review_teacher_application(
  p_application_id UUID,
  p_decision TEXT,
  p_admin_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_admin_profile RECORD;
  v_app RECORD;
  v_profile RECORD;
  v_profile_id UUID := NULL;
  v_profile_count INT := 0;
  v_clean_notes TEXT;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_reviewer_label TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only active administrators may review teacher applications.';
  END IF;

  IF p_application_id IS NULL THEN
    RAISE EXCEPTION 'Invalid request: Application ID is required.';
  END IF;

  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid decision: Must be approved or rejected.';
  END IF;

  v_clean_notes := NULLIF(trim(COALESCE(p_admin_notes, '')), '');

  -- 1. Lock application row and enforce pending state
  SELECT * INTO v_app
  FROM public.teacher_applications
  WHERE id = p_application_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Teacher application not found.';
  END IF;

  IF v_app.status != 'pending' THEN
    RAISE EXCEPTION 'Teacher application has already been reviewed (%).', v_app.status;
  END IF;

  -- 2. Locate and validate applicant profile in the same transaction
  SELECT COUNT(*) INTO v_profile_count
  FROM public.profiles
  WHERE lower(trim(COALESCE(email, ''))) = lower(trim(v_app.email));

  IF v_profile_count > 1 THEN
    RAISE EXCEPTION 'Cannot review application: multiple profiles match applicant email %.', v_app.email;
  END IF;

  IF p_decision = 'approved' THEN
    IF v_profile_count = 0 THEN
      RAISE EXCEPTION 'Cannot approve teacher application: no user profile exists for %.', v_app.email;
    END IF;

    SELECT * INTO v_profile
    FROM public.profiles
    WHERE lower(trim(COALESCE(email, ''))) = lower(trim(v_app.email))
    FOR UPDATE;

    IF v_profile.role = 'admin' THEN
      RAISE EXCEPTION 'Cannot approve teacher application: target account holds admin privileges.';
    END IF;

    IF v_profile.status = 'suspended' THEN
      RAISE EXCEPTION 'Cannot approve teacher application: target account is currently suspended.';
    END IF;

    IF v_profile.role NOT IN ('teacher', 'student') THEN
      RAISE EXCEPTION 'Cannot approve teacher application: ineligible target role (%).', v_profile.role;
    END IF;

    UPDATE public.profiles
    SET role = 'teacher',
        status = 'active',
        updated_at = v_now
    WHERE id = v_profile.id;
    v_profile_id := v_profile.id;
  ELSIF v_profile_count = 1 THEN
    SELECT * INTO v_profile
    FROM public.profiles
    WHERE lower(trim(COALESCE(email, ''))) = lower(trim(v_app.email))
    FOR UPDATE;
    v_profile_id := v_profile.id;
  END IF;

  -- 3. Resolve reviewer identity cleanly
  SELECT display_name, email INTO v_admin_profile
  FROM public.profiles
  WHERE id = v_admin_id;

  v_reviewer_label := COALESCE(v_admin_profile.email, v_admin_profile.display_name, v_admin_id::text);

  UPDATE public.teacher_applications
  SET status = p_decision,
      reviewed_at = v_now,
      reviewed_by = v_reviewer_label,
      admin_notes = COALESCE(v_clean_notes, admin_notes)
  WHERE id = p_application_id;

  -- 4. Write immutable audit log record
  PERFORM public.log_admin_audit_event(
    CASE WHEN p_decision = 'approved' THEN 'TEACHER_APPLICATION_APPROVED' ELSE 'TEACHER_APPLICATION_REJECTED' END,
    format('Application: %s (%s)', v_app.email, p_application_id),
    format(
      'Decision: %s by %s. Applicant profile %s. Notes: %s',
      p_decision,
      v_reviewer_label,
      COALESCE(v_profile_id::text, 'none'),
      COALESCE(v_clean_notes, 'None')
    ),
    'success'
  );

  RETURN jsonb_build_object(
    'success', true,
    'applicationId', p_application_id,
    'decision', p_decision,
    'email', v_app.email,
    'profileId', v_profile_id,
    'reviewedAt', v_now,
    'reviewedBy', v_reviewer_label
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_teacher_application(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_teacher_application(UUID, TEXT, TEXT) TO authenticated;
