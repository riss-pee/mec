# ZIRNA STEM STUDIO — Phase 1.1.1 Critical Security Remediation Report

**Target Branch:** `audit/phase-1`  
**Baseline Commit:** `8234a46`  
**Date:** November 25, 2026  

---

## 1. Executive Summary

Phase 1.1.1 resolves the remaining critical security vulnerabilities identified during the independent source-code review of Phase 1.1. All database remediations are delivered in forward-only migration [`20261125030000_phase_1_1_1_security_hardening.sql`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/migrations/20261125030000_phase_1_1_1_security_hardening.sql), paired with Supabase Edge Functions (`student-auth`, `admin-delete-user`), hardened frontend services (`authService.ts`, `classroomService.ts`, `adminService.ts`), and an isolated PostgreSQL security test suite (`scripts/db-security-tests.mjs`).

---

## 2. Priority-by-Priority Remediation Evidence

1. **Priority 1 — Classroom Scoring Vulnerabilities (`submit_classroom_score`):**
   - Revoked `EXECUTE` from `anon` and `public`; granted exclusively to `authenticated`.
   - Removed client-supplied `p_participant_id`, `p_is_correct`, and `p_points` parameters.
   - Participant identity is derived strictly from `auth.uid()` and verified against `session_participants` and `p_team_id`.
   - Added `classroom_problems` and `classroom_session_problems` (direct `SELECT` revoked from client roles) for server-side expected answer evaluation.
   - Added `classroom_score_submissions` with `UNIQUE (session_id, participant_id, submission_id)` for idempotency and 20/min + 1s cooldown rate limiting.
2. **Priority 2 — Participant & Session RLS (`session_participants`, `teams`, `classroom_sessions`):**
   - Dropped all legacy permissive policies (`Anyone can view session participants`, `Authenticated or guest can join session`, `Participants can update own answers`, etc.) and revoked `anon` table access.
   - Restricted `SELECT` to `is_admin()`, `is_session_host(session_id)`, or `is_session_member(session_id)`.
   - Restricted `join_classroom_session` to `authenticated` active accounts and added narrow RPCs `set_participant_ready()` and `update_participant_display()`.
3. **Priority 3 — Student PIN Provisioning, Reset & Throttling:**
   - `authenticate_student()` now requires `role = 'student'` AND `status = 'active'`, locks credential rows `FOR UPDATE` to prevent concurrent lockout bypass, enforces numeric PIN format (`^[0-9]{4,8}$`), emits indistinguishable generic errors (`Invalid username or PIN code.`), and enforces IP-bucket throttling via `auth_rate_limits`.
   - `provision_student_credential()` and `reset_student_pin()` verify target `role = 'student'`, require `is_admin()` OR (`is_teacher()` AND classroom/teacher assignment), and enforce numeric PINs. Suspended teachers are rejected.
4. **Priority 4 — Trusted Student Session Mechanism:**
   - Implemented [`supabase/functions/student-auth/index.ts`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/functions/student-auth/index.ts) + `student_sessions` token ledger. See [`STUDENT_SESSION_AUTHENTICATION_DESIGN.md`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/STUDENT_SESSION_AUTHENTICATION_DESIGN.md).
5. **Priority 5 — Secure Realtime (`classroomService.ts` & `realtime.messages`):**
   - Verified session membership before subscribing; bound to private channels (`config: { private: true }`).
   - Added `can_access_session_realtime(p_topic)` and `realtime.messages` RLS policies.
   - Broadcasts send only `SESSION_REFRESH` signals; clients always reload authoritative state from PostgreSQL.
6. **Priority 6 — Hardened Administrative Audit & Account Deletion:**
   - Removed hardcoded `'admin@zirnastem.org'` and `'127.0.0.1'` fallbacks in `log_admin_audit_event()`. IP is extracted strictly from trusted proxy headers (`x-forwarded-for`, `cf-connecting-ip`) or stored as `NULL`.
   - Revoked `INSERT, UPDATE, DELETE, TRUNCATE` on `admin_audit_logs` and revoked direct client `EXECUTE` on `log_admin_audit_event()`.
   - Added `is_super_admin` guard to `admin_update_user_role()` and `admin_delete_user_account()` for admin role changes/deletions.
   - Created atomic RPCs (`admin_update_classroom_status`, `admin_update_module_config`, `admin_update_privacy_request`, `admin_update_platform_settings`, `admin_delete_user_account`) and Edge Function [`admin-delete-user`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/functions/admin-delete-user/index.ts).
7. **Priority 7 — Production Data Inconsistencies (`adminService.ts`):**
   - Removed `INITIAL_MODULES` fallback when DB returns empty; removed `INITIAL_PATHWAYS` production fallback (now queries `courses` table); replaced hardcoded `weeklyActivity` with real 7-day `learning_activity` aggregation; wired `updateClassroomStatus()` to `admin_update_classroom_status`.

---

## 3. Remaining Limitations & Staging Requirements

1. **Edge Function Deployment:** `student-auth` and `admin-delete-user` must be deployed to the staging/production Supabase project with `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` configured in Edge Function secrets before students/admins use those flows in cloud environments.
2. **Super-Admin Bootstrap:** At least one existing administrator in `profiles` must be marked `is_super_admin = true` via SQL console/service-role during staging deployment.
3. **Multiplayer Challenge Problem IDs:** The 7 multiplayer challenge UI components in `src/features/multiplayer/modules/` still pass legacy `(teamId, isCorrect, points)` in local dev fallback; in live Supabase sessions they must pass `{ problemId, answer, submissionId, sessionId }` matching `classroom_problems` / `classroom_session_problems`.
4. **Legacy Migration Replay:** On a brand-new empty PostgreSQL database, `20261113010000` and `20261113020000` require `'admin'` in `user_role_type`, `profiles.classroom_id`, and `is_teacher()` (already present in live Supabase, documented in `PHASE_1_1_1_SECURITY_TEST_REPORT.md`).
