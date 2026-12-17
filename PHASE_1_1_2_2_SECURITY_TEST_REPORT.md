# ZIRNA STEM STUDIO — Phase 1.1.2.2 Security Test Report

**Branch:** `audit/phase-1`  
**Date:** November 25, 2026  

---

## 1. Test Commands & Actual Results

| Command | Environment / Substitute | Passed | Failed | Skipped | Result |
|---|---|---|---|---|---|
| `npx tsc --noEmit` | Local Node v24.13.0 / TS 5.8.2 | 1 | 0 | 0 | **PASS** (0 errors) |
| `npm run build` | Local Vite 6.4.6 | 1 | 0 | 0 | **PASS** (`built in 14.22s`) |
| `npm run test:security:db` | Isolated `@electric-sql/pglite` WASM PostgreSQL | **23** | **0** | **0** | **PASS** (all 10 migrations applied; `Summary: 23 passed, 0 failed`) |
| `npm run test:security:edge` | Local Node v24.13.0 contract suite | **4** | **0** | **0** | **PASS** (`Summary: 4 passed, 0 failed`) |
| `npx playwright test` | Not executed | 0 | 0 | 42 | **NOT EXECUTED** (skipped) |

---

## 2. Explicit Disclosure of Mocks, Shims & Limitations

1. **Real Supabase JWTs / Refresh / Revocation:** PGlite tests set `request.jwt.claims` with `sub` and `session_id` inside local `SET LOCAL ROLE` transactions. Real Supabase GoTrue `refreshSession()` and `auth.sessions` revocation were **not** executed locally because Supabase CLI and Docker are unavailable.
2. **PGlite `pgcrypto` Shim:** PGlite WASM lacks `pgcrypto`, so a deterministic PL/pgSQL shim (`gen_salt`, `crypt`, `gen_random_bytes`, `digest`) was used. Does not verify production Bcrypt cost or entropy.
3. **Edge Function Contract Checks:** `npm run test:security:edge` validates source contracts (`EDGE-01`, `EDGE-02`, `MOD-01`, `AUTH-01`), not live Deno HTTP execution.
4. **Playwright Browser E2E:** Not executed in this pass.
