# ZIRNA STEM STUDIO — Phase 1.1.2.3 Remediation Report

**Repository:** `https://github.com/riss-pee/mec`  
**Branch:** `audit/phase-1`  
**Date:** November 25, 2026  
**Approval Status:** Implementation complete; awaiting independent security review.

---

## 1. Executive Summary

Phase 1.1.2.3 closes the three critical findings from the Phase 1.1.2.2 review:
1. **CRITICAL-01 (Native Student Session Authorization Closure):** Removed the legacy `OR (s.auth_session_id IS NULL AND s.id = v_jwt_session_id)` fallback from `has_active_student_session()` and `revoke_my_current_student_session()`, revoked all unbound legacy rows, and hardened `bind_student_auth_session()` against rebinding.
2. **CRITICAL-02 (Legacy Public Session RPC Revocation):** Revoked `EXECUTE` on `authenticate_student`, `issue_student_session`, `verify_student_session`, and `revoke_student_session` from `PUBLIC`, `anon`, and `authenticated`, restricting them exclusively to `service_role` and verifying via `pg_proc` / `has_function_privilege()`.
3. **CRITICAL-03 & Incorrect Answer Accounting (Server-Controlled Activity Attempts & XP Anti-Replay):** Introduced `student_activity_attempts`, `issue_learning_attempt()`, and hardened `record_learning_activity(p_attempt_id, p_answer, p_completion_id)` (dropping the legacy 4-arg RPC). Incorrect answers award `0` XP and do **not** increment `daily_activity.challenges_count` or `minutes_spent`.

## 2. Finding Statuses

| Finding | Title | Status | Evidence |
|---|---|---|---|
| **CRITICAL-01** | Close native student session authorization | **PARTIALLY RESOLVED** | Legacy fallback removed (`20261125070000`), unbound sessions revoked, `bind_student_auth_session` hardened (`TEST-08`). Live Supabase GoTrue `refreshSession()` not executed locally. |
| **CRITICAL-02** | Revoke legacy public session RPC permissions | **RESOLVED** | Revoked from `PUBLIC`/`anon`/`authenticated`, granted to `service_role`, verified via PostgreSQL catalog (`TEST-29`). |
| **CRITICAL-03** | Server-controlled learning activity attempts & XP anti-replay | **RESOLVED** | `student_activity_attempts`, `issue_learning_attempt()`, 1:1 `xp_award_ledger.attempt_id`, legacy 4-arg RPC dropped, incorrect answers excluded from `daily_activity` (`TEST-27`, `MOD-01`). |

## 3. Architecture & Remaining Risks
- See [`PHASE_1_1_2_3_SESSION_AUTHORIZATION.md`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/PHASE_1_1_2_3_SESSION_AUTHORIZATION.md) and [`PHASE_1_1_2_3_XP_ANTI_REPLAY.md`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/PHASE_1_1_2_3_XP_ANTI_REPLAY.md).
- **Infrastructure Limitations:** Supabase CLI and Docker are unavailable locally; live Supabase Auth `refreshSession()`, Deno Edge Function HTTP execution, real `pgcrypto` Bcrypt, multi-connection `FOR UPDATE` concurrency, and live Realtime WebSocket pub/sub remain **NOT VERIFIED** against a live Supabase instance. Playwright E2E (`42` tests) was not executed in this pass.
