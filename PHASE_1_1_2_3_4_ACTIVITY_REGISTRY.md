# ZIRNA STEM STUDIO — PHASE 1.1.2.3.4 ACTIVITY REGISTRY
## Authoritative Activity Registry Reconciled Against Modules & Migrations

**Repository:** `https://github.com/riss-pee/mec`  
**Working Branch:** `audit/phase-1`  
**Date:** 2026-11-26  

---

### 1. Registry Reconciliation Notice

Previous interim documentation contained discrepancy errors regarding expected answer formats. This authoritative registry reconciles the exact definitions across:
1. `supabase/migrations/20261125040000_phase_1_1_2_security_hardening.sql`
2. `supabase/migrations/20261125090000_phase_1_1_2_3_2_explicit_activity_mode_and_scoring_consistency.sql`
3. `src/features/dashboard/services/progressService.ts` (`DEV_ACTIVITY_ANSWERS`)
4. Challenge component implementations in `src/features/multiplayer/modules/*.tsx`

---

### 2. Multiplayer / Classroom Challenge Activities (7 Modules)

| # | Activity ID | Module ID | Module Title | Problem Description | Expected Answer | Points | Mode | Max Attempts |
|---|---|---|---|---|---|---|---|---|
| 1 | `fraction-team-1` | `fraction-zirna` | Fraction Zirna | Collaborative Fraction Division (1/4) | `4:1` | 100 | `classroom` | 3 |
| 2 | `grid-collab-1` | `fraction-grid` | Fraction Grid Challenge | Collaborative Grid Challenge (75% Target) | `75` | 100 | `classroom` | 3 |
| 3 | `symmetry-team-1` | `symmetry-match` | Symmetry Match | Team Symmetry Reflection (Selected Grid Cells) | `1,3,4,6,11` | 100 | `classroom` | 3 |
| 4 | `optics-pred-1` | `optics-lab` | Optics Lab | Biconvex Lens at 2f Prediction | `30` | 100 | `classroom` | 3 |
| 5 | `abacus-relay-1` | `abacus-math` | Abacus Math | Abacus Three-Stage Relay (348 + 275) | `623` | 100 | `classroom` | 3 |
| 6 | `coord-def-1` | `coordinate-defense` | Coordinate Defense | Quadrant II Artillery Defense (-4, +6) | `-4,6` | 100 | `classroom` | 3 |
| 7 | `numline-race-1` | `number-line-cruiser` | Number Line Cruiser | Signed Integer Team Race (-3 + 8 - 4) | `1` | 100 | `classroom` | 3 |

---

### 3. Solo Learning Activities

| # | Activity ID | Module ID | Title | Expected Answer | Points | Mode | Max Attempts |
|---|---|---|---|---|---|---|---|
| 1 | `fraction-solo-1` | `fraction-zirna` | Solo Pizza Fraction (1/2) | `2:1` | 100 | `solo` | 3 |
| 2 | `symmetry-solo-1` | `symmetry-match` | Solo Symmetry Mirror | `1,2` | 100 | `solo` | 3 |
| 3 | `optics-solo-1` | `optics-lab` | Solo Optics Focal Check | `20` | 100 | `solo` | 3 |
| 4 | `abacus-solo-1` | `abacus-math` | Solo Abacus Counting | `50` | 100 | `solo` | 3 |

---

### 4. Mode Enforcement Matrix

| Attempt Mode | Activity Eligibility | RPC Invoked | Outcome |
|---|---|---|---|
| `classroom` | `classroom` | `submit_classroom_score` | **ACCEPTED** (with valid active session & assignment) |
| `classroom` | `both` | `submit_classroom_score` | **ACCEPTED** (with valid active session & assignment) |
| `classroom` | `solo` | `submit_classroom_score` | **REJECTED** (`This activity can only be taken in solo mode.`) |
| `classroom` | Any | `record_learning_activity` | **REJECTED** (`Classroom attempts must be submitted via submit_classroom_score.`) |
| `solo` | `solo` | `record_learning_activity` | **ACCEPTED** (requires NULL session ID) |
| `solo` | `both` | `record_learning_activity` | **ACCEPTED** (requires NULL session ID) |
| `solo` | `classroom` | `record_learning_activity` | **REJECTED** (`Activity eligibility changed to classroom-only.`) |
| `solo` | Any | `submit_classroom_score` | **REJECTED** (`Cannot submit classroom score for solo attempt.`) |
