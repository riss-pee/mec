# ZIRNA STEM STUDIO — Architecture Map

**System:** ZIRNA STEM Studio (MEC)  
**Target Branch:** `audit/phase-1`  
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
| **Backend & Persistence** | Supabase JS v2.119.0, PostgreSQL | Authoritative relational data, Row-Level Security (RLS), Realtime channels |
| **Client Persistence (Dev)** | Browser Web Storage (`localStorage`) | Strictly isolated offline/development mock fixtures |
| **End-to-End Testing** | Playwright Test 1.51.0 | Headless browser testing, multi-viewport and workflow verification |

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
│   │   ├── services/           # adminService (dual-mode: Supabase DB vs. dev fallback)
│   │   └── types/              # Admin entity types, audit action enums, filter definitions
│   ├── auth/                   # Authentication & identity management
│   │   ├── components/         # Login modals, PIN inputs, registration forms, role selectors
│   │   ├── services/           # authService (Supabase Auth, secure PIN verification)
│   │   └── AuthContext.tsx     # Session state, user profile, login/logout actions
│   ├── classroom/              # Multiplayer and classroom orchestration
│   │   ├── components/         # Live classroom leaderboards, join dialogs, team grids
│   │   ├── services/           # classroomService (Supabase Realtime vs. BroadcastChannel fallback)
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

## 3. Dual-Mode Architecture: Production vs. Development

To ensure high availability in connectivity-constrained rural environments while maintaining enterprise security in production, ZIRNA implements a **Dual-Mode Persistence Architecture**.

```mermaid
flowchart TD
    App[ZIRNA React Client] --> EnvCheck{isSupabaseConfigured?}
    
    subgraph Production Mode ["Production Mode (Supabase Configured)"]
        EnvCheck -- Yes --> SupaAuth[Supabase Auth & Session]
        EnvCheck -- Yes --> SupaDB[(Supabase PostgreSQL)]
        EnvCheck -- Yes --> SupaRT[Supabase Realtime WebSocket]
        SupaDB --> RLS[PostgreSQL Row-Level Security]
    end

    subgraph Development Mode ["Development / Demo Mode (Strictly Isolated)"]
        EnvCheck -- No & DEV --> DevAuth[Isolated Dev Identity Store]
        EnvCheck -- No & DEV --> DevStore[(Isolated Local Storage)]
        EnvCheck -- No & DEV --> LocalTab[BroadcastChannel Tab Sync]
    end

    EnvCheck -- No & PROD --> ErrNotice[Display Configuration Error / Offline Notice]
```

