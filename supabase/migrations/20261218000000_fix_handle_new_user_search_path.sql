-- Fix search_path on auth.users -> public.profiles trigger functions so GoTrue (supabase_auth_admin)
-- can resolve public.user_role_type during signUp without failing with 500.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, display_name, nickname, role, school_name, grade)
  VALUES (
    new.id,
    new.email,
    COALESCE(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)),
    COALESCE(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)),
    COALESCE((new.raw_user_meta_data->>'role')::public.user_role_type, 'student'::public.user_role_type),
    new.raw_user_meta_data->>'school_name',
    new.raw_user_meta_data->>'grade'
  );
  RETURN new;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_self_admin_registration()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.role = 'admin' AND NOT public.is_admin() THEN
    NEW.role := 'student';
  END IF;
  RETURN NEW;
END;
$$;
