# ZIRNA STEM STUDIO — PHASE 1.1.2.3.3 SCORING FLOW
## Unified Classroom Scoring Architecture & Attempt Lifecycle

**Date:** 2026-11-26  
**Document Status:** Server-Authoritative Lifecycle Specification  

---

## 1. Architectural Overview

Prior to Phase 1.1.2.3.3, scoring in multiplayer classroom activities suffered from two structural vulnerabilities:
1. Double-scoring vulnerability: Multiplayer components called `submitTeamAnswer` for classroom leaderboards, and subsequently called `recordCompletedActivity` for individual student XP, resulting in two separate evaluations and potential race conditions.
2. Attempt bypass: Classroom scoring did not authoritatively require or close the server-issued attempt ID, allowing client submissions to bypass session attempt limits.

In Phase 1.1.2.3.3, **scoring is strictly unified into ONE atomic server lifecycle**:
`submit_classroom_score()` is the sole entry point for multiplayer classroom submissions. It requires a valid `p_attempt_id`, authoritatively evaluates the answer once, and updates all classroom, participant, and student XP records in a single database transaction.

---

## 2. Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor Student
    participant Frontend as Classroom Module (UI)
    participant Service as classroomService.ts
    participant DB as Supabase PostgreSQL RPC

    Note over Student,DB: 1. Attempt Issuance
    Student->>Frontend: Selects Challenge / Begins Problem
    Frontend->>Service: issueLearningAttempt(moduleId, problemId, 'classroom', sessionId)
    Service->>DB: rpc('issue_learning_attempt', { p_mode: 'classroom', p_session_id })
    DB-->>DB: Verify membership, session active, limit check
    DB-->>Service: Return { success: true, attemptId, expiresAt, attemptNumber }
    Service-->>Frontend: Store attemptId in component state

    Note over Student,DB: 2. Single Authoritative Submission
    Student->>Frontend: Enters Answer & Submits
    Frontend->>Service: submitTeamAnswer({ sessionId, teamId, problemId, answer, submissionId, attemptId, mode: 'classroom' })
    Service->>DB: rpc('submit_classroom_score', { p_session_id, p_team_id, p_problem_id, p_answer, p_submission_id, p_attempt_id })

    Note over DB: 3. Atomic Server Execution (ONE Transaction)
    DB->>DB: 1. Verify active student auth & session
    DB->>DB: 2. Revalidate session status, participant membership, team assignment
    DB->>DB: 3. Verify submission idempotency (classroom_score_submissions)
    DB->>DB: 4. Lock attempt row FOR UPDATE; verify status == 'issued', mode == 'classroom', session & activity match
    DB->>DB: 5. Verify attempt limit: COALESCE(session_limit, global_limit)
    DB->>DB: 6. Authoritative answer evaluation (lower(trim(ans)) == lower(trim(expected)))
    DB->>DB: 7. Audit log: INSERT INTO classroom_score_submissions (with attempt_id)
    DB->>DB: 8. Update teams: score, completed_challenges, accuracy
    DB->>DB: 9. Update classroom_sessions: challenge_goal_progress (if correct)
    DB->>DB: 10. Update session_participants: individual_score, answers_submitted, accuracy_pct
    DB->>DB: 11. Complete attempt: UPDATE student_activity_attempts SET status = ('completed' | 'failed')
    DB->>DB: 12. If correct: INSERT INTO xp_award_ledger (student_id, completion_id, xp_awarded, source='classroom_score', attempt_id)
    DB->>DB: 13. If correct: UPDATE profiles SET points = points + xp_awarded
    DB->>DB: 14. Log to learning_activity (score 100/0, category 'classroom')

    DB-->>Service: Return { success: true, isCorrect, pointsAwarded, xpAwarded, teamScore, challengeGoalProgress, attemptId }
    Service-->>Frontend: Update Team UI, Show Feedback, Re-fetch Authoritative Progress
    Note over Frontend: NO duplicate recordCompletedActivity call!
```

---

## 3. Failure & Edge Case Handling

1. **Replay of same `submission_id`:**  
   Rejected at step 3 with `'Duplicate submission rejected.'` before altering any state.
2. **Replay with completed `attempt_id`:**  
   Rejected at step 4 with `'Attempt is no longer active (completed).'`.
3. **Cross-Session or Cross-Activity Attempt:**  
   Rejected with `'Attempt is bound to a different classroom session.'` or `'Attempt is bound to a different activity.'`.
4. **Incorrect Answer:**  
   Marks `student_activity_attempts.status = 'failed'`, awards 0 points and 0 XP, logs failed learning activity entry, increments team attempt counters with 0 added score.
5. **Session Attempt Limit Exceeded:**  
   Rejected at attempt issuance with `'Maximum attempt limit reached for this activity.'` and revalidated at submission time.
