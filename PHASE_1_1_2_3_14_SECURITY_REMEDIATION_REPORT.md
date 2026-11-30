# ZIRNA STEM STUDIO — Phase 1.1.2.3.14 Security Blocker Closure Report

**Branch:** `audit/phase-1`  
**Baseline:** Phase 1.1.2.3.13 (`d72ebf7131107cc64d0efb84a49067d2ed363cc2`)  
**Production Branch Status:** `ver` & `main` untouched (zero production changes deployed or pushed)  
**Assessment Status:** Remediation Complete — Submitted for Independent Security Re-Audit (Not Self-Approved)

---

## 1. Executive Summary of Closed Findings

| Finding | Severity | Remediation Summary | Verification Proof |
| :--- | :--- | :--- | :--- |
| **CRITICAL-01** | Critical | Dropped permissive `"Public read profiles"` policy (`FOR SELECT USING (true)`), revoked `profiles` privileges from `anon` and `PUBLIC`, restricted `authenticated` `SELECT` to self (`auth.uid() = id`), active admins (`is_admin()`), and assigned active teachers (`is_teacher() AND role = 'student' AND is_teacher_of_student(id)`), and replaced all client `.select('*')` queries on `profiles` with explicit column lists excluding `temporary_pin`. | `TEST-P14-01`, `PG-22`, `PRV-01`, PostgreSQL replay privilege audit |
| **CRITICAL-02** | Critical | Added idempotent chronological prerequisite migration `20261113005000_prerequisite_admin_enum_classroom_and_teacher_helper.sql` (`'admin'` enum value, `profiles.classroom_id`, `public.is_teacher()`) without altering any previously applied migration, and removed all 3 schema shims from `scripts/db-security-tests.mjs`. All 25 migrations replay cleanly from an empty PostgreSQL 16.16 database with zero shims. | `scripts/verify-clean-migration-replay.mjs` (25/25 applied cleanly), `TEST-MIG-01A/B` |
| **HIGH-01** | High | Strictly gated all demo credentials, quick-fill buttons, and dev fixture arrays (`INITIAL_DEMO_USERS`, `INITIAL_TEACHER_APPLICATIONS`, `INITIAL_USERS`, `INITIAL_CLASSROOMS`, `INITIAL_SESSIONS`) behind `import.meta.env.DEV`, and removed fallback demo usernames/emails from `AuthPageView.tsx`, `AuthModal.tsx`, `AdminLoginView.tsx`, `AdminDashboardLayout.tsx`, `StudentNavigation.tsx`, and `StudentHub.tsx`. | `AUTH-01`, `AUTH-02`, `npm run build` + `scripts/verify-prod-bundle.mjs` (0 leaks across 14 `dist/` assets) |
| **HIGH-02** | High | Updated `supabase/functions/student-auth/index.ts` to extract single-IP `cf-connecting-ip` / `x-real-ip` headers (ignoring untrusted comma-chained `x-forwarded-for`) and forward `p_client_ip` into `issue_student_session` -> `authenticate_student`. Replaced 2-arg RPC overloads with 3-arg hardened RPCs enforcing independent IP & account buckets locked in deterministic `ORDER BY bucket_key FOR UPDATE` order, short bounded credential cooldown (`30s`–`120s` max vs 15m DoS lockouts), full reset of credential & account bucket state on valid sign-in, and safe `auth_security_events` logging (zero plaintext PINs). | `EDGE-03`, `TEST-P14-02`, `PG-20` (concurrent brute-force serialization) |
| **MEDIUM-01** | Medium | Replaced split client-side `teacher_applications` / `profiles` updates in `reviewTeacherApplication()` (`src/features/auth/services/authService.ts`) with atomic, auditable `public.admin_review_teacher_application(UUID, TEXT, TEXT)` `SECURITY DEFINER` RPC enforcing `is_admin()`, row locking (`FOR UPDATE`), pending-status check, profile existence & role/status eligibility validation, single-transaction updates, and `log_admin_audit_event()`. | `TEST-P14-03`, `PG-21` (concurrent review race serialization), `PRV-01` |
| **MEDIUM-02** | Medium | Refactored `src/utils/consentManager.ts` into a central consent enforcement layer (`isStorageCategoryAllowed`, `readConsentedStorage`, `writeConsentedStorage`, `purgeDisallowedStorage`) wired across optional writes in `src/i18n/index.tsx`, `src/modules/fraction-grid/App.tsx`, `ChallengePanel.tsx`, `src/modules/symmetry-match/App.tsx`, and `symmetry-match/i18n/index.tsx`. Rejecting non-essential storage or withdrawing consent immediately purges optional keys while preserving essential auth/consent and third-party keys. | `CONSENT-01`, `SEC-12` (Chromium desktop + mobile E2E) |
| **MEDIUM-03** | Medium | Replaced the incomplete/mismatched 6-key list in `consentManager.ts` with `APP_STORAGE_INVENTORY` (24 app-owned keys matching actual module keys `symmetry_mirror_match_language_v1` & `symmetry_mirror_match_stats_v1`, plus hub/guest/dev keys), updated `DataDeletionView.tsx` to export all app-owned entries, invoke `signOutUser()`, purge all app-owned keys without touching unrelated third-party storage, and replaced the false `"does not maintain remote user databases"` copy with an accurate local-vs-cloud explanation. | `CONSENT-01`, `SEC-08`, `SEC-12` |

