import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Minimal Web Storage shims before importing supabase/authService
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

  return async () => {
    await signOutAdmin();
    clearSupabaseConfig();
    localStorage.clear();
    sessionStorage.clear();
    globalThis.fetch = originalFetch;
  };
}

test('Scenario 1 & 2: Login form starts empty, hides password by default, and supports Show/Hide toggle', () => {
  const authView = readProjectFile('src/components/admin/AdminAuthView.tsx');

  // Initial email & password state must be empty strings (never pre-filled)
  assert.match(authView, /const \[identifier, setIdentifier\] = useState\(''\)/);
  assert.match(authView, /const \[password, setPassword\] = useState\(''\)/);
  assert.match(authView, /const \[showPassword, setShowPassword\] = useState\(false\)/);

  // Password field uses type={showPassword ? 'text' : 'password'} and password-manager attributes
  assert.match(authView, /name="email"[\s\S]*?type="email"[\s\S]*?autoComplete="username"/);
  assert.match(
    authView,
    /name="password"[\s\S]*?type=\{showPassword \? 'text' : 'password'\}[\s\S]*?autoComplete="current-password"/
  );
  assert.match(authView, /setShowPassword\(!showPassword\)/);
});

test('Scenario 10: Zero hardcoded admin emails, shortcuts, or password_hash UI exposure in src/', () => {
  const authService = readProjectFile('src/lib/authService.ts');
  const authView = readProjectFile('src/components/admin/AdminAuthView.tsx');
  const appTsx = readProjectFile('src/App.tsx');
  const finvoyageService = readProjectFile('src/lib/finvoyageService.ts');
  const adminMgmt = readProjectFile('src/components/admin/sections/AdminManagementSection.tsx');
  const sqlScripts = readProjectFile('src/lib/sqlScripts.ts');

  for (const [name, content] of [
    ['authService.ts', authService],
    ['AdminAuthView.tsx', authView],
    ['App.tsx', appTsx],
    ['finvoyageService.ts', finvoyageService],
    ['AdminManagementSection.tsx', adminMgmt],
    ['sqlScripts.ts', sqlScripts],
  ] as const) {
    assert.doesNotMatch(content, /skimraiali786@gmail\.com/i, `${name} must not hardcode admin email`);
    assert.doesNotMatch(content, /finvoyage2026@gmail\.com/i, `${name} must not hardcode admin email`);
    assert.doesNotMatch(content, /skgaffarali667@gmail\.com/i, `${name} must not hardcode admin email`);
    assert.doesNotMatch(content, /SUPER_ADMIN_EMAILS/, `${name} must not define SUPER_ADMIN_EMAILS`);
    assert.doesNotMatch(content, /isDesignatedSuperAdminEmail/, `${name} must not bypass RBAC via email list`);
  }

  // Must not trim passwords or auto-suffix non-email shortcuts
  assert.doesNotMatch(authService, /password\.trim\(/);
  assert.doesNotMatch(authService, /newPassword\.trim\(/);
  assert.doesNotMatch(authView, /password\.trim\(/);
  assert.doesNotMatch(authService, /\$\{clean\}@gmail\.com/);
});

test('Scenario 3: Valid authorized Admin proceeds from password auth (AAL1) to TOTP MFA challenge without entering dashboard', async () => {
  let queriedFundoraUsers = false;
  let capturedSubmittedPassword = '';
  const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const aal1Jwt = createFakeJwt({ sub: userId, email: 'ops@example.com', aal: 'aal1' });

  const cleanup = await setupMockSupabase(async (url, init) => {
    if (url.includes('/rest/v1/fundora_users')) {
      queriedFundoraUsers = true;
    }
    if (url.includes('/auth/v1/token?grant_type=password')) {
      const payload = JSON.parse(String(init?.body || '{}'));
      capturedSubmittedPassword = payload.password;
      return {
        status: 200,
        body: {
          access_token: aal1Jwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh-tok',
          user: {
            id: userId,
            email: 'ops@example.com',
            app_metadata: {},
            user_metadata: { full_name: 'Ops Admin' },
            factors: [
              {
                id: 'factor-1',
                friendly_name: 'FINVOYAGE Authenticator',
                factor_type: 'totp',
                status: 'verified',
              },
            ],
          },
        },
      };
    }
    if (url.includes('/auth/v1/user')) {
      return {
        status: 200,
        body: {
          id: userId,
          email: 'ops@example.com',
          app_metadata: {},
          user_metadata: { full_name: 'Ops Admin' },
          factors: [
            {
              id: 'factor-1',
              friendly_name: 'FINVOYAGE Authenticator',
              factor_type: 'totp',
              status: 'verified',
            },
          ],
        },
      };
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
                is_active: {},
                permissions: {},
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
          id: 'adm-1',
          identifier: 'ops@example.com',
          full_name: 'Ops Admin',
          role: 'super_admin',
          is_active: true,
          permissions: { dashboard: true },
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return {
        status: 200,
        body: [
          {
            id: 'factor-1',
            friendly_name: 'FINVOYAGE Authenticator',
            factor_type: 'totp',
            status: 'verified',
          },
        ],
      };
    }
    return { status: 200, body: {} };
  });

  try {
    const { signInAdmin, getActiveAdminContext } = await import('../src/lib/authService');
    const res = await signInAdmin('ops@example.com', ' Secret#Pass123 ');

    // Exact password preserved without trimming, and never queries fundora_users
    assert.equal(capturedSubmittedPassword, ' Secret#Pass123 ');
    assert.equal(queriedFundoraUsers, false);

    // Must stop at MFA step (aal1 cannot grant dashboard entry)
    assert.equal(res.success, false);
    assert.equal(res.isAdmin, true);
    assert.equal(res.mfaRequired, true);
    assert.equal(res.mfaMode, 'challenge');
    assert.equal(res.errorCode, 'mfa_required');
    assert.equal(getActiveAdminContext(), null);
  } finally {
    await cleanup();
  }
});

test('Scenario 4: Invalid login credentials fail cleanly without reading database password_hash', async () => {
  let touchedRestTables = false;

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.includes('/rest/v1/fundora_users') || url.includes('/rest/v1/admin_users')) {
      touchedRestTables = true;
    }
    if (url.includes('/auth/v1/token?grant_type=password')) {
      return {
        status: 400,
        body: { error: 'invalid_grant', error_description: 'Invalid login credentials' },
      };
    }
    return { status: 200, body: {} };
  });

  try {
    const { signInAdmin, normalizeAdminIdentifier, isValidAdminEmail } = await import(
      '../src/lib/authService'
    );

    // Non-email usernames must never be rewritten into hardcoded emails
    assert.equal(normalizeAdminIdentifier('admin'), 'admin');
    assert.equal(isValidAdminEmail('admin'), false);

    const invalidInputRes = await signInAdmin('admin', 'wrong');
    assert.equal(invalidInputRes.success, false);
    assert.equal(invalidInputRes.errorCode, 'invalid_input');

    const badCredRes = await signInAdmin('ops@example.com', 'wrong-password');
    assert.equal(badCredRes.success, false);
    assert.equal(badCredRes.errorCode, 'invalid_credentials');
    assert.match(badCredRes.error || '', /Invalid email or password/i);
    assert.equal(touchedRestTables, false);
  } finally {
    await cleanup();
  }
});

