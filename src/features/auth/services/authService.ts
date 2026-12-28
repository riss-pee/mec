import { supabase, isSupabaseConfigured } from '../../../lib/supabase';
import {
  UserProfile,
  SignInCredentials,
  SignUpCredentials,
  UserRole,
  StudentLoginCredentials,
  CreateStudentRequest,
  GeneratedStudentCredentials,
  TeacherApplicationRequest,
  TeacherApplication,
  ClassroomTeam,
} from '../types';

const LOCAL_STORAGE_USER_KEY = 'zirna_auth_profile_v1';
const LOCAL_STORAGE_USERS_DB_KEY = 'zirna_mock_users_db_v1';
const LOCAL_STORAGE_TEACHER_APPS_KEY = 'zirna_teacher_applications_v1';
const LOCAL_STORAGE_TEAMS_KEY = 'zirna_classroom_teams_v1';

// Strict 3-state environment detection:
// 1. isDevFallback: active strictly when DEV and Supabase is not configured
export const isDevFallback = Boolean(import.meta.env.DEV && !isSupabaseConfigured);

// Public demo login buttons are enabled unless explicitly disabled via VITE_ENABLE_DEMO_LOGIN=false
export const isDemoLoginEnabled = import.meta.env.VITE_ENABLE_DEMO_LOGIN !== 'false';

const DEFAULT_AVATARS = [
  '🦊', '🦉', '🚀', '🔬', '🌟', '📐', '⚡', '🎨', '🦁', '🐬', '🤖', '🍕'
];

export const getRandomAvatar = (): string => {
  return DEFAULT_AVATARS[Math.floor(Math.random() * DEFAULT_AVATARS.length)];
};

/**
 * Strips all credential secrets, temporary PINs, or sensitive metadata
 * before serializing profile state to client storage.
 */
export const sanitizeProfile = (profile: UserProfile): UserProfile => {
  const sanitized = { ...profile };
  delete sanitized.temporaryPin;
  return sanitized;
};

// Initial mock users strictly gated out of production bundles
const INITIAL_DEMO_USERS: UserProfile[] = import.meta.env.DEV ? [
  {
    id: 'admin-demo-01',
    email: 'admin@zirnastem.org',
    displayName: 'Dr. C. Vanlalruata (MEC Director)',
    nickname: 'PlatformAdmin',
    role: 'admin',
    status: 'active',
    avatar: '🛡️',
    schoolName: 'Directorate of School Education, Govt. of Mizoram',
    streakDays: 45,
    longestStreak: 60,
    points: 9990,
    totalLearningMinutes: 1200,
    createdAt: '2026-08-01T09:00:00Z',
    isGuest: false,
  },
  {
    id: 'teacher-demo-01',
    email: 'teacher@zirnastem.org',
    displayName: 'Miss Lalrintluangi',
    nickname: 'TeacherRini',
    role: 'teacher',
    status: 'active',
    avatar: '🦉',
    schoolName: 'Govt. Mizo High School, Aizawl',
    streakDays: 14,
    longestStreak: 21,
    points: 3450,
    totalLearningMinutes: 480,
    createdAt: '2026-09-01T08:00:00Z',
    isGuest: false,
  },
  {
    id: 'student-demo-01',
    email: 'alex@zirnastem.org',
    username: 'alex.class06',
    displayName: 'Alex Zomawia',
    nickname: 'ZomaTech',
    role: 'student',
    status: 'active',
    avatar: '🚀',
    avatarId: 'avatar-astro-rocket',
    schoolName: 'Govt. Mizo High School, Aizawl',
    grade: 'Class 6B',
    rollNumber: '09',
    classroomId: 'cls-6b-gmhs',
    classroomName: 'Class 6B Mathematics',
    teacherId: 'teacher-demo-01',
    temporaryPin: '829410',
    streakDays: 5,
    longestStreak: 9,
    points: 1240,
    totalLearningMinutes: 195,
    createdAt: '2026-10-10T10:30:00Z',
    isGuest: false,
    isFirstLogin: false,
  },
  {
    id: 'student-demo-02',
    username: 'rinchhana.6b',
    displayName: 'Lalrinchhana',
    nickname: 'Rinchhana',
    role: 'student',
    status: 'active',
    avatar: '🦊',
    avatarId: 'avatar-animal-fox',
    schoolName: 'Govt. Mizo High School, Aizawl',
    grade: 'Class 6B',
    rollNumber: '14',
    classroomId: 'cls-6b-gmhs',
    classroomName: 'Class 6B Mathematics',
    teacherId: 'teacher-demo-01',
    temporaryPin: '948123',
    streakDays: 3,
    longestStreak: 5,
    points: 980,
    totalLearningMinutes: 140,
    createdAt: '2026-10-12T09:15:00Z',
    isGuest: false,
  },
  {
    id: 'student-demo-suspended',
    email: 'thanpuii@mizostem.in',
    username: 'thanpuii@mizostem.in',
    displayName: 'Thanpuii Chhakchhuak',
    nickname: 'Thanpuii',
    role: 'student',
    status: 'suspended',
    avatar: '🌸',
    schoolName: 'Govt. Mizo High School, Aizawl',
    grade: 'Class 6B',
    rollNumber: '22',
    classroomId: 'cls-6b-gmhs',
    classroomName: 'Class 6B Mathematics',
    teacherId: 'teacher-demo-01',
    temporaryPin: '999999',
    streakDays: 0,
    longestStreak: 2,
    points: 150,
    totalLearningMinutes: 45,
    createdAt: '2026-10-01T09:15:00Z',
    isGuest: false,
  },
] : [];

