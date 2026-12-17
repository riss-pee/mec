# Threat Model: Zirna STEM Studio

## System Overview
Zirna STEM Studio is a React + Vite educational web application backed by Supabase (PostgreSQL RLS + `SECURITY DEFINER` RPCs + GoTrue Auth + Deno Edge Functions). Students use username + PIN credentials minted via Edge Functions into native GoTrue sessions; teachers and administrators authenticate via Supabase Auth email/password. An offline `isDevFallback` mock mode exists strictly inside `import.meta.env.DEV` builds when Supabase environment variables are absent.

## Principals
- `anon`: Unauthenticated internet visitor. Can view public hub pages, achievements catalog, module configs, submit privacy requests, and call `submit_teacher_application()`. Cannot read `public.profiles`, `student_credentials`, `student_sessions`, `auth_security_events`, or `teacher_applications`.
- `guest`: Client-only explorer (`isGuest = true`) with no database session or XP persistence.
- `student`: Authenticated `role = 'student'` with `status = 'active'` and a valid, unrevoked, unexpired `student_sessions` row bound to GoTrue JWT `session_id`. Can read/update only safe display columns on their own `profiles` row, join active classroom sessions, issue learning attempts, and submit answers via server-authoritative RPCs.
- `teacher`: Authenticated `role = 'teacher'` with `status = 'active'`. Can view assigned student profiles (`is_teacher_of_student`), host classroom sessions, assign problems/teams, reset PINs for assigned students, and provision student accounts via the `teacher-provision-student` Edge Function.
- `admin` / `super_admin`: Authenticated `role = 'admin'` with `status = 'active'`. Can view all profiles, manage user/classroom status, review teacher applications (`admin_review_teacher_application`), adjust student XP within the zero-point ledger floor (`admin_adjust_student_xp`), and initiate 2-phase user deletion (`admin-delete-user`). Role elevation to `'admin'` requires `is_super_admin = true`.
- `service_role`: Server-only privilege held exclusively inside Supabase Edge Functions (`student-auth`, `admin-delete-user`, `teacher-provision-student`).

## Trust Boundaries & Surfaces
- Browser client -> PostgREST (`public.*` tables & RPCs under `anon` / `authenticated` JWT claims).
- Browser client -> Supabase Edge Functions (`student-auth`, `admin-delete-user`, `teacher-provision-student`).
- Edge Functions -> PostgreSQL `service_role` RPCs and Supabase Auth Admin API.
- Database trigger boundaries (`on_auth_user_created` -> `handle_new_user()`, `trg_prevent_self_admin`).

## Security Invariants
- **Profile Privacy & Column Least Privilege:** `anon` and `PUBLIC` have zero table grants on `public.profiles`; `authenticated` has `SELECT` governed by row-scoped RLS (self, assigned teacher, or admin) and `UPDATE` strictly on safe display columns `(display_name, nickname, avatar, avatar_id, school_name, grade, updated_at)` with zero direct `INSERT`/`DELETE`.
- **Teacher Application Binding & Anti-Squatting:** `public.teacher_applications` denies direct client inserts; all applications enter as `'pending'` via `submit_teacher_application()` with advisory locking and `applicant_user_id` binding for authenticated callers. `admin_review_teacher_application()` verifies `auth.users.email_confirmed_at` when present and rejects unauthenticated student-account elevation.
- **Session Binding:** Student RPCs require `auth.uid()` + native GoTrue `session_id` matching an unrevoked, non-expired `student_sessions` row locked `FOR SHARE` and evaluated against fresh `clock_timestamp()`.
- **XP Ledger Parity & Reconciliation Concurrency:** `profiles.points = SUM(xp_award_ledger.xp_awarded)` is preserved atomically across `submit_classroom_score()`, `record_learning_activity()`, `admin_adjust_student_xp()`, and `run_xp_reconciliation()` using the shared/exclusive `(1001, 1)` advisory barrier and consistent `profiles -> xp_award_ledger` lock order.
- **Client IP & Rate Limits:** `student-auth` and `authenticate_student()` ignore untrusted multi-hop `X-Forwarded-For` headers and enforce isolated IP and account buckets without global lockouts.
- **Production Bundle Hygiene:** Demo credentials and local mock users are strictly eliminated from `vite build` output (`import.meta.env.DEV && isDevFallback`), and optional browser storage respects user consent (`consentManager.ts`).

## Wanted
- Any path allowing `anon`, `student`, or `teacher` to escalate `profiles.role`, `profiles.status`, `profiles.is_super_admin`, or `profiles.points`.
- Any path bypassing `student_sessions` revocation, `auth.uid()` checks, classroom membership/host authorization, or activity eligibility rules.
- Cross-tenant PII exposure (`profiles`, `student_credentials`, `auth_security_events`, `teacher_applications`, `privacy_requests`).
- Concurrency races or lock inversions corrupting `profiles.points`, `xp_award_ledger`, attempt limits, or auth-state checks.
- Missing error checks in Edge Functions (`student-auth`, `admin-delete-user`, `teacher-provision-student`) or leakage of demo credentials / plaintext PINs into production bundles or audit logs.

## Not Wanted
- Hardcoded classroom mock arrays used strictly inside `isDevFallback` (`import.meta.env.DEV && !isSupabaseConfigured`).
- Style, lint, or micro-optimization suggestions without a concrete security boundary crossing.
- Operational/deployment steps covered in `PHASE_1_1_2_3_15_DEPLOY_RUNBOOK.md`.

## Validation
- Database policy/RPC findings must cite exact SQL function/policy names, caller roles, and PostgreSQL lock/grant behavior.
- Frontend findings must trace a reachable production code path (not dead-code-eliminated `import.meta.env.DEV` branches).
