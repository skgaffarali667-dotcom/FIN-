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

test('Zero fundora_users REST queries remain and AdminDashboard never subscribes to public.users view', () => {
  const filesToCheck = [
    'src/lib/finvoyageService.ts',
    'src/lib/connectionDiagnostics.ts',
    'src/lib/finvoyageDomainHelpers.ts',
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
  assert.doesNotMatch(
    adminDashboardSrc,
    /usersWatch\s*=\s*\['users'\]/,
    'AdminDashboard must not subscribe Realtime to the public.users view'
  );
  assert.match(
    adminDashboardSrc,
    /isSuperAdmin\s*&&\s*jwtValid\s*&&\s*fullSchema\.ok\s*&&\s*exposed\.has\('fundora_users'\)/,
    'fundora_users Realtime subscription must be restricted to authenticated Super Admin sessions'
  );
  assert.match(adminDashboardSrc, /fetchUsersWithDiagnostics\(\)/);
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

test('17-column public.users view excludes password columns and maps profile/nominee/photo fields safely', async () => {
  const requestedSelects: string[] = [];
  const repairedColumns = [
    'id',
    'mobile',
    'full_name',
    'referred_by',
    'is_active',
    'total_earning',
    'role',
    'bio',
    'address',
    'nominee_name',
    'nominee_address',
    'nominee_relation',
    'profile_photo_base64',
    'cover_photo_base64',
    'created_at',
    'referral_code',
    'auth_user_id',
  ];

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      const properties: Record<string, { type: string }> = {};
      for (const col of [...repairedColumns, 'password_hash', 'password_has']) {
        properties[col] = { type: 'string' };
      }
      return {
        status: 200,
        body: {
          paths: { '/users': { get: {} } },
          definitions: { users: { properties } },
        },
      };
    }

    if (url.includes('/rest/v1/users')) {
      const parsed = new URL(url);
      requestedSelects.push(parsed.searchParams.get('select') || '');
      return {
        status: 200,
        body: [
          {
            id: 21,
            mobile: '9876500001',
            full_name: 'Maya Verma',
            referred_by: 'REF100',
            is_active: true,
            total_earning: 1500,
            role: 'user',
            bio: 'Member since launch',
            address: 'Kolkata, WB',
            nominee_name: 'Ravi Verma',
            nominee_address: 'Howrah, WB',
            nominee_relation: 'Brother',
            profile_photo_base64: 'data:image/png;base64,iVBORw0KGgo=',
            cover_photo_base64: null,
            created_at: '2026-11-01T10:00:00Z',
            referral_code: 'MAYA21',
            auth_user_id: 'uuid-maya-21',
          },
        ],
        headers: { 'content-range': '0-0/1' },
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
    assert.equal(res.data.length, 1);

    const selectCols = (requestedSelects[0] || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    for (const col of repairedColumns) {
      assert.ok(selectCols.includes(col), `Expected select to include ${col}`);
    }
    assert.ok(!selectCols.includes('password_hash'));
    assert.ok(!selectCols.includes('password_has'));

    const u = res.data[0];
    assert.equal(u.referral_code, 'MAYA21');
    assert.equal(u.referral_code_available, true);
    assert.equal(u.auth_user_id, 'uuid-maya-21');
    assert.equal(u.auth_user_id_available, true);
    assert.equal(u.bio, 'Member since launch');
    assert.equal(u.address, 'Kolkata, WB');
    assert.equal(u.nominee_name, 'Ravi Verma');
    assert.equal(u.nominee_address, 'Howrah, WB');
    assert.equal(u.nominee_relation, 'Brother');
    assert.equal(u.profile_photo_base64, 'data:image/png;base64,iVBORw0KGgo=');
    assert.equal(u.cover_photo_base64, null);
    assert.equal(u.is_blocked_available, false);
    assert.equal(u.admin_notes_available, false);
    assert.equal(u.wallet_balance_available, false);
  } finally {
    await cleanup();
  }
});

test('OpenAPI failure uses safe fallback columns including referral_code and auth_user_id without password columns', async () => {
  const selectsSeen: string[] = [];

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return { status: 401, body: { message: 'OpenAPI unauthorized' } };
    }
    if (url.includes('/rest/v1/users')) {
      const parsed = new URL(url);
      selectsSeen.push(parsed.searchParams.get('select') || '');
      return {
        status: 200,
        body: [
          {
            id: 42,
            mobile: '9999988888',
            full_name: 'Fallback User',
            referred_by: 'ROOT01',
            is_active: true,
            total_earning: 250,
            role: 'user',
            created_at: '2026-12-01T00:00:00Z',
            referral_code: 'FALL42',
            auth_user_id: 'auth-42',
          },
        ],
        headers: { 'content-range': '0-0/1' },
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
    const cols = (selectsSeen[0] || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    assert.deepEqual(cols, [
      'id',
      'mobile',
      'full_name',
      'referred_by',
      'is_active',
      'wallet_balance',
      'total_earning',
      'role',
      'created_at',
      'referral_code',
      'auth_user_id',
    ]);
    assert.ok(!cols.includes('password_hash'));
    assert.ok(!cols.includes('password_has'));
    assert.equal(res.data[0].referral_code, 'FALL42');
    assert.equal(res.data[0].auth_user_id, 'auth-42');
    assert.equal(res.data[0].bio, undefined);
  } finally {
    await cleanup();
  }
});

test('OpenAPI failure: toggleUserDeactivation updates only is_active; block, notes, and wallet fail unavailable with zero writes', async () => {
  const superAdminId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const superAdminEmail = 'skimraiali786@gmail.com';
  const superJwt = createFakeJwt({ sub: superAdminId, email: superAdminEmail, aal: 'aal2' });

  const userPatches: Record<string, unknown>[] = [];
  const userSelects: string[] = [];
  let walletRpcCalls = 0;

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
      return { status: 500, body: { message: 'OpenAPI unavailable' } };
    }
    if (url.includes('/rest/v1/admin_users')) {
      return {
        status: 200,
        body: {
          id: superAdminId,
          identifier: superAdminEmail,
          full_name: 'Super Admin',
          role: 'super_admin',
          permissions: { users: true, wallets: true },
          is_active: true,
        },
      };
    }
    if (url.includes('/rest/v1/rpc/adjust_fundora_wallet_atomic')) {
      walletRpcCalls++;
      return { status: 404, body: { message: 'Not found' } };
    }
    if (url.includes('/rest/v1/users')) {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PATCH') {
        userPatches.push(JSON.parse(String(init?.body || '{}')));
        return { status: 200, body: [] };
      }
      userSelects.push(new URL(url).searchParams.get('select') || '');
      return { status: 200, body: { id: 15, is_active: true } };
    }
    if (url.includes('/rest/v1/admin_activity_logs')) {
      return { status: 201, body: [] };
    }
    return { status: 200, body: [] };
  });

  try {
    const { signInAdmin } = await import('../src/lib/authService');
    const {
      toggleUserDeactivation,
      toggleUserBlockStatus,
      updateUserAdminNotes,
      adjustUserWallet,
      inspectPostgrestOpenApiFull,
    } = await import('../src/lib/finvoyageService');

    const login = await signInAdmin(superAdminEmail, 'SuperPass#2026');
    assert.equal(login.success, true);

    await inspectPostgrestOpenApiFull(true);

    // Block and Admin Notes must throw unavailable and perform zero PATCH calls
    await assert.rejects(
      () => toggleUserBlockStatus('15', true),
      /unavailable/i
    );
    await assert.rejects(
      () => updateUserAdminNotes('15', 'KYC checked'),
      /unavailable/i
    );
    assert.equal(userPatches.length, 0, 'Block and Admin Notes must not write when schema is unverified');

    // Wallet adjustment must fail closed with zero fake updates
    await assert.rejects(
      () => adjustUserWallet('15', 100, 'Test credit', 'credit', 'ref-1'),
      /adjust_fundora_wallet_atomic/i
    );
    assert.equal(walletRpcCalls, 0);
    assert.equal(userPatches.length, 0);

    // Deactivation & reactivation must send ONLY is_active (no is_deactivated, no updated_at)
    await toggleUserDeactivation('15', true);
    await toggleUserDeactivation('15', false);
    assert.equal(userPatches.length, 2);
    assert.deepEqual(userPatches[0], { is_active: false });
    assert.deepEqual(userPatches[1], { is_active: true });
    assert.ok(userSelects.every(s => !s.includes('is_deactivated') && !s.includes('updated_at')));
  } finally {
    await cleanup();
  }
});

test('17-column verified schema without is_blocked or admin_notes rejects block and admin notes honestly', async () => {
  const superAdminId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const superAdminEmail = 'skimraiali786@gmail.com';
  const superJwt = createFakeJwt({ sub: superAdminId, email: superAdminEmail, aal: 'aal2' });
  const userPatches: Record<string, unknown>[] = [];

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
          paths: { '/users': { get: {} }, '/admin_users': { get: {} } },
          definitions: {
            users: {
              properties: {
                id: { type: 'integer' },
                mobile: { type: 'string' },
                full_name: { type: 'string' },
                referred_by: { type: 'string' },
                is_active: { type: 'boolean' },
                total_earning: { type: 'number' },
                role: { type: 'string' },
                bio: { type: 'string' },
                address: { type: 'string' },
                nominee_name: { type: 'string' },
                nominee_address: { type: 'string' },
                nominee_relation: { type: 'string' },
                profile_photo_base64: { type: 'string' },
                cover_photo_base64: { type: 'string' },
                created_at: { type: 'string' },
                referral_code: { type: 'string' },
                auth_user_id: { type: 'string' },
              },
            },
            admin_users: {
              properties: {
                id: { type: 'string' },
                identifier: { type: 'string' },
                role: { type: 'string' },
                permissions: { type: 'object' },
                is_active: { type: 'boolean' },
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
    if (url.includes('/rest/v1/users') && (init?.method || 'GET').toUpperCase() === 'PATCH') {
      userPatches.push(JSON.parse(String(init?.body || '{}')));
      return { status: 200, body: [] };
    }
    return { status: 200, body: [] };
  });

  try {
    const { signInAdmin } = await import('../src/lib/authService');
    const { toggleUserBlockStatus, updateUserAdminNotes, inspectPostgrestOpenApiFull } =
      await import('../src/lib/finvoyageService');

    const login = await signInAdmin(superAdminEmail, 'SuperPass#2026');
    assert.equal(login.success, true);

    await inspectPostgrestOpenApiFull(true);

    await assert.rejects(() => toggleUserBlockStatus('15', true), /is_blocked/i);
    await assert.rejects(() => updateUserAdminNotes('15', 'Note'), /admin_notes/i);
    assert.equal(userPatches.length, 0);
  } finally {
    await cleanup();
  }
});

test('Phase 2 wallet integration: public.users maps wallet_balance separately from total_earning and marks null/missing unavailable', async () => {
  const requestedSelects: string[] = [];
  const colsWithWallet = [
    'id',
    'mobile',
    'full_name',
    'referred_by',
    'is_active',
    'total_earning',
    'role',
    'bio',
    'address',
    'nominee_name',
    'nominee_address',
    'nominee_relation',
    'profile_photo_base64',
    'cover_photo_base64',
    'created_at',
    'referral_code',
    'auth_user_id',
    'wallet_balance',
    'updated_at',
  ];

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      const properties: Record<string, { type: string }> = {};
      for (const col of [...colsWithWallet, 'password_hash']) {
        properties[col] = { type: col === 'wallet_balance' || col === 'total_earning' ? 'number' : 'string' };
      }
      return {
        status: 200,
        body: {
          paths: { '/users': { get: {} } },
          definitions: { users: { properties } },
        },
      };
    }

    if (url.includes('/rest/v1/users')) {
      requestedSelects.push(new URL(url).searchParams.get('select') || '');
      return {
        status: 200,
        body: [
          {
            id: 101,
            mobile: '9876540001',
            full_name: 'Wallet User',
            is_active: true,
            wallet_balance: '1250.50',
            total_earning: 9900,
            created_at: '2026-12-01T00:00:00Z',
          },
          {
            id: 102,
            mobile: '9876540002',
            full_name: 'Null Wallet User',
            is_active: true,
            wallet_balance: null,
            total_earning: 5000,
            created_at: '2026-12-02T00:00:00Z',
          },
        ],
        headers: { 'content-range': '0-1/2' },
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
    assert.equal(res.data.length, 2);

    const selectCols = (requestedSelects[0] || '').split(',').map(s => s.trim());
    assert.ok(selectCols.includes('wallet_balance'), 'must select wallet_balance from public.users');
    assert.ok(!selectCols.includes('password_hash'), 'must never select password_hash');

    const u1 = res.data[0];
    assert.equal(u1.wallet_balance_available, true);
    assert.equal(u1.wallet_balance, 1250.5);
    assert.equal(u1.total_earning, 9900);

    const u2 = res.data[1];
    assert.equal(u2.wallet_balance_available, false, 'null wallet_balance must be marked unavailable');
    assert.equal(u2.total_earning, 5000, 'total_earning must never substitute for wallet_balance');
  } finally {
    await cleanup();
  }
});

test('fetchWalletLedgerWithDiagnostics surfaces RLS permission errors visibly instead of returning empty success', async () => {
  const cleanup = await setupMockSupabase(async (url) => {
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: {
          paths: { '/wallet_transactions': { get: {} } },
          definitions: {
            wallet_transactions: {
              properties: {
                id: { type: 'string' },
                user_id: { type: 'string' },
                amount: { type: 'number' },
                created_at: { type: 'string' },
              },
            },
          },
        },
      };
    }

    if (url.includes('/rest/v1/wallet_transactions')) {
      return {
        status: 403,
        body: { code: '42501', message: 'permission denied for table wallet_transactions' },
      };
    }
    return { status: 404, body: { message: 'Not found' } };
  });

  try {
    const { fetchWalletLedgerWithDiagnostics, inspectPostgrestOpenApiFull } = await import(
      '../src/lib/finvoyageService'
    );
    await inspectPostgrestOpenApiFull(true);
    const res = await fetchWalletLedgerWithDiagnostics();
    assert.equal(res.status, 'error');
    assert.equal(res.data.length, 0);
    assert.match(res.error || '', /Permission denied reading public\.wallet_transactions/i);
    assert.match(res.error || '', /42501/);
  } finally {
    await cleanup();
  }
});

