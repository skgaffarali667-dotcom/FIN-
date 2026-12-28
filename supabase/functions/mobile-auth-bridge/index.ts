import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import * as bcrypt from 'https://deno.land/x/bcrypt@v0.4.1/mod.ts';

/**
 * FINVOYAGE Server-Side Mobile Auth & Optional Referral Registration Bridge
 * (`mobile-auth-bridge`)
 * ============================================================================
 * Purpose:
 *   1. Allows Android APK & website users in `public.fundora_users`
 *      (`mobile` + `password_hash`) to obtain a verified Supabase Auth JWT session
 *      without altering `id`, `mobile`, `password_hash`, `wallet_balance`,
 *      `total_earning`, or existing `referred_by` / `is_legacy_user` history.
 *   2. Supports `mode === 'signup'` with STRICTLY OPTIONAL referral & email:
 *      - Required: `full_name` (min 2 chars), `mobile` (10 digits), `password` (6–128 chars)
 *      - Optional: `email` (validated if provided, stored in Auth `user_metadata.contact_email`;
 *                  does NOT require email confirmation and does NOT invent a `fundora_users.email` column)
 *      - Optional: `referral_code` / `referral_number` / `referred_by`
 *        * Empty/omitted -> skips referral RPC completely; creates normal user with no referrer
 *          and NO `public.referrals` row (never assigns a fake or default sponsor code)
 *        * Non-empty -> resolves strictly via canonical `public.resolve_valid_referrer(p_referral_code)`
 *          (never `resolve_reference`); rejects invalid, inactive, disabled, or self-referring codes
 *          BEFORE creating any account
 *   3. Security & reliability safeguards:
 *      - Explicit CORS origin allowlist (native Android clients without Origin are allowed)
 *      - Password-first verification on login (no account-status enumeration)
 *      - Protects `public.admin_users` Auth identities from being overwritten or hijacked
 *      - Full rollback on signup failure (`public.referrals` + `public.fundora_users` + new Auth user)
 *      - Never exposes `password_hash` or `SUPABASE_SERVICE_ROLE_KEY`
 * ============================================================================
 */

const ALLOWED_ORIGINS = new Set([
  'https://finvoyage.xyz',
  'https://www.finvoyage.xyz',
  'https://fin-two-lac.vercel.app',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') || '';
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...buildCorsHeaders(req), 'Content-Type': 'application/json' },
  });
}

function digitsOnly(raw: string): string {
  return raw.replace(/\D/g, '');
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_PASSWORD_LENGTH = 128;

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
): Promise<{
  id: string;
  email?: string | null;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
} | null> {
  const target = email.toLowerCase().trim();
  let page = 1;
  const perPage = 1000;
  while (true) {
    const { data, error } = await serviceClient.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error(`Auth user lookup failed: ${error.message}`);
    const users = Array.isArray(data?.users) ? data.users : [];
    const match = users.find(
      (u: { id?: string; email?: string | null }) => (u.email || '').toLowerCase().trim() === target
    );
    if (match?.id) {
      return {
        id: match.id,
        email: match.email,
        app_metadata: (match.app_metadata || {}) as Record<string, unknown>,
        user_metadata: (match.user_metadata || {}) as Record<string, unknown>,
      };
    }
    if (users.length < perPage) return null;
    page += 1;
  }
}

async function isProtectedAdminAuthUser(
  serviceClient: ReturnType<typeof createClient>,
  authUserId: string
): Promise<boolean> {
  const { data, error } = await serviceClient
    .from('admin_users')
    .select('id')
    .eq('auth_user_id', authUserId)
    .limit(1);
  if (error) {
    // Fail closed: if we cannot confirm safety, refuse to mutate the Auth identity.
    return true;
  }
  return Array.isArray(data) && data.length > 0;
}

