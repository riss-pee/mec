# Phase 1.1.2.3.15 — Production Rollout & Cutover Runbook

This runbook documents the required deployment order when promoting security fixes from `audit/phase-1` to production (`ver`).

Frontend authentication and provisioning flows in Phase 1.1.2.3.15 depend on both database changes (`20261127040000`) and a new Supabase Edge Function (`teacher-provision-student`). **Do not deploy the frontend bundle ahead of the backend.**

---

## Mandatory Rollout Order

### 1. Pre-Flight Database Inspection (Read-Only)
Verify historical records before applying migrations so non-destructive assumptions hold:

1. Check for duplicate pending rows in `public.teacher_applications` (so `uq_teacher_applications_pending_email` applies cleanly):
   ```sql
   SELECT lower(trim(email)) AS normalized_email, COUNT(*) AS pending_count
   FROM public.teacher_applications
   WHERE status = 'pending'
   GROUP BY lower(trim(email))
   HAVING COUNT(*) > 1;
   ```
2. Check for historical duplicate `public.profiles.email` entries (if any exist, rejections still succeed via `admin_review_teacher_application`, while ambiguous approvals intentionally require manual resolution).

### 2. Database Migration Cutover
Apply all pending migrations through `20261127040000_phase_1_1_2_3_15_protect_profile_email_and_teacher_review_binding.sql`:

1. If deploying onto an existing database that already applied `20261113010000`+ prior to adding `20261113005000`, mark/apply the idempotent prerequisite migration safely per `supabase/migrations/20261113005000_prerequisite_admin_enum_classroom_and_teacher_helper.sql`:
   - `supabase migration repair --status applied 20261113005000` (only when `20261113010000`+ is already applied in production).
2. Run forward migrations up to `20261127040000`.
3. Confirm post-migration privileges match expectations:
   - `authenticated` has `UPDATE` only on `(display_name, nickname, avatar, avatar_id, school_name, grade, updated_at)` on `public.profiles`, and zero `INSERT`/`DELETE` on `public.profiles`.
   - `anon` and `authenticated` have zero direct `INSERT` on `public.teacher_applications`.
   - `public.submit_teacher_application(TEXT, TEXT, TEXT, TEXT, TEXT)` grants `EXECUTE` to `anon, authenticated`.

### 3. Edge Function Deployment
Deploy all Edge Functions **before** serving the updated frontend:

- `supabase functions deploy student-auth`
- `supabase functions deploy admin-delete-user`
- `supabase functions deploy teacher-provision-student` *(new in Phase 1.1.2.3.15 — required by `createStudentAccount()`)*

Confirm Edge Function secrets are set (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).

### 4. Frontend Deployment
1. Build production assets (`npm run build`).
2. Verify bundle hygiene (`node scripts/verify-prod-bundle.mjs` -> 12/12 checks passed).
3. Publish `dist/` to hosting only after Steps 2 and 3 succeed.

### 5. Post-Cutover Smoke Checks
- Student self-update (`updateStoredProfile`) succeeds for display fields (`nickname`, `avatar`) and rejects `email`/`username`/`role`/`points` updates.
- Teacher account provisioning via `teacher-provision-student` returns temporary credentials and creates both `auth.users` and `public.profiles` + `student_credentials`.
- Public teacher application (`submit_teacher_application`) deduplicates duplicate pending requests and rejects mismatched authenticated caller emails.
- Admin review (`admin_review_teacher_application`) enforces email confirmation and rejects unauthenticated student-account promotion.

### 6. Optional Merge-Time Repository Archive Pruning
Historical audit packages (`PHASE_1_*_REVIEW_PACKAGE.zip`), phase `.patch` snapshots, phase report markdown files, and raw `logs/` directories are preserved on `audit/phase-1` for audit traceability. When preparing a clean release merge into `ver`:
1. Preview removable audit artifacts: `node scripts/prune-audit-archives.mjs`
2. Prune them on the release merge branch: `node scripts/prune-audit-archives.mjs --apply`
3. Keep `supabase/migrations/`, `supabase/functions/`, `src/`, `scripts/`, `e2e/`, `.github/workflows/`, and `.security-audit/threat-model.md`.
