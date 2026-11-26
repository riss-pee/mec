# ZIRNA STEM STUDIO — PHASE 1.1.2.3.6 FILE MANIFEST

**Date:** November 26, 2026  
**Repository:** `https://github.com/riss-pee/mec`  
**Branch:** `audit/phase-1`  

| File Path | Byte Size | SHA-256 Checksum | Description |
| :--- | :---: | :--- | :--- |
| `supabase/migrations/20261126130000_phase_1_1_2_3_6_race_condition_closure_and_safe_migration.sql` | 19,149 B | `8db9452c56420b2f55c8daa5140fbc97f4f97549c38c09c1db7a642ceeb85893` | Forward-only migration enforcing transactional row locks in submit_classroom_score and NULL-safe XP reconciliation |
| `scripts/db-security-tests.mjs` | 142,551 B | `707cd0b6fcdbf7dc433d3e3cbb752e0a7554f6bd267c5c2eef123b640ef32dd6` | Database security suite including RC-01..RC-05, EX-01, and MIG-01 (61 tests) |
| `scripts/dashboard-verification-tests.mjs` | 5,914 B | `3296afe48aedb884989f111ad51eb632af194ce26f098f4ff31330b483922b16` | Dashboard metrics verification suite (7 tests) |
| `scripts/edge-function-tests.mjs` | 8,607 B | `7341c38c289c81fd9d33c81e3cac5a615d6c9f253203ba7705394ce144e98c0a` | Edge function and 7-module multiplayer contracts (8 tests) |
| `package.json` | 1,183 B | `37bb48f07de634dffa63041c4beecff741697e90246c4c234f2acf6a3eded2a8` | Workspace package manifest |
| `src/features/auth/components/AuthPageView.tsx` | 23,879 B | `11fd00e57e8f470fdcdbb3f8134906d85def2262db63069843132b60b7b728a5` | Student auth view with hardened login form |
| `src/features/auth/services/authService.ts` | 33,244 B | `11cfb0ec106b7948956c2cd07f017cc48fc4442f85e203d8dfe320994f311743` | Authentication service with demo profiles |
| `src/features/classroom/services/classroomService.ts` | 20,834 B | `a0df55f9b890d51744612f353ac3eb8be9de250d8c53100e3a351481d478635b` | Classroom service enforcing attemptId and mode: classroom |
| `src/features/dashboard/services/progressService.ts` | 19,435 B | `a2287f8d49251a6c38c5a110a2bc662d7da4f7b4f72c574340f12494df581fc7` | Progress service handling authoritative RPC metrics and fallback |
| `src/features/dashboard/components/StudentDashboard.tsx` | 26,195 B | `a0979f8764a22851f3ddc4130b71c3071c195ad1cff05fa84aa705ed2a22a9d1` | Student dashboard displaying authoritative metrics and 0-values |
| `e2e/security-verification.spec.ts` | 10,366 B | `36c9ea4dd68f6a85bcef5f5f632a1d31f9e3d204ef957cd9f7bb4a2b9e119750` | Playwright security verification suite |
| `PHASE_1_1_2_3_6_REMEDIATION_REPORT.md` | 4,182 B | `fe0ebb9bd730d553b3041a90620ef29dc9bc74e0966748deced3665d8d917286` | Executive remediation report for Phase 1.1.2.3.6 |
| `PHASE_1_1_2_3_6_SECURITY_TEST_REPORT.md` | 4,345 B | `5166c8d5bdace0be2e2886a381a90a0234122063694e36cab75b094b6886a463` | Security test execution report with full test breakdown |
| `PHASE_1_1_2_3_6_RACE_CONDITION_REPORT.md` | 2,568 B | `a4de9620a7937d327ed01fde0a4069a7b2e94d010acf3a676ae842c4f695f080` | Comprehensive race condition analysis and lock hierarchy documentation |
| `PHASE_1_1_2_3_6_XP_RECONCILIATION.md` | 1,707 B | `bd58956e1e7d6088e6423fd37e90764120ec8b5de89f008ca893d7b8777ed0fc` | Documentation of NULL-safe reconciliation and table locking |
| `PHASE_1_1_2_3_6_MIGRATION_SAFETY_REPORT.md` | 1,489 B | `e72ecf285d59dfc059850c7779fd527d3a146f2051624dae3271450bf05ac503` | Preflight diagnostics and migration safety report |
| `phase-1.1.2.3.6.patch` | 41,054 B | `a3180be68cb4b1912eef8cf693bcba49aecae4342b4133bcecbf8f804cce72b1` | Unified git diff patch against base commit 9a8b76ca2675ec0a1e1501033abbb8e1cb02e207 |
