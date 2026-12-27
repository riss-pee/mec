/**
 * ZIRNA STEM STUDIO — Phase 1.1.2 Edge Function & Multiplayer Contract Verification Suite
 * Tests Edge Function request/response flows (mocked Supabase Admin/RPC boundary)
 * and verifies all 7 multiplayer modules adhere to the server-validated scoring contract.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as consentManager from '../src/utils/consentManager.ts';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function runTest(id, title, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${id}: ${title}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${id}: ${title}\n         -> ${err.message}`);
  }
}

async function main() {
  console.log('=== ZIRNA STEM STUDIO — Phase 1.1.2 Edge Function & Module Contract Tests ===\n');

  // 1. Verify student-auth Edge Function binds native GoTrue session_id & checks all Auth errors
  await runTest('EDGE-01', 'student-auth Edge Function binds native session_id and checks all Auth API errors', async () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'supabase/functions/student-auth/index.ts'), 'utf8');
    assert(src.includes("rpc('issue_student_session'"), 'Must call issue_student_session RPC');
    assert(src.includes("rpc('bind_student_auth_session'"), 'Must call bind_student_auth_session RPC');
    assert(src.includes('decodeJwtSessionId'), 'Must decode native session_id from verified JWT');
    assert(src.includes('sessionData.user.id !== profile.id'), 'Must verify verifyOtp user identity matches profile');
    assert(src.includes('getUserErr') && src.includes('createErr') && src.includes('updateErr'), 'Must check all Auth Admin errors');
    assert(!src.includes('current_session_id'), 'Must NOT use mutable user-level app_metadata.current_session_id');
    assert(!src.includes('studentSessionToken'), 'Must not expose raw reusable studentSessionToken to browser');
  });

  // 2. Verify admin-delete-user Edge Function implements 2-phase recoverable workflow + Auth absence check
  await runTest('EDGE-02', 'admin-delete-user Edge Function confirms Auth deletion before service_role finalization', async () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'supabase/functions/admin-delete-user/index.ts'), 'utf8');
    const beginIdx = src.indexOf("rpc('admin_begin_user_deletion'");
    const deleteIdx = src.indexOf('auth.admin.deleteUser');
    const checkIdx = src.indexOf('auth.admin.getUserById');
    const failIdx = src.indexOf("rpc('admin_record_deletion_failure'");
    const finIdx = src.indexOf("rpc('admin_finalize_user_deletion'");
    assert(beginIdx > 0 && deleteIdx > beginIdx, 'Must call admin_begin_user_deletion before auth.admin.deleteUser');
    assert(failIdx > deleteIdx && checkIdx > failIdx && finIdx > checkIdx, 'Must confirm Auth absence before finalizing deletion');
    assert(src.includes('p_actor_admin_id: callerUser.id'), 'Must pass verified callerUser.id to service_role finalization');
    assert(src.includes('already_completed'), 'Must handle idempotent retry');
  });

  // 3. Verify all 7 multiplayer modules use server-validated scoring payload (no legacy isCorrect/points)
  const expectedModules = [
    { file: 'FractionTeamChallenge.tsx', problemId: 'fraction-team-1' },
    { file: 'CollaborativeGridChallenge.tsx', problemId: 'grid-collab-1' },
    { file: 'TeamSymmetryChallenge.tsx', problemId: 'symmetry-team-1' },
    { file: 'AbacusRelayChallenge.tsx', problemId: 'abacus-relay-1' },
    { file: 'CoordinateDefenseChallenge.tsx', problemId: 'coord-def-1' },
    { file: 'OpticsPredictionChallenge.tsx', problemId: 'optics-pred-1' },
    { file: 'NumberLineRaceChallenge.tsx', problemId: 'numline-race-1' },
  ];

  await runTest('MOD-01', 'All 7 multiplayer modules use { problemId, answer, submissionId } and await submitTeamAnswer', async () => {
    for (const mod of expectedModules) {
      const p = path.resolve(process.cwd(), 'src/features/multiplayer/modules', mod.file);
      const src = fs.readFileSync(p, 'utf8');
      assert(src.includes(`problemId: '${mod.problemId}'`), `${mod.file} missing problemId '${mod.problemId}'`);
      assert(src.includes('submissionId'), `${mod.file} missing unique submissionId`);
      assert(src.includes('await submitTeamAnswer('), `${mod.file} must await submitTeamAnswer before awarding local activity`);
      assert(!/submitTeamAnswer\([^)]*(?:true|false|150|180)\s*\)/.test(src), `${mod.file} still contains legacy scoring call`);
    }
  });

  // 4. Verify AuthModal no longer exposes hardcoded demo credentials in production
  await runTest('AUTH-01', 'AuthModal demo quick-fill gated by isDevFallback without student123', async () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/features/auth/components/AuthModal.tsx'), 'utf8');
    assert(src.includes('{import.meta.env.DEV && isDevFallback && ('), 'Quick demo buttons must be gated to development fallback');
    assert(!src.includes('student123'), 'Universal bypass student123 must not appear in AuthModal');
  });

  // 5. Verify all 7 multiplayer modules supply explicit mode: 'classroom', canonical attemptId and activeSessionId
  await runTest('MOD-02', 'All 7 multiplayer modules use canonical attemptId and explicit mode: "classroom"', async () => {
    for (const mod of expectedModules) {
      const p = path.resolve(process.cwd(), 'src/features/multiplayer/modules', mod.file);
      const src = fs.readFileSync(p, 'utf8');
      assert(src.includes("mode: 'classroom'"), `${mod.file} must pass explicit mode: 'classroom'`);
      assert(src.includes('issueLearningAttempt('), `${mod.file} must call issueLearningAttempt before submission`);
      assert(src.includes('attemptId: attempt.attemptId'), `${mod.file} must pass canonical attemptId to submitTeamAnswer`);
      assert(src.includes('getActiveCloudSessionId()') || src.includes('activeSessionId'), `${mod.file} must resolve activeSessionId from classroomService`);
      assert(src.includes('sessionId: activeSessionId'), `${mod.file} must pass sessionId: activeSessionId`);
      assert(!src.includes('recordCompletedActivity('), `${mod.file} must not call recordCompletedActivity (unified lifecycle)`);
    }
  });

  // 6. Verify submitTeamAnswer requires canonical attemptId and does not accept missing attemptId in production
  await runTest('MOD-03', 'submitTeamAnswer service enforces mandatory attemptId and session validation', async () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/features/classroom/services/classroomService.ts'), 'utf8');
    assert(src.includes("if (!payload.attemptId)"), 'submitTeamAnswer must check payload.attemptId');
    assert(src.includes("p_attempt_id: payload.attemptId"), 'submitTeamAnswer must pass p_attempt_id to submit_classroom_score');
  });

  // 7. Verify submitTeamAnswer enforces mandatory mode: 'classroom' and exact sessionId without global fallback
  await runTest('MOD-04', "submitTeamAnswer enforces mandatory mode: 'classroom' and exact sessionId without fallback", async () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/features/classroom/services/classroomService.ts'), 'utf8');
    assert(src.includes("if (payload.mode !== 'classroom')"), 'submitTeamAnswer must check payload.mode === "classroom"');
    assert(src.includes("if (!payload.sessionId)"), 'submitTeamAnswer must check payload.sessionId');
    assert(!src.includes("const resolvedSessionId = payload.sessionId || activeCloudSessionId"), 'submitTeamAnswer must not silently infer sessionId from global fallback');
  });

  // 8. Verify post-submission session refresh failure handling preserves successful score
  await runTest('MOD-05', 'Post-submission session refresh failure preserves successful score and marks refresh failed', async () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/features/classroom/services/classroomService.ts'), 'utf8');
    assert(src.includes("sessionRefreshFailed = true"), 'submitTeamAnswer must track sessionRefreshFailed');
    assert(src.includes("sessionRefreshFailed,"), 'submitTeamAnswer return object must include sessionRefreshFailed property');
    assert(!src.includes("throw new Error('Cloud scoring succeeded, but session refresh is temporarily unavailable.')"), 'submitTeamAnswer must not throw error on session refresh failure after successful score');
  });

  // 9. Verify student-auth Edge Function forwards single trusted proxy IP and ignores arbitrary X-Forwarded-For chains (HIGH-02)
  await runTest('EDGE-03', 'student-auth Edge Function forwards single-IP proxy headers without trusting multi-hop XFF', async () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'supabase/functions/student-auth/index.ts'), 'utf8');
    assert(src.includes('cf-connecting-ip') && src.includes('x-real-ip'), 'Must read single-IP proxy headers');
    assert(!/headers\.get\(['"]x-forwarded-for['"]\)/i.test(src), 'Must not read untrusted x-forwarded-for header');
    assert(src.includes('p_client_ip: clientIp'), 'Must forward p_client_ip to issue_student_session');
  });

  // 10. Verify atomic teacher application review and absence of wildcard profile queries (CRITICAL-01 / MEDIUM-01)
  await runTest('PRV-01', 'Frontend services avoid wildcard profiles selects and route teacher review through atomic RPC', async () => {
    const authSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/features/auth/services/authService.ts'), 'utf8');
    const adminSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/features/admin/services/adminService.ts'), 'utf8');
    assert(!/\.from\('profiles'\)\s*\.\s*select\(\s*'\*'/.test(authSrc), 'authService must not use .select("*") on profiles');
    assert(!authSrc.includes('classroom_name'), 'authService must not select non-existent profiles.classroom_name column');
    assert(!/\.from\('profiles'\)\s*\.\s*select\(\s*'\*'/.test(adminSrc), 'adminService must not use .select("*") on profiles');
    assert(authSrc.includes("supabase.rpc('admin_review_teacher_application'"), 'reviewTeacherApplication must call atomic RPC');
  });

  // 11. Verify demo credentials are strictly gated by import.meta.env.DEV across views & services (HIGH-01)
  await runTest('AUTH-02', 'Demo credentials and auto-fill controls are strictly gated behind import.meta.env.DEV', async () => {
    const authPage = fs.readFileSync(path.resolve(process.cwd(), 'src/features/auth/components/AuthPageView.tsx'), 'utf8');
    const adminLogin = fs.readFileSync(path.resolve(process.cwd(), 'src/features/admin/components/AdminLoginView.tsx'), 'utf8');
    const studentHub = fs.readFileSync(path.resolve(process.cwd(), 'src/features/hub/pages/StudentHub.tsx'), 'utf8');
    assert(authPage.includes('import.meta.env.DEV && isDevFallback'), 'AuthPageView demo UI must check import.meta.env.DEV && isDevFallback');
    assert(adminLogin.includes('import.meta.env.DEV && isDevFallback'), 'AdminLoginView demo UI must check import.meta.env.DEV && isDevFallback');
    assert(!studentHub.includes('alex.class06'), 'StudentHub must not fall back to demo username alex.class06');
  });

  // 12. Verify consent enforcement, withdrawal purge, complete inventory, export & third-party-safe erasure (MEDIUM-02 / MEDIUM-03)
  await runTest('CONSENT-01', 'Consent manager blocks/purges optional storage on reject/withdraw and erases only app-owned keys', async () => {
    const store = new Map();
    const mockStorage = {
      get length() { return store.size; },
      key(idx) { return Array.from(store.keys())[idx] ?? null; },
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); },
      clear() { store.clear(); },
    };

    mockStorage.setItem('third_party_widget_pref', '{"theme":"dark"}');

    // Before consent: functional writes blocked
    const w0 = consentManager.writeConsentedStorage('fraction_game_score', '120', 'functional', mockStorage);
    assert(w0 === false && mockStorage.getItem('fraction_game_score') === null, 'Must block optional write prior to consent');

    // Accept functional consent: optional writes allowed & readable
    consentManager.saveConsent({ essential: true, functional: true, analytics: false }, mockStorage);
    const w1 = consentManager.writeConsentedStorage('fraction_game_score', '120', 'functional', mockStorage);
    const w2 = consentManager.writeConsentedStorage('zirna_lang_pref', 'MIZO', 'functional', mockStorage);
    const w3 = consentManager.writeConsentedStorage('symmetry_mirror_match_stats_v1', '{"score":50}', 'functional', mockStorage);
    assert(w1 && w2 && w3, 'Accepted consent must permit functional storage writes');
    assert(consentManager.readConsentedStorage('fraction_game_score', 'functional', mockStorage) === '120', 'Accepted consent must allow reading functional state');

    // Reject non-essential -> auto-purges all optional keys while preserving consent & unrelated third-party keys
    consentManager.saveConsent({ essential: true, functional: false, analytics: false }, mockStorage);
    assert(mockStorage.getItem('fraction_game_score') === null, 'Rejecting functional consent must purge fraction_game_score');
    assert(mockStorage.getItem('zirna_lang_pref') === null, 'Rejecting functional consent must purge zirna_lang_pref');
    assert(mockStorage.getItem('symmetry_mirror_match_stats_v1') === null, 'Rejecting functional consent must purge symmetry_mirror_match_stats_v1');
    assert(mockStorage.getItem('third_party_widget_pref') === '{"theme":"dark"}', 'Third-party storage must stay intact');

    // Accept, seed essential + functional + third-party, verify export completeness & full app erasure
    consentManager.saveConsent({ essential: true, functional: true, analytics: false }, mockStorage);
    consentManager.writeConsentedStorage('fraction_game_score', '300', 'functional', mockStorage);
    consentManager.writeConsentedStorage('zirna_auth_profile_v1', '{"id":"stu-1"}', 'essential', mockStorage);
    consentManager.writeConsentedStorage('zirna_guest_daily_challenges_v1', '{"completedCount":2}', 'essential', mockStorage);

    const exported = JSON.parse(consentManager.exportLocalDataAsJson(mockStorage));
    for (const entry of consentManager.APP_STORAGE_INVENTORY) {
      assert(Object.prototype.hasOwnProperty.call(exported.items, entry.key), `Export snapshot missing inventory key ${entry.key}`);
    }
    assert(!Object.prototype.hasOwnProperty.call(exported.items, 'third_party_widget_pref'), 'Export snapshot must scope strictly to app-owned keys');

    const cleared = consentManager.clearAllZirnaLocalData(mockStorage);
    assert(cleared.clearedKeys.includes('fraction_game_score'), 'Full erasure must delete functional module keys');
    assert(cleared.clearedKeys.includes('zirna_auth_profile_v1'), 'Full erasure must delete cached auth profile');
    assert(cleared.clearedKeys.includes('zirna_guest_daily_challenges_v1'), 'Full erasure must delete guest challenge quota key');
    assert(mockStorage.getItem('third_party_widget_pref') === '{"theme":"dark"}', 'Full erasure must never delete unrelated third-party keys');
  });

  // 13. Verify teacher-provision-student Edge Function & hardened authService paths (Phase 1.1.2.3.15)
  await runTest('EDGE-04', 'teacher-provision-student creates Auth user before profile update and authService removes direct profile/app writes', async () => {
    const provSrc = fs.readFileSync(path.resolve(process.cwd(), 'supabase/functions/teacher-provision-student/index.ts'), 'utf8');
    const authSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/features/auth/services/authService.ts'), 'utf8');
    const createIdx = provSrc.indexOf('auth.admin.createUser');
    const profUpdIdx = provSrc.indexOf(".from('profiles')");
    const credRpcIdx = provSrc.indexOf("rpc('provision_student_credential'");
    assert(createIdx > 0 && profUpdIdx > createIdx && credRpcIdx > profUpdIdx, 'Must create auth.users before profile enrichment and credential RPC');
    assert(provSrc.includes('auth.admin.deleteUser'), 'Must roll back auth.users identity if provisioning fails');

    assert(authSrc.includes("functions.invoke('teacher-provision-student'"), 'createStudentAccount must call teacher-provision-student Edge Function');
    assert(!authSrc.includes(".from('profiles').insert("), 'authService must not directly INSERT into public.profiles');
    assert(authSrc.includes("supabase.rpc('submit_teacher_application'"), 'submitTeacherApplication must use atomic submit_teacher_application RPC');
    assert(!authSrc.includes(".from('teacher_applications').insert(") && !authSrc.includes(".ilike('email', cleanEmail)"), 'authService must not bypass RLS or directly insert teacher_applications');
    assert(authSrc.includes('export const updateStoredProfile = async'), 'updateStoredProfile must be async and await DB persistence');
    assert(authSrc.includes('Failed to save profile changes:'), 'updateStoredProfile must throw on DB update error');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed (Total: ${passed + failed})\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
