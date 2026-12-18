// Supabase Edge Function: student-auth
// Binds each individual login to Supabase Auth's native per-session `session_id` claim
// (never mutable user-level app_metadata). Fails closed on every Auth API error.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { buildCorsHeaders } from '../_shared/cors.ts';

function decodeJwtSessionId(jwt: string): string | null {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(b64));
    const sid = typeof json?.session_id === 'string' ? json.session_id.trim() : '';
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid) ? sid : null;
  } catch {
    return null;
  }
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

    // Extract single-IP proxy header strictly; never trust arbitrary comma-separated X-Forwarded-For chains.
    const extractSingleHeaderIp = (raw: string | null): string | null => {
      const cleaned = raw?.trim() || '';
      if (!cleaned || cleaned.includes(',') || cleaned.length > 64) return null;
      return /^[0-9a-fA-F:.]+$/.test(cleaned) ? cleaned : null;
    };
    const clientIp =
      extractSingleHeaderIp(req.headers.get('cf-connecting-ip')) ||
      extractSingleHeaderIp(req.headers.get('x-real-ip'));

    const adminClient = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // 1. Verify student credentials, role='student', status='active', enforce rate limits, and create student_sessions row
    const { data: authResult, error: rpcError } = await adminClient.rpc('issue_student_session', {
      p_username: String(username).trim().toLowerCase(),
      p_pin: String(pin).trim(),
      p_client_ip: clientIp,
    });

    if (rpcError || !authResult?.success || !authResult?.profile || !authResult?.sessionId) {
      return new Response(
        JSON.stringify({ success: false, error: 'Invalid username or PIN code.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const profile = authResult.profile;
    const sessionId = authResult.sessionId;
    const studentEmail = profile.email || `${profile.username}@student.zirnastem.internal`;

    const cleanupLedger = async () => {
      if (authResult.sessionToken) {
        await adminClient.rpc('revoke_student_session', { p_token: authResult.sessionToken });
      }
    };

    // 2. Check existing Auth identity (fail closed on unexpected error)
    const { data: existingUser, error: getUserErr } = await adminClient.auth.admin.getUserById(profile.id);
    if (getUserErr && !getUserErr.message.toLowerCase().includes('not found')) {
      await cleanupLedger();
      return new Response(
        JSON.stringify({ success: false, error: 'Authentication identity verification failed.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!existingUser?.user) {
      const { data: createdData, error: createErr } = await adminClient.auth.admin.createUser({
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
        },
      });

      if (createErr || !createdData?.user || createdData.user.id !== profile.id) {
        await cleanupLedger();
        return new Response(
          JSON.stringify({ success: false, error: 'Failed to provision student authentication identity.' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    } else {
      const { data: updatedData, error: updateErr } = await adminClient.auth.admin.updateUserById(profile.id, {
        email: studentEmail,
        email_confirm: true,
        app_metadata: {
          role: 'student',
          student_username: profile.username,
        },
      });

      if (updateErr || !updatedData?.user || updatedData.user.id !== profile.id) {
        await cleanupLedger();
        return new Response(
          JSON.stringify({ success: false, error: 'Failed to synchronize student authentication identity.' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // 3. Generate single-use magiclink token and exchange via verifyOtp
    const { data: linkData, error: linkError } = await adminClient.auth.admin.generateLink({
      type: 'magiclink',
      email: studentEmail,
    });

    if (linkError || !linkData?.properties?.hashed_token) {
      await cleanupLedger();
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

    if (
      otpError ||
      !sessionData?.session?.access_token ||
      !sessionData?.user ||
      sessionData.user.id !== profile.id
    ) {
      await cleanupLedger();
      return new Response(
        JSON.stringify({ success: false, error: 'Verified identity mismatch or token exchange failed.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 4. Bind the exact native GoTrue `session_id` claim into student_sessions.auth_session_id
    const authSessionId = decodeJwtSessionId(sessionData.session.access_token);
    if (!authSessionId) {
      await adminClient.auth.admin.signOut(sessionData.session.access_token, 'local');
      await cleanupLedger();
      return new Response(
        JSON.stringify({ success: false, error: 'Auth session identifier missing from verified token.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: bound, error: bindErr } = await adminClient.rpc('bind_student_auth_session', {
      p_session_id: sessionId,
      p_student_id: profile.id,
      p_auth_session_id: authSessionId,
    });

    if (bindErr || !bound) {
      await adminClient.auth.admin.signOut(sessionData.session.access_token, 'local');
      await cleanupLedger();
      return new Response(
        JSON.stringify({ success: false, error: 'Failed to bind student session ledger.' }),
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
