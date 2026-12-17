import { supabase, isSupabaseConfigured } from '../../../lib/supabase';
import { ClassroomSession, SessionParticipant, TeamId, ClassroomInfo } from '../types';

const STORAGE_ACTIVE_SESSION_KEY = 'zirna_active_classroom_session_v1';
const BROADCAST_CHANNEL_NAME = 'zirna_classroom_sync_channel';

// Strict 3-state environment detection
export const isDevFallback = Boolean(import.meta.env.DEV && !isSupabaseConfigured);

// Session-specific active Realtime channel reference and active session/team tracking
let activeRealtimeChannel: any = null;
let activeCloudSessionId: string | null = null;
let activeCloudTeamId: TeamId | null = null;

export const getActiveCloudSessionId = (): string | null => activeCloudSessionId;
export const getActiveCloudTeamId = (): TeamId | null => activeCloudTeamId;

const DEV_PROBLEM_ANSWERS: Record<string, { answer: string; points: number }> = {
  'fraction-team-1': { answer: '4:1', points: 100 },
  'grid-collab-1': { answer: '75', points: 100 },
  'symmetry-team-1': { answer: '1,3,4,6,11', points: 100 },
  'optics-pred-1': { answer: '30', points: 100 },
  'abacus-relay-1': { answer: '623', points: 100 },
  'coord-def-1': { answer: '-4,6', points: 100 },
  'numline-race-1': { answer: '1', points: 100 },
};

// Local browser fallback strictly for multi-tab dev testing
let broadcastChannel: BroadcastChannel | null = null;
try {
  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
  }
} catch {
  // Ignore in non-browser environments
}

/**
 * Subscribes to authoritative classroom multiplayer events.
 * In production: verifies membership, binds to a private session-specific Realtime channel,
 * and treats broadcast/postgres events strictly as refresh signals (never trusting client payloads).
 */
export const subscribeToClassroomEvents = (
  arg1: string | ((session: ClassroomSession) => void),
  arg2?: (session: ClassroomSession) => void
): (() => void) => {
  const onUpdate = typeof arg1 === 'function' ? arg1 : (arg2 || (() => {}));
  const sessionIdOrCode = typeof arg1 === 'string' ? arg1 : 'all';
  const unsubscribers: Array<() => void> = [];
  let isCancelled = false;

  if (isSupabaseConfigured && supabase) {
    if (sessionIdOrCode !== 'all') {
      (async () => {
        const authorizedSession = await getAuthoritativeSession(sessionIdOrCode);
        if (isCancelled || !authorizedSession || !supabase) return;

        const channelName = `classroom_session_${authorizedSession.id}`;
        if (activeRealtimeChannel) {
          try {
            await supabase.removeChannel(activeRealtimeChannel);
          } catch {
            // Ignore cleanup errors
          }
          activeRealtimeChannel = null;
        }

        const channel = supabase.channel(channelName, {
          config: { private: true, broadcast: { self: false } },
        });
        activeRealtimeChannel = channel;

        channel
          .on('broadcast', { event: 'SESSION_REFRESH' }, async () => {
            const fresh = await getAuthoritativeSession(authorizedSession.id);
            if (fresh && !isCancelled) onUpdate(fresh);
          })
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'classroom_sessions', filter: `id=eq.${authorizedSession.id}` },
            async () => {
              const fresh = await getAuthoritativeSession(authorizedSession.id);
              if (fresh && !isCancelled) onUpdate(fresh);
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'teams', filter: `session_id=eq.${authorizedSession.id}` },
            async () => {
              const fresh = await getAuthoritativeSession(authorizedSession.id);
              if (fresh && !isCancelled) onUpdate(fresh);
            }
          )
          .subscribe();

        unsubscribers.push(() => {
          if (supabase && channel) {
            supabase.removeChannel(channel).catch(() => {});
          }
          if (activeRealtimeChannel === channel) {
            activeRealtimeChannel = null;
          }
        });
      })();
    }
  }

  // Local dev BroadcastChannel fallback
  if (broadcastChannel) {
    const handler = (event: MessageEvent) => {
      if (event.data?.type === 'SESSION_UPDATE' && event.data.session) {
        onUpdate(event.data.session);
      }
    };
    broadcastChannel.addEventListener('message', handler);
    unsubscribers.push(() => {
      broadcastChannel?.removeEventListener('message', handler);
    });
  }

  return () => {
    isCancelled = true;
    unsubscribers.forEach((fn) => fn());
  };
};

