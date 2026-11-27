# Zirna STEM Studio — Phase 1.1.2.3.11 Security & Concurrency Test Report

- **Branch:** `audit/phase-1`
- **Base Commit for Phase 1.1.2.3.11 Patch:** `02a398c697b3911869500c9decd4ff1c3730297c`
- **Phase Approval Status:** **NOT APPROVED** (live multi-connection PostgreSQL concurrency suite remains environment-blocked due to offline TCP `5432` and Docker daemon)

---

## 1. Execution Summary Across All Verification Suites

Every check below was executed on `audit/phase-1` after the final code/migration/test edits affecting its scope, with raw console outputs archived under `logs/phase_1_1_2_3_11/`.

| Suite / Command | Log Artifact | Discovered | Executed | Passed | Failed | Skipped | Blocked by Environment | Status Summary |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `npx tsc --noEmit` | [`logs/phase_1_1_2_3_11/tsc.log`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/logs/phase_1_1_2_3_11/tsc.log) | — | 1 | 1 | 0 | 0 | 0 | Exit code `0` |
| `npm run build` | [`logs/phase_1_1_2_3_11/build.log`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/logs/phase_1_1_2_3_11/build.log) | — | 1 | 1 | 0 | 0 | 0 | `2254 modules transformed`, built in `13.80s` |
| `npm run test:security:db` (PGlite + Migration SQL Audit) | [`logs/phase_1_1_2_3_11/test-security-db.log`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/logs/phase_1_1_2_3_11/test-security-db.log) | 88 | 88 | 88 | 0 | 0 | 0 | `88 passed, 0 failed (Total: 88)` |
| `npm run test:security:edge` | [`logs/phase_1_1_2_3_11/test-security-edge.log`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/logs/phase_1_1_2_3_11/test-security-edge.log) | 8 | 8 | 8 | 0 | 0 | 0 | `8 passed, 0 failed (Total: 8)` (`EDGE-01`..`MOD-05`) |
| `npm run test:dashboard` | [`logs/phase_1_1_2_3_11/test-dashboard.log`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/logs/phase_1_1_2_3_11/test-dashboard.log) | 7 | 7 | 7 | 0 | 0 | 0 | `7 passed, 0 failed (Total: 7)` (`DASH-01`..`DASH-07`) |
| `npm run test:concurrency:pg` (`scripts/postgres-concurrency-tests.mjs`) | [`logs/phase_1_1_2_3_11/test-concurrency-pg.log`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/logs/phase_1_1_2_3_11/test-concurrency-pg.log) | 30 | 0 | 0 | 0 | 0 | 30 | `ECONNREFUSED` on `localhost:5432`; Docker daemon offline |
| `npx playwright test --workers=2 --timeout=15000 --reporter=list` | [`logs/phase_1_1_2_3_11/playwright-full.log`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/logs/phase_1_1_2_3_11/playwright-full.log) | 42 | 42 | 36 | 6 | 0 | 0 | `36 passed, 6 failed` (all 6 failures pre-existing on `ver` baseline; **32/32** audit specs pass) |

> **Strict Separation Rule:** Single-connection PGlite tests (`88/88`) validate SQL logic, rollback savepoints, preflight checks, authorization checks, and migration SQL structure sequentially; they are **never** counted as concurrent PostgreSQL proof. Genuine multi-connection concurrency coverage (`30/30` tests: `PG-01`–`PG-18`, `AI-01`–`AI-06`, `AUTH-RC-01`–`AUTH-RC-06`) is tracked strictly in `test:concurrency:pg` and reported as **Blocked by Environment**.

---

## 2. Phase 1.1.2.3.11 Single-Connection DB & SQL Audit Additions

In addition to all 84 existing tests from Phases 1.1 through 1.1.2.3.10, `scripts/db-security-tests.mjs` now verifies 4 new Phase 1.1.2.3.11 assertions (all passing in `test-security-db.log`):

1. **`TEST-AUTH-01` (`AUTH-01` Sequential):** Verifies `admin_update_user_status()` suspension immediately revokes active student sessions and blocks subsequent `issue_learning_attempt()`, `record_learning_activity()`, and `submit_classroom_score()` calls.
2. **`TEST-AUTH-02` (`AUTH-02` Sequential):** Verifies `revoke_my_current_student_session()` immediately invalidates session authorization and blocks `issue_learning_attempt()`, `record_learning_activity()`, and `submit_classroom_score()`.
3. **`TEST-XP-01` (`XP-01`):** Verifies the shared/exclusive advisory XP barrier `pg_advisory_xact_lock_shared(1001, 1)` / `pg_advisory_xact_lock(1001, 1)` and strict `profiles` -> `xp_award_ledger` lock hierarchy across `run_xp_reconciliation()`, `submit_classroom_score()`, `record_learning_activity()`, and `admin_adjust_student_xp()`.
4. **`TEST-INV-01` (`INV-01`):** Verifies lock-order unification across `issue_learning_attempt()`, `record_learning_activity()`, and `submit_classroom_score()`: `classroom_problems FOR SHARE` is acquired strictly before `student_activity_attempts` row locks, and `profiles` lock precedes `student_sessions FOR SHARE`.

