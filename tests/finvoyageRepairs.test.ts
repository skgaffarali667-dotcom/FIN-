import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_PERMISSION_META,
  AuthenticatedAdminContext,
  DEFAULT_SUBADMIN_PERMISSIONS,
  FULL_ADMIN_PERMISSIONS,
} from '../src/types/finvoyage';
import {
  hasAdminPermission,
  normalizePermissions,
} from '../src/lib/authService';
import {
  DEFAULT_CLEAN_APP_SETTINGS,
  OFFICIAL_WEBSITE_HOST,
  OFFICIAL_WEBSITE_URL,
  WHATSAPP_SUPPORT_MESSAGE,
  WHATSAPP_SUPPORT_NUMBER,
  WHATSAPP_SUPPORT_URL,
  appendSupportTicketReply,
  buildNotificationInsertPayload,
  countUserReferralsFromRecords,
  normalizeCampaignDate,
  normalizeSupportTicketReplyHistory,
  resolveTargetUserIdsForBroadcast,
  validateAppSettingsInput,
} from '../src/lib/finvoyageDomainHelpers';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

test('RBAC: all sub-admin permissions default strictly to false including dashboard and apk_management', () => {
  assert.equal(DEFAULT_SUBADMIN_PERMISSIONS.dashboard, false);
  assert.equal(DEFAULT_SUBADMIN_PERMISSIONS.apk_management, false);
  for (const meta of ADMIN_PERMISSION_META) {
    assert.equal(
      DEFAULT_SUBADMIN_PERMISSIONS[meta.key],
      false,
      `Expected DEFAULT_SUBADMIN_PERMISSIONS.${meta.key} to be false`
    );
    assert.equal(
      FULL_ADMIN_PERMISSIONS[meta.key],
      true,
      `Expected FULL_ADMIN_PERMISSIONS.${meta.key} to be true`
    );
  }
});

test('RBAC: normalizePermissions removes implicit inheritance for sub-admins and keeps full permissions for super_admin', () => {
  const normalizedEmpty = normalizePermissions({}, 'admin');
  assert.deepEqual(normalizedEmpty, DEFAULT_SUBADMIN_PERMISSIONS);

  const partial = normalizePermissions({ users: true, bookings: true }, 'admin');
  assert.equal(partial.users, true);
  assert.equal(partial.bookings, true);
  assert.equal(partial.dashboard, false);
  assert.equal(partial.apk_management, false);
  assert.equal(partial.wallets, false);

  const superAdminPerms = normalizePermissions({ users: false, dashboard: false }, 'super_admin');
  assert.deepEqual(superAdminPerms, FULL_ADMIN_PERMISSIONS);
});

test('RBAC: hasAdminPermission enforces AAL2 MFA, active state, expiry, and exact sub-admin flags', () => {
  const baseContext: AuthenticatedAdminContext = {
    email: 'subadmin@finvoyage.in',
    userId: '11111111-1111-4111-8111-111111111111',
    fullName: 'Sub Admin',
    role: 'admin',
    permissions: normalizePermissions({ payments: true }, 'admin'),
    isActive: true,
    roleSource: 'admin_users',
    sessionExpiresAt: Date.now() + 60_000,
    aal: 'aal2',
  };

  assert.equal(hasAdminPermission(baseContext, 'payments'), true);
  assert.equal(hasAdminPermission(baseContext, 'dashboard'), false);
  assert.equal(hasAdminPermission(baseContext, 'apk_management'), false);

  // Reject AAL1
  assert.equal(hasAdminPermission({ ...baseContext, aal: 'aal1' }, 'payments'), false);
  // Reject inactive
  assert.equal(hasAdminPermission({ ...baseContext, isActive: false }, 'payments'), false);
  // Reject expired
  assert.equal(
    hasAdminPermission({ ...baseContext, sessionExpiresAt: Date.now() - 1_000 }, 'payments'),
    false
  );

  // Super Admin at AAL2 retains full permissions
  const superCtx: AuthenticatedAdminContext = {
    ...baseContext,
    email: 'admin@finvoyage.in',
    role: 'super_admin',
    permissions: { ...FULL_ADMIN_PERMISSIONS },
  };
  assert.equal(hasAdminPermission(superCtx, 'apk_management'), true);
  assert.equal(hasAdminPermission({ ...superCtx, aal: 'aal1' }, 'apk_management'), false);
});