test('Scenario 5: Regular FINVOYAGE user in Auth (not in admin_users) is denied and signed out', async () => {
  let signOutCalled = false;
  const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const aal1Jwt = createFakeJwt({ sub: userId, email: 'regular.user@example.com', aal: 'aal1' });

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.includes('/auth/v1/token?grant_type=password')) {
      return {
        status: 200,
        body: {
          access_token: aal1Jwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh-tok',
          user: {
            id: userId,
            email: 'regular.user@example.com',
            app_metadata: {},
            user_metadata: {},
          },
        },
      };
    }
    if (url.includes('/auth/v1/logout')) {
      signOutCalled = true;
      return { status: 204, body: {} };
    }
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return { status: 200, body: { definitions: { admin_users: { properties: { id: {}, identifier: {}, role: {}, is_active: {}, permissions: {} } } } } };
    }
    if (url.includes('/rest/v1/admin_users')) {
      return { status: 200, body: null };
    }
    return { status: 200, body: {} };
  });

  try {
    const { signInAdmin, getActiveAdminContext } = await import('../src/lib/authService');
    const res = await signInAdmin('regular.user@example.com', 'UserPass#123');
    assert.equal(res.success, false);
    assert.equal(res.isAdmin, false);
    assert.equal(res.errorCode, 'not_authorized');
    assert.match(res.error || '', /not authorized/i);
    assert.equal(signOutCalled, true);
    assert.equal(getActiveAdminContext(), null);
  } finally {
    await cleanup();
  }
});

