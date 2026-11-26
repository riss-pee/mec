# PHASE 1.1.2.3.9: ATTEMPT ISSUANCE SERIALIZATION REPORT
## Advisory Transaction Locking, Collision Analysis & Lifecycle Invariants

---

### 1. The Concurrency Problem in Prior Implementations

In Phase 1.1.2.3.8, removing the broad `profiles FOR UPDATE` lock in `issue_learning_attempt()` successfully resolved scoring deadlocks. However, it left attempt issuance without serialization:
- If a student triggered rapid concurrent requests (e.g. double-click on activity launch or dual browser tabs), both transactions could simultaneously execute:
  `SELECT COUNT(*) INTO v_attempt_count FROM student_activity_attempts ...;`
- Both would observe `v_attempt_count = 0` (or below limit), pass the limit check, and insert two active attempts with `attempt_number = 1`.
- This violated:
  1. The single-active-attempt invariant.
  2. The strict `max_attempts` ceiling under concurrent execution.
  3. The monotonic `attempt_number` sequence.

---

### 2. The Solution: Narrow Per-Activity Advisory Transaction Locking

Instead of re-introducing a broad table or profile lock, Phase 1.1.2.3.9 implements a transaction-safe advisory lock using PostgreSQL's native `pg_advisory_xact_lock(bigint)`:

```sql
v_lock_key := ('x' || substr(md5(v_user_id::text || ':' || v_clean_activity || ':' || COALESCE(p_session_id::text, 'solo') || ':' || v_clean_mode), 1, 16))::bit(64)::bigint;
PERFORM pg_advisory_xact_lock(v_lock_key);
```

#### Properties & Lifecycle:
- **Scope & Granularity:** The lock is keyed strictly to the 4-tuple `(student_id, activity_id, session_id_or_solo, mode)`.
- **Keyspace:** The 64-bit integer keyspace ($2^{64} \approx 1.84 \times 10^{19}$) ensures an infinitesimal collision probability across active attempts.
- **Transaction Lifespan:** Because it is an `xact` advisory lock, it is automatically released when the transaction terminates via `COMMIT` or `ROLLBACK` (even if an unexpected exception occurs).
- **Concurrency Isolation:**
  - Student A requesting Activity 1 does not block Student B requesting Activity 1.
  - Student A requesting Activity 1 does not block Student A requesting Activity 2.
  - Solo mode and classroom mode requests for the same activity use distinct keys and do not block each other.

---

### 3. Execution Sequence Inside `issue_learning_attempt()`

```
[Client Request: issue_learning_attempt(module, activity, mode, sessionId)]
       |
       v
[Snapshot Check: Student Active Status & Active Session Token]
       |
       v
[Level 6: Lock classroom_problems FOR SHARE]
       |
       v
[Mode Eligibility Validation: Mode Contract & Compatibility]
       |
       v
[Classroom Mode Branch]:
  +---> Level 1: Lock classroom_sessions FOR SHARE
  +---> Level 2: Lock session_participants FOR SHARE
  +---> Level 4: Lock classroom_session_problems FOR SHARE
       |
       v
[Level 5: Acquire Per-Activity pg_advisory_xact_lock(key)]
       |
       +---> Expire stale issued attempts (status = 'expired')
       +---> Anti-replay check: Return error if completed attempt exists
       +---> Idempotent check: If active unexpired attempt exists, return it!
       +---> Count previous attempts: SELECT COUNT(*) FROM student_activity_attempts ...
       +---> Verify v_attempt_count < v_max_attempts
       +---> INSERT INTO student_activity_attempts (attempt_number = v_attempt_count + 1)
       |
       v
[COMMIT: Lock Released Automatically; Return Attempt Metadata]
```

---

### 4. Empirical Test Verification

The issuance architecture was validated across 9 dedicated regression tests in `scripts/db-security-tests.mjs`:
- `TEST-IS-01`: Session closure before issuance rejects attempt issuance.
- `TEST-IS-02`: Assignment removal before issuance rejects attempt issuance.
- `TEST-IS-03`: Incompatible eligibility mode rejects issuance in both directions.
- `TEST-IS-04`: Suspended student account rejects attempt issuance.
- `TEST-IS-05`: Revoked student session rejects attempt issuance.
- `TEST-IS-06`: Repeated issuance returns existing active attempt idempotently (exactly 1 row created).
- `TEST-IS-07`: Serialized attempt_number increment across sequential attempts (1 -> 2).
- `TEST-IS-08`: Maximum attempt limit strictly blocks issuance once limit is reached.
- `TEST-IS-09`: Per-activity advisory lock keys verified distinct across students, activities, and modes.