---

## 2. Database Migrations & Lock/Accounting Preservation

- **Preserved Invariants:** Zero modifications were made to the Phase 1.1.2.3.11–3.13 XP ledger parity architecture, `pg_advisory_xact_lock(1001, 1)` XP barrier, `admin_adjust_student_xp()` clamped floor accounting, or attempt-issuance/authorization lock hierarchy (`classroom_problems` -> `profiles` -> `student_sessions` -> `student_activity_attempts`). All 31 existing PostgreSQL 16 concurrency tests pass unchanged alongside 3 new PG16 tests (`PG-20`..`PG-22`).
- **New Forward Migrations:**
  1. `supabase/migrations/20261113005000_prerequisite_admin_enum_classroom_and_teacher_helper.sql`
  2. `supabase/migrations/20261127030000_phase_1_1_2_3_14_profile_rls_auth_rate_limit_and_teacher_review.sql`
- **Production Migration Repair / Backfill Checklist (IMPORTANT):**
  - On **fresh/empty environments**: running `supabase db push` / chronological SQL replay applies all 25 migrations cleanly with zero manual intervention.
  - On **already-provisioned environments** (which already applied `20261113010000`+ in history):
    - Before applying `20261127030000`, record `20261113005000` in migration history using `supabase migration repair --status applied 20261113005000` (all statements inside `20261113005000` are also idempotent `IF NOT EXISTS` / `CREATE OR REPLACE`).
    - Then apply `20261127030000_phase_1_1_2_3_14_profile_rls_auth_rate_limit_and_teacher_review.sql` to enforce `profiles` RLS, updated 3-arg student-auth RPCs + `auth_security_events`, and `admin_review_teacher_application()`.
    - Redeploy the updated Edge Function (`supabase functions deploy student-auth`) simultaneously so `p_client_ip` forwarding is live.

---

## 3. Edge Function Proxy-Trust & Anti-Weaponization Model (`HIGH-02`)

- **Edge extraction (`supabase/functions/student-auth/index.ts`):** Reads single-IP `cf-connecting-ip` first, then `x-real-ip`. Any header containing `,` or non-IP characters is discarded (`null`), and arbitrary `X-Forwarded-For` header chains are never trusted.
- **Database enforcement (`authenticate_student` / `issue_student_session`):**
  - Validates `p_client_ip` with native PostgreSQL `::inet` before bucketing (`student_auth:ip:<ip>`). Unresolved IPs skip IP bucketing rather than pooling into a global `'untrusted_ip'` DoS bucket.
  - Evaluates `student_auth:acct:<username>` independently, locking requested bucket rows in lexicographical `ORDER BY bucket_key FOR UPDATE` order.
  - Uses short, bounded cooldowns (`30s` at 5 failures, capped at `120s` at 8+ failures) on `student_credentials` + `120s` per-account velocity cooldown so unauthenticated callers cannot lock legitimate students out for 15+ minutes, while preserving constant-time `crypt()` work and generic error messages.
  - Clears `failed_attempts`, `locked_until`, and `auth_rate_limits` account counters immediately upon successful authentication.

---

## 4. Production Administrator & Bundle Readiness Checklist (`HIGH-01`)

1. **Bundle Verification:** `npm run build` followed by `node scripts/verify-prod-bundle.mjs` verified zero occurrences of demo usernames, emails, PINs, passwords, or quick-fill labels across all 14 files in `dist/`.
2. **Production Admin Verification Steps (Pre-Release):**
   - Confirm at least one real institutional admin exists in `auth.users` & `public.profiles` (`role = 'admin'`, `status = 'active'`, `is_super_admin = true` for owner).
   - Confirm no seeded development emails (`admin@zirnastem.org`, `teacher@zirnastem.org`) or placeholder PIN accounts (`alex.class06`) remain active in production `auth.users` / `public.profiles` / `public.student_credentials`.
   - Confirm `VITE_SUPABASE_URL` & `VITE_SUPABASE_ANON_KEY` are configured in deployment CI so `isDevFallback` evaluates `false` cleanly across all runtimes.