test('Scenario 6: Inactive admin account (is_active: false) is rejected and signed out', async () => {
  let signOutCalled = false;
  const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const aal1Jwt = createFakeJwt({ sub: userId, email: 'disabled.admin@example.com', aal: 'aal1' });

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.includes('/auth/v1/token?grant_type=password')) {
      return {
        status: 200,
        body: {
          access_token: aal1Jwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh-tok',
          user: {
            id: userId,
            email: 'disabled.admin@example.com',
            app_metadata: { role: 'super_admin' },
            user_metadata: {},
          },
        },
      };
    }
    if (url.includes('/auth/v1/logout')) {
      signOutCalled = true;
      return { status: 204, body: {} };
    }
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return { status: 200, body: { definitions: { admin_users: { properties: { id: {}, identifier: {}, role: {}, is_active: {}, permissions: {} } } } } };
    }
    if (url.includes('/rest/v1/admin_users')) {
      return {
        status: 200,
        body: {
          id: 'adm-disabled',
          identifier: 'disabled.admin@example.com',
          full_name: 'Disabled Admin',
          role: 'admin',
          is_active: false,
          permissions: { dashboard: true },
        },
      };
    }
    return { status: 200, body: {} };
  });

  try {
    const { signInAdmin, getActiveAdminContext } = await import('../src/lib/authService');
    const res = await signInAdmin('disabled.admin@example.com', 'AdminPass#123');
    assert.equal(res.success, false);
    assert.equal(res.isAdmin, false);
    assert.equal(res.errorCode, 'inactive');
    assert.match(res.error || '', /inactive|disabled/i);
    assert.equal(signOutCalled, true);
    assert.equal(getActiveAdminContext(), null);
  } finally {
    await cleanup();
  }
});

test('Scenario 7 & 8: Sub-Admin granular permissions, AAL2 route protection, and logout cleanup', async () => {
  const { hasAdminPermission, normalizePermissions, signOutAdmin, getActiveAdminContext } =
    await import('../src/lib/authService');

  const subAdminCtx = {
    email: 'sub@example.com',
    userId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    fullName: 'Sub Admin',
    role: 'admin' as const,
    permissions: normalizePermissions({ bookings: true }, 'admin'),
    isActive: true,
    roleSource: 'public.admin_users',
    sessionExpiresAt: Date.now() + 60_000,
    aal: 'aal2' as const,
  };

  assert.equal(hasAdminPermission(subAdminCtx, 'bookings'), true);
  assert.equal(hasAdminPermission(subAdminCtx, 'wallets'), false);
  assert.equal(hasAdminPermission(subAdminCtx, 'apk_management'), false);

  // Verify App.tsx rejects AdminDashboard mount unless verified at AAL2
  const appSrc = readProjectFile('src/App.tsx');
  assert.match(appSrc, /if \(!adminUser \|\| !adminContext \|\| adminContext\.aal !== 'aal2'\)/);

  // Scenario 9: signOutAdmin clears stored context and auth view resets fields
  localStorage.setItem(
    'finvoyage_admin_session',
    JSON.stringify({ email: 'sub@example.com', adminContext: subAdminCtx, expiresAt: Date.now() + 60_000 })
  );
  assert.ok(getActiveAdminContext());
  await signOutAdmin();
  assert.equal(getActiveAdminContext(), null);
  assert.equal(localStorage.getItem('finvoyage_admin_session'), null);

  const authView = readProjectFile('src/components/admin/AdminAuthView.tsx');
  assert.match(authView, /handleCancelMfaAndSignOut[\s\S]*setIdentifier\(''\);[\s\S]*setPassword\(''\);/);
});

