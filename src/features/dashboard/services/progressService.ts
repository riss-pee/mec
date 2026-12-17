import { Achievement, ActivityItem, CoursePathway, DayStreakStatus, StudentAnalytics } from '../types';
import { MODULES_REGISTRY } from '../../../data/modulesRegistry';
import { supabase, isSupabaseConfigured } from '../../../lib/supabase';
import { getActiveCloudSessionId } from '../../classroom/services/classroomService';

const LOCAL_ACHIEVEMENTS_KEY = 'zirna_user_achievements_v1';
const LOCAL_ACTIVITY_LOG_KEY = 'zirna_user_activity_log_v1';
const isDevFallback = Boolean(import.meta.env.DEV && !isSupabaseConfigured);

const DEV_ACTIVITY_ANSWERS: Record<string, { answer: string; title: string; points: number }> = {
  'fraction-team-1': { answer: '4:1', title: 'Collaborative Fraction Division (1/4)', points: 100 },
  'grid-collab-1': { answer: '75', title: 'Collaborative Grid Challenge (75% Target)', points: 100 },
  'symmetry-team-1': { answer: '1,3,4,6,11', title: 'Team Symmetry Reflection', points: 100 },
  'optics-pred-1': { answer: '30', title: 'Biconvex Lens at 2f Prediction', points: 100 },
  'abacus-relay-1': { answer: '623', title: 'Abacus Three-Stage Relay (348 + 275)', points: 100 },
  'coord-def-1': { answer: '-4,6', title: 'Quadrant II Artillery Defense (-4, +6)', points: 100 },
  'numline-race-1': { answer: '1', title: 'Signed Integer Team Race (-3 + 8 - 4)', points: 100 },
};

export const INITIAL_ACHIEVEMENTS: Achievement[] = [
  {
    id: 'first-steps',
    title: 'First Steps',
    description: 'Complete your first interactive STEM challenge.',
    icon: '🌱',
    badgeColor: '#06D6A0',
    progress: 1,
    maxProgress: 1,
    isUnlocked: true,
    unlockedAt: '2026-10-10T11:00:00Z',
    category: 'starter',
  },
  {
    id: 'fraction-master',
    title: 'Fraction Master',
    description: 'Solve 5 visual fraction slice puzzles with perfect cuts.',
    icon: '🍕',
    badgeColor: '#FFD166',
    progress: 4,
    maxProgress: 5,
    isUnlocked: false,
    category: 'fractions',
  },
  {
    id: 'geometry-explorer',
    title: 'Geometry Explorer',
    description: 'Complete 5 coordinate reflection symmetry puzzles.',
    icon: '💎',
    badgeColor: '#C4B5FD',
    progress: 5,
    maxProgress: 5,
    isUnlocked: true,
    unlockedAt: '2026-10-12T14:30:00Z',
    category: 'geometry',
  },
  {
    id: 'physics-investigator',
    title: 'Physics Investigator',
    description: 'Predict and verify 5 focal ray-tracing optics experiments.',
    icon: '🔬',
    badgeColor: '#38BDF8',
    progress: 3,
    maxProgress: 5,
    isUnlocked: false,
    category: 'physics',
  },
  {
    id: 'mental-math-champion',
    title: 'Mental Math Champion',
    description: 'Count 5 bead configurations on the Soroban Japanese Abacus.',
    icon: '🧮',
    badgeColor: '#FB923C',
    progress: 5,
    maxProgress: 5,
    isUnlocked: true,
    unlockedAt: '2026-10-14T09:15:00Z',
    category: 'arithmetic',
  },
  {
    id: 'seven-day-streak',
    title: 'Seven-Day Streak',
    description: 'Complete at least one learning activity on 7 consecutive days.',
    icon: '🔥',
    badgeColor: '#F87171',
    progress: 5,
    maxProgress: 7,
    isUnlocked: false,
    category: 'streaks',
  },
  {
    id: 'team-player',
    title: 'Team Player',
    description: 'Participate in a live classroom collaborative session.',
    icon: '🤝',
    badgeColor: '#06D6A0',
    progress: 1,
    maxProgress: 1,
    isUnlocked: true,
    unlockedAt: '2026-11-01T10:00:00Z',
    category: 'collaborative',
  },
  {
    id: 'classroom-champion',
    title: 'Classroom Champion',
    description: 'Help your team achieve victory in a classroom team battle.',
    icon: '🏆',
    badgeColor: '#FFD166',
    progress: 1,
    maxProgress: 1,
    isUnlocked: true,
    unlockedAt: '2026-11-02T11:45:00Z',
    category: 'collaborative',
  },
];

