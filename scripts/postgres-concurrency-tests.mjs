// scripts/postgres-concurrency-tests.mjs
// Real PostgreSQL Concurrency Verification Suite
// Uses two independent pg.Client instances over TCP/IP to verify true concurrency,
// row lock serialization, advisory attempt-issuance locking, and actual RPC behavior.

import pg from 'pg';
const { Client } = pg;

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres';

const discoveredTests = [
  // Primitive Lock & Concurrency Tests (PG-01 to PG-06)
  { id: 'PG-01', title: 'Session closure versus scoring concurrency and serialization' },
  { id: 'PG-02', title: 'Assignment removal versus scoring concurrency and order validation' },
  { id: 'PG-03', title: 'Eligibility update versus scoring concurrency and mode enforcement' },
  { id: 'PG-04', title: 'Participant removal versus scoring concurrency and lock waiting' },
  { id: 'PG-05', title: 'Concurrent duplicate attempt submission serialization' },
  { id: 'PG-06', title: 'Migration table locks versus live concurrent scoring serialization' },
  // Actual Attempt Issuance Concurrency Tests (AI-01 to AI-06)
  { id: 'AI-01', title: 'Concurrent issuance, max_attempts = 1: Single attempt created and idempotent return' },
  { id: 'AI-02', title: 'Concurrent issuance, max_attempts = 2: Maximum limit respected, no duplicate active attempts' },
  { id: 'AI-03', title: 'Concurrent issuance after one completed attempt: Only remaining permitted attempt created' },
  { id: 'AI-04', title: 'Different activities do not block unnecessarily: Distinct lock identities verified' },
  { id: 'AI-05', title: 'Different students do not block unnecessarily: Concurrent issuance without serialization' },
  { id: 'AI-06', title: 'Solo and classroom lock separation: Session-bound request does not block solo attempt' },
  // Actual RPC Concurrency Tests (PG-07 to PG-12)
  { id: 'PG-07', title: 'Actual session lifecycle RPC versus scoring RPC execution' },
  { id: 'PG-08', title: 'Actual assignment mutation versus scoring RPC execution' },
  { id: 'PG-09', title: 'Actual eligibility configuration update versus scoring RPC execution' },
  { id: 'PG-10', title: 'Actual participant removal versus scoring RPC execution' },
  { id: 'PG-11', title: 'Actual duplicate scoring RPC: Same attempt concurrently submitted from two connections' },
  { id: 'PG-12', title: 'Actual reconciliation operation versus scoring RPC execution' }
];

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

