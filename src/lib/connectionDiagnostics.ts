import {
  CANONICAL_PROJECT_REF,
  CANONICAL_SUPABASE_URL,
  extractSupabaseProjectRef,
  getSupabase,
  getSupabaseConfig,
  isCanonicalProductionUrl,
  normalizeSupabaseUrl,
} from './supabase';
import { getActiveAdminContext } from './authService';
import { inspectPostgrestOpenApiFull } from './finvoyageService';

export type DiagnosticCheckStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'WARN';

export interface BackendCheckItem {
  id: string;
  label: string;
  status: DiagnosticCheckStatus;
  detail: string;
  durationMs: number;
}

export interface BackendVerificationSuiteResult {
  executedAt: string;
  projectUrl: string;
  projectRef: string;
  isCanonicalProject: boolean;
  hasAnonKey: boolean;
  checks: BackendCheckItem[];
  summary: {
    pass: number;
    warn: number;
    fail: number;
    blocked: number;
  };
}

const REQUIRED_ATOMIC_RPCS = [
  'get_seat_availability',
  'submit_booking_payment_atomic',
  'verify_booking_payment_atomic',
  'adjust_fundora_wallet_atomic',
  'process_fundora_withdrawal_atomic',
  'approve_deposit_atomic',
  'process_withdrawal_atomic',
  'publish_monthly_winner',
];

async function runRealtimeChannelProbe(timeoutMs: number = 5000): Promise<{
  status: DiagnosticCheckStatus;
  detail: string;
  durationMs: number;
}> {
  const start = Date.now();
  const supabase = getSupabase();
  if (!supabase) {
    return {
      status: 'BLOCKED',
      detail: 'Supabase client is not initialized (missing anon key).',
      durationMs: Date.now() - start,
    };
  }

  return new Promise(resolve => {
    const channelName = `finvoyage-diag-${Date.now()}`;
    let settled = false;
    const channel = supabase.channel(channelName);

    const finish = (status: DiagnosticCheckStatus, detail: string) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      try {
        supabase.removeChannel(channel);
      } catch {
        // ignore cleanup error
      }
      resolve({ status, detail, durationMs: Date.now() - start });
    };

    const timer = globalThis.setTimeout(() => {
      finish(
        'WARN',
        'Realtime WebSocket handshake timed out after 5s (channel did not reach SUBSCRIBED).'
      );
    }, timeoutMs);

    try {
      channel
        .on('postgres_changes', { event: '*', schema: 'public', table: 'fundora_bookings' }, () => {
          // read-only subscription smoke check
        })
        .subscribe((status: string, err?: Error) => {
          if (status === 'SUBSCRIBED') {
            finish('PASS', 'Realtime WebSocket subscribed cleanly on public.fundora_bookings.');
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            finish(
              'FAIL',
              `Realtime status ${status}${err?.message ? `: ${err.message}` : ''}`
            );
          }
        });
    } catch (e: unknown) {
      finish('FAIL', e instanceof Error ? e.message : String(e));
    }
  });
}

/**
 * Executes a non-destructive 10-point live verification suite against the shared
 * FINVOYAGE Supabase backend. Never inserts, updates, or deletes customer rows.
 */
