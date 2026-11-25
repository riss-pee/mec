# ZIRNA STEM STUDIO — Row-Level Security (RLS) & Access Control Matrix

**Document ID:** SEC-RLS-MATRIX-01  
**Project:** ZIRNA STEM Studio (MEC)  
**Revision:** Phase 1.1.1 Critical Security Hardening  
**Target Branch:** `audit/phase-1`  
**Date:** November 2026  
**Auditor / Security Architect:** Antigravity Application Security & Database Architecture Engine  

---

## 1. Security Architecture Principles

1. **Deny by Default:** Every relational table in the `public` schema has Row-Level Security enabled (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`). With zero matching policies, access evaluates to `false`.
2. **Explicit Role Isolation:** Permissions are scoped to authenticated caller UUID (`auth.uid()`) and verified server-side roles (`is_admin()`, `is_teacher()`).
3. **Privilege Escalation Prevention:** Triggers and security-definer guards prevent users from self-assigning `admin` or `teacher` privileges.
4. **Append-Only Immutable Ledgers:** Sensitive audit and privacy tracking tables strictly prohibit `UPDATE` and `DELETE` operations.
5. **No Direct Credential Access:** Credential tables (`student_credentials`) revoke all direct table operations from client roles; access is mediated exclusively via secure RPC functions.

---

## 2. Exhaustive Table-Level Access Control Matrix

| Table Name | SELECT (Read) | INSERT (Create) | UPDATE (Modify) | DELETE (Remove) | Security Controls & Enforcement |
|---|---|---|---|---|---|
| **`public.profiles`** | Public (Anon & Auth) | Authenticated (Self or Teacher provisioning) | Self (`auth.uid() = id`), Admin, or assigned Teacher | Admin only | Direct role escalation blocked by `prevent_self_admin_registration()` trigger. Plaintext PIN column purged. |
| **`public.student_credentials`** | **NONE** (Revoked) | **NONE** (Revoked) | **NONE** (Revoked) | Cascade from Profile | **Zero client table access**. Read/write mediated exclusively through `authenticate_student()` and `provision_student_credential()`. |
| **`public.classrooms`** | Enrolled Students, Owner Teacher, Admin | Certified Teachers (`is_teacher()`), Admin | Classroom Teacher (`teacher_id = auth.uid()`), Admin | Classroom Teacher, Admin | Teachers can only manage classrooms they own. Students cannot modify classrooms. |
| **`public.classroom_members`** | Enrolled Student, Classroom Teacher, Admin | Classroom Teacher, Admin | Admin only | Classroom Teacher, Admin | Links students to classrooms. Unrelated teachers cannot inspect or enroll students. |
| **`public.classroom_sessions`** | Session Members, Host, or Admin (`authenticated`) | Certified Teachers (`is_teacher()`), Admin | Session Host (`host_id = auth.uid()`), Admin | Session Host, Admin | Anon access revoked. Code lookup happens strictly inside `join_classroom_session()` RPC. |
| **`public.session_participants`**| Session Members, Host, or Admin (`authenticated`) | **NONE** (Direct insert revoked; `join_classroom_session` RPC) | **NONE** (Direct update revoked; narrow RPCs only) | Session Host, Admin | Anti-tampering: students cannot modify scores, team assignments, or other participants. |
| **`public.teams`** | Session Members, Host, or Admin (`authenticated`) | Session Host (via RPC) | **NONE** (Direct write revoked; RPC only) | Session Host (Cascade) | Score updates must execute through `submit_classroom_score()` RPC with server-side answer validation. |
| **`public.classroom_problems`** | **NONE** (Revoked) | Admin/Service only | Admin/Service only | Admin/Service only | Expected answers hidden from client roles; evaluated inside `submit_classroom_score()`. |
| **`public.classroom_score_submissions`** | **NONE** (Revoked) | **NONE** (RPC only) | **NONE** | Cascade | Enforces unique `submission_id` idempotency and submission rate limiting. |
| **`public.student_sessions`** | **NONE** (Revoked) | **NONE** (RPC only) | **NONE** (RPC only) | Cascade | Tracks SHA-256 hashes of short-lived student session tokens; revoked on logout/suspension. |
| **`public.auth_rate_limits`** | **NONE** (Revoked) | **NONE** (RPC only) | **NONE** (RPC only) | **NONE** | IP-bucket request throttling beyond per-account lockout. |
| **`public.classroom_teams`** | Enrolled Classroom Members, Teacher, Admin | Classroom Teacher (`is_teacher()`), Admin | Classroom Teacher, Admin | Classroom Teacher, Admin | Squad teams for persistent classrooms. |
| **`public.team_members`** | Classroom Members, Teacher, Admin | Classroom Teacher, Admin | Classroom Teacher, Admin | Classroom Teacher, Admin | Squad roster mapping. |
| **`public.teacher_applications`**| Admin only (`is_admin()`) | Public visitors (submission) | Admin only (`is_admin()`) | Admin only (`is_admin()`) | Institutional accreditation. Only verified MEC directors can review and approve applications. |
| **`public.admin_audit_logs`** | Admin only (`is_admin()`) | **NONE** (Direct insert revoked; RPC only) | **NONE** (Disallowed) | **NONE** (Disallowed) | **Immutable security audit ledger**. Inserts mediated strictly via `log_admin_audit_event()`. |
| **`public.privacy_requests`** | Requester (Self) or Admin | Public users (submission) | Admin only (`is_admin()`) | Admin only (`is_admin()`) | DPDP Act 2023 subject access requests. |
| **`public.platform_settings`** | Public (Anon & Auth) | Admin only (`is_admin()`) | Admin only (`is_admin()`) | Admin only (`is_admin()`) | Global system configuration. Non-admins cannot alter system settings or maintenance mode. |
| **`public.module_configs`** | Public (Anon & Auth) | Admin only (`is_admin()`) | Admin only (`is_admin()`) | Admin only (`is_admin()`) | Administrative STEM curriculum overrides. |
| **`public.learning_activity`** | Self (`user_id = auth.uid()`) or Admin | Authenticated Self | Admin only | Admin only | Immutable student challenge completion log. |
| **`public.user_achievements`** | Self or Admin | Authenticated Self | Authenticated Self | Admin only | Tracks unlocked badges and milestones. |
| **`public.assignments`** | Enrolled Classroom Students, Teacher, Admin | Classroom Teacher, Admin | Classroom Teacher, Admin | Classroom Teacher, Admin | Homework and challenge assignments. |
| **`public.assignment_submissions`**| Submitting Student, Teacher, Admin | Submitting Student | Submitting Student or Teacher (grading) | Admin only | Prevents students from tampering with other submissions. |

---

## 3. Trusted Security Definer Functions & Execution Grants

All administrative and credential RPC functions run under `SECURITY DEFINER` with fixed search paths:

```sql
SET search_path = public, pg_temp;
```

This prevents malicious search-path hijacking attacks.

| Function Name | Return Type | Execution Grant | Purpose & Security Guarantees |
|---|---|---|---|
| `public.is_admin()` | `boolean` | `authenticated` | Verifies caller has `role = 'admin'` AND `status = 'active'`. Suspended admins return `false`. |
| `public.is_teacher()` | `boolean` | `authenticated` | Verifies caller has `role = 'teacher'` AND `status = 'active'`. Suspended teachers return `false`. |
| `public.authenticate_student(p_username, p_pin)` | `JSONB` | `anon, authenticated` | Validates username and salted Bcrypt PIN hash. Enforces 5-attempt lockout (15 mins). Never returns pin hash. |
| `public.provision_student_credential(p_student_id, p_username, p_pin)` | `boolean` | `authenticated` | Restricts provisioning to verified active teachers/admins. Inserts salted Bcrypt hash into `student_credentials`. |
| `public.reset_student_pin(p_student_id, p_new_pin)` | `boolean` | `authenticated` | Restricts PIN reset to student's assigned teacher or admin. |
| `public.log_admin_audit_event(p_action, p_target, p_details, p_status)` | `UUID` | **REVOKED** (Internal RPC only) | Internal-only helper called inside atomic admin RPCs. No hardcoded email/IP fallbacks. |
| `public.admin_update_user_status(p_user_id, p_new_status, p_reason)` | `boolean` | `authenticated` | Atomically updates `profiles.status`, revokes `student_sessions`, and logs audit entry. |
| `public.admin_update_user_role(p_user_id, p_new_role, p_reason)` | `boolean` | `authenticated` | Requires `is_super_admin` for admin role changes; blocks self-modification. |
| `public.admin_terminate_session(p_session_id, p_reason)` | `boolean` | `authenticated` | Atomically completes live session and logs audit entry. |
| `public.admin_delete_user_account(p_user_id, p_reason)` | `boolean` | `authenticated` | Atomically deletes credentials, sessions, profile, and logs audit entry (`is_super_admin` for admins). |
| `public.create_classroom_session(...)` | `JSONB` | `authenticated` | Verifies host is active teacher/admin. Initializes clean teams with 0 fake participants. |
| `public.join_classroom_session(...)` | `JSONB` | `authenticated` | Requires active authenticated user (`auth.uid()`), validates session code, assigns balanced team. |
| `public.submit_classroom_score(...)` | `JSONB` | `authenticated` | Derives participant from `auth.uid()`, validates problem/answer server-side, enforces idempotency & rate limits. |
| `public.set_participant_ready(...)` / `update_participant_display(...)` | `boolean` | `authenticated` | Narrow RPCs allowing participants to update only `is_ready`, `display_name`, or `avatar`. |
| `public.can_access_session_realtime(p_topic)` | `boolean` | `authenticated` | Authorizes private `classroom_session_<uuid>` Realtime channels via `realtime.messages` RLS. |
| `public.update_classroom_session_lifecycle(...)` | `boolean` | `authenticated` | Verifies caller is session host or admin before updating lifecycle state. |