const INITIAL_TEACHER_APPLICATIONS: TeacherApplication[] = import.meta.env.DEV ? [
  {
    id: 'app-teach-101',
    fullName: 'Pu Lalthanzuala Colney',
    email: 'thanzuala@synodhigh.edu',
    schoolName: 'Synod Higher Secondary School, Mission Veng',
    designation: 'Senior Science Teacher (Physics & Math)',
    reason: 'Setting up collaborative optics ray-tracing and fraction battles for Class 7 and Class 8 sections.',
    status: 'pending',
    submittedAt: '2026-11-12T15:30:00Z',
  },
  {
    id: 'app-teach-102',
    fullName: 'Pi Rebecca Malsawmtluangi',
    email: 'rebecca@stpauls.org',
    schoolName: "St. Paul's Higher Secondary School",
    designation: 'Middle School Math Faculty',
    reason: 'Looking to provision student accounts without emails for 35 grade 6 students.',
    status: 'pending',
    submittedAt: '2026-11-13T08:15:00Z',
  },
  {
    id: 'app-teach-100',
    fullName: 'Miss Lalrintluangi',
    email: 'teacher@zirnastem.org',
    schoolName: 'Govt. Mizo High School, Aizawl',
    designation: 'Mathematics Department Lead',
    reason: 'Official STEM pilot program coordinator for Aizawl district.',
    status: 'approved',
    submittedAt: '2026-08-25T10:00:00Z',
    reviewedAt: '2026-08-26T12:00:00Z',
    reviewedBy: 'Dr. C. Vanlalruata (MEC Director)',
    adminNotes: 'Verified via Directorate of School Education teacher registry.',
  },
] : [];

/**
 * Retrieves stored mock users strictly when running in local development fallback mode.
 * In production or Supabase-configured environments, mock demo accounts are NEVER returned.
 */
export const getStoredUsers = (): UserProfile[] => {
  if (!isDevFallback) {
    return [];
  }

  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_USERS_DB_KEY);
    if (!raw) {
      localStorage.setItem(LOCAL_STORAGE_USERS_DB_KEY, JSON.stringify(INITIAL_DEMO_USERS));
      return INITIAL_DEMO_USERS;
    }
    const parsed: UserProfile[] = JSON.parse(raw);
    let modified = false;
    for (const demo of INITIAL_DEMO_USERS) {
      const idx = parsed.findIndex((u) => u.id === demo.id);
      if (idx === -1) {
        parsed.unshift(demo);
        modified = true;
      }
    }
    if (modified) {
      localStorage.setItem(LOCAL_STORAGE_USERS_DB_KEY, JSON.stringify(parsed));
    }
    return parsed;
  } catch {
    return INITIAL_DEMO_USERS;
  }
};

export const saveUsers = (users: UserProfile[]) => {
  if (!isDevFallback) return;
  try {
    localStorage.setItem(LOCAL_STORAGE_USERS_DB_KEY, JSON.stringify(users));
  } catch {
    // Ignore storage quota errors in dev
  }
};

export const getStoredTeacherApplications = (): TeacherApplication[] => {
  if (!isDevFallback) {
    return [];
  }

  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_TEACHER_APPS_KEY);
    if (!raw) {
      localStorage.setItem(LOCAL_STORAGE_TEACHER_APPS_KEY, JSON.stringify(INITIAL_TEACHER_APPLICATIONS));
      return INITIAL_TEACHER_APPLICATIONS;
    }
    return JSON.parse(raw);
  } catch {
    return INITIAL_TEACHER_APPLICATIONS;
  }
};

export const saveTeacherApplications = (apps: TeacherApplication[]) => {
  if (!isDevFallback) return;
  try {
    localStorage.setItem(LOCAL_STORAGE_TEACHER_APPS_KEY, JSON.stringify(apps));
  } catch {
    // Ignore storage quota errors in dev
  }
};

