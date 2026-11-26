# ZIRNA STEM STUDIO — PHASE 1.1.2.3.6 RACE CONDITION REPORT

**Date:** November 26, 2026  
**Scope:** Concurrency Serialization & Row Locking Hierarchy  

---

### 1. Global Lock Acquisition Order

To eliminate race conditions between scoring transactions, session closures, activity unassignments, and student membership changes while completely preventing deadlocks, `submit_classroom_score()` adheres to the following canonical lock order:

```
[Level 1] classroom_sessions (FOR UPDATE)
    │
    ▼
[Level 2] session_participants (FOR UPDATE)
    │
    ▼
[Level 3] teams (FOR UPDATE)
    │
    ▼
[Level 4] classroom_session_problems (FOR UPDATE)
    │
    ▼
[Level 5] classroom_problems (FOR SHARE)
    │
    ▼
[Level 6] student_activity_attempts (FOR UPDATE)
    │
    ▼
[Level 7] profiles (FOR UPDATE)
```

---

### 2. Concurrency Race Scenarios & Resolutions

| Race Scenario | Competing Operations | Lock Leveraged | Resolution & Guarantee |
| :--- | :--- | :--- | :--- |
| **Session Closure vs. Scoring** | `update_classroom_session_lifecycle` vs `submit_classroom_score` | `classroom_sessions FOR UPDATE` | Whichever transaction acquires the lock on the session row first proceeds. If lifecycle transition commits `'completed'`, scoring immediately re-validates `v_session.status != 'active'` while holding the lock and aborts. |
| **Assignment Removal vs. Scoring** | `DELETE FROM classroom_session_problems` vs `submit_classroom_score` | `classroom_session_problems FOR UPDATE` | If unassignment wins the race, scoring detects `NOT FOUND` on `classroom_session_problems` and returns `'Problem is not assigned to this classroom session.'`. |
| **Activity Eligibility vs. Scoring** | `UPDATE classroom_problems SET eligibility_mode = 'solo'` vs `submit_classroom_score` | `classroom_problems FOR SHARE` | Prevents concurrent writes to problem definition while scoring holds `FOR SHARE`. If change committed prior, scoring rejects classroom mode. |
| **Student Removal vs. Scoring** | `DELETE FROM session_participants` vs `submit_classroom_score` | `session_participants FOR UPDATE` | If participant record is deleted, scoring cannot find the row and rejects with `'Unauthorized: Caller is not a participant in this session.'`. |
| **Concurrent Duplicate Submissions** | Two parallel requests for same attempt | `student_activity_attempts FOR UPDATE` + unique index | Concurrently locked attempt record serializes executions. First commits; second observes `status != 'issued'` or conflicts on unique index and cleanly rolls back. |
