# ZIRNA STEM STUDIO — Phase 1.1.2.3.2 Security Remediation Report
**Explicit Activity Mode Enforcement, Seven-Module Integration & Scoring Consistency**

**Branch:** `audit/phase-1`  
**Base Commit SHA:** `95e4bd654d3b073356bdd8494fef2e14ce457adf`  
**Date:** November 26, 2026  
**Status:** IMPLEMENTED & VERIFIED (Pending Independent Security Review)

---

## 1. Executive Summary

Phase 1.1.2.3.2 addresses the findings from the independent review of Phase 1.1.2.3.1. While previous phases secured student session binding, RPC execution boundaries, and server-authoritative attempts, the review identified that activity mode transitions and multiplayer module integrations required strict contract closure:

1. **Explicit Activity Mode Contract**: Previously, activity modes were inferred from the nullability of the session ID. Phase 1.1.2.3.2 replaces implicit inference with an explicit `mode: 'solo' | 'classroom'` parameter across the client service and server RPC interface (`issue_learning_attempt`). The mode is validated against registered problem eligibility, permanently bound to the attempt row, and revalidated at completion time.
2. **Complete Activity Registry Classification**: Every curriculum problem in `public.classroom_problems` is explicitly classified into `solo`, `classroom`, or `both`. Solo activities cannot be attempted in classroom mode or with a session ID; classroom activities strictly require an active session, student membership, and assignment.
3. **Attempt Limit Lifecycle & Dynamic Precedence**: Attempt counts and ceilings respect the hierarchy `COALESCE(session_max_attempts, global_max_attempts)`. If a teacher lowers session attempt limits dynamically, subsequent attempt requests are rejected. When a session does not define a custom limit (`NULL`), it falls back to the global problem default.
4. **Completion Revalidation**: At completion time (`record_learning_activity`), the database verifies that:
   - The attempt's recorded mode matches its registered eligibility.
   - For classroom attempts: the session is still active (`status = 'active'`), the student is an active participant (`session_participants`), the problem is still assigned to the session (`classroom_session_problems`), and attempt usage does not exceed current session limits.
5. **Seven-Module Integration**: All seven multiplayer modules in `src/features/multiplayer/modules/` now resolve the active session ID via `classroomService.getActiveCloudSessionId()` and explicitly supply `{ mode: 'classroom', sessionId: activeSessionId }` to both `submitTeamAnswer` and `recordCompletedActivity`.
6. **Authoritative Progress Metrics Disentanglement**: The `get_student_progress_summary()` RPC cleanly separates `totalChallengesAttempted`, `totalChallengesCompleted`, and `totalChallengesFailed`. Failed attempts record `0 XP` and increment attempted/failed counts without inflating completions or points. Points are calculated exclusively from `public.xp_award_ledger`.

---

## 2. Explicit Activity Mode Architecture

### 2.1 The Contract
The database RPC signature was upgraded to 4 arguments:
```sql
public.issue_learning_attempt(
  p_module_id TEXT,
  p_activity_id TEXT,
  p_mode TEXT,
  p_session_id UUID DEFAULT NULL
) RETURNS JSONB
```

The frontend service in `src/features/dashboard/services/progressService.ts` was updated in tandem:
```typescript
export async function issueLearningAttempt(
  moduleId: string,
  activityId: string,
  mode: 'solo' | 'classroom' = 'solo',
  sessionId?: string | null
): Promise<{
  attemptId: string;
  expiresAt: string;
  attemptNumber: number;
  maxAttempts?: number;
  mode: 'solo' | 'classroom';
}>
```

### 2.2 Mode Validation Rules
- `p_mode` must be explicitly `'solo'` or `'classroom'`. Any other value is rejected with `"Explicit activity mode must be either 'solo' or 'classroom'."`.
- **Solo Mode**:
  - Rejects problems whose `eligibility_mode = 'classroom'`.
  - Rejects any non-null `p_session_id`.
  - Limits are drawn from `classroom_problems.max_attempts`.
