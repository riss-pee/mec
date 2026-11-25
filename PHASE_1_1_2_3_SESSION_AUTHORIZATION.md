# ZIRNA STEM STUDIO — Phase 1.1.2.3 Session Authorization Architecture

1. **Native JWT Session ID:** GoTrue embeds a per-login `session_id` UUID in every access token (`current_jwt_session_id()` reads `request.jwt.claims->>'session_id'`).
2. **Exact Ledger Binding:** `student-auth` Edge Function creates a `student_sessions` row via `service_role`-only `issue_student_session()`, exchanges `verifyOtp()`, verifies `sessionData.user.id === profile.id`, extracts `session_id`, and calls `service_role`-only `bind_student_auth_session()`. Rebinding an already-bound row to a different `auth_session_id` raises an exception.
3. **Strict Verification (`has_active_student_session`):** Requires `s.auth_session_id IS NOT NULL AND s.auth_session_id = v_jwt_session_id`, `s.revoked_at IS NULL`, `s.expires_at > now()`, `p.role = 'student'`, and `p.status = 'active'`. Zero legacy row-ID fallback remains.
4. **Revocation:** `revoke_my_current_student_session()` revokes ONLY `auth_session_id = current_jwt_session_id()` for `auth.uid()`. Unbound legacy rows (`auth_session_id IS NULL`) were revoked in `20261125070000`.
5. **Database Permission Model:** `authenticate_student`, `issue_student_session`, `verify_student_session`, `revoke_student_session`, and `bind_student_auth_session` are restricted exclusively to `service_role` (`PUBLIC`, `anon`, `authenticated` revoked).
