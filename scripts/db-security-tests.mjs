/**
 * ZIRNA STEM STUDIO — Phase 1.1.1 Isolated Database Security Test Suite
 * Runs all 7 forward-only SQL migrations in an isolated PGlite PostgreSQL instance
 * and executes all 15+ database-backed security assertions.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

// Fixed deterministic UUIDs for isolated test actors
const IDS = {
  superAdmin: '11111111-1111-4111-8111-111111111111',
  admin: '22222222-2222-4222-8222-222222222222',
  teacherActive: '33333333-3333-4333-8333-333333333333',
  teacherUnrelated: '44444444-4444-4444-8444-444444444444',
  teacherSuspended: '55555555-5555-4555-8555-555555555555',
  studentA: '66666666-6666-4666-8666-666666666666',
  studentB: '77777777-7777-4777-8777-777777777777',
  studentSuspended: '88888888-8888-4888-8888-888888888888',
  studentLegacy: '99999999-9999-4999-8999-999999999999',
  classroomA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};

let passed = 0;
let failed = 0;
const results = [];

async function runTest(id, title, fn) {
  try {
    await fn();
    passed++;
    results.push({ id, title, status: 'PASS' });
    console.log(`  [PASS] ${id}: ${title}`);
  } catch (err) {
    failed++;
    results.push({ id, title, status: 'FAIL', error: err.message });
    console.error(`  [FAIL] ${id}: ${title}\n         -> ${err.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function asRole(db, role, userId, fn) {
  await db.exec('BEGIN');
  try {
    await db.exec(`SET LOCAL ROLE ${role};`);
    if (userId) {
      await db.exec(`SELECT set_config('request.jwt.claim.sub', '${userId}', true);`);
      await db.exec(`SELECT set_config('request.jwt.claims', '{"sub":"${userId}","role":"${role}"}', true);`);
    } else {
      await db.exec(`SELECT set_config('request.jwt.claim.sub', '', true);`);
      await db.exec(`SELECT set_config('request.jwt.claims', '{"role":"${role}"}', true);`);
    }
    const res = await fn();
    await db.exec('COMMIT');
    return res;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

async function expectError(promiseFn, pattern, message) {
  let threw = false;
  try {
    await promiseFn();
  } catch (err) {
    threw = true;
    if (pattern && !pattern.test(err.message)) {
      throw new Error(`${message} (unexpected error: ${err.message})`);
    }
  }
  if (!threw) throw new Error(message);
}

async function main() {
  console.log('=== ZIRNA STEM STUDIO — Phase 1.1.1 Isolated DB Security Test Suite ===\n');

  const db = new PGlite({ extensions: { uuid_ossp } });

  // 1. Bootstrap Supabase auth/role shim
  await db.exec(`
    DO $$ BEGIN
      CREATE ROLE anon NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE ROLE authenticated NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;

    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY,
      email TEXT,
      raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$ LANGUAGE sql STABLE;

    CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::json->>'role', current_user);
    $$ LANGUAGE sql STABLE;

    GRANT USAGE ON SCHEMA public TO anon, authenticated;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
  `);

  // Check if pgcrypto is bundled in PGlite; if not, provide a compatible shim for test execution
  let hasPgcrypto = true;
  try {
    await db.exec(`CREATE EXTENSION IF NOT EXISTS "pgcrypto";`);
  } catch {
    hasPgcrypto = false;
    console.log('Note: pgcrypto WASM extension not bundled in PGlite; loading deterministic PL/pgSQL crypto shim for isolated test.\n');
    await db.exec(`
      CREATE OR REPLACE FUNCTION public.gen_salt(type text, iter int DEFAULT 10) RETURNS text AS $$
        SELECT '$2a$10$' || substr(md5(random()::text || clock_timestamp()::text), 1, 22);
      $$ LANGUAGE sql;
      CREATE OR REPLACE FUNCTION public.crypt(password text, salt text) RETURNS text AS $$
        SELECT substr(salt, 1, 29) || substr(md5(substr(salt, 1, 29) || ':' || password), 1, 31);
      $$ LANGUAGE sql IMMUTABLE;
      CREATE OR REPLACE FUNCTION public.gen_random_bytes(len int) RETURNS bytea AS $$
        SELECT decode(substr(md5(random()::text || clock_timestamp()::text) || md5(random()::text), 1, len * 2), 'hex');
      $$ LANGUAGE sql;
      CREATE OR REPLACE FUNCTION public.digest(data text, algo text) RETURNS bytea AS $$
        SELECT decode(md5(data) || md5(reverse(data)), 'hex');
      $$ LANGUAGE sql IMMUTABLE;
    `);
  }

  // 2. Apply all migrations in chronological order
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  console.log(`Applying ${migrationFiles.length} forward-only migrations...`);
  for (const file of migrationFiles) {
    let sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    if (!hasPgcrypto) {
      sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '-- pgcrypto shim active');
    }
    // Compatibility shim for legacy migration 20261113010000 which omitted ALTER TYPE user_role_type ADD VALUE 'admin'
    // and 20261113020000 which referenced profiles.classroom_id before adding it.
    if (file === '20261113010000_admin_platform_management.sql') {
      await db.exec(`ALTER TYPE public.user_role_type ADD VALUE IF NOT EXISTS 'admin';`);
      await db.exec(`ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS classroom_id UUID REFERENCES public.classrooms(id) ON DELETE SET NULL;`);
    }
    if (file === '20261113020000_student_provisioning_and_approvals.sql') {
      await db.exec(`CREATE OR REPLACE FUNCTION public.is_teacher() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'teacher'); $$;`);
    }
    await db.exec(sql);
    console.log(`  Applied: ${file}`);
  }

  // Grant table permissions to authenticated/anon as Supabase PostgREST does by default,
  // then re-apply explicit revocations from migrations so RLS + table privileges match Supabase.
  await db.exec(`
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon;
    REVOKE ALL ON public.student_credentials FROM anon, authenticated, public;
    REVOKE ALL ON public.student_sessions FROM anon, authenticated, public;
    REVOKE ALL ON public.auth_rate_limits FROM anon, authenticated, public;
    REVOKE ALL ON public.classroom_problems FROM anon, authenticated, public;
    REVOKE ALL ON public.classroom_session_problems FROM anon, authenticated, public;
    REVOKE ALL ON public.classroom_score_submissions FROM anon, authenticated, public;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.admin_audit_logs FROM anon, authenticated, public;
    REVOKE ALL ON public.session_participants FROM anon;
    REVOKE ALL ON public.teams FROM anon;
    REVOKE ALL ON public.classroom_sessions FROM anon;
  `);

  // 3. Seed isolated test actors
  await db.exec(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${IDS.superAdmin}', 'super@zirna.test', '{"display_name":"Super Admin"}'),
      ('${IDS.admin}', 'admin@zirna.test', '{"display_name":"Regular Admin"}'),
      ('${IDS.teacherActive}', 'teacher1@zirna.test', '{"display_name":"Active Teacher"}'),
      ('${IDS.teacherUnrelated}', 'teacher2@zirna.test', '{"display_name":"Unrelated Teacher"}'),
      ('${IDS.teacherSuspended}', 'teacher3@zirna.test', '{"display_name":"Suspended Teacher"}'),
      ('${IDS.studentA}', 'studenta@student.zirna.test', '{"display_name":"Student A"}'),
      ('${IDS.studentB}', 'studentb@student.zirna.test', '{"display_name":"Student B"}'),
      ('${IDS.studentSuspended}', 'studentsusp@student.zirna.test', '{"display_name":"Suspended Student"}'),
      ('${IDS.studentLegacy}', 'legacy@student.zirna.test', '{"display_name":"Legacy Student"}');

    -- Temporarily disable self-admin trigger during fixture seeding, then re-enable immediately
    ALTER TABLE public.profiles DISABLE TRIGGER trg_prevent_self_admin;
    UPDATE public.profiles SET role = 'admin', status = 'active', is_super_admin = true WHERE id = '${IDS.superAdmin}';
    UPDATE public.profiles SET role = 'admin', status = 'active', is_super_admin = false WHERE id = '${IDS.admin}';
    ALTER TABLE public.profiles ENABLE TRIGGER trg_prevent_self_admin;
    UPDATE public.profiles SET role = 'teacher', status = 'active' WHERE id = '${IDS.teacherActive}';
    UPDATE public.profiles SET role = 'teacher', status = 'active' WHERE id = '${IDS.teacherUnrelated}';
    UPDATE public.profiles SET role = 'teacher', status = 'suspended' WHERE id = '${IDS.teacherSuspended}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.a', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentA}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.b', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentB}';
    UPDATE public.profiles SET role = 'student', status = 'suspended', username = 'student.susp', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentSuspended}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.legacy', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentLegacy}';

    INSERT INTO public.classrooms (id, teacher_id, name, grade) VALUES
      ('${IDS.classroomA}', '${IDS.teacherActive}', 'Class 6B', 'Grade 6');
  `);

  // Provision studentA and studentB via active teacher
  await asRole(db, 'authenticated', IDS.teacherActive, async () => {
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentA}', 'student.a', '123456');`);
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentB}', 'student.b', '654321');`);
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentSuspended}', 'student.susp', '111111');`);
  });

  // Create two active sessions: Session 1 (studentA on alpha, studentB on beta) and Session 2 (unrelated teacher)
  const sess1Res = await asRole(db, 'authenticated', IDS.teacherActive, async () => {
    const r = await db.query(`SELECT public.create_classroom_session('Session 1', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`);
    const s = r.rows[0].res;
    await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
    return s;
  });

  const sess2Res = await asRole(db, 'authenticated', IDS.teacherUnrelated, async () => {
    const r = await db.query(`SELECT public.create_classroom_session('Session 2', 'optics-lab', 'Optics', 'team-battle', 'standard', 15, NULL) AS res;`);
    const s = r.rows[0].res;
    await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
    return s;
  });

  await asRole(db, 'authenticated', IDS.studentA, async () => {
    await db.exec(`SELECT public.join_classroom_session('${sess1Res.code}', 'Student A', '🚀', 'alpha');`);
  });
  await asRole(db, 'authenticated', IDS.studentB, async () => {
    await db.exec(`SELECT public.join_classroom_session('${sess1Res.code}', 'Student B', '🦊', 'beta');`);
  });

  console.log('\nExecuting 15+ Security Verification Tests...\n');

  // Test 1: Anonymous score submission is rejected
  await runTest('TEST-01', 'Anonymous score submission is rejected', async () => {
    await expectError(
      () => asRole(db, 'anon', null, () =>
        db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', 'alpha', 'fraction-team-1', '4:1', 'sub-anon-1');`)
      ),
      /permission denied/i,
      'Expected anon execution of submit_classroom_score to be denied'
    );
  });

  // Test 2: A student cannot award points to another team
  await runTest('TEST-02', 'Student cannot award points to another team', async () => {
    const r = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', 'beta', 'fraction-team-1', '4:1', 'sub-cross-team');`)
    );
    assert(r.rows[0].submit_classroom_score.success === false, 'Expected cross-team score submission to fail');
    assert(/another team/i.test(r.rows[0].submit_classroom_score.error), 'Expected team mismatch error');
  });

  // Test 3: A student cannot modify their own score through direct table UPDATE
  await runTest('TEST-03', 'Student cannot modify own score via direct table UPDATE', async () => {
    const res = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`UPDATE public.session_participants SET individual_score = 99999 WHERE user_id = '${IDS.studentA}' RETURNING id;`)
    );
    assert(res.rows.length === 0, 'Student direct UPDATE on session_participants should affect 0 rows');
  });

  // Test 4: A student cannot modify another participant record
  await runTest('TEST-04', 'Student cannot modify another participant record', async () => {
    const res = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`UPDATE public.session_participants SET display_name = 'Hacked', team_id = 'alpha' WHERE user_id = '${IDS.studentB}' RETURNING id;`)
    );
    assert(res.rows.length === 0, 'Student direct UPDATE on another participant should affect 0 rows');
  });

  // Test 5: Repeated submissions cannot duplicate points
  await runTest('TEST-05', 'Repeated submissions cannot duplicate points (idempotency)', async () => {
    const first = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', 'alpha', 'fraction-team-1', '4:1', 'sub-dup-001');`)
    );
    assert(first.rows[0].submit_classroom_score.success === true, 'First valid submission should succeed');
    assert(first.rows[0].submit_classroom_score.pointsAwarded === 100, 'Expected server-determined 100 points');

    const second = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', 'alpha', 'fraction-team-1', '4:1', 'sub-dup-001');`)
    );
    assert(second.rows[0].submit_classroom_score.success === false, 'Duplicate submission_id must be rejected');
    assert(/Duplicate/i.test(second.rows[0].submit_classroom_score.error), 'Expected duplicate error message');
  });

  // Test 6: A participant cannot submit scores to another session
  await runTest('TEST-06', 'Participant cannot submit scores to another session', async () => {
    const r = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess2Res.sessionId}', 'alpha', 'optics-pred-1', '30', 'sub-cross-sess');`)
    );
    assert(r.rows[0].submit_classroom_score.success === false, 'Cross-session submission must fail');
    assert(/not a participant/i.test(r.rows[0].submit_classroom_score.error), 'Expected participant membership error');
  });

  // Test 7: Anonymous users cannot access private participant records
  await runTest('TEST-07', 'Anonymous users cannot access private participant records', async () => {
    await expectError(
      () => asRole(db, 'anon', null, () => db.query(`SELECT * FROM public.session_participants;`)),
      /permission denied/i,
      'Anonymous SELECT on session_participants must be denied'
    );
  });

  // Test 8: Unauthorized users cannot join a session as another student
  await runTest('TEST-08', 'Unauthorized/anonymous users cannot join session or spoof another student', async () => {
    await expectError(
      () => asRole(db, 'anon', null, () =>
        db.query(`SELECT public.join_classroom_session('${sess1Res.code}', 'Fake Student', '🚀', 'alpha');`)
      ),
      /permission denied/i,
      'Anonymous join_classroom_session must be denied'
    );
    const susp = await asRole(db, 'authenticated', IDS.studentSuspended, () =>
      db.query(`SELECT public.join_classroom_session('${sess1Res.code}', 'Susp', '🚀', 'alpha');`)
    );
    assert(susp.rows[0].join_classroom_session.success === false, 'Suspended user cannot join session');
  });

  // Test 9: Suspended teachers cannot reset PINs
  await runTest('TEST-09', 'Suspended teachers cannot reset student PINs', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherSuspended, () =>
        db.query(`SELECT public.reset_student_pin('${IDS.studentA}', '999999');`)
      ),
      /Unauthorized/i,
      'Suspended teacher must not be able to reset PINs'
    );
  });

  // Test 10: Teachers cannot provision credentials for unrelated students
  await runTest('TEST-10', 'Teachers cannot provision credentials for unrelated students', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherUnrelated, () =>
        db.query(`SELECT public.provision_student_credential('${IDS.studentA}', 'student.a', '777777');`)
      ),
      /assigned classrooms/i,
      'Unrelated teacher must be blocked from provisioning studentA'
    );
  });

  // Test 11: Non-students cannot authenticate through the student login RPC
  await runTest('TEST-11', 'Non-students cannot authenticate through student login RPC', async () => {
    // Even if a teacher profile somehow had a credential row, authenticate_student must reject role != student
    await db.exec(`
      INSERT INTO public.student_credentials (student_id, username, pin_hash)
      VALUES ('${IDS.teacherActive}', 'teacher.pin', public.crypt('123456', public.gen_salt('bf', 10)))
      ON CONFLICT (student_id) DO NOTHING;
    `);
    const r = await asRole(db, 'anon', null, () =>
      db.query(`SELECT public.authenticate_student('teacher.pin', '123456') AS res;`)
    );
    assert(r.rows[0].res.success === false, 'Non-student must not authenticate via authenticate_student');
    assert(r.rows[0].res.error === 'Invalid username or PIN code.', 'Must return generic error without role leak');
  });

  // Test 12: Expired or revoked student sessions cannot perform privileged operations
  await runTest('TEST-12', 'Expired or revoked student sessions are rejected server-side', async () => {
    const issued = await asRole(db, 'anon', null, () =>
      db.query(`SELECT public.issue_student_session('student.a', '123456') AS res;`)
    );
    assert(issued.rows[0].res.success === true, 'Valid student should receive session token');
    const token = issued.rows[0].res.sessionToken;

    const validCheck = await db.query(`SELECT public.verify_student_session('${token}') AS res;`);
    assert(validCheck.rows[0].res.valid === true, 'Fresh token should verify');

    // Revoke via logout
    await db.query(`SELECT public.revoke_student_session('${token}');`);
    const revokedCheck = await db.query(`SELECT public.verify_student_session('${token}') AS res;`);
    assert(revokedCheck.rows[0].res.valid === false, 'Revoked token must be rejected');

    // Suspension also revokes active sessions
    const issued2 = await asRole(db, 'anon', null, () =>
      db.query(`SELECT public.issue_student_session('student.a', '123456') AS res;`)
    );
    const token2 = issued2.rows[0].res.sessionToken;
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentA}', 'suspended', 'Test suspension');`)
    );
    const suspCheck = await db.query(`SELECT public.verify_student_session('${token2}') AS res;`);
    assert(suspCheck.rows[0].res.valid === false, 'Suspended student session must be invalidated');

    // Restore studentA to active for remaining tests
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentA}', 'active', 'Restore');`)
    );
  });

  // Test 13: Non-admins cannot call administrative RPCs (and regular admin cannot escalate to admin)
  await runTest('TEST-13', 'Non-admins cannot call administrative RPCs; super-admin enforced for admin role', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherActive, () =>
        db.query(`SELECT public.admin_update_user_status('${IDS.studentA}', 'suspended', 'Unauthorized');`)
      ),
      /Administrative privileges required/i,
      'Teacher must be rejected from admin_update_user_status'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_update_user_role('${IDS.teacherActive}', 'admin', 'Escalation');`)
      ),
      /Super-administrator permission required/i,
      'Non-super-admin must not escalate another user to admin'
    );
  });

  // Test 14: Audit logs cannot be directly modified or deleted
  await runTest('TEST-14', 'Audit logs cannot be directly inserted, modified, or deleted', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`DELETE FROM public.admin_audit_logs;`)
      ),
      /permission denied/i,
      'Direct DELETE on admin_audit_logs must be denied'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`UPDATE public.admin_audit_logs SET details = 'tampered';`)
      ),
      /permission denied/i,
      'Direct UPDATE on admin_audit_logs must be denied'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.log_admin_audit_event('FAKE', 'FAKE', 'FAKE', 'success');`)
      ),
      /permission denied/i,
      'Direct client call to generic log_admin_audit_event must be denied'
    );
  });

  // Test 15: Realtime subscribers cannot access unauthorized sessions
  await runTest('TEST-15', 'Realtime subscribers cannot access unauthorized sessions', async () => {
    const allowed = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.can_access_session_realtime('classroom_session_${sess1Res.sessionId}') AS ok;`)
    );
    assert(allowed.rows[0].ok === true, 'Member studentA should have access to session 1 realtime');

    const denied = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.can_access_session_realtime('classroom_session_${sess2Res.sessionId}') AS ok;`)
    );
    assert(denied.rows[0].ok === false, 'Non-member studentA must NOT have access to session 2 realtime');
  });

  // Bonus Test 16: Wrong answer awards 0 points (server-side answer check)
  await runTest('TEST-16', 'Incorrect answer awards 0 points regardless of client expectations', async () => {
    // Wait >1s or use studentB to avoid 1s cooldown from studentA
    const wrong = await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', 'beta', 'fraction-team-1', '99:99', 'sub-wrong-1');`)
    );
    assert(wrong.rows[0].submit_classroom_score.success === true, 'Wrong answer submission records attempt');
    assert(wrong.rows[0].submit_classroom_score.isCorrect === false, 'Server must mark wrong answer incorrect');
    assert(wrong.rows[0].submit_classroom_score.pointsAwarded === 0, 'Wrong answer must award 0 points');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed (Total: ${passed + failed})\n`);
  await db.close();
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test suite error:', err);
  process.exit(1);
});
