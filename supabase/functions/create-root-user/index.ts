import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import * as bcrypt from 'https://deno.land/x/bcrypt@v0.4.1/mod.ts';

/**
 * FINVOYAGE Super Admin Root User & Hierarchy Governance (`create-root-user`)
 * ============================================================================
 * Security Rules:
 *   - Strictly verifies caller Supabase Auth JWT, verified email, AAL2 TOTP MFA,
 *     and active `role = 'super_admin'` row in `public.admin_users` (id = auth.uid()).
 *   - Rejects anonymous callers, regular users, Sub-Admins, and AAL1 sessions with 401/403.
 *   - Enforces strict Origin CORS allowlist (never wildcard `*`).
 *   - Creates Root Users (`is_root_user = true`, `referred_by = NULL`,
 *     `referred_by_user_id = NULL`) with unique sequential `FV100001+` Referral Number.
 *   - Never alters Super Admin account, never exposes `password_hash` or service keys.
 * ============================================================================
 */

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://fin-two-lac.vercel.app',
  'https://finvoyage.xyz',
  'https://www.finvoyage.xyz',
  'https://update.finvoyage.in',
  'https://www.update.finvoyage.in',
  'https://finvoyage.in',
  'https://www.finvoyage.in',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = (req.headers.get('Origin') || '').trim();
  const extraOrigins = (Deno.env.get('ADMIN_ALLOWED_ORIGINS') || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const isTrusted =
    DEFAULT_ALLOWED_ORIGINS.has(origin) ||
    extraOrigins.includes(origin) ||
    /^https:\/\/[a-z0-9-]+\.scf\.usercontent\.goog$/i.test(origin);

  return {
    'Access-Control-Allow-Origin': isTrusted ? origin : 'https://fin-two-lac.vercel.app',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    return JSON.parse(atob(padded)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function digitsOnly(raw: string): string {
  return raw.replace(/\D/g, '');
}

function generateStrongTemporaryPassword(length = 14): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

async function allocateReferralCode(
  serviceClient: ReturnType<typeof createClient>
): Promise<string> {
  const { data: rpcCode, error: rpcErr } = await serviceClient.rpc(
    'generate_unique_referral_code'
  );
  if (!rpcErr && typeof rpcCode === 'string' && rpcCode.trim()) {
    return rpcCode.trim().toUpperCase();
  }

  // Fallback sequence scan if Migration 13 RPC is pending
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
    const match = code.match(/^FV(\d{6,12})$/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }

  let candidateNum = maxNum + 1;
  while (used.has(`FV${candidateNum}`)) {
    candidateNum += 1;
  }
  return `FV${candidateNum}`;
}

async function findAuthUserByEmail(
  serviceClient: ReturnType<typeof createClient>,
  cleanEmail: string
): Promise<{ id: string; email?: string | null } | null> {
  let page = 1;
  const perPage = 1000;
  while (true) {
    const { data: listRes, error: listErr } = await serviceClient.auth.admin.listUsers({
      page,
      perPage,
    });
    if (listErr) {
      throw new Error(`Failed querying Auth users: ${listErr.message}`);
    }
    const users = Array.isArray(listRes?.users) ? listRes.users : [];
    const match = users.find(
      (u: { id?: string; email?: string | null }) =>
        (u.email || '').toLowerCase().trim() === cleanEmail.toLowerCase().trim()
    );
    if (match?.id) return { id: match.id, email: match.email };
    if (users.length < perPage) return null;
    page += 1;
  }
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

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
    return jsonResponse({ error: 'Supabase Edge Function environment is incomplete.' }, 500);
  }

  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Missing Bearer authorization header.' }, 401);
  }
  const jwt = authHeader.slice('Bearer '.length).trim();

  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  const { data: callerData, error: callerErr } = await callerClient.auth.getUser();
  if (callerErr || !callerData?.user) {
    return jsonResponse({ error: 'Invalid or expired caller JWT.' }, 401);
  }

  const jwtClaims = decodeJwtPayload(jwt);
  const jwtAal = String(jwtClaims?.aal || '').toLowerCase();
  const { data: aalCheck } = await callerClient.auth.mfa.getAuthenticatorAssuranceLevel(jwt);
  const verifiedAal = aalCheck?.currentLevel || jwtAal;
  if (verifiedAal !== 'aal2') {
    return jsonResponse(
      { error: 'Forbidden: AAL2 Authenticator verification is required for Root User & hierarchy controls.' },
      403
    );
  }

  const callerEmail = (callerData.user.email || '').toLowerCase().trim();
  const callerEmailVerified = Boolean(
    callerData.user.email_confirmed_at || callerData.user.confirmed_at
  );
  if (!callerEmail || !callerEmailVerified) {
    return jsonResponse(
      { error: 'Forbidden: Verified Supabase Auth email identity is required.' },
      403
    );
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  // Strict server-side Super Admin authorization bound by id = auth.uid()
  let isSuperAdmin = false;
  let explicitlyDisabled = false;

  const { data: callerAdminRow } = await serviceClient
    .from('admin_users')
    .select('id, identifier, role, is_active')
    .eq('id', callerData.user.id)
    .maybeSingle();

  if (callerAdminRow) {
    const rowIdentifier = String(callerAdminRow.identifier || '').toLowerCase().trim();
    if (callerAdminRow.is_active === false) {
      explicitlyDisabled = true;
    } else if (
      rowIdentifier === callerEmail &&
      String(callerAdminRow.role || '').toLowerCase().trim() === 'super_admin'
    ) {
      isSuperAdmin = true;
    }
  }

  if (!isSuperAdmin || explicitlyDisabled) {
    return jsonResponse(
      { error: 'Forbidden: Only the active verified Super Admin can manage Root Users and referral sponsors.' },
      403
    );
  }

  let body: {
    action?: 'create_root_user' | 'assign_sponsor' | 'toggle_referral_status';
    full_name?: string;
    mobile?: string;
    initial_password?: string;
    referral_status?: 'active' | 'disabled';
    target_user_id?: string | number;
    sponsor_referral_code?: string;
    reason?: string;
  };

  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
  }

  const action = body.action || 'create_root_user';

  // Action: Super Admin Sponsor Reassignment (Audited + Cycle-Safe)
  if (action === 'assign_sponsor') {
    const rawTarget = String(body.target_user_id || '').trim().replace(/^FV-/i, '');
    const sponsorCode = String(body.sponsor_referral_code || '').trim().toUpperCase();
    const reason = String(body.reason || 'Sponsor assignment by Super Admin').trim().slice(0, 250);

    if (!/^\d+$/.test(rawTarget)) {
      return jsonResponse({ error: 'Valid numeric target_user_id is required.' }, 400);
    }
    if (!sponsorCode) {
      return jsonResponse({ error: 'Target sponsor Referral Number is required.' }, 400);
    }

    const { data: rpcRes, error: rpcErr } = await serviceClient.rpc('admin_assign_user_sponsor', {
      p_target_user_id: Number(rawTarget),
      p_sponsor_referral_code: sponsorCode,
      p_reason: reason,
    });

    if (rpcErr) {
      const msg = rpcErr.message || 'Sponsor assignment failed.';
      const status = /cycle|self-referral|disabled|invalid|not found/i.test(msg) ? 400 : 500;
      return jsonResponse({ error: msg }, status);
    }

    return jsonResponse({ updated: true, assignment: rpcRes });
  }

  // Action: Super Admin Toggle Referral Code Active / Disabled
  if (action === 'toggle_referral_status') {
    const rawTarget = String(body.target_user_id || '').trim().replace(/^FV-/i, '');
    const nextStatus = body.referral_status === 'disabled' ? 'disabled' : 'active';

    if (!/^\d+$/.test(rawTarget)) {
      return jsonResponse({ error: 'Valid numeric target_user_id is required.' }, 400);
    }

    const { data: beforeRow, error: fetchErr } = await serviceClient
      .from('fundora_users')
      .select('id, full_name, referral_code, referral_status')
      .eq('id', Number(rawTarget))
      .maybeSingle();

    if (fetchErr || !beforeRow) {
      return jsonResponse({ error: 'Target user not found.' }, 404);
    }

    const { error: updateErr } = await serviceClient
      .from('fundora_users')
      .update({
        referral_status: nextStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', Number(rawTarget));

    if (updateErr) {
      return jsonResponse({ error: `Failed updating referral status: ${updateErr.message}` }, 500);
    }

    await serviceClient.from('admin_activity_logs').insert([
      {
        admin_email: callerEmail,
        admin_role: 'super_admin',
        action: 'toggle_referral_status',
        module: 'referrals',
        target_id: `FV-${beforeRow.id}`,
        details: `Set referral status of ${beforeRow.referral_code || `FV-${beforeRow.id}`} to ${nextStatus}`,
        before_data: { referral_status: beforeRow.referral_status ?? 'active' },
        after_data: { referral_status: nextStatus },
        result: 'success',
      },
    ]);

    return jsonResponse({
      updated: true,
      user_id: beforeRow.id,
      referral_code: beforeRow.referral_code,
      referral_status: nextStatus,
    });
  }

  // Default Action: Create Root User (is_root_user = true, referred_by = NULL)
  const cleanName = String(body.full_name || '').trim().slice(0, 120);
  const rawMobile = String(body.mobile || '').trim();
  const cleanDigits = digitsOnly(rawMobile);
  const last10 = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;
  const providedPassword =
    typeof body.initial_password === 'string' ? body.initial_password.trim() : '';

  if (cleanName.length < 2) {
    return jsonResponse({ error: 'Full name (at least 2 characters) is required.' }, 400);
  }
  if (!/^\d{10}$/.test(last10)) {
    return jsonResponse({ error: 'Valid 10-digit mobile number is required.' }, 400);
  }
  if (providedPassword && providedPassword.length < 6) {
    return jsonResponse({ error: 'Initial password must be at least 6 characters.' }, 400);
  }

  const effectivePassword = providedPassword || generateStrongTemporaryPassword(14);

  // Check duplicate mobile safely using sanitized numeric digits only
  const last4 = last10.slice(-4);
  const { data: candidates, error: lookupErr } = await serviceClient
    .from('fundora_users')
    .select('id, mobile')
    .or(`mobile.eq.${last10},mobile.ilike.%${last10},mobile.ilike.%${last4}`)
    .limit(25);

  if (lookupErr) {
    return jsonResponse({ error: `Mobile uniqueness lookup failed: ${lookupErr.message}` }, 500);
  }

  const existingMobileMatch = (candidates || []).find((row) => {
    const rowDigits = digitsOnly(String((row as { mobile?: string }).mobile || ''));
    return rowDigits.slice(-10) === last10;
  });

  if (existingMobileMatch) {
    return jsonResponse(
      { error: 'An account with this mobile number already exists in public.fundora_users.' },
      409
    );
  }

  const passwordHash = await bcrypt.hash(effectivePassword);
  const nextStatus = body.referral_status === 'disabled' ? 'disabled' : 'active';
  const authEmail = `u_${last10}@auth.finvoyage.in`;

  let insertedUser: Record<string, unknown> | null = null;
  let lastInsertErr: { message?: string; code?: string } | null = null;

  // Retry loop on referral_code unique collision under concurrent root creation
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const candidateCode = await allocateReferralCode(serviceClient);
    const { data, error } = await serviceClient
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
          referral_code: candidateCode,
          referred_by: null,
          referred_by_user_id: null,
          is_root_user: true,
          is_legacy_user: false,
          referral_status: nextStatus,
        },
      ])
      .select(
        'id, mobile, full_name, role, wallet_balance, total_earning, is_active, is_blocked, is_deactivated, account_status, referral_code, referred_by, referred_by_user_id, is_root_user, is_legacy_user, referral_status, auth_user_id, created_at'
      )
      .single();

    if (!error && data) {
      insertedUser = data as Record<string, unknown>;
      lastInsertErr = null;
      break;
    }

    lastInsertErr = error;
    const msg = error?.message || '';
    if (error?.code === '23505' && /referral_code/i.test(msg)) {
      continue;
    }
    break;
  }

  if (!insertedUser) {
    const errMsg = lastInsertErr?.message || 'Unable to create root user.';
    const status =
      lastInsertErr?.code === '23505' || /duplicate/i.test(errMsg) ? 409 : 500;
    return jsonResponse({ error: `Root user creation failed: ${errMsg}` }, status);
  }

  // Provision / link Supabase Auth user for APK login compatibility
  let authUserId: string | null = null;
  let authCreated = false;

  try {
    const existingAuth = await findAuthUserByEmail(serviceClient, authEmail);
    if (existingAuth) {
      authUserId = existingAuth.id;
    } else {
      const { data: createdAuth, error: createAuthErr } =
        await serviceClient.auth.admin.createUser({
          email: authEmail,
          password: effectivePassword,
          email_confirm: true,
          user_metadata: {
            fundora_user_id: insertedUser.id,
            mobile_last10: last10,
            full_name: cleanName,
          },
          app_metadata: { role: 'user', fundora_user_id: insertedUser.id },
        });
      if (createAuthErr || !createdAuth?.user?.id) {
        throw new Error(createAuthErr?.message || 'Auth user creation failed');
      }
      authUserId = createdAuth.user.id;
      authCreated = true;
    }

    if (authUserId) {
      await serviceClient
        .from('fundora_users')
        .update({ auth_user_id: authUserId })
        .eq('id', insertedUser.id)
        .is('auth_user_id', null);
      insertedUser.auth_user_id = authUserId;
    }
  } catch (authErr) {
    // Roll back DB insert if Auth creation failed cleanly
    if (authCreated && authUserId) {
      try {
        await serviceClient.auth.admin.deleteUser(authUserId);
      } catch {
        // best-effort cleanup
      }
    }
    await serviceClient.from('fundora_users').delete().eq('id', insertedUser.id);
    return jsonResponse(
      {
        error: `Root user provisioning rolled back: ${
          authErr instanceof Error ? authErr.message : String(authErr)
        }`,
      },
      500
    );
  }

  await serviceClient.from('admin_activity_logs').insert([
    {
      admin_email: callerEmail,
      admin_role: 'super_admin',
      action: 'create_root_user',
      module: 'referrals',
      target_id: `FV-${insertedUser.id}`,
      details: `Created Root User ${cleanName} (${last10}) with Referral Number ${insertedUser.referral_code}`,
      after_data: {
        id: insertedUser.id,
        full_name: cleanName,
        mobile: last10,
        referral_code: insertedUser.referral_code,
        is_root_user: true,
        referral_status: nextStatus,
      },
      result: 'success',
    },
  ]);

  const { password_hash: _ph, password: _pw, ...safeUser } = insertedUser;

  return jsonResponse({
    user: safeUser,
    referral_code: safeUser.referral_code,
    generated_temporary_password: providedPassword ? undefined : effectivePassword,
  });
});
