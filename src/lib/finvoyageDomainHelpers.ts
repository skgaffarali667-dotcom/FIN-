import {
  AppNotification,
  AppSettings,
  ReferralHierarchyMetrics,
  ReferralRecord,
  ReferralTreeNode,
  SupportTicketReply,
  UserProfile,
} from '../types/finvoyage';

export const DEFAULT_CLEAN_APP_SETTINGS: AppSettings = {
  id: '1',
  seat_price: 500,
  total_seats: 180,
  event_status: 'open',
  draw_date: '2026-11-28',
  min_deposit: 100,
  max_deposit: 50000,
  min_withdrawal: 500,
  referral_bonus: 100,
  support_whatsapp: '',
  support_phone: '',
  is_maintenance_mode: false,
};

export const OFFICIAL_WEBSITE_URL = 'https://finvoyage.xyz/';
export const OFFICIAL_WEBSITE_HOST = 'finvoyage.xyz';
export const WHATSAPP_SUPPORT_MESSAGE = 'Hello FINVOYAGE Support, I need help with my account.';
// No hardcoded support numbers: values are loaded dynamically from public.app_settings
export const WHATSAPP_SUPPORT_NUMBER = '';
export const WHATSAPP_SUPPORT_URL = '';

export interface ResolvedSupportContacts {
  whatsappRaw: string;
  whatsappDisplay: string;
  whatsappDigits: string;
  whatsappUrl: string;
  helplineRaw: string;
  helplineDisplay: string;
  helplineTelUrl: string;
  hasWhatsapp: boolean;
  hasHelpline: boolean;
  hasAnySupport: boolean;
}

/**
 * Safely normalizes a WhatsApp number for https://wa.me/<digits>.
 * Returns '' for empty or invalid values so invalid links are never created.
 * - 10-digit numbers (e.g. Indian mobile) are prefixed with country code 91.
 * - International numbers (11–15 digits, with or without leading '+') keep their digits.
 */
export function normalizeWhatsappNumber(raw: unknown): string {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  if (/[a-zA-Z]/.test(str)) return '';

  let digits = str.replace(/\D+/g, '');
  if (digits.startsWith('00') && digits.length > 9) {
    digits = digits.slice(2);
  }
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `91${digits.slice(1)}`;
  }
  if (digits.length < 7 || digits.length > 15) {
    return '';
  }
  return digits;
}

/**
 * Safely normalizes a helpline phone number for display and tel: links.
 * Returns empty strings when input is blank or does not contain enough digits.
 */
export function normalizeHelplineNumber(raw: unknown): { display: string; telHref: string } {
  const str = String(raw ?? '').trim();
  if (!str) return { display: '', telHref: '' };
  if (/[a-zA-Z]/.test(str)) return { display: '', telHref: '' };

  const digits = str.replace(/\D+/g, '');
  if (digits.length < 5 || digits.length > 15) {
    return { display: '', telHref: '' };
  }

  const hasPlus = str.startsWith('+');
  const telDigits = hasPlus ? `+${digits}` : digits;
  return {
    display: str.replace(/\s+/g, ' '),
    telHref: `tel:${telDigits}`,
  };
}

/**
 * Builds a valid wa.me URL only when a valid WhatsApp number is configured.
 * Returns '' when empty or invalid.
 */
export function buildWhatsappSupportUrl(
  rawNumber: unknown,
  message: string = WHATSAPP_SUPPORT_MESSAGE
): string {
  const digits = normalizeWhatsappNumber(rawNumber);
  if (!digits) return '';
  const cleanMsg = String(message || '').trim();
  return cleanMsg
    ? `https://wa.me/${digits}?text=${encodeURIComponent(cleanMsg)}`
    : `https://wa.me/${digits}`;
}

/**
 * Resolves display labels, safe URLs, and visibility flags from dynamic app_settings.
 */
export function resolveSupportContacts(
  settings: { support_whatsapp?: unknown; support_phone?: unknown } | null | undefined,
  message: string = WHATSAPP_SUPPORT_MESSAGE
): ResolvedSupportContacts {
  const whatsappRaw = String(settings?.support_whatsapp ?? '').trim();
  const helplineRaw = String(settings?.support_phone ?? '').trim();

  const whatsappDigits = normalizeWhatsappNumber(whatsappRaw);
  const whatsappUrl = whatsappDigits ? buildWhatsappSupportUrl(whatsappDigits, message) : '';
  const helpline = normalizeHelplineNumber(helplineRaw);

  const hasWhatsapp = Boolean(whatsappDigits && whatsappUrl);
  const hasHelpline = Boolean(helpline.display && helpline.telHref);

  return {
    whatsappRaw,
    whatsappDisplay: hasWhatsapp ? whatsappRaw : '',
    whatsappDigits,
    whatsappUrl,
    helplineRaw,
    helplineDisplay: helpline.display,
    helplineTelUrl: helpline.telHref,
    hasWhatsapp,
    hasHelpline,
    hasAnySupport: hasWhatsapp || hasHelpline,
  };
}

