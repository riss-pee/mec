# ZIRNA STEM STUDIO — Phase 1.1.2.2 Authentication Architecture

## 1. Identity & Session Identifiers
- **Auth User ID (`auth.users.id`):** Permanent UUID shared with `public.profiles.id`.
- **Auth Session ID (`auth.sessions.id` / JWT `session_id`):** Unique per-login UUID minted by Supabase GoTrue and preserved across `refreshSession()` for that specific device/login.
- **Student Session Ledger (`public.student_sessions.id` + `auth_session_id`):** Server-side PostgreSQL row bound 1:1 to `auth_session_id`.

## 2. Lifecycle Flows
1. **Login:** `studentLoginWithUsername()` $\rightarrow$ `student-auth` Edge Function $\rightarrow$ `issue_student_session()` $\rightarrow$ `getUserById()` / `createUser()` / `updateUserById()` (all errors checked, fail-closed) $\rightarrow$ `generateLink()` $\rightarrow$ `verifyOtp()` (checks `sessionData.user.id === profile.id`) $\rightarrow$ decodes native `session_id` from `access_token` $\rightarrow$ `bind_student_auth_session()`. Zero raw tokens returned to browser storage.
2. **Refresh:** `src/lib/supabase.ts` uses `persistSession: true`, `autoRefreshToken: true`, `detectSessionInUrl: true`. Refreshed JWTs retain the device's `session_id`. `getCurrentUserProfile()` verifies `has_active_student_session(user.id)` server-side.
3. **Logout:** `signOutUser()` invokes `revoke_my_current_student_session()` (revoking ONLY `auth_session_id = current_jwt_session_id()`) and `supabase.auth.signOut({ scope: 'local' })`, leaving other devices unaffected.
4. **PIN Reset & Suspension:** `reset_student_pin()` and `admin_update_user_status(..., 'suspended')` revoke ALL `student_sessions` for that `student_id`. `has_active_student_session()` immediately returns `false` on all protected RPCs (`submit_classroom_score`, `join_classroom_session`, `record_learning_activity`, `can_access_session_realtime`).
5. **Account Deletion:** Preserves Phase 1.1.2.1 `account_deletion_jobs` + `service_role`-only `admin_finalize_user_deletion()`.
