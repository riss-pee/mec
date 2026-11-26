# ZIRNA STEM STUDIO — PHASE 1.1.2.3.6 XP RECONCILIATION REPORT

**Date:** November 26, 2026  
**Repository:** `https://github.com/riss-pee/mec`  
**Branch:** `audit/phase-1`  

---

### 1. NULL-Safe Policy & Schema Reality

1. **Schema Inspection:**
   - In migration `20261113000000_classroom_multiplayer_auth.sql`, column `points` was defined as:
     `points INTEGER NOT NULL DEFAULT 50`
   - In migration `20261126110000_phase_1_1_2_3_4_xp_ledger_atomicity_and_final_integrity.sql`, the default was modified to:
     `ALTER COLUMN points SET DEFAULT 0;`
   - The column was **never** altered to allow NULL values.
2. **Defensive NULL Handling:**
   - For mathematical rigor and defensive engineering against potential corruptions, the reconciliation algorithm in `20261126130000_phase_1_1_2_3_6_race_condition_closure_and_safe_migration.sql` enforces:
     `v_points := COALESCE(r.points, 0);`
   - Similarly, the verification assertion groups and evaluates:
     `HAVING COALESCE(p.points, 0) != COALESCE(SUM(l.xp_awarded), 0)`
   - Every profile with a discrepancy is explicitly identified in the error message rather than silently skipped.

---

### 2. Concurrency Protection During Maintenance

To prevent live scoring operations from racing with the reconciliation loop, the migration executes:
```sql
LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE;
```
This guarantees that:
- Live transactions cannot modify `profiles.points` or insert into `xp_award_ledger` while the reconciliation balance calculations and adjustments are in flight.
- Deadlocks are prevented by locking `profiles` before `xp_award_ledger` consistently.