export const INITIAL_ACTIVITY_LOG: ActivityItem[] = [
  {
    id: 'act-01',
    moduleId: 'fraction-zirna',
    moduleTitle: 'Fraction Zirna Playground',
    activityName: 'Equal Pizza Slice Division (3/4 & 6/8)',
    score: 95,
    maxScore: 100,
    pointsEarned: 150,
    timestamp: new Date(Date.now() - 3600000 * 2).toISOString(),
    category: 'fractions',
  },
  {
    id: 'act-02',
    moduleId: 'symmetry-match',
    moduleTitle: 'Symmetry Mirror Match',
    activityName: 'Level 12 Vertical Coordinate Reflection',
    score: 100,
    maxScore: 100,
    pointsEarned: 200,
    timestamp: new Date(Date.now() - 3600000 * 18).toISOString(),
    category: 'geometry',
  },
  {
    id: 'act-03',
    moduleId: 'abacus-math',
    moduleTitle: 'Interactive Abacus Studio',
    activityName: 'Speed Place Value Counting: Thousands Rod',
    score: 90,
    maxScore: 100,
    pointsEarned: 120,
    timestamp: new Date(Date.now() - 3600000 * 48).toISOString(),
    category: 'arithmetic',
  },
  {
    id: 'act-04',
    moduleId: 'optics-lab',
    moduleTitle: 'Ray Tracing Optics Lab',
    activityName: 'Biconvex Lens Focal Distance Prediction',
    score: 100,
    maxScore: 100,
    pointsEarned: 180,
    timestamp: new Date(Date.now() - 3600000 * 72).toISOString(),
    category: 'physics',
  },
  {
    id: 'act-05',
    moduleId: 'coordinate-defense',
    moduleTitle: 'Coordinate Cannon Defense',
    activityName: 'Quadrant II Artillery Trajectory Mission',
    score: 85,
    maxScore: 100,
    pointsEarned: 140,
    timestamp: new Date(Date.now() - 3600000 * 120).toISOString(),
    category: 'classroom',
  },
];

export const COURSE_PATHWAYS: CoursePathway[] = [
  {
    id: 'school-math',
    title: 'School Mathematics Pathway',
    tagline: 'Visual fractions, spatial grids, and coordinate symmetry reflection',
    color: '#FFD166',
    moduleIds: ['fraction-zirna', 'fraction-grid', 'symmetry-match'],
    totalModules: 3,
    completedCount: 2,
  },
  {
    id: 'physics-optics',
    title: 'Physics & Optics Pathway',
    tagline: 'Refraction ray tracing, curved mirrors, and Cartesian defense vectors',
    color: '#38BDF8',
    moduleIds: ['optics-lab', 'coordinate-defense'],
    totalModules: 2,
    completedCount: 1,
  },
  {
    id: 'mental-arithmetic',
    title: 'Mental Arithmetic & Number Sense',
    tagline: 'Tactile Soroban beads, integer number lines, and Olympiad speed counting',
    color: '#06D6A0',
    moduleIds: ['abacus-math', 'number-line-cruiser'],
    totalModules: 2,
    completedCount: 2,
  },
];

export const getAchievements = (): Achievement[] => {
  if (!isDevFallback) return [];
  try {
    const raw = localStorage.getItem(LOCAL_ACHIEVEMENTS_KEY);
    if (!raw) {
      localStorage.setItem(LOCAL_ACHIEVEMENTS_KEY, JSON.stringify(INITIAL_ACHIEVEMENTS));
      return INITIAL_ACHIEVEMENTS;
    }
    return JSON.parse(raw);
  } catch {
    return INITIAL_ACHIEVEMENTS;
  }
};

export const getActivityLog = (): ActivityItem[] => {
  if (!isDevFallback) return [];
  try {
    const raw = localStorage.getItem(LOCAL_ACTIVITY_LOG_KEY);
    if (!raw) {
      localStorage.setItem(LOCAL_ACTIVITY_LOG_KEY, JSON.stringify(INITIAL_ACTIVITY_LOG));
      return INITIAL_ACTIVITY_LOG;
    }
    return JSON.parse(raw);
  } catch {
    return INITIAL_ACTIVITY_LOG;
  }
};

