-- Course Library, Video Lectures (Storage), Backend-Hosted Iframe Games,
-- Payment Schema Foundation (without live gateway), and Free/Paid Access Control.

-- ============================================================================
-- 1. ENUMS (IDEMPOTENT)
-- ============================================================================
DO $$ BEGIN
  CREATE TYPE public.content_access_tier AS ENUM ('free', 'paid');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.payment_provider_type AS ENUM ('razorpay', 'stripe', 'manual');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.subscription_status AS ENUM ('trialing', 'active', 'past_due', 'canceled', 'expired');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.payment_order_status AS ENUM ('created', 'pending', 'paid', 'failed', 'refunded');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ============================================================================
-- 2. PAYMENT STRUCTURE (SCHEMA + RLS ONLY, NO LIVE GATEWAY INTEGRATION)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.billing_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  billing_interval TEXT NOT NULL DEFAULT 'month' CHECK (billing_interval IN ('month', 'year', 'one_time')),
  features JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  plan_id TEXT REFERENCES public.billing_plans(id) ON DELETE SET NULL,
  course_id TEXT REFERENCES public.courses(id) ON DELETE SET NULL,
  provider public.payment_provider_type NOT NULL DEFAULT 'razorpay',
  provider_order_id TEXT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status public.payment_order_status NOT NULL DEFAULT 'created',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.user_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES public.billing_plans(id) ON DELETE RESTRICT,
  provider public.payment_provider_type NOT NULL DEFAULT 'razorpay',
  provider_subscription_id TEXT,
  status public.subscription_status NOT NULL DEFAULT 'trialing',
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  current_period_end TIMESTAMPTZ NOT NULL,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.user_entitlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('all_access', 'course', 'game', 'lesson')),
  target_id TEXT NOT NULL DEFAULT '*',
  source_order_id UUID REFERENCES public.payment_orders(id) ON DELETE SET NULL,
  source_subscription_id UUID REFERENCES public.user_subscriptions(id) ON DELETE SET NULL,
  granted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider public.payment_provider_type NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (provider, event_id)
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_user_id ON public.payment_orders(user_id);
CREATE INDEX IF NOT EXISTS idx_user_subscriptions_user_status ON public.user_subscriptions(user_id, status, current_period_end);
CREATE INDEX IF NOT EXISTS idx_user_entitlements_lookup ON public.user_entitlements(user_id, target_type, target_id) WHERE revoked_at IS NULL;

ALTER TABLE public.billing_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view active billing plans" ON public.billing_plans;
CREATE POLICY "Anyone can view active billing plans"
  ON public.billing_plans FOR SELECT
  TO anon, authenticated
  USING (is_active = true OR public.is_admin());

DROP POLICY IF EXISTS "Admins manage billing plans" ON public.billing_plans;
CREATE POLICY "Admins manage billing plans"
  ON public.billing_plans FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Users view own payment orders" ON public.payment_orders;
CREATE POLICY "Users view own payment orders"
  ON public.payment_orders FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users view own subscriptions" ON public.user_subscriptions;
CREATE POLICY "Users view own subscriptions"
  ON public.user_subscriptions FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Users view own entitlements" ON public.user_entitlements;
CREATE POLICY "Users view own entitlements"
  ON public.user_entitlements FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id OR public.is_admin());

