import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  doesRecordMatchUser,
  enrichTransactionsWithUsers,
  extractMissingColumnFromPgError,
  isMissingColumnPgError,
} from '../src/lib/finvoyageDomainHelpers';
import { PaymentTransaction, UserProfile } from '../src/types/finvoyage';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

if (typeof (globalThis as any).localStorage === 'undefined') {
  (globalThis as any).localStorage = createMemoryStorage();
}
if (typeof (globalThis as any).sessionStorage === 'undefined') {
  (globalThis as any).sessionStorage = createMemoryStorage();
}

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function createFakeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...claims,
    })
  ).toString('base64url');
  return `${header}.${payload}.test_sig`;
}

async function setupMockSupabase(
  handler: (url: string, init?: RequestInit) => Promise<{
    status: number;
    body: unknown;
    headers?: Record<string, string>;
  }>
) {
  const mod = await import('node:module');
  const assetHook =
    typeof (mod as any).registerHooks === 'function'
      ? (mod as any).registerHooks({
          load(url: string, context: unknown, nextLoad: (u: string, c: unknown) => unknown) {
            if (/\.(jpg|jpeg|png|webp|svg)$/i.test(url)) {
              return {
                format: 'module',
                shortCircuit: true,
                source: 'export default "stub-asset.jpg";',
              };
            }
            return nextLoad(url, context);
          },
        })
      : null;

  const { saveSupabaseConfig, clearSupabaseConfig } = await import('../src/lib/supabase');
  const { signOutAdmin } = await import('../src/lib/authService');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
    const res = await handler(url, init);
    return new Response(res.body === null ? null : JSON.stringify(res.body), {
      status: res.status,
      headers: {
        'Content-Type': 'application/json',
        ...(res.headers || {}),
      },
    });
  }) as typeof fetch;

  localStorage.clear();
  sessionStorage.clear();
  saveSupabaseConfig(
    'https://qpotumngfypjpaazbdgz.supabase.co',
    createFakeJwt({ role: 'anon', ref: 'qpotumngfypjpaazbdgz' })
  );

  return async () => {
    await signOutAdmin();
    clearSupabaseConfig();
    localStorage.clear();
    sessionStorage.clear();
    globalThis.fetch = originalFetch;
    assetHook?.deregister?.();
  };
}

test('Zero fundora_users references remain in executable source files or diagnostic scripts', () => {
  const filesToCheck = [
    'src/lib/finvoyageService.ts',
    'src/lib/connectionDiagnostics.ts',
    'src/lib/finvoyageDomainHelpers.ts',
    'src/components/admin/AdminDashboard.tsx',
    'src/components/admin/SupabaseSetupTab.tsx',
    'src/components/admin/sections/DashboardSection.tsx',
    'src/components/admin/sections/LiveUsersSection.tsx',
    'src/components/admin/sections/NotificationsSection.tsx',
    'src/components/admin/sections/ReferralManagementSection.tsx',
    'src/components/admin/sections/ApkVersionManagementSection.tsx',
    'scripts/verify-supabase-connection.ts',
  ];

  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.doesNotMatch(
      content,
      /fundora_users/,
      `${rel} must contain zero fundora_users references`
    );
  }

  const dashboardSectionSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/admin/sections/DashboardSection.tsx'),
    'utf8'
  );
  assert.match(dashboardSectionSrc, /endpointProbed/);

  const adminDashboardSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/admin/AdminDashboard.tsx'),
    'utf8'
  );
  assert.match(adminDashboardSrc, /usersWatch = \['users'\]\.filter\(hasTable\)/);
  assert.match(adminDashboardSrc, /enrichTransactionsWithUsers/);
});

