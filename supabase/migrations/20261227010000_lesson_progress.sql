-- Track per-lesson completion for enrolled learners so course progress_pct stays accurate.

CREATE TABLE IF NOT EXISTS public.course_lesson_progress (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  lesson_id UUID NOT NULL REFERENCES public.course_lessons(id) ON DELETE CASCADE,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (user_id, lesson_id)
);

CREATE INDEX IF NOT EXISTS idx_course_lesson_progress_user_course
  ON public.course_lesson_progress(user_id, course_id);

ALTER TABLE public.course_lesson_progress ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage own lesson progress" ON public.course_lesson_progress;
CREATE POLICY "Users manage own lesson progress"
  ON public.course_lesson_progress FOR ALL
  TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id AND public.has_content_access('lesson', lesson_id::text));
