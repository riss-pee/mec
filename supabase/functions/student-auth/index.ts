// Supabase Edge Function: student-auth
// Issues a database-backed student_sessions row AND binds its exact sessionId into
// the signed Supabase Auth JWT (app_metadata.current_session_id).
// No reusable custom token is exposed to browser storage.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');

    if (!supabaseUrl || !supabaseServiceKey || !supabaseAnonKey) {
      return new Response(
        JSON.stringify({ success: false, error: 'Server authentication configuration missing.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { username, pin } = await req.json();
    if (!username || !pin) {
      return new Response(
        JSON.stringify({ success: false, error: 'Invalid username or PIN code.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const adminClient = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // 1. Verify student credentials AND create authoritative student_sessions row
    const { data: authResult, error: rpcError } = await adminClient.rpc('issue_student_session', {
      p_username: String(username).trim().toLowerCase(),
      p_pin: String(pin).trim(),
    });

    if (rpcError || !authResult?.success || !authResult?.profile || !authResult?.sessionId) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Invalid username or PIN code.',
        }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const profile = authResult.profile;
    const sessionId = authResult.sessionId;
    const studentEmail = profile.email || `${profile.username}@student.zirnastem.internal`;

    // 2. Ensure auth.users identity exists and bind exact sessionId into app_metadata BEFORE minting JWT
    const { data: existingUser } = await adminClient.auth.admin.getUserById(profile.id);
    if (!existingUser?.user) {
      await adminClient.auth.admin.createUser({
        id: profile.id,
        email: studentEmail,
        email_confirm: true,
        user_metadata: {
          display_name: profile.displayName,
          role: 'student',
        },
        app_metadata: {
          role: 'student',
          student_username: profile.username,
          current_session_id: sessionId,
        },
      });
    } else {
      await adminClient.auth.admin.updateUserById(profile.id, {
        app_metadata: {
          role: 'student',
          student_username: profile.username,
          current_session_id: sessionId,
        },
      });
    }

    // 3. Generate a single-use magiclink token and exchange it for a signed JWT carrying current_session_id
    const { data: linkData, error: linkError } = await adminClient.auth.admin.generateLink({
      type: 'magiclink',
      email: studentEmail,
    });

    if (linkError || !linkData?.properties?.hashed_token) {
      if (authResult.sessionToken) {
        await adminClient.rpc('revoke_student_session', { p_token: authResult.sessionToken });
      }
      return new Response(
        JSON.stringify({ success: false, error: 'Failed to establish verified student session.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const anonClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: sessionData, error: otpError } = await anonClient.auth.verifyOtp({
      token_hash: linkData.properties.hashed_token,
      type: 'magiclink',
    });

    if (otpError || !sessionData?.session) {
      if (authResult.sessionToken) {
        await adminClient.rpc('revoke_student_session', { p_token: authResult.sessionToken });
      }
      return new Response(
        JSON.stringify({ success: false, error: 'Failed to issue signed session token.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        session: {
          access_token: sessionData.session.access_token,
          refresh_token: sessionData.session.refresh_token,
          expires_at: sessionData.session.expires_at,
        },
        profile,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch {
    return new Response(
      JSON.stringify({ success: false, error: 'Authentication service error.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
