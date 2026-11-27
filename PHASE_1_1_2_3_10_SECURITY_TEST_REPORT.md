# PHASE 1.1.2.3.10: SECURITY & VERIFICATION TEST REPORT
## Exact Executed Results, Sequential vs Concurrent Classification & Environment Audit

---

### 1. Summary Table of Verification Runs

| Verification Command | Environment / Driver | Discovered | Executed | Passed | Failed | Skipped | Blocked |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `npx tsc --noEmit` | TypeScript 5.8 compiler | N/A | Full project | Pass (0 errors) | 0 | 0 | 0 |
| `npm run build` | Vite 6.4.6 production build | N/A | Full bundle | Pass (14.41s) | 0 | 0 | 0 |
| `npm run test:security:db` | Single-conn PGlite (sequential/functional) | 84 | 84 | 84 | 0 | 0 | 0 |
| `npm run test:security:edge` | Node static/contract verification | 8 | 8 | 8 | 0 | 0 | 0 |
| `npm run test:dashboard` | Node authoritative progress contract | 7 | 7 | 7 | 0 | 0 | 0 |
| `npx playwright test e2e/security-verification.spec.ts --project=desktop-chrome` | Chromium headless (`desktop-chrome`) | 11 | 11 | 11 | 0 | 0 | 0 |
| `npx playwright test` (full 42-test discovery) | `desktop-chrome` + `mobile-viewport` | 42 | 42* | 25* | 17* | 0 | 0 |
| `npm run test:concurrency:pg` | Multi-conn `pg` over TCP port 5432 | 18 | 0 | 0 | 0 | 0 | 18 |

*\*Note on full `npx playwright test` run (`logs/phase_1_1_2_3_10/playwright.log`): All 42 test lines executed (`desktop-chrome`: 15 passed, 6 pre-existing failures in `auth-and-roles`, `screenshot`, and `suite`; `mobile-viewport`: 10 passed, 11 pre-existing failures/timeouts including 3 mobile timeouts in `security-verification.spec.ts`) before cancellation prior to Playwright's final summary print. On `desktop-chrome`, all 11 tests in `e2e/security-verification.spec.ts` completed and printed `11 passed (32.8s)` (`logs/phase_1_1_2_3_10/playwright-security-desktop.log`).*

---

### 2. Single-Connection PGlite Security & Functional Suite (`84 / 84` Passed)

*(Strictly categorized as single-connection sequential/functional tests; NOT counted as concurrent multi-connection PostgreSQL tests.)*

- **Core RBAC, Session Binding, RLS, XP Ledger & Anti-Replay (`TEST-01`–`TEST-29`, excluding unused IDs 16–19, 22):** 24 passed (`TEST-01`–`TEST-15`, `TEST-20`–`TEST-21`, `TEST-23`–`TEST-29`).
- **Activity Mode, Limit Precedence, Revalidation & Progress Metrics (`TEST-CA-01`, `TEST-AL-01`–`02`, `TEST-PM-01`, `TEST-EM-01`–`05`, `TEST-EL-01`–`05`):** 14 passed.
- **Unified Scoring, XP Ledger Atomicity & Cross-Module Integrity (`TEST-SC-01`, `TEST-SC-04`–`14`, `TEST-HD-01`, `TEST-CM-01`, `TEST-TM-01`, `TEST-HR-01`):** 16 passed.
- **Sequential Serialization Logic, Rollback & Savepoint Proofs (`TEST-RC-01`–`05`, `TEST-EX-01A`–`01B`, `TEST-MIG-01A`–`01B`, `TEST-REC-01`–`07`, `TEST-LOCK-01`):** 17 passed.
- **Attempt Issuance Authorization, NULL Handling, Reconciliation Privileges, Clock Refresh & Lock-Order Inspection (`TEST-IS-01`–`TEST-IS-13`):** 13 passed.
  - Newly added in Phase 1.1.2.3.10:
    - `TEST-IS-10`: Verifies `NULL` `p_mode`, `NULL` `p_module_id`, `NULL` / whitespace `p_activity_id`, `NULL` / nonexistent classroom `p_session_id` all reject fail-closed.
    - `TEST-IS-11`: Verifies `public.run_xp_reconciliation(TEXT)` is executable by `service_role` only (`anon` and `authenticated` denied).
    - `TEST-IS-12`: Verifies `issue_learning_attempt()` calculates `issued_at` and `expires_at` using `clock_timestamp()` after execution rather than stale transaction-start `now()`.
    - `TEST-IS-13`: Inspects `pg_proc.prosrc` of `issue_learning_attempt()` and verifies non-locking preliminary `classroom_problems` read, followed by strict `classroom_sessions FOR SHARE` -> `session_participants FOR SHARE` -> `classroom_session_problems FOR SHARE` -> `pg_advisory_xact_lock` -> authoritative `classroom_problems FOR SHARE` -> attempt mutations.

---

### 3. Edge Function, Contract & Dashboard Suites (`15 / 15` Passed)

- **`npm run test:security:edge` (`8 / 8` passed):** `EDGE-01`, `EDGE-02`, `MOD-01`–`MOD-05`, `AUTH-01`.
- **`npm run test:dashboard` (`7 / 7` passed):** `DASH-01`–`DASH-07`.

---

### 4. Real PostgreSQL Multi-Connection Concurrency Suite (`18` Discovered, `18` Blocked by Environment)

- Local TCP port `5432` and Docker Desktop daemon are unavailable/offline in the execution environment (`ECONNREFUSED`).
- **Discovered:** 18 (`PG-01`–`PG-06`, `AI-01`–`AI-06`, `PG-07`–`PG-12`).
- **Executed:** 0 | **Passed:** 0 | **Failed:** 0 | **Skipped:** 0 | **Blocked by Environment:** 18.
- Raw logs archived in `logs/phase_1_1_2_3_10/`.
