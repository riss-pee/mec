-- ============================================================================
-- Zirna STEM Studio — Phase 1.1.2.3.15
-- Column-Level Profile UPDATE Grants, Edge-Provisioned Student Profiles,
-- Hardened Teacher Application Submission & Pre-Registration Squatting Defense
--
-- Remediates:
--   1. Replaces the trigger denylist on public.profiles with explicit column-level
--      UPDATE grants on safe display fields only (email, username, role, status,
--      points, streaks, teacher_id, classroom_id, is_super_admin, is_first_login,
--      created_at, id are non-updatable by authenticated/anon roles).
--   2. Removes direct client INSERT/DELETE privileges and legacy teacher direct
--      INSERT/UPDATE policies on public.profiles (student provisioning moves to the
--      teacher-provision-student Edge Function using auth.admin.createUser).
--   3. Revokes direct client INSERT on public.teacher_applications and routes all
--      public/authenticated applications through submit_teacher_application() RPC
--      with advisory-locked deduplication, partial unique index, status clamping,
--      and authenticated email-to-uid binding.
--   4. Hardens admin_review_teacher_application() against pre-registration email
--      squatting (verifies email_confirmed_at when auth.users provides it, blocks
--      unauthenticated applications from promoting teacher-provisioned students,
--      and allows rejecting duplicate historical email applications cleanly).
--
-- Forward-only, non-destructive migration. Preserves all historical records.
-- ============================================================================

-- 1. Replace trigger denylist on public.profiles with PostgreSQL column-level UPDATE allowlist
DROP TRIGGER IF EXISTS trg_protect_profile_privileged_columns ON public.profiles;
DROP FUNCTION IF EXISTS public.protect_profile_privileged_columns();

DROP TRIGGER IF EXISTS trg_guard_profile_direct_insert ON public.profiles;
DROP FUNCTION IF EXISTS public.guard_profile_direct_insert();

DROP POLICY IF EXISTS "Teachers can insert student profiles" ON public.profiles;
DROP POLICY IF EXISTS "Teachers can update their provisioned students" ON public.profiles;

REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE (
  display_name,
  nickname,
  avatar,
  avatar_id,
  school_name,
  grade,
  updated_at
) ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

-- 2. Harden teacher_applications schema, constraints, and submission path
ALTER TABLE public.teacher_applications
  ADD COLUMN IF NOT EXISTS applicant_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_teacher_applications_applicant_user_id
  ON public.teacher_applications (applicant_user_id);

-- Enforce single pending application per normalized email when no historical duplicates exist
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.teacher_applications
    WHERE status = 'pending'
    GROUP BY lower(trim(email))
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_teacher_applications_pending_email
      ON public.teacher_applications (lower(trim(email)))
      WHERE status = 'pending';
  END IF;
END $$;

DROP POLICY IF EXISTS "Public can submit teacher applications" ON public.teacher_applications;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.teacher_applications FROM PUBLIC, anon, authenticated;

