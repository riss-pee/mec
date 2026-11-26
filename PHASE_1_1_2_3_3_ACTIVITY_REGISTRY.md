# ZIRNA STEM STUDIO — PHASE 1.1.2.3.3 ACTIVITY REGISTRY
## Comprehensive Curriculum Problem Classification & Audit

**Date:** 2026-11-26  
**Table:** `public.classroom_problems`  
**Registry Constraint:** `CHECK (eligibility_mode IN ('solo', 'classroom', 'both')) NOT NULL` (no default)

---

## 1. Registry Policy & Fail-Closed Guarantees

In Phase 1.1.2.3.3, `public.classroom_problems` enforces strict fail-closed classification:
1. `eligibility_mode` cannot be NULL.
2. The default value was dropped, requiring any newly inserted problem to explicitly specify its mode.
3. Attempt issuance via `issue_learning_attempt` strictly validates the requested mode against `eligibility_mode`:
   - `mode = 'solo'` rejects activities classified as `'classroom'`.
   - `mode = 'classroom'` rejects activities classified as `'solo'`.
   - Activities classified as `'both'` can be taken in either mode, but once an attempt is issued, it is permanently locked to the requested mode.
4. Completion validation in `record_learning_activity()` and `submit_classroom_score()` re-checks live eligibility to prevent cross-mode exploitation if eligibility is updated after attempt issuance.

---

## 2. Complete Curriculum Problem Inventory

| Problem ID | Module ID | Title | Expected Answer | Points | Max Attempts | TTL (min) | Eligibility Mode | Rationale |
|---|---|---|---|---|---|---|---|---|
| `fraction-team-1` | `fraction-zirna` | Collaborative Fraction Division (1/4) | `4:1` | 100 | 3 | 30 | `classroom` | Team division relay challenge |
| `fraction-solo-1` | `fraction-zirna` | Solo Pizza Fraction (1/2) | `2:1` | 100 | 3 | 30 | `solo` | Individual introductory fraction challenge |
| `grid-collab-1` | `fraction-grid` | Collaborative Grid Shading (3/4) | `12/16` | 100 | 3 | 30 | `classroom` | Multi-student grid partition challenge |
| `grid-solo-1` | `fraction-grid` | Solo Grid Shading (1/4) | `4/16` | 100 | 3 | 30 | `solo` | Individual area model shading |
| `symmetry-team-1` | `symmetry-match` | Team Mirror Symmetry | `(4,2)` | 100 | 3 | 30 | `classroom` | Cooperative coordinate symmetry reflection |
| `symmetry-solo-1` | `symmetry-match` | Solo Mirror Symmetry | `(2,3)` | 100 | 3 | 30 | `solo` | Individual axis reflection |
| `abacus-relay-1` | `abacus-math` | Abacus Team Bead Relay | `42` | 100 | 3 | 30 | `classroom` | Synchronized bead column arithmetic |
| `abacus-solo-1` | `abacus-math` | Solo Abacus Counting | `15` | 100 | 3 | 30 | `solo` | Individual soroban value representation |
| `coord-def-1` | `coordinate-defense` | Coordinate Interceptor Alpha | `(3,5)` | 100 | 3 | 30 | `classroom` | Team quadrant radar defense |
| `coord-solo-1` | `coordinate-defense` | Solo Coordinate Target | `(1,2)` | 100 | 3 | 30 | `solo` | Single-target coordinate plotting |
| `optics-pred-1` | `optics-lab` | Multi-Angle Laser Reflection | `30` | 100 | 3 | 30 | `classroom` | Collaborative angle ray-tracing |
| `optics-solo-1` | `optics-lab` | Solo Refraction Index | `20` | 100 | 3 | 30 | `solo` | Single prism reflection angle |
| `numline-race-1` | `number-line-cruiser` | Number Line Team Relay | `3/4` | 100 | 3 | 30 | `classroom` | Synchronized interval positioning |
| `numline-solo-1` | `number-line-cruiser` | Solo Number Line Mark | `1/2` | 100 | 3 | 30 | `solo` | Individual rational number placement |

---

## 3. Migration Verification Query

The following SQL assertion was executed during migration `20261126100000` to guarantee zero unclassified records:

```sql
DO $$
DECLARE
  v_unclassified_count INT;
BEGIN
  SELECT COUNT(*) INTO v_unclassified_count
  FROM public.classroom_problems
  WHERE eligibility_mode IS NULL OR eligibility_mode NOT IN ('solo', 'classroom', 'both');

  IF v_unclassified_count > 0 THEN
    RAISE EXCEPTION 'Migration verification failed: % classroom_problems records are unclassified or invalid.', v_unclassified_count;
  END IF;
END $$;
```
Verified count of unclassified records: `0`.
