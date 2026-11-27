# Zirna STEM Studio — Phase 1.1.2.3.13 Administrative XP Accounting Report

- **Migration:** [`20261127020000_phase_1_1_2_3_13_admin_xp_accounting_and_acl_hardening.sql`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/migrations/20261127020000_phase_1_1_2_3_13_admin_xp_accounting_and_acl_hardening.sql)

---

## 1. Root Cause Fixed in `public.admin_adjust_student_xp()`

Previously:
- `INSERT INTO public.xp_award_ledger` recorded raw `p_delta`.
- `UPDATE public.profiles` clamped `points` to `GREATEST(0, COALESCE(points, 0) + p_delta)`.
- Any negative `p_delta` exceeding current balance caused `profiles.points = 0` while `xp_award_ledger` recorded the full negative `p_delta` (producing persistent negative ledger drift).
- Non-student profile roles were not explicitly rejected.

## 2. Implemented Accounting Semantics (`20261127020000`)

Inside `public.admin_adjust_student_xp(p_student_id UUID, p_delta INT, p_reason TEXT)`:
1. Enforces `public.is_admin()` and delta bounds `(-500..200)`.
2. Acquires `PERFORM pg_advisory_xact_lock_shared(1001, 1);` prior to profile/ledger locks.
3. Locks target `public.profiles` row (`FOR UPDATE`), verifies row existence and `role = 'student'`.
4. Computes zero-floored balance & applied delta:
   - `v_current_points := GREATEST(0, COALESCE(v_target.points, 0));`
   - `v_new_points := GREATEST(0, v_current_points + p_delta);`
   - `v_applied_delta := v_new_points - v_current_points;`
5. Inserts **`v_applied_delta`** into `public.xp_award_ledger` and sets `profiles.points = v_new_points`.
6. Logs both requested `p_delta` and applied `v_applied_delta` (`Requested XP delta: %s; Applied XP delta: %s (balance: %s -> %s)`) in `admin_audit_logs`.

## 3. Verified Accounting & Concurrency Matrix

| Test | Scenario (Start -> Request) | Verified Applied Delta | Verified Final Balance / Ledger Sum | Evidence |
|---|---|---:|---:|---|
| `TEST-XP-ADJ-01` | `0 -> +50` and `100 -> +50` | `+50` / `+50` | `50 / 50` and `150 / 150` | `test-security-db.log` |
| `TEST-XP-ADJ-02` | `100 -> -50` | `-50` | `50 / 50` | `test-security-db.log` |
| `TEST-XP-ADJ-03` | `100 -> -200` (exceeds balance) | **`-100`** | `0 / 0` + audit shows `-200` vs `-100` | `test-security-db.log` |
| `TEST-XP-ADJ-04` | `0 -> -500` (at zero floor) | **`0`** | `0 / 0` + audit shows `-500` vs `0` | `test-security-db.log` |
| `TEST-XP-ADJ-05` | Teacher, admin, missing target; student/anon callers | Rejected | `0` ledger/profile writes | `test-security-db.log` |
| `PG-19` | Real PG16 multi-connection `admin_adjust_student_xp(-200 on 100)` vs `run_xp_reconciliation()` (+ trigger barrier between ledger insert & profile update + reverse order) | **`-100`** | `0 / 0` (`adjustmentsWritten = 0`, 0 discrepancies) | `test-concurrency-pg.log` |