export interface RecordActivityRequest {
  moduleId: string;
  activityId: string;
  answer: string;
  completionId: string;
  mode: 'solo' | 'classroom';
  attemptId?: string;
  sessionId?: string | null;
  moduleTitle?: string;
  activityName?: string;
  category?: ActivityItem['category'];
}

export interface RecordActivityResult {
  item: ActivityItem;
  isCorrect: boolean;
  xpAwarded: number;
  totalPoints?: number;
  mode: 'solo' | 'classroom';
}

export interface IssuedAttemptSnapshot {
  attemptId: string;
  expiresAt: string;
  attemptNumber: number;
  maxAttempts?: number;
  mode: 'solo' | 'classroom';
  moduleId: string;
  activityId: string;
}

const attemptListeners = new Set<(snapshot: IssuedAttemptSnapshot) => void>();

export const subscribeToAttemptUpdates = (
  listener: (snapshot: IssuedAttemptSnapshot) => void
): (() => void) => {
  attemptListeners.add(listener);
  return () => {
    attemptListeners.delete(listener);
  };
};

const emitAttemptUpdate = (snapshot: IssuedAttemptSnapshot) => {
  attemptListeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {
      // Ignore UI subscriber errors
    }
  });
};

export const issueLearningAttempt = async (
  moduleId: string,
  activityId: string,
  mode: 'solo' | 'classroom',
  sessionId?: string | null
): Promise<{ attemptId: string; expiresAt: string; attemptNumber: number; maxAttempts?: number; mode: 'solo' | 'classroom' }> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('issue_learning_attempt', {
      p_module_id: moduleId,
      p_activity_id: activityId,
      p_mode: mode,
      p_session_id: sessionId || null,
    });

    if (error || !data || !data.success || !data.attemptId) {
      throw new Error(data?.error || error?.message || 'Unable to issue server learning attempt.');
    }

    const result = {
      attemptId: data.attemptId,
      expiresAt: data.expiresAt,
      attemptNumber: Number(data.attemptNumber ?? 1),
      maxAttempts: typeof data.maxAttempts === 'number' ? data.maxAttempts : undefined,
      mode: (data.mode || mode) as 'solo' | 'classroom',
    };
    emitAttemptUpdate({ ...result, moduleId, activityId });
    return result;
  }

  if (isDevFallback) {
    const devResult = {
      attemptId: `dev_att_${Date.now()}`,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      attemptNumber: 1,
      maxAttempts: 3,
      mode,
    };
    emitAttemptUpdate({ ...devResult, moduleId, activityId });
    return devResult;
  }

  throw new Error('Progress service unavailable: Cloud connection required.');
};

/**
 * Records a completed learning activity against a server-issued attempt.
 * In production: delegates strictly to `issue_learning_attempt` + `record_learning_activity` RPCs.
 * Never trusts client-supplied XP, points, correctness, or client-only completion IDs.
 */