- **Classroom Mode**:
  - Rejects problems whose `eligibility_mode = 'solo'`.
  - Strictly requires `p_session_id IS NOT NULL`.
  - Verifies session exists, is `active`, and belongs to `p_module_id`.
  - Verifies caller is in `session_participants`.
  - Verifies problem is in `classroom_session_problems`.
  - Effective max attempts: `COALESCE(classroom_session_problems.max_attempts, classroom_problems.max_attempts)`.

### 2.3 Attempt Table Hardening
The `public.student_activity_attempts` table was hardened with:
```sql
ALTER TABLE public.student_activity_attempts
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'solo'
  CHECK (mode IN ('solo', 'classroom'));
```
Once issued, an attempt's mode is immutable. It cannot be converted between solo and classroom.

---

## 3. Completion Revalidation & Scoring Consistency

When `record_learning_activity(p_attempt_id, p_answer, p_completion_id)` is invoked:
1. **Attempt Validation**: Locks the attempt row `FOR UPDATE`, checks caller ownership, `status = 'issued'`, and `expires_at > now()`.
2. **Mode-Specific Revalidation**:
   - For `solo`: verifies `session_id IS NULL` and `classroom_problems.eligibility_mode != 'classroom'`.
   - For `classroom`:
     - Verifies `session_id IS NOT NULL`.
     - Verifies `classroom_sessions.status = 'active'`.
     - Verifies `is_session_member(v_attempt.session_id)` is true.
     - Verifies problem is in `classroom_session_problems`.
     - Verifies total attempts for this student/problem/session does not exceed `COALESCE(session_max_attempts, global_max_attempts)`.
3. **Scoring & Atomic Accounting**:
   - If answer is correct: records `status = 'completed'`, inserts ledger record into `xp_award_ledger`, updates profile XP, and writes to `learning_activity`.
   - If answer is incorrect: records `status = 'failed'`, awards `0 XP`, writes `0 points` to `learning_activity`, and NEVER increments `completed_challenges`.

---

## 4. Seven Multiplayer Modules Integration

All seven multiplayer modules now adhere to the explicit mode contract:
1. `FractionTeamChallenge.tsx` (`fraction-zirna`, `fraction-team-1`)
2. `CollaborativeGridChallenge.tsx` (`fraction-grid`, `grid-collab-1`)
3. `TeamSymmetryChallenge.tsx` (`symmetry-match`, `symmetry-team-1`)
4. `AbacusRelayChallenge.tsx` (`abacus-math`, `abacus-relay-1`)
5. `CoordinateDefenseChallenge.tsx` (`coordinate-defense`, `coord-def-1`)
6. `OpticsPredictionChallenge.tsx` (`optics-lab`, `optics-pred-1`)
7. `NumberLineRaceChallenge.tsx` (`number-line-cruiser`, `numline-race-1`)

Each module:
- Imports `classroomService`.
- Resolves `const activeSessionId = classroomService.getActiveCloudSessionId();`.
- Calls `classroomService.submitTeamAnswer(activeSessionId, currentTeamId, { problemId, answer, submissionId, mode: 'classroom' })`.
- Invokes `progressService.recordCompletedActivity` with `{ mode: 'classroom', sessionId: activeSessionId }`.

---

## 5. Verification & Test Evidence

- **Database Security Test Suite (`npm run test:security:db`)**: 33 tests executed in isolated PGlite WASM database across 13 migrations. **33 passed, 0 failed**.
- **Edge Function & Module Test Suite (`npm run test:security:edge`)**: 5 tests executed verifying JWT binding, 2-phase user deletion, all 7 module contracts, and production auth gating. **5 passed, 0 failed**.
- **TypeScript Static Verification (`npx tsc --noEmit`)**: Clean exit, 0 errors.
- **Production Build (`npm run build`)**: Vite build completed successfully in 14.47s with all chunks transformed.
