# PHASE 1.1.2.3.10: ATTEMPT ISSUANCE VALIDATION & LOCK ORDER REPORT
## Corrected `issue_learning_attempt()` Execution Order, Edge Cases & Clock Refresh

---

### 1. Lock-Order Correction in `issue_learning_attempt()`

In Phase 1.1.2.3.9, `issue_learning_attempt()` executed `SELECT ... FROM public.classroom_problems ... FOR SHARE` before acquiring `classroom_sessions FOR SHARE`, reversing the documented session-before-activity lock order.

Migration `20261127000000_phase_1_1_2_3_10_attempt_issuance_lock_order_and_reconciliation.sql` corrects this in executable SQL:

#### A. Preliminary Non-Locking Discovery Check
- Performs a plain MVCC `SELECT id, module_id, eligibility_mode INTO v_prob_prelim FROM public.classroom_problems WHERE ...;` with **zero row locks** (`TEST-IS-13` verifies no `FOR SHARE`/`FOR UPDATE` appears prior to `classroom_sessions`).
- Rejects unregistered activities and mode-incompatible requests immediately without holding any row locks.

#### B. Classroom Mode Authoritative Lock Sequence
1. **Tier 1 — `public.classroom_sessions` (`FOR SHARE`):** Verifies session exists, `status = 'active'`, and `module_id = v_clean_module`. Blocks concurrent `update_classroom_session_lifecycle()` (`FOR UPDATE`) and ensures closed sessions reject issuance.
2. **Tier 2 — `public.session_participants` (`FOR SHARE`):** Verifies caller is an active participant in `p_session_id`. Serializes against host/admin `DELETE FROM session_participants`.
3. **Tier 4 — `public.classroom_session_problems` (`FOR SHARE`):** Verifies assignment exists and consistent module metadata. Serializes against assignment deletion/limit updates.
4. **Tier 5a — Advisory Issuance Lock:** `PERFORM pg_advisory_xact_lock(('x' || substr(md5(v_user_id::text || ':' || v_clean_activity || ':' || p_session_id::text || ':' || v_clean_mode), 1, 16))::bit(64)::bigint);` Held until `COMMIT`/`ROLLBACK`.
5. **Tier 6 — `public.classroom_problems` (`FOR SHARE`):** Authoritative repeat lookup under lock, revalidating registration, fail-closed `eligibility_mode IN ('solo','classroom','both')`, classroom compatibility (`eligibility_mode != 'solo'`), and module match against both session and assignment.
6. **Post-lock Student Revalidation & Level 5b Attempt Mutations:** Re-checks active student `profiles` status and `has_active_student_session(v_user_id)` (non-locking), refreshes `v_now := clock_timestamp()`, expires stale issued attempts, rejects `'completed'` rounds (anti-replay), idempotently returns any active unexpired `'issued'` attempt, enforces `max_attempts`, and inserts new attempt with `issued_at = v_now` and `expires_at = v_now + ttl`.

#### C. Solo Mode Authoritative Lock Sequence
1. **Tier 5a — Advisory Issuance Lock:** Keyed strictly to `(user_id, activity_id, 'solo', 'solo')`.
2. **Tier 6 — `public.classroom_problems` (`FOR SHARE`):** Authoritative repeat lookup & eligibility validation (`eligibility_mode != 'classroom'`).
3. **Post-lock Student Revalidation & Attempt Mutations:** Refreshes `v_now := clock_timestamp()`, expires stale rows, enforces anti-replay/idempotency/`max_attempts`, and inserts attempt.

---

### 2. Validation Edge Cases Enforced

Verified by `TEST-IS-01` through `TEST-IS-13` in `scripts/db-security-tests.mjs`:
- `p_mode IS NULL` or not in `('solo', 'classroom')` -> Rejected (`TEST-IS-10`).
- `p_module_id IS NULL` or whitespace -> Rejected (`TEST-IS-10`).
- `p_activity_id IS NULL` or whitespace -> Rejected (`TEST-IS-10`).
- `p_session_id IS NULL` or nonexistent UUID in `'classroom'` mode -> Rejected (`TEST-IS-10`).
- Non-null `p_session_id` in `'solo'` mode -> Rejected (`TEST-CA-01`, `TEST-EM-01`).
- Unregistered activity / module mismatch -> Rejected.
- Missing assignment (`TEST-IS-02`) / closed session (`TEST-IS-01`) / removed participant -> Rejected.
- Suspended student profile (`TEST-IS-04`) / revoked student session (`TEST-IS-05`) -> Rejected.
- Post-lock `v_now := clock_timestamp()` ensures `issued_at` and `expires_at` reflect issuance time after lock acquisition, not blocked wait-start `now()` (`TEST-IS-12`).