export function normalizeSupportTicketReplyHistory(
  rawHistory: unknown,
  fallback?: {
    admin_reply?: unknown;
    assigned_admin?: unknown;
    status?: unknown;
    replied_at?: unknown;
    updated_at?: unknown;
    created_at?: unknown;
  }
): SupportTicketReply[] {
  const parsed: SupportTicketReply[] = [];

  if (Array.isArray(rawHistory)) {
    for (const item of rawHistory) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const msg = String(obj.message ?? '').trim();
      if (!msg) continue;
      parsed.push({
        sender_role: obj.sender_role === 'user' ? 'user' : 'admin',
        sender_email: obj.sender_email ? String(obj.sender_email) : undefined,
        message: msg,
        status: obj.status ? String(obj.status) : undefined,
        created_at: String(obj.created_at || fallback?.replied_at || fallback?.created_at || new Date().toISOString()),
      });
    }
  }

  if (parsed.length === 0 && fallback?.admin_reply) {
    const legacyReply = String(fallback.admin_reply).trim();
    if (legacyReply) {
      parsed.push({
        sender_role: 'admin',
        sender_email: fallback.assigned_admin ? String(fallback.assigned_admin) : undefined,
        message: legacyReply,
        status: fallback.status ? String(fallback.status) : undefined,
        created_at: String(
          fallback.replied_at || fallback.updated_at || fallback.created_at || new Date().toISOString()
        ),
      });
    }
  }

  return parsed;
}

export function appendSupportTicketReply(
  existingHistory: SupportTicketReply[],
  newEntry: SupportTicketReply
): SupportTicketReply[] {
  const cleanMsg = String(newEntry.message || '').trim();
  if (!cleanMsg) {
    throw new Error('Reply message cannot be empty.');
  }
  return [
    ...existingHistory,
    {
      ...newEntry,
      message: cleanMsg,
      created_at: newEntry.created_at || new Date().toISOString(),
    },
  ];
}

