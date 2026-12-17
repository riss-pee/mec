# PHASE 1.1.2.3.8: MIGRATION TEST REPORT
## Exact Migration File Execution, Preflight Safety & Data Preservation Proof

---

### 1. Test Architecture & Exact Migration Execution

In Phase 1.1.2.3.8, migration safety testing was upgraded to eliminate all inline script snippets.
The migration test suite in `scripts/db-security-tests.mjs` (`TEST-MIG-01A` and `TEST-MIG-01B`) now directly reads and executes the exact migration file from disk:
`supabase/migrations/20261126150000_phase_1_1_2_3_8_lock_hierarchy_reconciliation_and_evidence_closure.sql`

Each test instantiates an isolated `PGlite` instance using `createMigrationTestDb()`:
1. Applies migrations 1 through 18 up to the target release.
2. Seeds test actors (`IDS.teacherActive` and `IDS.studentA`) with proper role definitions.
3. Executes the target migration file directly via `fs.readFileSync(...)`.

---

### 2. Test Scenarios and Results

#### `TEST-MIG-01A`: Clean Historical Database
- **Objective:** Verify that on a historical database without duplicate `attempt_id` records, the migration preflight passes cleanly and establishes the partial unique index `uq_classroom_score_submissions_attempt`.
- **Execution:**
  - Database initialized up to migration `20261126140000`.
  - Migration file `20261126150000...sql` executed.
  - Query executed: `SELECT indexname FROM pg_indexes WHERE tablename = 'classroom_score_submissions' AND indexname = 'uq_classroom_score_submissions_attempt';`
- **Result:**
  - **Status:** **PASS**
  - **Assertions:** Index `uq_classroom_score_submissions_attempt` is confirmed present and valid.

#### `TEST-MIG-01B`: Database with Historical Duplicate Attempt IDs
- **Objective:** Verify that when historical duplicates exist:
  1. The migration preflight detects the duplicate non-null `attempt_id` records.
  2. The migration immediately aborts by raising an explicit exception: `MIGRATION_ABORTED_PREFLIGHT_DUPLICATES`.
  3. The exception message provides detailed diagnostics, including the offending `attempt_id` and all associated `submission_id` values.
  4. The unique index creation is halted.
  5. 100% of historical rows remain completely intact and untouched in the database (zero data loss).
- **Execution:**
  - Database initialized up to migration `20261126140000`.
  - Inserted two historical submissions for the same non-null attempt ID:
    - Attempt ID: `aaaaaaaa-9999-4999-8999-000000000001`
    - Submission 1 ID: `bbbbbbbb-9999-4999-8999-000000000001`
    - Submission 2 ID: `bbbbbbbb-9999-4999-8999-000000000002`
  - Migration file `20261126150000...sql` executed.
- **Result:**
  - **Status:** **PASS**
  - **Exception Captured:** `MIGRATION_ABORTED_PREFLIGHT_DUPLICATES`
  - **Diagnostic Assertion:** Exception contained attempt ID `aaaaaaaa-9999-4999-8999-000000000001` and both submission IDs `bbbbbbbb-9999-4999-8999-000000000001` / `bbbbbbbb-9999-4999-8999-000000000002`.
  - **Data Preservation:** Queried `classroom_score_submissions` for the duplicate attempt ID: exactly 2 rows remained intact.
  - **Index Absence:** Confirmed that `uq_classroom_score_submissions_attempt` was not created.

---

### 3. XP Reconciliation Matrix Verification (`TEST-REC-01` to `TEST-REC-07`)

The migration's reconciliation routine was verified against migration file `20261126150000...sql` across 7 test cases:

| Test ID | Scenario Description | Initial Discrepancy | Reconciled Result | Chunks / Constraints Verified |
| :--- | :--- | :---: | :---: | :--- |
| `TEST-REC-01` | Profile points > ledger sum | +250 XP | Ledger sum = Profile = 350 XP | Chunked into +200 and +50 XP (<= +200 constraint) |
| `TEST-REC-02` | Ledger sum > profile points | -300 XP | Ledger sum = Profile = 100 XP | Single -300 XP chunk (>= -500 constraint) |
| `TEST-REC-03` | Nonzero ledger with zero profile | -150 XP | Ledger sum = Profile = 0 XP | Negative adjustment chunked down to 0 |
| `TEST-REC-04` | Both totals zero | 0 XP | 0 adjustments generated | No-op on zero balance |
| `TEST-REC-05` | Existing positive admin adjustment | +100 admin | Ledger sum = Profile = 250 XP | Existing admin adjustment preserved intact |
| `TEST-REC-06` | Existing negative admin adjustment | -80 admin | Ledger sum = Profile = 120 XP | Existing negative admin adjustment preserved intact |
| `TEST-REC-07` | Idempotency on repeated run | Synchronized | 0 adjustments added | Re-running migration produces zero delta |

---

### 4. Conclusion

Migration `20261126150000_phase_1_1_2_3_8_lock_hierarchy_reconciliation_and_evidence_closure.sql` satisfies all forward-only migration safety requirements:
- Fails closed with informative diagnostics in the presence of unresolvable data anomalies.
- Guarantees zero historical data loss.
- Operates transactionally with table-level row lock serialization (`SHARE ROW EXCLUSIVE`).
- Strictly respects database check constraints (`BETWEEN -500 AND 200`).
