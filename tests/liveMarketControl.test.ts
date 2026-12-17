import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SUBADMIN_PERMISSIONS,
  FULL_ADMIN_PERMISSIONS,
  type AuthenticatedAdminContext,
} from '../src/types/finvoyage';
import { hasAdminPermission, normalizePermissions } from '../src/lib/authService';
import {
  SIMULATED_MARKET_DISCLAIMER,
  formatIsoForDateTimeLocal,
  formatSafeClockTime,
  isLiveMarketMigrationMissingError,
  normalizeMarketState,
  parseDateTimeLocalToIso,
  shouldApplyMarketUpdate,
  validateMarketDraftConfig,
} from '../src/lib/marketService';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

test('Migration 16: enforces strictly additive tables, Super Admin preservation, immutability, and server-authoritative locks', () => {
  const sql = readProjectFile('supabase/migrations/20261214_16_live_market_control_system.sql');
  const executableSql = sql
    .split(/\r?\n/)
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');

  // Preserves existing data & Super Admin
  assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(executableSql, /\bTRUNCATE\b/i);
  assert.match(sql, /a2163b72-9f0a-4352-9472-b574858e500e/);
  assert.match(sql, /skimraiali786@gmail\.com/);

  // Creates required additive tables
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.market_settings/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.market_sessions/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.market_price_history/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.market_events/i);

  // Enforces atomic single live session, advisory locking, and monotonic sequence guard
  assert.match(sql, /uq_market_sessions_single_live/i);
  assert.match(sql, /pg_advisory_xact_lock/i);
  assert.match(sql, /STALE_SEQUENCE_REJECTED/);
  assert.match(sql, /IMMUTABLE_STARTING_CONDITIONS/);
  assert.match(sql, /IMMUTABLE_PRICE_HISTORY/);
  assert.match(sql, /IMMUTABLE_MARKET_EVENTS/);

  // Exposes documented Android RPCs & Realtime publication
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.get_live_market_state\(\)/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.get_live_market_history\(/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.advance_live_market_tick\(/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.admin_control_market_session\(/i);
  assert.match(sql, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.market_sessions/i);
  assert.match(sql, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.market_price_history/i);

  // Sub Admin market_control defaults strictly to false
  assert.match(
    sql,
    /'market_control',\s*coalesce\(\(raw_perms ->> 'market_control'\)::boolean,\s*false\)/i
  );
});

test('Edge Function live-market-engine: enforces CORS allowlist, AAL2 MFA, and read-only separation', () => {
  const edgeSrc = readProjectFile('supabase/functions/live-market-engine/index.ts');

  assert.match(edgeSrc, /https:\/\/fin-two-lac\.vercel\.app/);
  assert.match(edgeSrc, /https:\/\/finvoyage\.xyz/);
  assert.doesNotMatch(edgeSrc, /'Access-Control-Allow-Origin':\s*'\*'/);
  assert.match(edgeSrc, /verifiedAal !== 'aal2'/);
  assert.match(edgeSrc, /perms\.market_control === true/);
  assert.match(edgeSrc, /is_simulated:\s*true/);
  assert.match(edgeSrc, /get_live_market_state/);
  assert.match(edgeSrc, /get_live_market_history/);
  assert.match(edgeSrc, /advance_live_market_tick/);
  assert.match(edgeSrc, /admin_control_market_session/);
});

test('RBAC: market_control defaults to false for Sub Admins and blocks unauthorized callers', () => {
  assert.equal(DEFAULT_SUBADMIN_PERMISSIONS.market_control, false);
  assert.equal(FULL_ADMIN_PERMISSIONS.market_control, true);

  const subWithoutPerm: AuthenticatedAdminContext = {
    email: 'ops@finvoyage.in',
    userId: '22222222-2222-4222-8222-222222222222',
    fullName: 'Ops Sub Admin',
    role: 'sub_admin',
    permissions: normalizePermissions({ dashboard: true, bookings: true }, 'sub_admin'),
    isActive: true,
    roleSource: 'admin_users',
    sessionExpiresAt: Date.now() + 60_000,
    aal: 'aal2',
  };
  assert.equal(hasAdminPermission(subWithoutPerm, 'market_control'), false);

  const subWithPerm: AuthenticatedAdminContext = {
    ...subWithoutPerm,
    permissions: normalizePermissions({ market_control: true }, 'sub_admin'),
  };
  assert.equal(hasAdminPermission(subWithPerm, 'market_control'), true);
  assert.equal(hasAdminPermission({ ...subWithPerm, aal: 'aal1' }, 'market_control'), false);

  const superCtx: AuthenticatedAdminContext = {
    ...subWithoutPerm,
    role: 'super_admin',
    permissions: { ...FULL_ADMIN_PERMISSIONS },
  };
  assert.equal(hasAdminPermission(superCtx, 'market_control'), true);
});

test('Market Service: validates bounds, reconciles monotonic sequence updates, and preserves simulated flag', () => {
  assert.equal(
    validateMarketDraftConfig({
      starting_price: 10000,
      current_price: 10000,
      target_profit_offset: 500,
      target_loss_offset: 300,
      max_upward_movement: 800,
      max_downward_movement: 600,
      duration_seconds: 1800,
      movement_speed_ms: 2000,
      volatility: 0.35,
      direction: 'AUTO',
    }),
    null
  );

  // Reject profit target above max upward movement
  assert.match(
    validateMarketDraftConfig({
      starting_price: 10000,
      target_profit_offset: 1000,
      target_loss_offset: 300,
      max_upward_movement: 800,
      max_downward_movement: 600,
      duration_seconds: 1800,
      movement_speed_ms: 2000,
      volatility: 0.35,
      direction: 'AUTO',
    }) || '',
    /Maximum Upward Movement/i
  );

  const stateA = normalizeMarketState({
    disclaimer: SIMULATED_MARKET_DISCLAIMER,
    market_enabled: true,
    settings_enabled: true,
    total_sessions: 3,
    session: {
      id: 'sess-1',
      session_code: 'MKT-01',
      status: 'running',
      starting_price: 10000,
      current_price: 10120,
      sequence_number: 10,
      updated_at: '2026-12-14T10:00:10.000Z',
    },
  });

  const staleTick = normalizeMarketState({
    session: {
      id: 'sess-1',
      session_code: 'MKT-01',
      status: 'running',
      starting_price: 10000,
      current_price: 10080,
      sequence_number: 9,
      updated_at: '2026-12-14T10:00:08.000Z',
    },
  });

  const newerTick = normalizeMarketState({
    session: {
      id: 'sess-1',
      session_code: 'MKT-01',
      status: 'running',
      starting_price: 10000,
      current_price: 10145,
      sequence_number: 11,
      updated_at: '2026-12-14T10:00:12.000Z',
    },
  });

  assert.equal(stateA.is_simulated, true);
  assert.equal(stateA.session?.profit_loss_amount, 120);
  assert.equal(shouldApplyMarketUpdate(stateA.session, staleTick.session), false);
  assert.equal(shouldApplyMarketUpdate(stateA.session, newerTick.session), true);
});

test('Frontend & Docs: clearly label simulated market, contain no hardcoded secrets or admin emails', () => {
  const uiSrc = readProjectFile('src/components/admin/sections/LiveMarketControlSection.tsx');
  const svcSrc = readProjectFile('src/lib/marketService.ts');
  const contractDoc = readProjectFile('docs/ANDROID_LIVE_MARKET_CONTRACT.md');

  for (const text of [uiSrc, svcSrc]) {
    assert.doesNotMatch(text, /skimraiali786@gmail\.com/i);
    assert.doesNotMatch(text, /service_role/i);
  }
  assert.match(uiSrc, /LIVE MARKET CONTROL/);
  assert.match(uiSrc, /Simulated Market/i);
  assert.match(contractDoc, /get_live_market_state/);
  assert.match(contractDoc, /get_live_market_history/);
  assert.match(contractDoc, /Simulated market/i);
});

test('Live Market Helpers: safely handle invalid dates, NaN numeric inputs, and missing-migration errors', () => {
  // Never throw RangeError on empty or malformed datetime-local inputs
  assert.equal(parseDateTimeLocalToIso(''), null);
  assert.equal(parseDateTimeLocalToIso(null), null);
  assert.equal(parseDateTimeLocalToIso('not-a-valid-date'), null);
  const parsedValid = parseDateTimeLocalToIso('2026-12-20T14:30');
  assert.ok(parsedValid && parsedValid.endsWith('Z'));

  assert.equal(formatIsoForDateTimeLocal(null), '');
  assert.equal(formatIsoForDateTimeLocal('invalid-iso'), '');
  const formattedLocal = formatIsoForDateTimeLocal('2026-12-20T14:30:00.000Z');
  assert.match(formattedLocal, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

  assert.equal(formatSafeClockTime(null), '—');
  assert.equal(formatSafeClockTime('bad-date'), '—');

  // Reject NaN draft inputs instead of forwarding broken JSON
  assert.match(
    validateMarketDraftConfig({
      starting_price: Number.NaN,
      target_profit_offset: 500,
      target_loss_offset: 300,
      max_upward_movement: 800,
      max_downward_movement: 600,
      duration_seconds: 1800,
      movement_speed_ms: 2000,
      volatility: 0.35,
      direction: 'AUTO',
    }) || '',
    /Starting price/i
  );

  // Detect all missing-migration Postgres/PostgREST error signatures cleanly
  assert.equal(isLiveMarketMigrationMissingError('PGRST205: Could not find public.market_sessions in schema cache'), true);
  assert.equal(isLiveMarketMigrationMissingError('42P01: relation "market_sessions" does not exist'), true);
  assert.equal(isLiveMarketMigrationMissingError('PGRST202: Could not find the function public.get_live_market_state'), true);
  assert.equal(isLiveMarketMigrationMissingError('Invalid parameter range'), false);
});
