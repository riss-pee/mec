# Privacy & Data Minimization Audit — ZIRNA STEM STUDIO

**Audit Date:** November 2026 (Updated Phase 1 Remediation)  
**Auditor:** Senior Software Architect, Security Engineer & Privacy Specialist  
**Audited Target:** ZIRNA STEM STUDIO (`fraction-zirna-suite` / `riss-pee/mec`)  
**Target Branch:** `audit/phase-1`  
**Statutory Benchmark:** Digital Personal Data Protection Act, 2023 (DPDP Act, India), Information Technology Act 2000 & 2021 Rules, and Global Children's Online Privacy Best Practices (COPPA).

---

## 1. Executive Summary

ZIRNA STEM STUDIO operates a dual-tier architecture designed to support both internet-connected school labs and offline rural educational environments in Mizoram, India. Following the Phase 1 architectural remediation, this audit evaluates the platform's data minimization principles, identity management, database persistence, children's privacy safeguards, and absence of commercial surveillance.

**Key Findings:**
1. **Zero-Email Student Provisioning:** Primary and middle school learners access the platform using teacher-provisioned usernames and PINs. No personal email addresses, phone numbers, or social identities are required for student accounts.
2. **Authoritative Cloud Persistence (Supabase):** When configured in production, user profiles, classroom rosters, student progress records, and audit logs are securely stored in Supabase PostgreSQL, governed by Row-Level Security (RLS).
3. **No Plaintext Credential Persistence:** Following Phase 1 remediation, temporary PINs are stripped from client profile caches and never stored in active browser session storage.
4. **Zero Commercial Surveillance:** The platform contains zero third-party advertising SDKs, tracking pixels, or behavioral telemetry frameworks.
5. **Data Subject Rights (DPDP Act 2023):** Built-in self-service erasure (`/data-deletion`) and an administrative privacy request workflow (`privacy_requests` ledger) guarantee access, export, and complete erasure rights.

---

## 2. Personal Data Inventory & Collection Matrix

| Category | Data Elements Collected | Purpose | Lawful Basis & Storage Location | Retention & Purge |
|---|---|---|---|---|
| **Student Learners** | Username, Display Name, School Name, Grade, Roll Number | Academic progress tracking, classroom participation, personalized feedback | Educational consent via school/teacher; stored in `public.profiles` | Retained for school academic term; deleted upon request or graduation |
| **Student Credentials**| 6-digit Temporary PIN (hashed/secured) | Student sign-in without requiring email | School authentication; verified via server-side check | Rotated by teacher on demand; never exposed in public profile queries |
| **Educators / Teachers** | Full Name, Official Email Address, School Affiliation, Designation | Classroom management, student provisioning, multiplayer hosting | Professional accreditation; stored in `public.profiles` & `public.teacher_applications` | Retained while active; deleted upon account cancellation |
| **Administrators** | Official Email Address, Administrator Name, IP Address (audit logs) | Security oversight, audit compliance, platform governance | Legitimate interest & statutory duty; stored in `public.admin_audit_logs` | Immutable audit log retained for 1 year |
| **Multiplayer State** | Ephemeral Display Name, Avatar, Team Selection, Challenge Answers | Live classroom arena gameplay and leaderboard display | Session coordination; stored in `public.classroom_sessions` | Auto-expired and archived after 24 hours |
| **Guest Learners** | Ephemeral Nickname (e.g., `Guest_402`) | Anonymous demonstration and module exploration | No personal data; stored strictly in memory / local session | Cleared when browser session ends or cache is cleared |

---

## 3. Storage Architecture: Cloud vs. Browser Sandbox

### 3.1 Production Mode (Supabase Configured)
- **Database Engine:** PostgreSQL 15+ hosted on Supabase enterprise cloud.
- **Row-Level Security (RLS):** Every table (`profiles`, `classrooms`, `classroom_sessions`, `admin_audit_logs`, `privacy_requests`) enforces strict row-level access control:
  - Students can only access their own profile and classrooms they are enrolled in.
  - Teachers can only manage classrooms and students they have provisioned.
  - Administrators must pass `public.is_admin()` security-definer checks.
- **Audit Logging:** All administrative operations (status changes, role assignments, data deletions) are recorded in the append-only `admin_audit_logs` ledger.

### 3.2 Development / Offline Fallback Mode
- Active only when `!isSupabaseConfigured && import.meta.env.DEV`.
- Uses scoped browser `localStorage` keys (`zirna_auth_profile_v1`, `zirna_classrooms_dev_v1`).
- Strictly isolated from production builds. Seeded demo accounts and mock fixtures are **never** injected into production bundles or live database environments.

---

## 4. Children's Privacy Protections (DPDP Act 2023 §9 & COPPA)

ZIRNA STEM STUDIO serves school learners ranging from Grade 2 (elementary) through Grade 12 (secondary).

1. **Processing of Children's Personal Data (§9 DPDP Act 2023):**
   - **No Behavioral Profiling:** The platform does not track student browsing habits across websites or generate behavioral ad profiles.
   - **No Targeted Advertisements:** ZIRNA contains zero advertisements or commercial sponsorship banners.
   - **No Harmful Content:** All simulations are purely pedagogical STEM interactives (Fractions, Optics, Cartesian coordinates, Abacus).
   - **Institutional / Teacher Consent:** Teachers provision student access within authorized school educational frameworks.
2. **Shared Computer Lab Protections:**
   - On shared school computer lab workstations, students can easily sign out via the top navigation dock.
   - The platform provides a dedicated "Erase Stored Data" utility in the site footer (`DataDeletionView`), allowing teachers or lab proctors to wipe all locally cached state between classes with a single click.

---

## 5. Subject Rights & Privacy Request Workflow

In accordance with Chapter III of the DPDP Act 2023, ZIRNA provides accessible mechanisms for data subjects (or their parents/guardians):

1. **Right to Access & Portability:**
   - Students and teachers can export their learning achievements and challenge histories directly from the platform.
2. **Right to Erasure & Data Deletion:**
   - Dedicated portal route `/#data-deletion` allows instantaneous purging of local browser caches.
   - Cloud deletion requests are logged to `public.privacy_requests` and processed within the statutory 30-day compliance window.
3. **Parental Revocation:**
   - Parents/guardians can request immediate account suspension or conversion to anonymous guest mode via the administrator support channel.

---

## 6. Recommendations for Ongoing Governance

1. **Self-Host Web Fonts (Hardening):** Download Google Fonts (`SpaceGrotesk`, `Fraunces`, `JetBrainsMono`) into `/public/fonts` to eliminate the external TCP/IP connection to Google's font CDN.
2. **Periodic RLS Penetration Testing:** Annually review PostgreSQL Row-Level Security policies to ensure no permission regressions occur during feature additions.
3. **Student PIN Expiry Policies:** Enforce periodic credential rotation for student accounts at the start of each academic year.
