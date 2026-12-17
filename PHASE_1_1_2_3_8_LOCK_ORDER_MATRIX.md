# PHASE 1.1.2.3.8: LOCK ORDER MATRIX & DEADLOCK ANALYSIS
## Reconciled Row-Level & Table-Level Lock Ordering Across All Database Paths

---

### 1. Canonical Global Lock Order Hierarchy

To guarantee deadlock-free serializability and resolve all discrepancies between documented hierarchy and actual SQL execution, the database enforces a strictly monotonic, ascending lock acquisition order across all eight tiers:

| Tier | Database Entity | Lock Mode | Purpose & Protection |
| :---: | :--- | :--- | :--- |
| **Level 1** | `public.classroom_sessions` | `FOR UPDATE` / `FOR SHARE` | Serializes session lifecycle status (`active` vs `closed`) |
| **Level 2** | `public.session_participants` | `FOR UPDATE` | Serializes participant membership and individual stats |
| **Level 3** | `public.teams` | `FOR UPDATE` | Serializes team score, completed challenges, and accuracy |
| **Level 4** | `public.classroom_session_problems` | `FOR UPDATE` / `FOR SHARE` | Serializes activity assignment, points, and max attempt limits |
| **Level 5** | `public.student_activity_attempts` | `FOR UPDATE` | Serializes attempt lifecycle status (`issued` -> `completed`/`failed`) |
| **Level 6** | `public.classroom_problems` | `FOR SHARE` | Protects registered activity eligibility and module definition |
| **Level 7** | `public.profiles` | `FOR UPDATE` / `SHARE ROW EXCLUSIVE` | Serializes student profile points and status mutations |
| **Level 8** | `public.xp_award_ledger`<br>`public.classroom_score_submissions`<br>`public.learning_activity` | Row insert via subtransaction savepoint | Authoritative audit ledgers and savepoint rollback boundary |

---

### 2. Lock Order Matrix Across All Mutation Paths

| Function / RPC | Level 1 | Level 2 | Level 3 | Level 4 | Level 5 | Level 6 | Level 7 | Level 8 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `submit_classroom_score()` | [1] `FOR UPDATE` | [2] `FOR UPDATE` | [3] `FOR UPDATE` | [4] `FOR UPDATE` | [5] `FOR UPDATE` | [6] `FOR SHARE` | [7] `FOR UPDATE` | [8] `INSERT` via savepoint |
| `update_classroom_session_lifecycle()` | [1] `FOR UPDATE` | - | - | - | - | - | - | - |
| `teacher_assign_participant_team()` | [1] `FOR SHARE` | [2] `FOR UPDATE` | [3] `FOR UPDATE` | - | - | - | - | - |
| Session participant removal | [1] `FOR UPDATE` | [2] `DELETE` | - | - | - | - | - | - |
| Activity assignment / unassignment | [1] `FOR UPDATE` | - | - | [4] `INSERT/DELETE` | - | [6] `FOR SHARE` | - | - |
| `issue_learning_attempt()` (solo) | - | - | - | - | [5] `UPDATE/INSERT` | [6] `FOR SHARE` | Read only (no lock) | - |
| `issue_learning_attempt()` (classroom) | [1] `FOR SHARE` | - | - | [4] `FOR SHARE` | [5] `UPDATE/INSERT` | [6] `FOR SHARE` | Read only (no lock) | - |
| `record_learning_activity()` (solo) | - | - | - | - | [5] `FOR UPDATE` | [6] `FOR SHARE` | [7] `FOR UPDATE` | [8] `INSERT` via savepoint |
| Migration XP Reconciliation Routine | - | - | - | - | - | - | [7] `TABLE LOCK` | [8] `TABLE LOCK` |

---

### 3. Reconciled Discrepancies in Phase 1.1.2.3.8

#### Prior Discrepancy 1: `issue_learning_attempt()`
- **Issue:** In Phase 1.1.2.3.7, `issue_learning_attempt()` held an unnecessary `FOR UPDATE` row lock on `profiles` at the very beginning of the function before touching `student_activity_attempts`.
- **Correction:** Removed `FOR UPDATE` on `profiles`. The student's account status is validated via a standard snapshot read (`SELECT role, status FROM public.profiles WHERE id = p_student_id`). Because attempt issuance does not mutate profile points or roles, holding an exclusive row lock was unnecessary and created potential lock cycles with scoring operations.

#### Prior Discrepancy 2: `record_learning_activity()` vs Documented Matrix
- **Issue:** The Phase 1.1.2.3.7 matrix claimed Level 5 was `classroom_problems` and Level 6 was `student_activity_attempts`. However, `record_learning_activity()` locked `student_activity_attempts` first and then looked up `classroom_problems`.
- **Correction:** Formally unified the hierarchy:
  - Level 5 is universally defined as `student_activity_attempts`.
  - Level 6 is universally defined as `classroom_problems`.
  - Both `submit_classroom_score()` and `record_learning_activity()` acquire Level 5 (`student_activity_attempts FOR UPDATE`) before Level 6 (`classroom_problems FOR SHARE`) and Level 7 (`profiles FOR UPDATE`).
  - Documentation and SQL are now 100% congruent.

---

### 4. Mathematical Proof of Deadlock Freedom

Let $R = \{r_1, r_2, \dots, r_8\}$ denote the ordered hierarchy of resource tiers:
$$r_1 <_L r_2 <_L r_3 <_L r_4 <_L r_5 <_L r_6 <_L r_7 <_L r_8$$
where:
- $r_1$ = `classroom_sessions`
- $r_2$ = `session_participants`
- $r_3$ = `teams`
- $r_4$ = `classroom_session_problems`
- $r_5$ = `student_activity_attempts`
- $r_6$ = `classroom_problems`
- $r_7$ = `profiles`
- $r_8$ = Subtransaction mutation targets

**Theorem:** If every transaction acquires locks in strictly monotonic increasing order of $<_L$, no cycle can exist in the Resource Allocation Graph (Wait-For Graph), and the system is deadlock-free.

**Proof:**
Suppose a deadlock cycle exists: $T_1 \to T_2 \to \dots \to T_k \to T_1$, where $T_i \to T_{i+1}$ denotes $T_i$ waiting for a resource held by $T_{i+1}$.
Let $\max(T_i)$ denote the highest tier resource acquired by $T_i$.
For $T_i$ to wait for $T_{i+1}$, $T_i$ must be requesting a resource $r \in R$ held by $T_{i+1}$. By monotonic lock ordering, $r >_L \max(T_i \setminus \{r\})$, and since $T_{i+1}$ already holds $r$, $\max(T_{i+1}) \ge_L r$.
Chaining these inequalities around the cycle implies:
$$\max(T_1) <_L \max(T_2) <_L \dots <_L \max(T_k) <_L \max(T_1)$$
This yields $\max(T_1) <_L \max(T_1)$, a contradiction.
Therefore, no cycle can exist in the wait-for graph. The lock acquisition order is provably deadlock-free.
