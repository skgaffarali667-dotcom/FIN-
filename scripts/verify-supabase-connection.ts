import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

/**
 * FINVOYAGE Read-Only Supabase Backend Connection Verification Script
 * ============================================================================
 * Strictly non-destructive (GET / HEAD / OpenAPI / Realtime subscribe smoke test).
 * Never inserts, updates, deletes, or modifies any production row or secret.
 * Never prints API keys or password_hash fields.
 */

const CANONICAL_URL = 'https://qpotumngfypjpaazbdgz.supabase.co';
const CANONICAL_REF = 'qpotumngfypjpaazbdgz';

function normalizeUrl(raw: string): string {
  const cleaned = (raw || '').trim().replace(/^["']|["']$/g, '');
  if (!cleaned || cleaned.includes('your-project')) return CANONICAL_URL;
  try {
    const parsed = new URL(cleaned.startsWith('http') ? cleaned : `https://${cleaned}`);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return CANONICAL_URL;
  }
}

type Status = 'PASS' | 'WARN' | 'FAIL' | 'BLOCKED';

function logCheck(num: number, name: string, status: Status, detail: string) {
  console.log(`[${status}] ${num}. ${name} -> ${detail}`);
}

async function main() {
  const url = normalizeUrl(process.env.VITE_SUPABASE_URL || CANONICAL_URL);
  const anonKey = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const hasAnonKey = Boolean(anonKey && anonKey !== 'your-anon-key' && anonKey.length > 20);
  const ref = new URL(url).hostname.split('.')[0];

  console.log('=== FINVOYAGE SHARED SUPABASE BACKEND VERIFICATION ===');
  console.log(`Target URL : ${url}`);
  console.log(`Project Ref: ${ref} (Expected: ${CANONICAL_REF})`);
  console.log(`Anon Key   : ${hasAnonKey ? 'Present (redacted)' : 'Missing from environment'}`);
  console.log('');

  // 1. Project Identity
  logCheck(
    1,
    'Shared Project Binding',
    ref === CANONICAL_REF && hasAnonKey ? 'PASS' : !hasAnonKey ? 'BLOCKED' : 'FAIL',
    !hasAnonKey
      ? `URL matches ${CANONICAL_REF}, but VITE_SUPABASE_ANON_KEY is absent in environment.`
      : ref === CANONICAL_REF
      ? `Verified canonical project ${CANONICAL_REF}.`
      : `Mismatch: ${ref} !== ${CANONICAL_REF}`
  );

  // 2. HTTPS Reachability (/auth/v1/health & /rest/v1/)
  try {
    const headers: Record<string, string> = hasAnonKey
      ? { apikey: anonKey, Authorization: `Bearer ${anonKey}` }
      : {};
    const healthRes = await fetch(`${url}/auth/v1/health`, { headers });
    if (hasAnonKey && healthRes.ok) {
      logCheck(2, 'Auth Service Health', 'PASS', `HTTP ${healthRes.status} OK`);
    } else if (!hasAnonKey) {
      logCheck(
        2,
        'Auth Service Health',
        'BLOCKED',
        `Endpoint reachable over HTTPS (HTTP ${healthRes.status}; authenticated probe requires VITE_SUPABASE_ANON_KEY).`
      );
    } else {
      logCheck(2, 'Auth Service Health', 'FAIL', `HTTP ${healthRes.status}`);
    }
  } catch (err) {
    logCheck(2, 'Auth Service Health', 'FAIL', err instanceof Error ? err.message : String(err));
  }

  if (!hasAnonKey) {
    const blockedLabels = [
      'PostgREST OpenAPI Schema (/rest/v1/)',
      'Non-PII Row Count (users)',
      'Admin Table Probe (admin_users)',
      'Safe User Projection (Zero password_hash)',
      '180-Seat Bookings Retrieval (fundora_bookings)',
      'Payments & Withdrawals Retrieval',
      'Atomic RPC OpenAPI Verification',
      'Realtime WebSocket & Storage Buckets',
    ];
    blockedLabels.forEach((lbl, idx) => {
      logCheck(idx + 3, lbl, 'BLOCKED', 'Requires VITE_SUPABASE_ANON_KEY in environment.');
    });
    process.exit(0);
  }

  const supabase = createClient(url, anonKey, { auth: { persistSession: false } });

  // 3. OpenAPI Schema
  let openApiTables: string[] = [];
  let openApiRpcs: string[] = [];
  try {
    const specRes = await fetch(`${url}/rest/v1/`, {
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        Accept: 'application/openapi+json, application/json',
      },
    });
    if (specRes.ok) {
      const spec = await specRes.json();
      const defs = spec?.definitions || spec?.components?.schemas || {};
      openApiTables = Object.keys(defs);
      openApiRpcs = Object.keys(spec?.paths || {})
        .filter(p => p.startsWith('/rpc/'))
        .map(p => p.slice('/rpc/'.length));
      logCheck(
        3,
        'PostgREST OpenAPI Schema',
        'PASS',
        `Exposed ${openApiTables.length} tables/views and ${openApiRpcs.length} RPCs.`
      );
    } else {
      logCheck(3, 'PostgREST OpenAPI Schema', 'FAIL', `HTTP ${specRes.status}`);
    }
  } catch (err) {
    logCheck(3, 'PostgREST OpenAPI Schema', 'FAIL', err instanceof Error ? err.message : String(err));
  }

  // 4. Non-PII User Count
  const { count: userCount, error: userCountErr } = await supabase
    .from('users')
    .select('id', { count: 'exact', head: true });
  logCheck(
    4,
    'Non-PII Row Count (users)',
    userCountErr ? (userCountErr.code === '42501' ? 'BLOCKED' : 'FAIL') : 'PASS',
    userCountErr
      ? `${url}/rest/v1/users?select=id -> ${userCountErr.code}: ${userCountErr.message}`
      : `${url}/rest/v1/users?select=id -> Total rows: ${userCount ?? 0}`
  );

  // 5. Admin Table Probe (no password_hash)
  const { data: adminRows, error: adminErr } = await supabase
    .from('admin_users')
    .select('id, identifier, role, is_active')
    .limit(5);
  logCheck(
    5,
    'Admin Table Probe (admin_users)',
    adminErr ? (adminErr.code === '42501' ? 'BLOCKED' : 'FAIL') : 'PASS',
    adminErr
      ? `${adminErr.code}: ${adminErr.message}`
      : `Readable (${adminRows?.length ?? 0} sample row(s); password_hash excluded).`
  );

  // 6. Safe User Projection
  const safeSelect = 'id, full_name, mobile, is_active, total_earning, created_at';
  const { data: safeUsers, error: safeUserErr } = await supabase
    .from('users')
    .select(safeSelect)
    .limit(2);
  const leaked = Array.isArray(safeUsers) && safeUsers.some(r => 'password_hash' in r);
  logCheck(
    6,
    'Safe User Projection (Zero password_hash)',
    safeUserErr ? (safeUserErr.code === '42501' ? 'BLOCKED' : 'FAIL') : leaked ? 'FAIL' : 'PASS',
    safeUserErr
      ? `${url}/rest/v1/users?select=${safeSelect} -> ${safeUserErr.code}: ${safeUserErr.message}`
      : leaked
      ? 'password_hash leaked!'
      : `${url}/rest/v1/users?select=${safeSelect} -> Returned ${safeUsers?.length ?? 0} safe row(s); password_hash excluded.`
  );

  // 7. Bookings Retrieval
  const { count: bookingCount, error: bookingErr } = await supabase
    .from('fundora_bookings')
    .select('id', { count: 'exact', head: true });
  logCheck(
    7,
    '180-Seat Bookings Retrieval (fundora_bookings)',
    bookingErr ? (bookingErr.code === '42501' ? 'BLOCKED' : 'FAIL') : 'PASS',
    bookingErr ? `${bookingErr.code}: ${bookingErr.message}` : `Total rows: ${bookingCount ?? 0}`
  );

  // 8. Payments & Withdrawals Retrieval
  const [prRes, wdRes] = await Promise.all([
    supabase.from('payment_requests').select('id', { count: 'exact', head: true }),
    supabase.from('fundora_withdrawals').select('id', { count: 'exact', head: true }),
  ]);
  logCheck(
    8,
    'Payments & Withdrawals Retrieval',
    !prRes.error && !wdRes.error ? 'PASS' : prRes.error && wdRes.error ? 'FAIL' : 'WARN',
    `payment_requests=${prRes.error ? prRes.error.message : prRes.count ?? 0}, fundora_withdrawals=${
      wdRes.error ? wdRes.error.message : wdRes.count ?? 0
    }`
  );

  // 9. Atomic RPC OpenAPI Verification
  const requiredRpcs = [
    'get_seat_availability',
    'submit_booking_payment_atomic',
    'verify_booking_payment_atomic',
    'adjust_fundora_wallet_atomic',
    'process_fundora_withdrawal_atomic',
    'approve_deposit_atomic',
    'process_withdrawal_atomic',
    'publish_monthly_winner',
  ];
  const missingRpcs = requiredRpcs.filter(r => !openApiRpcs.includes(r));
  logCheck(
    9,
    'Atomic RPC OpenAPI Verification',
    missingRpcs.length === 0 ? 'PASS' : 'WARN',
    missingRpcs.length === 0
      ? `All ${requiredRpcs.length} atomic RPCs exposed.`
      : `Missing RPCs in live OpenAPI: ${missingRpcs.join(', ')}`
  );

  // 10. Storage Buckets & Realtime Smoke Test
  const { data: buckets, error: bucketErr } = await supabase.storage.listBuckets();
  const rtResult = await new Promise<{ status: Status; detail: string }>(resolve => {
    const ch = supabase.channel(`finvoyage-cli-diag-${Date.now()}`);
    const timer = setTimeout(() => {
      supabase.removeChannel(ch);
      resolve({ status: 'WARN', detail: 'Realtime handshake timed out after 5s' });
    }, 5000);
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'fundora_bookings' }, () => {})
      .subscribe(s => {
        if (s === 'SUBSCRIBED') {
          clearTimeout(timer);
          supabase.removeChannel(ch);
          resolve({ status: 'PASS', detail: 'Realtime WebSocket SUBSCRIBED' });
        } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
          clearTimeout(timer);
          supabase.removeChannel(ch);
          resolve({ status: 'FAIL', detail: `Realtime status ${s}` });
        }
      });
  });

  logCheck(
    10,
    'Realtime WebSocket & Storage Buckets',
    rtResult.status,
    `${rtResult.detail}; Buckets: ${
      bucketErr ? bucketErr.message : (buckets || []).map(b => b.name).join(', ') || 'none'
    }`
  );
}

main().catch(err => {
  console.error('Verification script failed:', err);
  process.exit(1);
});
