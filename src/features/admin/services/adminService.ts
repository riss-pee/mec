import { supabase, isSupabaseConfigured } from '../../../lib/supabase';
import { MODULES_REGISTRY } from '../../../data/modulesRegistry';
import {
  PlatformOverviewStats,
  AdminUserItem,
  AdminModuleConfig,
  AdminClassroomItem,
  AdminLiveSession,
  AdminCoursePathway,
  AdminPrivacyRequest,
  AdminAuditLog,
  PlatformSettings,
  UserAccountStatus,
  PrivacyRequestStatus,
  XpLedgerHealth,
} from '../types';
import { UserRole } from '../../auth/types';

// Storage Keys strictly for development offline fallback
const ADMIN_USERS_KEY = 'zirna_admin_users_v1';
const ADMIN_MODULES_KEY = 'zirna_admin_modules_v1';
const ADMIN_CLASSROOMS_KEY = 'zirna_admin_classrooms_v1';
const ADMIN_SESSIONS_KEY = 'zirna_admin_sessions_v1';
const ADMIN_PATHWAYS_KEY = 'zirna_admin_pathways_v1';
const ADMIN_PRIVACY_KEY = 'zirna_admin_privacy_requests_v1';
const ADMIN_AUDIT_KEY = 'zirna_admin_audit_logs_v1';
const ADMIN_SETTINGS_KEY = 'zirna_admin_settings_v1';

// Strict 3-state behavior:
// 1. Dev fallback: allowed strictly when DEV and Supabase is not configured.
// 2. Production with Supabase: strictly authoritative database responses.
// 3. Production without Supabase / errors: explicit failure, zero demo substitution.
export const isDevFallback = Boolean(import.meta.env.DEV && !isSupabaseConfigured);

// Initial Data Fixtures strictly gated out of production bundles
const INITIAL_USERS: AdminUserItem[] = import.meta.env.DEV ? [
  {
    id: 'admin-demo-01',
    displayName: 'Dr. C. Vanlalruata (MEC Director)',
    email: 'admin@zirnastem.org',
    role: 'admin',
    status: 'active',
    schoolName: 'Directorate of School Education, Govt. of Mizoram',
    grade: 'System Admin',
    points: 9990,
    streakDays: 45,
    createdAt: '2026-08-01T09:00:00Z',
    lastActiveAt: 'Just now',
  },
  {
    id: 'teacher-demo-01',
    displayName: 'Miss Lalrintluangi',
    email: 'teacher@zirnastem.org',
    role: 'teacher',
    status: 'active',
    schoolName: 'Govt. Mizo High School, Aizawl',
    grade: 'Math Lead (Grades 6-8)',
    points: 3450,
    streakDays: 14,
    createdAt: '2026-09-01T08:00:00Z',
    lastActiveAt: '12 mins ago',
  },
  {
    id: 'student-demo-01',
    displayName: 'Alex Zomawia',
    email: 'alex@zirnastem.org',
    role: 'student',
    status: 'active',
    schoolName: 'Govt. Mizo High School, Aizawl',
    grade: 'Class 6B',
    points: 1240,
    streakDays: 5,
    createdAt: '2026-10-10T10:30:00Z',
    lastActiveAt: '5 mins ago',
  },
] : [];

const INITIAL_MODULES: AdminModuleConfig[] = MODULES_REGISTRY.map((m, idx) => ({
  id: m.id,
  number: m.number,
  title: m.title,
  subtitle: m.subtitle,
  category: m.categoryLabel,
  grade: m.grade,
  isActive: true,
  isFeatured: idx < 3,
  totalRuns: 1400 - idx * 160,
  completionRate: 88 + (idx % 8),
  description: m.description,
}));

const INITIAL_CLASSROOMS: AdminClassroomItem[] = import.meta.env.DEV ? [
  {
    id: 'cls-6b-gmhs',
    name: 'Class 6B Mathematics',
    grade: 'Grade 6',
    schoolName: 'Govt. Mizo High School, Aizawl',
    teacherName: 'Miss Lalrintluangi',
    teacherEmail: 'teacher@zirnastem.org',
    studentCount: 32,
    activeSessionCode: 'ZIRNA-4821',
    status: 'active',
    createdAt: '2026-09-02T08:00:00Z',
  },
] : [];

