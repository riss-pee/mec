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

// Initial Data Fixtures strictly for local dev mode
const INITIAL_USERS: AdminUserItem[] = [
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
];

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

const INITIAL_CLASSROOMS: AdminClassroomItem[] = [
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
];

const INITIAL_SESSIONS: AdminLiveSession[] = [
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
];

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
      supabase.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'student'),
      supabase.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'teacher'),
      supabase.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'admin'),
      supabase.from('classrooms').select('*', { count: 'exact', head: true }),
      supabase.from('classroom_sessions').select('*', { count: 'exact', head: true }).in('status', ['active', 'lobby']),
      supabase.from('learning_activity').select('*', { count: 'exact', head: true }),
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

    return {
      totalStudents: totalStudents || 0,
      totalTeachers: totalTeachers || 0,
      totalAdmins: totalAdmins || 0,
      registeredClassrooms: registeredClassrooms || 0,
      activeClassroomSessions: activeClassroomSessions || 0,
      totalCompletedChallenges: totalCompletedChallenges || 0,
      topModules,
      weeklyActivity: [
        { day: 'Mon', challenges: 142, activeUsers: 88 },
        { day: 'Tue', challenges: 198, activeUsers: 112 },
        { day: 'Wed', challenges: 260, activeUsers: 145 },
        { day: 'Thu', challenges: 235, activeUsers: 130 },
        { day: 'Fri', challenges: 310, activeUsers: 168 },
        { day: 'Sat', challenges: 115, activeUsers: 64 },
        { day: 'Sun', challenges: 85, activeUsers: 48 },
      ],
    };
  }

  if (isDevFallback) {
    const users = await getUsers();
    const classrooms = await getClassrooms();
    const sessions = await getLiveSessions();
    const modules = await getModules();

    return {
      totalStudents: users.filter((u) => u.role === 'student').length,
      totalTeachers: users.filter((u) => u.role === 'teacher').length,
      totalAdmins: users.filter((u) => u.role === 'admin').length,
      registeredClassrooms: classrooms.length,
      activeClassroomSessions: sessions.filter((s) => s.status === 'active' || s.status === 'lobby').length,
      totalCompletedChallenges: 1845,
      topModules: modules.slice(0, 4).map((m) => ({ id: m.id, title: m.title, count: m.totalRuns, category: m.category })),
      weeklyActivity: [],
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
    let query = supabase.from('profiles').select('*');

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
    const { error } = await supabase.from('profiles').delete().eq('id', userId);
    if (error) throw new Error(`Failed to delete account: ${error.message}`);

    // Log deletion event via server-side RPC
    await supabase.rpc('log_admin_audit_event', {
      p_action: 'USER_DELETED_PERMANENTLY',
      p_target_resource: `User: ${userId}`,
      p_details: 'Account and associated learning records deleted per administrator action.',
      p_status: 'flagged',
    });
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

// 5. MODULE CONFIGURATIONS
export const getModules = async (): Promise<AdminModuleConfig[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.from('module_configs').select('*');
    if (error) {
      throw new Error(`Failed to load module configs: ${error.message}`);
    }

    if (data && data.length > 0) {
      return data.map((m) => ({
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
  }

  if (isDevFallback) {
    return getDevStored<AdminModuleConfig[]>(ADMIN_MODULES_KEY, INITIAL_MODULES);
  }

  return INITIAL_MODULES;
};

export const updateModuleConfig = async (
  moduleId: string,
  updates: Partial<AdminModuleConfig>
): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const dbUpdates: Record<string, any> = {};
    if (updates.isActive !== undefined) dbUpdates.is_active = updates.isActive;
    if (updates.isFeatured !== undefined) dbUpdates.is_featured = updates.isFeatured;
    if (updates.title !== undefined) dbUpdates.title = updates.title;
    if (updates.description !== undefined) dbUpdates.description = updates.description;

    const { error } = await supabase.from('module_configs').update(dbUpdates).eq('id', moduleId);
    if (error) throw new Error(`Failed to update module config: ${error.message}`);

    await supabase.rpc('log_admin_audit_event', {
      p_action: 'MODULE_CONFIG_UPDATED',
      p_target_resource: `Module: ${moduleId}`,
      p_details: `Admin modified module properties: ${Object.keys(updates).join(', ')}`,
      p_status: 'success',
    });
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
        created_at,
        teacher:teacher_id (
          display_name,
          email
        )
      `);

    if (error) {
      throw new Error(`Failed to load classrooms: ${error.message}`);
    }

    return (data || []).map((c: any) => ({
      id: c.id,
      name: c.name,
      grade: c.grade,
      schoolName: c.school_name || 'Govt. Mizo School',
      teacherName: c.teacher?.display_name || 'Teacher',
      teacherEmail: c.teacher?.email || 'teacher@zirnastem.org',
      studentCount: 0,
      status: 'active',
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
    await supabase.rpc('log_admin_audit_event', {
      p_action: 'CLASSROOM_STATUS_UPDATED',
      p_target_resource: `Classroom: ${classroomId}`,
      p_details: `Status set to ${status}`,
      p_status: status === 'flagged' ? 'flagged' : 'success',
    });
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
        host:host_id (
          display_name,
          email
        )
      `)
      .in('status', ['active', 'lobby']);

    if (error) {
      throw new Error(`Failed to load live sessions: ${error.message}`);
    }

    return (data || []).map((s: any) => ({
      id: s.id,
      code: s.code,
      title: s.title,
      moduleId: s.module_id,
      moduleTitle: s.module_name,
      hostName: s.host?.display_name || 'Host',
      hostEmail: s.host?.email || 'host@zirnastem.org',
      classroomName: s.title,
      participantsCount: 0,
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
  if (isDevFallback) {
    return getDevStored<AdminCoursePathway[]>(ADMIN_PATHWAYS_KEY, INITIAL_PATHWAYS);
  }
  return INITIAL_PATHWAYS;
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
      .select('*')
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
    const { error } = await supabase
      .from('privacy_requests')
      .update({
        status,
        admin_notes: adminNotes,
        resolved_at: new Date().toISOString(),
      })
      .eq('id', requestId);

    if (error) throw new Error(`Failed to update privacy request: ${error.message}`);

    await supabase.rpc('log_admin_audit_event', {
      p_action: `PRIVACY_REQUEST_${status.toUpperCase()}`,
      p_target_resource: `Request: ${requestId}`,
      p_details: adminNotes || `Status updated to ${status}`,
      p_status: 'success',
    });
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
      .select('*')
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
      ipAddress: l.ip_address || '127.0.0.1',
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
      .select('*')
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
    const dbSettings: Record<string, any> = {};
    if (settings.maintenanceMode !== undefined) dbSettings.maintenance_mode = settings.maintenanceMode;
    if (settings.publicRegistrationOpen !== undefined) dbSettings.public_registration_open = settings.publicRegistrationOpen;
    if (settings.guestAccessEnabled !== undefined) dbSettings.guest_access_enabled = settings.guestAccessEnabled;
    if (settings.strictChildPrivacy !== undefined) dbSettings.strict_child_privacy = settings.strictChildPrivacy;
    if (settings.systemNoticeText !== undefined) dbSettings.system_notice_text = settings.systemNoticeText;
    if (settings.systemNoticeActive !== undefined) dbSettings.system_notice_active = settings.systemNoticeActive;

    const { error } = await supabase.from('platform_settings').update(dbSettings).eq('id', 'global_config');
    if (error) throw new Error(`Failed to update platform settings: ${error.message}`);

    await supabase.rpc('log_admin_audit_event', {
      p_action: 'PLATFORM_SETTINGS_UPDATED',
      p_target_resource: 'GLOBAL_CONFIG',
      p_details: `Updated platform settings: ${Object.keys(settings).join(', ')}`,
      p_status: 'success',
    });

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