test('fetchUsersWithDiagnostics queries public.users with OpenAPI-verified columns, excludes password_hash, and paginates >1000 users', async () => {
  const requestedTables: string[] = [];
  const requestedSelects: string[] = [];

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: {
          paths: {
            '/users': { get: {} },
          },
          definitions: {
            users: {
              properties: {
                id: { type: 'integer' },
                name: { type: 'string' },
                phone: { type: 'string' },
                password_hash: { type: 'string' },
                password_has: { type: 'string' },
                is_active: { type: 'boolean' },
                created_at: { type: 'string' },
              },
            },
          },
        },
      };
    }

    if (url.includes('/rest/v1/')) {
      const parsed = new URL(url);
      const table = parsed.pathname.split('/rest/v1/')[1];
      requestedTables.push(table);
      requestedSelects.push(parsed.searchParams.get('select') || '');

      const offset = Number(parsed.searchParams.get('offset') || '0');
      const total = 1002;
      if (offset === 0) {
        const page1 = Array.from({ length: 1000 }, (_, i) => ({
          id: i + 1,
          name: i === 0 ? 'Legacy APK User' : `User ${i + 1}`,
          phone: `980000${String(i + 1).padStart(4, '0')}`,
          is_active: true,
          created_at: '2026-10-01T10:00:00Z',
        }));
        return {
          status: 200,
          body: page1,
          headers: { 'content-range': `0-999/${total}` },
        };
      }
      return {
        status: 200,
        body: [
          {
            id: 1001,
            name: 'New Android User 1001',
            phone: '9800001001',
            is_active: true,
            created_at: '2026-12-16T10:00:00Z',
          },
          {
            id: 1002,
            name: 'New Android User 1002',
            phone: '9800001002',
            is_active: true,
            created_at: '2026-12-17T06:00:00Z',
          },
        ],
        headers: { 'content-range': `1000-1001/${total}` },
      };
    }

    return { status: 404, body: { message: 'Not found' } };
  });

  try {
    const { fetchUsersWithDiagnostics, inspectPostgrestOpenApiFull } = await import(
      '../src/lib/finvoyageService'
    );
    await inspectPostgrestOpenApiFull(true);
    const res = await fetchUsersWithDiagnostics();
    assert.equal(res.status, 'success');
    assert.equal(res.tableProbed, 'users');
    assert.match(
      res.endpointProbed || '',
      /^https:\/\/qpotumngfypjpaazbdgz\.supabase\.co\/rest\/v1\/users/
    );
    assert.equal(res.data.length, 1002);
    assert.equal(res.rowCount, 1002);
    assert.equal(res.data[0].full_name, 'Legacy APK User');
    assert.equal(res.data[1001].full_name, 'New Android User 1002');
    assert.ok(requestedTables.every(t => t === 'users'));
    assert.ok(
      requestedSelects.every(s => !s.includes('password_hash') && !s.includes('password_has'))
    );
    assert.ok(
      requestedSelects.every(s => !s.includes('referred_by_user_id') && !s.includes('total_earning'))
    );
  } finally {
    await cleanup();
  }
});

test('queryExactTable strips missing 42703 columns automatically and never mislabels 42703 as missing table', async () => {
  const selectsSeen: string[] = [];

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      // Simulate OpenAPI unavailable so fallback column stripping is exercised
      return { status: 500, body: { message: 'OpenAPI disabled' } };
    }
    if (url.includes('/rest/v1/users')) {
      const parsed = new URL(url);
      const select = parsed.searchParams.get('select') || '';
      selectsSeen.push(select);
      if (select.includes('total_earning')) {
        return {
          status: 400,
          body: { code: '42703', message: 'column users.total_earning does not exist' },
        };
      }
      if (select.includes('mobile')) {
        return {
          status: 400,
          body: { code: '42703', message: 'column users.mobile does not exist' },
        };
      }
      return {
        status: 200,
        body: [{ id: 15, full_name: 'Recovered User', created_at: '2026-12-01T00:00:00Z' }],
      };
    }
    if (url.includes('/rest/v1/broken_cols')) {
      return {
        status: 400,
        body: { code: '42703', message: 'column broken_cols.unknown_col does not exist' },
      };
    }
    return { status: 404, body: { code: 'PGRST205', message: 'Not found' } };
  });

  try {
    assert.equal(
      extractMissingColumnFromPgError('column users.mobile does not exist'),
      'mobile'
    );
    assert.equal(
      extractMissingColumnFromPgError(
        "Could not find the 'referral_code' column of 'users' in the schema cache"
      ),
      'referral_code'
    );
    assert.equal(isMissingColumnPgError('42703', 'column x does not exist'), true);

    const { queryExactTable, inspectPostgrestOpenApiFull } = await import(
      '../src/lib/finvoyageService'
    );
    await inspectPostgrestOpenApiFull(true);
    const recovered = await queryExactTable<Record<string, unknown>>(
      'users',
      row => row,
      { orderCol: 'created_at' }
    );
    assert.equal(recovered.error, null);
    assert.equal(recovered.data.length, 1);
    assert.equal(recovered.data[0].full_name, 'Recovered User');
    assert.ok(selectsSeen.some(s => s.includes('total_earning')));
    assert.ok(!selectsSeen[selectsSeen.length - 1].includes('total_earning'));
    assert.ok(!selectsSeen[selectsSeen.length - 1].includes('mobile'));

    const colErr = await queryExactTable<Record<string, unknown>>(
      'broken_cols',
      row => row,
      { limit: 1 }
    );
    assert.ok(colErr.error);
    assert.match(colErr.error!, /Column mismatch on public\.broken_cols/i);
    assert.doesNotMatch(colErr.error!, /Table public\.broken_cols does not exist/i);
  } finally {
    await cleanup();
  }
});

