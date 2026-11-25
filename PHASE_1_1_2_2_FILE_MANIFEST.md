# ZIRNA STEM STUDIO — Phase 1.1.2.2 File Manifest

| File path | New/Modified | Reason | Finding addressed |
|---|---|---|---|
| `supabase/migrations/20261125060000_phase_1_1_2_2_session_and_progress_integrity.sql` | New | Native `auth_session_id` binding, `protect_profile_privileged_columns`, `xp_award_ledger`, `record_learning_activity()`, `admin_adjust_student_xp()`, hardened progress RLS | CRITICAL-01, CRITICAL-02 |
| `supabase/migrations/20261125050000_phase_1_1_2_1_critical_security_fixes.sql` | Existing | Phase 1.1.2.1 migration | Baseline |
| `supabase/migrations/20261125040000_phase_1_1_2_security_hardening.sql` | Existing | Phase 1.1.2 migration | Baseline |
| `supabase/migrations/20261125030000_phase_1_1_1_security_hardening.sql` | Existing | Phase 1.1.1 migration | Baseline |
| `supabase/migrations/20261125020000_classroom_authoritative_persistence.sql` | Existing | Classroom persistence | Baseline |
| `supabase/migrations/20261125010000_hardened_admin_audit_and_rbac.sql` | Existing | Admin RBAC | Baseline |
| `supabase/migrations/20261125000000_secure_student_credentials.sql` | Existing | Student credentials | Baseline |
| `supabase/migrations/20261113000000_classroom_multiplayer_auth.sql` | Existing | Initial schema | Baseline |
| `supabase/migrations/20261113010000_admin_platform_management.sql` | Existing | Admin schema | Baseline |
| `supabase/migrations/20261113020000_student_provisioning_and_approvals.sql` | Existing | Provisioning schema | Baseline |
| `supabase/functions/student-auth/index.ts` | Modified | Native `session_id` JWT binding, `verifyOtp` identity check, fail-closed Auth error checks | CRITICAL-01 |
| `supabase/functions/admin-delete-user/index.ts` | Existing | Recoverable deletion Edge Function | Baseline |
| `src/lib/supabase.ts` | Existing (Updated) | Explicit `detectSessionInUrl: true`, `persistSession: true`, `autoRefreshToken: true` | CRITICAL-01 |
| `src/features/auth/services/authService.ts` | Modified | Single-device `signOut({ scope: 'local' })` + `revoke_my_current_student_session()` | CRITICAL-01 |
| `src/features/auth/AuthContext.tsx` | Existing | Active status role guards | CRITICAL-01 |
| `src/features/dashboard/services/progressService.ts` | Modified | Server-authoritative `recordCompletedActivity()` & `fetchAuthoritativeProgress()`, disabled prod mocks | CRITICAL-02 |
| `src/features/dashboard/components/StudentDashboard.tsx` | Modified | Hydrates live progress from `fetchAuthoritativeProgress()` | CRITICAL-02 |
| `src/features/classroom/services/classroomService.ts` | Modified | Returns server `lastIsCorrect` and `lastPointsAwarded` | CRITICAL-02 |
| `src/features/multiplayer/modules/FractionTeamChallenge.tsx` | Modified | Awaits `recordCompletedActivity()` with `{ moduleId, activityId, answer, completionId }` | CRITICAL-02 |
| `src/features/multiplayer/modules/CollaborativeGridChallenge.tsx` | Modified | Awaits `recordCompletedActivity()` with server-validated contract | CRITICAL-02 |
| `src/features/multiplayer/modules/TeamSymmetryChallenge.tsx` | Modified | Awaits `recordCompletedActivity()` with server-validated contract | CRITICAL-02 |
| `src/features/multiplayer/modules/AbacusRelayChallenge.tsx` | Modified | Awaits `recordCompletedActivity()` with server-validated contract | CRITICAL-02 |
| `src/features/multiplayer/modules/CoordinateDefenseChallenge.tsx` | Modified | Awaits `recordCompletedActivity()` with server-validated contract | CRITICAL-02 |
| `src/features/multiplayer/modules/OpticsPredictionChallenge.tsx` | Modified | Awaits `recordCompletedActivity()` with server-validated contract | CRITICAL-02 |
| `src/features/multiplayer/modules/NumberLineRaceChallenge.tsx` | Modified | Awaits `recordCompletedActivity()` with server-validated contract | CRITICAL-02 |
| `scripts/db-security-tests.mjs` | Modified | Native `session_id` JWT claims + `TEST-25` through `TEST-28` for XP/progress security | Section 10 |
| `scripts/edge-function-tests.mjs` | Modified | Updated `EDGE-01` for native `session_id` binding and error checks | Section 10 |
| `e2e/security-verification.spec.ts` | Existing | Playwright security specs | Section 10 |
| `package.json`, `package-lock.json`, `playwright.config.ts`, `tsconfig.json` | Existing | Project & test configuration | Section 12E |
| `PHASE_1_1_2_2_REMEDIATION_REPORT.md` | New | Phase 1.1.2.2 remediation report | Section 13 |
| `PHASE_1_1_2_2_SECURITY_TEST_REPORT.md` | New | Phase 1.1.2.2 security test report | Section 13 |
| `PHASE_1_1_2_2_FILE_MANIFEST.md` | New | Phase 1.1.2.2 file manifest | Section 13 |
| `PHASE_1_1_2_2_AUTHENTICATION_ARCHITECTURE.md` | New | Session lifecycle & identity binding spec | Section 13 |
| `PHASE_1_1_2_2_SCORING_ARCHITECTURE.md` | New | XP ledger, scoring & achievement architecture | Section 13 |
