# PHASE 1.1.2.3.7: LOCK ORDER MATRIX & DEADLOCK ANALYSIS
## Systematic Row-Level & Table-Level Lock Ordering Across All Database Paths

---

### 1. Canonical Global Lock Order Hierarchy

To guarantee deadlock-free serializability across all concurrent transactions, the database enforces a strictly monotonic, ascending lock acquisition order across all eight database tiers:

| Tier | Database Entity | Lock Mode | Purpose & Protection |
| :---: | :--- | :--- | :--- |
| **Level 1** | `public.classroom_sessions` | `FOR UPDATE` / `FOR SHARE` | Serializes session status transitions and lifecycle updates |
| **Level 2** | `public.session_participants` | `FOR UPDATE` | Serializes participant membership and individual metrics |
| **Level 3** | `public.teams` | `FOR UPDATE` | Serializes team score, completed challenges, and accuracy |
| **Level 4** | `public.classroom_session_problems` | `FOR UPDATE` / `FOR SHARE` | Serializes activity assignment, points, and attempt limits |
| **Level 5** | `public.classroom_problems` | `FOR SHARE` | Protects registered activity eligibility and module definition |
| **Level 6** | `public.student_activity_attempts` | `FOR UPDATE` | Serializes attempt lifecycle status (issued -> completed/failed) |
| **Level 7** | `public.profiles` | `FOR UPDATE` / `SHARE ROW EXCLUSIVE` | Serializes student profile points and status mutations |
| **Level 8** | `public.xp_award_ledger`<br>`public.classroom_score_submissions`<br>`public.learning_activity` | Table-level exclusive or row insert via savepoint | Authoritative audit ledgers and subtransaction savepoint boundary |

---

### 2. Lock Order Matrix Across All Mutation Paths

| Function / RPC | Level 1 | Level 2 | Level 3 | Level 4 | Level 5 | Level 6 | Level 7 | Level 8 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `submit_classroom_score()` | [1] `FOR UPDATE` | [2] `FOR UPDATE` | [3] `FOR UPDATE` | [4] `FOR UPDATE` | [5] `FOR SHARE` | [6] `FOR UPDATE` | [7] `FOR UPDATE` | [8] `INSERT` via savepoint |
| `update_classroom_session_lifecycle()` | [1] `FOR UPDATE` | - | - | - | - | - | - | - |
| `teacher_assign_participant_team()` | [1] `FOR SHARE` | [2] `FOR UPDATE` | [3] `FOR UPDATE` | - | - | - | - | - |
| Session participant removal | [1] `FOR UPDATE` | [2] `DELETE` | - | - | - | - | - | - |
| Activity assignment / unassignment | [1] `FOR UPDATE` | - | - | [4] `INSERT/DELETE` | [5] `FOR SHARE` | - | - | - |
| `issue_learning_attempt()` (solo) | - | - | - | - | [5] `FOR SHARE` | [6] `UPDATE/INSERT` | [7] `FOR UPDATE` | - |
| `issue_learning_attempt()` (classroom) | [1] `FOR SHARE` | - | - | [4] `FOR SHARE` | [5] `FOR SHARE` | [6] `UPDATE/INSERT` | [7] `FOR UPDATE` | - |
| `record_learning_activity()` (solo) | - | - | - | - | [5] `FOR SHARE` | [6] `FOR UPDATE` | [7] `FOR UPDATE` | [8] `INSERT` via savepoint |
| Migration XP Reconciliation Routine | - | - | - | - | - | - | [7] `TABLE LOCK` | [8] `TABLE LOCK` |

---

### 3. Inversion Cycle Remediated in Phase 1.1.2.3.7

#### Prior Vulnerability (Phase 1.1.2.3.6):
In Phase 1.1.2.3.6, `record_learning_activity()` acquired locks in the following sequence:
1. `profiles FOR UPDATE` (Level 7)
2. `student_activity_attempts FOR UPDATE` (Level 6)

In contrast, `submit_classroom_score()` acquired locks in the reverse order:
1. `student_activity_attempts FOR UPDATE` (Level 6)
2. `profiles FOR UPDATE` (Level 7)

**Identified Potential Cycle:**
- Concurrent invocation of `record_learning_activity` and `submit_classroom_score` for the same student (e.g. rapid multi-tab activity completion) would lead to a classic AB-BA deadlock:
  - Tx 1 held lock on `profiles`, waiting for `student_activity_attempts`.
  - Tx 2 held lock on `student_activity_attempts`, waiting for `profiles`.

#### Remediation in Migration `20261126140000`:
In `record_learning_activity()`, the lock acquisition sequence was restructured:
1. Lock Level 6: `student_activity_attempts FOR UPDATE`
2. Lock Level 7: `profiles FOR UPDATE`

Both scoring paths now acquire Level 6 before Level 7.

---

### 4. Mathematical Proof of Deadlock Freedom

A system of transactions is guaranteed deadlock-free if all transactions acquire locks in accordance with a strict partial order $<_L$ on the set of resources $R$:
$$\forall r_i, r_j \in R, \quad \text{if } r_i <_L r_j \text{ and } T_k \text{ requests } r_i \text{ and } r_j, \quad T_k \text{ requests } r_i \text{ before } r_j$$

Since all 9 mutation paths in Zirna STEM Studio acquire locks strictly in increasing order of their Level:
$$\text{Level 1} <_L \text{Level 2} <_L \text{Level 3} <_L \text{Level 4} <_L \text{Level 5} <_L \text{Level 6} <_L \text{Level 7} <_L \text{Level 8}$$

The wait-for graph $G = (V, E)$ cannot contain any directed cycles:
$$\forall (T_i, T_j) \in E \implies \text{Level}(\text{held by } T_j) < \text{Level}(\text{requested by } T_i)$$
Thus, $G$ is a Directed Acyclic Graph (DAG), proving that no deadlock cycle can ever be formed.