test('WalletManagementSection, LiveUsersSection, ReportsSection, and AdminDashboard enforce Phase 2 wallet guards', () => {
  const walletSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/admin/sections/WalletManagementSection.tsx'),
    'utf8'
  );
  const usersSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/admin/sections/LiveUsersSection.tsx'),
    'utf8'
  );
  const reportsSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/admin/sections/ReportsSection.tsx'),
    'utf8'
  );
  const dashboardSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/admin/AdminDashboard.tsx'),
    'utf8'
  );

  // No empty-array fake ₹0 availability in WalletManagementSection or ReportsSection
  assert.doesNotMatch(walletSrc, /users\.length\s*===\s*0\s*\|\|/);
  assert.doesNotMatch(reportsSrc, /filteredUsers\.length\s*===\s*0\s*\|\|/);

  // Both WalletManagementSection and LiveUsersSection gate manual adjustment on adjust_fundora_wallet_atomic
  assert.match(walletSrc, /isRpcAvailableInOpenApi\('adjust_fundora_wallet_atomic'\)/);
  assert.match(walletSrc, /disabled=\{isBusy \|\| !canAdjustSelectedUser\}/);
  assert.match(usersSrc, /isRpcAvailableInOpenApi\('adjust_fundora_wallet_atomic'\)/);
  assert.match(usersSrc, /walletRpcStatus !== 'available'/);

  // Ledger refresh dispatched from AdminDashboard loadAllOperationalData and listened to in LiveUsersSection
  assert.match(
    dashboardSrc,
    /new CustomEvent\('finvoyage:realtime',\s*\{\s*detail:\s*\{\s*table:\s*'wallet_transactions'\s*\}\s*\}\)/
  );
  assert.match(usersSrc, /table === 'wallet_transactions'/);
  assert.match(walletSrc, /Wallet Ledger Permission Denied/);
});

