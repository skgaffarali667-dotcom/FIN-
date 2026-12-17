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
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-market-cron-secret',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    Vary: 'Origin',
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

async function verifyMarketAdminCaller(
  req: Request,
  supabaseUrl: string,
  anonKey: string,
  serviceClient: ReturnType<typeof createClient>
): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  userId?: string;
  email?: string;
  role?: string;
}> {
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Missing Bearer authorization header.' };
  }
  const jwt = authHeader.slice('Bearer '.length).trim();

  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  const { data: callerData, error: callerErr } = await callerClient.auth.getUser();
  if (callerErr || !callerData?.user) {
    return { ok: false, status: 401, error: 'Invalid or expired authentication session.' };
  }

  const jwtClaims = decodeJwtPayload(jwt);
  const jwtAal = String(jwtClaims?.aal || '').toLowerCase();
  const { data: aalCheck } = await callerClient.auth.mfa.getAuthenticatorAssuranceLevel(jwt);
  const verifiedAal = aalCheck?.currentLevel || jwtAal;
  if (verifiedAal !== 'aal2') {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: AAL2 Authenticator verification is required for Live Market controls.',
    };
  }

  const callerEmail = (callerData.user.email || '').toLowerCase().trim();
  const callerEmailVerified = Boolean(
    callerData.user.email_confirmed_at || callerData.user.confirmed_at
  );
  if (!callerEmail || !callerEmailVerified) {
    return { ok: false, status: 403, error: 'Forbidden: Verified Auth email is required.' };
  }

  const { data: adminRow, error: adminErr } = await serviceClient
    .from('admin_users')
    .select('id, identifier, role, permissions, is_active')
    .eq('id', callerData.user.id)
    .maybeSingle();

  if (adminErr || !adminRow || adminRow.is_active === false) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Ordinary users and inactive accounts cannot modify market state.',
    };
  }

  const rowIdentifier = String(adminRow.identifier || '').toLowerCase().trim();
  if (rowIdentifier !== callerEmail) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Admin identity mismatch.',
    };
  }

  const role = String(adminRow.role || '').toLowerCase().trim();
  const perms = (adminRow.permissions && typeof adminRow.permissions === 'object'
    ? adminRow.permissions
    : {}) as Record<string, unknown>;

  const allowed =
    role === 'super_admin' ||
    ((role === 'sub_admin' || role === 'admin') && perms.market_control === true);

  if (!allowed) {
    return {
      ok: false,
      status: 403,
      error:
        'Forbidden: Live Market Control requires Super Admin role or explicit market_control Sub Admin permission.',
    };
  }

  return {
    ok: true,
    status: 200,
    userId: callerData.user.id,
    email: callerEmail,
    role,
  };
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

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return jsonResponse({ error: 'Supabase Edge Function environment is incomplete.' }, 500);
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  // Parse GET query parameters or POST JSON payload
  const url = new URL(req.url);
  let payload: Record<string, unknown> = {};

  if (req.method === 'GET') {
    payload = {
      action: url.searchParams.get('action') || 'state',
      session_id: url.searchParams.get('session_id') || null,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 200,
    };
  } else if (req.method === 'POST') {
    try {
      payload = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
    }
  } else {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const action = String(payload.action || 'state').trim().toLowerCase();

  // --------------------------------------------------------------------------
  // PUBLIC READ-ONLY ENDPOINTS (Web Portal & Android APK Safe Read)
  // --------------------------------------------------------------------------
  if (action === 'state') {
    const { data, error } = await serviceClient.rpc('get_live_market_state');
    if (error) {
      return jsonResponse({ error: error.message }, 500);
    }
    return jsonResponse({
      is_simulated: true,
      ...(data && typeof data === 'object' ? data : { state: data }),
    });
  }

  if (action === 'history') {
    const sessionId =
      typeof payload.session_id === 'string' && payload.session_id.trim()
        ? payload.session_id.trim()
        : null;
    const limitNum = Math.min(1000, Math.max(1, Number(payload.limit || 200) || 200));
    const { data, error } = await serviceClient.rpc('get_live_market_history', {
      p_session_id: sessionId,
      p_limit: limitNum,
    });
    if (error) {
      return jsonResponse({ error: error.message }, 500);
    }
    return jsonResponse({
      is_simulated: true,
      session_id: sessionId,
      history: Array.isArray(data) ? data : [],
    });
  }

  // --------------------------------------------------------------------------
  // AUTHORIZED SERVER TICK ENGINE (`tick`)
  // Callable by scheduled cron secret OR verified AAL2 Market Admin
  // --------------------------------------------------------------------------
  if (action === 'tick') {
    const cronSecret = (Deno.env.get('MARKET_ENGINE_CRON_SECRET') || '').trim();
    const headerSecret = (req.headers.get('x-market-cron-secret') || '').trim();
    const isCronAuthorized = Boolean(cronSecret && headerSecret && headerSecret === cronSecret);

    if (!isCronAuthorized) {
      const authRes = await verifyMarketAdminCaller(req, supabaseUrl, anonKey, serviceClient);
      if (!authRes.ok) {
        return jsonResponse({ error: authRes.error }, authRes.status);
      }
    }

    const sessionId =
      typeof payload.session_id === 'string' && payload.session_id.trim()
        ? payload.session_id.trim()
        : null;
    const forceTick = payload.force === true;

    const { data, error } = await serviceClient.rpc('advance_live_market_tick', {
      p_session_id: sessionId,
      p_force: forceTick,
    });
    if (error) {
      return jsonResponse({ error: error.message }, 400);
    }
    return jsonResponse({
      is_simulated: true,
      ...(data && typeof data === 'object' ? data : { result: data }),
    });
  }

  // --------------------------------------------------------------------------
  // STRICT ADMIN CONTROL ACTIONS (AAL2 Super Admin or market_control Sub Admin)
  // --------------------------------------------------------------------------
  const adminAuth = await verifyMarketAdminCaller(req, supabaseUrl, anonKey, serviceClient);
  if (!adminAuth.ok) {
    return jsonResponse({ error: adminAuth.error }, adminAuth.status);
  }

  // Execute admin mutations with user's caller JWT so auth.uid() / auth.jwt() audit accurately
  const authHeader = req.headers.get('Authorization') || '';
  const callerRpcClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  if (action === 'update_settings') {
    const settingsPayload =
      payload.settings && typeof payload.settings === 'object' ? payload.settings : payload;
    const { data, error } = await callerRpcClient.rpc('admin_update_market_settings', {
      p_settings: settingsPayload,
    });
    if (error) {
      return jsonResponse({ error: error.message }, 400);
    }
    return jsonResponse({ is_simulated: true, state: data });
  }

  if (action === 'create_session') {
    const params =
      payload.params && typeof payload.params === 'object' ? payload.params : payload;
    const { data, error } = await callerRpcClient.rpc('admin_create_market_session', {
      p_params: params,
    });
    if (error) {
      return jsonResponse({ error: error.message }, 400);
    }
    return jsonResponse({
      is_simulated: true,
      ...(data && typeof data === 'object' ? data : { result: data }),
    });
  }

  if (action === 'control') {
    const sessionId = String(payload.session_id || '').trim();
    const controlAction = String(payload.control_action || '').trim();
    if (!sessionId || !controlAction) {
      return jsonResponse(
        { error: 'session_id and control_action are required.' },
        400
      );
    }
    const params =
      payload.params && typeof payload.params === 'object' ? payload.params : {};
    const { data, error } = await callerRpcClient.rpc('admin_control_market_session', {
      p_session_id: sessionId,
      p_action: controlAction,
      p_params: params,
    });
    if (error) {
      return jsonResponse({ error: error.message }, 400);
    }
    return jsonResponse({
      is_simulated: true,
      ...(data && typeof data === 'object' ? data : { result: data }),
    });
  }

  return jsonResponse({ error: `Unsupported action "${action}".` }, 400);
});
