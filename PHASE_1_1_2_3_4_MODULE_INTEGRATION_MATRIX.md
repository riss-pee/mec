# ZIRNA STEM STUDIO — PHASE 1.1.2.3.4 MODULE INTEGRATION MATRIX
## Complete Verification of All 7 Challenge Modules

**Repository:** `https://github.com/riss-pee/mec`  
**Working Branch:** `audit/phase-1`  
**Date:** 2026-11-26  

---

### 1. Architectural Contract

All 7 multiplayer challenge modules integrate with `classroomService.submitTeamAnswer()` using the unified, hardened contract:
```typescript
await submitTeamAnswer(teamId, {
  problemId: string,
  answer: string,
  submissionId: string,
  sessionId: string,          // Mandatory: exact classroom session ID
  attemptId: string,          // Mandatory: server-issued UUID
  mode: 'classroom',          // Mandatory: explicit activity mode
});
```

Zero global fallback inference (`activeCloudSessionId`) is permitted. If the active session cannot be resolved from props or module context, score submission is rejected immediately before contacting the server.

---

### 2. Module Implementation Matrix

| Module | Component File | Problem ID | Expected Answer | Parameters Passed | Attempt & Mode Bound | Direct Module Test |
|---|---|---|---|---|---|---|
| **Fraction Zirna** | `src/features/multiplayer/modules/FractionZirnaChallenge.tsx` | `fraction-team-1` | `4:1` | `problemId, answer, submissionId, sessionId, attemptId, mode: 'classroom'` | **YES** | `TEST-24` (Pass) |
| **Fraction Grid** | `src/features/multiplayer/modules/FractionGridChallenge.tsx` | `grid-collab-1` | `75` | `problemId, answer, submissionId, sessionId, attemptId, mode: 'classroom'` | **YES** | `TEST-24`, `TEST-TM-01` (Pass) |
| **Symmetry Match** | `src/features/multiplayer/modules/SymmetryMatchChallenge.tsx` | `symmetry-team-1` | `1,3,4,6,11` | `problemId, answer, submissionId, sessionId, attemptId, mode: 'classroom'` | **YES** | `TEST-24` (Pass) |
| **Optics Lab** | `src/features/multiplayer/modules/OpticsLabChallenge.tsx` | `optics-pred-1` | `30` | `problemId, answer, submissionId, sessionId, attemptId, mode: 'classroom'` | **YES** | `TEST-24` (Pass) |
| **Abacus Math** | `src/features/multiplayer/modules/AbacusMathChallenge.tsx` | `abacus-relay-1` | `623` | `problemId, answer, submissionId, sessionId, attemptId, mode: 'classroom'` | **YES** | `TEST-24` (Pass) |
| **Coordinate Defense** | `src/features/multiplayer/modules/CoordinateDefenseChallenge.tsx` | `coord-def-1` | `-4,6` | `problemId, answer, submissionId, sessionId, attemptId, mode: 'classroom'` | **YES** | `TEST-24` (Pass) |
| **Number Line Cruiser** | `src/features/multiplayer/modules/NumberLineCruiserChallenge.tsx` | `numline-race-1` | `1` | `problemId, answer, submissionId, sessionId, attemptId, mode: 'classroom'` | **YES** | `TEST-24` (Pass) |

---

### 3. Edge Function & Unit Contract Verification

Verified via `scripts/edge-function-tests.mjs`:
- `MOD-01`: Confirmed all 7 modules pass `{ problemId, answer, submissionId }` and await `submitTeamAnswer`.
- `MOD-02`: Confirmed all 7 modules obtain a canonical `attemptId` and explicitly set `mode: "classroom"`.
- `MOD-03`: Confirmed `submitTeamAnswer` enforces mandatory `attemptId` and rejects missing attempts.
- `MOD-04`: Confirmed `submitTeamAnswer` enforces mandatory `mode: 'classroom'` and exact `sessionId`, rejecting calls without exact session scope.
- `MOD-05`: Confirmed post-submission session refresh failure does not fail the score submission, setting `sessionRefreshFailed: true`.
