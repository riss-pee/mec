# PHASE 1.1.2.3.7: MIGRATION SAFETY REPORT
## Forward Migration Preflight Diagnostics, Non-Destructive Integrity & Index Safety

---

### 1. Preflight Diagnostics Architecture

In `supabase/migrations/20261126140000_phase_1_1_2_3_7_concurrency_lock_hierarchy_and_migration_safety.sql`:

```sql
DO $$
DECLARE
  v_dup_count INTEGER := 0;
  v_dup_records RECORD;
  v_diag TEXT := '';
BEGIN
  SELECT COUNT(*) INTO v_dup_count
  FROM (
    SELECT attempt_id
    FROM public.classroom_score_submissions
    WHERE attempt_id IS NOT NULL
    GROUP BY attempt_id
    HAVING COUNT(*) > 1
  ) dups;

  IF v_dup_count > 0 THEN
    FOR v_dup_records IN
      SELECT attempt_id, COUNT(*) as row_count, array_agg(id) as submission_ids
      FROM public.classroom_score_submissions
      WHERE attempt_id IS NOT NULL
      GROUP BY attempt_id
      HAVING COUNT(*) > 1
    LOOP
      v_diag := v_diag || 'Attempt [' || v_dup_records.attempt_id::text || '] has ' || v_dup_records.row_count || ' rows (Submission IDs: ' || v_dup_records.submission_ids::text || '); ';
    END LOOP;

    RAISE EXCEPTION 'MIGRATION_ABORTED_PREFLIGHT_DUPLICATES: Found % duplicate attempt IDs in classroom_score_submissions: %', v_dup_count, v_diag;
  END IF;
END $$;
```

#### Non-Destructive Invariants:
1. **Explicit Transaction Abort:** Rather than silently ignoring duplicates or printing an informational notice, the migration immediately raises an unhandled exception that causes PostgreSQL to roll back the migration transaction before any index is created.
2. **Detailed Diagnostic Logging:** The exception message contains the exact duplicate attempt UUIDs, row counts, and all associated submission primary keys (`submission_ids`).
3. **Zero Data Loss:** Historical submissions are preserved in full. No records are deleted, altered, or truncated.

---

### 2. Migration Test Evidence

- **`TEST-MIG-01A` (Clean Historical Database):**
  - Executed preflight against a clean database with 0 duplicate non-null attempt IDs.
  - Result: Preflight completed with 0 errors; unique index `uq_classroom_score_submissions_attempt` was created and verified present in `pg_indexes`.
- **`TEST-MIG-01B` (Historical Duplicate Database):**
  - Injected historical duplicate submissions with identical non-null `attempt_id`.
  - Executed migration preflight block.
  - Result: Transaction aborted cleanly with `MIGRATION_ABORTED_PREFLIGHT_DUPLICATES`, outputting the offending attempt ID and both submission IDs.
  - Confirmed 100% data preservation: Both historical submissions remained intact in `classroom_score_submissions`.
