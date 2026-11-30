-- ============================================================================
-- Zirna STEM Studio — Phase 1.1.2.3.14
-- Prerequisite Schema Compatibility Migration (CRITICAL-02)
--
-- Ensures all migrations replay cleanly in strict chronological order against
-- an empty PostgreSQL 16 database without test-harness schema shims:
--   1. Adds 'admin' to public.user_role_type prior to 20261113010000
--   2. Adds public.profiles.classroom_id prior to 20261113020000
--   3. Defines public.is_teacher() prior to 20261113020000
--
-- Production deployment note:
--   If deploying to an existing database that already applied 20261113010000+,
--   all statements are idempotent (IF NOT EXISTS / CREATE OR REPLACE) and safe
--   to run or mark applied via `supabase migration repair --status applied 20261113005000`.
-- ============================================================================

ALTER TYPE public.user_role_type ADD VALUE IF NOT EXISTS 'admin';

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS classroom_id UUID REFERENCES public.classrooms(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.is_teacher()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'teacher'
  );
$$;

REVOKE ALL ON FUNCTION public.is_teacher() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_teacher() TO authenticated;