test('Support Ticket Reply History: preserves legacy admin_reply and appends chronological replies', () => {
  const fromLegacy = normalizeSupportTicketReplyHistory(null, {
    admin_reply: 'Initial admin response',
    assigned_admin: 'admin@finvoyage.in',
    status: 'in_progress',
    replied_at: '2026-11-20T10:00:00.000Z',
  });
  assert.equal(fromLegacy.length, 1);
  assert.equal(fromLegacy[0].message, 'Initial admin response');
  assert.equal(fromLegacy[0].sender_email, 'admin@finvoyage.in');

  const updated = appendSupportTicketReply(fromLegacy, {
    sender_role: 'admin',
    sender_email: 'sub@finvoyage.in',
    message: 'Resolved and closed.',
    status: 'resolved',
    created_at: '2026-11-21T12:00:00.000Z',
  });
  assert.equal(updated.length, 2);
  assert.equal(updated[0].message, 'Initial admin response');
  assert.equal(updated[1].message, 'Resolved and closed.');

  assert.throws(
    () =>
      appendSupportTicketReply(updated, {
        sender_role: 'admin',
        message: '   ',
        created_at: '2026-11-22T00:00:00.000Z',
      }),
    /cannot be empty/i
  );
});

test('Campaign Dates: validates strict YYYY-MM-DD calendar dates', () => {
  assert.equal(normalizeCampaignDate('2026-11-28T14:30:00Z', 'Start Date'), '2026-11-28');
  assert.equal(normalizeCampaignDate('2026-12-01', 'End Date'), '2026-12-01');
  assert.throws(() => normalizeCampaignDate('2026-02-30', 'End Date'), /Invalid calendar date/i);
  assert.throws(() => normalizeCampaignDate('', 'Start Date'), /required/i);
  assert.throws(() => normalizeCampaignDate('28-11-2026', 'Start Date'), /YYYY-MM-DD/i);
});

test('App Settings: removes placeholder phones and enforces positive price and 180-seat pool limits', () => {
  assert.equal(DEFAULT_CLEAN_APP_SETTINGS.support_whatsapp, '');
  assert.equal(DEFAULT_CLEAN_APP_SETTINGS.support_phone, '');
  assert.equal(DEFAULT_CLEAN_APP_SETTINGS.total_seats, 180);

  const valid = validateAppSettingsInput(
    DEFAULT_CLEAN_APP_SETTINGS,
    { seat_price: 750, min_deposit: 200, max_deposit: 25000 },
    1
  );
  assert.equal(valid.id, 1);
  assert.equal(valid.seat_price, 750);
  assert.equal(valid.total_seats, 180);

  assert.throws(
    () => validateAppSettingsInput(DEFAULT_CLEAN_APP_SETTINGS, { seat_price: 0 }, 1),
    /greater than/i
  );
  assert.throws(
    () => validateAppSettingsInput(DEFAULT_CLEAN_APP_SETTINGS, { total_seats: 200 }, 1),
    /180-seat/i
  );
  assert.throws(
    () =>
      validateAppSettingsInput(
        DEFAULT_CLEAN_APP_SETTINGS,
        { min_deposit: 1000, max_deposit: 500 },
        1
      ),
    /Maximum deposit cannot be less than minimum deposit/i
  );
});

test('Notifications & FCM Broadcast Targets: omits created_at and resolves numeric IDs vs UUIDs cleanly', () => {
  const payload = buildNotificationInsertPayload({
    title: 'Draw Update',
    message: 'Bookings open',
    target: 'selected',
    notificationType: 'promo',
    sentBy: 'admin@finvoyage.in',
    nowIso: '2026-11-27T05:00:00.000Z',
  });
  assert.equal('created_at' in payload, false);
  assert.equal(payload.sent_at, '2026-11-27T05:00:00.000Z');
  assert.equal(payload.delivery_status, 'queued');

  const resolved = resolveTargetUserIdsForBroadcast([
    '42',
    'FV-105',
    'fv-105',
    'A1B2C3D4-E5F6-4789-ABCD-0123456789EF',
    '',
  ]);
  assert.deepEqual(resolved.numericUserIds, [42, 105]);
  assert.deepEqual(resolved.authUserUuids, ['a1b2c3d4-e5f6-4789-abcd-0123456789ef']);
});

