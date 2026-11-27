# Zirna STEM Studio — Phase 1.1.2.3.12 Real PostgreSQL Concurrency Report

- **Verification Target:** Phase 1.1.2.3.11 remediation on branch `audit/phase-1` (no architectural rewrites; no migration edits required).
- **Environment Used (Disposable Isolated Container):**
  - **Container:** `zirna-pg-test` (`postgres:16-alpine`), removed after verification (production untouched; host container `awmpui-care-db` untouched).
  - **PostgreSQL Version:** `PostgreSQL 16.16 on x86_64-pc-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit`
  - **Extensions Installed:** `pgcrypto` `1.3`, `uuid-ossp` `1.1`
  - **Supabase Shims:** Roles `anon`, `authenticated`, `service_role`; schemas `auth` (`auth.users`, `auth.uid()`, `auth.role()`) and `realtime` (`realtime.messages`, `realtime.topic()`) + PostgREST grants/RLS parity.
  - **Database URL (Redacted):** `postgresql://postgres:***@127.0.0.1:55432/postgres`
  - **Test Database Identity:** `postgres`
  - **Migrations Applied:** All **22 / 22** files in `supabase/migrations/` (`20261113000000` through `20261127010000`) applied chronologically with zero errors (`logs/phase_1_1_2_3_12/pg-bootstrap.log`).

---

## 1. Execution Summary (`npm run test:concurrency:pg`)

Raw log: `logs/phase_1_1_2_3_12/test-concurrency-pg.log` (Backend PIDs: Connection A=`63`, Connection B=`64`, Monitor=`65`).

- **Discovered:** `30`
- **Executed:** `30`
- **Passed:** `30`
- **Failed:** `0`
- **Skipped:** `0`
- **Blocked by Environment:** `0`

### Test-by-Test Inventory (All 30 Executed & Passing on Real PostgreSQL 16)

- **Primitive Lock Serialization (`PG-01`–`PG-06`):** `6 / 6` PASS
- **Authenticated Attempt Issuance (`AI-01`–`AI-06`):** `6 / 6` PASS (`pg_advisory_xact_lock`, `max_attempts`, mode/student/activity isolation)
- **Authenticated Classroom Scoring vs Contention (`PG-07`–`PG-12`):** `6 / 6` PASS (`update_classroom_session_lifecycle`, assignment removal, `both -> solo` eligibility change, participant removal, duplicate submission, `run_xp_reconciliation`)
- **Authorization-State Serialization (`AUTH-RC-01`–`AUTH-RC-06`):** `6 / 6` PASS (bidirectional suspension vs issuance on `profiles FOR SHARE` + bidirectional revocation vs issuance on `student_sessions FOR SHARE`, confirming Read Committed re-fetch rejects committed suspension/revocation with zero attempts created)
- **XP Window Barriers, Authorization & Issue/Completion Alignment (`PG-13`–`PG-18`):** `6 / 6` PASS

---

## 2. Specific Verification & Test Corrections Applied in Phase 1.1.2.3.12

1. **Real-PG Execution Defects Uncovered & Fixed in `scripts/postgres-concurrency-tests.mjs` (Test Harness Only — Production SQL Passed Unmodified):**
   - **`PG-09` & `PG-10`:** Added missing `UPDATE classroom_session_problems SET max_attempts = 3` before multi-attempt rounds (since `create_classroom_session` initializes `max_attempts = 1`), added strict `att1`/`att2` issuance assertions so NULL attempt IDs cannot mask missing lock waits, and cleaned up FK-referencing `classroom_score_submissions` before deleting `PG-09` test attempts.
   - **`PG-15`:** Replaced sequential-only solo post-suspension check with **Part 1 (concurrent classroom scoring vs `admin_update_user_status`)**, sequential post-suspension solo rejection check, and **Part 2 (genuine concurrent solo `record_learning_activity()` vs `admin_update_user_status` verified via `waitForBackendLockWait` on `profiles`)**; asserted zero ledger rows, unchanged `profiles.points`, and unmodified `status = 'issued'` (`initial status` corrected from `'active'` to `'issued'`).
   - **`PG-18`:** Retained both directions of concurrent `record_learning_activity()` vs eligibility update AND added **Part 1A/1B genuine concurrent `issue_learning_attempt('solo')` vs `UPDATE classroom_problems SET eligibility_mode = 'classroom'`** (verifying `pg_locks` wait on `classroom_problems FOR SHARE`, zero leaked attempts upon rejection, and clean reverse lock release).
2. **Deterministic Trigger Window Verification (`PG-13`, `PG-14`):**
   - `PG-13` (classroom) and `PG-14` (solo) paused inside `trg_test_xp_window_barrier` / `trg_test_solo_xp_barrier` right after `INSERT INTO xp_award_ledger` and before `UPDATE profiles`, confirmed `run_xp_reconciliation()` entered `pg_locks` wait on `(1001, 1)`, released the barrier, verified reverse reconciliation-first ordering, and confirmed `profiles.points = SUM(xp_award_ledger.xp_awarded)` across all students.
3. **Post-Suite Database Invariant Checks:**
   - Confirmed `0` remaining `_test_*` / `barrier` functions or triggers in `pg_proc`/`pg_trigger`.
   - Confirmed `0` students with `profiles.points != SUM(xp_award_ledger.xp_awarded)`.
   - Confirmed `has_active_student_session` volatility `v` (`VOLATILE`) and `SECURITY DEFINER`.
