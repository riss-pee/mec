# ZIRNA STEM STUDIO — PHASE 1.1.2.3.3 MODULE INTEGRATION MATRIX
## Seven Multiplayer Challenge Modules Integration & Scoring Unification

**Date:** 2026-11-26  
**Scope:** `src/features/multiplayer/modules/`  

---

## 1. Module Integration Matrix

| # | Challenge Module File | Module ID | Problem ID | Attempt Mode | Session ID Binding | Unified `submitTeamAnswer` Call | Duplicate `recordCompletedActivity` Removed? |
|---|---|---|---|---|---|---|---|
| 1 | `FractionTeamChallenge.tsx` | `fraction-zirna` | `fraction-team-1` | `classroom` | `activeSessionId` | `submitTeamAnswer({ sessionId, teamId, problemId, answer, submissionId, attemptId, mode: 'classroom' })` | **YES** (Eliminated) |
| 2 | `CollaborativeGridChallenge.tsx` | `fraction-grid` | `grid-collab-1` | `classroom` | `activeSessionId` | `submitTeamAnswer({ sessionId, teamId, problemId, answer, submissionId, attemptId, mode: 'classroom' })` | **YES** (Eliminated) |
| 3 | `TeamSymmetryChallenge.tsx` | `symmetry-match` | `symmetry-team-1` | `classroom` | `activeSessionId` | `submitTeamAnswer({ sessionId, teamId, problemId, answer, submissionId, attemptId, mode: 'classroom' })` | **YES** (Eliminated) |
| 4 | `AbacusRelayChallenge.tsx` | `abacus-math` | `abacus-relay-1` | `classroom` | `activeSessionId` | `submitTeamAnswer({ sessionId, teamId, problemId, answer, submissionId, attemptId, mode: 'classroom' })` | **YES** (Eliminated) |
| 5 | `CoordinateDefenseChallenge.tsx` | `coordinate-defense` | `coord-def-1` | `classroom` | `activeSessionId` | `submitTeamAnswer({ sessionId, teamId, problemId, answer, submissionId, attemptId, mode: 'classroom' })` | **YES** (Eliminated) |
| 6 | `OpticsPredictionChallenge.tsx` | `optics-lab` | `optics-pred-1` | `classroom` | `activeSessionId` | `submitTeamAnswer({ sessionId, teamId, problemId, answer, submissionId, attemptId, mode: 'classroom' })` | **YES** (Eliminated) |
| 7 | `NumberLineRaceChallenge.tsx` | `number-line-cruiser` | `numline-race-1` | `classroom` | `activeSessionId` | `submitTeamAnswer({ sessionId, teamId, problemId, answer, submissionId, attemptId, mode: 'classroom' })` | **YES** (Eliminated) |

---

## 2. Key Code Transformations

### A. Canonical Attempt Issuance
In each component, when generating or receiving a problem:
```typescript
if (activeSessionId) {
  issueLearningAttempt(MODULE_ID, PROBLEM_ID, 'classroom', activeSessionId)
    .then((att) => {
      if (att && att.attemptId) {
        setAttemptId(att.attemptId);
      }
    })
    .catch((err) => {
      console.warn('Could not issue server learning attempt:', err);
    });
}
```

### B. Unified Score Submission & Deduplication
On submission:
```typescript
const result = await submitTeamAnswer({
  sessionId: activeSessionId,
  teamId: myTeamId,
  problemId: currentProblem.id,
  answer: formattedAnswer,
  submissionId: `sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
  attemptId: attemptId || undefined,
  mode: 'classroom',
});

// Authoritative result returned in ONE call:
// result.isCorrect, result.pointsAwarded, result.xpAwarded, result.teamScore, result.challengeGoalProgress
// NO secondary recordCompletedActivity call is performed.
```
