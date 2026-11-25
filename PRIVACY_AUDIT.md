# Privacy & Statutory Compliance Assessment — ZIRNA STEM STUDIO

**Document ID:** SEC-PRIVACY-AUDIT-02  
**Target Project:** ZIRNA STEM Studio (`fraction-zirna-suite` / `riss-pee/mec`)  
**Target Branch:** `audit/phase-1`  
**Revision:** Phase 1.1 Compliance Classification Pass  
**Date:** November 2026  
**Auditor:** Application Security & Privacy Compliance Specialist  
**Statutory Framework:** Digital Personal Data Protection Act, 2023 (DPDP Act, India), Information Technology Act 2000 & 2021 Rules.

---

## 1. Executive Summary & Assessment Scope

This audit evaluates the data governance, child data protections, and statutory compliance posture of ZIRNA STEM Studio. Following Phase 1.1 architectural hardening, this assessment rigorously distinguishes between:
1. **Implemented Technical Controls:** Code and database features currently operational in the repository.
2. **Controls Requiring Staging / Deployment Verification:** Features whose operational effectiveness depends on live production/staging configuration.
3. **Legal & Institutional Obligations:** Requirements necessitating organizational policy, school agreements, or formal legal counsel review.
4. **Planned Roadmap Improvements:** Future compliance enhancements.

> [!IMPORTANT]
> **Compliance Notice:** The application implements substantial technical privacy safeguards (zero-email student authentication, salted credential hashing, role-based database isolation, and privacy request tracking). However, full formal compliance under the Digital Personal Data Protection Act, 2023 (DPDP Act) requires organizational implementation, verifiable parental consent workflows, and institutional data fiduciary agreements that cannot be established through application source code alone.

---

## 2. Technical Control Implementation Status

| Privacy Domain | Control Description | Classification | Implementation Evidence & Technical Boundary |
|---|---|---|---|
| **Student Data Minimization** | Zero-email student accounts; no phone numbers, home addresses, or social accounts collected | **Implemented Technical Control** | [STUDENT_AUTHENTICATION_DESIGN.md](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/STUDENT_AUTHENTICATION_DESIGN.md); `profiles` schema contains only username, grade, roll number, school name. |
| **Credential Protection** | Salted Bcrypt hashing for student PINs; zero plaintext storage; zero client credential queries | **Implemented Technical Control** | `student_credentials` table with work factor 10; `REVOKE ALL` policy; server-side RPC `authenticate_student()`. |
| **Local Cache Erasure** | One-click wiping of browser `localStorage` and active session tokens on shared school PCs | **Implemented Technical Control** | `src/components/legal/DataDeletionView.tsx`; purges local storage keys on demand. *Explicitly noted: wiping local browser cache does not delete cloud database records.* |
| **Cloud Erasure & Subject Requests** | Database table tracking subject access, export, and deletion requests | **Implemented Technical Control** | `public.privacy_requests` table and admin management dashboard in `src/features/admin/services/adminService.ts`. |
| **Ad Surveillance & Tracking** | Zero commercial advertising SDKs, zero third-party tracking pixels, zero behavioral analytics | **Implemented Technical Control** | Verified via dependency audit; zero ad-tech packages in `package.json`. |
| **Child Data Consent (§9 DPDP Act)** | Verifiable parental consent verification mechanisms for minors under 18 | **Legal & Institutional Obligation** | **Requires Organizational Action:** In the pilot deployment, students are provisioned by school teachers acting *in loco parentis* under educational mandate. A formal verifiable parental consent gateway (e.g. DigiLocker / Aadhaar verification) requires government / MEC administrative deployment. |
| **Data Retention & Auto-Expiry** | Defined retention schedules and automatic background purging of inactive student profiles | **Controls Requiring Staging Verification** | Multiplayer sessions expire via `ended_at` timestamps. Periodic background purging of inactive student profiles requires a scheduled Supabase `pg_cron` worker in the deployed staging environment. |
| **Font Telemetry Elimination** | Complete removal of Google Fonts external CDN requests | **Planned Roadmap Improvement** | Currently, fonts (`SpaceGrotesk`, `Fraunces`, `JetBrainsMono`) contact `fonts.googleapis.com`. Self-hosting these font files in `/public/fonts` is scheduled for Phase 2 hardening to enable air-gapped deployments. |

---

## 3. Detailed Data Flow Analysis: Local vs. Cloud Deletion

A critical distinction must be maintained between browser-level cache deletion and cloud-level database erasure:

### 3.1 Local Browser Storage Deletion (`/#data-deletion`)
- **Scope:** Restricted strictly to the local device and browser origin.
- **Action:** Wipes `localStorage['zirna_auth_profile_v1']`, `localStorage['zirna_active_classroom_session_v1']`, and associated temporary cookies.
- **Operational Reality:** Ideal for shared school computer labs where student shifts rotate every 45 minutes. It guarantees that the next student using the terminal cannot see previous challenge scores or resume the prior student's session.
- **Limitation:** **Does NOT delete cloud records.** A student clicking "Erase Local Data" has not deleted their persistent account or progress records on Supabase.

### 3.2 Cloud Record Deletion (Subject Erasure Request)
- **Scope:** Supabase PostgreSQL database tables (`profiles`, `student_credentials`, `learning_activity`, `user_achievements`).
- **Action:** Requires submission of a deletion request logged to `public.privacy_requests` or an administrative account deletion via `adminService.deleteUserAccount(userId)`.
- **Operational Reality:** Permanently cascades deletion across all relational tables, purging student credentials and progress history.

---

## 4. Third-Party Network Endpoints Inventory

| Service Provider | Destination Domain | Purpose | Data Handled |
|---|---|---|---|
| **Supabase (Cloud Persistence)** | `[project-ref].supabase.co` | Authentication, database operations, Realtime WebSockets | Encrypted user profile data, classroom scores, audit events |
| **Google Fonts (Typography)** | `fonts.googleapis.com`, `fonts.gstatic.com` | Font styling binaries | Standard TCP/IP handshake (Client IP address, User-Agent) |
| **Realtime WebSockets** | `wss://[project-ref].supabase.co` | Cross-device multiplayer synchronization | Ephemeral classroom game scores, participant status |

---

## 5. Organizational & Legal Action Checklist (Before Live Production Launch)

Before ZIRNA STEM Studio can legally certify complete DPDP Act 2023 compliance, the following organizational steps must be completed:

1. **School Data Processing Agreement (DPA):** The Mizoram Education Centre (MEC) / Directorate of School Education must execute formal data processing agreements with participating schools establishing the lawful basis for teacher-led student account provisioning.
2. **Data Protection Officer (DPO) Appointment:** An official contact email and physical address for privacy inquiries must replace placeholder contact references in `ContactView.tsx` and platform settings.
3. **Parental Notice Notices:** Distribute physical or SMS bilingual notices to parents explaining that digital STEM challenge progress is stored securely to support classroom learning.
4. **Staging Penetration Test:** Verify RLS policy enforcement and lockout triggers against a dedicated staging Supabase environment prior to final sign-off.
