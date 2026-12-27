import { supabase, isSupabaseConfigured } from '../../../lib/supabase';
import { MODULES_REGISTRY } from '../../../data/modulesRegistry';
import { BillingPlan, ContentAccessTier } from '../../../types/payments';
import {
  BackendGame,
  Course,
  CourseEnrollment,
  CourseLesson,
  GameEmbedConfig,
  LessonType,
} from '../types';

const LECTURE_VIDEO_BUCKET = 'lecture-videos';

function mapCourseRow(row: Record<string, unknown>): Course {
  return {
    id: String(row.id),
    title: String(row.title),
    tagline: row.tagline ? String(row.tagline) : null,
    description: row.description ? String(row.description) : null,
    gradeRange: row.grade_range ? String(row.grade_range) : null,
    color: String(row.color || '#FFD166'),
    category: String(row.category || 'general'),
    accessTier: (row.access_tier as ContentAccessTier) || 'free',
    priceCents: Number(row.price_cents || 0),
    currency: String(row.currency || 'INR'),
    thumbnailUrl: row.thumbnail_url ? String(row.thumbnail_url) : null,
    isPublished: row.is_published !== false,
    sortOrder: Number(row.sort_order || 0),
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function mapLessonRow(row: Record<string, unknown>): CourseLesson {
  return {
    id: String(row.id),
    courseId: String(row.course_id),
    title: String(row.title),
    description: row.description ? String(row.description) : null,
    lessonType: (row.lesson_type as LessonType) || 'video',
    videoStoragePath: row.video_storage_path ? String(row.video_storage_path) : null,
    videoDurationSeconds: row.video_duration_seconds != null ? Number(row.video_duration_seconds) : null,
    gameId: row.game_id ? String(row.game_id) : null,
    accessTier: (row.access_tier as ContentAccessTier) || 'free',
    isPreview: Boolean(row.is_preview),
    sortOrder: Number(row.sort_order || 0),
    isPublished: row.is_published !== false,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function mapGameRow(row: Record<string, unknown>): BackendGame {
  const colorScheme = (row.color_scheme as BackendGame['colorScheme']) || {
    primary: '#FFD166',
    headerBg: 'bg-[#FFD166]',
    badgeBg: 'bg-[#FFD166]',
    badgeText: 'text-black',
    border: 'border-black',
  };
  return {
    id: String(row.id),
    number: String(row.number || '01'),
    title: String(row.title),
    subtitle: row.subtitle ? String(row.subtitle) : null,
    description: row.description ? String(row.description) : null,
    grade: row.grade ? String(row.grade) : null,
    category: String(row.category || 'fractions'),
    categoryLabel: row.category_label ? String(row.category_label) : null,
    badge: row.badge ? String(row.badge) : null,
    iconName: String(row.icon_name || 'Gamepad2'),
    colorScheme,
    features: Array.isArray(row.features) ? row.features.map(String) : [],
    shortcut: row.shortcut ? String(row.shortcut) : null,
    accessTier: (row.access_tier as ContentAccessTier) || 'free',
    isPublished: row.is_published !== false,
    sortOrder: Number(row.sort_order || 0),
  };
}

export async function checkContentAccess(
  targetType: 'course' | 'game' | 'lesson',
  targetId: string
): Promise<boolean> {
  if (!isSupabaseConfigured || !supabase) return true;
  const { data, error } = await supabase.rpc('has_content_access', {
    p_target_type: targetType,
    p_target_id: targetId,
  });
  if (error) {
    console.warn('has_content_access check failed:', error.message);
    return false;
  }
  return Boolean(data);
}

export async function getCourseLibrary(): Promise<Course[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase
    .from('courses')
    .select('*')
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });

  if (error) {
    throw new Error(`Failed to load courses: ${error.message}`);
  }

  const courses = (data || []).map((r) => mapCourseRow(r as Record<string, unknown>));
  const accessChecks = await Promise.all(
    courses.map((c) => checkContentAccess('course', c.id).catch(() => c.accessTier === 'free'))
  );
  return courses.map((course, idx) => ({
    ...course,
    hasAccess: accessChecks[idx],
  }));
}

export async function getCourseLessons(courseId: string): Promise<CourseLesson[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase
    .from('course_lessons')
    .select('*')
    .eq('course_id', courseId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });

  if (error) {
    throw new Error(`Failed to load lessons: ${error.message}`);
  }

  const lessons = (data || []).map((r) => mapLessonRow(r as Record<string, unknown>));
  const accessChecks = await Promise.all(
    lessons.map((l) => checkContentAccess('lesson', l.id).catch(() => l.accessTier === 'free' || l.isPreview))
  );
  return lessons.map((lesson, idx) => ({
    ...lesson,
    hasAccess: accessChecks[idx],
  }));
}

export async function getMyEnrollments(userId: string): Promise<CourseEnrollment[]> {
  if (!isSupabaseConfigured || !supabase || !userId) return [];
  const { data, error } = await supabase
    .from('course_enrollments')
    .select('*')
    .eq('user_id', userId);

  if (error) {
    console.warn('Failed to fetch enrollments:', error.message);
    return [];
  }

  return (data || []).map((r: Record<string, unknown>) => ({
    id: String(r.id),
    userId: String(r.user_id),
    courseId: String(r.course_id),
    progressPct: Number(r.progress_pct || 0),
    completedAt: r.completed_at ? String(r.completed_at) : null,
    enrolledAt: String(r.enrolled_at),
  }));
}

export async function enrollInCourse(userId: string, courseId: string): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  const { error } = await supabase.from('course_enrollments').upsert(
    {
      user_id: userId,
      course_id: courseId,
    },
    { onConflict: 'user_id,course_id' }
  );
  if (error) {
    throw new Error(error.message || 'Unable to enroll in this course.');
  }
}

