# PHASE 1.1.2.3.10: POSTGRESQL CONCURRENCY REPORT
## Authenticated Multi-Connection Harness, True Concurrent RPC Tests & Environment Audit

---

### 1. Harness Architecture & Authentication Context (`scripts/postgres-concurrency-tests.mjs`)

To ensure tests never rely on bypasses or unauthenticated queries:
- **Three Independent `pg.Client` Sockets (`clientA`, `clientB`, `clientMon`):**
  - Distinct PostgreSQL backend PIDs (`SELECT pg_backend_pid()`).
  - Bounded `statement_timeout = '10000'` and `lock_timeout = '8000'` prevent hung suites.
  - Strict `try / finally` rollback and `resetAuthContext()` cleanup on every connection after every test.
- **Supabase JWT Auth Helper (`setAuthContext`):**
  - Switches database role via `SET ROLE authenticated` (or `service_role` only where production privileges require `service_role`, e.g., assignment deletion / eligibility configuration / `run_xp_reconciliation()`).
  - Populates `request.jwt.claim.sub`, `request.jwt.claim.role`, and `request.jwt.claims` (including bound `session_id` from `issue_student_session()` + `bind_student_auth_session()`).
  - **Mandatory Precondition Assertion:** Verifies `SELECT auth.uid(), current_user` AND `SELECT public.has_active_student_session(userId)` before running protected RPCs, failing immediately on any mismatch.
- **Lock-Wait Telemetry (`waitForBackendLockWait`):**
  - Uses `clientMon` to poll `pg_stat_activity` (`wait_event_type = 'Lock'`) joined with `pg_locks` (`NOT granted`), verifying genuine kernel-level PostgreSQL blocking (including `locktype = 'advisory'` in `AI-01`).

---

### 2. Discovered Multi-Connection Concurrency Tests (18 Tests)

1. **Primitive Row & Table Lock Serialization (`PG-01`–`PG-06`):**
   - `PG-01`: `classroom_sessions FOR UPDATE` vs `status = 'completed'` update.
   - `PG-02`: `classroom_session_problems FOR UPDATE` vs `DELETE`.
   - `PG-03`: `classroom_problems FOR SHARE` vs `eligibility_mode` update (`FOR NO KEY UPDATE`).
   - `PG-04`: `session_participants FOR UPDATE` vs `DELETE`.
   - `PG-05`: `student_activity_attempts FOR UPDATE` duplicate status transition.
   - `PG-06`: `LOCK TABLE xp_award_ledger IN SHARE ROW EXCLUSIVE MODE` vs `INSERT`.

2. **Authenticated Attempt-Issuance Concurrent RPC Suite (`AI-01`–`AI-06`):**
   - `AI-01`: Same student/activity/session, `max_attempts = 1` — verifies `pg_advisory_xact_lock` wait in `pg_locks` + simultaneous `Promise.all` creates 1 row and returns identical `attemptId`.
   - `AI-02`: Same student/activity/session, `max_attempts = 2` — asserts exact attempt row counts (1 then 2) and exact returned `attemptId`s across Round 1 and post-failure Round 2.
   - `AI-03`: One failed attempt (`max_attempts = 2`) — two concurrent requests create exact 1 new attempt (`attemptNumber = 2`), plus verified anti-replay rejection after completion.
   - `AI-04`: Two different activities (`fraction-team-1`, `fraction-team-2`) for the same authenticated student — verifies second RPC completes immediately while Connection A still holds its advisory lock uncommitted.
   - `AI-05`: Two different authenticated students (`studentA`, `studentB`) on the same session/activity — verifies isolated per-student advisory locks proceed without blocking.
   - `AI-06`: Solo vs classroom separation — verifies concurrent solo issuance on a `'both'` activity completes while classroom issuance holds its advisory + session locks, plus mode boundary checks.

3. **Authenticated Concurrent Application RPC Suite (`PG-07`–`PG-12`):**
   - `PG-07`: Teacher-authenticated `update_classroom_session_lifecycle()` vs student-authenticated `submit_classroom_score()` in both interleavings (`pg_locks` wait proof).
   - `PG-08`: Assignment deletion vs student-authenticated `submit_classroom_score()` in both interleavings.
   - `PG-09`: Eligibility mutation (`'both'` -> `'solo'`) vs student-authenticated `submit_classroom_score()` in both interleavings.
   - `PG-10`: Teacher host `DELETE FROM session_participants` vs student-authenticated `submit_classroom_score()` in both interleavings.
   - `PG-11`: Duplicate student-authenticated `submit_classroom_score()` calls for same `attemptId` with different `submissionId`s (`pg_locks` wait + `Promise.all` race -> 1 winner, 1 submission/ledger row).
   - `PG-12`: Actual `public.run_xp_reconciliation()` procedure (`service_role`) vs student-authenticated `submit_classroom_score()` in both interleavings (no manual table-lock substitution; final profile/ledger parity check).

*(Note: Single-connection PGlite tests in `scripts/db-security-tests.mjs` are categorized strictly as Sequential/Single-Connection Authorization & Functional Verification Tests and are NEVER counted as concurrent PostgreSQL tests.)*

---

### 3. Execution Results & Environmental Audit

Execution of `npm run test:concurrency:pg`:
- **Target Database:** `postgresql://postgres:postgres@localhost:5432/postgres`
- **TCP Port 5432 Status:** Offline (`ECONNREFUSED`)
- **Docker Daemon:** Offline / unavailable (`dockerDesktopLinuxEngine` named pipe absent)
- **Counts Reported:**
  - **Discovered:** 18
  - **Executed:** 0
  - **Passed:** 0
  - **Failed:** 0
  - **Skipped:** 0
  - **Blocked by Environment:** 18
