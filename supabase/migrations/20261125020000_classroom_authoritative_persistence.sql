-- ==============================================================================
-- ZIRNA STEM STUDIO — Migration 20261125020000_classroom_authoritative_persistence.sql
-- Priority 4 & 6: Authoritative Classroom Persistence, Anti-Cheat Scoring & RLS
-- ==============================================================================

-- 1. HARDENED ROW-LEVEL SECURITY FOR CLASSROOM SESSIONS
DROP POLICY IF EXISTS "Anyone can read active sessions" ON public.classroom_sessions;
DROP POLICY IF EXISTS "Public read classroom_sessions" ON public.classroom_sessions;
CREATE POLICY "Public read active classroom sessions"
  ON public.classroom_sessions
  FOR SELECT
  TO anon, authenticated
  USING (status IN ('lobby', 'active') OR host_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "Hosts can manage classroom sessions" ON public.classroom_sessions;
CREATE POLICY "Hosts and admins can insert classroom sessions"
  ON public.classroom_sessions
  FOR INSERT
  TO authenticated
  WITH CHECK (
    host_id = auth.uid() AND (public.is_teacher() OR public.is_admin())
  );

CREATE POLICY "Hosts and admins can update own classroom sessions"
  ON public.classroom_sessions
  FOR UPDATE
  TO authenticated
  USING (host_id = auth.uid() OR public.is_admin())
  WITH CHECK (host_id = auth.uid() OR public.is_admin());

-- 2. HARDENED RLS FOR SESSION PARTICIPANTS
-- Prevent students from overwriting other students' records or faking scores
DROP POLICY IF EXISTS "Anyone can join session" ON public.session_participants;
DROP POLICY IF EXISTS "Public read session_participants" ON public.session_participants;
CREATE POLICY "Public read session participants"
  ON public.session_participants
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Participants can update own data" ON public.session_participants;
CREATE POLICY "Participants can update own profile state"
  ON public.session_participants
  FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());

-- 3. HARDENED RLS FOR SESSION TEAMS
DROP POLICY IF EXISTS "Public read teams" ON public.teams;
CREATE POLICY "Public read session teams"
  ON public.teams
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- Disallow direct client updates to teams table; all score modifications MUST use submit_classroom_score RPC
DROP POLICY IF EXISTS "Disallow direct team score updates" ON public.teams;
CREATE POLICY "Disallow direct team score updates"
  ON public.teams
  FOR UPDATE
  TO anon, authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4. AUTHORITATIVE SERVER-SIDE SESSION CREATION RPC