export async function createCourse(input: {
  id: string;
  title: string;
  tagline?: string;
  description?: string;
  gradeRange?: string;
  color: string;
  category: string;
  accessTier: ContentAccessTier;
  priceCents?: number;
  createdBy?: string;
}): Promise<Course> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase must be configured to create courses.');
  }
  const cleanId = input.id
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-|-$/g, '');

  const { data, error } = await supabase
    .from('courses')
    .insert({
      id: cleanId,
      title: input.title.trim(),
      tagline: input.tagline?.trim() || null,
      description: input.description?.trim() || null,
      grade_range: input.gradeRange?.trim() || null,
      color: input.color || '#FFD166',
      category: input.category || 'fractions',
      access_tier: input.accessTier,
      price_cents: input.accessTier === 'paid' ? Math.max(0, input.priceCents || 0) : 0,
      currency: 'INR',
      is_published: true,
      created_by: input.createdBy || null,
    })
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to create course: ${error.message}`);
  }
  return mapCourseRow(data as Record<string, unknown>);
}

export async function uploadLectureVideoAndCreateLesson(input: {
  courseId: string;
  title: string;
  description?: string;
  file: File;
  accessTier: ContentAccessTier;
  isPreview?: boolean;
  sortOrder?: number;
  videoDurationSeconds?: number;
  createdBy?: string;
  onProgress?: (pct: number) => void;
}): Promise<CourseLesson> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase must be configured to upload video lectures.');
  }

  const allowedTypes = ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'];
  if (!allowedTypes.includes(input.file.type)) {
    throw new Error('Unsupported video format. Please upload MP4, WebM, OGG, or MOV.');
  }

  const safeExt = (input.file.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '');
  const uniqueName = `${crypto.randomUUID()}.${safeExt}`;
  const storagePath = `${input.courseId}/${uniqueName}`;

  input.onProgress?.(0);
  const { data: signedData, error: signedErr } = await supabase.storage
    .from(LECTURE_VIDEO_BUCKET)
    .createSignedUploadUrl(storagePath);

  if (!signedErr && signedData?.signedUrl) {
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', signedData.signedUrl, true);
      xhr.setRequestHeader('Content-Type', input.file.type);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          input.onProgress?.(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          input.onProgress?.(100);
          resolve();
        } else {
          reject(new Error(`Video upload failed (HTTP ${xhr.status}).`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error while uploading video.'));
      xhr.send(input.file);
    });
  } else {
    const { error: uploadError } = await supabase.storage
      .from(LECTURE_VIDEO_BUCKET)
      .upload(storagePath, input.file, {
        contentType: input.file.type,
        upsert: false,
      });
    if (uploadError) {
      throw new Error(`Video upload failed: ${uploadError.message}`);
    }
    input.onProgress?.(100);
  }

  const { data, error: insertError } = await supabase
    .from('course_lessons')
    .insert({
      course_id: input.courseId,
      title: input.title.trim(),
      description: input.description?.trim() || null,
      lesson_type: 'video',
      video_storage_path: storagePath,
      video_duration_seconds: input.videoDurationSeconds ?? null,
      access_tier: input.accessTier,
      is_preview: Boolean(input.isPreview),
      sort_order: input.sortOrder ?? 0,
      is_published: true,
      created_by: input.createdBy || null,
    })
    .select('*')
    .single();

  if (insertError) {
    // Best-effort cleanup if lesson metadata insert fails
    await supabase.storage.from(LECTURE_VIDEO_BUCKET).remove([storagePath]).catch(() => {});
    throw new Error(`Failed to save lecture metadata: ${insertError.message}`);
  }

  return mapLessonRow(data as Record<string, unknown>);
}

export async function getAuthorizedLectureVideoUrl(
  lessonId: string,
  storagePath: string
): Promise<string> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  const allowed = await checkContentAccess('lesson', lessonId);
  if (!allowed) {
    throw new Error('This lecture is part of paid content. Upgrade or enroll to watch.');
  }

  const { data, error } = await supabase.storage
    .from(LECTURE_VIDEO_BUCKET)
    .createSignedUrl(storagePath, 3600);

  if (error || !data?.signedUrl) {
    throw new Error(error?.message || 'Could not generate authorized video stream URL.');
  }
  return data.signedUrl;
}

export async function getGameCatalog(): Promise<BackendGame[]> {
  if (!isSupabaseConfigured || !supabase) {
    return MODULES_REGISTRY.map((m, idx) => ({
      id: m.id,
      number: m.number,
      title: m.title,
      subtitle: m.subtitle,
      description: m.description,
      grade: m.grade,
      category: m.category,
      categoryLabel: m.categoryLabel,
      badge: m.badge,
      iconName: m.iconName,
      colorScheme: m.colorScheme,
      features: m.features,
      shortcut: m.shortcut,
      accessTier: 'free',
      isPublished: true,
      sortOrder: idx + 1,
    }));
  }

  const { data, error } = await supabase
    .from('games')
    .select('*')
    .eq('is_published', true)
    .order('sort_order', { ascending: true });

  if (error || !data || data.length === 0) {
    return MODULES_REGISTRY.map((m, idx) => ({
      id: m.id,
      number: m.number,
      title: m.title,
      subtitle: m.subtitle,
      description: m.description,
      grade: m.grade,
      category: m.category,
      categoryLabel: m.categoryLabel,
      badge: m.badge,
      iconName: m.iconName,
      colorScheme: m.colorScheme,
      features: m.features,
      shortcut: m.shortcut,
      accessTier: 'free',
      isPublished: true,
      sortOrder: idx + 1,
    }));
  }

  return data.map((r) => mapGameRow(r as Record<string, unknown>));
}

export async function getAuthorizedGameEmbed(gameId: string): Promise<{
  allowed: boolean;
  config: GameEmbedConfig | null;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return {
      allowed: true,
      config: {
        gameId,
        iframeUrl: `/?embed=${encodeURIComponent(gameId)}`,
        storageBundlePath: null,
        sandboxFlags: 'allow-scripts allow-same-origin allow-forms allow-popups',
      },
    };
  }

  // RLS on game_embed_configs uses has_content_access('game', game_id)
  const { data, error } = await supabase
    .from('game_embed_configs')
    .select('*')
    .eq('game_id', gameId)
    .maybeSingle();

  if (error || !data) {
    return { allowed: false, config: null };
  }

  return {
    allowed: true,
    config: {
      gameId: String(data.game_id),
      iframeUrl: String(data.iframe_url),
      storageBundlePath: data.storage_bundle_path ? String(data.storage_bundle_path) : null,
      sandboxFlags: String(
        data.sandbox_flags || 'allow-scripts allow-same-origin allow-forms allow-popups'
      ),
    },
  };
}

export async function getCompletedLessonIds(userId: string, courseId: string): Promise<string[]> {
  if (!isSupabaseConfigured || !supabase || !userId) return [];
  const { data, error } = await supabase
    .from('course_lesson_progress')
    .select('lesson_id')
    .eq('user_id', userId)
    .eq('course_id', courseId);
  if (error) return [];
  return (data || []).map((r: { lesson_id: string }) => String(r.lesson_id));
}

export async function markLessonCompleted(
  userId: string,
  courseId: string,
  lessonId: string,
  totalLessons: number
): Promise<number> {
  if (!isSupabaseConfigured || !supabase || !userId) return 0;
  const { error } = await supabase.from('course_lesson_progress').upsert(
    { user_id: userId, course_id: courseId, lesson_id: lessonId },
    { onConflict: 'user_id,lesson_id' }
  );
  if (error) {
    throw new Error(error.message || 'Could not record lesson completion.');
  }

  const completed = await getCompletedLessonIds(userId, courseId);
  const pct = totalLessons > 0 ? Math.min(100, Math.round((completed.length / totalLessons) * 100)) : 100;

  await supabase.from('course_enrollments').upsert(
    {
      user_id: userId,
      course_id: courseId,
      progress_pct: pct,
      completed_at: pct >= 100 ? new Date().toISOString() : null,
    },
    { onConflict: 'user_id,course_id' }
  );

  return pct;
}

export async function updateLesson(
  lessonId: string,
  updates: {
    title?: string;
    accessTier?: ContentAccessTier;
    isPreview?: boolean;
    sortOrder?: number;
  }
): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  const payload: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (updates.title !== undefined) payload.title = updates.title.trim();
  if (updates.accessTier !== undefined) payload.access_tier = updates.accessTier;
  if (updates.isPreview !== undefined) payload.is_preview = updates.isPreview;
  if (updates.sortOrder !== undefined) payload.sort_order = updates.sortOrder;

  const { error } = await supabase.from('course_lessons').update(payload).eq('id', lessonId);
  if (error) throw new Error(error.message || 'Failed to update lesson.');
}

export async function deleteLesson(lessonId: string, videoStoragePath: string | null): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  const { error } = await supabase.from('course_lessons').delete().eq('id', lessonId);
  if (error) throw new Error(error.message || 'Failed to delete lesson.');
  if (videoStoragePath) {
    await supabase.storage.from(LECTURE_VIDEO_BUCKET).remove([videoStoragePath]).catch(() => {});
  }
}

export async function updateCourse(
  courseId: string,
  updates: {
    title?: string;
    tagline?: string;
    accessTier?: ContentAccessTier;
    priceCents?: number;
  }
): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  const payload: Record<string, unknown> = {};
  if (updates.title !== undefined) payload.title = updates.title.trim();
  if (updates.tagline !== undefined) payload.tagline = updates.tagline.trim() || null;
  if (updates.accessTier !== undefined) {
    payload.access_tier = updates.accessTier;
    if (updates.accessTier === 'free') payload.price_cents = 0;
  }
  if (updates.priceCents !== undefined && updates.accessTier !== 'free') {
    payload.price_cents = Math.max(0, updates.priceCents);
  }
  const { error } = await supabase.from('courses').update(payload).eq('id', courseId);
  if (error) throw new Error(error.message || 'Failed to update course.');
}

export async function deleteCourse(courseId: string): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  const { error } = await supabase.from('courses').delete().eq('id', courseId);
  if (error) throw new Error(error.message || 'Failed to delete course.');
}

export async function updateGameAccessTier(
  gameId: string,
  accessTier: ContentAccessTier
): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase must be configured to update game tiers.');
  }
  const { error } = await supabase
    .from('games')
    .update({ access_tier: accessTier, updated_at: new Date().toISOString() })
    .eq('id', gameId);
  if (error) throw new Error(error.message || 'Failed to update game access tier.');
}

export async function getBillingPlans(): Promise<BillingPlan[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase
    .from('billing_plans')
    .select('*')
    .eq('is_active', true)
    .order('price_cents', { ascending: true });

  if (error) return [];
  return (data || []).map((r: Record<string, unknown>) => ({
    id: String(r.id),
    name: String(r.name),
    description: r.description ? String(r.description) : null,
    priceCents: Number(r.price_cents || 0),
    currency: String(r.currency || 'INR'),
    billingInterval: (r.billing_interval as BillingPlan['billingInterval']) || 'month',
    features: Array.isArray(r.features) ? r.features.map(String) : [],
    isActive: Boolean(r.is_active),
  }));
}