export const recordCompletedActivity = async (
  req: RecordActivityRequest
): Promise<RecordActivityResult> => {
  if (isSupabaseConfigured && supabase) {
    if (req.mode === 'classroom') {
      if (!req.sessionId) {
        throw new Error('Classroom session ID is required for classroom mode.');
      }
    } else if (req.mode === 'solo') {
      if (req.sessionId) {
        throw new Error('Solo mode cannot accept a classroom session ID.');
      }
    } else {
      throw new Error('Explicit activity mode must be either "solo" or "classroom".');
    }

    const resolvedSessionId = req.mode === 'classroom' ? req.sessionId : null;
    const resolvedMode = req.mode;

    const attemptId =
      req.attemptId ||
      (await issueLearningAttempt(req.moduleId, req.activityId, resolvedMode, resolvedSessionId)).attemptId;

    const { data, error } = await supabase.rpc('record_learning_activity', {
      p_attempt_id: attemptId,
      p_answer: req.answer,
      p_completion_id: req.completionId,
    });

    if (error || !data || !data.success) {
      throw new Error(data?.error || error?.message || 'Failed to record authoritative learning progress.');
    }

    const item: ActivityItem = {
      id: data.activityId || attemptId,
      moduleId: req.moduleId,
      moduleTitle: req.moduleTitle || req.moduleId,
      activityName: req.activityName || req.activityId,
      score: data.score ?? 0,
      maxScore: 100,
      pointsEarned: data.xpAwarded ?? 0,
      timestamp: new Date().toISOString(),
      category: req.category || (resolvedMode === 'classroom' ? 'classroom' : 'fractions'),
    };

    return {
      item,
      isCorrect: Boolean(data.isCorrect),
      xpAwarded: Number(data.xpAwarded ?? 0),
      totalPoints: typeof data.totalPoints === 'number' ? data.totalPoints : undefined,
      mode: data.mode || resolvedMode,
    };
  }

  // Non-authoritative local dev preview only
  if (isDevFallback) {
    const spec = DEV_ACTIVITY_ANSWERS[req.activityId];
    const isCorrect = spec
      ? req.answer.trim().toLowerCase() === spec.answer.trim().toLowerCase()
      : false;
    const xpAwarded = isCorrect && spec ? spec.points : 0;

    const fullItem: ActivityItem = {
      id: req.completionId || `act_${Date.now()}`,
      moduleId: req.moduleId,
      moduleTitle: req.moduleTitle || req.moduleId,
      activityName: req.activityName || spec?.title || req.activityId,
      score: isCorrect ? 100 : 0,
      maxScore: 100,
      pointsEarned: xpAwarded,
      timestamp: new Date().toISOString(),
      category: req.category || 'classroom',
    };

    if (isCorrect) {
      const logs = getActivityLog();
      if (!logs.some((l) => l.id === fullItem.id)) {
        logs.unshift(fullItem);
        try {
          localStorage.setItem(LOCAL_ACTIVITY_LOG_KEY, JSON.stringify(logs.slice(0, 50)));
        } catch {
          // Ignore storage issues
        }
      }
    }
    return { item: fullItem, isCorrect, xpAwarded, mode: req.mode };
  }

  throw new Error('Progress service unavailable: Cloud connection required.');
};

