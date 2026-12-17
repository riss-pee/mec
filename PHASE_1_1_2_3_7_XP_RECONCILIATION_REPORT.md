# PHASE 1.1.2.3.7: XP RECONCILIATION REPORT
## Authoritative Schema Constraints, Chunking Semantics & Historical Reconciliation

---

### 1. Authoritative Schema Inspection

In migration `20261125060000_phase_1_1_2_2_session_and_progress_integrity.sql`:
```sql
CREATE TABLE public.xp_award_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  completion_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  xp_awarded INT NOT NULL CHECK (xp_awarded BETWEEN -500 AND 200),
  source TEXT NOT NULL CHECK (source IN ('activity', 'classroom_score', 'admin_adjustment')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_xp_award_completion UNIQUE (student_id, completion_id)
);
```

#### Key Schema Invariants:
1. **Range Bounds:** `xp_awarded` is strictly checked to be between `-500` and `200`.
2. **Negative Adjustments Supported:** Negative values down to `-500` are permitted for `admin_adjustment` source entries.
3. **Upper Bound:** Any single ledger entry cannot exceed `+200`.

---

### 2. Reconciliation Chunking & Locking Semantics

When reconciling discrepancies between `profiles.points` and `SUM(xp_award_ledger.xp_awarded)`:
- **Table Lock Protection:**
  ```sql
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.xp_award_ledger IN SHARE ROW EXCLUSIVE MODE;
  ```
  Prevents live scoring transactions from inserting awards or incrementing points while balances are computed.
- **Positive Discrepancy (Profile > Ledger):**
  Adjusted via positive chunks of `LEAST(v_diff, 200)` with `source = 'admin_adjustment'`.
- **Negative Discrepancy (Ledger > Profile):**
  Adjusted via negative chunks of `GREATEST(v_diff, -500)` with `source = 'admin_adjustment'`.

---

### 3. Comprehensive Verification Matrix (`TEST-REC-01` to `TEST-REC-07`)

| Test ID | Test Scenario | Initial State | Adjustments Generated | Final Balance | Verification Status |
| :---: | :--- | :--- | :--- | :---: | :---: |
| **`REC-01`** | Profile points > ledger sum | Profile: 350<br>Ledger: 100 (Diff: +250) | 2 chunks: +200, +50 | Profile: 350<br>Ledger: 350 | **PASS (100% Sync)** |
| **`REC-02`** | Ledger sum > profile points | Profile: 100<br>Ledger: 400 (Diff: -300) | 1 chunk: -300 | Profile: 100<br>Ledger: 100 | **PASS (100% Sync)** |
| **`REC-03`** | Zero points with nonzero ledger | Profile: 0<br>Ledger: 150 (Diff: -150) | 1 chunk: -150 | Profile: 0<br>Ledger: 0 | **PASS (100% Sync)** |
| **`REC-04`** | Both totals equal zero | Profile: 0<br>Ledger: 0 (Diff: 0) | 0 chunks | Profile: 0<br>Ledger: 0 | **PASS (100% Sync)** |
| **`REC-05`** | Existing positive admin adjustment | Profile: 250<br>Ledger: 150 (act) + 100 (admin) | 0 chunks (already synced) | Profile: 250<br>Ledger: 250 | **PASS (Preserved)** |
| **`REC-06`** | Existing negative admin adjustment | Profile: 120<br>Ledger: 200 (act) - 80 (admin) | 0 chunks (already synced) | Profile: 120<br>Ledger: 120 | **PASS (Preserved)** |
| **`REC-07`** | Idempotency on repeated execution | Synchronized database | 0 chunks on 2nd run | 0 rows added | **PASS (Idempotent)** |
