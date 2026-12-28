import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyAtomicDepositDecisionInState,
  AtomicCommissionLedgerState,
  buildUserReferralDashboardView,
  computeReferralCommissionSummary,
  DEFAULT_REFERRAL_COMMISSION_SETTINGS,
  isEligibleForFirstDepositCommission,
  validateReferralCommissionSettingsInput,
} from '../src/lib/finvoyageDomainHelpers';
import { PaymentTransaction, UserProfile } from '../src/types/finvoyage';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

function makeUser(overrides: Partial<UserProfile> & { id: string }): UserProfile {
  return {
    full_name: `Member ${overrides.id}`,
    phone: `98765${overrides.id.padStart(5, '0').slice(-5)}`,
    referral_code: `FV${overrides.id}`,
    wallet_balance: 0,
    is_blocked: false,
    is_deactivated: false,
    account_status: 'active',
    referral_status: 'active',
    created_at: '2026-12-05T10:00:00.000Z',
    ...overrides,
  };
}

function makeDeposit(overrides: Partial<PaymentTransaction> & { id: string; user_id: string }): PaymentTransaction {
  return {
    type: 'deposit',
    amount: 500,
    status: 'pending',
    created_at: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

function createInitialState(
  usersList: UserProfile[],
  depositsList: PaymentTransaction[],
  settings = DEFAULT_REFERRAL_COMMISSION_SETTINGS
): AtomicCommissionLedgerState {
  return {
    settings: { ...settings },
    users: new Map(usersList.map(u => [u.id, { ...u }])),
    deposits: new Map(depositsList.map(d => [d.id, { ...d }])),
    commissionsByReferredUser: new Map(),
    walletTransactions: [],
    processedDepositIds: new Set(),
  };
}

test('Migration 14 SQL: non-destructive schema, unique locks, advisory lock, Super Admin governance & privacy', () => {
  const migration14 = readProjectFile(
    'supabase/migrations/20261212_14_referral_commission_system.sql'
  );
  const executableSql = migration14.replace(/--.*$/gm, '');

  // Strictly non-destructive transaction & preserves live users/super admin
  assert.match(executableSql, /\bBEGIN\b/i);
  assert.match(executableSql, /\bCOMMIT\b/i);
  assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(executableSql, /\bTRUNCATE\b/i);
  assert.doesNotMatch(executableSql, /\bDELETE\s+FROM\s+public\.fundora_users\b/i);
  assert.doesNotMatch(executableSql, /\bDELETE\s+FROM\s+public\.admin_users\b/i);
  assert.doesNotMatch(executableSql, /\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b/i);

  // Settings & ledger tables exist with single-commission integrity constraints
  assert.match(migration14, /CREATE TABLE IF NOT EXISTS public\.referral_commission_settings/i);
  assert.match(migration14, /CREATE TABLE IF NOT EXISTS public\.referral_commissions/i);
  assert.match(migration14, /CONSTRAINT uq_referral_commissions_referred_user UNIQUE \(referred_user_id\)/i);
  assert.match(migration14, /CONSTRAINT uq_referral_commissions_deposit UNIQUE \(deposit_id\)/i);
  assert.match(migration14, /CONSTRAINT chk_referral_commissions_no_self CHECK \(referrer_user_id <> referred_user_id\)/i);

  // Super Admin only writes for commission settings; non-super-admins & anon blocked
  assert.match(migration14, /REVOKE ALL ON TABLE public\.referral_commission_settings FROM PUBLIC, anon;/i);
  assert.match(migration14, /REVOKE INSERT, UPDATE, DELETE ON TABLE public\.referral_commission_settings FROM authenticated;/i);
  assert.match(migration14, /REVOKE ALL ON TABLE public\.referral_commissions FROM PUBLIC, anon;/i);
  assert.match(migration14, /REVOKE INSERT, UPDATE, DELETE ON TABLE public\.referral_commissions FROM authenticated;/i);
  assert.match(migration14, /CREATE OR REPLACE FUNCTION public\.update_referral_commission_settings\(/i);
  assert.match(migration14, /IF NOT public\.is_super_admin\(\) THEN[\s\S]*Only verified AAL2 Super Admin can edit referral commission settings/i);

  // Atomic approve_deposit_atomic preserves signature & prevents concurrency / double credit
  assert.match(migration14, /CREATE OR REPLACE FUNCTION public\.approve_deposit_atomic\(\s*p_tx_id uuid,\s*p_admin_email text,\s*p_note text DEFAULT 'Verified via Central Admin'\s*\)/i);
  assert.match(migration14, /pg_advisory_xact_lock\(74001,\s*v_referred_user\.id\)/i);
  assert.match(migration14, /ON CONFLICT \(referred_user_id\) DO NOTHING\s+RETURNING id INTO v_comm_id/i);
  assert.match(migration14, /coalesce\(v_referred_user\.is_root_user,\s*false\)\s*=\s*false/i);
  assert.match(migration14, /coalesce\(v_referred_user\.is_legacy_user,\s*false\)\s*=\s*false/i);
  assert.match(migration14, /v_has_prior_approved_deposit\s*=\s*false/i);
  assert.match(migration14, /'referral_comm:' \|\| v_referred_user\.id::text/i);
  // Preserves existing rule: cash credits update wallet_balance only (never overwrite total_earning)
  assert.doesNotMatch(
    migration14.slice(migration14.indexOf('CREATE OR REPLACE FUNCTION public.approve_deposit_atomic')),
    /SET[\s\S]*total_earning\s*=/i
  );

  // User dashboard RPC scopes strictly to auth.uid() & never exposes sensitive PII of referred users
  assert.match(migration14, /CREATE OR REPLACE FUNCTION public\.get_my_referral_commission_dashboard\(\)/i);
  assert.match(migration14, /WHERE fu\.auth_user_id = v_uid/i);
  const userDashBlock = migration14.slice(
    migration14.indexOf('CREATE OR REPLACE FUNCTION public.get_my_referral_commission_dashboard')
  );
  assert.doesNotMatch(userDashBlock, /c\.phone|child\.phone|wallet_balance|password_hash/i);
  assert.match(migration14, /NOTIFY pgrst,\s*'reload schema'/i);
});

test('Referral Commission Settings validation bounds and Super Admin rate updates', () => {
  assert.deepEqual(
    validateReferralCommissionSettingsInput({ is_enabled: true, commission_amount: 150.256 }),
    { is_enabled: true, commission_amount: 150.26 }
  );
  assert.deepEqual(
    validateReferralCommissionSettingsInput({ is_enabled: false, commission_amount: 0 }),
    { is_enabled: false, commission_amount: 0 }
  );
  assert.throws(() =>
    validateReferralCommissionSettingsInput({ is_enabled: true, commission_amount: -10 })
  );
  assert.throws(() =>
    validateReferralCommissionSettingsInput({ is_enabled: true, commission_amount: Number.NaN })
  );
});

test('Eligibility & Commission Lifecycle: registration, pending, rejected, first approval, second deposit, edit isolation', () => {
  const sponsor = makeUser({
    id: '100001',
    full_name: 'Sponsor Root',
    is_root_user: true,
    wallet_balance: 500,
  });
  const child = makeUser({
    id: '100002',
    full_name: 'Alice Referred',
    referred_by: 'FV100001',
    referred_by_user_id: '100001',
    is_root_user: false,
    is_legacy_user: false,
    wallet_balance: 0,
  });

  const rejectedFirstAttempt = makeDeposit({ id: 'dep-1', user_id: '100002', amount: 300, status: 'pending' });
  const approvedFirstSuccess = makeDeposit({ id: 'dep-2', user_id: '100002', amount: 500, status: 'pending' });
  const secondApprovedDeposit = makeDeposit({ id: 'dep-3', user_id: '100002', amount: 1000, status: 'pending' });

  const state = createInitialState([sponsor, child], [rejectedFirstAttempt, approvedFirstSuccess, secondApprovedDeposit], {
    id: 1,
    is_enabled: true,
    commission_amount: 100,
  });

  // 1. Registration alone -> zero commission, counted as pending reward in summary
  const summaryInitial = computeReferralCommissionSummary({
    settings: state.settings,
    users: Array.from(state.users.values()),
    deposits: Array.from(state.deposits.values()),
    commissions: Array.from(state.commissionsByReferredUser.values()),
  });
  assert.equal(summaryInitial.total_commission_paid, 0);
  assert.equal(summaryInitial.pending_referred_users, 1);
  assert.equal(summaryInitial.pending_deposit_reviews, 1);
  assert.equal(summaryInitial.total_pending_rewards, 100);

  // 2. Rejected deposit NEVER awards commission
  const rejRes = applyAtomicDepositDecisionInState(state, {
    depositId: 'dep-1',
    decision: 'reject',
    adminEmail: 'skimraiali786@gmail.com',
    note: 'Invalid UTR',
  });
  assert.equal(rejRes.deposit.status, 'rejected');
  assert.equal(rejRes.commissionAwarded, null);
  assert.equal(state.users.get('100001')!.wallet_balance, 500);
  assert.equal(state.commissionsByReferredUser.size, 0);

  // 3. Re-processing rejected deposit fails closed
  assert.throws(() =>
    applyAtomicDepositDecisionInState(state, {
      depositId: 'dep-1',
      decision: 'approve',
      adminEmail: 'skimraiali786@gmail.com',
    })
  );

  // 4. First successfully APPROVED deposit awards exactly ₹100 once & updates ledger
  const firstAppRes = applyAtomicDepositDecisionInState(state, {
    depositId: 'dep-2',
    decision: 'approve',
    adminEmail: 'skimraiali786@gmail.com',
  });
  assert.equal(firstAppRes.deposit.status, 'approved');
  assert.ok(firstAppRes.commissionAwarded);
  assert.equal(firstAppRes.commissionAwarded!.commission_amount, 100);
  assert.equal(firstAppRes.commissionAwarded!.first_approved_deposit_amount, 500);
  assert.equal(state.users.get('100002')!.wallet_balance, 500);
  assert.equal(state.users.get('100001')!.wallet_balance, 600);
  const referralTx = state.walletTransactions.filter(t => t.type === 'referral');
  assert.equal(referralTx.length, 1);
  assert.equal(referralTx[0].amount, 100);
  assert.equal(referralTx[0].balance_before, 500);
  assert.equal(referralTx[0].balance_after, 600);

  // 5. Duplicate approval click on same deposit throws double-credit error & leaves wallet untouched
  assert.throws(() =>
    applyAtomicDepositDecisionInState(state, {
      depositId: 'dep-2',
      decision: 'approve',
      adminEmail: 'skimraiali786@gmail.com',
    })
  );
  assert.equal(state.users.get('100001')!.wallet_balance, 600);

  // 6. Changing Super Admin commission rate to ₹250 does NOT alter historical ₹100 record
  state.settings = { ...state.settings, commission_amount: 250 };
  assert.equal(state.commissionsByReferredUser.get('100002')!.commission_amount, 100);

  // 7. Referred user's SECOND approved deposit credits user's ₹1000 deposit but NEVER pays a 2nd commission
  const secondAppRes = applyAtomicDepositDecisionInState(state, {
    depositId: 'dep-3',
    decision: 'approve',
    adminEmail: 'skimraiali786@gmail.com',
  });
  assert.equal(secondAppRes.deposit.status, 'approved');
  assert.equal(secondAppRes.commissionAwarded, null);
  assert.equal(state.users.get('100002')!.wallet_balance, 1500);
  assert.equal(state.users.get('100001')!.wallet_balance, 600);
  assert.equal(state.walletTransactions.filter(t => t.type === 'referral').length, 1);
});

test('Disabled commission toggle, legacy/root exclusions, and concurrent deposit race protection', () => {
  const sponsor = makeUser({ id: '100001', is_root_user: true, wallet_balance: 0 });
  const childA = makeUser({
    id: '100002',
    referred_by: 'FV100001',
    referred_by_user_id: '100001',
    wallet_balance: 0,
  });
  const childB = makeUser({
    id: '100003',
    referred_by: 'FV100001',
    referred_by_user_id: '100001',
    wallet_balance: 0,
  });
  const legacyUser = makeUser({
    id: '55',
    referred_by: undefined,
    referred_by_user_id: null,
    is_legacy_user: true,
    wallet_balance: 0,
  });

  // Disabled program -> zero commission even on first approved deposit
  const disabledState = createInitialState(
    [sponsor, childA, legacyUser],
    [
      makeDeposit({ id: 'dep-a1', user_id: '100002', amount: 400 }),
      makeDeposit({ id: 'dep-leg', user_id: '55', amount: 400 }),
    ],
    { id: 1, is_enabled: false, commission_amount: 100 }
  );
  const resDisabled = applyAtomicDepositDecisionInState(disabledState, {
    depositId: 'dep-a1',
    decision: 'approve',
    adminEmail: 'skimraiali786@gmail.com',
  });
  assert.equal(resDisabled.commissionAwarded, null);
  assert.equal(disabledState.users.get('100001')!.wallet_balance, 0);

  // Legacy user deposit never credits any sponsor
  const resLegacy = applyAtomicDepositDecisionInState(disabledState, {
    depositId: 'dep-leg',
    decision: 'approve',
    adminEmail: 'skimraiali786@gmail.com',
  });
  assert.equal(resLegacy.commissionAwarded, null);

  // Concurrent pending deposits for same referred user (childB has 2 pending deposits approved back-to-back)
  const raceState = createInitialState(
    [sponsor, childB],
    [
      makeDeposit({ id: 'race-1', user_id: '100003', amount: 500 }),
      makeDeposit({ id: 'race-2', user_id: '100003', amount: 700 }),
    ],
    { id: 1, is_enabled: true, commission_amount: 175 }
  );
  const firstRace = applyAtomicDepositDecisionInState(raceState, {
    depositId: 'race-1',
    decision: 'approve',
    adminEmail: 'skimraiali786@gmail.com',
  });
  const secondRace = applyAtomicDepositDecisionInState(raceState, {
    depositId: 'race-2',
    decision: 'approve',
    adminEmail: 'skimraiali786@gmail.com',
  });
  assert.equal(firstRace.commissionAwarded?.commission_amount, 175);
  assert.equal(secondRace.commissionAwarded, null);
  assert.equal(raceState.users.get('100001')!.wallet_balance, 175);
  assert.equal(raceState.commissionsByReferredUser.size, 1);

  // Self-referral check guard
  const selfEligible = isEligibleForFirstDepositCommission({
    referredUser: { ...childB, referred_by_user_id: childB.id },
    referrerUser: childB,
    settings: { is_enabled: true, commission_amount: 100 },
    existingApprovedDepositsForUser: 0,
    existingCommissionsForUser: 0,
  });
  assert.equal(selfEligible.eligible, false);
});

test('User Referral Dashboard view computes metrics accurately and exposes zero private PII', () => {
  const viewer = makeUser({
    id: '100001',
    full_name: 'Imran Sponsor',
    referral_code: 'FV100001',
    phone: '9999900001',
    wallet_balance: 9999,
  });
  const approvedChild = makeUser({
    id: '100002',
    full_name: 'Riya Sharma',
    phone: '9888877771',
    referral_code: 'FV100002',
    referred_by_user_id: '100001',
    wallet_balance: 500,
    created_at: '2026-12-02T10:00:00.000Z',
  });
  const pendingChild = makeUser({
    id: '100003',
    full_name: 'Karan Verma',
    phone: '9888877772',
    referral_code: 'FV100003',
    referred_by_user_id: '100001',
    wallet_balance: 0,
    created_at: '2026-12-03T10:00:00.000Z',
  });
  const unrelatedUser = makeUser({
    id: '100009',
    full_name: 'Stranger Account',
    phone: '9777766666',
    referral_code: 'FV100009',
    referred_by_user_id: '100008',
  });

  const dashboard = buildUserReferralDashboardView({
    viewer,
    users: [viewer, approvedChild, pendingChild, unrelatedUser],
    deposits: [makeDeposit({ id: 'd1', user_id: '100002', amount: 500, status: 'approved' })],
    commissions: [
      {
        id: 'c1',
        referrer_user_id: '100001',
        referrer_name: 'Imran Sponsor',
        referrer_referral_id: 'FV100001',
        referred_user_id: '100002',
        referred_user_name: 'Riya Sharma',
        referred_user_code: 'FV100002',
        deposit_id: 'd1',
        first_approved_deposit_amount: 500,
        commission_amount: 120,
        deposit_verification_status: 'approved',
        commission_status: 'credited',
        created_at: '2026-12-04T10:00:00.000Z',
      },
    ],
    settings: { id: 1, is_enabled: true, commission_amount: 150 },
  });

  assert.equal(dashboard.my_referral_id, 'FV100001');
  assert.equal(dashboard.total_referred_users, 2);
  assert.equal(dashboard.successful_referral_rewards, 1);
  assert.equal(dashboard.total_earned_commission, 120);
  assert.equal(dashboard.pending_referred_users, 1);
  assert.equal(dashboard.pending_referral_rewards, 150);
  assert.equal(dashboard.history.length, 2);
  assert.equal(dashboard.history.some(h => h.referred_user_name === 'Stranger Account'), false);

  const serialized = JSON.stringify(dashboard);
  assert.doesNotMatch(serialized, /9888877771|9888877772|9777766666|9999900001/);
});

test('UI & Service integration checks: Super Admin gating, isolated member auth client, and optional referral portal', () => {
  const referralSectionSrc = readProjectFile(
    'src/components/admin/sections/ReferralManagementSection.tsx'
  );
  const adminDashboardSrc = readProjectFile('src/components/admin/AdminDashboard.tsx');
  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  const portalModalSrc = readProjectFile('src/components/UserReferralDashboardModal.tsx');
  const navbarSrc = readProjectFile('src/components/Navbar.tsx');
  const appSrc = readProjectFile('src/App.tsx');

  // Admin Commission Settings & History controls present and Super-Admin gated
  assert.match(referralSectionSrc, /Referral Commission Settings/);
  assert.match(referralSectionSrc, /Referral Commission History/);
  assert.match(referralSectionSrc, /saveReferralCommissionSettings/);
  assert.match(referralSectionSrc, /isSuperAdmin/);
  assert.match(referralSectionSrc, /Read-Only \(Super Admin Only\)/);
  assert.match(referralSectionSrc, /1st Approved Deposit/);

  // AdminDashboard routes both Referrals and Referral Commissions tabs
  assert.match(adminDashboardSrc, /'referral_commissions'/);
  assert.match(adminDashboardSrc, /Referral Commissions/);

  // Service isolates Member Portal auth session from Admin localStorage/recovery
  assert.match(serviceSrc, /persistSession:\s*false/);
  assert.match(serviceSrc, /autoRefreshToken:\s*false/);
  assert.match(serviceSrc, /detectSessionInUrl:\s*false/);
  assert.match(serviceSrc, /requireSuperAdmin\(\)/);
  assert.match(serviceSrc, /update_referral_commission_settings/);

  // Member Referral Portal allows optional referral code on signup and connects via Navbar/App
  assert.match(portalModalSrc, /Sponsor Referral Number/);
  assert.match(portalModalSrc, /\(Optional\)/);
  assert.match(portalModalSrc, /My Referral ID/);
  assert.match(portalModalSrc, /Total Referred Users/);
  assert.match(portalModalSrc, /Pending Referral Rewards/);
  assert.match(portalModalSrc, /Total Earned Commission/);
  assert.match(navbarSrc, /Referral Portal/);
  assert.match(appSrc, /UserReferralDashboardModal/);
});