test('Referrals Count: matches referral_code, numeric/FV user IDs, and normalized 10-digit phones', () => {
  const count = countUserReferralsFromRecords(
    { id: 'FV-15', referral_code: 'FIN15', phone: '+91 98765 00015' },
    [
      { referrer_id: 'FIN15', referrer_phone: '' },
      { referrer_id: '15', referrer_phone: '' },
      { referrer_id: 'fv-15', referrer_phone: '' },
      { referrer_id: '9876500015', referrer_phone: '9876500015' },
      { referrer_id: 'OTHER', referrer_phone: '9123456789' },
    ]
  );
  assert.equal(count, 4);
});

test('Regression: Edge Functions enforce AAL2 MFA and block apk_management for sub-admins', () => {
  const createAdminSrc = readProjectFile('supabase/functions/create-admin-user/index.ts');
  assert.match(createAdminSrc, /decodeJwtPayload/);
  assert.match(createAdminSrc, /verifiedAal !== 'aal2'/);
  assert.match(createAdminSrc, /key === 'apk_management' \? false/);

  const sendFcmSrc = readProjectFile('supabase/functions/send-fcm-broadcast/index.ts');
  assert.match(sendFcmSrc, /decodeJwtPayload/);
  assert.match(sendFcmSrc, /verifiedAal !== 'aal2'/);
  assert.match(sendFcmSrc, /auth_user_id/);
});

test('Regression: SQL migrations & sqlScripts enforce AAL2, default dashboard=false, and RLS isolation', () => {
  const sqlFiles = [
    'supabase/migrations/20261124_01_rbac_booking_wallet_atomic_rpcs.sql',
    'supabase/migrations/20261124_finvoyage_booking_payment_repair.sql',
    'supabase/migrations/20261127_06_security_and_contract_repairs.sql',
    'src/lib/sqlScripts.ts',
  ];
  for (const file of sqlFiles) {
    const content = readProjectFile(file);
    assert.match(content, /"dashboard":\s*false/, `${file} must default dashboard permission to false`);
    assert.match(content, /'aal',\s*''\)\s*=\s*'aal2'|auth\.jwt\(\)\s*->>\s*'aal'.*'aal2'/s, `${file} must enforce AAL2 in RBAC`);
    assert.match(content, /is_super_admin\(\)/, `${file} must include is_super_admin()`);
  }

  const apkMigration = readProjectFile('supabase/migrations/20261124_03_notifications_support_app_config.sql');
  assert.match(apkMigration, /'id',\s*r\.id/);
  const rollupMigration = readProjectFile('supabase/migrations/20261127_06_security_and_contract_repairs.sql');
  assert.match(rollupMigration, /'id',\s*r\.id/);
  assert.match(rollupMigration, /\(v_new -> 'referred_by'\) IS DISTINCT FROM \(v_old -> 'referred_by'\)/);
});

test('Regression: UI components gate Super-Admin features and avoid misleading referral payout wording', () => {
  const adminDashboard = readProjectFile('src/components/admin/AdminDashboard.tsx');
  assert.match(adminDashboard, /apk_version_management[\s\S]*superAdminOnly:\s*true/);
  assert.match(adminDashboard, /activity_logs[\s\S]*superAdminOnly:\s*true/);

  const referralSection = readProjectFile('src/components/admin/sections/ReferralManagementSection.tsx');
  assert.doesNotMatch(referralSection, /Mark Paid/);
  assert.match(referralSection, /Mark Settled/);
});

test('Phase 2 APK Contract: canonical package ID is com.aistudio.finvoyage.bktix across runtime code and SQL', () => {
  const runtimeFiles = [
    'src/types/release.ts',
    'src/lib/releasesService.ts',
    'src/lib/apkUtils.ts',
    'src/components/Footer.tsx',
    'src/components/admin/UploadReleaseForm.tsx',
    'src/components/admin/sections/ApkVersionManagementSection.tsx',
    'src/components/admin/AndroidIntegrationModal.tsx',
    'src/components/admin/SupabaseSetupTab.tsx',
    'src/lib/sqlScripts.ts',
  ];

  for (const file of runtimeFiles) {
    const content = readProjectFile(file);
    assert.match(
      content,
      /com\.aistudio\.finvoyage\.bktix/,
      `${file} must reference canonical package com.aistudio.finvoyage.bktix`
    );
    if (file !== 'src/lib/sqlScripts.ts') {
      assert.doesNotMatch(
        content,
        /in\.finvoyage\.app/,
        `${file} must not retain stale package in.finvoyage.app`
      );
    }
  }

  const sqlScripts = readProjectFile('src/lib/sqlScripts.ts');
  assert.match(sqlScripts, /'min_android_version',\s*min_android_version/);
  assert.match(sqlScripts, /DEFAULT 'com\.aistudio\.finvoyage\.bktix'/);
  assert.match(sqlScripts, /CHECK \(package_name = 'com\.aistudio\.finvoyage\.bktix'\)/);

  const migration07 = readProjectFile(
    'supabase/migrations/20261204_07_canonical_contract_rls_and_apk_alignment.sql'
  );
  assert.match(migration07, /com\.aistudio\.finvoyage\.bktix/);
  assert.match(migration07, /'min_android_version',\s*r\.min_android_version/);
  assert.match(migration07, /REVOKE SELECT \(password_hash\) ON public\.fundora_users FROM anon, authenticated/);
  assert.match(migration07, /REVOKE SELECT \(password_hash\) ON public\.users FROM anon, authenticated/);
  assert.match(migration07, /DROP POLICY IF EXISTS "Allow anon all on users" ON public\.fundora_users/);
  assert.match(migration07, /status = 'pending'/);
  assert.match(migration07, /verified_by IS NULL/);
});

