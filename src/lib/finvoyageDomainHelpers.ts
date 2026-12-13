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

export const OFFICIAL_WEBSITE_URL = 'https://fin-two-lac.vercel.app/';
export const OFFICIAL_WEBSITE_HOST = 'fin-two-lac.vercel.app';
export const WHATSAPP_SUPPORT_NUMBER = '+91 7439784235';
export const WHATSAPP_SUPPORT_MESSAGE = 'Hello FINVOYAGE Support, I need help with my account.';
export const WHATSAPP_SUPPORT_URL =
  'https://wa.me/917439784235?text=Hello%20FINVOYAGE%20Support%2C%20I%20need%20help%20with%20my%20account.';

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