test('approveDepositAtomic calls RPC directly with exact parameters even when OpenAPI fails or cached anon spec lacks it, and classifies errors accurately', async () => {
  const superAdminId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const superAdminEmail = 'skimraiali786@gmail.com';
  const superJwt = createFakeJwt({ sub: superAdminId, email: superAdminEmail, aal: 'aal2' });

  let openApiCalls = 0;
  let lastOpenApiAuth = '';
  let rpcPayload: Record<string, unknown> | null = null;
  let directPaymentWrites = 0;
  let rpcMode: 'ok' | 'schema_cache' | 'missing' | 'permission' | 'exec_fail' = 'ok';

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
      openApiCalls++;
      const headers = new Headers(init?.headers);
      lastOpenApiAuth = headers.get('authorization') || '';
      if (!lastOpenApiAuth.includes(superJwt)) {
        // Anon OpenAPI spec omits authenticated-only RPC
        return {
          status: 200,
          body: { paths: { '/users': { get: {} } }, definitions: { users: { properties: { id: { type: 'integer' } } } } },
        };
      }
      // Simulate OpenAPI unavailable for authenticated session
      return { status: 403, body: { message: 'OpenAPI restricted' } };
    }
    if (url.includes('/rest/v1/admin_users')) {
      return {
        status: 200,
        body: {
          id: superAdminId,
          identifier: superAdminEmail,
          full_name: 'Super Admin',
          role: 'super_admin',
          permissions: { payments: true },
          is_active: true,
        },
      };
    }
    if (url.includes('/rest/v1/rpc/approve_deposit_atomic')) {
      rpcPayload = JSON.parse(String(init?.body || '{}'));
      if (rpcMode === 'ok') return { status: 204, body: null };
      if (rpcMode === 'schema_cache') {
        return {
          status: 404,
          body: {
            code: 'PGRST202',
            message: 'Could not find the function public.approve_deposit_atomic(p_admin_email, p_note, p_tx_id) in the schema cache',
          },
        };
      }
      if (rpcMode === 'missing') {
        return {
          status: 404,
          body: { code: '42883', message: 'function public.approve_deposit_atomic(uuid, text, text) does not exist' },
        };
      }
      if (rpcMode === 'permission') {
        return {
          status: 403,
          body: { code: '42501', message: 'permission denied for function approve_deposit_atomic' },
        };
      }
      return {
        status: 400,
        body: { code: 'P0001', message: 'Duplicate UTR detected (UTR123456): already approved.' },
      };
    }
    if (url.includes('/rest/v1/payment_requests') && (init?.method || 'GET').toUpperCase() !== 'GET') {
      directPaymentWrites++;
      return { status: 200, body: [] };
    }
    if (url.includes('/rest/v1/admin_activity_logs')) {
      return { status: 201, body: [] };
    }
    return { status: 200, body: [] };
  });

  try {
    const { signInAdmin } = await import('../src/lib/authService');
    const { approveDepositAtomic, inspectPostgrestOpenApiFull } = await import(
      '../src/lib/finvoyageService'
    );

    // Warm cache as anon (no approve_deposit_atomic exposed)
    const anonSpec = await inspectPostgrestOpenApiFull(true);
    assert.equal(anonSpec.ok, true);
    assert.equal(anonSpec.rpcs.includes('approve_deposit_atomic'), false);
    assert.equal(openApiCalls, 1);

    // Sign in as authenticated MFA-verified Super Admin
    const login = await signInAdmin(superAdminEmail, 'SuperPass#2026');
    assert.equal(login.success, true);

    // OpenAPI cache must NOT reuse anon cache after auth session change
    const callsBefore = openApiCalls;
    const authSpec = await inspectPostgrestOpenApiFull(false);
    assert.ok(openApiCalls > callsBefore, 'Expected authenticated OpenAPI lookup to bypass anon cache');
    assert.match(lastOpenApiAuth, new RegExp(superJwt));
    assert.equal(authSpec.ok, false);

    const tx: PaymentTransaction = {
      id: '11111111-2222-3333-4444-555555555555',
      user_id: 'user-uuid-1',
      amount: 1000,
      type: 'deposit',
      status: 'pending',
      source_table: 'payment_requests',
      created_at: '2026-12-28T00:00:00Z',
    };

    // 1. Direct RPC invocation succeeds on void/204 even though OpenAPI failed
    rpcMode = 'ok';
    await approveDepositAtomic(tx, 'Verified UTR');
    assert.deepEqual(rpcPayload, {
      p_tx_id: '11111111-2222-3333-4444-555555555555',
      p_admin_email: superAdminEmail,
      p_note: 'Verified UTR',
    });

    // 2. Schema cache issue
    rpcMode = 'schema_cache';
    await assert.rejects(() => approveDepositAtomic(tx, 'Note'), { message: /^Schema cache issue:/i });

    // 3. Function missing
    rpcMode = 'missing';
    await assert.rejects(() => approveDepositAtomic(tx, 'Note'), { message: /^Function missing:/i });

    // 4. Permission denied
    rpcMode = 'permission';
    await assert.rejects(() => approveDepositAtomic(tx, 'Note'), { message: /^Permission denied/i });

    // 5. Execution failure
    rpcMode = 'exec_fail';
    await assert.rejects(
      () => approveDepositAtomic(tx, 'Note'),
      { message: /^RPC execution failure.*Duplicate UTR/i }
    );

    assert.equal(directPaymentWrites, 0, 'Must never perform direct non-atomic payment_requests writes');
  } finally {
    await cleanup();
  }
});
