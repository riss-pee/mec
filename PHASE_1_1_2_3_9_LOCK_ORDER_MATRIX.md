# PHASE 1.1.2.3.9: LOCK ORDER MATRIX & DEADLOCK ANALYSIS
## Authoritative Lock Acquisition Order, Advisory Locks & Mathematical Deadlock Proof

---

### 1. Canonical Global Lock Order Hierarchy

To guarantee deadlock-free serializability across all database operations, Zirna STEM Studio enforces a strictly monotonic, ascending lock hierarchy across eight distinct resource tiers:

| Tier | Database Resource | Mode | Purpose & Protection |
| :---: | :--- | :--- | :--- |
| **Level 1** | `public.classroom_sessions` | `FOR UPDATE` / `FOR SHARE` | Serializes session lifecycle status (`lobby`, `active`, `completed`). |
| **Level 2** | `public.session_participants` | `FOR UPDATE` / `FOR SHARE` | Serializes participant membership and individual accuracy/scores. |
| **Level 3** | `public.teams` | `FOR UPDATE` | Serializes team score, completed challenge counts, and team stats. |
| **Level 4** | `public.classroom_session_problems` | `FOR UPDATE` / `FOR SHARE` | Serializes activity assignment, points, and max attempt limits. |
| **Level 5** | `pg_advisory_xact_lock` /<br>`public.student_activity_attempts` | Advisory Lock /<br>`FOR UPDATE` | Serializes attempt creation & transitions (`issued` -> `completed`/`failed`). |
| **Level 6** | `public.classroom_problems` | `FOR SHARE` | Protects registered activity definition, module ID, and eligibility mode. |
| **Level 7** | `public.profiles` | `FOR UPDATE` / `TABLE LOCK` | Serializes student points updates and profile status mutations. |
| **Level 8** | Subtransaction Mutation Targets:<br>`public.xp_award_ledger`<br>`public.classroom_score_submissions`<br>`public.learning_activity` | Row Insert via Savepoint Boundary | Guarantees atomic insertion into audit ledgers with subtransaction rollback boundary. |

---

### 2. Lock Order Matrix Across All Mutation Paths

| Function / Database Path | Level 1 | Level 2 | Level 3 | Level 4 | Level 5 | Level 6 | Level 7 | Level 8 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `submit_classroom_score()` | [1] `FOR UPDATE` | [2] `FOR UPDATE` | [3] `FOR UPDATE` | [4] `FOR UPDATE` | [5] `FOR UPDATE` | [6] `FOR SHARE` | [7] `FOR UPDATE` | [8] `INSERT` via savepoint |
| `update_classroom_session_lifecycle()` | [1] `FOR UPDATE` | - | - | - | - | - | - | - |
| `teacher_assign_participant_team()` | [1] `FOR SHARE` | [2] `FOR UPDATE` | [3] `FOR UPDATE` | - | - | - | - | - |
| Session participant removal | [1] `FOR UPDATE` | [2] `DELETE` | - | - | - | - | - | - |
| Activity assignment / unassignment | [1] `FOR UPDATE` | - | - | [4] `INSERT/DELETE` | - | [6] `FOR SHARE` | - | - |
| `issue_learning_attempt()` (solo) | - | - | - | - | [5] `ADVISORY` + `INSERT` | [6] `FOR SHARE` | Snapshot read (no lock) | - |
| `issue_learning_attempt()` (classroom) | [1] `FOR SHARE` | [2] `FOR SHARE` | - | [4] `FOR SHARE` | [5] `ADVISORY` + `INSERT` | [6] `FOR SHARE` | Snapshot read (no lock) | - |
| `record_learning_activity()` (solo) | - | - | - | - | [5] `FOR UPDATE` | [6] `FOR SHARE` | [7] `FOR UPDATE` | [8] `INSERT` via savepoint |
| Migration XP Reconciliation Routine | - | - | - | - | - | - | [7] `TABLE LOCK` | [8] `TABLE LOCK` |

---

### 3. Advisory Lock Key Derivation in `issue_learning_attempt()`

In Phase 1.1.2.3.9, attempt issuance serialization is achieved using PostgreSQL native transaction-level advisory locks (`pg_advisory_xact_lock`):

```sql
v_lock_key := ('x' || substr(md5(v_user_id::text || ':' || v_clean_activity || ':' || COALESCE(p_session_id::text, 'solo') || ':' || v_clean_mode), 1, 16))::bit(64)::bigint;
PERFORM pg_advisory_xact_lock(v_lock_key);
```

#### Mathematical Properties:
1. **Deterministic Function:** The key is a pure function of $(u, a, s, m) \in \text{UUID} \times \text{Text} \times (\text{UUID} \cup \{\text{'solo'}\}) \times \{\text{'solo'}, \text{'classroom'}\}$.
2. **Infinitesimal Collision Probability:** MD5 truncated to 64 bits provides an integer space of $2^{64} \approx 1.84 \times 10^{19}$. By the birthday paradox, the probability of a hash collision among $N = 10,000$ concurrent student requests is:
   $$P(\text{collision}) \approx 1 - e^{-\frac{N^2}{2 \times 2^{64}}} \approx 1 - e^{-\frac{10^8}{3.68 \times 10^{19}}} \approx 2.7 \times 10^{-12}$$
   This is virtually zero, ensuring that unrelated attempts never block one another.
3. **Transaction Boundary:** `pg_advisory_xact_lock` is managed by PostgreSQL's transaction manager; it automatically releases at `COMMIT` or `ROLLBACK`, eliminating leaked locks or manual cleanup.

---

### 4. Mathematical Proof of Deadlock Freedom

Let $\mathcal{R} = \{r_1, r_2, \dots, r_8\}$ denote the ordered hierarchy of resource tiers:
$$r_1 <_L r_2 <_L r_3 <_L r_4 <_L r_5 <_L r_6 <_L r_7 <_L r_8$$
where:
- $r_1$ = `classroom_sessions`
- $r_2$ = `session_participants`
- $r_3$ = `teams`
- $r_4$ = `classroom_session_problems`
- $r_5$ = `student_activity_attempts` / advisory issuance lock
- $r_6$ = `classroom_problems`
- $r_7$ = `profiles`
- $r_8$ = Subtransaction mutation targets (`xp_award_ledger`, etc.)

**Theorem:** If every transaction acquires locks in strictly monotonic increasing order of $<_L$, no cycle can exist in the Resource Allocation Graph (Wait-For Graph), and the system is deadlock-free.

**Proof:**
Suppose a deadlock cycle exists: $T_1 \to T_2 \to \dots \to T_k \to T_1$, where $T_i \to T_{i+1}$ denotes $T_i$ waiting for a resource held by $T_{i+1}$.

Let $\max(T_i)$ denote the highest tier resource acquired by $T_i$.
For $T_i$ to wait for $T_{i+1}$, $T_i$ must be requesting a resource $r \in \mathcal{R}$ held by $T_{i+1}$. By monotonic lock ordering, $r >_L \max(T_i \setminus \{r\})$, and since $T_{i+1}$ already holds $r$, $\max(T_{i+1}) \ge_L r$.

Chaining these inequalities around the cycle implies:
$$\max(T_1) <_L \max(T_2) <_L \dots <_L \max(T_k) <_L \max(T_1)$$

This yields $\max(T_1) <_L \max(T_1)$, a strict contradiction.
Therefore, no cycle can exist in the wait-for graph. The lock acquisition order is provably deadlock-free.
