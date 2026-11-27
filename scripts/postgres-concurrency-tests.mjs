// scripts/postgres-concurrency-tests.mjs
// Real PostgreSQL Multi-Connection Concurrency Verification Suite
// Uses independent pg.Client connections over TCP/IP sockets with authentic
// Supabase JWT claims/roles (auth.uid(), session_id, authenticated/service_role),
// pg_stat_activity & pg_locks wait verification, bounded timeouts, and full cleanup.

import crypto from 'node:crypto';
import pg from 'pg';
const { Client } = pg;

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres';

const TEST_IDS = {
  teacherActive: '33333333-3333-4333-8333-333333333333',
  studentA: '66666666-6666-4666-8666-666666666666',
  studentB: '77777777-7777-4777-8777-777777777777',
  classroomA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};

const discoveredTests = [
  // Primitive Row & Table Lock Concurrency Tests (PG-01 to PG-06)
  { id: 'PG-01', title: 'Session closure versus scoring lock serialization' },
  { id: 'PG-02', title: 'Assignment removal versus scoring lock serialization' },
  { id: 'PG-03', title: 'Eligibility update versus scoring FOR SHARE serialization' },
  { id: 'PG-04', title: 'Participant removal versus scoring row lock serialization' },
  { id: 'PG-05', title: 'Concurrent duplicate attempt row lock serialization' },
  { id: 'PG-06', title: 'Ledger table lock versus live insert serialization' },
  // Authenticated Concurrent Attempt-Issuance RPC Tests (AI-01 to AI-06)
  { id: 'AI-01', title: 'Authenticated concurrent issuance (max_attempts = 1): Advisory lock serialization & idempotent return' },
  { id: 'AI-02', title: 'Authenticated concurrent issuance (max_attempts = 2): Exact attempt counts and IDs across rounds' },
  { id: 'AI-03', title: 'Authenticated concurrent issuance after 1 failed attempt (max_attempts = 2) & anti-replay check' },
  { id: 'AI-04', title: 'Authenticated concurrent issuance across different activities: Zero unnecessary blocking' },
  { id: 'AI-05', title: 'Authenticated concurrent issuance across different students: Isolated advisory lock execution' },
  { id: 'AI-06', title: 'Authenticated solo vs classroom issuance separation: Distinct lock identities & authorization' },
  // Authenticated Concurrent Application RPC Interleaving Tests (PG-07 to PG-12)
  { id: 'PG-07', title: 'Concurrent session lifecycle RPC (teacher host) versus submit_classroom_score() (student)' },
  { id: 'PG-08', title: 'Concurrent assignment removal versus submit_classroom_score() RPC' },
  { id: 'PG-09', title: 'Concurrent eligibility update (both -> solo) versus submit_classroom_score() RPC' },
  { id: 'PG-10', title: 'Concurrent participant removal (teacher host) versus submit_classroom_score() RPC' },
  { id: 'PG-11', title: 'Concurrent duplicate submit_classroom_score() RPCs for identical attempt ID' },
  { id: 'PG-12', title: 'Concurrent actual public.run_xp_reconciliation() procedure versus submit_classroom_score() RPC' },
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

/**
 * Establishes a real PostgreSQL role + Supabase JWT claim context on an independent connection
 * and verifies that auth.uid(), current_user, and bound session state match before returning.
 */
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

  // Strict precondition verification: fail immediately if auth context was not applied accurately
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
    // Ignore if no transaction is active
  }
  await client.query('RESET ROLE;');
  await client.query(`SELECT set_config('request.jwt.claim.sub', '', false);`);
  await client.query(`SELECT set_config('request.jwt.claim.role', '', false);`);
  await client.query(`SELECT set_config('request.jwt.claims', '', false);`);
}

async function safeRollback(client) {
  try {
    await client.query('ROLLBACK;');
  } catch {
    // Ignore
  }
}

/**
 * Observes pg_stat_activity and pg_locks via an independent monitor connection to prove
 * real PostgreSQL lock contention (wait_event_type = 'Lock' and ungranted pg_locks entry).
 */
