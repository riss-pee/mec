# ZIRNA STEM STUDIO — Phase 1.1.2.1 Security Test Report

**Branch:** `audit/phase-1`  
**Date:** November 25, 2026  

---

## 1. Test Execution Results

| Command | Environment / Substitute | Passed | Failed | Skipped | Actual Result |
|---|---|---|---|---|---|
| `npx tsc --noEmit` | Local Node v24.13.0 / TS 5.8.2 | 1 | 0 | 0 | **PASS** (0 errors) |
| `npm run build` | Local Vite 6.4.6 | 1 | 0 | 0 | **PASS** (`built in 13.39s`) |
| `npm run test:security:db` | Isolated `@electric-sql/pglite` WASM PostgreSQL | **19** | **0** | **0** | **PASS** (all 9 migrations applied; `Summary: 19 passed, 0 failed`) |
| `npm run test:security:edge` | Local Node v24.13.0 contract checks | **4** | **0** | **0** | **PASS** (`Summary: 4 passed, 0 failed`) |
| `npx playwright test` | Not executed | 0 | 0 | 42 | **NOT EXECUTED** (local dev-server/browser E2E skipped) |

---

## 2. Explicit Limitations, Shims & Substitutes

1. **PGlite `pgcrypto` Shim:** PGlite WASM does not bundle `pgcrypto`. `scripts/db-security-tests.mjs` loads a deterministic PL/pgSQL shim for `gen_salt`, `crypt`, `gen_random_bytes`, and `digest`. **This does not verify real Bcrypt cryptographic strength or entropy.**
2. **Legacy Migration Compatibility Shims:** Replaying `20261113010000` and `20261113020000` on an empty PGlite DB requires pre-applying `'admin'` to `user_role_type`, `profiles.classroom_id`, and `is_teacher()` prior to those legacy migrations.
3. **Single-Connection PGlite Concurrency:** PGlite runs on a single WASM connection, so `TEST-23` verifies sequential balanced allocation and re-join immutability rather than multi-connection `FOR UPDATE` lock contention.
4. **Realtime RLS Simulation:** `TEST-15` verifies `realtime.messages` `SELECT`/`INSERT` RLS policies inside PGlite, not a live Supabase Realtime WebSocket server.
5. **Edge Function Contract Checks:** `npm run test:security:edge` inspects Edge Function and module contracts locally; live Deno runtime execution against Supabase Auth was not run because Supabase CLI and Docker are unavailable.
