# PHASE 1.1.2.3.11: AUTHORIZATION-STATE SERIALIZATION REPORT
## Profile Suspension & Student-Session Revocation Locking Across Issuance, Scoring & Completion

---

### 1. Vulnerabilities Fixed

In Phase 1.1.2.3.10:
- `issue_learning_attempt()` checked `profiles.status` via a non-locking snapshot read. A concurrent `admin_update_user_status(student_id, 'suspended')` could commit in the gap before attempt insertion.
- `has_active_student_session()` was marked `STABLE` using transaction-start `now()`, allowing repeated calls in an outer RPC statement to observe stale pre-revocation snapshots, and no RPC locked the matching `student_sessions` row.

---

### 2. Implemented Authorization-State Protocol (`20261127010000`)

#### A. `public.has_active_student_session(UUID)`
- Changed function volatility from `STABLE` to **`VOLATILE`** and timestamp source from `now()` to **`clock_timestamp()`**.
- Preserves native `current_jwt_session_id()` binding (`request.jwt.claims->>'session_id'`).

#### B. Suspension & Revocation Paths
- `public.admin_update_user_status(p_user_id, p_new_status, p_reason)`:
  1. Explicitly acquires `SELECT status, display_name FROM public.profiles WHERE id = p_user_id FOR UPDATE;`.
  2. Updates `profiles.status` (`updated_at = clock_timestamp()`).
  3. Revokes open `student_sessions` (`revoked_at = clock_timestamp()`).
- `revoke_my_current_student_session()`, `revoke_all_my_student_sessions()`, and `revoke_student_session()`:
  - Stamp `revoked_at = clock_timestamp()` under exclusive tuple update lock on `student_sessions`.

#### C. Authoritative Row Locks Inside All Three Student RPCs
- `issue_learning_attempt()` acquires `public.profiles FOR SHARE` -> `public.student_sessions FOR SHARE` (matching exact bound `auth_session_id`) **after** classroom/problem/advisory locks and **before** mutating `student_activity_attempts`.
- `submit_classroom_score()` and `record_learning_activity()` acquire `public.profiles FOR UPDATE` -> `public.student_sessions FOR SHARE` (matching exact bound `auth_session_id`) **before** any XP ledger or attempt mutation writes.
- Under PostgreSQL Read Committed semantics (`EvalPlanQual`), if issuance, scoring, or completion blocks on `profiles FOR SHARE` or `student_sessions FOR SHARE` while an admin suspends or a student revokes in an open transaction, once the suspension/revocation commits, `FOR SHARE` automatically **re-fetches the committed updated tuple**, detects `status != 'active'` or `revoked_at IS NOT NULL` (or `expires_at <= clock_timestamp()`), and immediately aborts without issuing attempts or awarding XP.

---

### 3. Verification Coverage (`AUTH-RC-01`–`AUTH-RC-06`, `PG-15`–`PG-17`, `TEST-AUTH-01`–`02`)

| Test ID | Harness | Verified Behavior |
| :--- | :--- | :--- |
| **`TEST-AUTH-01` / `02`** | `db-security-tests.mjs` (PGlite sequential) | Committed suspension/revocation blocks issuance, solo completion, and classroom scoring; verifies `has_active_student_session` `provolatile = 'v'`. |
| **`AUTH-RC-01`** | `postgres-concurrency-tests.mjs` | Admin suspends first -> issuance immediately rejects with 0 new attempts. |
| **`AUTH-RC-02`** | `postgres-concurrency-tests.mjs` | Issuance holds `profiles FOR SHARE` first -> concurrent suspension waits in `pg_locks` until issuance commits. |
| **`AUTH-RC-03`** | `postgres-concurrency-tests.mjs` | Admin holds `profiles FOR UPDATE` -> issuance starts & waits on `profiles FOR SHARE` -> suspension commits -> issuance re-fetches `'suspended'` and rejects with 0 new attempts. |
| **`AUTH-RC-04`** | `postgres-concurrency-tests.mjs` | Bound session revoked first -> issuance immediately rejects. |
| **`AUTH-RC-05`** | `postgres-concurrency-tests.mjs` | Issuance holds `student_sessions FOR SHARE` first -> revocation waits in `pg_locks` until issuance commits. |
| **`AUTH-RC-06`** | `postgres-concurrency-tests.mjs` | Uncommitted revocation holds `student_sessions` row lock -> issuance waits on `student_sessions FOR SHARE` -> revocation commits -> issuance re-fetches `revoked_at` and rejects. |
| **`PG-15` / `PG-16` / `PG-17`** | `postgres-concurrency-tests.mjs` | Concurrent suspension & revocation against `submit_classroom_score()` and `record_learning_activity()` serialization and rejection. |
