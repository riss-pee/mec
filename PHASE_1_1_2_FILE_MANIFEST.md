# ZIRNA STEM STUDIO — Phase 1.1.2 File Manifest

**Target Branch:** `audit/phase-1`  
**Date:** November 25, 2026  

| File path | Status | Reason for change | Security finding addressed |
|---|---|---|---|
| `supabase/migrations/20261125000000_secure_student_credentials.sql` | Existing (Included in package) | Salted Bcrypt `student_credentials` table and base RPCs | CRITICAL-01 |
| `supabase/migrations/20261125010000_hardened_admin_audit_and_rbac.sql` | Existing (Included in package) | Hardened `is_admin()`, `is_teacher()`, and immutable audit logs | Admin RBAC / Audit |
| `supabase/migrations/20261125020000_classroom_authoritative_persistence.sql` | Existing (Included in package) | Authoritative classroom sessions and initial RLS | Classroom Persistence |
| `supabase/migrations/20261125030000_phase_1_1_1_security_hardening.sql` | Existing (Included in package) | Server-side problem validation, idempotency, `student_sessions`, Realtime RLS, super-admin guards | Phase 1.1.1 |
| `supabase/migrations/20261125040000_phase_1_1_2_security_hardening.sql` | New | Live student status/session enforcement, balanced team assignment, IP throttle hardening, 2-phase deletion ledger, 7-module problem alignment | CRITICAL-01, CRITICAL-02, CRITICAL-03, HIGH-02, HIGH-04, HIGH-05 |
| `supabase/functions/student-auth/index.ts` | Modified | Integrates `issue_student_session()` ledger with Supabase Auth JWT issuance and OTP failure rollback | CRITICAL-01 |
| `supabase/functions/admin-delete-user/index.ts` | Modified | Recoverable 2-phase account deletion (`admin_begin_user_deletion` -> Auth delete -> `admin_finalize_user_deletion`) | CRITICAL-02 |
| `src/features/auth/services/authService.ts` | Modified | Enforces `has_active_student_session()` on profile restoration and revokes sessions on logout | CRITICAL-01, CRITICAL-03 |
| `src/features/auth/AuthContext.tsx` | Existing (Included in package) | Enforces `status === 'active'` role flags and suspension sign-out | CRITICAL-03 |
| `src/features/auth/components/AuthModal.tsx` | Modified | Gates demo quick-fill buttons behind `isDevFallback` and removes `student123` | HIGH-01 |
| `src/features/admin/services/adminService.ts` | Existing (Included in package) | Atomic admin RPCs, `admin-delete-user` invocation, zero production fixture fallbacks | Admin Security |
| `src/features/classroom/services/classroomService.ts` | Modified | Private Realtime channels, refresh-only broadcasts, balanced team tracking, dev answer evaluation | HIGH-02, HIGH-03, HIGH-04 |
| `src/features/classroom/components/ClassroomArenaView.tsx` | Modified | Displays server-assigned balanced team on join | HIGH-02 |
| `src/features/multiplayer/modules/FractionTeamChallenge.tsx` | Modified | Migrated to `{ problemId: 'fraction-team-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/CollaborativeGridChallenge.tsx` | Modified | Migrated to `{ problemId: 'grid-collab-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/TeamSymmetryChallenge.tsx` | Modified | Migrated to `{ problemId: 'symmetry-team-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/AbacusRelayChallenge.tsx` | Modified | Migrated to `{ problemId: 'abacus-relay-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/CoordinateDefenseChallenge.tsx` | Modified | Migrated to `{ problemId: 'coord-def-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/OpticsPredictionChallenge.tsx` | Modified | Migrated to `{ problemId: 'optics-pred-1', answer, submissionId }` | HIGH-04 |
| `src/features/multiplayer/modules/NumberLineRaceChallenge.tsx` | Modified | Migrated to `{ problemId: 'numline-race-1', answer, submissionId }` | HIGH-04 |
| `scripts/db-security-tests.mjs` | Modified | Expanded isolated PostgreSQL security test suite to 24 assertions | Section 6 |
| `scripts/edge-function-tests.mjs` | New | Edge Function & 7-module scoring contract verification suite (4 assertions) | Section 6 |
| `e2e/security-verification.spec.ts` | Modified | Added `SEC-09`, `SEC-10`, `SEC-11` | Section 6 |
| `playwright.config.ts` | Existing (Included in package) | Playwright E2E configuration | Section 8F |
| `package.json` | Modified | Added `test:security:db`, `test:security:edge`, and `@electric-sql/pglite` | Section 8F |
| `PHASE_1_1_2_REMEDIATION_REPORT.md` | New | Phase 1.1.2 comprehensive remediation report | Section 9 |
| `PHASE_1_1_2_SECURITY_TEST_REPORT.md` | New | Phase 1.1.2 security test execution report | Section 10 |
| `PHASE_1_1_2_FILE_MANIFEST.md` | New | Complete file manifest for independent review | Section 8G |