async function findFundoraUserByMobile(
  serviceClient: ReturnType<typeof createClient>,
  last10: string
): Promise<{ user: Record<string, unknown> | undefined; errorMessage?: string }> {
  const selectCols =
    'id, mobile, full_name, password_hash, is_active, is_blocked, is_deactivated, auth_user_id, role, referral_code, referred_by, is_root_user, referral_status';

  // Stage 1: Exact and suffix match (avoids truncation when many numbers share last 4 digits)
  const { data: exactCandidates, error: exactErr } = await serviceClient
    .from('fundora_users')
    .select(selectCols)
    .or(`mobile.eq.${last10},mobile.ilike.%${last10}`)
    .limit(10);

  if (exactErr) {
    return { user: undefined, errorMessage: exactErr.message };
  }

  const exactMatch = (exactCandidates || []).find((row) => {
    const rowDigits = digitsOnly(String((row as { mobile?: string }).mobile || ''));
    return rowDigits.slice(-10) === last10;
  }) as Record<string, unknown> | undefined;

  if (exactMatch) {
    return { user: exactMatch };
  }

  // Stage 2: Legacy formatted numbers (e.g. spaces/hyphens inside the number) matched by last 4 digits
  const last4 = last10.slice(-4);
  const { data: formattedCandidates, error: fmtErr } = await serviceClient
    .from('fundora_users')
    .select(selectCols)
    .ilike('mobile', `%${last4}%`)
    .limit(200);

  if (fmtErr) {
    return { user: undefined, errorMessage: fmtErr.message };
  }

  const formattedMatch = (formattedCandidates || []).find((row) => {
    const rowDigits = digitsOnly(String((row as { mobile?: string }).mobile || ''));
    return rowDigits.slice(-10) === last10;
  }) as Record<string, unknown> | undefined;

  return { user: formattedMatch };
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
): Promise<{
  sponsor: ResolvedSponsor | null;
  errorReason?: string;
  errorCode?: string;
  httpStatus?: number;
}> {
  const sanitized = rawCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!sanitized || sanitized.length < 3 || sanitized.length > 32) {
    return {
      sponsor: null,
      errorReason: 'Invalid referral code format. Leave blank if you do not have one.',
      errorCode: 'INVALID_REFERRAL',
      httpStatus: 400,
    };
  }

  // 1. Canonical RPC lookup (`public.resolve_valid_referrer(p_referral_code)`)
  const { data: rpcRows, error: rpcErr } = await serviceClient.rpc('resolve_valid_referrer', {
    p_referral_code: sanitized,
  });

  if (!rpcErr) {
    const rows = Array.isArray(rpcRows) ? rpcRows : rpcRows ? [rpcRows] : [];
    const first = rows[0] as Record<string, unknown> | undefined;
    if (!first || !first.referrer_user_id) {
      return {
        sponsor: null,
        errorReason: 'Invalid or inactive referral code. Leave it blank to register without one.',
        errorCode: 'INVALID_REFERRAL',
        httpStatus: 400,
      };
    }

    const referralStatus = String(first.referral_status || 'active').toLowerCase().trim();
    if (referralStatus !== 'active') {
      return {
        sponsor: null,
        errorReason: 'This referral code is disabled or belongs to an inactive sponsor account.',
        errorCode: 'REFERRAL_DISABLED',
        httpStatus: 403,
      };
    }

    return {
      sponsor: {
        id: first.referrer_user_id as number | string,
        mobile: String(first.referrer_mobile || ''),
        full_name: String(first.referrer_name || 'FINVOYAGE Member'),
        canonical_code:
          String(first.canonical_code || '').trim().toUpperCase() || `FV-${first.referrer_user_id}`,
        is_active: true,
        is_blocked: false,
        is_deactivated: false,
        referral_status: referralStatus,
      },
    };
  }

  // 2. If RPC is missing from schema cache (PGRST202 / 42883), fail safely with clear guidance
  const rpcMsg = `${rpcErr.code || ''} ${rpcErr.message || ''}`;
  if (/PGRST202|42883|does not exist|schema cache/i.test(rpcMsg)) {
    return {
      sponsor: null,
      errorReason:
        'Referral verification service (resolve_valid_referrer) is not deployed yet. Leave the referral code blank to register without one, or contact Admin.',
      errorCode: 'REFERRAL_RPC_MISSING',
      httpStatus: 503,
    };
  }

  return {
    sponsor: null,
    errorReason: `Sponsor verification failed: ${rpcErr.message}`,
    errorCode: 'REFERRAL_LOOKUP_FAILED',
    httpStatus: 500,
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
    return new Response('ok', { headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Method not allowed' }, 405);
  }

  const origin = req.headers.get('Origin') || '';
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return jsonResponse(req, { error: 'Origin not allowed.' }, 403);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return jsonResponse(req, { error: 'Edge Function environment variables missing.' }, 500);
  }

  let body: {
    mode?: 'login' | 'signup';
    mobile?: string;
    password?: string;
    full_name?: string;
    email?: string | null;
    referred_by?: string | null;
    referral_code?: string | null;
    referral_number?: string | null;
  };
  try {
    body = await req.json();
  } catch {
    return jsonResponse(req, { error: 'Invalid JSON payload.' }, 400);
  }

  const mode = body.mode === 'signup' ? 'signup' : 'login';
  const rawMobile = String(body.mobile || '').trim();
  const plainPassword = String(body.password || '');
  const cleanDigits = digitsOnly(rawMobile);
  const last10 = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;

  const clientIp = (req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  if (isRateLimited(`${mode}:${clientIp}:${last10 || 'anon'}`)) {
    return jsonResponse(
      req,
      { error: 'Too many requests. Please wait a minute and try again.' },
      429
    );
  }

  if (!/^\d{10}$/.test(last10) || !plainPassword) {
    return jsonResponse(
      req,
      { error: 'Valid 10-digit mobile number and password are required.' },
      400
    );
  }

  if (plainPassword.length > MAX_PASSWORD_LENGTH) {
    return jsonResponse(
      req,
      { error: `Password must not exceed ${MAX_PASSWORD_LENGTH} characters.` },
      400
    );
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  // Locate existing user in public.fundora_users using sanitized numeric digits only
  const { user: initialMatchedUser, errorMessage: lookupErrMsg } = await findFundoraUserByMobile(
    serviceClient,
    last10
  );

  if (lookupErrMsg) {
    return jsonResponse(req, { error: `User lookup failed: ${lookupErrMsg}` }, 500);
  }

  let matchedUser = initialMatchedUser;
  let signupCreatedNewRow = false;
  let signupInsertedReferralRow = false;
  let signupCreatedAuthUserId: string | null = null;
  let optionalContactEmail: string | null = null;

  if (mode === 'signup') {
    if (matchedUser) {
      return jsonResponse(
        req,
        { error: 'An account with this mobile number already exists.', code: 'DUPLICATE_MOBILE' },
        409
      );
    }

    const cleanName = String(body.full_name || '').trim().slice(0, 120);
    if (cleanName.length < 2) {
      return jsonResponse(req, { error: 'Full name (at least 2 characters) is required.' }, 400);
    }

    if (plainPassword.length < 6) {
      return jsonResponse(req, { error: 'Password must be at least 6 characters.' }, 400);
    }

    // Optional email: validate only if provided; stored in Auth user_metadata.contact_email
    const rawEmail =
      body.email === null || body.email === undefined ? '' : String(body.email).trim().toLowerCase();
    if (rawEmail) {
      if (rawEmail.length > 254 || !EMAIL_PATTERN.test(rawEmail)) {
        return jsonResponse(
          req,
          { error: 'Please enter a valid email address or leave it blank.', code: 'INVALID_EMAIL' },
          400
        );
      }
      optionalContactEmail = rawEmail;
    }

    // STRICTLY OPTIONAL Referral Code:
    // - If blank/null/missing: skip referral RPC completely; register normally with NO referrer.
    // - If non-empty: verify strictly via canonical `resolve_valid_referrer` before creating any account.
    const rawReferralCandidate = body.referral_code ?? body.referral_number ?? body.referred_by ?? '';
    const submittedReferral = String(rawReferralCandidate || '').trim();
    let verifiedSponsor: ResolvedSponsor | null = null;

    if (submittedReferral.length > 0) {
      const sponsorCheck = await resolveSponsorByReferralNumber(serviceClient, submittedReferral);
      if (!sponsorCheck.sponsor) {
        return jsonResponse(
          req,
          {
            error: sponsorCheck.errorReason || 'Invalid or inactive referral code.',
            code: sponsorCheck.errorCode || 'INVALID_REFERRAL',
          },
          sponsorCheck.httpStatus || 400
        );
      }

      const sponsorDigits = digitsOnly(sponsorCheck.sponsor.mobile).slice(-10);
      if (sponsorDigits && sponsorDigits === last10) {
        return jsonResponse(
          req,
          {
            error: 'Self-referral is not allowed.',
            code: 'SELF_REFERRAL_BLOCKED',
          },
          400
        );
      }

      verifiedSponsor = sponsorCheck.sponsor;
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
            referred_by: verifiedSponsor ? verifiedSponsor.canonical_code : null,
            referred_by_user_id: verifiedSponsor ? verifiedSponsor.id : null,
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
      if (
        insertErr?.code === '23505' &&
        /referral_code|Referral Number/i.test(insertErr.message || '')
      ) {
        continue;
      }
      break;
    }

    if (!insertedUser) {
      const msg = lastInsertErr?.message || 'Unable to create profile.';
      const status = lastInsertErr?.code === '23505' || /duplicate/i.test(msg) ? 409 : 400;
      return jsonResponse(req, { error: `Account registration failed: ${msg}` }, status);
    }

    // Record referral ledger row ONLY when a valid sponsor was verified
    if (verifiedSponsor) {
      const { error: refLedgerErr } = await serviceClient.from('referrals').upsert(
        [
          {
            referrer_id: `FV-${verifiedSponsor.id}`,
            referrer_name: verifiedSponsor.full_name,
            referrer_phone: verifiedSponsor.mobile,
            referred_user_id: `FV-${insertedUser.id}`,
            referred_user_name: cleanName,
            referred_user_phone: last10,
            reward_amount: 0,
            status: 'pending',
          },
        ],
        { onConflict: 'referred_user_id', ignoreDuplicates: true }
      );

      if (refLedgerErr) {
        await serviceClient.from('fundora_users').delete().eq('id', insertedUser.id);
        return jsonResponse(
          req,
          { error: `Referral record creation failed: ${refLedgerErr.message}` },
          500
        );
      }
      signupInsertedReferralRow = true;
    }

    matchedUser = insertedUser;
    signupCreatedNewRow = true;
  } else {
    if (!matchedUser) {
      return jsonResponse(req, { error: 'Invalid mobile number or password.' }, 401);
    }

    // Verify password BEFORE exposing account status (prevents account-status enumeration)
    const passwordValid = await verifyStoredPassword(
      plainPassword,
      String(matchedUser.password_hash || '')
    );
    if (!passwordValid) {
      return jsonResponse(req, { error: 'Invalid mobile number or password.' }, 401);
    }

    if (
      matchedUser.is_active === false ||
      matchedUser.is_blocked === true ||
      matchedUser.is_deactivated === true
    ) {
      return jsonResponse(
        req,
        { error: 'Account is suspended or deactivated. Contact FINVOYAGE Support.' },
        403
      );
    }
  }

  const authEmail = `u_${last10}@auth.finvoyage.in`;
  // Unpredictable per-login Auth credential strictly for server-side JWT minting;
  // fundora_users.password_hash is NEVER overwritten or exposed.
  const bridgeSecretBytes = new Uint8Array(24);
  crypto.getRandomValues(bridgeSecretBytes);
  const transientAuthPassword = Array.from(bridgeSecretBytes, (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');

  let authUserId: string | null = matchedUser.auth_user_id
    ? String(matchedUser.auth_user_id)
    : null;

  const rollbackNewSignupIfNeeded = async () => {
    if (!signupCreatedNewRow) return;
    if (signupInsertedReferralRow && matchedUser?.id) {
      await serviceClient
        .from('referrals')
        .delete()
        .eq('referred_user_id', `FV-${matchedUser.id}`);
    }
    if (matchedUser?.id) {
      await serviceClient.from('fundora_users').delete().eq('id', matchedUser.id);
    }
    if (signupCreatedAuthUserId) {
      await serviceClient.auth.admin.deleteUser(signupCreatedAuthUserId);
    }
  };

  if (authUserId) {
    if (await isProtectedAdminAuthUser(serviceClient, authUserId)) {
      await rollbackNewSignupIfNeeded();
      return jsonResponse(
        req,
        { error: 'This mobile identity cannot be used via the member auth bridge.' },
        403
      );
    }
    const { data: authById, error: getErr } = await serviceClient.auth.admin.getUserById(authUserId);
    if (getErr || !authById?.user) {
      authUserId = null;
    } else {
      const { error: updErr } = await serviceClient.auth.admin.updateUserById(authUserId, {
        password: transientAuthPassword,
        email_confirm: true,
      });
      if (updErr) {
        await rollbackNewSignupIfNeeded();
        return jsonResponse(req, { error: 'Failed refreshing Auth session identity.' }, 500);
      }
    }
  }

  if (!authUserId) {
    const existingByEmail = await findAuthUserByEmail(serviceClient, authEmail);
    if (existingByEmail) {
      if (await isProtectedAdminAuthUser(serviceClient, existingByEmail.id)) {
        await rollbackNewSignupIfNeeded();
        return jsonResponse(
          req,
          { error: 'This mobile identity cannot be used via the member auth bridge.' },
          403
        );
      }
      const linkedFundoraId =
        existingByEmail.app_metadata?.fundora_user_id ??
        existingByEmail.user_metadata?.fundora_user_id;
      if (
        linkedFundoraId !== undefined &&
        linkedFundoraId !== null &&
        String(linkedFundoraId) !== String(matchedUser.id)
      ) {
        await rollbackNewSignupIfNeeded();
        return jsonResponse(req, { error: 'Auth identity ownership conflict.' }, 409);
      }
      authUserId = existingByEmail.id;
      const { error: updErr } = await serviceClient.auth.admin.updateUserById(authUserId, {
        password: transientAuthPassword,
        email_confirm: true,
      });
      if (updErr) {
        await rollbackNewSignupIfNeeded();
        return jsonResponse(req, { error: 'Failed updating existing Auth identity.' }, 500);
      }
    } else {
      const userMetadata: Record<string, unknown> = {
        fundora_user_id: matchedUser.id,
        mobile_last10: last10,
        full_name: matchedUser.full_name || 'FINVOYAGE Member',
      };
      if (optionalContactEmail) {
        userMetadata.contact_email = optionalContactEmail;
      }

      const { data: created, error: createErr } = await serviceClient.auth.admin.createUser({
        email: authEmail,
        password: transientAuthPassword,
        email_confirm: true,
        user_metadata: userMetadata,
        app_metadata: { role: 'user', fundora_user_id: matchedUser.id },
      });
      if (createErr || !created?.user?.id) {
        await rollbackNewSignupIfNeeded();
        return jsonResponse(
          req,
          { error: `Failed initializing Auth identity: ${createErr?.message || 'Unknown error'}` },
          500
        );
      }
      authUserId = created.user.id;
      signupCreatedAuthUserId = created.user.id;
    }
  }

  // Link fundora_users.auth_user_id atomically ONLY if currently NULL (handles concurrent logins)
  if (!matchedUser.auth_user_id && authUserId) {
    const { data: linkedRow } = await serviceClient
      .from('fundora_users')
      .update({
        auth_user_id: authUserId,
        last_login_at: new Date().toISOString(),
        last_active_at: new Date().toISOString(),
      })
      .eq('id', matchedUser.id)
      .is('auth_user_id', null)
      .select('auth_user_id')
      .maybeSingle();

    if (!linkedRow?.auth_user_id) {
      const { data: reRead } = await serviceClient
        .from('fundora_users')
        .select('auth_user_id')
        .eq('id', matchedUser.id)
        .maybeSingle();
      if (reRead?.auth_user_id && String(reRead.auth_user_id) !== authUserId) {
        await rollbackNewSignupIfNeeded();
        return jsonResponse(
          req,
          { error: 'Concurrent login updated this account. Please retry.' },
          409
        );
      }
    }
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
      req,
      { error: `Session issuance failed: ${signInErr?.message || 'No session returned'}` },
      500
    );
  }

  return jsonResponse(req, {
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
      contact_email: optionalContactEmail,
    },
  });
});