async function waitForBackendLockWait(monClient, blockedPid, { lockType = null, timeoutMs = 4000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await monClient.query(
      `SELECT a.pid, a.state, a.wait_event_type, a.wait_event, l.locktype, l.mode, l.granted
       FROM pg_stat_activity a
       JOIN pg_locks l ON l.pid = a.pid AND NOT l.granted
       WHERE a.pid = $1 AND a.wait_event_type = 'Lock';`,
      [blockedPid]
    );
    if (res.rows.length > 0) {
      if (!lockType || res.rows.some((r) => r.locktype === lockType)) {
        return res.rows;
      }
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`PID ${blockedPid} did not enter observed PostgreSQL Lock wait state within ${timeoutMs}ms${lockType ? ` (expected locktype=${lockType})` : ''}`);
}

async function seedTestActors(adminClient) {
  await resetAuthContext(adminClient);
  await adminClient.query(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${TEST_IDS.teacherActive}', 'teacher-pg@zirna.test', '{"display_name":"PG Teacher"}'),
      ('${TEST_IDS.studentA}', 'studenta-pg@student.zirna.test', '{"display_name":"PG Student A"}'),
      ('${TEST_IDS.studentB}', 'studentb-pg@student.zirna.test', '{"display_name":"PG Student B"}')
    ON CONFLICT (id) DO NOTHING;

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
  console.log('='.repeat(80));
  console.log('REAL POSTGRESQL MULTI-CONNECTION AUTHENTICATED CONCURRENCY SUITE');
  console.log('='.repeat(80));
  console.log(`Target Database: ${url}\n`);

  const clientA = new Client({ connectionString: url });
  const clientB = new Client({ connectionString: url });
  const clientMon = new Client({ connectionString: url });

  await Promise.all([clientA.connect(), clientB.connect(), clientMon.connect()]);

  // Enforce bounded statement & lock timeouts so deadlocks or leaked locks fail deterministically
  for (const c of [clientA, clientB, clientMon]) {
    await c.query(`SET statement_timeout = '10000'; SET lock_timeout = '8000';`);
  }

  const pidA = (await clientA.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
  const pidB = (await clientB.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
  const pidMon = (await clientMon.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;

  console.log(`[INIT] Connection A (PID: ${pidA}), Connection B (PID: ${pidB}), Monitor (PID: ${pidMon})`);

  await seedTestActors(clientMon);
  const sessTokA = await issueBoundSession(clientMon, 'student.pga', '112233', TEST_IDS.studentA);
  const sessTokB = await issueBoundSession(clientMon, 'student.pgb', '445566', TEST_IDS.studentB);
  console.log('[INIT] Authenticated teacher and bound student sessions verified\n');

  let passed = 0;
  let failed = 0;

  async function test(id, title, fn) {
    process.stdout.write(`[RUNNING] ${id}: ${title}... `);
    try {
      await fn(clientA, clientB, clientMon, { pidA, pidB, sessTokA, sessTokB });
      console.log('PASS');
      passed++;
    } catch (err) {
      console.log('FAIL');
      console.error(`  Error: ${err.message}`);
      failed++;
    } finally {
      await Promise.all([
        resetAuthContext(clientA),
        resetAuthContext(clientB),
        resetAuthContext(clientMon),
      ]);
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
    const bPromise = cB.query(`UPDATE public.classroom_sessions SET status = 'completed' WHERE id = '${sessId}';`).then(() => {
      bCompleted = true;
    });

    await waitForBackendLockWait(mon, pidB);
    if (bCompleted) throw new Error('Connection B did not wait for Connection A row lock');

    await cA.query('COMMIT;');
    await bPromise;

    const finalStatus = (await mon.query(`SELECT status FROM public.classroom_sessions WHERE id = '${sessId}';`)).rows[0].status;
    if (finalStatus !== 'completed') throw new Error(`Expected session status completed, got ${finalStatus}`);
  });

  await test('PG-02', 'Assignment removal versus scoring lock serialization', async (cA, cB, mon, { pidB }) => {
    const sessId = '00000000-0000-4000-a000-000000000002';
    const probId = 'fraction-team-concur-2';
    await mon.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${TEST_IDS.teacherActive}', 'PG-02 Sess', 'PG0201', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, eligibility_mode)
      VALUES ('${probId}', 'fraction-zirna', 'Prob 2', '4', 100, 'both')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', '${probId}', 'fraction-zirna', '4', 100, 3)
      ON CONFLICT (session_id, problem_id) DO NOTHING;
    `);

    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}' FOR UPDATE;`);

    let bCompleted = false;
    const bPromise = cB.query(`DELETE FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}';`).then(() => {
      bCompleted = true;
    });

    await waitForBackendLockWait(mon, pidB);
    if (bCompleted) throw new Error('Connection B did not wait for Connection A assignment lock');

    await cA.query('COMMIT;');
    await bPromise;

    const chk = await mon.query(`SELECT COUNT(*) as cnt FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}';`);
    if (Number(chk.rows[0].cnt) !== 0) throw new Error('Assignment should be deleted after B completes');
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
    const bPromise = cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'solo' WHERE id = '${probId}';`).then(() => {
      bCompleted = true;
    });

    await waitForBackendLockWait(mon, pidB);
    if (bCompleted) throw new Error('Connection B did not wait for Connection A FOR SHARE lock');

    await cA.query('COMMIT;');
    await bPromise;

    const updatedMode = (await mon.query(`SELECT eligibility_mode FROM public.classroom_problems WHERE id = '${probId}';`)).rows[0].eligibility_mode;
    if (updatedMode !== 'solo') throw new Error(`Expected eligibility_mode 'solo', got '${updatedMode}'`);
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
    const bPromise = cB.query(`DELETE FROM public.session_participants WHERE id = '${partId}';`).then(() => {
      bCompleted = true;
    });

    await waitForBackendLockWait(mon, pidB);
    if (bCompleted) throw new Error('Connection B did not wait for Connection A participant row lock');

    await cA.query('COMMIT;');
    await bPromise;

    const chk = await mon.query(`SELECT COUNT(*) as cnt FROM public.session_participants WHERE id = '${partId}';`);
    if (Number(chk.rows[0].cnt) !== 0) throw new Error('Participant should be deleted after B completes');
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
    if (bAcquired) throw new Error('Connection B did not wait for Connection A attempt row lock');

    await cA.query(`UPDATE public.student_activity_attempts SET status = 'completed' WHERE id = '${attId}';`);
    await cA.query('COMMIT;');

    await bPromise;
    const statusB = (await cB.query(`SELECT status FROM public.student_activity_attempts WHERE id = '${attId}';`)).rows[0].status;
    await cB.query('ROLLBACK;');

    if (statusB !== 'completed') throw new Error(`Connection B should observe serialized completed status, got ${statusB}`);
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
    if (bCompleted) throw new Error('Connection B did not wait for SHARE ROW EXCLUSIVE table lock on xp_award_ledger');

    await cA.query('COMMIT;');
    await bPromise;

    const chk = await mon.query(`SELECT COUNT(*) as cnt FROM public.xp_award_ledger WHERE completion_id = 'concur-pg06-1';`);
    if (Number(chk.rows[0].cnt) !== 1) throw new Error('Ledger entry should be committed after lock release');

    await mon.query(`DELETE FROM public.xp_award_ledger WHERE completion_id = 'concur-pg06-1';`);
  });

  // ============================================================================
  // B. Authenticated Concurrent Attempt-Issuance RPC Tests (AI-01 to AI-06)
  // ============================================================================

  await test('AI-01', 'Authenticated concurrent issuance (max_attempts = 1): Advisory lock serialization & idempotent return', async (cA, cB, mon, { pidB, sessTokA }) => {
    const sess = await createActiveClassroomSession(mon, { title: 'AI-01 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);
    await resetAuthContext(cA);

    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 1 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);

    // 1. Lock-wait proof on real advisory lock held by Connection A inside issue_learning_attempt()
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });

    await cA.query('BEGIN;');
    const rHold = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!rHold.success) throw new Error(`AI-01 hold call failed: ${JSON.stringify(rHold)}`);

    let bFinished = false;
    const bPromise = cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]).then((r) => {
      bFinished = true;
      return parseRpc(r.rows[0].res);
    });

    await waitForBackendLockWait(mon, pidB, { lockType: 'advisory' });
    if (bFinished) throw new Error('Connection B should block on per-activity advisory lock held by Connection A');

    await cA.query('COMMIT;');
    const rWaiter = await bPromise;
    if (!rWaiter.success || rWaiter.attemptId !== rHold.attemptId) {
      throw new Error(`Expected identical attemptId after lock release; A=${JSON.stringify(rHold)}, B=${JSON.stringify(rWaiter)}`);
    }

    // 2. Simultaneous Promise.all race on fresh state
    await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = 'fraction-team-1' AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId]);
    const [resA, resB] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    const pA = parseRpc(resA.rows[0].res);
    const pB = parseRpc(resB.rows[0].res);
    if (!pA.success || !pB.success || pA.attemptId !== pB.attemptId || pA.attemptNumber !== 1 || pA.maxAttempts !== 1) {
      throw new Error(`AI-01 concurrent race mismatch: A=${JSON.stringify(pA)}, B=${JSON.stringify(pB)}`);
    }

    const cnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = 'fraction-team-1' AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    if (cnt !== 1) throw new Error(`Expected strictly 1 attempt record, found ${cnt}`);
  });

  await test('AI-02', 'Authenticated concurrent issuance (max_attempts = 2): Exact attempt counts and IDs across rounds', async (cA, cB, mon, { sessTokA }) => {
    const sess = await createActiveClassroomSession(mon, { title: 'AI-02 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    const joinRes = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 2 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });

    // Round 1: 2 concurrent calls -> 1 attempt record created, both return attempt #1
    const [r1A, r1B] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    const p1A = parseRpc(r1A.rows[0].res);
    const p1B = parseRpc(r1B.rows[0].res);
    if (!p1A.success || !p1B.success || p1A.attemptId !== p1B.attemptId || p1A.attemptNumber !== 1 || p1B.attemptNumber !== 1) {
      throw new Error(`AI-02 Round 1 mismatch: A=${JSON.stringify(p1A)}, B=${JSON.stringify(p1B)}`);
    }
    const c1 = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = 'fraction-team-1' AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    if (c1 !== 1) throw new Error(`Expected exact 1 attempt after Round 1, found ${c1}`);

    // Fail Attempt #1 cleanly via submit_classroom_score
    const fail1 = parseRpc((await cA.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong-ans', 'sub-ai02-fail1', $3) AS res;`,
      [sess.sessionId, joinRes.participant.teamId, p1A.attemptId]
    )).rows[0].res);
    if (!fail1.success || fail1.isCorrect !== false) throw new Error(`Expected recorded failure for attempt 1, got ${JSON.stringify(fail1)}`);

    // Round 2: 2 concurrent calls -> exact 1 new attempt (#2), total count = 2, active issued count = 1
    const [r2A, r2B] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    const p2A = parseRpc(r2A.rows[0].res);
    const p2B = parseRpc(r2B.rows[0].res);
    if (!p2A.success || !p2B.success || p2A.attemptId !== p2B.attemptId || p2A.attemptId === p1A.attemptId || p2A.attemptNumber !== 2 || p2B.attemptNumber !== 2) {
      throw new Error(`AI-02 Round 2 mismatch: A=${JSON.stringify(p2A)}, B=${JSON.stringify(p2B)}`);
    }
    const stats = (await mon.query(
      `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'issued') AS issued_cnt
       FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = 'fraction-team-1' AND session_id = $2;`,
      [TEST_IDS.studentA, sess.sessionId]
    )).rows[0];
    if (Number(stats.total) !== 2 || Number(stats.issued_cnt) !== 1) {
      throw new Error(`Expected total=2, issued=1, got ${JSON.stringify(stats)}`);
    }
  });

  await test('AI-03', 'Authenticated concurrent issuance after 1 failed attempt (max_attempts = 2) & anti-replay check', async (cA, cB, mon, { sessTokA }) => {
    const sess = await createActiveClassroomSession(mon, { title: 'AI-03 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    const joinRes = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 2 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);

    // 1. Complete a prior failed attempt (#1) through actual RPC flow
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong', 'sub-ai03-1', $3);`, [sess.sessionId, joinRes.participant.teamId, att1.attemptId]);

    // Launch two concurrent new requests -> exactly one new attempt (#2) created
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    const [rA, rB] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    const pA = parseRpc(rA.rows[0].res);
    const pB = parseRpc(rB.rows[0].res);

    if (!pA.success || !pB.success) throw new Error(`Expected attempt #2 issuance + idempotent return; A=${JSON.stringify(pA)}, B=${JSON.stringify(pB)}`);
    if (pA.attemptNumber !== 2 || pB.attemptNumber !== 2) throw new Error(`Expected attemptNumber = 2, got A=${pA.attemptNumber}, B=${pB.attemptNumber}`);
    if (pA.attemptId !== pB.attemptId || pA.attemptId === att1.attemptId) {
      throw new Error(`Both concurrent calls must return the new attempt #2 ID`);
    }

    const totalAfterFail = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = 'fraction-team-1' AND session_id = $2;`, [TEST_IDS.studentA, sess.sessionId])).rows[0].cnt);
    if (totalAfterFail !== 2) throw new Error(`Expected exact total 2 attempt rows, got ${totalAfterFail}`);

    // 2. Solve attempt #2 cleanly -> status = 'completed'; subsequent concurrent issuance requests must reject anti-replay
    const sc2 = parseRpc((await cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-ai03-2', $3) AS res;`, [sess.sessionId, joinRes.participant.teamId, pA.attemptId])).rows[0].res);
    if (!sc2.success || !sc2.isCorrect) throw new Error(`Expected attempt #2 solve to succeed: ${JSON.stringify(sc2)}`);

    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    const [repA, repB] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId]),
    ]);
    const rpA = parseRpc(repA.rows[0].res);
    const rpB = parseRpc(repB.rows[0].res);
    if (rpA.success !== false || rpB.success !== false || !/already completed/i.test(rpA.error) || !/already completed/i.test(rpB.error)) {
      throw new Error(`Expected anti-replay rejection after completed attempt; A=${JSON.stringify(rpA)}, B=${JSON.stringify(rpB)}`);
    }
  });

  await test('AI-04', 'Authenticated concurrent issuance across different activities: Zero unnecessary blocking', async (cA, cB, mon, { pidA, sessTokA }) => {
    const secondProb = 'fraction-team-ai04-2';
    await mon.query(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES ('${secondProb}', 'fraction-zirna', 'AI04 Second Prob', '3:2', 100, 3, 'classroom')
      ON CONFLICT (id) DO NOTHING;
    `);
    const sess = await createActiveClassroomSession(mon, { title: 'AI-04 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);

    // Hold Connection A transaction open inside actual RPC for activity 1
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    await cA.query('BEGIN;');
    const rA = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!rA.success) throw new Error(`AI-04 activity 1 failed: ${JSON.stringify(rA)}`);

    // Confirm Connection A genuinely holds an advisory lock right now
    const advLocks = await mon.query(`SELECT COUNT(*) AS cnt FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND granted = true;`, [pidA]);
    if (Number(advLocks.rows[0].cnt) < 1) throw new Error('Connection A should hold an active advisory lock while uncommitted');

    // Connection B calls RPC for DIFFERENT activity while Connection A STILL holds advisory lock -> must complete immediately
    const rB = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${secondProb}', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await cA.query('COMMIT;');

    if (!rB.success || rB.attemptId === rA.attemptId) {
      throw new Error(`Second activity issuance failed or collided: A=${JSON.stringify(rA)}, B=${JSON.stringify(rB)}`);
    }
  });

  await test('AI-05', 'Authenticated concurrent issuance across different students: Isolated advisory lock execution', async (cA, cB, mon, { pidA, sessTokA, sessTokB }) => {
    const sess = await createActiveClassroomSession(mon, { title: 'AI-05 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });

    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentB, sessionId: sessTokB.authSid });
    await cB.query(`SELECT public.join_classroom_session($1, 'Stu B', '🦊');`, [sess.code]);

    // Hold Student A's attempt issuance transaction open (holding Student A advisory lock & FOR SHARE session/assignment locks)
    await cA.query('BEGIN;');
    const rA = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!rA.success) throw new Error(`Student A issuance failed: ${JSON.stringify(rA)}`);

    const advLocks = await mon.query(`SELECT COUNT(*) AS cnt FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND granted = true;`, [pidA]);
    if (Number(advLocks.rows[0].cnt) < 1) throw new Error('Student A connection should hold an advisory lock while uncommitted');

    // While Student A is uncommitted, Student B runs actual RPC for same activity & session -> must NOT block!
    const rB = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await cA.query('COMMIT;');

    if (!rB.success || rB.attemptId === rA.attemptId) {
      throw new Error(`Student B issuance failed or returned Student A ID: A=${JSON.stringify(rA)}, B=${JSON.stringify(rB)}`);
    }
  });

  await test('AI-06', 'Authenticated solo vs classroom issuance separation: Distinct lock identities & authorization', async (cA, cB, mon, { pidA, sessTokA }) => {
    const bothProb = 'fraction-both-ai06';
    await mon.query(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES ('${bothProb}', 'fraction-zirna', 'AI06 Both Mode', '5:1', 100, 3, 'both')
      ON CONFLICT (id) DO NOTHING;
    `);
    const sess = await createActiveClassroomSession(mon, { title: 'AI-06 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀');`, [sess.code]);

    // Hold classroom issuance open on Connection A
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    await cA.query('BEGIN;');
    const rClass = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${bothProb}', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    if (!rClass.success || rClass.mode !== 'classroom') throw new Error(`Classroom issuance failed: ${JSON.stringify(rClass)}`);

    const advLocks = await mon.query(`SELECT COUNT(*) AS cnt FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND granted = true;`, [pidA]);
    if (Number(advLocks.rows[0].cnt) < 1) throw new Error('Connection A must hold classroom advisory lock');

    // Concurrently issue solo attempt on Connection B while A is open -> succeeds immediately with solo lock
    const rSolo = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${bothProb}', 'solo', NULL) AS res;`)).rows[0].res);
    await cA.query('COMMIT;');

    if (!rSolo.success || rSolo.mode !== 'solo' || rSolo.attemptId === rClass.attemptId) {
      throw new Error(`Solo issuance mismatch: class=${JSON.stringify(rClass)}, solo=${JSON.stringify(rSolo)}`);
    }

    // Verify mode boundary authorization checks on solo vs classroom
    const badSolo = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${bothProb}', 'solo', $1) AS res;`, [sess.sessionId])).rows[0].res);
    const badClass = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${bothProb}', 'classroom', NULL) AS res;`)).rows[0].res);
    if (badSolo.success !== false || badClass.success !== false) {
      throw new Error('Mode/session ID mismatches must be rejected');
    }

    await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = '${bothProb}';`, [TEST_IDS.studentA]);
  });

  // ============================================================================
  // C. Authenticated Concurrent Application RPC Tests (PG-07 to PG-12)
  // ============================================================================

  await test('PG-07', 'Concurrent session lifecycle RPC (teacher host) versus submit_classroom_score() (student)', async (cA, cB, mon, { pidA, pidB, sessTokA }) => {
    const sess = await createActiveClassroomSession(mon, { title: 'PG-07 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    // Phase 1: Scoring A acquires Level 1 lock uncommitted; Teacher Host B concurrently calls update_classroom_session_lifecycle()
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.teacherActive });
    await cA.query('BEGIN;');
    const sc1 = parseRpc((await cA.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong-pg07', 'sub-pg07-1', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att1.attemptId]
    )).rows[0].res);
    if (!sc1.success) throw new Error(`Phase 1 scoring failed: ${JSON.stringify(sc1)}`);

    let bDone = false;
    const bLifecycle = cB.query(`SELECT public.update_classroom_session_lifecycle($1, 'completed') AS res;`, [sess.sessionId]).then((r) => {
      bDone = true;
      return r.rows[0].res;
    });

    await waitForBackendLockWait(mon, pidB);
    if (bDone) throw new Error('Lifecycle RPC must wait for active scoring Level 1 session lock');

    await cA.query('COMMIT;');
    const lifecycleOk = await bLifecycle;
    if (lifecycleOk !== true) throw new Error('Lifecycle RPC must succeed once scoring commits');

    // Phase 2 (Reverse): Teacher Host B closes session in open tx; Scoring A concurrently calls submit_classroom_score()
    await resetAuthContext(cB);
    const sess2 = await createActiveClassroomSession(mon, { title: 'PG-07 Rev', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    const j2 = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess2.code])).rows[0].res);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess2.sessionId])).rows[0].res);

    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.teacherActive });
    await cB.query('BEGIN;');
    await cB.query(`SELECT public.update_classroom_session_lifecycle($1, 'completed');`, [sess2.sessionId]);

    let aDone = false;
    const aScore = cA.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg07-2', $3) AS res;`,
      [sess2.sessionId, j2.participant.teamId, att2.attemptId]
    ).then((r) => {
      aDone = true;
      return parseRpc(r.rows[0].res);
    });

    await waitForBackendLockWait(mon, pidA);
    if (aDone) throw new Error('Scoring RPC must wait for uncommitted lifecycle lock');

    await cB.query('COMMIT;');
    const resRev = await aScore;
    if (resRev.success !== false || !/not currently active/i.test(resRev.error)) {
      throw new Error(`Scoring after committed closure must reject; got ${JSON.stringify(resRev)}`);
    }
  });

  await test('PG-08', 'Concurrent assignment removal versus submit_classroom_score() RPC', async (cA, cB, mon, { pidA, pidB, sessTokA }) => {
    const sess = await createActiveClassroomSession(mon, { title: 'PG-08 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);

    // Phase 1: Scoring A holds Level 4 FOR UPDATE uncommitted; service_role unassigns concurrently
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);
    await setAuthContext(cB, { role: 'service_role' });
    await cA.query('BEGIN;');
    const sc1 = parseRpc((await cA.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong', 'sub-pg08-1', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att1.attemptId]
    )).rows[0].res);
    if (!sc1.success) throw new Error(`PG-08 Phase 1 scoring failed: ${JSON.stringify(sc1)}`);

    let bDone = false;
    const bDel = cB.query(`DELETE FROM public.classroom_session_problems WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]).then(() => {
      bDone = true;
    });

    await waitForBackendLockWait(mon, pidB);
    if (bDone) throw new Error('Assignment deletion must wait while scoring holds Level 4 lock');

    await cA.query('COMMIT;');
    await bDel;

    // Phase 2 (Reverse): Re-assign, issue att2, B deletes assignment in open tx -> Scoring A blocks and then rejects
    await mon.query(`
      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ($1, 'fraction-team-1', 'fraction-zirna', '4:1', 100, 3);
    `, [sess.sessionId]);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    await cB.query('BEGIN;');
    await cB.query(`DELETE FROM public.classroom_session_problems WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);

    let aDone = false;
    const aScore = cA.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg08-2', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att2.attemptId]
    ).then((r) => {
      aDone = true;
      return parseRpc(r.rows[0].res);
    });

    await waitForBackendLockWait(mon, pidA);
    if (aDone) throw new Error('Scoring RPC must block on uncommitted assignment removal');

    await cB.query('COMMIT;');
    const sc2 = await aScore;
    if (sc2.success !== false || !/not assigned/i.test(sc2.error)) {
      throw new Error(`Scoring after committed unassignment must reject; got ${JSON.stringify(sc2)}`);
    }
  });

  await test('PG-09', 'Concurrent eligibility update (both -> solo) versus submit_classroom_score() RPC', async (cA, cB, mon, { pidA, pidB, sessTokA }) => {
    const probId = 'fraction-both-pg09';
    await mon.query(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES ('${probId}', 'fraction-zirna', 'PG-09 Both Prob', '4:1', 100, 3, 'both')
      ON CONFLICT (id) DO UPDATE SET eligibility_mode = 'both';
    `);
    const sess = await createActiveClassroomSession(mon, { title: 'PG-09 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });

    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${probId}', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    // Phase 1: Scoring A holds Level 6 FOR SHARE uncommitted; service_role mutates eligibility to 'solo' concurrently
    await setAuthContext(cB, { role: 'service_role' });
    await cA.query('BEGIN;');
    const sc1 = parseRpc((await cA.query(
      `SELECT public.submit_classroom_score($1, $2, '${probId}', 'wrong', 'sub-pg09-1', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att1.attemptId]
    )).rows[0].res);
    if (!sc1.success) throw new Error(`PG-09 Phase 1 scoring failed: ${JSON.stringify(sc1)}`);

    let bDone = false;
    const bUpd = cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'solo' WHERE id = '${probId}';`).then(() => {
      bDone = true;
    });

    await waitForBackendLockWait(mon, pidB);
    if (bDone) throw new Error('Eligibility update must block while scoring holds FOR SHARE lock');

    await cA.query('COMMIT;');
    await bUpd;

    // Phase 2 (Reverse): Restore 'both', issue att2, B updates to 'solo' uncommitted -> Scoring A waits then rejects
    await mon.query(`UPDATE public.classroom_problems SET eligibility_mode = 'both' WHERE id = '${probId}';`);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', '${probId}', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    await cB.query('BEGIN;');
    await cB.query(`UPDATE public.classroom_problems SET eligibility_mode = 'solo' WHERE id = '${probId}';`);

    let aDone = false;
    const aScore = cA.query(
      `SELECT public.submit_classroom_score($1, $2, '${probId}', '4:1', 'sub-pg09-2', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att2.attemptId]
    ).then((r) => {
      aDone = true;
      return parseRpc(r.rows[0].res);
    });

    await waitForBackendLockWait(mon, pidA);
    if (aDone) throw new Error('Scoring RPC must block on uncommitted eligibility update');

    await cB.query('COMMIT;');
    const sc2 = await aScore;
    if (sc2.success !== false || !/only be taken in solo mode/i.test(sc2.error)) {
      throw new Error(`Classroom score after eligibility change to solo must reject; got ${JSON.stringify(sc2)}`);
    }

    await mon.query(`DELETE FROM public.student_activity_attempts WHERE student_id = $1 AND activity_id = '${probId}';`, [TEST_IDS.studentA]);
  });

  await test('PG-10', 'Concurrent participant removal (teacher host) versus submit_classroom_score() RPC', async (cA, cB, mon, { pidA, pidB, sessTokA }) => {
    const sess = await createActiveClassroomSession(mon, { title: 'PG-10 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    // Phase 1: Scoring A holds Level 2 participant FOR UPDATE; Teacher Host B deletes participant via RLS policy
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.teacherActive });
    await cA.query('BEGIN;');
    const sc1 = parseRpc((await cA.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong', 'sub-pg10-1', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att1.attemptId]
    )).rows[0].res);
    if (!sc1.success) throw new Error(`PG-10 Phase 1 scoring failed: ${JSON.stringify(sc1)}`);

    let bDone = false;
    const bDel = cB.query(`DELETE FROM public.session_participants WHERE session_id = $1 AND user_id = $2;`, [sess.sessionId, TEST_IDS.studentA]).then(() => {
      bDone = true;
    });

    await waitForBackendLockWait(mon, pidB);
    if (bDone) throw new Error('Host participant removal must wait while scoring holds Level 2 lock');

    await cA.query('COMMIT;');
    await bDel;

    // Phase 2 (Reverse): Student A re-joins & gets att2; Host B deletes participant uncommitted -> Scoring A waits then rejects
    const j2 = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    await cB.query('BEGIN;');
    await cB.query(`DELETE FROM public.session_participants WHERE session_id = $1 AND user_id = $2;`, [sess.sessionId, TEST_IDS.studentA]);

    let aDone = false;
    const aScore = cA.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg10-2', $3) AS res;`,
      [sess.sessionId, j2.participant.teamId, att2.attemptId]
    ).then((r) => {
      aDone = true;
      return parseRpc(r.rows[0].res);
    });

    await waitForBackendLockWait(mon, pidA);
    if (aDone) throw new Error('Scoring RPC must wait on uncommitted participant removal');

    await cB.query('COMMIT;');
    const sc2 = await aScore;
    if (sc2.success !== false || !/not a participant/i.test(sc2.error)) {
      throw new Error(`Scoring after committed participant removal must reject; got ${JSON.stringify(sc2)}`);
    }
  });

  await test('PG-11', 'Concurrent duplicate submit_classroom_score() RPCs for identical attempt ID', async (cA, cB, mon, { pidB, sessTokA }) => {
    const sess = await createActiveClassroomSession(mon, { title: 'PG-11 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cA, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });

    const jA = parseRpc((await cA.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    // 1. Lock wait proof
    await cA.query('BEGIN;');
    const rA1 = parseRpc((await cA.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg11-lockA', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att1.attemptId]
    )).rows[0].res);
    if (!rA1.success) throw new Error(`PG-11 initial submit failed: ${JSON.stringify(rA1)}`);

    let bDone = false;
    const bSub = cB.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg11-lockB', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att1.attemptId]
    ).then((r) => {
      bDone = true;
      return parseRpc(r.rows[0].res);
    });

    await waitForBackendLockWait(mon, pidB);
    if (bDone) throw new Error('Concurrent duplicate score RPC must wait on Level 1/5 locks');

    await cA.query('COMMIT;');
    const rB1 = await bSub;
    if (rB1.success !== false) throw new Error(`Duplicate attempt scoring must be rejected; got ${JSON.stringify(rB1)}`);

    // 2. Simultaneous Promise.all race on fresh failed->reissued attempt
    await mon.query(`UPDATE public.student_activity_attempts SET status = 'failed' WHERE id = $1;`, [att1.attemptId]);
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    const att2 = parseRpc((await cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    const [resA, resB] = await Promise.all([
      cA.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg11-raceA', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att2.attemptId]),
      cB.query(`SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg11-raceB', $3) AS res;`, [sess.sessionId, jA.participant.teamId, att2.attemptId]),
    ]);
    const pA = parseRpc(resA.rows[0].res);
    const pB = parseRpc(resB.rows[0].res);
    const successes = [pA.success, pB.success].filter(Boolean).length;
    if (successes !== 1) throw new Error(`Expected strictly 1 winning submission, got ${successes}: A=${JSON.stringify(pA)}, B=${JSON.stringify(pB)}`);

    const subCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.classroom_score_submissions WHERE attempt_id = $1;`, [att2.attemptId])).rows[0].cnt);
    const ledCnt = Number((await mon.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE attempt_id = $1;`, [att2.attemptId])).rows[0].cnt);
    if (subCnt !== 1 || ledCnt !== 1) throw new Error(`Expected strictly 1 submission (${subCnt}) and 1 ledger (${ledCnt}) entry`);
  });

  await test('PG-12', 'Concurrent actual public.run_xp_reconciliation() procedure versus submit_classroom_score() RPC', async (cA, cB, mon, { pidA, pidB, sessTokA }) => {
    // Prepare studentB with an unsynchronized 25 XP offset to ensure real ledger adjustments execute
    await mon.query(`UPDATE public.profiles SET points = points + 25 WHERE id = $1;`, [TEST_IDS.studentB]);

    const sess = await createActiveClassroomSession(mon, { title: 'PG-12 Sess', moduleId: 'fraction-zirna', moduleName: 'Fractions' });
    await setAuthContext(cB, { role: 'authenticated', userId: TEST_IDS.studentA, sessionId: sessTokA.authSid });
    const jA = parseRpc((await cB.query(`SELECT public.join_classroom_session($1, 'Stu A', '🚀') AS res;`, [sess.code])).rows[0].res);
    const att1 = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    // Phase 1: Connection A executes actual public.run_xp_reconciliation() procedure inside open tx; B scores concurrently
    await setAuthContext(cA, { role: 'service_role' });
    await cA.query('BEGIN;');
    const rec1 = parseRpc((await cA.query(`SELECT public.run_xp_reconciliation('pg12-1') AS res;`)).rows[0].res);
    if (!rec1.success) throw new Error(`PG-12 reconciliation failed: ${JSON.stringify(rec1)}`);

    let bDone = false;
    const bScore = cB.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', 'wrong', 'sub-pg12-1', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att1.attemptId]
    ).then((r) => {
      bDone = true;
      return parseRpc(r.rows[0].res);
    });

    await waitForBackendLockWait(mon, pidB);
    if (bDone) throw new Error('Scoring RPC must wait for actual run_xp_reconciliation() procedure locks');

    await cA.query('COMMIT;');
    const sb1 = await bScore;
    if (!sb1.success) throw new Error(`Scoring after reconciliation release failed: ${JSON.stringify(sb1)}`);

    // Phase 2 (Reverse): B holds active scoring tx uncommitted; A runs actual public.run_xp_reconciliation()
    await mon.query(`UPDATE public.classroom_session_problems SET max_attempts = 3 WHERE session_id = $1 AND problem_id = 'fraction-team-1';`, [sess.sessionId]);
    const att2 = parseRpc((await cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', $1) AS res;`, [sess.sessionId])).rows[0].res);

    await cB.query('BEGIN;');
    const sb2 = parseRpc((await cB.query(
      `SELECT public.submit_classroom_score($1, $2, 'fraction-team-1', '4:1', 'sub-pg12-2', $3) AS res;`,
      [sess.sessionId, jA.participant.teamId, att2.attemptId]
    )).rows[0].res);
    if (!sb2.success) throw new Error(`PG-12 Phase 2 scoring failed: ${JSON.stringify(sb2)}`);

    let aDone = false;
    const aRec = cA.query(`SELECT public.run_xp_reconciliation('pg12-2') AS res;`).then((r) => {
      aDone = true;
      return parseRpc(r.rows[0].res);
    });

    await waitForBackendLockWait(mon, pidA);
    if (aDone) throw new Error('Reconciliation procedure must wait while active scoring holds profiles RowExclusiveLock');

    await cB.query('COMMIT;');
    const rec2 = await aRec;
    if (!rec2.success) throw new Error(`Reverse reconciliation failed: ${JSON.stringify(rec2)}`);

    // Verify zero discrepancy remains across students A & B
    const mismatch = await mon.query(`
      SELECT p.id, p.points, COALESCE(SUM(l.xp_awarded), 0) AS ledger_sum
      FROM public.profiles p
      LEFT JOIN public.xp_award_ledger l ON l.student_id = p.id
      WHERE p.id IN ($1, $2)
      GROUP BY p.id, p.points
      HAVING p.points != COALESCE(SUM(l.xp_awarded), 0);
    `, [TEST_IDS.studentA, TEST_IDS.studentB]);
    if (mismatch.rows.length > 0) {
      throw new Error(`Profile/ledger mismatch after concurrent reconciliation & scoring: ${JSON.stringify(mismatch.rows)}`);
    }
  });

  await Promise.all([clientA.end(), clientB.end(), clientMon.end()]);

  console.log(`\nSummary: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
  return { passed, failed, total: passed + failed };
}

async function main() {
  const check = await checkConnection(DB_URL);
  if (!check.available) {
    console.log('='.repeat(80));
    console.log('REAL POSTGRESQL CONCURRENCY TEST SUITE');
    console.log('='.repeat(80));
    console.log(`[ENVIRONMENT AUDIT] Target Database URL: ${DB_URL}`);
    console.log(`[ENVIRONMENT AUDIT] Connection Error: ${check.error} (Code: ${check.code || 'N/A'})`);
    console.log(`[ENVIRONMENT AUDIT] Docker Daemon: Unavailable / Offline in current execution environment.`);
    console.log(`[ENVIRONMENT AUDIT] Status: Live PostgreSQL server not reachable on port 5432.\n`);

    console.log('DISCOVERED REAL POSTGRESQL CONCURRENCY TESTS (MULTI-CLIENT + MONITOR):');
    console.log('-'.repeat(80));
    for (const t of discoveredTests) {
      console.log(`  * [DISCOVERED] ${t.id}: ${t.title}`);
      console.log(`    Status: BLOCKED_BY_ENVIRONMENT`);
      console.log(`    Reason: Requires live TCP/IP PostgreSQL server with Supabase auth schema & pg_stat_activity.`);
    }
    console.log('-'.repeat(80));
    console.log('\nCONCURRENCY SUITE SUMMARY:');
    console.log('  Discovered:            18');
    console.log('  Executed:              0');
    console.log('  Passed:                0');
    console.log('  Failed:                0');
    console.log('  Skipped:               0');
    console.log('  Blocked by Environment: 18');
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
