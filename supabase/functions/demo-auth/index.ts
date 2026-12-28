// Supabase Edge Function: demo-auth
// Issues a verified Supabase Auth session for public demo accounts (student, teacher, admin)
// server-side so no demo credentials are ever embedded in client-side JavaScript.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { buildCorsHeaders } from '../_shared/cors.ts';

type DemoRole = 'student' | 'teacher' | 'admin';

interface DemoAccountSpec {
  email: string;
  displayName: string;
  nickname: string;
  schoolName: string;
  avatar: string;
}

const DEMO_ACCOUNTS: Record<DemoRole, DemoAccountSpec> = {
  student: {
    email: 'student@zirnastem.org',
    displayName: 'Alex Zomawia',
    nickname: 'ZomaTech',
    schoolName: 'Govt. Mizo High School, Aizawl',
    avatar: '🚀',
  },
  teacher: {
    email: 'teacher@zirnastem.org',
    displayName: 'Miss Lalrintluangi',
    nickname: 'TeacherRini',
    schoolName: 'Govt. Mizo High School, Aizawl',
    avatar: '🦉',
  },
  admin: {
    email: 'admin@zirnastem.org',
    displayName: 'Dr. C. Vanlalruata (MEC Director)',
    nickname: 'PlatformAdmin',
    schoolName: 'Directorate of School Education, Govt. of Mizoram',
    avatar: '🛡️',
  },
};

function isDemoRole(value: unknown): value is DemoRole {
  return value === 'student' || value === 'teacher' || value === 'admin';
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  if (req.method === 'OPTIONS') {
    if (req.headers.get('Origin') && !corsHeaders['Access-Control-Allow-Origin']) {
      return new Response('Forbidden', { status: 403, headers: corsHeaders });
    }
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(
      JSON.stringify({ success: false, error: 'Method not allowed.' }),
      { status: 405, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  if (Deno.env.get('DISABLE_DEMO_LOGIN') === 'true') {
    return new Response(
      JSON.stringify({ success: false, error: 'Demo login is disabled on this environment.' }),
      { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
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

    const body = await req.json().catch(() => null);
    const role = body?.role;

    if (!isDemoRole(role)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Invalid demo role requested.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const spec = DEMO_ACCOUNTS[role];
    const adminClient = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // 1. Check if the demo profile already exists in public.profiles
    let { data: existingProfile, error: profileLookupErr } = await adminClient
      .from('profiles')
      .select('id, email, role, status')
      .eq('email', spec.email)
      .maybeSingle();

    if (profileLookupErr) {
      return new Response(
        JSON.stringify({ success: false, error: 'Failed to look up demo profile.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let userId = existingProfile?.id ?? null;

    // 2. Provision the demo Auth user if not yet present
    if (!userId) {
      const randomPassword = `${crypto.randomUUID()}-${crypto.randomUUID()}`;
      const { data: createdData, error: createErr } = await adminClient.auth.admin.createUser({
        email: spec.email,
        password: randomPassword,
        email_confirm: true,
        user_metadata: {
          display_name: spec.displayName,
          nickname: spec.nickname,
          role,
        },
        app_metadata: {
          role,
          is_demo: true,
        },
      });

      if (createErr && !createErr.message.toLowerCase().includes('already')) {
        return new Response(
          JSON.stringify({ success: false, error: 'Failed to provision demo account.' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      if (createdData?.user?.id) {
        userId = createdData.user.id;
      } else {
        // Fallback: re-query profiles if user existed in auth.users
        const { data: retryProfile } = await adminClient
          .from('profiles')
          .select('id, email, role, status')
          .eq('email', spec.email)
          .maybeSingle();
        existingProfile = retryProfile;
        userId = retryProfile?.id ?? null;
      }
    }

    if (!userId) {
      return new Response(
        JSON.stringify({ success: false, error: 'Demo user identity could not be resolved.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 3. Ensure profile has the expected demo role & active status
    if (!existingProfile || existingProfile.role !== role || existingProfile.status !== 'active') {
      const { error: upsertErr } = await adminClient.from('profiles').upsert(
        {
          id: userId,
          email: spec.email,
          display_name: spec.displayName,
          nickname: spec.nickname,
          school_name: spec.schoolName,
          avatar: spec.avatar,
          role,
          status: 'active',
        },
        { onConflict: 'id' }
      );

      if (upsertErr) {
        return new Response(
          JSON.stringify({
            success: false,
            error: `Demo profile role synchronization failed: ${upsertErr.message}`,
          }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // 4. Generate single-use magiclink token and exchange via verifyOtp for a real Supabase session
    const { data: linkData, error: linkError } = await adminClient.auth.admin.generateLink({
      type: 'magiclink',
      email: spec.email,
    });

    if (linkError || !linkData?.properties?.hashed_token) {
      return new Response(
        JSON.stringify({ success: false, error: 'Failed to generate demo session token.' }),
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
      !sessionData?.session?.refresh_token
    ) {
      return new Response(
        JSON.stringify({ success: false, error: 'Failed to verify demo session.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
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
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch {
    return new Response(
      JSON.stringify({ success: false, error: 'Demo authentication service error.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