export async function runBackendConnectionDiagnostics(options?: {
  realtimeTimeoutMs?: number;
}): Promise<BackendVerificationSuiteResult> {
  const config = getSupabaseConfig();
  const normalizedUrl = normalizeSupabaseUrl(config.url || CANONICAL_SUPABASE_URL);
  const projectRef = extractSupabaseProjectRef(normalizedUrl);
  const isCanonicalProject = isCanonicalProductionUrl(normalizedUrl);
  const hasAnonKey = Boolean(config.anonKey && config.anonKey.length > 20);
  const checks: BackendCheckItem[] = [];

  // 1. Shared Project Identity
  const t1 = Date.now();
  checks.push({
    id: 'project_identity',
    label: '1. Shared Supabase Project Binding',
    status: isCanonicalProject && hasAnonKey ? 'PASS' : !hasAnonKey ? 'BLOCKED' : 'FAIL',
    detail: !hasAnonKey
      ? `Target URL is ${normalizedUrl} (${projectRef || 'unknown'}), but VITE_SUPABASE_ANON_KEY is not configured yet.`
      : isCanonicalProject
      ? `Bound strictly to shared production backend ${CANONICAL_SUPABASE_URL} (ref: ${CANONICAL_PROJECT_REF}).`
      : `Mismatch: configured ref "${projectRef}" differs from expected "${CANONICAL_PROJECT_REF}".`,
    durationMs: Date.now() - t1,
  });

  const supabase = getSupabase();

  // 2. Auth Health & Session Check
  const t2 = Date.now();
  if (!hasAnonKey || !supabase) {
    try {
      const healthRes = await fetch(`${normalizedUrl}/auth/v1/health`);
      checks.push({
        id: 'auth_health',
        label: '2. Auth Service Reachability & Session',
        status: 'BLOCKED',
        detail: `Endpoint responded HTTP ${healthRes.status} (reachable, but anon key missing for authenticated Auth verification).`,
        durationMs: Date.now() - t2,
      });
    } catch (e: unknown) {
      checks.push({
        id: 'auth_health',
        label: '2. Auth Service Reachability & Session',
        status: 'FAIL',
        detail: `Network error contacting Auth endpoint: ${e instanceof Error ? e.message : String(e)}`,
        durationMs: Date.now() - t2,
      });
    }
  } else {
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) {
        checks.push({
          id: 'auth_health',
          label: '2. Auth Service Reachability & Session',
          status: 'FAIL',
          detail: `Auth error: ${error.message}`,
          durationMs: Date.now() - t2,
        });
      } else if (data?.session?.user) {
        checks.push({
          id: 'auth_health',
          label: '2. Auth Service Reachability & Session',
          status: 'PASS',
          detail: `Authenticated JWT active for ${data.session.user.email || data.session.user.id}.`,
          durationMs: Date.now() - t2,
        });
      } else {
        checks.push({
          id: 'auth_health',
          label: '2. Auth Service Reachability & Session',
          status: 'WARN',
          detail: 'Supabase Auth reachable (no active Admin JWT signed in yet).',
          durationMs: Date.now() - t2,
        });
      }
    } catch (e: unknown) {
      checks.push({
        id: 'auth_health',
        label: '2. Auth Service Reachability & Session',
        status: 'FAIL',
        detail: e instanceof Error ? e.message : String(e),
        durationMs: Date.now() - t2,
      });
    }
  }

  // 3. OpenAPI Schema Introspection
  const t3 = Date.now();
  const fullSchema = hasAnonKey ? await inspectPostgrestOpenApiFull(true) : { ok: false, tables: [], rpcs: [] };
  if (!hasAnonKey) {
    checks.push({
      id: 'openapi_schema',
      label: '3. PostgREST OpenAPI Schema',
      status: 'BLOCKED',
      detail: 'Blocked: requires VITE_SUPABASE_ANON_KEY to inspect /rest/v1/ OpenAPI definitions.',
      durationMs: Date.now() - t3,
    });
  } else if (fullSchema.ok) {
    checks.push({
      id: 'openapi_schema',
      label: '3. PostgREST OpenAPI Schema',
      status: 'PASS',
      detail: `Exposed ${fullSchema.tables.length} tables/views and ${fullSchema.rpcs.length} RPCs.`,
      durationMs: Date.now() - t3,
    });
  } else {
    checks.push({
      id: 'openapi_schema',
      label: '3. PostgREST OpenAPI Schema',
      status: 'FAIL',
      detail: 'Could not read /rest/v1/ OpenAPI schema (check URL, anon key, or RLS/API exposure).',
      durationMs: Date.now() - t3,
    });
  }

  const resolvedUsersSchema = fullSchema.ok
    ? fullSchema.tables.find(t => t.name === 'users')
    : undefined;
  const usersTableName = 'users';

  // 4. Non-PII User Count Head Query
  const t4 = Date.now();
  if (!supabase || !hasAnonKey) {
    checks.push({
      id: 'users_count',
      label: `4. Non-PII User Count (${usersTableName})`,
      status: 'BLOCKED',
      detail: 'Blocked: requires configured Supabase client.',
      durationMs: Date.now() - t4,
    });
  } else {
    const countCol = resolvedUsersSchema?.columns?.includes('id')
      ? 'id'
      : resolvedUsersSchema?.columns?.[0] || 'id';
    const countEndpoint = `${normalizedUrl}/rest/v1/${usersTableName}?select=${countCol}`;
    const { count, error } = await supabase
      .from(usersTableName)
      .select(countCol, { count: 'exact', head: true });
    if (error) {
      checks.push({
        id: 'users_count',
        label: `4. Non-PII User Count (${usersTableName})`,
        status: error.code === '42501' ? 'BLOCKED' : 'FAIL',
        detail: `${countEndpoint} -> ${error.code || 'ERR'}: ${error.message}`,
        durationMs: Date.now() - t4,
      });
    } else {
      checks.push({
        id: 'users_count',
        label: `4. Non-PII User Count (${usersTableName})`,
        status: 'PASS',
        detail: `${countEndpoint} returned ${count ?? 0} total rows in public.${usersTableName}.`,
        durationMs: Date.now() - t4,
      });
    }
  }

  // 5. Admin Authorization & admin_users check
  const t5 = Date.now();
  const activeCtx = getActiveAdminContext();
  if (!supabase || !hasAnonKey) {
    checks.push({
      id: 'admin_rbac',
      label: '5. Admin Role & admin_users Verification',
      status: 'BLOCKED',
      detail: 'Blocked: requires configured Supabase client.',
      durationMs: Date.now() - t5,
    });
  } else {
    const { data: adminRows, error: adminErr } = await supabase
      .from('admin_users')
      .select('id, identifier, role, is_active')
      .limit(5);
    if (adminErr) {
      checks.push({
        id: 'admin_rbac',
        label: '5. Admin Role & admin_users Verification',
        status: adminErr.code === '42501' ? 'BLOCKED' : 'FAIL',
        detail: `${adminErr.code || 'ERR'}: ${adminErr.message}`,
        durationMs: Date.now() - t5,
      });
    } else {
      checks.push({
        id: 'admin_rbac',
        label: '5. Admin Role & admin_users Verification',
        status: 'PASS',
        detail: `Verified ${adminRows?.length ?? 0} admin row(s) without password_hash; session role: ${activeCtx?.role || 'none'}.`,
        durationMs: Date.now() - t5,
      });
    }
  }

  // 6. Safe User Query (never returns password_hash)
  const t6 = Date.now();
  if (!supabase || !hasAnonKey) {
    checks.push({
      id: 'safe_user_projection',
      label: '6. Safe User Projection (No password_hash)',
      status: 'BLOCKED',
      detail: 'Blocked: requires configured Supabase client.',
      durationMs: Date.now() - t6,
    });
  } else {
    const sensitiveCols = new Set([
      'password_hash',
      'password_has',
      'password',
      'secret',
      'service_role_key',
      'private_key',
    ]);
    const exposedCols = (resolvedUsersSchema?.columns || []).filter(
      c => !sensitiveCols.has(c.toLowerCase())
    );
    const preferredSafeCols = [
      'id',
      'full_name',
      'name',
      'mobile',
      'phone',
      'is_active',
      'total_earning',
      'wallet_balance',
      'created_at',
    ].filter(c => exposedCols.includes(c));
    const safeSelectCols =
      preferredSafeCols.length > 0
        ? preferredSafeCols
        : exposedCols.length > 0
        ? exposedCols.slice(0, 6)
        : ['id'];

    const projEndpoint = `${normalizedUrl}/rest/v1/${usersTableName}?select=${safeSelectCols.join(',')}&limit=2`;
    const { data: sampleUsers, error: userErr } = await supabase
      .from(usersTableName)
      .select(safeSelectCols.join(', '))
      .limit(2);
    if (userErr) {
      checks.push({
        id: 'safe_user_projection',
        label: '6. Safe User Projection (No password_hash)',
        status: userErr.code === '42501' ? 'BLOCKED' : 'FAIL',
        detail: `${projEndpoint} -> ${userErr.code || 'ERR'}: ${userErr.message}`,
        durationMs: Date.now() - t6,
      });
    } else {
      const leaked =
        Array.isArray(sampleUsers) &&
        sampleUsers.some(
          u => u && typeof u === 'object' && ('password_hash' in u || 'password_has' in u)
        );
      checks.push({
        id: 'safe_user_projection',
        label: '6. Safe User Projection (No password_hash)',
        status: leaked ? 'FAIL' : 'PASS',
        detail: leaked
          ? `SECURITY FAIL: password_hash field appeared in public.${usersTableName} query response!`
          : `public.${usersTableName} (${projEndpoint}) returned ${sampleUsers?.length ?? 0} user record(s); password_hash absent.`,
        durationMs: Date.now() - t6,
      });
    }
  }

  // 7. Bookings Retrieval (fundora_bookings)
  const t7 = Date.now();
  if (!supabase || !hasAnonKey) {
    checks.push({
      id: 'bookings_read',
      label: '7. 180-Seat Bookings (fundora_bookings)',
      status: 'BLOCKED',
      detail: 'Blocked: requires configured Supabase client.',
      durationMs: Date.now() - t7,
    });
  } else {
    const { count, error } = await supabase
      .from('fundora_bookings')
      .select('id', { count: 'exact', head: true });
    checks.push({
      id: 'bookings_read',
      label: '7. 180-Seat Bookings (fundora_bookings)',
      status: error ? (error.code === '42501' ? 'BLOCKED' : 'FAIL') : 'PASS',
      detail: error ? `${error.code || 'ERR'}: ${error.message}` : `Accessible (${count ?? 0} rows).`,
      durationMs: Date.now() - t7,
    });
  }

  // 8. Payments & Withdrawals Retrieval
  const t8 = Date.now();
  if (!supabase || !hasAnonKey) {
    checks.push({
      id: 'payments_withdrawals',
      label: '8. Payments & Withdrawals Tables',
      status: 'BLOCKED',
      detail: 'Blocked: requires configured Supabase client.',
      durationMs: Date.now() - t8,
    });
  } else {
    const [prRes, wdRes] = await Promise.all([
      supabase.from('payment_requests').select('id', { count: 'exact', head: true }),
      supabase.from('fundora_withdrawals').select('id', { count: 'exact', head: true }),
    ]);
    const errMsgs: string[] = [];
    if (prRes.error) errMsgs.push(`payment_requests: ${prRes.error.message}`);
    if (wdRes.error) errMsgs.push(`fundora_withdrawals: ${wdRes.error.message}`);
    checks.push({
      id: 'payments_withdrawals',
      label: '8. Payments & Withdrawals Tables',
      status: errMsgs.length === 0 ? 'PASS' : errMsgs.length === 2 ? 'FAIL' : 'WARN',
      detail:
        errMsgs.length === 0
          ? `payment_requests (${prRes.count ?? 0}), fundora_withdrawals (${wdRes.count ?? 0}) accessible.`
          : errMsgs.join(' | '),
      durationMs: Date.now() - t8,
    });
  }

  // 9. Atomic RPC Availability (OpenAPI check)
  const t9 = Date.now();
  if (!hasAnonKey || !fullSchema.ok) {
    checks.push({
      id: 'atomic_rpcs',
      label: '9. Atomic Booking / Wallet / Payout RPCs',
      status: 'BLOCKED',
      detail: 'Blocked: OpenAPI specification unavailable to verify RPC paths.',
      durationMs: Date.now() - t9,
    });
  } else {
    const rpcSet = new Set(fullSchema.rpcs);
    const present = REQUIRED_ATOMIC_RPCS.filter(r => rpcSet.has(r));
    const missing = REQUIRED_ATOMIC_RPCS.filter(r => !rpcSet.has(r));
    checks.push({
      id: 'atomic_rpcs',
      label: '9. Atomic Booking / Wallet / Payout RPCs',
      status: missing.length === 0 ? 'PASS' : present.length > 0 ? 'WARN' : 'FAIL',
      detail:
        missing.length === 0
          ? `All ${present.length} core RPCs exposed in PostgreSQL.`
          : `Present (${present.length}/${REQUIRED_ATOMIC_RPCS.length}). Missing: ${missing.join(', ')}`,
      durationMs: Date.now() - t9,
    });
  }

  // 10. Realtime WebSocket & Storage Buckets
  if (!hasAnonKey || !supabase) {
    checks.push({
      id: 'realtime_storage',
      label: '10. Live Realtime WebSocket & Storage Buckets',
      status: 'BLOCKED',
      detail: 'Blocked: requires VITE_SUPABASE_ANON_KEY to test WebSocket and Storage buckets.',
      durationMs: 0,
    });
  } else {
    const [rtRes, bucketRes] = await Promise.all([
      runRealtimeChannelProbe(options?.realtimeTimeoutMs ?? 5000),
      supabase.storage.listBuckets(),
    ]);
    const bucketNames = Array.isArray(bucketRes.data) ? bucketRes.data.map(b => b.name) : [];
    const bucketDetail = bucketRes.error
      ? `Buckets error: ${bucketRes.error.message}`
      : `Buckets (${bucketNames.length}): ${bucketNames.join(', ') || 'none'}`;
    checks.push({
      id: 'realtime_storage',
      label: '10. Live Realtime WebSocket & Storage Buckets',
      status: rtRes.status,
      detail: `${rtRes.detail} · ${bucketDetail}`,
      durationMs: rtRes.durationMs,
    });
  }

  const summary = {
    pass: checks.filter(c => c.status === 'PASS').length,
    warn: checks.filter(c => c.status === 'WARN').length,
    fail: checks.filter(c => c.status === 'FAIL').length,
    blocked: checks.filter(c => c.status === 'BLOCKED').length,
  };

  return {
    executedAt: new Date().toISOString(),
    projectUrl: normalizedUrl,
    projectRef,
    isCanonicalProject,
    hasAnonKey,
    checks,
    summary,
  };
}
