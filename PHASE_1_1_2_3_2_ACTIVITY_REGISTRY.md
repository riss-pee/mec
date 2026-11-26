# ZIRNA STEM STUDIO — Phase 1.1.2.3.2 Activity Registry

**Audit Scope:** Canonical curriculum activities in `public.classroom_problems`  
**Table:** `public.classroom_problems`  
**Migration:** `20261125090000_phase_1_1_2_3_2_explicit_activity_mode_and_scoring_consistency.sql`  
**Date:** November 26, 2026  

---

## 1. Activity Classification Matrix

Every registered curriculum activity in Zirna STEM Studio is strictly classified into an explicit `eligibility_mode`:

- **`solo`**: Activity may only be issued and completed in solo practice mode. Any classroom session ID passed is rejected.
- **`classroom`**: Activity may only be issued and completed in a verified active multiplayer classroom session. Attempts require active session participation, problem assignment, and active session status.
- **`both`**: Permitted in either mode, but the issued attempt is permanently bound to the requested mode at creation time and cannot be switched.

| Activity ID | Module ID | Title | Expected Answer | Points (XP) | Max Attempts | TTL (min) | Eligibility Mode | Rationale |
|:---|:---|:---|:---:|:---:|:---:|:---:|:---:|:---|
| `fraction-team-1` | `fraction-zirna` | Collaborative Fraction Division (1/4) | `4:1` | 100 | 3 | 15 | `classroom` | Multiplayer team challenge requiring synchronized inputs across classroom teams |
| `grid-collab-1` | `fraction-grid` | Collaborative Grid Challenge (75% Target) | `75` | 100 | 3 | 15 | `classroom` | Collaborative multiplayer area-model challenge requiring shared cell coordination |
| `symmetry-team-1` | `symmetry-match` | Team Symmetry Reflection | `1,3,4,6,11` | 100 | 3 | 15 | `classroom` | Team relay mirror challenge with multi-player grid synchronization |
| `optics-pred-1` | `optics-lab` | Biconvex Lens at 2f Prediction | `30` | 100 | 3 | 15 | `classroom` | Lab arena prediction battle with competitive live telemetry |
| `abacus-relay-1` | `abacus-math` | Abacus Three-Stage Relay (348 + 275) | `623` | 100 | 3 | 15 | `classroom` | Multi-stage abacus math relay designed for synchronized classroom teams |
| `coord-def-1` | `coordinate-defense` | Quadrant II Artillery Defense (-4, +6) | `-4,6` | 100 | 3 | 15 | `classroom` | Team perimeter defense requiring cooperative quadrant positioning |
| `numline-race-1` | `number-line-cruiser` | Signed Integer Team Race (-3 + 8 - 4) | `1` | 100 | 3 | 15 | `classroom` | Live speed race challenge between teams on signed integer coordinates |
| `fraction-solo-1` | `fraction-zirna` | Solo Pizza Fraction (1/2) | `2:1` | 100 | 3 | 15 | `solo` | Individual student self-paced division exercise |
| `symmetry-solo-1` | `symmetry-match` | Solo Symmetry Mirror | `1,2` | 100 | 3 | 15 | `solo` | Individual self-paced reflection symmetry practice |
| `optics-solo-1` | `optics-lab` | Solo Optics Focal Check | `20` | 100 | 3 | 15 | `solo` | Individual ray-tracing focal length experiment |
| `abacus-solo-1` | `abacus-math` | Solo Abacus Counting | `50` | 100 | 3 | 15 | `solo` | Individual fundamental bead manipulation exercise |

---

## 2. Dynamic Session Attempt Limit Overrides

When an activity with `eligibility_mode = 'classroom'` is assigned to a classroom session (`public.classroom_session_problems`):

1. **Teacher Override (`max_attempts` NOT NULL)**: If the hosting teacher sets `max_attempts = 1` or `2` on the session problem, that value takes precedence over the global default of 3.
2. **Default Fallback (`max_attempts` IS NULL)**: If the session problem leaves `max_attempts` null, `COALESCE(session_max_attempts, global_max_attempts)` falls back to the curriculum default of 3.
3. **Dynamic Reduction**: If the host reduces `max_attempts` during an active session, any subsequent `issue_learning_attempt` calls by students who have reached the new threshold will be immediately rejected with `"Maximum attempt limit reached for this activity."`.
