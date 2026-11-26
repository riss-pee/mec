# ZIRNA STEM STUDIO — Phase 1.1.2.3.2 Module Integration Matrix

**Audit Scope:** All 7 Multiplayer Challenge Modules  
**Location:** `src/features/multiplayer/modules/`  
**Date:** November 26, 2026  

---

## 1. Multiplayer Module Implementation Matrix

All seven multiplayer modules adhere strictly to the server-validated scoring contract:
- **No Client Scoring**: Modules never compute points or pass `isCorrect: true` / hardcoded numbers to backend APIs.
- **Explicit Activity Mode**: All submissions pass `mode: 'classroom'` and resolve the authoritative active session ID via `classroomService.getActiveCloudSessionId()`.
- **Awaited Server Response**: Modules await `submitTeamAnswer` before updating UI or issuing local feedback.
- **Authoritative Attempt Recording**: Modules pass `{ mode: 'classroom', sessionId: activeSessionId }` to `progressService.recordCompletedActivity`.

| # | Module Name | Source File | Problem ID | Module ID | Session Resolution | Submission Payload | Progress Recording Call |
|:---:|:---|:---|:---:|:---:|:---|:---|:---|
| 1 | **Fraction Team Battle** | `FractionTeamChallenge.tsx` | `fraction-team-1` | `fraction-zirna` | `classroomService.getActiveCloudSessionId()` | `{ problemId, answer: `${val}:1`, submissionId, mode: 'classroom' }` | `recordCompletedActivity({ moduleId, activityId, points: serverResult.pointsEarned, answer, mode: 'classroom', sessionId: activeSessionId })` |
| 2 | **Collaborative Grid** | `CollaborativeGridChallenge.tsx` | `grid-collab-1` | `fraction-grid` | `classroomService.getActiveCloudSessionId()` | `{ problemId, answer: `${pct}`, submissionId, mode: 'classroom' }` | `recordCompletedActivity({ moduleId, activityId, points: serverResult.pointsEarned, answer, mode: 'classroom', sessionId: activeSessionId })` |
| 3 | **Team Symmetry Match** | `TeamSymmetryChallenge.tsx` | `symmetry-team-1` | `symmetry-match` | `classroomService.getActiveCloudSessionId()` | `{ problemId, answer: currentPoints.join(','), submissionId, mode: 'classroom' }` | `recordCompletedActivity({ moduleId, activityId, points: serverResult.pointsEarned, answer, mode: 'classroom', sessionId: activeSessionId })` |
| 4 | **Abacus Team Relay** | `AbacusRelayChallenge.tsx` | `abacus-relay-1` | `abacus-math` | `classroomService.getActiveCloudSessionId()` | `{ problemId, answer: `${totalValue}`, submissionId, mode: 'classroom' }` | `recordCompletedActivity({ moduleId, activityId, points: serverResult.pointsEarned, answer, mode: 'classroom', sessionId: activeSessionId })` |
| 5 | **Coordinate Artillery Defense** | `CoordinateDefenseChallenge.tsx` | `coord-def-1` | `coordinate-defense` | `classroomService.getActiveCloudSessionId()` | `{ problemId, answer: `${x},${y}`, submissionId, mode: 'classroom' }` | `recordCompletedActivity({ moduleId, activityId, points: serverResult.pointsEarned, answer, mode: 'classroom', sessionId: activeSessionId })` |
| 6 | **Optics Lab Prediction** | `OpticsPredictionChallenge.tsx` | `optics-pred-1` | `optics-lab` | `classroomService.getActiveCloudSessionId()` | `{ problemId, answer: `${di}`, submissionId, mode: 'classroom' }` | `recordCompletedActivity({ moduleId, activityId, points: serverResult.pointsEarned, answer, mode: 'classroom', sessionId: activeSessionId })` |
| 7 | **Number Line Team Race** | `NumberLineRaceChallenge.tsx` | `numline-race-1` | `number-line-cruiser` | `classroomService.getActiveCloudSessionId()` | `{ problemId, answer: `${pos}`, submissionId, mode: 'classroom' }` | `recordCompletedActivity({ moduleId, activityId, points: serverResult.pointsEarned, answer, mode: 'classroom', sessionId: activeSessionId })` |

---

## 2. Dev Fallback Contract Integrity

In development fallback mode (when Supabase is unavailable), all 7 modules maintain server-authoritative simulation:
- Fallback evaluation uses exact problem answer keys.
- Answers are verified against canonical expected answers (`fraction-team-1` -> `4:1`, `grid-collab-1` -> `75`, `symmetry-team-1` -> `1,3,4,6,11`, `optics-pred-1` -> `30`, `abacus-relay-1` -> `623`, `coord-def-1` -> `-4,6`, `numline-race-1` -> `1`).
- Synthetic success responses and arbitrary points are strictly disallowed.