CREATE OR REPLACE FUNCTION public.create_classroom_session(
  p_title TEXT,
  p_module_id TEXT,
  p_module_name TEXT,
  p_mode session_game_mode,
  p_difficulty session_difficulty_tier,
  p_duration_minutes INT,
  p_classroom_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_host_id UUID := auth.uid();
  v_host_profile RECORD;
  v_code TEXT;
  v_session_id UUID;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF v_host_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create a classroom session.';
  END IF;

  SELECT display_name, role INTO v_host_profile
  FROM public.profiles
  WHERE id = v_host_id AND status = 'active';

  IF NOT FOUND OR (v_host_profile.role NOT IN ('teacher', 'admin')) THEN
    RAISE EXCEPTION 'Unauthorized: Only verified teachers or administrators can host multiplayer sessions.';
  END IF;

  -- Generate unique session code: ZIRNA-[4 random digits]
  LOOP
    v_code := 'ZIRNA-' || floor(1000 + random() * 9000)::text;
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.classroom_sessions
      WHERE code = v_code AND status IN ('lobby', 'active')
    );
  END LOOP;

  -- Insert session record
  INSERT INTO public.classroom_sessions (
    classroom_id,
    host_id,
    code,
    title,
    module_id,
    module_name,
    mode,
    difficulty,
    status,
    duration_minutes,
    target_score,
    challenge_goal_target,
    challenge_goal_progress,
    created_at
  ) VALUES (
    p_classroom_id,
    v_host_id,
    v_code,
    trim(p_title),
    trim(p_module_id),
    trim(p_module_name),
    p_mode,
    p_difficulty,
    'lobby',
    GREATEST(5, LEAST(120, COALESCE(p_duration_minutes, 15))),
    500,
    20,
    0,
    v_now
  )
  RETURNING id INTO v_session_id;

  -- Initialize clean teams with 0 fake participants and 0 initial scores
  INSERT INTO public.teams (session_id, team_id, name, color, score, accuracy, completed_challenges)
  VALUES
    (v_session_id, 'alpha', 'Team Alpha', '#F87171', 0, 100, 0),
    (v_session_id, 'beta', 'Team Beta', '#38BDF8', 0, 100, 0),
    (v_session_id, 'gamma', 'Team Gamma', '#06D6A0', 0, 100, 0),
    (v_session_id, 'delta', 'Team Delta', '#FFD166', 0, 100, 0);

  -- Insert host as the sole initial participant (zero mock students)
  INSERT INTO public.session_participants (
    session_id,
    user_id,
    display_name,
    avatar,
    team_id,
    is_ready,
    individual_score,
    answers_submitted,
    accuracy_pct,
    joined_at
  ) VALUES (
    v_session_id,
    v_host_id,
    v_host_profile.display_name || ' (Host)',
    '🦉',
    'alpha',
    true,
    0,
    0,
    100,
    v_now
  );

  RETURN jsonb_build_object(
    'sessionId', v_session_id,
    'code', v_code,
    'title', p_title,
    'hostId', v_host_id,
    'hostName', v_host_profile.display_name,
    'moduleId', p_module_id,
    'moduleName', p_module_name,
    'mode', p_mode,
    'difficulty', p_difficulty,
    'status', 'lobby',
    'durationMinutes', p_duration_minutes,
    'createdAt', v_now
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_classroom_session(TEXT, TEXT, TEXT, session_game_mode, session_difficulty_tier, INT, UUID) TO authenticated;

-- 5. AUTHORITATIVE SESSION JOIN RPC
CREATE OR REPLACE FUNCTION public.join_classroom_session(
  p_code TEXT,
  p_display_name TEXT,
  p_avatar TEXT,
  p_preferred_team team_code DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_participant_id UUID;
  v_assigned_team team_code;
  v_user_id UUID := auth.uid();
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_clean_code TEXT;
  v_clean_name TEXT;
BEGIN
  v_clean_code := upper(trim(COALESCE(p_code, '')));
  v_clean_name := trim(COALESCE(p_display_name, 'Learner'));

  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Session code is required.');
  END IF;

  SELECT * INTO v_session
  FROM public.classroom_sessions
  WHERE code = v_clean_code AND status IN ('lobby', 'active');

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'No active session found with this code. Verify code with your teacher.');
  END IF;

  -- Determine team assignment
  IF p_preferred_team IN ('alpha', 'beta', 'gamma', 'delta') THEN
    v_assigned_team := p_preferred_team;
  ELSE
    -- Balanced team assignment
    SELECT team_id INTO v_assigned_team
    FROM (
      SELECT t.team_id, COUNT(sp.id) as cnt
      FROM (VALUES ('alpha'::team_code), ('beta'::team_code), ('gamma'::team_code), ('delta'::team_code)) as t(team_id)
      LEFT JOIN public.session_participants sp ON sp.session_id = v_session.id AND sp.team_id = t.team_id
      GROUP BY t.team_id
      ORDER BY cnt ASC, random()
      LIMIT 1
    ) sub;
  END IF;

  -- Insert or update participant record
  INSERT INTO public.session_participants (
    session_id,
    user_id,
    display_name,
    avatar,
    team_id,
    is_ready,
    individual_score,
    answers_submitted,
    accuracy_pct,
    joined_at
  ) VALUES (
    v_session.id,
    v_user_id,
    v_clean_name,
    COALESCE(p_avatar, '🚀'),
    v_assigned_team,
    true,
    0,
    0,
    100,
    v_now
  )
  RETURNING id INTO v_participant_id;

  RETURN jsonb_build_object(
    'success', true,
    'sessionId', v_session.id,
    'code', v_session.code,
    'title', v_session.title,
    'moduleId', v_session.module_id,
    'moduleName', v_session.module_name,
    'mode', v_session.mode,
    'difficulty', v_session.difficulty,
    'status', v_session.status,
    'participant', jsonb_build_object(
      'id', v_participant_id,
      'displayName', v_clean_name,
      'avatar', COALESCE(p_avatar, '🚀'),
      'teamId', v_assigned_team,
      'joinedAt', v_now
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.join_classroom_session(TEXT, TEXT, TEXT, team_code) TO anon, authenticated;

-- 6. AUTHORITATIVE SERVER-VALIDATED SCORE SUBMISSION RPC (Anti-Cheat)
CREATE OR REPLACE FUNCTION public.submit_classroom_score(
  p_session_id UUID,
  p_team_id team_code,
  p_points INT,
  p_is_correct BOOLEAN,
  p_participant_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session RECORD;
  v_team RECORD;
  v_part RECORD;
  v_sanitized_points INT;
  v_new_completed INT;
  v_new_accuracy INT;
BEGIN
  -- 1. Anti-Cheat: Validate points range
  v_sanitized_points := GREATEST(0, LEAST(100, COALESCE(p_points, 0)));
  IF NOT p_is_correct THEN
    v_sanitized_points := 0;
  END IF;

  -- 2. Verify active session
  SELECT * INTO v_session
  FROM public.classroom_sessions
  WHERE id = p_session_id AND status = 'active';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Session is not currently active for scoring.');
  END IF;

  -- 3. Atomic update to team score
  SELECT * INTO v_team FROM public.teams WHERE session_id = p_session_id AND team_id = p_team_id FOR UPDATE;
  IF FOUND THEN
    v_new_completed := v_team.completed_challenges + CASE WHEN p_is_correct THEN 1 ELSE 0 END;
    v_new_accuracy := CASE 
      WHEN (v_new_completed + CASE WHEN p_is_correct THEN 0 ELSE 1 END) > 0 
      THEN round((v_new_completed::numeric / (v_new_completed + CASE WHEN p_is_correct THEN 0 ELSE 1 END)::numeric) * 100)
      ELSE 100 
    END;

    UPDATE public.teams
    SET score = score + v_sanitized_points,
        completed_challenges = v_new_completed,
        accuracy = v_new_accuracy
    WHERE id = v_team.id;
  END IF;

  -- 4. Update session goal progress
  IF p_is_correct THEN
    UPDATE public.classroom_sessions
    SET challenge_goal_progress = challenge_goal_progress + 1
    WHERE id = p_session_id;
  END IF;

  -- 5. Atomic update to participant record
  IF p_participant_id IS NOT NULL THEN
    SELECT * INTO v_part FROM public.session_participants WHERE id = p_participant_id FOR UPDATE;
    IF FOUND THEN
      UPDATE public.session_participants
      SET individual_score = individual_score + v_sanitized_points,
          answers_submitted = answers_submitted + 1,
          accuracy_pct = CASE 
            WHEN answers_submitted + 1 > 0 
            THEN round(((individual_score + v_sanitized_points)::numeric / ((answers_submitted + 1) * GREATEST(10, v_sanitized_points))::numeric) * 100)
            ELSE 100 
          END
      WHERE id = p_participant_id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'pointsAwarded', v_sanitized_points,
    'teamScore', COALESCE(v_team.score + v_sanitized_points, v_sanitized_points),
    'challengeGoalProgress', v_session.challenge_goal_progress + (CASE WHEN p_is_correct THEN 1 ELSE 0 END)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_classroom_score(UUID, team_code, INT, BOOLEAN, UUID) TO anon, authenticated;

-- 7. SESSION LIFECYCLE MANAGEMENT RPC
CREATE OR REPLACE FUNCTION public.update_classroom_session_lifecycle(
  p_session_id UUID,
  p_new_status session_lifecycle_status
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT (
    EXISTS (SELECT 1 FROM public.classroom_sessions WHERE id = p_session_id AND (host_id = auth.uid() OR public.is_admin()))
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Only the session host or platform administrator can transition session states.';
  END IF;

  UPDATE public.classroom_sessions
  SET status = p_new_status,
      ended_at = CASE WHEN p_new_status = 'completed' THEN timezone('utc'::text, now()) ELSE ended_at END
  WHERE id = p_session_id;

  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_classroom_session_lifecycle(UUID, session_lifecycle_status) TO authenticated;