const INITIAL_SESSIONS: AdminLiveSession[] = import.meta.env.DEV ? [
  {
    id: 'sess-live-01',
    code: 'ZIRNA-4821',
    title: 'Fraction Challenge — Class 6B',
    moduleId: 'fraction-zirna',
    moduleTitle: 'Fraction Zirna Playground',
    hostName: 'Miss Lalrintluangi',
    hostEmail: 'teacher@zirnastem.org',
    classroomName: 'Class 6B Mathematics',
    participantsCount: 1,
    status: 'active',
    startedAt: '18 mins ago',
    durationMinutes: 45,
  },
] : [];

const INITIAL_PATHWAYS: AdminCoursePathway[] = [
  {
    id: 'school-math',
    title: 'School Mathematics Pathway',
    tagline: 'Visual fractions, spatial grids, and coordinate symmetry reflection',
    moduleIds: ['fraction-zirna', 'fraction-grid', 'symmetry-match'],
    displayOrder: 1,
    isFeatured: true,
    color: '#FFD166',
  },
  {
    id: 'physics-optics',
    title: 'Physics & Optics Pathway',
    tagline: 'Refraction ray tracing, curved mirrors, and Cartesian defense vectors',
    moduleIds: ['optics-lab', 'coordinate-defense'],
    displayOrder: 2,
    isFeatured: true,
    color: '#38BDF8',
  },
  {
    id: 'mental-arithmetic',
    title: 'Mental Arithmetic & Number Sense',
    tagline: 'Tactile Soroban beads, integer number lines, and Olympiad speed counting',
    moduleIds: ['abacus-math', 'number-line-cruiser'],
    displayOrder: 3,
    isFeatured: true,
    color: '#06D6A0',
  },
];

const INITIAL_SETTINGS: PlatformSettings = {
  maintenanceMode: false,
  publicRegistrationOpen: true,
  guestAccessEnabled: true,
  defaultSessionTimeoutMinutes: 60,
  strictChildPrivacy: true,
  systemNoticeText: 'Mizoram Statewide STEM Challenge Week begins November 20! All classes are invited.',
  systemNoticeActive: true,
  organizationName: 'Mizoram Education Centre (MEC)',
  supportEmail: 'directorate@zirnastem.org',
  version: 'v1.4.0-admin',
};

// Helper for dev storage
const getDevStored = <T>(key: string, fallback: T): T => {
  if (!isDevFallback) return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

const setDevStored = <T>(key: string, data: T): void => {
  if (!isDevFallback) return;
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore storage quota
  }
};

