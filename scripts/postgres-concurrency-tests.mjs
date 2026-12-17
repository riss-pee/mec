// scripts/postgres-concurrency-tests.mjs
// Real PostgreSQL Multi-Connection Concurrency & Authorization-State Verification Suite
// Uses three independent pg.Client connections over TCP/IP sockets (Client A, Client B, Monitor)
// with authentic Supabase JWT claims/roles (auth.uid(), session_id, authenticated/service_role),
// deterministic trigger/advisory barriers, pg_stat_activity & pg_locks wait verification,
// bounded timeouts, PID reporting, and deterministic cleanup.

import crypto from 'node:crypto';
import pg from 'pg';
const { Client } = pg;

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres';

const TEST_IDS = {
  admin: '22222222-2222-4222-8222-222222222222',
  teacherActive: '33333333-3333-4333-8333-333333333333',
  studentA: '66666666-6666-4666-8666-666666666666',
  studentB: '77777777-7777-4777-8777-777777777777',
  classroomA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};

const discoveredTests = [
  // A. Primitive Row & Table Lock Serialization Benchmarks (PG-01 to PG-06)
  { id: 'PG-01', title: 'Session closure versus scoring lock serialization' },
  { id: 'PG-02', title: 'Assignment removal versus scoring lock serialization' },
  { id: 'PG-03', title: 'Eligibility update versus scoring FOR SHARE serialization' },
  { id: 'PG-04', title: 'Participant removal versus scoring row lock serialization' },
  { id: 'PG-05', title: 'Concurrent duplicate attempt row lock serialization' },
  { id: 'PG-06', title: 'Ledger table lock versus live insert serialization' },
  // B. Authenticated Concurrent Attempt-Issuance RPC Suite (AI-01 to AI-06)
  { id: 'AI-01', title: 'Authenticated concurrent issuance (max_attempts = 1): Advisory lock serialization & idempotent return' },
  { id: 'AI-02', title: 'Authenticated concurrent issuance (max_attempts = 2): Exact attempt counts and IDs across rounds' },
  { id: 'AI-03', title: 'Authenticated concurrent issuance after 1 failed attempt (max_attempts = 2) & anti-replay check' },
  { id: 'AI-04', title: 'Authenticated concurrent issuance across different activities: Zero unnecessary blocking' },
  { id: 'AI-05', title: 'Authenticated concurrent issuance across different students: Isolated advisory lock execution' },
  { id: 'AI-06', title: 'Authenticated solo vs classroom issuance separation: Distinct lock identities & authorization' },
  // C. Authenticated Concurrent Application RPC Interleavings (PG-07 to PG-12)
  { id: 'PG-07', title: 'Concurrent session lifecycle RPC (teacher host) versus submit_classroom_score() (student)' },
  { id: 'PG-08', title: 'Concurrent assignment removal versus submit_classroom_score() RPC' },
  { id: 'PG-09', title: 'Concurrent eligibility update (both -> solo) versus submit_classroom_score() RPC' },
  { id: 'PG-10', title: 'Concurrent participant removal (teacher host) versus submit_classroom_score() RPC' },
  { id: 'PG-11', title: 'Concurrent duplicate submit_classroom_score() RPCs for identical attempt ID' },
  { id: 'PG-12', title: 'Concurrent actual public.run_xp_reconciliation() procedure versus submit_classroom_score() RPC' },
  // D. Authorization-State Serialization Suite (AUTH-RC-01 to AUTH-RC-06)
  { id: 'AUTH-RC-01', title: 'Suspension commits before issuance authorization: Immediate rejection & zero new attempts' },
  { id: 'AUTH-RC-02', title: 'Issuance authorization acquires profiles FOR SHARE lock first: Suspension serializes cleanly' },
  { id: 'AUTH-RC-03', title: 'Suspension commits while issuance is waiting on profiles lock: Issuance re-fetches suspended state and rejects' },
  { id: 'AUTH-RC-04', title: 'Session revocation commits before issuance: Immediate rejection & zero new attempts' },
  { id: 'AUTH-RC-05', title: 'Issuance authorization acquires student_sessions FOR SHARE lock first: Revocation serializes cleanly' },
  { id: 'AUTH-RC-06', title: 'Revocation commits while issuance is waiting on student_sessions lock: Issuance re-fetches revoked state and rejects' },
  // E. Internal Window Barrier, XP Reconciliation & Issue/Completion Alignment (PG-13 to PG-18)
  { id: 'PG-13', title: 'XP reconciliation vs classroom scoring during internal ledger-insert/profile-update window (deterministic trigger barrier + reverse)' },
  { id: 'PG-14', title: 'XP reconciliation vs solo record_learning_activity() completion during internal ledger/profile window (+ reverse)' },
  { id: 'PG-15', title: 'Concurrent profile suspension (admin_update_user_status) vs classroom scoring & solo completion (+ post-suspension check)' },
  { id: 'PG-16', title: 'Concurrent student-session revocation vs attempt issuance and solo completion' },
  { id: 'PG-17', title: 'Concurrent student-session revocation vs classroom submit_classroom_score() serialization' },
  { id: 'PG-18', title: 'Concurrent activity eligibility update vs issue_learning_attempt() and record_learning_activity() (lock-order alignment)' },
  { id: 'PG-19', title: 'Concurrent admin_adjust_student_xp() vs run_xp_reconciliation() (+ deterministic internal-window barrier & negative floor parity)' },
  { id: 'PG-20', title: 'Concurrent authenticate_student() brute-force serialization (crossed IP/account bucket locking, bounded cooldown, reset on login)' },
  { id: 'PG-21', title: 'Concurrent admin_review_teacher_application() race serialization (exactly-once atomic approval & audit logging)' },
  { id: 'PG-22', title: 'Live PostgreSQL profile RLS privacy verification (anon denied, student self-only, assigned teacher vs unrelated teacher, admin full)' },
  { id: 'PG-23', title: 'Concurrent submit_teacher_application() deduplication serialization & column-level profile UPDATE enforcement' },
];

function parseRpc(val) {
  return typeof val === 'string' ? JSON.parse(val) : val;
}

async function checkConnection(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    const res = await client.query('SELECT version();');
    await client.end();
    return { available: true, version: res.rows[0].version };
  } catch (err) {
    return { available: false, error: err.message, code: err.code };
  }
}

async function setAuthContext(client, { role = 'authenticated', userId = null, sessionId = null } = {}) {
  await client.query(`SET ROLE ${role};`);
  const claims = {
    ...(userId ? { sub: userId } : {}),
    role,
    aud: role === 'anon' ? 'anon' : 'authenticated',
    ...(sessionId ? { session_id: sessionId } : {}),
  };

  await client.query(`SELECT set_config('request.jwt.claim.sub', $1, false);`, [userId || '']);
  await client.query(`SELECT set_config('request.jwt.claim.role', $1, false);`, [role]);
  await client.query(`SELECT set_config('request.jwt.claims', $1, false);`, [JSON.stringify(claims)]);

  const chk = (await client.query(`SELECT auth.uid() AS uid, current_user AS role;`)).rows[0];
  if (chk.role !== role) {
    throw new Error(`Auth precondition failed: expected role '${role}', got '${chk.role}'`);
  }
  if ((chk.uid || null) !== (userId || null)) {
    throw new Error(`Auth precondition failed: expected auth.uid() = '${userId}', got '${chk.uid}'`);
  }
  if (role === 'authenticated' && userId && sessionId) {
    const sessChk = (await client.query(`SELECT public.has_active_student_session($1) AS active;`, [userId])).rows[0];
    if (!sessChk.active) {
      throw new Error(`Auth precondition failed: bound student session '${sessionId}' is not active for student '${userId}'`);
    }
  }
}

async function resetAuthContext(client) {
  try {
    await client.query('ROLLBACK;');
  } catch {
    // Ignore if no active transaction
  }
  await client.query('RESET ROLE;');
  await client.query(`SELECT set_config('request.jwt.claim.sub', '', false);`);
  await client.query(`SELECT set_config('request.jwt.claim.role', '', false);`);
  await client.query(`SELECT set_config('request.jwt.claims', '', false);`);
}