/**
 * Fetches authoritative session state from Supabase database.
 */
export const getAuthoritativeSession = async (sessionCodeOrId: string): Promise<ClassroomSession | null> => {
  if (isSupabaseConfigured && supabase) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionCodeOrId);
    let query = supabase
      .from('classroom_sessions')
      .select(`
        id,
        code,
        title,
        host_id,
        module_id,
        module_name,
        mode,
        difficulty,
        status,
        duration_minutes,
        challenge_goal_target,
        challenge_goal_progress,
        created_at,
        host:host_id (
          display_name
        )
      `);

    if (isUuid) {
      query = query.eq('id', sessionCodeOrId);
    } else {
      query = query.eq('code', sessionCodeOrId.trim().toUpperCase());
    }

    const { data: sessionRow, error: sessionErr } = await query.maybeSingle();
    if (sessionErr || !sessionRow) return null;

    // Load teams
    const { data: teamsData } = await supabase
      .from('teams')
      .select('team_id, name, color, score, accuracy, completed_challenges')
      .eq('session_id', sessionRow.id);

    // Load participants
    const { data: partsData } = await supabase
      .from('session_participants')
      .select('id, display_name, avatar, team_id, is_ready, individual_score, answers_submitted, accuracy_pct, joined_at')
      .eq('session_id', sessionRow.id);

    const teamsMap: any = {
      alpha: { id: 'alpha', name: 'Team Alpha', color: '#F87171', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
      beta: { id: 'beta', name: 'Team Beta', color: '#38BDF8', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
      gamma: { id: 'gamma', name: 'Team Gamma', color: '#06D6A0', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
      delta: { id: 'delta', name: 'Team Delta', color: '#FFD166', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
    };

    if (teamsData) {
      teamsData.forEach((t) => {
        if (teamsMap[t.team_id]) {
          teamsMap[t.team_id] = {
            id: t.team_id,
            name: t.name,
            color: t.color,
            score: t.score,
            accuracy: t.accuracy,
            completedChallenges: t.completed_challenges,
            membersCount: 0,
          };
        }
      });
    }

    const participants: SessionParticipant[] = (partsData || []).map((p) => {
      if (teamsMap[p.team_id]) {
        teamsMap[p.team_id].membersCount += 1;
      }
      return {
        id: p.id,
        displayName: p.display_name,
        avatar: p.avatar,
        teamId: p.team_id as TeamId,
        isReady: p.is_ready,
        individualScore: p.individual_score,
        answersSubmitted: p.answers_submitted,
        accuracyPct: p.accuracy_pct,
        joinedAt: p.joined_at,
      };
    });

    const hostRel = (sessionRow as { host?: { display_name?: string } | Array<{ display_name?: string }> | null }).host;
    const resolvedHostName = Array.isArray(hostRel)
      ? hostRel[0]?.display_name
      : hostRel?.display_name;

    const fullSession: ClassroomSession = {
      id: sessionRow.id,
      code: sessionRow.code,
      title: sessionRow.title,
      hostId: sessionRow.host_id,
      hostName: resolvedHostName || 'Classroom Educator',
      moduleId: sessionRow.module_id,
      moduleName: sessionRow.module_name,
      mode: sessionRow.mode,
      difficulty: sessionRow.difficulty,
      status: sessionRow.status,
      durationMinutes: sessionRow.duration_minutes,
      challengeGoalTarget: sessionRow.challenge_goal_target,
      challengeGoalProgress: sessionRow.challenge_goal_progress,
      teams: teamsMap,
      participants,
      createdAt: sessionRow.created_at,
    };

    return fullSession;
  }

  return null;
};

/**
 * Discovers active or lobby classroom sessions visible to the current signed-in user
 * (hosted by or joined by the current user under RLS).
 */
export const getMyActiveSessions = async (): Promise<ClassroomSession[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data: rows, error } = await supabase
      .from('classroom_sessions')
      .select('id')
      .in('status', ['lobby', 'active'])
      .order('created_at', { ascending: false })
      .limit(5);

    if (error || !rows || rows.length === 0) return [];

    const hydrated = await Promise.all(rows.map((r) => getAuthoritativeSession(r.id)));
    return hydrated.filter((s): s is ClassroomSession => s !== null);
  }

  if (isDevFallback) {
    const devSession = getActiveSession();
    return devSession && (devSession.status === 'lobby' || devSession.status === 'active') ? [devSession] : [];
  }

  return [];
};