// 1. PLATFORM OVERVIEW STATS
export const getPlatformOverviewStats = async (): Promise<PlatformOverviewStats> => {
  if (isSupabaseConfigured && supabase) {
    const [
      { count: totalStudents, error: err1 },
      { count: totalTeachers, error: err2 },
      { count: totalAdmins, error: err3 },
      { count: registeredClassrooms, error: err4 },
      { count: activeClassroomSessions, error: err5 },
      { count: totalCompletedChallenges, error: err6 },
    ] = await Promise.all([
      supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'student'),
      supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'teacher'),
      supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'admin'),
      supabase.from('classrooms').select('id', { count: 'exact', head: true }),
      supabase.from('classroom_sessions').select('id', { count: 'exact', head: true }).in('status', ['active', 'lobby']),
      supabase.from('learning_activity').select('id', { count: 'exact', head: true }),
    ]);

    if (err1 || err2 || err3 || err4 || err5 || err6) {
      throw new Error('Database error: Unable to retrieve platform overview statistics.');
    }

    const modules = await getModules();
    const topModules = modules.slice(0, 4).map((m) => ({
      id: m.id,
      title: m.title,
      count: m.totalRuns,
      category: m.category,
    }));

    // Compute real 7-day activity & accuracy telemetry from learning_activity table
    const nowMs = Date.now();
    const oneDayAgoMs = nowMs - 24 * 60 * 60 * 1000;
    const sevenDaysAgo = new Date(nowMs - 6 * 24 * 60 * 60 * 1000);
    sevenDaysAgo.setUTCHours(0, 0, 0, 0);
    const { data: recentRows, error: activityErr } = await supabase
      .from('learning_activity')
      .select('user_id, module_id, score, max_score, created_at')
      .gte('created_at', sevenDaysAgo.toISOString());

    if (activityErr) {
      throw new Error(`Database error: Unable to retrieve weekly activity (${activityErr.message}).`);
    }

    const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const buckets: Array<{ dateKey: string; day: string; challenges: number; users: Set<string> }> = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(sevenDaysAgo.getTime() + i * 24 * 60 * 60 * 1000);
      buckets.push({
        dateKey: d.toISOString().slice(0, 10),
        day: dayLabels[d.getUTCDay()],
        challenges: 0,
        users: new Set<string>(),
      });
    }

    const dauUsers = new Set<string>();
    const wauUsers = new Set<string>();
    let totalScoreSum = 0;
    let totalMaxSum = 0;
    const modStats = new Map<string, { scoreSum: number; maxSum: number; attempts: number }>();

    (recentRows || []).forEach((row: {
      user_id: string | null;
      module_id: string | null;
      score: number | null;
      max_score: number | null;
      created_at: string;
    }) => {
      const key = row.created_at?.slice(0, 10);
      const bucket = buckets.find((b) => b.dateKey === key);
      const createdMs = Date.parse(row.created_at);
      if (bucket) {
        bucket.challenges += 1;
        if (row.user_id) bucket.users.add(row.user_id);
      }
      if (row.user_id) {
        wauUsers.add(row.user_id);
        if (!Number.isNaN(createdMs) && createdMs >= oneDayAgoMs) {
          dauUsers.add(row.user_id);
        }
      }
      const maxVal = typeof row.max_score === 'number' && row.max_score > 0 ? row.max_score : 100;
      const scoreVal = typeof row.score === 'number' ? Math.max(0, Math.min(maxVal, row.score)) : 0;
      totalScoreSum += scoreVal;
      totalMaxSum += maxVal;

      if (row.module_id) {
        const entry = modStats.get(row.module_id) || { scoreSum: 0, maxSum: 0, attempts: 0 };
        entry.scoreSum += scoreVal;
        entry.maxSum += maxVal;
        entry.attempts += 1;
        modStats.set(row.module_id, entry);
      }
    });

    const moduleAccuracy = modules.map((m) => {
      const entry = modStats.get(m.id);
      return {
        moduleId: m.id,
        title: m.title,
        attempts: entry?.attempts || 0,
        accuracyPct: entry && entry.maxSum > 0 ? Math.round((entry.scoreSum / entry.maxSum) * 100) : null,
      };
    });

    return {
      totalStudents: totalStudents || 0,
      totalTeachers: totalTeachers || 0,
      totalAdmins: totalAdmins || 0,
      registeredClassrooms: registeredClassrooms || 0,
      activeClassroomSessions: activeClassroomSessions || 0,
      totalCompletedChallenges: totalCompletedChallenges || 0,
      dailyActiveUsers: dauUsers.size,
      weeklyActiveUsers: wauUsers.size,
      avgAccuracyPct: totalMaxSum > 0 ? Math.round((totalScoreSum / totalMaxSum) * 1000) / 10 : null,
      topModules,
      weeklyActivity: buckets.map((b) => ({
        day: b.day,
        challenges: b.challenges,
        activeUsers: b.users.size,
      })),
      moduleAccuracy,
    };
  }

  if (isDevFallback) {
    const users = await getUsers();
    const classrooms = await getClassrooms();
    const sessions = await getLiveSessions();
    const modules = await getModules();
    const studentsCount = users.filter((u) => u.role === 'student').length;

    return {
      totalStudents: studentsCount,
      totalTeachers: users.filter((u) => u.role === 'teacher').length,
      totalAdmins: users.filter((u) => u.role === 'admin').length,
      registeredClassrooms: classrooms.length,
      activeClassroomSessions: sessions.filter((s) => s.status === 'active' || s.status === 'lobby').length,
      totalCompletedChallenges: 1845,
      dailyActiveUsers: studentsCount,
      weeklyActiveUsers: studentsCount,
      avgAccuracyPct: 91.8,
      topModules: modules.slice(0, 4).map((m) => ({ id: m.id, title: m.title, count: m.totalRuns, category: m.category })),
      weeklyActivity: [],
      moduleAccuracy: modules.slice(0, 4).map((m) => ({
        moduleId: m.id,
        title: m.title,
        accuracyPct: m.completionRate,
        attempts: m.totalRuns,
      })),
    };
  }

  throw new Error('Service unavailable: Platform statistics cannot be loaded.');
};

