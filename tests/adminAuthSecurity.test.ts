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
            email_confirmed_at: '2026-01-01T00:00:00Z',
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
          email_confirmed_at: '2026-01-01T00:00:00Z',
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
            email_confirmed_at: '2026-01-01T00:00:00Z',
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
            email_confirmed_at: '2026-01-01T00:00:00Z',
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
          id: userId,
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
          email_confirmed_at: '2026-01-01T00:00:00Z',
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
    assert.equal(completeRes.authenticated, false);
    assert.equal(completeRes.requiresMfaStepUp, true);
    assert.equal(completeRes.mfaMode, 'enroll');
    assert.equal(completeRes.email, 'ops@example.com');
    assert.equal(signOutCalled, false);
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
          email_confirmed_at: '2026-01-01T00:00:00Z',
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
            email_confirmed_at: '2026-01-01T00:00:00Z',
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
            email_confirmed_at: '2026-01-01T00:00:00Z',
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
          email_confirmed_at: '2026-01-01T00:00:00Z',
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
          email_confirmed_at: '2026-01-01T00:00:00Z',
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
            role: 'admin',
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

test('Scenario 18: Recovery authorization, UUID/role enforcement, expired token, MFA step-up, Dashboard transition, and HTTP 429 rate-limit UX', async () => {
  const superId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const mfaAdminId = 'bbbbbbbb-2222-4222-8222-222222222222';
  const regularUserId = 'cccccccc-3333-4333-8333-333333333333';
  const inactiveAdminId = 'dddddddd-4444-4444-8444-444444444444';
  const mismatchAuthId = 'eeeeeeee-5555-4555-8555-555555555555';
  const mismatchRecordUuid = 'ffffffff-6666-4666-8666-666666666666';

  let exposeAdminUsersInOpenApi = false;
  let adminUsersReturnMode: 'normal' | 'permission_denied' = 'normal';
  let fundoraUsersQueried = false;
  let signOutCount = 0;
  let recoverAttemptsOn429 = 0;
  let currentMode: 'super_aal2' | 'mfa_aal1' | 'regular' | 'inactive' | 'uuid_mismatch' | 'expired_user' =
    'super_aal2';

  const superJwt = createFakeJwt({ sub: superId, email: 'super@finvoyage.xyz', aal: 'aal2' });
  const mfaJwt = createFakeJwt({ sub: mfaAdminId, email: 'mfa@finvoyage.xyz', aal: 'aal1' });
  const regularJwt = createFakeJwt({ sub: regularUserId, email: 'player@finvoyage.xyz', aal: 'aal1' });
  const inactiveJwt = createFakeJwt({ sub: inactiveAdminId, email: 'disabled@finvoyage.xyz', aal: 'aal1' });
  const mismatchJwt = createFakeJwt({ sub: mismatchAuthId, email: 'ops@finvoyage.xyz', aal: 'aal1' });

  const cleanup = await setupMockSupabase(async (url, init) => {
    if (url.includes('fundora_users')) {
      fundoraUsersQueried = true;
    }
    if (url.includes('/auth/v1/recover')) {
      recoverAttemptsOn429 += 1;
      return {
        status: 429,
        body: {
          code: 429,
          error_code: 'over_email_send_rate_limit',
          msg: 'For security purposes, you can only request this after 42 seconds.',
        },
      };
    }
    if (url.includes('/auth/v1/verify')) {
      return {
        status: 403,
        body: {
          error: 'otp_expired',
          error_description: 'Email link is invalid or has expired',
        },
      };
    }
    if (url.includes('/auth/v1/user')) {
      if (currentMode === 'expired_user') {
        return {
          status: 401,
          body: { error: 'invalid_token', message: 'JWT expired' },
        };
      }
      if ((init?.method || 'GET').toUpperCase() === 'PUT') {
        const body = JSON.parse(String(init?.body || '{}'));
        assert.ok(body.password);
      }
      const userMap = {
        super_aal2: { id: superId, email: 'super@finvoyage.xyz', name: 'Super Admin' },
        mfa_aal1: { id: mfaAdminId, email: 'mfa@finvoyage.xyz', name: 'MFA Admin' },
        regular: { id: regularUserId, email: 'player@finvoyage.xyz', name: 'Regular Player' },
        inactive: { id: inactiveAdminId, email: 'disabled@finvoyage.xyz', name: 'Disabled Admin' },
        uuid_mismatch: { id: mismatchAuthId, email: 'ops@finvoyage.xyz', name: 'Ops Admin' },
      } as const;
      const picked = userMap[currentMode];
      return {
        status: 200,
        body: {
          id: picked.id,
          email: picked.email,
          email_confirmed_at: '2026-01-01T00:00:00Z',
          app_metadata: {},
          user_metadata: { full_name: picked.name },
          factors:
            currentMode === 'super_aal2' || currentMode === 'mfa_aal1'
              ? [{ id: 'factor-totp-1', factor_type: 'totp', status: 'verified' }]
              : [],
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return {
        status: 200,
        body:
          currentMode === 'super_aal2' || currentMode === 'mfa_aal1'
            ? [{ id: 'factor-totp-1', factor_type: 'totp', status: 'verified' }]
            : [],
      };
    }
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: {
          definitions: exposeAdminUsersInOpenApi
            ? {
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
              }
            : {},
        },
      };
    }
    if (url.includes('/rest/v1/admin_users')) {
      if (adminUsersReturnMode === 'permission_denied') {
        return {
          status: 401,
          body: { code: '42501', message: 'permission denied for table admin_users' },
        };
      }
      if (currentMode === 'super_aal2') {
        return {
          status: 200,
          body: [
            {
              id: superId,
              identifier: 'super@finvoyage.xyz',
              full_name: 'Super Admin',
              role: 'super_admin',
              is_active: true,
              permissions: { dashboard: true },
            },
          ],
        };
      }
      if (currentMode === 'mfa_aal1') {
        return {
          status: 200,
          body: [
            {
              id: mfaAdminId,
              identifier: 'mfa@finvoyage.xyz',
              full_name: 'MFA Admin',
              role: 'admin',
              is_active: true,
              permissions: { dashboard: true, bookings: true },
            },
          ],
        };
      }
      if (currentMode === 'inactive') {
        return {
          status: 200,
          body: [
            {
              id: inactiveAdminId,
              identifier: 'disabled@finvoyage.xyz',
              full_name: 'Disabled Admin',
              role: 'admin',
              is_active: false,
              permissions: { dashboard: true },
            },
          ],
        };
      }
      if (currentMode === 'uuid_mismatch') {
        return {
          status: 200,
          body: [
            {
              id: mismatchRecordUuid,
              identifier: 'ops@finvoyage.xyz',
              full_name: 'Ops Admin',
              role: 'super_admin',
              is_active: true,
              permissions: { dashboard: true },
            },
          ],
        };
      }
      return { status: 200, body: [] };
    }
    if (url.includes('/auth/v1/logout')) {
      signOutCount += 1;
      return { status: 204, body: {} };
    }
    return { status: 200, body: {} };
  });

  const originalWindow = (globalThis as any).window;
  try {
    const {
      verifyRecoverySessionAdminAccess,
      completeAdminPasswordRecovery,
      requestAdminPasswordReset,
      extractRecoveryCallbackState,
      parseRetryAfterSeconds,
      signOutAdmin,
    } = await import('../src/lib/authService');
    const { getSupabase } = await import('../src/lib/supabase');
    const sb = getSupabase()!;

    // 1. Authorized Super Admin with OpenAPI schema omitting admin_users still succeeds & redirects to Dashboard
    exposeAdminUsersInOpenApi = false;
    adminUsersReturnMode = 'normal';
    currentMode = 'super_aal2';
    await sb.auth.setSession({ access_token: superJwt, refresh_token: 'super-refresh' });
    const superCheck = await verifyRecoverySessionAdminAccess();
    assert.equal(superCheck.valid, true);
    assert.equal(superCheck.email, 'super@finvoyage.xyz');
    const superComplete = await completeAdminPasswordRecovery('Strong#SuperPass2026');
    assert.equal(superComplete.success, true);
    assert.equal(superComplete.authenticated, true);
    assert.equal(superComplete.adminContext?.role, 'super_admin');
    assert.equal(superComplete.adminContext?.aal, 'aal2');
    assert.equal(fundoraUsersQueried, false, 'Admin recovery must never depend on fundora_users');

    // 2. Authorized MFA-required Admin (aal1 + verified TOTP) preserves session and triggers MFA challenge step-up
    await signOutAdmin();
    exposeAdminUsersInOpenApi = true;
    currentMode = 'mfa_aal1';
    await sb.auth.setSession({ access_token: mfaJwt, refresh_token: 'mfa-refresh' });
    const mfaCheck = await verifyRecoverySessionAdminAccess();
    assert.equal(mfaCheck.valid, true);
    assert.equal(mfaCheck.requiresMfaStepUp, true);
    const mfaComplete = await completeAdminPasswordRecovery('Strong#AdminPass2026');
    assert.equal(mfaComplete.success, true);
    assert.equal(mfaComplete.authenticated, false);
    assert.equal(mfaComplete.requiresMfaStepUp, true);
    assert.equal(mfaComplete.mfaMode, 'challenge');

    // 3. Regular user recovery denial (exposed admin_users returns no matching row -> signed out & rejected)
    signOutCount = 0;
    currentMode = 'regular';
    await sb.auth.setSession({ access_token: regularJwt, refresh_token: 'reg-refresh' });
    const regDenied = await verifyRecoverySessionAdminAccess();
    assert.equal(regDenied.valid, false);
    assert.equal(regDenied.deniedCode, 'not_authorized');
    assert.match(regDenied.error || '', /not authorized/i);
    assert.equal(signOutCount, 1);
    assert.equal(fundoraUsersQueried, false);

    // 4. Unexposed/ungranted admin_users returns distinct permission/config error instead of regular-user claim
    exposeAdminUsersInOpenApi = false;
    adminUsersReturnMode = 'permission_denied';
    await sb.auth.setSession({ access_token: superJwt, refresh_token: 'super-refresh' });
    const configDenied = await verifyRecoverySessionAdminAccess();
    assert.equal(configDenied.valid, false);
    assert.equal(configDenied.deniedCode, 'network_or_config');
    assert.match(configDenied.error || '', /permission denied for table admin_users/i);
    assert.doesNotMatch(configDenied.error || '', /Regular FINVOYAGE user/i);

    // 5. Inactive admin denied
    exposeAdminUsersInOpenApi = true;
    adminUsersReturnMode = 'normal';
    currentMode = 'inactive';
    signOutCount = 0;
    await sb.auth.setSession({ access_token: inactiveJwt, refresh_token: 'inact-refresh' });
    const inactiveDenied = await verifyRecoverySessionAdminAccess();
    assert.equal(inactiveDenied.valid, false);
    assert.equal(inactiveDenied.deniedCode, 'inactive');
    assert.match(inactiveDenied.error || '', /inactive|disabled/i);
    assert.equal(signOutCount, 1);

    // 6. Wrong admin UUID (admin_users.user_id !== auth.users.id) denied & signed out
    currentMode = 'uuid_mismatch';
    signOutCount = 0;
    await sb.auth.setSession({ access_token: mismatchJwt, refresh_token: 'mismatch-refresh' });
    const uuidDenied = await verifyRecoverySessionAdminAccess();
    assert.equal(uuidDenied.valid, false);
    assert.equal(uuidDenied.deniedCode, 'not_authorized');
    assert.match(uuidDenied.error || '', /UUID does not match/i);
    assert.equal(signOutCount, 1);

    // 7. Expired recovery token (both hash error and verifyOtp failure)
    const expiredUrl = extractRecoveryCallbackState(
      '?admin_recovery=1',
      '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'
    );
    assert.equal(expiredUrl.hasRecoveryError, true);
    assert.match(expiredUrl.errorMessage || '', /expired/i);

    currentMode = 'expired_user';
    (globalThis as any).window = {
      location: {
        origin: 'https://finvoyage.xyz',
        pathname: '/',
        search: '?admin_recovery=1&token_hash=expired_tok&type=recovery',
        hash: '',
      },
    };
    const expiredOtpRes = await verifyRecoverySessionAdminAccess();
    assert.equal(expiredOtpRes.valid, false);
    assert.match(expiredOtpRes.error || '', /expired|invalid/i);

    // 8. HTTP 429 rate-limit response parses retry interval, never auto-resends, never flags SMTP or auth denial
    assert.equal(parseRetryAfterSeconds('For security purposes, you can only request this after 42 seconds.'), 42);
    assert.equal(parseRetryAfterSeconds('Please retry in 2 minutes.'), 120);
    const rateRes = await requestAdminPasswordReset('super@finvoyage.xyz');
    assert.equal(
      recoverAttemptsOn429,
      1,
      `HTTP 429 must never trigger automatic retries (got ${JSON.stringify(rateRes)})`
    );
    assert.equal(rateRes.success, false);
    assert.equal(rateRes.isRateLimited, true);
    assert.equal(rateRes.retryAfterSeconds, 42);
    assert.equal(rateRes.errorDetails?.status, 429);
    assert.equal(rateRes.errorDetails?.isServerSideSmtpOrAuthError, false);
    assert.match(rateRes.error || '', /42 seconds/);
    assert.doesNotMatch(rateRes.error || '', /not authorized/i);

    // 9. Verify AdminAuthView & SQL Migration 09 wiring
    const authViewSrc = readProjectFile('src/components/admin/AdminAuthView.tsx');
    assert.match(authViewSrc, /if \(isLoading \|\| forgotInFlightRef\.current \|\| forgotCooldownSeconds > 0\) return;/);
    assert.match(authViewSrc, /res\.authenticated && res\.adminContext\?\.aal === 'aal2'/);
    assert.match(authViewSrc, /res\.requiresMfaStepUp && res\.mfaStatus/);
    assert.match(authViewSrc, /id="admin-forgot-email"[\s\S]*disabled=\{isLoading\}/);
    assert.match(authViewSrc, /rate limit is active \(not an authorization failure\)/i);

    const mig09Src = readProjectFile('supabase/migrations/20261211_09_admin_recovery_rls_and_uuid_alignment.sql');
    assert.match(mig09Src, /GRANT SELECT ON TABLE public\.admin_users TO authenticated;/);
    assert.match(mig09Src, /OR id = auth\.uid\(\)::text/);
    assert.match(mig09Src, /OR \(user_id IS NOT NULL AND user_id = auth\.uid\(\)\)/);
  } finally {
    (globalThis as any).window = originalWindow;
    await cleanup();
  }
});

