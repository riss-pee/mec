# ZIRNA STEM STUDIO — PHASE 1.1.2.3.5 FILE MANIFEST

**Date:** November 26, 2026  
**Repository:** `https://github.com/riss-pee/mec`  
**Branch:** `audit/phase-1`  

| File Path | Byte Size | SHA-256 Checksum | Description |
| :--- | :---: | :--- | :--- |
| `supabase/migrations/20261126120000_phase_1_1_2_3_5_transactional_classroom_scoring_and_reconciliation.sql` | 22,651 B | `9d24a8c89dfb937b4a37eb55a5d71fa453cd49dac14a55673bca1671806e8e68` | Forward-only migration adding atomic classroom scoring subtransaction and platform-wide XP reconciliation |
| `scripts/db-security-tests.mjs` | 123,035 B | `8a6fcc92a23a0dffdd82374202de100fe3c1423a5b2ed02d745a73cdedf8df74` | Database security suite with TEST-SC-11..SC-14 and TEST-HR-01 (54 tests) |
| `scripts/dashboard-verification-tests.mjs` | 5,914 B | `3296afe48aedb884989f111ad51eb632af194ce26f098f4ff31330b483922b16` | Dashboard verification test suite for authoritative RPC metrics and fallback (7 tests) |
| `package.json` | 1,183 B | `37bb48f07de634dffa63041c4beecff741697e90246c4c234f2acf6a3eded2a8` | Added test:dashboard script |
| `src/features/auth/components/AuthPageView.tsx` | 23,879 B | `11fd00e57e8f470fdcdbb3f8134906d85def2262db63069843132b60b7b728a5` | Updated student username input placeholder |
| `src/features/auth/services/authService.ts` | 33,244 B | `11cfb0ec106b7948956c2cd07f017cc48fc4442f85e203d8dfe320994f311743` | Added suspended demo student account for isolated testing |
| `e2e/security-verification.spec.ts` | 10,366 B | `36c9ea4dd68f6a85bcef5f5f632a1d31f9e3d204ef957cd9f7bb4a2b9e119750` | Playwright security verification suite with first-element matchers |
| `PHASE_1_1_2_3_5_REMEDIATION_REPORT.md` | 6,076 B | `28c14d874c1bcd51cde87f5802379eecc16e6e7f4f6e6576bff4acfb90f23c56` | Executive remediation report detailing transactional atomicity and reconciliation |
| `PHASE_1_1_2_3_5_SECURITY_TEST_REPORT.md` | 5,389 B | `c6c06ad7480ae4696659e37f1d654a9bf5fc3ca33e0a563b6380563501d16fd7` | Comprehensive test execution report covering DB, Edge, Dashboard, and E2E results |
| `PHASE_1_1_2_3_5_XP_RECONCILIATION.md` | 2,836 B | `36e35275ab74f70d8ffb7d45096ca8facb2ca3e37266236410dd68359340986a` | Mathematical documentation and proof of platform-wide XP reconciliation |
| `PHASE_1_1_2_3_5_CLASSROOM_TRANSACTION_FLOW.md` | 3,274 B | `927f1f593398701650cf227816ec4d8ba66e02416c1c36d713ed7ed40f5d6de7` | Mermaid diagram and step-by-step transaction flow documentation |
| `PHASE_1_1_2_3_5_ACTIVITY_REGISTRY.md` | 3,325 B | `8f62253f7278096ff202e0abecb76ad4a489790aa3e7c700dba95a7591ed4438` | Activity registry covering 7 multiplayer and 4 solo activities |
| `phase-1.1.2.3.5.patch` | 62,376 B | `79d4d642a0a036a15958e2246788a7b689a9b19e0767ce45f71aa9a546371ebd` | Unified git patch against base commit 9585034a5ab1b5c42bebc87b9e95dcba23b80857 |