// 2. USER DIRECTORY & MANAGEMENT
export const getUsers = async (filter?: {
  role?: string;
  status?: string;
  search?: string;
}): Promise<AdminUserItem[]> => {
  if (isSupabaseConfigured && supabase) {
    let query = supabase
      .from('profiles')
      .select('id, display_name, email, username, role, status, school_name, grade, points, streak_days, created_at, updated_at');

    if (filter?.role && filter.role !== 'all') {
      query = query.eq('role', filter.role);
    }
    if (filter?.status && filter.status !== 'all') {
      query = query.eq('status', filter.status);
    }
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      query = query.or(`display_name.ilike.%${q}%,email.ilike.%${q}%,username.ilike.%${q}%,school_name.ilike.%${q}%`);
    }

    const { data, error } = await query.order('created_at', { ascending: false });
    if (error) {
      throw new Error(`Failed to load users: ${error.message}`);
    }

    return (data || []).map((p) => ({
      id: p.id,
      displayName: p.display_name || p.username || 'User',
      email: p.email || (p.username ? `${p.username}@student.zirnastem.org` : 'student@zirnastem.org'),
      role: p.role || 'student',
      status: (p.status as UserAccountStatus) || 'active',
      schoolName: p.school_name || 'Govt. Mizo School',
      grade: p.grade || '',
      points: p.points || 0,
      streakDays: p.streak_days || 0,
      createdAt: p.created_at || new Date().toISOString(),
      lastActiveAt: 'Recently active',
    }));
  }

  if (isDevFallback) {
    let list = getDevStored<AdminUserItem[]>(ADMIN_USERS_KEY, INITIAL_USERS);
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      list = list.filter((u) => u.displayName.toLowerCase().includes(q) || u.email.toLowerCase().includes(q));
    }
    if (filter?.role && filter.role !== 'all') {
      list = list.filter((u) => u.role === filter.role);
    }
    if (filter?.status && filter.status !== 'all') {
      list = list.filter((u) => u.status === filter.status);
    }
    return list;
  }

  throw new Error('Service unavailable: User directory cannot be loaded.');
};

// 3. ATOMIC USER STATUS UPDATE VIA SERVER-CONTROLLED RPC
export const updateUserStatus = async (
  userId: string,
  status: UserAccountStatus,
  reason: string
): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('admin_update_user_status', {
      p_user_id: userId,
      p_new_status: status,
      p_reason: reason || 'Status modified by administrator',
    });

    if (error || !success) {
      throw new Error(`Failed to update user status: ${error?.message || 'Unauthorized action'}`);
    }
    return;
  }

  if (isDevFallback) {
    const users = getDevStored<AdminUserItem[]>(ADMIN_USERS_KEY, INITIAL_USERS);
    const idx = users.findIndex((u) => u.id === userId);
    if (idx !== -1) {
      users[idx].status = status;
      setDevStored(ADMIN_USERS_KEY, users);
    }
    return;
  }

  throw new Error('Service unavailable: Unable to update user status.');
};

// 4. ATOMIC USER ROLE ELEVATION VIA SERVER-CONTROLLED RPC
export const updateUserRole = async (
  userId: string,
  newRole: UserRole,
  reason: string
): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('admin_update_user_role', {
      p_user_id: userId,
      p_new_role: newRole,
      p_reason: reason || 'Role elevated by administrator',
    });

    if (error || !success) {
      throw new Error(`Failed to update user role: ${error?.message || 'Unauthorized action'}`);
    }
    return;
  }

  if (isDevFallback) {
    const users = getDevStored<AdminUserItem[]>(ADMIN_USERS_KEY, INITIAL_USERS);
    const idx = users.findIndex((u) => u.id === userId);
    if (idx !== -1) {
      users[idx].role = newRole;
      setDevStored(ADMIN_USERS_KEY, users);
    }
    return;
  }

  throw new Error('Service unavailable: Unable to update user role.');
};

