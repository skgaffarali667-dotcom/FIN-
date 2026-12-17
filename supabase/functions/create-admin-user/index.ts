import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import bcrypt from 'https://esm.sh/bcryptjs@2.4.3';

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

const SAFE_ADMIN_SELECT =
  'id, identifier, full_name, role, permissions, is_active, created_by, created_at, updated_at';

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
    Vary: 'Origin',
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
  'market_control',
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

function hashPasswordServerSide(plainPassword: string): string {
  return bcrypt.hashSync(plainPassword, 10);
}

function generateRandomBcryptPlaceholder(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const randomSecret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return bcrypt.hashSync(randomSecret, 10);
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

function sanitizeAdminRow(row: Record<string, unknown>): Record<string, unknown> {
  const {
    password_hash: _pHash,
    password: _pw,
    ...safeAdminRow
  } = row;
  return safeAdminRow;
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

async function countActiveSubAdmins(
  serviceClient: ReturnType<typeof createClient>,
  excludeId?: string
): Promise<{ count: number; error: string | null }> {
  let query = serviceClient
    .from('admin_users')
    .select('id', { count: 'exact', head: true })
    .in('role', ['sub_admin', 'admin'])
    .eq('is_active', true);

  if (excludeId) {
    query = query.neq('id', excludeId);
  }

  const { count, error } = await query;
  if (error) {
    return { count: 0, error: error.message };
  }
  return { count: count ?? 0, error: null };
}

async function revokeUserAuthSessions(
  serviceClient: ReturnType<typeof createClient>,
  targetUserId: string
): Promise<void> {
  try {
    await (serviceClient.auth.admin as unknown as {
      signOut: (uid: string, scope?: 'global' | 'local' | 'others') => Promise<unknown>;
    }).signOut(targetUserId, 'global');
  } catch {
    // Non-blocking fallback when Auth session does not exist or admin signOut is unsupported
  }
}

async function writeAuditLog(
  serviceClient: ReturnType<typeof createClient>,
  entry: {
    adminEmail: string;
    action: string;
    targetId?: string;
    details: string;
    beforeData?: Record<string, unknown> | null;
    afterData?: Record<string, unknown> | null;
    result?: 'success' | 'error';
    errorMessage?: string | null;
  }
): Promise<void> {
  try {
    await serviceClient.from('admin_activity_logs').insert([
      {
        admin_email: entry.adminEmail,
        admin_role: 'super_admin',
        action: entry.action,
        module: 'admin_management',
        target_id: entry.targetId || null,
        details: entry.details,
        before_data: entry.beforeData || null,
        after_data: entry.afterData || null,
        result: entry.result || 'success',
        error_message: entry.errorMessage || null,
        created_at: new Date().toISOString(),
      },
    ]);
  } catch {
    // Non-blocking audit log hook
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
      { error: 'Forbidden: AAL2 Authenticator verification is required to manage Sub Admin accounts.' },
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
      { error: 'Forbidden: Only the active verified Super Admin can manage Sub Admin accounts.' },
      403
    );
  }

  let payload: {
    action?: 'create' | 'update' | 'upsert' | 'toggle_status' | 'delete';
    admin_id?: string;
    email?: string;
    full_name?: string;
    role?: string;
    permissions?: Record<string, unknown>;
    initial_password?: string;
    new_password?: string;
    is_active?: boolean;
  };

  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
  }

  const requestedAction =
    payload.action === 'upsert'
      ? payload.admin_id
        ? 'update'
        : 'create'
      : payload.action || 'create';

  // Reject any attempt to assign or promote to super_admin across all actions
  if (payload.role !== undefined) {
    const rawRequestedRole = String(payload.role || 'sub_admin').trim().toLowerCase();
    if (rawRequestedRole === 'super_admin') {
      return jsonResponse(
        {
          error:
            'Forbidden: Exactly one Super Admin is permitted. Creating or promoting a second Super Admin is prohibited.',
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
  }

  // --------------------------------------------------------------------------
  // ACTION: UPDATE SUB ADMIN
  // --------------------------------------------------------------------------
  if (requestedAction === 'update') {
    const targetId = String(payload.admin_id || '').trim();
    if (!targetId) {
      return jsonResponse({ error: 'admin_id is required to update a Sub Admin.' }, 400);
    }
    if (targetId === PROTECTED_SUPER_ADMIN_ID || targetId === callerData.user.id) {
      return jsonResponse(
        { error: 'Forbidden: The protected Super Admin record cannot be modified.' },
        403
      );
    }

    const { data: existingRow, error: existingErr } = await serviceClient
      .from('admin_users')
      .select(SAFE_ADMIN_SELECT)
      .eq('id', targetId)
      .maybeSingle();

    if (existingErr || !existingRow) {
      return jsonResponse({ error: existingErr?.message || 'Sub Admin account not found.' }, 404);
    }

    const existingRole = String(existingRow.role || '').toLowerCase().trim();
    const existingEmail = String(existingRow.identifier || '').toLowerCase().trim();
    if (
      existingRole === 'super_admin' ||
      existingRow.id === PROTECTED_SUPER_ADMIN_ID ||
      existingEmail === PROTECTED_SUPER_ADMIN_EMAIL
    ) {
      return jsonResponse(
        { error: 'Forbidden: The protected Super Admin record cannot be modified.' },
        403
      );
    }

    const desiredActive =
      typeof payload.is_active === 'boolean' ? payload.is_active : existingRow.is_active !== false;

    if (existingRow.is_active === false && desiredActive === true) {
      const capCheck = await countActiveSubAdmins(serviceClient, targetId);
      if (capCheck.error) {
        return jsonResponse(
          { error: `Failed checking Sub Admin capacity: ${capCheck.error}` },
          500
        );
      }
      if (capCheck.count >= MAX_SUB_ADMINS) {
        return jsonResponse(
          {
            error: `Sub-Admin limit reached: Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts are allowed.`,
            code: 'SUB_ADMIN_LIMIT_EXCEEDED',
          },
          409
        );
      }
    }

    const updateFields: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (typeof payload.full_name === 'string' && payload.full_name.trim()) {
      updateFields.full_name = payload.full_name.trim();
    }
    if (payload.role !== undefined) {
      updateFields.role = String(payload.role).trim().toLowerCase() === 'admin' ? 'admin' : 'sub_admin';
    }
    if (payload.permissions !== undefined) {
      updateFields.permissions = buildExplicitSubAdminPermissions(payload.permissions);
    }
    if (typeof payload.is_active === 'boolean') {
      updateFields.is_active = payload.is_active;
    }

    let passwordUpdated = false;
    const rawNewPassword =
      typeof payload.new_password === 'string' && payload.new_password.length > 0
        ? payload.new_password
        : typeof payload.initial_password === 'string' && payload.initial_password.length > 0
          ? payload.initial_password
          : '';

    if (rawNewPassword) {
      if (rawNewPassword.length < 8) {
        return jsonResponse({ error: 'New password must be at least 8 characters long.' }, 400);
      }
      const { error: authPwErr } = await serviceClient.auth.admin.updateUserById(targetId, {
        password: rawNewPassword,
        ...(updateFields.full_name
          ? { user_metadata: { full_name: String(updateFields.full_name) } }
          : {}),
      });
      if (authPwErr) {
        return jsonResponse(
          { error: `Failed updating Sub Admin password in Auth: ${authPwErr.message}` },
          400
        );
      }
      updateFields.password_hash = hashPasswordServerSide(rawNewPassword);
      passwordUpdated = true;
    } else if (updateFields.full_name) {
      try {
        await serviceClient.auth.admin.updateUserById(targetId, {
          user_metadata: { full_name: String(updateFields.full_name) },
        });
      } catch {
        // Non-fatal metadata sync
      }
    }

    const { data: updatedRow, error: updErr } = await serviceClient
      .from('admin_users')
      .update(updateFields)
      .eq('id', targetId)
      .select(SAFE_ADMIN_SELECT)
      .single();

    if (updErr || !updatedRow) {
      const msg = updErr?.message || 'Failed updating Sub Admin.';
      if (/SUB_ADMIN_LIMIT_EXCEEDED|maximum 10/i.test(msg)) {
        return jsonResponse(
          {
            error: `Sub-Admin limit reached: Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts are allowed.`,
            code: 'SUB_ADMIN_LIMIT_EXCEEDED',
          },
          409
        );
      }
      return jsonResponse({ error: `Failed to update Sub Admin: ${msg}` }, 500);
    }

    if (desiredActive === false) {
      await revokeUserAuthSessions(serviceClient, targetId);
    }

    const safeUpdated = sanitizeAdminRow(updatedRow as Record<string, unknown>);
    await writeAuditLog(serviceClient, {
      adminEmail: callerEmail,
      action: 'update_admin_permissions',
      targetId,
      details: `Updated Sub Admin ${existingRow.identifier}`,
      beforeData: sanitizeAdminRow(existingRow as Record<string, unknown>),
      afterData: {
        ...safeUpdated,
        password_updated: passwordUpdated,
      },
    });

    return jsonResponse({
      action: 'update',
      admin: safeUpdated,
      password_updated: passwordUpdated,
    });
  }

  // --------------------------------------------------------------------------
  // ACTION: TOGGLE ACTIVE STATUS
  // --------------------------------------------------------------------------
  if (requestedAction === 'toggle_status') {
    const targetId = String(payload.admin_id || '').trim();
    if (!targetId || typeof payload.is_active !== 'boolean') {
      return jsonResponse(
        { error: 'admin_id and boolean is_active are required to toggle Sub Admin status.' },
        400
      );
    }
    if (targetId === PROTECTED_SUPER_ADMIN_ID || targetId === callerData.user.id) {
      return jsonResponse(
        { error: 'Forbidden: The protected Super Admin account status cannot be modified.' },
        403
      );
    }

    const { data: existingRow, error: existingErr } = await serviceClient
      .from('admin_users')
      .select(SAFE_ADMIN_SELECT)
      .eq('id', targetId)
      .maybeSingle();

    if (existingErr || !existingRow) {
      return jsonResponse({ error: existingErr?.message || 'Sub Admin account not found.' }, 404);
    }
    if (String(existingRow.role || '').toLowerCase().trim() === 'super_admin') {
      return jsonResponse({ error: 'Forbidden: Super Admin status cannot be changed.' }, 403);
    }

    if (existingRow.is_active === false && payload.is_active === true) {
      const capCheck = await countActiveSubAdmins(serviceClient, targetId);
      if (capCheck.error) {
        return jsonResponse(
          { error: `Failed checking Sub Admin capacity: ${capCheck.error}` },
          500
        );
      }
      if (capCheck.count >= MAX_SUB_ADMINS) {
        return jsonResponse(
          {
            error: `Sub-Admin limit reached: Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts are allowed.`,
            code: 'SUB_ADMIN_LIMIT_EXCEEDED',
          },
          409
        );
      }
    }

    const { data: updatedRow, error: toggleErr } = await serviceClient
      .from('admin_users')
      .update({
        is_active: payload.is_active,
        updated_at: new Date().toISOString(),
      })
      .eq('id', targetId)
      .select(SAFE_ADMIN_SELECT)
      .single();

    if (toggleErr || !updatedRow) {
      const msg = toggleErr?.message || 'Failed toggling Sub Admin status.';
      if (/SUB_ADMIN_LIMIT_EXCEEDED|maximum 10/i.test(msg)) {
        return jsonResponse(
          {
            error: `Sub-Admin limit reached: Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts are allowed.`,
            code: 'SUB_ADMIN_LIMIT_EXCEEDED',
          },
          409
        );
      }
      return jsonResponse({ error: `Failed updating Sub Admin status: ${msg}` }, 500);
    }

    if (!payload.is_active) {
      await revokeUserAuthSessions(serviceClient, targetId);
    }

    const safeUpdated = sanitizeAdminRow(updatedRow as Record<string, unknown>);
    await writeAuditLog(serviceClient, {
      adminEmail: callerEmail,
      action: payload.is_active ? 'enable_sub_admin' : 'disable_sub_admin',
      targetId,
      details: `${payload.is_active ? 'Activated' : 'Deactivated'} Sub Admin ${existingRow.identifier}`,
      beforeData: { is_active: existingRow.is_active },
      afterData: { is_active: payload.is_active },
    });

    return jsonResponse({
      action: 'toggle_status',
      admin: safeUpdated,
    });
  }

  // --------------------------------------------------------------------------
  // ACTION: DELETE SUB ADMIN (Preserves historical admin_activity_logs)
  // --------------------------------------------------------------------------
  if (requestedAction === 'delete') {
    const targetId = String(payload.admin_id || '').trim();
    if (!targetId) {
      return jsonResponse({ error: 'admin_id is required to delete a Sub Admin.' }, 400);
    }
    if (targetId === PROTECTED_SUPER_ADMIN_ID || targetId === callerData.user.id) {
      return jsonResponse(
        { error: 'Forbidden: The protected Super Admin account cannot be deleted.' },
        403
      );
    }

    const { data: existingRow, error: existingErr } = await serviceClient
      .from('admin_users')
      .select(SAFE_ADMIN_SELECT)
      .eq('id', targetId)
      .maybeSingle();

    if (existingErr || !existingRow) {
      return jsonResponse({ error: existingErr?.message || 'Sub Admin account not found.' }, 404);
    }
    if (
      String(existingRow.role || '').toLowerCase().trim() === 'super_admin' ||
      existingRow.id === PROTECTED_SUPER_ADMIN_ID ||
      String(existingRow.identifier || '').toLowerCase().trim() === PROTECTED_SUPER_ADMIN_EMAIL
    ) {
      return jsonResponse(
        { error: 'Forbidden: Super Admin accounts cannot be deleted.' },
        403
      );
    }

    await revokeUserAuthSessions(serviceClient, targetId);

    const { error: delErr } = await serviceClient.from('admin_users').delete().eq('id', targetId);
    if (delErr) {
      return jsonResponse({ error: `Failed to remove Sub Admin record: ${delErr.message}` }, 500);
    }

    // Best-effort cleanup of Supabase Auth user while preserving historical admin_activity_logs
    let authDeleted = false;
    try {
      const { error: authDelErr } = await serviceClient.auth.admin.deleteUser(targetId);
      authDeleted = !authDelErr;
    } catch {
      authDeleted = false;
    }

    await writeAuditLog(serviceClient, {
      adminEmail: callerEmail,
      action: 'delete_admin',
      targetId,
      details: `Deleted Sub Admin account ${existingRow.identifier} (historical audit logs preserved)`,
      beforeData: sanitizeAdminRow(existingRow as Record<string, unknown>),
      afterData: { deleted: true, auth_deleted: authDeleted },
    });

    return jsonResponse({
      action: 'delete',
      deleted: true,
      id: targetId,
      identifier: existingRow.identifier,
      auth_deleted: authDeleted,
    });
  }

  // --------------------------------------------------------------------------
  // ACTION: CREATE SUB ADMIN
  // --------------------------------------------------------------------------
  const rawRequestedRole = String(payload.role || 'sub_admin').trim().toLowerCase();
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
    typeof payload.initial_password === 'string' ? payload.initial_password : '';
  const initialIsActive = payload.is_active !== false;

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

  // 1. Check active Sub-Admin capacity (10 active max) BEFORE mutating Auth users
  if (initialIsActive) {
    const capCheck = await countActiveSubAdmins(serviceClient);
    if (capCheck.error) {
      return jsonResponse(
        { error: `Failed checking Sub Admin capacity: ${capCheck.error}` },
        500
      );
    }
    if (capCheck.count >= MAX_SUB_ADMINS) {
      return jsonResponse(
        {
          error: `Sub-Admin limit reached: Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts are allowed.`,
          code: 'SUB_ADMIN_LIMIT_EXCEEDED',
        },
        409
      );
    }
  }

  // 2. Check public.admin_users for duplicate identifier BEFORE Auth mutation
  const escapedCleanEmail = cleanEmail.replace(/[\\%_]/g, (ch) => `\\${ch}`);
  const { data: existingAdmin, error: existingAdminErr } = await serviceClient
    .from('admin_users')
    .select('id, role')
    .ilike('identifier', escapedCleanEmail)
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
      if (initialPassword && initialPassword.length >= 8) {
        const { error: pwSyncErr } = await serviceClient.auth.admin.updateUserById(authUserId, {
          password: initialPassword,
          email_confirm: true,
          user_metadata: { full_name: fullName },
          app_metadata: { role: canonicalRole },
        });
        if (pwSyncErr) {
          return jsonResponse(
            { error: `Failed setting password for existing Auth user: ${pwSyncErr.message}` },
            400
          );
        }
      }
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

  // Server-side bcrypt password hash (never stored plaintext; never returned to client)
  const serverPasswordHash = initialPassword
    ? hashPasswordServerSide(initialPassword)
    : generateRandomBcryptPlaceholder();

  // Every omitted permission explicitly defaults to false; apk_management is strictly false
  const normalizedPermissions = buildExplicitSubAdminPermissions(payload.permissions);
  const nowIso = new Date().toISOString();

  // Derive created_by strictly from verified Super Admin JWT email
  const insertPayload: Record<string, unknown> = {
    id: authUserId,
    identifier: cleanEmail,
    full_name: fullName,
    password_hash: serverPasswordHash,
    role: canonicalRole,
    is_active: initialIsActive,
    permissions: normalizedPermissions,
    created_by: callerEmail,
    created_at: nowIso,
    updated_at: nowIso,
  };

  try {
    const { data: insertedRow, error: insertErr } = await serviceClient
      .from('admin_users')
      .insert([insertPayload])
      .select(SAFE_ADMIN_SELECT)
      .single();

    if (insertErr || !insertedRow) {
      await rollbackAuthIfCreated();
      const errMsg = insertErr?.message || 'No row returned';
      if (/SUB_ADMIN_LIMIT_EXCEEDED|maximum 10/i.test(errMsg)) {
        return jsonResponse(
          {
            error: `Sub-Admin limit reached: Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts are allowed.`,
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

    const safeAdminRow = sanitizeAdminRow(insertedRow as Record<string, unknown>);
    await writeAuditLog(serviceClient, {
      adminEmail: callerEmail,
      action: 'create_admin',
      targetId: authUserId,
      details: `Provisioned ${canonicalRole} account for ${cleanEmail}`,
      afterData: {
        ...safeAdminRow,
        auth_created: authCreated,
      },
    });

    return jsonResponse({
      action: 'create',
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
