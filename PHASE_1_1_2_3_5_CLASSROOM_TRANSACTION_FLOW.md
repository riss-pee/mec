# ZIRNA STEM STUDIO — PHASE 1.1.2.3.5 CLASSROOM TRANSACTION FLOW

**Date:** November 26, 2026  
**Scope:** `submit_classroom_score()` Lifecycle & Rollback Mechanics  

---

### 1. Transaction Flow Architecture

The following sequence illustrates the transactional lifecycle implemented in `submit_classroom_score()`.

```mermaid
sequenceDiagram
    autonumber
    actor Client as Frontend Client
    participant RPC as submit_classroom_score()
    participant Attempt as learning_activity_attempts
    participant Sub as classroom_score_submissions
    participant Team as classroom_teams
    participant Part as classroom_participants
    participant Ledger as xp_award_ledger
    participant Profile as profiles

    Client->>RPC: submit_classroom_score(p_session_id, p_team_id, p_student_id, p_attempt_id, p_submission_id, ...)
    
    rect rgb(240, 245, 255)
    Note over RPC,Attempt: Phase 1: Locking & Validation (Zero-Write)
    RPC->>Attempt: SELECT * FROM learning_activity_attempts WHERE id = p_attempt_id FOR UPDATE
    alt Attempt Not Found or Invalid Mode
        RPC-->>Client: Return JSON Failure (Invalid Attempt)
    else Attempt Status != 'issued'
        RPC-->>Client: Return JSON Failure ("Attempt is no longer active")
    end
    end

    rect rgb(255, 250, 240)
    Note over RPC,Ledger: Phase 2: Upfront Pre-flight Checks
    RPC->>Sub: Check if p_submission_id or p_attempt_id exists
    RPC->>Ledger: Check if p_attempt_id exists in ledger
    alt Duplicate Detected Upfront
        RPC-->>Client: Return JSON Failure (Idempotency Conflict)
    end
    end

    rect rgb(240, 255, 240)
    Note over RPC,Profile: Phase 3: Atomic Subtransaction Block (Internal Savepoint)
    RPC->>RPC: BEGIN Subtransaction
    RPC->>Sub: INSERT classroom_score_submissions
    RPC->>Team: UPDATE classroom_teams (score, completed_challenges)
    RPC->>Part: UPDATE classroom_participants (score, accuracy)
    RPC->>Attempt: UPDATE learning_activity_attempts (status = 'completed')
    RPC->>Profile: UPDATE profiles (points = points + v_xp_to_award)
    RPC->>Ledger: INSERT xp_award_ledger (attempt_id, xp_awarded, ...)
    
    alt Uniqueness / Constraint Violation (e.g. Ledger Conflict)
        Note over RPC,Profile: EXCEPTION WHEN unique_violation THEN
        RPC->>RPC: Automatic ROLLBACK to Savepoint
        RPC-->>Client: Return JSON Failure ("Conflict detected. Writes rolled back.")
    else Success
        RPC->>RPC: COMMIT Subtransaction
        RPC-->>Client: Return JSON Success (Awarded XP, New Team Score)
    end
    end
```

---

### 2. Rollback Verification Evidence

The test suite tests this savepoint rollback mechanism explicitly in:
- **`TEST-SC-11`:** Cross-session completion ID reuse attempts are rejected, ensuring zero changes to target session scores or participant stats.
- **`TEST-SC-12`:** Attempt replay with modified submission ID is caught prior to write or rolls back, maintaining zero duplication.
- **`TEST-SC-13`:** Pre-existing attempt in XP ledger triggers subtransaction exception, rolling back the submission insert and score increments.
- **`TEST-SC-14`:** Two concurrent submissions compete for the same attempt. One commits, the other encounters a conflict and cleanly rolls back without partial mutations.
