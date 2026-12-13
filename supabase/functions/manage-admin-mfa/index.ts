import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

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
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = atob(padded);
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveAuthUserId(
  serviceClient: ReturnType<typeof createClient>,
  adminRow: Record<string, unknown>
): Promise<string | null> {
  const rowId = String(adminRow.id || '').trim();
  const rowEmail = String(adminRow.identifier || '').toLowerCase().trim();
  if (!UUID_RE.test(rowId)) {
    return null;
  }

  const { data: userRes, error: userErr } = await serviceClient.auth.admin.getUserById(rowId);
  if (userErr || !userRes?.user) {
    return null;
  }

  const authEmail = String(userRes.user.email || '').toLowerCase().trim();
  if (rowEmail && authEmail && rowEmail !== authEmail) {
    return null;
  }
  return userRes.user.id;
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

  // Enforce AAL2 on the caller JWT
  const jwtClaims = decodeJwtPayload(jwt);
  const jwtAal = String(jwtClaims?.aal || '').toLowerCase();
  const { data: aalCheck } = await callerClient.auth.mfa.getAuthenticatorAssuranceLevel(jwt);
  const verifiedAal = aalCheck?.currentLevel || jwtAal;
  if (verifiedAal !== 'aal2') {
    return jsonResponse(
      { error: 'Forbidden: AAL2 Authenticator verification is required for MFA administration.' },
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

  // Verify caller is an active Super Admin strictly linked by id = auth.uid() (no email-only or app_metadata bypass)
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
      String(callerAdminRow.role || '').toLowerCase() === 'super_admin'
    ) {
      isSuperAdmin = true;
    }
  }

  if (!isSuperAdmin || explicitlyDisabled) {
    return jsonResponse(
      { error: 'Forbidden: Only active AAL2-verified Super Admins can manage Admin MFA settings.' },
      403
    );
  }

  let payload: {
    action?: 'status' | 'reset_mfa';
    admin_id?: string;
    admin_ids?: string[];
  };

  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
  }

  const action = payload.action;
  if (action !== 'status' && action !== 'reset_mfa') {
    return jsonResponse({ error: 'Invalid action. Expected "status" or "reset_mfa".' }, 400);
  }

  if (action === 'status') {
    const { data: adminRows, error: listErr } = await serviceClient
      .from('admin_users')
      .select('id, identifier, role')
      .order('created_at', { ascending: false });

    if (listErr) {
      return jsonResponse({ error: `Failed loading admin accounts: ${listErr.message}` }, 500);
    }

    const filterIds = Array.isArray(payload.admin_ids) ? new Set(payload.admin_ids) : null;
    const rows = (adminRows || []).filter(
      (r: Record<string, unknown>) => !filterIds || filterIds.has(String(r.id))
    );

    const statuses: Record<string, unknown> = {};
    for (const row of rows as Record<string, unknown>[]) {
      const adminId = String(row.id);
      const authUserId = await resolveAuthUserId(serviceClient, row);
      if (!authUserId) {
        statuses[adminId] = {
          userId: '',
          hasVerifiedTotp: false,
          verifiedTotpCount: 0,
          unverifiedCount: 0,
          factors: [],
        };
        continue;
      }

      const { data: factorRes, error: factorErr } = await serviceClient.auth.admin.mfa.listFactors({
        userId: authUserId,
      });

      if (factorErr || !factorRes?.factors) {
        statuses[adminId] = {
          userId: authUserId,
          hasVerifiedTotp: false,
          verifiedTotpCount: 0,
          unverifiedCount: 0,
          factors: [],
        };
        continue;
      }

      const safeFactors = factorRes.factors.map(f => ({
        id: f.id,
        friendlyName: f.friendly_name || 'Authenticator App',
        factorType: f.factor_type,
        status: f.status === 'verified' ? 'verified' : 'unverified',
        createdAt: f.created_at,
        updatedAt: f.updated_at,
      }));
      const verifiedTotpCount = safeFactors.filter(
        f => f.factorType === 'totp' && f.status === 'verified'
      ).length;
      const unverifiedCount = safeFactors.filter(f => f.status === 'unverified').length;

      statuses[adminId] = {
        userId: authUserId,
        hasVerifiedTotp: verifiedTotpCount > 0,
        verifiedTotpCount,
        unverifiedCount,
        factors: safeFactors,
      };
    }

    return jsonResponse({ statuses });
  }

  // action === 'reset_mfa'
  const targetAdminId = String(payload.admin_id || '').trim();
  if (!targetAdminId) {
    return jsonResponse({ error: 'target admin_id is required.' }, 400);
  }

  const { data: targetAdmin, error: targetErr } = await serviceClient
    .from('admin_users')
    .select('id, identifier, role, full_name')
    .eq('id', targetAdminId)
    .maybeSingle();

  if (targetErr || !targetAdmin) {
    return jsonResponse({ error: targetErr?.message || 'Target admin account not found.' }, 404);
  }

  const targetRow = targetAdmin as Record<string, unknown>;
  const targetEmail = String(targetRow.identifier || '').toLowerCase().trim();
  const targetRole = String(targetRow.role || 'admin').toLowerCase();

  if (
    targetRole === 'super_admin' ||
    String(targetRow.id || '').trim() === 'a2163b72-9f0a-4352-9472-b574858e500e'
  ) {
    return jsonResponse(
      {
        error:
          'Security Guard: Super Admin MFA factors cannot be reset remotely via Sub-Admin reset.',
      },
      403
    );
  }

  const targetAuthUserId = await resolveAuthUserId(serviceClient, targetRow);
  if (!targetAuthUserId) {
    return jsonResponse(
      { error: `Could not resolve Supabase Auth user ID for ${targetEmail || targetAdminId}.` },
      404
    );
  }

  if (targetAuthUserId === callerData.user.id) {
    return jsonResponse(
      { error: 'Use Security Settings to replace your own Authenticator factor safely.' },
      400
    );
  }

  const { data: listedFactors, error: listFactorErr } =
    await serviceClient.auth.admin.mfa.listFactors({
      userId: targetAuthUserId,
    });

  if (listFactorErr) {
    return jsonResponse(
      { error: `Failed reading target MFA factors: ${listFactorErr.message}` },
      500
    );
  }

  const factors = listedFactors?.factors || [];
  let deletedCount = 0;
  for (const factor of factors) {
    const { error: delErr } = await serviceClient.auth.admin.mfa.deleteFactor({
      id: factor.id,
      userId: targetAuthUserId,
    });
    if (delErr) {
      return jsonResponse(
        { error: `Failed removing factor ${factor.id}: ${delErr.message}` },
        500
      );
    }
    deletedCount += 1;
  }

  return jsonResponse({
    reset: true,
    target_email: targetEmail,
    target_user_id: targetAuthUserId,
    deleted_factors: deletedCount,
    message:
      deletedCount > 0
        ? `Removed ${deletedCount} MFA factor(s) for ${targetEmail}. They will be required to enroll a fresh Authenticator app on their next sign-in.`
        : `No MFA factors were enrolled for ${targetEmail}. They will enroll an Authenticator app on their next sign-in.`,
  });
});