export const deleteUserAccount = async (userId: string): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    // Delete both auth.users and application records atomically via Edge Function + DB RPC
    const { data: fnData, error: fnError } = await supabase.functions.invoke('admin-delete-user', {
      body: {
        userId,
        reason: 'Account and associated learning records deleted per administrator action.',
      },
    });

    if (fnError) {
      throw new Error(`Failed to delete user account: ${fnError.message}`);
    }
    if (!fnData?.success) {
      throw new Error(fnData?.error || 'Failed to delete user account.');
    }
    return;
  }

  if (isDevFallback) {
    const users = getDevStored<AdminUserItem[]>(ADMIN_USERS_KEY, INITIAL_USERS);
    const filtered = users.filter((u) => u.id !== userId);
    setDevStored(ADMIN_USERS_KEY, filtered);
    return;
  }

  throw new Error('Service unavailable: Unable to delete account.');
};

// 4b. ATOMIC STUDENT XP ADJUSTMENT VIA SERVER-CONTROLLED RPC (Zero-floor + ledger parity)
export const adjustStudentXp = async (
  studentId: string,
  delta: number,
  reason: string
): Promise<void> => {
  const cleanReason = reason.trim();
  if (!Number.isInteger(delta) || delta === 0 || delta < -500 || delta > 200) {
    throw new Error('XP adjustment must be a non-zero integer between -500 and +200.');
  }
  if (!cleanReason) {
    throw new Error('An administrative reason is required for XP adjustments.');
  }

  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('admin_adjust_student_xp', {
      p_student_id: studentId,
      p_delta: delta,
      p_reason: cleanReason,
    });

    if (error || !success) {
      throw new Error(`Failed to adjust student XP: ${error?.message || 'Unauthorized action'}`);
    }
    return;
  }

  if (isDevFallback) {
    const users = getDevStored<AdminUserItem[]>(ADMIN_USERS_KEY, INITIAL_USERS);
    const idx = users.findIndex((u) => u.id === studentId);
    if (idx === -1) {
      throw new Error('Student profile not found.');
    }
    if (users[idx].role !== 'student') {
      throw new Error(`Only student accounts can receive XP adjustments (target role: ${users[idx].role}).`);
    }
    users[idx].points = Math.max(0, (users[idx].points || 0) + delta);
    setDevStored(ADMIN_USERS_KEY, users);
    return;
  }

  throw new Error('Service unavailable: Unable to adjust student XP.');
};

// 5. MODULE CONFIGURATIONS
export const getModules = async (): Promise<AdminModuleConfig[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('module_configs')
      .select('id, number, title, subtitle, category, grade, is_active, is_featured, total_runs, completion_rate, description');
    if (error) {
      throw new Error(`Failed to load module configs: ${error.message}`);
    }

    return (data || []).map((m) => ({
      id: m.id,
      number: m.number,
      title: m.title,
      subtitle: m.subtitle,
      category: m.category,
      grade: m.grade,
      isActive: m.is_active,
      isFeatured: m.is_featured,
      totalRuns: m.total_runs,
      completionRate: m.completion_rate,
      description: m.description,
    }));
  }

  if (isDevFallback) {
    return getDevStored<AdminModuleConfig[]>(ADMIN_MODULES_KEY, INITIAL_MODULES);
  }

  throw new Error('Service unavailable: Module configurations cannot be loaded.');
};

export const updateModuleConfig = async (
  moduleId: string,
  updates: Partial<AdminModuleConfig>
): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('admin_update_module_config', {
      p_module_id: moduleId,
      p_updates: updates,
    });

    if (error || !success) {
      throw new Error(`Failed to update module config: ${error?.message || 'Unauthorized action'}`);
    }
    return;
  }

  if (isDevFallback) {
    const modules = getDevStored<AdminModuleConfig[]>(ADMIN_MODULES_KEY, INITIAL_MODULES);
    const idx = modules.findIndex((m) => m.id === moduleId);
    if (idx !== -1) {
      modules[idx] = { ...modules[idx], ...updates };
      setDevStored(ADMIN_MODULES_KEY, modules);
    }
    return;
  }

  throw new Error('Service unavailable: Unable to update module configuration.');
};

