import { ContentAccessTier } from '../../types/payments';

export type LessonType = 'video' | 'game' | 'reading';

export interface Course {
  id: string;
  title: string;
  tagline: string | null;
  description: string | null;
  gradeRange: string | null;
  color: string;
  category: string;
  accessTier: ContentAccessTier;
  priceCents: number;
  currency: string;
  thumbnailUrl: string | null;
  isPublished: boolean;
  sortOrder: number;
  createdAt: string;
  hasAccess?: boolean;
  lessonCount?: number;
}

export interface CourseLesson {
  id: string;
  courseId: string;
  title: string;
  description: string | null;
  lessonType: LessonType;
  videoStoragePath: string | null;
  videoDurationSeconds: number | null;
  gameId: string | null;
  accessTier: ContentAccessTier;
  isPreview: boolean;
  sortOrder: number;
  isPublished: boolean;
  createdAt: string;
  hasAccess?: boolean;
}

export interface CourseEnrollment {
  id: string;
  userId: string;
  courseId: string;
  progressPct: number;
  completedAt: string | null;
  enrolledAt: string;
}

export interface BackendGame {
  id: string;
  number: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  grade: string | null;
  category: string;
  categoryLabel: string | null;
  badge: string | null;
  iconName: string;
  colorScheme: {
    primary: string;
    headerBg: string;
    badgeBg: string;
    badgeText: string;
    border: string;
  };
  features: string[];
  shortcut: string | null;
  accessTier: ContentAccessTier;
  isPublished: boolean;
  sortOrder: number;
}

export interface GameEmbedConfig {
  gameId: string;
  iframeUrl: string;
  storageBundlePath: string | null;
  sandboxFlags: string;
}