export const fetchAuthoritativeProgress = async (): Promise<{
  achievements: Achievement[];
  activityLogs: ActivityItem[];
  streakDays: DayStreakStatus[];
  analytics: StudentAnalytics;
}> => {
  if (!isSupabaseConfigured || !supabase) {
    return {
      achievements: getAchievements(),
      activityLogs: getActivityLog(),
      streakDays: getPast7DaysStreak(),
      analytics: getStudentAnalytics(),
    };
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return {
      achievements: [],
      activityLogs: [],
      streakDays: getPast7DaysStreak(),
      analytics: { subjectAccuracy: { fractions: 0, geometry: 0, arithmetic: 0, physics: 0 }, weeklyMinutes: [0, 0, 0, 0, 0, 0, 0], totalChallengesCompleted: 0, totalPoints: 0 },
    };
  }

  let summary: any = null;
  let summaryError: any = null;

  try {
    const [{ data: catalog }, { data: unlocked }, { data: acts }, { data: daily }] = await Promise.all([
      supabase.from('achievements').select('*'),
      supabase.from('user_achievements').select('*').eq('user_id', user.id),
      supabase.from('learning_activity').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(50),
      supabase.from('daily_activity').select('*').eq('user_id', user.id).order('activity_date', { ascending: false }).limit(7),
    ]);

    try {
      const summaryRes = await supabase.rpc('get_student_progress_summary');
      summary = summaryRes.data;
      summaryError = summaryRes.error;
    } catch (rpcErr) {
      summaryError = rpcErr;
    }

    const unlockedMap = new Map((unlocked || []).map((u: any) => [u.achievement_id, u]));
    const achievements: Achievement[] = (catalog || []).map((c: any) => {
      const ua: any = unlockedMap.get(c.id);
      return {
        id: c.id,
        title: c.title,
        description: c.description,
        icon: c.icon,
        badgeColor: c.badge_color,
        category: c.category,
        maxProgress: c.max_progress,
        progress: ua?.progress || 0,
        isUnlocked: Boolean(ua?.is_unlocked),
        unlockedAt: ua?.unlocked_at || undefined,
      };
    });

    const activityLogs: ActivityItem[] = (acts || []).map((a: any) => ({
      id: a.id,
      moduleId: a.module_id,
      moduleTitle: a.module_title,
      activityName: a.activity_name,
      score: a.score,
      maxScore: a.max_score,
      pointsEarned: a.points_earned,
      timestamp: a.created_at,
      category: a.category,
    }));

    const dailyMap = new Map((daily || []).map((d: any) => [d.activity_date, d]));
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const now = new Date();
    const streakDays: DayStreakStatus[] = [];
    const weeklyMinutes: number[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      const row: any = dailyMap.get(dateStr);
      streakDays.push({
        dayName: dayNames[d.getDay()],
        dateStr,
        hasActivity: Boolean(row && row.challenges_count > 0),
        challengesCount: row?.challenges_count || 0,
        isToday: i === 0,
      });
      weeklyMinutes.push(row?.minutes_spent || 0);
    }

    // Authoritative calculations: strictly derived from get_student_progress_summary RPC
    // If ledger summary RPC rejects or returns error, mark metricsUnavailable = true
    // and do NOT display initial zero values as verified metrics.
    const isSummaryValid = Boolean(!summaryError && summary && summary.success === true);

    const totalChallengesCompleted = isSummaryValid && typeof summary.totalChallengesCompleted === 'number'
      ? summary.totalChallengesCompleted
      : undefined;
    const totalChallengesAttempted = isSummaryValid && typeof summary.totalChallengesAttempted === 'number'
      ? summary.totalChallengesAttempted
      : undefined;
    const totalChallengesFailed = isSummaryValid && typeof summary.totalChallengesFailed === 'number'
      ? summary.totalChallengesFailed
      : undefined;
    const totalPoints = isSummaryValid && typeof summary.totalPoints === 'number'
      ? summary.totalPoints
      : undefined;
    const estimatedLearningMinutes = isSummaryValid && typeof summary.estimatedLearningMinutes === 'number'
      ? summary.estimatedLearningMinutes
      : undefined;

    return {
      achievements,
      activityLogs,
      streakDays,
      analytics: {
        subjectAccuracy: { fractions: 0, geometry: 0, arithmetic: 0, physics: 0 },
        weeklyMinutes,
        totalChallengesAttempted,
        totalChallengesCompleted,
        totalChallengesFailed,
        totalPoints,
        estimatedLearningMinutes,
        isEstimatedTime: true,
        metricsUnavailable: !isSummaryValid,
      },
    };
  } catch (networkErr) {
    // Network or client connection failure: mark metrics unavailable, never substitute local logs
    return {
      achievements: [],
      activityLogs: [],
      streakDays: getPast7DaysStreak(),
      analytics: {
        subjectAccuracy: { fractions: 0, geometry: 0, arithmetic: 0, physics: 0 },
        weeklyMinutes: [0, 0, 0, 0, 0, 0, 0],
        totalChallengesAttempted: undefined,
        totalChallengesCompleted: undefined,
        totalChallengesFailed: undefined,
        totalPoints: undefined,
        estimatedLearningMinutes: undefined,
        isEstimatedTime: true,
        metricsUnavailable: true,
      },
    };
  }
};

export const getPast7DaysStreak = (): DayStreakStatus[] => {
  const days: DayStreakStatus[] = [];
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const now = new Date();

  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const dayName = dayNames[d.getDay()];
    const dateStr = d.toISOString().split('T')[0];
    const hasActivity = isDevFallback ? i <= 4 : false;
    days.push({
      dayName,
      dateStr,
      hasActivity,
      challengesCount: hasActivity ? Math.floor(2 + (i % 3)) : 0,
      isToday: i === 0,
    });
  }

  return days;
};

export const getStudentAnalytics = (): StudentAnalytics => {
  if (!isDevFallback) {
    return {
      subjectAccuracy: { fractions: 0, geometry: 0, arithmetic: 0, physics: 0 },
      weeklyMinutes: [0, 0, 0, 0, 0, 0, 0],
      totalChallengesCompleted: 0,
      totalPoints: 0,
    };
  }
  return {
    subjectAccuracy: {
      fractions: 92,
      geometry: 88,
      arithmetic: 95,
      physics: 84,
    },
    weeklyMinutes: [25, 30, 45, 20, 50, 60, 35],
    totalChallengesCompleted: 38,
    totalPoints: 1240,
  };
};