-- ============================================================================
-- 3. COURSES, LESSONS (VIDEO LECTURES), AND BACKEND-HOSTED IFRAME GAMES
-- ============================================================================
ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS grade_range TEXT,
  ADD COLUMN IF NOT EXISTS access_tier public.content_access_tier NOT NULL DEFAULT 'free',
  ADD COLUMN IF NOT EXISTS price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS thumbnail_url TEXT,
  ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.games (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT,
  description TEXT,
  grade TEXT,
  category TEXT NOT NULL,
  category_label TEXT,
  badge TEXT,
  icon_name TEXT NOT NULL DEFAULT 'Gamepad2',
  color_scheme JSONB NOT NULL DEFAULT '{}'::jsonb,
  features TEXT[] NOT NULL DEFAULT '{}',
  shortcut TEXT,
  access_tier public.content_access_tier NOT NULL DEFAULT 'free',
  is_published BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Kept separate so paid iframe_url / storage_bundle_path are never exposed via public SELECT
CREATE TABLE IF NOT EXISTS public.game_embed_configs (
  game_id TEXT PRIMARY KEY REFERENCES public.games(id) ON DELETE CASCADE,
  iframe_url TEXT NOT NULL,
  storage_bundle_path TEXT,
  sandbox_flags TEXT NOT NULL DEFAULT 'allow-scripts allow-same-origin allow-forms allow-popups',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.course_lessons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id TEXT NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  lesson_type TEXT NOT NULL DEFAULT 'video' CHECK (lesson_type IN ('video', 'game', 'reading')),
  video_storage_path TEXT,
  video_duration_seconds INTEGER,
  game_id TEXT REFERENCES public.games(id) ON DELETE SET NULL,
  access_tier public.content_access_tier NOT NULL DEFAULT 'free',
  is_preview BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_published BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_course_lessons_course_order ON public.course_lessons(course_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_course_lessons_video_path ON public.course_lessons(video_storage_path) WHERE video_storage_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_games_published_order ON public.games(is_published, sort_order);

ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.games ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_embed_configs ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- 4. BACKEND FREE vs PAID ACCESS CONTROL FUNCTION
-- ============================================================================
CREATE OR REPLACE FUNCTION public.has_content_access(p_target_type TEXT, p_target_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_tier public.content_access_tier;
  v_course_id TEXT;
  v_is_preview BOOLEAN := false;
BEGIN
  -- 1. Check content tier first (free content is accessible to everyone)
  IF p_target_type = 'course' THEN
    SELECT c.access_tier INTO v_tier
    FROM public.courses c
    WHERE c.id = p_target_id AND c.is_published = true;
    IF NOT FOUND THEN RETURN false; END IF;
    IF v_tier = 'free' THEN RETURN true; END IF;
  ELSIF p_target_type = 'game' THEN
    SELECT g.access_tier INTO v_tier
    FROM public.games g
    WHERE g.id = p_target_id AND g.is_published = true;
    IF NOT FOUND THEN RETURN false; END IF;
    IF v_tier = 'free' THEN RETURN true; END IF;
  ELSIF p_target_type = 'lesson' THEN
    SELECT l.access_tier, l.course_id, l.is_preview
      INTO v_tier, v_course_id, v_is_preview
    FROM public.course_lessons l
    JOIN public.courses c ON c.id = l.course_id
    WHERE l.id::text = p_target_id
      AND l.is_published = true
      AND c.is_published = true;
    IF NOT FOUND THEN RETURN false; END IF;
    IF v_tier = 'free' OR v_is_preview = true THEN RETURN true; END IF;
  ELSE
    RETURN false;
  END IF;

  -- 2. Paid content requires an authenticated user
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  -- 3. Admins and Teachers can access/preview curriculum content
  IF public.is_admin() OR public.is_teacher() THEN
    RETURN true;
  END IF;

  -- 4. Active subscription
  IF EXISTS (
    SELECT 1
    FROM public.user_subscriptions s
    WHERE s.user_id = v_uid
      AND s.status IN ('active', 'trialing')
      AND s.current_period_end > timezone('utc'::text, now())
  ) THEN
    RETURN true;
  END IF;

  -- 5. Direct entitlement (all_access, exact target, or parent course for a lesson)
  IF EXISTS (
    SELECT 1
    FROM public.user_entitlements e
    WHERE e.user_id = v_uid
      AND e.revoked_at IS NULL
      AND (e.expires_at IS NULL OR e.expires_at > timezone('utc'::text, now()))
      AND (
        (e.target_type = 'all_access' AND e.target_id = '*')
        OR (e.target_type = p_target_type AND e.target_id = p_target_id)
        OR (p_target_type = 'lesson' AND v_course_id IS NOT NULL AND e.target_type = 'course' AND e.target_id = v_course_id)
      )
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.has_content_access(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_content_access(TEXT, TEXT) TO anon, authenticated, service_role;

-- ============================================================================
-- 5. RLS POLICIES FOR COURSES, LESSONS, ENROLLMENTS, AND GAMES
-- ============================================================================
DROP POLICY IF EXISTS "Public can view published courses" ON public.courses;
CREATE POLICY "Public can view published courses"
  ON public.courses FOR SELECT
  TO anon, authenticated
  USING (is_published = true OR public.is_teacher() OR public.is_admin());

DROP POLICY IF EXISTS "Teachers and admins manage courses" ON public.courses;
CREATE POLICY "Teachers and admins manage courses"
  ON public.courses FOR ALL
  TO authenticated
  USING (public.is_teacher() OR public.is_admin())
  WITH CHECK (public.is_teacher() OR public.is_admin());

DROP POLICY IF EXISTS "Public can view published lessons" ON public.course_lessons;
CREATE POLICY "Public can view published lessons"
  ON public.course_lessons FOR SELECT
  TO anon, authenticated
  USING (is_published = true OR public.is_teacher() OR public.is_admin());

DROP POLICY IF EXISTS "Teachers and admins manage lessons" ON public.course_lessons;
CREATE POLICY "Teachers and admins manage lessons"
  ON public.course_lessons FOR ALL
  TO authenticated
  USING (public.is_teacher() OR public.is_admin())
  WITH CHECK (public.is_teacher() OR public.is_admin());

DROP POLICY IF EXISTS "Users manage own course enrollments" ON public.course_enrollments;
CREATE POLICY "Users manage own course enrollments"
  ON public.course_enrollments FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id OR public.is_teacher() OR public.is_admin());

DROP POLICY IF EXISTS "Users can enroll in accessible courses" ON public.course_enrollments;
CREATE POLICY "Users can enroll in accessible courses"
  ON public.course_enrollments FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id AND public.has_content_access('course', course_id));

DROP POLICY IF EXISTS "Users update own enrollment progress" ON public.course_enrollments;
CREATE POLICY "Users update own enrollment progress"
  ON public.course_enrollments FOR UPDATE
  TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Public can view published games" ON public.games;
CREATE POLICY "Public can view published games"
  ON public.games FOR SELECT
  TO anon, authenticated
  USING (is_published = true OR public.is_teacher() OR public.is_admin());

DROP POLICY IF EXISTS "Teachers and admins manage games" ON public.games;
CREATE POLICY "Teachers and admins manage games"
  ON public.games FOR ALL
  TO authenticated
  USING (public.is_teacher() OR public.is_admin())
  WITH CHECK (public.is_teacher() OR public.is_admin());

-- Strict backend gating: embed URLs are only readable if has_content_access('game', game_id) is true
DROP POLICY IF EXISTS "Authorized users can read game embed config" ON public.game_embed_configs;
CREATE POLICY "Authorized users can read game embed config"
  ON public.game_embed_configs FOR SELECT
  TO anon, authenticated
  USING (public.has_content_access('game', game_id));

DROP POLICY IF EXISTS "Admins manage game embed configs" ON public.game_embed_configs;
CREATE POLICY "Admins manage game embed configs"
  ON public.game_embed_configs FOR ALL
  TO authenticated
  USING (public.is_admin() OR public.is_teacher())
  WITH CHECK (public.is_admin() OR public.is_teacher());

-- ============================================================================
-- 6. PRIVATE STORAGE BUCKET FOR VIDEO LECTURES + RLS
-- ============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'lecture-videos',
  'lecture-videos',
  false,
  524288000,
  ARRAY['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Teachers and admins upload lecture videos" ON storage.objects;
CREATE POLICY "Teachers and admins upload lecture videos"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'lecture-videos' AND (public.is_teacher() OR public.is_admin()));

DROP POLICY IF EXISTS "Teachers and admins update lecture videos" ON storage.objects;
CREATE POLICY "Teachers and admins update lecture videos"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (bucket_id = 'lecture-videos' AND (public.is_teacher() OR public.is_admin()))
  WITH CHECK (bucket_id = 'lecture-videos' AND (public.is_teacher() OR public.is_admin()));

DROP POLICY IF EXISTS "Teachers and admins delete lecture videos" ON storage.objects;
CREATE POLICY "Teachers and admins delete lecture videos"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (bucket_id = 'lecture-videos' AND (public.is_teacher() OR public.is_admin()));

DROP POLICY IF EXISTS "Authorized users read lecture videos" ON storage.objects;
CREATE POLICY "Authorized users read lecture videos"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'lecture-videos'
    AND (
      public.is_teacher()
      OR public.is_admin()
      OR EXISTS (
        SELECT 1
        FROM public.course_lessons l
        WHERE l.video_storage_path = name
          AND public.has_content_access('lesson', l.id::text)
      )
    )
  );

-- ============================================================================
-- 7. SEED INITIAL GAMES, COURSES & SAMPLE BILLING PLANS
-- ============================================================================
INSERT INTO public.billing_plans (id, name, description, price_cents, currency, billing_interval, features)
VALUES
  ('free-starter', 'Free Explorer', 'Access all free STEM games and introductory video lectures.', 0, 'INR', 'month', '["All free STEM games", "Free introductory courses", "Student progress tracking"]'::jsonb),
  ('pro-monthly', 'Zirna Pro Monthly', 'Unlock all paid courses, full video lecture library, and pro STEM labs.', 29900, 'INR', 'month', '["All paid video courses", "All pro STEM games", "Classroom & exam prep packs"]'::jsonb),
  ('pro-yearly', 'Zirna Pro Annual', 'Full annual access to every course, video lecture, and STEM game.', 249900, 'INR', 'year', '["All paid video courses", "All pro STEM games", "2 months free vs monthly"]'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.games (id, number, title, subtitle, description, grade, category, category_label, badge, icon_name, color_scheme, features, shortcut, access_tier, sort_order)
VALUES
  ('fraction-zirna', '01', 'Fraction Zirna Playground', 'Visual Pie Slices & Comparisons', 'Master fractions visually through dynamic pie cutters, slice comparisons, fraction additions, and real-world pizza level challenges.', 'Grades 2-6', 'fractions', 'Fractions & Division', 'Elementary STEM', 'PieChart', '{"primary":"#FFD166","headerBg":"bg-[#FFD166]","badgeBg":"bg-[#FFD166]","badgeText":"text-black","border":"border-black"}'::jsonb, ARRAY['Interactive Slice Maker','Pie & Bar Comparisons','Everyday Pizza Challenges','Addition Visualizer'], '1', 'free', 1),
  ('fraction-grid', '02', 'Fraction Grid Game MIZO', 'Decimals, Percentages & Ratios', 'Customize grid dimensions (up to 10x10), shade target fractional parts, and master conversions between fractions, decimals, and percentages.', 'Grades 3-8', 'fractions', 'Fractions & Division', 'Bilingual (Mizo / Eng)', 'Grid3X3', '{"primary":"#06D6A0","headerBg":"bg-[#06D6A0]","badgeBg":"bg-[#06D6A0]","badgeText":"text-black","border":"border-black"}'::jsonb, ARRAY['Custom Grid Dimensions','Mizo Audio & Voice Feedback','Real-time Decimals & %','Progressive Challenge Deck'], '2', 'free', 2),
  ('symmetry-match', '03', 'Symmetry Mirror Match', 'Reflections & Transformations', 'Explore geometric axial reflections across horizontal, vertical, and diagonal symmetry axes with 30 progressive puzzles and an interactive drawing sandbox.', 'Grades 5-9', 'geometry', 'Geometry & Spatial', '30 Levels + Sandbox', 'FlipHorizontal2', '{"primary":"#C4B5FD","headerBg":"bg-[#C4B5FD]","badgeBg":"bg-[#C4B5FD]","badgeText":"text-black","border":"border-black"}'::jsonb, ARRAY['30 Syllabus Levels','Diagonal & Axial Reflections','Snapping Line Sandbox','Bilingual UI (Mizo / Eng)'], '3', 'free', 3),
  ('abacus-math', '04', 'Interactive Abacus Studio', 'Place Value & Mental Math', 'Hands-on Japanese Soroban and vertical place-value abacus with real-time value counters, tactile bead audio, and step-by-step arithmetic challenges.', 'All Grades', 'arithmetic', 'Arithmetic & Place Value', 'Classical Soroban', 'Calculator', '{"primary":"#FB923C","headerBg":"bg-[#FB923C]","badgeBg":"bg-[#FB923C]","badgeText":"text-black","border":"border-black"}'::jsonb, ARRAY['4-Bead Japanese Soroban','Vertical Counter Mode','Synthesized Audio Beads','Number-to-Words Engine'], '4', 'free', 4),
  ('coordinate-defense', '05', 'Coordinate Cannon Defense', 'Cartesian Vector STEM Game', 'Defend the math academy against vector attacks by inputting accurate (X,Y) coordinates, quadrant rules, and projectile linear trajectories.', 'Grades 6-10', 'geometry', 'Geometry & Spatial', 'Artillery Physics', 'Crosshair', '{"primary":"#F87171","headerBg":"bg-[#F87171]","badgeBg":"bg-[#F87171]","badgeText":"text-black","border":"border-black"}'::jsonb, ARRAY['Interactive Quadrant Radar','Vector Angle Calculations','Wave Defense Progression','Live Score Tracking'], '5', 'free', 5),
  ('optics-lab', '06', 'Optics Lab & Ray Sandbox', 'Geometric Optics, Refraction & Lenses', 'Experiment with real-time laser physics, Snell''s Law refraction indices, concave/convex lenses, mirrors, and focal lengths.', 'Grades 8-12', 'physics', 'Physics & Optics', 'Laser Physics Engine', 'Sparkles', '{"primary":"#38BDF8","headerBg":"bg-[#38BDF8]","badgeBg":"bg-[#38BDF8]","badgeText":"text-black","border":"border-black"}'::jsonb, ARRAY['Snell''s Law Simulation','Interactive Lens Curvature','Multi-Mirror Bouncing','Live Ray Tracer'], '6', 'free', 6),
  ('number-line-cruiser', '07', 'Number Line Cruiser', 'Linear Navigation & Integers', 'Navigate number lines with interactive hops, negative numbers, fraction intervals, and linear equation challenges.', 'Grades 3-7', 'arithmetic', 'Arithmetic & Place Value', 'Number Sense', 'GitCommitHorizontal', '{"primary":"#F472B6","headerBg":"bg-[#F472B6]","badgeBg":"bg-[#F472B6]","badgeText":"text-black","border":"border-black"}'::jsonb, ARRAY['Integer & Fraction Jumps','Negative Number Mastery','Interactive Zoom Scale','Timed Cruiser Mode'], '7', 'free', 7)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.game_embed_configs (game_id, iframe_url, sandbox_flags)
VALUES
  ('fraction-zirna', '/?embed=fraction-zirna', 'allow-scripts allow-same-origin allow-forms allow-popups'),
  ('fraction-grid', '/?embed=fraction-grid', 'allow-scripts allow-same-origin allow-forms allow-popups'),
  ('symmetry-match', '/?embed=symmetry-match', 'allow-scripts allow-same-origin allow-forms allow-popups'),
  ('abacus-math', '/?embed=abacus-math', 'allow-scripts allow-same-origin allow-forms allow-popups'),
  ('coordinate-defense', '/?embed=coordinate-defense', 'allow-scripts allow-same-origin allow-forms allow-popups'),
  ('optics-lab', '/?embed=optics-lab', 'allow-scripts allow-same-origin allow-forms allow-popups'),
  ('number-line-cruiser', '/?embed=number-line-cruiser', 'allow-scripts allow-same-origin allow-forms allow-popups')
ON CONFLICT (game_id) DO NOTHING;

INSERT INTO public.courses (id, title, tagline, description, grade_range, color, category, access_tier, price_cents, currency, sort_order)
VALUES
  ('fractions-foundations', 'Fractions & Visual Ratios', 'Master slices, decimals, and percentages from scratch', 'A free foundational course combining interactive fraction labs with guided video walkthroughs.', 'Grades 2-7', '#FFD166', 'fractions', 'free', 0, 'INR', 1),
  ('geometry-optics-pro', 'Geometry, Vectors & Ray Optics Pro', 'Advanced spatial math & physics mastery', 'Deep-dive video lectures paired with Coordinate Defense and Optics Lab challenges.', 'Grades 6-12', '#38BDF8', 'physics', 'paid', 49900, 'INR', 2)
ON CONFLICT (id) DO NOTHING;