### 3.1 Detection Logic
Runtime mode is authoritatively determined via `src/lib/supabase.ts`:
- **Production Mode:** `isSupabaseConfigured === true` (both `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are defined and non-empty).
- **Development/Offline Fallback:** Active **only** when `!isSupabaseConfigured && import.meta.env.DEV`.
- **Production Guardrail:** If deployed in production (`import.meta.env.PROD`) without Supabase credentials, the application **never** seeds mock credentials or silently falls back to plaintext local stores.

---

## 4. Authentication Architecture

### 4.1 Authentication Pathways
1. **Teacher & Admin Authentication (Email / Password):**
   - Handled directly by `supabase.auth.signInWithPassword({ email, password })`.
   - On successful sign-in, the client fetches the associated record from the authoritative `profiles` table to determine user role and account status.
2. **Student Authentication (School Code + Username + PIN):**
   - Students in primary/middle schools frequently lack individual email addresses.
   - Credentials consist of `school_code`, `username`, and a 4-to-6 digit `pin`.
   - **Production (Supabase):** Client calls a Postgres RPC function or authenticates against a secure hashed credential table (`student_credentials`). Plaintext PINs are **never** transmitted in profile responses or saved in browser storage.
   - **Dev Fallback:** Uses local mocked credentials strictly inside `import.meta.env.DEV`.
3. **Session Restoration & Tokens:**
   - Supabase Auth persists JWT session tokens in browser storage under Supabase's managed key (secured with HttpOnly cookies or encrypted token structures where configured).
   - Application memory caches user identity in `AuthContext`.
   - Inactive or expired sessions automatically trigger token refreshes or route the user to login.

### 4.2 Account Status Lifecycle
Every user account maintains a status flag:
- `active`: Full access granted according to assigned role.
- `pending`: Newly registered account (e.g., student or teacher application awaiting approval). Restricted to a "Pending Approval" view.
- `suspended`: Account disabled by school administrator. Access is immediately revoked upon status check.

---

## 5. Authorization Boundary & Role-Based Access Control (RBAC)

The application implements a defense-in-depth authorization model:

```mermaid
flowchart LR
    ClientReq[Client Request / Action] --> ClientGuard[Client Route Guards & AuthContext]
    ClientGuard --> SupabaseGateway[Supabase API Gateway]
    SupabaseGateway --> PG_RLS[PostgreSQL Row-Level Security Engine]
    PG_RLS --> RolesCheck{Role & Ownership Policy}
    RolesCheck -- Valid --> DataResp[(Protected Database Row)]
    RolesCheck -- Invalid --> Denied[403 Forbidden / Empty Result]
```

### 5.1 Client Boundary
- `src/App.tsx` and `AuthContext.tsx` inspect `user.role` (`student`, `teacher`, `admin`, `parent`) to present the appropriate UI workspace.
- **Client guards are strictly for UX steering and presentation**, not security guarantees.

### 5.2 Server & Database Boundary (Authoritative)
All data mutations and queries must pass PostgreSQL Row-Level Security (RLS) policies:
- **`profiles`:** Users can read and update their own profile. Administrators can inspect and update all profiles via `is_admin()` security-definer helper.
- **`classrooms`:** Teachers can create, read, and update only classrooms where `teacher_id = auth.uid()`. Students can read classrooms where they are enrolled.
- **`classroom_sessions` & `participants`:** Session host can update session states; participants can update only their own participant records.
- **`admin_audit_logs`:** Append-only table. Inserts are restricted to authenticated actions; selects are permitted only to users verified by `is_admin()`.

---

## 6. Persistence Layers

| Entity | Production Store | Dev/Offline Store | Privacy / Security Controls |
|---|---|---|---|
| **User Profiles** | `public.profiles` | Dev memory / isolated dev store | PII minimized; no credentials in profile data |
| **Student Credentials** | `public.student_credentials` (bcrypt/argon2 hash) | Dev memory mock | Salted & hashed; never exposed via SELECT |
| **Classrooms & Rosters**| `public.classrooms`, `public.classroom_students` | `zirna_classrooms_dev_v1` | Scoped by teacher ID and school code |
| **Multiplayer Sessions**| `public.classroom_sessions`, `public.classroom_participants` | `zirna_sessions_dev_v1` | Ephemeral; auto-expired after 24 hours |
| **Learning Progress** | `public.student_progress` | Browser `localStorage` (guest only) | Progress records linked to student UUID |
| **Audit Logs** | `public.admin_audit_logs` | Dev memory log | Immutable, timestamped, tracks admin actions |
| **Platform Settings** | `public.platform_settings` | Dev memory settings | Admin-restricted read/write |

---

## 7. Classroom & Multiplayer Real-Time Architecture

```mermaid
sequenceDiagram
    participant Teacher as Teacher (Host)
    participant SupaRT as Supabase Realtime Channel
    participant DB as Supabase PostgreSQL
    participant Student as Student (Participant)

    Teacher->>DB: Create Session (Unique 6-char Code)
    Teacher->>SupaRT: Join & Subscribe to Channel `classroom_session_{code}`
    Student->>DB: Validate Session Code & Register Participant
    Student->>SupaRT: Join & Subscribe to Channel `classroom_session_{code}`
    SupaRT-->>Teacher: Broadcast: Participant Joined
    Teacher->>SupaRT: Broadcast: Start Module / Challenge
    SupaRT-->>Student: Event: Module Started
    Student->>DB: Submit Score / Answer Update
    Student->>SupaRT: Broadcast: Score Updated
    SupaRT-->>Teacher: Live Leaderboard Updated
```

### 7.1 Cross-Device Protocol
- **Production Transport:** Supabase Realtime WebSockets (`supabase.channel('classroom_session_' + code)`). Provides true cross-device synchronization between desktop teacher consoles and mobile/tablet student devices across different networks.
- **Local Fallback:** In development mode without Supabase, `BroadcastChannel('zirna_classroom_' + code)` is used strictly for multi-tab testing within the same browser instance. The UI clearly labels this as "Local Tab Preview".
- **Zero Mock Data Injection:** Production session creation **never** generates artificial mock participants or synthetic leaderboards; only authenticated, connected students appear.

---

## 8. STEM Modules & Learning Registry

The seven interactive learning modules are registered centrally and accessible via structured pathways:

1. **Fraction Zirna:** Interactive visual model representing fractions through customizable pies and bars.
2. **Fraction Grid:** Two-dimensional visual grid for exploring common denominators and fractional addition/subtraction.
3. **Symmetry Match:** Reflectional and rotational symmetry puzzles across cartesian and polar axes.
4. **Abacus Math:** Virtual Soroban abacus enabling multi-digit bead manipulation and rapid mental math drills.
5. **Coordinate Defense:** Spatial game requiring students to plot (x, y) coordinates to intercept falling obstacles.
6. **Optics Lab:** Ray-tracing simulation with mirrors, convex/concave lenses, and refractive media demonstrating Snell's Law.
7. **Number Line Cruiser:** Continuous rational number placement, comparison, and fractional interpolation.

Modules interface with the host platform via standardized event handlers:
- `onComplete(score, timeSpent, metrics)`: Triggers persistence to `student_progress` and updates multiplayer session state.
- `onExit()`: Gracefully restores student hub or teacher classroom navigation.

---

## 9. Quality Gates & Security Baseline

1. **TypeScript Compiler Strictness:**
   - Strict null checks, no implicit any, and strict parameter checking prevent runtime type coercion failures.
2. **Input Sanitization & Injection Defense:**
   - Parameterized queries via Supabase client prevent SQL injection.
   - Content Security Policy (CSP) restricts unauthorized remote script execution.
3. **Audit Trail:**
   - All role modifications, student credential resets, and platform configuration changes write immutable entries to `admin_audit_logs`.