test('Scenario 11: Password recovery URL detection, redirect URL, and Forgot Password / PASSWORD_RECOVERY UI wiring', async () => {
  const { buildAdminRecoveryRedirectUrl, extractRecoveryCallbackState } = await import(
    '../src/lib/authService'
  );

  // Production / preview / default origins must resolve strictly to canonical production URL
  assert.equal(buildAdminRecoveryRedirectUrl(), 'https://finvoyage.xyz/?admin_recovery=1');
  assert.equal(
    buildAdminRecoveryRedirectUrl('https://finvoyage.xyz'),
    'https://finvoyage.xyz/?admin_recovery=1'
  );
  assert.equal(
    buildAdminRecoveryRedirectUrl('https://www.finvoyage.xyz'),
    'https://finvoyage.xyz/?admin_recovery=1'
  );
  assert.equal(
    buildAdminRecoveryRedirectUrl('https://fin-two-lac.vercel.app'),
    'https://finvoyage.xyz/?admin_recovery=1'
  );
  assert.equal(
    buildAdminRecoveryRedirectUrl('https://fin-preview-123.vercel.app'),
    'https://finvoyage.xyz/?admin_recovery=1'
  );
  // Local dev keeps localhost / 127.0.0.1 support outside production build
  assert.equal(
    buildAdminRecoveryRedirectUrl('http://localhost:3000'),
    'http://localhost:3000/?admin_recovery=1'
  );
  assert.equal(
    buildAdminRecoveryRedirectUrl('http://127.0.0.1:3000'),
    'http://127.0.0.1:3000/?admin_recovery=1'
  );

  const implicitState = extractRecoveryCallbackState(
    '?admin_recovery=1',
    '#access_token=tok&refresh_token=rtok&type=recovery'
  );
  assert.equal(implicitState.isRecoveryCallback, true);
  assert.equal(implicitState.hasRecoveryError, false);

  const pkceState = extractRecoveryCallbackState('?admin_recovery=1&code=abc123', '');
  assert.equal(pkceState.isRecoveryCallback, true);
  assert.equal(pkceState.hasRecoveryError, false);

  const otpState = extractRecoveryCallbackState('?admin_recovery=1&token_hash=thash123&type=recovery', '');
  assert.equal(otpState.isRecoveryCallback, true);
  assert.equal(otpState.hasRecoveryError, false);

  const expiredState = extractRecoveryCallbackState(
    '?admin_recovery=1',
    '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'
  );
  assert.equal(expiredState.isRecoveryCallback, true);
  assert.equal(expiredState.hasRecoveryError, true);
  assert.match(expiredState.errorMessage || '', /expired/i);

  const normalState = extractRecoveryCallbackState('', '#admin');
  assert.equal(normalState.isRecoveryCallback, false);
  assert.equal(normalState.hasRecoveryError, false);

  const appSrc = readProjectFile('src/App.tsx');
  assert.match(appSrc, /event === 'PASSWORD_RECOVERY'/);
  assert.match(appSrc, /passwordRecoveryMode=\{isPasswordRecoveryMode\}/);

  const authView = readProjectFile('src/components/admin/AdminAuthView.tsx');
  assert.match(authView, /Forgot Password\?/);
  assert.match(authView, /handleForgotPasswordSubmit/);
  assert.match(authView, /handleResetPasswordSubmit/);
  assert.doesNotMatch(authView, /newRecoveryPassword\.trim\(/);

  // Every resetPasswordForEmail call in src/ must pass redirectTo via buildAdminRecoveryRedirectUrl()
  const finvoyageService = readProjectFile('src/lib/finvoyageService.ts');
  assert.match(
    finvoyageService,
    /const redirectTo = buildAdminRecoveryRedirectUrl\(\);[\s\S]*?resetPasswordForEmail\(targetEmail,\s*\{\s*redirectTo,?\s*\}\)/
  );
});

test('Scenario 12: requestAdminPasswordReset & completeAdminPasswordRecovery enforce official Supabase flow and Admin RBAC', async () => {
  const userId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const recoveryJwt = createFakeJwt({ sub: userId, email: 'ops@example.com', aal: 'aal1' });
  let recoverCalledWithEmail = '';
  let recoverRedirectTo = '';
  let updatedPassword = '';
  let signOutCalled = false;

  const cleanup = await setupMockSupabase(async (url, init) => {
    if (url.includes('/auth/v1/recover')) {
      const parsed = new URL(url);
      recoverRedirectTo = parsed.searchParams.get('redirect_to') || '';
      const payload = JSON.parse(String(init?.body || '{}'));
      recoverCalledWithEmail = payload.email || '';
      return { status: 200, body: {} };
    }
    if (url.includes('/auth/v1/user')) {
      if ((init?.method || 'GET').toUpperCase() === 'PUT') {
        const payload = JSON.parse(String(init?.body || '{}'));
        updatedPassword = payload.password || '';
      }
      return {
        status: 200,
        body: {
          id: userId,
          email: 'ops@example.com',
          app_metadata: {},
          user_metadata: { full_name: 'Ops Admin' },
          factors: [],
        },
      };
    }
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: {
          definitions: {
            admin_users: {
              properties: { id: {}, identifier: {}, full_name: {}, role: {}, is_active: {}, permissions: {} },
            },
          },
        },
      };
    }
    if (url.includes('/rest/v1/admin_users')) {
      return {
        status: 200,
        body: {
          id: userId,
          identifier: 'ops@example.com',
          full_name: 'Ops Admin',
          role: 'super_admin',
          is_active: true,
          permissions: { dashboard: true },
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return { status: 200, body: [] };
    }
    if (url.includes('/auth/v1/logout')) {
      signOutCalled = true;
      return { status: 204, body: {} };
    }
    return { status: 200, body: {} };
  });

  try {
    const { requestAdminPasswordReset, completeAdminPasswordRecovery } = await import(
      '../src/lib/authService'
    );
    const { getSupabase } = await import('../src/lib/supabase');

    const badReset = await requestAdminPasswordReset('not-an-email');
    assert.equal(badReset.success, false);

    const resetRes = await requestAdminPasswordReset('  OPS@Example.com  ');
    assert.equal(resetRes.success, true);
    assert.equal(recoverCalledWithEmail, 'ops@example.com');
    assert.equal(recoverRedirectTo, 'https://finvoyage.xyz/?admin_recovery=1');

    // Seed an active recovery session in Supabase client memory
    const sb = getSupabase()!;
    await sb.auth.setSession({
      access_token: recoveryJwt,
      refresh_token: 'recovery-refresh',
    });

    const shortPw = await completeAdminPasswordRecovery('short');
    assert.equal(shortPw.success, false);

    const completeRes = await completeAdminPasswordRecovery(' NewStrong#Pass99 ');
    assert.equal(completeRes.success, true);
    assert.equal(updatedPassword, ' NewStrong#Pass99 ');
    assert.equal(signOutCalled, true);
  } finally {
    await cleanup();
  }
});

test('Scenario 13: HTTP 500 Error sending recovery email surfaces safe diagnostics without automatic retries', async () => {
  let recoverAttempts = 0;

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.includes('/auth/v1/recover')) {
      recoverAttempts += 1;
      return {
        status: 500,
        body: {
          code: 500,
          error_code: 'unexpected_failure',
          msg: 'Error sending recovery email',
        },
      };
    }
    return { status: 200, body: {} };
  });

  try {
    const { requestAdminPasswordReset, extractSafeSupabaseAuthErrorDetails } = await import(
      '../src/lib/authService'
    );

    const res = await requestAdminPasswordReset('ops@example.com');
    assert.equal(recoverAttempts, 1, 'Must never automatically retry /auth/v1/recover');
    assert.equal(res.success, false);
    assert.match(res.error || '', /HTTP 500/);
    assert.match(res.error || '', /Error sending recovery email/);
    assert.ok(res.errorDetails);
    assert.equal(res.errorDetails?.status, 500);
    assert.equal(res.errorDetails?.name, 'AuthRetryableFetchError');
    assert.equal(res.errorDetails?.message, 'Error sending recovery email');
    assert.equal(res.errorDetails?.isServerSideSmtpOrAuthError, true);

    const safeExtracted = extractSafeSupabaseAuthErrorDetails({
      message: 'SMTP auth rejected',
      status: 500,
      code: 'unexpected_failure',
      name: 'AuthApiError',
      secretToken: 'should_not_appear',
    });
    assert.deepEqual(safeExtracted, {
      message: 'SMTP auth rejected',
      status: 500,
      code: 'unexpected_failure',
      name: 'AuthApiError',
      isServerSideSmtpOrAuthError: true,
    });

    const authView = readProjectFile('src/components/admin/AdminAuthView.tsx');
    assert.match(authView, /Supabase Auth Error Diagnostics/);
    assert.match(authView, /forgotErrorDetails\.status/);
    assert.match(authView, /forgotErrorDetails\.code/);
    assert.match(authView, /forgotErrorDetails\.name/);
    assert.match(authView, /forgotErrorDetails\.message/);
    assert.match(authView, /forgotInFlightRef/);
    assert.match(authView, /resetInFlightRef/);
    assert.match(authView, /forgotCooldownSeconds/);
  } finally {
    await cleanup();
  }
});

