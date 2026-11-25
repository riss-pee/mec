-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125010000_hardened_admin_audit_and_rbac.sql
-- Priority 2: Server-Controlled Audit Trail, Hardened RBAC & Atomic Admin Mutations
-- ==============================================================================

-- 1. Helper function: Authoritative Active Admin Check
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin' AND status = 'active'
  );
END;
$$;

-- 2. Helper function: Authoritative Active Teacher Check
CREATE OR REPLACE FUNCTION public.is_teacher()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'teacher' AND status = 'active'
  );
END;
$$;

-- 3. Server-Controlled Audit Event Creation
-- Automatically extracts caller identity from auth.uid() and profiles. No client-forged emails/names.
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
  v_client_ip TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only authenticated administrators can generate security audit records.';
  END IF;

  SELECT display_name, email INTO v_admin_profile
  FROM public.profiles
  WHERE id = v_admin_id;

  -- Extract real client IP from PostgREST request headers if available; avoid client-passed spoofed values
  BEGIN
    v_client_ip := current_setting('request.headers', true)::json->>'x-forwarded-for';
    IF v_client_ip IS NULL OR v_client_ip = '' THEN
      v_client_ip := current_setting('request.headers', true)::json->>'cf-connecting-ip';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_client_ip := '127.0.0.1';
  END;

  IF v_client_ip IS NULL OR v_client_ip = '' THEN
    v_client_ip := '127.0.0.1';
  END IF;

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
    COALESCE(v_admin_profile.email, 'admin@zirnastem.org'),
    COALESCE(v_admin_profile.display_name, 'System Administrator'),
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

GRANT EXECUTE ON FUNCTION public.log_admin_audit_event(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- 4. Disallow Direct Client Inserts on admin_audit_logs
-- Prevent clients from inserting fabricated audit records directly through PostgREST table endpoints
DROP POLICY IF EXISTS "Admins can insert audit entries" ON public.admin_audit_logs;
CREATE POLICY "Disallow direct inserts on admin_audit_logs"
  ON public.admin_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (false);

-- 5. Atomic Administrative Mutations with Guaranteed Audit Records

-- 5A. Atomic Status Update & Audit Logging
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
  v_target_email TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  IF p_new_status NOT IN ('active', 'suspended', 'pending_approval') THEN
    RAISE EXCEPTION 'Invalid account status specified.';
  END IF;

  SELECT status, display_name, email INTO v_old_status, v_target_name, v_target_email
  FROM public.profiles
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user profile not found.';
  END IF;

  UPDATE public.profiles
  SET status = p_new_status,
      updated_at = timezone('utc'::text, now())
  WHERE id = p_user_id;

  PERFORM public.log_admin_audit_event(
    CASE WHEN p_new_status = 'suspended' THEN 'USER_SUSPENDED' ELSE 'USER_STATUS_CHANGE' END,
    format('User: %s (%s)', v_target_name, p_user_id),
    format('Status changed from %s to %s. Reason: %s', v_old_status, p_new_status, COALESCE(p_reason, 'No reason provided.')),
    CASE WHEN p_new_status = 'suspended' THEN 'flagged' ELSE 'success' END
  );

  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_update_user_status(UUID, TEXT, TEXT) TO authenticated;

-- 5B. Atomic Role Update & Audit Logging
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
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  SELECT role, display_name INTO v_old_role, v_target_name
  FROM public.profiles
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user profile not found.';
  END IF;

  UPDATE public.profiles
  SET role = p_new_role,
      updated_at = timezone('utc'::text, now())
  WHERE id = p_user_id;

  PERFORM public.log_admin_audit_event(
    'USER_ROLE_CHANGED',
    format('User: %s (%s)', v_target_name, p_user_id),
    format('Role elevated/changed from %s to %s. Reason: %s', v_old_role, p_new_role, COALESCE(p_reason, 'No reason provided.')),
    'success'
  );

  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_update_user_role(UUID, user_role_type, TEXT) TO authenticated;

-- 5C. Atomic Live Session Termination & Audit Logging
CREATE OR REPLACE FUNCTION public.admin_terminate_session(
  p_session_id UUID,
  p_reason TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session_code TEXT;
  v_session_title TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  SELECT code, title INTO v_session_code, v_session_title
  FROM public.classroom_sessions
  WHERE id = p_session_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Classroom session not found.';
  END IF;

  UPDATE public.classroom_sessions
  SET status = 'completed',
      ended_at = timezone('utc'::text, now())
  WHERE id = p_session_id;

  PERFORM public.log_admin_audit_event(
    'SESSION_TERMINATED_BY_ADMIN',
    format('Session: %s (%s)', v_session_code, v_session_title),
    format('Session emergency termination. Reason: %s', COALESCE(p_reason, 'Administrative order.')),
    'flagged'
  );

  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_terminate_session(UUID, TEXT) TO authenticated;
