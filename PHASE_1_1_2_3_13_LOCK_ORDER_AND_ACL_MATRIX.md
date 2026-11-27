# Zirna STEM Studio — Phase 1.1.2.3.13 Lock-Order & ACL Matrix

- **Migration:** [`supabase/migrations/20261127020000_phase_1_1_2_3_13_admin_xp_accounting_and_acl_hardening.sql`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/supabase/migrations/20261127020000_phase_1_1_2_3_13_admin_xp_accounting_and_acl_hardening.sql)
- **Catalog Audit Log:** [`logs/phase_1_1_2_3_13/pg-acl-audit.log`](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/logs/phase_1_1_2_3_13/pg-acl-audit.log)

---

## 1. Preserved Monotonic Lock Order (PostgreSQL 16 Verified `31 / 31`)

Phase 1.1.2.3.11 locking design is preserved intact across all paths:

1. **Classroom Context:** `classroom_sessions` -> `session_participants` -> `teams` -> `classroom_session_problems` (`FOR UPDATE` in `submit_classroom_score`; `FOR SHARE` in `issue_learning_attempt`).
2. **Per-Round Advisory Issuance Lock:** `pg_advisory_xact_lock(md5(user:activity:session_or_solo:mode))` (`1`-arg `bigint`).
3. **Activity Definition:** `classroom_problems` (`FOR SHARE`) strictly **before** `student_activity_attempts` across `issue_learning_attempt()`, `submit_classroom_score()`, and `record_learning_activity()`.
4. **Attempt Lock:** `student_activity_attempts` (`FOR UPDATE` in completion/scoring).
5. **XP Reconciliation Barrier `(1001, 1)` (`2`-arg namespace):**
   - `run_xp_reconciliation()` acquires **exclusive** `pg_advisory_xact_lock(1001, 1)` before `LOCK TABLE profiles IN SHARE ROW EXCLUSIVE MODE` -> `LOCK TABLE xp_award_ledger IN SHARE ROW EXCLUSIVE MODE`.
   - `submit_classroom_score()`, `record_learning_activity()`, and `admin_adjust_student_xp()` acquire **shared** `pg_advisory_xact_lock_shared(1001, 1)` before `profiles FOR UPDATE` and ledger writes.
6. **Account & Session Authorization:** `profiles` (`FOR SHARE` in issuance; `FOR UPDATE` in scoring/completion/suspension/XP adjustment) -> `student_sessions` (`FOR SHARE` on JWT-bound `auth_session_id` with `clock_timestamp()`).

---

## 2. SECURITY DEFINER Function ACL Verification (PostgreSQL 16 Catalog)

All 5 RPCs audited for `PUBLIC` (`=X`) execute exposure are hardened in `20261127020000` (`logs/phase_1_1_2_3_13/pg-acl-audit.log`):

| Function Signature | Prior `proacl` | Hardened `proacl` | `PUBLIC` | `anon` | `authenticated` | Runtime Guard |
|---|---|---|---|---|---|---|
| `admin_update_user_status(uuid,text,text)` | `{=X/postgres,postgres=X/postgres,authenticated=X/postgres}` | `{postgres=X/postgres,authenticated=X/postgres}` | **f** | **f** | **t** | `IF NOT public.is_admin()` |
| `admin_adjust_student_xp(uuid,integer,text)` | `{postgres=X/postgres,authenticated=X/postgres}` | `{postgres=X/postgres,authenticated=X/postgres}` | **f** | **f** | **t** | `IF NOT public.is_admin()` |
| `admin_terminate_session(uuid,text)` | `{=X/postgres,postgres=X/postgres,authenticated=X/postgres}` | `{postgres=X/postgres,authenticated=X/postgres}` | **f** | **f** | **t** | `IF NOT public.is_admin()` |
| `admin_update_user_role(uuid,user_role_type,text)` | `{=X/postgres,postgres=X/postgres,authenticated=X/postgres}` | `{postgres=X/postgres,authenticated=X/postgres}` | **f** | **f** | **t** | `IF NOT public.is_admin()` |
| `create_classroom_session(...,uuid)` | `{=X/postgres,postgres=X/postgres,authenticated=X/postgres}` | `{postgres=X/postgres,authenticated=X/postgres}` | **f** | **f** | **t** | `is_teacher() OR is_admin()` |

- **Remaining `SECURITY DEFINER` RPCs Verified:**
  - `authenticated`-only (`pub_exec=f`, `anon_exec=f`, `auth_exec=t`): `admin_begin_user_deletion`, `admin_delete_user_account`, `admin_update_classroom_status`, `admin_update_module_config`, `admin_update_platform_settings`, `admin_update_privacy_request`, `can_access_session_realtime`, `get_student_progress_summary`, `has_active_student_session`, `issue_learning_attempt`, `join_classroom_session`, `provision_student_credential`, `record_learning_activity`, `reset_student_pin`, `revoke_all_my_student_sessions`, `revoke_my_current_student_session`, `set_participant_ready`, `submit_classroom_score`, `teacher_assign_participant_team`, `update_classroom_session_lifecycle`, `update_participant_display`.
  - `service_role`-only (`pub_exec=f`, `anon_exec=f`, `auth_exec=f`): `admin_finalize_user_deletion`, `admin_record_deletion_failure`, `authenticate_student`, `bind_student_auth_session`, `issue_student_session`, `revoke_student_session`, `run_xp_reconciliation`, `verify_student_session`.
  - Internal (`{postgres=X/postgres}`): `log_admin_audit_event`.
  - Preserved RLS policy helpers / trigger handlers (`DEFAULT(PUBLIC)`): `is_admin()`, `is_teacher()`, `is_session_host(uuid)`, `is_session_member(uuid)`, `handle_new_user()`, `prevent_self_admin_registration()`.