test('Scenario 14: Concurrent requestAdminPasswordReset calls coalesce to a single /auth/v1/recover request', async () => {
  let recoverCalls = 0;

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.includes('/auth/v1/recover')) {
      recoverCalls += 1;
      await new Promise(resolve => setTimeout(resolve, 25));
      return { status: 200, body: {} };
    }
    return { status: 200, body: {} };
  });

  try {
    const { requestAdminPasswordReset } = await import('../src/lib/authService');

    const [r1, r2, r3] = await Promise.all([
      requestAdminPasswordReset('ops@example.com'),
      requestAdminPasswordReset('  OPS@Example.com '),
      requestAdminPasswordReset('ops@example.com'),
    ]);

    assert.equal(recoverCalls, 1, 'Concurrent identical recovery requests must coalesce to 1 network request');
    assert.equal(r1.success, true);
    assert.equal(r2.success, true);
    assert.equal(r3.success, true);
  } finally {
    await cleanup();
  }
});

test('Scenario 15: verifyRecoverySessionAdminAccess rejects non-admin recovery sessions, surfaces verifyOtp/PKCE errors, and Edge CORS includes finvoyage.xyz', async () => {
  const regularUserId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const regularJwt = createFakeJwt({ sub: regularUserId, email: 'user@example.com', aal: 'aal1' });
  let signOutCalled = false;

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.includes('/auth/v1/user')) {
      return {
        status: 200,
        body: {
          id: regularUserId,
          email: 'user@example.com',
          app_metadata: {},
          user_metadata: {},
          factors: [],
        },
      };
    }
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: { definitions: { admin_users: { properties: { id: {}, identifier: {}, role: {}, is_active: {} } } } },
      };
    }
    if (url.includes('/rest/v1/admin_users')) {
      return { status: 200, body: null };
    }
    if (url.includes('/auth/v1/logout')) {
      signOutCalled = true;
      return { status: 204, body: {} };
    }
    return { status: 200, body: {} };
  });

  try {
    const { verifyRecoverySessionAdminAccess } = await import('../src/lib/authService');
    const { getSupabase } = await import('../src/lib/supabase');

    const sb = getSupabase()!;
    await sb.auth.setSession({
      access_token: regularJwt,
      refresh_token: 'regular-refresh',
    });

    const denied = await verifyRecoverySessionAdminAccess();
    assert.equal(denied.valid, false);
    assert.match(denied.error || '', /Access Denied|not authorized/i);
    assert.equal(signOutCalled, true);

    const authServiceSrc = readProjectFile('src/lib/authService.ts');
    assert.match(authServiceSrc, /callbackExchangeError/);
    assert.match(authServiceSrc, /sp\.get\('admin_recovery'\) === '1' \|\| typeParam === 'recovery'/);

    for (const fnFile of [
      'supabase/functions/create-admin-user/index.ts',
      'supabase/functions/manage-admin-mfa/index.ts',
      'supabase/functions/send-fcm-broadcast/index.ts',
    ]) {
      const fnSrc = readProjectFile(fnFile);
      assert.match(fnSrc, /'https:\/\/finvoyage\.xyz'/, `${fnFile} must allow https://finvoyage.xyz`);
      assert.match(fnSrc, /'https:\/\/www\.finvoyage\.xyz'/, `${fnFile} must allow https://www.finvoyage.xyz`);
    }
  } finally {
    await cleanup();
  }
});

