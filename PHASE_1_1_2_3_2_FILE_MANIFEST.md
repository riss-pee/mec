# ZIRNA STEM STUDIO — Phase 1.1.2.3.2 File Manifest

**Phase:** Phase 1.1.2.3.2 — Explicit Activity Mode Enforcement, Seven-Module Integration & Scoring Consistency  
**Branch:** `audit/phase-1`  
**Base Commit SHA:** `95e4bd654d3b073356bdd8494fef2e14ce457adf`  
**Date:** November 26, 2026  

---

## 1. Newly Created Files

| File Path | SHA256 Checksum | Purpose / Description |
|:---|:---|:---|
| `supabase/migrations/20261125090000_phase_1_1_2_3_2_explicit_activity_mode_and_scoring_consistency.sql` | `DE8E30E755CDEF114EA649A21BC14945EB8261E97EFDCCF9059AF6091F7ADA3C` | Forward-only migration introducing explicit `mode: 'solo' \| 'classroom'` on `student_activity_attempts`, 4-arg `issue_learning_attempt`, completion revalidation on `record_learning_activity`, and authoritative `get_student_progress_summary()`. |
| `PHASE_1_1_2_3_2_REMEDIATION_REPORT.md` | `6F7AF854898CF8700A19EF54E8005E33664DB2FE3AAB1AAB63952AF04509C6AF` | Comprehensive security remediation report detailing explicit activity mode contract, registry audit, lifecycle revalidation, and scoring consistency. |
| `PHASE_1_1_2_3_2_SECURITY_TEST_REPORT.md` | `9B2C8837FC15171ABD70CD12C21080CBED716D6DE8C29E1AD78CFB710D7DA89D` | Complete security test report documenting all 38 automated test executions across DB security, edge functions, and module contracts (100% pass rate). |
| `PHASE_1_1_2_3_2_ACTIVITY_REGISTRY.md` | `918A91A982E1A7352B52848B9221C4300EB5FA863B91085455BAB6D0D384C425` | Full registry classification table of all curriculum activities, points, attempt limits, TTLs, and eligibility modes. |
| `PHASE_1_1_2_3_2_MODULE_INTEGRATION_MATRIX.md` | `210235BE41A70D7EBFD6D57620EBA73E02EB7B590608D912938BF4B93B5355EA` | Integration matrix of all 7 multiplayer challenge modules detailing problem IDs, explicit mode binding, and session ID resolution. |
| `PHASE_1_1_2_3_2_FILE_MANIFEST.md` | *(This file)* | File manifest with SHA256 checksums and description of changes. |

---

## 2. Modified Existing Files

| File Path | SHA256 Checksum | Scope of Modifications |
|:---|:---|:---|
| `src/features/dashboard/services/progressService.ts` | `E1EA3A70F4C4252F8447EF95D047D098041519EC09495D28563DFCFE71788BE1` | Upgraded `issueLearningAttempt` to 4 parameters with explicit `mode`; updated `recordCompletedActivity` with explicit mode resolution; updated `fetchAuthoritativeProgress` to compute `totalChallengesFailed`. |
| `src/features/dashboard/types.ts` | `C43135F8C9620367B5823B49BE918A4BD441A2992762A828F5DAFE7358B4D596` | Added `totalChallengesFailed: number` to `StudentAnalytics` interface. |
| `src/features/dashboard/components/StudentDashboard.tsx` | `ADD0B336106D7C6D8D54A4316CC8F8813DE1E57F6C27A3042529CEC312BF21A9` | Displays `totalChallengesFailed` in analytics dashboard; labels estimated learning time transparently. |
| `src/features/multiplayer/modules/FractionTeamChallenge.tsx` | `CC8788747FE9B2D530C03A1DFAD61778FEBE5B5E769833D7A05613B5DC268337` | Resolves active cloud session ID; passes `{ mode: 'classroom', sessionId }` to `submitTeamAnswer` and `recordCompletedActivity`. |
| `src/features/multiplayer/modules/CollaborativeGridChallenge.tsx` | `C17879A767EA6A087C3E4CE44B458E29C1FFDA079020E9E577487635FEFE7A90` | Resolves active cloud session ID; passes `{ mode: 'classroom', sessionId }` to `submitTeamAnswer` and `recordCompletedActivity`. |
| `src/features/multiplayer/modules/TeamSymmetryChallenge.tsx` | `5B6F191338CB49949C9B19B01A506073C185E95954A08A782DF417B391CEE966` | Resolves active cloud session ID; passes `{ mode: 'classroom', sessionId }` to `submitTeamAnswer` and `recordCompletedActivity`. |
| `src/features/multiplayer/modules/AbacusRelayChallenge.tsx` | `1C2F1D54578D27B31CEF5626C63AC8A7A51BE1578A8D147D2C01021392CBCCE4` | Resolves active cloud session ID; passes `{ mode: 'classroom', sessionId }` to `submitTeamAnswer` and `recordCompletedActivity`. |
| `src/features/multiplayer/modules/CoordinateDefenseChallenge.tsx` | `45926B84AC0572DB64C41DD43960E5AD262F1C3326D84698AD1ECBCC0913A5F5` | Resolves active cloud session ID; passes `{ mode: 'classroom', sessionId }` to `submitTeamAnswer` and `recordCompletedActivity`. |
| `src/features/multiplayer/modules/OpticsPredictionChallenge.tsx` | `68F09DC9DF9FC26CB211954D61FA34856540F7336CACD0591C411C422575441A` | Resolves active cloud session ID; passes `{ mode: 'classroom', sessionId }` to `submitTeamAnswer` and `recordCompletedActivity`. |
| `src/features/multiplayer/modules/NumberLineRaceChallenge.tsx` | `C65E9FFEFBF492B179DC3FE95B56A42583E14A520BED3BA8E321DC9FEA550EBA` | Resolves active cloud session ID; passes `{ mode: 'classroom', sessionId }` to `submitTeamAnswer` and `recordCompletedActivity`. |
| `scripts/db-security-tests.mjs` | `C17CE9CCACA15C9C4E00676E2752FC3C309E21D10E31D19680143566A0808C98` | Added tests `TEST-EM-01` through `TEST-EM-05` testing explicit activity modes, attempt limit dynamics, problem unassignment, participant removal, and global fallback. |
| `scripts/edge-function-tests.mjs` | `A47234B1087F636773E18AA39162AE0B47D8235A9166888640E6D75E49B1EBBC` | Added test `MOD-02` verifying all 7 multiplayer modules supply explicit `mode: 'classroom'` and `sessionId` to `progressService`. |
