# ZIRNA STEM STUDIO — Architecture Map

**System:** ZIRNA STEM Studio (MEC)  
**Target Branch:** `audit/phase-1`  
**Revision:** Phase 1.1 Hardening  
**Baseline Date:** November 2026  
**Auditor / Architecture Engineer:** Antigravity Audit & Remediation Engine  

---

## 1. System Overview & Technology Stack

ZIRNA STEM Studio is an interactive, bilingual (English & Mizo) STEM education platform designed for students, educators, and administrators in Mizoram, India. It combines seven interactive mathematics and physics simulations with classroom multiplayer dynamics, student progress tracking, teacher management tools, and administrative oversight.

### 1.1 Core Technology Stack

| Layer | Technologies | Purpose |
|---|---|---|
| **Runtime & Framework** | React 19.0.1, TypeScript 5.8.2 | Component rendering, hooks, concurrent UI updates, and strict typing |
| **Bundler & Tooling** | Vite 6.4.6, PostCSS, Tailwind CSS | Fast dev compilation, asset bundling, and atomic utility styling |
| **Motion & Interaction** | Motion (Framer Motion v12), Canvas API | Fluid micro-interactions, particle physics, ray optics simulation |
| **Feedback & Notifications** | Sonner | Accessible, non-intrusive toast notification system |
| **Backend & Persistence** | Supabase JS v2.119.0, PostgreSQL 15+ | Authoritative relational data, Row-Level Security (RLS), Realtime channels |
| **Client Persistence (Dev)** | Browser Web Storage (`localStorage`) | Strictly isolated offline/development mock fixtures |
| **End-to-End Testing** | Playwright Test 1.51.0 | Headless browser testing, multi-viewport and security workflow verification |

---

## 2. Directory & Module Organization

The project follows a feature-based architecture under `src/`:

```
src/
├── App.tsx                     # Main application router, top-level shell, and route-level RBAC
├── index.css                   # Global styles, Tailwind directives, custom font imports
├── main.tsx                    # Application entrypoint (mounts React DOM with providers)
├── types/                      # Global type definitions (models, learning modules, auth)
├── lib/
│   └── supabase.ts             # Supabase client instantiation and runtime environment checks
├── features/
│   ├── admin/                  # Administrative management workspace
│   │   ├── components/         # Admin user tables, metrics cards, audit logs, module controls
│   │   ├── services/           # adminService (authoritative Supabase queries + atomic RPCs)
│   │   └── types/              # Admin entity types, audit action enums, filter definitions
│   ├── auth/                   # Authentication & identity management
│   │   ├── components/         # Login modals, PIN inputs, registration forms, role selectors
│   │   ├── services/           # authService (server-side RPC authenticate_student, Bcrypt)
│   │   └── AuthContext.tsx     # Session state, user profile, active status validation
│   ├── classroom/              # Multiplayer and classroom orchestration
│   │   ├── components/         # Live classroom leaderboards, join dialogs, team grids
│   │   ├── services/           # classroomService (authoritative DB sessions + anti-cheat RPC)
│   │   └── types/              # Session, participant, team, and score types
│   ├── student/                # Student Hub, My Learning, and Achievements
│   │   ├── components/         # My Learning dashboard, pixel-art badge screens, progress cards
│   │   └── types/              # Progress metrics, badge definitions, enrolled pathways
│   ├── teacher/                # Teacher classroom management and assignment tracking
│   │   └── components/         # Classroom creation, student roster, assignments, analytics
│   └── modules/                # 7 Interactive STEM Learning Modules
│       ├── fraction-zirna/     # Visual fraction representations (pizza/bar models)
│       ├── fraction-grid/      # 2D visual fraction addition and subtraction
│       ├── symmetry-match/     # Geometric reflection and rotational symmetry
│       ├── abacus-math/        # Soroban abacus arithmetic & mental math drills
│       ├── coordinate-defense/ # Cartesian coordinate targeting game
│       ├── optics-lab/         # Interactive ray optics, lenses, and refraction
│       └── number-line-cruiser/# Rational numbers on a dynamic continuous line
└── shared/                     # Reusable design system components
    ├── components/             # Buttons, modals, tabs, icons, language toggles
    └── utils/                  # Math utilities, sound effects, validation helpers
```

---

## 3. Strict Three-State Runtime Architecture

To guarantee security in production while preserving offline developer ergonomics, ZIRNA implements a strict **Three-State Runtime Architecture**:

```mermaid
flowchart TD
    App[ZIRNA React Client] --> EnvCheck{Runtime Environment Check}
    
    subgraph State2 ["State 2: Production with Supabase"]
        EnvCheck -- "isSupabaseConfigured == true" --> SupaAuth[Authoritative Supabase Auth & Session]
        SupaAuth --> SupaDB[(Supabase PostgreSQL with RLS)]
        SupaDB --> SupaRT[Isolated Realtime Channels]
    end

    subgraph State1 ["State 1: Development Offline Fallback"]
        EnvCheck -- "import.meta.env.DEV && !isSupabaseConfigured" --> DevAuth[Isolated Dev Mock Credentials]
        DevAuth --> DevStore[(Local Dev Storage)]
        DevStore --> LocalTab[BroadcastChannel Local Preview]
    end

    subgraph State3 ["State 3: Production without Supabase / DB Outage"]
        EnvCheck -- "import.meta.env.PROD && !isSupabaseConfigured" --> ErrNotice[Explicit Service Error / Safe Empty State]
        SupaDB -- "Query Failure / DB Outage" --> ErrNotice
    end
```

