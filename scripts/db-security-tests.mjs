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

  // Provision studentA and studentB via active teacher, then issue active student_sessions
  await asRole(db, 'authenticated', IDS.teacherActive, async () => {
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentA}', 'student.a', '123456');`);
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentB}', 'student.b', '654321');`);
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentSuspended}', 'student.susp', '111111');`);
  });

  await asRole(db, 'anon', null, async () => {
    await db.exec(`SELECT public.issue_student_session('student.a', '123456');`);
    await db.exec(`SELECT public.issue_student_session('student.b', '654321');`);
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

  const joinA = await asRole(db, 'authenticated', IDS.studentA, async () => {
    const r = await db.query(`SELECT public.join_classroom_session('${sess1Res.code}', 'Student A', '🚀', 'alpha') AS res;`);
    return r.rows[0].res;
  });
  const joinB = await asRole(db, 'authenticated', IDS.studentB, async () => {
    const r = await db.query(`SELECT public.join_classroom_session('${sess1Res.code}', 'Student B', '🦊', 'alpha') AS res;`);
    return r.rows[0].res;
  });
  const teamA = joinA.participant.teamId; // Server-balanced (beta, since host is on alpha)
  const teamB = joinB.participant.teamId; // Server-balanced (gamma)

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

  // Test 2: A student cannot award points to another team (studentA is balanced-assigned to teamA, cannot submit for teamB)
  await runTest('TEST-02', 'Student cannot award points to another team', async () => {
    const r = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamB}', 'fraction-team-1', '4:1', 'sub-cross-team');`)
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
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamA}', 'fraction-team-1', '4:1', 'sub-dup-001');`)
    );
    assert(first.rows[0].submit_classroom_score.success === true, 'First valid submission should succeed');
    assert(first.rows[0].submit_classroom_score.pointsAwarded === 100, 'Expected server-determined 100 points');

    const second = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamA}', 'fraction-team-1', '4:1', 'sub-dup-001');`)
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

    // Restore studentA to active and re-issue student session for remaining tests
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentA}', 'active', 'Restore');`)
    );
    await asRole(db, 'anon', null, () =>
      db.query(`SELECT public.issue_student_session('student.a', '123456');`)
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
    const wrong = await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamB}', 'fraction-team-1', '99:99', 'sub-wrong-1');`)
    );
    assert(wrong.rows[0].submit_classroom_score.success === true, 'Wrong answer submission records attempt');
    assert(wrong.rows[0].submit_classroom_score.isCorrect === false, 'Server must mark wrong answer incorrect');
    assert(wrong.rows[0].submit_classroom_score.pointsAwarded === 0, 'Wrong answer must award 0 points');
  });

  // Test 17: Suspended student cannot submit a score using an existing JWT
  await runTest('TEST-17', 'Suspended student cannot submit score using existing JWT', async () => {
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentA}', 'suspended', 'Suspend during active session');`)
    );
    const res = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamA}', 'optics-pred-1', '30', 'sub-susp-jwt');`)
    );
    assert(res.rows[0].submit_classroom_score.success === false, 'Suspended student JWT must be rejected');
    assert(/active student|expired or revoked/i.test(res.rows[0].submit_classroom_score.error), 'Expected active status/session rejection');

    // Restore studentA
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentA}', 'active', 'Restore after test');`)
    );
    await asRole(db, 'anon', null, () => db.query(`SELECT public.issue_student_session('student.a', '123456');`));
  });

  // Test 18: PIN reset invalidates existing student sessions & logout invalidates session
  await runTest('TEST-18', 'PIN reset and logout invalidate existing student sessions', async () => {
    const issued = await asRole(db, 'anon', null, () =>
      db.query(`SELECT public.issue_student_session('student.a', '123456') AS res;`)
    );
    const tok = issued.rows[0].res.sessionToken;
    await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT public.reset_student_pin('${IDS.studentA}', '246810');`)
    );
    const afterReset = await db.query(`SELECT public.verify_student_session('${tok}') AS res;`);
    assert(afterReset.rows[0].res.valid === false, 'Session must be invalidated after PIN reset');

    // Re-login with new PIN and test revoke_all_my_student_sessions (logout)
    const issuedNew = await asRole(db, 'anon', null, () =>
      db.query(`SELECT public.issue_student_session('student.a', '246810') AS res;`)
    );
    assert(issuedNew.rows[0].res.success === true, 'New PIN must work after reset');
    await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.revoke_all_my_student_sessions();`)
    );
    const afterLogout = await db.query(`SELECT public.has_active_student_session('${IDS.studentA}') AS ok;`);
    assert(afterLogout.rows[0].ok === false, 'Logout must revoke all active student sessions');

    // Restore fresh session for studentA
    await asRole(db, 'anon', null, () => db.query(`SELECT public.issue_student_session('student.a', '246810');`));
  });

  // Test 19: Non-student identity mismatch rejected on student-only classroom RPCs
  await runTest('TEST-19', 'Student identity mismatch (teacher JWT) rejected on student-only RPCs', async () => {
    const joinRes = await asRole(db, 'authenticated', IDS.teacherUnrelated, () =>
      db.query(`SELECT public.join_classroom_session('${sess1Res.code}', 'Teacher Spoof', '🦉');`)
    );
    assert(joinRes.rows[0].join_classroom_session.success === false, 'Teacher must be rejected from student join_classroom_session');

    const scoreRes = await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', 'alpha', 'fraction-team-1', '4:1', 'sub-teach-mismatch');`)
    );
    assert(scoreRes.rows[0].submit_classroom_score.success === false, 'Teacher must be rejected from student submit_classroom_score');
  });

  // Test 20: Account deletion failure recovery and idempotent retry
  await runTest('TEST-20', 'Account deletion failure recovery and idempotent retry without duplicate audits', async () => {
    // 1. Begin deletion on studentLegacy
    const step1 = await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_begin_user_deletion('${IDS.studentLegacy}', 'Test deletion') AS res;`)
    );
    assert(step1.rows[0].res.status === 'ready', 'Deletion job should start in ready state');

    // 2. Simulate Auth deletion failure
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_record_deletion_failure('${IDS.studentLegacy}', 'Simulated Auth 502');`)
    );
    const jobRow = await db.query(`SELECT status, last_error FROM public.account_deletion_jobs WHERE target_user_id = '${IDS.studentLegacy}';`);
    assert(jobRow.rows[0].status === 'failed_auth_delete', 'Job should record failed_auth_delete');

    // 3. Retry begin_user_deletion -> retry_ready, profile still exists (suspended)
    const retryStep = await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_begin_user_deletion('${IDS.studentLegacy}', 'Retry deletion') AS res;`)
    );
    assert(retryStep.rows[0].res.status === 'retry_ready', 'Retry should return retry_ready');
    assert(retryStep.rows[0].res.attempts === 2, 'Attempts counter should increment');

    // 4. Finalize deletion + idempotent second call
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_finalize_user_deletion('${IDS.studentLegacy}', 'Finalized');`)
    );
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_finalize_user_deletion('${IDS.studentLegacy}', 'Duplicate finalize');`)
    );
    const audits = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.admin_audit_logs WHERE action = 'USER_DELETED_PERMANENTLY' AND target_resource LIKE '%${IDS.studentLegacy}%';`);
    assert(audits.rows[0].cnt === 1, 'Idempotent retry must emit exactly 1 USER_DELETED_PERMANENTLY audit record');
  });

  // Test 21: Spoofed and missing IP headers handled safely without shared global DoS bucket
  await runTest('TEST-21', 'Spoofed/missing IP headers do not create a shared global DoS bucket', async () => {
    const clean = await db.query(`SELECT public.extract_trusted_client_ip() AS ip;`);
    assert(clean.rows[0].ip === null, 'Missing headers should yield NULL IP');

    await db.exec('BEGIN');
    await db.exec(`SELECT set_config('request.headers', '{"x-forwarded-for":"<script>alert(1)</script>"}', true);`);
    const spoofed = await db.query(`SELECT public.extract_trusted_client_ip() AS ip;`);
    await db.exec('COMMIT');
    assert(spoofed.rows[0].ip === null, 'Malformed/spoofed x-forwarded-for must be rejected as NULL');

    // Even if student.unknown fails 30 times without IP headers, student.b is NOT blocked
    for (let i = 0; i < 31; i++) {
      await asRole(db, 'anon', null, () => db.query(`SELECT public.authenticate_student('student.unknown', '000000');`));
    }
    const legit = await asRole(db, 'anon', null, () => db.query(`SELECT public.authenticate_student('student.b', '654321') AS res;`));
    assert(legit.rows[0].res.success === true, 'Other students must not be blocked when IP headers are missing');
  });

  // Test 22: Direct audit-log INSERT attempt rejected
  await runTest('TEST-22', 'Direct INSERT into admin_audit_logs is rejected', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`INSERT INTO public.admin_audit_logs (admin_email, admin_name, action, target_resource, details) VALUES ('x@y.com', 'X', 'FAKE', 'T', 'D');`)
      ),
      /permission denied/i,
      'Direct INSERT on admin_audit_logs must be denied'
    );
  });

  // Test 23: Team-selection manipulation prevented (balanced assignment & no team hopping)
  await runTest('TEST-23', 'Client team-selection manipulation prevented on join and re-join', async () => {
    assert(teamA !== 'alpha', 'Initial join ignored client preferred team alpha in favor of balanced assignment');
    assert(teamA !== teamB, 'Balanced assignment placed Student A and Student B on distinct teams');
    const rejoin = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.join_classroom_session('${sess1Res.code}', 'Student A', '🚀', 'delta') AS res;`)
    );
    assert(rejoin.rows[0].res.participant.teamId === teamA, 'Repeated join must not allow team switching');
  });

  // Test 24: All 7 multiplayer problem payloads validated by submit_classroom_score
  await runTest('TEST-24', 'All 7 multiplayer problem payloads validated server-side', async () => {
    const payloads = [
      ['fraction-team-1', '4:1'],
      ['grid-collab-1', '75'],
      ['symmetry-team-1', '1,3,4,6,11'],
      ['optics-pred-1', '30'],
      ['abacus-relay-1', '623'],
      ['coord-def-1', '-4,6'],
      ['numline-race-1', '1'],
    ];
    for (let i = 0; i < payloads.length; i++) {
      const [probId, ans] = payloads[i];
      // Clear 1s rate-limit timestamp in isolated test DB between rapid sequential assertions
      await db.exec(`UPDATE public.classroom_score_submissions SET created_at = created_at - INTERVAL '5 seconds' WHERE user_id = '${IDS.studentA}';`);
      const res = await asRole(db, 'authenticated', IDS.studentA, () =>
        db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamA}', '${probId}', '${ans}', 'sub-m7-${i}') AS res;`)
      );
      assert(res.rows[0].res.success === true && res.rows[0].res.isCorrect === true && res.rows[0].res.pointsAwarded === 100,
        `Problem ${probId} with answer ${ans} should award 100 points`);
    }
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed (Total: ${passed + failed})\n`);
  await db.close();
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test suite error:', err);
  process.exit(1);
});