// 6. CLASSROOM MANAGEMENT
export const getClassrooms = async (): Promise<AdminClassroomItem[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('classrooms')
      .select(`
        id,
        name,
        grade,
        school_name,
        status,
        created_at,
        teacher:teacher_id (
          display_name,
          email
        )
      `);

    if (error) {
      throw new Error(`Failed to load classrooms: ${error.message}`);
    }

    const rows = data || [];
    const classroomIds = rows.map((c: { id: string }) => c.id);
    const studentCounts = new Map<string, number>();

    if (classroomIds.length > 0) {
      const { data: enrolledRows, error: countErr } = await supabase
        .from('profiles')
        .select('classroom_id')
        .eq('role', 'student')
        .in('classroom_id', classroomIds);

      if (!countErr && enrolledRows) {
        for (const row of enrolledRows) {
          if (row.classroom_id) {
            studentCounts.set(row.classroom_id, (studentCounts.get(row.classroom_id) || 0) + 1);
          }
        }
      }
    }

    return rows.map((c: any) => ({
      id: c.id,
      name: c.name,
      grade: c.grade,
      schoolName: c.school_name || 'Govt. Mizo School',
      teacherName: c.teacher?.display_name || 'Teacher',
      teacherEmail: c.teacher?.email || '',
      studentCount: studentCounts.get(c.id) || 0,
      status: c.status || 'active',
      createdAt: c.created_at,
    }));
  }

  if (isDevFallback) {
    return getDevStored<AdminClassroomItem[]>(ADMIN_CLASSROOMS_KEY, INITIAL_CLASSROOMS);
  }

  throw new Error('Service unavailable: Cannot retrieve classrooms.');
};

export const updateClassroomStatus = async (
  classroomId: string,
  status: 'active' | 'archived' | 'flagged'
): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('admin_update_classroom_status', {
      p_classroom_id: classroomId,
      p_status: status,
      p_reason: `Classroom status updated to ${status}`,
    });

    if (error || !success) {
      throw new Error(`Failed to update classroom status: ${error?.message || 'Unauthorized action'}`);
    }
    return;
  }

  if (isDevFallback) {
    const classrooms = getDevStored<AdminClassroomItem[]>(ADMIN_CLASSROOMS_KEY, INITIAL_CLASSROOMS);
    const idx = classrooms.findIndex((c) => c.id === classroomId);
    if (idx !== -1) {
      classrooms[idx].status = status;
      setDevStored(ADMIN_CLASSROOMS_KEY, classrooms);
    }
    return;
  }

  throw new Error('Service unavailable: Cannot update classroom status.');
};

// 7. LIVE SESSIONS & EMERGENCY TERMINATION VIA ATOMIC RPC
export const getLiveSessions = async (): Promise<AdminLiveSession[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('classroom_sessions')
      .select(`
        id,
        code,
        title,
        module_id,
        module_name,
        status,
        duration_minutes,
        created_at,
        classroom:classroom_id (
          name
        ),
        host:host_id (
          display_name,
          email
        )
      `)
      .in('status', ['active', 'lobby']);

    if (error) {
      throw new Error(`Failed to load live sessions: ${error.message}`);
    }

    const sessionRows = data || [];
    const sessionIds = sessionRows.map((s: { id: string }) => s.id);
    const participantCounts = new Map<string, number>();

    if (sessionIds.length > 0) {
      const { data: partRows, error: partErr } = await supabase
        .from('session_participants')
        .select('session_id')
        .in('session_id', sessionIds);

      if (!partErr && partRows) {
        for (const p of partRows) {
          if (p.session_id) {
            participantCounts.set(p.session_id, (participantCounts.get(p.session_id) || 0) + 1);
          }
        }
      }
    }

    return sessionRows.map((s: any) => ({
      id: s.id,
      code: s.code,
      title: s.title,
      moduleId: s.module_id,
      moduleTitle: s.module_name,
      hostName: s.host?.display_name || 'Host',
      hostEmail: s.host?.email || 'host@zirnastem.org',
      classroomName: s.classroom?.name || s.title,
      participantsCount: participantCounts.get(s.id) || 0,
      status: s.status,
      startedAt: s.created_at,
      durationMinutes: s.duration_minutes,
    }));
  }

  if (isDevFallback) {
    return getDevStored<AdminLiveSession[]>(ADMIN_SESSIONS_KEY, INITIAL_SESSIONS);
  }

  throw new Error('Service unavailable: Cannot retrieve live sessions.');
};

