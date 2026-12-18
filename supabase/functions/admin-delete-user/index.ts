// Supabase Edge Function: admin-delete-user
// Recoverable, idempotent 2-phase account deletion workflow across Supabase Auth and PostgreSQL.
// Finalization RPCs are restricted strictly to service_role and verify auth.users absence.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { buildCorsHeaders } from '../_shared/cors.ts';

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

    const { userId, reason } = await req.json();
    if (!userId) {
      return new Response(
        JSON.stringify({ success: false, error: 'Target userId is required.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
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

    // Step 1: Begin/Retry Deletion Job under caller's verified JWT
    const { data: jobState, error: beginError } = await userClient.rpc('admin_begin_user_deletion', {
      p_user_id: userId,
      p_reason: reason || 'Account permanently deleted by administrator.',
    });

    if (beginError || !jobState?.jobId) {
      return new Response(
        JSON.stringify({ success: false, error: beginError?.message || 'Permission denied.' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (jobState.status === 'already_completed') {
      return new Response(
        JSON.stringify({ success: true, alreadyCompleted: true }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Step 2: Delete auth.users record FIRST via service_role
    const { error: authDeleteErr } = await adminClient.auth.admin.deleteUser(userId);
    if (authDeleteErr && !authDeleteErr.message.toLowerCase().includes('not found')) {
      await adminClient.rpc('admin_record_deletion_failure', {
        p_job_id: jobState.jobId,
        p_error: authDeleteErr.message,
      });

      return new Response(
        JSON.stringify({
          success: false,
          recoverable: true,
          error: `Auth deletion failed (account remains suspended and retryable): ${authDeleteErr.message}`,
        }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Step 3: Independently confirm auth.users record no longer exists
    const { data: checkUser } = await adminClient.auth.admin.getUserById(userId);
    if (checkUser?.user) {
      await adminClient.rpc('admin_record_deletion_failure', {
        p_job_id: jobState.jobId,
        p_error: 'Auth user still present after deleteUser call.',
      });
      return new Response(
        JSON.stringify({ success: false, recoverable: true, error: 'Auth user deletion could not be confirmed.' }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Step 4: Finalize application deletion via service_role-restricted RPC
    const { data: finalized, error: finalizeErr } = await adminClient.rpc('admin_finalize_user_deletion', {
      p_job_id: jobState.jobId,
      p_actor_admin_id: callerUser.id,
      p_reason: reason || 'Account permanently deleted by administrator.',
    });

    if (finalizeErr || !finalized) {
      return new Response(
        JSON.stringify({
          success: false,
          recoverable: true,
          error: `Auth user deleted, but profile finalization failed (safe to retry): ${finalizeErr?.message || 'DB error'}`,
        }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({ success: true }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch {
    return new Response(
      JSON.stringify({ success: false, error: 'Account deletion workflow failed.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