test('Scenario 19: Migration 10 enforces least-privilege grants, strict UUID binding, DB-backed super_admin, AAL2 MFA, and non-destructive SQL', () => {
  const mig10Src = readProjectFile('supabase/migrations/20261211_10_hardened_admin_recovery_rls.sql');
  const executableSql = mig10Src.replace(/--.*$/gm, '');

  // 1. Non-destructive guarantee: zero DROP TABLE / DROP SCHEMA / TRUNCATE / DELETE data mutations
  assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(executableSql, /\bDROP\s+SCHEMA\b/i);
  assert.doesNotMatch(executableSql, /\bTRUNCATE\s+/i);
  assert.doesNotMatch(executableSql, /\bDELETE\s+FROM\s+public\./i);

  // 2. Never drops all existing RLS policies indiscriminately
  assert.doesNotMatch(executableSql, /FOR\s+v_pol\s+IN/i);
  assert.doesNotMatch(executableSql, /EXECUTE\s+format\('DROP POLICY/i);

  // 3. Least-privilege grants: SELECT only granted to authenticated; INSERT explicitly revoked; never grants INSERT/UPDATE/DELETE
  assert.match(executableSql, /GRANT\s+SELECT\s+ON\s+TABLE\s+public\.admin_users\s+TO\s+authenticated;/i);
  assert.match(executableSql, /REVOKE\s+INSERT,\s*TRUNCATE,\s*TRIGGER,\s*REFERENCES\s+ON\s+TABLE\s+public\.admin_users\s+FROM\s+authenticated;/i);
  assert.doesNotMatch(executableSql, /GRANT\s+(?:ALL|INSERT|UPDATE|DELETE)\b[\s\S]*?ON\s+TABLE\s+public\.admin_users/i);

  // 4. Never authorizes super_admin solely from app_metadata claim
  assert.doesNotMatch(executableSql, /app_metadata/i);

  // 5. Strict UUID binding: email/id matching only permitted when user_id IS NULL
  assert.match(executableSql, /\(a\.user_id IS NOT NULL AND a\.user_id = auth\.uid\(\)\)/);
  assert.match(executableSql, /a\.user_id IS NULL\s+AND\s+\(/);
  assert.match(executableSql, /\(user_id IS NOT NULL AND user_id = auth\.uid\(\)\)/);
  assert.match(executableSql, /user_id IS NULL\s+AND\s+\(/);

  // 6. Preserves AAL2 MFA enforcement on privileged helpers & active-only recovery SELECT
  assert.match(executableSql, /coalesce\(auth\.jwt\(\) ->> 'aal', ''\) = 'aal2'/);
  assert.match(executableSql, /coalesce\(is_active, true\) = true/);

  // 7. Preserves Super Admin update/delete management if policy was missing
  assert.match(executableSql, /Super admin update admins/);
  assert.match(executableSql, /Super admin delete admins/);
});

test('Scenario 20: Migration 11 enforces explicit least-privilege grants, operation-specific RLS, and strict (super_admin, admin) RBAC parity', async () => {
  const mig11Src = readProjectFile('supabase/migrations/20261211_11_final_admin_users_rbac_and_privileges.sql');
  const executableSql = mig11Src.replace(/--.*$/gm, '');

  // 1. Non-destructive & surgical policy updates (no wildcard policy loops or table drops)
  assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(executableSql, /\bDROP\s+SCHEMA\b/i);
  assert.doesNotMatch(executableSql, /\bTRUNCATE\s+/i);
  assert.doesNotMatch(executableSql, /\bDELETE\s+FROM\s+public\./i);
  assert.doesNotMatch(executableSql, /FOR\s+v_pol\s+IN/i);
  assert.doesNotMatch(executableSql, /EXECUTE\s+format\('DROP POLICY/i);

  // 2. Explicit least-privilege table grant matrix on public.admin_users
  assert.match(executableSql, /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.admin_users\s+FROM\s+PUBLIC,\s*anon;/i);
  assert.match(executableSql, /REVOKE\s+INSERT,\s*TRUNCATE,\s*TRIGGER,\s*REFERENCES\s+ON\s+TABLE\s+public\.admin_users\s+FROM\s+authenticated;/i);
  assert.match(executableSql, /GRANT\s+SELECT,\s*UPDATE,\s*DELETE\s+ON\s+TABLE\s+public\.admin_users\s+TO\s+authenticated;/i);
  assert.doesNotMatch(executableSql, /GRANT\s+(?:ALL|INSERT)\b[\s\S]*?ON\s+TABLE\s+public\.admin_users/i);

  // 3. Replaces FOR ALL "Super admin manage all admins" with operation-specific SELECT / UPDATE / DELETE policies (zero FOR INSERT)
  assert.match(executableSql, /DROP\s+POLICY\s+IF\s+EXISTS\s+"Super admin manage all admins"\s+ON\s+public\.admin_users;/i);
  assert.doesNotMatch(executableSql, /CREATE\s+POLICY[\s\S]*?\bFOR\s+ALL\b/i);
  assert.doesNotMatch(executableSql, /CREATE\s+POLICY[\s\S]*?\bFOR\s+INSERT\b/i);
  assert.match(executableSql, /CREATE\s+POLICY\s+"Admins read own or all if super admin"\s+ON\s+public\.admin_users\s+FOR\s+SELECT/i);
  assert.match(executableSql, /CREATE\s+POLICY\s+"Super admin update admins"\s+ON\s+public\.admin_users\s+FOR\s+UPDATE/i);
  assert.match(executableSql, /CREATE\s+POLICY\s+"Super admin delete admins"\s+ON\s+public\.admin_users\s+FOR\s+DELETE/i);

  // 4. Role consistency: strictly 'super_admin' and 'admin' (no unsupported legacy aliases)
  assert.doesNotMatch(mig11Src, /\b(?:sub_admin|subadmin|superadmin)\b/i);
  assert.match(executableSql, /lower\(trim\(coalesce\(a\.role,\s*''\)\)\)\s*=\s*'super_admin'/i);
  assert.match(executableSql, /lower\(trim\(coalesce\(a\.role,\s*''\)\)\)\s+IN\s+\('super_admin',\s*'admin'\)/i);

  // 5. Security invariants: AAL2 MFA, active-only fail-closed check, strict UUID binding, zero app_metadata bypass
  assert.doesNotMatch(executableSql, /app_metadata/i);
  assert.match(executableSql, /coalesce\(auth\.jwt\(\) ->> 'aal', ''\) = 'aal2'/);
  assert.match(executableSql, /\(a\.user_id IS NOT NULL AND a\.user_id = auth\.uid\(\)\)/);
  assert.match(executableSql, /a\.user_id IS NULL\s+AND\s+\(/);

  // 6. Frontend & Edge Function parity: reject un-underscored 'subadmin'/'superadmin' aliases while permitting valid 'sub_admin' alongside 'super_admin' and 'admin'
  const authServiceSrc = readProjectFile('src/lib/authService.ts');
  const validRolesMatch = authServiceSrc.match(/const\s+VALID_ADMIN_DB_ROLES\s*=\s*new\s+Set\(\[[\s\S]*?\]\);/);
  assert.ok(validRolesMatch);
  assert.doesNotMatch(validRolesMatch[0], /\b(?:subadmin|superadmin)\b/i);
  assert.match(validRolesMatch[0], /'super_admin'/);
  assert.match(validRolesMatch[0], /'sub_admin'/);
  assert.match(validRolesMatch[0], /'admin'/);
  for (const fnFile of [
    'supabase/functions/create-admin-user/index.ts',
    'supabase/functions/manage-admin-mfa/index.ts',
    'supabase/functions/send-fcm-broadcast/index.ts',
  ]) {
    const fnSrc = readProjectFile(fnFile);
    assert.doesNotMatch(fnSrc, /['"](?:subadmin|superadmin)['"]/i, `${fnFile} must not accept unsupported DB role aliases`);
  }

  // 7. Runtime verification: verifyUserAdminRole rejects unknown role while accepting 'sub_admin' and 'admin' (without apk_management)
  const userId = 'eeeeeeee-1111-4eee-8eee-eeeeeeeeeeee';
  let mockedDbRole = 'viewer';
  const cleanup = await setupMockSupabase(async (url) => {
    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: { definitions: { admin_users: { properties: { id: {}, identifier: {}, role: {}, is_active: {}, permissions: {} } } } },
      };
    }
    if (url.includes('/rest/v1/admin_users')) {
      return {
        status: 200,
        body: [
          {
            id: userId,
            identifier: 'ops@finvoyage.xyz',
            full_name: 'Ops Admin',
            role: mockedDbRole,
            is_active: true,
            permissions: { dashboard: true, bookings: true, apk_management: true },
          },
        ],
      };
    }
    return { status: 200, body: {} };
  });

  try {
    const { verifyUserAdminRole } = await import('../src/lib/authService');
    const mockUser = {
      id: userId,
      email: 'ops@finvoyage.xyz',
      email_confirmed_at: '2026-01-01T00:00:00Z',
      app_metadata: {},
      user_metadata: {},
    } as any;

    mockedDbRole = 'subadmin';
    const rejected = await verifyUserAdminRole(mockUser);
    assert.equal(rejected.isAdmin, false);
    assert.equal(rejected.deniedCode, 'not_authorized');

    mockedDbRole = 'sub_admin';
    const acceptedSub = await verifyUserAdminRole(mockUser);
    assert.equal(acceptedSub.isAdmin, true);
    assert.equal(acceptedSub.role, 'sub_admin');
    assert.equal(acceptedSub.permissions.apk_management, false);

    mockedDbRole = 'admin';
    const acceptedLegacy = await verifyUserAdminRole(mockUser);
    assert.equal(acceptedLegacy.isAdmin, true);
    assert.equal(acceptedLegacy.role, 'admin');
    assert.equal(acceptedLegacy.permissions.apk_management, false);
  } finally {
    await cleanup();
  }
});

test('Scenario 21: Live schema reconciliation (no user_id, confirmed password_hash isolation, sub_admin RBAC, concurrency triggers, Edge Functions, and Migration 12 security)', async () => {
  const mig12Src = readProjectFile('supabase/migrations/20261211_12_live_schema_admin_users_security.sql');
  const executableSql = mig12Src.replace(/--.*$/gm, '');

  // 1. Live schema compatibility: zero ADD/DROP/RENAME COLUMN, zero user_id/password_has column assumptions, zero destructive data ops, transaction-wrapped
  const sqlOutsideStrings = executableSql.replace(/'(?:''|[^'])*'/g, "''");
  assert.match(executableSql, /^\s*BEGIN;/);
  assert.match(executableSql, /\bCOMMIT;\s*$/);
  assert.doesNotMatch(executableSql, /\bALTER\s+TABLE\b[\s\S]*?\b(?:ADD|DROP|RENAME)\s+COLUMN\b/i);
  assert.doesNotMatch(sqlOutsideStrings, /\buser_id\b/i);
  assert.doesNotMatch(executableSql, /\bpassword_has\b/i);
  assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(executableSql, /\bTRUNCATE\s+/i);
  assert.doesNotMatch(executableSql, /\bDELETE\s+FROM\s+public\./i);

  // 2. Preserves Verified Super Admin preflight check & confirmed 10 live columns (including password_hash)
  assert.match(executableSql, /a2163b72-9f0a-4352-9472-b574858e500e/);
  assert.match(executableSql, /skimraiali786@gmail\.com/);
  const preflightColsBlock = executableSql.match(/FROM\s+unnest\(ARRAY\[([\s\S]*?)\]\)\s+AS\s+req_col/i);
  assert.ok(preflightColsBlock, 'Preflight required column list must exist');
  assert.match(preflightColsBlock[1], /'password_hash'/);
  assert.doesNotMatch(preflightColsBlock[1], /'password_has'/);

  // 3. Valid PostgreSQL column-level revokes (REVOKE SELECT/INSERT/UPDATE/REFERENCES; never invalid REVOKE ALL (col)); excludes password_hash; zero client INSERT grant
  assert.match(executableSql, /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.admin_users\s+FROM\s+PUBLIC,\s*anon,\s*authenticated;/i);
  assert.doesNotMatch(executableSql, /REVOKE\s+ALL\s+\(/i, 'PostgreSQL rejects REVOKE ALL (column); use explicit SELECT/INSERT/UPDATE/REFERENCES');
  assert.match(executableSql, /REVOKE\s+SELECT\s*\(%I\),\s*INSERT\s*\(%I\),\s*UPDATE\s*\(%I\),\s*REFERENCES\s*\(%I\)\s+ON\s+TABLE\s+public\.admin_users\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
  assert.match(executableSql, /REVOKE\s+SELECT\s*\(password_hash\),\s*INSERT\s*\(password_hash\),\s*UPDATE\s*\(password_hash\),\s*REFERENCES\s*\(password_hash\)\s+ON\s+TABLE\s+public\.admin_users\s+FROM\s+PUBLIC,\s*anon,\s*authenticated;/i);
  assert.match(executableSql, /GRANT\s+SELECT\s*\([\s\S]*?\)\s+ON\s+TABLE\s+public\.admin_users\s+TO\s+authenticated;/i);
  assert.match(executableSql, /GRANT\s+UPDATE\s*\([\s\S]*?\)\s+ON\s+TABLE\s+public\.admin_users\s+TO\s+authenticated;/i);
  assert.match(executableSql, /GRANT\s+DELETE\s+ON\s+TABLE\s+public\.admin_users\s+TO\s+authenticated;/i);
  assert.doesNotMatch(executableSql, /GRANT\s+(?:ALL|INSERT)\b[\s\S]*?ON\s+TABLE\s+public\.admin_users/i);
  const selectGrantBlock = executableSql.match(/GRANT\s+SELECT\s*\(([\s\S]*?)\)\s+ON\s+TABLE\s+public\.admin_users/i);
  assert.ok(selectGrantBlock);
  assert.doesNotMatch(selectGrantBlock[1], /\bpassword_has\b|\bpassword_hash\b/i);

  // 4. Zero RLS recursion, fail-closed email verification, unknown policy/trigger gate before privilege edits, 4 explicit policies, single super_admin index + max 10 sub_admin trigger
  const policyBlocks = executableSql.match(/CREATE\s+POLICY[\s\S]*?;/gi) || [];
  assert.equal(policyBlocks.length, 4);
  for (const pol of policyBlocks) {
    assert.doesNotMatch(pol, /\bFROM\s+(?:public\.)?admin_users\b/i, `Policy must not query admin_users directly (RLS recursion): ${pol}`);
  }
  assert.match(executableSql, /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+uidx_admin_users_single_super_admin/i);
  assert.match(executableSql, /ADD\s+CONSTRAINT\s+chk_admin_users_role_allowed[\s\S]*?CHECK\s*\(role\s+IN\s+\('super_admin',\s*'sub_admin',\s*'admin'\)\)/i);
  assert.match(executableSql, /pg_advisory_xact_lock\(/i);
  assert.match(executableSql, /SUB_ADMIN_LIMIT_EXCEEDED/i);
  assert.match(executableSql, /SUPER_ADMIN_SINGLETON/i);
  assert.match(executableSql, /SUPER_ADMIN_PROTECTED/i);
  assert.match(executableSql, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.has_no_conflicting_admin_identity\(\)[\s\S]*?SECURITY\s+DEFINER[\s\S]*?SET\s+search_path\s*=\s*public/i);
  assert.match(executableSql, /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.has_no_conflicting_admin_identity\(\)\s+FROM\s+PUBLIC,\s*anon;/i);
  assert.match(executableSql, /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.has_no_conflicting_admin_identity\(\)\s+TO\s+authenticated;/i);
  assert.match(executableSql, /is_verified_admin_auth_user\(\)/);
  assert.match(executableSql, /email_confirmed_at IS NOT NULL/);
  assert.doesNotMatch(executableSql, /user_metadata|email_verified/i, 'SQL verification must fail closed without trusting user_metadata.email_verified');
  assert.match(executableSql, /PREFLIGHT ABORTED BEFORE PRIVILEGE CHANGES:\s*Unknown existing RLS policy/i);
  assert.match(executableSql, /PREFLIGHT ABORTED BEFORE PRIVILEGE CHANGES:\s*Unknown existing trigger/i);
  assert.ok(
    executableSql.indexOf('PREFLIGHT ABORTED BEFORE PRIVILEGE CHANGES') < executableSql.indexOf('REVOKE ALL ON TABLE public.admin_users'),
    'Unknown policy/trigger check must stop BEFORE privilege modifications'
  );
  assert.doesNotMatch(executableSql, /DROP\s+POLICY\s+IF\s+EXISTS\s+"(?:Enable read access|Admin users read|Allow all|Public read)/i);
  assert.match(executableSql, /coalesce\(auth\.jwt\(\) ->> 'aal', ''\) = 'aal2'/);
  assert.match(executableSql, /lower\(trim\(a\.id\)\) = lower\(trim\(auth\.uid\(\)::text\)\)/);
  assert.doesNotMatch(executableSql, /app_metadata/i);
  assert.doesNotMatch(executableSql, /CREATE\s+POLICY[\s\S]*?\bFOR\s+ALL\b/i);
  assert.match(executableSql, /CREATE\s+POLICY\s+"Admins read own or all if super admin"[\s\S]*?FOR\s+SELECT/i);
  assert.match(executableSql, /CREATE\s+POLICY\s+"Super admin insert sub admins"[\s\S]*?FOR\s+INSERT/i);
  assert.match(executableSql, /CREATE\s+POLICY\s+"Super admin update admins"[\s\S]*?FOR\s+UPDATE/i);
  assert.match(executableSql, /CREATE\s+POLICY\s+"Super admin delete admins"[\s\S]*?FOR\s+DELETE/i);
  assert.match(executableSql, /Super admin delete admins[\s\S]*?lower\(trim\(id\)\)\s*<>\s*lower\(trim\(auth\.uid\(\)::text\)\)/i);
  assert.match(executableSql, /Super admin update admins[\s\S]*?a2163b72-9f0a-4352-9472-b574858e500e/i);
  assert.match(executableSql, /jsonb_typeof\(a\.permissions -> perm_key\) = 'boolean'/i);
  assert.match(executableSql, /SECURITY ASSERTION FAILED: Expected strictly 1 super_admin row/i);
  assert.match(executableSql, /SECURITY ASSERTION FAILED: PUBLIC or anon still holds column-level grants/);
  assert.match(executableSql, /SECURITY ASSERTION FAILED: password_hash or sensitive column privilege still exposed/);
  assert.match(executableSql, /SECURITY ASSERTION FAILED: authenticated holds unexpected column privilege/);

  const sqlScriptsSrc = readProjectFile('src/lib/sqlScripts.ts');
  const adminHelperBlock = sqlScriptsSrc.slice(
    sqlScriptsSrc.indexOf('export const FINVOYAGE_ADMIN_HELPER_SQL'),
    sqlScriptsSrc.indexOf('export const FINVOYAGE_RLS_POLICIES_SCRIPT')
  );
  assert.doesNotMatch(adminHelperBlock, /\buser_id\b/i, 'FINVOYAGE_ADMIN_HELPER_SQL must not reference nonexistent admin_users.user_id');
  assert.doesNotMatch(adminHelperBlock, /\bpassword_has\b/i, 'FINVOYAGE_ADMIN_HELPER_SQL must reference live password_hash column on admin_users');
  assert.match(adminHelperBlock, /\bpassword_hash\b/i);
  assert.match(adminHelperBlock, /lower\(trim\(id\)\)\s*=\s*lower\(trim\(auth\.uid\(\)::text\)\)/i);

  // 5. Edge Functions reconciled with live schema (no user_id, password_hash insert & redaction, sub_admin enforcement, no app_metadata bypass)
  const createFnSrc = readProjectFile('supabase/functions/create-admin-user/index.ts');
  const createFnCode = createFnSrc.replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(createFnCode, /\buser_id\b/);
  assert.doesNotMatch(createFnCode, /\bpassword_has\b/);
  assert.match(createFnSrc, /id:\s*authUserId/);
  assert.match(createFnSrc, /password_hash:\s*(serverPasswordHash|'supabase_auth_managed')/);
  assert.match(createFnSrc, /password_hash:\s*_pHash/);
  assert.doesNotMatch(createFnSrc, /app_metadata\?\.role\s*===\s*'super_admin'/);

  const mfaFnSrc = readProjectFile('supabase/functions/manage-admin-mfa/index.ts');
  assert.doesNotMatch(mfaFnSrc, /adminRow\.user_id/);
  assert.doesNotMatch(mfaFnSrc, /\.select\([^)]*user_id/);
  assert.doesNotMatch(mfaFnSrc, /app_metadata\?\.role\s*===\s*'super_admin'/);

  const fcmFnSrc = readProjectFile('supabase/functions/send-fcm-broadcast/index.ts');
  assert.doesNotMatch(fcmFnSrc, /app_metadata\?\.role\s*===\s*'super_admin'/);

  // 6. Client projection & auth queries never request user_id or password_hash
  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  assert.match(serviceSrc, /'password_hash'/);
  const authSrc = readProjectFile('src/lib/authService.ts');
  const verifyFnBody = authSrc.slice(
    authSrc.indexOf('export async function verifyUserAdminRole'),
    authSrc.indexOf('export function normalizeAdminIdentifier')
  );
  assert.doesNotMatch(verifyFnBody, /'user_id'/);
  assert.doesNotMatch(verifyFnBody, /app_metadata\?\.role/);
  assert.doesNotMatch(verifyFnBody, /from\('user_roles'\)/);

  // 7. Runtime tests against exact verified live schema (including password_has never leaked/queried)
  const verifiedSuperId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const unlinkedRegularId = '99999999-9999-4999-8999-999999999999';
  const inactiveId = '88888888-8888-4888-8888-888888888888';
  const superAal2Jwt = createFakeJwt({ sub: verifiedSuperId, email: 'skimraiali786@gmail.com', aal: 'aal2' });
  const spoofedRegularJwt = createFakeJwt({ sub: unlinkedRegularId, email: 'skimraiali786@gmail.com', aal: 'aal2' });
  const inactiveJwt = createFakeJwt({ sub: inactiveId, email: 'disabled@finvoyage.xyz', aal: 'aal2' });

  let requestedAdminSelect = '';
  let patchedAdminPayload: Record<string, unknown> | null = null;
  let runtimeScenario: 'super' | 'spoofed_email' | 'unverified' | 'inactive' | 'regular_app_meta' | 'anon_denied' = 'super';

  const cleanup = await setupMockSupabase(async (url, init) => {
    if (url.includes('/auth/v1/token?grant_type=password')) {
      if (runtimeScenario === 'super') {
        return {
          status: 200,
          body: {
            access_token: superAal2Jwt,
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: 'super-refresh',
            user: {
              id: verifiedSuperId,
              email: 'skimraiali786@gmail.com',
              email_confirmed_at: '2026-01-01T00:00:00Z',
              app_metadata: { role: 'super_admin' },
              user_metadata: { full_name: 'Super Admin' },
              factors: [{ id: 'f1', factor_type: 'totp', status: 'verified' }],
            },
          },
        };
      }
      if (runtimeScenario === 'inactive') {
        return {
          status: 200,
          body: {
            access_token: inactiveJwt,
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: 'inact-refresh',
            user: {
              id: inactiveId,
              email: 'disabled@finvoyage.xyz',
              email_confirmed_at: '2026-01-01T00:00:00Z',
              app_metadata: {},
              user_metadata: {},
            },
          },
        };
      }
      return {
        status: 200,
        body: {
          access_token: spoofedRegularJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'reg-refresh',
          user: {
            id: unlinkedRegularId,
            email: runtimeScenario === 'regular_app_meta' ? 'player@finvoyage.xyz' : 'skimraiali786@gmail.com',
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: runtimeScenario === 'regular_app_meta' ? { role: 'super_admin' } : {},
            user_metadata: {},
          },
        },
      };
    }
    if (url.includes('/auth/v1/user')) {
      return {
        status: 200,
        body: {
          id: verifiedSuperId,
          email: 'skimraiali786@gmail.com',
          email_confirmed_at: '2026-01-01T00:00:00Z',
          app_metadata: {},
          user_metadata: { full_name: 'Super Admin' },
          factors: [{ id: 'f1', factor_type: 'totp', status: 'verified' }],
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return {
        status: 200,
        body: runtimeScenario === 'super' ? [{ id: 'f1', factor_type: 'totp', status: 'verified' }] : [],
      };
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
      const parsed = new URL(url);
      requestedAdminSelect = parsed.searchParams.get('select') || '';
      assert.doesNotMatch(requestedAdminSelect, /\buser_id\b|\bpassword_has\b|\bpassword_hash\b/i);

      if ((init?.method || 'GET').toUpperCase() === 'PATCH') {
        patchedAdminPayload = JSON.parse(String(init?.body || '{}'));
        return { status: 200, body: {} };
      }

      if (runtimeScenario === 'anon_denied') {
        return { status: 401, body: { code: '42501', message: 'permission denied for table admin_users' } };
      }
      if (runtimeScenario === 'regular_app_meta') {
        return { status: 200, body: [] };
      }
      if (runtimeScenario === 'inactive') {
        return {
          status: 200,
          body: [
            {
              id: inactiveId,
              identifier: 'disabled@finvoyage.xyz',
              full_name: 'Disabled Admin',
              role: 'admin',
              is_active: false,
              permissions: { dashboard: true },
            },
          ],
        };
      }
      if (url.includes('sub-admin-1')) {
        return {
          status: 200,
          body: {
            id: 'sub-admin-1',
            identifier: 'subadmin@finvoyage.xyz',
            full_name: 'Sub Admin',
            role: 'admin',
            is_active: true,
            permissions: { dashboard: true },
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        };
      }
      return {
        status: 200,
        body: [
          {
            id: verifiedSuperId,
            identifier: 'skimraiali786@gmail.com',
            full_name: 'Super Admin',
            role: 'super_admin',
            is_active: true,
            permissions: { dashboard: true },
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      };
    }
    return { status: 200, body: {} };
  });

  try {
    const { signInAdmin, verifyUserAdminRole, signOutAdmin } = await import('../src/lib/authService');
    const { fetchAdminAccounts, updateAdminAccountPermissions } = await import('../src/lib/finvoyageService');

    // A. Verified live Super Admin login succeeds with AAL2 and exact live schema
    runtimeScenario = 'super';
    const superLogin = await signInAdmin('skimraiali786@gmail.com', 'SuperStrong#2026');
    assert.equal(superLogin.success, true);
    assert.equal(superLogin.adminContext?.role, 'super_admin');
    assert.equal(superLogin.adminContext?.userId, verifiedSuperId);

    // B. Admin CRUD fetch & update work with live columns and never select or leak password_hash
    const fetched = await fetchAdminAccounts();
    assert.equal(fetched.status, 'success');
    assert.equal(fetched.data[0].id, verifiedSuperId);
    assert.equal((fetched.data[0] as any).password_hash, undefined);
    assert.equal((fetched.data[0] as any).password_has, undefined);

    await updateAdminAccountPermissions('sub-admin-1', {
      role: 'sub_admin',
      permissions: { bookings: true } as any,
    });
    assert.ok(patchedAdminPayload);
    assert.equal((patchedAdminPayload as any).role, 'sub_admin');

    // C. Email-only spoofed / conflicting UUID identity is denied
    await signOutAdmin();
    runtimeScenario = 'spoofed_email';
    const spoofedRes = await signInAdmin('skimraiali786@gmail.com', 'AnyPass#123');
    assert.equal(spoofedRes.success, false);
    assert.equal(spoofedRes.errorCode, 'not_authorized');
    assert.match(spoofedRes.error || '', /UUID does not match/i);

    // D. Unverified email identity is denied (both null and missing email_confirmed_at even if user_metadata.email_verified=true)
    runtimeScenario = 'unverified';
    const unverifiedRes = await verifyUserAdminRole({
      id: verifiedSuperId,
      email: 'skimraiali786@gmail.com',
      email_confirmed_at: null,
      app_metadata: {},
      user_metadata: { email_verified: true },
    } as any);
    assert.equal(unverifiedRes.isAdmin, false);
    assert.equal(unverifiedRes.deniedCode, 'not_authorized');

    const missingConfirmedRes = await verifyUserAdminRole({
      id: verifiedSuperId,
      email: 'skimraiali786@gmail.com',
      app_metadata: {},
      user_metadata: { email_verified: true },
    } as any);
    assert.equal(missingConfirmedRes.isAdmin, false);
    assert.equal(missingConfirmedRes.deniedCode, 'not_authorized');

    // E. Regular user with orphan app_metadata claim (no admin_users row) is denied
    runtimeScenario = 'regular_app_meta';
    const regularMetaRes = await signInAdmin('player@finvoyage.xyz', 'PlayerPass#123');
    assert.equal(regularMetaRes.success, false);
    assert.equal(regularMetaRes.errorCode, 'not_authorized');

    // F. Inactive admin is denied
    runtimeScenario = 'inactive';
    const inactiveRes = await signInAdmin('disabled@finvoyage.xyz', 'AdminPass#123');
    assert.equal(inactiveRes.success, false);
    assert.equal(inactiveRes.errorCode, 'inactive');

    // G. Permission denied / ungranted table returns network_or_config instead of bypassing
    runtimeScenario = 'anon_denied';
    const deniedTableRes = await signInAdmin('skimraiali786@gmail.com', 'SuperStrong#2026');
    assert.equal(deniedTableRes.success, false);
    assert.equal(deniedTableRes.errorCode, 'network_or_config');
  } finally {
    await cleanup();
  }
});

test('Scenario 22: Migration 12 RLS & Privilege Evaluation (zero recursion, anon/non-admin/unverified denied, password_hash blocked, self-delete & Super Admin overwrite blocked, existing rows preserved)', () => {
  type RoleType = 'anon' | 'authenticated';
  interface AuthUserRow {
    id: string;
    email: string;
    email_confirmed_at: string | null;
    deleted_at: string | null;
  }
  interface AdminRow {
    id: string;
    identifier: string;
    full_name: string;
    password_hash: string;
    role: 'super_admin' | 'sub_admin' | 'admin';
    permissions: Record<string, boolean>;
    is_active: boolean;
    created_by: string | null;
    created_at: string;
    updated_at: string;
  }

  const superAdminId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const subAdminId = '11111111-1111-4111-8111-111111111111';
  const regularUserId = '22222222-2222-4222-8222-222222222222';
  const unverifiedAdminId = '33333333-3333-4333-8333-333333333333';

  const authUsers: AuthUserRow[] = [
    { id: superAdminId, email: 'skimraiali786@gmail.com', email_confirmed_at: '2026-01-01T00:00:00Z', deleted_at: null },
    { id: subAdminId, email: 'ops@finvoyage.xyz', email_confirmed_at: '2026-01-01T00:00:00Z', deleted_at: null },
    { id: regularUserId, email: 'player@finvoyage.xyz', email_confirmed_at: '2026-01-01T00:00:00Z', deleted_at: null },
    { id: unverifiedAdminId, email: 'unverified@finvoyage.xyz', email_confirmed_at: null, deleted_at: null },
  ];

  const adminRows: AdminRow[] = [
    {
      id: superAdminId,
      identifier: 'skimraiali786@gmail.com',
      full_name: 'Verified Super Admin',
      password_hash: 'bcrypt$super_secret_hash',
      role: 'super_admin',
      permissions: { dashboard: true },
      is_active: true,
      created_by: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    {
      id: subAdminId,
      identifier: 'ops@finvoyage.xyz',
      full_name: 'Ops Admin',
      password_hash: 'supabase_auth_managed',
      role: 'sub_admin',
      permissions: { dashboard: true, bookings: true },
      is_active: true,
      created_by: 'skimraiali786@gmail.com',
      created_at: '2026-01-02T00:00:00Z',
      updated_at: '2026-01-02T00:00:00Z',
    },
    {
      id: unverifiedAdminId,
      identifier: 'unverified@finvoyage.xyz',
      full_name: 'Unverified Admin',
      password_hash: 'supabase_auth_managed',
      role: 'admin',
      permissions: { dashboard: true },
      is_active: true,
      created_by: 'skimraiali786@gmail.com',
      created_at: '2026-01-03T00:00:00Z',
      updated_at: '2026-01-03T00:00:00Z',
    },
  ];

  const grantedSelectCols = new Set([
    'id', 'identifier', 'full_name', 'role', 'permissions', 'is_active', 'created_by', 'created_at', 'updated_at',
  ]);
  const grantedUpdateCols = new Set(['full_name', 'role', 'permissions', 'is_active', 'updated_at']);

  interface SessionCtx {
    dbRole: RoleType;
    uid: string | null;
    jwtEmail: string | null;
    aal: 'aal1' | 'aal2' | '';
    authUsersAccessible?: boolean;
  }

  let policyEvaluationDepth = 0;

  // Mirrors Migration 12 SECURITY DEFINER helpers (bypass RLS without recursion)
  const isVerifiedAdminAuthUser = (ctx: SessionCtx): boolean => {
    if (!ctx.uid || !(ctx.jwtEmail || '').trim()) return false;
    if (ctx.authUsersAccessible === false) return false; // fail closed on insufficient_privilege
    const emailNorm = ctx.jwtEmail!.toLowerCase().trim();
    return authUsers.some(
      u =>
        u.id === ctx.uid &&
        u.deleted_at === null &&
        u.email_confirmed_at !== null &&
        u.email.toLowerCase().trim() === emailNorm
    );
  };

  const hasNoConflictingAdminIdentity = (ctx: SessionCtx): boolean => {
    const emailNorm = (ctx.jwtEmail || '').toLowerCase().trim();
    const uidNorm = (ctx.uid || '').toLowerCase().trim();
    if (!uidNorm || !emailNorm) return false;
    return !adminRows.some(c => {
      const cid = c.id.toLowerCase().trim();
      const cident = c.identifier.toLowerCase().trim();
      const matchesCaller = cid === uidNorm || cident === emailNorm;
      if (!matchesCaller) return false;
      return !c.is_active || cid !== uidNorm || cident !== emailNorm;
    });
  };

  const isSuperAdminSql = (ctx: SessionCtx): boolean => {
    if (!ctx.uid || ctx.aal !== 'aal2') return false;
    if (!isVerifiedAdminAuthUser(ctx) || !hasNoConflictingAdminIdentity(ctx)) return false;
    const emailNorm = (ctx.jwtEmail || '').toLowerCase().trim();
    const uidNorm = ctx.uid.toLowerCase().trim();
    return adminRows.some(
      a =>
        a.id.toLowerCase().trim() === uidNorm &&
        a.identifier.toLowerCase().trim() === emailNorm &&
        a.role === 'super_admin' &&
        a.is_active
    );
  };

  const selectPolicyUsing = (ctx: SessionCtx, row: AdminRow): boolean => {
    policyEvaluationDepth += 1;
    try {
      if (policyEvaluationDepth > 1) {
        throw new Error('42P17: infinite recursion detected in policy for relation "admin_users"');
      }
      if (isSuperAdminSql(ctx)) return true;
      const emailNorm = (ctx.jwtEmail || '').toLowerCase().trim();
      const uidNorm = (ctx.uid || '').toLowerCase().trim();
      return (
        Boolean(ctx.uid) &&
        isVerifiedAdminAuthUser(ctx) &&
        hasNoConflictingAdminIdentity(ctx) &&
        row.is_active &&
        row.id.toLowerCase().trim() === uidNorm &&
        row.identifier.toLowerCase().trim() === emailNorm
      );
    } finally {
      policyEvaluationDepth -= 1;
    }
  };

  const execSelect = (ctx: SessionCtx, columns: string[]): Record<string, unknown>[] => {
    if (ctx.dbRole !== 'authenticated') {
      throw new Error('42501: permission denied for table admin_users');
    }
    for (const col of columns) {
      if (!grantedSelectCols.has(col)) {
        throw new Error(`42501: permission denied for column "${col}" of relation "admin_users"`);
      }
    }
    return adminRows
      .filter(row => selectPolicyUsing(ctx, row))
      .map(row => Object.fromEntries(columns.map(c => [c, (row as any)[c]])));
  };

  const execUpdate = (ctx: SessionCtx, targetId: string, patch: Record<string, unknown>): number => {
    if (ctx.dbRole !== 'authenticated') {
      throw new Error('42501: permission denied for table admin_users');
    }
    for (const col of Object.keys(patch)) {
      if (!grantedUpdateCols.has(col)) {
        throw new Error(`42501: permission denied for column "${col}" of relation "admin_users"`);
      }
    }
    let updated = 0;
    for (const row of adminRows) {
      if (row.id !== targetId) continue;
      if (!isSuperAdminSql(ctx)) continue;
      if (row.id === superAdminId || row.role === 'super_admin') continue;
      const nextRole = String(patch.role ?? row.role).toLowerCase().trim();
      if (nextRole !== 'sub_admin' && nextRole !== 'admin') continue;
      Object.assign(row, patch);
      if (row.permissions) row.permissions.apk_management = false;
      updated += 1;
    }
    return updated;
  };

  const execDelete = (ctx: SessionCtx, targetId: string): number => {
    if (ctx.dbRole !== 'authenticated') {
      throw new Error('42501: permission denied for table admin_users');
    }
    const uidNorm = (ctx.uid || '').toLowerCase().trim();
    const idx = adminRows.findIndex(r => r.id === targetId);
    if (idx === -1) return 0;
    const row = adminRows[idx];
    const allowed =
      isSuperAdminSql(ctx) &&
      row.id !== superAdminId &&
      row.id.toLowerCase().trim() !== uidNorm &&
      (row.role === 'sub_admin' || row.role === 'admin');
    if (!allowed) return 0;
    adminRows.splice(idx, 1);
    return 1;
  };

  const anonCtx: SessionCtx = { dbRole: 'anon', uid: null, jwtEmail: null, aal: '' };
  const regularCtx: SessionCtx = { dbRole: 'authenticated', uid: regularUserId, jwtEmail: 'player@finvoyage.xyz', aal: 'aal2' };
  const unverifiedCtx: SessionCtx = { dbRole: 'authenticated', uid: unverifiedAdminId, jwtEmail: 'unverified@finvoyage.xyz', aal: 'aal2' };
  const unconfirmedFallbackCtx: SessionCtx = { dbRole: 'authenticated', uid: superAdminId, jwtEmail: 'skimraiali786@gmail.com', aal: 'aal2', authUsersAccessible: false };
  const superAal1Ctx: SessionCtx = { dbRole: 'authenticated', uid: superAdminId, jwtEmail: 'skimraiali786@gmail.com', aal: 'aal1' };
  const superAal2Ctx: SessionCtx = { dbRole: 'authenticated', uid: superAdminId, jwtEmail: 'skimraiali786@gmail.com', aal: 'aal2' };

  // 1. Anonymous table and column access denied
  assert.throws(() => execSelect(anonCtx, ['id']), /42501: permission denied/);
  assert.throws(() => execSelect(anonCtx, ['password_hash']), /42501: permission denied/);
  assert.throws(() => execUpdate(anonCtx, subAdminId, { is_active: false }), /42501: permission denied/);
  assert.throws(() => execDelete(anonCtx, subAdminId), /42501: permission denied/);

  // 2. password_hash cannot be selected or updated even by AAL2 Super Admin
  assert.throws(() => execSelect(superAal2Ctx, ['id', 'password_hash']), /42501: permission denied for column "password_hash"/);
  assert.throws(() => execUpdate(superAal2Ctx, subAdminId, { password_hash: 'tamper' }), /42501: permission denied for column "password_hash"/);

  // 3. Authenticated non-admin denied
  assert.deepEqual(execSelect(regularCtx, ['id', 'identifier', 'role']), []);
  assert.equal(execUpdate(regularCtx, subAdminId, { is_active: false }), 0);
  assert.equal(execDelete(regularCtx, subAdminId), 0);

  // 4. Unverified email & fail-closed auth.users verification denied
  assert.deepEqual(execSelect(unverifiedCtx, ['id', 'identifier']), []);
  assert.deepEqual(execSelect(unconfirmedFallbackCtx, ['id', 'identifier']), []);

  // 5. RLS SELECT without recursion: AAL1 reads only own row; AAL2 Super Admin reads all 3 rows
  const aal1Rows = execSelect(superAal1Ctx, ['id', 'identifier', 'role']);
  assert.equal(aal1Rows.length, 1);
  assert.equal(aal1Rows[0].id, superAdminId);
  assert.equal(execUpdate(superAal1Ctx, subAdminId, { full_name: 'Blocked At AAL1' }), 0);

  const aal2Rows = execSelect(superAal2Ctx, ['id', 'identifier', 'role']);
  assert.equal(aal2Rows.length, 3);

  // 6. Super Admin AAL2 can update sub-admin, CANNOT promote to super_admin, CANNOT update/deactivate/delete self or Verified Super Admin
  assert.equal(execUpdate(superAal2Ctx, subAdminId, { full_name: 'Updated Ops Admin', role: 'super_admin' }), 0);
  assert.equal(execUpdate(superAal2Ctx, subAdminId, { full_name: 'Updated Ops Admin' }), 1);
  assert.equal(execUpdate(superAal2Ctx, superAdminId, { is_active: false }), 0);
  assert.equal(execUpdate(superAal2Ctx, superAdminId, { role: 'sub_admin' }), 0);
  assert.equal(execDelete(superAal2Ctx, superAdminId), 0);
  assert.ok(adminRows.some(r => r.id === superAdminId && r.identifier === 'skimraiali786@gmail.com' && r.role === 'super_admin' && r.is_active));
  assert.equal(adminRows.length, 3, 'All existing admin rows preserved');
});

test('Scenario 23: Complete Super Admin recovery flow (PKCE over stale session, single-use token_hash, stale localStorage guard, error classification, and post-reset MFA challenge/enroll)', async () => {
  const verifiedSuperId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const superEmail = 'skimraiali786@gmail.com';
  const regularId = 'cccccccc-3333-4333-8333-333333333333';
  const wrongAdminId = 'dddddddd-4444-4444-8444-444444444444';

  const superRecoveryJwt = createFakeJwt({
    sub: verifiedSuperId,
    email: superEmail,
    aal: 'aal1',
    amr: [{ method: 'recovery', timestamp: Math.floor(Date.now() / 1000) }],
  });
  const superAal2Jwt = createFakeJwt({
    sub: verifiedSuperId,
    email: superEmail,
    aal: 'aal2',
    amr: [
      { method: 'recovery', timestamp: Math.floor(Date.now() / 1000) },
      { method: 'totp', timestamp: Math.floor(Date.now() / 1000) },
    ],
  });
  const regularRecoveryJwt = createFakeJwt({
    sub: regularId,
    email: 'player@finvoyage.xyz',
    aal: 'aal1',
    amr: [{ method: 'recovery', timestamp: Math.floor(Date.now() / 1000) }],
  });
  const wrongUuidJwt = createFakeJwt({
    sub: wrongAdminId,
    email: superEmail,
    aal: 'aal1',
    amr: [{ method: 'recovery', timestamp: Math.floor(Date.now() / 1000) }],
  });

  type ScenarioMode =
    | 'super_enrolled'
    | 'super_first_time_enroll'
    | 'regular'
    | 'wrong_uuid'
    | 'expired_jwt'
    | 'rls_permission_denied'
    | 'missing_table_42p01'
    | 'incomplete_col_grants'
    | 'getuser_network_throw';

  let mode: ScenarioMode = 'super_enrolled';
  let pkceCalls = 0;
  let verifyOtpCalls = 0;
  let signOutCalls = 0;
  let isAal2Promoted = false;
  let passwordUpdatedTo = '';

  const cleanup = await setupMockSupabase(async (url, init) => {
    const method = (init?.method || 'GET').toUpperCase();

    if (url.includes('/auth/v1/token') && url.includes('grant_type=pkce')) {
      pkceCalls += 1;
      return {
        status: 200,
        body: {
          access_token: superRecoveryJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'pkce-super-refresh',
          user: {
            id: verifiedSuperId,
            email: superEmail,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: {},
            user_metadata: { full_name: 'Verified Super Admin' },
            factors: [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified' }],
          },
        },
      };
    }

    if (url.includes('/auth/v1/verify')) {
      verifyOtpCalls += 1;
      if (verifyOtpCalls > 1) {
        return {
          status: 403,
          body: { error: 'otp_expired', error_description: 'Token already consumed' },
        };
      }
      return {
        status: 200,
        body: {
          access_token: superRecoveryJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'otp-super-refresh',
          user: {
            id: verifiedSuperId,
            email: superEmail,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: {},
            user_metadata: { full_name: 'Verified Super Admin' },
            factors: [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified' }],
          },
        },
      };
    }

    if (url.includes('/auth/v1/factors/totp-super-1/challenge')) {
      return { status: 200, body: { id: 'chal-1', type: 'totp', expires_at: 9999999999 } };
    }
    if (url.includes('/auth/v1/factors/totp-enroll-1/challenge')) {
      return { status: 200, body: { id: 'chal-enroll-1', type: 'totp', expires_at: 9999999999 } };
    }
    if (url.includes('/auth/v1/factors/') && url.includes('/verify')) {
      isAal2Promoted = true;
      return {
        status: 200,
        body: {
          access_token: superAal2Jwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'aal2-super-refresh',
          user: {
            id: verifiedSuperId,
            email: superEmail,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: {},
            user_metadata: { full_name: 'Verified Super Admin' },
          },
        },
      };
    }
    if (url.endsWith('/auth/v1/factors') && method === 'POST') {
      return {
        status: 200,
        body: {
          id: 'totp-enroll-1',
          type: 'totp',
          friendly_name: 'FINVOYAGE Authenticator',
          totp: {
            qr_code: 'data:image/svg+xml;utf8,<svg></svg>',
            secret: 'JBSWY3DPEHPK3PXP',
            uri: 'otpauth://totp/FINVOYAGE:skimraiali786@gmail.com?secret=JBSWY3DPEHPK3PXP',
          },
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return {
        status: 200,
        body:
          mode === 'super_first_time_enroll'
            ? isAal2Promoted
              ? [{ id: 'totp-enroll-1', factor_type: 'totp', status: 'verified', friendly_name: 'FINVOYAGE Authenticator' }]
              : []
            : [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified', friendly_name: 'Primary Authenticator' }],
      };
    }

    if (url.includes('/auth/v1/user')) {
      if (mode === 'getuser_network_throw') {
        throw new TypeError('Failed to fetch');
      }
      if (mode === 'expired_jwt') {
        return { status: 401, body: { error: 'invalid_token', message: 'JWT expired' } };
      }
      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body || '{}'));
        passwordUpdatedTo = body.password || '';
      }
      const id =
        mode === 'regular'
          ? regularId
          : mode === 'wrong_uuid'
            ? wrongAdminId
            : verifiedSuperId;
      const email = mode === 'regular' ? 'player@finvoyage.xyz' : superEmail;
      return {
        status: 200,
        body: {
          id,
          email,
          email_confirmed_at: '2026-01-01T00:00:00Z',
          app_metadata: {},
          user_metadata: { full_name: mode === 'regular' ? 'Regular User' : 'Verified Super Admin' },
          factors:
            mode === 'super_enrolled'
              ? [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified' }]
              : [],
        },
      };
    }

    if (url.includes('/auth/v1/logout')) {
      signOutCalls += 1;
      isAal2Promoted = false;
      return { status: 204, body: {} };
    }

    if (url.endsWith('/rest/v1/') || url.includes('/rest/v1/?')) {
      return {
        status: 200,
        body: {
          definitions: {
            admin_users: {
              properties:
                mode === 'incomplete_col_grants'
                  ? { id: {}, identifier: {} }
                  : { id: {}, identifier: {}, full_name: {}, role: {}, is_active: {}, permissions: {} },
            },
          },
        },
      };
    }

    if (url.includes('/rest/v1/admin_users')) {
      if (mode === 'rls_permission_denied') {
        return { status: 403, body: { code: '42501', message: 'permission denied for table admin_users' } };
      }
      if (mode === 'missing_table_42p01') {
        return { status: 404, body: { code: '42P01', message: 'relation "public.admin_users" does not exist' } };
      }
      if (mode === 'regular') {
        return { status: 200, body: [] };
      }
      return {
        status: 200,
        body: [
          {
            id: verifiedSuperId,
            identifier: superEmail,
            full_name: 'Verified Super Admin',
            role: 'super_admin',
            is_active: true,
            permissions: { dashboard: true },
          },
        ],
      };
    }

    return { status: 200, body: {} };
  });

  const originalWindow = (globalThis as any).window;
  try {
    const {
      verifyRecoverySessionAdminAccess,
      completeAdminPasswordRecovery,
      verifyTotpAndCompleteAdminLogin,
      startTotpMfaEnrollment,
      isRecoveryJwtSession,
      signOutAdmin,
    } = await import('../src/lib/authService');
    const { getSupabase } = await import('../src/lib/supabase');
    const sb = getSupabase()!;

    assert.equal(isRecoveryJwtSession(superRecoveryJwt), true);
    assert.equal(isRecoveryJwtSession('not-a-jwt'), false);

    // 1. Valid Super Admin PKCE callback MUST exchange fresh ?code= even when a stale regular user session exists!
    mode = 'super_enrolled';
    await sb.auth.setSession({ access_token: regularRecoveryJwt, refresh_token: 'stale-reg-refresh' });
    (globalThis as any).window = {
      location: {
        origin: 'https://finvoyage.xyz',
        pathname: '/',
        search: '?admin_recovery=1&code=pkce-super-1',
        hash: '',
      },
    };
    const pkceSuperRes = await verifyRecoverySessionAdminAccess();
    assert.equal(pkceCalls, 1, 'PKCE recovery code must be exchanged even if stale session exists');
    assert.equal(pkceSuperRes.valid, true);
    assert.equal(pkceSuperRes.userId, verifiedSuperId);
    assert.equal(pkceSuperRes.email, superEmail);
    assert.equal(pkceSuperRes.requiresMfaStepUp, true);

    // 2. Single-use token_hash + expired 12h localStorage marker: verify -> update password -> MFA challenge -> AAL2 Dashboard
    await signOutAdmin();
    localStorage.setItem(
      'finvoyage_admin_session',
      JSON.stringify({
        email: superEmail,
        id: verifiedSuperId,
        expiresAt: Date.now() - 60_000, // expired 12h marker from an older login
        adminContext: { email: superEmail, aal: 'aal2' },
      })
    );
    (globalThis as any).window = {
      location: {
        origin: 'https://finvoyage.xyz',
        pathname: '/',
        search: '?admin_recovery=1&token_hash=single-use-hash-99&type=recovery',
        hash: '',
      },
    };
    const otpVerify = await verifyRecoverySessionAdminAccess();
    assert.equal(otpVerify.valid, true);
    assert.equal(verifyOtpCalls, 1);

    // Calling completeAdminPasswordRecovery re-verifies without re-consuming single-use token_hash and survives stale localStorage expiry
    const pwUpdateRes = await completeAdminPasswordRecovery('NewSuper#Pass2026');
    assert.equal(verifyOtpCalls, 1, 'Single-use token_hash must not be re-submitted');
    assert.equal(passwordUpdatedTo, 'NewSuper#Pass2026');
    assert.equal(pwUpdateRes.success, true);
    assert.equal(pwUpdateRes.authenticated, false);
    assert.equal(pwUpdateRes.requiresMfaStepUp, true);
    assert.equal(pwUpdateRes.mfaMode, 'challenge');

    const mfaChallengeDone = await verifyTotpAndCompleteAdminLogin('totp-super-1', '123456');
    assert.equal(mfaChallengeDone.success, true);
    assert.equal(mfaChallengeDone.adminContext?.aal, 'aal2');
    assert.equal(mfaChallengeDone.adminContext?.userId, verifiedSuperId);
    assert.equal(mfaChallengeDone.adminContext?.role, 'super_admin');

    // 3. First-time Super Admin without TOTP enrolled: password update -> MFA enroll -> AAL2 Dashboard
    await signOutAdmin();
    mode = 'super_first_time_enroll';
    isAal2Promoted = false;
    (globalThis as any).window = undefined;
    await sb.auth.setSession({ access_token: superRecoveryJwt, refresh_token: 'super-enroll-refresh' });
    const firstEnrollUpdate = await completeAdminPasswordRecovery('FirstEnroll#2026');
    assert.equal(firstEnrollUpdate.success, true);
    assert.equal(firstEnrollUpdate.requiresMfaStepUp, true);
    assert.equal(firstEnrollUpdate.mfaMode, 'enroll');

    const enrollStart = await startTotpMfaEnrollment('FINVOYAGE Authenticator');
    assert.equal(enrollStart.success, true);
    assert.equal(enrollStart.factorId, 'totp-enroll-1');
    const enrollComplete = await verifyTotpAndCompleteAdminLogin(enrollStart.factorId!, '654321');
    assert.equal(enrollComplete.success, true);
    assert.equal(enrollComplete.adminContext?.aal, 'aal2');

    // 4. Wrong UUID (email matches skimraiali786@gmail.com, Auth UUID does NOT match admin_users.id) -> denied
    await signOutAdmin();
    mode = 'wrong_uuid';
    signOutCalls = 0;
    await sb.auth.setSession({ access_token: wrongUuidJwt, refresh_token: 'wrong-uuid-refresh' });
    const wrongUuidRes = await verifyRecoverySessionAdminAccess();
    assert.equal(wrongUuidRes.valid, false);
    assert.equal(wrongUuidRes.deniedCode, 'not_authorized');
    assert.match(wrongUuidRes.error || '', /UUID does not match/i);
    assert.equal(signOutCalls, 1);

    // 5. Regular user recovery session -> denied
    mode = 'regular';
    signOutCalls = 0;
    await sb.auth.setSession({ access_token: regularRecoveryJwt, refresh_token: 'reg-refresh' });
    const regularDenied = await verifyRecoverySessionAdminAccess();
    assert.equal(regularDenied.valid, false);
    assert.equal(regularDenied.deniedCode, 'not_authorized');
    assert.match(regularDenied.error || '', /Regular FINVOYAGE user/i);
    assert.equal(signOutCalls, 1);

    // 6. Expired recovery session -> denied cleanly without mislabeling as regular user
    mode = 'expired_jwt';
    await sb.auth.setSession({ access_token: superRecoveryJwt, refresh_token: 'expired-refresh' });
    const expiredRes = await verifyRecoverySessionAdminAccess();
    assert.equal(expiredRes.valid, false);
    assert.match(expiredRes.error || '', /expired|invalid/i);
    assert.doesNotMatch(expiredRes.error || '', /Regular FINVOYAGE user/i);

    // 7. RLS permission denied, missing table (42P01), incomplete column grants, and network failure:
    //    must NEVER say "Regular FINVOYAGE user" and must NOT destroy the recovery session
    for (const errMode of [
      'rls_permission_denied',
      'missing_table_42p01',
      'incomplete_col_grants',
      'getuser_network_throw',
    ] as const) {
      mode = errMode;
      signOutCalls = 0;
      await sb.auth.setSession({ access_token: superRecoveryJwt, refresh_token: 'super-refresh' });
      const errRes = await verifyRecoverySessionAdminAccess();
      assert.equal(errRes.valid, false, `${errMode} must fail closed`);
      assert.equal(errRes.deniedCode, 'network_or_config', `${errMode} must report network_or_config`);
      assert.doesNotMatch(errRes.error || '', /Regular FINVOYAGE user/i, `${errMode} must never blame regular user`);
      assert.equal(signOutCalls, 0, `${errMode} must preserve recovery session for retry`);
    }
  } finally {
    (globalThis as any).window = originalWindow;
    await cleanup();
  }
});

test('Scenario 24: Auth session lifecycle hardening (valid session, missing session, refresh mid-recovery, old session override, concurrent callbacks, expired/session_not_found, and Bearer token on updateUser)', async () => {
  const verifiedSuperId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const superEmail = 'skimraiali786@gmail.com';
  const regularId = 'cccccccc-3333-4333-8333-333333333333';

  const superRecoveryJwt = createFakeJwt({
    sub: verifiedSuperId,
    email: superEmail,
    aal: 'aal1',
    amr: [{ method: 'recovery', timestamp: Math.floor(Date.now() / 1000) }],
  });
  const superAal2Jwt = createFakeJwt({
    sub: verifiedSuperId,
    email: superEmail,
    aal: 'aal2',
    amr: [
      { method: 'recovery', timestamp: Math.floor(Date.now() / 1000) },
      { method: 'totp', timestamp: Math.floor(Date.now() / 1000) },
    ],
  });
  const staleRegularJwt = createFakeJwt({
    sub: regularId,
    email: 'player@finvoyage.xyz',
    aal: 'aal1',
  });

  let verifyOtpCount = 0;
  let pkceCount = 0;
  let updateUserCount = 0;
  let updateUserAuthHeader = '';
  let lastUpdatedPassword = '';
  let serverErrorMode: 'none' | 'session_not_found_getuser' | 'session_not_found_update' | 'verify_missing_session' = 'none';

  const cleanup = await setupMockSupabase(async (url, init) => {
    const method = (init?.method || 'GET').toUpperCase();
    const headers = new Headers(init?.headers || {});
    const authHeader = headers.get('authorization') || headers.get('Authorization') || '';

    if (url.includes('/auth/v1/verify')) {
      verifyOtpCount += 1;
      if (verifyOtpCount > 1) {
        return {
          status: 403,
          body: { error: 'otp_expired', error_description: 'Token already consumed' },
        };
      }
      if (serverErrorMode === 'verify_missing_session') {
        return {
          status: 200,
          body: {
            user: {
              id: verifiedSuperId,
              email: superEmail,
              email_confirmed_at: '2026-01-01T00:00:00Z',
            },
          },
        };
      }
      return {
        status: 200,
        body: {
          access_token: superRecoveryJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'rec-refresh-1',
          user: {
            id: verifiedSuperId,
            email: superEmail,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: {},
            user_metadata: { full_name: 'Verified Super Admin' },
            factors: [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified' }],
          },
        },
      };
    }

    if (url.includes('/auth/v1/token') && url.includes('grant_type=pkce')) {
      pkceCount += 1;
      if (pkceCount > 1) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Code already exchanged' } };
      }
      return {
        status: 200,
        body: {
          access_token: superRecoveryJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'pkce-rec-refresh-1',
          user: {
            id: verifiedSuperId,
            email: superEmail,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: {},
            user_metadata: { full_name: 'Verified Super Admin' },
            factors: [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified' }],
          },
        },
      };
    }

    if (url.includes('/auth/v1/user')) {
      if (serverErrorMode === 'session_not_found_getuser' && method === 'GET') {
        return { status: 403, body: { code: 'session_not_found', msg: 'Session from session_id claim in JWT does not exist' } };
      }
      if (method === 'PUT') {
        if (serverErrorMode === 'session_not_found_update') {
          return { status: 403, body: { code: 'session_not_found', msg: 'Session from session_id claim in JWT does not exist' } };
        }
        updateUserCount += 1;
        updateUserAuthHeader = authHeader;
        const body = JSON.parse(String(init?.body || '{}'));
        lastUpdatedPassword = body.password || '';
      }
      return {
        status: 200,
        body: {
          id: verifiedSuperId,
          email: superEmail,
          email_confirmed_at: '2026-01-01T00:00:00Z',
          app_metadata: {},
          user_metadata: { full_name: 'Verified Super Admin' },
          factors: [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified' }],
        },
      };
    }

    if (url.includes('/auth/v1/factors/totp-super-1/challenge')) {
      return { status: 200, body: { id: 'chal-24', type: 'totp', expires_at: 9999999999 } };
    }
    if (url.includes('/auth/v1/factors/totp-super-1/verify')) {
      return {
        status: 200,
        body: {
          access_token: superAal2Jwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'aal2-rec-refresh',
          user: {
            id: verifiedSuperId,
            email: superEmail,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: {},
            user_metadata: { full_name: 'Verified Super Admin' },
          },
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return {
        status: 200,
        body: [{ id: 'totp-super-1', factor_type: 'totp', status: 'verified', friendly_name: 'Primary Authenticator' }],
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
        body: [
          {
            id: verifiedSuperId,
            identifier: superEmail,
            full_name: 'Verified Super Admin',
            role: 'super_admin',
            is_active: true,
            permissions: { dashboard: true },
          },
        ],
      };
    }
    return { status: 200, body: {} };
  });

  const originalWindow = (globalThis as any).window;
  try {
    const {
      verifyRecoverySessionAdminAccess,
      completeAdminPasswordRecovery,
      signOutAdmin,
    } = await import('../src/lib/authService');
    const { getSupabase, wasPasswordRecoveryEventObserved } = await import('../src/lib/supabase');
    const sb = getSupabase()!;

    // 1. Missing session: explicit clear error, zero fabricated session, updateUser never called
    await signOutAdmin();
    (globalThis as any).window = {
      location: { origin: 'https://finvoyage.xyz', pathname: '/', search: '?admin_recovery=1', hash: '' },
    };
    const missingRes = await verifyRecoverySessionAdminAccess();
    assert.equal(missingRes.valid, false);
    assert.match(missingRes.error || '', /Auth session missing/i);
    const missingUpdate = await completeAdminPasswordRecovery('StrongPass#2026');
    assert.equal(missingUpdate.success, false);
    assert.match(missingUpdate.error || '', /Auth session missing/i);
    assert.equal(updateUserCount, 0);

    // 2. Old localStorage session (stale regular user JWT + expired 12h admin marker) + concurrent repeated callbacks
    await sb.auth.setSession({ access_token: staleRegularJwt, refresh_token: 'stale-reg-refresh' });
    localStorage.setItem(
      'finvoyage_admin_session',
      JSON.stringify({ email: superEmail, id: verifiedSuperId, expiresAt: Date.now() - 10_000 })
    );
    let replacedUrlTo = '';
    const windowLocation = {
      origin: 'https://finvoyage.xyz',
      pathname: '/',
      search: '?admin_recovery=1&token_hash=one-time-otp-24&type=recovery',
      hash: '',
    };
    (globalThis as any).window = {
      location: windowLocation,
      history: {
        replaceState(_s: unknown, _t: string, nextUrl: string) {
          replacedUrlTo = nextUrl;
          const parsed = new URL(nextUrl, 'https://finvoyage.xyz');
          windowLocation.pathname = parsed.pathname;
          windowLocation.search = parsed.search;
          windowLocation.hash = parsed.hash;
        },
      },
    };

    const [concurrent1, concurrent2] = await Promise.all([
      verifyRecoverySessionAdminAccess(),
      verifyRecoverySessionAdminAccess(),
    ]);
    assert.equal(verifyOtpCount, 1, 'Concurrent callback calls must only consume single-use token_hash once');
    assert.equal(concurrent1.valid, true);
    assert.equal(concurrent2.valid, true);
    assert.equal(concurrent1.userId, verifiedSuperId);
    assert.equal(replacedUrlTo, '/?admin_recovery=1#admin', 'Sensitive token_hash stripped while preserving ?admin_recovery=1 until password update');
    assert.equal(wasPasswordRecoveryEventObserved(), true);

    // 3. Simulated browser refresh mid-recovery (URL is now /?admin_recovery=1#admin; session persists across refresh)
    const refreshCheck = await verifyRecoverySessionAdminAccess();
    assert.equal(refreshCheck.valid, true);
    assert.equal(verifyOtpCount, 1, 'Browser refresh must reuse active recovery session without re-verifying token_hash');

    // 4. Repeated callback even if URL still had token_hash (e.g., if user reloaded history entry before replaceState)
    windowLocation.search = '?admin_recovery=1&token_hash=one-time-otp-24&type=recovery';
    const repeatedSameHash = await verifyRecoverySessionAdminAccess();
    assert.equal(repeatedSameHash.valid, true);
    assert.equal(verifyOtpCount, 1, 'Handled exchange key in sessionStorage must prevent double-consumption');

    // 5. Password update via supabase.auth.updateUser({ password }) uses the established recovery Bearer JWT
    const updatedRes = await completeAdminPasswordRecovery('Verified#Super2026');
    assert.equal(updatedRes.success, true);
    assert.equal(updateUserCount, 1);
    assert.equal(lastUpdatedPassword, 'Verified#Super2026');
    assert.equal(updateUserAuthHeader, `Bearer ${superRecoveryJwt}`);
    assert.equal(updatedRes.requiresMfaStepUp, true);
    assert.equal(updatedRes.mfaMode, 'challenge');
    assert.equal(wasPasswordRecoveryEventObserved(), false, 'Recovery flow marker cleared after password update');

    // 6. Verify PKCE code callback replaces an old session and never double-exchanges
    await signOutAdmin();
    await sb.auth.setSession({ access_token: staleRegularJwt, refresh_token: 'stale-reg-refresh-2' });
    (globalThis as any).window = {
      location: {
        origin: 'https://finvoyage.xyz',
        pathname: '/',
        search: '?admin_recovery=1&code=pkce-once-24',
        hash: '',
      },
    };
    const pkceFirst = await verifyRecoverySessionAdminAccess();
    const pkceSecond = await verifyRecoverySessionAdminAccess();
    assert.equal(pkceCount, 1);
    assert.equal(pkceFirst.valid, true);
    assert.equal(pkceSecond.valid, true);

    // 7. Server returns user without session or session_not_found -> fail explicitly with Auth session missing message
    await signOutAdmin();
    verifyOtpCount = 0;
    serverErrorMode = 'verify_missing_session';
    (globalThis as any).window = {
      location: {
        origin: 'https://finvoyage.xyz',
        pathname: '/',
        search: '?admin_recovery=1&token_hash=missing-sess-hash&type=recovery',
        hash: '',
      },
    };
    const missingSessVerify = await verifyRecoverySessionAdminAccess();
    assert.equal(missingSessVerify.valid, false);
    assert.match(missingSessVerify.error || '', /Auth session missing/i);

    serverErrorMode = 'session_not_found_getuser';
    await sb.auth.setSession({ access_token: superRecoveryJwt, refresh_token: 'rec-refresh-1' });
    (globalThis as any).window = {
      location: { origin: 'https://finvoyage.xyz', pathname: '/', search: '?admin_recovery=1', hash: '' },
    };
    const revokedGetUser = await verifyRecoverySessionAdminAccess();
    assert.equal(revokedGetUser.valid, false);
    assert.match(revokedGetUser.error || '', /Auth session missing/i);

    serverErrorMode = 'session_not_found_update';
    await sb.auth.setSession({ access_token: superRecoveryJwt, refresh_token: 'rec-refresh-1' });
    const revokedUpdate = await completeAdminPasswordRecovery('AnotherStrong#2026');
    assert.equal(revokedUpdate.success, false);
    assert.match(revokedUpdate.error || '', /Auth session missing/i);

    // 8. Verify App.tsx and AdminAuthView.tsx stay wired cleanly for recovery & refresh persistence
    const appSrc = readProjectFile('src/App.tsx');
    assert.match(appSrc, /INITIAL_HAS_ADMIN_RECOVERY_QUERY/);
    assert.match(appSrc, /markPasswordRecoveryObserved/);
    const authViewSrc = readProjectFile('src/components/admin/AdminAuthView.tsx');
    assert.doesNotMatch(authViewSrc, /verifyRecoverySessionAdminAccess\(\)\.then[\s\S]{0,160}replaceState/);
  } finally {
    (globalThis as any).window = originalWindow;
    await cleanup();
  }
});

test('Scenario 25: Single Super Admin, max 10 Sub Admins cap, concurrent creation rollback, privilege escalation blocks, UI/Service guards, and password_hash isolation', async () => {
  const superAdminId = 'a2163b72-9f0a-4352-9472-b574858e500e';
  const superAdminEmail = 'skimraiali786@gmail.com';
  const subAdminId = '55555555-5555-4555-8555-555555555555';

  // 1. Structural guards across Edge Functions, services, types, and UI
  const createFnSrc = readProjectFile('supabase/functions/create-admin-user/index.ts');
  assert.match(createFnSrc, /const MAX_SUB_ADMINS = 10;/);
  assert.match(createFnSrc, /rawRequestedRole !== 'sub_admin' && rawRequestedRole !== 'admin'/);
  assert.match(createFnSrc, /403/);
  assert.match(createFnSrc, /409/);
  assert.match(createFnSrc, /SUB_ADMIN_LIMIT_EXCEEDED/);
  assert.match(createFnSrc, /SUPER_ADMIN_SINGLETON/);
  assert.match(createFnSrc, /rollbackAuthIfCreated/);

  const mfaFnSrc = readProjectFile('supabase/functions/manage-admin-mfa/index.ts');
  assert.match(mfaFnSrc, /a2163b72-9f0a-4352-9472-b574858e500e/);

  const uiSrc = readProjectFile('src/components/admin/sections/AdminManagementSection.tsx');
  assert.match(uiSrc, /Super Admin:\s*\{superAdminCount\}\/1/);
  assert.match(uiSrc, /Sub Admins:\s*\{subAdminCount\}\/\{MAX_SUB_ADMINS\}/);
  assert.match(uiSrc, /disabled=\{subAdminLimitReached\}/);
  assert.match(uiSrc, /Protected Single Super Admin/);
  assert.doesNotMatch(uiSrc, /<option value="super_admin">/);

  // 2. Service-layer enforcement: 1 Super Admin only, max 10 Sub Admins, Super Admin immutable, Sub Admin cannot promote or modify Super Admin
  const subAdminsState = Array.from({ length: 10 }, (_, idx) => ({
    id: `66666666-6666-4666-8666-0000000000${String(idx + 1).padStart(2, '0')}`,
    identifier: `sub${idx + 1}@finvoyage.xyz`,
    full_name: `Sub Admin ${idx + 1}`,
    role: 'sub_admin',
    permissions: { dashboard: true, bookings: true, apk_management: false },
    is_active: true,
    created_by: superAdminEmail,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }));

  const superJwt = createFakeJwt({ sub: superAdminId, email: superAdminEmail, aal: 'aal2' });
  let patchAttempted = false;
  let deleteAttempted = false;
  let edgeCreateCalled = false;

  const cleanup = await setupMockSupabase(async (url, init) => {
    if (url.includes('/auth/v1/token?grant_type=password')) {
      return {
        status: 200,
        body: {
          access_token: superJwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'super-ref-25',
          user: {
            id: superAdminId,
            email: superAdminEmail,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            app_metadata: {},
            user_metadata: { full_name: 'Verified Super Admin' },
            factors: [{ id: 'f1', factor_type: 'totp', status: 'verified' }],
          },
        },
      };
    }
    if (url.includes('/auth/v1/user')) {
      return {
        status: 200,
        body: {
          id: superAdminId,
          email: superAdminEmail,
          email_confirmed_at: '2026-01-01T00:00:00Z',
          app_metadata: {},
          user_metadata: { full_name: 'Verified Super Admin' },
          factors: [{ id: 'f1', factor_type: 'totp', status: 'verified' }],
        },
      };
    }
    if (url.includes('/auth/v1/factors')) {
      return { status: 200, body: [{ id: 'f1', factor_type: 'totp', status: 'verified' }] };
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
          },
        },
      };
    }
    if (url.includes('/functions/v1/create-admin-user')) {
      edgeCreateCalled = true;
      return { status: 409, body: { error: 'Maximum 10 Sub Admin accounts are allowed.', code: 'SUB_ADMIN_LIMIT_EXCEEDED' } };
    }
    if (url.includes('/rest/v1/admin_users')) {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PATCH') {
        patchAttempted = true;
        return { status: 200, body: {} };
      }
      if (method === 'DELETE') {
        deleteAttempted = true;
        return { status: 204, body: {} };
      }
      if (url.includes(`id=eq.${subAdminId}`)) {
        return {
          status: 200,
          body: {
            id: subAdminId,
            identifier: 'sub1@finvoyage.xyz',
            full_name: 'Sub Admin 1',
            role: 'sub_admin',
            permissions: { dashboard: true, apk_management: false },
            is_active: true,
          },
        };
      }
      return {
        status: 200,
        body: [
          {
            id: superAdminId,
            identifier: superAdminEmail,
            full_name: 'Verified Super Admin',
            role: 'super_admin',
            permissions: { dashboard: true, apk_management: true },
            is_active: true,
            created_by: null,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
          ...subAdminsState,
        ],
      };
    }
    return { status: 200, body: {} };
  });

  try {
    const { signInAdmin, hasAdminPermission } = await import('../src/lib/authService');
    const {
      createAdminAccount,
      updateAdminAccountPermissions,
      resetSubAdminAccess,
      deleteAdminAccount,
      resetSubAdminMfa,
    } = await import('../src/lib/finvoyageService');

    // A. Super Admin login & full permission check remain intact
    const loginRes = await signInAdmin(superAdminEmail, 'SuperPass#2026');
    assert.equal(loginRes.success, true);
    assert.equal(hasAdminPermission(loginRes.adminContext, 'apk_management'), true);

    // B. Creating a 2nd Super Admin is blocked before any Edge Function call
    await assert.rejects(
      () =>
        createAdminAccount({
          email: 'secondsuper@finvoyage.xyz',
          initialPassword: 'StrongPassword#2026',
          full_name: 'Second Super',
          role: 'super_admin',
          permissions: { dashboard: true } as any,
        }),
      /Exactly one Super Admin/i
    );
    assert.equal(edgeCreateCalled, false);

    // C. Creating an 11th Sub Admin is rejected by server-side Edge Function (409 SUB_ADMIN_LIMIT_EXCEEDED)
    await assert.rejects(
      () =>
        createAdminAccount({
          email: 'sub11@finvoyage.xyz',
          initialPassword: 'StrongPassword#2026',
          full_name: 'Sub Admin 11',
          role: 'sub_admin',
          permissions: { dashboard: true } as any,
        }),
      /Maximum 10 Sub Admin accounts/i
    );
    assert.equal(edgeCreateCalled, true);

    // D. Existing Super Admin row cannot be edited, promoted/demoted, reset, or deleted via service helpers
    await assert.rejects(
      () =>
        updateAdminAccountPermissions(superAdminId, {
          role: 'sub_admin',
          is_active: false,
        }),
      /protected and cannot be modified/i
    );
    await assert.rejects(() => resetSubAdminAccess(superAdminId, { sendPasswordResetEmail: false }), /cannot be reset/i);
    await assert.rejects(() => deleteAdminAccount(superAdminId, superAdminEmail), /cannot be deleted/i);
    await assert.rejects(() => resetSubAdminMfa(superAdminId, superAdminEmail), /Super Admin MFA cannot be reset/i);
    assert.equal(patchAttempted, false);
    assert.equal(deleteAttempted, false);

    // E. Promoting any Sub Admin to super_admin is rejected at service layer
    await assert.rejects(
      () =>
        updateAdminAccountPermissions(subAdminId, {
          role: 'super_admin',
        }),
      /Promoting any Sub Admin to Super Admin is prohibited/i
    );
    assert.equal(patchAttempted, false);

    // F. Sub Admin cannot access apk_management even if DB jsonb flag is tampered true
    assert.equal(
      hasAdminPermission(
        {
          userId: subAdminId,
          email: 'sub1@finvoyage.xyz',
          fullName: 'Sub Admin 1',
          role: 'sub_admin',
          roleSource: 'admin_users',
          permissions: { dashboard: true, apk_management: true } as any,
          isActive: true,
          aal: 'aal2',
          sessionExpiresAt: Date.now() + 3600_000,
        },
        'apk_management'
      ),
      false
    );
  } finally {
    await cleanup();
  }

  // 3. Concurrency race simulation for DB trigger + Edge Function rollback at 9 Sub Admins
  const dbRows: Array<{ id: string; identifier: string; role: string; password_hash: string; permissions: Record<string, boolean> }> = [
    { id: superAdminId, identifier: superAdminEmail, role: 'super_admin', password_hash: 'bcrypt$locked', permissions: { dashboard: true } },
    ...Array.from({ length: 9 }, (_, i) => ({
      id: `sub-${i + 1}`,
      identifier: `sub${i + 1}@finvoyage.xyz`,
      role: 'sub_admin',
      password_hash: 'supabase_auth_managed',
      permissions: { dashboard: true, apk_management: false },
    })),
  ];
  const authUsers = new Set<string>(dbRows.map(r => r.id));

  let lockChain: Promise<void> = Promise.resolve();
  const withAdvisoryLock = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = lockChain;
    let release!: () => void;
    lockChain = new Promise<void>(res => {
      release = res;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };

  const simulateEdgeCreateSubAdmin = async (email: string, authId: string, requestedRole: 'super_admin' | 'sub_admin') => {
    if (requestedRole === 'super_admin') {
      return { status: 403, rolledBackAuth: false, code: 'SUPER_ADMIN_FORBIDDEN' };
    }
    const preCheckCount = dbRows.filter(r => r.role === 'sub_admin' || r.role === 'admin').length;
    if (preCheckCount >= 10) {
      return { status: 409, rolledBackAuth: false, code: 'SUB_ADMIN_LIMIT_EXCEEDED' };
    }

    // Create Auth user before DB insert (two concurrent calls can both pass preCheckCount === 9)
    authUsers.add(authId);

    try {
      const inserted = await withAdvisoryLock(async () => {
        const lockedCount = dbRows.filter(r => r.role === 'sub_admin' || r.role === 'admin').length;
        if (lockedCount >= 10) {
          throw new Error('SUB_ADMIN_LIMIT_EXCEEDED: Maximum 10 Sub Admin accounts are allowed.');
        }
        const newRow = {
          id: authId,
          identifier: email,
          role: 'sub_admin',
          password_hash: 'supabase_auth_managed',
          permissions: { dashboard: true, apk_management: false },
        };
        dbRows.push(newRow);
        const { password_hash: _ph, ...safe } = newRow;
        return safe;
      });
      return { status: 201, rolledBackAuth: false, admin: inserted };
    } catch (err: any) {
      if (String(err?.message || '').includes('SUB_ADMIN_LIMIT_EXCEEDED')) {
        authUsers.delete(authId); // rollback orphaned Auth user
        return { status: 409, rolledBackAuth: true, code: 'SUB_ADMIN_LIMIT_EXCEEDED' };
      }
      throw err;
    }
  };

  // Race two concurrent creates at 9 Sub Admins -> 10th succeeds, 11th fails + rolls back Auth user
  const [raceA, raceB, superAttempt] = await Promise.all([
    simulateEdgeCreateSubAdmin('sub10@finvoyage.xyz', 'sub-10', 'sub_admin'),
    simulateEdgeCreateSubAdmin('sub11@finvoyage.xyz', 'sub-11', 'sub_admin'),
    simulateEdgeCreateSubAdmin('second-super@finvoyage.xyz', 'super-2', 'super_admin'),
  ]);

  assert.equal(superAttempt.status, 403);
  assert.deepEqual([raceA.status, raceB.status].sort(), [201, 409]);
  const failedRace = raceA.status === 409 ? raceA : raceB;
  const succeededRace = raceA.status === 201 ? raceA : raceB;
  assert.equal(failedRace.rolledBackAuth, true, '11th concurrent request must delete its newly created Auth user');
  assert.equal((succeededRace.admin as any).password_hash, undefined, 'Edge response must never expose password_hash');
  assert.equal(dbRows.filter(r => r.role === 'super_admin').length, 1);
  assert.equal(dbRows.filter(r => r.role === 'sub_admin').length, 10);
  assert.equal(authUsers.size, 11, 'Total auth users must stay 1 Super Admin + 10 Sub Admins with zero orphans');
});






