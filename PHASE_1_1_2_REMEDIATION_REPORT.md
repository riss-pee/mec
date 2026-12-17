# ZIRNA STEM STUDIO — Phase 1.1.2 Final Security Remediation Report

**Repository:** `https://github.com/riss-pee/mec`  
**Target Branch:** `audit/phase-1`  
**Date:** November 25, 2026  
**Approval Status:** Implementation complete; awaiting independent security review.

---

## 1. Executive Summary

Phase 1.1.2 completes the security remediation of ZIRNA STEM Studio on `audit/phase-1`. All critical and high-priority architectural inconsistencies identified in the Phase 1.1.1 review—specifically disconnected student session ledgers, non-recoverable cross-system account deletion, missing live-status enforcement on student RPCs, client-controlled team selection, proxy header trust, and legacy multiplayer scoring calls—have been remediated in code and verified against an isolated PostgreSQL instance (`@electric-sql/pglite`) and contract tests.

## 2. Previous Review Findings

- **CRITICAL-01:** `student_sessions` ledger was disconnected from `student-auth` Edge Function.
- **CRITICAL-02:** `admin-delete-user` deleted `profiles` before `auth.users` without a recovery state machine.
- **CRITICAL-03:** `submit_classroom_score()` and `join_classroom_session()` did not verify live `role = 'student'`, `status = 'active'`, and non-revoked session state.
- **HIGH-01:** Potential authentication error enumeration and `AuthModal.tsx` hardcoded demo password (`student123`).
- **HIGH-02:** `join_classroom_session()` accepted client-supplied `p_preferred_team`.
- **HIGH-03:** Realtime topic authorization (`realtime.messages`) lacked live Supabase WebSocket integration testing.
- **HIGH-04:** Seven multiplayer modules still used legacy `(teamId, isCorrect, points)` scoring calls.
- **HIGH-05:** Missing/spoofed IP headers fell back to a single shared `'student_auth:untrusted_ip'` rate-limit bucket.

## 3. Resolution Status Matrix

| Finding ID | Title | Status | Evidence & Notes |
|---|---|---|---|
| **CRITICAL-01** | Student authentication & session architecture | **RESOLVED** | `student-auth` calls `issue_student_session()`; `getCurrentUserProfile()` verifies `has_active_student_session()`; `signOutUser()` revokes sessions (`TEST-12`, `TEST-18`, `EDGE-01`). |
| **CRITICAL-02** | Recoverable account deletion workflow | **RESOLVED** | `account_deletion_jobs` + `admin_begin_user_deletion` $\rightarrow$ `auth.admin.deleteUser` $\rightarrow$ `admin_finalize_user_deletion` (`TEST-20`, `EDGE-02`). |
| **CRITICAL-03** | Student suspension invalidates classroom access | **RESOLVED** | `submit_classroom_score`, `join_classroom_session`, `set_participant_ready`, `update_participant_display` enforce `role = 'student'`, `status = 'active'`, and `has_active_student_session(auth.uid())` (`TEST-17`). |
| **HIGH-01** | Authentication lockout & info leakage | **RESOLVED** | Generic `'Invalid username or PIN code.'` across missing/inactive/non-student/wrong-PIN; `AuthModal.tsx` demo buttons gated by `isDevFallback` without `student123` (`TEST-11`, `AUTH-01`). |
| **HIGH-02** | Balanced classroom team assignment | **RESOLVED** | `join_classroom_session` ignores `p_preferred_team` and enforces `ORDER BY cnt ASC, team_id ASC`; re-join preserves assigned team (`TEST-23`). |
| **HIGH-03** | Realtime authorization | **PARTIALLY RESOLVED** | `can_access_session_realtime(p_topic)` & `realtime.messages` RLS policies implemented and helper tested (`TEST-15`), but live Supabase Realtime WebSocket pub/sub could not run locally without Supabase CLI/Docker. |
| **HIGH-04** | Seven-module scoring migration | **RESOLVED** | All 7 modules updated to `{ problemId, answer, submissionId }`, `classroom_problems` aligned, dev fallback evaluates `DEV_PROBLEM_ANSWERS` (`TEST-24`, `MOD-01`). |
| **HIGH-05** | Rate-limiting proxy trust | **RESOLVED** | `extract_trusted_client_ip()` validates IPv4/IPv6 syntax; missing/spoofed headers fall back to per-username bucket `'student_auth:acct:<username>'` (`TEST-21`). |

## 4. Authentication Architecture Selected

ZIRNA STEM Studio uses a **Dual-Layer Verified Student Identity** architecture:
1. `student-auth` Edge Function invokes `issue_student_session(p_username, p_pin)` to validate Bcrypt PIN hashes (`authenticate_student`), enforce lockouts/throttling, and record a SHA-256 hashed session token in `public.student_sessions` (4-hour expiry).
2. `student-auth` then generates a short-lived Supabase Auth JWT (`access_token` + `refresh_token`) via `auth.admin.generateLink` + `verifyOtp` so `auth.uid()` resolves natively in PostgreSQL RLS.
3. Because Supabase JWTs remain cryptographically valid until expiry, every privileged student RPC (`submit_classroom_score`, `join_classroom_session`, `set_participant_ready`, `update_participant_display`) and `getCurrentUserProfile()` additionally check `has_active_student_session(auth.uid())` + `profiles.role = 'student'` + `profiles.status = 'active'`.

