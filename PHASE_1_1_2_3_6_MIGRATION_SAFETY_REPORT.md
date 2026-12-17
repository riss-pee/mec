# ZIRNA STEM STUDIO — PHASE 1.1.2.3.6 MIGRATION SAFETY REPORT

**Date:** November 26, 2026  
**Scope:** Safe Forward Migration & Duplicate Preflight Inspection  

---

### 1. Index Preflight & Diagnostic Verification

Before applying `CREATE UNIQUE INDEX IF NOT EXISTS uq_classroom_score_submissions_attempt`, migration `20261126130000` executes a preflight audit:

```sql
SELECT COUNT(*) INTO v_dup_count
FROM (
  SELECT attempt_id
  FROM public.classroom_score_submissions
  WHERE attempt_id IS NOT NULL
  GROUP BY attempt_id
  HAVING COUNT(*) > 1
) dups;
```

If duplicate non-null attempt IDs are found:
- An explicit diagnostic notice details the affected `attempt_id`s, row counts, and array of `submission_ids`.
- Zero historical submissions are deleted silently.
- On clean databases (such as CI, staging, and verified production), index creation proceeds safely without lock escalation or data loss.

---

### 2. Forward Migration Verification Against Historical Data (`TEST-MIG-01`)

The database security suite tests this migration safely using the real SQL file:
1. Inserts historical student profiles with discrepancies (e.g. 300 points, 100 in ledger).
2. Executes the full SQL file `20261126130000_phase_1_1_2_3_6_race_condition_closure_and_safe_migration.sql`.
3. Verifies that the ledger sum equals 300 points.
4. Verifies that the original historical ledger row (`mig-hist-1`) was strictly preserved.
5. Verifies that re-running the migration block is 100% idempotent.
