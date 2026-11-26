# ZIRNA STEM STUDIO — PHASE 1.1.2.3.6 SECURITY TEST REPORT

**Date:** November 26, 2026  
**Repository:** `https://github.com/riss-pee/mec`  
**Branch:** `audit/phase-1`  
**Total Automated Tests:** 76 (61 DB Security + 8 Edge/Module + 7 Dashboard Verification)  
**Pass Rate:** 100% (76/76 passed, 0 failed)  

---

### 1. Database Security & Concurrency Suite (`scripts/db-security-tests.mjs`)

**Execution Command:** `npm run test:security:db`  
**Result:** 61 passed, 0 failed

#### Highlighted Phase 1.1.2.3.6 Verification Tests:

- **TEST-RC-01:** `RC-01: Session closure versus scoring serializes safely (no scoring after closure)`
  - *Result:* PASSED. Scoring against a closed session is rejected (`Session is not currently active for scoring.`) with zero team or participant side effects.
- **TEST-RC-02:** `RC-02: Assignment removal versus scoring rejects unassigned problem scoring`
  - *Result:* PASSED. Once an assignment is removed from `classroom_session_problems`, score submission is rejected (`Problem is not assigned to this classroom session.`) without state mutation.
- **TEST-RC-03:** `RC-03: Activity eligibility change to solo rejects classroom attempt scoring`
  - *Result:* PASSED. When activity eligibility in `classroom_problems` changes to solo, scoring is rejected (`This activity can only be taken in solo mode.`).
- **TEST-RC-04:** `RC-04: Student removal versus scoring prevents scoring for non-participants`
  - *Result:* PASSED. Removing student from `session_participants` rejects scoring with `Unauthorized: Caller is not a participant in this session.`.
- **TEST-RC-05:** `RC-05: Duplicate attempt index preflight detects duplicates without silent deletion`
  - *Result:* PASSED. Confirms index preflight query runs diagnostics on duplicate non-null attempt IDs without data destruction, and verifies index `uq_classroom_score_submissions_attempt` is active in `pg_indexes`.
- **TEST-EX-01:** `EX-01: Forced unique violation inside mutation block triggers complete savepoint rollback`
  - *Result:* PASSED. Confirms that when a constraint violation is encountered inside the subtransaction mutation block, all 11 database metrics roll back cleanly to the savepoint.
- **TEST-MIG-01:** `MIG-01: Forward migration reconciles historical data cleanly with zero lost records`
  - *Result:* PASSED. Applies migration SQL directly against pre-existing historical profiles and ledger rows, verifying 100% mathematical parity and historical preservation.

---

### 2. Edge Function & Multiplayer Contract Suite (`scripts/edge-function-tests.mjs`)

**Execution Command:** `npm run test:security:edge`  
**Result:** 8 passed, 0 failed

- `EDGE-01`: `student-auth` Edge Function binds native `session_id` and checks all Auth API errors.
- `EDGE-02`: `admin-delete-user` Edge Function confirms Auth deletion before service_role finalization.
- `MOD-01`: All 7 multiplayer modules use `{ problemId, answer, submissionId }` and await `submitTeamAnswer`.
- `AUTH-01`: AuthModal demo quick-fill gated by `isDevFallback` without `student123`.
- `MOD-02`: All 7 multiplayer modules use canonical `attemptId` and explicit `mode: "classroom"`.
- `MOD-03`: `submitTeamAnswer` service enforces mandatory `attemptId` and session validation.
- `MOD-04`: `submitTeamAnswer` enforces mandatory `mode: 'classroom'` and exact `sessionId` without fallback.
- `MOD-05`: Post-submission session refresh failure preserves successful score and marks refresh failed.

---

### 3. Dashboard Metrics Verification Suite (`scripts/dashboard-verification-tests.mjs`)

**Execution Command:** `npm run test:dashboard`  
**Result:** 7 passed, 0 failed

- `DASH-01`: Authoritative RPC success with zero values displays zero (not undefined or fallback).
- `DASH-02`: RPC error sets `metricsUnavailable = true` and does not present initial zero values as verified.
- `DASH-03`: Network rejection in `progressService` catch block sets `metricsUnavailable = true` and `undefined` metrics.
- `DASH-04`: Stale profile points from `profiles` table are never substituted when RPC fails.
- `DASH-05`: Limited 50-row activity log count is never substituted for lifetime challenge totals.
- `DASH-06`: Estimated learning time remains clearly labelled as estimated `(est.)*`.
- `DASH-07`: Unverified state displays em-dash placeholders instead of zero digits.
