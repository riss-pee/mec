# ZIRNA STEM STUDIO — PHASE 1.1.2.3.4 FILE MANIFEST
## File Manifest, Checksums and Deliverable Descriptions

**Repository:** `https://github.com/riss-pee/mec`  
**Working Branch:** `audit/phase-1`  
**Base Commit SHA:** `21f14e56f831128f954082a9936351b29cf8a12c`  
**Date:** 2026-11-26  

---

### 1. Modified and Newly Created Files

| File Path | SHA256 Checksum | Size | Category | Description |
|---|---|---|---|---|
| `supabase/migrations/20261126110000_phase_1_1_2_3_4_xp_ledger_atomicity_and_final_integrity.sql` | `5FAB09018EF33C08459ACE264157C070C2F7007F8A7B35692FE3C79673DFAEE1` | 19,801 B | Database Migration | Forward-only migration: `profiles.points DEFAULT 0`, unique index `(student_id, attempt_id)`, historical profile points reconciliation, hardened `submit_classroom_score` with atomic XP ledger award and direct module checks, and hardened `record_learning_activity`. |
| `src/features/classroom/services/classroomService.ts` | `A0DF55F9B890D51744612F353AC3EB8BE9DE250D8C53100E3A351481D478635B` | 20,834 B | Frontend Service | Hardened `submitTeamAnswer` with mandatory `mode: 'classroom'`, mandatory `sessionId`, mandatory `attemptId`, zero global fallback inference, and safe post-submission refresh error handling (`sessionRefreshFailed: true`). |
| `src/features/dashboard/services/progressService.ts` | `A2287F8D49251A6C38C5A110A2BC662D7DA4F7B4F72C574340F12494DF581FC7` | 19,435 B | Frontend Service | Hardened `fetchAuthoritativeProgress` with RPC error isolation, setting `metricsUnavailable: true` on failure while preserving legitimate 0-value metrics on RPC success. |
| `src/features/dashboard/types.ts` | `0191F7EC986051089DB504B154F417F691F2286070A3C4AE4D1D91DD8B8D5166` | 1,392 B | TypeScript Types | Extended `StudentAnalytics` with `totalPoints?: number` and `totalChallengesCompleted?: number`. |
| `scripts/db-security-tests.mjs` | `24420550289103D7E05C5D9E4ECC9D0F9D593CD407C50816F0580E82A2D40D38` | 100,002 B | Security Test Suite | Added 7 comprehensive database security tests (`TEST-SC-06` through `TEST-SC-10`, `TEST-CM-01`, `TEST-TM-01`). All 49 tests pass. |
| `scripts/edge-function-tests.mjs` | `7341C38C289C81FD9D33C81E3CAC5A615D6C9F253203BA7705394CE144E98C0A` | 8,607 B | Edge Function Tests | Added `MOD-04` (classroom mode enforcement and no session fallback) and `MOD-05` (post-submission refresh failure resilience). All 8 tests pass. |
| `e2e/security-verification.spec.ts` | `36524399B865ABF1322E8DD42B5B06AF0E85F3E7FE89E7AC9E5F3D33CFF84A9F` | 10,061 B | E2E Security Tests | Aligned test mocks with mandatory `attemptId` and `mode: 'classroom'`. |
| `PHASE_1_1_2_3_4_REMEDIATION_REPORT.md` | `337AEB4C603CBCC3F89210E981FDD5D160749FEEF9D149AD77F4DD040EE4305F` | 5,179 B | Documentation | Executive remediation summary and implementation breakdown. |
| `PHASE_1_1_2_3_4_SECURITY_TEST_REPORT.md` | `515F29F18DBE3B33D55708192F06CE1CD761345CF9B386432E4D115A2B34EDA6` | 7,373 B | Documentation | Complete test execution report covering DB, edge function, TypeScript, and build verification. |
| `PHASE_1_1_2_3_4_ACTIVITY_REGISTRY.md` | `CE763A565D23EEA7637B5796D225E70141F2BDDDC02D5CEB53DE8D0D8921C74A` | 3,523 B | Documentation | Authoritative activity registry reconciled across all 7 challenge modules and solo activities. |
| `PHASE_1_1_2_3_4_XP_RECONCILIATION.md` | `64840A6270C625B4117F9A56FB7D8987EE22D0B577AB624E496B4063EEBB6BCB` | 4,166 B | Documentation | Detailed architecture of XP ledger atomicity and historical reconciliation. |
| `PHASE_1_1_2_3_4_MODULE_INTEGRATION_MATRIX.md` | `93F0965245BDEFC359984A6E17C5E81948860A82EC86C16995A4599D1D8BB6B4` | 3,387 B | Documentation | 7-module integration contract matrix and verification statuses. |
