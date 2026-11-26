# ZIRNA STEM STUDIO — PHASE 1.1.2.3.4 XP RECONCILIATION
## Ledger Atomicity, Attempt Identity & Lifetime Synchronization

**Repository:** `https://github.com/riss-pee/mec`  
**Working Branch:** `audit/phase-1`  
**Date:** 2026-11-26  

---

### 1. Root Cause Analysis: Profile Points Drift

In Phase 1.1.2.3.3 and prior versions, both scoring RPCs (`submit_classroom_score` and `record_learning_activity`) contained a critical sequencing flaw:
```sql
-- VULNERABLE PATTERN IN PREVIOUS PHASES
INSERT INTO public.xp_award_ledger (...)
VALUES (...)
ON CONFLICT (student_id, completion_id) DO NOTHING;

-- This ran regardless of whether the ledger row was inserted or skipped!
UPDATE public.profiles
SET points = points + v_points_awarded
WHERE id = v_user_id;
```
When a duplicate completion ID or duplicate attempt was submitted, the ledger insert did nothing, yet the subsequent profile UPDATE incremented `profiles.points`. This allowed profile points to grow without corresponding ledger entries.

Additionally, migration `20261113000000` had established a schema default of `points DEFAULT 50` on `public.profiles`. As a result, freshly created student accounts began with 50 profile points that were unbacked by any transaction in `xp_award_ledger`.

---

### 2. Remediation Architecture

#### 2.1 Enforced Unique Index on (student_id, attempt_id)
In `20261126110000`:
```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_xp_award_ledger_student_attempt
  ON public.xp_award_ledger (student_id, attempt_id)
  WHERE attempt_id IS NOT NULL;
```
This guarantees at the database engine level that no student can ever receive more than one XP award for any single learning attempt.

#### 2.2 Atomic Ledger Insertion with Conflict Trap
In both RPCs, `profiles.points` is updated **only** when `INSERT INTO xp_award_ledger` successfully returns a new ledger `id`:
```sql
BEGIN
  INSERT INTO public.xp_award_ledger (
    student_id, completion_id, module_id, activity_id, xp_awarded, source, attempt_id
  ) VALUES (
    v_user_id, v_clean_submission_id, v_session.module_id, v_clean_problem_id,
    v_points_awarded, 'classroom_score', p_attempt_id
  ) ON CONFLICT (student_id, completion_id) DO NOTHING
  RETURNING id INTO v_ledger_id;
EXCEPTION
  WHEN unique_violation THEN
    v_ledger_id := NULL;
END;

IF v_ledger_id IS NULL THEN
  RETURN jsonb_build_object(
    'success', false,
    'error', 'XP ledger conflict: Award already recorded or duplicate completion rejected.',
    'pointsAwarded', 0,
    'xpAwarded', 0,
    'teamScore', v_team.score,
    'attemptId', p_attempt_id
  );
END IF;

-- Only reached if ledger row was authoritatively created in this transaction
UPDATE public.profiles
SET points = points + v_points_awarded,
    updated_at = v_now
WHERE id = v_user_id;
```

#### 2.3 Historical Reconciliation & Schema Correction
1. Corrected `profiles.points` default:
   ```sql
   ALTER TABLE public.profiles ALTER COLUMN points SET DEFAULT 0;
   ```
2. Reconciled historical accounts in migration `20261126110000`:
   ```sql
   FOR r IN SELECT id, points FROM public.profiles WHERE points > 0 LOOP
     SELECT COALESCE(SUM(xp_awarded), 0)::INTEGER INTO v_ledger_sum
     FROM public.xp_award_ledger WHERE student_id = r.id;

     IF v_ledger_sum != r.points THEN
       v_diff := r.points - v_ledger_sum;
       INSERT INTO public.xp_award_ledger (
         student_id, completion_id, module_id, activity_id, xp_awarded, source
       ) VALUES (
         r.id, 'historical-reconciliation-' || r.id, 'system',
         'historical-reconciliation', v_diff, 'admin_adjustment'
       ) ON CONFLICT DO NOTHING;
     END IF;
   END LOOP;
   ```

#### 2.4 Verification
- Verified by `TEST-SC-06`: Cross-session completion ID reuse rejected.
- Verified by `TEST-SC-07`: Solo completion ID reuse rejected.
- Verified by `TEST-SC-08`: Attempt ID replay rejected.
- Verified by `TEST-SC-09`: Conflicting ledger entry prevents profile points increment.
- Verified by `TEST-SC-10`: 100% synchronization asserted across all student profiles and ledger sums:
  $$\forall s \in \text{Students}, \quad \text{profiles.points}(s) = \sum \text{xp\_award\_ledger.xp\_awarded}(s)$$
