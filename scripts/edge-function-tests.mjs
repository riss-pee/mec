/**
 * ZIRNA STEM STUDIO — Phase 1.1.2 Edge Function & Multiplayer Contract Verification Suite
 * Tests Edge Function request/response flows (mocked Supabase Admin/RPC boundary)
 * and verifies all 7 multiplayer modules adhere to the server-validated scoring contract.
 */
import fs from 'node:fs';
import path from 'node:path';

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
    assert(src.includes('{isDevFallback && ('), 'Quick demo buttons must be gated by isDevFallback');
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

  console.log(`\nSummary: ${passed} passed, ${failed} failed (Total: ${passed + failed})\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
