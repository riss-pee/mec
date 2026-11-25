-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125000000_secure_student_credentials.sql
-- Priority 1: Dedicated Salted Hashed Student Credentials & Server-Side Auth
-- ==============================================================================

-- 1. Ensure cryptographic extension is present
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 2. Dedicated secure credentials table
CREATE TABLE IF NOT EXISTS public.student_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_failed_at TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_student_credentials_student_id UNIQUE (student_id),
  CONSTRAINT uq_student_credentials_username UNIQUE (username)
);

CREATE INDEX IF NOT EXISTS idx_student_credentials_username ON public.student_credentials (lower(username));
CREATE INDEX IF NOT EXISTS idx_student_credentials_student ON public.student_credentials (student_id);

-- 3. Safe Migration of Legacy Plaintext PINs into Bcrypt Hashes
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'temporary_pin'
  ) THEN
    INSERT INTO public.student_credentials (student_id, username, pin_hash, created_at)
    SELECT 
      p.id, 
      lower(trim(p.username)), 
      crypt(trim(p.temporary_pin), gen_salt('bf', 10)),
      COALESCE(p.created_at, timezone('utc'::text, now()))
    FROM public.profiles p
    WHERE p.role = 'student' 
      AND p.username IS NOT NULL 
      AND p.temporary_pin IS NOT NULL
      AND length(trim(p.temporary_pin)) >= 4
    ON CONFLICT (student_id) DO NOTHING;
    
    -- Immediately nullify legacy plaintext PIN column to eliminate exposure
    UPDATE public.profiles SET temporary_pin = NULL WHERE temporary_pin IS NOT NULL;
  END IF;
END $$;

-- 4. Lockdown Direct Access on student_credentials
ALTER TABLE public.student_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_credentials FROM anon, authenticated, public;

-- Zero direct table read/write policies for client roles. All access via SECURITY DEFINER RPC.
DROP POLICY IF EXISTS "Disallow direct reads on student_credentials" ON public.student_credentials;
CREATE POLICY "Disallow direct reads on student_credentials"
  ON public.student_credentials FOR SELECT TO anon, authenticated USING (false);

DROP POLICY IF EXISTS "Disallow direct writes on student_credentials" ON public.student_credentials;
CREATE POLICY "Disallow direct writes on student_credentials"
  ON public.student_credentials FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

-- 5. Server-Authoritative Student Authentication Function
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
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_max_attempts INT := 5;
  v_lockout_interval INTERVAL := INTERVAL '15 minutes';
  v_clean_username TEXT;
  v_clean_pin TEXT;
BEGIN
  -- 1. Input sanitization
  v_clean_username := lower(trim(COALESCE(p_username, '')));
  v_clean_pin := trim(COALESCE(p_pin, ''));

  IF v_clean_username = '' OR v_clean_pin = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Username and PIN code are required.');
  END IF;

  -- 2. Find credential record by username
  SELECT * INTO v_cred
  FROM public.student_credentials
  WHERE lower(username) = v_clean_username;

  IF NOT FOUND THEN
    -- Constant-time simulation to mitigate username enumeration via timing analysis
    PERFORM crypt(v_clean_pin, '$2a$10$abcdefghijklmnopqrstuu');
    RETURN jsonb_build_object('success', false, 'error', 'Invalid username or PIN code.');
  END IF;

  -- 3. Lockout enforcement
  IF v_cred.locked_until IS NOT NULL AND v_cred.locked_until > v_now THEN
    RETURN jsonb_build_object(
      'success', false, 
      'error', 'Account temporarily locked due to excessive failed attempts. Please try again in 15 minutes or ask your teacher for a PIN reset.'
    );
  END IF;

  -- 4. Check profile status & role
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_cred.student_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Student profile record not found.');
  END IF;

  IF v_profile.status = 'suspended' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This student account has been suspended by a teacher or administrator.');
  END IF;

  IF v_profile.status = 'pending_approval' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This student account is currently pending teacher approval.');
  END IF;

  -- 5. Authoritative salted bcrypt PIN verification
  IF v_cred.pin_hash = crypt(v_clean_pin, v_cred.pin_hash) THEN
    -- Success: Reset failed attempts, update login timestamp
    UPDATE public.student_credentials
    SET failed_attempts = 0,
        locked_until = NULL,
        last_login_at = v_now,
        updated_at = v_now
    WHERE id = v_cred.id;

    -- Return clean profile without exposing pin_hash or credential secrets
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
    -- Failure: Increment failed attempts counter and calculate lockout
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

GRANT EXECUTE ON FUNCTION public.authenticate_student(TEXT, TEXT) TO anon, authenticated;

-- 6. Server-Side Student Provisioning with Salted Hash Creation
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
  v_clean_username TEXT;
  v_clean_pin TEXT;
BEGIN
  -- Strict caller verification: only active teachers or admins
  IF NOT (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('teacher', 'admin') AND status = 'active')
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Only verified teachers or administrators can provision student credentials.';
  END IF;

  v_clean_username := lower(trim(COALESCE(p_username, '')));
  v_clean_pin := trim(COALESCE(p_pin, ''));

  IF length(v_clean_pin) < 4 THEN
    RAISE EXCEPTION 'Student PIN must contain at least 4 digits.';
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

GRANT EXECUTE ON FUNCTION public.provision_student_credential(UUID, TEXT, TEXT) TO authenticated;

-- 7. Secure Teacher PIN Reset Function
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
  v_is_authorized BOOLEAN;
  v_clean_pin TEXT;
BEGIN
  v_clean_pin := trim(COALESCE(p_new_pin, ''));
  IF length(v_clean_pin) < 4 THEN
    RAISE EXCEPTION 'Student PIN must contain at least 4 digits.';
  END IF;

  -- Check if caller is admin OR the student's assigned teacher
  SELECT (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = v_caller_id AND role = 'admin' AND status = 'active') OR
    EXISTS (SELECT 1 FROM public.profiles WHERE id = p_student_id AND teacher_id = v_caller_id)
  ) INTO v_is_authorized;

  IF NOT v_is_authorized THEN
    RAISE EXCEPTION 'Unauthorized: You do not have permission to reset credentials for this student.';
  END IF;

  UPDATE public.student_credentials
  SET pin_hash = crypt(v_clean_pin, gen_salt('bf', 10)),
      failed_attempts = 0,
      locked_until = NULL,
      updated_at = now()
  WHERE student_id = p_student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student credential record not found.';
  END IF;

  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.reset_student_pin(UUID, TEXT) TO authenticated;
