# Zirna STEM Studio — Phase 1.1.2.3.12 Playwright Baseline Comparison (`ver` vs `audit/phase-1`)

- **Shared Test Configuration:** Playwright (`node_modules\.bin\playwright.cmd`), projects `desktop-chrome` (`1280x720`) and `mobile-viewport` (`375x667`), `--workers=2 --timeout=15000 --reporter=list`, Vite dev server at `http://localhost:3000`.
- **Exact `ver` Commit:** `7e29cf345c688a9bd18b3c0b9be0f8fad3332684` (extracted via `git archive` into isolated `_ver_baseline_tmp`, never modifying `ver`).
- **`ver` Baseline Log:** `logs/phase_1_1_2_3_12/playwright-ver-baseline.log` — **4 passed, 18 failed (22 total)**
- **`audit/phase-1` Log:** `logs/phase_1_1_2_3_12/playwright-audit.log` — **36 passed, 6 failed (42 total)**

---

## 1. Per-Test Comparison Table

| Test Case (Desktop & Mobile Projects) | Result on `ver` (`7e29cf3`) | Result on `audit/phase-1` | Root Cause / Details | Classification |
|---|---|---|---|---|
| `e2e/suite.spec.ts:4` — `should load the Hub with MEC layout, all 7 modules and branding` (`desktop-chrome`) | **PASS** (`1.3s`) | **PASS** (`1.1s`) | Matches Hub UI on both branches | Shared Passing |
| `e2e/suite.spec.ts:4` (`mobile-viewport`) | **PASS** (`1.1s`) | **PASS** (`979ms`) | Matches Hub UI on both branches | Shared Passing |
| `e2e/suite.spec.ts:18` — `should filter modules by category and search keyword` (`desktop-chrome`) | **FAIL** (`1.4s`) | **FAIL** (`1.4s`) | `strict mode violation: getByRole('button', { name: /All Modules/i }) resolved to 2 elements` (`All Modules7` and `Show All Modules`) | **Pre-existing on `ver`** |
| `e2e/suite.spec.ts:18` (`mobile-viewport`) | **FAIL** (`1.7s`) | **FAIL** (`2.1s`) | Same strict-mode locator conflict on `All Modules7` vs `Show All Modules` | **Pre-existing on `ver`** |
| `e2e/suite.spec.ts:35` — `should navigate into a module and return to Hub` (`desktop-chrome`) | **PASS** (`2.5s`) | **PASS** (`1.6s`) | Navigation works cleanly on both branches | Shared Passing |
| `e2e/suite.spec.ts:35` (`mobile-viewport`) | **PASS** (`2.1s`) | **PASS** (`2.1s`) | Navigation works cleanly on both branches | Shared Passing |
| `e2e/suite.spec.ts:51` — `should toggle command palette and jump to module` (`desktop-chrome`) | **FAIL** (`6.1s`) | **FAIL** (`5.8s`) | `Locator: getByPlaceholder('Search games, concepts, topics') Timeout 5000ms` — `Control+k` shortcut not bound | **Pre-existing on `ver`** |
| `e2e/suite.spec.ts:51` (`mobile-viewport`) | **FAIL** (`5.8s`) | **FAIL** (`5.8s`) | Same unbound `Control+k` command-palette shortcut | **Pre-existing on `ver`** |
| `e2e/screenshot.spec.ts:3` — `capture MEC layout retro screenshots` (`desktop-chrome`) | **FAIL** (`2.4s`) | **FAIL** (`2.2s`) | `EPERM: operation not permitted, open 'C:\Users\rspac\.gemini\antigravity\brain\2b9ae591-1764-4959-8661-734828438db0\mec_layout_full.png'` — hardcoded external path outside workspace | **Pre-existing on `ver`** |
| `e2e/screenshot.spec.ts:3` (`mobile-viewport`) | **FAIL** (`2.1s`) | **FAIL** (`2.1s`) | Same hardcoded external screenshot path `EPERM` | **Pre-existing on `ver`** |
| `e2e/learning-and-dashboard.spec.ts` (6 tests × 2 projects = 12 runs, `ver` only) | **0 / 12 PASS** (12 fail) | *Not on `audit/phase-1`* (added on `ver` after `d63f022c` merge-base) | `beforeEach` login modal (`Sign In` dialog / `input[type="email"]`) fails on `ver` | **`ver`-only failure** |
| `e2e/auth-and-roles.spec.ts` (5 tests × 2 projects = **10 runs**) | *Not on `ver`* | **10 / 10 PASS** | Auth portal, guest flow, `#admin/login`, `#classroom`, `#data-deletion` all pass on Desktop & Mobile | Audit suite (**0 failures**) |
| `e2e/security-verification.spec.ts` (`SEC-01`–`SEC-11` × 2 projects = **22 runs**) | *Not on `ver`* | **22 / 22 PASS** | All 11 security E2E tests pass on Desktop & Mobile | Audit suite (**0 failures**) |

## 2. Conclusion

All **6** Playwright failures reported on `audit/phase-1` (`suite.spec.ts:18`, `suite.spec.ts:51`, and `screenshot.spec.ts:3`, each across `desktop-chrome` and `mobile-viewport`) are empirically proven to reproduce identically on the isolated `ver` baseline (`7e29cf345c688a9bd18b3c0b9be0f8fad3332684`). All **32** security and RBAC Playwright tests added on `audit/phase-1` pass cleanly, with zero regressions introduced by the audit branch.
