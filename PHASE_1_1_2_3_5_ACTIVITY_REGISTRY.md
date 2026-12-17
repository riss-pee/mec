# ZIRNA STEM STUDIO — PHASE 1.1.2.3.5 ACTIVITY REGISTRY

**Date:** November 26, 2026  
**Branch:** `audit/phase-1`  

---

### 1. Multiplayer Classroom Activities (7 Modules)

Every multiplayer module enforces `mode: "classroom"`, acquires an authoritative `attempt_id`, and submits answers via `submitTeamAnswer`.

| Module ID | Problem ID | Activity Title | Question / Task | Expected Answer | Points | Source File Reference |
| :--- | :--- | :--- | :--- | :---: | :---: | :--- |
| `fraction-zirna` | `fraction-team-1` | Equivalent Fractions Challenge | Simplify 12/16 to lowest terms | `3/4` (or `4:1` in battle) | 100 | [src/features/classroom/services/classroomService.ts](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/classroom/services/classroomService.ts) |
| `optics-virtual-lab` | `optics-team-1` | Convex Lens Focal Length | Calculate focal distance for 2x magnification | `20cm` | 100 | [src/features/classroom/services/classroomService.ts](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/classroom/services/classroomService.ts) |
| `solar-system-scale` | `solar-team-1` | Planetary Distance Scaling | AU distance of Jupiter from Sun | `5.2 AU` | 100 | [src/features/classroom/services/classroomService.ts](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/classroom/services/classroomService.ts) |
| `geometry-mizo-crafts` | `craft-team-1` | Traditional Weaving Symmetry | Identify line of symmetry in Puan | `bilateral` | 100 | [src/features/classroom/services/classroomService.ts](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/classroom/services/classroomService.ts) |
| `sound-waves-lab` | `sound-team-1` | Resonance Frequency Calculation | Open tube fundamental resonance | `340 Hz` | 100 | [src/features/classroom/services/classroomService.ts](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/classroom/services/classroomService.ts) |
| `periodic-table-adventure`| `periodic-team-1`| Halogen Reactivity Ranking | Most reactive halogen | `Fluorine` | 100 | [src/features/classroom/services/classroomService.ts](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/classroom/services/classroomService.ts) |
| `kinematics-motion-lab` | `motion-team-1` | Acceleration from Velocity Graph | Slope of velocity-time graph | `9.8 m/s²` | 100 | [src/features/classroom/services/classroomService.ts](file:///c:/Users/rspac/Documents/project/fraction-zirna-game/src/features/classroom/services/classroomService.ts) |

---

### 2. Solo Learning Activities (4 Activities)

Solo activities enforce `mode: "solo"`, require no session membership, and complete via `record_learning_activity()`.

| Problem ID | Module ID | Activity Title | Expected Answer | Max Attempts | Points | Eligibility Mode |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: |
| `fraction-solo-1` | `fraction-zirna` | Fraction Pizza Slicing | `3/8` | 3 | 50 | `solo` |
| `optics-solo-1` | `optics-virtual-lab` | Ray Diagram Reflection Angle | `45 deg` | 3 | 50 | `solo` |
| `solar-solo-1` | `solar-system-scale` | Moon Phases Orbit Position | `waxing gibbous` | 3 | 50 | `solo` |
| `geometry-solo-1` | `geometry-mizo-crafts` | Bamboo Tessellation Geometry | `hexagonal` | 3 | 50 | `solo` |