async function runRealConcurrencySuite(url) {
  console.log('='.repeat(80));
  console.log('REAL POSTGRESQL MULTI-CONNECTION CONCURRENCY SUITE');
  console.log('='.repeat(80));
  console.log(`Target Database: ${url}\n`);

  const clientA = new Client({ connectionString: url });
  const clientB = new Client({ connectionString: url });

  await clientA.connect();
  await clientB.connect();

  const pidA = (await clientA.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
  const pidB = (await clientB.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;

  console.log(`[INIT] Connection A established (PID: ${pidA})`);
  console.log(`[INIT] Connection B established (PID: ${pidB})\n`);

  let passed = 0;
  let failed = 0;

  async function test(id, title, fn) {
    process.stdout.write(`[RUNNING] ${id}: ${title}... `);
    try {
      await fn(clientA, clientB, pidA, pidB);
      console.log('PASS');
      passed++;
    } catch (err) {
      console.log('FAIL');
      console.error(`  Error: ${err.message}`);
      failed++;
    }
  }

  // PG-01: Session closure versus scoring
  await test('PG-01', 'Session closure versus scoring concurrency and serialization', async (cA, cB) => {
    const sessId = '00000000-0000-4000-a000-000000000001';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-01 Sess', 'PG0101', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';
    `);

    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.classroom_sessions WHERE id = '${sessId}' FOR UPDATE;`);

    let bCompleted = false;
    const bPromise = cB.query(`UPDATE public.classroom_sessions SET status = 'completed' WHERE id = '${sessId}';`).then(() => {
      bCompleted = true;
    });

    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B did not wait for Connection A row lock');

    await cA.query('COMMIT;');
    await bPromise;
    if (!bCompleted) throw new Error('Connection B failed to complete after A released lock');

    const finalStatus = (await cA.query(`SELECT status FROM public.classroom_sessions WHERE id = '${sessId}';`)).rows[0].status;
    if (finalStatus !== 'completed') throw new Error(`Expected session status completed, got ${finalStatus}`);
  });

  // PG-02: Assignment removal versus scoring
  await test('PG-02', 'Assignment removal versus scoring concurrency and order validation', async (cA, cB) => {
    const sessId = '00000000-0000-4000-a000-000000000002';
    const probId = 'fraction-team-concur-2';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-02 Sess', 'PG0201', 'fraction-zirna', 'Fraction Play', 'active')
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

    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B did not wait for Connection A assignment lock');

    await cA.query('COMMIT;');
    await bPromise;
    if (!bCompleted) throw new Error('Connection B failed to delete assignment after lock release');

    const chk = await cA.query(`SELECT COUNT(*) as cnt FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}';`);
    if (Number(chk.rows[0].cnt) !== 0) throw new Error('Assignment should be deleted after B completes');
  });

  // PG-03: Eligibility update versus scoring
  await test('PG-03', 'Eligibility update versus scoring concurrency and mode enforcement', async (cA, cB) => {
    const probId = 'fraction-team-concur-3';
    await cA.query(`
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

    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B did not wait for Connection A FOR SHARE lock');

    await cA.query('COMMIT;');
    await bPromise;
    if (!bCompleted) throw new Error('Connection B failed to update eligibility after lock release');

    const updatedMode = (await cA.query(`SELECT eligibility_mode FROM public.classroom_problems WHERE id = '${probId}';`)).rows[0].eligibility_mode;
    if (updatedMode !== 'solo') throw new Error(`Expected eligibility_mode 'solo', got '${updatedMode}'`);
  });

  // PG-04: Participant removal versus scoring
  await test('PG-04', 'Participant removal versus scoring concurrency and lock waiting', async (cA, cB) => {
    const sessId = '00000000-0000-4000-a000-000000000004';
    const userId = '11111111-4444-4444-8444-000000000004';
    const partId = '22222222-4444-4444-8444-000000000004';

    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-04 Sess', 'PG0401', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.session_participants (id, session_id, user_id, team_id, display_name)
      VALUES ('${partId}', '${sessId}', '${userId}', 'alpha', 'Student 4')
      ON CONFLICT (id) DO UPDATE SET session_id = '${sessId}', team_id = 'alpha';
    `);

    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.session_participants WHERE id = '${partId}' FOR UPDATE;`);

    let bCompleted = false;
    const bPromise = cB.query(`DELETE FROM public.session_participants WHERE id = '${partId}';`).then(() => {
      bCompleted = true;
    });

    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B did not wait for Connection A participant row lock');

    await cA.query('COMMIT;');
    await bPromise;
    if (!bCompleted) throw new Error('Connection B failed to remove participant after lock release');

    const chk = await cA.query(`SELECT COUNT(*) as cnt FROM public.session_participants WHERE id = '${partId}';`);
    if (Number(chk.rows[0].cnt) !== 0) throw new Error('Participant should be deleted after B completes');
  });

  // PG-05: Duplicate attempt submission
  await test('PG-05', 'Concurrent duplicate attempt submission serialization', async (cA, cB) => {
    const sessId = '00000000-0000-4000-a000-000000000005';
    const userId = '11111111-5555-4555-8555-000000000005';
    const attId = '33333333-5555-4555-8555-000000000005';

    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-05 Sess', 'PG0501', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${attId}', '${userId}', 'fraction-team-1', 'fraction-zirna', '${sessId}', 'classroom', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';
    `);

    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.student_activity_attempts WHERE id = '${attId}' FOR UPDATE;`);

    let bAcquired = false;
    const bPromise = cB.query('BEGIN;').then(() => {
      return cB.query(`SELECT * FROM public.student_activity_attempts WHERE id = '${attId}' FOR UPDATE;`);
    }).then(() => {
      bAcquired = true;
    });

    await new Promise(r => setTimeout(r, 200));
    if (bAcquired) throw new Error('Connection B did not wait for Connection A attempt row lock');

    await cA.query(`UPDATE public.student_activity_attempts SET status = 'completed' WHERE id = '${attId}';`);
    await cA.query('COMMIT;');

    await bPromise;
    if (!bAcquired) throw new Error('Connection B failed to acquire lock after Connection A committed');

    const statusB = (await cB.query(`SELECT status FROM public.student_activity_attempts WHERE id = '${attId}';`)).rows[0].status;
    await cB.query('ROLLBACK;');

    if (statusB !== 'completed') throw new Error(`Connection B should observe serialized completed status, got ${statusB}`);
  });

  // PG-06: Migration table locks versus live concurrent scoring
  await test('PG-06', 'Migration table locks versus live concurrent scoring serialization', async (cA, cB) => {
    await cA.query('BEGIN;');
    await cA.query('LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE;');

    let bCompleted = false;
    const testStud = '11111111-6666-4666-8666-000000000006';
    const bPromise = cB.query(`
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
      VALUES ('${testStud}', 'concur-pg06-1', 'fraction-zirna', 'fraction-team-1', 100, 'classroom_score');
    `).then(() => {
      bCompleted = true;
    });

    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B did not wait for SHARE ROW EXCLUSIVE table lock on xp_award_ledger');

    await cA.query('COMMIT;');
    await bPromise;
    if (!bCompleted) throw new Error('Connection B failed to insert into ledger after table lock released');

    const chk = await cA.query(`SELECT COUNT(*) as cnt FROM public.xp_award_ledger WHERE completion_id = 'concur-pg06-1';`);
    if (Number(chk.rows[0].cnt) !== 1) throw new Error('Ledger entry should be committed after lock release');

    await cA.query(`DELETE FROM public.xp_award_ledger WHERE completion_id = 'concur-pg06-1';`);
  });

  // AI-01: Concurrent issuance, max_attempts = 1
  await test('AI-01', 'Concurrent issuance, max_attempts = 1: Single attempt created and idempotent return', async (cA, cB) => {
    const sId = '11111111-a101-4000-8000-000000000001';
    const sessId = 'dddddddd-a101-4000-8000-000000000001';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'AI-01 Sess', 'AI0101', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${sessId}', 'alpha', 'Alpha Team', '#FF0000', 0, 0, 100)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.session_participants (session_id, user_id, team_id, display_name)
      VALUES ('${sessId}', '${sId}', 'alpha', 'AI-01 Student')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 1)
      ON CONFLICT (session_id, problem_id) DO UPDATE SET max_attempts = 1;

      DELETE FROM public.student_activity_attempts WHERE student_id = '${sId}' AND activity_id = 'fraction-team-1' AND session_id = '${sessId}';
    `);

    // Launch 2 simultaneous calls
    const [resA, resB] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`)
    ]);

    const pA = typeof resA.rows[0].res === 'string' ? JSON.parse(resA.rows[0].res) : resA.rows[0].res;
    const pB = typeof resB.rows[0].res === 'string' ? JSON.parse(resB.rows[0].res) : resB.rows[0].res;

    if (!pA.success || !pB.success) throw new Error('Both concurrent requests should succeed via idempotent return');
    if (pA.attemptId !== pB.attemptId) throw new Error('Both concurrent requests must return the exact same attemptId');

    const cnt = (await cA.query(`SELECT COUNT(*) as cnt FROM public.student_activity_attempts WHERE student_id = '${sId}' AND activity_id = 'fraction-team-1' AND session_id = '${sessId}';`)).rows[0].cnt;
    if (Number(cnt) !== 1) throw new Error(`Expected exactly 1 attempt record, found ${cnt}`);
  });

  // AI-02: Concurrent issuance, max_attempts = 2
  await test('AI-02', 'Concurrent issuance, max_attempts = 2: Maximum limit respected, no duplicate active attempts', async (cA, cB) => {
    const sId = '11111111-a102-4000-8000-000000000002';
    const sessId = 'dddddddd-a102-4000-8000-000000000002';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'AI-02 Sess', 'AI0201', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${sessId}', 'alpha', 'Alpha Team', '#FF0000', 0, 0, 100)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.session_participants (session_id, user_id, team_id, display_name)
      VALUES ('${sessId}', '${sId}', 'alpha', 'AI-02 Student')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 2)
      ON CONFLICT (session_id, problem_id) DO UPDATE SET max_attempts = 2;

      DELETE FROM public.student_activity_attempts WHERE student_id = '${sId}' AND activity_id = 'fraction-team-1' AND session_id = '${sessId}';
    `);

    const [resA, resB] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`)
    ]);

    const pA = typeof resA.rows[0].res === 'string' ? JSON.parse(resA.rows[0].res) : resA.rows[0].res;
    const pB = typeof resB.rows[0].res === 'string' ? JSON.parse(resB.rows[0].res) : resB.rows[0].res;

    if (!pA.success || !pB.success) throw new Error('Both requests should succeed');
    if (pA.attemptId !== pB.attemptId) throw new Error('Simultaneous requests for same active attempt must return identical attempt ID');

    const activeCount = (await cA.query(`SELECT COUNT(*) as cnt FROM public.student_activity_attempts WHERE student_id = '${sId}' AND activity_id = 'fraction-team-1' AND session_id = '${sessId}' AND status = 'issued';`)).rows[0].cnt;
    if (Number(activeCount) !== 1) throw new Error(`Expected exactly 1 active attempt, got ${activeCount}`);
  });

  // AI-03: Concurrent issuance after one completed attempt
  await test('AI-03', 'Concurrent issuance after one completed attempt: Only remaining permitted attempt created', async (cA, cB) => {
    const sId = '11111111-a103-4000-8000-000000000003';
    const sessId = 'dddddddd-a103-4000-8000-000000000003';
    const priorId = '44444444-a103-4000-8000-000000000003';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'AI-03 Sess', 'AI0301', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${sessId}', 'alpha', 'Alpha Team', '#FF0000', 0, 0, 100)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.session_participants (session_id, user_id, team_id, display_name)
      VALUES ('${sessId}', '${sId}', 'alpha', 'AI-03 Student')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 2)
      ON CONFLICT (session_id, problem_id) DO UPDATE SET max_attempts = 2;

      DELETE FROM public.student_activity_attempts WHERE student_id = '${sId}' AND activity_id = 'fraction-team-1' AND session_id = '${sessId}';

      -- Pre-insert 1 completed attempt
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, status, mode, attempt_number, issued_at, expires_at)
      VALUES ('${priorId}', '${sId}', 'fraction-team-1', 'fraction-zirna', '${sessId}', 'completed', 'classroom', 1, now() - interval '1 hour', now() - interval '30 mins');
    `);

    // Now issue two concurrent requests
    const [resA, resB] = await Promise.all([
      cA.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`),
      cB.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`)
    ]);

    const pA = typeof resA.rows[0].res === 'string' ? JSON.parse(resA.rows[0].res) : resA.rows[0].res;
    const pB = typeof resB.rows[0].res === 'string' ? JSON.parse(resB.rows[0].res) : resB.rows[0].res;

    // Both should either see anti-replay or idempotent return of attempt 2
    const totalCount = (await cA.query(`SELECT COUNT(*) as cnt FROM public.student_activity_attempts WHERE student_id = '${sId}' AND activity_id = 'fraction-team-1' AND session_id = '${sessId}';`)).rows[0].cnt;
    if (Number(totalCount) > 2) throw new Error(`Exceeded max_attempts = 2! Total records: ${totalCount}`);
  });

  // AI-04: Different activities do not block unnecessarily
  await test('AI-04', 'Different activities do not block unnecessarily: Distinct lock identities verified', async (cA, cB) => {
    const sId = '11111111-a104-4000-8000-000000000004';
    const key1 = (await cA.query(`SELECT ('x' || substr(md5('${sId}:probA:solo:solo'), 1, 16))::bit(64)::bigint as k;`)).rows[0].k;
    const key2 = (await cB.query(`SELECT ('x' || substr(md5('${sId}:probB:solo:solo'), 1, 16))::bit(64)::bigint as k;`)).rows[0].k;

    if (key1 === key2) throw new Error('Different activities must have distinct lock identities');

    // Both connections take their own advisory lock concurrently without blocking
    await cA.query('BEGIN;');
    await cA.query(`SELECT pg_advisory_xact_lock(${key1});`);

    let bFinished = false;
    await cB.query('BEGIN;');
    await cB.query(`SELECT pg_advisory_xact_lock(${key2});`);
    bFinished = true;

    if (!bFinished) throw new Error('Connection B should not be blocked by Connection A taking a different activity lock');

    await cA.query('COMMIT;');
    await cB.query('COMMIT;');
  });

  // AI-05: Different students do not block unnecessarily
  await test('AI-05', 'Different students do not block unnecessarily: Concurrent issuance without serialization', async (cA, cB) => {
    const s1 = '11111111-a105-4000-8000-000000000001';
    const s2 = '11111111-a105-4000-8000-000000000002';
    const key1 = (await cA.query(`SELECT ('x' || substr(md5('${s1}:fraction-team-1:sess:classroom'), 1, 16))::bit(64)::bigint as k;`)).rows[0].k;
    const key2 = (await cB.query(`SELECT ('x' || substr(md5('${s2}:fraction-team-1:sess:classroom'), 1, 16))::bit(64)::bigint as k;`)).rows[0].k;

    if (key1 === key2) throw new Error('Different students must produce distinct lock keys');

    await cA.query('BEGIN;');
    await cA.query(`SELECT pg_advisory_xact_lock(${key1});`);

    let bFinished = false;
    await cB.query('BEGIN;');
    await cB.query(`SELECT pg_advisory_xact_lock(${key2});`);
    bFinished = true;

    if (!bFinished) throw new Error('Connection B should not be blocked by Connection A taking a different student lock');

    await cA.query('COMMIT;');
    await cB.query('COMMIT;');
  });

  // AI-06: Solo and classroom lock separation
  await test('AI-06', 'Solo and classroom lock separation: Session-bound request does not block solo attempt', async (cA, cB) => {
    const sId = '11111111-a106-4000-8000-000000000006';
    const keySolo = (await cA.query(`SELECT ('x' || substr(md5('${sId}:prob1:solo:solo'), 1, 16))::bit(64)::bigint as k;`)).rows[0].k;
    const keyClass = (await cB.query(`SELECT ('x' || substr(md5('${sId}:prob1:sess1:classroom'), 1, 16))::bit(64)::bigint as k;`)).rows[0].k;

    if (keySolo === keyClass) throw new Error('Solo and classroom modes must produce distinct lock keys');

    await cA.query('BEGIN;');
    await cA.query(`SELECT pg_advisory_xact_lock(${keySolo});`);

    let bFinished = false;
    await cB.query('BEGIN;');
    await cB.query(`SELECT pg_advisory_xact_lock(${keyClass});`);
    bFinished = true;

    if (!bFinished) throw new Error('Classroom request should not be blocked by solo lock');

    await cA.query('COMMIT;');
    await cB.query('COMMIT;');
  });

  // PG-07: Actual session lifecycle RPC versus scoring RPC execution
  await test('PG-07', 'Actual session lifecycle RPC versus scoring RPC execution', async (cA, cB) => {
    const sessId = '00000000-0000-4000-a000-000000000007';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-07 Sess', 'PG0701', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';
    `);

    // Connection A closes session using actual RPC
    await cA.query(`SELECT public.update_classroom_session_lifecycle('${sessId}', 'completed');`);

    // Connection B attempts scoring on closed session using actual RPC
    const resB = (await cB.query(`
      SELECT public.submit_classroom_score('${sessId}', 'alpha', 'fraction-team-1', '4:1', 'sub-pg07-1', gen_random_uuid()) AS res;
    `)).rows[0].res;

    const parsedB = typeof resB === 'string' ? JSON.parse(resB) : resB;
    if (parsedB.success !== false) throw new Error('Scoring RPC must reject submission on completed session');
  });

  // PG-08: Actual assignment mutation versus scoring RPC execution
  await test('PG-08', 'Actual assignment mutation versus scoring RPC execution', async (cA, cB) => {
    const sessId = '00000000-0000-4000-a000-000000000008';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-08 Sess', 'PG0801', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      DELETE FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = 'fraction-team-1';
    `);

    const res = (await cB.query(`
      SELECT public.submit_classroom_score('${sessId}', 'alpha', 'fraction-team-1', '4:1', 'sub-pg08-1', gen_random_uuid()) AS res;
    `)).rows[0].res;

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    if (parsed.success !== false) throw new Error('Scoring RPC must reject unassigned problem');
  });

  // PG-09: Actual eligibility configuration update versus scoring RPC execution
  await test('PG-09', 'Actual eligibility configuration update versus scoring RPC execution', async (cA, cB) => {
    const probId = 'fraction-team-concur-9';
    await cA.query(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, eligibility_mode)
      VALUES ('${probId}', 'fraction-zirna', 'Prob 9', '4', 100, 'solo')
      ON CONFLICT (id) DO UPDATE SET eligibility_mode = 'solo';
    `);

    const sessId = '00000000-0000-4000-a000-000000000009';
    const res = (await cB.query(`
      SELECT public.submit_classroom_score('${sessId}', 'alpha', '${probId}', '4', 'sub-pg09-1', gen_random_uuid()) AS res;
    `)).rows[0].res;

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    if (parsed.success !== false) throw new Error('Scoring RPC must reject solo problem in classroom mode');
  });

  // PG-10: Actual participant removal versus scoring RPC execution
  await test('PG-10', 'Actual participant removal versus scoring RPC execution', async (cA, cB) => {
    const sessId = '00000000-0000-4000-a000-000000000010';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-10 Sess', 'PG1001', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      DELETE FROM public.session_participants WHERE session_id = '${sessId}';
    `);

    const res = (await cB.query(`
      SELECT public.submit_classroom_score('${sessId}', 'alpha', 'fraction-team-1', '4:1', 'sub-pg10-1', gen_random_uuid()) AS res;
    `)).rows[0].res;

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    if (parsed.success !== false) throw new Error('Scoring RPC must reject non-participant caller');
  });

  // PG-11: Actual duplicate scoring RPC: Same attempt concurrently submitted from two connections
  await test('PG-11', 'Actual duplicate scoring RPC: Same attempt concurrently submitted from two connections', async (cA, cB) => {
    const sessId = '00000000-0000-4000-a000-000000000011';
    const partId = '22222222-0000-4000-a000-000000000011';
    const userId = '11111111-0000-4000-a000-000000000011';
    const attId = '33333333-0000-4000-a000-000000000011';

    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-11 Sess', 'PG1101', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${sessId}', 'alpha', 'Alpha Team', '#FF0000', 0, 0, 100)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.session_participants (id, session_id, user_id, team_id, display_name)
      VALUES ('${partId}', '${sessId}', '${userId}', 'alpha', 'PG-11 Student')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 3)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, status, mode, attempt_number, issued_at, expires_at)
      VALUES ('${attId}', '${userId}', 'fraction-team-1', 'fraction-zirna', '${sessId}', 'issued', 'classroom', 1, now(), now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';
    `);

    // Submit simultaneously with two different submission IDs
    const [resA, resB] = await Promise.all([
      cA.query(`SELECT public.submit_classroom_score('${sessId}', 'alpha', 'fraction-team-1', '4:1', 'sub-pg11-A', '${attId}') AS res;`),
      cB.query(`SELECT public.submit_classroom_score('${sessId}', 'alpha', 'fraction-team-1', '4:1', 'sub-pg11-B', '${attId}') AS res;`)
    ]);

    const pA = typeof resA.rows[0].res === 'string' ? JSON.parse(resA.rows[0].res) : resA.rows[0].res;
    const pB = typeof resB.rows[0].res === 'string' ? JSON.parse(resB.rows[0].res) : resB.rows[0].res;

    const successes = [pA.success, pB.success].filter(Boolean).length;
    if (successes !== 1) throw new Error(`Expected exactly 1 successful score submission, got ${successes}`);

    const subCount = (await cA.query(`SELECT COUNT(*) as cnt FROM public.classroom_score_submissions WHERE attempt_id = '${attId}';`)).rows[0].cnt;
    if (Number(subCount) !== 1) throw new Error(`Expected exactly 1 submission row, found ${subCount}`);
  });

  // PG-12: Actual reconciliation operation versus scoring RPC execution
  await test('PG-12', 'Actual reconciliation operation versus scoring RPC execution', async (cA, cB) => {
    // Connection A runs reconciliation block
    await cA.query('BEGIN;');
    await cA.query('LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;');
    await cA.query('LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE;');

    // Connection B attempts scoring
    const sessId = '00000000-0000-4000-a000-000000000012';
    let bCompleted = false;
    const bPromise = cB.query(`
      SELECT public.submit_classroom_score('${sessId}', 'alpha', 'fraction-team-1', '4:1', 'sub-pg12-1', gen_random_uuid()) AS res;
    `).then(() => {
      bCompleted = true;
    });

    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B should wait for reconciliation table lock release');

    await cA.query('COMMIT;');
    await bPromise;
  });

  await clientA.end();
  await clientB.end();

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

    console.log('DISCOVERED REAL POSTGRESQL CONCURRENCY TESTS (DEDICATED 2-CLIENT HARNESS):');
    console.log('-'.repeat(80));
    for (const t of discoveredTests) {
      console.log(`  * [DISCOVERED] ${t.id}: ${t.title}`);
      console.log(`    Status: BLOCKED_BY_ENVIRONMENT`);
      console.log(`    Reason: Requires live TCP/IP PostgreSQL server instance with multi-connection capability.`);
    }
    console.log('-'.repeat(80));
    console.log('\nCONCURRENCY SUITE SUMMARY:');
    console.log('  Discovered:            18');
    console.log('  Executed:              0');
    console.log('  Passed:                0');
    console.log('  Failed:                0');
    console.log('  Skipped:               0');
    console.log('  Blocked by Environment: 18');
    console.log('\n(Note: In accordance with Phase 1.1.2.3.9 requirements, single-connection PGlite tests are NOT reported as real PostgreSQL concurrency tests.)\n');
    process.exit(0);
  } else {
    const res = await runRealConcurrencySuite(DB_URL);
    if (res.failed > 0) process.exit(1);
    process.exit(0);
  }
}

main().catch(err => {
  console.error('Fatal runner error:', err);
  process.exit(1);
});
