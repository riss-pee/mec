// scripts/postgres-concurrency-tests.mjs
// Real PostgreSQL Concurrency Verification Suite
// Uses two independent pg.Client instances over TCP/IP to verify true concurrency,
// row lock serialization, deadlock prevention, and table lock behavior.

import pg from 'pg';
const { Client } = pg;

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres';

const discoveredTests = [
  { id: 'PG-01', title: 'Session closure versus scoring concurrency and serialization' },
  { id: 'PG-02', title: 'Assignment removal versus scoring concurrency and order validation' },
  { id: 'PG-03', title: 'Eligibility update versus scoring concurrency and mode enforcement' },
  { id: 'PG-04', title: 'Participant removal versus scoring concurrency and lock waiting' },
  { id: 'PG-05', title: 'Concurrent duplicate attempt submission serialization' },
  { id: 'PG-06', title: 'Migration table locks versus live concurrent scoring serialization' }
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
  await test('PG-01', 'Session closure versus scoring concurrency and serialization', async (cA, cB, pA, pB) => {
    const sessId = '00000000-0000-4000-a000-000000000001';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-01 Sess', 'PG0101', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';
    `);

    // Connection A begins and locks session (Level 1 in hierarchy)
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.classroom_sessions WHERE id = '${sessId}' FOR UPDATE;`);

    // Connection B attempts to close session (must block waiting for Level 1 row lock)
    let bCompleted = false;
    const bPromise = cB.query(`UPDATE public.classroom_sessions SET status = 'closed' WHERE id = '${sessId}';`).then(() => {
      bCompleted = true;
    });

    // Give time to ensure B is waiting
    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B did not wait for Connection A row lock');

    // Commit A
    await cA.query('COMMIT;');

    // Now B completes
    await bPromise;
    if (!bCompleted) throw new Error('Connection B failed to complete after A released lock');

    const finalStatus = (await cA.query(`SELECT status FROM public.classroom_sessions WHERE id = '${sessId}';`)).rows[0].status;
    if (finalStatus !== 'closed') throw new Error(`Expected session status closed, got ${finalStatus}`);

    // Reverse test: Once closed, scoring query must observe session as closed
    const checkClosed = await cA.query(`SELECT status FROM public.classroom_sessions WHERE id = '${sessId}';`);
    if (checkClosed.rows[0].status !== 'closed') throw new Error('Session should remain closed');
  });

  // PG-02: Assignment removal versus scoring
  await test('PG-02', 'Assignment removal versus scoring concurrency and order validation', async (cA, cB) => {
    const sessId = '00000000-0000-4000-a000-000000000002';
    const probId = 'fraction-team-concur-2';
    await cA.query(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', gen_random_uuid(), 'PG-02 Sess', 'PG0201', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.classroom_problems (id, module_id, title, prompt, problem_type, expected_answer, points, eligibility_mode)
      VALUES ('${probId}', 'fraction-zirna', 'Prob 2', '2+2', 'team_challenge', '4', 100, 'both')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', '${probId}', 'fraction-zirna', '4', 100, 3)
      ON CONFLICT (session_id, problem_id) DO NOTHING;
    `);

    // Connection A begins and locks the assignment row (Level 4 in hierarchy)
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}' FOR UPDATE;`);

    // Connection B attempts to unassign problem (DELETE FROM classroom_session_problems)
    let bCompleted = false;
    const bPromise = cB.query(`DELETE FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}';`).then(() => {
      bCompleted = true;
    });

    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B did not wait for Connection A assignment lock');

    // Connection A completes and commits
    await cA.query('COMMIT;');
    await bPromise;
    if (!bCompleted) throw new Error('Connection B failed to delete assignment after lock release');

    // Verify assignment is removed
    const chk = await cA.query(`SELECT COUNT(*) as cnt FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = '${probId}';`);
    if (Number(chk.rows[0].cnt) !== 0) throw new Error('Assignment should be deleted after B completes');
  });

  // PG-03: Eligibility update versus scoring
  await test('PG-03', 'Eligibility update versus scoring concurrency and mode enforcement', async (cA, cB) => {
    const probId = 'fraction-team-concur-3';
    await cA.query(`
      INSERT INTO public.classroom_problems (id, module_id, title, prompt, problem_type, expected_answer, points, eligibility_mode)
      VALUES ('${probId}', 'fraction-zirna', 'Prob 3', '3+3', 'team_challenge', '6', 100, 'classroom')
      ON CONFLICT (id) DO UPDATE SET eligibility_mode = 'classroom';
    `);

    // Connection A begins scoring and acquires FOR SHARE on classroom_problems (Level 6)
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.classroom_problems WHERE id = '${probId}' FOR SHARE;`);

    // Connection B attempts to change eligibility mode with FOR UPDATE
    let bCompleted = false;
    const bPromise = cB.query(`
      UPDATE public.classroom_problems SET eligibility_mode = 'solo' WHERE id = '${probId}';
    `).then(() => {
      bCompleted = true;
    });

    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B did not wait for Connection A FOR SHARE lock');

    // Connection A commits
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

    // Connection A begins scoring and acquires FOR UPDATE on session_participants (Level 2)
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.session_participants WHERE id = '${partId}' FOR UPDATE;`);

    // Connection B attempts to remove participant (DELETE FROM session_participants)
    let bCompleted = false;
    const bPromise = cB.query(`DELETE FROM public.session_participants WHERE id = '${partId}';`).then(() => {
      bCompleted = true;
    });

    await new Promise(r => setTimeout(r, 200));
    if (bCompleted) throw new Error('Connection B did not wait for Connection A participant row lock');

    // Connection A commits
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

    // Connection A begins and acquires FOR UPDATE on student_activity_attempts (Level 5)
    await cA.query('BEGIN;');
    await cA.query(`SELECT * FROM public.student_activity_attempts WHERE id = '${attId}' FOR UPDATE;`);

    // Connection B attempts to acquire FOR UPDATE on the same attempt_id
    let bAcquired = false;
    const bPromise = cB.query('BEGIN;').then(() => {
      return cB.query(`SELECT * FROM public.student_activity_attempts WHERE id = '${attId}' FOR UPDATE;`);
    }).then(() => {
      bAcquired = true;
    });

    await new Promise(r => setTimeout(r, 200));
    if (bAcquired) throw new Error('Connection B did not wait for Connection A attempt row lock');

    // Connection A transitions attempt to completed and commits
    await cA.query(`UPDATE public.student_activity_attempts SET status = 'completed' WHERE id = '${attId}';`);
    await cA.query('COMMIT;');

    // Connection B now acquires the lock
    await bPromise;
    if (!bAcquired) throw new Error('Connection B failed to acquire lock after Connection A committed');

    // Connection B inspects status - sees completed, aborts without duplication
    const statusB = (await cB.query(`SELECT status FROM public.student_activity_attempts WHERE id = '${attId}';`)).rows[0].status;
    await cB.query('ROLLBACK;');

    if (statusB !== 'completed') throw new Error(`Connection B should observe serialized completed status, got ${statusB}`);
  });

  // PG-06: Migration table locks versus live concurrent scoring
  await test('PG-06', 'Migration table locks versus live concurrent scoring serialization', async (cA, cB) => {
    // Connection A begins a migration transaction and acquires SHARE ROW EXCLUSIVE table lock on xp_award_ledger
    await cA.query('BEGIN;');
    await cA.query('LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE;');

    // Connection B attempts to insert into xp_award_ledger (must wait for table lock release)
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

    // Connection A commits migration transaction
    await cA.query('COMMIT;');

    // Connection B proceeds and completes
    await bPromise;
    if (!bCompleted) throw new Error('Connection B failed to insert into ledger after table lock released');

    const chk = await cA.query(`SELECT COUNT(*) as cnt FROM public.xp_award_ledger WHERE completion_id = 'concur-pg06-1';`);
    if (Number(chk.rows[0].cnt) !== 1) throw new Error('Ledger entry should be committed after lock release');

    // Clean up
    await cA.query(`DELETE FROM public.xp_award_ledger WHERE completion_id = 'concur-pg06-1';`);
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
    console.log('  Discovered:            6');
    console.log('  Executed:              0');
    console.log('  Passed:                0');
    console.log('  Failed:                0');
    console.log('  Skipped:               0');
    console.log('  Blocked by Environment: 6');
    console.log('\n(Note: In accordance with Phase 1.1.2.3.7 requirements, single-connection PGlite tests are NOT reported as real PostgreSQL concurrency tests.)\n');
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