## 5. Student Session Lifecycle

- **Login:** `studentLoginWithUsername` $\rightarrow$ `student-auth` Edge Function $\rightarrow$ `issue_student_session` + `verifyOtp` $\rightarrow$ `supabase.auth.setSession()`.
- **Refresh / Restoration:** `getCurrentUserProfile()` calls `supabase.auth.getUser()`, loads `profiles`, and verifies `has_active_student_session(user.id)`. Revoked/expired/suspended students are immediately signed out.
- **Logout:** `signOutUser()` invokes `revoke_all_my_student_sessions()` and `revoke_student_session()`, clears `sessionStorage`/`localStorage`, and calls `supabase.auth.signOut()`.
- **PIN Reset & Suspension:** Both `reset_student_pin()` and `admin_update_user_status(..., 'suspended')` immediately set `student_sessions.revoked_at = now()`, blocking subsequent privileged RPCs even with an existing JWT.

## 6. Account Deletion Recovery Architecture

`admin-delete-user` executes a 2-phase idempotent workflow backed by `public.account_deletion_jobs`:
1. `admin_begin_user_deletion(p_user_id, p_reason)`: Verifies `is_admin()` (and `is_super_admin` for admin targets), suspends the profile, revokes `student_sessions`, creates/retries the job (`pending_auth_delete`), and logs `USER_DELETION_INITIATED` on initial attempt.
2. `adminClient.auth.admin.deleteUser(userId)`: Runs **before** deleting application records. If Auth deletion fails, `admin_record_deletion_failure` records `failed_auth_delete` and returns HTTP 502 (`recoverable: true`) while the account remains suspended.
3. `admin_finalize_user_deletion(p_user_id, p_reason)`: Deletes `student_sessions`, `student_credentials`, and `profiles`, marks job `completed`, and logs `USER_DELETED_PERMANENTLY` once (idempotent on retry).

## 7. Classroom Scoring Architecture

`submit_classroom_score(p_session_id, p_team_id, p_problem_id, p_answer, p_submission_id)` is restricted to `authenticated` active students with an active `student_sessions` row. It derives participant identity from `auth.uid()`, verifies session and team membership, prevents duplicate `submission_id` replays via `classroom_score_submissions`, enforces rate limits (20/min, 1s cooldown), evaluates `p_answer` against `classroom_session_problems` / `classroom_problems` server-side, and atomically updates `teams`, `classroom_sessions`, and `session_participants`.

## 8. Realtime Authorization Changes

`classroomService.ts` verifies session membership before subscribing, uses `{ private: true }` session-specific channels (`classroom_session_<id>`), sends only `SESSION_REFRESH` signals, and reloads authoritative state from PostgreSQL. SQL migration `20261125030000` defines `can_access_session_realtime(p_topic)` and attaches RLS policies to `realtime.messages`.

## 9. Seven-Module Scoring Migration

All 7 multiplayer modules under `src/features/multiplayer/modules/` (`FractionTeamChallenge`, `CollaborativeGridChallenge`, `TeamSymmetryChallenge`, `AbacusRelayChallenge`, `CoordinateDefenseChallenge`, `OpticsPredictionChallenge`, `NumberLineRaceChallenge`) now await `submitTeamAnswer('alpha', { problemId, answer, submissionId })` with canonical problem IDs registered in `classroom_problems`. `classroomService.ts` resolves the active session and server-assigned team in cloud mode and evaluates `DEV_PROBLEM_ANSWERS` in offline dev fallback.

## 10. Database & RLS Changes

Added forward-only migration [`20261125040000_phase_1_1_2_security_hardening.sql`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/migrations/20261125040000_phase_1_1_2_security_hardening.sql) on top of `20261125000000`–`20261125030000` without modifying historical migrations.

## 11. Administrative Security Changes

`AuthModal.tsx` quick demo fill buttons are gated strictly by `isDevFallback` with `student123` removed. Admin operations continue to enforce `is_admin()`, `is_super_admin` for admin role changes/deletions, internal-only `log_admin_audit_event()`, and zero production fixture fallbacks in `adminService.ts`.

## 12. Files Created and Modified

See [`PHASE_1_1_2_FILE_MANIFEST.md`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/PHASE_1_1_2_FILE_MANIFEST.md) for the complete inventory.

## 13. Remaining Known Limitations

1. Cross-system operations between Supabase Auth and PostgreSQL are eventually consistent via `account_deletion_jobs` rather than single-transaction XA.
2. Live Supabase Realtime WebSocket delivery, Deno Edge Function HTTP runtime, and real `pgcrypto` Bcrypt timing were not executed locally because Supabase CLI and Docker daemon are unavailable in this environment.

## 14. Risks Requiring External Infrastructure Validation

1. Deploy migrations and Edge Functions (`student-auth`, `admin-delete-user`) to an isolated staging Supabase project and verify `realtime.messages` pub/sub and `pgcrypto` Bcrypt end-to-end.
2. Run `npx playwright test` in a browser-enabled CI/staging runner.