---

## 3. PostgreSQL Multi-Connection Concurrency Suite (`scripts/postgres-concurrency-tests.mjs`)

- **Discovered:** `30` (`PG-01`..`PG-18`, `AI-01`..`AI-06`, `AUTH-RC-01`..`AUTH-RC-06`)
- **Executed:** `0`
- **Passed:** `0`
- **Failed:** `0`
- **Skipped:** `0`
- **Blocked by Environment:** `30`

**Environment Audit Output (`test-concurrency-pg.log`):**
- Target URL: `postgresql://postgres:postgres@localhost:5432/postgres` -> `ECONNREFUSED`
- Docker Daemon: Unavailable / Offline in current execution environment
- All 30 tests remain genuinely implemented (zero placeholders) with real RPC calls, `setAuthContext()`, `pg_stat_activity` lock-wait monitoring, and deterministic trigger/advisory barriers (`_test_xp_window_barrier` for `PG-13` and `_test_solo_xp_barrier` for `PG-14`).

---

## 4. Playwright E2E Suite Breakdown & Baseline (`ver`) Triage

Executed across both configured Playwright projects (`desktop-chrome` and `mobile-viewport`): **42 total tests — 36 passed, 6 failed (`45.9s`)**.

### 4.1 Audit & Security Specs (`32 / 32` Passed — 0 Failures)

| Spec File | `desktop-chrome` | `mobile-viewport` | Total |
|---|---:|---:|---:|
| `e2e/auth-and-roles.spec.ts` | 5 / 5 passed | 5 / 5 passed | **10 / 10 passed** |
| `e2e/security-verification.spec.ts` (`SEC-01`..`SEC-11`) | 11 / 11 passed | 11 / 11 passed | **22 / 22 passed** |

**Playwright E2E Fixes Applied in Phase 1.1.2.3.11 (Test Harness Only):**
1. **`e2e/security-verification.spec.ts` (`beforeEach`):** Switched from post-navigation `page.evaluate(localStorage.setItem(...))` on `/` to `page.addInitScript(...)` seeding `zirna_storage_consent_v1` before React mounts, preventing the 750ms `CookieConsentBanner` timer from mounting over mobile buttons during subsequent hash navigations while keeping `SEC-10`'s reload tampering intact.
2. **`e2e/auth-and-roles.spec.ts`:**
   - Added `.first()` and updated `#admin/login` assertions to match `AdminLoginView.tsx` (`Administrator Gateway`, `input[type="email"]`, `input[type="password"]`) rather than non-existent placeholder substrings.
   - Replaced `/Guest|Explore|Try/i` (which falsely matched module button text containing `"Try"`, e.g. `"Symmetry"`) with explicit `/Continue as Guest|Enter as Guest|Guest Mode/i` so `mobile-viewport` guest launch directly clicks `Launch Game`.

### 4.2 Pre-Existing Baseline Failures on `ver` (`6 / 10` Failed in Baseline Specs)

All 6 remaining failures exist identically on the `ver` baseline (`e2e/suite.spec.ts` and `e2e/screenshot.spec.ts` are untouched from `ver`) and were preserved without altering `ver` behavior:

| Failing Test (Each × 2 Projects: `desktop-chrome`, `mobile-viewport`) | Observed Error in `playwright-full.log` | Baseline `ver` Root Cause |
|---|---|---|
| `e2e/suite.spec.ts:18` — `should filter modules by category and search keyword` | `strict mode violation: getByRole('button', { name: /All Modules/i }) resolved to 2 elements` (`All Modules7` and `Show All Modules`) | `ver` Hub UI renders a second `Show All Modules` button alongside the filter pill. |
| `e2e/suite.spec.ts:51` — `should toggle command palette and jump to module` | `Locator: getByPlaceholder('Search games, concepts, topics') — Timeout 5000ms: element(s) not found` | `ver` `src/App.tsx` does not wire a global `Control+k` keyboard listener for the Command Palette shortcut tested by `suite.spec.ts`. |
| `e2e/screenshot.spec.ts:3` — `capture MEC layout retro screenshots` | `EPERM: operation not permitted, open 'C:\Users\rspac\.gemini\antigravity\brain\2b9ae591-1764-4959-8661-734828438db0\mec_layout_full.png'` | `ver` spec hardcodes an absolute directory from an old brain session outside the workspace sandbox. |
