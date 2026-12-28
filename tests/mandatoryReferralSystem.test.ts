import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildReferralHierarchy,
  normalizeUserIdKey,
  resolveSponsorForUser,
  wouldUserSponsorCreateCycle,
} from '../src/lib/finvoyageDomainHelpers';
import { UserProfile } from '../src/types/finvoyage';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

function makeUser(overrides: Partial<UserProfile> & { id: string }): UserProfile {
  return {
    full_name: `User ${overrides.id}`,
    phone: `98765${overrides.id.padStart(5, '0').slice(-5)}`,
    wallet_balance: 0,
    is_blocked: false,
    is_deactivated: false,
    account_status: 'active',
    referral_status: 'active',
    created_at: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

test('Migration 13 SQL: non-destructive preservation of legacy users & Super Admin governance', () => {
  const migration13 = readProjectFile(
    'supabase/migrations/20261212_13_mandatory_referral_hierarchy_system.sql'
  );
  const executableSql = migration13.replace(/--.*$/gm, '');

  // Strictly non-destructive
  assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(executableSql, /\bTRUNCATE\b/i);
  assert.doesNotMatch(executableSql, /\bDELETE\s+FROM\s+public\.fundora_users\b/i);
  assert.doesNotMatch(executableSql, /\bDELETE\s+FROM\s+public\.admin_users\b/i);
  assert.doesNotMatch(executableSql, /\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b/i);

  // Additive schema & sequential Referral Number sequence starting at 100001
  assert.match(migration13, /ADD COLUMN IF NOT EXISTS referred_by_user_id bigint/i);
  assert.match(migration13, /ADD COLUMN IF NOT EXISTS is_root_user boolean NOT NULL DEFAULT false/i);
  assert.match(migration13, /ADD COLUMN IF NOT EXISTS is_legacy_user boolean NOT NULL DEFAULT false/i);
  assert.match(migration13, /ADD COLUMN IF NOT EXISTS referral_status text NOT NULL DEFAULT 'active'/i);
  assert.match(migration13, /CREATE SEQUENCE IF NOT EXISTS public\.seq_finvoyage_referral_number[\s\S]*START WITH 100001/i);
  assert.match(migration13, /v_candidate := 'FV' \|\| v_seq::text;/);

  // Legacy users without sponsors are explicitly marked is_legacy_user = true (no fabricated sponsors)
  assert.match(migration13, /SET is_legacy_user = true[\s\S]*referred_by_user_id IS NULL/i);

  // Enforces mandatory sponsor on non-root insert, blocks self-referrals, cycles, and immutability
  assert.match(migration13, /Referral Number is mandatory for new account registration/i);
  assert.match(migration13, /Only a verified Super Admin can create root users/i);
  assert.match(migration13, /Self-referral is not allowed/i);
  assert.match(migration13, /Circular referral relationship blocked/i);
  assert.match(migration13, /Referral Number is permanently mapped and cannot be modified or removed/i);

  // Column & table least-privilege locks + password_hash isolation
  assert.match(migration13, /REVOKE ALL ON TABLE public\.fundora_users FROM PUBLIC, anon;/i);
  assert.match(migration13, /REVOKE INSERT, DELETE ON TABLE public\.fundora_users FROM authenticated;/i);
  assert.match(migration13, /REVOKE SELECT \(password_hash\) ON public\.fundora_users FROM PUBLIC, anon, authenticated;/i);
  assert.match(migration13, /REVOKE UPDATE \([\s\S]*referral_code[\s\S]*referred_by_user_id[\s\S]*is_root_user[\s\S]*\) ON public\.fundora_users FROM PUBLIC, anon, authenticated;/i);

  // Admin & user RPCs exist with tight privileges
  assert.match(migration13, /CREATE OR REPLACE FUNCTION public\.admin_assign_user_sponsor\(/i);
  assert.match(migration13, /CREATE OR REPLACE FUNCTION public\.get_my_referral_summary\(\)/i);
  assert.match(migration13, /CREATE OR REPLACE FUNCTION public\.get_referral_network_metrics\(\)/i);
  assert.match(migration13, /GRANT EXECUTE ON FUNCTION public\.resolve_valid_referrer\(text\) TO service_role;/i);
});

test('Edge Function create-root-user: strictly locks root user provisioning & sponsor assignment to AAL2 Super Admin', () => {
  const fnSrc = readProjectFile('supabase/functions/create-root-user/index.ts');

  // Non-wildcard CORS allowlist
  assert.doesNotMatch(fnSrc, /Access-Control-Allow-Origin['":\s]+\*/);
  assert.match(fnSrc, /'https:\/\/fin-two-lac\.vercel\.app'/);
  assert.match(fnSrc, /'https:\/\/finvoyage\.xyz'/);
  assert.match(fnSrc, /buildCorsHeaders/);

  // AAL2 + active Super Admin verification
  assert.match(fnSrc, /verifiedAal !== 'aal2'/);
  assert.match(fnSrc, /explicitlyDisabled/);
  assert.match(fnSrc, /String\(callerAdminRow\.role \|\| ''\)\.toLowerCase\(\)\.trim\(\) === 'super_admin'/);

  // Root creation semantics & security
  assert.match(fnSrc, /is_root_user:\s*true/);
  assert.match(fnSrc, /referred_by:\s*null/);
  assert.match(fnSrc, /referred_by_user_id:\s*null/);
  assert.match(fnSrc, /bcrypt\.hash\(effectivePassword\)/);
  assert.match(fnSrc, /409/);
  assert.match(fnSrc, /password_hash:\s*_ph/);
});

test('Edge Function mobile-auth-bridge: supports optional referral & email while preserving legacy APK login and security guards', () => {
  const bridgeSrc = readProjectFile('supabase/functions/mobile-auth-bridge/index.ts');
  const bridgeExecutable = bridgeSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  // Optional referral: must NEVER reject missing referral code or call resolve_reference
  assert.doesNotMatch(bridgeExecutable, /REFERRAL_REQUIRED/);
  assert.doesNotMatch(bridgeExecutable, /resolve_reference/);
  assert.doesNotMatch(bridgeExecutable, /FV-VIP-ADMIN/);
  assert.match(bridgeSrc, /if\s*\(\s*submittedReferral\.length\s*>\s*0\s*\)/);
  assert.match(bridgeSrc, /rpc\('resolve_valid_referrer'/);
  assert.match(bridgeSrc, /referred_by:\s*verifiedSponsor\s*\?\s*verifiedSponsor\.canonical_code\s*:\s*null/);
  assert.match(bridgeSrc, /referred_by_user_id:\s*verifiedSponsor\s*\?\s*verifiedSponsor\.id\s*:\s*null/);
  assert.match(bridgeSrc, /if\s*\(\s*verifiedSponsor\s*\)/);
  assert.match(bridgeSrc, /from\('referrals'\)\.upsert/);

  // Invalid / disabled / self-referral rejection paths
  assert.match(bridgeSrc, /INVALID_REFERRAL/);
  assert.match(bridgeSrc, /REFERRAL_DISABLED/);
  assert.match(bridgeSrc, /REFERRAL_RPC_MISSING/);
  assert.match(bridgeSrc, /SELF_REFERRAL_BLOCKED/);

  // Optional email stored safely in Auth user_metadata (no invented fundora_users.email column)
  assert.match(bridgeSrc, /userMetadata\.contact_email\s*=\s*optionalContactEmail/);
  assert.match(bridgeSrc, /email_confirm:\s*true/);
  assert.doesNotMatch(bridgeExecutable, /fundora_users.*email/i);

  // Hardening: CORS allowlist, password cap, rate limiting, admin UID protection, full rollback
  assert.doesNotMatch(bridgeSrc, /Access-Control-Allow-Origin['":\s]+\*/);
  assert.match(bridgeSrc, /ALLOWED_ORIGINS/);
  assert.match(bridgeSrc, /MAX_PASSWORD_LENGTH\s*=\s*128/);
  assert.match(bridgeSrc, /isRateLimited/);
  assert.match(bridgeSrc, /429/);
  assert.match(bridgeSrc, /isProtectedAdminAuthUser/);
  assert.match(bridgeSrc, /DUPLICATE_MOBILE/);
  assert.match(bridgeSrc, /rollbackNewSignupIfNeeded/);
  assert.match(bridgeSrc, /auth\.admin\.deleteUser\(signupCreatedAuthUserId\)/);
  assert.match(bridgeSrc, /is_root_user:\s*false/);
  assert.match(bridgeSrc, /is_legacy_user:\s*false/);

  // Preserves login mode & password-first verification compatibility
  assert.match(bridgeSrc, /verifyStoredPassword/);
  assert.match(bridgeSrc, /bcrypt\.compare/);
  assert.match(bridgeSrc, /signInWithPassword/);
});

test('Referral Hierarchy Engine: builds multi-level trees accurately with unlimited direct referrals & indirect counts', () => {
  const users: UserProfile[] = [
    // Root User 1 (Super Admin created)
    makeUser({
      id: '101',
      full_name: 'Root Alpha',
      referral_code: 'FV100001',
      is_root_user: true,
      created_at: '2026-12-01T09:00:00.000Z',
    }),
    // Level 1 Directs under Root Alpha (multiple users sharing single referral code)
    makeUser({
      id: '102',
      full_name: 'Level 1 One',
      referral_code: 'FV100002',
      referred_by: 'FV100001',
      referred_by_user_id: '101',
      created_at: '2026-12-02T09:00:00.000Z',
    }),
    makeUser({
      id: '103',
      full_name: 'Level 1 Two',
      referral_code: 'FV100003',
      referred_by: 'FV100001',
      referred_by_user_id: '101',
      created_at: '2026-12-03T09:00:00.000Z',
    }),
    makeUser({
      id: '104',
      full_name: 'Level 1 Three (Inactive)',
      referral_code: 'FV100004',
      referred_by: 'FV100001',
      referred_by_user_id: '101',
      is_deactivated: true,
      account_status: 'deactivated',
      created_at: '2026-12-04T09:00:00.000Z',
    }),
    // Level 2 Indirect under Level 1 One (FV100002)
    makeUser({
      id: '105',
      full_name: 'Level 2 Child',
      referral_code: 'FV100005',
      referred_by: 'FV100002',
      referred_by_user_id: '102',
      created_at: '2026-12-05T09:00:00.000Z',
    }),
    // Level 3 Indirect under Level 2 Child (FV100005)
    makeUser({
      id: '106',
      full_name: 'Level 3 Grandchild',
      referral_code: 'FV100006',
      referred_by: 'FV100005',
      referred_by_user_id: '105',
      created_at: '2026-12-06T09:00:00.000Z',
    }),
    // Legacy pre-migration user with no sponsor
    makeUser({
      id: '12',
      full_name: 'Legacy User 12',
      referral_code: 'FV100007',
      is_legacy_user: true,
      created_at: '2026-11-10T09:00:00.000Z',
    }),
  ];

  const graph = buildReferralHierarchy(users);

  // Metrics check
  assert.equal(graph.metrics.totalUsers, 7);
  assert.equal(graph.metrics.rootUsers, 1);
  assert.equal(graph.metrics.legacyUsers, 1);
  assert.equal(graph.metrics.referredUsers, 5);
  assert.equal(graph.metrics.directReferrals, 5);
  assert.equal(graph.metrics.indirectReferrals, 2); // #105 and #106 have ancestors >= 2 levels up
  assert.equal(graph.metrics.activeUsers, 6);
  assert.equal(graph.metrics.inactiveUsers, 1);

  // Direct and indirect counts per node
  assert.equal(graph.directCountByUserId.get('101'), 3);
  assert.equal(graph.indirectCountByUserId.get('101'), 2); // #105, #106
  assert.equal(graph.directCountByUserId.get('102'), 1);
  assert.equal(graph.indirectCountByUserId.get('102'), 1); // #106
  assert.equal(graph.directCountByUserId.get('105'), 1);
  assert.equal(graph.indirectCountByUserId.get('105'), 0);

  // Root tree structure
  assert.equal(graph.rootTreeNodes.length, 1);
  assert.equal(graph.rootTreeNodes[0].user.id, '101');
  assert.equal(graph.rootTreeNodes[0].children.length, 3);
  assert.equal(graph.legacyStandaloneUsers.length, 1);
  assert.equal(graph.legacyStandaloneUsers[0].id, '12');

  // Cycle detection blocks assigning descendant #106 as sponsor of root/ancestor #101 or #102
  assert.equal(wouldUserSponsorCreateCycle('101', '106', users), true);
  assert.equal(wouldUserSponsorCreateCycle('102', '106', users), true);
  assert.equal(wouldUserSponsorCreateCycle('102', '102', users), true);
  // Assigning legacy user #12 under root #101 or branch #103 is acyclic
  assert.equal(wouldUserSponsorCreateCycle('12', '101', users), false);
  assert.equal(wouldUserSponsorCreateCycle('12', '103', users), false);
});

test('Referral Hierarchy Engine: prevents infinite recursion on corrupted cyclic sponsor links', () => {
  const cyclicUsers: UserProfile[] = [
    makeUser({ id: '201', referral_code: 'FV200001', referred_by: 'FV200002', referred_by_user_id: '202' }),
    makeUser({ id: '202', referral_code: 'FV200002', referred_by: 'FV200001', referred_by_user_id: '201' }),
    makeUser({ id: '203', referral_code: 'FV200003', referred_by: 'FV200003', referred_by_user_id: '203' }), // self link
  ];

  // Should never throw or stack overflow
  const sponsor203 = resolveSponsorForUser(cyclicUsers[2], cyclicUsers);
  assert.equal(sponsor203, null);

  const graph = buildReferralHierarchy(cyclicUsers);
  assert.equal(graph.metrics.totalUsers, 3);
  assert.equal(normalizeUserIdKey('FV-201'), '201');
});

test('UI & Services: Super Admin gating for Root User provisioning and sponsor management', () => {
  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  const rootFnStart = serviceSrc.indexOf('export async function createRootUserAccount');
  const assignFnStart = serviceSrc.indexOf('export async function assignUserSponsorAudited');
  const toggleFnStart = serviceSrc.indexOf('export async function toggleUserReferralStatus');
  assert.ok(rootFnStart > -1 && assignFnStart > rootFnStart && toggleFnStart > assignFnStart);

  // Every privileged referral governance function must require Super Admin
  assert.match(serviceSrc.slice(rootFnStart, assignFnStart), /requireSuperAdmin\(\)/);
  assert.match(serviceSrc.slice(assignFnStart, toggleFnStart), /requireSuperAdmin\(\)/);
  assert.match(serviceSrc.slice(toggleFnStart, toggleFnStart + 600), /requireSuperAdmin\(\)/);

  const uiSrc = readProjectFile('src/components/admin/sections/ReferralManagementSection.tsx');
  assert.match(uiSrc, /isSuperAdmin\s*\?/);
  assert.match(uiSrc, /Create Root User/);
  assert.match(uiSrc, /Referral Hierarchy Tree/);
  assert.match(uiSrc, /finvoyage:realtime/);
  assert.match(uiSrc, /Mark Settled/);
  assert.doesNotMatch(uiSrc, /Mark Paid/);
});
