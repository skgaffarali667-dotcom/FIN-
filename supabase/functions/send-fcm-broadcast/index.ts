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

function isOriginAllowed(origin: string): boolean {
  if (!origin) return true;
  const extraOrigins = (Deno.env.get('ADMIN_ALLOWED_ORIGINS') || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return (
    DEFAULT_ALLOWED_ORIGINS.has(origin) ||
    extraOrigins.includes(origin) ||
    /^https:\/\/[a-z0-9-]+\.scf\.usercontent\.goog$/i.test(origin)
  );
}

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = (req.headers.get('Origin') || '').trim();
  const isTrusted = Boolean(origin) && isOriginAllowed(origin);
  return {
    'Access-Control-Allow-Origin': isTrusted ? origin : 'https://fin-two-lac.vercel.app',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isInvalidFcmTokenError(status: number, resText: string): boolean {
  let errorStatus = '';
  let errorMessage = '';
  const errorCodes: string[] = [];
  try {
    const parsed = JSON.parse(resText);
    const err = parsed?.error || {};
    errorStatus = String(err.status || '').toUpperCase();
    errorMessage = String(err.message || '').toLowerCase();
    if (Array.isArray(err.details)) {
      for (const detail of err.details) {
        if (detail?.errorCode) {
          errorCodes.push(String(detail.errorCode).toUpperCase());
        }
      }
    }
  } catch {
    // Fall back to raw text inspection
  }

  if (
    errorCodes.includes('UNREGISTERED') ||
    errorCodes.includes('SENDER_ID_MISMATCH') ||
    errorCodes.includes('NOT_FOUND') ||
    resText.includes('UNREGISTERED') ||
    resText.includes('NOT_FOUND') ||
    resText.includes('SENDER_ID_MISMATCH')
  ) {
    return true;
  }

  if (
    (errorStatus === 'INVALID_ARGUMENT' || errorCodes.includes('INVALID_ARGUMENT') || status === 400) &&
    (errorMessage.includes('registration token') || errorMessage.includes('not a valid fcm'))
  ) {
    return true;
  }

  return false;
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

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const clean = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getGoogleAccessToken(serviceAccount: {
  client_email: string;
  private_key: string;
  token_uri?: string;
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: serviceAccount.token_uri || 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    })
  );

  const signingInput = `${header}.${claimSet}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(serviceAccount.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signingInput)
  );
  const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;

  const tokenRes = await fetch(serviceAccount.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`OAuth token exchange failed (${tokenRes.status}): ${errText}`);
  }

  const tokenJson = await tokenRes.json();
  if (!tokenJson.access_token) {
    throw new Error('OAuth response did not contain access_token.');
  }
  return tokenJson.access_token;
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  const reqOrigin = (req.headers.get('Origin') || '').trim();
  if (reqOrigin && !isOriginAllowed(reqOrigin)) {
    return jsonResponse({ error: 'Forbidden: Origin is not allowed.' }, 403);
  }

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const fcmServiceAccountRaw = Deno.env.get('FCM_SERVICE_ACCOUNT_JSON') ?? '';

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

  // Enforce AAL2 Authenticator verification before dispatching push notifications
  const jwtClaims = decodeJwtPayload(jwt);
  const jwtAal = String(jwtClaims?.aal || '').toLowerCase();
  const { data: aalCheck } = await callerClient.auth.mfa.getAuthenticatorAssuranceLevel(jwt);
  const verifiedAal = aalCheck?.currentLevel || jwtAal;
  if (verifiedAal !== 'aal2') {
    return jsonResponse(
      { error: 'Forbidden: AAL2 Authenticator verification is required to dispatch FCM broadcasts.' },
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

  // Verify caller strictly by id = auth.uid() + identifier match + active notifications/super_admin privilege
  let authorized = false;
  let explicitlyDisabled = false;

  const { data: adminRow } = await serviceClient
    .from('admin_users')
    .select('id, identifier, role, is_active, permissions')
    .eq('id', callerData.user.id)
    .maybeSingle();

  if (adminRow) {
    const rowIdentifier = String(adminRow.identifier || '').toLowerCase().trim();
    if (adminRow.is_active === false) {
      explicitlyDisabled = true;
    } else if (rowIdentifier === callerEmail) {
      const isSuper = String(adminRow.role || '').toLowerCase() === 'super_admin';
      const perms = (adminRow.permissions || {}) as Record<string, boolean>;
      if (isSuper || perms.notifications === true) {
        authorized = true;
      }
    }
  }

  if (!authorized || explicitlyDisabled) {
    return jsonResponse(
      { error: 'Forbidden: Active Notifications permission required to trigger FCM push broadcasts.' },
      403
    );
  }

  let body: { notification_id?: string; title?: string; message?: string; retry_failed_only?: boolean };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
  }

  const notificationId = String(body.notification_id || '').trim();
  const retryFailedOnly = Boolean(body.retry_failed_only);
  if (!notificationId) {
    return jsonResponse({ error: 'notification_id is required.' }, 400);
  }
  if (!UUID_REGEX.test(notificationId)) {
    return jsonResponse({ error: 'notification_id must be a valid UUID.' }, 400);
  }

  // Fail honestly if Firebase Cloud Messaging credentials are not configured in Edge Secrets
  if (!fcmServiceAccountRaw) {
    return jsonResponse(
      {
        ok: false,
        delivery_status: 'queued',
        sent_count: 0,
        failed_count: 0,
        error:
          'FCM_SERVICE_ACCOUNT_JSON secret is not configured in Supabase Edge Function secrets. Notification saved in in-app feed as queued.',
      },
      503
    );
  }

  let serviceAccount: { project_id: string; client_email: string; private_key: string; token_uri?: string };
  try {
    serviceAccount = JSON.parse(fcmServiceAccountRaw);
    if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
      throw new Error('Missing required fields in FCM_SERVICE_ACCOUNT_JSON.');
    }
  } catch (e) {
    return jsonResponse(
      { error: `Invalid FCM_SERVICE_ACCOUNT_JSON secret: ${e instanceof Error ? e.message : String(e)}` },
      500
    );
  }

  const { data: notif, error: notifErr } = await serviceClient
    .from('notifications')
    .select('id, title, message, notification_type, target_audience, target_user_ids')
    .eq('id', notificationId)
    .maybeSingle();

  if (notifErr || !notif) {
    return jsonResponse({ error: notifErr?.message || 'Notification record not found.' }, 404);
  }

  if (
    notif.target_audience === 'selected' &&
    (!Array.isArray(notif.target_user_ids) || notif.target_user_ids.length === 0)
  ) {
    const emptyTargetsErr =
      'Selected-audience notification has empty target_user_ids; aborted to prevent unintended broadcast.';
    await serviceClient
      .from('notifications')
      .update({
        delivery_status: 'failed',
        delivery_count: 0,
        failed_count: 0,
        failed_reason: emptyTargetsErr,
      })
      .eq('id', notificationId);

    return jsonResponse(
      {
        ok: false,
        delivery_status: 'failed',
        sent_count: 0,
        failed_count: 0,
        error: emptyTargetsErr,
      },
      400
    );
  }

  const { data: targetTokens, error: tokErr } = await serviceClient.rpc(
    'get_notification_target_tokens',
    { p_notification_id: notificationId }
  );

  if (tokErr) {
    return jsonResponse({ error: `Failed resolving target tokens: ${tokErr.message}` }, 500);
  }

  const tokens = Array.isArray(targetTokens) ? targetTokens : [];
  if (tokens.length === 0) {
    let unlinkedNote = '';
    if (notif.target_audience === 'selected' && Array.isArray(notif.target_user_ids) && notif.target_user_ids.length > 0) {
      const numericIds: number[] = [];
      const uuidIds: string[] = [];
      for (const rawTarget of notif.target_user_ids) {
        const cleaned = String(rawTarget || '').trim();
        if (!cleaned) continue;
        const stripped = cleaned.replace(/^FV-/i, '');
        if (/^\d+$/.test(stripped)) {
          const parsed = Number(stripped);
          if (Number.isSafeInteger(parsed)) numericIds.push(parsed);
        } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cleaned)) {
          uuidIds.push(cleaned);
        }
      }

      const matchedUsers: { auth_user_id?: string | null }[] = [];
      let authColMissing = false;
      if (numericIds.length > 0) {
        const { data: byNumericId, error: fuNumErr } = await serviceClient
          .from('fundora_users')
          .select('id, auth_user_id')
          .in('id', numericIds);
        if (fuNumErr) {
          if (String(fuNumErr.message || '').toLowerCase().includes('auth_user_id')) {
            authColMissing = true;
          }
        } else if (Array.isArray(byNumericId)) {
          matchedUsers.push(...byNumericId);
        }
      }
      if (!authColMissing && uuidIds.length > 0) {
        const { data: byAuthUuid, error: fuUuidErr } = await serviceClient
          .from('fundora_users')
          .select('id, auth_user_id')
          .in('auth_user_id', uuidIds);
        if (fuUuidErr) {
          if (String(fuUuidErr.message || '').toLowerCase().includes('auth_user_id')) {
            authColMissing = true;
          }
        } else if (Array.isArray(byAuthUuid)) {
          matchedUsers.push(...byAuthUuid);
        }
      }

      if (authColMissing) {
        unlinkedNote = ' fundora_users.auth_user_id column is not yet present on the live schema.';
      } else if (matchedUsers.length > 0) {
        const unlinkedCount = matchedUsers.filter(u => !u.auth_user_id).length;
        if (unlinkedCount > 0) {
          unlinkedNote = ` ${unlinkedCount} selected user(s) have no linked auth_user_id (legacy unlinked accounts).`;
        }
      }
    }

    const noTokenReason = `No active registered FCM device tokens matched target audience.${unlinkedNote}`;
    await serviceClient
      .from('notifications')
      .update({
        delivery_status: 'queued',
        delivery_count: 0,
        failed_count: 0,
        failed_reason: noTokenReason,
      })
      .eq('id', notificationId);

    return jsonResponse({
      ok: false,
      delivery_status: 'queued',
      sent_count: 0,
      failed_count: 0,
      note: noTokenReason,
    });
  }

  // Idempotency guard: prevent duplicate FCM deliveries to devices already marked 'sent'
  const alreadySentTokenIds = new Set<string>();
  const { data: existingSentRows, error: existingSentErr } = await serviceClient
    .from('notification_deliveries')
    .select('device_token_id')
    .eq('notification_id', notificationId)
    .eq('status', 'sent');

  if (!existingSentErr && Array.isArray(existingSentRows)) {
    for (const row of existingSentRows) {
      if (row?.device_token_id) {
        alreadySentTokenIds.add(String(row.device_token_id));
      }
    }
  }

  const pendingTokens = tokens.filter(t => !alreadySentTokenIds.has(String(t.token_id)));
  const skippedDuplicates = tokens.length - pendingTokens.length;

  if (pendingTokens.length === 0) {
    return jsonResponse({
      ok: true,
      delivery_status: 'already_sent',
      sent_count: 0,
      failed_count: 0,
      skipped_duplicates: skippedDuplicates,
      total_already_sent: alreadySentTokenIds.size,
      note: retryFailedOnly
        ? 'No failed or unsent devices remain for this notification.'
        : 'All matched active devices have already received this notification; skipped duplicate send.',
    });
  }

  const accessToken = await getGoogleAccessToken(serviceAccount);
  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${serviceAccount.project_id}/messages:send`;

  let sentCount = 0;
  let failedCount = 0;
  const deliveryRows: Record<string, unknown>[] = [];
  const invalidTokenIds: string[] = [];

  const resolveTargetScreen = (notifType: string): string => {
    switch (notifType.toLowerCase()) {
      case 'update':
        return 'apk_update';
      case 'winner':
        return 'winners';
      case 'payment':
        return 'wallet';
      case 'promo':
        return 'campaigns';
      default:
        return 'notifications';
    }
  };

  for (const t of pendingTokens) {
    try {
      const notifType = String(notif.notification_type || 'general');
      const resolvedTitle = notif.title || body.title || 'FINVOYAGE';
      const resolvedMessage = notif.message || body.message || '';
      const fcmRes = await fetch(fcmUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token: t.fcm_token,
            notification: {
              title: resolvedTitle,
              body: resolvedMessage,
            },
            data: {
              notification_id: String(notif.id),
              notification_type: notifType,
              target_screen: resolveTargetScreen(notifType),
              title: resolvedTitle,
              body: resolvedMessage,
            },
            android: {
              priority: 'HIGH',
            },
          },
        }),
      });

      const resText = await fcmRes.text();
      if (fcmRes.ok) {
        sentCount++;
        let fcmId: string | null = null;
        try {
          fcmId = JSON.parse(resText).name || null;
        } catch {
          // ignore
        }
        deliveryRows.push({
          notification_id: notificationId,
          user_id: String(t.user_id),
          device_token_id: t.token_id,
          status: 'sent',
          fcm_message_id: fcmId,
          sent_at: new Date().toISOString(),
        });
      } else {
        failedCount++;
        if (isInvalidFcmTokenError(fcmRes.status, resText)) {
          invalidTokenIds.push(t.token_id);
        }
        deliveryRows.push({
          notification_id: notificationId,
          user_id: String(t.user_id),
          device_token_id: t.token_id,
          status: 'failed',
          error_message: resText.slice(0, 400),
          sent_at: new Date().toISOString(),
        });
      }
    } catch (sendErr) {
      failedCount++;
      deliveryRows.push({
        notification_id: notificationId,
        user_id: String(t.user_id),
        device_token_id: t.token_id,
        status: 'failed',
        error_message: sendErr instanceof Error ? sendErr.message : String(sendErr),
        sent_at: new Date().toISOString(),
      });
    }
  }

  if (deliveryRows.length > 0) {
    await serviceClient.from('notification_deliveries').insert(deliveryRows);
  }
  if (invalidTokenIds.length > 0) {
    await serviceClient
      .from('user_device_tokens')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .in('id', invalidTokenIds);
  }

  const totalSentCount = alreadySentTokenIds.size + sentCount;
  const finalStatus =
    totalSentCount > 0 && failedCount === 0
      ? 'sent'
      : totalSentCount > 0 && failedCount > 0
      ? 'partial'
      : 'failed';

  await serviceClient
    .from('notifications')
    .update({
      delivery_status: finalStatus,
      delivery_count: totalSentCount,
      failed_count: failedCount,
      failed_reason:
        failedCount > 0
          ? `${failedCount} device(s) failed delivery.${invalidTokenIds.length > 0 ? ` Deactivated ${invalidTokenIds.length} invalid token(s).` : ''}`
          : null,
    })
    .eq('id', notificationId);

  return jsonResponse({
    ok: totalSentCount > 0,
    delivery_status: finalStatus,
    sent_count: sentCount,
    total_sent_count: totalSentCount,
    failed_count: failedCount,
    skipped_duplicates: skippedDuplicates,
    deactivated_invalid_tokens: invalidTokenIds.length,
  });
});
