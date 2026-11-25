# ZIRNA STEM STUDIO — Phase 1.1.2.1 File Manifest

| File path | New/Modified | Reason | Finding addressed |
|---|---|---|---|
| `supabase/migrations/20261125050000_phase_1_1_2_1_critical_security_fixes.sql` | New | JWT-to-session binding, `service_role` deletion finalization, session-scoped problems & attempt limits, `FOR UPDATE` team allocation, active-status Realtime auth, native `inet` IP parser, uniform auth error | CRITICAL-01, CRITICAL-02, CRITICAL-03, HIGH-01, HIGH-02, HIGH-03, HIGH-04 |
| `supabase/migrations/20261125000000_secure_student_credentials.sql` | Existing (Baseline) | Student credential Bcrypt hashing | Baseline |
| `supabase/migrations/20261125010000_hardened_admin_audit_and_rbac.sql` | Existing (Baseline) | Admin RBAC & audit logging | Baseline |
| `supabase/migrations/20261125020000_classroom_authoritative_persistence.sql` | Existing (Baseline) | Classroom persistence | Baseline |
| `supabase/migrations/20261125030000_phase_1_1_1_security_hardening.sql` | Existing (Baseline) | Phase 1.1.1 hardening | Baseline |
| `supabase/migrations/20261125040000_phase_1_1_2_security_hardening.sql` | Existing (Baseline) | Phase 1.1.2 hardening | Baseline |
| `supabase/migrations/20261113000000_classroom_multiplayer_auth.sql` | Existing (Baseline) | Initial schema | Baseline |
| `supabase/migrations/20261113010000_admin_platform_management.sql` | Existing (Baseline) | Admin tables | Baseline |
| `supabase/migrations/20261113020000_student_provisioning_and_approvals.sql` | Existing (Baseline) | Student provisioning schema | Baseline |
| `supabase/functions/student-auth/index.ts` | Modified | Binds `sessionId` into `app_metadata.current_session_id` before minting JWT; no raw token returned | CRITICAL-01, HIGH-01 |
| `supabase/functions/admin-delete-user/index.ts` | Modified | Confirms Auth absence via `getUserById` and invokes `service_role`-only `admin_finalize_user_deletion` | CRITICAL-02 |
| `src/features/auth/services/authService.ts` | Modified | Removes `sessionStorage` token; revokes bound session via `revoke_my_current_student_session` on logout | CRITICAL-01 |
| `src/features/auth/AuthContext.tsx` | Existing (Included) | Enforces `status === 'active'` role flags | CRITICAL-03 |
| `src/features/auth/components/AuthModal.tsx` | Modified | Gates quick demo buttons behind `isDevFallback`; removes `student123` | HIGH-01 |
| `src/features/admin/services/adminService.ts` | Existing (Included) | Admin service invoking `admin-delete-user` and atomic RPCs | CRITICAL-02 |
| `src/features/classroom/services/classroomService.ts` | Modified | Private Realtime channels, refresh-only broadcasts, balanced team tracking, dev grading | HIGH-02, HIGH-03, HIGH-04 |
| `src/features/classroom/components/ClassroomArenaView.tsx` | Modified | Displays server-assigned balanced team | HIGH-02 |
| `src/features/multiplayer/modules/FractionTeamChallenge.tsx` | Modified | Uses `{ problemId: 'fraction-team-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/CollaborativeGridChallenge.tsx` | Modified | Uses `{ problemId: 'grid-collab-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/TeamSymmetryChallenge.tsx` | Modified | Uses `{ problemId: 'symmetry-team-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/AbacusRelayChallenge.tsx` | Modified | Uses `{ problemId: 'abacus-relay-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/CoordinateDefenseChallenge.tsx` | Modified | Uses `{ problemId: 'coord-def-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/OpticsPredictionChallenge.tsx` | Modified | Uses `{ problemId: 'optics-pred-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/NumberLineRaceChallenge.tsx` | Modified | Uses `{ problemId: 'numline-race-1', answer, submissionId }` | HIGH-04 |
| `scripts/db-security-tests.mjs` | Modified | Corrected `TEST-20`, `TEST-24`, and added JWT session binding, lock leakage, Realtime RLS, and `inet` IP tests | Section 10 |
| `scripts/edge-function-tests.mjs` | New | Edge Function & 7-module contract verification | Section 10 |
| `e2e/security-verification.spec.ts` | Modified | Added `SEC-09`, `SEC-10`, `SEC-11` | Section 10 |
| `playwright.config.ts` | Existing (Included) | Playwright configuration | Section 12G |
| `package.json` | Modified | Added `test:security:db`, `test:security:edge`, `@electric-sql/pglite` | Section 12G |
| `PHASE_1_1_2_1_REMEDIATION_REPORT.md` | New | Phase 1.1.2.1 remediation report | Section 13 |
| `PHASE_1_1_2_1_SECURITY_TEST_REPORT.md` | New | Phase 1.1.2.1 security test report | Section 13 |
| `PHASE_1_1_2_1_FILE_MANIFEST.md` | New | Phase 1.1.2.1 review package manifest | Section 13 |