test('Phase 2 Booking & Realtime Contract: approved bookings normalize to confirmed and secondary tabs listen to finvoyage:realtime', () => {
  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  assert.match(
    serviceSrc,
    /if \(rawStatus === 'confirmed' \|\| rawStatus === 'approved'\) return 'confirmed';/
  );

  const realtimeAwareSections = [
    'src/components/admin/sections/NotificationsSection.tsx',
    'src/components/admin/sections/WalletManagementSection.tsx',
    'src/components/admin/sections/CampaignsSection.tsx',
    'src/components/admin/sections/ReferralManagementSection.tsx',
    'src/components/admin/sections/HelpDeskSection.tsx',
  ];
  for (const file of realtimeAwareSections) {
    assert.match(
      readProjectFile(file),
      /finvoyage:realtime/,
      `${file} must subscribe to finvoyage:realtime events`
    );
  }
});

test('Master Integration: withdrawal/booking RPCs, deposit-only payment_requests RLS, FCM target_screen, and APK signing check', () => {
  const migration07 = readProjectFile(
    'supabase/migrations/20261204_07_canonical_contract_rls_and_apk_alignment.sql'
  );
  const sqlScripts = readProjectFile('src/lib/sqlScripts.ts');

  for (const sqlDoc of [migration07, sqlScripts]) {
    assert.match(sqlDoc, /CREATE POLICY "Users create own payment requests"[\s\S]*?status = 'pending'[\s\S]*?AND type = 'deposit'/);
    assert.match(sqlDoc, /CREATE OR REPLACE FUNCTION public\.cancel_own_pending_booking_atomic\(/);
    assert.match(sqlDoc, /CREATE OR REPLACE FUNCTION public\.submit_withdrawal_request_atomic\(/);
    assert.match(sqlDoc, /GRANT EXECUTE ON FUNCTION public\.cancel_own_pending_booking_atomic\(text\) TO authenticated;/);
    assert.match(
      sqlDoc,
      /GRANT EXECUTE ON FUNCTION public\.submit_withdrawal_request_atomic\(numeric, text, text, text, text, text\) TO authenticated;/
    );
  }

  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  assert.match(serviceSrc, /'cancel_own_pending_booking_atomic'/);
  assert.match(serviceSrc, /'submit_withdrawal_request_atomic'/);

  const sendFcmSrc = readProjectFile('supabase/functions/send-fcm-broadcast/index.ts');
  assert.match(sendFcmSrc, /resolveTargetScreen/);
  assert.match(sendFcmSrc, /target_screen:\s*resolveTargetScreen\(notifType\)/);
  assert.match(sendFcmSrc, /'apk_update'/);
  assert.match(sendFcmSrc, /'winners'/);
  assert.match(sendFcmSrc, /'wallet'/);
  assert.match(sendFcmSrc, /'campaigns'/);

  const androidModal = readProjectFile('src/components/admin/AndroidIntegrationModal.tsx');
  assert.match(androidModal, /verifyApkSigningCertificate/);
  assert.match(androidModal, /increment_release_downloads/);
  assert.match(androidModal, /minAndroidVersion/);
});

test('Security Hardening: verifyUserAdminRole and Edge Functions remove hardcoded Super Admin email bypass and wildcard CORS', async () => {
  const authServiceSrc = readProjectFile('src/lib/authService.ts');
  const verifyStart = authServiceSrc.indexOf('export async function verifyUserAdminRole');
  const verifyEnd = authServiceSrc.indexOf('export function normalizeAdminIdentifier', verifyStart);
  assert.ok(verifyStart > -1 && verifyEnd > verifyStart);
  const verifyBody = authServiceSrc.slice(verifyStart, verifyEnd);

  assert.doesNotMatch(verifyBody, /isDesignatedSuperAdminEmail/);
  assert.match(verifyBody, /rowAny\.is_active === false/);
  assert.match(verifyBody, /from\('admin_users'\)/);
  assert.doesNotMatch(
    verifyBody,
    /roleSource:\s*'auth\.app_metadata/,
    'verifyUserAdminRole must not authorize solely via app_metadata fallback'
  );

  for (const fnFile of [
    'supabase/functions/create-admin-user/index.ts',
    'supabase/functions/manage-admin-mfa/index.ts',
    'supabase/functions/send-fcm-broadcast/index.ts',
  ]) {
    const fnSrc = readProjectFile(fnFile);
    assert.doesNotMatch(fnSrc, /Access-Control-Allow-Origin['":\s]+\*/);
    assert.doesNotMatch(fnSrc, /DESIGNATED_SUPER_ADMINS/);
    assert.match(fnSrc, /buildCorsHeaders/);
    assert.match(fnSrc, /explicitlyDisabled/);
  }
});

test('Security Hardening: SQL is_super_admin() rejects disabled admin_users rows without hardcoded email bypass', () => {
  const rbacSqlFiles = [
    'src/lib/sqlScripts.ts',
    'supabase/migrations/20261124_01_rbac_booking_wallet_atomic_rpcs.sql',
    'supabase/migrations/20261124_finvoyage_booking_payment_repair.sql',
    'supabase/migrations/20261127_06_security_and_contract_repairs.sql',
    'supabase/migrations/20261204_07_canonical_contract_rls_and_apk_alignment.sql',
  ];

  for (const file of rbacSqlFiles) {
    const content = readProjectFile(file);
    const fnMatch = content.match(/CREATE OR REPLACE FUNCTION public\.is_super_admin\(\)[\s\S]*?\$\$;/);
    assert.ok(fnMatch, `${file} must define public.is_super_admin()`);
    const fnBody = fnMatch[0];
    assert.doesNotMatch(fnBody, /skimraiali786@gmail\.com/i, `${file} must not hardcode email bypass in SQL`);
    assert.match(fnBody, /NOT EXISTS\s*\(/i, `${file} must explicitly block disabled admin_users rows`);
    assert.match(fnBody, /coalesce\(d\.is_active,\s*true\)\s*=\s*false/i);
  }
});

test('SQL Generator Integrity: buildMasterSystemMigrationSql emits uncorrupted \\D and \\s+ regexes and preserves admin block toggles', async () => {
  const { buildMasterSystemMigrationSql } = await import('../src/lib/sqlScripts');
  const generatedSql = buildMasterSystemMigrationSql(null);

  assert.equal(generatedSql.match(/,\s*'D',/g), null, 'Generated SQL must never drop backslash in \\D');
  assert.equal(generatedSql.match(/,\s*'s\+',/g), null, 'Generated SQL must never drop backslash in \\s+');
  assert.ok((generatedSql.match(/,\s*'\\D',/g) || []).length >= 20, 'Generated SQL must preserve \\D phone regexes');
  assert.ok((generatedSql.match(/,\s*'\\s\+',/g) || []).length >= 8, 'Generated SQL must preserve \\s+ UTR regexes');

  const migration03 = readProjectFile('supabase/migrations/20261124_03_notifications_support_app_config.sql');
  assert.doesNotMatch(migration03, /in\.finvoyage\.app/);
  assert.match(migration03, /CHECK \(package_name = 'com\.aistudio\.finvoyage\.bktix'\)/);

  const migration07 = readProjectFile(
    'supabase/migrations/20261204_07_canonical_contract_rls_and_apk_alignment.sql'
  );
  assert.doesNotMatch(migration07, /REVOKE UPDATE \(is_blocked\) ON public\.fundora_users FROM anon, authenticated/);
  assert.doesNotMatch(migration07, /REVOKE UPDATE \(is_deactivated\) ON public\.fundora_users FROM anon, authenticated/);
  assert.match(migration07, /REVOKE UPDATE \(is_blocked\) ON public\.fundora_users FROM anon;/);
  assert.match(migration07, /REVOKE UPDATE \(wallet_balance\) ON public\.fundora_users FROM anon, authenticated;/);
});

test('Security Hardening: getAndroidDownloadUrl blocks non-HTTP protocols such as javascript: and data:', async () => {
  const { getAndroidDownloadUrl } = await import('../src/lib/apkUtils');
  assert.equal(getAndroidDownloadUrl('javascript:alert(1)', 'app.apk'), '');
  assert.equal(getAndroidDownloadUrl('data:text/html,<script>alert(1)</script>', 'app.apk'), '');
  const safeUrl = getAndroidDownloadUrl(
    'https://qpotumngfypjpaazbdgz.supabase.co/storage/v1/object/public/apk-releases/finvoyage.apk',
    'finvoyage v1.0.apk'
  );
  assert.match(safeUrl, /^https:\/\/qpotumngfypjpaazbdgz\.supabase\.co\/storage\/v1\/object\/public\//);
  assert.match(safeUrl, /download=finvoyage_v1\.0\.apk/);
});

test('Security & Integrity: mobile-auth-bridge avoids rawMobile filter injection and notification delivery persists failure/partial state', () => {
  const bridgeSrc = readProjectFile('supabase/functions/mobile-auth-bridge/index.ts');
  assert.match(bridgeSrc, /\/\^\\d\{10\}\$\/\.test\(last10\)/);
  assert.doesNotMatch(bridgeSrc, /\.or\([^)]*rawMobile/);

  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  assert.match(serviceSrc, /persistNotificationDeliveryState/);
  assert.equal(
    (serviceSrc.match(/await persistNotificationDeliveryState\(/g) || []).length,
    4,
    'sendAppNotification must persist delivery_status/failed_reason across sent, partial, error, and catch paths'
  );

  const releasesSrc = readProjectFile('src/lib/releasesService.ts');
  assert.match(releasesSrc, /package_name=eq\.com\.aistudio\.finvoyage\.bktix/);
  assert.match(releasesSrc, /\.eq\('package_name',\s*'com\.aistudio\.finvoyage\.bktix'\)/);

  const integrationModal = readProjectFile('src/components/admin/AndroidIntegrationModal.tsx');
  assert.match(integrationModal, /package_name=eq\.com\.aistudio\.finvoyage\.bktix/);

  const helpDesk = readProjectFile('src/components/admin/sections/HelpDeskSection.tsx');
  assert.match(helpDesk, /setSelectedTicket\(null\)/);
});

test('Production Alignment: Dynamic Help & Support (no hardcoded numbers), finvoyage.xyz URLs, Edge CORS & payment-receipts storage', () => {
  assert.equal(OFFICIAL_WEBSITE_URL, 'https://finvoyage.xyz/');
  assert.equal(OFFICIAL_WEBSITE_HOST, 'finvoyage.xyz');
  assert.equal(WHATSAPP_SUPPORT_NUMBER, '');
  assert.equal(WHATSAPP_SUPPORT_MESSAGE, 'Hello FINVOYAGE Support, I need help with my account.');
  assert.equal(WHATSAPP_SUPPORT_URL, '');

  for (const uiFile of [
    'src/components/Navbar.tsx',
    'src/components/Footer.tsx',
    'src/components/AndroidInstallGuide.tsx',
    'src/components/admin/sections/HelpDeskSection.tsx',
    'src/components/admin/sections/AppSettingsSection.tsx',
  ]) {
    const content = readProjectFile(uiFile);
    assert.doesNotMatch(content, /7439784235/, `${uiFile} must never contain hardcoded support phone number`);
    assert.doesNotMatch(content, /WHATSAPP_SUPPORT_URL/, `${uiFile} must use dynamic supportContacts instead of hardcoded URL`);
  }

  const androidModal = readProjectFile('src/components/admin/AndroidIntegrationModal.tsx');
  assert.match(androidModal, /https:\/\/finvoyage\.xyz\//);
  assert.match(androidModal, /openOfficialUpdatePage/);

  for (const fnFile of [
    'supabase/functions/create-admin-user/index.ts',
    'supabase/functions/manage-admin-mfa/index.ts',
    'supabase/functions/send-fcm-broadcast/index.ts',
  ]) {
    const fnSrc = readProjectFile(fnFile);
    assert.match(fnSrc, /'https:\/\/fin-two-lac\.vercel\.app'/, `${fnFile} must allow https://fin-two-lac.vercel.app CORS origin`);
  }

  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  assert.match(serviceSrc, /'payment-receipts'/);
  const storageSql = readProjectFile('supabase/migrations/20261124_finvoyage_storage_policies_optional.sql');
  assert.match(storageSql, /'payment-receipts'/);
});