- **Rule:** The system **never** silently substitutes mock or demo data when a production query fails or when Supabase is unconfigured in production.

---

## 4. Authentication Architecture

### 4.1 Student Authentication (Zero-Email, Server-Side Salted Bcrypt)
- **Problem Solved:** Students lack individual emails. Plaintext credentials previously stored in `profiles.temporary_pin` are completely purged.
- **Dedicated Credential Ledger:** Credentials reside in `public.student_credentials`, completely inaccessible to client SELECT queries (`REVOKE ALL`).
- **Server-Side RPC (`public.authenticate_student`):**
  - Sanitizes username and PIN inputs.
  - Mitigates timing attacks via constant-time dummy hashing for nonexistent accounts.
  - Enforces account lockout: locks account for 15 minutes after 5 consecutive failed attempts.
  - Verifies account status (`active` vs `suspended` / `pending_approval`).
  - Evaluates PIN against salted Bcrypt hash (`crypt(pin, pin_hash)`).
  - Returns sanitized profile object with zero credential hashes.
- **Zero Universal Bypasses:** Universal backdoor PINs (`student123`, `123456`, `1234`) are completely eliminated.

### 4.2 Teacher & Admin Authentication (Email / Password)
- Authenticated directly by `supabase.auth.signInWithPassword({ email, password })`.
- Authoritative profile loaded from `profiles`.
- Suspended or pending accounts are denied session access immediately.

---

## 5. Authorization Boundary & Role-Based Access Control (RBAC)

The application enforces defense-in-depth across the entire stack:

```mermaid
flowchart LR
    ClientAction[Client Action] --> ClientGuard[Client AuthContext Status Check]
    ClientGuard --> SupabaseGateway[PostgREST API Gateway]
    SupabaseGateway --> PG_RLS[PostgreSQL RLS Engine]
    PG_RLS --> RolesCheck{Security Definer Check: is_admin() / is_teacher()}
    RolesCheck -- Valid --> DataResp[(Protected Database Row / RPC Exec)]
    RolesCheck -- Invalid --> Denied[403 Forbidden / Access Denied]
```

### 5.1 Authoritative Security Definer Functions
- `public.is_admin()`: Confirms caller `id = auth.uid()`, `role = 'admin'`, AND `status = 'active'`.
- `public.is_teacher()`: Confirms caller `id = auth.uid()`, `role = 'teacher'`, AND `status = 'active'`.
- `public.prevent_self_admin_registration()`: Trigger forces `NEW.role := 'student'` if an unauthorized user attempts to insert or update their role to `admin`.

### 5.2 Server-Controlled Audit Ledger
- In `public.admin_audit_logs`, direct client `INSERT` permissions are revoked.
- Audit records are generated via `public.log_admin_audit_event()`, pulling admin UUID, email, and display name directly from the verified session context and PostgREST request headers for IP.
- Atomic administrative RPCs (`admin_update_user_status`, `admin_update_user_role`, `admin_terminate_session`) execute data mutations and audit logging within the same database transaction.

---

## 6. Classroom Multiplayer Real-Time Architecture

```mermaid
sequenceDiagram
    participant Teacher as Teacher Console
    participant DB as Supabase PostgreSQL
    participant Channel as Supabase Realtime Channel
    participant Student as Student Tablet

    Teacher->>DB: create_classroom_session() RPC
    DB-->>Teacher: Unique Code & Clean Teams (0 fake participants)
    Teacher->>Channel: Subscribe to `classroom_session_{id}`
    Student->>DB: join_classroom_session(code, name, team) RPC
    DB-->>Student: Verified Participant Record & Session ID
    Student->>Channel: Subscribe to `classroom_session_{id}`
    Student->>DB: submit_classroom_score(points, isCorrect) [Server-Validated]
    DB-->>DB: Anti-Cheat Range Check (0-100 pts) & Atomic Score Update
    DB-->>Channel: Broadcast Updated Live Leaderboard
    Channel-->>Teacher: Real-Time Score Update
    Channel-->>Student: Real-Time Score Update
```

- **Clean Session Rosters:** Sessions start with 0 synthetic participants; real students appear as they join.
- **Session-Specific Channels:** Isolated channels (`classroom_session_${sessionId}`) prevent cross-classroom eavesdropping.
- **Anti-Cheat Validation:** Score submissions are verified by `public.submit_classroom_score`, preventing client-side point manipulation.

---

## 7. Quality Gates & Forward-Only Migrations

All Phase 1.1 enhancements are packaged in forward-only migrations:
- `20261125000000_secure_student_credentials.sql`
- `20261125010000_hardened_admin_audit_and_rbac.sql`
- `20261125020000_classroom_authoritative_persistence.sql`

Verified via `npx tsc --noEmit` (**0 errors**) and `npm run build` (**clean build**).
