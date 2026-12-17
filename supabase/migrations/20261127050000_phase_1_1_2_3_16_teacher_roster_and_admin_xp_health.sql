-- ==============================================================================
-- Migration: 20261127050000_phase_1_1_2_3_16_teacher_roster_and_admin_xp_health.sql
-- Phase: 1.1.2.3.16 — Teacher Classroom/Session Assignment Controls & Admin XP Ledger Health
--
-- Scope:
--   1. Admin XP Ledger Health Inspection & Triggered Reconciliation RPCs:
--      - admin_get_xp_ledger_health(): read-only parity audit under shared (1001, 1) lock
--      - admin_run_xp_reconciliation(): admin-gated trigger delegating to run_xp_reconciliation()
--      - Preserves REVOKE EXECUTE on run_xp_reconciliation(TEXT) from PUBLIC, anon, authenticated
--   2. Teacher Classroom & Live Session Assignment Controls:
--      - teacher_create_classroom(): allows certified teachers/admins to create classrooms cleanly
--      - teacher_get_session_problems(): lists eligible problems & assignment flags without expected_answer
--      - teacher_set_session_problem_assignment(): locks sessions (FOR UPDATE) -> classroom_problems (FOR SHARE)
--      - teacher_remove_session_participant(): locks sessions (FOR UPDATE) -> removes participant row
-- ==============================================================================

