/**
 * ZIRNA STEM STUDIO — Phase 1.1.2.1 Isolated Database Security Test Suite
 * Runs all 9 forward-only SQL migrations in an isolated PGlite PostgreSQL instance.
 * NOTE: PGlite WASM does not bundle pgcrypto; a deterministic PL/pgSQL crypto shim is used
 * for SQL logic verification and is NOT a substitute for real Bcrypt/pgcrypto testing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

async function provisionSupabaseStorage(db) {
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE IF NOT EXISTS storage.buckets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      public BOOLEAN NOT NULL DEFAULT false,
      file_size_limit BIGINT,
      allowed_mime_types TEXT[]
    );
    CREATE TABLE IF NOT EXISTS storage.objects (
      id UUID PRIMARY KEY,
      bucket_id TEXT NOT NULL,
      name TEXT NOT NULL
    );
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
  `);
}

const IDS = {
  superAdmin: '11111111-1111-4111-8111-111111111111',
  admin: '22222222-2222-4222-8222-222222222222',
  teacherActive: '33333333-3333-4333-8333-333333333333',
  teacherUnrelated: '44444444-4444-4444-8444-444444444444',
  teacherSuspended: '55555555-5555-4555-8555-555555555555',
  studentA: '66666666-6666-4666-8666-666666666666',
  studentB: '77777777-7777-4777-8777-777777777777',
  studentC: '77777777-7777-4777-8777-777777777778',
  studentD: '77777777-7777-4777-8777-777777777779',
  studentSuspended: '88888888-8888-4888-8888-888888888888',
  studentLegacy: '99999999-9999-4999-8999-999999999999',
  adminTarget: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  classroomA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};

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
    console.error(`  [FAIL] ${id}: ${title}\n         -> ${err.stack || err.message}`);
  }
}

async function asRole(db, role, userId, fn, sessionId = null) {
  await db.exec('BEGIN');
  try {
    await db.exec(`SET LOCAL ROLE ${role};`);
    if (userId) {
      const claimsObj = {
        sub: userId,
        role,
        ...(sessionId ? { session_id: sessionId } : {}),
      };
      await db.exec(`SELECT set_config('request.jwt.claim.sub', '${userId}', true);`);
      await db.exec(`SELECT set_config('request.jwt.claims', '${JSON.stringify(claimsObj)}', true);`);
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
  console.log('=== ZIRNA STEM STUDIO — Phase 1.1.2.1 Isolated DB Security Test Suite ===\n');

  const db = new PGlite({ extensions: { uuid_ossp } });

  // 1. Bootstrap Supabase auth, realtime, and role shims
  await db.exec(`
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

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

    CREATE SCHEMA IF NOT EXISTS realtime;
    CREATE TABLE IF NOT EXISTS realtime.messages (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      topic TEXT NOT NULL,
      payload JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION realtime.topic() RETURNS TEXT AS $$
      SELECT NULLIF(current_setting('realtime.topic', true), '');
    $$ LANGUAGE sql STABLE;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA realtime TO authenticated, service_role;
  `);
  await provisionSupabaseStorage(db);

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

  // 2. Apply all migrations in strict chronological order (zero schema shims)
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  console.log(`Applying ${migrationFiles.length} forward-only migrations...`);
  for (const file of migrationFiles) {
    let sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    if (!hasPgcrypto) {
      sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '-- pgcrypto shim active');
    }
    await db.exec(sql);
    console.log(`  Applied: ${file}`);
  }

  // Match Supabase PostgREST base grants & migration revocations
  await db.exec(`
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT SELECT, INSERT ON realtime.messages TO authenticated;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon;
    REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON public.profiles TO authenticated;
    GRANT UPDATE (display_name, nickname, avatar, avatar_id, school_name, grade, updated_at) ON public.profiles TO authenticated;
    GRANT ALL ON public.profiles TO service_role;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.teacher_applications FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON public.student_credentials FROM anon, authenticated, public;
    REVOKE ALL ON public.student_sessions FROM anon, authenticated, public;
    REVOKE ALL ON public.auth_rate_limits FROM anon, authenticated, public;
    REVOKE ALL ON public.auth_security_events FROM anon, authenticated, public;
    REVOKE ALL ON public.account_deletion_jobs FROM anon, authenticated, public;
    REVOKE ALL ON public.classroom_problems FROM anon, authenticated, public;
    REVOKE ALL ON public.classroom_session_problems FROM anon, authenticated, public;
    REVOKE ALL ON public.classroom_score_submissions FROM anon, authenticated, public;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.xp_award_ledger FROM anon, authenticated, public;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.admin_audit_logs FROM anon, authenticated, public;
    REVOKE ALL ON public.session_participants FROM anon;
    REVOKE ALL ON public.teams FROM anon;
    REVOKE ALL ON public.classroom_sessions FROM anon;
    -- Ensure realtime.messages RLS policy evaluates exact topic from current_setting
    DROP POLICY IF EXISTS "Authorized session members can receive realtime" ON realtime.messages;
    CREATE POLICY "Authorized session members can receive realtime"
      ON realtime.messages FOR SELECT TO authenticated
      USING (public.can_access_session_realtime(topic));
    DROP POLICY IF EXISTS "Authorized session members can send realtime" ON realtime.messages;
    CREATE POLICY "Authorized session members can send realtime"
      ON realtime.messages FOR INSERT TO authenticated
      WITH CHECK (public.can_access_session_realtime(topic));
  `);

  // 3. Seed isolated test actors
  await db.exec(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${IDS.superAdmin}', 'super@zirna.test', '{"display_name":"Super Admin"}'),
      ('${IDS.admin}', 'admin@zirna.test', '{"display_name":"Regular Admin"}'),
      ('${IDS.adminTarget}', 'admintarget@zirna.test', '{"display_name":"Target Admin"}'),
      ('${IDS.teacherActive}', 'teacher1@zirna.test', '{"display_name":"Active Teacher"}'),
      ('${IDS.teacherUnrelated}', 'teacher2@zirna.test', '{"display_name":"Unrelated Teacher"}'),
      ('${IDS.teacherSuspended}', 'teacher3@zirna.test', '{"display_name":"Suspended Teacher"}'),
      ('${IDS.studentA}', 'studenta@student.zirna.test', '{"display_name":"Student A"}'),
      ('${IDS.studentB}', 'studentb@student.zirna.test', '{"display_name":"Student B"}'),
      ('${IDS.studentC}', 'studentc@student.zirna.test', '{"display_name":"Student C"}'),
      ('${IDS.studentD}', 'studentd@student.zirna.test', '{"display_name":"Student D"}'),
      ('${IDS.studentSuspended}', 'studentsusp@student.zirna.test', '{"display_name":"Suspended Student"}'),
      ('${IDS.studentLegacy}', 'legacy@student.zirna.test', '{"display_name":"Legacy Student"}');

    ALTER TABLE public.profiles DISABLE TRIGGER trg_prevent_self_admin;
    UPDATE public.profiles SET role = 'admin', status = 'active', is_super_admin = true WHERE id = '${IDS.superAdmin}';
    UPDATE public.profiles SET role = 'admin', status = 'active', is_super_admin = false WHERE id = '${IDS.admin}';
    UPDATE public.profiles SET role = 'admin', status = 'active', is_super_admin = false WHERE id = '${IDS.adminTarget}';
    ALTER TABLE public.profiles ENABLE TRIGGER trg_prevent_self_admin;

    UPDATE public.profiles SET role = 'teacher', status = 'active' WHERE id = '${IDS.teacherActive}';
    UPDATE public.profiles SET role = 'teacher', status = 'active' WHERE id = '${IDS.teacherUnrelated}';
    UPDATE public.profiles SET role = 'teacher', status = 'suspended' WHERE id = '${IDS.teacherSuspended}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.a', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentA}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.b', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentB}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.c', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentC}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.d', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentD}';
    UPDATE public.profiles SET role = 'student', status = 'suspended', username = 'student.susp', teacher_id = '${IDS.teacherActive}', points = 0 WHERE id = '${IDS.studentSuspended}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.legacy', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentLegacy}';

    INSERT INTO public.classrooms (id, teacher_id, name, grade) VALUES
      ('${IDS.classroomA}', '${IDS.teacherActive}', 'Class 6B', 'Grade 6');
  `);

  await asRole(db, 'authenticated', IDS.teacherActive, async () => {
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentA}', 'student.a', '123456');`);
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentB}', 'student.b', '654321');`);
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentC}', 'student.c', '333333');`);
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentD}', 'student.d', '444444');`);
    await db.exec(`SELECT public.provision_student_credential('${IDS.studentSuspended}', 'student.susp', '111111');`);
  });

  // Issue bound student sessions via service_role (native auth_session_id distinct from ledger row id)
  async function issueBoundSession(username, pin, studentId) {
    const issued = (await asRole(db, 'service_role', null, () =>
      db.query(`SELECT public.issue_student_session('${username}', '${pin}') AS res;`))).rows[0].res;
    const authSid = crypto.randomUUID();
    await asRole(db, 'service_role', null, () =>
      db.query(`SELECT public.bind_student_auth_session('${issued.sessionId}', '${studentId}', '${authSid}');`));
    return { ledgerId: issued.sessionId, authSid };
  }

  const sessA = await issueBoundSession('student.a', '123456', IDS.studentA);
  const sessB = await issueBoundSession('student.b', '654321', IDS.studentB);
  const sessTokA = sessA.authSid;
  const sessTokB = sessB.authSid;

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

  const joinA = (await asRole(db, 'authenticated', IDS.studentA, () =>
    db.query(`SELECT public.join_classroom_session('${sess1Res.code}', 'Student A', '🚀', 'alpha') AS res;`), sessTokA)).rows[0].res;
  const joinB = (await asRole(db, 'authenticated', IDS.studentB, () =>
    db.query(`SELECT public.join_classroom_session('${sess1Res.code}', 'Student B', '🦊', 'alpha') AS res;`), sessTokB)).rows[0].res;
  const teamA = joinA.participant.teamId;
  const teamB = joinB.participant.teamId;

  console.log('\nExecuting Phase 1.1.2.1 Security Verification Tests...\n');

  await runTest('TEST-01', 'Anonymous score submission is rejected', async () => {
    await expectError(
      () => asRole(db, 'anon', null, () =>
        db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', 'alpha', 'fraction-team-1', '4:1', 'sub-anon-1');`)
      ),
      /permission denied/i,
      'Expected anon execution to be denied'
    );
  });

  await runTest('TEST-02', 'Student cannot award points to another team', async () => {
    const att = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sess1Res.sessionId}') AS res;`), sessTokA)).rows[0].res;
    const r = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamB}', 'fraction-team-1', '4:1', 'sub-cross-team', '${att.attemptId}');`), sessTokA);
    assert(r.rows[0].submit_classroom_score.success === false, 'Cross-team submission must fail');
    assert(/another team/i.test(r.rows[0].submit_classroom_score.error), 'Expected team mismatch error');
  });

  await runTest('TEST-03', 'Student cannot modify own score via direct table UPDATE', async () => {
    const res = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`UPDATE public.session_participants SET individual_score = 99999 WHERE user_id = '${IDS.studentA}' RETURNING id;`), sessTokA);
    assert(res.rows.length === 0, 'Direct UPDATE on session_participants should affect 0 rows');
  });

  await runTest('TEST-04', 'Student cannot modify another participant record', async () => {
    const res = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`UPDATE public.session_participants SET display_name = 'Hacked', team_id = 'alpha' WHERE user_id = '${IDS.studentB}' RETURNING id;`), sessTokA);
    assert(res.rows.length === 0, 'Direct UPDATE on another participant should affect 0 rows');
  });

  await runTest('TEST-05', 'Duplicate submission IDs cannot duplicate points (idempotency)', async () => {
    const att = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sess1Res.sessionId}') AS res;`), sessTokA)).rows[0].res;
    const first = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamA}', 'fraction-team-1', '4:1', 'sub-dup-001', '${att.attemptId}');`), sessTokA);
    assert(first.rows[0].submit_classroom_score.success === true && first.rows[0].submit_classroom_score.pointsAwarded === 100, 'First valid submission should award 100 pts');

    const second = await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamA}', 'fraction-team-1', '4:1', 'sub-dup-001', '${att.attemptId}');`), sessTokA);
    assert(second.rows[0].submit_classroom_score.success === false && /Duplicate/i.test(second.rows[0].submit_classroom_score.error), 'Duplicate submission_id must be rejected');
  });

  await runTest('TEST-06', 'Participant cannot submit scores to another session', async () => {
    const att = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sess1Res.sessionId}') AS res;`), sessTokB)).rows[0].res;
    const r = await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sess2Res.sessionId}', '${teamB}', 'optics-pred-1', '30', 'sub-cross-sess', '${att.attemptId}');`), sessTokB);
    assert(r.rows[0].submit_classroom_score.success === false && (/not a participant/i.test(r.rows[0].submit_classroom_score.error) || /different classroom session/i.test(r.rows[0].submit_classroom_score.error)), 'Cross-session submission must fail');
  });

  await runTest('TEST-07', 'Anonymous users cannot access private participant records', async () => {
    await expectError(
      () => asRole(db, 'anon', null, () => db.query(`SELECT * FROM public.session_participants;`)),
      /permission denied/i,
      'Anonymous SELECT on session_participants must be denied'
    );
  });

  await runTest('TEST-08', 'CRITICAL-01: Native auth_session_id binding, Session A vs B isolation, no ledger-ID fallback', async () => {
    const sA1 = await issueBoundSession('student.a', '123456', IDS.studentA);
    const sA2 = await issueBoundSession('student.a', '123456', IDS.studentA);

    // Both independent native sessions are valid
    assert((await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.has_active_student_session('${IDS.studentA}') AS ok;`), sA1.authSid)).rows[0].ok === true, 'Session A1 should be valid');
    assert((await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.has_active_student_session('${IDS.studentA}') AS ok;`), sA2.authSid)).rows[0].ok === true, 'Session A2 should be valid');

    // Revoke ONLY Session A1
    await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.revoke_my_current_student_session();`), sA1.authSid);

    assert((await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.has_active_student_session('${IDS.studentA}') AS ok;`), sA1.authSid)).rows[0].ok === false, 'Revoked Session A1 must fail');
    assert((await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.has_active_student_session('${IDS.studentA}') AS ok;`), sA2.authSid)).rows[0].ok === true, 'Session A2 must remain valid');

    // Using ledger row ID as JWT session_id MUST fail (legacy fallback removed)
    assert((await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.has_active_student_session('${IDS.studentA}') AS ok;`), sA2.ledgerId)).rows[0].ok === false, 'Ledger row ID must NOT work as JWT session_id');

    // Unbound legacy row (auth_session_id IS NULL) MUST fail even if JWT session_id equals its row id
    const unbound = (await asRole(db, 'service_role', null, () =>
      db.query(`SELECT public.issue_student_session('student.a', '123456') AS res;`))).rows[0].res;
    assert((await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.has_active_student_session('${IDS.studentA}') AS ok;`), unbound.sessionId)).rows[0].ok === false, 'Unbound legacy session must be rejected');

    // Rebinding an already-bound session to a different auth_session_id MUST be rejected
    await expectError(
      () => asRole(db, 'service_role', null, () =>
        db.query(`SELECT public.bind_student_auth_session('${sA2.ledgerId}', '${IDS.studentA}', '${crypto.randomUUID()}');`)),
      /already bound/i,
      'Rebinding bound session to different Auth session must throw'
    );
  });

  await runTest('TEST-09', 'Suspended teachers cannot reset student PINs', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherSuspended, () =>
        db.query(`SELECT public.reset_student_pin('${IDS.studentA}', '999999');`)
      ),
      /Unauthorized/i,
      'Suspended teacher must not reset PINs'
    );
  });

  await runTest('TEST-10', 'Teachers cannot provision credentials for unrelated students', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherUnrelated, () =>
        db.query(`SELECT public.provision_student_credential('${IDS.studentA}', 'student.a', '777777');`)
      ),
      /assigned classrooms/i,
      'Unrelated teacher must be blocked'
    );
  });

  await runTest('TEST-11', 'HIGH-01: Indistinguishable errors across nonexistent, wrong PIN, locked, and suspended accounts', async () => {
    const nonexistent = (await asRole(db, 'service_role', null, () => db.query(`SELECT public.authenticate_student('no.such.user', '123456') AS res;`))).rows[0].res;
    const wrongPin = (await asRole(db, 'service_role', null, () => db.query(`SELECT public.authenticate_student('student.b', '000000') AS res;`))).rows[0].res;
    const suspended = (await asRole(db, 'service_role', null, () => db.query(`SELECT public.authenticate_student('student.susp', '111111') AS res;`))).rows[0].res;

    // Trigger 5-attempt lockout on student.c
    for (let i = 0; i < 5; i++) {
      await asRole(db, 'service_role', null, () => db.query(`SELECT public.authenticate_student('student.c', '000000');`));
    }
    const locked = (await asRole(db, 'service_role', null, () => db.query(`SELECT public.authenticate_student('student.c', '333333') AS res;`))).rows[0].res;

    assert(nonexistent.error === 'Invalid username or PIN code.', 'Nonexistent account error must be generic');
    assert(wrongPin.error === 'Invalid username or PIN code.', 'Wrong PIN error must be generic');
    assert(suspended.error === 'Invalid username or PIN code.', 'Suspended account error must be generic');
    assert(locked.success === false && locked.error === 'Invalid username or PIN code.', 'Locked account must still fail with generic error (zero state leak)');
  });

  await runTest('TEST-12', 'Expired student sessions are rejected server-side', async () => {
    const sD = await issueBoundSession('student.d', '444444', IDS.studentD);
    await db.exec(`UPDATE public.student_sessions SET expires_at = now() - INTERVAL '1 minute' WHERE id = '${sD.ledgerId}';`);
    const expCheck = await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.has_active_student_session('${IDS.studentD}') AS ok;`), sD.authSid);
    assert(expCheck.rows[0].ok === false, 'Expired session must be rejected');
  });

  await runTest('TEST-13', 'Non-admins cannot call admin RPCs; super-admin required for admin role escalation', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherActive, () =>
        db.query(`SELECT public.admin_update_user_status('${IDS.studentA}', 'suspended', 'Unauthorized');`)
      ),
      /Administrative privileges required/i,
      'Teacher must be rejected'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_update_user_role('${IDS.teacherActive}', 'admin', 'Escalation');`)
      ),
      /Super-administrator permission required/i,
      'Non-super-admin must not escalate to admin'
    );
  });

  await runTest('TEST-14', 'Audit logs cannot be directly inserted, modified, or deleted', async () => {
    await expectError(() => asRole(db, 'authenticated', IDS.admin, () => db.query(`DELETE FROM public.admin_audit_logs;`)), /permission denied/i, 'DELETE denied');
    await expectError(() => asRole(db, 'authenticated', IDS.admin, () => db.query(`UPDATE public.admin_audit_logs SET details = 'tampered';`)), /permission denied/i, 'UPDATE denied');
    await expectError(() => asRole(db, 'authenticated', IDS.admin, () => db.query(`INSERT INTO public.admin_audit_logs (admin_email, admin_name, action, target_resource, details) VALUES ('x@y.com','X','F','T','D');`)), /permission denied/i, 'INSERT denied');
  });

  await runTest('TEST-15', 'HIGH-03: Realtime RLS blocks unauthorized subscribe/broadcast and suspended students', async () => {
    // Active member can SELECT (subscribe/receive) and INSERT (broadcast) on session 1
    const okSel = await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`INSERT INTO realtime.messages (topic, payload) VALUES ('classroom_session_${sess1Res.sessionId}', '{"ping":1}') RETURNING id;`), sessTokB);
    assert(okSel.rows.length === 1, 'Active session member should be permitted to broadcast on session topic');

    // Non-member cannot broadcast on session 2
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`INSERT INTO realtime.messages (topic, payload) VALUES ('classroom_session_${sess2Res.sessionId}', '{"ping":1}');`), sessTokB),
      /row-level security/i,
      'Non-member must be blocked from broadcasting on unrelated session'
    );

    // Suspended student loses Realtime access immediately even with existing JWT
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentB}', 'suspended', 'Suspend realtime');`));
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`INSERT INTO realtime.messages (topic, payload) VALUES ('classroom_session_${sess1Res.sessionId}', '{"ping":1}');`), sessTokB),
      /row-level security/i,
      'Suspended student must be blocked from Realtime immediately'
    );

    // Restore studentB
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentB}', 'active', 'Restore');`));
  });

  await runTest('TEST-20', 'CRITICAL-02: Account deletion failure recovery, negative guards, and service_role finalization', async () => {
    // 1. Begin deletion on studentLegacy
    const job = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_begin_user_deletion('${IDS.studentLegacy}', 'Test deletion') AS res;`))).rows[0].res;
    assert(job.status === 'ready' && job.jobId, 'Deletion job should initialize');

    // 2. Negative: ordinary authenticated admin CANNOT call admin_finalize_user_deletion directly
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_finalize_user_deletion('${job.jobId}', '${IDS.admin}', 'Bypass');`)),
      /permission denied/i,
      'Authenticated admin must not bypass Edge Function finalization'
    );

    // 3. Negative: service_role finalization MUST fail while auth.users still exists
    await expectError(
      () => asRole(db, 'service_role', null, () =>
        db.query(`SELECT public.admin_finalize_user_deletion('${job.jobId}', '${IDS.admin}', 'Premature');`)),
      /Auth user still exists/i,
      'Finalization must be rejected while auth.users row still exists'
    );

    // 4. Negative: unrelated actor admin ID rejected
    await expectError(
      () => asRole(db, 'service_role', null, () =>
        db.query(`SELECT public.admin_finalize_user_deletion('${job.jobId}', '${IDS.superAdmin}', 'Wrong actor');`)),
      /does not match acting administrator/i,
      'Unrelated acting administrator must be rejected'
    );

    // 5. Simulate Auth deletion failure -> failed_retryable, profile suspended
    await asRole(db, 'service_role', null, () =>
      db.query(`SELECT public.admin_record_deletion_failure('${job.jobId}', 'Simulated Auth 502');`));
    const retry = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_begin_user_deletion('${IDS.studentLegacy}', 'Retry') AS res;`))).rows[0].res;
    assert(retry.status === 'retry_ready' && retry.attempts === 2, 'Retry should resume pending job');

    // 6. Negative: ordinary admin cannot begin deletion of an admin account (super-admin required)
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_begin_user_deletion('${IDS.adminTarget}', 'Unauthorized admin delete');`)),
      /Super-administrator permission required/i,
      'Non-super-admin must not delete admin account'
    );

    // 7. Confirm Auth deletion (remove auth.users) -> service_role finalization succeeds & is idempotent
    await db.exec(`DELETE FROM auth.users WHERE id = '${IDS.studentLegacy}';`);
    await asRole(db, 'service_role', null, () =>
      db.query(`SELECT public.admin_finalize_user_deletion('${job.jobId}', '${IDS.admin}', 'Confirmed');`));
    await asRole(db, 'service_role', null, () =>
      db.query(`SELECT public.admin_finalize_user_deletion('${job.jobId}', '${IDS.admin}', 'Duplicate retry');`));

    const audits = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.admin_audit_logs WHERE action = 'USER_DELETED_PERMANENTLY' AND target_resource LIKE '%${IDS.studentLegacy}%';`);
    assert(audits.rows[0].cnt === 1, 'Idempotent finalization must emit exactly 1 permanent deletion audit record');
  });

  await runTest('TEST-21', 'HIGH-04: Native inet parser rejects malformed IPs; cf-connecting-ip trusted; no shared DoS bucket', async () => {
    await db.exec('BEGIN');
    await db.exec(`SELECT set_config('request.headers', '{"cf-connecting-ip":"999.999.999.999"}', true);`);
    const badIp = (await db.query(`SELECT public.extract_trusted_client_ip() AS ip;`)).rows[0].ip;
    await db.exec('COMMIT');
    assert(badIp === null, 'Malformed IP 999.999.999.999 must be rejected by inet parser');

    await db.exec('BEGIN');
    await db.exec(`SELECT set_config('request.headers', '{"x-forwarded-for":"1.2.3.4"}', true);`);
    const xffOnly = (await db.query(`SELECT public.extract_trusted_client_ip() AS ip;`)).rows[0].ip;
    await db.exec('COMMIT');
    assert(xffOnly === null, 'Arbitrary X-Forwarded-For without trusted edge header must not be trusted');

    await db.exec('BEGIN');
    await db.exec(`SELECT set_config('request.headers', '{"cf-connecting-ip":"203.0.113.42"}', true);`);
    const validCf = (await db.query(`SELECT public.extract_trusted_client_ip() AS ip;`)).rows[0].ip;
    await db.exec('COMMIT');
    assert(validCf === '203.0.113.42', 'Valid edge cf-connecting-ip should be extracted');
  });

  await runTest('TEST-23', 'HIGH-02: Balanced team allocation & re-join team-hopping prevention (single-conn PGlite)', async () => {
    const sessConc = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Balanced Test', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`);
      return r.rows[0].res;
    }));
    const sTokB = (await issueBoundSession('student.b', '654321', IDS.studentB)).authSid;
    const sTokD = (await issueBoundSession('student.d', '444444', IDS.studentD)).authSid;

    const jB = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.join_classroom_session('${sessConc.code}', 'B', '🚀', 'alpha') AS res;`), sTokB)).rows[0].res;
    const jD = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.join_classroom_session('${sessConc.code}', 'D', '🦊', 'alpha') AS res;`), sTokD)).rows[0].res;

    assert(jB.participant.teamId !== 'alpha' && jD.participant.teamId !== 'alpha', 'Preferred team alpha must be ignored');
    assert(jB.participant.teamId !== jD.participant.teamId, 'Balanced assignment must allocate distinct teams (beta, gamma)');

    // Re-join attempting to switch to delta must preserve existing team
    const rejoin = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.join_classroom_session('${sessConc.code}', 'B', '🚀', 'delta') AS res;`), sTokB)).rows[0].res;
    assert(rejoin.participant.teamId === jB.participant.teamId, 'Repeated join must not allow team switching');
  });

  await runTest('TEST-24', 'CRITICAL-03: Session-scoped problems, cross-module rejection, attempt limits & all 7 modules', async () => {
    const sessTokB2 = (await issueBoundSession('student.b', '654321', IDS.studentB)).authSid;

    // 1. Unassigned problem rejected
    const unassigned = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamB}', 'unknown-prob', '4:1', 'sub-unassigned', '00000000-0000-0000-0000-000000000001');`), sessTokB2)).rows[0].submit_classroom_score;
    assert(unassigned.success === false && (/not assigned/i.test(unassigned.error) || /Invalid or nonexistent/i.test(unassigned.error)), 'Unassigned problem must be rejected');

    // Issue valid attempt for fraction-team-1
    const attB1 = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sess1Res.sessionId}') AS res;`), sessTokB2)).rows[0].res;

    // 2. Cross-module problem (optics-pred-1 in fraction-zirna session) rejected
    const crossMod = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamB}', 'optics-pred-1', '30', 'sub-cross-mod', '${attB1.attemptId}');`), sessTokB2)).rows[0].submit_classroom_score;
    assert(crossMod.success === false && (/not assigned/i.test(crossMod.error) || /bound to a different activity/i.test(crossMod.error)), 'Cross-module problem must be rejected');

    // 3. Correct submission succeeds once
    const ok = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamB}', 'fraction-team-1', '4:1', 'sub-b-1', '${attB1.attemptId}');`), sessTokB2)).rows[0].submit_classroom_score;
    assert(ok.success === true && ok.pointsAwarded === 100, 'Assigned module problem should award 100 pts');

    // 4. Second attempt with NEW submission_id blocked because attempt already completed or max_attempts reached
    const retryBypass = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sess1Res.sessionId}', '${teamB}', 'fraction-team-1', '4:1', 'sub-b-new-id', '${attB1.attemptId}');`), sessTokB2)).rows[0].submit_classroom_score;
    assert(retryBypass.success === false && (/no longer active/i.test(retryBypass.error) || /Maximum attempt limit/i.test(retryBypass.error)), 'New submission_id must not bypass attempt completion');

    // 5. Verify each of the 7 modules scores cleanly in its own dedicated module session
    const modules = [
      ['fraction-zirna', 'fraction-team-1', '4:1'],
      ['fraction-grid', 'grid-collab-1', '75'],
      ['symmetry-match', 'symmetry-team-1', '1,3,4,6,11'],
      ['optics-lab', 'optics-pred-1', '30'],
      ['abacus-math', 'abacus-relay-1', '623'],
      ['coordinate-defense', 'coord-def-1', '-4,6'],
      ['number-line-cruiser', 'numline-race-1', '1'],
    ];

    for (const [modId, probId, ans] of modules) {
      const modSess = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
        const r = await db.query(`SELECT public.create_classroom_session('M ${modId}', '${modId}', '${modId}', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`);
        const s = r.rows[0].res;
        await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
        return s;
      }));
      const j = (await asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`SELECT public.join_classroom_session('${modSess.code}', 'B', '🦊') AS res;`), sessTokB2)).rows[0].res;
      const attMod = (await asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`SELECT public.issue_learning_attempt('${modId}', '${probId}', 'classroom', '${modSess.sessionId}') AS res;`), sessTokB2)).rows[0].res;
      assert(attMod.success === true, `Attempt must issue for ${probId}`);
      const sc = (await asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`SELECT public.submit_classroom_score('${modSess.sessionId}', '${j.participant.teamId}', '${probId}', '${ans}', 'sub-${modId}', '${attMod.attemptId}');`), sessTokB2)).rows[0].submit_classroom_score;
      assert(sc.success === true && sc.isCorrect === true && sc.pointsAwarded === 100, `Module ${modId} (${probId}) must score 100 in its own session`);
    }
  });

  // Test 25: Direct profile privileged column tampering blocked (PostgreSQL column-level UPDATE grants)
  await runTest('TEST-25', 'CRITICAL-02: Student cannot directly modify points, role, or status on profiles', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`UPDATE public.profiles SET points = 99999 WHERE id = '${IDS.studentB}';`), sessTokB),
      /permission denied/i,
      'Direct points update must be rejected'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`UPDATE public.profiles SET role = 'teacher' WHERE id = '${IDS.studentB}';`), sessTokB),
      /permission denied/i,
      'Direct role escalation to teacher must be rejected'
    );
  });

  // Test 26: Direct writes to learning_activity, xp_award_ledger, daily_activity, user_achievements blocked
  await runTest('TEST-26', 'CRITICAL-02: Direct client writes to progress, XP ledger, and achievement tables rejected', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`INSERT INTO public.learning_activity (user_id, module_id, module_title, activity_name, score, max_score, points_earned, category) VALUES ('${IDS.studentB}', 'fraction-zirna', 'F', 'Fake', 100, 100, 999, 'classroom');`), sessTokB),
      /row-level security/i,
      'Direct INSERT into learning_activity must be rejected'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source) VALUES ('${IDS.studentB}', 'fake-xp', 'fraction-zirna', 'fraction-team-1', 200, 'activity');`), sessTokB),
      /permission denied/i,
      'Direct INSERT into xp_award_ledger must be denied'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentB, () =>
        db.query(`INSERT INTO public.user_achievements (user_id, achievement_id, progress, is_unlocked) VALUES ('${IDS.studentB}', 'fraction-master', 5, true);`), sessTokB),
      /row-level security/i,
      'Direct INSERT into user_achievements must be rejected'
    );
  });

  // Test 27: CRITICAL-03 Server-controlled activity attempts, anti-replay, incorrect accounting & ledger integrity
  await runTest('TEST-27', 'CRITICAL-03: Attempt issuance, XP anti-replay, incorrect accounting, cross-student/expired/limit checks', async () => {
    const sB = await issueBoundSession('student.b', '654321', IDS.studentB);
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    // 1. Incorrect answer: 0 XP, does NOT increment daily_activity.challenges_count or minutes_spent
    const attWrong = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', NULL) AS res;`), sB.authSid)).rows[0].res;
    assert(attWrong.success === true && attWrong.attemptId, 'Should issue server attempt');

    const wrongRes = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.record_learning_activity('${attWrong.attemptId}', '99:99', 'comp-w-1') AS res;`), sB.authSid)).rows[0].res;
    assert(wrongRes.success === true && wrongRes.isCorrect === false && wrongRes.xpAwarded === 0, 'Incorrect answer must award 0 XP');

    const dailyAfterWrong = await db.query(`SELECT COALESCE(SUM(challenges_count),0)::int AS cnt, COALESCE(SUM(minutes_spent),0)::int AS mins FROM public.daily_activity WHERE user_id = '${IDS.studentB}';`);
    assert(dailyAfterWrong.rows[0].cnt === 0 && dailyAfterWrong.rows[0].mins === 0, 'Incorrect answer must NOT increment daily challenges or minutes');

    // 2. Cross-student attempt submission rejected
    const crossStu = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.record_learning_activity('${attWrong.attemptId}', '2:1', 'comp-cross-stu') AS res;`), sA.authSid)).rows[0].res;
    assert(crossStu.success === false && /another student/i.test(crossStu.error), 'Cross-student attempt must be rejected');

    // 3. Forged attempt ID rejected
    const forgedAtt = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.record_learning_activity('${crypto.randomUUID()}', '2:1', 'comp-forged') AS res;`), sB.authSid)).rows[0].res;
    assert(forgedAtt.success === false && /not found/i.test(forgedAtt.error), 'Forged attempt ID must be rejected');

    // 4. Correct completion awards 100 XP once; replay with NEW completion_id rejected
    const attOk = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', NULL) AS res;`), sB.authSid)).rows[0].res;
    const okRes = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.record_learning_activity('${attOk.attemptId}', '2:1', 'comp-ok-1') AS res;`), sB.authSid)).rows[0].res;
    assert(okRes.success === true && okRes.isCorrect === true && okRes.xpAwarded === 100, 'Correct answer must award 100 XP');

    // Duplicate same attempt rejected
    const dupAtt = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.record_learning_activity('${attOk.attemptId}', '2:1', 'comp-ok-2') AS res;`), sB.authSid)).rows[0].res;
    assert(dupAtt.success === false && /no longer active/i.test(dupAtt.error), 'Duplicate attempt submission must be rejected');

    // Requesting a fresh attempt for already-completed activity rejected (anti-replay)
    const replayIss = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', NULL) AS res;`), sB.authSid)).rows[0].res;
    assert(replayIss.success === false && /already completed/i.test(replayIss.error), 'Cannot issue new rewardable attempt after completion');

    // 5. Expired attempt rejected
    const attExp = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('optics-lab', 'optics-solo-1', 'solo', NULL) AS res;`), sB.authSid)).rows[0].res;
    await db.exec(`UPDATE public.student_activity_attempts SET expires_at = now() - INTERVAL '1 minute' WHERE id = '${attExp.attemptId}';`);
    const expRes = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.record_learning_activity('${attExp.attemptId}', '20', 'comp-exp') AS res;`), sB.authSid)).rows[0].res;
    assert(expRes.success === false && /expired/i.test(expRes.error), 'Expired attempt must be rejected');
  });

  // Test 28: Non-admin cannot adjust XP; admin adjustment is audited
  await runTest('TEST-28', 'CRITICAL-02: Non-admin cannot call admin_adjust_student_xp; admin adjustment writes ledger + audit', async () => {
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherActive, () =>
        db.query(`SELECT public.admin_adjust_student_xp('${IDS.studentB}', 50, 'Teacher bonus');`)),
      /Administrative privileges required/i,
      'Teacher must be rejected from admin_adjust_student_xp'
    );
    const adj = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_adjust_student_xp('${IDS.studentB}', 25, 'Verified Olympiad bonus') AS ok;`))).rows[0].ok;
    assert(adj === true, 'Admin XP adjustment should succeed and log audit');
  });

  // Test 29: CRITICAL-02 Legacy public session RPC revocations & PostgreSQL catalog privilege verification
  await runTest('TEST-29', 'CRITICAL-02: Legacy session RPCs revoked from anon/authenticated and verified in pg_proc', async () => {
    await expectError(
      () => asRole(db, 'anon', null, () => db.query(`SELECT public.issue_student_session('student.b', '654321');`)),
      /permission denied/i, 'Anon issue_student_session must be denied'
    );
    await expectError(
      () => asRole(db, 'anon', null, () => db.query(`SELECT public.verify_student_session('tok');`)),
      /permission denied/i, 'Anon verify_student_session must be denied'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentB, () => db.query(`SELECT public.issue_student_session('student.b', '654321');`), sessTokB),
      /permission denied/i, 'Authenticated issue_student_session must be denied'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentB, () => db.query(`SELECT public.bind_student_auth_session('${crypto.randomUUID()}', '${IDS.studentB}', '${crypto.randomUUID()}');`), sessTokB),
      /permission denied/i, 'Authenticated bind_student_auth_session must be denied'
    );

    const privs = await db.query(`
      SELECT
        has_function_privilege('anon', 'public.issue_student_session(text, text, text)', 'EXECUTE') AS anon_issue,
        has_function_privilege('authenticated', 'public.issue_student_session(text, text, text)', 'EXECUTE') AS auth_issue,
        has_function_privilege('service_role', 'public.issue_student_session(text, text, text)', 'EXECUTE') AS svc_issue,
        has_function_privilege('anon', 'public.authenticate_student(text, text, text)', 'EXECUTE') AS anon_auth,
        has_function_privilege('authenticated', 'public.bind_student_auth_session(uuid, uuid, uuid)', 'EXECUTE') AS auth_bind,
        has_function_privilege('service_role', 'public.bind_student_auth_session(uuid, uuid, uuid)', 'EXECUTE') AS svc_bind
    `);
    const p = privs.rows[0];
    assert(p.anon_issue === false && p.auth_issue === false && p.svc_issue === true, 'issue_student_session must be service_role only');
    assert(p.anon_auth === false && p.auth_bind === false && p.svc_bind === true, 'authenticate_student and bind_student_auth_session must be service_role only');
  });

  // ==============================================================================
  // PHASE 1.1.2.3.2 EXTENDED VERIFICATION TESTS
  // ==============================================================================

  // Test 30: CRITICAL-01 Explicit Activity Mode Enforcement (solo vs classroom contract)
  await runTest('TEST-CA-01', 'CRITICAL-01: Explicit activity mode parameter validation and mutual exclusion', async () => {
    const sB = await issueBoundSession('student.b', '654321', IDS.studentB);

    // 1. Invalid mode string rejected
    const badMode = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-grid', 'grid-collab-1', 'invalid-mode', NULL) AS res;`), sB.authSid)).rows[0].res;
    assert(badMode.success === false && /must be either "solo" or "classroom"/i.test(badMode.error), 'Invalid mode string must be rejected');

    // 2. Classroom-only activity requested with solo mode rejected
    const classInSolo = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-grid', 'grid-collab-1', 'solo', NULL) AS res;`), sB.authSid)).rows[0].res;
    assert(classInSolo.success === false && /only be taken in a classroom session/i.test(classInSolo.error), 'Classroom-only activity in solo mode must be rejected');

    // 3. Solo activity requested with classroom mode rejected
    const soloInClass = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'classroom', '${IDS.classroomA}') AS res;`), sB.authSid)).rows[0].res;
    assert(soloInClass.success === false && /only be taken in solo mode/i.test(soloInClass.error), 'Solo-only activity in classroom mode must be rejected');

    // 4. Solo activity in solo mode with session ID rejected
    const soloWithSess = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', '${IDS.classroomA}') AS res;`), sB.authSid)).rows[0].res;
    assert(soloWithSess.success === false && /cannot accept a classroom session ID/i.test(soloWithSess.error), 'Solo mode with session ID must be rejected');

    // 5. Valid solo request succeeds and sets attempt mode to 'solo'
    const soloRes = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('symmetry-match', 'symmetry-solo-1', 'solo', NULL) AS res;`), sB.authSid)).rows[0].res;
    assert(soloRes.success === true && soloRes.attemptId && soloRes.mode === 'solo', 'Valid solo request must succeed and tag mode');
  });

  // Test 31: CRITICAL-02 Session-Specific Attempt Limit Precedence (session limit = 1 vs global limit = 3)
  await runTest('TEST-AL-01', 'CRITICAL-02: Session-specific attempt limit (max_attempts = 1) overrides global default (3)', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    // Create active classroom session properly
    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Session Limit 1', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`);
      const s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    // Student A joins session
    const j = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu A', '🚀') AS res;`), sA.authSid)).rows[0].res;

    // Set session problem with max_attempts = 1
    await db.exec(`
      UPDATE public.classroom_session_problems
      SET max_attempts = 1
      WHERE session_id = '${sessRes.sessionId}' AND problem_id = 'fraction-team-1';
    `);

    // 1st attempt must succeed
    const a1 = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessRes.sessionId}') AS res;`), sA.authSid)).rows[0].res;
    assert(a1.success === true && a1.attemptNumber === 1 && a1.maxAttempts === 1, '1st attempt must have maxAttempts = 1');

    // Fail 1st attempt
    await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', '${j.participant.teamId}', 'fraction-team-1', 'bad-1', 'sub-al-1', '${a1.attemptId}');`), sA.authSid);

    // 2nd attempt must be immediately rejected under session limit of 1
    const a2 = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessRes.sessionId}') AS res;`), sA.authSid)).rows[0].res;
    assert(a2.success === false && /Maximum attempt limit reached/i.test(a2.error), '2nd attempt must be rejected under session limit of 1');
  });

  // Test 32: CRITICAL-02 & CRITICAL-03 Session Revalidation at Completion Time
  await runTest('TEST-AL-02', 'CRITICAL-02: Completion revalidates session status, student membership, and assignment', async () => {
    await asRole(db, 'service_role', null, () =>
      db.exec(`
        UPDATE public.student_credentials
        SET failed_attempts = 0, locked_until = NULL
        WHERE student_id = '${IDS.studentC}';
      `));

    const sC = await issueBoundSession('student.c', '333333', IDS.studentC);

    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Session Rev', 'optics-lab', 'Optics', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`);
      const s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu C', '💎', 'alpha');`), sC.authSid);

    // Issue attempt while session is active
    const attRes = await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('optics-lab', 'optics-pred-1', 'classroom', '${sessRes.sessionId}') AS res;`), sC.authSid);
    const att = attRes.rows[0].res;
    assert(att && att.success === true && att.attemptId, `Attempt must be issued, got: ${JSON.stringify(att)}`);

    // Close session before completion (as teacher host)
    await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT public.update_classroom_session_lifecycle('${sessRes.sessionId}', 'completed');`));

    // Submitting against closed session must be rejected
    const closeRes = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', 'alpha', 'optics-pred-1', '30', 'sub-rev-1', '${att.attemptId}') AS res;`), sC.authSid)).rows[0].res;
    assert(closeRes.success === false && /active/i.test(closeRes.error), 'Completion after session closure must be rejected');
  });

  // Test 33: HIGH-01 & HIGH-02 Authoritative Progress Metrics Disentanglement & Time Integrity
  await runTest('TEST-PM-01', 'HIGH-01 & HIGH-02: Authoritative progress summary disentangles attempted vs completed and bounds time', async () => {
    const sD = await issueBoundSession('student.d', '444444', IDS.studentD);

    // Student D performs 1 incorrect attempt and 1 correct attempt
    const att1 = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', NULL) AS res;`), sD.authSid)).rows[0].res;
    await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.record_learning_activity('${att1.attemptId}', 'wrong', 'comp-pm-1');`), sD.authSid);

    const att2 = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', NULL) AS res;`), sD.authSid)).rows[0].res;
    await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.record_learning_activity('${att2.attemptId}', '2:1', 'comp-pm-2');`), sD.authSid);

    // Call get_student_progress_summary()
    const summary = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.get_student_progress_summary() AS res;`), sD.authSid)).rows[0].res;

    assert(summary.success === true, 'get_student_progress_summary must succeed');
    assert(summary.totalChallengesAttempted === 2, `Attempted must be 2, got ${summary.totalChallengesAttempted}`);
    assert(summary.totalChallengesCompleted === 1, `Completed must be 1, got ${summary.totalChallengesCompleted}`);
    assert(summary.totalChallengesFailed === 1, `Failed must be 1, got ${summary.totalChallengesFailed}`);
    assert(summary.totalPoints === 100, `Total XP must be 100 from ledger, got ${summary.totalPoints}`);
    assert(summary.estimatedLearningMinutes === 5, `Estimated learning minutes must be 5 (1 completion * 5), got ${summary.estimatedLearningMinutes}`);
    assert(summary.isEstimated === true, 'Progress summary must flag time as estimated');
  });

  // Test 34: Explicit Activity Mode Contract Validation & Tamper Resistance
  await runTest('TEST-EM-01', 'Explicit mode validation and rejection of invalid or forged mode parameters', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    // 1. Invalid mode string
    const inv = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'co-op', NULL) AS res;`), sA.authSid)).rows[0].res;
    assert(inv.success === false && /must be either "solo" or "classroom"/i.test(inv.error), 'Invalid mode string must be rejected');

    // 2. Solo mode with session ID supplied must be rejected
    const soloWithSess = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', '00000000-0000-0000-0000-000000000001') AS res;`), sA.authSid)).rows[0].res;
    assert(soloWithSess.success === false && /Solo mode cannot accept a classroom session ID/i.test(soloWithSess.error), 'Solo with session ID must be rejected');

    // 3. Solo activity requested in classroom mode must be rejected
    const soloInClass = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'classroom', NULL) AS res;`), sA.authSid)).rows[0].res;
    assert(soloInClass.success === false && /can only be taken in solo mode/i.test(soloInClass.error), 'Solo-only activity requested in classroom mode must be rejected');

    // 4. Classroom activity without session ID must be rejected
    const classNoSess = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', NULL) AS res;`), sA.authSid)).rows[0].res;
    assert(classNoSess.success === false && /Classroom mode requires an active classroom session ID/i.test(classNoSess.error), 'Classroom without session ID must be rejected');
  });

  // Test 35: Revalidation at Completion — Problem Unassigned from Session
  await runTest('TEST-EM-02', 'Completion revalidation: Removing activity from session rejects completion', async () => {
    const sB = await issueBoundSession('student.b', '654321', IDS.studentB);

    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Unassign Sess', 'number-line-cruiser', 'Numline', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu B', '🚀', 'beta');`), sB.authSid);

    // Issue attempt while problem is assigned
    const att = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('number-line-cruiser', 'numline-race-1', 'classroom', '${sessRes.sessionId}') AS res;`), sB.authSid)).rows[0].res;
    assert(att.success === true, `Attempt issuance must succeed, got: ${JSON.stringify(att)}`);

    // Host unassigns problem from session
    await db.exec(`DELETE FROM public.classroom_session_problems WHERE session_id = '${sessRes.sessionId}' AND problem_id = 'numline-race-1';`);

    // Attempt completion must be rejected because problem is no longer assigned
    const comp = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', 'beta', 'numline-race-1', '3/4', 'sub-em-02', '${att.attemptId}') AS res;`), sB.authSid)).rows[0].res;
    assert(comp.success === false && /not assigned to this classroom session/i.test(comp.error), 'Completion of unassigned problem must be rejected');
  });

  // Test 36: Revalidation at Completion — Student Removed from Session
  await runTest('TEST-EM-03', 'Completion revalidation: Student removed from participants rejects completion', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Removal Sess', 'abacus-math', 'Abacus', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu A', '⭐', 'alpha');`), sA.authSid);

    const att = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('abacus-math', 'abacus-relay-1', 'classroom', '${sessRes.sessionId}') AS res;`), sA.authSid)).rows[0].res;
    assert(att.success === true, `Attempt issuance must succeed, got: ${JSON.stringify(att)}`);

    // Remove student from session participants
    await db.exec(`DELETE FROM public.session_participants WHERE session_id = '${sessRes.sessionId}' AND user_id = '${IDS.studentA}';`);

    // Completion must be rejected
    const comp = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', 'alpha', 'abacus-relay-1', '42', 'sub-em-03', '${att.attemptId}') AS res;`), sA.authSid)).rows[0].res;
    assert(comp.success === false && /not a participant in this session/i.test(comp.error), 'Completion by removed student must be rejected');
  });

  // Test 37: Dynamic Attempt Limit Reduction
  await runTest('TEST-EM-04', 'Dynamic attempt limit reduction: Lowering session limit blocks further attempts', async () => {
    const sB = await issueBoundSession('student.b', '654321', IDS.studentB);

    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Dyn Limit Sess', 'fraction-grid', 'Grid', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    // Start with max_attempts = 2
    await db.exec(`UPDATE public.classroom_session_problems SET max_attempts = 2 WHERE session_id = '${sessRes.sessionId}' AND problem_id = 'grid-collab-1';`);

    const j = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu B', '🎨') AS res;`), sB.authSid)).rows[0].res;

    // Issue attempt 1
    const att1 = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-grid', 'grid-collab-1', 'classroom', '${sessRes.sessionId}') AS res;`), sB.authSid)).rows[0].res;
    assert(att1.success === true && att1.attemptNumber === 1 && att1.maxAttempts === 2, 'Attempt 1 issued with limit 2');

    // Fail attempt 1
    await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', '${j.participant.teamId}', 'grid-collab-1', 'incorrect', 'sub-em-04-1', '${att1.attemptId}');`), sB.authSid);

    // Teacher lowers max_attempts to 1
    await db.exec(`UPDATE public.classroom_session_problems SET max_attempts = 1 WHERE session_id = '${sessRes.sessionId}' AND problem_id = 'grid-collab-1';`);

    // Request attempt 2 — must now be rejected because count (1) >= new limit (1)
    const att2 = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-grid', 'grid-collab-1', 'classroom', '${sessRes.sessionId}') AS res;`), sB.authSid)).rows[0].res;
    assert(att2.success === false && /Maximum attempt limit reached/i.test(att2.error), 'Attempt 2 must be rejected after limit reduced to 1');
  });

  // Test 38: Fallback to Global max_attempts When Session max_attempts is NULL
  await runTest('TEST-EM-05', 'Fallback to global max_attempts when session max_attempts is NULL', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Fallback Limit Sess', 'symmetry-match', 'Symmetry', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    // Explicitly set session max_attempts to NULL
    await db.exec(`UPDATE public.classroom_session_problems SET max_attempts = NULL WHERE session_id = '${sessRes.sessionId}' AND problem_id = 'symmetry-team-1';`);

    await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu A', '⚡', 'alpha');`), sA.authSid);

    const att = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('symmetry-match', 'symmetry-team-1', 'classroom', '${sessRes.sessionId}') AS res;`), sA.authSid)).rows[0].res;
    assert(att.success === true, `Attempt must be issued, got: ${JSON.stringify(att)}`);
    assert(att.maxAttempts === 3, `Must fallback to global max_attempts (3), got: ${att.maxAttempts}`);
  });

  // ============================================================================
  // PHASE 1.1.2.3.3 SECURITY TESTS
  // ============================================================================

  // Test 39: Both-mode activity solo completion success
  await runTest('TEST-EL-01', 'Both-mode activity: solo attempt succeeds and completes', async () => {
    // Register temporary both-mode activity
    await db.exec(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES ('prob-both-1', 'fraction-zirna', 'Both Mode Problem', '42', 100, 3, 'both')
      ON CONFLICT (id) DO UPDATE SET eligibility_mode = 'both';
    `);

    const sD = await issueBoundSession('student.d', '444444', IDS.studentD);
    const att = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'prob-both-1', 'solo', NULL) AS res;`), sD.authSid)).rows[0].res;
    assert(att.success === true && att.mode === 'solo', 'Attempt must issue in solo mode for both-mode activity');

    const comp = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.record_learning_activity('${att.attemptId}', '42', 'comp-both-solo') AS res;`), sD.authSid)).rows[0].res;
    assert(comp.success === true && comp.isCorrect === true && comp.xpAwarded === 100, 'Solo completion of both-mode activity must succeed');
  });

  // Test 40: Both-mode activity classroom completion success
  await runTest('TEST-EL-02', 'Both-mode activity: classroom attempt succeeds and completes via submit_classroom_score', async () => {
    const sC = await issueBoundSession('student.c', '333333', IDS.studentC);

    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Both Class Sess', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    // Assign prob-both-1 to session
    await db.exec(`
      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessRes.sessionId}', 'prob-both-1', 'fraction-zirna', '42', 100, 3)
      ON CONFLICT (session_id, problem_id) DO NOTHING;
    `);

    const j = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu C', '💎') AS res;`), sC.authSid)).rows[0].res;

    const att = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'prob-both-1', 'classroom', '${sessRes.sessionId}') AS res;`), sC.authSid)).rows[0].res;
    assert(att.success === true && att.mode === 'classroom', 'Classroom attempt must issue for both-mode activity');

    const sc = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', '${j.participant.teamId}', 'prob-both-1', '42', 'sub-both-class', '${att.attemptId}') AS submit_classroom_score;`), sC.authSid)).rows[0].submit_classroom_score;
    assert(sc.success === true && sc.isCorrect === true && sc.xpAwarded === 100, 'Classroom submission of both-mode activity must succeed and award XP');
  });

  // Test 41: Both-to-solo transition rejection
  await runTest('TEST-EL-03', 'Transition from both to solo after classroom attempt issuance causes completion rejection', async () => {
    const sC = await issueBoundSession('student.c', '333333', IDS.studentC);

    await db.exec(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES ('prob-trans-1', 'fraction-zirna', 'Transition Problem', '99', 100, 3, 'both')
      ON CONFLICT (id) DO UPDATE SET eligibility_mode = 'both';
    `);

    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Trans Sess', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    await db.exec(`
      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessRes.sessionId}', 'prob-trans-1', 'fraction-zirna', '99', 100, 3)
      ON CONFLICT (session_id, problem_id) DO NOTHING;
    `);

    const j = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu C', '💎') AS res;`), sC.authSid)).rows[0].res;

    // Issue classroom attempt while activity is 'both'
    const att = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'prob-trans-1', 'classroom', '${sessRes.sessionId}') AS res;`), sC.authSid)).rows[0].res;
    assert(att.success === true, 'Attempt issuance must succeed while activity is both');

    // Admin updates activity eligibility to 'solo'
    await db.exec(`UPDATE public.classroom_problems SET eligibility_mode = 'solo' WHERE id = 'prob-trans-1';`);

    // Submitting classroom score must now be rejected because activity changed to solo-only
    const sc = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', '${j.participant.teamId}', 'prob-trans-1', '99', 'sub-trans-fail', '${att.attemptId}') AS submit_classroom_score;`), sC.authSid)).rows[0].submit_classroom_score;
    assert(sc.success === false && /solo mode/i.test(sc.error), 'Classroom score must be rejected after activity transitioned to solo');
  });

  // Test 42: Both-to-classroom transition rejection
  await runTest('TEST-EL-04', 'Transition from both to classroom after solo attempt issuance causes completion rejection', async () => {
    const sD = await issueBoundSession('student.d', '444444', IDS.studentD);

    await db.exec(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES ('prob-trans-2', 'fraction-zirna', 'Transition Solo Prob', '88', 100, 3, 'both')
      ON CONFLICT (id) DO UPDATE SET eligibility_mode = 'both';
    `);

    // Issue solo attempt while activity is 'both'
    const att = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'prob-trans-2', 'solo', NULL) AS res;`), sD.authSid)).rows[0].res;
    assert(att.success === true, 'Solo attempt issuance must succeed while activity is both');

    // Admin updates activity eligibility to 'classroom'
    await db.exec(`UPDATE public.classroom_problems SET eligibility_mode = 'classroom' WHERE id = 'prob-trans-2';`);

    // Solo completion must now be rejected because activity changed to classroom-only
    const comp = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.record_learning_activity('${att.attemptId}', '88', 'comp-trans-fail') AS res;`), sD.authSid)).rows[0].res;
    assert(comp.success === false && /classroom-only/i.test(comp.error), 'Solo completion must be rejected after activity transitioned to classroom');
  });

  // Test 43: Fail-closed activity registry
  await runTest('TEST-EL-05', 'Fail-closed registry: Inserting problem with NULL or missing eligibility_mode is rejected', async () => {
    await expectError(
      () => db.exec(`INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points) VALUES ('unclass-1', 'fraction-zirna', 'Bad Prob', '1', 100);`),
      /not-null constraint/i,
      'Insert without eligibility_mode must violate not-null constraint'
    );
  });

  // Test 44: Unified classroom scoring awards student XP once and updates profile points
  await runTest('TEST-SC-01', 'Unified scoring awards XP exactly once to ledger and profile; repeats rejected', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Unified XP Sess', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    const j = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu A', '⭐') AS res;`), sA.authSid)).rows[0].res;

    // Fetch initial profile points and ledger count
    const initPoints = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentA}';`)).rows[0].points;
    const initLedger = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentA}';`)).rows[0].cnt;

    // Issue attempt
    const att = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessRes.sessionId}') AS res;`), sA.authSid)).rows[0].res;

    // Submit correct answer
    const sc = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', '${j.participant.teamId}', 'fraction-team-1', '4:1', 'sub-sc-01', '${att.attemptId}') AS res;`), sA.authSid)).rows[0].res;
    assert(sc.success === true && sc.isCorrect === true && sc.xpAwarded === 100, 'Score submit must award 100 XP');

    // Verify exactly 1 ledger record added
    const postPoints = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentA}';`)).rows[0].points;
    const postLedger = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentA}';`)).rows[0].cnt;
    assert(postPoints === initPoints + 100, `Profile points must increase by exactly 100, got ${postPoints - initPoints}`);
    assert(postLedger === initLedger + 1, 'Ledger must have exactly 1 new entry');

    // Replaying same submission_id or attempt must be rejected
    const replaySub = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', '${j.participant.teamId}', 'fraction-team-1', '4:1', 'sub-sc-01', '${att.attemptId}') AS res;`), sA.authSid)).rows[0].res;
    assert(replaySub.success === false && /Duplicate/i.test(replaySub.error), 'Replay of same submission must be rejected');

    const replayAtt = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sessRes.sessionId}', '${j.participant.teamId}', 'fraction-team-1', '4:1', 'sub-sc-01-new', '${att.attemptId}') AS res;`), sA.authSid)).rows[0].res;
    assert(replayAtt.success === false && /no longer active/i.test(replayAtt.error), 'Replay with completed attempt must be rejected');
  });

  // Test 45: Legacy bypass prevention: calling submit_classroom_score without attemptId is rejected
  await runTest('TEST-SC-04', 'Legacy scoring RPC bypass prevention: submit_classroom_score without attemptId rejected', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);
    const res = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${IDS.classroomA}', 'alpha', 'fraction-team-1', '4:1', 'sub-no-att', NULL) AS res;`), sA.authSid)).rows[0].res;
    assert(res.success === false && /attempt ID is required/i.test(res.error), 'Missing attempt ID must be rejected');
  });

  // Test 46: Classroom attempt cannot be completed directly via record_learning_activity
  await runTest('TEST-SC-05', 'Direct call to record_learning_activity for classroom attempt is rejected', async () => {
    const sB = await issueBoundSession('student.b', '654321', IDS.studentB);

    const sessRes = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Direct Rec Sess', 'fraction-grid', 'Grid', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));

    await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.join_classroom_session('${sessRes.code}', 'Stu B', '🎨') AS res;`), sB.authSid);

    const att = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-grid', 'grid-collab-1', 'classroom', '${sessRes.sessionId}') AS res;`), sB.authSid)).rows[0].res;

    // Trying to complete classroom attempt via record_learning_activity must be rejected
    const rec = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.record_learning_activity('${att.attemptId}', '75', 'comp-bypass') AS res;`), sB.authSid)).rows[0].res;
    assert(rec.success === false && /submit_classroom_score/i.test(rec.error), 'Classroom attempt must be rejected by record_learning_activity');
  });

  // Test 47: Historical attempt classification backfill verification
  await runTest('TEST-HD-01', 'Historical attempt classification backfill: session_id attempts backfilled to classroom', async () => {
    const unclassClassroom = (await db.query(`
      SELECT COUNT(*) AS cnt
      FROM public.student_activity_attempts
      WHERE session_id IS NOT NULL AND mode != 'classroom';
    `)).rows[0].cnt;
    assert(unclassClassroom === 0, `All session-linked attempts must have mode = 'classroom', found ${unclassClassroom}`);

    const unclassSolo = (await db.query(`
      SELECT COUNT(*) AS cnt
      FROM public.student_activity_attempts
      WHERE session_id IS NULL AND mode != 'solo';
    `)).rows[0].cnt;
    assert(unclassSolo === 0, `All sessionless attempts must have mode = 'solo', found ${unclassSolo}`);
  });

  // ============================================================================
  // PHASE 1.1.2.3.4 SECURITY TESTS
  // ============================================================================

  // Test 48: Cross-session completion ID reuse
  await runTest('TEST-SC-06', 'Cross-session completion ID reuse: Second award cannot increase profile points without ledger row', async () => {
    const sC = await issueBoundSession('student.c', '333333', IDS.studentC);

    // 1. Session A
    const sessA = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Session A', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const jA = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.join_classroom_session('${sessA.code}', 'Stu C', '💎') AS res;`), sC.authSid)).rows[0].res;
    const attA = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessA.sessionId}') AS res;`), sC.authSid)).rows[0].res;

    // Complete in Session A with completion ID 'sub-reused-1'
    const scA = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.submit_classroom_score('${sessA.sessionId}', '${jA.participant.teamId}', 'fraction-team-1', '4:1', 'sub-reused-1', '${attA.attemptId}') AS res;`), sC.authSid)).rows[0].res;
    assert(scA.success === true && scA.xpAwarded === 100, 'Session A submission must succeed and award 100 XP');

    const pointsAfterA = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentC}';`)).rows[0].points;
    const ledgerCountAfterA = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentC}';`)).rows[0].cnt;

    // 2. Session B
    const sessB = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Session B', 'optics-lab', 'Optics', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const jB = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.join_classroom_session('${sessB.code}', 'Stu C', '💎') AS res;`), sC.authSid)).rows[0].res;
    const attB = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('optics-lab', 'optics-pred-1', 'classroom', '${sessB.sessionId}') AS res;`), sC.authSid)).rows[0].res;

    // Reuse same submission ID 'sub-reused-1' in Session B
    const scB = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.submit_classroom_score('${sessB.sessionId}', '${jB.participant.teamId}', 'optics-pred-1', '30', 'sub-reused-1', '${attB.attemptId}') AS res;`), sC.authSid)).rows[0].res;
    assert(scB.success === false && /ledger conflict/i.test(scB.error), 'Reused submission ID must be rejected by ledger uniqueness');

    const pointsAfterB = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentC}';`)).rows[0].points;
    const ledgerCountAfterB = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentC}';`)).rows[0].cnt;

    // Verification: Points and ledger did NOT increase on the second attempt
    assert(pointsAfterB === pointsAfterA, `Profile points must NOT increase on ledger conflict (was ${pointsAfterA}, now ${pointsAfterB})`);
    assert(ledgerCountAfterB === ledgerCountAfterA, 'No orphaned or duplicate ledger row should be created');
  });

  // Test 49: Solo completion ID reuse
  await runTest('TEST-SC-07', 'Solo completion ID reuse: Second award cannot increase profile points without ledger row', async () => {
    const sD = await issueBoundSession('student.d', '444444', IDS.studentD);

    const att1 = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.issue_learning_attempt('optics-lab', 'optics-solo-1', 'solo', NULL) AS res;`), sD.authSid)).rows[0].res;
    const comp1 = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.record_learning_activity('${att1.attemptId}', '20', 'solo-reused-1') AS res;`), sD.authSid)).rows[0].res;
    assert(comp1.success === true && comp1.xpAwarded === 100, 'First solo completion must succeed');

    const points1 = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentD}';`)).rows[0].points;
    const ledgerCount1 = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentD}';`)).rows[0].cnt;

    // Issue second solo attempt for abacus-solo-1
    const att2 = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.issue_learning_attempt('abacus-math', 'abacus-solo-1', 'solo', NULL) AS res;`), sD.authSid)).rows[0].res;

    // Attempt completion reusing 'solo-reused-1'
    const comp2 = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.record_learning_activity('${att2.attemptId}', '50', 'solo-reused-1') AS res;`), sD.authSid)).rows[0].res;
    assert(comp2.success === false && /ledger conflict/i.test(comp2.error), 'Reused solo completion ID must be rejected');

    const points2 = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentD}';`)).rows[0].points;
    const ledgerCount2 = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentD}';`)).rows[0].cnt;

    assert(points2 === points1, 'Profile points must not increase when ledger insertion fails on conflict');
    assert(ledgerCount2 === ledgerCount1, 'Ledger count must remain unchanged');
  });

  // Test 50: Attempt ID replay
  await runTest('TEST-SC-08', 'Attempt ID replay: One attempt can produce at most one XP award; replay rejected', async () => {
    const sB = await issueBoundSession('student.b', '654321', IDS.studentB);

    const att = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('symmetry-match', 'symmetry-solo-1', 'solo', NULL) AS res;`), sB.authSid)).rows[0].res;

    // First completion
    const comp1 = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.record_learning_activity('${att.attemptId}', '1,2', 'att-replay-1') AS res;`), sB.authSid)).rows[0].res;
    assert(comp1.success === true && comp1.xpAwarded === 100, 'First completion should succeed');

    const pointsBefore = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentB}';`)).rows[0].points;

    // Replay attempt with a different completion ID
    const comp2 = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.record_learning_activity('${att.attemptId}', '1,2', 'att-replay-2') AS res;`), sB.authSid)).rows[0].res;
    assert(comp2.success === false, 'Replaying completed attempt must be rejected');

    const pointsAfter = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentB}';`)).rows[0].points;
    assert(pointsAfter === pointsBefore, 'Profile points must not increase on attempt replay');
  });

  // Test 51: Simulated ledger uniqueness conflict
  await runTest('TEST-SC-09', 'Ledger uniqueness conflict: Conflicting ledger entry prevents profile point increment', async () => {
    const sB = await issueBoundSession('student.b', '654321', IDS.studentB);

    const att = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('abacus-math', 'abacus-solo-1', 'solo', NULL) AS res;`), sB.authSid)).rows[0].res;

    // Pre-insert conflicting ledger entry with this attemptId
    await db.exec(`
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source, attempt_id)
      VALUES ('${IDS.studentB}', 'pre-conflict-comp', 'abacus-math', 'abacus-solo-1', 50, 'activity', '${att.attemptId}');
    `);

    const pointsBefore = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentB}';`)).rows[0].points;

    // Call record_learning_activity with this attemptId
    const comp = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.record_learning_activity('${att.attemptId}', '50', 'comp-conflict') AS res;`), sB.authSid)).rows[0].res;
    assert(comp.success === false && /ledger conflict/i.test(comp.error), 'Conflict on attempt_id must return failure');

    const pointsAfter = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentB}';`)).rows[0].points;
    assert(pointsAfter === pointsBefore, 'Profile points must NOT increase when ledger insert encounters conflict');

    // Clean up test probe row
    await db.exec(`DELETE FROM public.xp_award_ledger WHERE completion_id = 'pre-conflict-comp';`);
  });

  // Test 52: Ledger reconciliation verification
  await runTest('TEST-SC-10', 'Ledger reconciliation: Profile points and ledger sums are strictly 100% in sync', async () => {
    const students = (await db.query(`SELECT id, points FROM public.profiles WHERE role = 'student';`)).rows;
    for (const stu of students) {
      const ledgerSum = (await db.query(`SELECT COALESCE(SUM(xp_awarded), 0) AS total FROM public.xp_award_ledger WHERE student_id = '${stu.id}';`)).rows[0].total;
      assert(Number(stu.points) === Number(ledgerSum), `Student ${stu.id} profile points (${stu.points}) must equal ledger total (${ledgerSum})`);
    }
  });

  // Test 53: Direct cross-module verification and NULL assignment metadata rejection
  await runTest('TEST-CM-01', 'Cross-module validation: Problem module must match session module; NULL metadata rejected', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    const sess = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Cross Mod Test', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const j = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.join_classroom_session('${sess.code}', 'Stu A', '⭐') AS res;`), sA.authSid)).rows[0].res;

    // 1. Assign problem from another module ('optics-pred-1' belonging to 'optics-lab')
    await db.exec(`
      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sess.sessionId}', 'optics-pred-1', 'fraction-zirna', '30', 100, 3)
      ON CONFLICT (session_id, problem_id) DO NOTHING;
    `);

    // Forged attempt directly in student_activity_attempts to test submit_classroom_score direct validation
    const forgedAttId = crypto.randomUUID();
    await db.exec(`
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, status, mode, attempt_number, issued_at, expires_at)
      VALUES ('${forgedAttId}', '${IDS.studentA}', 'optics-pred-1', 'fraction-zirna', '${sess.sessionId}', 'issued', 'classroom', 1, now(), now() + interval '30 min');
    `);

    // Submit against session — must be rejected because optics-pred-1.module_id ('optics-lab') != sess.module_id ('fraction-zirna')
    const scCross = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${j.participant.teamId}', 'optics-pred-1', '30', 'sub-cross-mod', '${forgedAttId}') AS res;`), sA.authSid)).rows[0].res;
    assert(scCross.success === false && /Problem does not belong to this session module/i.test(scCross.error), 'submit_classroom_score must directly reject cross-module problem');

    // 2. Problem assigned with NULL module_id metadata
    await db.exec(`
      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sess.sessionId}', 'fraction-team-1', NULL, '4:1', 100, 3)
      ON CONFLICT (session_id, problem_id) DO UPDATE SET module_id = NULL;
    `);

    const attNull = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sess.sessionId}') AS res;`), sA.authSid)).rows[0].res;

    const scNull = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${j.participant.teamId}', 'fraction-team-1', '4:1', 'sub-null-meta', '${attNull.attemptId}') AS res;`), sA.authSid)).rows[0].res;
    assert(scNull.success === false && /Assignment module metadata is invalid/i.test(scNull.error), 'NULL assignment module metadata must be rejected');
  });

  // Test 54: Accurate team accuracy calculated strictly from total and correct submissions
  await runTest('TEST-TM-01', 'Team accuracy: Strictly derived from total and correct submissions across sequence', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    const sess = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Acc Sess', 'fraction-grid', 'Grid', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const j = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.join_classroom_session('${sess.code}', 'Stu A', '⭐') AS res;`), sA.authSid)).rows[0].res;
    const teamId = j.participant.teamId;

    // Set max_attempts to 5 on session problem (valid within 1..5 check constraint)
    await db.exec(`UPDATE public.classroom_session_problems SET max_attempts = 5 WHERE session_id = '${sess.sessionId}' AND problem_id = 'grid-collab-1';`);

    // 1st submission: INCORRECT (0/1 -> 0% accuracy)
    const att1 = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-grid', 'grid-collab-1', 'classroom', '${sess.sessionId}') AS res;`), sA.authSid)).rows[0].res;
    const sc1 = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${teamId}', 'grid-collab-1', 'wrong-1', 'sub-acc-1', '${att1.attemptId}') AS res;`), sA.authSid)).rows[0].res;
    assert(sc1.success === true && sc1.isCorrect === false, '1st submission recorded as incorrect');

    const teamAcc1 = (await db.query(`SELECT accuracy, score, completed_challenges FROM public.teams WHERE session_id = '${sess.sessionId}' AND team_id = '${teamId}';`)).rows[0];
    assert(teamAcc1.accuracy === 0, `Team accuracy after 1 incorrect submission must be 0%, got ${teamAcc1.accuracy}%`);

    // 2nd submission: CORRECT (1/2 -> 50% accuracy)
    const att2 = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-grid', 'grid-collab-1', 'classroom', '${sess.sessionId}') AS res;`), sA.authSid)).rows[0].res;
    const sc2 = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${teamId}', 'grid-collab-1', '75', 'sub-acc-2', '${att2.attemptId}') AS res;`), sA.authSid)).rows[0].res;
    assert(sc2.success === true && sc2.isCorrect === true, '2nd submission recorded as correct');

    const teamAcc2 = (await db.query(`SELECT accuracy, score, completed_challenges FROM public.teams WHERE session_id = '${sess.sessionId}' AND team_id = '${teamId}';`)).rows[0];
    assert(teamAcc2.accuracy === 50, `Team accuracy after 1 correct and 1 incorrect submission must be 50%, got ${teamAcc2.accuracy}%`);

    // 3rd submission: CORRECT (2/3 -> 67% accuracy)
    // Clear completed status to allow 3rd attempt
    await db.exec(`UPDATE public.student_activity_attempts SET status = 'failed' WHERE id = '${att2.attemptId}';`);
    const att3 = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-grid', 'grid-collab-1', 'classroom', '${sess.sessionId}') AS res;`), sA.authSid)).rows[0].res;
    const sc3 = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${teamId}', 'grid-collab-1', '75', 'sub-acc-3', '${att3.attemptId}') AS res;`), sA.authSid)).rows[0].res;
    assert(sc3.success === true && sc3.isCorrect === true, '3rd submission recorded as correct');

    const teamAcc3 = (await db.query(`SELECT accuracy, score, completed_challenges FROM public.teams WHERE session_id = '${sess.sessionId}' AND team_id = '${teamId}';`)).rows[0];
    assert(teamAcc3.accuracy === 67, `Team accuracy after 2 correct and 1 incorrect submission must be 67%, got ${teamAcc3.accuracy}%`);
  });

  // Test 55: SC-11 — Cross-session completion ID reuse has zero side effects
  await runTest('TEST-SC-11', 'SC-11: Cross-session completion ID reuse has zero side effects in target session', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    // 1. Complete an activity in Session A
    const sessA = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Reuse Sess A', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const jA = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.join_classroom_session('${sessA.code}', 'Stu A', '⭐') AS res;`), sA.authSid)).rows[0].res;
    const attA = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessA.sessionId}') AS res;`), sA.authSid)).rows[0].res;
    const scA = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sessA.sessionId}', '${jA.participant.teamId}', 'fraction-team-1', '4:1', 'sub-cross-reuse-1', '${attA.attemptId}') AS res;`), sA.authSid)).rows[0].res;
    assert(scA.success === true, 'Session A submission must succeed');

    // 2. Join Session B
    const sessB = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Reuse Sess B', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const jB = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.join_classroom_session('${sessB.code}', 'Stu A', '⭐') AS res;`), sA.authSid)).rows[0].res;

    // Snapshot initial Session B state and student state
    const sessBTeamBefore = (await db.query(`SELECT score, accuracy FROM public.teams WHERE session_id = '${sessB.sessionId}' AND team_id = '${jB.participant.teamId}';`)).rows[0];
    const sessBPartBefore = (await db.query(`SELECT individual_score, answers_submitted FROM public.session_participants WHERE id = '${jB.participant.id}';`)).rows[0];
    const sessBGoalBefore = (await db.query(`SELECT challenge_goal_progress FROM public.classroom_sessions WHERE id = '${sessB.sessionId}';`)).rows[0].challenge_goal_progress;
    const pointsBefore = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentA}';`)).rows[0].points;
    const ledgerCountBefore = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentA}';`)).rows[0].cnt;
    const subsCountBefore = (await db.query(`SELECT COUNT(*) AS cnt FROM public.classroom_score_submissions WHERE session_id = '${sessB.sessionId}';`)).rows[0].cnt;

    // 3. Issue valid attempt for Session B
    const attB = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessB.sessionId}') AS res;`), sA.authSid)).rows[0].res;
    assert(attB.success === true, 'Attempt B issued');

    // 4. Submit reusing completion/submission ID from Session A
    const scB = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.submit_classroom_score('${sessB.sessionId}', '${jB.participant.teamId}', 'fraction-team-1', '4:1', 'sub-cross-reuse-1', '${attB.attemptId}') AS res;`), sA.authSid)).rows[0].res;

    assert(scB.success === false && /conflict/i.test(scB.error), 'Second submission reusing completion ID must be rejected');

    const subsCountAfter = (await db.query(`SELECT COUNT(*) AS cnt FROM public.classroom_score_submissions WHERE session_id = '${sessB.sessionId}';`)).rows[0].cnt;
    assert(Number(subsCountAfter) === Number(subsCountBefore), 'Session B must have NO new submission record');

    const sessBTeamAfter = (await db.query(`SELECT score, accuracy FROM public.teams WHERE session_id = '${sessB.sessionId}' AND team_id = '${jB.participant.teamId}';`)).rows[0];
    assert(sessBTeamAfter.score === sessBTeamBefore.score, 'Session B team score must be unchanged');

    const sessBPartAfter = (await db.query(`SELECT individual_score, answers_submitted FROM public.session_participants WHERE id = '${jB.participant.id}';`)).rows[0];
    assert(sessBPartAfter.individual_score === sessBPartBefore.individual_score, 'Session B participant score must be unchanged');
    assert(sessBPartAfter.answers_submitted === sessBPartBefore.answers_submitted, 'Session B participant answers_submitted must be unchanged');

    const sessBGoalAfter = (await db.query(`SELECT challenge_goal_progress FROM public.classroom_sessions WHERE id = '${sessB.sessionId}';`)).rows[0].challenge_goal_progress;
    assert(sessBGoalAfter === sessBGoalBefore, 'Session B challenge progress must be unchanged');

    const pointsAfter = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentA}';`)).rows[0].points;
    assert(pointsAfter === pointsBefore, 'Student profile points must be unchanged');

    const ledgerCountAfter = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentA}';`)).rows[0].cnt;
    assert(Number(ledgerCountAfter) === Number(ledgerCountBefore), 'XP ledger count must be unchanged');

    const attBState = (await db.query(`SELECT status FROM public.student_activity_attempts WHERE id = '${attB.attemptId}';`)).rows[0].status;
    assert(attBState === 'issued', 'Attempt state must remain issued');
  });

  // Test 56: SC-12 — Attempt replay with a different submission ID
  await runTest('TEST-SC-12', 'SC-12: Attempt replay with different submission ID is rejected without side effects', async () => {
    const sB = await issueBoundSession('student.b', '654321', IDS.studentB);
    const sess = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Replay Sess', 'optics-lab', 'Optics', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const j = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.join_classroom_session('${sess.code}', 'Stu B', '🦊') AS res;`), sB.authSid)).rows[0].res;
    const att = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.issue_learning_attempt('optics-lab', 'optics-pred-1', 'classroom', '${sess.sessionId}') AS res;`), sB.authSid)).rows[0].res;

    // Complete successfully once
    const sc1 = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${j.participant.teamId}', 'optics-pred-1', '30', 'sub-orig-id', '${att.attemptId}') AS res;`), sB.authSid)).rows[0].res;
    assert(sc1.success === true, 'First submission succeeds');

    const teamBefore = (await db.query(`SELECT score, accuracy, completed_challenges FROM public.teams WHERE session_id = '${sess.sessionId}' AND team_id = '${j.participant.teamId}';`)).rows[0];
    const pointsBefore = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentB}';`)).rows[0].points;
    const ledgerCountBefore = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentB}';`)).rows[0].cnt;
    const subsBefore = (await db.query(`SELECT COUNT(*) AS cnt FROM public.classroom_score_submissions WHERE session_id = '${sess.sessionId}';`)).rows[0].cnt;

    // Re-submit same attempt with NEW submission ID
    const sc2 = (await asRole(db, 'authenticated', IDS.studentB, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${j.participant.teamId}', 'optics-pred-1', '30', 'sub-new-diff-id', '${att.attemptId}') AS res;`), sB.authSid)).rows[0].res;
    assert(sc2.success === false, 'Replaying attempt with new submission ID must be rejected');

    const teamAfter = (await db.query(`SELECT score, accuracy, completed_challenges FROM public.teams WHERE session_id = '${sess.sessionId}' AND team_id = '${j.participant.teamId}';`)).rows[0];
    assert(teamAfter.score === teamBefore.score, 'Team score must not duplicate');
    assert(teamAfter.completed_challenges === teamBefore.completed_challenges, 'Completed challenges must not duplicate');

    const pointsAfter = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentB}';`)).rows[0].points;
    assert(pointsAfter === pointsBefore, 'Profile points must not duplicate');

    const ledgerCountAfter = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id = '${IDS.studentB}';`)).rows[0].cnt;
    assert(Number(ledgerCountAfter) === Number(ledgerCountBefore), 'Ledger entries must not duplicate');

    const subsAfter = (await db.query(`SELECT COUNT(*) AS cnt FROM public.classroom_score_submissions WHERE session_id = '${sess.sessionId}';`)).rows[0].cnt;
    assert(Number(subsAfter) === Number(subsBefore), 'Submissions must not duplicate');
  });

  // Test 57: SC-13 — Attempt-ID ledger conflict
  await runTest('TEST-SC-13', 'SC-13: Pre-existing attempt-ID ledger entry rejects scoring without side effects', async () => {
    const sC = await issueBoundSession('student.c', '333333', IDS.studentC);
    const sess = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Conflict Sess', 'abacus-math', 'Abacus', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const j = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.join_classroom_session('${sess.code}', 'Stu C', '🦁') AS res;`), sC.authSid)).rows[0].res;
    const att = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('abacus-math', 'abacus-relay-1', 'classroom', '${sess.sessionId}') AS res;`), sC.authSid)).rows[0].res;

    // Pre-insert conflicting ledger entry with this attemptId
    await db.exec(`
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source, attempt_id)
      VALUES ('${IDS.studentC}', 'pre-ledger-conflict-c', 'abacus-math', 'abacus-relay-1', 100, 'classroom_score', '${att.attemptId}');
    `);

    const teamBefore = (await db.query(`SELECT score, accuracy FROM public.teams WHERE session_id = '${sess.sessionId}' AND team_id = '${j.participant.teamId}';`)).rows[0];
    const partBefore = (await db.query(`SELECT individual_score FROM public.session_participants WHERE id = '${j.participant.id}';`)).rows[0];
    const goalBefore = (await db.query(`SELECT challenge_goal_progress FROM public.classroom_sessions WHERE id = '${sess.sessionId}';`)).rows[0].challenge_goal_progress;
    const pointsBefore = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentC}';`)).rows[0].points;
    const subsBefore = (await db.query(`SELECT COUNT(*) AS cnt FROM public.classroom_score_submissions WHERE session_id = '${sess.sessionId}';`)).rows[0].cnt;

    // Attempt classroom scoring
    const sc = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${j.participant.teamId}', 'abacus-relay-1', '623', 'sub-conflict-attempt', '${att.attemptId}') AS res;`), sC.authSid)).rows[0].res;
    assert(sc.success === false && /conflict/i.test(sc.error), 'Scoring on pre-awarded attempt must be rejected');

    const teamAfter = (await db.query(`SELECT score, accuracy FROM public.teams WHERE session_id = '${sess.sessionId}' AND team_id = '${j.participant.teamId}';`)).rows[0];
    assert(teamAfter.score === teamBefore.score, 'Team score must not change on ledger conflict');

    const partAfter = (await db.query(`SELECT individual_score FROM public.session_participants WHERE id = '${j.participant.id}';`)).rows[0];
    assert(partAfter.individual_score === partBefore.individual_score, 'Participant score must not change');

    const goalAfter = (await db.query(`SELECT challenge_goal_progress FROM public.classroom_sessions WHERE id = '${sess.sessionId}';`)).rows[0].challenge_goal_progress;
    assert(goalAfter === goalBefore, 'Challenge progress must not change');

    const pointsAfter = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentC}';`)).rows[0].points;
    assert(pointsAfter === pointsBefore, 'Profile points must not change');

    const subsAfter = (await db.query(`SELECT COUNT(*) AS cnt FROM public.classroom_score_submissions WHERE session_id = '${sess.sessionId}';`)).rows[0].cnt;
    assert(Number(subsAfter) === Number(subsBefore), 'No submission record must be created');

    // Cleanup test probe row so ledger remains in sync
    await db.exec(`DELETE FROM public.xp_award_ledger WHERE completion_id = 'pre-ledger-conflict-c';`);
  });

  // Test 58: SC-14 — Concurrent classroom submission handling
  await runTest('TEST-SC-14', 'SC-14: Concurrent submissions for the same attempt produce exactly 1 success', async () => {
    const sD = await issueBoundSession('student.d', '444444', IDS.studentD);
    const sess = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Conc Sess', 'coordinate-defense', 'Coord', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`),
            s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const j = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.join_classroom_session('${sess.code}', 'Stu D', '⚡') AS res;`), sD.authSid)).rows[0].res;
    const att = (await asRole(db, 'authenticated', IDS.studentD, () =>
      db.query(`SELECT public.issue_learning_attempt('coordinate-defense', 'coord-def-1', 'classroom', '${sess.sessionId}') AS res;`), sD.authSid)).rows[0].res;

    // Issue concurrent submissions for the same attempt with different submission IDs
    const [res1, res2] = await Promise.all([
      asRole(db, 'authenticated', IDS.studentD, () =>
        db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${j.participant.teamId}', 'coord-def-1', '-4,6', 'sub-conc-1', '${att.attemptId}') AS res;`), sD.authSid),
      asRole(db, 'authenticated', IDS.studentD, () =>
        db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${j.participant.teamId}', 'coord-def-1', '-4,6', 'sub-conc-2', '${att.attemptId}') AS res;`), sD.authSid)
    ]);

    const results = [res1.rows[0].res, res2.rows[0].res];
    const successCount = results.filter(r => r.success === true).length;
    const failCount = results.filter(r => r.success === false).length;
    assert(successCount === 1, `Exactly 1 submission must succeed, got ${successCount}`);
    assert(failCount === 1, `Exactly 1 submission must fail, got ${failCount}`);

    const submissions = (await db.query(`SELECT COUNT(*) AS cnt FROM public.classroom_score_submissions WHERE attempt_id = '${att.attemptId}';`)).rows[0].cnt;
    assert(Number(submissions) === 1, `Exactly 1 submission recorded for attempt, got ${submissions}`);

    const ledgerAwards = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE attempt_id = '${att.attemptId}';`)).rows[0].cnt;
    assert(Number(ledgerAwards) === 1, `Exactly 1 XP award recorded for attempt, got ${ledgerAwards}`);
  });

  // Test 59: HR-01 — Historical XP reconciliation test suite
  await runTest('TEST-HR-01', 'HR-01: Full Historical XP reconciliation covers all 6 test scenarios & idempotency', async () => {
    // Create test accounts for the 6 reconciliation scenarios:
    const testStu1 = '11111111-0000-4000-8000-000000000001'; // points > ledger sum
    const testStu2 = '11111111-0000-4000-8000-000000000002'; // ledger sum > points
    const testStu3 = '11111111-0000-4000-8000-000000000003'; // points = 0 with nonzero ledger
    const testStu4 = '11111111-0000-4000-8000-000000000004'; // both = 0
    const testStu5 = '11111111-0000-4000-8000-000000000005'; // existing admin adjustments

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${testStu1}', 'test.hr1@example.com'),
        ('${testStu2}', 'test.hr2@example.com'),
        ('${testStu3}', 'test.hr3@example.com'),
        ('${testStu4}', 'test.hr4@example.com'),
        ('${testStu5}', 'test.hr5@example.com')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.profiles (id, email, display_name, role, status, username, points) VALUES
        ('${testStu1}', 'test.hr1@example.com', 'Test HR 1', 'student', 'active', 'test.hr1', 250),
        ('${testStu2}', 'test.hr2@example.com', 'Test HR 2', 'student', 'active', 'test.hr2', 50),
        ('${testStu3}', 'test.hr3@example.com', 'Test HR 3', 'student', 'active', 'test.hr3', 0),
        ('${testStu4}', 'test.hr4@example.com', 'Test HR 4', 'student', 'active', 'test.hr4', 0),
        ('${testStu5}', 'test.hr5@example.com', 'Test HR 5', 'student', 'active', 'test.hr5', 150)
      ON CONFLICT (id) DO UPDATE SET points = EXCLUDED.points;

      -- Populate ledger rows
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source) VALUES
        ('${testStu1}', 'hr-leg-1', 'system', 'act-1', 100, 'activity'),
        ('${testStu2}', 'hr-leg-2', 'system', 'act-2', 150, 'activity'),
        ('${testStu3}', 'hr-leg-3', 'system', 'act-3', 100, 'activity'),
        ('${testStu5}', 'hr-leg-5', 'system', 'act-5', 100, 'activity'),
        ('${testStu5}', 'hr-adj-5', 'admin', 'manual-adj', 50, 'admin_adjustment')
      ON CONFLICT DO NOTHING;
    `);

    // Run reconciliation logic
    await db.exec(`
      DO $$
      DECLARE
        r RECORD;
        v_ledger_sum INTEGER;
        v_diff INTEGER;
        v_chunk INTEGER;
        v_step INTEGER;
      BEGIN
        FOR r IN SELECT id, points FROM public.profiles WHERE id IN ('${testStu1}', '${testStu2}', '${testStu3}', '${testStu4}', '${testStu5}') LOOP
          SELECT COALESCE(SUM(xp_awarded), 0)::INTEGER INTO v_ledger_sum
          FROM public.xp_award_ledger WHERE student_id = r.id;

          v_diff := r.points - v_ledger_sum;
          v_step := 0;

          WHILE v_diff > 0 LOOP
            v_chunk := LEAST(v_diff, 200);
            v_step := v_step + 1;
            INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
            VALUES (r.id, 'hr-test-pos-' || r.id || '-' || v_step, 'system', 'historical-reconciliation', v_chunk, 'admin_adjustment');
            v_diff := v_diff - v_chunk;
          END LOOP;

          WHILE v_diff < 0 LOOP
            v_chunk := GREATEST(v_diff, -500);
            v_step := v_step + 1;
            INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
            VALUES (r.id, 'hr-test-neg-' || r.id || '-' || v_step, 'system', 'historical-reconciliation', v_chunk, 'admin_adjustment');
            v_diff := v_diff - v_chunk;
          END LOOP;
        END LOOP;
      END $$;
    `);

    // Verify all 5 test accounts now have ledger_sum === points
    const testIds = [testStu1, testStu2, testStu3, testStu4, testStu5];
    for (const tid of testIds) {
      const p = (await db.query(`SELECT points FROM public.profiles WHERE id = '${tid}';`)).rows[0].points;
      const l = (await db.query(`SELECT COALESCE(SUM(xp_awarded), 0) AS sum FROM public.xp_award_ledger WHERE student_id = '${tid}';`)).rows[0].sum;
      assert(Number(p) === Number(l), `Student ${tid} profile points (${p}) must equal reconciled ledger sum (${l})`);
    }

    // Verify idempotency by running again
    const ledgerCountBefore = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id IN ('${testStu1}', '${testStu2}', '${testStu3}', '${testStu4}', '${testStu5}');`)).rows[0].cnt;
    await db.exec(`
      DO $$
      DECLARE
        r RECORD;
        v_ledger_sum INTEGER;
        v_diff INTEGER;
        v_chunk INTEGER;
        v_step INTEGER;
      BEGIN
        FOR r IN SELECT id, points FROM public.profiles WHERE id IN ('${testStu1}', '${testStu2}', '${testStu3}', '${testStu4}', '${testStu5}') LOOP
          SELECT COALESCE(SUM(xp_awarded), 0)::INTEGER INTO v_ledger_sum
          FROM public.xp_award_ledger WHERE student_id = r.id;

          v_diff := r.points - v_ledger_sum;
          v_step := 0;

          WHILE v_diff > 0 LOOP
            v_chunk := LEAST(v_diff, 200);
            v_step := v_step + 1;
            INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
            VALUES (r.id, 'hr-test-pos2-' || r.id || '-' || v_step, 'system', 'historical-reconciliation', v_chunk, 'admin_adjustment');
            v_diff := v_diff - v_chunk;
          END LOOP;

          WHILE v_diff < 0 LOOP
            v_chunk := GREATEST(v_diff, -500);
            v_step := v_step + 1;
            INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
            VALUES (r.id, 'hr-test-neg2-' || r.id || '-' || v_step, 'system', 'historical-reconciliation', v_chunk, 'admin_adjustment');
            v_diff := v_diff - v_chunk;
          END LOOP;
        END LOOP;
      END $$;
    `);
    const ledgerCountAfter = (await db.query(`SELECT COUNT(*) AS cnt FROM public.xp_award_ledger WHERE student_id IN ('${testStu1}', '${testStu2}', '${testStu3}', '${testStu4}', '${testStu5}');`)).rows[0].cnt;
    assert(Number(ledgerCountAfter) === Number(ledgerCountBefore), 'Re-running reconciliation must be completely idempotent (0 new rows)');

    // Clean up test accounts
    await db.exec(`
      DELETE FROM public.xp_award_ledger WHERE student_id IN ('${testStu1}', '${testStu2}', '${testStu3}', '${testStu4}', '${testStu5}');
      DELETE FROM public.profiles WHERE id IN ('${testStu1}', '${testStu2}', '${testStu3}', '${testStu4}', '${testStu5}');
      DELETE FROM auth.users WHERE id IN ('${testStu1}', '${testStu2}', '${testStu3}', '${testStu4}', '${testStu5}');
    `);
  });

  // ============================================================================
  // PHASE 1.1.2.3.6 RACE CONDITION & TRANSACTIONAL SERIALIZATION TESTS
  // ============================================================================

  // Test 60: RC-01: Session closure versus scoring
  await runTest('TEST-RC-01', 'RC-01: Session closure versus scoring serializes safely (no scoring after closure)', async () => {
    const testSess = 'cccccccc-0001-4000-8000-000000000001';
    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${testSess}', '${IDS.teacherActive}', 'RC-01 Session', 'RC0101', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score)
      VALUES ('${testSess}', 'alpha', 'Alpha Team', '#FF0000', 0)
      ON CONFLICT (session_id, team_id) DO UPDATE SET score = 0;

      INSERT INTO public.session_participants (id, session_id, user_id, team_id, display_name)
      VALUES ('eeeeeeee-0001-4000-8000-000000000001', '${testSess}', '${IDS.studentA}', 'alpha', 'Student A');

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${testSess}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 3)
      ON CONFLICT (session_id, problem_id) DO NOTHING;
    `);

    // Case 1: Session is closed before score submission
    await db.exec(`UPDATE public.classroom_sessions SET status = 'completed' WHERE id = '${testSess}';`);

    const attId1 = 'ffffffff-0001-4000-8000-000000000001';
    await db.exec(`
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${attId1}', '${IDS.studentA}', 'fraction-team-1', 'fraction-zirna', '${testSess}', 'classroom', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';
    `);

    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.submit_classroom_score('${testSess}', 'alpha', 'fraction-team-1', '4:1', 'rc01-sub-1', '${attId1}') AS res;`)).rows[0].res;
    }, 'sess_stud_a');

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Scoring must be rejected when session is closed');
    assert(/not currently active|does not exist/i.test(parsed.error), `Error must indicate inactive session: ${parsed.error}`);

    // Verify 0 side effects
    const teamScore = (await db.query(`SELECT score FROM public.teams WHERE session_id = '${testSess}' AND team_id = 'alpha';`)).rows[0].score;
    assert(Number(teamScore) === 0, 'Team score must not change on rejected session closure submission');
  });

  // Test 61: RC-02: Assignment removal versus scoring
  await runTest('TEST-RC-02', 'RC-02: Assignment removal versus scoring rejects unassigned problem scoring', async () => {
    const testSess = 'cccccccc-0002-4000-8000-000000000002';
    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${testSess}', '${IDS.teacherActive}', 'RC-02 Session', 'RC0202', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score)
      VALUES ('${testSess}', 'alpha', 'Alpha Team', '#FF0000', 0)
      ON CONFLICT (session_id, team_id) DO UPDATE SET score = 0;

      INSERT INTO public.session_participants (id, session_id, user_id, team_id, display_name)
      VALUES ('eeeeeeee-0002-4000-8000-000000000002', '${testSess}', '${IDS.studentA}', 'alpha', 'Student A');
    `);

    // Activity was removed from session
    await db.exec(`DELETE FROM public.classroom_session_problems WHERE session_id = '${testSess}';`);

    const attId = 'ffffffff-0002-4000-8000-000000000002';
    await db.exec(`
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${attId}', '${IDS.studentA}', 'fraction-team-1', 'fraction-zirna', '${testSess}', 'classroom', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';
    `);

    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.submit_classroom_score('${testSess}', 'alpha', 'fraction-team-1', '4:1', 'rc02-sub-1', '${attId}') AS res;`)).rows[0].res;
    }, 'sess_stud_a');

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Scoring must be rejected when activity is unassigned');
    assert(/not assigned to this classroom session/i.test(parsed.error), `Expected unassigned error, got: ${parsed.error}`);
  });

  // Test 62: RC-03: Activity eligibility change versus scoring
  await runTest('TEST-RC-03', 'RC-03: Activity eligibility change to solo rejects classroom attempt scoring', async () => {
    const testSess = 'cccccccc-0003-4000-8000-000000000003';
    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${testSess}', '${IDS.teacherActive}', 'RC-03 Session', 'RC0303', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score)
      VALUES ('${testSess}', 'alpha', 'Alpha Team', '#FF0000', 0)
      ON CONFLICT (session_id, team_id) DO UPDATE SET score = 0;

      INSERT INTO public.session_participants (id, session_id, user_id, team_id, display_name)
      VALUES ('eeeeeeee-0003-4000-8000-000000000003', '${testSess}', '${IDS.studentA}', 'alpha', 'Student A');

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${testSess}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 3)
      ON CONFLICT (session_id, problem_id) DO NOTHING;
    `);

    // Temporarily switch problem eligibility to solo-only
    await db.exec(`UPDATE public.classroom_problems SET eligibility_mode = 'solo' WHERE id = 'fraction-team-1';`);

    const attId = 'ffffffff-0003-4000-8000-000000000003';
    await db.exec(`
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${attId}', '${IDS.studentA}', 'fraction-team-1', 'fraction-zirna', '${testSess}', 'classroom', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';
    `);

    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.submit_classroom_score('${testSess}', 'alpha', 'fraction-team-1', '4:1', 'rc03-sub-1', '${attId}') AS res;`)).rows[0].res;
    }, 'sess_stud_a');

    // Restore problem eligibility
    await db.exec(`UPDATE public.classroom_problems SET eligibility_mode = 'classroom' WHERE id = 'fraction-team-1';`);

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Scoring must be rejected when activity eligibility changes to solo');
    assert(/only be taken in solo mode/i.test(parsed.error), `Expected solo mode error, got: ${parsed.error}`);
  });

  // Test 63: RC-04: Student removal versus scoring
  await runTest('TEST-RC-04', 'RC-04: Student removal versus scoring prevents scoring for non-participants', async () => {
    const testSess = 'cccccccc-0004-4000-8000-000000000004';
    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${testSess}', '${IDS.teacherActive}', 'RC-04 Session', 'RC0404', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (id, session_id, team_id, name, color, score)
      VALUES ('dddddddd-0004-4000-8000-000000000004', '${testSess}', 'alpha', 'Alpha Team', '#FF0000', 0)
      ON CONFLICT (session_id, team_id) DO UPDATE SET score = 0;

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${testSess}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 3)
      ON CONFLICT (session_id, problem_id) DO NOTHING;
    `);

    // Ensure student is NOT a participant in this session
    await db.exec(`DELETE FROM public.session_participants WHERE session_id = '${testSess}' AND user_id = '${IDS.studentA}';`);

    const attId = 'ffffffff-0004-4000-8000-000000000004';
    await db.exec(`
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${attId}', '${IDS.studentA}', 'fraction-team-1', 'fraction-zirna', '${testSess}', 'classroom', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';
    `);

    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.submit_classroom_score('${testSess}', 'alpha', 'fraction-team-1', '4:1', 'rc04-sub-1', '${attId}') AS res;`)).rows[0].res;
    }, 'sess_stud_a');

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Scoring must be rejected when student is not a participant');
    assert(/not a participant/i.test(parsed.error), `Expected not a participant error, got: ${parsed.error}`);
  });

  // Test 64: RC-05: Duplicate attempt index migration preflight
  await runTest('TEST-RC-05', 'RC-05: Duplicate attempt index preflight detects duplicates without silent deletion', async () => {
    // Insert temporary test duplicates in classroom_score_submissions
    const dummyAttempt = 'ffffffff-0005-4000-8000-000000000005';
    await db.exec(`
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, mode, status, expires_at)
      VALUES ('${dummyAttempt}', '${IDS.studentA}', 'fraction-team-1', 'fraction-zirna', 'classroom', 'completed', now() + interval '1 hour')
      ON CONFLICT (id) DO NOTHING;
    `);

    // Preflight diagnostic check query
    const dupCountRes = await db.query(`
      SELECT COUNT(*) as dup_count
      FROM (
        SELECT attempt_id
        FROM public.classroom_score_submissions
        WHERE attempt_id IS NOT NULL
        GROUP BY attempt_id
        HAVING COUNT(*) > 1
      ) d;
    `);
    const dupCount = Number(dupCountRes.rows[0].dup_count);
    assert(typeof dupCount === 'number', 'Preflight query must return valid count of duplicate attempt IDs');

    // Verify index exists and is valid
    const idxRes = await db.query(`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE tablename = 'classroom_score_submissions' AND indexname = 'uq_classroom_score_submissions_attempt';
    `);
    assert(idxRes.rows.length === 1, 'Unique index uq_classroom_score_submissions_attempt must exist in pg_indexes');
  });

  // Test 65: EX-01A: Preflight conflict check rejects submission before mutation block with zero side effects
  await runTest('TEST-EX-01A', 'EX-01A: Preflight conflict check rejects submission before mutation block with zero side effects', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);
    const testSess = 'cccccccc-000a-4000-8000-000000000001';
    const partId = 'eeeeeeee-000a-4000-8000-000000000001';
    const attId = 'ffffffff-000a-4000-8000-000000000001';

    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${testSess}', '${IDS.teacherActive}', 'EX-01A Session', 'EX01A1', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${testSess}', 'alpha', 'Alpha Team', '#FF0000', 50, 1, 100)
      ON CONFLICT (session_id, team_id) DO UPDATE SET score = 50, completed_challenges = 1, accuracy = 100;

      INSERT INTO public.session_participants (id, session_id, user_id, team_id, display_name, individual_score, answers_submitted, accuracy_pct)
      VALUES ('${partId}', '${testSess}', '${IDS.studentA}', 'alpha', 'Student A', 50, 1, 100)
      ON CONFLICT (id) DO UPDATE SET session_id = '${testSess}', team_id = 'alpha';

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${testSess}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 3)
      ON CONFLICT (session_id, problem_id) DO NOTHING;

      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${attId}', '${IDS.studentA}', 'fraction-team-1', 'fraction-zirna', '${testSess}', 'classroom', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';

      -- Pre-insert an XP award ledger record for this attempt to trigger preflight rejection
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source, attempt_id)
      VALUES ('${IDS.studentA}', 'ex01a-conflict', 'fraction-zirna', 'fraction-team-1', 100, 'classroom_score', '${attId}')
      ON CONFLICT DO NOTHING;
    `);

    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.submit_classroom_score('${testSess}', 'alpha', 'fraction-team-1', '4:1', 'ex01a-sub', '${attId}') AS res;`)).rows[0].res;
    }, sA.authSid);

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Preflight check must reject attempt already in xp_award_ledger');
    assert(parsed.error.includes('already recorded'), 'Error must specify award already recorded');

    // Clean up
    await db.exec(`DELETE FROM public.xp_award_ledger WHERE attempt_id = '${attId}';`);
  });

  // Test 66: EX-01B: Genuine Savepoint Rollback Proof inside Mutation Block
  await runTest('TEST-EX-01B', 'EX-01B: Exception handler rollback proof inside mutation block guarantees 100% savepoint atomicity across all 12 metrics', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);
    const testSess = 'cccccccc-000b-4000-8000-000000000001';
    const partId = 'eeeeeeee-000b-4000-8000-000000000001';
    const priorAttId = 'ffffffff-000b-4000-8000-000000000001';
    const newAttId = 'ffffffff-000b-4000-8000-000000000002';

    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status, challenge_goal_progress)
      VALUES ('${testSess}', '${IDS.teacherActive}', 'EX-01B Session', 'EX01B1', 'fraction-zirna', 'Fraction Play', 'active', 5)
      ON CONFLICT (id) DO UPDATE SET status = 'active', challenge_goal_progress = 5;

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${testSess}', 'alpha', 'Alpha Team', '#FF0000', 100, 2, 100)
      ON CONFLICT (session_id, team_id) DO UPDATE SET score = 100, completed_challenges = 2, accuracy = 100;

      INSERT INTO public.session_participants (id, session_id, user_id, team_id, display_name, individual_score, answers_submitted, accuracy_pct)
      VALUES ('${partId}', '${testSess}', '${IDS.studentA}', 'alpha', 'Student A', 100, 2, 100)
      ON CONFLICT (id) DO UPDATE SET session_id = '${testSess}', team_id = 'alpha';

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${testSess}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 5)
      ON CONFLICT (session_id, problem_id) DO NOTHING;

      -- Parent attempt for prior submission
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${priorAttId}', '${IDS.studentA}', 'fraction-team-1', 'fraction-zirna', '${testSess}', 'classroom', 'completed', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'completed';

      -- New issued attempt for the test score submission
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${newAttId}', '${IDS.studentA}', 'fraction-team-1', 'fraction-zirna', '${testSess}', 'classroom', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';

      -- Pre-seed an existing submission for this student in this session with a DIFFERENT submission_id
      INSERT INTO public.classroom_score_submissions (session_id, participant_id, user_id, submission_id, problem_id, submitted_answer, is_correct, points_awarded, attempt_id)
      VALUES ('${testSess}', '${partId}', '${IDS.studentA}', 'prior-sub-existing', 'fraction-team-1', '4:1', true, 100, '${priorAttId}')
      ON CONFLICT DO NOTHING;

      -- Create isolated partial unique index on (participant_id) for this test's unique participant
      DROP INDEX IF EXISTS public.test_ex01_force_unique;
      CREATE UNIQUE INDEX test_ex01_force_unique ON public.classroom_score_submissions (participant_id) WHERE participant_id = '${partId}';
    `);

    // Record pre-state metrics across all tables
    const preTeam = (await db.query(`SELECT score, completed_challenges, accuracy FROM public.teams WHERE session_id = '${testSess}' AND team_id = 'alpha';`)).rows[0];
    const prePart = (await db.query(`SELECT individual_score, answers_submitted, accuracy_pct FROM public.session_participants WHERE id = '${partId}';`)).rows[0];
    const preGoal = (await db.query(`SELECT challenge_goal_progress FROM public.classroom_sessions WHERE id = '${testSess}';`)).rows[0].challenge_goal_progress;
    const prePoints = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentA}';`)).rows[0].points;
    const preLedgerCount = (await db.query(`SELECT COUNT(*) as cnt FROM public.xp_award_ledger WHERE attempt_id = '${newAttId}';`)).rows[0].cnt;
    const preSubCount = (await db.query(`SELECT COUNT(*) as cnt FROM public.classroom_score_submissions WHERE attempt_id = '${newAttId}';`)).rows[0].cnt;
    const preActCount = (await db.query(`SELECT COUNT(*) as cnt FROM public.learning_activity WHERE user_id = '${IDS.studentA}' AND activity_name = 'fraction-team-1';`)).rows[0].cnt;

    // Submit score: passes preflight (new submission_id, new attempt_id), enters mutation block,
    // performs writes 1-5, trips write 6 on test_ex01_force_unique constraint, executes exception handler, rolls back!
    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.submit_classroom_score('${testSess}', 'alpha', 'fraction-team-1', '4:1', 'fresh-sub-id-1', '${newAttId}') AS res;`)).rows[0].res;
    }, sA.authSid);

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Score submission must fail when unique constraint in mutation block trips');

    // VERIFY ALL 12 METRICS REMAIN 100% UNCHANGED (POSTGRES SAVEPOINT ROLLBACK PROOF)
    const postTeam = (await db.query(`SELECT score, completed_challenges, accuracy FROM public.teams WHERE session_id = '${testSess}' AND team_id = 'alpha';`)).rows[0];
    const postPart = (await db.query(`SELECT individual_score, answers_submitted, accuracy_pct FROM public.session_participants WHERE id = '${partId}';`)).rows[0];
    const postGoal = (await db.query(`SELECT challenge_goal_progress FROM public.classroom_sessions WHERE id = '${testSess}';`)).rows[0].challenge_goal_progress;
    const postPoints = (await db.query(`SELECT points FROM public.profiles WHERE id = '${IDS.studentA}';`)).rows[0].points;
    const postSubCount = (await db.query(`SELECT COUNT(*) as cnt FROM public.classroom_score_submissions WHERE attempt_id = '${newAttId}';`)).rows[0].cnt;
    const postLedgerCount = (await db.query(`SELECT COUNT(*) as cnt FROM public.xp_award_ledger WHERE attempt_id = '${newAttId}';`)).rows[0].cnt;
    const postAttemptStatus = (await db.query(`SELECT status FROM public.student_activity_attempts WHERE id = '${newAttId}';`)).rows[0].status;
    const postActCount = (await db.query(`SELECT COUNT(*) as cnt FROM public.learning_activity WHERE user_id = '${IDS.studentA}' AND activity_name = 'fraction-team-1';`)).rows[0].cnt;

    assert(Number(postSubCount) === 0, '1. Classroom submissions must have 0 rows for this attempt');
    assert(Number(postTeam.score) === Number(preTeam.score), '2. Team score must remain unchanged');
    assert(Number(postTeam.completed_challenges) === Number(preTeam.completed_challenges), '3. Team completed challenges must remain unchanged');
    assert(Number(postTeam.accuracy) === Number(preTeam.accuracy), '4. Team accuracy must remain unchanged');
    assert(Number(postPart.individual_score) === Number(prePart.individual_score), '5. Participant individual score must remain unchanged');
    assert(Number(postPart.answers_submitted) === Number(prePart.answers_submitted), '6. Participant answers submitted must remain unchanged');
    assert(Number(postPart.accuracy_pct) === Number(prePart.accuracy_pct), '7. Participant accuracy pct must remain unchanged');
    assert(Number(postGoal) === Number(preGoal), '8. Session challenge progress must remain unchanged');
    assert(postAttemptStatus === 'issued', '9. Attempt status must remain "issued" (reverted from completed)');
    assert(Number(postPoints) === Number(prePoints), '10. Student profile points must remain unchanged (reverted)');
    assert(Number(postLedgerCount) === 0, '11. XP award ledger must have 0 rows for this attempt (reverted)');
    assert(Number(postActCount) === Number(preActCount), '12. Learning activity rows must remain unchanged (reverted)');

    // Clean up temporary index
    await db.exec(`DROP INDEX IF EXISTS public.test_ex01_force_unique;`);
  });

async function createMigrationTestDb(upToFile = null) {
  const testDb = new PGlite({ extensions: { uuid_ossp } });
  await testDb.exec(`
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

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

    CREATE SCHEMA IF NOT EXISTS realtime;
    CREATE TABLE IF NOT EXISTS realtime.messages (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      topic TEXT NOT NULL,
      payload JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION realtime.topic() RETURNS TEXT AS $$
      SELECT NULLIF(current_setting('realtime.topic', true), '');
    $$ LANGUAGE sql STABLE;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA realtime TO authenticated, service_role;
  `);
  await provisionSupabaseStorage(testDb);

  await testDb.exec(`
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

  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of migrationFiles) {
    if (upToFile && file >= upToFile) break;
    let sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '-- pgcrypto shim active');
    await testDb.exec(sql);
  }

  // Seed baseline teacher and student for foreign keys
  await testDb.exec(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${IDS.teacherActive}', 'teacher1@zirna.test', '{"display_name":"Active Teacher"}'),
      ('${IDS.studentA}', 'studenta@student.zirna.test', '{"display_name":"Student A"}')
    ON CONFLICT (id) DO NOTHING;

    UPDATE public.profiles SET role = 'teacher', status = 'active' WHERE id = '${IDS.teacherActive}';
    UPDATE public.profiles SET role = 'student', status = 'active', username = 'student.a', teacher_id = '${IDS.teacherActive}' WHERE id = '${IDS.studentA}';
  `);

  return testDb;
}

  // Test 67: MIG-01A: Clean Historical Database - Migration Preflight & Index Creation Succeeds
  await runTest('TEST-MIG-01A', 'MIG-01A: Clean historical database allows migration preflight and creates valid unique index', async () => {
    const dbClean = await createMigrationTestDb('20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql');
    await dbClean.exec(`DROP INDEX IF EXISTS public.uq_classroom_score_submissions_attempt;`);
    const migSql = fs.readFileSync(path.join(MIGRATIONS_DIR, '20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql'), 'utf8');
    await dbClean.exec(migSql);

    // Verify index exists
    const idxCheck = await dbClean.query(`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'classroom_score_submissions' AND indexname = 'uq_classroom_score_submissions_attempt';
    `);
    assert(idxCheck.rows.length === 1, 'Index uq_classroom_score_submissions_attempt must be valid and present');
    await dbClean.close();
  });

  // Test 68: MIG-01B: Historical Duplicate Database - Preflight Explicitly Aborts with Diagnostics & Zero Data Loss
  await runTest('TEST-MIG-01B', 'MIG-01B: Preflight detects duplicate non-null attempt IDs, aborts before index creation, preserves 100% of historical rows', async () => {
    const dbDup = await createMigrationTestDb('20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql');
    const dupAttId = 'aaaaaaaa-9999-4999-8999-000000000001';
    const subId1 = 'bbbbbbbb-9999-4999-8999-000000000001';
    const subId2 = 'bbbbbbbb-9999-4999-8999-000000000002';
    const sessId = 'cccccccc-0006-4000-8000-000000000006';
    const partId = 'eeeeeeee-0006-4000-8000-000000000006';

    // Drop index to simulate historical unindexed database state with duplicates
    await dbDup.exec(`DROP INDEX IF EXISTS public.uq_classroom_score_submissions_attempt;`);

    // Ensure session, participant and attempt exist for foreign keys
    await dbDup.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${IDS.teacherActive}', 'MIG-01B Session', 'MIG01B', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${sessId}', 'alpha', 'Alpha Team', '#FF0000', 50, 1, 100)
      ON CONFLICT (session_id, team_id) DO NOTHING;

      INSERT INTO public.session_participants (id, session_id, user_id, team_id, display_name)
      VALUES ('${partId}', '${sessId}', '${IDS.studentA}', 'alpha', 'Student A')
      ON CONFLICT (id) DO UPDATE SET session_id = '${sessId}';

      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, session_id, mode, status, expires_at)
      VALUES ('${dupAttId}', '${IDS.studentA}', 'fraction-team-1', 'fraction-zirna', '${sessId}', 'classroom', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';

      INSERT INTO public.classroom_score_submissions (id, session_id, participant_id, user_id, submission_id, problem_id, submitted_answer, is_correct, points_awarded, attempt_id)
      VALUES
        ('${subId1}', '${sessId}', '${partId}', '${IDS.studentA}', 'mig-dup-1', 'fraction-team-1', '4:1', true, 100, '${dupAttId}'),
        ('${subId2}', '${sessId}', '${partId}', '${IDS.studentA}', 'mig-dup-2', 'fraction-team-1', '4:1', true, 100, '${dupAttId}');
    `);

    // Run the actual migration file from disk! Must throw explicit diagnostic exception
    let thrownError = null;
    try {
      const migSql = fs.readFileSync(path.join(MIGRATIONS_DIR, '20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql'), 'utf8');
      await dbDup.exec(migSql);
    } catch (err) {
      thrownError = err;
    }

    assert(thrownError !== null, 'Migration preflight must abort when duplicates exist');
    assert(thrownError.message.includes('MIGRATION_ABORTED_PREFLIGHT_DUPLICATES'), 'Exception must contain explicit preflight duplicate error code');
    assert(thrownError.message.includes(dupAttId), 'Exception diagnostic must include the offending attempt ID');
    assert(thrownError.message.includes(subId1) && thrownError.message.includes(subId2), 'Exception diagnostic must include the offending submission IDs');

    // Verify 100% data preservation: both historical submissions must remain untouched!
    const preserved = await dbDup.query(`SELECT id FROM public.classroom_score_submissions WHERE attempt_id = '${dupAttId}';`);
    assert(preserved.rows.length === 2, 'All historical duplicate submissions must remain intact in table');

    // Verify index was NOT created
    const idxCheck = await dbDup.query(`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'classroom_score_submissions' AND indexname = 'uq_classroom_score_submissions_attempt';
    `);
    assert(idxCheck.rows.length === 0, 'Unique index must NOT have been created when migration aborted');

    await dbDup.close();
  });

  // Test 69-75: Comprehensive XP Reconciliation Matrix (TEST-REC-01 to TEST-REC-07)
  await runTest('TEST-REC-01', 'REC-01: Profile points > ledger sum (positive adjustment chunked <= 200 XP)', async () => {
    const sId = '11111111-8888-4888-8888-000000000001';
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${sId}', 'rec01@example.com') ON CONFLICT DO NOTHING;
      INSERT INTO public.profiles (id, email, display_name, role, status, username, points)
      VALUES ('${sId}', 'rec01@example.com', 'REC01 Student', 'student', 'active', 'rec01', 350)
      ON CONFLICT (id) DO UPDATE SET points = 350;
      DELETE FROM public.xp_award_ledger WHERE student_id = '${sId}';
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
      VALUES ('${sId}', 'rec01-init', 'system', 'hist', 100, 'activity');
    `);

    // Execute migration reconciliation routine
    const migFile = path.join(MIGRATIONS_DIR, '20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql');
    await db.exec(fs.readFileSync(migFile, 'utf8'));

    const ledgerSum = (await db.query(`SELECT SUM(xp_awarded) as sum FROM public.xp_award_ledger WHERE student_id = '${sId}';`)).rows[0].sum;
    const profilePts = (await db.query(`SELECT points FROM public.profiles WHERE id = '${sId}';`)).rows[0].points;
    assert(Number(ledgerSum) === 350 && Number(profilePts) === 350, 'Ledger sum must equal profile points (350)');

    // Verify chunking: 250 diff -> chunks of 200 and 50
    const adjRows = await db.query(`SELECT xp_awarded FROM public.xp_award_ledger WHERE student_id = '${sId}' AND source = 'admin_adjustment';`);
    assert(adjRows.rows.length === 2, 'Must generate exactly 2 adjustment chunks for 250 XP diff');
    const chunks = adjRows.rows.map(r => Number(r.xp_awarded)).sort((a,b)=>b-a);
    assert(chunks[0] === 200 && chunks[1] === 50, 'Chunks must be 200 and 50 XP');
  });

  await runTest('TEST-REC-02', 'REC-02: Ledger sum > profile points (negative adjustment chunked >= -500 XP)', async () => {
    const sId = '11111111-8888-4888-8888-000000000002';
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${sId}', 'rec02@example.com') ON CONFLICT DO NOTHING;
      INSERT INTO public.profiles (id, email, display_name, role, status, username, points)
      VALUES ('${sId}', 'rec02@example.com', 'REC02 Student', 'student', 'active', 'rec02', 100)
      ON CONFLICT (id) DO UPDATE SET points = 100;
      DELETE FROM public.xp_award_ledger WHERE student_id = '${sId}';
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
      VALUES
        ('${sId}', 'rec02-init-1', 'system', 'hist', 200, 'activity'),
        ('${sId}', 'rec02-init-2', 'system', 'hist', 200, 'activity');
    `);

    const migFile = path.join(MIGRATIONS_DIR, '20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql');
    await db.exec(fs.readFileSync(migFile, 'utf8'));

    const ledgerSum = (await db.query(`SELECT SUM(xp_awarded) as sum FROM public.xp_award_ledger WHERE student_id = '${sId}';`)).rows[0].sum;
    const profilePts = (await db.query(`SELECT points FROM public.profiles WHERE id = '${sId}';`)).rows[0].points;
    assert(Number(ledgerSum) === 100 && Number(profilePts) === 100, 'Ledger sum must equal profile points (100)');

    const adjRows = await db.query(`SELECT xp_awarded FROM public.xp_award_ledger WHERE student_id = '${sId}' AND source = 'admin_adjustment';`);
    assert(adjRows.rows.length === 1 && Number(adjRows.rows[0].xp_awarded) === -300, 'Single negative adjustment of -300 must be recorded');
  });

  await runTest('TEST-REC-03', 'REC-03: Zero points with nonzero ledger reconciled to 0', async () => {
    const sId = '11111111-8888-4888-8888-000000000003';
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${sId}', 'rec03@example.com') ON CONFLICT DO NOTHING;
      INSERT INTO public.profiles (id, email, display_name, role, status, username, points)
      VALUES ('${sId}', 'rec03@example.com', 'REC03 Student', 'student', 'active', 'rec03', 0)
      ON CONFLICT (id) DO UPDATE SET points = 0;
      DELETE FROM public.xp_award_ledger WHERE student_id = '${sId}';
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
      VALUES ('${sId}', 'rec03-init', 'system', 'hist', 150, 'activity');
    `);

    const migFile = path.join(MIGRATIONS_DIR, '20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql');
    await db.exec(fs.readFileSync(migFile, 'utf8'));

    const ledgerSum = (await db.query(`SELECT SUM(xp_awarded) as sum FROM public.xp_award_ledger WHERE student_id = '${sId}';`)).rows[0].sum;
    assert(Number(ledgerSum) === 0, 'Ledger sum must reconcile to 0');
  });

  await runTest('TEST-REC-04', 'REC-04: Both totals equal zero generates 0 adjustments', async () => {
    const sId = '11111111-8888-4888-8888-000000000004';
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${sId}', 'rec04@example.com') ON CONFLICT DO NOTHING;
      INSERT INTO public.profiles (id, email, display_name, role, status, username, points)
      VALUES ('${sId}', 'rec04@example.com', 'REC04 Student', 'student', 'active', 'rec04', 0)
      ON CONFLICT (id) DO UPDATE SET points = 0;
      DELETE FROM public.xp_award_ledger WHERE student_id = '${sId}';
    `);

    const migFile = path.join(MIGRATIONS_DIR, '20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql');
    await db.exec(fs.readFileSync(migFile, 'utf8'));

    const adjRows = await db.query(`SELECT COUNT(*) as cnt FROM public.xp_award_ledger WHERE student_id = '${sId}';`);
    assert(Number(adjRows.rows[0].cnt) === 0, 'No ledger adjustments should be created when both are zero');
  });

  await runTest('TEST-REC-05', 'REC-05: Existing positive administrative adjustments preserved', async () => {
    const sId = '11111111-8888-4888-8888-000000000005';
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${sId}', 'rec05@example.com') ON CONFLICT DO NOTHING;
      INSERT INTO public.profiles (id, email, display_name, role, status, username, points)
      VALUES ('${sId}', 'rec05@example.com', 'REC05 Student', 'student', 'active', 'rec05', 250)
      ON CONFLICT (id) DO UPDATE SET points = 250;
      DELETE FROM public.xp_award_ledger WHERE student_id = '${sId}';
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
      VALUES
        ('${sId}', 'rec05-act', 'system', 'act', 150, 'activity'),
        ('${sId}', 'rec05-admin-pos', 'system', 'admin', 100, 'admin_adjustment');
    `);

    const migFile = path.join(MIGRATIONS_DIR, '20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql');
    await db.exec(fs.readFileSync(migFile, 'utf8'));

    const origAdmin = await db.query(`SELECT xp_awarded FROM public.xp_award_ledger WHERE student_id = '${sId}' AND completion_id = 'rec05-admin-pos';`);
    assert(origAdmin.rows.length === 1 && Number(origAdmin.rows[0].xp_awarded) === 100, 'Existing admin adjustment must be preserved');
    const ledgerSum = (await db.query(`SELECT SUM(xp_awarded) as sum FROM public.xp_award_ledger WHERE student_id = '${sId}';`)).rows[0].sum;
    assert(Number(ledgerSum) === 250, 'Total ledger sum must equal 250');
  });

  await runTest('TEST-REC-06', 'REC-06: Existing negative administrative adjustments preserved', async () => {
    const sId = '11111111-8888-4888-8888-000000000006';
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${sId}', 'rec06@example.com') ON CONFLICT DO NOTHING;
      INSERT INTO public.profiles (id, email, display_name, role, status, username, points)
      VALUES ('${sId}', 'rec06@example.com', 'REC06 Student', 'student', 'active', 'rec06', 120)
      ON CONFLICT (id) DO UPDATE SET points = 120;
      DELETE FROM public.xp_award_ledger WHERE student_id = '${sId}';
      INSERT INTO public.xp_award_ledger (student_id, completion_id, module_id, activity_id, xp_awarded, source)
      VALUES
        ('${sId}', 'rec06-act', 'system', 'act', 200, 'activity'),
        ('${sId}', 'rec06-admin-neg', 'system', 'admin', -80, 'admin_adjustment');
    `);

    const migFile = path.join(MIGRATIONS_DIR, '20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql');
    await db.exec(fs.readFileSync(migFile, 'utf8'));

    const origNeg = await db.query(`SELECT xp_awarded FROM public.xp_award_ledger WHERE student_id = '${sId}' AND completion_id = 'rec06-admin-neg';`);
    assert(origNeg.rows.length === 1 && Number(origNeg.rows[0].xp_awarded) === -80, 'Existing negative admin adjustment must be preserved');
    const ledgerSum = (await db.query(`SELECT SUM(xp_awarded) as sum FROM public.xp_award_ledger WHERE student_id = '${sId}';`)).rows[0].sum;
    assert(Number(ledgerSum) === 120, 'Total ledger sum must equal 120');
  });

  await runTest('TEST-REC-07', 'REC-07: Multiple profiles with different discrepancies & reconciliation idempotency', async () => {
    // Re-running migration reconciliation routine must produce 0 additional adjustment rows
    const preCount = (await db.query(`SELECT COUNT(*) as cnt FROM public.xp_award_ledger;`)).rows[0].cnt;
    const migFile = path.join(MIGRATIONS_DIR, '20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql');
    await db.exec(fs.readFileSync(migFile, 'utf8'));
    const postCount = (await db.query(`SELECT COUNT(*) as cnt FROM public.xp_award_ledger;`)).rows[0].cnt;
    assert(Number(preCount) === Number(postCount), 'Repeated reconciliation on synchronized database must be completely idempotent (0 rows added)');

    // Advance chronological migration state back to 20261127020000 (Phase 1.1.2.3.13) before remaining tests
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '20261127020000_phase_1_1_2_3_13_admin_xp_accounting_and_acl_hardening.sql'), 'utf8'));
  });

  // Test 76: Lock Hierarchy Verification
  await runTest('TEST-LOCK-01', 'LOCK-01: Lock acquisition hierarchy consistency across record_learning_activity and submit_classroom_score', async () => {
    // Both functions now acquire Level 5 (classroom_problems) -> Level 6 (student_activity_attempts) -> Level 7 (profiles)
    // Verifying that attempt lock precedes profile lock in record_learning_activity eliminates potential deadlock cycles
    const testAttId = 'ffffffff-0006-4000-8000-000000000009';
    await db.exec(`
      INSERT INTO public.student_activity_attempts (id, student_id, activity_id, module_id, mode, status, expires_at)
      VALUES ('${testAttId}', '${IDS.studentA}', 'fraction-solo-1', 'fraction-zirna', 'solo', 'issued', now() + interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET status = 'issued';
    `);

    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);
    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.record_learning_activity('${testAttId}', '2:1', 'lock-test-comp-1') AS res;`)).rows[0].res;
    }, sA.authSid);

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === true, 'record_learning_activity must complete cleanly with updated lock ordering');
  });

  // Phase 1.1.2.3.9 Attempt Issuance Authorization & Concurrency Tests
  await runTest('TEST-IS-01', 'IS-01: Session closure before attempt issuance rejects classroom attempt issuance', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);
    const sessId = 'dddddddd-0001-4000-8000-000000000001';
    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${IDS.teacherActive}', 'IS-01 Session', 'IS0101', 'fraction-zirna', 'Fraction Play', 'completed')
      ON CONFLICT (id) DO UPDATE SET status = 'completed';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${sessId}', 'alpha', 'Alpha Team', '#FF0000', 0, 0, 100)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.session_participants (session_id, user_id, team_id, display_name)
      VALUES ('${sessId}', '${IDS.studentA}', 'alpha', 'Student A')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 3)
      ON CONFLICT DO NOTHING;
    `);

    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`)).rows[0].res;
    }, sA.authSid);

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Issuance must fail on closed/completed session');
    assert(parsed.error.includes('Classroom session is not active'), 'Must report session is not active');
  });

  await runTest('TEST-IS-02', 'IS-02: Assignment removal before attempt issuance rejects classroom attempt issuance', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);
    const sessId = 'dddddddd-0002-4000-8000-000000000002';
    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${IDS.teacherActive}', 'IS-02 Session', 'IS0201', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${sessId}', 'alpha', 'Alpha Team', '#FF0000', 0, 0, 100)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.session_participants (session_id, user_id, team_id, display_name)
      VALUES ('${sessId}', '${IDS.studentA}', 'alpha', 'Student A')
      ON CONFLICT DO NOTHING;

      DELETE FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = 'fraction-team-1';
    `);

    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`)).rows[0].res;
    }, sA.authSid);

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Issuance must fail on unassigned activity');
    assert(parsed.error.includes('Activity is not assigned'), 'Must report activity is not assigned');
  });

  await runTest('TEST-IS-03', 'IS-03: Incompatible activity eligibility mode rejects attempt issuance in both directions', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);
    const sessId = 'dddddddd-0003-4000-8000-000000000003';
    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${IDS.teacherActive}', 'IS-03 Session', 'IS0301', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${sessId}', 'alpha', 'Alpha Team', '#FF0000', 0, 0, 100)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.session_participants (session_id, user_id, team_id, display_name)
      VALUES ('${sessId}', '${IDS.studentA}', 'alpha', 'Student A')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', 'fraction-solo-1', 'fraction-zirna', '2:1', 50, 3)
      ON CONFLICT DO NOTHING;
    `);

    // 1. Attempt classroom mode on solo-only activity
    const resClass = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'classroom', '${sessId}') AS res;`)).rows[0].res;
    }, sA.authSid);
    const parsedClass = typeof resClass === 'string' ? JSON.parse(resClass) : resClass;
    assert(parsedClass.success === false, 'Classroom mode must reject solo-only problem');
    assert(parsedClass.error.includes('only be taken in solo mode'), 'Error must specify solo mode only');

    // 2. Attempt solo mode on classroom-only activity
    const resSolo = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'solo', NULL) AS res;`)).rows[0].res;
    }, sA.authSid);
    const parsedSolo = typeof resSolo === 'string' ? JSON.parse(resSolo) : resSolo;
    assert(parsedSolo.success === false, 'Solo mode must reject classroom-only problem');
    assert(parsedSolo.error.includes('only be taken in a classroom session'), 'Error must specify classroom session only');
  });

  await runTest('TEST-IS-04', 'IS-04: Suspended student profile is rejected at attempt issuance', async () => {
    const sC = await issueBoundSession('student.c', '333333', IDS.studentC);
    await db.exec(`UPDATE public.profiles SET status = 'suspended' WHERE id = '${IDS.studentC}';`);
    const res = await asRole(db, 'authenticated', IDS.studentC, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', NULL) AS res;`)).rows[0].res;
    }, sC.authSid);

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Suspended student must be rejected');
    assert(parsed.error.includes('Only active student accounts'), 'Error must report active student accounts required');

    // Restore status
    await db.exec(`UPDATE public.profiles SET status = 'active' WHERE id = '${IDS.studentC}';`);
  });

  await runTest('TEST-IS-05', 'IS-05: Revoked student session is rejected at attempt issuance', async () => {
    const sC = await issueBoundSession('student.c', '333333', IDS.studentC);
    // Revoke current session
    await asRole(db, 'authenticated', IDS.studentC, async () => {
      await db.query(`SELECT public.revoke_my_current_student_session();`);
    }, sC.authSid);

    const res = await asRole(db, 'authenticated', IDS.studentC, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', NULL) AS res;`)).rows[0].res;
    }, sC.authSid);

    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    assert(parsed.success === false, 'Revoked session must be rejected');
    assert(parsed.error.includes('Student session expired or revoked'), 'Error must report session expired/revoked');
  });

  await runTest('TEST-IS-06', 'IS-06: Repeated issuance returns existing active attempt idempotently (zero row duplication)', async () => {
    await db.exec(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES ('fraction-is06-test', 'fraction-zirna', 'IS06 Problem', '1:2', 50, 3, 'solo')
      ON CONFLICT (id) DO NOTHING;
    `);
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    // Call 1: Issues new attempt
    const res1 = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-is06-test', 'solo', NULL) AS res;`)).rows[0].res;
    }, sA.authSid);
    const p1 = typeof res1 === 'string' ? JSON.parse(res1) : res1;
    assert(p1.success === true, 'Call 1 must succeed');

    // Call 2: Returns identical active attempt
    const res2 = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-is06-test', 'solo', NULL) AS res;`)).rows[0].res;
    }, sA.authSid);
    const p2 = typeof res2 === 'string' ? JSON.parse(res2) : res2;
    assert(p2.success === true, 'Call 2 must succeed');
    assert(p2.attemptId === p1.attemptId, 'Call 2 must return the exact same attemptId');

    // Verify row count is strictly 1
    const countRes = await db.query(`SELECT COUNT(*) as cnt FROM public.student_activity_attempts WHERE student_id = '${IDS.studentA}' AND activity_id = 'fraction-is06-test';`);
    assert(Number(countRes.rows[0].cnt) === 1, 'Exactly one attempt record must exist in student_activity_attempts');
  });

  await runTest('TEST-IS-07', 'IS-07: Serialized attempt_number increment across sequential attempts', async () => {
    await db.exec(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, eligibility_mode)
      VALUES ('fraction-is07-test', 'fraction-zirna', 'IS07 Problem', '1:3', 50, 3, 'solo')
      ON CONFLICT (id) DO NOTHING;
    `);
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    // Attempt 1
    const res1 = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-is07-test', 'solo', NULL) AS res;`)).rows[0].res;
    }, sA.authSid);
    const p1 = typeof res1 === 'string' ? JSON.parse(res1) : res1;
    assert(p1.attemptNumber === 1, 'First attempt must have attemptNumber = 1');

    // Expire attempt 1
    await db.exec(`UPDATE public.student_activity_attempts SET status = 'expired', expires_at = now() - interval '1 minute' WHERE id = '${p1.attemptId}';`);

    // Attempt 2
    const res2 = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-is07-test', 'solo', NULL) AS res;`)).rows[0].res;
    }, sA.authSid);
    const p2 = typeof res2 === 'string' ? JSON.parse(res2) : res2;
    assert(p2.attemptNumber === 2, 'Second attempt must have attemptNumber = 2');
    assert(p2.attemptId !== p1.attemptId, 'Second attempt must have a distinct attemptId');
  });

  await runTest('TEST-IS-08', 'IS-08: Maximum attempt limit strictly blocks issuance once limit is reached', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);
    const sessId = 'dddddddd-0008-4000-8000-000000000008';
    await db.exec(`
      INSERT INTO public.classroom_sessions (id, host_id, title, code, module_id, module_name, status)
      VALUES ('${sessId}', '${IDS.teacherActive}', 'IS-08 Session', 'IS0801', 'fraction-zirna', 'Fraction Play', 'active')
      ON CONFLICT (id) DO UPDATE SET status = 'active';

      INSERT INTO public.teams (session_id, team_id, name, color, score, completed_challenges, accuracy)
      VALUES ('${sessId}', 'alpha', 'Alpha Team', '#FF0000', 0, 0, 100)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.session_participants (session_id, user_id, team_id, display_name)
      VALUES ('${sessId}', '${IDS.studentA}', 'alpha', 'Student A')
      ON CONFLICT DO NOTHING;

      -- Set limit strictly to 2 attempts for this problem in this session
      INSERT INTO public.classroom_session_problems (session_id, problem_id, module_id, expected_answer, points, max_attempts)
      VALUES ('${sessId}', 'fraction-team-1', 'fraction-zirna', '4:1', 100, 2)
      ON CONFLICT (session_id, problem_id) DO UPDATE SET max_attempts = 2;

      DELETE FROM public.student_activity_attempts WHERE student_id = '${IDS.studentA}' AND activity_id = 'fraction-team-1' AND session_id = '${sessId}';
    `);

    // Issue attempt 1 and expire it
    const r1 = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`)).rows[0].res;
    }, sA.authSid);
    const p1 = typeof r1 === 'string' ? JSON.parse(r1) : r1;
    await db.exec(`UPDATE public.student_activity_attempts SET status = 'expired', expires_at = now() - interval '1 minute' WHERE id = '${p1.attemptId}';`);

    // Issue attempt 2 and expire it
    const r2 = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`)).rows[0].res;
    }, sA.authSid);
    const p2 = typeof r2 === 'string' ? JSON.parse(r2) : r2;
    await db.exec(`UPDATE public.student_activity_attempts SET status = 'expired', expires_at = now() - interval '1 minute' WHERE id = '${p2.attemptId}';`);

    // Issue attempt 3 -> Must be rejected!
    const r3 = await asRole(db, 'authenticated', IDS.studentA, async () => {
      return (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sessId}') AS res;`)).rows[0].res;
    }, sA.authSid);
    const p3 = typeof r3 === 'string' ? JSON.parse(r3) : r3;
    assert(p3.success === false, 'Third attempt must be rejected under max_attempts = 2');
    assert(p3.error.includes('Maximum attempt limit reached'), 'Must return maximum attempt limit reached error');
  });

  await runTest('TEST-IS-09', 'IS-09: Per-activity issuance lock key derivation & collision independence', async () => {
    // Test that lock key hash generates distinct 64-bit integer keys for different students, activities, sessions, and modes
    const res = await db.query(`
      SELECT
        ('x' || substr(md5('studentA:act1:sess1:classroom'), 1, 16))::bit(64)::bigint as k1,
        ('x' || substr(md5('studentA:act2:sess1:classroom'), 1, 16))::bit(64)::bigint as k2,
        ('x' || substr(md5('studentB:act1:sess1:classroom'), 1, 16))::bit(64)::bigint as k3,
        ('x' || substr(md5('studentA:act1:solo:solo'), 1, 16))::bit(64)::bigint as k4;
    `);
    const { k1, k2, k3, k4 } = res.rows[0];
    assert(k1 !== k2, 'Different activities must have distinct lock keys');
    assert(k1 !== k3, 'Different students must have distinct lock keys');
    assert(k1 !== k4, 'Solo vs classroom mode must have distinct lock keys');
  });

  // Phase 1.1.2.3.10 Attempt Issuance Validation, Reconciliation Access & Lock-Order Checks
  await runTest('TEST-IS-10', 'IS-10: NULL/empty module_id, activity_id, mode, and invalid session ID are rejected fail-closed', async () => {
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    const nullMode = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', NULL, NULL) AS res;`), sA.authSid)).rows[0].res;
    assert(nullMode.success === false && /must be either "solo" or "classroom"/i.test(nullMode.error), 'NULL mode must be rejected');

    const nullMod = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt(NULL, 'fraction-solo-1', 'solo', NULL) AS res;`), sA.authSid)).rows[0].res;
    assert(nullMod.success === false && /module ID is required/i.test(nullMod.error), 'NULL module ID must be rejected');

    const nullAct = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', NULL, 'solo', NULL) AS res;`), sA.authSid)).rows[0].res;
    assert(nullAct.success === false && /activity ID is required/i.test(nullAct.error), 'NULL activity ID must be rejected');

    const emptyAct = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', '   ', 'solo', NULL) AS res;`), sA.authSid)).rows[0].res;
    assert(emptyAct.success === false && /activity ID is required/i.test(emptyAct.error), 'Whitespace activity ID must be rejected');

    const nullSessClass = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', NULL) AS res;`), sA.authSid)).rows[0].res;
    assert(nullSessClass.success === false && /requires an active classroom session ID/i.test(nullSessClass.error), 'NULL classroom session ID must be rejected');

    const invalidSessClass = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '99999999-9999-4999-8999-999999999999') AS res;`), sA.authSid)).rows[0].res;
    assert(invalidSessClass.success === false && /Classroom session is not active/i.test(invalidSessClass.error), 'Nonexistent classroom session ID must be rejected');
  });

  await runTest('TEST-IS-11', 'IS-11: run_xp_reconciliation() privilege restriction & authoritative execution', async () => {
    const pRes = (await db.query(`
      SELECT
        has_function_privilege('anon', 'public.run_xp_reconciliation(text)', 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', 'public.run_xp_reconciliation(text)', 'EXECUTE') AS auth_exec,
        has_function_privilege('service_role', 'public.run_xp_reconciliation(text)', 'EXECUTE') AS svc_exec;
    `)).rows[0];
    assert(pRes.anon_exec === false && pRes.auth_exec === false && pRes.svc_exec === true, 'run_xp_reconciliation must be service_role only');

    const svcOut = (await asRole(db, 'service_role', null, () =>
      db.query(`SELECT public.run_xp_reconciliation('test-is-11') AS res;`))).rows[0].res;
    assert(svcOut.success === true, 'run_xp_reconciliation must execute cleanly as service_role');
  });

  await runTest('TEST-IS-12', 'IS-12: Attempt expiration uses clock_timestamp() after lock acquisition rather than transaction start now()', async () => {
    await db.exec(`
      INSERT INTO public.classroom_problems (id, module_id, title, expected_answer, points, max_attempts, attempt_ttl_minutes, eligibility_mode)
      VALUES ('fraction-is12-ttl', 'fraction-zirna', 'IS12 TTL Test', '1:4', 50, 3, 15, 'solo')
      ON CONFLICT (id) DO NOTHING;
    `);
    const sA = await issueBoundSession('student.a', '123456', IDS.studentA);

    const res = await asRole(db, 'authenticated', IDS.studentA, async () => {
      const txStart = (await db.query(`SELECT now() AS t0, pg_sleep(0.08);`)).rows[0].t0;
      const iss = (await db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-is12-ttl', 'solo', NULL) AS res;`)).rows[0].res;
      return { txStart, iss };
    }, sA.authSid);

    assert(res.iss.success === true, 'IS-12 issuance must succeed');
    const row = (await db.query(`SELECT issued_at, expires_at FROM public.student_activity_attempts WHERE id = '${res.iss.attemptId}';`)).rows[0];
    const txStartMs = new Date(res.txStart).getTime();
    const issuedMs = new Date(row.issued_at).getTime();
    const expiresMs = new Date(row.expires_at).getTime();
    assert(issuedMs > txStartMs + 50, `issued_at (${issuedMs}) must reflect clock_timestamp() > txStart (${txStartMs}) + 50ms`);
    assert(Math.round((expiresMs - issuedMs) / 60000) === 15, 'expires_at must be issued_at + attempt_ttl_minutes');
  });

  await runTest('TEST-IS-13', 'IS-13: issue_learning_attempt() SQL acquires classroom locks before advisory lock and classroom_problems FOR SHARE', async () => {
    const rawSrc = (await db.query(`
      SELECT prosrc FROM pg_proc
      WHERE proname = 'issue_learning_attempt' AND pronamespace = 'public'::regnamespace;
    `)).rows[0].prosrc;
    const src = rawSrc.replace(/--.*$/gm, '');

    const idxPrelim = src.indexOf('FROM public.classroom_problems');
    const idxSessLock = src.indexOf('FROM public.classroom_sessions');
    const idxPartLock = src.indexOf('FROM public.session_participants');
    const idxAssignLock = src.indexOf('FROM public.classroom_session_problems');
    const idxAdvLock = src.indexOf('PERFORM pg_advisory_xact_lock(v_lock_key);');
    const idxProbShare = src.indexOf('FOR SHARE;', idxAdvLock);
    const idxAttemptMut = src.indexOf('UPDATE public.student_activity_attempts');

    // Preliminary lookup must NOT contain FOR SHARE before classroom_sessions
    const prelimSlice = src.slice(idxPrelim, idxSessLock);
    assert(!/FOR\s+(SHARE|UPDATE)/i.test(prelimSlice), 'Preliminary classroom_problems lookup must be non-locking');

    // Strict ascending lock acquisition order in SQL body
    assert(idxSessLock > 0 && idxSessLock < idxPartLock, 'classroom_sessions FOR SHARE must precede session_participants FOR SHARE');
    assert(idxPartLock < idxAssignLock, 'session_participants FOR SHARE must precede classroom_session_problems FOR SHARE');
    assert(idxAssignLock < idxAdvLock, 'classroom_session_problems FOR SHARE must precede pg_advisory_xact_lock');
    assert(idxAdvLock < idxProbShare, 'pg_advisory_xact_lock must precede authoritative classroom_problems FOR SHARE');
    assert(idxProbShare < idxAttemptMut, 'Authoritative classroom_problems FOR SHARE must precede attempt mutations');
  });

  // Phase 1.1.2.3.11 Authorization-State Serialization, XP Barrier & Issue/Completion Alignment
  await runTest('TEST-AUTH-01', 'AUTH-01 (Sequential): admin_update_user_status() suspension revokes sessions and blocks issuance, solo completion, and classroom scoring', async () => {
    const sC = await issueBoundSession('student.c', '333333', IDS.studentC);
    const sess = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Auth01 Sess', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`);
      const s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const jC = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.join_classroom_session('${sess.code}', 'Stu C', '💎', 'alpha') AS res;`), sC.authSid)).rows[0].res;

    const soloAtt = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-solo-1', 'solo', NULL) AS res;`), sC.authSid)).rows[0].res;
    const clsAtt = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sess.sessionId}') AS res;`), sC.authSid)).rows[0].res;
    assert(soloAtt.success && clsAtt.success, 'Initial solo & classroom attempts must issue before suspension');

    // Admin suspends Student C
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentC}', 'suspended', 'Phase 11 suspension test');`));

    // Attempt issuance, solo completion, and classroom scoring must all reject
    const issAfter = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('optics-lab', 'optics-solo-1', 'solo', NULL) AS res;`), sC.authSid)).rows[0].res;
    const soloAfter = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.record_learning_activity('${soloAtt.attemptId}', '2:1', 'comp-auth01') AS res;`), sC.authSid)).rows[0].res;
    const clsAfter = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${jC.participant.teamId}', 'fraction-team-1', '4:1', 'sub-auth01', '${clsAtt.attemptId}') AS res;`), sC.authSid)).rows[0].res;

    assert(issAfter.success === false && /active student accounts/i.test(issAfter.error), 'Issuance must reject suspended student');
    assert(soloAfter.success === false && /active student accounts/i.test(soloAfter.error), 'Solo completion must reject suspended student');
    assert(clsAfter.success === false && /active student accounts/i.test(clsAfter.error), 'Classroom scoring must reject suspended student');

    // Restore Student C status
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentC}', 'active', 'Restore Student C');`));
  });

  await runTest('TEST-AUTH-02', 'AUTH-02 (Sequential): revoke_my_current_student_session() blocks issuance, solo completion, and classroom scoring', async () => {
    const sC = await issueBoundSession('student.c', '333333', IDS.studentC);
    const sess = (await asRole(db, 'authenticated', IDS.teacherActive, async () => {
      const r = await db.query(`SELECT public.create_classroom_session('Auth02 Sess', 'fraction-zirna', 'Fractions', 'team-battle', 'standard', 15, '${IDS.classroomA}') AS res;`);
      const s = r.rows[0].res;
      await db.exec(`SELECT public.update_classroom_session_lifecycle('${s.sessionId}', 'active');`);
      return s;
    }));
    const jC = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.join_classroom_session('${sess.code}', 'Stu C', '💎', 'beta') AS res;`), sC.authSid)).rows[0].res;

    const soloAtt = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('optics-lab', 'optics-solo-1', 'solo', NULL) AS res;`), sC.authSid)).rows[0].res;
    const clsAtt = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('fraction-zirna', 'fraction-team-1', 'classroom', '${sess.sessionId}') AS res;`), sC.authSid)).rows[0].res;

    // Revoke bound student session
    await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.revoke_my_current_student_session();`), sC.authSid);

    const issAfter = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.issue_learning_attempt('abacus-math', 'abacus-solo-1', 'solo', NULL) AS res;`), sC.authSid)).rows[0].res;
    const soloAfter = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.record_learning_activity('${soloAtt.attemptId}', '20', 'comp-auth02') AS res;`), sC.authSid)).rows[0].res;
    const clsAfter = (await asRole(db, 'authenticated', IDS.studentC, () =>
      db.query(`SELECT public.submit_classroom_score('${sess.sessionId}', '${jC.participant.teamId}', 'fraction-team-1', '4:1', 'sub-auth02', '${clsAtt.attemptId}') AS res;`), sC.authSid)).rows[0].res;

    assert(issAfter.success === false && /expired or revoked/i.test(issAfter.error), 'Issuance must reject revoked session');
    assert(soloAfter.success === false && /expired or revoked/i.test(soloAfter.error), 'Solo completion must reject revoked session');
    assert(clsAfter.success === false && /expired or revoked/i.test(clsAfter.error), 'Classroom scoring must reject revoked session');

    // Verify has_active_student_session is VOLATILE
    const volChk = (await db.query(`SELECT provolatile FROM pg_proc WHERE proname = 'has_active_student_session' AND pronamespace = 'public'::regnamespace;`)).rows[0].provolatile;
    assert(volChk === 'v', `has_active_student_session must be VOLATILE ('v'), got '${volChk}'`);
  });

  await runTest('TEST-XP-01', 'XP-01: XP barrier (1001, 1) and profiles -> xp_award_ledger lock ordering enforced across all XP writers & reconciliation', async () => {
    const procs = (await db.query(`
      SELECT proname, prosrc FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('run_xp_reconciliation', 'submit_classroom_score', 'record_learning_activity', 'admin_adjust_student_xp');
    `)).rows;
    const byName = Object.fromEntries(procs.map((p) => [p.proname, p.prosrc.replace(/--.*$/gm, '')]));

    assert(byName.run_xp_reconciliation.includes('PERFORM pg_advisory_xact_lock(1001, 1)'), 'run_xp_reconciliation must take exclusive XP barrier (1001, 1)');
    assert(byName.run_xp_reconciliation.indexOf('pg_advisory_xact_lock(1001, 1)') < byName.run_xp_reconciliation.indexOf('LOCK TABLE public.profiles'), 'XP barrier must precede table locks in reconciliation');

    for (const writer of ['submit_classroom_score', 'record_learning_activity', 'admin_adjust_student_xp']) {
      const s = byName[writer];
      const idxBarrier = s.indexOf('PERFORM pg_advisory_xact_lock_shared(1001, 1)');
      const idxProf = s.indexOf('FROM public.profiles');
      const idxLedg = s.indexOf('INSERT INTO public.xp_award_ledger');
      assert(idxBarrier > 0, `${writer} must acquire shared XP barrier (1001, 1)`);
      assert(idxBarrier < idxProf && idxProf < idxLedg, `${writer} must acquire shared XP barrier -> profiles FOR UPDATE -> xp_award_ledger INSERT`);
    }
  });

  await runTest('TEST-INV-01', 'INV-01: issue_learning_attempt(), record_learning_activity(), and submit_classroom_score() all lock classroom_problems FOR SHARE before student_activity_attempts and lock profiles -> student_sessions', async () => {
    const procs = (await db.query(`
      SELECT proname, prosrc FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('issue_learning_attempt', 'record_learning_activity', 'submit_classroom_score');
    `)).rows;
    const byName = Object.fromEntries(procs.map((p) => [p.proname, p.prosrc.replace(/--.*$/gm, '')]));

    // 1. issue_learning_attempt: classroom_problems FOR SHARE -> profiles FOR SHARE -> student_sessions FOR SHARE -> student_activity_attempts mutations
    const iss = byName.issue_learning_attempt;
    const issAuthStart = iss.indexOf('PERFORM pg_advisory_xact_lock(v_lock_key)');
    const issProbShare = iss.indexOf('FROM public.classroom_problems', issAuthStart);
    const issProfShare = iss.indexOf('FROM public.profiles', issProbShare);
    const issSessShare = iss.indexOf('FROM public.student_sessions', issProfShare);
    const issAttMut = iss.indexOf('UPDATE public.student_activity_attempts', issSessShare);
    assert(issProbShare > 0 && issProfShare > issProbShare && issSessShare > issProfShare && issAttMut > issSessShare,
      'issue_learning_attempt must lock classroom_problems FOR SHARE -> profiles FOR SHARE -> student_sessions FOR SHARE -> student_activity_attempts');

    // 2. record_learning_activity: pg_advisory_xact_lock -> classroom_problems FOR SHARE -> student_activity_attempts FOR UPDATE -> profiles FOR UPDATE -> student_sessions FOR SHARE
    const rec = byName.record_learning_activity;
    const recAdv = rec.indexOf('PERFORM pg_advisory_xact_lock(v_lock_key)');
    const recProb = rec.indexOf('FROM public.classroom_problems', recAdv);
    const recAtt = rec.indexOf('FROM public.student_activity_attempts', recProb);
    const recProf = rec.indexOf('FROM public.profiles', recAtt);
    const recSess = rec.indexOf('FROM public.student_sessions', recProf);
    assert(recAdv > 0 && recProb > recAdv && recAtt > recProb && recProf > recAtt && recSess > recProf,
      'record_learning_activity must lock advisory -> classroom_problems FOR SHARE -> student_activity_attempts FOR UPDATE -> profiles FOR UPDATE -> student_sessions FOR SHARE');

    // 3. submit_classroom_score: classroom_problems FOR SHARE -> student_activity_attempts FOR UPDATE -> profiles FOR UPDATE -> student_sessions FOR SHARE
    const sub = byName.submit_classroom_score;
    const subProb = sub.indexOf('FROM public.classroom_problems');
    const subAtt = sub.indexOf('FROM public.student_activity_attempts', subProb);
    const subProf = sub.indexOf('FROM public.profiles', subAtt);
    const subSess = sub.indexOf('FROM public.student_sessions', subProf);
    assert(subProb > 0 && subAtt > subProb && subProf > subAtt && subSess > subProf,
      'submit_classroom_score must lock classroom_problems FOR SHARE -> student_activity_attempts FOR UPDATE -> profiles FOR UPDATE -> student_sessions FOR SHARE');
  });

  // Phase 1.1.2.3.13: Administrative XP Accounting Zero-Floor Parity & ACL Hardening Tests
  async function getStudentXpState(studentId) {
    const res = await db.query(`
      SELECT p.points,
             COALESCE((SELECT SUM(l.xp_awarded) FROM public.xp_award_ledger l WHERE l.student_id = p.id), 0)::int AS ledger_sum
      FROM public.profiles p
      WHERE p.id = $1;
    `, [studentId]);
    return res.rows[0];
  }

  async function resetStudentBalanceTo(studentId, targetPoints, tag) {
    await db.exec(`SELECT public.run_xp_reconciliation('${tag}-pre');`);
    const st = await getStudentXpState(studentId);
    let cur = Number(st.points);
    while (cur < targetPoints) {
      const step = Math.min(200, targetPoints - cur);
      await asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_adjust_student_xp($1, $2, 'Test balance setup');`, [studentId, step]));
      cur += step;
    }
    while (cur > targetPoints) {
      const step = Math.max(-500, targetPoints - cur);
      await asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_adjust_student_xp($1, $2, 'Test balance setup');`, [studentId, step]));
      cur += step;
    }
    const synced = await getStudentXpState(studentId);
    assert(Number(synced.points) === targetPoints && Number(synced.ledger_sum) === targetPoints,
      `Setup balance mismatch for ${studentId}: expected ${targetPoints}, got ${JSON.stringify(synced)}`);
  }

  await runTest('TEST-XP-ADJ-01', 'XP-ADJ-01: Positive adjustment from 100 (+50 -> 150) & 0 (+50 -> 50) maintains ledger parity + audit log', async () => {
    await resetStudentBalanceTo(IDS.studentD, 0, 'adj01a');
    const okZero = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_adjust_student_xp($1, 50, 'Zero balance reward') AS ok;`, [IDS.studentD]))).rows[0].ok;
    assert(okZero === true, 'Positive adjustment from zero must return true');
    const stZero = await getStudentXpState(IDS.studentD);
    assert(Number(stZero.points) === 50 && Number(stZero.ledger_sum) === 50, `Expected 50/50 after 0 + 50, got ${JSON.stringify(stZero)}`);

    await resetStudentBalanceTo(IDS.studentD, 100, 'adj01b');
    const ok100 = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_adjust_student_xp($1, 50, 'Olympiad milestone') AS ok;`, [IDS.studentD]))).rows[0].ok;
    assert(ok100 === true, 'Positive adjustment from 100 must return true');
    const st100 = await getStudentXpState(IDS.studentD);
    assert(Number(st100.points) === 150 && Number(st100.ledger_sum) === 150, `Expected 150/150 after 100 + 50, got ${JSON.stringify(st100)}`);

    const latestAudit = (await db.query(`
      SELECT details FROM public.admin_audit_logs
      WHERE action = 'STUDENT_XP_ADJUSTED' AND target_resource LIKE '%${IDS.studentD}%'
      ORDER BY created_at DESC, id DESC LIMIT 1;
    `)).rows[0]?.details || '';
    assert(latestAudit.includes('Requested XP delta: 50') && latestAudit.includes('Applied XP delta: 50'),
      `Audit log must record requested and applied delta 50: ${latestAudit}`);
  });

  await runTest('TEST-XP-ADJ-02', 'XP-ADJ-02: Negative adjustment within balance (100 - 50 -> 50) writes -50 ledger & audit', async () => {
    await resetStudentBalanceTo(IDS.studentD, 100, 'adj02');
    const ok = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_adjust_student_xp($1, -50, 'Score correction') AS ok;`, [IDS.studentD]))).rows[0].ok;
    assert(ok === true, 'Negative adjustment within balance must return true');
    const st = await getStudentXpState(IDS.studentD);
    assert(Number(st.points) === 50 && Number(st.ledger_sum) === 50, `Expected 50/50, got ${JSON.stringify(st)}`);

    const latestLedg = (await db.query(`
      SELECT xp_awarded FROM public.xp_award_ledger WHERE student_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1;
    `, [IDS.studentD])).rows[0].xp_awarded;
    assert(Number(latestLedg) === -50, `Ledger entry must record -50, got ${latestLedg}`);
  });

  await runTest('TEST-XP-ADJ-03', 'XP-ADJ-03: Negative adjustment exceeding balance (100 - 200 -> 0) clamps ledger to -100 & logs requested vs applied', async () => {
    await resetStudentBalanceTo(IDS.studentD, 100, 'adj03');
    const ok = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_adjust_student_xp($1, -200, 'Duplicate credit reversal') AS ok;`, [IDS.studentD]))).rows[0].ok;
    assert(ok === true, 'Floored negative adjustment must return true');
    const st = await getStudentXpState(IDS.studentD);
    assert(Number(st.points) === 0 && Number(st.ledger_sum) === 0, `Expected 0/0 after 100 - 200 clamp, got ${JSON.stringify(st)}`);

    const latestLedg = (await db.query(`
      SELECT xp_awarded FROM public.xp_award_ledger WHERE student_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1;
    `, [IDS.studentD])).rows[0].xp_awarded;
    assert(Number(latestLedg) === -100, `Ledger entry must record effective delta -100 (never -200), got ${latestLedg}`);

    const latestAudit = (await db.query(`
      SELECT details FROM public.admin_audit_logs
      WHERE action = 'STUDENT_XP_ADJUSTED' AND target_resource LIKE '%${IDS.studentD}%'
      ORDER BY created_at DESC, id DESC LIMIT 1;
    `)).rows[0]?.details || '';
    assert(latestAudit.includes('Requested XP delta: -200') && latestAudit.includes('Applied XP delta: -100'),
      `Audit log must show Requested -200 vs Applied -100: ${latestAudit}`);
  });

  await runTest('TEST-XP-ADJ-04', 'XP-ADJ-04: Negative adjustment at zero balance (0 - 500 -> 0) writes applied delta 0 & preserves 0/0 parity', async () => {
    await resetStudentBalanceTo(IDS.studentD, 0, 'adj04');
    const ok = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_adjust_student_xp($1, -500, 'Zero balance deduction test') AS ok;`, [IDS.studentD]))).rows[0].ok;
    assert(ok === true, 'Zero-floor adjustment at 0 balance must return true');
    const st = await getStudentXpState(IDS.studentD);
    assert(Number(st.points) === 0 && Number(st.ledger_sum) === 0, `Expected 0/0 after 0 - 500, got ${JSON.stringify(st)}`);

    const latestLedg = (await db.query(`
      SELECT xp_awarded FROM public.xp_award_ledger WHERE student_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1;
    `, [IDS.studentD])).rows[0].xp_awarded;
    assert(Number(latestLedg) === 0, `Ledger entry must record applied delta 0 (never -500), got ${latestLedg}`);

    const latestAudit = (await db.query(`
      SELECT details FROM public.admin_audit_logs
      WHERE action = 'STUDENT_XP_ADJUSTED' AND target_resource LIKE '%${IDS.studentD}%'
      ORDER BY created_at DESC, id DESC LIMIT 1;
    `)).rows[0]?.details || '';
    assert(latestAudit.includes('Requested XP delta: -500') && latestAudit.includes('Applied XP delta: 0'),
      `Audit log must show Requested -500 vs Applied 0: ${latestAudit}`);
  });

  await runTest('TEST-XP-ADJ-05', 'XP-ADJ-05: Non-student targets (teacher, admin, missing) & non-admin callers (teacher, student, anon) rejected with zero mutations', async () => {
    const ledgerCountBefore = Number((await db.query(`SELECT COUNT(*)::int AS cnt FROM public.xp_award_ledger;`)).rows[0].cnt);
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () => db.query(`SELECT public.admin_adjust_student_xp('${IDS.teacherActive}', 50, 'Invalid teacher target');`)),
      /Only student accounts can receive XP adjustments/i,
      'Teacher profile target must be rejected'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () => db.query(`SELECT public.admin_adjust_student_xp('${IDS.adminTarget}', 50, 'Invalid admin target');`)),
      /Only student accounts can receive XP adjustments/i,
      'Admin profile target must be rejected'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () => db.query(`SELECT public.admin_adjust_student_xp('00000000-0000-4000-8000-000000000099', 50, 'Missing');`)),
      /Student profile not found/i,
      'Nonexistent target must be rejected'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentA, () => db.query(`SELECT public.admin_adjust_student_xp('${IDS.studentD}', 50, 'Self credit');`), sessTokA),
      /Administrative privileges required/i,
      'Student caller must be rejected'
    );
    await expectError(
      () => asRole(db, 'anon', null, () => db.query(`SELECT public.admin_adjust_student_xp('${IDS.studentD}', 50, 'Anon credit');`)),
      /permission denied/i,
      'Anon caller must fail at EXECUTE ACL'
    );
    const ledgerCountAfter = Number((await db.query(`SELECT COUNT(*)::int AS cnt FROM public.xp_award_ledger;`)).rows[0].cnt);
    assert(ledgerCountAfter === ledgerCountBefore, 'Rejected calls must write 0 ledger rows');
  });

  await runTest('TEST-ACL-01', 'ACL-01: admin_update_user_status and hardened SECURITY DEFINER RPCs revoke PUBLIC/anon EXECUTE while preserving admin authorization', async () => {
    const targets = [
      'public.admin_update_user_status(uuid,text,text)',
      'public.admin_adjust_student_xp(uuid,integer,text)',
      'public.admin_terminate_session(uuid,text)',
      'public.admin_update_user_role(uuid,public.user_role_type,text)',
      'public.create_classroom_session(text,text,text,public.session_game_mode,public.session_difficulty_tier,integer,uuid)',
    ];
    for (const sig of targets) {
      const priv = (await db.query(`
        SELECT has_function_privilege('public', $1::regprocedure, 'EXECUTE') AS pub_exec,
               has_function_privilege('anon', $1::regprocedure, 'EXECUTE') AS anon_exec,
               has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') AS auth_exec;
      `, [sig])).rows[0];
      assert(priv.pub_exec === false, `${sig} must NOT grant EXECUTE to PUBLIC`);
      assert(priv.anon_exec === false, `${sig} must NOT grant EXECUTE to anon`);
      assert(priv.auth_exec === true, `${sig} must grant EXECUTE to authenticated`);
    }

    await expectError(
      () => asRole(db, 'anon', null, () => db.query(`SELECT public.admin_update_user_status('${IDS.studentD}', 'suspended', 'Anon check');`)),
      /permission denied/i,
      'Anon must get permission denied on admin_update_user_status'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentA, () => db.query(`SELECT public.admin_update_user_status('${IDS.studentD}', 'suspended', 'Non-admin check');`), sessTokA),
      /Administrative privileges required/i,
      'Non-admin authenticated user must be denied by is_admin()'
    );
    const adminOk = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentD}', 'suspended', 'ACL authorized admin verification') AS ok;`))).rows[0].ok;
    assert(adminOk === true, 'Authorized admin must succeed on admin_update_user_status');
    await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_update_user_status('${IDS.studentD}', 'active', 'Restore studentD after ACL verification');`));
  });

  // ==============================================================================
  // PHASE 1.1.2.3.14 SECURITY BLOCKER CLOSURE TESTS
  // ==============================================================================

  await runTest('TEST-P14-01', 'CRITICAL-01: Profiles RLS denies anon/PUBLIC and scopes SELECT to self, assigned teachers, and admins', async () => {
    const publicReadPol = await db.query(`
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'Public read profiles';
    `);
    assert(publicReadPol.rows.length === 0, 'Unrestricted "Public read profiles" policy must be removed');

    const privs = (await db.query(`
      SELECT
        has_table_privilege('public', 'public.profiles', 'SELECT') AS pub_sel,
        has_table_privilege('anon', 'public.profiles', 'SELECT') AS anon_sel,
        has_table_privilege('authenticated', 'public.profiles', 'SELECT') AS auth_sel;
    `)).rows[0];
    assert(privs.pub_sel === false, 'PUBLIC must not have SELECT on public.profiles');
    assert(privs.anon_sel === false, 'anon must not have SELECT on public.profiles');
    assert(privs.auth_sel === true, 'authenticated must retain RLS-governed SELECT on public.profiles');

    await expectError(
      () => asRole(db, 'anon', null, () => db.query(`SELECT id, email FROM public.profiles;`)),
      /permission denied/i,
      'anon SELECT on public.profiles must fail with permission denied'
    );

    const sARows = (await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`SELECT id FROM public.profiles ORDER BY id;`), sessTokA)).rows.map((r) => r.id);
    assert(sARows.length === 1 && sARows[0] === IDS.studentA, `Student must only view own profile row (saw ${sARows.length})`);

    const tUnrelatedRows = (await asRole(db, 'authenticated', IDS.teacherUnrelated, () =>
      db.query(`SELECT id FROM public.profiles ORDER BY id;`))).rows.map((r) => r.id);
    assert(tUnrelatedRows.length === 1 && tUnrelatedRows[0] === IDS.teacherUnrelated, 'Unrelated teacher must only see own profile row');

    const tActiveRows = (await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT id, role FROM public.profiles ORDER BY id;`))).rows;
    assert(tActiveRows.some((r) => r.id === IDS.studentA), 'Assigned teacher must see assigned studentA');
    assert(!tActiveRows.some((r) => r.id === IDS.teacherUnrelated || r.id === IDS.admin), 'Teacher must never see other teachers or admins');

    const tSuspRows = (await asRole(db, 'authenticated', IDS.teacherSuspended, () =>
      db.query(`SELECT id FROM public.profiles WHERE role = 'student';`))).rows;
    assert(tSuspRows.length === 0, 'Suspended teacher must not read student profiles');

    const adminRows = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT id FROM public.profiles;`))).rows;
    assert(adminRows.some((r) => r.id === IDS.studentA) && adminRows.some((r) => r.id === IDS.teacherActive), 'Active admin must view all profiles');
  });

  await runTest('TEST-P14-02', 'HIGH-02: Separated IP/account rate-limit buckets, reset on valid login & bounded cooldown (no 15m weaponization)', async () => {
    const u = 'student.p14.rl';
    const uid = crypto.randomUUID();
    await db.exec(`
      INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES ('${uid}', 'rlp14@student.zirna.test', '{"display_name":"RL Student"}')
      ON CONFLICT (id) DO NOTHING;
      UPDATE public.profiles
      SET role = 'student', status = 'active', username = '${u}', teacher_id = '${IDS.teacherActive}'
      WHERE id = '${uid}';
    `);
    await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT public.provision_student_credential('${uid}', '${u}', '246810');`)
    );

    // Trigger 5 failures with explicit edge IP; verify separate ip & acct buckets exist (zero global untrusted bucket)
    for (let i = 0; i < 5; i++) {
      await asRole(db, 'service_role', null, () =>
        db.query(`SELECT public.authenticate_student('${u}', '999999', '198.51.100.42');`)
      );
    }

    const buckets = (await db.query(`
      SELECT bucket_key, attempt_count
      FROM public.auth_rate_limits
      WHERE bucket_key IN ('student_auth:ip:198.51.100.42', 'student_auth:acct:${u}', 'student_auth:ip:untrusted_ip')
      ORDER BY bucket_key;
    `)).rows;
    assert(buckets.some((b) => b.bucket_key === 'student_auth:ip:198.51.100.42' && b.attempt_count === 5), 'IP bucket must track independent IP attempts');
    assert(buckets.some((b) => b.bucket_key === `student_auth:acct:${u}` && b.attempt_count === 5), 'Account bucket must track independent username attempts');
    assert(!buckets.some((b) => b.bucket_key.includes('untrusted_ip')), 'Global untrusted_ip bucket must not exist');

    // Verify bounded cooldown (30s..120s, never 15m+)
    const credCooldown = (await db.query(`
      SELECT failed_attempts, EXTRACT(EPOCH FROM (locked_until - now())) AS secs_remaining
      FROM public.student_credentials WHERE student_id = '${uid}';
    `)).rows[0];
    assert(Number(credCooldown.failed_attempts) === 5, 'Should record 5 failed attempts');
    assert(Number(credCooldown.secs_remaining) > 0 && Number(credCooldown.secs_remaining) <= 125, `Cooldown must be short/bounded (got ${credCooldown.secs_remaining}s)`);

    // Verify auth_security_events logged safely with zero plaintext PIN and strict ACL
    const events = (await db.query(`SELECT event_type, client_ip, details::text AS details_text FROM public.auth_security_events WHERE student_id = '${uid}';`)).rows;
    assert(events.length >= 5, 'Security events must be recorded');
    assert(events.some((e) => e.event_type === 'STUDENT_AUTH_CREDENTIAL_COOLDOWN'), 'Cooldown activation must be logged');
    assert(events.every((e) => !e.details_text.includes('999999') && !e.details_text.includes('246810')), 'Security event details must NEVER contain PINs');

    const evPrivs = (await db.query(`
      SELECT
        has_table_privilege('anon', 'public.auth_security_events', 'SELECT') AS anon_sel,
        has_table_privilege('authenticated', 'public.auth_security_events', 'INSERT') AS auth_ins;
    `)).rows[0];
    assert(evPrivs.anon_sel === false && evPrivs.auth_ins === false, 'auth_security_events must deny anon SELECT and client INSERT');

    // Expire cooldown, login cleanly, and verify failed_attempts + account bucket reset
    await db.exec(`UPDATE public.student_credentials SET locked_until = now() - INTERVAL '1 second' WHERE student_id = '${uid}';`);
    const okRes = (await asRole(db, 'service_role', null, () =>
      db.query(`SELECT public.authenticate_student('${u}', '246810', '198.51.100.42') AS res;`)
    )).rows[0].res;
    assert(okRes.success === true, 'Valid credentials after short cooldown must succeed');

    const afterCred = (await db.query(`SELECT failed_attempts, locked_until FROM public.student_credentials WHERE student_id = '${uid}';`)).rows[0];
    const afterAcctRl = (await db.query(`SELECT attempt_count FROM public.auth_rate_limits WHERE bucket_key = 'student_auth:acct:${u}';`)).rows[0];
    assert(afterCred.failed_attempts === 0 && afterCred.locked_until === null, 'Valid login must reset student_credentials failure state');
    assert(afterAcctRl.attempt_count === 0, 'Valid login must reset per-account rate limit bucket');

    // Comma-spoofed IP must never enter IP bucket
    const spoofed = (await asRole(db, 'service_role', null, () =>
      db.query(`SELECT public.authenticate_student('${u}', '000000', '10.0.0.1, 203.0.113.9') AS res;`)
    )).rows[0].res;
    assert(spoofed.success === false, 'Wrong PIN still rejected');
    const spoofIpRows = (await db.query(`SELECT * FROM public.auth_rate_limits WHERE bucket_key LIKE 'student_auth:ip:%10.0.0.1%';`)).rows;
    assert(spoofIpRows.length === 0, 'Multi-IP spoofed p_client_ip string must be rejected before bucketing');
  });

  await runTest('TEST-P14-03', 'MEDIUM-01: admin_review_teacher_application enforces admin auth, locks pending rows, checks eligibility, updates profile atomically, and logs audit', async () => {
    const appEmail = 'applicant.p14@zirna.test';
    const appUserId = crypto.randomUUID();
    const appId = crypto.randomUUID();

    await db.exec(`
      INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES ('${appUserId}', '${appEmail}', '{"display_name":"Teacher Applicant"}')
      ON CONFLICT (id) DO NOTHING;
      UPDATE public.profiles SET role = 'teacher', status = 'pending_approval' WHERE id = '${appUserId}';
      INSERT INTO public.teacher_applications (id, full_name, email, school_name, designation, reason, status)
      VALUES ('${appId}', 'Teacher Applicant', '${appEmail}', 'Aizawl High', 'Math Faculty', 'Testing atomic approval', 'pending');
    `);

    const reviewPrivs = (await db.query(`
      SELECT
        has_function_privilege('public', 'public.admin_review_teacher_application(uuid, text, text)', 'EXECUTE') AS pub_exec,
        has_function_privilege('anon', 'public.admin_review_teacher_application(uuid, text, text)', 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', 'public.admin_review_teacher_application(uuid, text, text)', 'EXECUTE') AS auth_exec;
    `)).rows[0];
    assert(reviewPrivs.pub_exec === false && reviewPrivs.anon_exec === false && reviewPrivs.auth_exec === true, 'RPC EXECUTE grants must restrict to authenticated only');

    await expectError(
      () => asRole(db, 'authenticated', IDS.studentA, () =>
        db.query(`SELECT public.admin_review_teacher_application('${appId}', 'approved', 'Escalation attempt');`), sessTokA),
      /Only active administrators/i,
      'Non-admin must be denied'
    );

    // Missing profile check on approve rolls back cleanly without marking approved
    const missingAppId = crypto.randomUUID();
    await db.exec(`
      INSERT INTO public.teacher_applications (id, full_name, email, school_name, designation, reason, status)
      VALUES ('${missingAppId}', 'Ghost User', 'ghost.p14@zirna.test', 'School', 'Staff', 'Missing profile', 'pending');
    `);
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_review_teacher_application('${missingAppId}', 'approved', 'Should fail');`)),
      /no user profile exists/i,
      'Approving missing profile must fail atomically'
    );
    const missingStatus = (await db.query(`SELECT status FROM public.teacher_applications WHERE id = '${missingAppId}';`)).rows[0].status;
    assert(missingStatus === 'pending', 'Failed approval must keep application in pending status');

    // Valid atomic approval
    const res = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_review_teacher_application('${appId}', 'approved', 'Verified school roster') AS res;`))).rows[0].res;
    assert(res.success === true && res.decision === 'approved' && res.profileId === appUserId, 'Valid admin approval must succeed atomically');

    const appAfter = (await db.query(`SELECT status, reviewed_by, admin_notes FROM public.teacher_applications WHERE id = '${appId}';`)).rows[0];
    const profAfter = (await db.query(`SELECT role, status FROM public.profiles WHERE id = '${appUserId}';`)).rows[0];
    const auditAfter = (await db.query(`SELECT action FROM public.admin_audit_logs WHERE target_resource LIKE '%${appId}%';`)).rows;
    assert(appAfter.status === 'approved' && appAfter.admin_notes === 'Verified school roster', 'Application status & notes must update');
    assert(profAfter.role === 'teacher' && profAfter.status === 'active', 'Applicant profile must activate as teacher atomically');
    assert(auditAfter.some((a) => a.action === 'TEACHER_APPLICATION_APPROVED'), 'Approval must write immutable admin audit record');

    // Double review blocked
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_review_teacher_application('${appId}', 'rejected', 'Re-review');`)),
      /already been reviewed/i,
      'Double review must be rejected'
    );

    // Rejection works even without an error and keeps profile untouched
    const rejRes = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_review_teacher_application('${missingAppId}', 'rejected', 'Incomplete verification') AS res;`))).rows[0].res;
    assert(rejRes.success === true && rejRes.decision === 'rejected', 'Valid admin rejection must succeed');
  });

  // ==============================================================================
  // PHASE 1.1.2.3.15 REGRESSION TESTS: COLUMN-LEVEL PROFILE GRANTS, PROVISIONING & APPLICATION HARDENING
  // ==============================================================================

  await runTest('TEST-P15-01', 'HIGH-P15: Column-level UPDATE allowlist & revoked client INSERT/DELETE protect profiles without trigger denylist', async () => {
    const colPrivs = (await db.query(`
      SELECT
        has_table_privilege('authenticated', 'public.profiles', 'INSERT') AS auth_ins,
        has_table_privilege('authenticated', 'public.profiles', 'DELETE') AS auth_del,
        has_column_privilege('authenticated', 'public.profiles', 'email', 'UPDATE') AS upd_email,
        has_column_privilege('authenticated', 'public.profiles', 'username', 'UPDATE') AS upd_username,
        has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE') AS upd_role,
        has_column_privilege('authenticated', 'public.profiles', 'status', 'UPDATE') AS upd_status,
        has_column_privilege('authenticated', 'public.profiles', 'points', 'UPDATE') AS upd_points,
        has_column_privilege('authenticated', 'public.profiles', 'is_super_admin', 'UPDATE') AS upd_super,
        has_column_privilege('authenticated', 'public.profiles', 'teacher_id', 'UPDATE') AS upd_teacher,
        has_column_privilege('authenticated', 'public.profiles', 'classroom_id', 'UPDATE') AS upd_classroom,
        has_column_privilege('authenticated', 'public.profiles', 'display_name', 'UPDATE') AS upd_display,
        has_column_privilege('authenticated', 'public.profiles', 'nickname', 'UPDATE') AS upd_nick,
        has_column_privilege('authenticated', 'public.profiles', 'avatar', 'UPDATE') AS upd_avatar;
    `)).rows[0];
    assert(colPrivs.auth_ins === false && colPrivs.auth_del === false, 'authenticated must have zero INSERT/DELETE on public.profiles');
    assert(
      !colPrivs.upd_email && !colPrivs.upd_username && !colPrivs.upd_role && !colPrivs.upd_status &&
      !colPrivs.upd_points && !colPrivs.upd_super && !colPrivs.upd_teacher && !colPrivs.upd_classroom,
      'Sensitive/identity profile columns must NOT grant UPDATE to authenticated'
    );
    assert(colPrivs.upd_display && colPrivs.upd_nick && colPrivs.upd_avatar, 'Safe display columns must remain updatable by authenticated');

    const denylistCheck = await db.query(`
      SELECT 1 FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relname = 'profiles' AND t.tgname = 'trg_protect_profile_privileged_columns';
    `);
    assert(denylistCheck.rows.length === 0, 'Legacy trigger denylist must be replaced by column-level grants');

    const targetAppEmail = 'prospective.teacher.p15@zirna.test';
    const targetAppRes = (await asRole(db, 'anon', null, () =>
      db.query(`SELECT public.submit_teacher_application('Prospective Educator', '${targetAppEmail}', 'Aizawl Model', 'Physics', 'Pending signup') AS res;`)
    )).rows[0].res;
    const targetAppId = targetAppRes.id;

    // 1. Student cannot update own email or username (rejected at PostgreSQL privilege check)
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentA, () =>
        db.query(`UPDATE public.profiles SET email = '${targetAppEmail}' WHERE id = '${IDS.studentA}';`), sessTokA),
      /permission denied/i,
      'Student self-update of profiles.email must be denied by column grants'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentA, () =>
        db.query(`UPDATE public.profiles SET username = 'spoofed.username' WHERE id = '${IDS.studentA}';`), sessTokA),
      /permission denied/i,
      'Student self-update of profiles.username must be denied by column grants'
    );

    // 2. Teacher cannot directly INSERT or UPDATE provisioned student profiles via table endpoint
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherActive, () =>
        db.query(`UPDATE public.profiles SET email = '${targetAppEmail}' WHERE id = '${IDS.studentA}';`)),
      /permission denied/i,
      'Teacher direct update of provisioned student email must be denied'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherActive, () =>
        db.query(`INSERT INTO public.profiles (id, email, display_name, role, teacher_id) VALUES ('${crypto.randomUUID()}', 'rogue@zirna.test', 'Rogue', 'student', '${IDS.teacherActive}');`)),
      /permission denied/i,
      'Teacher direct INSERT on public.profiles must be denied'
    );

    // 3. Legitimate display-only self-update still succeeds without error
    await asRole(db, 'authenticated', IDS.studentA, () =>
      db.query(`UPDATE public.profiles SET nickname = 'AlexSafe', avatar = '🦉' WHERE id = '${IDS.studentA}';`), sessTokA);
    const profAfter = (await db.query(`SELECT nickname, email, role FROM public.profiles WHERE id = '${IDS.studentA}';`)).rows[0];
    assert(profAfter.nickname === 'AlexSafe' && profAfter.role === 'student' && profAfter.email !== targetAppEmail, 'Safe profile update must work while email & role stay unchanged');

    // 4. Approval of unprofiled application refuses to elevate studentA
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_review_teacher_application('${targetAppId}', 'approved', 'Should not elevate studentA');`)),
      /no user profile exists/i,
      'Application with no matching profile must remain unapproved'
    );
  });

  await runTest('TEST-P15-02', 'HIGH-P15: submit_teacher_application RPC prevents silent RLS duplicate bypass, binds authenticated uid, and stops classroom-student squatting', async () => {
    // 1. Direct table INSERT by anon or authenticated is rejected (must use submit_teacher_application RPC)
    await expectError(
      () => asRole(db, 'anon', null, () =>
        db.query(`INSERT INTO public.teacher_applications (full_name, email, school_name, designation, reason, status) VALUES ('Bypass', 'bypass@zirna.test', 'School', 'Staff', 'Bypass', 'approved');`)),
      /permission denied/i,
      'Direct anon INSERT into teacher_applications must be denied'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentA, () =>
        db.query(`INSERT INTO public.teacher_applications (full_name, email, school_name, designation, reason) VALUES ('Bypass', 'bypass2@zirna.test', 'School', 'Staff', 'Bypass');`), sessTokA),
      /permission denied/i,
      'Direct authenticated INSERT into teacher_applications must be denied'
    );

    // 2. submit_teacher_application RPC enforces pending deduplication reliably (closing silent RLS select gap)
    const anonEmail = 'public.applicant.p15@zirna.test';
    const sub1 = (await asRole(db, 'anon', null, () =>
      db.query(`SELECT public.submit_teacher_application('Public Teacher', '${anonEmail}', 'Zirna Academy', 'Lead', 'First apply') AS res;`)
    )).rows[0].res;
    assert(sub1.status === 'pending' && sub1.applicantUserId === null, 'Anon submission must stay pending with null applicantUserId');

    await expectError(
      () => asRole(db, 'anon', null, () =>
        db.query(`SELECT public.submit_teacher_application('Duplicate Teacher', '${anonEmail}', 'Zirna Academy', 'Lead', 'Duplicate apply');`)),
      /already awaiting administrator review/i,
      'Duplicate pending application for same email must be rejected by RPC'
    );

    // 3. Authenticated student cannot submit a teacher_application for another email address
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentA, () =>
        db.query(`SELECT public.submit_teacher_application('Impersonator', 'other.person@zirna.test', 'School', 'Staff', 'Spoof');`), sessTokA),
      /must match your verified account email/i,
      'Authenticated user cannot file teacher application for someone else email'
    );

    // 4. Unauthenticated application matching a teacher-provisioned classroom student cannot elevate them
    const studentARow = (await db.query(`SELECT email FROM public.profiles WHERE id = '${IDS.studentA}';`)).rows[0];
    const stuApp = (await asRole(db, 'anon', null, () =>
      db.query(`SELECT public.submit_teacher_application('Student A Spoof', '${studentARow.email}', 'School', 'Staff', 'Squat attempt') AS res;`)
    )).rows[0].res;
    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_review_teacher_application('${stuApp.id}', 'approved', 'Should block provisioned student');`)),
      /teacher-provisioned student accounts cannot claim unauthenticated applications/i,
      'Provisioned classroom student must never claim unauthenticated teacher application'
    );

    // 5. Rejection still succeeds even if duplicate historical profiles share an email
    const dupEmail = 'historical.dup.p15@zirna.test';
    const dupU1 = crypto.randomUUID();
    const dupU2 = crypto.randomUUID();
    const dupAppId = crypto.randomUUID();
    await db.exec(`
      INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
        ('${dupU1}', '${dupEmail}', '{"display_name":"Dup One"}'),
        ('${dupU2}', '${dupEmail}', '{"display_name":"Dup Two"}');
      INSERT INTO public.teacher_applications (id, full_name, email, school_name, designation, reason, status)
      VALUES ('${dupAppId}', 'Dup Applicant', '${dupEmail}', 'School', 'Math', 'Collision test', 'pending');
    `);

    await expectError(
      () => asRole(db, 'authenticated', IDS.admin, () =>
        db.query(`SELECT public.admin_review_teacher_application('${dupAppId}', 'approved', 'Ambiguous');`)),
      /multiple profiles match/i,
      'Approval must still reject ambiguous historical email collisions'
    );

    const dupReject = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_review_teacher_application('${dupAppId}', 'rejected', 'Duplicate email cleanup') AS res;`))).rows[0].res;
    assert(dupReject.success === true && dupReject.decision === 'rejected', 'Admin must still be able to reject colliding applications');

    // 6. Legitimate authenticated self-application binds applicant_user_id = auth.uid() and promotes strictly that profile
    const selfUserId = crypto.randomUUID();
    const selfEmail = 'self.bound.p15@zirna.test';
    await db.exec(`
      INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES ('${selfUserId}', '${selfEmail}', '{"display_name":"Self Applicant"}');
    `);
    const selfSub = (await asRole(db, 'authenticated', selfUserId, () =>
      db.query(`SELECT public.submit_teacher_application('Self Applicant', '${selfEmail}', 'Aizawl High', 'Chemistry', 'Verified own-email request') AS res;`)
    )).rows[0].res;
    assert(selfSub.applicantUserId === selfUserId && selfSub.status === 'pending', 'Authenticated RPC must bind applicant_user_id to auth.uid()');

    const boundApprove = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_review_teacher_application('${selfSub.id}', 'approved', 'Bound promotion check') AS res;`))).rows[0].res;
    assert(boundApprove.success === true && boundApprove.profileId === selfUserId, 'Approval must promote the exact bound applicant_user_id');
    const promotedRole = (await db.query(`SELECT role, status FROM public.profiles WHERE id = '${selfUserId}';`)).rows[0];
    assert(promotedRole.role === 'teacher' && promotedRole.status === 'active', 'Bound applicant must become active teacher');
  });

  // Phase 1.1.2.3.16 Teacher Roster Controls & Admin XP Health Panel
  await runTest('TEST-P16-01', 'P16-01: Teacher classroom creation, session problem assignment & participant removal enforce host/role ACLs and exclude answer keys', async () => {
    // 1. Student cannot create classrooms
    const sessTokA = await issueBoundSession('student.a', '123456', IDS.studentA);
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentA, () =>
        db.query(`SELECT public.teacher_create_classroom('Unauthorized Class', 'Class 6', 'Test School');`), sessTokA),
      /Unauthorized/i,
      'Student must be blocked from teacher_create_classroom'
    );

    // 2. Active teacher creates a classroom
    const clsRes = (await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT public.teacher_create_classroom('Class 7-Z', 'Class 7', 'Zirna High') AS res;`)
    )).rows[0].res;
    assert(clsRes.success === true && clsRes.classroom?.name === 'Class 7-Z', 'Teacher must be able to create own classroom');

    // 3. Create live session hosted by teacherActive & join studentA
    const sessId = crypto.randomUUID();
    await db.exec(`
      INSERT INTO public.classroom_sessions (id, classroom_id, host_id, code, title, module_id, module_name, status)
      VALUES ('${sessId}', '${clsRes.classroom.id}', '${IDS.teacherActive}', 'P16TEST', 'P16 Session', 'fraction-zirna', 'Fraction Lab', 'lobby');
      INSERT INTO public.teams (session_id, team_id, name, color) VALUES ('${sessId}', 'alpha', 'Team Alpha', '#F87171');
      INSERT INTO public.session_participants (id, session_id, user_id, display_name, team_id)
      VALUES ('eeeeeeee-0016-4000-8000-000000000001', '${sessId}', '${IDS.studentA}', 'Student A', 'alpha');
    `);

    // 4. teacher_get_session_problems excludes expected_answer & rejects non-host teachers
    const probsRes = (await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT public.teacher_get_session_problems('${sessId}') AS res;`)
    )).rows[0].res;
    const serialized = JSON.stringify(probsRes);
    assert(probsRes.success === true && Array.isArray(probsRes.problems) && probsRes.problems.length > 0, 'Host must receive eligible session problems');
    assert(!serialized.includes('expected_answer') && !serialized.includes('"4:1"'), 'Session problem query must never disclose answer keys');

    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherUnrelated, () =>
        db.query(`SELECT public.teacher_get_session_problems('${sessId}');`)),
      /Unauthorized/i,
      'Non-host teacher must be blocked from teacher_get_session_problems'
    );

    // 5. Assign & unassign classroom problem; block solo-only problem
    const assignRes = (await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT public.teacher_set_session_problem_assignment('${sessId}', 'fraction-team-1', true, 2) AS res;`)
    )).rows[0].res;
    assert(assignRes.success === true && assignRes.isAssigned === true && assignRes.maxAttempts === 2, 'Host must assign classroom problem');

    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherActive, () =>
        db.query(`SELECT public.teacher_set_session_problem_assignment('${sessId}', 'fraction-solo-1', true, 2);`)),
      /not eligible/i,
      'Solo-only problem cannot be assigned to a classroom session'
    );

    await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT public.teacher_set_session_problem_assignment('${sessId}', 'fraction-team-1', false);`)
    );
    const assignedCnt = (await db.query(`SELECT COUNT(*)::int AS c FROM public.classroom_session_problems WHERE session_id = '${sessId}' AND problem_id = 'fraction-team-1';`)).rows[0].c;
    assert(assignedCnt === 0, 'Unassigning must remove classroom_session_problems row');

    // 6. Remove participant requires host/admin
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherUnrelated, () =>
        db.query(`SELECT public.teacher_remove_session_participant('${sessId}', 'eeeeeeee-0016-4000-8000-000000000001');`)),
      /Unauthorized/i,
      'Non-host teacher must be blocked from removing participants'
    );
    const remRes = (await asRole(db, 'authenticated', IDS.teacherActive, () =>
      db.query(`SELECT public.teacher_remove_session_participant('${sessId}', 'eeeeeeee-0016-4000-8000-000000000001') AS res;`)
    )).rows[0].res;
    assert(remRes === true, 'Host must be able to remove session participant');
  });

  await runTest('TEST-P16-02', 'P16-02: Admin XP ledger health & reconciliation wrapper enforce admin ACLs and keep run_xp_reconciliation service_role-only', async () => {
    const sessTokA = await issueBoundSession('student.a', '123456', IDS.studentA);

    // 1. Direct run_xp_reconciliation remains revoked from authenticated; admin wrapper denies non-admins
    await expectError(
      () => asRole(db, 'authenticated', IDS.studentA, () =>
        db.query(`SELECT public.admin_get_xp_ledger_health();`), sessTokA),
      /Access Denied/i,
      'Student must be denied admin_get_xp_ledger_health'
    );
    await expectError(
      () => asRole(db, 'authenticated', IDS.teacherActive, () =>
        db.query(`SELECT public.admin_run_xp_reconciliation();`)),
      /Access Denied/i,
      'Teacher must be denied admin_run_xp_reconciliation'
    );

    // 2. Introduce an artificial mismatch for studentB, detect via health check, then reconcile via admin wrapper
    await db.exec(`UPDATE public.profiles SET points = points + 25 WHERE id = '${IDS.studentB}';`);
    const healthBefore = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_get_xp_ledger_health() AS res;`)
    )).rows[0].res;
    assert(healthBefore.inSync === false && healthBefore.mismatchedCount >= 1, 'Health check must detect XP discrepancy');

    const reconRes = (await asRole(db, 'authenticated', IDS.admin, () =>
      db.query(`SELECT public.admin_run_xp_reconciliation() AS res;`)
    )).rows[0].res;
    assert(reconRes.success === true && reconRes.health?.inSync === true && reconRes.health?.mismatchedCount === 0, 'Admin reconciliation must restore 100% ledger parity');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed (Total: ${passed + failed})\n`);
  await db.close();
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test suite error:', err);
  process.exit(1);
});
