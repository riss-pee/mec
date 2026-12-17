# Third-Party Dependencies & Network Audit — ZIRNA STEM STUDIO

**Audit Date:** November 2026 (Updated Phase 1 Remediation)  
**Audited Target:** `package.json`, `package-lock.json`, `index.html`, and network requests  
**Target Branch:** `audit/phase-1`  
**Objective:** Identify, verify, and document all external software dependencies, CDNs, and network connections.

---

## 1. Inventory Summary

| Category | Status | Provider / Library | Privacy & Security Impact |
|---|---|---|---|
| **Backend & Cloud Persistence** | **Active (Prod)** | `@supabase/supabase-js` (v2.119.0) | Authoritative database & authentication; SSL encrypted; RLS enforced |
| **Realtime Synchronization** | **Active (Prod)** | Supabase Realtime (WebSocket) | Cross-device multiplayer synchronization via secure WebSocket (`wss://`) |
| **Analytics & Telemetry SDKs** | **None** | Zero SDKs | Zero tracking or behavioral surveillance |
| **Advertising / Ad-Tech SDKs** | **None** | Zero SDKs | Zero ad surveillance |
| **Typography CDNs** | **Google Fonts** | `fonts.googleapis.com` | Standard font file delivery (`.woff2`); no tracking cookies |
| **NPM Runtime Dependencies** | **Open Source** | 9 verified packages | Zero telemetry; audited permissive licenses (MIT/ISC) |

---

## 2. Cloud Infrastructure & Backend Services: Supabase

| Attribute | Details |
|---|---|
| **Service Provider** | Supabase, Inc. |
| **Client Library** | `@supabase/supabase-js` v2.119.0 |
| **Endpoints Contacted** | `https://[project-ref].supabase.co/auth/v1`, `https://[project-ref].supabase.co/rest/v1`, `wss://[project-ref].supabase.co/realtime/v1` |
| **Purpose** | User authentication (email/password and student PIN verification), relational persistence (PostgreSQL), and real-time multiplayer message routing. |
| **Security Controls** | TLS 1.3 transport encryption, PostgreSQL Row-Level Security (RLS), security-definer helper functions, and environment variable isolation (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`). |
| **Data Handled** | Encrypted user credentials, profile metadata, classroom rosters, student progress records, and audit logs. |

---

## 3. External CDN & Network Resource: Google Fonts

| Attribute | Details |
|---|---|
| **Service Provider** | Google LLC (Alphabet Inc.) |
| **Resource URLs** | `fonts.googleapis.com` (stylesheet), `fonts.gstatic.com` (font binaries) |
| **Purpose** | High-contrast typography optimized for school projection and young readers (Space Grotesk, Fraunces, JetBrains Mono, Patrick Hand, Plus Jakarta Sans). |
| **Information Accessed** | Standard TCP/IP handshake data (Visitor IP address and User-Agent header) transmitted to Google edge servers to deliver the `.woff2` font files. |
| **Cookies Set** | No cookies are set by Google Fonts. |
| **Hardening Option** | Fonts can be self-hosted locally in `/public/fonts/` to eliminate all external network requests if required for strict air-gapped environments. |

---

## 4. Runtime Dependency Audit (`package.json`)

All runtime packages are verified open-source libraries:

| Package | Version | Purpose | Telemetry Checked | License |
|---|---|---|---|---|
| `react` | `^19.0.1` | Declarative UI framework | No telemetry | MIT |
| `react-dom` | `^19.0.1` | Web DOM renderer for React | No telemetry | MIT |
| `motion` | `^12.23.24` | Accessible physics & spring animations | No telemetry | MIT |
| `lucide-react` | `^0.546.0` | Accessible vector icon library | No telemetry | ISC |
| `sonner` | `^2.0.1` | Accessible stacked toast notifications | No telemetry | MIT |
| `clsx` | `^2.1.1` | Conditional className concatenation | No telemetry | MIT |
| `tailwind-merge` | `^3.0.2` | Conflict-free Tailwind utility merge | No telemetry | MIT |
| `tailwindcss` | `^4.1.14` | Utility-first styling framework | No telemetry | MIT |
| `@tailwindcss/vite` | `^4.1.14` | Vite compilation plugin for Tailwind | No telemetry | MIT |
| `@supabase/supabase-js` | `^2.119.0` | Authoritative database & auth client | No telemetry | MIT |

---

## 5. Security & Verification Conclusion

- **Zero Tracking SDKs:** Confirmed zero inclusion of Google Tag Manager, Google Analytics, Firebase Analytics, Meta Pixel, Hotjar, or Mixpanel.
- **Audio Synthesized In-Engine:** All interactive sound effects (bead clacks, chimes, pops) are generated programmatically via the browser's native **HTML5 Web Audio API** (`AudioContext`). No remote media servers are contacted.
- **Content Security Policy (CSP):** The application is configured to connect only to verified origins (`self`, Supabase domain, and Google Fonts).