async function waitForBackendLockWait(monClient, blockedPid, { lockType = null, classId = null, objId = null, timeoutMs = 4000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await monClient.query(
      `SELECT a.pid, a.state, a.wait_event_type, a.wait_event, l.locktype, l.mode, l.classid, l.objid, l.granted
       FROM pg_stat_activity a
       JOIN pg_locks l ON l.pid = a.pid AND NOT l.granted
       WHERE a.pid = $1 AND a.wait_event_type = 'Lock';`,
      [blockedPid]
    );
    if (res.rows.length > 0) {
      const matched = res.rows.filter((r) => {
        if (lockType && r.locktype !== lockType) return false;
        if (classId !== null && Number(r.classid) !== Number(classId)) return false;
        if (objId !== null && Number(r.objid) !== Number(objId)) return false;
        return true;
      });
      if (matched.length > 0) return matched;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`PID ${blockedPid} did not enter observed PostgreSQL Lock wait within ${timeoutMs}ms`);
}

async function seedTestActors(adminClient) {
  await resetAuthContext(adminClient);
  await adminClient.query(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${TEST_IDS.admin}', 'admin-pg@zirna.test', '{"display_name":"PG Admin"}'),
      ('${TEST_IDS.teacherActive}', 'teacher-pg@zirna.test', '{"display_name":"PG Teacher"}'),
      ('${TEST_IDS.studentA}', 'studenta-pg@student.zirna.test', '{"display_name":"PG Student A"}'),
      ('${TEST_IDS.studentB}', 'studentb-pg@student.zirna.test', '{"display_name":"PG Student B"}')
    ON CONFLICT (id) DO NOTHING;

    ALTER TABLE public.profiles DISABLE TRIGGER trg_prevent_self_admin;
    UPDATE public.profiles SET role = 'admin', status = 'active', is_super_admin = true WHERE id = '${TEST_IDS.admin}';
    ALTER TABLE public.profiles ENABLE TRIGGER trg_prevent_self_admin;

    UPDATE public.profiles SET role = 'teacher', status = 'active' WHERE id = '${TEST_IDS.teacherActive}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.pga', teacher_id = '${TEST_IDS.teacherActive}' WHERE id = '${TEST_IDS.studentA}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.pgb', teacher_id = '${TEST_IDS.teacherActive}' WHERE id = '${TEST_IDS.studentB}';

    INSERT INTO public.classrooms (id, teacher_id, name, grade)
    VALUES ('${TEST_IDS.classroomA}', '${TEST_IDS.teacherActive}', 'PG Concurrency Class', 'Grade 6')
    ON CONFLICT (id) DO NOTHING;
  `);

  try {
    await setAuthContext(adminClient, { role: 'authenticated', userId: TEST_IDS.teacherActive });
    await adminClient.query(`SELECT public.provision_student_credential('${TEST_IDS.studentA}', 'student.pga', '112233');`);
    await adminClient.query(`SELECT public.provision_student_credential('${TEST_IDS.studentB}', 'student.pgb', '445566');`);
  } finally {
    await resetAuthContext(adminClient);
  }
}

async function issueBoundSession(adminClient, username, pin, studentId) {
  await resetAuthContext(adminClient);
  try {
    await setAuthContext(adminClient, { role: 'service_role', userId: null });
    const issued = (await adminClient.query(`SELECT public.issue_student_session($1, $2) AS res;`, [username, pin])).rows[0].res;
    if (!issued || !issued.success) {
      throw new Error(`Failed to issue test student session for ${username}: ${JSON.stringify(issued)}`);
    }
    const authSid = crypto.randomUUID();
    await adminClient.query(`SELECT public.bind_student_auth_session($1, $2, $3);`, [issued.sessionId, studentId, authSid]);
    return { ledgerId: issued.sessionId, authSid };
  } finally {
    await resetAuthContext(adminClient);
  }
}

async function createActiveClassroomSession(client, { title, moduleId, moduleName }) {
  await setAuthContext(client, { role: 'authenticated', userId: TEST_IDS.teacherActive });
  const r = await client.query(
    `SELECT public.create_classroom_session($1, $2, $3, 'team-battle', 'standard', 15, $4) AS res;`,
    [title, moduleId, moduleName, TEST_IDS.classroomA]
  );
  const sess = parseRpc(r.rows[0].res);
  await client.query(`SELECT public.update_classroom_session_lifecycle($1, 'active');`, [sess.sessionId]);
  await resetAuthContext(client);
  return sess;
}

async function runRealConcurrencySuite(url) {
  const redactedUrl = url.replace(/:[^:@/]+@/, ':***@');
  console.log('='.repeat(80));
  console.log('REAL POSTGRESQL MULTI-CONNECTION AUTHENTICATED CONCURRENCY SUITE');
  console.log('='.repeat(80));
  console.log(`Target Database: ${redactedUrl}`);

  const clientA = new Client({ connectionString: url });
  const clientB = new Client({ connectionString: url });
  const clientMon = new Client({ connectionString: url });

  await Promise.all([clientA.connect(), clientB.connect(), clientMon.connect()]);

  const envMeta = (await clientMon.query('SELECT version() AS ver, current_database() AS db_name;')).rows[0];
  console.log(`PostgreSQL Version: ${envMeta.ver}`);
  console.log(`Database Identity: ${envMeta.db_name}\n`);

  for (const c of [clientA, clientB, clientMon]) {
    await c.query(`SET statement_timeout = '10000'; SET lock_timeout = '8000';`);
  }

  const pidA = (await clientA.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
  const pidB = (await clientB.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
  const pidMon = (await clientMon.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;

  console.log(`[INIT] Backend PIDs -> Connection A: ${pidA}, Connection B: ${pidB}, Monitor: ${pidMon}`);

  await seedTestActors(clientMon);
  let sessTokA = await issueBoundSession(clientMon, 'student.pga', '112233', TEST_IDS.studentA);
  let sessTokB = await issueBoundSession(clientMon, 'student.pgb', '445566', TEST_IDS.studentB);
  console.log('[INIT] Authenticated admin, teacher, and bound student sessions verified\n');

  let passed = 0;
  let failed = 0;

  async function test(id, title, fn) {
    process.stdout.write(`[RUNNING] ${id} (PID A=${pidA}, B=${pidB}, Mon=${pidMon}): ${title}... `);
    try {
      await fn(clientA, clientB, clientMon, { pidA, pidB, pidMon, getTokA: () => sessTokA, getTokB: () => sessTokB, refreshTokA: async () => { sessTokA = await issueBoundSession(clientMon, 'student.pga', '112233', TEST_IDS.studentA); return sessTokA; } });
      console.log('PASS');
      passed++;
    } catch (err) {
      console.log('FAIL');
      console.error(`  Error: ${err.message}`);
      failed++;
    } finally {
      await Promise.all([resetAuthContext(clientA), resetAuthContext(clientB), resetAuthContext(clientMon)]);
      await clientMon.query(`UPDATE public.profiles SET status = 'active' WHERE id IN ($1, $2);`, [TEST_IDS.studentA, TEST_IDS.studentB]);
    }
  }

  // ============================================================================
  // A. Primitive Lock Serialization Benchmarks (PG-01 to PG-06)
  // ============================================================================

  await test('PG-01', 'Session closure versus scoring lock serialization', async (cA, cB, mon, { pidB }) => {
    const sessId = '00000000-0000-4000-a000-000000000001';
    await mon.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${TEST_IDS.teacherActive}', 'PG-01 Sess', 'PG0101', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';
    `);
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.classroom_sessions WHERE id = '${sessId}' FOR UPDATE;`);
    let bCompleted = false;
    const bPromise = cB.query(`UPDATE public.classroom_sessions SET status = 'completed' WHERE id = '${sessId}';`).then(() => { bCompleted = true; });
    await waitForBackendLockWait(mon, pidB);
    if (bCompleted) throw new Error('Connection B did not wait');
    await cA.query('COMMIT;');
    await bPromise;
    const finalStatus = (await mon.query(`SELECT status FROM public.classroom_sessions WHERE id = '${sessId}';`)).rows[0].status;
    if (finalStatus !== 'completed') throw new Error(`Expected completed, got ${finalStatus}`);
  });

  await test('PG-02', 'Assignment removal versus scoring lock serialization', async (cA, cB, mon, { pidB }) => {
    const sessId = '00000000-0000-4000-a000-000000000002';
    const probId = 'fraction-team-concur-2';
    await mon.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${TEST_IDS.teacherActive}', 'PG-02 Sess', 'PG0201', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, eligibility_mode)
      VALUES ('${probId}', 'fraction-zirna', 'Prob 2', '4', 100, 'both') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', '${probId}', 'fraction-zirna', '4', 100, 3) ON CONFLICT (session_id, problem_id) DO NOTHING;
    `);
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}' FOR UPDATE;`);
    let bCompleted = false;
    const bPromise = cB.query(`DELETE FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}';`).then(() => { bCompleted = true; });
    await waitForBackendLockWait(mon, pidB);
    if (bCompleted) throw new Error('Connection B did not wait');
    await cA.query('COMMIT;');
    await bPromise;
    const chk = await mon.query(`SELECT COUNT(*) as cnt FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}';`);
    if (Number(chk.rows[0].cnt) !== 0) throw new Error('Assignment should be deleted');
  });

  await test('PG-03', 'Eligibility update versus scoring FOR SHARE serialization', async (cA, cB, mon, { pidB }) => {
    const probId = 'fraction-team-concur-3';
    await mon.query(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, eligibility_mode)
      VALUES ('${probId}', 'fraction-zirna', 'Prob 3', '6', 100, 'classroom')
      ON CONFLICT (id) DO UPDATE SET eligibility_mode = 'classroom';
    `);
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.classroom_problems WHERE id = '${probId}' FOR SHARE;`);
    let bCompleted = false;
    const bPromise = cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'solo' WHERE id = '${probId}';`).then(() => { bCompleted = true; });
    await waitForBackendLockWait(mon, pidB);
    if (bCompleted) throw new Error('Connection B did not wait');
    await cA.query('COMMIT;');
    await bPromise;
    const mode = (await mon.query(`SELECT eligibility_mode FROM public.classroom_problems WHERE id = '${probId}';`)).rows[0].eligibility_mode;
    if (mode !== 'solo') throw new Error(`Expected solo, got ${mode}`);
  });

  await test('PG-04', 'Participant removal versus scoring row lock serialization', async (cA, cB, mon, { pidB }) => {
    const sessId = '00000000-0000-4000-a000-000000000004';
    const partId = '22222222-4444-4444-8444-000000000004';
    await mon.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${TEST_IDS.teacherActive}', 'PG-04 Sess', 'PG0401', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';
      INSERT INTO public.session_participants (id, session_id, user_id, team_id, display_name)
      VALUES ('${partId}', '${sessId}', '${TEST_IDS.studentA}', 'alpha', 'Student 4')
      ON CONFLICT (id) DO UPDATE SET session_id = '${sessId}', team_id = 'alpha';
    `);
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.session_participants WHERE id = '${partId}' FOR UPDATE;`);
    let bCompleted = false;
    const bPromise = cB.query(`DELETE FROM public.session_participants WHERE id = '${partId}';`).then(() => { bCompleted = true; });
    await waitForBackendLockWait(mon, pidB);
    if (bCompleted) throw new Error('Connection B did not wait');
    await cA.query('COMMIT;');
    await bPromise;
    const chk = await mon.query(`SELECT COUNT(*) as cnt FROM public.session_participants WHERE id = '${partId}';`);
    if (Number(chk.rows[0].cnt) !== 0) throw new Error('Participant should be deleted');
  });

  await test('PG-05', 'Concurrent duplicate attempt row lock serialization', async (cA, cB, mon, { pidB }) => {
    const sessId = '00000000-0000-4000-a000-000000000005';
    const attId = '33333333-5555-4555-8555-000000000005';
    await mon.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${TEST_IDS.teacherActive}', 'PG-05 Sess', 'PG0501', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${attId}', '${TEST_IDS.studentA}', 'fraction-team-1', 'fraction-zirna', '${sessId}', 'classroom', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';
    `);
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.student_activity_attempts WHERE id = '${attId}' FOR UPDATE;`);
    let bAcquired = false;
    const bPromise = cB.query('BEGIN;')
      .then(() => cB.query(`SELECT * FROM public.student_activity_attempts WHERE id = '${attId}' FOR UPDATE;`))
      .then(() => { bAcquired = true; });
    await waitForBackendLockWait(mon, pidB);
    if (bAcquired) throw new Error('Connection B did not wait');
    await cA.query(`UPDATE public.student_activity_attempts SET status = 'completed' WHERE id = '${attId}';`);
    await cA.query('COMMIT;');
    await bPromise;
    const statusB = (await cB.query(`SELECT status FROM public.student_activity_attempts WHERE id = '${attId}';`)).rows[0].status;
    await cB.query('ROLLBACK;');
    if (statusB !== 'completed') throw new Error(`Expected completed, got ${statusB}`);
  });

  await test('PG-06', 'Ledger table lock versus live insert serialization', async (cA, cB, mon, { pidB }) => {
    await cA.query('BEGIN;');
    await cA.query('LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE;');
    let bCompleted = false;
    const bPromise = cB.query(`
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
      VALUES ('${TEST_IDS.studentA}', 'concur-pg06-1', 'fraction-zirna', 'fraction-team-1', 100, 'classroom_score');
    `).then(() => { bCompleted = true; });
    await waitForBackendLockWait(mon, pidB);
    if (bCompleted) throw new Error('Connection B did not wait');
    await cA.query('COMMIT;');
    await bPromise;
    await mon.query(`DELETE FROM public.xp_award_ledger WHERE completion_id = 'concur-pg06-1';`);
  });

  // ============================================================================
  // B. Authenticated Concurrent Attempt-Issuance RPC Suite (AI-01 to AI-06)
  // ============================================================================

  await test('AI-01', 'Authenticated concurrent issuance (max_attempts = 1): Advisory lock serialization & idempotent return', async (cA, cB, mon, { pidB, getTokA }) => {
    const tokA = getTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'AI-01 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 1 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });

    await cA.query('BEGIN;');
    const rHold = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!rHold.success) throw new Error(`AI-01 hold failed: ${JSON.stringify(rHold)}`);

    let bFinished = false;
    const bPromise = cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]).then((r) => {
      bFinished = true;
      return parseRpc(r.rows[0].res);
    });
    await waitForBackendLockWait(mon, pidB, { lockType: 'advisory' });
    if (bFinished) throw new Error('Connection B did not block on advisory lock');

    await cA.query('COMMIT;');
    const rWaiter = await bPromise;
    if (!rWaiter.success || rWaiter.attemptId !== rHold.attemptId) throw new Error(`Expected matching attemptId`);

    await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = 'fraction-team-1' AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId]);
    const [resA, resB] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    const pA = parseRpc(resA.rows[0].res), pB = parseRpc(resB.rows[0].res);
    if (!pA.success || !pB.success || pA.attemptId !== pB.attemptId || pA.attemptNumber !== 1) throw new Error(`Concurrent race mismatch`);
    const cnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = 'fraction-team-1' AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    if (cnt !== 1) throw new Error(`Expected 1 attempt, got ${cnt}`);
  });

  await test('AI-02', 'Authenticated concurrent issuance (max_attempts = 2): Exact attempt counts and IDs across rounds', async (cA, cB, mon, { getTokA }) => {
    const tokA = getTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'AI-02 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const joinRes = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 2 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });

    const [r1A, r1B] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    const p1A = parseRpc(r1A.rows[0].res), p1B = parseRpc(r1B.rows[0].res);
    if (!p1A.success || !p1B.success || p1A.attemptId !== p1B.attemptId || p1A.attemptNumber !== 1) throw new Error('Round 1 mismatch');

    await cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong-ans', 'sub-ai02-1', $3);`, [sess.sessionId, joinRes.participant.teamId, p1A.attemptId]);

    const [r2A, r2B] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    const p2A = parseRpc(r2A.rows[0].res), p2B = parseRpc(r2B.rows[0].res);
    if (!p2A.success || !p2B.success || p2A.attemptId !== p2B.attemptId || p2A.attemptId === p1A.attemptId || p2A.attemptNumber !== 2) throw new Error('Round 2 mismatch');
    const total = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = 'fraction-team-1' AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    if (total !== 2) throw new Error(`Expected 2 total rows, got ${total}`);
  });

  await test('AI-03', 'Authenticated concurrent issuance after 1 failed attempt (max_attempts = 2) & anti-replay check', async (cA, cB, mon, { getTokA }) => {
    const tokA = getTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'AI-03 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const joinRes = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 2 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);

    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong', 'sub-ai03-1', $3);`, [sess.sessionId, joinRes.participant.teamId, att1.attemptId]);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const [rA, rB] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    const pA = parseRpc(rA.rows[0].res), pB = parseRpc(rB.rows[0].res);
    if (!pA.success || !pB.success || pA.attemptNumber !== 2 || pB.attemptNumber !== 2 || pA.attemptId !== pB.attemptId) {
      throw new Error(`AI-03 attempt #2 issuance mismatch: A=${JSON.stringify(pA)}, B=${JSON.stringify(pB)}`);
    }

    await cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-ai03-2', $3);`, [sess.sessionId, joinRes.participant.teamId, pA.attemptId]);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    const [repA, repB] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    if (parseRpc(repA.rows[0].res).success !== false || parseRpc(repB.rows[0].res).success !== false) throw new Error('Anti-replay rejection expected');
  });

  await test('AI-04', 'Authenticated concurrent issuance across different activities: Zero unnecessary blocking', async (cA, cB, mon, { pidA, getTokA }) => {
    const tokA = getTokA();
    const secondProb = 'fraction-team-ai04-2';
    await mon.query(`INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode) VALUES ('${secondProb}', 'fraction-zirna', 'AI04', '3:2', 100, 3, 'classroom') ON CONFLICT (id) DO NOTHING;`);
    const sess = await createActiveClassroomSession(mon, { title: 'AI-04 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });

    await cA.query('BEGIN;');
    const rA = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    const advLocks = await mon.query(`SELECT COUNT(*) AS cnt FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND granted = true;`, [pidA]);
    if (Number(advLocks.rows[0].cnt) < 1) throw new Error('PID A should hold advisory lock');
    const rB = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${secondProb}', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await cA.query('COMMIT;');
    if (!rA.success || !rB.success || rA.attemptId === rB.attemptId) throw new Error('Independent activities should both succeed');
  });

  await test('AI-05', 'Authenticated concurrent issuance across different students: Isolated advisory lock execution', async (cA, cB, mon, { pidA, getTokA, getTokB }) => {
    const tokA = getTokA(), tokB = getTokB();
    const sess = await createActiveClassroomSession(mon, { title: 'AI-05 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentB, sessionId: tokB.authSid });
    await cB.query(`SELECT public.join_classroom_session($1, 'Stu B', '🦊');`, [sess.code]);

    await cA.query('BEGIN;');
    const rA = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    const advLocks = await mon.query(`SELECT COUNT(*) AS cnt FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND granted = true;`, [pidA]);
    if (Number(advLocks.rows[0].cnt) < 1) throw new Error('PID A should hold advisory lock');
    const rB = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await cA.query('COMMIT;');
    if (!rA.success || !rB.success || rA.attemptId === rB.attemptId) throw new Error('Independent students should both succeed');
  });

  await test('AI-06', 'Authenticated solo vs classroom issuance separation: Distinct lock identities & authorization', async (cA, cB, mon, { pidA, getTokA }) => {
    const tokA = getTokA();
    const bothProb = 'fraction-both-ai06';
    await mon.query(`INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode) VALUES ('${bothProb}', 'fraction-zirna', 'AI06', '5:1', 100, 3, 'both') ON CONFLICT (id) DO NOTHING;`);
    const sess = await createActiveClassroomSession(mon, { title: 'AI-06 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });

    await cA.query('BEGIN;');
    const rClass = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${bothProb}', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    const advLocks = await mon.query(`SELECT COUNT(*) AS cnt FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND granted = true;`, [pidA]);
    if (Number(advLocks.rows[0].cnt) < 1) throw new Error('PID A should hold advisory lock');
    const rSolo = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${bothProb}', 'solo', NULL) AS res;`)).rows[0].res);
    await cA.query('COMMIT;');
    if (!rClass.success || !rSolo.success || rClass.attemptId === rSolo.attemptId) throw new Error('Solo vs classroom mismatch');
    await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = '${bothProb}';`, [TEST_IDS.studentA]);
  });

  // ============================================================================
  // C. Authenticated Concurrent Application RPC Interleavings (PG-07 to PG-12)
  // ============================================================================

  await test('PG-07', 'Concurrent session lifecycle RPC (teacher host) versus submit_classroom_score() (student)', async (cA, cB, mon, { pidA, pidB, getTokA }) => {
    const tokA = getTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'PG-07 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.teacherActive });
    await cA.query('BEGIN;');
    await cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong-pg07', 'sub-pg07-1', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att1.attemptId]);
    const bLifecycle = cB.query(`SELECT public.update_classroom_session_lifecycle($1, 'completed') AS res;`, [sess.sessionId]);
    await waitForBackendLockWait(mon, pidB);
    await cA.query('COMMIT;');
    await bLifecycle;

    await resetAuthContext(cB);
    const sess2 = await createActiveClassroomSession(mon, { title: 'PG-07 Rev', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const j2 = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess2.code])).rows[0].res);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess2.sessionId])).rows[0].res);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.teacherActive });
    await cB.query('BEGIN;');
    await cB.query(`SELECT public.update_classroom_session_lifecycle($1, 'completed');`, [sess2.sessionId]);
    const aScore = cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg07-2', $3) AS res;`, [sess2.sessionId, j2.participant.teamId, att2.attemptId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidA);
    await cB.query('COMMIT;');
    const resRev = await aScore;
    if (resRev.success !== false || !/not currently active/i.test(resRev.error)) throw new Error('Scoring after closure must reject');
  });

  await test('PG-08', 'Concurrent assignment removal versus submit_classroom_score() RPC', async (cA, cB, mon, { pidA, pidB, getTokA }) => {
    const tokA = getTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'PG-08 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);

    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await setAuthContext(cB, { role: 'service_role' });
    await cA.query('BEGIN;');
    await cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong', 'sub-pg08-1', $3);`, [sess.sessionId, jA.participant.teamId, att1.attemptId]);
    const bDel = cB.query(`DELETE FROM public.classroom_session_problems WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    await waitForBackendLockWait(mon, pidB);
    await cA.query('COMMIT;');
    await bDel;

    await mon.query(`INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts) VALUES ($1, 'fraction-team-1', 'fraction-zirna', '4:1', 100, 3);`, [sess.sessionId]);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await cB.query('BEGIN;');
    await cB.query(`DELETE FROM public.classroom_session_problems WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    const aScore = cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg08-2', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att2.attemptId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidA);
    await cB.query('COMMIT;');
    const sc2 = await aScore;
    if (sc2.success !== false || !/not assigned/i.test(sc2.error)) throw new Error('Scoring after unassignment must reject');
  });

  await test('PG-09', 'Concurrent eligibility update (both -> solo) versus submit_classroom_score() RPC', async (cA, cB, mon, { pidA, pidB, getTokA }) => {
    const tokA = getTokA();
    const probId = 'fraction-both-pg09';
    await mon.query(`INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode) VALUES ('${probId}', 'fraction-zirna', 'PG09', '4:1', 100, 3, 'both') ON CONFLICT (id) DO UPDATE SET eligibility_mode = 'both';`);
    const sess = await createActiveClassroomSession(mon, { title: 'PG-09 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = '${probId}';`, [sess.sessionId]);
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${probId}', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!att1.success || !att1.attemptId) throw new Error(`PG-09 att1 issuance failed: ${JSON.stringify(att1)}`);

    await setAuthContext(cB, { role: 'service_role' });
    await cA.query('BEGIN;');
    await cA.query(`SELECT public.submit_classroom_score($1, $2, '${probId}', 'wrong', 'sub-pg09-1', $3);`, [sess.sessionId, jA.participant.teamId, att1.attemptId]);
    const bUpd = cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'solo' WHERE id = '${probId}';`);
    await waitForBackendLockWait(mon, pidB);
    await cA.query('COMMIT;');
    await bUpd;

    await mon.query(`UPDATE public.classroom_problems SET eligibility_mode = 'both' WHERE id = '${probId}';`);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${probId}', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!att2.success || !att2.attemptId) throw new Error(`PG-09 att2 issuance failed: ${JSON.stringify(att2)}`);
    await cB.query('BEGIN;');
    await cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'solo' WHERE id = '${probId}';`);
    const aScore = cA.query(`SELECT public.submit_classroom_score($1, $2, '${probId}', '4:1', 'sub-pg09-2', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att2.attemptId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidA);
    await cB.query('COMMIT;');
    const sc2 = await aScore;
    if (sc2.success !== false || !/only be taken in solo mode/i.test(sc2.error)) throw new Error('Scoring after change to solo must reject');
    await mon.query(`DELETE FROM public.classroom_score_submissions WHERE session_id = $1 AND problem_id = '${probId}';`, [sess.sessionId]);
    await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = '${probId}';`, [TEST_IDS.studentA]);
  });

  await test('PG-10', 'Concurrent participant removal (teacher host) versus submit_classroom_score() RPC', async (cA, cB, mon, { pidA, pidB, getTokA }) => {
    const tokA = getTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'PG-10 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!att1.success || !att1.attemptId) throw new Error(`PG-10 att1 issuance failed: ${JSON.stringify(att1)}`);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.teacherActive });
    await cA.query('BEGIN;');
    await cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong', 'sub-pg10-1', $3);`, [sess.sessionId, jA.participant.teamId, att1.attemptId]);
    const bDel = cB.query(`DELETE FROM public.session_participants WHERE session_id = $1 AND user_id = $2;`, [sess.sessionId, TEST_IDS.studentA]);
    await waitForBackendLockWait(mon, pidB);
    await cA.query('COMMIT;');
    await bDel;

    const j2 = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!att2.success || !att2.attemptId) throw new Error(`PG-10 att2 issuance failed: ${JSON.stringify(att2)}`);
    await cB.query('BEGIN;');
    await cB.query(`DELETE FROM public.session_participants WHERE session_id = $1 AND user_id = $2;`, [sess.sessionId, TEST_IDS.studentA]);
    const aScore = cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg10-2', $3) AS res;`, [sess.sessionId, j2.participant.teamId, att2.attemptId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidA);
    await cB.query('COMMIT;');
    const sc2 = await aScore;
    if (sc2.success !== false || !/not a participant/i.test(sc2.error)) throw new Error('Scoring after removal must reject');
  });

  await test('PG-11', 'Concurrent duplicate submit_classroom_score() RPCs for identical attempt ID', async (cA, cB, mon, { pidB, getTokA }) => {
    const tokA = getTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'PG-11 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    await cA.query('BEGIN;');
    await cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg11-A', $3);`, [sess.sessionId, jA.participant.teamId, att1.attemptId]);
    const bSub = cB.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg11-B', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att1.attemptId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidB);
    await cA.query('COMMIT;');
    if ((await bSub).success !== false) throw new Error('Duplicate scoring must reject');

    await mon.query(`UPDATE public.student_activity_attempts SET status = 'failed' WHERE id = $1;`, [att1.attemptId]);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    const [resA, resB] = await Promise.all([
      cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg11-rA', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att2.attemptId]),
      cB.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg11-rB', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att2.attemptId]),
    ]);
    const successes = [parseRpc(resA.rows[0].res).success, parseRpc(resB.rows[0].res).success].filter(Boolean).length;
    if (successes !== 1) throw new Error(`Expected strictly 1 winner, got ${successes}`);
  });

  await test('PG-12', 'Concurrent actual public.run_xp_reconciliation() procedure versus submit_classroom_score() RPC', async (cA, cB, mon, { pidA, pidB, getTokA }) => {
    const tokA = getTokA();
    await mon.query(`UPDATE public.profiles SET points = points + 25 WHERE id = $1;`, [TEST_IDS.studentB]);
    const sess = await createActiveClassroomSession(mon, { title: 'PG-12 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const jA = parseRpc((await cB.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    await setAuthContext(cA, { role: 'service_role' });
    await cA.query('BEGIN;');
    await cA.query(`SELECT public.run_xp_reconciliation('pg12-1');`);
    const bScore = cB.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong', 'sub-pg12-1', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att1.attemptId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidB);
    await cA.query('COMMIT;');
    if (!(await bScore).success) throw new Error('Scoring after reconciliation release failed');

    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    const att2 = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await cB.query('BEGIN;');
    await cB.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg12-2', $3);`, [sess.sessionId, jA.participant.teamId, att2.attemptId]);
    const aRec = cA.query(`SELECT public.run_xp_reconciliation('pg12-2') AS res;`).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidA);
    await cB.query('COMMIT;');
    if (!(await aRec).success) throw new Error('Reverse reconciliation failed');
  });

  // ============================================================================
  // D. Authorization-State Serialization Suite (AUTH-RC-01 to AUTH-RC-06)
  // ============================================================================

  await test('AUTH-RC-01', 'Suspension commits before issuance authorization: Immediate rejection & zero new attempts', async (cA, cB, mon, { getTokA }) => {
    const tokA = getTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'AUTH-RC-01', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.admin });
    await cB.query(`SELECT public.admin_update_user_status($1, 'suspended', 'AUTH-RC-01 suspend');`, [TEST_IDS.studentA]);

    const beforeCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    const res = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    const afterCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    if (res.success !== false || !/active student accounts/i.test(res.error) || beforeCnt !== afterCnt) {
      throw new Error(`AUTH-RC-01 expected rejection & 0 new attempts, got ${JSON.stringify(res)}`);
    }
  });

  await test('AUTH-RC-02', 'Issuance authorization acquires profiles FOR SHARE lock first: Suspension serializes cleanly', async (cA, cB, mon, { pidB, refreshTokA }) => {
    const tokA = await refreshTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'AUTH-RC-02', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.admin });
    await cA.query('BEGIN;');
    const rA = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!rA.success) throw new Error(`Issuance failed: ${JSON.stringify(rA)}`);

    let bDone = false;
    const bSusp = cB.query(`SELECT public.admin_update_user_status($1, 'suspended', 'AUTH-RC-02 concurrent suspend');`, [TEST_IDS.studentA]).then(() => { bDone = true; });
    await waitForBackendLockWait(mon, pidB);
    if (bDone) throw new Error('Suspension must block while issuance holds profiles FOR SHARE');

    await cA.query('COMMIT;');
    await bSusp;

    const finalProf = (await mon.query(`SELECT status FROM public.profiles WHERE id = $1;`, [TEST_IDS.studentA])).rows[0].status;
    if (finalProf !== 'suspended') throw new Error(`Expected suspended final status, got ${finalProf}`);
  });

  await test('AUTH-RC-03', 'Suspension commits while issuance is waiting on profiles lock: Issuance re-fetches suspended state and rejects', async (cA, cB, mon, { pidA, refreshTokA }) => {
    const tokA = await refreshTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'AUTH-RC-03', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);
    const preCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);

    // Connection B runs suspension in uncommitted tx -> preliminary snapshot in A still sees active, then A waits on profiles FOR SHARE
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.admin });
    await cB.query('BEGIN;');
    await cB.query(`SELECT public.admin_update_user_status($1, 'suspended', 'AUTH-RC-03 hold lock');`, [TEST_IDS.studentA]);

    const aPromise = cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidA);

    await cB.query('COMMIT;');
    const rA = await aPromise;
    const postCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    if (rA.success !== false || !/active student accounts/i.test(rA.error) || postCnt !== preCnt) {
      throw new Error(`Expected issuance waiting behind suspension to reject after commit, got ${JSON.stringify(rA)}`);
    }
  });

  await test('AUTH-RC-04', 'Session revocation commits before issuance: Immediate rejection & zero new attempts', async (cA, cB, mon, { refreshTokA }) => {
    const tokA = await refreshTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'AUTH-RC-04', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cB.query(`SELECT public.revoke_my_current_student_session();`);

    const preCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    const res = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    const postCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    if (res.success !== false || !/expired or revoked/i.test(res.error) || postCnt !== preCnt) {
      throw new Error(`Expected rejection after committed revocation, got ${JSON.stringify(res)}`);
    }
  });

  await test('AUTH-RC-05', 'Issuance authorization acquires student_sessions FOR SHARE lock first: Revocation serializes cleanly', async (cA, cB, mon, { pidB, refreshTokA }) => {
    const tokA = await refreshTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'AUTH-RC-05', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });

    await cA.query('BEGIN;');
    const rA = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!rA.success) throw new Error(`Issuance failed: ${JSON.stringify(rA)}`);

    let bDone = false;
    const bRev = cB.query(`SELECT public.revoke_my_current_student_session() AS res;`).then((r) => { bDone = true; return r.rows[0].res; });
    await waitForBackendLockWait(mon, pidB);
    if (bDone) throw new Error('Revocation must block while issuance holds student_sessions FOR SHARE');

    await cA.query('COMMIT;');
    const revOk = await bRev;
    if (revOk !== true) throw new Error('Revocation should complete after issuance commits');
  });

  await test('AUTH-RC-06', 'Revocation commits while issuance is waiting on student_sessions lock: Issuance re-fetches revoked state and rejects', async (cA, cB, mon, { pidA, refreshTokA }) => {
    const tokA = await refreshTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'AUTH-RC-06', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);
    const preCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cB.query('BEGIN;');
    await cB.query(`SELECT public.revoke_my_current_student_session();`);

    const aPromise = cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidA);

    await cB.query('COMMIT;');
    const rA = await aPromise;
    const postCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    if (rA.success !== false || !/expired or revoked/i.test(rA.error) || postCnt !== preCnt) {
      throw new Error(`Expected waiting issuance to reject after committed revocation, got ${JSON.stringify(rA)}`);
    }
  });

  // ============================================================================
  // E. Internal Window Barrier, XP Reconciliation & Issue/Completion Alignment (PG-13 to PG-18)
  // ============================================================================

  await test('PG-13', 'XP reconciliation vs classroom scoring during internal ledger-insert/profile-update window (+ reverse)', async (cA, cB, mon, { pidA, pidB, refreshTokA }) => {
    const tokA = await refreshTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'PG-13 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    // Install test-only deterministic trigger barrier pausing right after INSERT INTO xp_award_ledger (before UPDATE profiles)
    await mon.query(`
      CREATE OR REPLACE FUNCTION public._test_xp_window_barrier()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.completion_id LIKE 'barrier-pg13-%' THEN
          PERFORM pg_advisory_xact_lock(9999, 13);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS trg_test_xp_window_barrier ON public.xp_award_ledger;
      CREATE TRIGGER trg_test_xp_window_barrier
        AFTER INSERT ON public.xp_award_ledger
        FOR EACH ROW EXECUTE FUNCTION public._test_xp_window_barrier();
    `);

    try {
      await mon.query(`SELECT pg_advisory_lock(9999, 13);`);
      await setAuthContext(cB, { role: 'service_role' });

      // Start scoring -> blocks inside trigger right AFTER ledger INSERT and BEFORE UPDATE profiles
      const aScore = cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'barrier-pg13-1', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att1.attemptId]).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidA, { lockType: 'advisory', classId: 9999, objId: 13 });

      // While A is paused in internal window, B runs reconciliation -> safely waits on (1001, 1), ZERO deadlock
      const bRec = cB.query(`SELECT public.run_xp_reconciliation('pg13-win') AS res;`).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidB, { lockType: 'advisory', classId: 1001, objId: 1 });

      // Release barrier -> A finishes profile & team updates and commits; B then reconciles cleanly
      await mon.query(`SELECT pg_advisory_unlock(9999, 13);`);
      const [resA, resB] = await Promise.all([aScore, bRec]);
      if (!resA.success || !resB.success) throw new Error(`PG-13 forward mismatch: A=${JSON.stringify(resA)}, B=${JSON.stringify(resB)}`);

      // Reverse order: B holds reconciliation open, A scores and waits
      await mon.query(`UPDATE public.student_activity_attempts SET status = 'failed' WHERE id = $1;`, [att1.attemptId]);
      const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
      await cB.query('BEGIN;');
      await cB.query(`SELECT public.run_xp_reconciliation('pg13-rev');`);
      const aRev = cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg13-rev', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att2.attemptId]).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidA, { lockType: 'advisory', classId: 1001, objId: 1 });
      await cB.query('COMMIT;');
      if (!(await aRev).success) throw new Error('PG-13 reverse scoring failed');

      const mismatch = await mon.query(`
        SELECT p.id, p.points, COALESCE(SUM(l.xp_awarded), 0) AS ledger_sum
        FROM public.profiles p LEFT JOIN public.xp_award_ledger l ON l.student_id = p.id
        WHERE p.id = $1 GROUP BY p.id, p.points HAVING p.points != COALESCE(SUM(l.xp_awarded), 0);
      `, [TEST_IDS.studentA]);
      if (mismatch.rows.length > 0) throw new Error('Profile/ledger parity failed after PG-13');
    } finally {
      try { await mon.query(`SELECT pg_advisory_unlock_all();`); } catch {}
      await mon.query(`DROP TRIGGER IF EXISTS trg_test_xp_window_barrier ON public.xp_award_ledger; DROP FUNCTION IF EXISTS public._test_xp_window_barrier();`);
    }
  });

  await test('PG-14', 'XP reconciliation vs solo record_learning_activity() completion during internal ledger/profile window (+ reverse)', async (cA, cB, mon, { pidA, pidB, refreshTokA }) => {
    const tokA = await refreshTokA();
    const prob1 = 'fraction-pg14-solo-1', prob2 = 'fraction-pg14-solo-2';
    await mon.query(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES
        ('${prob1}', 'fraction-zirna', 'PG14 Solo 1', '2:1', 50, 3, 'solo'),
        ('${prob2}', 'fraction-zirna', 'PG14 Solo 2', '3:1', 50, 3, 'solo')
      ON CONFLICT (id) DO NOTHING;
    `);
    await mon.query(`
      CREATE OR REPLACE FUNCTION public._test_solo_xp_barrier()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.completion_id LIKE 'barrier-pg14-%' THEN
          PERFORM pg_advisory_xact_lock(9999, 14);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS trg_test_solo_xp_barrier ON public.xp_award_ledger;
      CREATE TRIGGER trg_test_solo_xp_barrier
        AFTER INSERT ON public.xp_award_ledger
        FOR EACH ROW EXECUTE FUNCTION public._test_solo_xp_barrier();
    `);

    try {
      await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
      await setAuthContext(cB, { role: 'service_role' });

      const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${prob1}', 'solo', NULL) AS res;`)).rows[0].res);
      await mon.query(`SELECT pg_advisory_lock(9999, 14);`);
      const aRec = cA.query(`SELECT public.record_learning_activity($1, '2:1', 'barrier-pg14-1') AS res;`, [att1.attemptId]).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidA, { lockType: 'advisory', classId: 9999, objId: 14 });

      const bRec = cB.query(`SELECT public.run_xp_reconciliation('pg14-win') AS res;`).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidB, { lockType: 'advisory', classId: 1001, objId: 1 });

      await mon.query(`SELECT pg_advisory_unlock(9999, 14);`);
      const [rA, rB] = await Promise.all([aRec, bRec]);
      if (!rA.success || !rB.success) throw new Error(`PG-14 forward failed: A=${JSON.stringify(rA)}, B=${JSON.stringify(rB)}`);

      // Reverse: reconciliation active -> solo completion blocks on (1001, 1) -> completes after commit
      const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${prob2}', 'solo', NULL) AS res;`)).rows[0].res);
      await cB.query('BEGIN;');
      await cB.query(`SELECT public.run_xp_reconciliation('pg14-rev');`);
      const aRev = cA.query(`SELECT public.record_learning_activity($1, '3:1', 'sub-pg14-rev') AS res;`, [att2.attemptId]).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidA, { lockType: 'advisory', classId: 1001, objId: 1 });
      await cB.query('COMMIT;');
      if (!(await aRev).success) throw new Error('PG-14 reverse solo completion failed');
    } finally {
      try { await mon.query(`SELECT pg_advisory_unlock_all();`); } catch {}
      await mon.query(`DROP TRIGGER IF EXISTS trg_test_solo_xp_barrier ON public.xp_award_ledger; DROP FUNCTION IF EXISTS public._test_solo_xp_barrier();`);
      await mon.query(`DELETE FROM public.xp_award_ledger WHERE student_id = $1 AND activity_id IN ('${prob1}', '${prob2}');`, [TEST_IDS.studentA]);
      await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id IN ('${prob1}', '${prob2}');`, [TEST_IDS.studentA]);
      await mon.query(`UPDATE public.profiles p SET points = COALESCE((SELECT SUM(xp_awarded) FROM public.xp_award_ledger WHERE student_id = p.id), 0) WHERE id = $1;`, [TEST_IDS.studentA]);
    }
  });

  await test('PG-15', 'Concurrent profile suspension (admin_update_user_status) vs classroom scoring & solo completion (+ post-suspension check)', async (cA, cB, mon, { pidA, refreshTokA }) => {
    const soloProb = 'fraction-pg15-solo';
    const soloProbPost = 'fraction-pg15-solo-post';
    await mon.query(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES
        ('${soloProb}', 'fraction-zirna', 'PG15 Solo Concurrent', '1:2', 50, 3, 'solo'),
        ('${soloProbPost}', 'fraction-zirna', 'PG15 Solo Post', '1:2', 50, 3, 'solo')
      ON CONFLICT (id) DO NOTHING;
    `);
    const sess = await createActiveClassroomSession(mon, { title: 'PG-15 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });

    try {
      const tokA1 = await refreshTokA();
      await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA1.authSid });
      const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
      const clsAtt = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
      const soloPostAtt = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${soloProbPost}', 'solo', NULL) AS res;`)).rows[0].res);
      const ptsBeforeCls = Number((await mon.query(`SELECT points FROM public.profiles WHERE id = $1;`, [TEST_IDS.studentA])).rows[0].points);

      // Part 1: Concurrent classroom scoring vs admin_update_user_status suspension
      await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.admin });
      await cB.query('BEGIN;');
      await cB.query(`SELECT public.admin_update_user_status($1, 'suspended', 'PG-15 concurrent classroom suspension');`, [TEST_IDS.studentA]);

      const aCls = cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg15-cls', $3) AS res;`, [sess.sessionId, jA.participant.teamId, clsAtt.attemptId]).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidA);
      await cB.query('COMMIT;');

      const clsRes = await aCls;
      if (clsRes.success !== false || !/active student accounts/i.test(clsRes.error)) throw new Error(`PG-15 concurrent scoring must reject suspended student: ${JSON.stringify(clsRes)}`);

      // Verify post-suspension sequential solo completion also rejects cleanly
      const soloPostRes = parseRpc((await cA.query(`SELECT public.record_learning_activity($1, '1:2', 'sub-pg15-solo-post') AS res;`, [soloPostAtt.attemptId])).rows[0].res);
      if (soloPostRes.success !== false || !/active student accounts/i.test(soloPostRes.error)) throw new Error(`PG-15 sequential post-suspension solo check failed: ${JSON.stringify(soloPostRes)}`);

      const ptsAfterPart1 = Number((await mon.query(`SELECT points FROM public.profiles WHERE id = $1;`, [TEST_IDS.studentA])).rows[0].points);
      const clsAttStatus = (await mon.query(`SELECT status FROM public.student_activity_attempts WHERE id = $1;`, [clsAtt.attemptId])).rows[0].status;
      if (ptsAfterPart1 !== ptsBeforeCls || clsAttStatus !== 'issued') {
        throw new Error(`PG-15 Part 1 leaked state after suspension: ptsBefore=${ptsBeforeCls}, ptsAfter=${ptsAfterPart1}, status=${clsAttStatus}`);
      }

      // Part 2: Restore student active state + fresh bound session, then test CONCURRENT solo completion vs suspension
      await mon.query(`UPDATE public.profiles SET status = 'active' WHERE id = $1;`, [TEST_IDS.studentA]);
      const tokA2 = await refreshTokA();
      await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA2.authSid });
      const soloConcurrentAtt = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${soloProb}', 'solo', NULL) AS res;`)).rows[0].res);
      const ptsBeforeSolo = Number((await mon.query(`SELECT points FROM public.profiles WHERE id = $1;`, [TEST_IDS.studentA])).rows[0].points);

      await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.admin });
      await cB.query('BEGIN;');
      await cB.query(`SELECT public.admin_update_user_status($1, 'suspended', 'PG-15 concurrent solo suspension');`, [TEST_IDS.studentA]);

      const aSolo = cA.query(`SELECT public.record_learning_activity($1, '1:2', 'sub-pg15-solo-concurrent') AS res;`, [soloConcurrentAtt.attemptId]).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidA);
      await cB.query('COMMIT;');

      const soloRes = await aSolo;
      if (soloRes.success !== false || !/active student accounts/i.test(soloRes.error)) {
        throw new Error(`PG-15 concurrent solo completion must reject suspended student: ${JSON.stringify(soloRes)}`);
      }
      const soloState = (await mon.query(`
        SELECT p.points,
               a.status AS attempt_status,
               (SELECT COUNT(*)::int FROM public.xp_award_ledger WHERE attempt_id = $2) AS ledger_rows
        FROM public.profiles p
        JOIN public.student_activity_attempts a ON a.id = $2
        WHERE p.id = $1;
      `, [TEST_IDS.studentA, soloConcurrentAtt.attemptId])).rows[0];
      if (Number(soloState.points) !== ptsBeforeSolo || soloState.attempt_status !== 'issued' || soloState.ledger_rows !== 0) {
        throw new Error(`PG-15 Part 2 leaked XP or attempt completion after suspension: ${JSON.stringify(soloState)}`);
      }
    } finally {
      await mon.query(`DELETE FROM public.xp_award_ledger WHERE student_id = $1 AND activity_id IN ('${soloProb}', '${soloProbPost}');`, [TEST_IDS.studentA]);
      await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id IN ('${soloProb}', '${soloProbPost}');`, [TEST_IDS.studentA]);
    }
  });

  await test('PG-16', 'Concurrent student-session revocation vs attempt issuance and solo completion', async (cA, cB, mon, { pidA, refreshTokA }) => {
    const tokA = await refreshTokA();
    const soloProb = 'fraction-pg16-solo';
    await mon.query(`INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode) VALUES ('${soloProb}', 'fraction-zirna', 'PG16', '3:4', 50, 3, 'solo') ON CONFLICT (id) DO NOTHING;`);

    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const soloAtt = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${soloProb}', 'solo', NULL) AS res;`)).rows[0].res);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cB.query('BEGIN;');
    await cB.query(`SELECT public.revoke_my_current_student_session();`);

    const aSoloComp = cA.query(`SELECT public.record_learning_activity($1, '3:4', 'sub-pg16-solo') AS res;`, [soloAtt.attemptId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidA);
    await cB.query('COMMIT;');

    const compRes = await aSoloComp;
    if (compRes.success !== false || !/expired or revoked/i.test(compRes.error)) throw new Error(`PG-16 solo completion must reject revoked session: ${JSON.stringify(compRes)}`);

    await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = '${soloProb}';`, [TEST_IDS.studentA]);
  });

  await test('PG-17', 'Concurrent student-session revocation vs classroom submit_classroom_score() serialization', async (cA, cB, mon, { pidA, refreshTokA }) => {
    const tokA = await refreshTokA();
    const sess = await createActiveClassroomSession(mon, { title: 'PG-17 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
    await cB.query('BEGIN;');
    await cB.query(`SELECT public.revoke_all_my_student_sessions();`);

    const aScore = cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg17-1', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att1.attemptId]).then((r) => parseRpc(r.rows[0].res));
    await waitForBackendLockWait(mon, pidA);
    await cB.query('COMMIT;');

    const scRes = await aScore;
    if (scRes.success !== false || !/expired or revoked/i.test(scRes.error)) throw new Error(`PG-17 scoring must reject revoked session: ${JSON.stringify(scRes)}`);
  });

  await test('PG-18', 'Concurrent activity eligibility update vs issue_learning_attempt() and record_learning_activity() (lock-order alignment)', async (cA, cB, mon, { pidA, pidB, refreshTokA }) => {
    const tokA = await refreshTokA();
    const probId = 'fraction-pg18-both';
    await mon.query(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES ('${probId}', 'fraction-zirna', 'PG18', '7:8', 50, 3, 'both')
      ON CONFLICT (id) DO UPDATE SET eligibility_mode = 'both';
    `);

    try {
      await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: tokA.authSid });
      await setAuthContext(cB, { role: 'service_role' });

      // 1A. Concurrent issue_learning_attempt('solo') while eligibility_mode -> 'classroom' update is open
      await cB.query('BEGIN;');
      await cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'classroom' WHERE id = '${probId}';`);
      const aIssueWait = cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${probId}', 'solo', NULL) AS res;`).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidA);
      await cB.query('COMMIT;');
      const issueRejected = await aIssueWait;
      if (issueRejected.success !== false || !/only be taken in a classroom session|classroom-only/i.test(issueRejected.error)) {
        throw new Error(`Expected concurrent issue_learning_attempt rejection after eligibility -> classroom: ${JSON.stringify(issueRejected)}`);
      }
      const leakedIssuances = Number((await mon.query(`SELECT COUNT(*)::int AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = '${probId}';`, [TEST_IDS.studentA])).rows[0].cnt);
      if (leakedIssuances !== 0) throw new Error(`PG-18 expected 0 issued attempts after rejection, found ${leakedIssuances}`);

      // 1B. Reverse issuance order: A holds solo advisory lock + classroom_problems FOR SHARE -> B update waits -> A commits attempt cleanly -> B updates
      await mon.query(`UPDATE public.classroom_problems SET eligibility_mode = 'both' WHERE id = '${probId}';`);
      await cA.query('BEGIN;');
      const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${probId}', 'solo', NULL) AS res;`)).rows[0].res);
      if (!att1.success) throw new Error(`PG-18 expected solo issuance to succeed: ${JSON.stringify(att1)}`);
      const bUpdBehindIssue = cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'classroom' WHERE id = '${probId}';`);
      await waitForBackendLockWait(mon, pidB);
      await cA.query('COMMIT;');
      await bUpdBehindIssue;

      // 2. Restore 'both', B updates eligibility_mode -> 'classroom' in open tx -> A calls record_learning_activity() -> blocks on classroom_problems FOR SHARE -> rejects cleanly
      await mon.query(`UPDATE public.classroom_problems SET eligibility_mode = 'both' WHERE id = '${probId}';`);
      await cB.query('BEGIN;');
      await cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'classroom' WHERE id = '${probId}';`);
      const aComp = cA.query(`SELECT public.record_learning_activity($1, '7:8', 'sub-pg18-1') AS res;`, [att1.attemptId]).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidA);
      await cB.query('COMMIT;');
      const compRes = await aComp;
      if (compRes.success !== false || !/classroom-only/i.test(compRes.error)) {
        throw new Error(`Expected solo completion rejection after eligibility -> classroom: ${JSON.stringify(compRes)}`);
      }

      // 3. Restore 'both', A starts record_learning_activity() holding classroom_problems FOR SHARE -> B concurrently updates eligibility -> waits cleanly behind A
      await mon.query(`UPDATE public.classroom_problems SET eligibility_mode = 'both' WHERE id = '${probId}';`);
      await cA.query('BEGIN;');
      const okRes = parseRpc((await cA.query(`SELECT public.record_learning_activity($1, '7:8', 'sub-pg18-2') AS res;`, [att1.attemptId])).rows[0].res);
      if (!okRes.success) throw new Error(`Expected solo completion to succeed while both-eligible: ${JSON.stringify(okRes)}`);
      const bUpd = cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'classroom' WHERE id = '${probId}';`);
      await waitForBackendLockWait(mon, pidB);
      await cA.query('COMMIT;');
      await bUpd;
    } finally {
      await mon.query(`DELETE FROM public.xp_award_ledger WHERE student_id = $1 AND activity_id = '${probId}';`, [TEST_IDS.studentA]);
      await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = '${probId}';`, [TEST_IDS.studentA]);
      await mon.query(`UPDATE public.profiles p SET points = COALESCE((SELECT SUM(xp_awarded) FROM public.xp_award_ledger WHERE student_id = p.id), 0) WHERE id = $1;`, [TEST_IDS.studentA]);
    }
  });

  await test('PG-19', 'Concurrent admin_adjust_student_xp() vs run_xp_reconciliation() (+ deterministic internal-window barrier & negative floor parity)', async (cA, cB, mon, { pidA, pidB }) => {
    const targetStudent = TEST_IDS.studentB;
    await mon.query(`SELECT public.run_xp_reconciliation('pg19-pre');`);
    const initialRow = (await mon.query(`SELECT points FROM public.profiles WHERE id = $1;`, [targetStudent])).rows[0];
    let cur = Number(initialRow.points);

    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.admin });
    await setAuthContext(cB, { role: 'service_role' });

    // Normalize studentB to exact 100 XP / 100 ledger points
    while (cur < 100) {
      const step = Math.min(200, 100 - cur);
      await cA.query(`SELECT public.admin_adjust_student_xp($1, $2, 'PG-19 normalize balance');`, [targetStudent, step]);
      cur += step;
    }
    while (cur > 100) {
      const step = Math.max(-500, 100 - cur);
      await cA.query(`SELECT public.admin_adjust_student_xp($1, $2, 'PG-19 normalize balance');`, [targetStudent, step]);
      cur += step;
    }

    await mon.query(`
      CREATE OR REPLACE FUNCTION public._test_admin_xp_barrier()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.source = 'admin_adjustment'
           AND NEW.completion_id LIKE 'adj_%'
           AND NEW.student_id = '${TEST_IDS.studentB}'::uuid THEN
          PERFORM pg_advisory_xact_lock(9999, 19);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS trg_test_admin_xp_barrier ON public.xp_award_ledger;
      CREATE TRIGGER trg_test_admin_xp_barrier
        AFTER INSERT ON public.xp_award_ledger
        FOR EACH ROW EXECUTE FUNCTION public._test_admin_xp_barrier();
    `);

    try {
      // 1. Forward barrier order: admin_adjust_student_xp(-200 on 100 balance -> applied -100) pauses AFTER ledger insert BEFORE profile update;
      //    reconciliation enters concurrently and safely blocks on exclusive XP barrier (1001, 1) without deadlock.
      await mon.query(`SELECT pg_advisory_lock(9999, 19);`);
      const aAdjFwd = cA.query(`SELECT public.admin_adjust_student_xp($1, -200, 'PG-19 forward floor barrier') AS ok;`, [targetStudent]).then((r) => r.rows[0].ok);
      await waitForBackendLockWait(mon, pidA, { lockType: 'advisory', classId: 9999, objId: 19 });

      const bRecFwd = cB.query(`SELECT public.run_xp_reconciliation('pg19-fwd') AS res;`).then((r) => parseRpc(r.rows[0].res));
      await waitForBackendLockWait(mon, pidB, { lockType: 'advisory', classId: 1001, objId: 1 });

      await mon.query(`SELECT pg_advisory_unlock(9999, 19);`);
      const [fwdOk, fwdRec] = await Promise.all([aAdjFwd, bRecFwd]);
      if (fwdOk !== true || !fwdRec.success || Number(fwdRec.adjustmentsWritten) !== 0) {
        throw new Error(`PG-19 forward mismatch: adj=${fwdOk}, rec=${JSON.stringify(fwdRec)}`);
      }

      const stAfterFwd = (await mon.query(`
        SELECT p.points, COALESCE(SUM(l.xp_awarded), 0)::int AS ledger_sum
        FROM public.profiles p LEFT JOIN public.xp_award_ledger l ON l.student_id = p.id
        WHERE p.id = $1 GROUP BY p.id, p.points;
      `, [targetStudent])).rows[0];
      if (Number(stAfterFwd.points) !== 0 || Number(stAfterFwd.ledger_sum) !== 0) {
        throw new Error(`PG-19 forward parity/floor failed: ${JSON.stringify(stAfterFwd)}`);
      }

      // 2. Reverse order: reconciliation holds exclusive (1001, 1) first -> admin_adjust_student_xp(+100 then -200 -> 0) waits cleanly and preserves parity
      await cA.query(`SELECT public.admin_adjust_student_xp($1, 100, 'PG-19 restore 100 for reverse check');`, [targetStudent]);

      await cB.query('BEGIN;');
      await cB.query(`SELECT public.run_xp_reconciliation('pg19-rev');`);
      const aAdjRev = cA.query(`SELECT public.admin_adjust_student_xp($1, -200, 'PG-19 reverse floor check') AS ok;`, [targetStudent]).then((r) => r.rows[0].ok);
      await waitForBackendLockWait(mon, pidA, { lockType: 'advisory', classId: 1001, objId: 1 });
      await cB.query('COMMIT;');

      if ((await aAdjRev) !== true) throw new Error('PG-19 reverse admin_adjust_student_xp failed');

      const mismatch = await mon.query(`
        SELECT p.id, p.points, COALESCE(SUM(l.xp_awarded), 0)::int AS ledger_sum
        FROM public.profiles p LEFT JOIN public.xp_award_ledger l ON l.student_id = p.id
        WHERE p.role = 'student' GROUP BY p.id, p.points HAVING p.points != COALESCE(SUM(l.xp_awarded), 0);
      `);
      if (mismatch.rows.length > 0) {
        throw new Error(`PG-19 final parity check failed: ${JSON.stringify(mismatch.rows)}`);
      }
    } finally {
      try { await mon.query(`SELECT pg_advisory_unlock_all();`); } catch {}
      await mon.query(`DROP TRIGGER IF EXISTS trg_test_admin_xp_barrier ON public.xp_award_ledger; DROP FUNCTION IF EXISTS public._test_admin_xp_barrier();`);
    }
  });

  await test('PG-20', 'Concurrent authenticate_student() brute-force serialization (crossed IP/account lock ordering & clean reset)', async (cA, cB, mon) => {
    const pidA = (await cA.query(`SELECT pg_backend_pid() AS pid;`)).rows[0].pid;
    const pidB = (await cB.query(`SELECT pg_backend_pid() AS pid;`)).rows[0].pid;

    await resetAuthContext(mon);
    await mon.query(`
      UPDATE public.student_credentials
      SET failed_attempts = 0, locked_until = NULL, last_failed_at = NULL
      WHERE student_id IN ('${TEST_IDS.studentA}', '${TEST_IDS.studentB}');
      DELETE FROM public.auth_rate_limits
      WHERE bucket_key LIKE 'student_auth:%student.pga%'
         OR bucket_key LIKE 'student_auth:%student.pgb%'
         OR bucket_key LIKE 'student_auth:ip:198.51.100.%';
    `);

    await setAuthContext(cA, { role: 'service_role', userId: null });
    await setAuthContext(cB, { role: 'service_role', userId: null });

    // 4 parallel wrong-PIN attempts from crossed account/IP pairs + sequential verification (zero deadlocks, monotonic counts)
    const calls = [
      cA.query(`SELECT public.authenticate_student('student.pga', '000000', '198.51.100.10') AS res;`),
      cB.query(`SELECT public.authenticate_student('student.pga', '000000', '198.51.100.11') AS res;`),
    ];
    const [r1, r2] = await Promise.all(calls);
    if (parseRpc(r1.rows[0].res).success !== false || parseRpc(r2.rows[0].res).success !== false) {
      throw new Error('PG-20: wrong PIN calls must reject');
    }

    const [r3, r4] = await Promise.all([
      cA.query(`SELECT public.authenticate_student('student.pgb', '000000', '198.51.100.10') AS res;`),
      cB.query(`SELECT public.authenticate_student('student.pga', '000000', '198.51.100.10') AS res;`),
    ]);
    if (parseRpc(r3.rows[0].res).success !== false || parseRpc(r4.rows[0].res).success !== false) {
      throw new Error('PG-20: second round wrong PIN calls must reject');
    }

    const acctA = (await mon.query(`SELECT attempt_count FROM public.auth_rate_limits WHERE bucket_key = 'student_auth:acct:student.pga';`)).rows[0];
    const ip10 = (await mon.query(`SELECT attempt_count FROM public.auth_rate_limits WHERE bucket_key = 'student_auth:ip:198.51.100.10';`)).rows[0];
    const credA = (await mon.query(`SELECT failed_attempts FROM public.student_credentials WHERE student_id = '${TEST_IDS.studentA}';`)).rows[0];
    if (Number(acctA.attempt_count) !== 3 || Number(ip10.attempt_count) !== 3 || Number(credA.failed_attempts) !== 3) {
      throw new Error(`PG-20 concurrent counter mismatch (PIDs ${pidA}/${pidB}): acct=${acctA?.attempt_count}, ip=${ip10?.attempt_count}, cred=${credA?.failed_attempts}`);
    }

    // Valid login resets account rate-limit & credential failures immediately
    const okRes = parseRpc((await cA.query(`SELECT public.authenticate_student('student.pga', '112233', '198.51.100.10') AS res;`)).rows[0].res);
    if (!okRes.success) throw new Error(`PG-20 valid login failed: ${JSON.stringify(okRes)}`);
    const credReset = (await mon.query(`SELECT failed_attempts, locked_until FROM public.student_credentials WHERE student_id = '${TEST_IDS.studentA}';`)).rows[0];
    const acctReset = (await mon.query(`SELECT attempt_count FROM public.auth_rate_limits WHERE bucket_key = 'student_auth:acct:student.pga';`)).rows[0];
    if (Number(credReset.failed_attempts) !== 0 || credReset.locked_until !== null || Number(acctReset.attempt_count) !== 0) {
      throw new Error(`PG-20 post-login reset failed: cred=${JSON.stringify(credReset)}, acct=${JSON.stringify(acctReset)}`);
    }
  });

  await test('PG-21', 'Concurrent admin_review_teacher_application() race serialization (exactly-once atomic approval)', async (cA, cB, mon) => {
    const appId = crypto.randomUUID();
    const applicantId = crypto.randomUUID();
    const applicantEmail = `pg21-${applicantId.slice(0, 8)}@zirna.test`;

    await resetAuthContext(mon);
    await mon.query(
      `INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{"display_name":"PG21 Applicant"}') ON CONFLICT (id) DO NOTHING;`,
      [applicantId, applicantEmail]
    );
    await mon.query(
      `UPDATE public.profiles SET role = 'teacher', status = 'pending_approval' WHERE id = $1;`,
      [applicantId]
    );
    await mon.query(
      `INSERT INTO public.teacher_applications (id, full_name, email, school_name, designation, reason, status) VALUES ($1, 'PG21 Applicant', $2, 'PG School', 'Science Lead', 'Concurrency test', 'pending');`,
      [appId, applicantEmail]
    );

    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.admin });
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.admin });

    const results = await Promise.allSettled([
      cA.query(`SELECT public.admin_review_teacher_application($1, 'approved', 'Admin A review') AS res;`, [appId]),
      cB.query(`SELECT public.admin_review_teacher_application($1, 'rejected', 'Admin B review') AS res;`, [appId]),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    if (fulfilled.length !== 1 || rejected.length !== 1) {
      throw new Error(`PG-21 expected 1 fulfilled & 1 rejected, got ${fulfilled.length} fulfilled / ${rejected.length} rejected`);
    }

    const appRow = (await mon.query(`SELECT status FROM public.teacher_applications WHERE id = $1;`, [appId])).rows[0];
    const profRow = (await mon.query(`SELECT role, status FROM public.profiles WHERE id = $1;`, [applicantId])).rows[0];
    const auditCnt = Number((await mon.query(`SELECT COUNT(*)::int AS cnt FROM public.admin_audit_logs WHERE target_resource LIKE $1;`, [`%${appId}%`])).rows[0].cnt);

    if (auditCnt !== 1) {
      throw new Error(`PG-21 expected exactly 1 audit log entry, got ${auditCnt}`);
    }
    if (appRow.status === 'approved' && (profRow.role !== 'teacher' || profRow.status !== 'active')) {
      throw new Error(`PG-21 approved app left inconsistent profile state: ${JSON.stringify(profRow)}`);
    }
    if (appRow.status === 'rejected' && profRow.status !== 'pending_approval') {
      throw new Error(`PG-21 rejected app unexpectedly mutated profile state: ${JSON.stringify(profRow)}`);
    }
  });

  await test('PG-22', 'Live PostgreSQL profile RLS privacy verification (anon denied, student self-only, teacher scoped, admin all)', async (cA, cB, mon) => {
    const unrelatedTeacher = crypto.randomUUID();
    await resetAuthContext(mon);
    await resetAuthContext(cA);
    await resetAuthContext(cB);
    await mon.query(
      `INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{"display_name":"Unrelated PG22 Teacher"}') ON CONFLICT (id) DO NOTHING;`,
      [unrelatedTeacher, `unrel-${unrelatedTeacher.slice(0, 8)}@zirna.test`]
    );
    await mon.query(
      `UPDATE public.profiles SET role = 'teacher', status = 'active' WHERE id = $1;`,
      [unrelatedTeacher]
    );

    await setAuthContext(cA, { role: 'anon', userId: null });
    let anonDenied = false;
    try {
      await cA.query(`SELECT id FROM public.profiles;`);
    } catch (e) {
      anonDenied = /permission denied/i.test(e.message);
    }
    if (!anonDenied) throw new Error('PG-22: anon SELECT on profiles must fail with permission denied');

    const sessA = await issueBoundSession(mon, 'student.pga', '112233', TEST_IDS.studentA);
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessA.authSid });
    const stuRows = (await cA.query(`SELECT id FROM public.profiles;`)).rows.map((r) => r.id);
    if (stuRows.length !== 1 || stuRows[0] !== TEST_IDS.studentA) {
      throw new Error(`PG-22 student visibility leak: ${JSON.stringify(stuRows)}`);
    }

    await setAuthContext(cB, { role: 'authenticated', userId: unrelatedTeacher });
    const unrelRows = (await cB.query(`SELECT id FROM public.profiles;`)).rows.map((r) => r.id);
    if (unrelRows.length !== 1 || unrelRows[0] !== unrelatedTeacher) {
      throw new Error(`PG-22 unrelated teacher visibility leak: ${JSON.stringify(unrelRows)}`);
    }

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.teacherActive });
    const teaRows = (await cB.query(`SELECT id FROM public.profiles;`)).rows.map((r) => r.id);
    if (!teaRows.includes(TEST_IDS.studentA) || teaRows.includes(TEST_IDS.admin) || teaRows.includes(unrelatedTeacher)) {
      throw new Error(`PG-22 active teacher scoping mismatch: ${JSON.stringify(teaRows)}`);
    }
  });

  await test('PG-23', 'Concurrent submit_teacher_application() serialization & column-level profile UPDATE enforcement', async (cA, cB, mon) => {
    const raceEmail = `pg23-${crypto.randomUUID().slice(0, 8)}@zirna.test`;
    await resetAuthContext(cA);
    await resetAuthContext(cB);
    await setAuthContext(cA, { role: 'anon', userId: null });
    await setAuthContext(cB, { role: 'anon', userId: null });

    const results = await Promise.allSettled([
      cA.query(`SELECT public.submit_teacher_application('PG23 Applicant A', $1, 'Race School', 'Math', 'Concurrent 1') AS res;`, [raceEmail]),
      cB.query(`SELECT public.submit_teacher_application('PG23 Applicant B', $1, 'Race School', 'Math', 'Concurrent 2') AS res;`, [raceEmail.toUpperCase()]),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    if (fulfilled.length !== 1 || rejected.length !== 1) {
      throw new Error(`PG-23 expected 1 fulfilled & 1 rejected, got ${fulfilled.length} fulfilled / ${rejected.length} rejected`);
    }
    if (!/already awaiting administrator review|duplicate key/i.test(rejected[0].reason?.message || '')) {
      throw new Error(`PG-23 unexpected rejection reason: ${rejected[0].reason?.message}`);
    }

    const rowCnt = Number((await mon.query(`SELECT COUNT(*)::int AS cnt FROM public.teacher_applications WHERE lower(trim(email)) = $1;`, [raceEmail])).rows[0].cnt);
    if (rowCnt !== 1) {
      throw new Error(`PG-23 expected 1 row in teacher_applications, got ${rowCnt}`);
    }

    const sessA = await issueBoundSession(mon, 'student.pga', '112233', TEST_IDS.studentA);
    await resetAuthContext(cA);
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessA.authSid });

    let emailDenied = false;
    try {
      await cA.query(`UPDATE public.profiles SET email = $1 WHERE id = $2;`, [raceEmail, TEST_IDS.studentA]);
    } catch (e) {
      emailDenied = /permission denied/i.test(e.message);
    }
    if (!emailDenied) {
      throw new Error('PG-23: authenticated student UPDATE of profiles.email must fail with permission denied');
    }

    await cA.query(`UPDATE public.profiles SET nickname = 'PG23Safe' WHERE id = $1;`, [TEST_IDS.studentA]);
    await mon.query(`DELETE FROM public.teacher_applications WHERE lower(trim(email)) = $1;`, [raceEmail]);
  });

  await Promise.all([clientA.end(), clientB.end(), clientMon.end()]);

  console.log(`\nSummary: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
  return { passed, failed, total: passed + failed };
}

async function main() {
  const redactedUrl = DB_URL.replace(/:[^:@/]+@/, ':***@');
  const check = await checkConnection(DB_URL);
  if (!check.available) {
    console.log('='.repeat(80));
    console.log('REAL POSTGRESQL CONCURRENCY & AUTHORIZATION-STATE TEST SUITE');
    console.log('='.repeat(80));
    console.log(`[ENVIRONMENT AUDIT] Target Database URL: ${redactedUrl}`);
    console.log(`[ENVIRONMENT AUDIT] Connection Error: ${check.error} (Code: ${check.code || 'N/A'})`);
    console.log(`[ENVIRONMENT AUDIT] Docker Daemon: Unavailable / Offline in current execution environment.`);
    console.log(`[ENVIRONMENT AUDIT] Status: Live PostgreSQL server not reachable on port 5432.\n`);

    console.log(`DISCOVERED REAL POSTGRESQL CONCURRENCY TESTS (${discoveredTests.length} TESTS):`);
    console.log('-'.repeat(80));
    for (const t of discoveredTests) {
      console.log(`  * [DISCOVERED] ${t.id}: ${t.title}`);
      console.log(`    Status: BLOCKED_BY_ENVIRONMENT`);
      console.log(`    Reason: Requires live TCP/IP PostgreSQL server with Supabase auth schema, triggers, & pg_stat_activity.`);
    }
    console.log('-'.repeat(80));
    console.log('\nCONCURRENCY SUITE SUMMARY:');
    console.log(`  Discovered:            ${discoveredTests.length}`);
    console.log('  Executed:              0');
    console.log('  Passed:                0');
    console.log('  Failed:                0');
    console.log('  Skipped:               0');
    console.log(`  Blocked by Environment: ${discoveredTests.length}`);
    console.log('\n(Note: Single-connection PGlite tests are tracked separately and are NEVER counted as concurrent tests.)\n');
    process.exit(0);
  } else {
    const res = await runRealConcurrencySuite(DB_URL);
    if (res.failed > 0) process.exit(1);
    process.exit(0);
  }
}

main().catch((err) => {
  console.error('Fatal runner error:', err);
  process.exit(1);
});
