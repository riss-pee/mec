# ZIRNA STEM STUDIO — Phase 1.1.2.3 File Manifest

| File path | New/Modified | Reason | Finding addressed |
|---|---|---|---|
| `supabase/migrations/20261125070000_phase_1_1_2_3_session_and_xp_anti_replay.sql` | New | Remove legacy session fallback, harden `bind_student_auth_session()`, revoke legacy public session RPCs, add `student_activity_attempts`, `issue_learning_attempt()`, hardened `record_learning_activity()`, and incorrect-answer accounting | CRITICAL-01, CRITICAL-02, CRITICAL-03 |
| `supabase/migrations/20261113000000_classroom_multiplayer_auth.sql` | Existing (Baseline) | Initial schema | Baseline |
| `supabase/migrations/20261113010000_admin_platform_management.sql` | Existing (Baseline) | Admin schema | Baseline |
| `supabase/migrations/20261113020000_student_provisioning_and_approvals.sql` | Existing (Baseline) | Provisioning schema | Baseline |
| `supabase/migrations/20261125000000_secure_student_credentials.sql` | Existing (Baseline) | Student credentials | Baseline |
| `supabase/migrations/20261125010000_hardened_admin_audit_and_rbac.sql` | Existing (Baseline) | Admin RBAC | Baseline |
| `supabase/migrations/20261125020000_classroom_authoritative_persistence.sql` | Existing (Baseline) | Classroom persistence | Baseline |
| `supabase/migrations/20261125030000_phase_1_1_1_security_hardening.sql` | Existing (Baseline) | Phase 1.1.1 hardening | Baseline |
| `supabase/migrations/20261125040000_phase_1_1_2_security_hardening.sql` | Existing (Baseline) | Phase 1.1.2 hardening | Baseline |
| `supabase/migrations/20261125050000_phase_1_1_2_1_critical_security_fixes.sql` | Existing (Baseline) | Phase 1.1.2.1 hardening | Baseline |
| `supabase/migrations/20261125060000_phase_1_1_2_2_session_and_progress_integrity.sql` | Existing (Baseline) | Phase 1.1.2.2 hardening | Baseline |
| `supabase/functions/student-auth/index.ts` | Existing (Included) | Native `session_id` JWT binding | CRITICAL-01 |
| `src/features/auth/services/authService.ts` | Existing (Included) | Single-device session logout & verification | CRITICAL-01 |
| `src/features/auth/AuthContext.tsx` | Existing (Included) | Active status role guards | CRITICAL-01 |
| `src/lib/supabase.ts` | Existing (Included) | Supabase Auth client config | CRITICAL-01 |
| `src/features/dashboard/services/progressService.ts` | Modified | Added `issueLearningAttempt()`, updated `recordCompletedActivity()` to submit server attempt IDs | CRITICAL-03 |
| `src/features/classroom/services/classroomService.ts` | Modified | Exported `getActiveCloudSessionId()` for attempt session binding | CRITICAL-03 |
| `src/features/multiplayer/modules/FractionTeamChallenge.tsx` | Existing (Included) | Uses `submitTeamAnswer` + `recordCompletedActivity` | Section 7 |
| `src/features/multiplayer/modules/CollaborativeGridChallenge.tsx` | Existing (Included) | Uses `submitTeamAnswer` + `recordCompletedActivity` | Section 7 |
| `src/features/multiplayer/modules/TeamSymmetryChallenge.tsx` | Existing (Included) | Uses `submitTeamAnswer` + `recordCompletedActivity` | Section 7 |
| `src/features/multiplayer/modules/AbacusRelayChallenge.tsx` | Existing (Included) | Uses `submitTeamAnswer` + `recordCompletedActivity` | Section 7 |
| `src/features/multiplayer/modules/CoordinateDefenseChallenge.tsx` | Existing (Included) | Uses `submitTeamAnswer` + `recordCompletedActivity` | Section 7 |
| `src/features/multiplayer/modules/OpticsPredictionChallenge.tsx` | Existing (Included) | Uses `submitTeamAnswer` + `recordCompletedActivity` | Section 7 |
| `src/features/multiplayer/modules/NumberLineRaceChallenge.tsx` | Existing (Included) | Uses `submitTeamAnswer` + `recordCompletedActivity` | Section 7 |
| `scripts/db-security-tests.mjs` | Modified | Rewrote `TEST-08` (native `auth_session_id`), `TEST-27` (XP anti-replay), added `TEST-29` (`pg_proc` catalog permission checks) | Section 9 |
| `scripts/edge-function-tests.mjs` | Existing (Included) | Edge Function & 7-module contract checks | Section 9 |
| `e2e/security-verification.spec.ts` | Existing (Included) | Playwright security specs | Section 9 |
| `package.json`, `package-lock.json`, `playwright.config.ts` | Existing (Included) | Project & test configuration | Section 11E |
| `PHASE_1_1_2_3_REMEDIATION_REPORT.md` | New | Phase 1.1.2.3 remediation report | Section 12 |
| `PHASE_1_1_2_3_SECURITY_TEST_REPORT.md` | New | Phase 1.1.2.3 security test report | Section 12 |
| `PHASE_1_1_2_3_FILE_MANIFEST.md` | New | Phase 1.1.2.3 file manifest | Section 12 |
| `PHASE_1_1_2_3_SESSION_AUTHORIZATION.md` | New | Session authorization & RPC permission spec | Section 12 |
| `PHASE_1_1_2_3_XP_ANTI_REPLAY.md` | New | Attempt lifecycle & XP anti-replay spec | Section 12 |
