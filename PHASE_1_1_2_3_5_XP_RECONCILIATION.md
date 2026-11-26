# ZIRNA STEM STUDIO — PHASE 1.1.2.3.5 XP RECONCILIATION REPORT

**Date:** November 26, 2026  
**Repository:** `https://github.com/riss-pee/mec`  
**Branch:** `audit/phase-1`  

---

### 1. Problem Statement

Prior reconciliation routines inspected only student profiles where `points > 0`. This overlooked student profiles that had 0 points but pre-existing ledger rows, or students who had ledger sums exceeding profile points. Furthermore, adjustments needed to strictly conform to database constraints (`CHECK (xp_awarded BETWEEN -500 AND 200)` and `source = 'admin_adjustment'`).

---

### 2. Implementation of Platform-Wide Reconciliation

The comprehensive reconciliation algorithm is implemented in migration `20261126120000_phase_1_1_2_3_5_transactional_classroom_scoring_and_reconciliation.sql`:

1. **Full Universe Inspection:**
   The algorithm queries all student profiles in `profiles`, joining against aggregated sums from `xp_award_ledger`:
   $$\Delta_i = \text{points}_i - \sum \text{xp\_awarded}_{i, j}$$

2. **Directional Adjustment Chunking:**
   - **Case $\Delta_i > 0$ (Profile points exceed ledger):**
     Positive reconciliation adjustments are inserted into `xp_award_ledger` in chunks of at most $+200$ XP until the ledger sum equals $\text{points}_i$.
   - **Case $\Delta_i < 0$ (Ledger exceeds profile points):**
     Negative reconciliation adjustments are inserted into `xp_award_ledger` in chunks of at least $-500$ XP (e.g. $-500, -250$) until the ledger sum equals $\text{points}_i$.
   - **Case $\Delta_i = 0$ (Synchronized):**
     No adjustments are written.

3. **Deterministic Completion & Attempt ID Generation:**
   Each adjustment ledger entry is assigned a unique, deterministic ID:
   `reconcile-p11235-<student_id>-<chunk_index>`
   This guarantees that re-running the migration or script is 100% idempotent.

4. **Zero Impact on Historical Progress:**
   Existing student profile points are strictly preserved; adjustments are added to the authoritative ledger to bring audit records into mathematical parity.

---

### 3. Verification Test Evidence (`TEST-HR-01`)

The database test suite verifies all 6 boundary conditions:

```
Scenario A (points: 0, ledger: 0):
  Adjustment: None. Verified Parity: 0 == 0.
Scenario B (points: 0, ledger: 300):
  Adjustment: -300 XP (chunked). Verified Parity: 0 == 0.
Scenario C (points: 100, ledger: 300):
  Adjustment: -200 XP. Verified Parity: 100 == 100.
Scenario D (points: 350, ledger: 0):
  Adjustment: +200, +150 XP. Verified Parity: 350 == 350.
Scenario E (points: 500, ledger: 250):
  Adjustment: +200, +50 XP. Verified Parity: 500 == 500.
Scenario F (points: 200, ledger: 200):
  Adjustment: None. Verified Parity: 200 == 200.
Idempotency Verification:
  Second run on synchronized state: 0 adjustments written. Parity 100% preserved.
```
