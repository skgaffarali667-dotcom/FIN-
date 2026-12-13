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

const PROTECTED_SUPER_ADMIN_ID = 'a2163b72-9f0a-4352-9472-b574858e500e';
const PROTECTED_SUPER_ADMIN_EMAIL = 'skimraiali786@gmail.com';
const MAX_SUB_ADMINS = 10;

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

const PERMISSION_KEYS = [
  'dashboard',
  'users',
  'payments',
  'withdrawals',
  'wallets',
  'qr_upi',
  'bookings',
  'winners',
  'notifications',
  'campaigns',
  'referrals',
  'support',
  'reports',
  'apk_management',
  'settings',
  'sql_management',
] as const;

function buildExplicitSubAdminPermissions(
  raw?: Record<string, unknown>
): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const key of PERMISSION_KEYS) {
    result[key] = key === 'apk_management' ? false : raw?.[key] === true;
  }
  return result;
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
      throw new Error(`Failed querying existing Auth users: ${listErr.message}`);
    }
    const users = Array.isArray(listRes?.users) ? listRes.users : [];
    const match = users.find(
      (u: { id?: string; email?: string | null }) =>
        (u.email || '').toLowerCase().trim() === cleanEmail
    );
    if (match?.id) {
      return { id: match.id, email: match.email };
    }
    if (users.length < perPage) {
      return null;
    }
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

  // Enforce AAL2 Authenticator verification on caller session
  const jwtClaims = decodeJwtPayload(jwt);
  const jwtAal = String(jwtClaims?.aal || '').toLowerCase();
  const { data: aalCheck } = await callerClient.auth.mfa.getAuthenticatorAssuranceLevel(jwt);
  const verifiedAal = aalCheck?.currentLevel || jwtAal;
  if (verifiedAal !== 'aal2') {
    return jsonResponse(
      { error: 'Forbidden: AAL2 Authenticator verification is required to create Sub Admin accounts.' },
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

  // Verify caller is the active single Super Admin strictly linked by id = auth.uid()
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
      { error: 'Forbidden: Only the active verified Super Admin can provision Sub Admin accounts.' },
      403
    );
  }

  let payload: {
    email?: string;
    full_name?: string;
    role?: string;
    permissions?: Record<string, unknown>;
    initial_password?: string;
  };

  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
  }

  const rawRequestedRole = String(payload.role || 'sub_admin').trim().toLowerCase();
  if (rawRequestedRole === 'super_admin') {
    return jsonResponse(
      {
        error: 'Forbidden: Exactly one Super Admin is permitted. Creating a second Super Admin is prohibited.',
        code: 'SUPER_ADMIN_SINGLETON',
      },
      403
    );
  }
  if (rawRequestedRole !== 'sub_admin' && rawRequestedRole !== 'admin') {
    return jsonResponse(
      { error: `Invalid role "${rawRequestedRole}". Only sub_admin accounts can be provisioned.` },
      400
    );
  }

  // Canonical DB role for all new delegated admins
  const canonicalRole = 'sub_admin';

  const cleanEmail = String(payload.email || '').trim().toLowerCase();
  const fullName = String(payload.full_name || cleanEmail.split('@')[0] || 'Sub Administrator').trim();
  const initialPassword =
    typeof payload.initial_password === 'string' ? payload.initial_password.trim() : '';

  if (!cleanEmail || !cleanEmail.includes('@')) {
    return jsonResponse({ error: 'Valid Sub Admin email address is required.' }, 400);
  }

  if (cleanEmail === PROTECTED_SUPER_ADMIN_EMAIL) {
    return jsonResponse(
      { error: 'Conflict: Existing Super Admin email cannot be reused for Sub Admin creation.' },
      409
    );
  }

  if (initialPassword && initialPassword.length < 8) {
    return jsonResponse({ error: 'Initial password must be at least 8 characters.' }, 400);
  }

  // 1. Check existing Super Admin integrity and Sub-Admin count cap (10 max)
  //    BEFORE creating or mutating any Supabase Auth user.
  //    PostgreSQL BEFORE INSERT trigger with pg_advisory_xact_lock guarantees atomic
  //    concurrency safety across parallel calls; if a concurrent request hits 10 first,
  //    the newly created Auth user below is immediately rolled back.
  const { count: currentSubAdminCount, error: countErr } = await serviceClient
    .from('admin_users')
    .select('id', { count: 'exact', head: true })
    .in('role', ['sub_admin', 'admin']);

  if (countErr) {
    return jsonResponse(
      { error: `Failed checking Sub Admin capacity: ${countErr.message}` },
      500
    );
  }

  if ((currentSubAdminCount ?? 0) >= MAX_SUB_ADMINS) {
    return jsonResponse(
      {
        error: `Sub-Admin limit reached: Maximum ${MAX_SUB_ADMINS} Sub Admin accounts are allowed.`,
        code: 'SUB_ADMIN_LIMIT_EXCEEDED',
      },
      409
    );
  }

  // 2. Check public.admin_users for duplicate identifier BEFORE Auth mutation
  const { data: existingAdmin, error: existingAdminErr } = await serviceClient
    .from('admin_users')
    .select('id, role')
    .ilike('identifier', cleanEmail)
    .maybeSingle();

  if (existingAdminErr) {
    return jsonResponse(
      { error: `Failed checking existing admin records: ${existingAdminErr.message}` },
      500
    );
  }

  if (existingAdmin) {
    return jsonResponse(
      { error: `Admin account "${cleanEmail}" already exists in public.admin_users.` },
      409
    );
  }

  // 3. Resolve existing Auth user safely or create one with verified email
  let authUserId: string | null = null;
  let authCreated = false;

  try {
    const existingAuth = await findAuthUserByEmail(serviceClient, cleanEmail);
    if (existingAuth) {
      authUserId = existingAuth.id;
    } else {
      if (!initialPassword || initialPassword.length < 8) {
        return jsonResponse(
          {
            error:
              'Initial password (minimum 8 characters) is required to create a new Supabase Auth user.',
          },
          400
        );
      }

      const { data: createdAuth, error: createAuthErr } =
        await serviceClient.auth.admin.createUser({
          email: cleanEmail,
          password: initialPassword,
          email_confirm: true,
          user_metadata: { full_name: fullName },
          app_metadata: { role: canonicalRole },
        });

      if (createAuthErr) {
        const msgLower = createAuthErr.message.toLowerCase();
        if (
          msgLower.includes('already') ||
          msgLower.includes('registered') ||
          msgLower.includes('exists')
        ) {
          const raceMatch = await findAuthUserByEmail(serviceClient, cleanEmail);
          if (!raceMatch?.id) {
            return jsonResponse(
              { error: `Auth lookup after conflict failed for "${cleanEmail}".` },
              409
            );
          }
          authUserId = raceMatch.id;
        } else {
          return jsonResponse(
            { error: `Auth provisioning failed: ${createAuthErr.message}` },
            400
          );
        }
      } else {
        authUserId = createdAuth?.user?.id || null;
        authCreated = Boolean(authUserId);
      }
    }
  } catch (authLookupErr) {
    return jsonResponse(
      {
        error:
          authLookupErr instanceof Error
            ? authLookupErr.message
            : 'Auth account resolution failed.',
      },
      500
    );
  }

  if (!authUserId) {
    return jsonResponse(
      { error: 'Unable to resolve non-null auth_user_id for new Sub Admin account.' },
      500
    );
  }

  const rollbackAuthIfCreated = async () => {
    if (authCreated && authUserId) {
      try {
        await serviceClient.auth.admin.deleteUser(authUserId);
      } catch {
        // Best-effort server-side cleanup to avoid orphan Auth users
      }
    }
  };

  if (authUserId === PROTECTED_SUPER_ADMIN_ID) {
    await rollbackAuthIfCreated();
    return jsonResponse(
      { error: 'Protected Super Admin UUID cannot be assigned to a Sub Admin record.' },
      409
    );
  }

  // Link public.admin_users.id directly to auth.users.id::text (verified live schema has no user_id column)
  const { data: conflictingIdRow, error: conflictingIdErr } = await serviceClient
    .from('admin_users')
    .select('id, identifier')
    .eq('id', authUserId)
    .maybeSingle();

  if (conflictingIdErr) {
    await rollbackAuthIfCreated();
    return jsonResponse(
      { error: `Failed checking admin primary key link: ${conflictingIdErr.message}` },
      500
    );
  }

  if (conflictingIdRow) {
    await rollbackAuthIfCreated();
    return jsonResponse(
      { error: `Admin record for auth user "${authUserId}" already exists in public.admin_users.` },
      409
    );
  }

  // Every omitted permission explicitly defaults to false; apk_management is strictly false
  const normalizedPermissions = buildExplicitSubAdminPermissions(payload.permissions);
  const nowIso = new Date().toISOString();

  // Live public.admin_users uses `password_hash` (never `password_has`); auth lives in Supabase Auth
  const insertPayload: Record<string, unknown> = {
    id: authUserId,
    identifier: cleanEmail,
    full_name: fullName,
    password_hash: 'supabase_auth_managed',
    role: canonicalRole,
    is_active: true,
    permissions: normalizedPermissions,
    created_by: callerEmail,
    created_at: nowIso,
    updated_at: nowIso,
  };

  try {
    const { data: insertedRow, error: insertErr } = await serviceClient
      .from('admin_users')
      .insert([insertPayload])
      .select('id, identifier, full_name, role, permissions, is_active, created_by, created_at, updated_at')
      .single();

    if (insertErr || !insertedRow) {
      await rollbackAuthIfCreated();
      const errMsg = insertErr?.message || 'No row returned';
      if (/SUB_ADMIN_LIMIT_EXCEEDED|maximum 10 sub admin/i.test(errMsg)) {
        return jsonResponse(
          {
            error: `Sub-Admin limit reached: Maximum ${MAX_SUB_ADMINS} Sub Admin accounts are allowed.`,
            code: 'SUB_ADMIN_LIMIT_EXCEEDED',
          },
          409
        );
      }
      if (/SUPER_ADMIN_SINGLETON|second super admin/i.test(errMsg)) {
        return jsonResponse(
          {
            error: 'Forbidden: Exactly one Super Admin is permitted.',
            code: 'SUPER_ADMIN_SINGLETON',
          },
          403
        );
      }
      if (insertErr?.code === '23505' || /duplicate key/i.test(errMsg)) {
        return jsonResponse(
          { error: `Admin account "${cleanEmail}" already exists.` },
          409
        );
      }
      return jsonResponse({ error: `Database insert failed: ${errMsg}` }, 500);
    }

    const { password_hash: _pHash, password: _pw, ...safeAdminRow } =
      insertedRow as Record<string, unknown>;

    return jsonResponse({
      admin: safeAdminRow,
      auth_user_id: authUserId,
      auth_created: authCreated,
    });
  } catch (dbErr) {
    await rollbackAuthIfCreated();
    return jsonResponse(
      {
        error: `Admin creation failed: ${dbErr instanceof Error ? dbErr.message : String(dbErr)}`,
      },
      500
    );
  }
});