test('runBackendConnectionDiagnostics Checks #4 & #6 use public.users and OpenAPI-verified safe columns only', async () => {
  const queriesHit: { table: string; select: string | null }[] = [];

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: {
          paths: {
            '/users': { get: {} },
            '/admin_users': { get: {} },
            '/fundora_bookings': { get: {} },
            '/payment_requests': { get: {} },
            '/fundora_withdrawals': { get: {} },
            '/rpc/get_seat_availability': { post: {} },
            '/rpc/submit_booking_payment_atomic': { post: {} },
            '/rpc/verify_booking_payment_atomic': { post: {} },
            '/rpc/adjust_fundora_wallet_atomic': { post: {} },
            '/rpc/process_fundora_withdrawal_atomic': { post: {} },
            '/rpc/approve_deposit_atomic': { post: {} },
            '/rpc/process_withdrawal_atomic': { post: {} },
            '/rpc/publish_monthly_winner': { post: {} },
          },
          definitions: {
            users: {
              properties: {
                id: { type: 'integer' },
                name: { type: 'string' },
                phone: { type: 'string' },
                password_hash: { type: 'string' },
                created_at: { type: 'string' },
              },
            },
            admin_users: {
              properties: {
                id: { type: 'string' },
                identifier: { type: 'string' },
                role: { type: 'string' },
                is_active: { type: 'boolean' },
              },
            },
          },
        },
      };
    }

    if (url.includes('/rest/v1/')) {
      const parsed = new URL(url);
      const table = parsed.pathname.split('/rest/v1/')[1];
      const select = parsed.searchParams.get('select');
      queriesHit.push({ table, select });

      if (table === 'users') {
        assert.ok(
          !select?.includes('full_name'),
          'must not assume full_name when OpenAPI exposes name'
        );
        assert.ok(!select?.includes('mobile'), 'must not assume mobile when OpenAPI exposes phone');
        assert.ok(!select?.includes('total_earning'), 'must not assume total_earning when missing');
        assert.ok(!select?.includes('password_hash'), 'must never select password_hash');
        return {
          status: 200,
          body: [
            {
              id: 7,
              name: 'Live App User',
              phone: '9911223344',
              created_at: '2026-12-10T00:00:00Z',
            },
          ],
          headers: { 'content-range': '0-0/42' },
        };
      }
      if (table === 'admin_users') {
        return {
          status: 200,
          body: [
            {
              id: 'a2163b72-9f0a-4352-9472-b574858e500e',
              identifier: 'skimraiali786@gmail.com',
              role: 'super_admin',
              is_active: true,
            },
          ],
        };
      }
      return { status: 200, body: [], headers: { 'content-range': '0-0/0' } };
    }

    if (url.includes('/storage/v1/bucket')) {
      return { status: 200, body: [] };
    }

    return { status: 200, body: {} };
  });

  try {
    const { runBackendConnectionDiagnostics } = await import('../src/lib/connectionDiagnostics');
    const suite = await runBackendConnectionDiagnostics({ realtimeTimeoutMs: 25 });
    const countCheck = suite.checks.find(c => c.id === 'users_count');
    const safeCheck = suite.checks.find(c => c.id === 'safe_user_projection');
    assert.equal(countCheck?.status, 'PASS');
    assert.match(countCheck!.detail, /public\.users/);
    assert.equal(safeCheck?.status, 'PASS');
    assert.match(safeCheck!.detail, /public\.users/);
    assert.ok(!queriesHit.some(q => q.table === 'fundora_users'));
  } finally {
    await cleanup();
  }
});

