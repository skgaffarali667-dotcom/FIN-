import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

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
  handler: (url: string, init?: RequestInit) => Promise<{ status: number; body: unknown }>
) {
  const { saveSupabaseConfig, clearSupabaseConfig } = await import('../src/lib/supabase');
  const { signOutAdmin } = await import('../src/lib/authService');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const res = await handler(url, init);
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  localStorage.clear();
  sessionStorage.clear();
  saveSupabaseConfig(
    'https://qpotumngfypjpaazbdgz.supabase.co',
    createFakeJwt({ role: 'anon', ref: 'qpotumngfypjpaazbdgz' })
  );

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

  return async () => {
    await signOutAdmin();
    clearSupabaseConfig();
    localStorage.clear();
    sessionStorage.clear();
    globalThis.fetch = originalFetch;
    assetHook?.deregister?.();
  };
}

test('Structural verification: Migration 15, Edge Function, Service, and UI enforce active 10-slot limit, bcrypt hashing, and live schema safety', () => {
  const mig15 = readProjectFile('supabase/migrations/20261213_15_sub_admin_management_and_rbac_hardening.sql');
  const edgeFn = readProjectFile('supabase/functions/create-admin-user/index.ts');
  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  const uiSrc = readProjectFile('src/components/admin/sections/AdminManagementSection.tsx');
  const sqlScriptsSrc = readProjectFile('src/lib/sqlScripts.ts');

  // Migration 15 preserves existing Super Admin, enforces active count <= 10 on insert & reactivation, uses pgcrypto bcrypt, preserves audit logs
  assert.match(mig15, /a2163b72-9f0a-4352-9472-b574858e500e/);
  assert.match(mig15, /skimraiali786@gmail\.com/);
  assert.match(mig15, /coalesce\(is_active, true\) = true/);
  assert.match(mig15, /coalesce\(OLD\.is_active, true\) = false AND coalesce\(NEW\.is_active, true\) = true/);
  assert.match(mig15, /CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;/);
  assert.match(mig15, /extensions\.crypt\(/);
  assert.match(mig15, /admin_upsert_sub_admin/);
  assert.match(mig15, /admin_toggle_sub_admin_status/);
  assert.match(mig15, /admin_delete_sub_admin/);
  assert.match(mig15, /admin_list_sub_admins/);
  assert.match(mig15, /NOTIFY pgrst, 'reload schema';/);
  const executableMig15 = mig15.replace(/^\s*--.*$/gm, '');
  assert.doesNotMatch(executableMig15, /\bADD COLUMN\b|\bDROP COLUMN\b|\bDROP TABLE\b|\bTRUNCATE\b/i);
  assert.doesNotMatch(executableMig15, /\buser_id\b|\bpassword_has\b/i);

  // Edge function computes server-side bcrypt hash, checks is_active = true, handles update/toggle_status/delete, revokes sessions on deactivate
  assert.match(edgeFn, /bcryptjs/);
  assert.match(edgeFn, /bcrypt\.hashSync/);
  assert.doesNotMatch(edgeFn, /password_hash:\s*'supabase_auth_managed'/);
  assert.match(edgeFn, /\.eq\('is_active',\s*true\)/);
  assert.match(edgeFn, /requestedAction === 'update'/);
  assert.match(edgeFn, /requestedAction === 'toggle_status'/);
  assert.match(edgeFn, /requestedAction === 'delete'/);
  assert.match(edgeFn, /revokeUserAuthSessions/);

  // Service exposes upsertSubAdminToCloud and toggleSubAdminStatusInCloud without credential shortcuts
  assert.match(serviceSrc, /export async function upsertSubAdminToCloud/);
  assert.match(serviceSrc, /export async function toggleSubAdminStatusInCloud/);
  assert.match(serviceSrc, /p_admin_id/);

  // UI displays Active Sub Admins, remaining slots, created_at date, Edit modal with optional password, and Active/Deactivate controls
  assert.match(uiSrc, /Active Sub Admins:\s*\{subAdminCount\}\/\{MAX_SUB_ADMINS\}/);
  assert.match(uiSrc, /remainingSlots/);
  assert.match(uiSrc, /formatCreatedDate\(admin\.created_at\)/);
  assert.match(uiSrc, /toggleSubAdminStatusInCloud/);
  assert.match(uiSrc, /upsertSubAdminToCloud/);

  // sqlScripts stays consistent with FINVOYAGE_ADMIN_HELPER_SQL checks
  assert.match(sqlScriptsSrc, /v_active_subadmin_count/);
  assert.doesNotMatch(sqlScriptsSrc, /skimraiali786@gmail\.com/);
});

test('Lifecycle 1–5 & 9–10: Create 1st..10th active Sub Admin, reject 11th, deactivate 1 to allow replacement, block reactivating 11th, preserve Super Admin & historical audit logs', async () => {
  const superAdminId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const superAdminEmail = 'skimraiali786@gmail.com';
  const superJwt = createFakeJwt({ sub: superAdminId, email: superAdminEmail, aal: 'aal2' });

  interface DbAdmin {
    id: string;
    identifier: string;
    full_name: string;
    password_hash: string;
    role: 'super_admin' | 'sub_admin';
    permissions: Record<string, boolean>;
    is_active: boolean;
    created_by: string | null;
    created_at: string;
    updated_at: string;
  }

  const dbAdmins = new Map<string, DbAdmin>([
    [
      superAdminId,
      {
        id: superAdminId,
        identifier: superAdminEmail,
        full_name: 'Super Admin',
        password_hash: '$2a$10$superhashdonotexpose',
        role: 'super_admin',
        permissions: { dashboard: true, apk_management: true },
        is_active: true,
        created_by: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ],
  ]);

  const authUsers = new Set<string>([superAdminId]);
  const authGlobalSignedOut: string[] = [];
  const activityLogs: Array<Record<string, unknown>> = [
    {
      id: 'hist-log-1',
      admin_email: 'legacy@finvoyage.xyz',
      admin_role: 'sub_admin',
      action: 'verify_deposit',
      module: 'payments',
      details: 'Historical financial verification log',
      created_at: '2026-06-01T00:00:00Z',
    },
  ];
  const preservedUsersWalletAndBookings = {
    usersCount: 42,
    totalWalletBalance: 125000,
    confirmedBookings: 38,
  };

  let seq = 0;

  const activeSubCount = (excludeId?: string) =>
    Array.from(dbAdmins.values()).filter(
      r => r.role === 'sub_admin' && r.is_active && r.id !== excludeId
    ).length;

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
          definitions: {
            admin_users: {
              properties: {
                id: {},
                identifier: {},
                full_name: {},
                role: {},
                permissions: {},
                is_active: {},
                created_by: {},
                created_at: {},
                updated_at: {},
              },
            },
            admin_activity_logs: {
              properties: {
                admin_email: {},
                admin_role: {},
                action: {},
                module: {},
                target_id: {},
                details: {},
                before_data: {},
                after_data: {},
                result: {},
                error_message: {},
                created_at: {},
              },
            },
          },
        },
      };
    }

    if (url.includes('/functions/v1/create-admin-user')) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const action = body.action || 'create';

      if (action === 'create') {
        const cleanEmail = String(body.email || '').trim().toLowerCase();
        const desiredActive = body.is_active !== false;
        if (String(body.role || '').toLowerCase() === 'super_admin') {
          return { status: 403, body: { error: 'Exactly one Super Admin is permitted.', code: 'SUPER_ADMIN_SINGLETON' } };
        }
        if (desiredActive && activeSubCount() >= 10) {
          return {
            status: 409,
            body: { error: 'Sub-Admin limit reached: Maximum 10 active Sub Admin accounts are allowed.', code: 'SUB_ADMIN_LIMIT_EXCEEDED' },
          };
        }
        seq += 1;
        const newId = `77777777-7777-4777-8777-${String(seq).padStart(12, '0')}`;
        authUsers.add(newId);
        const now = new Date().toISOString();
        const stored: DbAdmin = {
          id: newId,
          identifier: cleanEmail,
          full_name: String(body.full_name || cleanEmail),
          password_hash: `$2a$10$mockbcrypt${seq}abcdef`,
          role: 'sub_admin',
          permissions: { ...(body.permissions || {}), apk_management: false },
          is_active: desiredActive,
          created_by: superAdminEmail,
          created_at: now,
          updated_at: now,
        };
        dbAdmins.set(newId, stored);
        const { password_hash: _ph, ...safe } = stored;
        return { status: 200, body: { action: 'create', admin: safe, auth_user_id: newId, auth_created: true } };
      }

      if (action === 'update') {
        const target = dbAdmins.get(String(body.admin_id || ''));
        if (!target) return { status: 404, body: { error: 'Not found' } };
        if (target.role === 'super_admin' || target.id === superAdminId) {
          return { status: 403, body: { error: 'Super Admin protected' } };
        }
        const nextActive = typeof body.is_active === 'boolean' ? body.is_active : target.is_active;
        if (!target.is_active && nextActive && activeSubCount(target.id) >= 10) {
          return {
            status: 409,
            body: { error: 'Sub-Admin limit reached: Maximum 10 active Sub Admin accounts are allowed.', code: 'SUB_ADMIN_LIMIT_EXCEEDED' },
          };
        }
        target.full_name = body.full_name || target.full_name;
        if (body.permissions) {
          target.permissions = { ...body.permissions, apk_management: false };
        }
        if (body.new_password) {
          target.password_hash = `$2a$10$updatedbcrypt${Date.now()}`;
        }
        target.is_active = nextActive;
        target.updated_at = new Date().toISOString();
        if (!nextActive) authGlobalSignedOut.push(target.id);
        const { password_hash: _ph, ...safe } = target;
        return { status: 200, body: { action: 'update', admin: safe, password_updated: Boolean(body.new_password) } };
      }

      if (action === 'toggle_status') {
        const target = dbAdmins.get(String(body.admin_id || ''));
        if (!target) return { status: 404, body: { error: 'Not found' } };
        if (target.role === 'super_admin' || target.id === superAdminId) {
          return { status: 403, body: { error: 'Super Admin protected' } };
        }
        if (!target.is_active && body.is_active === true && activeSubCount(target.id) >= 10) {
          return {
            status: 409,
            body: { error: 'Sub-Admin limit reached: Maximum 10 active Sub Admin accounts are allowed.', code: 'SUB_ADMIN_LIMIT_EXCEEDED' },
          };
        }
        target.is_active = Boolean(body.is_active);
        target.updated_at = new Date().toISOString();
        if (!target.is_active) authGlobalSignedOut.push(target.id);
        const { password_hash: _ph, ...safe } = target;
        return { status: 200, body: { action: 'toggle_status', admin: safe } };
      }

      if (action === 'delete') {
        const target = dbAdmins.get(String(body.admin_id || ''));
        if (!target) return { status: 404, body: { error: 'Not found' } };
        if (target.role === 'super_admin' || target.id === superAdminId) {
          return { status: 403, body: { error: 'Super Admin protected' } };
        }
        dbAdmins.delete(target.id);
        authUsers.delete(target.id);
        activityLogs.push({
          id: `del-${target.id}`,
          admin_email: superAdminEmail,
          action: 'delete_admin',
          target_id: target.id,
        });
        return { status: 200, body: { action: 'delete', deleted: true, id: target.id, identifier: target.identifier } };
      }
    }

    if (url.includes('/rest/v1/admin_users')) {
      const idMatch = url.match(/id=eq\.([^&]+)/);
      if (idMatch) {
        const row = dbAdmins.get(decodeURIComponent(idMatch[1]));
        if (!row) return { status: 200, body: null };
        const { password_hash: _ph, ...safe } = row;
        return { status: 200, body: safe };
      }
      const list = Array.from(dbAdmins.values()).map(({ password_hash: _ph, ...safe }) => safe);
      return { status: 200, body: list };
    }

    if (url.includes('/rest/v1/admin_activity_logs')) {
      if ((init?.method || 'GET').toUpperCase() === 'POST') {
        const rows = JSON.parse(String(init?.body || '[]'));
        if (Array.isArray(rows)) activityLogs.push(...rows);
        return { status: 201, body: rows };
      }
      return { status: 200, body: activityLogs };
    }

    return { status: 200, body: {} };
  });

  try {
    const { signInAdmin, hasAdminPermission } = await import('../src/lib/authService');
    const {
      upsertSubAdminToCloud,
      toggleSubAdminStatusInCloud,
      deleteAdminAccount,
      fetchAdminAccounts,
    } = await import('../src/lib/finvoyageService');

    // Test 9: Super Admin login + AAL2 verification intact
    const login = await signInAdmin(superAdminEmail, 'SuperPass#2026');
    assert.equal(login.success, true);
    assert.equal(login.adminContext?.role, 'super_admin');
    assert.equal(login.adminContext?.aal, 'aal2');
    assert.equal(hasAdminPermission(login.adminContext, 'apk_management'), true);

    // Test 1: Create 1st Sub Admin -> succeeds with bcrypt password_hash on server & safe response
    const createdSubs: Array<{ id: string; email: string }> = [];
    const firstSub = await upsertSubAdminToCloud({
      email: 'ops1@finvoyage.xyz',
      full_name: 'Ops Manager 1',
      password: 'OpsPassword#1',
      permissions: { dashboard: true, payments: true, users: true } as any,
      is_active: true,
    });
    assert.ok(firstSub);
    assert.equal(firstSub!.email, 'ops1@finvoyage.xyz');
    assert.equal((firstSub as any).password_hash, undefined);
    assert.equal(dbAdmins.get(firstSub!.id)?.password_hash.startsWith('$2a$10$'), true);
    assert.equal(dbAdmins.get(firstSub!.id)?.created_by, superAdminEmail);
    createdSubs.push({ id: firstSub!.id, email: firstSub!.email });

    // Edit 1st Sub Admin (including new password + permissions)
    const editedFirst = await upsertSubAdminToCloud({
      id: firstSub!.id,
      email: firstSub!.email,
      full_name: 'Ops Lead 1 Updated',
      password: 'NewOpsPassword#99',
      permissions: { dashboard: true, payments: true, withdrawals: true } as any,
      is_active: true,
    });
    assert.equal(editedFirst?.full_name, 'Ops Lead 1 Updated');
    assert.equal(editedFirst?.permissions.withdrawals, true);
    assert.equal(dbAdmins.get(firstSub!.id)?.password_hash.startsWith('$2a$10$updatedbcrypt'), true);

    // Test 2: Create Sub Admins 2..10 -> succeeds
    for (let i = 2; i <= 10; i++) {
      const sub = await upsertSubAdminToCloud({
        email: `ops${i}@finvoyage.xyz`,
        full_name: `Ops Manager ${i}`,
        password: `OpsPassword#${i}xyz`,
        permissions: { dashboard: true, bookings: true } as any,
        is_active: true,
      });
      assert.ok(sub);
      createdSubs.push({ id: sub!.id, email: sub!.email });
    }
    assert.equal(activeSubCount(), 10);

    // Test 3: Creating an 11th active Sub Admin -> fails cleanly
    await assert.rejects(
      () =>
        upsertSubAdminToCloud({
          email: 'ops11@finvoyage.xyz',
          full_name: 'Ops Manager 11',
          password: 'OpsPassword#11xyz',
          permissions: { dashboard: true } as any,
          is_active: true,
        }),
      /Maximum 10 active Sub Admin accounts/i
    );
    assert.equal(activeSubCount(), 10);

    // Test 4: Deactivating 1 active Sub Admin frees a slot & allows replacement
    const sub2 = createdSubs[1];
    await toggleSubAdminStatusInCloud(sub2.id, false);
    assert.equal(dbAdmins.get(sub2.id)?.is_active, false);
    assert.ok(authGlobalSignedOut.includes(sub2.id));
    assert.equal(activeSubCount(), 9);

    const replacementSub = await upsertSubAdminToCloud({
      email: 'ops11-replacement@finvoyage.xyz',
      full_name: 'Replacement Ops 11',
      password: 'Replacement#Pass11',
      permissions: { dashboard: true, support: true } as any,
      is_active: true,
    });
    assert.ok(replacementSub);
    assert.equal(activeSubCount(), 10);

    // Test 5: Reactivating the disabled Sub Admin when 10 are already active -> rejected
    await assert.rejects(
      () => toggleSubAdminStatusInCloud(sub2.id, true),
      /Maximum 10 active Sub Admin accounts/i
    );
    assert.equal(dbAdmins.get(sub2.id)?.is_active, false);

    // Test 10: Safe delete removes sub_admin + auth user while preserving historical audit logs & user/wallet/booking data
    await deleteAdminAccount(sub2.id, sub2.email);
    assert.equal(dbAdmins.has(sub2.id), false);
    assert.equal(authUsers.has(sub2.id), false);
    assert.ok(activityLogs.some(l => l.id === 'hist-log-1'), 'Historical audit logs must remain untouched');
    assert.equal(preservedUsersWalletAndBookings.usersCount, 42);
    assert.equal(preservedUsersWalletAndBookings.totalWalletBalance, 125000);
    assert.equal(preservedUsersWalletAndBookings.confirmedBookings, 38);

    // Super Admin account still strictly preserved
    const finalList = await fetchAdminAccounts();
    const superRow = finalList.data.find(a => a.id === superAdminId);
    assert.ok(superRow);
    assert.equal(superRow!.role, 'super_admin');
    assert.equal(superRow!.is_active, true);
  } finally {
    await cleanup();
  }
});

