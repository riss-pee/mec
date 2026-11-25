// Supabase Edge Function: admin-delete-user
// Recoverable, idempotent 2-phase account deletion workflow across Supabase Auth and PostgreSQL.
// Note: Supabase Auth and PostgreSQL are separate subsystems; this state-machine workflow
// guarantees safe retry and audit integrity without claiming cross-system XA atomicity.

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

    // Step 1: Begin/Retry Deletion Job (verifies admin/super-admin, suspends profile, revokes sessions)
    const { data: jobState, error: beginError } = await userClient.rpc('admin_begin_user_deletion', {
      p_user_id: userId,
      p_reason: reason || 'Account permanently deleted by administrator.',
    });

    if (beginError || !jobState) {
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

    // Step 2: Delete auth.users record FIRST while application profile remains suspended & tracked
    const adminClient = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { error: authDeleteErr } = await adminClient.auth.admin.deleteUser(userId);
    if (authDeleteErr && !authDeleteErr.message.toLowerCase().includes('not found')) {
      await userClient.rpc('admin_record_deletion_failure', {
        p_user_id: userId,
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

    // Step 3: Finalize PostgreSQL deletion & audit event atomically (idempotent on retry)
    const { data: finalized, error: finalizeErr } = await userClient.rpc('admin_finalize_user_deletion', {
      p_user_id: userId,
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