-- 3. Authoritative Teacher Application Submission RPC (replaces silent-RLS client pre-checks + direct INSERT)
CREATE OR REPLACE FUNCTION public.submit_teacher_application(
  p_full_name TEXT,
  p_email TEXT,
  p_school_name TEXT,
  p_designation TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_caller_profile RECORD;
  v_applicant_user_id UUID := NULL;
  v_clean_name TEXT;
  v_clean_email TEXT;
  v_clean_school TEXT;
  v_clean_designation TEXT;
  v_clean_reason TEXT;
  v_app RECORD;
BEGIN
  v_clean_name := trim(COALESCE(p_full_name, ''));
  v_clean_email := lower(trim(COALESCE(p_email, '')));
  v_clean_school := trim(COALESCE(p_school_name, ''));
  v_clean_designation := trim(COALESCE(p_designation, ''));
  v_clean_reason := trim(COALESCE(p_reason, ''));

  IF v_clean_name = '' OR v_clean_school = '' OR v_clean_designation = '' OR v_clean_reason = '' THEN
    RAISE EXCEPTION 'All teacher application fields are required.';
  END IF;

  IF v_clean_email = '' OR v_clean_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'A valid institutional email address is required.';
  END IF;

  -- Serialize concurrent applications for the same normalized email
  PERFORM pg_advisory_xact_lock(hashtext('teacher_app:' || v_clean_email));

  IF EXISTS (
    SELECT 1
    FROM public.teacher_applications ta
    WHERE lower(trim(ta.email)) = v_clean_email
      AND ta.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'A teacher application for this email address is already awaiting administrator review.';
  END IF;

  IF v_caller_id IS NOT NULL THEN
    SELECT id, email, role, status INTO v_caller_profile
    FROM public.profiles
    WHERE id = v_caller_id;

    IF NOT FOUND OR v_caller_profile.status = 'suspended' THEN
      RAISE EXCEPTION 'Unauthorized: Account cannot submit a teacher application.';
    END IF;

    IF v_caller_profile.role = 'admin' THEN
      RAISE EXCEPTION 'Administrators do not need to submit teacher applications.';
    END IF;

    IF lower(trim(COALESCE(v_caller_profile.email, ''))) != v_clean_email THEN
      RAISE EXCEPTION 'Unauthorized: Authenticated teacher application email must match your verified account email.';
    END IF;

    v_applicant_user_id := v_caller_id;
  END IF;

  INSERT INTO public.teacher_applications (
    full_name,
    email,
    school_name,
    designation,
    reason,
    status,
    applicant_user_id
  ) VALUES (
    v_clean_name,
    v_clean_email,
    v_clean_school,
    v_clean_designation,
    v_clean_reason,
    'pending',
    v_applicant_user_id
  )
  RETURNING * INTO v_app;

  RETURN jsonb_build_object(
    'id', v_app.id,
    'fullName', v_app.full_name,
    'email', v_app.email,
    'schoolName', v_app.school_name,
    'designation', v_app.designation,
    'reason', v_app.reason,
    'status', v_app.status,
    'submittedAt', v_app.created_at,
    'applicantUserId', v_app.applicant_user_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_teacher_application(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_teacher_application(TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

-- 4. Hardened admin_review_teacher_application() with pre-registration squatting checks & clean rejection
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
  v_has_email_confirmed_col BOOLEAN := false;
  v_is_email_confirmed BOOLEAN := true;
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
  IF p_decision = 'approved' THEN
    IF v_app.applicant_user_id IS NOT NULL THEN
      SELECT * INTO v_profile
      FROM public.profiles
      WHERE id = v_app.applicant_user_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Cannot approve teacher application: bound user profile not found for %.', v_app.email;
      END IF;

      IF lower(trim(COALESCE(v_profile.email, ''))) != lower(trim(v_app.email)) THEN
        RAISE EXCEPTION 'Cannot approve teacher application: applicant profile email does not match %.', v_app.email;
      END IF;
    ELSE
      SELECT COUNT(*) INTO v_profile_count
      FROM public.profiles
      WHERE lower(trim(COALESCE(email, ''))) = lower(trim(v_app.email));

      IF v_profile_count > 1 THEN
        RAISE EXCEPTION 'Cannot review application: multiple profiles match applicant email %.', v_app.email;
      END IF;

      IF v_profile_count = 0 THEN
        RAISE EXCEPTION 'Cannot approve teacher application: no user profile exists for %.', v_app.email;
      END IF;

      SELECT * INTO v_profile
      FROM public.profiles
      WHERE lower(trim(COALESCE(email, ''))) = lower(trim(v_app.email))
      FOR UPDATE;

      -- Prevent unauthenticated applications from elevating teacher-provisioned classroom student accounts
      IF v_profile.role = 'student' AND (
        v_profile.teacher_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.student_credentials sc WHERE sc.student_id = v_profile.id)
      ) THEN
        RAISE EXCEPTION 'Cannot approve teacher application: teacher-provisioned student accounts cannot claim unauthenticated applications.';
      END IF;
    END IF;

    -- When running with Supabase GoTrue auth.users(email_confirmed_at), reject unconfirmed email squatters
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'auth'
        AND table_name = 'users'
        AND column_name = 'email_confirmed_at'
    ) INTO v_has_email_confirmed_col;

    IF v_has_email_confirmed_col AND v_profile.role != 'teacher' THEN
      EXECUTE 'SELECT COALESCE((SELECT email_confirmed_at IS NOT NULL FROM auth.users WHERE id = $1), false)'
      INTO v_is_email_confirmed
      USING v_profile.id;

      IF NOT v_is_email_confirmed THEN
        RAISE EXCEPTION 'Cannot approve teacher application: applicant email address has not been confirmed yet.';
      END IF;
    END IF;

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
  ELSE
    -- Rejection succeeds cleanly even if zero or multiple profiles share the submitted email
    IF v_app.applicant_user_id IS NOT NULL THEN
      SELECT id INTO v_profile_id
      FROM public.profiles
      WHERE id = v_app.applicant_user_id;
    ELSE
      SELECT COUNT(*) INTO v_profile_count
      FROM public.profiles
      WHERE lower(trim(COALESCE(email, ''))) = lower(trim(v_app.email));

      IF v_profile_count = 1 THEN
        SELECT id INTO v_profile_id
        FROM public.profiles
        WHERE lower(trim(COALESCE(email, ''))) = lower(trim(v_app.email));
      END IF;
    END IF;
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
