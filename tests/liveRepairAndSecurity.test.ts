import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FULL_ADMIN_PERMISSIONS,
  VERIFIED_MERCHANT_UPI_ID,
} from '../src/types/finvoyage';
import {
  hasAdminPermission,
  normalizePermissions,
} from '../src/lib/authService';
import {
  DEFAULT_CLEAN_APP_SETTINGS,
  normalizeCampaignDate,
  validateAppSettingsInput,
} from '../src/lib/finvoyageDomainHelpers';
import { getAndroidDownloadUrl } from '../src/lib/apkUtils';
import { buildMasterSystemMigrationSql } from '../src/lib/sqlScripts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

test('Consolidated Migration 08: strictly non-destructive and preserves existing data & merchant UPI', () => {
  const migration08 = readProjectFile(
    'supabase/migrations/20261210_08_master_live_security_and_consistency_repair.sql'
  );
  const executableSql = migration08.replace(/--.*$/gm, '');

  // Must never drop or wipe production tables or delete rows
  assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(executableSql, /\bDROP\s+SCHEMA\b/i);
  assert.doesNotMatch(executableSql, /\bTRUNCATE\s+(?:TABLE\s+)?public\./i);
  assert.doesNotMatch(executableSql, /\bDELETE\s+FROM\s+public\.fundora_/i);
  assert.doesNotMatch(executableSql, /\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b/i);

  // Must preserve verified merchant UPI and canonical package
  assert.match(migration08, new RegExp(VERIFIED_MERCHANT_UPI_ID.replace('@', '\\@')));
  assert.match(migration08, /com\.aistudio\.finvoyage\.bktix/);
});

test('Consolidated Migration 08: repairs admin_users 0-policy lockout, hardens legacy functions & views', () => {
  const migration08 = readProjectFile(
    'supabase/migrations/20261210_08_master_live_security_and_consistency_repair.sql'
  );

  // admin_users explicit policies for AAL1 login check & AAL2 Super Admin write
  assert.match(migration08, /CREATE POLICY "Admins read own or all if super admin"\s+ON public\.admin_users/i);
  assert.match(migration08, /CREATE POLICY "Super admin manage all admins"\s+ON public\.admin_users/i);

  // Hardens is_super_admin(), is_admin(), has_admin_permission(), is_finvoyage_admin() without hardcoded emails
  assert.doesNotMatch(migration08, /WHERE\s+.*skimraiali786@gmail\.com/i);
  assert.match(migration08, /CREATE OR REPLACE FUNCTION public\.is_finvoyage_admin\(\)[\s\S]*SELECT public\.is_admin\(\);/);

  // Locks legacy SECURITY DEFINER entry points book_seat & verify_and_credit_deposit from PUBLIC/anon/authenticated
  assert.match(migration08, /p\.proname IN \('book_seat', 'verify_and_credit_deposit', 'is_finvoyage_admin', 'rls_auto_enable', 'publish_monthly_winner'\)/);
  assert.match(migration08, /ALTER FUNCTION %s SET search_path = public/);
  assert.match(migration08, /REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated/);

  // Hardens all 6 legacy views with security_invoker = true & revokes writes/anon PII access
  assert.match(migration08, /ARRAY\['users', 'bookings', 'winners', 'deposits', 'withdrawals', 'settings'\]/);
  assert.match(migration08, /ALTER VIEW public\.%I SET \(security_invoker = true\)/);
  assert.match(migration08, /REVOKE SELECT \(password_hash\) ON public\.users FROM PUBLIC, anon, authenticated/);
  assert.match(migration08, /CREATE OR REPLACE VIEW public\.latest_apk_release\s+WITH \(security_invoker = true\) AS/);
});

