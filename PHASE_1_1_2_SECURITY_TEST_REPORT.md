# ZIRNA STEM STUDIO — Phase 1.1.2 Security Test Report

**Target Branch:** `audit/phase-1`  
**Date:** November 25, 2026  

---

## 1. Execution Summary

| Command | Environment | Passed | Failed | Skipped / Not Run | Status |
|---|---|---|---|---|---|
| `npx tsc --noEmit` | Local Node v24.13.0 / TypeScript 5.8.2 | 1 | 0 | 0 | **PASS** (0 errors) |
| `npm run build` | Local Vite 6.4.6 (`vite build`) | 1 | 0 | 0 | **PASS** (built in `13.45s`) |
| `npm run test:security:db` | Isolated `@electric-sql/pglite` PostgreSQL | **24** | **0** | **0** | **PASS** (simulated DB + crypto shim) |
| `npm run test:security:edge` | Local Node v24.13.0 contract verification | **4** | **0** | **0** | **PASS** (source/contract checks) |
| `npx playwright test` | Playwright 1.65.0 | 0 | 0 | 42 | **NOT EXECUTED** (skipped per user request) |

---

## 2. Database Security Suite (`npm run test:security:db`)

- **Substitute & Shim Disclosure:** Executed against an isolated in-memory `@electric-sql/pglite` PostgreSQL engine (`scripts/db-security-tests.mjs`). PGlite WASM does not bundle `pgcrypto`, so a deterministic PL/pgSQL shim (`gen_salt`, `crypt`, `gen_random_bytes`, `digest`) was loaded. **This test does not verify real Bcrypt CPU cost or real `pgcrypto` entropy.** It also applies pre-migration shims for two pre-existing legacy migration gaps (`20261113010000` missing `'admin'` in `user_role_type`; `20261113020000` referencing `profiles.classroom_id` and `is_teacher()`).
- **Result:** `Summary: 24 passed, 0 failed (Total: 24)` covering `TEST-01` through `TEST-24` (anonymous denial, cross-team denial, direct table UPDATE denial, idempotency, cross-session denial, private participant RLS, suspended teacher PIN reset denial, unrelated teacher provisioning denial, non-student auth denial, session expiration/revocation, super-admin escalation guard, immutable audit logs, Realtime helper authorization, wrong-answer 0-point grading, suspended JWT score rejection, PIN reset & logout session invalidation, teacher identity mismatch, 2-phase deletion failure & retry, spoofed/missing IP throttling, direct audit INSERT denial, balanced team assignment, and all 7 multiplayer problem payloads).

---

## 3. Edge Function & Module Contract Suite (`npm run test:security:edge`)

- **Result:** `Summary: 4 passed, 0 failed (Total: 4)` (`EDGE-01`, `EDGE-02`, `MOD-01`, `AUTH-01`).
- **Limitation:** Verifies Edge Function and module source contracts locally; live Deno HTTP execution against Supabase Auth requires staging deployment.

---

## 4. Infrastructure-Dependent Tests Not Executed

- **Live Supabase Realtime WebSocket Pub/Sub & Deno Edge Function Runtime:** Supabase CLI is not installed and Docker daemon is not running on this host.
- **Playwright Browser E2E (`npx playwright test`):** Skipped per user instruction (`task-4666` / `task-4760` cancelled).