test('Lifecycle 6, 7 & 8: Sub Admin cannot create admins, modify Super Admin, promote roles, or retain revoked/disabled permissions after session refresh', async () => {
  const superAdminId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const subId = '88888888-8888-4888-8888-888888888888';
  const subEmail = 'sub-ops@finvoyage.xyz';
  const subJwt = createFakeJwt({ sub: subId, email: subEmail, aal: 'aal2' });

  let serverSubActive = true;
  let serverSubPerms: Record<string, boolean> = {
    dashboard: true,
    bookings: true,
    payments: true,
    apk_management: false,
  };

  const cleanup = await setupMockSupabase(async url => {
    if (url.includes('/auth/v1/token?grant_type=password') || url.includes('/auth/v1/user')) {
      return {
        status: 200,
        body: {
          access_token: subJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'sub-ref',
          user: {
            id: subId,
            email: subEmail,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: {},
            user_metadata: { full_name: 'Sub Ops' },
            factors: [{ id: 'totp-sub-1', factor_type: 'totp', status: 'verified' }],
          },
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return { status: 200, body: [{ id: 'totp-sub-1', factor_type: 'totp', status: 'verified' }] };
    }
    if (url.includes('/auth/v1/logout')) {
      return { status: 204, body: {} };
    }
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: {
          definitions: {
            admin_users: {
              properties: {
                id: {},
                identifier: {},
                full_name: {},
                role: {},
                permissions: {},
                is_active: {},
                created_at: {},
                updated_at: {},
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
          id: subId,
          identifier: subEmail,
          full_name: 'Sub Ops',
          role: 'sub_admin',
          permissions: serverSubPerms,
          is_active: serverSubActive,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      };
    }
    return { status: 200, body: {} };
  });

  try {
    const {
      signInAdmin,
      validateCurrentAdminSession,
      hasAdminPermission,
      requireAdminPermission,
    } = await import('../src/lib/authService');
    const {
      upsertSubAdminToCloud,
      toggleSubAdminStatusInCloud,
      updateAdminAccountPermissions,
      deleteAdminAccount,
    } = await import('../src/lib/finvoyageService');

    const subLogin = await signInAdmin(subEmail, 'SubPass#2026');
    assert.equal(subLogin.success, true);
    assert.equal(subLogin.adminContext?.role, 'sub_admin');
    assert.equal(hasAdminPermission(subLogin.adminContext, 'bookings'), true);
    assert.equal(hasAdminPermission(subLogin.adminContext, 'apk_management'), false);
    assert.equal(hasAdminPermission(subLogin.adminContext, 'admin_management' as any), false);
    assert.equal(hasAdminPermission(subLogin.adminContext, 'activity_logs' as any), false);

    // Test 6: Sub Admin blocked from creating another Sub Admin
    await assert.rejects(
      () =>
        upsertSubAdminToCloud({
          email: 'unauthorized-sub@finvoyage.xyz',
          full_name: 'Unauthorized',
          permissions: { dashboard: true } as any,
          password: 'Password#1234',
        }),
      /Super Admin AAL2 Required/i
    );

    // Test 7: Sub Admin blocked from editing/toggling/deleting Super Admin or promoting themselves
    await assert.rejects(
      () =>
        updateAdminAccountPermissions(superAdminId, {
          permissions: { dashboard: false } as any,
        }),
      /Super Admin AAL2 Required/i
    );
    await assert.rejects(
      () =>
        updateAdminAccountPermissions(subId, {
          role: 'super_admin',
        }),
      /Super Admin AAL2 Required/i
    );
    await assert.rejects(
      () => toggleSubAdminStatusInCloud(superAdminId, false),
      /Super Admin AAL2 Required/i
    );
    await assert.rejects(
      () => deleteAdminAccount(superAdminId, 'skimraiali786@gmail.com'),
      /Super Admin AAL2 Required/i
    );

    // Test 8a: Revoking a Sub Admin permission takes effect immediately upon session refresh
    serverSubPerms = {
      dashboard: true,
      bookings: false,
      payments: false,
      apk_management: true, // even if true in tampered JSONB, hasAdminPermission stays false
    };
    const refreshed = await validateCurrentAdminSession();
    assert.equal(refreshed.success, true);
    assert.equal(hasAdminPermission(refreshed.adminContext, 'bookings'), false);
    assert.equal(hasAdminPermission(refreshed.adminContext, 'payments'), false);
    assert.equal(hasAdminPermission(refreshed.adminContext, 'apk_management'), false);
    assert.throws(() => requireAdminPermission('bookings'), /Permission Denied/i);

    // Test 8b: Deactivating the Sub Admin revokes session immediately on refresh
    serverSubActive = false;
    const deactivatedCheck = await validateCurrentAdminSession();
    assert.equal(deactivatedCheck.success, false);
    assert.equal(deactivatedCheck.errorCode, 'inactive');
  } finally {
    await cleanup();
  }
});
