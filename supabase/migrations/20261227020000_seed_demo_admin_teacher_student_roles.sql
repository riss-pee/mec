-- Ensure demo accounts created in Supabase Auth have their intended roles active.
-- Temporarily disable trg_prevent_self_admin because SQL Editor / migrations run with auth.uid() = NULL.

ALTER TABLE public.profiles DISABLE TRIGGER trg_prevent_self_admin;

UPDATE public.profiles
SET role = 'admin', status = 'active'
WHERE email = 'admin@zirnastem.org';

ALTER TABLE public.profiles ENABLE TRIGGER trg_prevent_self_admin;

UPDATE public.profiles
SET role = 'teacher', status = 'active'
WHERE email = 'teacher@zirnastem.org';

UPDATE public.profiles
SET role = 'student', status = 'active'
WHERE email = 'student@zirnastem.org';
