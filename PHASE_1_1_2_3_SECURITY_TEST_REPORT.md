# ZIRNA STEM STUDIO — Phase 1.1.2.3 Security Test Report

**Branch:** `audit/phase-1`  
**Date:** November 25, 2026  

---

## 1. Test Commands & Actual Results

| Command | Environment / Substitute | Passed | Failed | Skipped | Exit Code |
|---|---|---|---|---|---|
| `npx tsc --noEmit` | Local Node v24.13.0 / TS 5.8.2 | 1 | 0 | 0 | `0` (**PASS**) |
| `npm run build` | Local Vite 6.4.6 | 1 | 0 | 0 | `0` (**PASS**, `13.46s`) |
| `npm run test:security:db` | Isolated `@electric-sql/pglite` WASM PostgreSQL | **24** | **0** | **0** | `0` (**PASS**, 11 migrations) |
| `npm run test:security:edge` | Local Node v24.13.0 contract checks | **4** | **0** | **0** | `0` (**PASS**) |
| `npx playwright test` | Not executed | 0 | 0 | 42 | N/A (**NOT EXECUTED**) |

---

## 2. Key Test Details & Honest Disclosures

- **Native Session Binding (`TEST-08`) & Legacy RPC Permissions (`TEST-29`):** Tested inside PGlite using distinct `auth_session_id` UUIDs bound via `bind_student_auth_session()` (never reusing ledger row IDs), verifying Session A revocation leaves Session B valid, ledger-ID fallback fails, unbound sessions fail, and `has_function_privilege()` confirms `anon`/`authenticated` have `false` on `issue_student_session`, `verify_student_session`, `revoke_student_session`, `authenticate_student`, and `bind_student_auth_session`.
- **XP Anti-Replay & Attempt Lifecycle (`TEST-27`):** Verified server attempt issuance, wrong-answer 0 XP without `daily_activity` inflation, cross-student attempt rejection, forged attempt ID rejection, duplicate attempt rejection, post-completion replay rejection with new `completion_id`, and expired attempt rejection.
- **Shims & Limitations:** PGlite uses a deterministic PL/pgSQL `pgcrypto` shim, single-connection execution (multi-connection `FOR UPDATE` concurrency not exercised), and pre-migration compatibility shims for `20261113010000`/`20261113020000`. Live Supabase Auth/Realtime/Deno Edge Functions and Playwright browser E2E were not executed.
