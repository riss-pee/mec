# ZIRNA STEM STUDIO — Phase 1.1.2 Security Remediation Report

**Target Branch:** `audit/phase-1`  
**Reviewed Baseline Commit:** `ddd3329`  
**Date:** November 25, 2026  

---

## 1. Executive Summary

Phase 1.1.2 resolves all critical and high-priority findings from the independent review of `ddd3329`, focusing on live active-student session enforcement, end-to-end `student_sessions` ledger integration, recoverable 2-phase account deletion, proxy-safe rate limiting, balanced team assignment, and full multiplayer UI integration across all seven modules.

---

## 2. Files Changed & Migration Details

### Forward-Only SQL Migration
- [`supabase/migrations/20261125040000_phase_1_1_2_security_hardening.sql`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/migrations/20261125040000_phase_1_1_2_security_hardening.sql)
  - Aligns canonical `classroom_problems` expected answers with all 7 multiplayer UI modules.
  - Adds `has_active_student_session(p_student_id)` and `revoke_all_my_student_sessions()`.
  - Hardens `join_classroom_session()`, `submit_classroom_score()`, `set_participant_ready()`, and `update_participant_display()` to require `role = 'student'`, `status = 'active'`, AND an active non-revoked/non-expired `student_sessions` row.
  - Removes client-controlled team selection in `join_classroom_session()` and enforces server-balanced assignment.
  - Replaces shared fallback IP rate-limit bucket with `extract_trusted_client_ip()` + per-username fallback scoping (`student_auth:acct:<username>`).
  - Adds `public.account_deletion_jobs` and 2-phase deletion RPCs (`admin_begin_user_deletion`, `admin_record_deletion_failure`, `admin_finalize_user_deletion`).

### Edge Functions & Services
- [`supabase/functions/student-auth/index.ts`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/functions/student-auth/index.ts) — Calls `issue_student_session()` to persist a `student_sessions` ledger row before issuing a Supabase Auth JWT; revokes the ledger token if OTP exchange fails.
- [`supabase/functions/admin-delete-user/index.ts`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/functions/admin-delete-user/index.ts) — Executes recoverable 2-phase deletion: `admin_begin_user_deletion` $\rightarrow$ `auth.admin.deleteUser` (records failure on error for safe retry) $\rightarrow$ `admin_finalize_user_deletion`.
- [`src/features/auth/services/authService.ts`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/auth/services/authService.ts) — Verifies `has_active_student_session` on `getCurrentUserProfile()` and revokes `student_sessions` on `signOutUser()`.
- [`src/features/classroom/services/classroomService.ts`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/classroom/services/classroomService.ts) & [`src/features/classroom/components/ClassroomArenaView.tsx`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/classroom/components/ClassroomArenaView.tsx) — Uses server-assigned balanced team and evaluates `{ problemId, answer }` in local dev fallback against `DEV_PROBLEM_ANSWERS`.
- All 7 multiplayer modules under `src/features/multiplayer/modules/`:
  - `FractionTeamChallenge.tsx` (`fraction-team-1`)
  - `CollaborativeGridChallenge.tsx` (`grid-collab-1`)
  - `TeamSymmetryChallenge.tsx` (`symmetry-team-1`)
  - `AbacusRelayChallenge.tsx` (`abacus-relay-1`)
  - `CoordinateDefenseChallenge.tsx` (`coord-def-1`)
  - `OpticsPredictionChallenge.tsx` (`optics-pred-1`)
  - `NumberLineRaceChallenge.tsx` (`numline-race-1`)

---

## 3. Before-and-After Security Behaviour

| Area | Before (`ddd3329`) | After (Phase 1.1.2) |
|---|---|---|
| **Student RPCs with Existing JWT** | `submit_classroom_score` checked `auth.uid()` and membership, not live `role = 'student'`, `status = 'active'`, or `student_sessions`. | `submit_classroom_score`, `join_classroom_session`, `set_participant_ready`, and `update_participant_display` enforce live `role = 'student'`, `status = 'active'`, and `has_active_student_session(auth.uid())`. |
| **Student Session Lifecycle** | `student_sessions` table existed in SQL, but `student-auth` Edge Function called `authenticate_student()` instead of `issue_student_session()`. | `student-auth` calls `issue_student_session()`, `getCurrentUserProfile()` checks `has_active_student_session()`, `signOutUser()` calls `revoke_all_my_student_sessions()` + `revoke_student_session()`, and suspension / PIN reset immediately revoke `student_sessions`. |
| **Account Deletion** | `admin-delete-user` deleted `profiles` first, then `auth.users`; Auth failure left orphaned `auth.users` and non-retryable state. | `admin_begin_user_deletion` suspends target & creates `account_deletion_jobs`; `auth.admin.deleteUser` executes before `admin_finalize_user_deletion`; failures record `failed_auth_delete` and support idempotent retry without duplicate audit logs. |
| **Rate Limiting** | Missing IP headers collapsed all students into one `'student_auth:untrusted_ip'` bucket. | `extract_trusted_client_ip()` validates IPv4/IPv6 syntax; missing/spoofed headers fall back to per-username bucket `'student_auth:acct:<username>'`. |
| **Team Assignment** | `join_classroom_session` accepted `p_preferred_team` from client. | `p_preferred_team` is ignored; server assigns balanced teams (`ORDER BY cnt ASC, team_id ASC`) and prevents team hopping on re-join. |
| **Multiplayer UI** | 7 modules called legacy `submitTeamAnswer('alpha', isCorrect, 150)`. | All 7 modules send `{ problemId, answer, submissionId }`, and dev fallback evaluates answers against `DEV_PROBLEM_ANSWERS`. |

---

## 4. Known Limitations & Staging / Deployment Requirements

1. **Cross-System Atomicity:** Supabase Auth (`auth.users`) and PostgreSQL (`public`) are separate subsystems without distributed XA transactions. The 2-phase `account_deletion_jobs` workflow guarantees safe recovery, suspension during failure, and idempotent retries, rather than single-transaction cross-system atomicity.
2. **Edge Function Deployment:** `student-auth` and `admin-delete-user` must be deployed to staging Supabase with `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` configured.
3. **Real Supabase Staging Verification:** PGlite tests verify PostgreSQL RLS, triggers, and RPCs using a deterministic PL/pgSQL crypto shim; real `pgcrypto` Bcrypt timing, Edge Function HTTP flows, and live Supabase Realtime WebSocket authorization must be verified on an isolated staging Supabase project prior to production rollout.