test('Scenario 16: Recovery callback supports implicit access_token+refresh_token, token_hash OTP, and PKCE code without fin-two-lac.vercel.app in authService', async () => {
  const authServiceSrc = readProjectFile('src/lib/authService.ts');
  assert.doesNotMatch(authServiceSrc, /fin-two-lac\.vercel\.app/);
  assert.match(authServiceSrc, /https:\/\/finvoyage\.xyz\/\?admin_recovery=1/);

  const adminId = '12121212-1212-4121-8121-121212121212';
  const recoveryJwt = createFakeJwt({ sub: adminId, email: 'super@finvoyage.xyz', aal: 'aal1' });
  const originalWindow = (globalThis as any).window;
  let verifyOtpCalled = false;
  let pkceExchangeCalled = false;

  const cleanup = await setupMockSupabase(async (url) => {
    if (url.includes('/auth/v1/verify')) {
      verifyOtpCalled = true;
      return {
        status: 200,
        body: {
          access_token: recoveryJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'otp-refresh-token',
          user: {
            id: adminId,
            email: 'super@finvoyage.xyz',
            app_metadata: {},
            user_metadata: { full_name: 'Super Admin' },
            factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }],
          },
        },
      };
    }
    if (url.includes('/auth/v1/token') && url.includes('grant_type=pkce')) {
      pkceExchangeCalled = true;
      return {
        status: 200,
        body: {
          access_token: recoveryJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'pkce-refresh-token',
          user: {
            id: adminId,
            email: 'super@finvoyage.xyz',
            app_metadata: {},
            user_metadata: { full_name: 'Super Admin' },
            factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }],
          },
        },
      };
    }
    if (url.includes('/auth/v1/user')) {
      return {
        status: 200,
        body: {
          id: adminId,
          email: 'super@finvoyage.xyz',
          app_metadata: {},
          user_metadata: { full_name: 'Super Admin' },
          factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }],
        },
      };
    }
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: {
          definitions: {
            admin_users: {
              properties: { id: {}, identifier: {}, full_name: {}, role: {}, is_active: {}, permissions: {} },
            },
          },
        },
      };
    }
    if (url.includes('/rest/v1/admin_users')) {
      return {
        status: 200,
        body: {
          id: adminId,
          identifier: 'super@finvoyage.xyz',
          full_name: 'Super Admin',
          role: 'super_admin',
          is_active: true,
          permissions: { dashboard: true },
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return {
        status: 200,
        body: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }],
      };
    }
    return { status: 200, body: {} };
  });

  try {
    const { verifyRecoverySessionAdminAccess, signOutAdmin } = await import('../src/lib/authService');

    // 1. Implicit hash access_token + refresh_token fallback when getSession() is empty
    (globalThis as any).window = {
      location: {
        origin: 'https://finvoyage.xyz',
        pathname: '/',
        search: '?admin_recovery=1',
        hash: `#access_token=${recoveryJwt}&refresh_token=implicit-refresh&type=recovery`,
      },
    };
    const implicitCheck = await verifyRecoverySessionAdminAccess();
    assert.equal(implicitCheck.valid, true);
    assert.equal(implicitCheck.email, 'super@finvoyage.xyz');
    assert.equal(implicitCheck.requiresMfaStepUp, true);

    await signOutAdmin();

    // 2. Email template token_hash OTP fallback
    (globalThis as any).window = {
      location: {
        origin: 'https://finvoyage.xyz',
        pathname: '/',
        search: '?admin_recovery=1&token_hash=otp-hash-123&type=recovery',
        hash: '',
      },
    };
    const otpCheck = await verifyRecoverySessionAdminAccess();
    assert.equal(verifyOtpCalled, true);
    assert.equal(otpCheck.valid, true);
    assert.equal(otpCheck.requiresMfaStepUp, true);

    await signOutAdmin();

    // 3. PKCE code fallback
    (globalThis as any).window = {
      location: {
        origin: 'https://finvoyage.xyz',
        pathname: '/',
        search: '?admin_recovery=1&code=pkce-code-123',
        hash: '',
      },
    };
    const pkceCheck = await verifyRecoverySessionAdminAccess();
    assert.equal(pkceExchangeCalled, true);
    assert.equal(pkceCheck.valid, true);
    assert.equal(pkceCheck.requiresMfaStepUp, true);
  } finally {
    (globalThis as any).window = originalWindow;
    await cleanup();
  }
});