// CURRENT USER PROFILE RESTORATION
export const getCurrentUserProfile = async (): Promise<UserProfile | null> => {
  if (isSupabaseConfigured && supabase) {
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) {
        // No valid server-side Supabase session; clear stale cached profile
        localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
        return null;
      }

      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('id, email, username, display_name, nickname, role, status, avatar, avatar_id, school_name, grade, roll_number, classroom_id, teacher_id, streak_days, longest_streak, points, total_learning_minutes, created_at, is_first_login')
        .eq('id', user.id)
        .single();

      if (profileError || !profile) {
        localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
        return null;
      }

      // Check account status server-side
      if (profile.status === 'suspended') {
        await signOutUser();
        throw new Error('This account has been suspended by an administrator.');
      }

      // Priority 2: For PIN-provisioned students (who have a username), verify non-revoked & non-expired student_sessions entry
      if (profile.role === 'student' && profile.username) {
        const { data: hasActiveSession, error: sessCheckErr } = await supabase.rpc(
          'has_active_student_session',
          { p_student_id: user.id }
        );
        if (sessCheckErr || !hasActiveSession) {
          await signOutUser();
          return null;
        }
      }

      let resolvedClassroomName: string | undefined;
      if (profile.classroom_id) {
        const { data: clsData } = await supabase
          .from('classrooms')
          .select('name')
          .eq('id', profile.classroom_id)
          .maybeSingle();
        resolvedClassroomName = clsData?.name;
      }

      const loadedProfile: UserProfile = {
        id: profile.id,
        email: user.email || '',
        username: profile.username,
        displayName: profile.display_name || user.email?.split('@')[0] || 'Learner',
        nickname: profile.nickname || 'Student',
        role: profile.role || 'student',
        status: profile.status || 'active',
        avatar: profile.avatar || '🚀',
        avatarId: profile.avatar_id,
        schoolName: profile.school_name,
        grade: profile.grade,
        rollNumber: profile.roll_number,
        classroomId: profile.classroom_id,
        classroomName: resolvedClassroomName,
        teacherId: profile.teacher_id,
        streakDays: profile.streak_days || 1,
        longestStreak: profile.longest_streak || 1,
        points: profile.points || 0,
        totalLearningMinutes: profile.total_learning_minutes || 0,
        createdAt: profile.created_at || new Date().toISOString(),
        isGuest: false,
      };

      localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(sanitizeProfile(loadedProfile)));
      return loadedProfile;
    } catch (err) {
      localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
      throw err;
    }
  }

  // Development Fallback Only
  if (isDevFallback) {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_USER_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      return null;
    }
    return null;
  }

  // Production without Supabase configured: explicit error state
  localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
  return null;
};

// 1. SECURE STUDENT LOGIN (Server-Side Salted Bcrypt Authentication via RPC)
export const studentLoginWithUsername = async (
  creds: StudentLoginCredentials
): Promise<UserProfile> => {
  const trimmedUser = creds.username.trim();
  const trimmedPin = creds.pinOrPassword.trim();

  if (!trimmedUser || !trimmedPin) {
    throw new Error('Please enter both your student username and PIN.');
  }

  // Production with Supabase: exchange verified student credentials for a real Supabase Auth JWT via Edge Function
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.functions.invoke('student-auth', {
      body: {
        username: trimmedUser.toLowerCase(),
        pin: trimmedPin,
      },
    });

    if (error) {
      throw new Error(`Authentication service error: ${error.message}`);
    }

    if (!data || !data.success || !data.session?.access_token || !data.session?.refresh_token) {
      throw new Error(data?.error || 'Invalid username or PIN code.');
    }

    const { error: sessionErr } = await supabase.auth.setSession({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });

    if (sessionErr) {
      throw new Error(`Failed to establish verified student session: ${sessionErr.message}`);
    }

    const rawProfile = data.profile;
    const profile: UserProfile = {
      id: rawProfile.id,
      email: rawProfile.email || `${rawProfile.username}@student.zirnastem.internal`,
      username: rawProfile.username,
      displayName: rawProfile.displayName,
      nickname: rawProfile.nickname,
      role: 'student',
      status: rawProfile.status,
      avatar: rawProfile.avatar || '🚀',
      avatarId: rawProfile.avatarId,
      schoolName: rawProfile.schoolName,
      grade: rawProfile.grade,
      rollNumber: rawProfile.rollNumber,
      classroomId: rawProfile.classroomId,
      teacherId: rawProfile.teacherId,
      streakDays: rawProfile.streakDays || 1,
      longestStreak: rawProfile.longestStreak || 1,
      points: rawProfile.points || 0,
      totalLearningMinutes: rawProfile.totalLearningMinutes || 0,
      createdAt: rawProfile.createdAt || new Date().toISOString(),
      isGuest: false,
      isFirstLogin: rawProfile.isFirstLogin || false,
    };

    const sanitized = sanitizeProfile(profile);
    localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(sanitized));
    return sanitized;
  }

  // Development Fallback Only (Offline Dev Mode)
  if (isDevFallback) {
    const users = getStoredUsers();
    const cleanUser = trimmedUser.toLowerCase();
    const found = users.find(
      (u) =>
        u.role === 'student' &&
        ((u.username && u.username.toLowerCase() === cleanUser) ||
         (u.email && u.email.toLowerCase() === cleanUser))
    );

    if (!found) {
      throw new Error(`Student account with username "${creds.username}" was not found.`);
    }

    if (found.status === 'suspended') {
      throw new Error('This student account is currently suspended. Please contact your classroom teacher.');
    }

    // No universal bypasses: validate exact assigned PIN in dev mock
    if (trimmedPin !== found.temporaryPin) {
      throw new Error('Incorrect student PIN code. Ask your teacher to verify your credentials.');
    }

    const sanitized = sanitizeProfile(found);
    localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(sanitized));
    return sanitized;
  }

  // Production without Supabase: explicit service unavailable error
  throw new Error('Authentication service is currently unavailable. Please verify network configuration.');
};