export const terminateLiveSession = async (
  sessionId: string,
  reason: string
): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('admin_terminate_session', {
      p_session_id: sessionId,
      p_reason: reason || 'Administrator emergency termination order.',
    });

    if (error || !success) {
      throw new Error(`Failed to terminate session: ${error?.message || 'Unauthorized action'}`);
    }
    return;
  }

  if (isDevFallback) {
    const sessions = getDevStored<AdminLiveSession[]>(ADMIN_SESSIONS_KEY, INITIAL_SESSIONS);
    const idx = sessions.findIndex((s) => s.id === sessionId);
    if (idx !== -1) {
      sessions[idx].status = 'terminated';
      setDevStored(ADMIN_SESSIONS_KEY, sessions);
    }
    return;
  }

  throw new Error('Service unavailable: Cannot terminate session.');
};

export const getPathways = async (): Promise<AdminCoursePathway[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('courses')
      .select('id, title, tagline, color, created_at')
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Failed to load learning pathways: ${error.message}`);
    }

    return (data || []).map((c: any, idx: number) => ({
      id: c.id,
      title: c.title,
      tagline: c.tagline || '',
      moduleIds: [],
      displayOrder: idx + 1,
      isFeatured: true,
      color: c.color || '#FFD166',
    }));
  }

  if (isDevFallback) {
    return getDevStored<AdminCoursePathway[]>(ADMIN_PATHWAYS_KEY, INITIAL_PATHWAYS);
  }

  throw new Error('Service unavailable: Learning pathways cannot be loaded.');
};

export const updatePathway = async (
  pathwayId: string,
  updates: Partial<AdminCoursePathway>
): Promise<void> => {
  if (isDevFallback) {
    const pathways = getDevStored<AdminCoursePathway[]>(ADMIN_PATHWAYS_KEY, INITIAL_PATHWAYS);
    const idx = pathways.findIndex((p) => p.id === pathwayId);
    if (idx !== -1) {
      pathways[idx] = { ...pathways[idx], ...updates };
      setDevStored(ADMIN_PATHWAYS_KEY, pathways);
    }
    return;
  }
  throw new Error('Pathway configuration modification is restricted.');
};

// 8. PRIVACY REQUESTS
export const getPrivacyRequests = async (): Promise<AdminPrivacyRequest[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('privacy_requests')
      .select('id, type, user_email, requester_name, student_identifier, status, created_at, legal_deadline, details, admin_notes')
      .order('created_at', { ascending: false });

    if (error) {
      throw new Error(`Failed to load privacy requests: ${error.message}`);
    }

    return (data || []).map((r) => ({
      id: r.id,
      type: r.type,
      userEmail: r.user_email,
      requesterName: r.requester_name,
      studentIdentifier: r.student_identifier,
      status: r.status,
      submittedAt: r.created_at,
      legalDeadline: r.legal_deadline,
      details: r.details,
      adminNotes: r.admin_notes,
    }));
  }

  if (isDevFallback) {
    return getDevStored<AdminPrivacyRequest[]>(ADMIN_PRIVACY_KEY, []);
  }

  throw new Error('Service unavailable: Cannot load privacy requests.');
};

export const updatePrivacyRequestStatus = async (
  requestId: string,
  status: PrivacyRequestStatus,
  adminNotes?: string
): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('admin_update_privacy_request', {
      p_request_id: requestId,
      p_status: status,
      p_admin_notes: adminNotes || null,
    });

    if (error || !success) {
      throw new Error(`Failed to update privacy request: ${error?.message || 'Unauthorized action'}`);
    }
    return;
  }

  if (isDevFallback) {
    return;
  }

  throw new Error('Service unavailable: Cannot update privacy request.');
};

// 9. IMMUTABLE AUDIT LOGS (Reads from Supabase; zero client direct inserts)
export const getAuditLogs = async (): Promise<AdminAuditLog[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('admin_audit_logs')
      .select('id, created_at, admin_email, admin_name, action, target_resource, details, ip_address, status')
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      throw new Error(`Failed to retrieve audit logs: ${error.message}`);
    }

    return (data || []).map((l) => ({
      id: l.id,
      timestamp: l.created_at,
      adminEmail: l.admin_email,
      adminName: l.admin_name,
      action: l.action,
      targetResource: l.target_resource,
      details: l.details,
      ipAddress: l.ip_address || 'Unavailable',
      status: l.status,
    }));
  }

  if (isDevFallback) {
    return getDevStored<AdminAuditLog[]>(ADMIN_AUDIT_KEY, []);
  }

  throw new Error('Service unavailable: Cannot retrieve audit logs.');
};

// 10. PLATFORM SETTINGS
export const getPlatformSettings = async (): Promise<PlatformSettings> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('platform_settings')
      .select('id, maintenance_mode, public_registration_open, guest_access_enabled, strict_child_privacy, default_session_timeout_minutes, system_notice_text, system_notice_active, organization_name, support_email, version')
      .eq('id', 'global_config')
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to retrieve platform settings: ${error.message}`);
    }

    if (data) {
      return {
        maintenanceMode: data.maintenance_mode,
        publicRegistrationOpen: data.public_registration_open,
        guestAccessEnabled: data.guest_access_enabled,
        defaultSessionTimeoutMinutes: data.default_session_timeout_minutes,
        strictChildPrivacy: data.strict_child_privacy,
        systemNoticeText: data.system_notice_text,
        systemNoticeActive: data.system_notice_active,
        organizationName: data.organization_name,
        supportEmail: data.support_email,
        version: data.version,
      };
    }
  }

  if (isDevFallback) {
    return getDevStored<PlatformSettings>(ADMIN_SETTINGS_KEY, INITIAL_SETTINGS);
  }

  throw new Error('Service unavailable: Platform settings cannot be loaded.');
};

