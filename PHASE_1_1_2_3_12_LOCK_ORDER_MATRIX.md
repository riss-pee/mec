# Zirna STEM Studio — Phase 1.1.2.3.12 Verified Lock-Order & Authorization Matrix

- **Verification Basis:** Direct inspection of `supabase/migrations/20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql`, PostgreSQL `pg_proc`/`pg_policy` introspection, and 30/30 real multi-connection PostgreSQL 16.16 execution (`PG-01`–`PG-18`, `AI-01`–`AI-06`, `AUTH-RC-01`–`AUTH-RC-06`).

---

## 1. Canonical Monotonic Resource Order (Verified Against Actual SQL & Live Execution)

1. **Classroom Context (`submit_classroom_score` uses `FOR UPDATE`; `issue_learning_attempt` uses `FOR SHARE`):**
   `classroom_sessions` -> `session_participants` -> `teams` -> `classroom_session_problems`
2. **Per-Round Advisory Issuance Lock (`issue_learning_attempt` classroom/solo & `record_learning_activity` solo):**
   `pg_advisory_xact_lock(md5(user:activity:session_or_solo:mode))` *(1-arg `bigint`)*
3. **Activity Definition Lock:**
   `classroom_problems` (`FOR SHARE`) *(verified acquired **before** `student_activity_attempts` across `issue_learning_attempt`, `submit_classroom_score`, and `record_learning_activity`)*
4. **Attempt Row Lock (Completion / Scoring):**
   `student_activity_attempts` (`FOR UPDATE`)
5. **XP Reconciliation Barrier (`(1001, 1)` two-arg advisory namespace):**
   - `run_xp_reconciliation()` acquires `pg_advisory_xact_lock(1001, 1)` (Exclusive) **first** before any table lock (`LOCK TABLE profiles IN SHARE ROW EXCLUSIVE MODE` -> `LOCK TABLE xp_award_ledger IN SHARE ROW EXCLUSIVE MODE`).
   - `submit_classroom_score()`, `record_learning_activity()`, and `admin_adjust_student_xp()` acquire `pg_advisory_xact_lock_shared(1001, 1)` (Shared) prior to locking `profiles` and ledger mutations.
6. **Account Authorization Lock:**
   `profiles` (`FOR SHARE` in `issue_learning_attempt`; `FOR UPDATE` in `submit_classroom_score`, `record_learning_activity`, `admin_adjust_student_xp`, `admin_update_user_status`)
7. **Bound Session Authorization Lock:**
   `student_sessions` (`FOR SHARE` on `student_id = v_user_id AND auth_session_id = v_jwt_session_id`, validating `revoked_at IS NULL` and `expires_at > clock_timestamp()`)
8. **Savepoint Ledger-First Atomic Writes:**
   `INSERT INTO xp_award_ledger ...` -> `UPDATE student_activity_attempts` -> `UPDATE profiles.points` -> `INSERT learning_activity` (+ classroom score/team/participant stats).

## 2. Verified Function Volatility & ACL Snapshot (PostgreSQL 16.16)

| Function | Volatility | Security Definer | Observed PostgreSQL `proacl` |
|---|---|---|---|
| `has_active_student_session(uuid)` | `v` (`VOLATILE`, `clock_timestamp()`) | `true` | `{postgres=X/postgres,authenticated=X/postgres}` |
| `issue_learning_attempt(...)` | `v` | `true` | `{postgres=X/postgres,authenticated=X/postgres}` |
| `submit_classroom_score(...)` | `v` | `true` | `{postgres=X/postgres,authenticated=X/postgres}` |
| `record_learning_activity(...)` | `v` | `true` | `{postgres=X/postgres,authenticated=X/postgres}` |
| `run_xp_reconciliation(text)` | `v` | `true` | `{postgres=X/postgres,service_role=X/postgres}` |
| `admin_adjust_student_xp(...)` | `v` | `true` | `{postgres=X/postgres,authenticated=X/postgres}` |
| `admin_update_user_status(...)` | `v` | `true` | `{=X/postgres,postgres=X/postgres,authenticated=X/postgres}` *(guarded internally by `IF NOT public.is_admin()`; pre-existing ACL from prior migration)* |
| `revoke_my_current_student_session()` | `v` | `true` | `{postgres=X/postgres,authenticated=X/postgres}` |
| `revoke_all_my_student_sessions()` | `v` | `true` | `{postgres=X/postgres,authenticated=X/postgres}` |
| `revoke_student_session(text)` | `v` | `true` | `{postgres=X/postgres,service_role=X/postgres}` |