export function normalizeCampaignDate(rawDate: unknown, fieldLabel: string): string {
  const raw = String(rawDate ?? '').trim();
  if (!raw) {
    throw new Error(`${fieldLabel} is required (YYYY-MM-DD).`);
  }
  const isoDay = raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) {
    throw new Error(`Invalid ${fieldLabel} "${raw}". Expected YYYY-MM-DD date format.`);
  }
  const parsed = new Date(`${isoDay}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== isoDay) {
    throw new Error(`Invalid calendar date for ${fieldLabel}: "${isoDay}".`);
  }
  return isoDay;
}

export function validateAppSettingsInput(
  current: AppSettings,
  incoming: Partial<AppSettings>,
  resolvedId: string | number
): Record<string, unknown> {
  const seatPrice = Number(incoming.seat_price ?? current.seat_price);
  const totalSeats = Number(incoming.total_seats ?? current.total_seats ?? 180);
  const minDeposit = Number(incoming.min_deposit ?? current.min_deposit);
  const maxDeposit = Number(incoming.max_deposit ?? current.max_deposit ?? 50000);
  const minWithdrawal = Number(incoming.min_withdrawal ?? current.min_withdrawal);
  const referralBonus = Number(incoming.referral_bonus ?? current.referral_bonus);

  if (!Number.isFinite(seatPrice) || seatPrice <= 0) {
    throw new Error('Ticket price per seat must be greater than ₹0.');
  }
  if (!Number.isInteger(totalSeats) || totalSeats < 1 || totalSeats > 180) {
    throw new Error('Total seats pool must remain between 1 and 180 (180-seat event rule).');
  }
  if (!Number.isFinite(minDeposit) || minDeposit < 0) {
    throw new Error('Minimum deposit cannot be negative.');
  }
  if (!Number.isFinite(maxDeposit) || maxDeposit < minDeposit) {
    throw new Error('Maximum deposit cannot be less than minimum deposit.');
  }
  if (!Number.isFinite(minWithdrawal) || minWithdrawal < 0) {
    throw new Error('Minimum withdrawal cannot be negative.');
  }
  if (!Number.isFinite(referralBonus) || referralBonus < 0) {
    throw new Error('Referral bonus cannot be negative.');
  }

  const eventStatus = incoming.event_status ?? current.event_status;
  if (!['open', 'closed', 'completed'].includes(eventStatus)) {
    throw new Error(`Invalid event status "${String(eventStatus)}".`);
  }

  return {
    ...current,
    ...incoming,
    id: resolvedId,
    seat_price: seatPrice,
    total_seats: totalSeats,
    event_status: eventStatus,
    min_deposit: minDeposit,
    max_deposit: maxDeposit,
    min_withdrawal: minWithdrawal,
    referral_bonus: referralBonus,
    support_whatsapp: String(incoming.support_whatsapp ?? current.support_whatsapp ?? '').trim(),
    support_phone: String(incoming.support_phone ?? current.support_phone ?? '').trim(),
    is_maintenance_mode: Boolean(incoming.is_maintenance_mode ?? current.is_maintenance_mode),
  };
}

export function buildNotificationInsertPayload(params: {
  title: string;
  message: string;
  target: AppNotification['target_audience'];
  notificationType?: AppNotification['notification_type'];
  sentBy: string;
  nowIso?: string;
}): Record<string, unknown> {
  const sentAt = params.nowIso || new Date().toISOString();
  return {
    title: params.title.trim(),
    message: params.message.trim(),
    target_audience: params.target,
    notification_type: params.notificationType || 'general',
    scheduled_at: null,
    delivery_status: 'queued',
    sent_by: params.sentBy,
    sent_at: sentAt,
    delivery_count: 0,
  };
}

export function resolveTargetUserIdsForBroadcast(targetUserIds: unknown[]): {
  numericUserIds: number[];
  authUserUuids: string[];
  rawIds: string[];
} {
  const numericSet = new Set<number>();
  const uuidSet = new Set<string>();
  const rawList: string[] = [];

  for (const item of targetUserIds) {
    const raw = String(item ?? '').trim();
    if (!raw) continue;
    rawList.push(raw);
    const strippedFv = raw.replace(/^FV-/i, '');
    if (/^\d+$/.test(strippedFv)) {
      const parsed = Number(strippedFv);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        numericSet.add(parsed);
      }
      continue;
    }
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
      uuidSet.add(raw.toLowerCase());
    }
  }

  return {
    numericUserIds: Array.from(numericSet),
    authUserUuids: Array.from(uuidSet),
    rawIds: rawList,
  };
}

export function countUserReferralsFromRecords(
  user: Pick<UserProfile, 'id' | 'referral_code' | 'phone'>,
  referrals: Pick<ReferralRecord, 'referrer_id' | 'referrer_phone'>[]
): number {
  const candidateTokens = new Set<string>();
  const rawId = String(user.id || '').trim().toUpperCase();
  if (rawId) {
    candidateTokens.add(rawId);
    const stripped = rawId.replace(/^FV-/, '');
    if (stripped) {
      candidateTokens.add(stripped);
      candidateTokens.add(`FV-${stripped}`);
    }
  }
  const refCode = user.referral_code?.trim().toUpperCase();
  if (refCode) {
    candidateTokens.add(refCode);
  }
  const phoneDigits = String(user.phone || '').replace(/\D/g, '');
  const last10Phone = phoneDigits.length >= 10 ? phoneDigits.slice(-10) : '';

  return referrals.filter(r => {
    const rId = String(r.referrer_id || '').trim().toUpperCase();
    if (rId && candidateTokens.has(rId)) return true;
    if (last10Phone) {
      const rIdDigits = String(r.referrer_id || '').replace(/\D/g, '');
      const rPhoneDigits = String(r.referrer_phone || '').replace(/\D/g, '');
      if (
        (rIdDigits.length >= 10 && rIdDigits.slice(-10) === last10Phone) ||
        (rPhoneDigits.length >= 10 && rPhoneDigits.slice(-10) === last10Phone)
      ) {
        return true;
      }
    }
    return false;
  }).length;
}

export function normalizeUserIdKey(rawId?: string | number | null): string {
  const s = String(rawId ?? '').trim().toUpperCase();
  if (!s) return '';
  return s.replace(/^FV-/, '');
}

export function isUserAccountActive(user: Pick<UserProfile, 'is_blocked' | 'is_deactivated' | 'account_status'>): boolean {
  if (user.is_blocked || user.is_deactivated) return false;
  if (user.account_status === 'suspended' || user.account_status === 'deactivated') return false;
  return true;
}

export function resolveSponsorForUser(
  member: UserProfile,
  users: UserProfile[],
  lookupMaps?: {
    byId: Map<string, UserProfile>;
    byCode: Map<string, UserProfile>;
  }
): UserProfile | null {
  if (member.is_root_user) return null;

  const byId =
    lookupMaps?.byId ||
    new Map(users.map(u => [normalizeUserIdKey(u.id), u]));
  const byCode =
    lookupMaps?.byCode ||
    new Map(
      users
        .filter(u => Boolean(u.referral_code?.trim()))
        .map(u => [u.referral_code!.trim().toUpperCase(), u])
    );

  const memberKey = normalizeUserIdKey(member.id);

  if (member.referred_by_user_id) {
    const sponsorKey = normalizeUserIdKey(member.referred_by_user_id);
    if (sponsorKey && sponsorKey !== memberKey) {
      const directById = byId.get(sponsorKey);
      if (directById) return directById;
    }
  }

  const refRaw = String(member.referred_by || '').trim().toUpperCase();
  if (!refRaw) return null;

  const byRefCode = byCode.get(refRaw);
  if (byRefCode && normalizeUserIdKey(byRefCode.id) !== memberKey) {
    return byRefCode;
  }

  if (/^(FV-)?\d+$/.test(refRaw)) {
    const stripped = normalizeUserIdKey(refRaw);
    if (stripped && stripped !== memberKey) {
      const byNumeric = byId.get(stripped);
      if (byNumeric) return byNumeric;
    }
  }

  return null;
}

export function wouldUserSponsorCreateCycle(
  targetUserId: string,
  candidateSponsorId: string,
  users: UserProfile[]
): boolean {
  const targetKey = normalizeUserIdKey(targetUserId);
  let cursorKey = normalizeUserIdKey(candidateSponsorId);
  if (!cursorKey) return false;
  if (targetKey && cursorKey === targetKey) return true;

  const byId = new Map(users.map(u => [normalizeUserIdKey(u.id), u]));
  const byCode = new Map(
    users
      .filter(u => Boolean(u.referral_code?.trim()))
      .map(u => [u.referral_code!.trim().toUpperCase(), u])
  );

  const visited = new Set<string>();
  let hops = 0;

  while (cursorKey && hops < 200) {
    hops += 1;
    if (cursorKey === targetKey) return true;
    if (visited.has(cursorKey)) return true;
    visited.add(cursorKey);

    const currentUser = byId.get(cursorKey);
    if (!currentUser) break;

    const nextSponsor = resolveSponsorForUser(currentUser, users, { byId, byCode });
    cursorKey = nextSponsor ? normalizeUserIdKey(nextSponsor.id) : '';
  }

  return false;
}

export interface ReferralHierarchyGraph {
  rootTreeNodes: ReferralTreeNode[];
  legacyStandaloneUsers: UserProfile[];
  directChildrenByUserId: Map<string, UserProfile[]>;
  directCountByUserId: Map<string, number>;
  indirectCountByUserId: Map<string, number>;
  sponsorByUserId: Map<string, UserProfile | null>;
  metrics: ReferralHierarchyMetrics;
}

export function buildReferralHierarchy(users: UserProfile[]): ReferralHierarchyGraph {
  const byId = new Map<string, UserProfile>();
  const byCode = new Map<string, UserProfile>();

  for (const user of users) {
    const key = normalizeUserIdKey(user.id);
    if (key) byId.set(key, user);
    const code = user.referral_code?.trim().toUpperCase();
    if (code) byCode.set(code, user);
  }

  const sponsorByUserId = new Map<string, UserProfile | null>();
  const directChildrenByUserId = new Map<string, UserProfile[]>();

  for (const user of users) {
    const key = normalizeUserIdKey(user.id);
    if (!directChildrenByUserId.has(key)) {
      directChildrenByUserId.set(key, []);
    }
  }

  for (const user of users) {
    const userKey = normalizeUserIdKey(user.id);
    const sponsor = resolveSponsorForUser(user, users, { byId, byCode });
    if (sponsor) {
      const sponsorKey = normalizeUserIdKey(sponsor.id);
      if (sponsorKey && sponsorKey !== userKey && !wouldUserSponsorCreateCycle(userKey, sponsorKey, users)) {
        sponsorByUserId.set(userKey, sponsor);
        const list = directChildrenByUserId.get(sponsorKey) || [];
        list.push(user);
        directChildrenByUserId.set(sponsorKey, list);
        continue;
      }
    }
    sponsorByUserId.set(userKey, null);
  }

  // Sort direct children chronologically (newest or smallest ID deterministic order)
  for (const [key, list] of directChildrenByUserId.entries()) {
    list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    directChildrenByUserId.set(key, list);
  }

  const directCountByUserId = new Map<string, number>();
  const indirectCountByUserId = new Map<string, number>();

  for (const user of users) {
    const userKey = normalizeUserIdKey(user.id);
    const directs = directChildrenByUserId.get(userKey) || [];
    directCountByUserId.set(userKey, directs.length);

    // Cycle-safe BFS for indirect descendants (depth >= 2)
    const visited = new Set<string>([userKey]);
    const queue: Array<{ key: string; depth: number }> = [];
    for (const child of directs) {
      const childKey = normalizeUserIdKey(child.id);
      if (childKey && !visited.has(childKey)) {
        visited.add(childKey);
        queue.push({ key: childKey, depth: 1 });
      }
    }

    let indirect = 0;
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.depth >= 2) {
        indirect += 1;
      }
      const grandChildren = directChildrenByUserId.get(current.key) || [];
      for (const gc of grandChildren) {
        const gcKey = normalizeUserIdKey(gc.id);
        if (gcKey && !visited.has(gcKey)) {
          visited.add(gcKey);
          queue.push({ key: gcKey, depth: current.depth + 1 });
        }
      }
    }
    indirectCountByUserId.set(userKey, indirect);
  }

  const buildSubtree = (user: UserProfile, depth: number, ancestorPath: Set<string>): ReferralTreeNode => {
    const key = normalizeUserIdKey(user.id);
    const nextPath = new Set(ancestorPath);
    nextPath.add(key);

    const childrenRaw = directChildrenByUserId.get(key) || [];
    const childNodes: ReferralTreeNode[] = [];
    for (const child of childrenRaw) {
      const childKey = normalizeUserIdKey(child.id);
      if (childKey && !nextPath.has(childKey) && depth < 50) {
        childNodes.push(buildSubtree(child, depth + 1, nextPath));
      }
    }

    return {
      user,
      depth,
      sponsor: sponsorByUserId.get(key) || null,
      directCount: directCountByUserId.get(key) || 0,
      indirectCount: indirectCountByUserId.get(key) || 0,
      children: childNodes,
    };
  };

  const rootTreeUsers: UserProfile[] = [];
  const legacyStandaloneUsers: UserProfile[] = [];

  for (const user of users) {
    const key = normalizeUserIdKey(user.id);
    const sponsor = sponsorByUserId.get(key);
    const directCount = directCountByUserId.get(key) || 0;

    if (!sponsor) {
      if (user.is_root_user || directCount > 0) {
        rootTreeUsers.push(user);
      } else {
        legacyStandaloneUsers.push(user);
      }
    }
  }

  rootTreeUsers.sort((a, b) => {
    if (Boolean(a.is_root_user) !== Boolean(b.is_root_user)) {
      return a.is_root_user ? -1 : 1;
    }
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  const rootTreeNodes = rootTreeUsers.map(u => buildSubtree(u, 0, new Set()));

  let rootUsersCount = 0;
  let legacyUsersCount = 0;
  let referredUsersCount = 0;
  let directEdgesCount = 0;
  let indirectConnectionsCount = 0;
  let activeUsersCount = 0;
  let inactiveUsersCount = 0;

  for (const user of users) {
    const key = normalizeUserIdKey(user.id);
    const sponsor = sponsorByUserId.get(key);
    if (user.is_root_user) {
      rootUsersCount += 1;
    } else if (sponsor) {
      referredUsersCount += 1;
      directEdgesCount += 1;
      // If sponsor also has a sponsor, this user represents an indirect connection above sponsor
      const grandSponsor = sponsorByUserId.get(normalizeUserIdKey(sponsor.id));
      if (grandSponsor) {
        indirectConnectionsCount += 1;
      }
    } else {
      legacyUsersCount += 1;
    }

    if (isUserAccountActive(user)) {
      activeUsersCount += 1;
    } else {
      inactiveUsersCount += 1;
    }
  }

  return {
    rootTreeNodes,
    legacyStandaloneUsers,
    directChildrenByUserId,
    directCountByUserId,
    indirectCountByUserId,
    sponsorByUserId,
    metrics: {
      totalUsers: users.length,
      rootUsers: rootUsersCount,
      legacyUsers: legacyUsersCount,
      referredUsers: referredUsersCount,
      directReferrals: directEdgesCount,
      indirectReferrals: indirectConnectionsCount,
      activeUsers: activeUsersCount,
      inactiveUsers: inactiveUsersCount,
    },
  };
}

// ============================================================================
// REFERRAL COMMISSION ELIGIBILITY, SUMMARY & ATOMIC LEDGER SIMULATION HELPERS
// ============================================================================

import type {
  PaymentTransaction,
  ReferralCommissionRecord,
  ReferralCommissionSettings,
  ReferralCommissionSummary,
  UserReferralDashboardData,
  UserReferralDashboardHistoryItem,
  WalletLedgerEntry,
} from '../types/finvoyage';

export const DEFAULT_REFERRAL_COMMISSION_SETTINGS: ReferralCommissionSettings = {
  id: 1,
  is_enabled: true,
  commission_amount: 100,
  updated_by: 'system_default',
};

export function validateReferralCommissionSettingsInput(input: {
  is_enabled: boolean;
  commission_amount: number;
}): { is_enabled: boolean; commission_amount: number } {
  const amt = Number(input.commission_amount);
  if (!Number.isFinite(amt) || amt < 0 || amt > 1_000_000) {
    throw new Error('Commission amount must be between ₹0 and ₹10,00,000.');
  }
  return {
    is_enabled: Boolean(input.is_enabled),
    commission_amount: Math.round(amt * 100) / 100,
  };
}

export function isEligibleForFirstDepositCommission(params: {
  referredUser: UserProfile;
  referrerUser?: UserProfile | null;
  settings: Pick<ReferralCommissionSettings, 'is_enabled' | 'commission_amount'>;
  existingApprovedDepositsForUser: number;
  existingCommissionsForUser: number;
}): { eligible: boolean; reason: string; amount: number } {
  const { referredUser, referrerUser, settings, existingApprovedDepositsForUser, existingCommissionsForUser } =
    params;

  if (referredUser.is_root_user) {
    return { eligible: false, reason: 'Root user has no sponsor.', amount: 0 };
  }
  if (referredUser.is_legacy_user || !referredUser.referred_by_user_id) {
    return { eligible: false, reason: 'Legacy or unsponsored user.', amount: 0 };
  }
  if (normalizeUserIdKey(referredUser.referred_by_user_id) === normalizeUserIdKey(referredUser.id)) {
    return { eligible: false, reason: 'Self-referral is blocked.', amount: 0 };
  }
  if (existingApprovedDepositsForUser > 0) {
    return { eligible: false, reason: 'First approved deposit already completed.', amount: 0 };
  }
  if (existingCommissionsForUser > 0) {
    return { eligible: false, reason: 'Commission already credited for this referred user.', amount: 0 };
  }
  if (!settings.is_enabled || settings.commission_amount <= 0) {
    return { eligible: false, reason: 'Referral commission is currently disabled or ₹0.', amount: 0 };
  }
  if (!referrerUser || !isUserAccountActive(referrerUser) || referrerUser.referral_status === 'disabled') {
    return { eligible: false, reason: 'Sponsor account is missing, inactive, or referral disabled.', amount: 0 };
  }
  return {
    eligible: true,
    reason: 'Eligible for first approved deposit commission.',
    amount: Math.round(Number(settings.commission_amount) * 100) / 100,
  };
}

export interface AtomicCommissionLedgerState {
  settings: ReferralCommissionSettings;
  users: Map<string, UserProfile>;
  deposits: Map<string, PaymentTransaction>;
  commissionsByReferredUser: Map<string, ReferralCommissionRecord>;
  walletTransactions: WalletLedgerEntry[];
  processedDepositIds: Set<string>;
}

/**
 * Deterministic single-writer state machine mirroring `public.approve_deposit_atomic`
 * + `public.reject_deposit_atomic` + concurrency locking guarantees.
 */
export function applyAtomicDepositDecisionInState(
  state: AtomicCommissionLedgerState,
  params: {
    depositId: string;
    decision: 'approve' | 'reject';
    adminEmail: string;
    note?: string;
    nowIso?: string;
  }
): {
  deposit: PaymentTransaction;
  commissionAwarded: ReferralCommissionRecord | null;
} {
  const tx = state.deposits.get(params.depositId);
  if (!tx) {
    throw new Error('Deposit record not found.');
  }
  if (tx.type !== 'deposit') {
    throw new Error(`Transaction ${tx.id} is type ${tx.type}, expected deposit.`);
  }
  if (tx.status !== 'pending' || state.processedDepositIds.has(tx.id)) {
    throw new Error(`Deposit is already processed (${tx.status}). Double-credit blocked.`);
  }

  const nowIso = params.nowIso || new Date().toISOString();

  if (params.decision === 'reject') {
    const rejected: PaymentTransaction = {
      ...tx,
      status: 'rejected',
      rejection_reason: params.note || 'Rejected by Admin',
      verified_by: params.adminEmail,
      verified_at: nowIso,
      processed_at: nowIso,
    };
    state.deposits.set(tx.id, rejected);
    state.processedDepositIds.add(tx.id);
    return { deposit: rejected, commissionAwarded: null };
  }

  const userKey = normalizeUserIdKey(tx.user_id);
  const referredUser = state.users.get(userKey);
  if (!referredUser) {
    throw new Error(`Target user account (${tx.user_id}) not found.`);
  }
  if (!Number.isFinite(tx.amount) || tx.amount <= 0) {
    throw new Error('Deposit amount must be greater than ₹0.');
  }

  // Count prior approved deposits for the referred user BEFORE marking this deposit approved
  let priorApprovedCount = 0;
  for (const existing of state.deposits.values()) {
    if (
      existing.id !== tx.id &&
      existing.type === 'deposit' &&
      existing.status === 'approved' &&
      normalizeUserIdKey(existing.user_id) === userKey
    ) {
      priorApprovedCount += 1;
    }
  }

  const curBal = Number(referredUser.wallet_balance || 0);
  const nextBal = curBal + Number(tx.amount);
  const updatedReferredUser: UserProfile = {
    ...referredUser,
    wallet_balance: nextBal,
  };
  state.users.set(userKey, updatedReferredUser);

  const approvedDeposit: PaymentTransaction = {
    ...tx,
    status: 'approved',
    admin_notes: params.note || 'Verified via Central Admin',
    verified_by: params.adminEmail,
    verified_at: nowIso,
    processed_at: nowIso,
  };
  state.deposits.set(tx.id, approvedDeposit);
  state.processedDepositIds.add(tx.id);

  state.walletTransactions.push({
    id: `wtx-dep-${tx.id}`,
    user_id: userKey,
    user_name: referredUser.full_name,
    user_phone: referredUser.phone,
    type: 'deposit',
    amount: Number(tx.amount),
    balance_before: curBal,
    balance_after: nextBal,
    description: params.note || 'Deposit Approved',
    reference_id: `deposit:${tx.id}`,
    admin_email: params.adminEmail,
    created_at: nowIso,
  });

  const sponsorKey = referredUser.referred_by_user_id
    ? normalizeUserIdKey(referredUser.referred_by_user_id)
    : '';
  const referrerUser = sponsorKey ? state.users.get(sponsorKey) || null : null;

  const eligibility = isEligibleForFirstDepositCommission({
    referredUser: updatedReferredUser,
    referrerUser,
    settings: state.settings,
    existingApprovedDepositsForUser: priorApprovedCount,
    existingCommissionsForUser: state.commissionsByReferredUser.has(userKey) ? 1 : 0,
  });

  if (!eligibility.eligible || !referrerUser) {
    return { deposit: approvedDeposit, commissionAwarded: null };
  }

  const refCurBal = Number(referrerUser.wallet_balance || 0);
  const refNextBal = refCurBal + eligibility.amount;
  state.users.set(sponsorKey, {
    ...referrerUser,
    wallet_balance: refNextBal,
  });

  state.walletTransactions.push({
    id: `wtx-ref-${userKey}`,
    user_id: sponsorKey,
    user_name: referrerUser.full_name,
    user_phone: referrerUser.phone,
    type: 'referral',
    amount: eligibility.amount,
    balance_before: refCurBal,
    balance_after: refNextBal,
    description: `Referral Commission: First deposit approved for ${referredUser.full_name || `FV-${userKey}`}`,
    reference_id: `referral_comm:${userKey}`,
    admin_email: params.adminEmail,
    created_at: nowIso,
  });

  const commissionRecord: ReferralCommissionRecord = {
    id: `comm-${userKey}`,
    referrer_user_id: sponsorKey,
    referrer_name: referrerUser.full_name || `User FV-${sponsorKey}`,
    referrer_referral_id: referrerUser.referral_code || `FV-${sponsorKey}`,
    referred_user_id: userKey,
    referred_user_name: referredUser.full_name || `User FV-${userKey}`,
    referred_user_code: referredUser.referral_code || `FV-${userKey}`,
    deposit_id: tx.id,
    first_approved_deposit_amount: Number(tx.amount),
    commission_amount: eligibility.amount,
    deposit_verification_status: 'approved',
    commission_status: 'credited',
    approved_by: params.adminEmail,
    created_at: nowIso,
  };
  state.commissionsByReferredUser.set(userKey, commissionRecord);

  return { deposit: approvedDeposit, commissionAwarded: commissionRecord };
}

export function computeReferralCommissionSummary(params: {
  settings: ReferralCommissionSettings;
  users: UserProfile[];
  deposits: PaymentTransaction[];
  commissions: ReferralCommissionRecord[];
}): ReferralCommissionSummary {
  const { settings, users, deposits, commissions } = params;
  const userById = new Map(users.map(u => [normalizeUserIdKey(u.id), u]));

  const credited = commissions.filter(c => c.commission_status === 'credited');
  const totalCommissionPaid = credited.reduce((sum, c) => sum + Number(c.commission_amount || 0), 0);

  const commissionByReferredKey = new Set(
    commissions.map(c => normalizeUserIdKey(c.referred_user_id))
  );
  const approvedDepositUsers = new Set(
    deposits
      .filter(d => d.type === 'deposit' && d.status === 'approved')
      .map(d => normalizeUserIdKey(d.user_id))
  );
  const pendingDepositUsers = new Set(
    deposits
      .filter(d => d.type === 'deposit' && d.status === 'pending')
      .map(d => normalizeUserIdKey(d.user_id))
  );

  let pendingReferredUsers = 0;
  let pendingDepositReviews = 0;

  for (const user of users) {
    const uKey = normalizeUserIdKey(user.id);
    if (user.is_root_user || user.is_legacy_user || !user.referred_by_user_id) continue;
    const sponsorKey = normalizeUserIdKey(user.referred_by_user_id);
    if (!sponsorKey || sponsorKey === uKey) continue;
    const sponsor = userById.get(sponsorKey);
    if (!sponsor || !isUserAccountActive(sponsor) || sponsor.referral_status === 'disabled') continue;
    if (commissionByReferredKey.has(uKey) || approvedDepositUsers.has(uKey)) continue;

    pendingReferredUsers += 1;
    if (pendingDepositUsers.has(uKey)) {
      pendingDepositReviews += 1;
    }
  }

  const totalPendingRewards =
    settings.is_enabled && settings.commission_amount > 0
      ? pendingReferredUsers * Number(settings.commission_amount)
      : 0;

  return {
    is_enabled: settings.is_enabled,
    commission_amount: Number(settings.commission_amount || 0),
    updated_by: settings.updated_by || null,
    updated_at: settings.updated_at || null,
    total_commission_paid: totalCommissionPaid,
    total_successful_rewards: credited.length,
    pending_referred_users: pendingReferredUsers,
    pending_deposit_reviews: pendingDepositReviews,
    total_pending_rewards: totalPendingRewards,
  };
}

export function buildUserReferralDashboardView(params: {
  viewer: UserProfile;
  users: UserProfile[];
  deposits: PaymentTransaction[];
  commissions: ReferralCommissionRecord[];
  settings: ReferralCommissionSettings;
}): UserReferralDashboardData {
  const { viewer, users, deposits, commissions, settings } = params;
  const viewerKey = normalizeUserIdKey(viewer.id);

  const directReferred = users.filter(
    u =>
      !u.is_root_user &&
      u.referred_by_user_id &&
      normalizeUserIdKey(u.referred_by_user_id) === viewerKey
  );

  const commissionByReferredKey = new Map(
    commissions
      .filter(c => normalizeUserIdKey(c.referrer_user_id) === viewerKey)
      .map(c => [normalizeUserIdKey(c.referred_user_id), c])
  );

  const approvedDepositUsers = new Set(
    deposits
      .filter(d => d.type === 'deposit' && d.status === 'approved')
      .map(d => normalizeUserIdKey(d.user_id))
  );
  const pendingDepositUsers = new Set(
    deposits
      .filter(d => d.type === 'deposit' && d.status === 'pending')
      .map(d => normalizeUserIdKey(d.user_id))
  );

  const canReferrerEarn =
    isUserAccountActive(viewer) &&
    viewer.referral_status !== 'disabled' &&
    settings.is_enabled &&
    settings.commission_amount > 0;

  let pendingCount = 0;
  let successfulCount = 0;
  let totalEarned = 0;

  const history: UserReferralDashboardHistoryItem[] = directReferred.map(child => {
    const childKey = normalizeUserIdKey(child.id);
    const comm = commissionByReferredKey.get(childKey);
    const hasApproved = Boolean(comm) || approvedDepositUsers.has(childKey);
    const hasPendingDeposit = !hasApproved && pendingDepositUsers.has(childKey);

    if (comm && comm.commission_status === 'credited') {
      successfulCount += 1;
      totalEarned += Number(comm.commission_amount || 0);
    } else if (!child.is_legacy_user && !hasApproved) {
      pendingCount += 1;
    }

    return {
      referred_user_name: child.full_name || 'FINVOYAGE Member',
      referred_user_referral_id: child.referral_code || `FV-${childKey}`,
      joined_at: child.created_at,
      first_deposit_status: hasApproved
        ? 'approved'
        : hasPendingDeposit
        ? 'pending_review'
        : 'awaiting_deposit',
      commission_amount:
        comm && comm.commission_status === 'credited'
          ? Number(comm.commission_amount)
          : canReferrerEarn && !child.is_legacy_user && !hasApproved
          ? Number(settings.commission_amount)
          : 0,
      commission_status:
        comm && comm.commission_status === 'credited'
          ? 'credited'
          : comm && comm.commission_status === 'reversed'
          ? 'reversed'
          : hasApproved
          ? 'not_eligible'
          : !canReferrerEarn
          ? 'disabled'
          : 'pending',
      commission_date: comm?.created_at || null,
    };
  });

  history.sort((a, b) => {
    const aTime = new Date(a.commission_date || a.joined_at).getTime();
    const bTime = new Date(b.commission_date || b.joined_at).getTime();
    return bTime - aTime;
  });

  return {
    user_id: viewer.id,
    full_name: viewer.full_name || 'FINVOYAGE Member',
    my_referral_id: viewer.referral_code || `FV-${viewerKey}`,
    referral_status: viewer.referral_status === 'disabled' ? 'disabled' : 'active',
    commission_enabled: settings.is_enabled,
    active_commission_amount: Number(settings.commission_amount || 0),
    total_referred_users: directReferred.length,
    pending_referred_users: pendingCount,
    pending_referral_rewards: canReferrerEarn ? pendingCount * Number(settings.commission_amount) : 0,
    successful_referral_rewards: successfulCount,
    total_earned_commission: totalEarned,
    history,
  };
}

export function extractMissingColumnFromPgError(message?: string | null): string | null {
  if (!message) return null;
  const pgMatch = message.match(/column\s+(?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"?\s+does not exist/i);
  if (pgMatch?.[1]) return pgMatch[1];
  const pgrstMatch = message.match(/could not find the '([^']+)' column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  return null;
}

export function isMissingColumnPgError(code?: string | null, message?: string | null): boolean {
  if (code === '42703' || code === 'PGRST204') return true;
  if (!message) return false;
  return (
    /column\s+.*\s+does not exist/i.test(message) ||
    /could not find the '[^']+' column/i.test(message)
  );
}

function last10Digits(raw?: string | null): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

export function doesRecordMatchUser(
  user: Pick<UserProfile, 'id' | 'phone' | 'customer_id' | 'auth_user_id'>,
  record: { user_id?: string | null; customer_id?: string | null; user_phone?: string | null }
): boolean {
  const uIdKey = normalizeUserIdKey(user.id);
  const recIdKey = normalizeUserIdKey(record.user_id);
  if (uIdKey && recIdKey && uIdKey === recIdKey) return true;

  if (user.customer_id && record.customer_id) {
    if (normalizeUserIdKey(user.customer_id) === normalizeUserIdKey(record.customer_id)) {
      return true;
    }
  }
  if (user.customer_id && record.user_id) {
    if (normalizeUserIdKey(user.customer_id) === recIdKey) return true;
  }

  if (user.auth_user_id && record.user_id) {
    if (user.auth_user_id.trim().toLowerCase() === String(record.user_id).trim().toLowerCase()) {
      return true;
    }
  }

  const uPhone = last10Digits(user.phone);
  const recPhone = last10Digits(record.user_phone);
  if (uPhone && recPhone && uPhone === recPhone) return true;

  return false;
}

export function enrichTransactionsWithUsers(
  transactions: PaymentTransaction[],
  users: UserProfile[]
): PaymentTransaction[] {
  if (transactions.length === 0 || users.length === 0) return transactions;

  const byIdKey = new Map<string, UserProfile>();
  const byAuthId = new Map<string, UserProfile>();
  const byPhone = new Map<string, UserProfile>();

  for (const u of users) {
    const idKey = normalizeUserIdKey(u.id);
    if (idKey) byIdKey.set(idKey, u);
    if (u.customer_id) {
      const custKey = normalizeUserIdKey(u.customer_id);
      if (custKey && !byIdKey.has(custKey)) byIdKey.set(custKey, u);
    }
    if (u.auth_user_id) {
      byAuthId.set(u.auth_user_id.trim().toLowerCase(), u);
    }
    const p10 = last10Digits(u.phone);
    if (p10 && !byPhone.has(p10)) {
      byPhone.set(p10, u);
    }
  }

  return transactions.map(tx => {
    if (tx.user_name && tx.user_phone) return tx;
    const recIdKey = normalizeUserIdKey(tx.user_id || tx.customer_id);
    const recAuth = tx.user_id ? tx.user_id.trim().toLowerCase() : '';
    const recPhone = last10Digits(tx.user_phone);
    const matched =
      (recIdKey && byIdKey.get(recIdKey)) ||
      (recAuth && byAuthId.get(recAuth)) ||
      (recPhone && byPhone.get(recPhone)) ||
      undefined;

    if (!matched) return tx;
    return {
      ...tx,
      user_name: tx.user_name || matched.full_name || undefined,
      user_phone: tx.user_phone || matched.phone || undefined,
      customer_id: tx.customer_id || matched.customer_id || undefined,
    };
  });
}

const MEMBER_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateAndBuildMemberAuthPayload(params: {
  mode: 'login' | 'signup';
  mobile: string;
  password: string;
  fullName?: string;
  email?: string;
  referralCode?: string;
}): {
  mode: 'login' | 'signup';
  mobile: string;
  password: string;
  full_name?: string;
  email?: string;
  referral_code?: string;
} {
  const digits = params.mobile.replace(/\D/g, '');
  const last10 = digits.length >= 10 ? digits.slice(-10) : digits;
  if (!/^\d{10}$/.test(last10)) {
    throw new Error('Please enter a valid 10-digit mobile number.');
  }
  if (!params.password || params.password.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  if (params.password.length > 128) {
    throw new Error('Password must not exceed 128 characters.');
  }

  const payload: {
    mode: 'login' | 'signup';
    mobile: string;
    password: string;
    full_name?: string;
    email?: string;
    referral_code?: string;
  } = {
    mode: params.mode,
    mobile: last10,
    password: params.password,
  };

  if (params.mode === 'signup') {
    const cleanName = (params.fullName || '').trim();
    if (cleanName.length < 2) {
      throw new Error('Full name (at least 2 characters) is required.');
    }
    payload.full_name = cleanName;

    const cleanEmail = (params.email || '').trim().toLowerCase();
    if (cleanEmail) {
      if (cleanEmail.length > 254 || !MEMBER_EMAIL_REGEX.test(cleanEmail)) {
        throw new Error('Please enter a valid email address or leave it blank.');
      }
      payload.email = cleanEmail;
    }

    const cleanReferral = (params.referralCode || '').trim().toUpperCase();
    if (cleanReferral) {
      payload.referral_code = cleanReferral;
    }
  }

  return payload;
}
