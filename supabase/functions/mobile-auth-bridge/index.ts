import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import * as bcrypt from 'https://deno.land/x/bcrypt@v0.4.1/mod.ts';

/**
 * FINVOYAGE Server-Side Legacy APK Auth Bridge (`mobile-auth-bridge`)
 * ============================================================================
 * Purpose:
 *   Allows the ~51 existing Android APK users in `public.fundora_users`
 *   (who registered with `mobile` + `password_hash`) to obtain a verified
 *   Supabase Auth JWT session (`access_token` / `refresh_token`) WITHOUT:
 *   - deleting or recreating any existing `fundora_users` row
 *   - altering `id`, `mobile`, `password_hash`, `wallet_balance`, `total_earning`, or `referred_by`
 *   - exposing `password_hash` or `SUPABASE_SERVICE_ROLE_KEY` to client apps
 *
 * Security Rules:
 *   - Runs strictly on Supabase Edge Functions (Deno) with `SUPABASE_SERVICE_ROLE_KEY`
 *   - Validates password against `fundora_users.password_hash` (bcrypt or SHA-256 hex)
 *   - Rejects disabled/blocked/deactivated accounts
 *   - Links `fundora_users.auth_user_id` ONLY when currently NULL
 *   - Uses a deterministic synthetic Auth email (`u_<digits>@auth.finvoyage.in`) for Supabase Auth
 *     without modifying the user's real mobile or profile fields
 * ============================================================================
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function digitsOnly(raw: string): string {
  return raw.replace(/\D/g, '');
}

async function sha256Hex(input: string): Promise<string> {
  const buf = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyStoredPassword(plain: string, storedHash: string): Promise<boolean> {
  const hash = (storedHash || '').trim();
  if (!plain || !hash) return false;

  // 1. Standard bcrypt ($2a$, $2b$, $2y$)
  if (/^\$2[aby]\$\d{2}\$/.test(hash)) {
    try {
      return await bcrypt.compare(plain, hash);
    } catch {
      return false;
    }
  }

  // 2. Legacy 64-char SHA-256 hex digest
  if (/^[a-f0-9]{64}$/i.test(hash)) {
    const computed = await sha256Hex(plain);
    return constantTimeEqual(computed.toLowerCase(), hash.toLowerCase());
  }

  // Fail closed on unknown/empty hash formats
  return false;
}

async function findAuthUserByEmail(
  serviceClient: ReturnType<typeof createClient>,
  email: string
): Promise<{ id: string; email?: string | null } | null> {
  let page = 1;
  const perPage = 1000;
  while (true) {
    const { data, error } = await serviceClient.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error(`Auth user lookup failed: ${error.message}`);
    const users = Array.isArray(data?.users) ? data.users : [];
    const match = users.find(
      (u: { id?: string; email?: string | null }) =>
        (u.email || '').toLowerCase().trim() === email.toLowerCase().trim()
    );
    if (match?.id) return { id: match.id, email: match.email };
    if (users.length < perPage) return null;
    page += 1;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return jsonResponse({ error: 'Edge Function environment variables missing.' }, 500);
  }

  let body: {
    mode?: 'login' | 'signup';
    mobile?: string;
    password?: string;
    full_name?: string;
    referred_by?: string;
  };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
  }

  const mode = body.mode === 'signup' ? 'signup' : 'login';
  const rawMobile = String(body.mobile || '').trim();
  const plainPassword = String(body.password || '');
  const cleanDigits = digitsOnly(rawMobile);
  const last10 = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;

  if (!/^\d{10}$/.test(last10) || !plainPassword) {
    return jsonResponse({ error: 'Valid 10-digit mobile number and password are required.' }, 400);
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  // Locate existing user in public.fundora_users using sanitized numeric digits only (prevents PostgREST filter injection)
  const last4 = last10.slice(-4);
  const { data: candidates, error: lookupErr } = await serviceClient
    .from('fundora_users')
    .select('id, mobile, full_name, password_hash, is_active, is_blocked, is_deactivated, auth_user_id, role')
    .or(`mobile.eq.${last10},mobile.ilike.%${last10},mobile.ilike.%${last4}`)
    .limit(25);

  if (lookupErr) {
    return jsonResponse({ error: `User lookup failed: ${lookupErr.message}` }, 500);
  }

  let matchedUser = (candidates || []).find(row => {
    const rowDigits = digitsOnly(String(row.mobile || ''));
    return rowDigits.slice(-10) === last10;
  });

  if (mode === 'signup') {
    if (matchedUser) {
      return jsonResponse({ error: 'An account with this mobile number already exists.' }, 409);
    }
    if (plainPassword.length < 6) {
      return jsonResponse({ error: 'Password must be at least 6 characters.' }, 400);
    }
    const cleanName = String(body.full_name || '').trim().slice(0, 120) || 'FINVOYAGE Member';
    const cleanReferral = String(body.referred_by || '').trim().slice(0, 64) || null;
    const passwordHash = await bcrypt.hash(plainPassword);

    const { data: insertedUser, error: insertErr } = await serviceClient
      .from('fundora_users')
      .insert([
        {
          mobile: last10,
          full_name: cleanName,
          password_hash: passwordHash,
          role: 'user',
          wallet_balance: 0,
          total_earning: 0,
          is_active: true,
          is_blocked: false,
          is_deactivated: false,
          account_status: 'active',
          referred_by: cleanReferral,
        },
      ])
      .select('id, mobile, full_name, password_hash, is_active, is_blocked, is_deactivated, auth_user_id, role')
      .single();

    if (insertErr || !insertedUser) {
      return jsonResponse(
        { error: `Account registration failed: ${insertErr?.message || 'Unable to create profile.'}` },
        500
      );
    }
    matchedUser = insertedUser;
  } else {
    if (!matchedUser) {
      return jsonResponse({ error: 'Invalid mobile number or password.' }, 401);
    }

    if (
      matchedUser.is_active === false ||
      matchedUser.is_blocked === true ||
      matchedUser.is_deactivated === true
    ) {
      return jsonResponse(
        { error: 'Account is suspended or deactivated. Contact FINVOYAGE Support.' },
        403
      );
    }

    const passwordValid = await verifyStoredPassword(
      plainPassword,
      String(matchedUser.password_hash || '')
    );
    if (!passwordValid) {
      return jsonResponse({ error: 'Invalid mobile number or password.' }, 401);
    }
  }

  const authEmail = `u_${last10}@auth.finvoyage.in`;
  // Generate an unpredictable per-login Auth credential strictly for server-side JWT minting;
  // fundora_users.password_hash is NEVER overwritten or touched.
  const bridgeSecretBytes = new Uint8Array(24);
  crypto.getRandomValues(bridgeSecretBytes);
  const transientAuthPassword = Array.from(bridgeSecretBytes, b =>
    b.toString(16).padStart(2, '0')
  ).join('');

  let authUserId: string | null = matchedUser.auth_user_id ? String(matchedUser.auth_user_id) : null;

  if (authUserId) {
    const { data: authById, error: getErr } = await serviceClient.auth.admin.getUserById(authUserId);
    if (getErr || !authById?.user) {
      authUserId = null;
    } else {
      await serviceClient.auth.admin.updateUserById(authUserId, {
        password: transientAuthPassword,
        email_confirm: true,
      });
    }
  }

  if (!authUserId) {
    const existingByEmail = await findAuthUserByEmail(serviceClient, authEmail);
    if (existingByEmail) {
      authUserId = existingByEmail.id;
      await serviceClient.auth.admin.updateUserById(authUserId, {
        password: transientAuthPassword,
        email_confirm: true,
      });
    } else {
      const { data: created, error: createErr } = await serviceClient.auth.admin.createUser({
        email: authEmail,
        password: transientAuthPassword,
        email_confirm: true,
        user_metadata: {
          fundora_user_id: matchedUser.id,
          mobile_last10: last10,
          full_name: matchedUser.full_name || 'FINVOYAGE Member',
        },
        app_metadata: { role: 'user', fundora_user_id: matchedUser.id },
      });
      if (createErr || !created?.user?.id) {
        return jsonResponse(
          { error: `Failed initializing Auth identity: ${createErr?.message || 'Unknown error'}` },
          500
        );
      }
      authUserId = created.user.id;
    }
  }

  // Link fundora_users.auth_user_id ONLY if currently NULL (preserves existing links & rows)
  if (!matchedUser.auth_user_id && authUserId) {
    await serviceClient
      .from('fundora_users')
      .update({
        auth_user_id: authUserId,
        last_login_at: new Date().toISOString(),
        last_active_at: new Date().toISOString(),
      })
      .eq('id', matchedUser.id)
      .is('auth_user_id', null);
  } else {
    await serviceClient
      .from('fundora_users')
      .update({
        last_login_at: new Date().toISOString(),
        last_active_at: new Date().toISOString(),
      })
      .eq('id', matchedUser.id);
  }

  // Sign in via public anon client to mint a real Supabase Auth session (access_token + refresh_token)
  const targetEmail =
    (await serviceClient.auth.admin.getUserById(authUserId)).data?.user?.email || authEmail;
  const anonClient = createClient(supabaseUrl, anonKey);
  const { data: sessionData, error: signInErr } = await anonClient.auth.signInWithPassword({
    email: targetEmail,
    password: transientAuthPassword,
  });

  if (signInErr || !sessionData?.session) {
    return jsonResponse(
      { error: `Session issuance failed: ${signInErr?.message || 'No session returned'}` },
      500
    );
  }

  return jsonResponse({
    session: sessionData.session,
    user: {
      id: matchedUser.id,
      customer_id: `FV-${matchedUser.id}`,
      mobile: matchedUser.mobile,
      full_name: matchedUser.full_name,
      auth_user_id: authUserId,
      role: matchedUser.role || 'user',
    },
  });
});
