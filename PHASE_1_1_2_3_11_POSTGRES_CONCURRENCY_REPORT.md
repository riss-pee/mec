# PHASE 1.1.2.3.11: POSTGRESQL CONCURRENCY REPORT
## 30-Test Multi-Connection Harness, Deterministic Barriers & Environment Audit

---

### 1. Multi-Connection Concurrency Test Architecture (`scripts/postgres-concurrency-tests.mjs`)

- **Three Independent TCP Connections:** `clientA`, `clientB`, and `clientMon` with distinct backend PIDs logged on every test run (`PID A`, `PID B`, `PID Mon`).
- **Bounded Timeouts:** `statement_timeout = '10000'` and `lock_timeout = '8000'` across all clients with unconditional `ROLLBACK` + `RESET ROLE` + JWT cleanup in `finally`.
- **Supabase JWT Authentication (`setAuthContext`):** Authenticates connections as real admin (`TEST_IDS.admin`), teacher host (`TEST_IDS.teacherActive`), or students (`TEST_IDS.studentA`, `TEST_IDS.studentB`) with bound `student_sessions.auth_session_id` and mandatory pre-RPC assertions (`SELECT auth.uid()`, `current_user`, `public.has_active_student_session()`).
- **Deterministic Barriers & Lock Telemetry:**
  - `waitForBackendLockWait()` observes actual `pg_stat_activity` (`wait_event_type = 'Lock'`) joined with ungranted `pg_locks` rows.
  - `PG-13` and `PG-14` use temporary test-only `AFTER INSERT ON public.xp_award_ledger` triggers (`_test_xp_window_barrier`, `_test_solo_xp_barrier`) paired with advisory lock `(9999, 13/14)` to pause deterministically inside the ledger-insert/profile-update window without modifying production behavior.

---

### 2. Full Inventory of 30 Multi-Connection PostgreSQL Concurrency Tests

- **Primitive Lock Serialization (`PG-01`–`PG-06`):** Session closure, assignment deletion, eligibility update (`FOR SHARE` vs `UPDATE`), participant deletion, duplicate attempt row lock, and ledger table lock.
- **Authenticated Attempt Issuance RPC Suite (`AI-01`–`AI-06`):** Single/dual `max_attempts`, post-failure retry + post-completion anti-replay, concurrent different activities, concurrent different students, and solo vs classroom isolation.
- **Authenticated Classroom Scoring Interleavings (`PG-07`–`PG-12`):** Lifecycle RPC, assignment deletion, eligibility change, host participant deletion, duplicate scoring RPCs, and `run_xp_reconciliation()` vs `submit_classroom_score()`.
- **Authorization-State Serialization (`AUTH-RC-01`–`AUTH-RC-06`):** Suspension and bound-session revocation before issuance, after issuance acquires `FOR SHARE`, and committed *while* issuance waits on `FOR SHARE`.
- **XP Window Barriers, Authorization & Issue/Completion Alignment (`PG-13`–`PG-18`):**
  - `PG-13`: Reconciliation vs classroom scoring in internal ledger->profile window (+ reverse).
  - `PG-14`: Reconciliation vs solo completion (`record_learning_activity()`) in internal ledger->profile window (+ reverse).
  - `PG-15`: Concurrent profile suspension vs issuance, solo completion, and classroom scoring.
  - `PG-16`: Concurrent student-session revocation vs issuance and solo completion.
  - `PG-17`: Concurrent student-session revocation vs classroom scoring.
  - `PG-18`: Concurrent activity eligibility update vs solo `record_learning_activity()` and `issue_learning_attempt()` proving eliminated lock inversion.

---

### 3. Execution Environment Audit

Executing `npm run test:concurrency:pg` (`logs/phase_1_1_2_3_11/test-concurrency-pg.log`):
- **Target Database:** `postgresql://postgres:postgres@localhost:5432/postgres`
- **TCP Port 5432:** `ECONNREFUSED` (PostgreSQL server offline in environment)
- **Docker Daemon:** Unavailable (`dockerDesktopLinuxEngine` named pipe absent)
- **Counts Reported:**
  - **Discovered:** 30
  - **Executed:** 0
  - **Passed:** 0
  - **Failed:** 0
  - **Skipped:** 0
  - **Blocked by Environment:** 30

*(Single-connection PGlite tests in `scripts/db-security-tests.mjs` — 88/88 passing — are strictly classified as sequential/functional tests and are NOT counted as concurrent tests.)*
