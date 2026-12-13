import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import * as bcrypt from 'https://deno.land/x/bcrypt@v0.4.1/mod.ts';

/**
 * FINVOYAGE Server-Side Legacy APK Auth & Mandatory Referral Registration Bridge
 * (`mobile-auth-bridge`)
 * ============================================================================
 * Purpose:
 *   1. Allows existing Android APK users in `public.fundora_users`
 *      (`mobile` + `password_hash`) to obtain a verified Supabase Auth JWT session
 *      without altering `id`, `mobile`, `password_hash`, `wallet_balance`,
 *      `total_earning`, or existing `referred_by` / `is_legacy_user` history.
 *   2. Enforces Mandatory Referral Registration for all `mode === 'signup'` requests:
 *      - Requires a valid, active, non-blocked, non-deactivated Sponsor Referral Number
 *      - Rejects missing, invalid, disabled, or self-referring Referral Numbers
 *      - Generates a permanent unique `FV100001+` Referral Number for every new user
 *      - Binds `referred_by` + `referred_by_user_id` + `public.referrals` ledger
 *      - Prevents client manipulation of `wallet_balance`, `role`, `is_root_user`, or `referred_by_user_id`
 *      - Never exposes `password_hash` or `SUPABASE_SERVICE_ROLE_KEY`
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

// Lightweight sliding-window rate limiter per IP/mobile to protect login & signup endpoints
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 20;
const rateBuckets = new Map<string, number[]>();

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const timestamps = (rateBuckets.get(key) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (timestamps.length >= RATE_MAX_REQUESTS) {
    rateBuckets.set(key, timestamps);
    return true;
  }
  timestamps.push(now);
  rateBuckets.set(key, timestamps);
  if (rateBuckets.size > 2000) {
    const oldestKey = rateBuckets.keys().next().value;
    if (oldestKey) rateBuckets.delete(oldestKey);
  }
  return false;
}

async function sha256Hex(input: string): Promise<string> {
  const buf = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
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

interface ResolvedSponsor {
  id: number | string;
  mobile: string;
  full_name: string;
  canonical_code: string;
  is_active: boolean;
  is_blocked: boolean;
  is_deactivated: boolean;
  referral_status: string;
}

async function resolveSponsorByReferralNumber(
  serviceClient: ReturnType<typeof createClient>,
  rawCode: string
): Promise<{ sponsor: ResolvedSponsor | null; errorReason?: string; httpStatus?: number }> {
  const sanitized = rawCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!sanitized || sanitized.length < 3 || sanitized.length > 32) {
    return {
      sponsor: null,
      errorReason: 'Invalid Referral Number format. Enter a valid sponsor code (e.g. FV100001).',
      httpStatus: 400,
    };
  }

  // Query by canonical referral_code or legacy FV-<id> without raw injection
  const filters = [`referral_code.ilike.${sanitized}`];
  const fvIdMatch = sanitized.match(/^FV-(\d+)$/);
  if (fvIdMatch) {
    filters.push(`id.eq.${fvIdMatch[1]}`);
  }

  const { data: candidates, error } = await serviceClient
    .from('fundora_users')
    .select(
      'id, mobile, full_name, referral_code, is_active, is_blocked, is_deactivated, referral_status'
    )
    .or(filters.join(','))
    .limit(5);

  if (error) {
    return {
      sponsor: null,
      errorReason: `Sponsor verification failed: ${error.message}`,
      httpStatus: 500,
    };
  }

  const match = (candidates || []).find((row) => {
    const rowCode = String((row as { referral_code?: string }).referral_code || '')
      .trim()
      .toUpperCase();
    const rowFvId = `FV-${(row as { id: string | number }).id}`;
    return rowCode === sanitized || rowFvId === sanitized;
  }) as Record<string, unknown> | undefined;

  if (!match) {
    return {
      sponsor: null,
      errorReason: 'Invalid Referral Number. Sponsor account not found.',
      httpStatus: 400,
    };
  }

  const isActive = match.is_active !== false;
  const isBlocked = match.is_blocked === true;
  const isDeactivated = match.is_deactivated === true;
  const referralStatus = String(match.referral_status || 'active').toLowerCase().trim();

  if (!isActive || isBlocked || isDeactivated || referralStatus !== 'active') {
    return {
      sponsor: null,
      errorReason: 'This Referral Number is disabled or belongs to an inactive sponsor account.',
      httpStatus: 403,
    };
  }

  return {
    sponsor: {
      id: match.id as number | string,
      mobile: String(match.mobile || ''),
      full_name: String(match.full_name || 'FINVOYAGE Member'),
      canonical_code:
        String(match.referral_code || '').trim().toUpperCase() || `FV-${match.id}`,
      is_active: isActive,
      is_blocked: isBlocked,
      is_deactivated: isDeactivated,
      referral_status: referralStatus,
    },
  };
}

async function allocateUniqueReferralCode(
  serviceClient: ReturnType<typeof createClient>
): Promise<string> {
  const { data: rpcCode, error: rpcErr } = await serviceClient.rpc(
    'generate_unique_referral_code'
  );
  if (!rpcErr && typeof rpcCode === 'string' && rpcCode.trim()) {
    return rpcCode.trim().toUpperCase();
  }

  const { data: existingCodes } = await serviceClient
    .from('fundora_users')
    .select('referral_code')
    .not('referral_code', 'is', null)
    .limit(5000);

  let maxNum = 100000;
  const used = new Set<string>();
  for (const row of existingCodes || []) {
    const code = String((row as { referral_code?: string }).referral_code || '')
      .trim()
      .toUpperCase();
    if (code) used.add(code);
    const m = code.match(/^FV(\d{6,12})$/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }

  let nextNum = maxNum + 1;
  while (used.has(`FV${nextNum}`)) {
    nextNum += 1;
  }
  return `FV${nextNum}`;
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
    referral_code?: string;
    referral_number?: string;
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

  const clientIp = (req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  if (isRateLimited(`${mode}:${clientIp}:${last10 || 'anon'}`)) {
    return jsonResponse(
      { error: 'Too many requests. Please wait a minute and try again.' },
      429
    );
  }

  if (!/^\d{10}$/.test(last10) || !plainPassword) {
    return jsonResponse({ error: 'Valid 10-digit mobile number and password are required.' }, 400);
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  // Locate existing user in public.fundora_users using sanitized numeric digits only (prevents PostgREST filter injection)
  const last4 = last10.slice(-4);
  const { data: candidates, error: lookupErr } = await serviceClient
    .from('fundora_users')
    .select(
      'id, mobile, full_name, password_hash, is_active, is_blocked, is_deactivated, auth_user_id, role, referral_code, referred_by, is_root_user, referral_status'
    )
    .or(`mobile.eq.${last10},mobile.ilike.%${last10},mobile.ilike.%${last4}`)
    .limit(25);

  if (lookupErr) {
    return jsonResponse({ error: `User lookup failed: ${lookupErr.message}` }, 500);
  }

  let matchedUser = (candidates || []).find((row) => {
    const rowDigits = digitsOnly(String((row as { mobile?: string }).mobile || ''));
    return rowDigits.slice(-10) === last10;
  }) as Record<string, unknown> | undefined;

  let signupCreatedNewRow = false;

  if (mode === 'signup') {
    if (matchedUser) {
      return jsonResponse({ error: 'An account with this mobile number already exists.' }, 409);
    }

    const cleanName = String(body.full_name || '').trim().slice(0, 120);
    if (cleanName.length < 2) {
      return jsonResponse({ error: 'Full name (at least 2 characters) is required.' }, 400);
    }

    if (plainPassword.length < 6) {
      return jsonResponse({ error: 'Password must be at least 6 characters.' }, 400);
    }

    // Mandatory Referral Number enforcement (never optional on public registration)
    const submittedReferral = String(
      body.referral_code || body.referral_number || body.referred_by || ''
    ).trim();

    if (!submittedReferral) {
      return jsonResponse(
        {
          error: 'Referral Number is required for registration.',
          code: 'REFERRAL_REQUIRED',
        },
        400
      );
    }

    const sponsorCheck = await resolveSponsorByReferralNumber(serviceClient, submittedReferral);
    if (!sponsorCheck.sponsor) {
      return jsonResponse(
        {
          error: sponsorCheck.errorReason || 'Invalid or inactive Referral Number.',
          code: 'INVALID_REFERRAL',
        },
        sponsorCheck.httpStatus || 400
      );
    }

    const sponsorDigits = digitsOnly(sponsorCheck.sponsor.mobile).slice(-10);
    if (sponsorDigits && sponsorDigits === last10) {
      return jsonResponse(
        {
          error: 'Self-referral is not allowed.',
          code: 'SELF_REFERRAL_BLOCKED',
        },
        400
      );
    }

    const passwordHash = await bcrypt.hash(plainPassword);
    let insertedUser: Record<string, unknown> | null = null;
    let lastInsertErr: { message?: string; code?: string } | null = null;

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const ownReferralCode = await allocateUniqueReferralCode(serviceClient);
      const { data, error: insertErr } = await serviceClient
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
            referral_code: ownReferralCode,
            referred_by: sponsorCheck.sponsor.canonical_code,
            referred_by_user_id: sponsorCheck.sponsor.id,
            is_root_user: false,
            is_legacy_user: false,
            referral_status: 'active',
          },
        ])
        .select(
          'id, mobile, full_name, is_active, is_blocked, is_deactivated, auth_user_id, role, referral_code, referred_by, is_root_user, referral_status'
        )
        .single();

      if (!insertErr && data) {
        insertedUser = data as Record<string, unknown>;
        lastInsertErr = null;
        break;
      }

      lastInsertErr = insertErr;
      if (insertErr?.code === '23505' && /referral_code/i.test(insertErr.message || '')) {
        continue;
      }
      break;
    }

    if (!insertedUser) {
      const msg = lastInsertErr?.message || 'Unable to create profile.';
      const status = lastInsertErr?.code === '23505' || /duplicate/i.test(msg) ? 409 : 400;
      return jsonResponse(
        { error: `Account registration failed: ${msg}` },
        status
      );
    }

    // Record referral ledger relationship cleanly
    await serviceClient.from('referrals').upsert(
      [
        {
          referrer_id: `FV-${sponsorCheck.sponsor.id}`,
          referrer_name: sponsorCheck.sponsor.full_name,
          referrer_phone: sponsorCheck.sponsor.mobile,
          referred_user_id: `FV-${insertedUser.id}`,
          referred_user_name: cleanName,
          referred_user_phone: last10,
          reward_amount: 0,
          status: 'pending',
        },
      ],
      { onConflict: 'referred_user_id', ignoreDuplicates: true }
    );

    matchedUser = insertedUser;
    signupCreatedNewRow = true;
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
  const transientAuthPassword = Array.from(bridgeSecretBytes, (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');

  let authUserId: string | null = matchedUser.auth_user_id
    ? String(matchedUser.auth_user_id)
    : null;

  const rollbackNewSignupIfNeeded = async () => {
    if (signupCreatedNewRow && matchedUser?.id) {
      await serviceClient
        .from('referrals')
        .delete()
        .eq('referred_user_id', `FV-${matchedUser.id}`);
      await serviceClient.from('fundora_users').delete().eq('id', matchedUser.id);
    }
  };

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
        await rollbackNewSignupIfNeeded();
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
    await rollbackNewSignupIfNeeded();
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
      referral_code: matchedUser.referral_code || null,
      referred_by: matchedUser.referred_by || null,
      is_root_user: Boolean(matchedUser.is_root_user),
      referral_status: matchedUser.referral_status || 'active',
    },
  });
});
