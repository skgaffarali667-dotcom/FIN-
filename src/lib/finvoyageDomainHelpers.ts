import {
  AppNotification,
  AppSettings,
  ReferralRecord,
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