-- 1. Admin XP Ledger Parity Inspection
CREATE OR REPLACE FUNCTION public.admin_get_xp_ledger_health()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_total_students INT := 0;
  v_total_profile_points BIGINT := 0;
  v_total_ledger_points BIGINT := 0;
  v_mismatched_count INT := 0;
  v_mismatches JSONB := '[]'::jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  -- Consistent read parity under shared XP barrier (compatible with XP writers)
  PERFORM pg_advisory_xact_lock_shared(1001, 1);

  WITH ledger_totals AS (
    SELECT
      student_id,
      COALESCE(SUM(xp_awarded), 0)::BIGINT AS ledger_xp
    FROM public.xp_award_ledger
    GROUP BY student_id
  ),
  student_parity AS (
    SELECT
      p.id AS student_id,
      COALESCE(p.display_name, p.username, 'Student') AS display_name,
      COALESCE(p.points, 0)::BIGINT AS profile_points,
      COALESCE(l.ledger_xp, 0)::BIGINT AS ledger_points,
      (COALESCE(p.points, 0)::BIGINT - COALESCE(l.ledger_xp, 0)::BIGINT) AS discrepancy
    FROM public.profiles p
    LEFT JOIN ledger_totals l ON l.student_id = p.id
    WHERE p.role = 'student'
  )
  SELECT
    COUNT(*)::INT,
    COALESCE(SUM(profile_points), 0)::BIGINT,
    COALESCE(SUM(ledger_points), 0)::BIGINT,
    COUNT(*) FILTER (WHERE discrepancy <> 0)::INT
  INTO
    v_total_students,
    v_total_profile_points,
    v_total_ledger_points,
    v_mismatched_count
  FROM student_parity;

  WITH ledger_totals AS (
    SELECT
      student_id,
      COALESCE(SUM(xp_awarded), 0)::BIGINT AS ledger_xp
    FROM public.xp_award_ledger
    GROUP BY student_id
  ),
  student_parity AS (
    SELECT
      p.id AS student_id,
      COALESCE(p.display_name, p.username, 'Student') AS display_name,
      COALESCE(p.points, 0)::BIGINT AS profile_points,
      COALESCE(l.ledger_xp, 0)::BIGINT AS ledger_points,
      (COALESCE(p.points, 0)::BIGINT - COALESCE(l.ledger_xp, 0)::BIGINT) AS discrepancy
    FROM public.profiles p
    LEFT JOIN ledger_totals l ON l.student_id = p.id
    WHERE p.role = 'student'
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'studentId', sp.student_id,
        'displayName', sp.display_name,
        'profilePoints', sp.profile_points,
        'ledgerPoints', sp.ledger_points,
        'discrepancy', sp.discrepancy
      )
      ORDER BY ABS(sp.discrepancy) DESC, sp.student_id
    ),
    '[]'::jsonb
  )
  INTO v_mismatches
  FROM (
    SELECT * FROM student_parity WHERE discrepancy <> 0 LIMIT 20
  ) sp;

  RETURN jsonb_build_object(
    'success', true,
    'checkedAt', clock_timestamp(),
    'totalStudents', v_total_students,
    'totalProfilePoints', v_total_profile_points,
    'totalLedgerPoints', v_total_ledger_points,
    'mismatchedCount', v_mismatched_count,
    'inSync', (v_mismatched_count = 0),
    'mismatches', v_mismatches
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_xp_ledger_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_xp_ledger_health() TO authenticated;

-- 2. Admin-triggered XP Reconciliation wrapper (preserves service_role-only lock on run_xp_reconciliation)
CREATE OR REPLACE FUNCTION public.admin_run_xp_reconciliation()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reconcile JSONB;
  v_health JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Administrative privileges required.';
  END IF;

  -- Acquire exclusive reconciliation lock via run_xp_reconciliation without lock upgrade
  v_reconcile := public.run_xp_reconciliation('admin_console');
  v_health := public.admin_get_xp_ledger_health();

  PERFORM public.log_admin_audit_event(
    'ADMIN_XP_RECONCILIATION',
    'xp_award_ledger',
    format(
      'Administrator ran XP parity reconciliation. Result: %s',
      v_reconcile::text
    ),
    'success'
  );

  RETURN jsonb_build_object(
    'success', true,
    'reconciliation', v_reconcile,
    'health', v_health
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_run_xp_reconciliation() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_run_xp_reconciliation() TO authenticated;

-- Re-assert strict service_role execution on run_xp_reconciliation(TEXT)
REVOKE ALL ON FUNCTION public.run_xp_reconciliation(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_xp_reconciliation(TEXT) TO service_role;

-- 3. Teacher Classroom Creation
CREATE OR REPLACE FUNCTION public.teacher_create_classroom(
  p_name TEXT,
  p_grade TEXT,
  p_school_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_clean_name TEXT := trim(COALESCE(p_name, ''));
  v_clean_grade TEXT := trim(COALESCE(p_grade, ''));
  v_clean_school TEXT := NULLIF(trim(COALESCE(p_school_name, '')), '');
  v_profile RECORD;
  v_new RECORD;
BEGIN
  IF v_user_id IS NULL OR NOT (public.is_teacher() OR public.is_admin()) THEN
    RAISE EXCEPTION 'Unauthorized: Only certified educators or administrators can create classrooms.';
  END IF;

  IF length(v_clean_name) < 2 OR length(v_clean_name) > 100 THEN
    RAISE EXCEPTION 'Classroom name must be between 2 and 100 characters.';
  END IF;

  IF v_clean_grade = '' OR length(v_clean_grade) > 40 THEN
    RAISE EXCEPTION 'Valid classroom grade is required.';
  END IF;

  SELECT school_name, status INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id;

  IF NOT FOUND OR v_profile.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Educator account is not active.';
  END IF;

  INSERT INTO public.classrooms (teacher_id, name, grade, school_name)
  VALUES (
    v_user_id,
    v_clean_name,
    v_clean_grade,
    COALESCE(v_clean_school, v_profile.school_name, 'Mizoram Education Centre')
  )
  RETURNING id, name, grade, school_name, created_at INTO v_new;

  RETURN jsonb_build_object(
    'success', true,
    'classroom', jsonb_build_object(
      'id', v_new.id,
      'name', v_new.name,
      'grade', v_new.grade,
      'schoolName', v_new.school_name,
      'createdAt', v_new.created_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.teacher_create_classroom(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teacher_create_classroom(TEXT, TEXT, TEXT) TO authenticated;

-- 4. Teacher Session Problems Query (excludes expected_answer)
CREATE OR REPLACE FUNCTION public.teacher_get_session_problems(
  p_session_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_items JSONB := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_session_id IS NULL THEN
    RAISE EXCEPTION 'Invalid request parameters.';
  END IF;

  IF NOT (public.is_admin() OR (public.is_teacher() AND public.is_session_host(p_session_id))) THEN
    RAISE EXCEPTION 'Unauthorized: Only the active session host or administrator can view session assignments.';
  END IF;

  SELECT id, module_id INTO v_session
  FROM public.classroom_sessions
  WHERE id = p_session_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Classroom session not found.';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'problemId', cp.id,
        'moduleId', cp.module_id,
        'title', cp.title,
        'points', COALESCE(csp.points, cp.points),
        'maxAttempts', COALESCE(csp.max_attempts, cp.max_attempts),
        'attemptTtlMinutes', cp.attempt_ttl_minutes,
        'eligibilityMode', cp.eligibility_mode,
        'isAssigned', (csp.id IS NOT NULL),
        'matchesSessionModule', (cp.module_id = v_session.module_id)
      )
      ORDER BY (cp.module_id = v_session.module_id) DESC, cp.module_id, cp.id
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM public.classroom_problems cp
  LEFT JOIN public.classroom_session_problems csp
    ON csp.session_id = p_session_id
   AND csp.problem_id = cp.id
  WHERE cp.eligibility_mode IN ('classroom', 'both');

  RETURN jsonb_build_object(
    'success', true,
    'sessionId', p_session_id,
    'problems', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.teacher_get_session_problems(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teacher_get_session_problems(UUID) TO authenticated;

-- 5. Teacher Session Problem Assignment Mutation (Canonical Lock Hierarchy)
CREATE OR REPLACE FUNCTION public.teacher_set_session_problem_assignment(
  p_session_id UUID,
  p_problem_id TEXT,
  p_assigned BOOLEAN,
  p_max_attempts INT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean_problem TEXT := trim(COALESCE(p_problem_id, ''));
  v_session RECORD;
  v_prob RECORD;
  v_effective_attempts INT;
BEGIN
  IF auth.uid() IS NULL OR p_session_id IS NULL OR v_clean_problem = '' OR p_assigned IS NULL THEN
    RAISE EXCEPTION 'Invalid assignment parameters.';
  END IF;

  IF NOT (public.is_admin() OR (public.is_teacher() AND public.is_session_host(p_session_id))) THEN
    RAISE EXCEPTION 'Unauthorized: Only the active session host or administrator can modify problem assignments.';
  END IF;

  -- Lock order Level 1: classroom_sessions
  SELECT id, status, module_id INTO v_session
  FROM public.classroom_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Classroom session not found.';
  END IF;

  IF v_session.status NOT IN ('lobby', 'active') THEN
    RAISE EXCEPTION 'Cannot change assignments on a completed session.';
  END IF;

  -- Lock order Level 5: classroom_problems (validate before classroom_session_problems mutation)
  SELECT id, module_id, expected_answer, points, max_attempts, eligibility_mode INTO v_prob
  FROM public.classroom_problems
  WHERE id = v_clean_problem
  FOR SHARE;

  IF NOT FOUND OR v_prob.eligibility_mode NOT IN ('classroom', 'both') THEN
    RAISE EXCEPTION 'Problem is not eligible for classroom sessions.';
  END IF;

  v_effective_attempts := LEAST(5, GREATEST(1, COALESCE(p_max_attempts, LEAST(5, GREATEST(1, v_prob.max_attempts)))));

  IF p_assigned THEN
    INSERT INTO public.classroom_session_problems (
      session_id, problem_id, module_id, expected_answer, points, max_attempts
    ) VALUES (
      p_session_id, v_prob.id, v_prob.module_id, v_prob.expected_answer, v_prob.points, v_effective_attempts
    )
    ON CONFLICT (session_id, problem_id) DO UPDATE
      SET max_attempts = EXCLUDED.max_attempts,
          points = EXCLUDED.points,
          module_id = EXCLUDED.module_id;
  ELSE
    DELETE FROM public.classroom_session_problems
    WHERE session_id = p_session_id
      AND problem_id = v_clean_problem;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'sessionId', p_session_id,
    'problemId', v_clean_problem,
    'isAssigned', p_assigned,
    'maxAttempts', v_effective_attempts
  );
END;
$$;

REVOKE ALL ON FUNCTION public.teacher_set_session_problem_assignment(UUID, TEXT, BOOLEAN, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teacher_set_session_problem_assignment(UUID, TEXT, BOOLEAN, INT) TO authenticated;

-- 6. Teacher Live Roster Participant Removal
CREATE OR REPLACE FUNCTION public.teacher_remove_session_participant(
  p_session_id UUID,
  p_participant_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session RECORD;
BEGIN
  IF auth.uid() IS NULL OR p_session_id IS NULL OR p_participant_id IS NULL THEN
    RAISE EXCEPTION 'Invalid removal parameters.';
  END IF;

  IF NOT (public.is_admin() OR (public.is_teacher() AND public.is_session_host(p_session_id))) THEN
    RAISE EXCEPTION 'Unauthorized: Only the active session host or administrator can remove participants.';
  END IF;

  SELECT id, status INTO v_session
  FROM public.classroom_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Classroom session not found.';
  END IF;

  DELETE FROM public.session_participants
  WHERE id = p_participant_id
    AND session_id = p_session_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participant not found in this session.';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.teacher_remove_session_participant(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teacher_remove_session_participant(UUID, UUID) TO authenticated;
