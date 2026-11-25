# ZIRNA STEM STUDIO — Row-Level Security (RLS) & Access Control Matrix

**Document ID:** SEC-RLS-MATRIX-01  
**Project:** ZIRNA STEM Studio (MEC)  
**Revision:** Phase 1.1 Hardening  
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
| **`public.classroom_sessions`** | Public (Lobby/Active) or Host/Admin | Certified Teachers (`is_teacher()`), Admin | Session Host (`host_id = auth.uid()`), Admin | Session Host, Admin | Host ownership required for status changes. Anonymous users cannot mutate sessions. |
| **`public.session_participants`**| Public (In Session) | Self (`user_id = auth.uid()`) or RPC | Self or Admin | Session Host, Admin | Anti-tampering: students cannot modify other students' participant records. |
| **`public.teams`** | Public (In Session) | Session Host (via RPC) | **NONE** (Direct write revoked; RPC only) | Session Host (Cascade) | Score updates must execute through `submit_classroom_score()` RPC with anti-cheat point limits. |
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
| `public.log_admin_audit_event(p_action, p_target, p_details, p_status)` | `UUID` | `authenticated` | Restricts audit creation to verified admins. Pulls admin ID and email authoritatively from server context. |
| `public.admin_update_user_status(p_user_id, p_new_status, p_reason)` | `boolean` | `authenticated` | Atomically updates `profiles.status` and logs audit entry. |
| `public.admin_update_user_role(p_user_id, p_new_role, p_reason)` | `boolean` | `authenticated` | Atomically updates `profiles.role` and logs audit entry. |
| `public.admin_terminate_session(p_session_id, p_reason)` | `boolean` | `authenticated` | Atomically completes live session and logs audit entry. |
| `public.create_classroom_session(...)` | `JSONB` | `authenticated` | Verifies host is active teacher/admin. Initializes clean teams with 0 fake participants. |
| `public.join_classroom_session(...)` | `JSONB` | `anon, authenticated` | Validates session code server-side and assigns balanced team. |
| `public.submit_classroom_score(...)` | `JSONB` | `anon, authenticated` | Server-validates score points (0–100), updates participant and team scores atomically (anti-cheat). |
| `public.update_classroom_session_lifecycle(...)` | `boolean` | `authenticated` | Verifies caller is session host or admin before updating lifecycle state. |
