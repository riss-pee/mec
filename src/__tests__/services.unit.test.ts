import { describe, it, expect, vi, beforeEach } from 'vitest';
import { enTranslations } from '../i18n/translations/en';
import { mizoTranslations } from '../i18n/translations/mizo';

const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockSignOut = vi.fn();
const mockGetUser = vi.fn();

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: (...args: unknown[]) => mockFrom(...args),
    auth: {
      signOut: (...args: unknown[]) => mockSignOut(...args),
      getUser: (...args: unknown[]) => mockGetUser(...args),
    },
    channel: vi.fn(),
    removeChannel: vi.fn(),
  },
}));

describe('Service Security & Feature Contracts (Mocked Supabase)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        get length() {
          return store.size;
        },
        key: (i: number) => Array.from(store.keys())[i] ?? null,
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, String(v)),
        removeItem: (k: string) => store.delete(k),
        clear: () => store.clear(),
      },
      configurable: true,
    });
  });

  it('adminService.adjustStudentXp rejects out-of-bounds or zero deltas client-side before RPC', async () => {
    const { adjustStudentXp } = await import('../features/admin/services/adminService');
    await expect(adjustStudentXp('stu-1', 0, 'reason')).rejects.toThrow(/non-zero integer/i);
    await expect(adjustStudentXp('stu-1', -501, 'reason')).rejects.toThrow(/between -500 and \+200/i);
    await expect(adjustStudentXp('stu-1', 201, 'reason')).rejects.toThrow(/between -500 and \+200/i);
    await expect(adjustStudentXp('stu-1', 25, '   ')).rejects.toThrow(/reason is required/i);
    expect(mockRpc).not.toHaveBeenCalled();

    mockRpc.mockResolvedValueOnce({ data: true, error: null });
    await adjustStudentXp('stu-1', -100, 'Dispute correction');
    expect(mockRpc).toHaveBeenCalledWith('admin_adjust_student_xp', {
      p_student_id: 'stu-1',
      p_delta: -100,
      p_reason: 'Dispute correction',
    });
  });

  it('adminService.getXpLedgerHealth & runAdminXpReconciliation enforce RPC contract', async () => {
    const { getXpLedgerHealth, runAdminXpReconciliation } = await import('../features/admin/services/adminService');
    mockRpc.mockResolvedValueOnce({
      data: {
        success: true,
        checkedAt: '2026-12-17T00:00:00Z',
        totalStudents: 12,
        totalProfilePoints: 2400,
        totalLedgerPoints: 2400,
        mismatchedCount: 0,
        inSync: true,
        mismatches: [],
      },
      error: null,
    });

    const health = await getXpLedgerHealth();
    expect(health.inSync).toBe(true);
    expect(health.totalProfilePoints).toBe(2400);

    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'Access Denied' } });
    await expect(runAdminXpReconciliation()).rejects.toThrow(/Access Denied/i);
  });

  it('authService.revokeAllMyStudentSessions revokes all DB sessions and clears local profile', async () => {
    const { revokeAllMyStudentSessions } = await import('../features/auth/services/authService');
    localStorage.setItem('zirna_auth_profile_v1', '{"id":"stu-1"}');
    mockRpc.mockResolvedValueOnce({ data: true, error: null });
    mockSignOut.mockResolvedValueOnce({ error: null });

    await revokeAllMyStudentSessions();
    expect(mockRpc).toHaveBeenCalledWith('revoke_all_my_student_sessions');
    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'global' });
    expect(localStorage.getItem('zirna_auth_profile_v1')).toBeNull();
  });

  it('authService offline team storage throws outside dev fallback (no silent no-op)', async () => {
    const { createTeam, moveStudentToTeam } = await import('../features/auth/services/authService');
    expect(() => createTeam('Alpha', 'cls-1')).toThrow(/disabled in connected mode/i);
    expect(() => moveStudentToTeam('stu-1', 'team-1')).toThrow(/disabled in connected mode/i);
  });

  it('classroomService enforces canonical attemptId & classroom mode and routes host assignment RPCs', async () => {
    const {
      submitTeamAnswer,
      setSessionProblemAssignment,
      removeSessionParticipant,
      createTeacherClassroom,
    } = await import('../features/classroom/services/classroomService');

    await expect(
      submitTeamAnswer('alpha', {
        problemId: 'fraction-team-1',
        answer: '4:1',
        sessionId: 'sess-1',
        attemptId: '',
        mode: 'classroom',
      })
    ).rejects.toThrow(/Canonical learning attempt ID is required/i);

    mockRpc.mockResolvedValueOnce({ data: { success: true }, error: null });
    await setSessionProblemAssignment('sess-1', 'fraction-team-1', true, 2);
    expect(mockRpc).toHaveBeenCalledWith('teacher_set_session_problem_assignment', {
      p_session_id: 'sess-1',
      p_problem_id: 'fraction-team-1',
      p_assigned: true,
      p_max_attempts: 2,
    });

    mockRpc.mockResolvedValueOnce({ data: { success: true, classroom: { id: 'c1', name: '7A', grade: 'Class 7' } }, error: null });
    const created = await createTeacherClassroom('7A', 'Class 7');
    expect(created.name).toBe('7A');

    mockRpc.mockResolvedValueOnce({ data: false, error: { message: 'Unauthorized' } });
    await expect(removeSessionParticipant('sess-1', 'part-1')).rejects.toThrow(/Unauthorized/i);
  });

  it('progressService.issueLearningAttempt notifies subscribed AttemptStatusHud listeners', async () => {
    const { issueLearningAttempt, subscribeToAttemptUpdates } = await import(
      '../features/dashboard/services/progressService'
    );
    const received: Array<{ attemptNumber: number; maxAttempts?: number; mode: string }> = [];
    const unsub = subscribeToAttemptUpdates((snap) => received.push(snap));

    mockRpc.mockResolvedValueOnce({
      data: {
        success: true,
        attemptId: 'att-123',
        expiresAt: '2026-12-17T06:30:00Z',
        attemptNumber: 2,
        maxAttempts: 3,
        mode: 'solo',
      },
      error: null,
    });

    const att = await issueLearningAttempt('fraction-zirna', 'fraction-solo-1', 'solo', null);
    unsub();

    expect(att.attemptNumber).toBe(2);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ attemptNumber: 2, maxAttempts: 3, mode: 'solo' });
  });

  it('i18n English and Mizo translation dictionaries define matching top-level & nested keys', () => {
    expect(Object.keys(mizoTranslations).sort()).toEqual(Object.keys(enTranslations).sort());
    expect(Object.keys(mizoTranslations.dashNav).sort()).toEqual(Object.keys(enTranslations.dashNav).sort());
    expect(Object.keys(mizoTranslations.arena).sort()).toEqual(Object.keys(enTranslations.arena).sort());
    expect(Object.keys(mizoTranslations.attemptHud).sort()).toEqual(Object.keys(enTranslations.attemptHud).sort());
  });
});