test('Scenario 17: Every recovery call site (requestAdminPasswordReset & resetSubAdminAccess) strictly passes https://finvoyage.xyz/?admin_recovery=1, guards project ref, and logs safely', async () => {
  const superAdminId = '99999999-9999-4999-8999-999999999999';
  const subAdminId = '88888888-8888-4888-8888-888888888888';
  const superAal2Jwt = createFakeJwt({
    sub: superAdminId,
    email: 'super@finvoyage.xyz',
    aal: 'aal2',
  });
  const recoverRequests: Array<{ host: string; redirectTo: string }> = [];

  const cleanup = await setupMockSupabase(async (url, init) => {
    if (url.includes('/auth/v1/recover')) {
      const parsed = new URL(url);
      recoverRequests.push({
        host: parsed.hostname,
        redirectTo: parsed.searchParams.get('redirect_to') || '',
      });
      return { status: 200, body: {} };
    }
    if (url.includes('/auth/v1/user')) {
      return {
        status: 200,
        body: {
          id: superAdminId,
          email: 'super@finvoyage.xyz',
          app_metadata: {},
          user_metadata: { full_name: 'Super Admin' },
          factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }],
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return {
        status: 200,
        body: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }],
      };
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
                is_active: {},
                permissions: {},
                updated_at: {},
              },
            },
            admin_activity_logs: {
              properties: {
                action: {},
                module: {},
                actor_email: {},
                target_id: {},
                details: {},
                before_data: {},
                after_data: {},
                created_at: {},
              },
            },
          },
        },
      };
    }
    if (url.includes('/rest/v1/admin_users')) {
      if ((init?.method || 'GET').toUpperCase() === 'PATCH') {
        return { status: 200, body: {} };
      }
      if (url.includes(subAdminId)) {
        return {
          status: 200,
          body: {
            id: subAdminId,
            identifier: 'subadmin@finvoyage.xyz',
            full_name: 'Ops Sub Admin',
            role: 'sub_admin',
            is_active: true,
            permissions: { dashboard: true },
          },
        };
      }
      return {
        status: 200,
        body: {
          id: superAdminId,
          identifier: 'super@finvoyage.xyz',
          full_name: 'Super Admin',
          role: 'super_admin',
          is_active: true,
          permissions: { dashboard: true },
        },
      };
    }
    return { status: 200, body: {} };
  });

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

  try {
    const {
      getSafeRecoveryRequestDiagnostics,
      requestAdminPasswordReset,
      validateCurrentAdminSession,
    } = await import('../src/lib/authService');
    const { resetSubAdminAccess } = await import('../src/lib/finvoyageService');
    const { getSupabase, saveSupabaseConfig } = await import('../src/lib/supabase');

    // Verify safe diagnostic sanitizer never retains tokens or fragments
    const sanitized = getSafeRecoveryRequestDiagnostics(
      'https://finvoyage.xyz/?admin_recovery=1&token_hash=secret_hash&code=secret_code#access_token=secret_jwt'
    );
    assert.deepEqual(sanitized, {
      redirectTo: 'https://finvoyage.xyz/?admin_recovery=1',
      supabaseHost: 'qpotumngfypjpaazbdgz.supabase.co',
      supabaseProjectRef: 'qpotumngfypjpaazbdgz',
      isCanonicalProject: true,
    });

    // Call site 1: requestAdminPasswordReset
    const forgotRes = await requestAdminPasswordReset('super@finvoyage.xyz');
    assert.equal(forgotRes.success, true);
    assert.equal(forgotRes.diagnostics?.redirectTo, 'https://finvoyage.xyz/?admin_recovery=1');
    assert.equal(forgotRes.diagnostics?.supabaseHost, 'qpotumngfypjpaazbdgz.supabase.co');

    // Call site 2: resetSubAdminAccess with sendPasswordResetEmail=true
    const sb = getSupabase()!;
    await sb.auth.setSession({
      access_token: superAal2Jwt,
      refresh_token: 'super-refresh',
    });
    const sessionCheck = await validateCurrentAdminSession();
    assert.equal(sessionCheck.success, true);

    const subResetRes = await resetSubAdminAccess(subAdminId, { sendPasswordResetEmail: true });
    assert.equal(subResetRes.passwordResetSent, true);
    assert.match(subResetRes.note, /https:\/\/finvoyage\.xyz\/\?admin_recovery=1/);

    assert.equal(recoverRequests.length, 2);
    for (const req of recoverRequests) {
      assert.equal(req.host, 'qpotumngfypjpaazbdgz.supabase.co');
      assert.equal(req.redirectTo, 'https://finvoyage.xyz/?admin_recovery=1');
      assert.doesNotMatch(req.redirectTo, /fin-two-lac\.vercel\.app/);
    }

    // Verify non-canonical Supabase project override is blocked before issuing /auth/v1/recover
    saveSupabaseConfig(
      'https://wrongproject.supabase.co',
      createFakeJwt({ role: 'anon', ref: 'wrongproject' })
    );
    const blockedRes = await requestAdminPasswordReset('super@finvoyage.xyz');
    assert.equal(blockedRes.success, false);
    assert.match(blockedRes.error || '', /project mismatch/i);
    assert.equal(recoverRequests.length, 2);

    // Verify no extra resetPasswordForEmail call sites exist outside authService.ts and finvoyageService.ts
    const srcFiles = fs.readdirSync(path.join(ROOT_DIR, 'src'), { recursive: true }) as string[];
    const callSiteFiles: string[] = [];
    for (const rel of srcFiles) {
      if (!rel.endsWith('.ts') && !rel.endsWith('.tsx')) continue;
      const content = fs.readFileSync(path.join(ROOT_DIR, 'src', rel), 'utf8');
      if (content.includes('resetPasswordForEmail')) {
        callSiteFiles.push(rel.replace(/\\/g, '/'));
      }
    }
    assert.deepEqual(callSiteFiles.sort(), ['lib/authService.ts', 'lib/finvoyageService.ts']);
  } finally {
    assetHook?.deregister?.();
    await cleanup();
  }
});
