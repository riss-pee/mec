-- Harden function search_path and revoke unintended PUBLIC/anon EXECUTE grants
-- on SECURITY DEFINER trigger functions, RLS helpers, and session lifecycle RPCs.

-- 1. Pin search_path on helper functions flagged by Supabase Security Advisor
ALTER FUNCTION public.extract_trusted_client_ip()
  SET search_path = public, pg_temp;

ALTER FUNCTION public.current_jwt_session_id()
  SET search_path = public, pg_temp;

-- 2. Revoke all direct RPC EXECUTE privileges on trigger / event-trigger functions
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_self_admin_registration() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

-- 3. Revoke PUBLIC and anon EXECUTE on authenticated-only helpers and lifecycle RPC
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_teacher() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_teacher() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_teacher_of_student(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_teacher_of_student(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_session_host(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_session_host(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_session_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_session_member(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_classroom_session_lifecycle(UUID, public.session_lifecycle_status) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_classroom_session_lifecycle(UUID, public.session_lifecycle_status) TO authenticated, service_role;