/**
 * Host teacher override for live session team assignment via teacher_assign_participant_team RPC.
 */
export const teacherAssignParticipantTeam = async (
  sessionId: string,
  participantId: string,
  teamId: TeamId
): Promise<ClassroomSession> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('teacher_assign_participant_team', {
      p_session_id: sessionId,
      p_participant_id: participantId,
      p_team_id: teamId,
    });

    if (error || !success) {
      throw new Error(`Failed to reassign participant team: ${error?.message || 'Unauthorized action'}`);
    }

    const refreshed = await getAuthoritativeSession(sessionId);
    if (!refreshed) {
      throw new Error('Team updated, but authoritative session refresh failed.');
    }
    broadcastSessionUpdate(refreshed);
    return refreshed;
  }

  if (isDevFallback) {
    const current = getActiveSession();
    if (!current || current.id !== sessionId) {
      throw new Error('No active session matches this ID.');
    }
    current.participants = current.participants.map((p) =>
      p.id === participantId ? { ...p, teamId } : p
    );
    (Object.keys(current.teams) as TeamId[]).forEach((k) => {
      current.teams[k].membersCount = current.participants.filter((p) => p.teamId === k).length;
    });
    broadcastSessionUpdate(current);
    return current;
  }

  throw new Error('Service unavailable: Cannot reassign team.');
};

/**
 * Broadcasts an authoritative session state update.
 */
export const broadcastSessionUpdate = (session: ClassroomSession) => {
  try {
    if (isDevFallback) {
      localStorage.setItem(STORAGE_ACTIVE_SESSION_KEY, JSON.stringify(session));
      broadcastChannel?.postMessage({ type: 'SESSION_UPDATE', session });
      return;
    }

    if (isSupabaseConfigured && supabase && activeRealtimeChannel) {
      activeRealtimeChannel.send({
        type: 'broadcast',
        event: 'SESSION_REFRESH',
        payload: { sessionId: session.id },
      }).catch(() => {});
    }
  } catch {
    // Ignore transmission errors
  }
};

export const INITIAL_CLASSROOMS: ClassroomInfo[] = [
  {
    id: 'cls-6b',
    name: 'Class 6B Mathematics',
    grade: 'Class 6',
    schoolName: 'Govt. Mizo High School, Aizawl',
    studentCount: 32,
    activeSessionCode: 'ZIRNA-4821',
  },
];

