# ZIRNA STEM STUDIO — Phase 1.1.2.2 Scoring & Progress Architecture

## 1. Separation of Classroom Score vs Learning XP
- **Classroom Score (`teams.score`, `session_participants.individual_score`):** Live multiplayer arena points awarded by `submit_classroom_score()` from `classroom_session_problems`.
- **Learning XP (`profiles.points`, `xp_award_ledger`, `learning_activity`, `daily_activity`, `user_achievements`):** Persistent student learning progress awarded by `record_learning_activity(p_module_id, p_activity_id, p_answer, p_completion_id)`.

## 2. Server-Authoritative Controls
- **Profile Protection:** `protect_profile_privileged_columns()` (`SECURITY INVOKER` `BEFORE UPDATE` trigger) blocks non-admin clients from directly modifying `points`, `role`, `status`, `streak_days`, `longest_streak`, `total_learning_minutes`, `teacher_id`, or `classroom_id`.
- **Append-Only XP Ledger:** `public.xp_award_ledger` (`UNIQUE (student_id, completion_id)`) revokes all client `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` privileges.
- **Idempotency & Replay Prevention:** Duplicate `completion_id` submissions are rejected; `profiles` row is locked `FOR UPDATE` during `record_learning_activity()`.
- **Achievement Validation:** `user_achievements` direct writes are revoked from students; `record_learning_activity()` evaluates and unlocks eligible badges server-side.
- **Local-Only Dev Preview:** When `import.meta.env.DEV && !isSupabaseConfigured`, `progressService.ts` evaluates `DEV_ACTIVITY_ANSWERS` locally for non-authoritative UI preview only; in production (`!isDevFallback`), all mock arrays are disabled.

## 3. Seven Multiplayer Module Scoring Flows
All 7 modules (`FractionTeamChallenge`, `CollaborativeGridChallenge`, `TeamSymmetryChallenge`, `AbacusRelayChallenge`, `CoordinateDefenseChallenge`, `OpticsPredictionChallenge`, `NumberLineRaceChallenge`) execute:
1. `await submitTeamAnswer('alpha', { problemId, answer, submissionId })` (server-validated classroom score; throws & aborts on failure).
2. `await recordCompletedActivity({ moduleId, activityId, answer, completionId: 'xp_' + submissionId })` (server-validated learning XP & achievement update).
3. Display the server-returned `pointsAwarded` / `xpAwarded` in UI toasts.