// 2. TEACHER-CREATED STUDENT ACCOUNT PROVISIONING
export const createStudentAccount = async (
  req: CreateStudentRequest,
  teacher: UserProfile
): Promise<GeneratedStudentCredentials> => {
  if (teacher.role !== 'teacher' && teacher.role !== 'admin') {
    throw new Error('Unauthorized: Only certified teachers can provision student accounts.');
  }

  const cleanUsername = req.username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!cleanUsername) {
    throw new Error('Student username must contain only letters, numbers, dots, or dashes.');
  }

  if (isSupabaseConfigured && supabase) {
    const { data: fnData, error: fnErr } = await supabase.functions.invoke('teacher-provision-student', {
      body: {
        displayName: req.displayName.trim(),
        username: cleanUsername,
        classroomId: req.classroomId,
        classroomName: req.classroomName,
        grade: req.grade || 'Class 6',
        rollNumber: req.rollNumber?.trim() || null,
        avatar: req.avatar || '🚀',
        avatarId: req.avatarId || 'avatar-astro-rocket',
      },
    });

    if (fnErr || !fnData?.success) {
      let edgeErrorMsg: string | null = null;
      const errContext = (fnErr as { context?: { status?: number; json?: () => Promise<{ error?: string }> } } | null)?.context;
      if (errContext && typeof errContext.json === 'function') {
        try {
          const parsed = await errContext.json();
          if (parsed?.error) edgeErrorMsg = parsed.error;
        } catch {
          // Ignore non-JSON error payloads
        }
      }

      if (!edgeErrorMsg && (errContext?.status === 404 || /failed to send a request|not found/i.test(fnErr?.message || ''))) {
        throw new Error('Student provisioning backend (teacher-provision-student) is not deployed yet. Apply migrations and deploy Edge Functions before provisioning students.');
      }

      throw new Error(fnData?.error || edgeErrorMsg || fnErr?.message || 'Failed to provision student account.');
    }

    return {
      studentId: fnData.studentId,
      displayName: fnData.displayName,
      username: fnData.username,
      temporaryPin: fnData.temporaryPin,
      classroomId: fnData.classroomId,
      classroomName: fnData.classroomName || req.classroomName,
      createdAt: fnData.createdAt,
    };
  }

  // Development Fallback Only
  if (isDevFallback) {
    // Generate cryptographically secure 6-digit temporary PIN for local offline dev mock
    const randomArray = new Uint32Array(1);
    crypto.getRandomValues(randomArray);
    const generatedPin = (100000 + (randomArray[0] % 900000)).toString();
    const createdAt = new Date().toISOString();

    const users = getStoredUsers();
    const existing = users.find((u) => u.username && u.username.toLowerCase() === cleanUsername);
    if (existing) {
      throw new Error(`The username "${cleanUsername}" is already taken.`);
    }

    const newStudent: UserProfile = {
      id: `stu_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      username: cleanUsername,
      displayName: req.displayName.trim(),
      nickname: req.displayName.trim().split(' ')[0],
      role: 'student',
      status: 'active',
      avatar: req.avatar || '🚀',
      avatarId: req.avatarId || 'avatar-astro-rocket',
      schoolName: teacher.schoolName || 'Govt. Mizo High School, Aizawl',
      grade: req.grade || 'Class 6',
      rollNumber: req.rollNumber?.trim(),
      classroomId: req.classroomId,
      classroomName: req.classroomName,
      teacherId: teacher.id,
      temporaryPin: generatedPin,
      streakDays: 1,
      longestStreak: 1,
      points: 100,
      totalLearningMinutes: 0,
      createdAt,
      isGuest: false,
      isFirstLogin: true,
    };

    users.push(newStudent);
    saveUsers(users);

    return {
      studentId: newStudent.id,
      displayName: newStudent.displayName,
      username: cleanUsername,
      temporaryPin: generatedPin,
      classroomId: req.classroomId,
      classroomName: req.classroomName,
      createdAt: newStudent.createdAt,
    };
  }

  throw new Error('Service unavailable: Unable to provision student account.');
};

export interface ClassroomOption {
  id: string;
  name: string;
  grade: string;
  schoolName?: string;
}

export const getTeacherClassrooms = async (teacherId: string): Promise<ClassroomOption[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('classrooms')
      .select('id, name, grade, school_name')
      .eq('teacher_id', teacherId)
      .order('name', { ascending: true });

    if (error) {
      throw new Error(`Failed to load classrooms: ${error.message}`);
    }

    return (data || []).map((c) => ({
      id: c.id,
      name: c.name,
      grade: c.grade || 'Class 6',
      schoolName: c.school_name || undefined,
    }));
  }

  if (isDevFallback) {
    return [
      { id: 'cls-6a', name: 'Class 6-A — Fractions & Decimals', grade: 'Class 6', schoolName: 'Govt. Mizo High School, Aizawl' },
      { id: 'cls-6b', name: 'Class 6-B — Geometry & Symmetry', grade: 'Class 6', schoolName: 'Govt. Mizo High School, Aizawl' },
      { id: 'cls-7a', name: 'Class 7-A — Ray Tracing & Optics', grade: 'Class 7', schoolName: 'Govt. Mizo High School, Aizawl' },
    ];
  }

  throw new Error('Service unavailable: Cannot load classrooms.');
};

export const getStudentsByTeacher = async (teacherId: string): Promise<UserProfile[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, email, username, display_name, nickname, role, status, avatar, avatar_id, school_name, grade, roll_number, classroom_id, teacher_id, streak_days, longest_streak, points, total_learning_minutes, created_at')
      .eq('role', 'student')
      .eq('teacher_id', teacherId);

    if (error) {
      throw new Error(`Failed to load student roster: ${error.message}`);
    }

    const classroomIds = Array.from(
      new Set((data || []).map((p) => p.classroom_id).filter((id): id is string => Boolean(id)))
    );
    const classroomNames = new Map<string, string>();
    if (classroomIds.length > 0) {
      const { data: clsRows } = await supabase
        .from('classrooms')
        .select('id, name')
        .in('id', classroomIds);
      for (const cls of clsRows || []) {
        classroomNames.set(cls.id, cls.name);
      }
    }

    return (data || []).map((p) => sanitizeProfile({
      id: p.id,
      email: p.email,
      username: p.username,
      displayName: p.display_name,
      nickname: p.nickname || p.display_name,
      role: 'student',
      status: p.status || 'active',
      avatar: p.avatar || '🚀',
      avatarId: p.avatar_id,
      schoolName: p.school_name,
      grade: p.grade,
      rollNumber: p.roll_number,
      classroomId: p.classroom_id,
      classroomName: p.classroom_id ? classroomNames.get(p.classroom_id) : undefined,
      teacherId: p.teacher_id,
      streakDays: p.streak_days || 1,
      longestStreak: p.longest_streak || 1,
      points: p.points || 0,
      totalLearningMinutes: p.total_learning_minutes || 0,
      createdAt: p.created_at,
      isGuest: false,
    }));
  }

  if (isDevFallback) {
    const users = getStoredUsers();
    return users
      .filter((u) => u.role === 'student' && (u.teacherId === teacherId || !u.teacherId))
      .map(sanitizeProfile);
  }

  throw new Error('Service unavailable: Cannot retrieve student roster.');
};

export const resetStudentCredentials = async (studentId: string): Promise<string> => {
  const randomArray = new Uint32Array(1);
  crypto.getRandomValues(randomArray);
  const newPin = (100000 + (randomArray[0] % 900000)).toString();

  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('reset_student_pin', {
      p_student_id: studentId,
      p_new_pin: newPin,
    });

    if (error || !success) {
      throw new Error(`Failed to reset PIN: ${error?.message || 'Unauthorized action'}`);
    }

    return newPin;
  }

  if (isDevFallback) {
    const users = getStoredUsers();
    const idx = users.findIndex((u) => u.id === studentId);
    if (idx === -1) throw new Error('Student record not found.');

    users[idx].temporaryPin = newPin;
    saveUsers(users);
    return newPin;
  }

  throw new Error('Service unavailable: Cannot reset student credentials.');
};

// 3. TEACHER APPLICATION & APPROVAL WORKFLOW
export const submitTeacherApplication = async (
  req: TeacherApplicationRequest
): Promise<TeacherApplication> => {
  const cleanEmail = req.email.trim().toLowerCase();

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('submit_teacher_application', {
      p_full_name: req.fullName.trim(),
      p_email: cleanEmail,
      p_school_name: req.schoolName.trim(),
      p_designation: req.designation.trim(),
      p_reason: req.reason.trim(),
    });

    if (error) {
      if (error.code === 'PGRST202' || /could not find the function/i.test(error.message || '')) {
        throw new Error('Teacher application service requires the latest database migration before accepting submissions.');
      }
      throw new Error(`Application submission error: ${error.message}`);
    }

    return {
      id: data.id,
      fullName: data.fullName,
      email: data.email,
      schoolName: data.schoolName,
      designation: data.designation,
      reason: data.reason,
      status: data.status,
      submittedAt: data.submittedAt,
    };
  }

  if (isDevFallback) {
    const apps = getStoredTeacherApplications();
    const existing = apps.find((a) => a.email.toLowerCase() === cleanEmail && a.status === 'pending');
    if (existing) {
      throw new Error('A teacher application for this email address is already awaiting administrator review.');
    }

    const newApp: TeacherApplication = {
      id: `app-teach-${Date.now()}`,
      fullName: req.fullName.trim(),
      email: cleanEmail,
      schoolName: req.schoolName.trim(),
      designation: req.designation.trim(),
      reason: req.reason.trim(),
      status: 'pending',
      submittedAt: new Date().toISOString(),
    };

    apps.unshift(newApp);
    saveTeacherApplications(apps);
    return newApp;
  }

  throw new Error('Service unavailable: Application could not be submitted.');
};

export const getTeacherApplications = async (): Promise<TeacherApplication[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('teacher_applications')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      throw new Error(`Failed to load teacher applications: ${error.message}`);
    }

    return (data || []).map((a) => ({
      id: a.id,
      fullName: a.full_name,
      email: a.email,
      schoolName: a.school_name,
      designation: a.designation,
      reason: a.reason,
      status: a.status,
      submittedAt: a.created_at,
      reviewedAt: a.reviewed_at,
      reviewedBy: a.reviewed_by,
      adminNotes: a.admin_notes,
    }));
  }

  if (isDevFallback) {
    return getStoredTeacherApplications();
  }

  throw new Error('Service unavailable: Cannot load teacher applications.');
};

export const reviewTeacherApplication = async (
  appId: string,
  decision: 'approved' | 'rejected',
  adminNotes?: string
): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('admin_review_teacher_application', {
      p_application_id: appId,
      p_decision: decision,
      p_admin_notes: adminNotes ?? null,
    });

    if (error) {
      throw new Error(`Review error: ${error.message}`);
    }

    if (!data?.success) {
      throw new Error(data?.error || 'Teacher application review failed.');
    }
    return;
  }

  if (isDevFallback) {
    const apps = getStoredTeacherApplications();
    const idx = apps.findIndex((a) => a.id === appId);
    if (idx === -1) throw new Error('Teacher application not found.');

    apps[idx].status = decision;
    apps[idx].reviewedAt = new Date().toISOString();
    if (adminNotes) apps[idx].adminNotes = adminNotes;
    saveTeacherApplications(apps);
    return;
  }

  throw new Error('Service unavailable: Cannot review teacher application.');
};

// 4. STANDARD EMAIL SIGN-IN (TEACHERS & ADMINS)
export const signInWithEmail = async (creds: SignInCredentials): Promise<UserProfile> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: creds.email,
      password: creds.password,
    });

    if (error) throw new Error(error.message);
    if (!data.user) throw new Error('Sign in failed.');

    const profile = await getCurrentUserProfile();
    if (profile) {
      if (profile.status === 'suspended') {
        await signOutUser();
        throw new Error('This account has been suspended by an administrator.');
      }
      if (profile.status === 'pending_approval') {
        await signOutUser();
        throw new Error('Your teacher account request is currently pending administrative verification.');
      }
      return profile;
    }
    throw new Error('User profile could not be loaded.');
  }

  // Development Fallback Only
  if (isDevFallback) {
    const users = getStoredUsers();
    const found = users.find((u) => u.email?.toLowerCase() === creds.email.toLowerCase());
    if (found) {
      if (found.status === 'pending_approval') {
        throw new Error('Your teacher account request is currently pending administrative verification.');
      }
      if (found.status === 'suspended') {
        throw new Error('This account has been suspended by an administrator.');
      }

      const sanitized = sanitizeProfile(found);
      localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(sanitized));
      return sanitized;
    }
    throw new Error('Invalid email or password in development mode.');
  }

  throw new Error('Authentication service is not properly configured.');
};

export const adminSignInWithEmail = async (creds: SignInCredentials): Promise<UserProfile> => {
  const profile = await signInWithEmail(creds);
  if (profile.role !== 'admin') {
    await signOutUser();
    throw new Error('Access Denied: This account does not possess administrative privileges.');
  }
  return profile;
};

export const demoSignIn = async (role: 'student' | 'teacher' | 'admin'): Promise<UserProfile> => {
  if (!isDemoLoginEnabled) {
    throw new Error('Demo login is disabled in this environment.');
  }

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.functions.invoke('demo-auth', {
      body: { role },
    });

    if (error || !data?.success || !data?.session?.access_token || !data?.session?.refresh_token) {
      let edgeErrorMsg: string | null = null;
      const errContext = (error as { context?: { status?: number; json?: () => Promise<{ error?: string }> } } | null)?.context;
      if (errContext && typeof errContext.json === 'function') {
        try {
          const parsed = await errContext.json();
          if (parsed?.error) edgeErrorMsg = parsed.error;
        } catch {
          // Ignore non-JSON error payloads
        }
      }

      if (!edgeErrorMsg && (errContext?.status === 404 || /failed to send a request|not found/i.test(error?.message || ''))) {
        throw new Error('Demo authentication backend (demo-auth) is not deployed yet.');
      }

      throw new Error(data?.error || edgeErrorMsg || error?.message || 'Demo login failed.');
    }

    const { error: sessionErr } = await supabase.auth.setSession({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });

    if (sessionErr) {
      throw new Error(`Failed to establish verified demo session: ${sessionErr.message}`);
    }

    const profile = await getCurrentUserProfile();
    if (!profile) {
      throw new Error('Demo user profile could not be loaded.');
    }
    if (role === 'admin' && profile.role !== 'admin') {
      await signOutUser();
      throw new Error('Access Denied: Demo account does not possess administrative privileges.');
    }
    return profile;
  }

  if (isDevFallback) {
    const users = getStoredUsers();
    const found = users.find((u) => u.role === role && u.status === 'active');
    if (!found) {
      throw new Error(`Local demo account for role "${role}" was not found.`);
    }
    const sanitized = sanitizeProfile(found);
    localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(sanitized));
    return sanitized;
  }

  throw new Error('Authentication service is not properly configured.');
};

export const signUpWithEmail = async (creds: SignUpCredentials): Promise<UserProfile> => {
  const safeRole: UserRole = creds.role === 'admin' ? 'student' : creds.role;

  if (safeRole === 'teacher') {
    if (isSupabaseConfigured && supabase) {
      const cleanEmail = creds.email.trim().toLowerCase();
      const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
        email: cleanEmail,
        password: creds.password,
        options: {
          data: {
            display_name: creds.displayName.trim(),
            role: 'student',
            school_name: creds.schoolName || 'Govt. Mizo School',
          },
        },
      });

      if (signUpErr) {
        throw new Error(signUpErr.message);
      }

      try {
        await submitTeacherApplication({
          fullName: creds.displayName,
          email: cleanEmail,
          schoolName: creds.schoolName || 'Govt. Mizo School',
          designation: 'Educator',
          reason: 'Self-registered teacher account request',
        });
      } finally {
        if (signUpData?.session) {
          await signOutUser();
        }
      }

      throw new Error('Teacher application submitted! Please verify your email address and await administrator approval before login.');
    }

    await submitTeacherApplication({
      fullName: creds.displayName,
      email: creds.email,
      schoolName: creds.schoolName || 'Govt. Mizo School',
      designation: 'Educator',
      reason: 'Self-registered teacher account request',
    });
    throw new Error('Teacher application submitted! Administrator verification is required before login.');
  }

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.auth.signUp({
      email: creds.email,
      password: creds.password,
      options: {
        data: {
          display_name: creds.displayName,
          role: safeRole,
        },
      },
    });

    if (error) throw new Error(error.message);
    if (!data.user) throw new Error('Registration failed.');

    const profile = await getCurrentUserProfile();
    if (profile) return profile;
  }

  if (isDevFallback) {
    const users = getStoredUsers();
    const existing = users.find((u) => u.email?.toLowerCase() === creds.email.toLowerCase());
    if (existing) {
      throw new Error('An account with this email address already exists.');
    }

    const profile: UserProfile = {
      id: `usr_${Date.now()}`,
      email: creds.email,
      displayName: creds.displayName,
      nickname: creds.displayName,
      role: 'student',
      status: 'active',
      avatar: getRandomAvatar(),
      schoolName: creds.schoolName,
      grade: creds.grade,
      streakDays: 1,
      longestStreak: 1,
      points: 50,
      totalLearningMinutes: 0,
      createdAt: new Date().toISOString(),
      isGuest: false,
    };

    users.push(profile);
    saveUsers(users);
    localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(sanitizeProfile(profile)));
    return profile;
  }

  throw new Error('Registration failed: Service unavailable.');
};

export const createGuestSession = (nickname?: string): UserProfile => {
  const guestName = nickname?.trim() || `Guest_${Math.floor(100 + Math.random() * 900)}`;
  const guestProfile: UserProfile = {
    id: `guest_${Date.now()}`,
    displayName: guestName,
    nickname: guestName,
    role: 'student',
    status: 'active',
    avatar: getRandomAvatar(),
    streakDays: 0,
    longestStreak: 0,
    points: 0,
    totalLearningMinutes: 0,
    createdAt: new Date().toISOString(),
    isGuest: true,
  };
  localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(guestProfile));
  return guestProfile;
};

export const updateStoredProfile = async (data: Partial<UserProfile>): Promise<UserProfile | null> => {
  const raw = localStorage.getItem(LOCAL_STORAGE_USER_KEY);
  if (!raw) return null;

  let current: UserProfile;
  try {
    current = JSON.parse(raw);
  } catch {
    return null;
  }

  const updated: UserProfile = sanitizeProfile({ ...current, ...data });

  if (isSupabaseConfigured && supabase && !updated.isGuest) {
    const { error } = await supabase
      .from('profiles')
      .update({
        display_name: updated.displayName,
        nickname: updated.nickname,
        avatar: updated.avatar,
        avatar_id: updated.avatarId,
        school_name: updated.schoolName,
        grade: updated.grade,
      })
      .eq('id', updated.id);

    if (error) {
      throw new Error(`Failed to save profile changes: ${error.message}`);
    }
  }

  localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(updated));

  if (isDevFallback) {
    const users = getStoredUsers();
    const idx = users.findIndex((u) => u.id === updated.id);
    if (idx !== -1) {
      users[idx] = updated;
      saveUsers(users);
    }
  }

  return updated;
};

export const signOutUser = async (): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    try {
      // Revoke only the current JWT-bound student session in student_sessions
      await supabase.rpc('revoke_my_current_student_session');
    } catch {
      // Best-effort revocation; proceed to signOut
    }
    try {
      await supabase.auth.signOut({ scope: 'local' });
    } catch {
      // Ignore network teardown errors on logout
    }
  }
  localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
};

export const revokeAllMyStudentSessions = async (): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const { error: revErr } = await supabase.rpc('revoke_all_my_student_sessions');
    if (revErr) {
      throw new Error(`Failed to revoke all student sessions: ${revErr.message}`);
    }
    try {
      await supabase.auth.signOut({ scope: 'global' });
    } catch {
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    }
  }
  localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
};

// 7. CLASSROOM TEAM MANAGEMENT (Dev offline sandbox only; production uses live session team RPCs)
export const getStoredTeams = (): ClassroomTeam[] => {
  if (isDevFallback) {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_TEAMS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }
  return [];
};

export const saveStoredTeams = (teams: ClassroomTeam[]): void => {
  if (!isDevFallback) {
    throw new Error('Offline team storage is disabled in connected mode. Manage squads inside a live classroom session.');
  }
  try {
    localStorage.setItem(LOCAL_STORAGE_TEAMS_KEY, JSON.stringify(teams));
  } catch {
    // Ignore quota errors in dev
  }
};

export const createTeam = (name: string, classroomId: string, color?: string): ClassroomTeam => {
  if (!isDevFallback) {
    throw new Error('Offline team creation is disabled in connected mode. Start a live session to assign Alpha–Delta squads.');
  }
  const teams = getStoredTeams();
  const colors = ['#FFD166', '#06D6A0', '#38BDF8', '#C4B5FD', '#F472B6'];
  const newTeam: ClassroomTeam = {
    id: `team_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
    name: name.trim(),
    classroomId,
    color: color || colors[teams.length % colors.length],
    studentIds: [],
    score: 0,
    accuracy: 100,
  };
  teams.push(newTeam);
  saveStoredTeams(teams);
  return newTeam;
};

export const deleteTeam = (teamId: string): void => {
  if (!isDevFallback) {
    throw new Error('Offline team deletion is disabled in connected mode.');
  }
  const teams = getStoredTeams().filter((t) => t.id !== teamId);
  saveStoredTeams(teams);
};

export const moveStudentToTeam = (studentId: string, targetTeamId: string): void => {
  if (!isDevFallback) {
    throw new Error('Offline team assignment is disabled in connected mode. Use live session squad reassignment.');
  }
  const teams = getStoredTeams();
  teams.forEach((t) => {
    t.studentIds = t.studentIds.filter((id) => id !== studentId);
  });
  const target = teams.find((t) => t.id === targetTeamId);
  if (target) {
    if (!target.studentIds.includes(studentId)) {
      target.studentIds.push(studentId);
    }
  }
  saveStoredTeams(teams);
};

export const removeStudentFromTeam = (studentId: string, teamId: string): void => {
  if (!isDevFallback) {
    throw new Error('Offline team removal is disabled in connected mode.');
  }
  const teams = getStoredTeams();
  const team = teams.find((t) => t.id === teamId);
  if (team) {
    team.studentIds = team.studentIds.filter((id) => id !== studentId);
  }
  saveStoredTeams(teams);
};