const INITIAL_TEAMS = {
  alpha: { id: 'alpha' as TeamId, name: 'Team Alpha', color: '#F87171', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 1 },
  beta: { id: 'beta' as TeamId, name: 'Team Beta', color: '#38BDF8', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
  gamma: { id: 'gamma' as TeamId, name: 'Team Gamma', color: '#06D6A0', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
  delta: { id: 'delta' as TeamId, name: 'Team Delta', color: '#FFD166', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
};

/**
 * Creates a new live multiplayer classroom session.
 * In production: executes server-side RPC `create_classroom_session`, establishing
 * database records in `classroom_sessions`, `teams`, and `session_participants`.
 * Zero synthetic demo participants are injected.
 */
export const createLiveSession = async (params: {
  title: string;
  moduleId: string;
  moduleName: string;
  hostId: string;
  hostName: string;
  mode: 'collaborative' | 'team-battle' | 'teacher-demo';
  difficulty: 'standard' | 'advanced' | 'olympiad';
  durationMinutes: number;
}): Promise<ClassroomSession> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('create_classroom_session', {
      p_title: params.title,
      p_module_id: params.moduleId,
      p_module_name: params.moduleName,
      p_mode: params.mode,
      p_difficulty: params.difficulty,
      p_duration_minutes: params.durationMinutes,
    });

    if (error || !data) {
      throw new Error(`Failed to create classroom session: ${error?.message || 'Unauthorized action'}`);
    }

    const loaded = await getAuthoritativeSession(data.sessionId);
    if (!loaded) {
      throw new Error('Session created but failed to load authoritative state.');
    }

    // Subscribe host to session channel
    activeCloudSessionId = loaded.id;
    activeCloudTeamId = 'alpha';
    subscribeToClassroomEvents(loaded.id, () => {});
    return loaded;
  }

  // Development Fallback Only
  if (isDevFallback) {
    const code = `ZIRNA-${Math.floor(1000 + Math.random() * 9000)}`;
    const session: ClassroomSession = {
      id: `sess_${Date.now()}`,
      code,
      title: params.title,
      hostId: params.hostId,
      hostName: params.hostName,
      moduleId: params.moduleId,
      moduleName: params.moduleName,
      mode: params.mode,
      difficulty: params.difficulty,
      status: 'lobby',
      durationMinutes: params.durationMinutes,
      challengeGoalTarget: 20,
      challengeGoalProgress: 0,
      teams: JSON.parse(JSON.stringify(INITIAL_TEAMS)),
      participants: [
        {
          id: params.hostId,
          displayName: `${params.hostName} (Host)`,
          avatar: '🦉',
          teamId: 'alpha',
          isReady: true,
          individualScore: 0,
          answersSubmitted: 0,
          accuracyPct: 100,
          joinedAt: new Date().toISOString(),
        },
      ],
      createdAt: new Date().toISOString(),
    };

    broadcastSessionUpdate(session);
    return session;
  }

  throw new Error('Service unavailable: Unable to initialize classroom session.');
};

export const getActiveSession = (): ClassroomSession | null => {
  if (isDevFallback) {
    try {
      const raw = localStorage.getItem(STORAGE_ACTIVE_SESSION_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  // In production, sessions are authoritative; no localStorage session spoofing
  return null;
};

/**
 * Validates session code server-side and registers student participant.
 */
export const joinSessionWithCode = async (
  code: string,
  participant: Omit<SessionParticipant, 'id' | 'isReady' | 'individualScore' | 'answersSubmitted' | 'accuracyPct' | 'joinedAt'>
): Promise<ClassroomSession> => {
  const normalized = code.trim().toUpperCase();

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('join_classroom_session', {
      p_code: normalized,
      p_display_name: participant.displayName,
      p_avatar: participant.avatar,
    });

    if (error || !data || !data.success) {
      throw new Error(data?.error || `Invalid or expired session code "${code}".`);
    }

    const session = await getAuthoritativeSession(data.sessionId);
    if (!session) {
      throw new Error('Joined session but failed to retrieve live arena state.');
    }

    activeCloudSessionId = session.id;
    activeCloudTeamId = (data.participant?.teamId as TeamId) || null;

    // Subscribe to session channel
    subscribeToClassroomEvents(session.id, () => {});
    broadcastSessionUpdate(session);
    return session;
  }

  if (isDevFallback) {
    const current = getActiveSession();
    if (!current || current.code.toUpperCase() !== normalized) {
      throw new Error(`Session code "${code}" not found.`);
    }

    const teamKeys: TeamId[] = ['alpha', 'beta', 'gamma', 'delta'];
    const assignedTeam = participant.teamId || teamKeys[Math.floor(Math.random() * teamKeys.length)];

    const newParticipant: SessionParticipant = {
      ...participant,
      id: `part_${Date.now()}`,
      teamId: assignedTeam,
      isReady: true,
      individualScore: 0,
      answersSubmitted: 0,
      accuracyPct: 100,
      joinedAt: new Date().toISOString(),
    };

    current.participants = current.participants.filter(
      (p) => p.displayName.toLowerCase() !== participant.displayName.toLowerCase()
    );
    current.participants.push(newParticipant);

    if (current.teams[assignedTeam]) {
      current.teams[assignedTeam].membersCount += 1;
    }

    broadcastSessionUpdate(current);
    return current;
  }

  throw new Error('Service unavailable: Unable to join classroom session.');
};

/**
 * Server-validated anti-cheat score submission via RPC.
 * Never passes client-side isCorrect, points, or participantId in production.
 */
export const submitTeamAnswer = async (
  teamId: TeamId,
  payload: {
    problemId: string;
    answer: string;
    submissionId?: string;
    sessionId: string;
    attemptId: string;
    mode: 'classroom';
  },
  participantId?: string
): Promise<ClassroomSession & {
  lastIsCorrect?: boolean;
  lastPointsAwarded?: number;
  lastXpAwarded?: number;
  attemptId?: string;
  sessionRefreshFailed?: boolean;
}> => {
  if (payload.mode !== 'classroom') {
    throw new Error('Explicit mode: "classroom" is required for team answer submission.');
  }

  if (!payload.sessionId) {
    throw new Error('Exact classroom session ID is required for team answer submission.');
  }

  if (!payload.attemptId) {
    throw new Error('Canonical learning attempt ID is required for score submission.');
  }

  const resolvedSessionId = payload.sessionId;
  const resolvedTeamId = (isSupabaseConfigured && activeCloudTeamId) ? activeCloudTeamId : teamId;
  const resolvedProblemId = payload.problemId;
  const resolvedAnswer = payload.answer;
  const resolvedSubmissionId =
    payload.submissionId ||
    (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `sub_${Date.now()}`);

  if (isSupabaseConfigured && supabase) {
    if (!resolvedProblemId || !resolvedAnswer) {
      throw new Error('Problem ID and answer are required for score submission.');
    }

    const { data, error } = await supabase.rpc('submit_classroom_score', {
      p_session_id: resolvedSessionId,
      p_team_id: resolvedTeamId,
      p_problem_id: resolvedProblemId,
      p_answer: resolvedAnswer,
      p_submission_id: resolvedSubmissionId,
      p_attempt_id: payload.attemptId,
    });

    if (error || !data || !data.success) {
      throw new Error(data?.error || error?.message || 'Score submission rejected by server.');
    }

    // Try refreshing authoritative session state; if refresh fails, do NOT fail the score operation
    let updated: ClassroomSession | null = null;
    let sessionRefreshFailed = false;

    try {
      updated = await getAuthoritativeSession(resolvedSessionId);
      if (updated) {
        broadcastSessionUpdate(updated);
      } else {
        sessionRefreshFailed = true;
      }
    } catch (refreshErr) {
      console.warn('Session refresh failed after successful score submission:', refreshErr);
      sessionRefreshFailed = true;
    }

    const baseSession: ClassroomSession = updated || getActiveSession() || {
      id: resolvedSessionId,
      code: 'CLOUD',
      title: 'Classroom Session',
      hostId: 'system',
      hostName: 'Teacher',
      moduleId: 'classroom',
      moduleName: 'Classroom Module',
      mode: 'team-battle',
      difficulty: 'standard',
      status: 'active',
      durationMinutes: 15,
      challengeGoalTarget: 20,
      challengeGoalProgress: Number(data.challengeGoalProgress ?? 0),
      createdAt: new Date().toISOString(),
      teams: {
        alpha: { id: 'alpha', name: 'Team Alpha', color: '#F87171', score: Number(data.teamScore ?? 0), accuracy: Number(data.teamAccuracy ?? 100), completedChallenges: 0, membersCount: 0 },
        beta: { id: 'beta', name: 'Team Beta', color: '#38BDF8', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
        gamma: { id: 'gamma', name: 'Team Gamma', color: '#06D6A0', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
        delta: { id: 'delta', name: 'Team Delta', color: '#FFD166', score: 0, accuracy: 100, completedChallenges: 0, membersCount: 0 },
      },
      participants: [],
    };

    return {
      ...baseSession,
      lastIsCorrect: Boolean(data.isCorrect),
      lastPointsAwarded: Number(data.pointsAwarded ?? 0),
      lastXpAwarded: Number(data.xpAwarded ?? 0),
      attemptId: payload.attemptId,
      sessionRefreshFailed,
    };
  }

  if (isDevFallback) {
    const spec = DEV_PROBLEM_ANSWERS[resolvedProblemId];
    const isCorrect = spec
      ? resolvedAnswer.trim().toLowerCase() === spec.answer.trim().toLowerCase()
      : false;
    const points = isCorrect && spec ? spec.points : 0;

    const current = getActiveSession();
    if (!current) throw new Error('No active session.');

    const team = current.teams[teamId];
    if (team) {
      if (isCorrect) {
        team.score += points;
        team.completedChallenges += 1;
        current.challengeGoalProgress += 1;
      }
      const total = team.completedChallenges + (isCorrect ? 0 : 1);
      team.accuracy = Math.round((team.completedChallenges / Math.max(1, total)) * 100);
    }

    if (participantId) {
      const part = current.participants.find((p) => p.id === participantId);
      if (part) {
        if (isCorrect) part.individualScore += points;
        part.answersSubmitted += 1;
        part.accuracyPct = Math.round((part.individualScore / Math.max(1, part.answersSubmitted * points)) * 100);
      }
    }

    broadcastSessionUpdate(current);
    return {
      ...current,
      lastIsCorrect: isCorrect,
      lastPointsAwarded: points,
      lastXpAwarded: points,
      attemptId: payload.attemptId,
    };
  }

  throw new Error('Service unavailable: Score cannot be submitted.');
};

/**
 * Authoritative session lifecycle transition.
 */
export const updateSessionStatus = async (
  status: 'lobby' | 'active' | 'completed',
  sessionId?: string
): Promise<ClassroomSession> => {
  if (isSupabaseConfigured && supabase) {
    if (!sessionId) throw new Error('Session ID required.');

    const { data: success, error } = await supabase.rpc('update_classroom_session_lifecycle', {
      p_session_id: sessionId,
      p_new_status: status,
    });

    if (error || !success) {
      throw new Error(`Failed to update session state: ${error?.message || 'Unauthorized action'}`);
    }

    const updated = await getAuthoritativeSession(sessionId);
    if (updated) {
      broadcastSessionUpdate(updated);
      return updated;
    }
  }

  if (isDevFallback) {
    const current = getActiveSession();
    if (!current) throw new Error('No active session.');
    current.status = status;
    broadcastSessionUpdate(current);
    return current;
  }

  throw new Error('Service unavailable: Cannot update session status.');
};

export interface SessionProblemItem {
  problemId: string;
  moduleId: string;
  title: string;
  points: number;
  maxAttempts: number;
  attemptTtlMinutes: number;
  eligibilityMode: string;
  isAssigned: boolean;
  matchesSessionModule: boolean;
}

export const setParticipantReady = async (
  sessionId: string,
  isReady: boolean
): Promise<ClassroomSession> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('set_participant_ready', {
      p_session_id: sessionId,
      p_is_ready: isReady,
    });
    if (error || !success) {
      throw new Error(`Failed to update ready state: ${error?.message || 'Unauthorized'}`);
    }
    const updated = await getAuthoritativeSession(sessionId);
    if (!updated) throw new Error('Ready status saved, but session refresh failed.');
    broadcastSessionUpdate(updated);
    return updated;
  }

  if (isDevFallback) {
    const current = getActiveSession();
    if (!current || current.id !== sessionId) throw new Error('No active dev session.');
    if (current.participants.length > 0) {
      current.participants[current.participants.length - 1].isReady = isReady;
    }
    broadcastSessionUpdate(current);
    return current;
  }

  throw new Error('Service unavailable: Cannot update ready status.');
};

export const updateParticipantDisplay = async (
  sessionId: string,
  displayName: string,
  avatar: string
): Promise<ClassroomSession> => {
  const cleanName = displayName.trim();
  if (!cleanName) throw new Error('Display name cannot be empty.');

  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('update_participant_display', {
      p_session_id: sessionId,
      p_display_name: cleanName,
      p_avatar: avatar || '🚀',
    });
    if (error || !success) {
      throw new Error(`Failed to update participant profile: ${error?.message || 'Unauthorized'}`);
    }
    const updated = await getAuthoritativeSession(sessionId);
    if (!updated) throw new Error('Display updated, but session refresh failed.');
    broadcastSessionUpdate(updated);
    return updated;
  }

  if (isDevFallback) {
    const current = getActiveSession();
    if (!current || current.id !== sessionId) throw new Error('No active dev session.');
    if (current.participants.length > 0) {
      current.participants[current.participants.length - 1].displayName = cleanName;
      current.participants[current.participants.length - 1].avatar = avatar || '🚀';
    }
    broadcastSessionUpdate(current);
    return current;
  }

  throw new Error('Service unavailable: Cannot update participant display.');
};

export const createTeacherClassroom = async (
  name: string,
  grade: string,
  schoolName?: string
): Promise<{ id: string; name: string; grade: string; schoolName?: string }> => {
  const cleanName = name.trim();
  const cleanGrade = grade.trim();
  if (cleanName.length < 2) throw new Error('Classroom name must be at least 2 characters.');
  if (!cleanGrade) throw new Error('Classroom grade is required.');

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('teacher_create_classroom', {
      p_name: cleanName,
      p_grade: cleanGrade,
      p_school_name: schoolName?.trim() || null,
    });
    if (error || !data?.success || !data.classroom) {
      throw new Error(`Failed to create classroom: ${error?.message || 'Unauthorized action'}`);
    }
    return data.classroom;
  }

  if (isDevFallback) {
    return {
      id: `cls_dev_${Date.now()}`,
      name: cleanName,
      grade: cleanGrade,
      schoolName: schoolName?.trim() || 'Govt. Mizo High School, Aizawl',
    };
  }

  throw new Error('Service unavailable: Cannot create classroom.');
};

export const getSessionProblemsForTeacher = async (
  sessionId: string
): Promise<SessionProblemItem[]> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('teacher_get_session_problems', {
      p_session_id: sessionId,
    });
    if (error || !data?.success) {
      throw new Error(`Failed to load session problems: ${error?.message || 'Unauthorized action'}`);
    }
    return Array.isArray(data.problems) ? data.problems : [];
  }

  if (isDevFallback) {
    return Object.entries(DEV_PROBLEM_ANSWERS).map(([id, spec]) => ({
      problemId: id,
      moduleId: id.startsWith('fraction') ? 'fraction-zirna'
        : id.startsWith('grid') ? 'fraction-grid'
        : id.startsWith('symmetry') ? 'symmetry-match'
        : id.startsWith('optics') ? 'optics-lab'
        : id.startsWith('abacus') ? 'abacus-math'
        : id.startsWith('coord') ? 'coordinate-defense'
        : 'number-line-cruiser',
      title: `Challenge: ${id}`,
      points: spec.points,
      maxAttempts: 3,
      attemptTtlMinutes: 30,
      eligibilityMode: 'classroom',
      isAssigned: true,
      matchesSessionModule: true,
    }));
  }

  throw new Error('Service unavailable: Cannot load session problems.');
};