test('Consolidated Migration 08: enforces 180-seat limits, partial unique indexes, private storage & missing APK bucket', () => {
  const migration08 = readProjectFile(
    'supabase/migrations/20261210_08_master_live_security_and_consistency_repair.sql'
  );

  assert.match(migration08, /CHECK \(seat_number BETWEEN 1 AND 180\)/);
  assert.match(migration08, /uq_fundora_bookings_post_repair_confirmed_seat/);
  assert.match(migration08, /uq_fundora_bookings_post_repair_active_utr/);
  assert.match(migration08, /pg_advisory_xact_lock\(71001,/);
  assert.match(migration08, /pg_advisory_xact_lock\(71002,/);

  // Storage buckets & folder-owner RLS for private proofs/attachments
  assert.match(migration08, /VALUES \('finvoyage-apk-releases', 'finvoyage-apk-releases', true/);
  assert.match(migration08, /VALUES \('payment-proofs', 'payment-proofs', false/);
  assert.match(migration08, /VALUES \('support-attachments', 'support-attachments', false/);
  assert.match(migration08, /bucket_id = 'payment-proofs' AND auth\.uid\(\)::text = \(storage\.foldername\(name\)\)\[1\]/);
});

test('SQL Generator & Service Consistency: sqlScripts syncs duplicate-mobile handling & publishMonthlyWinner validates date', () => {
  const generatedSql = buildMasterSystemMigrationSql(null);
  assert.match(generatedSql, /WHEN NO_DATA_FOUND THEN[\s\S]*WHEN TOO_MANY_ROWS THEN/);
  assert.match(generatedSql, /CREATE OR REPLACE FUNCTION public\.is_finvoyage_admin\(\)/);
  assert.match(generatedSql, /ALTER VIEW public\.%I SET \(security_invoker = true\)/);
  assert.equal(generatedSql.match(/,\s*'D',/g), null);
  assert.equal(generatedSql.match(/,\s*'s\+',/g), null);

  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  const winnerFnIdx = serviceSrc.indexOf('export async function publishMonthlyWinner');
  const winnerEndIdx = serviceSrc.indexOf('export async function updateWinnerRecord', winnerFnIdx);
  assert.ok(winnerFnIdx > -1 && winnerEndIdx > winnerFnIdx);
  const winnerBody = serviceSrc.slice(winnerFnIdx, winnerEndIdx);
  assert.match(winnerBody, /normalizeCampaignDate\(params\.winner_date,\s*'Winner Date'\)/);
});

test('Edge Function Auth Bridge: supports mode=signup safely without trusting client wallet/role fields', () => {
  const bridgeSrc = readProjectFile('supabase/functions/mobile-auth-bridge/index.ts');
  assert.match(bridgeSrc, /mode === 'signup'/);
  assert.match(bridgeSrc, /bcrypt\.hash\(plainPassword\)/);
  assert.match(bridgeSrc, /wallet_balance:\s*0/);
  assert.match(bridgeSrc, /total_earning:\s*0/);
  assert.match(bridgeSrc, /role:\s*'user'/);
  assert.match(bridgeSrc, /409/);
  assert.doesNotMatch(bridgeSrc, /\.or\([^)]*rawMobile/);
});

test('Runtime Validation Coverage: 180-seat boundary, winner dates, RBAC isolation & APK download URL guard', () => {
  assert.throws(
    () => validateAppSettingsInput(DEFAULT_CLEAN_APP_SETTINGS, { total_seats: 181 }, 1),
    /180-seat/i
  );
  assert.throws(
    () => validateAppSettingsInput(DEFAULT_CLEAN_APP_SETTINGS, { total_seats: 0 }, 1),
    /180-seat/i
  );
  assert.throws(() => normalizeCampaignDate('2026-13-01', 'Winner Date'), /Invalid calendar date/i);
  assert.equal(normalizeCampaignDate('2026-12-10', 'Winner Date'), '2026-12-10');

  const disabledSubAdmin = {
    email: 'sub@finvoyage.in',
    userId: '22222222-2222-4222-8222-222222222222',
    fullName: 'Sub Admin',
    role: 'admin' as const,
    permissions: normalizePermissions({ bookings: true }, 'admin'),
    isActive: false,
    roleSource: 'admin_users' as const,
    sessionExpiresAt: Date.now() + 60_000,
    aal: 'aal2' as const,
  };
  assert.equal(hasAdminPermission(disabledSubAdmin, 'bookings'), false);
  assert.equal(hasAdminPermission({ ...disabledSubAdmin, isActive: true, aal: 'aal1' }, 'bookings'), false);
  assert.equal(
    hasAdminPermission(
      {
        ...disabledSubAdmin,
        role: 'super_admin',
        permissions: { ...FULL_ADMIN_PERMISSIONS },
        isActive: true,
        aal: 'aal2',
      },
      'apk_management'
    ),
    true
  );

  assert.equal(getAndroidDownloadUrl('javascript:alert(1)', 'finvoyage.apk'), '');
  assert.match(
    getAndroidDownloadUrl(
      'https://qpotumngfypjpaazbdgz.supabase.co/storage/v1/object/public/finvoyage-apk-releases/app.apk',
      'finvoyage.apk'
    ),
    /^https:\/\/qpotumngfypjpaazbdgz\.supabase\.co\//
  );
});
