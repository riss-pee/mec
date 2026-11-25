# ZIRNA STEM STUDIO — Student Authentication Architecture & Security Design

**Document ID:** SEC-STUDENT-AUTH-01  
**Project:** ZIRNA STEM Studio (MEC)  
**Revision:** Phase 1.1 Hardening  
**Date:** November 2026  
**Security Lead:** Antigravity Application Security & Database Architecture Engine  
**Statutory Benchmark:** Digital Personal Data Protection Act, 2023 (DPDP Act, India) & OWASP Authentication Verification Standards.

---

## 1. Background & Threat Context

ZIRNA STEM Studio provides interactive digital STEM education to primary, middle, and secondary school learners across Mizoram, India. A large proportion of these learners (Grades 2 through 8) attend rural government schools and **do not possess personal email addresses, mobile phones, or social identity accounts**.

To provide authenticated access, track individual mastery, and enable classroom multiplayer participation without compromising student privacy, ZIRNA employs a **Zero-Email Credential Model** consisting of an institutional `school_code`, `username`, and a 6-digit numeric `PIN`.

### Prior Architecture Vulnerability (Eliminated in Phase 1.1)
In the initial implementation:
1. Student PINs were stored in plaintext inside the `profiles.temporary_pin` column.
2. The client application queried `.from('profiles').select('*')` and performed credential comparison inside browser JavaScript (`trimmedPin !== validPin`).
3. Universal backdoor bypass PINs (`student123`, `123456`, `1234`) were permitted in client-side code.
4. On shared school computers, plaintext PINs were cached in browser `localStorage`, allowing any student or attacker with DevTools access to extract credentials of all previously logged-in students.

---

## 2. Hardened Architecture & Security Controls

```mermaid
sequenceDiagram
    participant Student as Student Browser
    participant PostgREST as Supabase Gateway
    participant RPC as authenticate_student() [SECURITY DEFINER]
    participant Creds as student_credentials [RESTRICTED]
    participant Profiles as profiles [RLS PROTECTED]

    Student->>PostgREST: POST /rpc/authenticate_student { p_username, p_pin }
    PostgREST->>RPC: Execute in trusted context
    RPC->>Creds: Query by lower(username)
    alt Username not found
        RPC-->>RPC: Constant-time dummy crypt() execution
        RPC-->>Student: 401: Invalid username or PIN code
    else Username found & locked_until > now()
        RPC-->>Student: 403: Account locked (15-min cooldown)
    else Account Active & Valid Credentials
        RPC->>Profiles: Verify status == 'active'
        RPC->>Creds: crypt(p_pin, pin_hash) == pin_hash
        RPC->>Creds: Reset failed_attempts = 0, update last_login_at
        RPC-->>Student: 200: { success: true, profile: { ...sanitized } }
    else Invalid PIN
        RPC->>Creds: Increment failed_attempts, calculate lockout
        RPC-->>Student: 401: Invalid username or PIN code
    end
```

### 2.1 Dedicated Secure Credential Storage
Credentials have been permanently separated from the public `profiles` table into a dedicated, isolated ledger:

```sql
CREATE TABLE public.student_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE,
  pin_hash TEXT NOT NULL,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_failed_at TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);
```

### 2.2 Table-Level Access Lockdown
Direct client access to `student_credentials` is completely revoked. Ordinary authenticated users, students, and anonymous visitors cannot read, write, update, or inspect rows in this table:

```sql
ALTER TABLE public.student_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_credentials FROM anon, authenticated, public;

CREATE POLICY "Disallow direct reads on student_credentials"
  ON public.student_credentials FOR SELECT TO anon, authenticated USING (false);

CREATE POLICY "Disallow direct writes on student_credentials"
  ON public.student_credentials FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
```

### 2.3 Server-Side Salted Password Hashing
All PINs are hashed using salted **Bcrypt** (`pgcrypto`'s `crypt(pin, gen_salt('bf', 10))`) with a work factor of 10. Plaintext PINs are **never** persisted to the database and are **never** returned in any database query or API response.

### 2.4 Brute-Force & Enumeration Protections
1. **Timing-Safe Constant-Time Verification:** When an unallocated username is entered, `authenticate_student` runs a dummy `crypt()` calculation before returning to ensure response times remain indistinguishable from valid usernames.
2. **Account Lockout:** After 5 consecutive failed attempts, the account is locked for 15 minutes (`locked_until := now() + interval '15 minutes'`).
3. **No Universal PIN Bypasses:** Universal fallback credentials (`student123`, `123456`, `1234`) have been eliminated from both database functions and application code.

---

## 3. Credential Provisioning & PIN Reset Workflows

### 3.1 Teacher Provisioning Workflow
- Only verified active teachers (`is_teacher()`) or platform administrators (`is_admin()`) can call `public.provision_student_credential(student_id, username, pin)`.
- The teacher console generates a random 6-digit PIN via `crypto.getRandomValues`.
- The PIN is transmitted over TLS to `provision_student_credential`, where it is immediately hashed with a unique random salt.
- The teacher receives the PIN once on screen to print a physical "Login Slip" for the learner. The application never stores the plaintext PIN in local storage or database columns.

### 3.2 Secure PIN Reset Workflow
- If a student forgets their PIN or their account is locked due to brute-force attempts, their assigned teacher or an administrator invokes `public.reset_student_pin(student_id, new_pin)`.
- The function authoritatively checks `teacher_id = auth.uid()` or `is_admin()`. Unrelated teachers or students cannot trigger PIN resets.
- The reset resets `failed_attempts` to 0, clears `locked_until`, and updates `pin_hash`.

---

## 4. Migration & Rollback Strategy

### 4.1 Forward Migration (`20261125000000_secure_student_credentials.sql`)
1. Installs `pgcrypto` extension if missing.
2. Creates `public.student_credentials` table with constraints and indexes.
3. Automatically scans legacy `profiles.temporary_pin` values, securely hashes them into `student_credentials` using `crypt()`, and immediately executes `UPDATE public.profiles SET temporary_pin = NULL`.
4. Deploys `authenticate_student`, `provision_student_credential`, and `reset_student_pin` functions with `SECURITY DEFINER` and hardened `search_path = public, pg_temp`.

### 4.2 Rollback Plan
If migration rollback is ever required:
```sql
-- 1. Drop secure RPC functions
DROP FUNCTION IF EXISTS public.authenticate_student(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.provision_student_credential(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.reset_student_pin(UUID, TEXT);

-- 2. Drop credentials table (Irreversible for active PIN hashes; backup required before execution)
DROP TABLE IF EXISTS public.student_credentials CASCADE;
```
*Note: Because legacy plaintext PINs are purged during migration, rolling back without a prior database snapshot will require students to have their PINs re-provisioned by their teacher.*