export const setSessionProblemAssignment = async (
  sessionId: string,
  problemId: string,
  assigned: boolean,
  maxAttempts?: number
): Promise<void> => {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('teacher_set_session_problem_assignment', {
      p_session_id: sessionId,
      p_problem_id: problemId,
      p_assigned: assigned,
      p_max_attempts: maxAttempts ?? null,
    });
    if (error || !data?.success) {
      throw new Error(`Failed to update session assignment: ${error?.message || 'Unauthorized action'}`);
    }
    return;
  }

  if (isDevFallback) {
    return;
  }

  throw new Error('Service unavailable: Cannot modify session assignments.');
};

export const removeSessionParticipant = async (
  sessionId: string,
  participantId: string
): Promise<ClassroomSession> => {
  if (isSupabaseConfigured && supabase) {
    const { data: success, error } = await supabase.rpc('teacher_remove_session_participant', {
      p_session_id: sessionId,
      p_participant_id: participantId,
    });
    if (error || !success) {
      throw new Error(`Failed to remove participant: ${error?.message || 'Unauthorized action'}`);
    }
    const updated = await getAuthoritativeSession(sessionId);
    if (!updated) throw new Error('Participant removed, but session refresh failed.');
    broadcastSessionUpdate(updated);
    return updated;
  }

  if (isDevFallback) {
    const current = getActiveSession();
    if (!current || current.id !== sessionId) throw new Error('No active session.');
    current.participants = current.participants.filter((p) => p.id !== participantId);
    broadcastSessionUpdate(current);
    return current;
  }

  throw new Error('Service unavailable: Cannot remove participant.');
};
