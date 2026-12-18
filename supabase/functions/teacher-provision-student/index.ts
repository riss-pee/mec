// Supabase Edge Function: teacher-provision-student
// Provisions student accounts atomically via auth.admin.createUser (satisfying profiles.id FK
// to auth.users) followed by service-role profile enrichment and provision_student_credential RPC.
// Replaces direct client INSERTs into public.profiles.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { buildCorsHeaders } from '../_shared/cors.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USERNAME_REGEX = /^[a-z0-9._-]{3,50}$/;

function generateSixDigitPin(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return (100000 + (arr[0] % 900000)).toString();
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  if (req.method === 'OPTIONS') {
    if (req.headers.get('Origin') && !corsHeaders['Access-Control-Allow-Origin']) {
      return new Response('Forbidden', { status: 403, headers: corsHeaders });
    }
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const authHeader = req.headers.get('Authorization');

    if (!supabaseUrl || !supabaseServiceKey || !supabaseAnonKey || !authHeader) {
      return new Response(
        JSON.stringify({ success: false, error: 'Unauthorized request.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: { user: callerUser }, error: callerErr } = await userClient.auth.getUser();
    if (callerErr || !callerUser) {
      return new Response(
        JSON.stringify({ success: false, error: 'Unauthorized caller.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const adminClient = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: callerProfile, error: callerProfErr } = await adminClient
      .from('profiles')
      .select('id, role, status, school_name')
      .eq('id', callerUser.id)
      .single();

    if (
      callerProfErr ||
      !callerProfile ||
      callerProfile.status !== 'active' ||
      (callerProfile.role !== 'teacher' && callerProfile.role !== 'admin')
    ) {
      return new Response(
        JSON.stringify({ success: false, error: 'Unauthorized: Only active teachers or administrators may provision student accounts.' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const body = await req.json();
    const displayName = String(body?.displayName || '').trim();
    const cleanUsername = String(body?.username || '').trim().toLowerCase();
    const classroomIdInput = body?.classroomId ? String(body.classroomId).trim() : '';
    const classroomName = String(body?.classroomName || '').trim();
    const grade = String(body?.grade || 'Class 6').trim() || 'Class 6';
    const rollNumber = body?.rollNumber ? String(body.rollNumber).trim() : null;
    const avatar = String(body?.avatar || '🚀').trim() || '🚀';
    const avatarId = String(body?.avatarId || 'avatar-astro-rocket').trim() || 'avatar-astro-rocket';

    if (!displayName) {
      return new Response(
        JSON.stringify({ success: false, error: 'Student display name is required.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!USERNAME_REGEX.test(cleanUsername)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Invalid student username format (3-50 lowercase letters, numbers, dots, underscores, or dashes).' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Check username availability before creating an Auth identity
    const { data: existingProfile } = await adminClient
      .from('profiles')
      .select('id')
      .eq('username', cleanUsername)
      .maybeSingle();

    if (existingProfile) {
      return new Response(
        JSON.stringify({ success: false, error: `The username "${cleanUsername}" is already taken. Please choose another username.` }),
        { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let verifiedClassroomUuid: string | null = null;
    if (classroomIdInput && UUID_REGEX.test(classroomIdInput)) {
      const { data: cls } = await adminClient
        .from('classrooms')
        .select('id, teacher_id')
        .eq('id', classroomIdInput)
        .maybeSingle();

      if (!cls || (callerProfile.role !== 'admin' && cls.teacher_id !== callerUser.id)) {
        return new Response(
          JSON.stringify({ success: false, error: 'Unauthorized: You do not own the target classroom.' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      verifiedClassroomUuid = cls.id;
    }

    const generatedPin = generateSixDigitPin();
    const studentEmail = `${cleanUsername}@student.zirnastem.org`;
    const createdAt = new Date().toISOString();

    // 1. Create canonical Supabase Auth identity FIRST so profiles.id FK to auth.users(id) is satisfied
    const { data: createdAuth, error: createAuthErr } = await adminClient.auth.admin.createUser({
      email: studentEmail,
      email_confirm: true,
      user_metadata: {
        display_name: displayName,
        role: 'student',
        school_name: callerProfile.school_name || 'Govt. Mizo High School, Aizawl',
        grade,
      },
      app_metadata: {
        role: 'student',
        student_username: cleanUsername,
      },
    });

    if (createAuthErr || !createdAuth?.user?.id) {
      const isConflict = (createAuthErr?.message || '').toLowerCase().includes('already');
      return new Response(
        JSON.stringify({
          success: false,
          error: isConflict
            ? `The username "${cleanUsername}" is already registered.`
            : `Failed to create student authentication identity: ${createAuthErr?.message || 'Auth error'}`,
        }),
        { status: isConflict ? 409 : 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const studentId = createdAuth.user.id;
    const rollbackAuthUser = async () => {
      try {
        await adminClient.auth.admin.deleteUser(studentId);
      } catch {
        // Best-effort cleanup
      }
    };

    // 2. Populate authoritative student profile fields via service_role
    const { error: updateProfErr } = await adminClient
      .from('profiles')
      .update({
        username: cleanUsername,
        display_name: displayName,
        nickname: displayName.split(' ')[0],
        email: studentEmail,
        role: 'student',
        status: 'active',
        avatar,
        avatar_id: avatarId,
        school_name: callerProfile.school_name || 'Govt. Mizo High School, Aizawl',
        grade,
        roll_number: rollNumber,
        classroom_id: verifiedClassroomUuid,
        teacher_id: callerUser.id,
        temporary_pin: null,
        is_first_login: true,
        streak_days: 1,
        longest_streak: 1,
        points: 0,
        total_learning_minutes: 0,
      })
      .eq('id', studentId);

    if (updateProfErr) {
      await rollbackAuthUser();
      return new Response(
        JSON.stringify({ success: false, error: `Failed to configure student profile: ${updateProfErr.message}` }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 3. Provision salted bcrypt PIN hash under the calling teacher's verified JWT
    const { data: credSuccess, error: credErr } = await userClient.rpc('provision_student_credential', {
      p_student_id: studentId,
      p_username: cleanUsername,
      p_pin: generatedPin,
    });

    if (credErr || !credSuccess) {
      await rollbackAuthUser();
      return new Response(
        JSON.stringify({ success: false, error: `Failed to secure student credentials: ${credErr?.message || 'Server error'}` }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        studentId,
        displayName,
        username: cleanUsername,
        temporaryPin: generatedPin,
        classroomId: verifiedClassroomUuid || classroomIdInput,
        classroomName,
        createdAt,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch {
    return new Response(
      JSON.stringify({ success: false, error: 'Student provisioning workflow failed.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