export const updatePlatformSettings = async (
  settings: Partial<PlatformSettings>
): Promise<PlatformSettings> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('admin_update_platform_settings', {
      p_settings: settings,
    });

    if (error || !success) {
      throw new Error(`Failed to update platform settings: ${error?.message || 'Unauthorized action'}`);
    }

    return await getPlatformSettings();
  }

  if (isDevFallback) {
    const current = getDevStored<PlatformSettings>(ADMIN_SETTINGS_KEY, INITIAL_SETTINGS);
    const updated = { ...current, ...settings };
    setDevStored(ADMIN_SETTINGS_KEY, updated);
    return updated;
  }

  throw new Error('Service unavailable: Cannot update platform settings.');
};

// 11. XP LEDGER HEALTH & ADMIN RECONCILIATION
export const getXpLedgerHealth = async (): Promise<XpLedgerHealth> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('admin_get_xp_ledger_health');
    if (error || !data?.success) {
      throw new Error(`Failed to verify XP ledger parity: ${error?.message || 'Unauthorized action'}`);
    }
    return {
      checkedAt: data.checkedAt || new Date().toISOString(),
      totalStudents: Number(data.totalStudents ?? 0),
      totalProfilePoints: Number(data.totalProfilePoints ?? 0),
      totalLedgerPoints: Number(data.totalLedgerPoints ?? 0),
      mismatchedCount: Number(data.mismatchedCount ?? 0),
      inSync: Boolean(data.inSync),
      mismatches: Array.isArray(data.mismatches) ? data.mismatches : [],
    };
  }

  if (isDevFallback) {
    const students = (await getUsers({ role: 'student' }));
    const totalPts = students.reduce((acc, s) => acc + (s.points || 0), 0);
    return {
      checkedAt: new Date().toISOString(),
      totalStudents: students.length,
      totalProfilePoints: totalPts,
      totalLedgerPoints: totalPts,
      mismatchedCount: 0,
      inSync: true,
      mismatches: [],
    };
  }

  throw new Error('Service unavailable: Cannot inspect XP ledger health.');
};

export const runAdminXpReconciliation = async (): Promise<{
  reconciliation: Record<string, unknown>;
  health: XpLedgerHealth;
}> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('admin_run_xp_reconciliation');
    if (error || !data?.success) {
      throw new Error(`Failed to run XP reconciliation: ${error?.message || 'Unauthorized action'}`);
    }
    return {
      reconciliation: data.reconciliation || {},
      health: data.health,
    };
  }

  if (isDevFallback) {
    const health = await getXpLedgerHealth();
    return {
      reconciliation: { adjustmentsWritten: 0, unsyncedCount: 0, tag: 'dev_fallback' },
      health,
    };
  }

  throw new Error('Service unavailable: Cannot run XP reconciliation.');
};
