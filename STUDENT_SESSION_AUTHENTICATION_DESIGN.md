# ZIRNA STEM STUDIO — Trusted Student Session Authentication Design

**Document ID:** SEC-AUTH-SESSION-1.1.1  
**Target Branch:** `audit/phase-1`  
**Date:** November 25, 2026  

---

## 1. Problem Statement

In Phase 1.1, `authenticate_student()` verified username + Bcrypt PIN hash server-side and returned a sanitized profile JSON object, but did **not** establish a Supabase Auth session (`auth.uid()` remained `NULL`). As a result:
- Subsequent PostgreSQL RLS policies could not identify the student via `auth.uid()`.
- Client-side `localStorage` (`zirna_auth_profile_v1`) held profile JSON without a server-verified JWT.
- A malicious client could not be prevented from forging `localStorage` state in UI paths or lacked a verified JWT for `submit_classroom_score()` and `join_classroom_session()`.

---

## 2. Chosen Architecture: Dual-Layer Verified Student Identity

### Layer 1 — Production Supabase Auth JWT via Edge Function (`student-auth`)
Implemented in [`supabase/functions/student-auth/index.ts`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/functions/student-auth/index.ts) and [`src/features/auth/services/authService.ts`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/auth/services/authService.ts):

1. **Credential Verification:** Frontend sends `{ username, pin }` to the `student-auth` Edge Function.
2. **Server-Side Gate:** The Edge Function uses `SUPABASE_SERVICE_ROLE_KEY` (strictly server-side inside Deno env, **never** bundled in frontend) to invoke `authenticate_student(p_username, p_pin)`, which enforces:
   - `role = 'student'` and `status = 'active'`
   - Numeric PIN format (`^[0-9]{4,8}$`)
   - Row-locked `FOR UPDATE` 5-attempt / 15-minute lockout + global IP-bucket rate limiting (`auth_rate_limits`)
   - Indistinguishable generic error messages (`Invalid username or PIN code.`)
3. **Auth Identity Provisioning:** The Edge Function ensures a matching `auth.users` row exists for `profile.id` (`email_confirm: true`, `app_metadata: { role: 'student' }`).
4. **Short-Lived Signed JWT Issuance:** The Edge Function calls `auth.admin.generateLink({ type: 'magiclink', email })` and immediately exchanges `hashed_token` via `anonClient.auth.verifyOtp(...)` to obtain a genuine, short-lived Supabase Auth `access_token` (JWT) + `refresh_token`.
5. **Client Session Binding:** Frontend calls `supabase.auth.setSession({ access_token, refresh_token })`. From this point onward:
   - Every PostgreSQL query, RPC, and Realtime subscription carries the signed JWT and resolves `auth.uid() = profile.id`.
   - `getCurrentUserProfile()` calls `supabase.auth.getUser()` (server-verified) and re-fetches `profiles` for `user.id`. `localStorage` is strictly a non-authoritative UI cache and is wiped whenever `getUser()` fails or `status !== 'active'`.

### Layer 2 — Database-Backed Short-Lived Token Ledger (`student_sessions`)
Implemented in [`supabase/migrations/20261125030000_phase_1_1_1_security_hardening.sql`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/migrations/20261125030000_phase_1_1_1_security_hardening.sql):

- `public.student_sessions` stores SHA-256 hashes of 32-byte random tokens (`gen_random_bytes(32)`) with a 4-hour `expires_at` and `revoked_at`.
- `issue_student_session()`, `verify_student_session()`, and `revoke_student_session()` enforce expiration, explicit logout revocation, and automatic revocation on `admin_update_user_status(..., 'suspended')` or `reset_student_pin()`.

---

## 3. Security Trade-Offs & Operational Requirements

| Aspect | Trade-Off / Design Choice | Mitigation |
|---|---|---|
| **Edge Function Dependency** | Requires `student-auth` Edge Function deployed on Supabase with `SUPABASE_SERVICE_ROLE_KEY`. | Service-role key never leaves Deno runtime; zero exposure in Vite bundle. |
| **Shadow Email in `auth.users`** | Students log in without email, but Supabase `auth.users` requires an identifier (`${username}@student.zirnastem.internal`). | Internal domain is non-routable; students never receive email OTPs directly. |
| **JWT Expiry vs Instant Revocation** | Supabase `access_token` JWTs are valid until expiry (default 1 hour). | Every privileged RPC (`submit_classroom_score`, `join_classroom_session`) and `getCurrentUserProfile()` checks `profiles.status = 'active'` live in PostgreSQL; `admin_update_user_status` revokes `student_sessions` immediately. |
| **Offline Dev Mode** | `import.meta.env.DEV && !isSupabaseConfigured` still uses local dev fixtures. | Strictly disabled in production builds (`isDevFallback === false`). |
