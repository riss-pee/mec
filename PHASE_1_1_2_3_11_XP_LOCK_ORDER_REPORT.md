# PHASE 1.1.2.3.11: XP RECONCILIATION & SCORING LOCK-ORDER REPORT
## Eliminating Ledger/Profile Table-Lock Deadlocks Without Application-Wide Blocking

---

### 1. Analysis of the Prior Contention Hazard

In Phase 1.1.2.3.10:
- `run_xp_reconciliation()` acquired table-level `SHARE ROW EXCLUSIVE` locks in order:
  1. `LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE`
  2. `LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE`
- All XP writers (`submit_classroom_score()`, `record_learning_activity()`, `admin_adjust_student_xp()`) acquired `SELECT ... FROM public.profiles ... FOR UPDATE` (`ROW EXCLUSIVE` table lock + exclusive row lock) prior to entering their savepoint mutation block (`INSERT INTO xp_award_ledger` -> `UPDATE profiles`).
- While existing XP writers took `ROW EXCLUSIVE` on `profiles` before `xp_award_ledger`, relying solely on implicit table lock ordering created architectural fragility if any XP writer touched `xp_award_ledger` prior to `profiles` or interleaved around table-lock promotion.

---

### 2. Implemented Solution: Dedicated Shared/Exclusive XP Advisory Barrier `(1001, 1)` + Unified Table Order

Migration `20261127010000_phase_1_1_2_3_11_xp_barrier_auth_locks_and_lock_order.sql` enforces one uniform protocol across all XP paths:

| Operation | Step 1 (XP Barrier) | Step 2 (`profiles`) | Step 3 (`student_sessions`) | Step 4 (`xp_award_ledger` + `profiles.points`) |
| :--- | :--- | :--- | :--- | :--- |
| **`run_xp_reconciliation()`** | `pg_advisory_xact_lock(1001, 1)` *(Exclusive)* | `LOCK TABLE profiles IN SHARE ROW EXCLUSIVE MODE` | — | `LOCK TABLE xp_award_ledger IN SHARE ROW EXCLUSIVE MODE` -> chunked `INSERT` + parity assertion |
| **`submit_classroom_score()`** | `pg_advisory_xact_lock_shared(1001, 1)` *(Shared)* | `SELECT ... FROM profiles FOR UPDATE` (`ROW EXCLUSIVE`) | `SELECT ... FROM student_sessions FOR SHARE` | Savepoint: `INSERT INTO xp_award_ledger` -> `UPDATE attempts` -> `UPDATE profiles.points` |
| **`record_learning_activity()`** | `pg_advisory_xact_lock_shared(1001, 1)` *(Shared)* | `SELECT ... FROM profiles FOR UPDATE` (`ROW EXCLUSIVE`) | `SELECT ... FROM student_sessions FOR SHARE` | Savepoint: `INSERT INTO xp_award_ledger` -> `UPDATE attempts` -> `UPDATE profiles.points` |
| **`admin_adjust_student_xp()`** | `pg_advisory_xact_lock_shared(1001, 1)` *(Shared)* | `SELECT ... FROM profiles FOR UPDATE` (`ROW EXCLUSIVE`) | — | `INSERT INTO xp_award_ledger` -> `UPDATE profiles.points` -> audit log |

---

### 3. Why the Deadlock Cycle Is Now Closed Under PostgreSQL Lock Modes

1. **No Application-Wide Blocking During Normal Operation:**
   - `pg_advisory_xact_lock_shared(1001, 1)` is a **SHARE** lock. Concurrent `submit_classroom_score()`, `record_learning_activity()`, and `admin_adjust_student_xp()` calls across different students or sessions NEVER block one another on `(1001, 1)`.
   - Two-integer namespace `(1001, 1)` is completely disjoint from single-integer per-activity MD5 advisory locks (`pg_advisory_xact_lock(bigint)`).
2. **Complete Cycle Elimination Against `run_xp_reconciliation()`:**
   - `run_xp_reconciliation()` holds **zero table or row locks** when it requests `pg_advisory_xact_lock(1001, 1)` (Exclusive).
   - If any XP writer has already entered its XP mutation window (holding `(1001, 1)` Shared, e.g., paused between `INSERT INTO xp_award_ledger` and `UPDATE profiles`), `run_xp_reconciliation()` waits cleanly at `(1001, 1)` holding nothing—so the active XP writer finishes its remaining `UPDATE profiles`, releases `(1001, 1)`, and commits without deadlock.
   - Conversely, if `run_xp_reconciliation()` holds `(1001, 1)` Exclusive, new XP writers block cleanly at `(1001, 1)` Shared *after* acquiring their upstream classroom/attempt locks (none of which `run_xp_reconciliation()` ever touches), wait until reconciliation releases `(1001, 1)` and table locks, and then execute cleanly.
3. **Ledger-First Atomic Accounting Preserved:**
   - Inside every savepoint, `INSERT INTO xp_award_ledger ... RETURNING id` still executes before `UPDATE profiles SET points = points + ...`, preserving savepoint rollback on `unique_violation`.

---

### 4. Deterministic Window Barrier Verification (`PG-13` & `PG-14`)

In `scripts/postgres-concurrency-tests.mjs`, both `PG-13` (classroom scoring) and `PG-14` (solo completion) install a temporary `AFTER INSERT ON public.xp_award_ledger` test trigger (scoped strictly to `'barrier-pg13-%'` / `'barrier-pg14-%'` test IDs and removed in `finally`) holding `pg_advisory_xact_lock(9999, 13/14)`:
- Deterministic barrier pause occurs strictly **after** `INSERT INTO xp_award_ledger` commits inside the subtransaction and **before** `UPDATE profiles` executes.
- `run_xp_reconciliation()` launches concurrently on Connection B, proves `pg_locks` wait on `(1001, 1)`, barrier unlocks, both transactions complete without deadlock, and final `profiles.points === SUM(xp_award_ledger.xp_awarded)` parity is asserted in both directions.