test('toggleUserDeactivation falls back to is_active on public.users when is_deactivated column is absent', async () => {
  const superAdminId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const superAdminEmail = 'skimraiali786@gmail.com';
  const superJwt = createFakeJwt({ sub: superAdminId, email: superAdminEmail, aal: 'aal2' });

  let updatedBody: Record<string, unknown> | null = null;
  let updatedTable = '';

  const cleanup = await setupMockSupabase(async (url, init) => {
    if (url.includes('/auth/v1/token?grant_type=password') || url.includes('/auth/v1/user')) {
      return {
        status: 200,
        body: {
          access_token: superJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'super-ref',
          user: {
            id: superAdminId,
            email: superAdminEmail,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: {},
            user_metadata: { full_name: 'Super Admin' },
            factors: [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified' }],
          },
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return { status: 200, body: [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified' }] };
    }
    if (url.includes('/auth/v1/logout')) {
      return { status: 204, body: {} };
    }
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: {
          paths: {
            '/users': { get: {} },
            '/admin_users': { get: {} },
            '/admin_activity_logs': { post: {} },
          },
          definitions: {
            users: {
              properties: {
                id: { type: 'integer' },
                is_active: { type: 'boolean' },
                updated_at: { type: 'string' },
              },
            },
            admin_users: {
              properties: {
                id: { type: 'string' },
                identifier: { type: 'string' },
                full_name: { type: 'string' },
                role: { type: 'string' },
                permissions: { type: 'object' },
                is_active: { type: 'boolean' },
              },
            },
            admin_activity_logs: {
              properties: {
                id: { type: 'string' },
                admin_email: { type: 'string' },
                action: { type: 'string' },
                module: { type: 'string' },
                details: { type: 'string' },
              },
            },
          },
        },
      };
    }

    if (url.includes('/rest/v1/admin_users')) {
      return {
        status: 200,
        body: {
          id: superAdminId,
          identifier: superAdminEmail,
          full_name: 'Super Admin',
          role: 'super_admin',
          permissions: { users: true },
          is_active: true,
        },
      };
    }

    if (url.includes('/rest/v1/users')) {
      updatedTable = 'users';
      if ((init?.method || 'GET').toUpperCase() === 'PATCH') {
        updatedBody = JSON.parse(String(init?.body || '{}'));
        return { status: 200, body: [] };
      }
      return { status: 200, body: { id: 15, is_active: true } };
    }

    if (url.includes('/rest/v1/admin_activity_logs')) {
      return { status: 201, body: [] };
    }

    return { status: 200, body: [] };
  });

  try {
    const { signInAdmin } = await import('../src/lib/authService');
    const { toggleUserDeactivation, inspectPostgrestOpenApiFull } = await import(
      '../src/lib/finvoyageService'
    );
    const login = await signInAdmin(superAdminEmail, 'SuperPass#2026');
    assert.equal(login.success, true);

    await inspectPostgrestOpenApiFull(true);
    await toggleUserDeactivation('15', true);
    assert.equal(updatedTable, 'users');
    assert.ok(updatedBody);
    assert.equal((updatedBody as Record<string, unknown>).is_active, false);
    assert.equal('is_deactivated' in (updatedBody as Record<string, unknown>), false);
  } finally {
    await cleanup();
  }
});

test('doesRecordMatchUser and enrichTransactionsWithUsers link FV-prefixed and phone-matched Android records to public.users', () => {
  const users: UserProfile[] = [
    {
      id: '15',
      customer_id: 'FV-15',
      full_name: 'Aarav Sharma',
      phone: '+91 9876543210',
      wallet_balance: 500,
      wallet_balance_available: true,
      is_blocked: false,
      created_at: '2026-12-01T00:00:00Z',
    },
  ];

  const txs: PaymentTransaction[] = [
    {
      id: 'dep-1',
      user_id: 'FV-15',
      amount: 250,
      type: 'deposit',
      status: 'pending',
      created_at: '2026-12-16T00:00:00Z',
    },
    {
      id: 'wd-1',
      user_id: '',
      user_phone: '9876543210',
      amount: 100,
      type: 'withdrawal',
      status: 'pending',
      created_at: '2026-12-16T01:00:00Z',
    },
  ];

  assert.equal(doesRecordMatchUser(users[0], txs[0]), true);
  assert.equal(doesRecordMatchUser(users[0], txs[1]), true);

  const enriched = enrichTransactionsWithUsers(txs, users);
  assert.equal(enriched[0].user_name, 'Aarav Sharma');
  assert.equal(enriched[0].user_phone, '+91 9876543210');
  assert.equal(enriched[1].user_name, 'Aarav Sharma');
});
