import {
  resolveSupportContacts,
  ResolvedSupportContacts,
} from './finvoyageDomainHelpers';
import { getSupabase, isNetworkOnline, assertOnline } from './supabase';
import { requireSuperAdmin } from './authService';
import { getExposedTableInfo, isRpcAvailableInOpenApi, logAdminActivity } from './finvoyageService';

export interface SupportContactsSnapshot {
  support_whatsapp: string;
  support_phone: string;
  updated_at: string | null;
  isLiveDb: boolean;
  error: string | null;
}

export const SUPPORT_CONTACTS_UPDATED_EVENT = 'finvoyage:support-contacts-updated';

const EMPTY_SNAPSHOT: SupportContactsSnapshot = {
  support_whatsapp: '',
  support_phone: '',
  updated_at: null,
  isLiveDb: false,
  error: null,
};

export function emitSupportContactsUpdated(snapshot: SupportContactsSnapshot): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(SUPPORT_CONTACTS_UPDATED_EVENT, { detail: snapshot })
    );
  }
}

/**
 * Fetches dynamic support contact settings from Supabase public.app_settings
 * (with read-only get_support_contacts() RPC fallback when available).
 * Never returns hardcoded phone numbers.
 */
export async function fetchSupportContacts(): Promise<SupportContactsSnapshot> {
  const supabase = getSupabase();
  if (!supabase || !isNetworkOnline()) {
    return {
      ...EMPTY_SNAPSHOT,
      error: !supabase ? 'Supabase client not configured.' : 'Offline',
    };
  }

  // 1. Prefer direct read from public.app_settings (only support columns)
  try {
    const { data, error } = await supabase
      .from('app_settings')
      .select('support_whatsapp, support_phone, updated_at')
      .order('id', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (!error) {
      return {
        support_whatsapp: String(data?.support_whatsapp ?? '').trim(),
        support_phone: String(data?.support_phone ?? '').trim(),
        updated_at: data?.updated_at ? String(data.updated_at) : null,
        isLiveDb: true,
        error: null,
      };
    }

    const code = String(error.code || '').toUpperCase();
    const msg = String(error.message || '');
    const tableMissing =
      code === 'PGRST205' ||
      code === '42P01' ||
      msg.toLowerCase().includes('schema cache') ||
      msg.toLowerCase().includes('does not exist');

    if (!tableMissing) {
      return { ...EMPTY_SNAPSHOT, error: msg };
    }
  } catch (err: unknown) {
    // Fall through to RPC check
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg) return { ...EMPTY_SNAPSHOT, error: 'Failed loading support contacts.' };
  }

  // 2. Fallback read-only RPC get_support_contacts() if deployed
  try {
    const rpcAvailable = await isRpcAvailableInOpenApi('get_support_contacts');
    if (rpcAvailable !== false) {
      const { data: rpcData, error: rpcErr } = await supabase.rpc('get_support_contacts');
      if (!rpcErr && rpcData && typeof rpcData === 'object') {
        const row = rpcData as Record<string, unknown>;
        return {
          support_whatsapp: String(row.support_whatsapp ?? '').trim(),
          support_phone: String(row.support_phone ?? '').trim(),
          updated_at: row.updated_at ? String(row.updated_at) : null,
          isLiveDb: true,
          error: null,
        };
      }
    }
  } catch {
    // Ignore RPC unavailability
  }

  return {
    ...EMPTY_SNAPSHOT,
    isLiveDb: false,
    error: 'public.app_settings is not provisioned in Supabase yet.',
  };
}

/**
 * Updates ONLY support_whatsapp and support_phone in public.app_settings
 * without modifying any unrelated settings (seat_price, draw_date, limits, maintenance).
 * Both fields are completely optional and may be saved empty.
 * Restricted strictly to Super Admin.
 */
export async function saveSupportContactsOnly(input: {
  support_whatsapp?: string;
  support_phone?: string;
}): Promise<SupportContactsSnapshot> {
  requireSuperAdmin();
  assertOnline('Updating support contact settings');

  const supabase = getSupabase();
  if (!supabase) {
    throw new Error('Supabase client is not connected.');
  }

  const cleanWhatsapp = String(input.support_whatsapp ?? '').trim();
  const cleanPhone = String(input.support_phone ?? '').trim();
  const nowIso = new Date().toISOString();

  // 1. Prefer hardened Super Admin RPC update_support_contacts if deployed
  const rpcExists = await isRpcAvailableInOpenApi('update_support_contacts');
  if (rpcExists === true) {
    const { data: rpcRes, error: rpcErr } = await supabase.rpc('update_support_contacts', {
      p_support_whatsapp: cleanWhatsapp,
      p_support_phone: cleanPhone,
    });
    if (rpcErr) {
      throw new Error(`Failed saving support contacts: ${rpcErr.message}`);
    }
    const row = (rpcRes && typeof rpcRes === 'object' ? rpcRes : {}) as Record<string, unknown>;
    const snapshot: SupportContactsSnapshot = {
      support_whatsapp: String(row.support_whatsapp ?? cleanWhatsapp).trim(),
      support_phone: String(row.support_phone ?? cleanPhone).trim(),
      updated_at: String(row.updated_at ?? nowIso),
      isLiveDb: true,
      error: null,
    };
    await logAdminActivity({
      action: 'update_support_contacts',
      module: 'settings',
      targetId: 'app_settings',
      details: `Updated support contacts (WhatsApp: ${cleanWhatsapp ? 'set' : 'cleared'}, Helpline: ${cleanPhone ? 'set' : 'cleared'})`,
      afterData: {
        support_whatsapp: snapshot.support_whatsapp,
        support_phone: snapshot.support_phone,
      },
    });
    emitSupportContactsUpdated(snapshot);
    return snapshot;
  }

  // 2. Fallback: targeted UPDATE on the existing public.app_settings row (never overwrites other fields)
  const tableInfo = await getExposedTableInfo('app_settings');
  if (tableInfo.checked && !tableInfo.exists) {
    throw new Error(
      'public.app_settings does not exist in Supabase yet. Run Migration 17 in Supabase SQL Editor first.'
    );
  }

  const { data: existingRow, error: readErr } = await supabase
    .from('app_settings')
    .select('id, support_whatsapp, support_phone')
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (readErr) {
    throw new Error(`Cannot read public.app_settings: ${readErr.message}`);
  }
  if (!existingRow?.id && existingRow?.id !== 0) {
    throw new Error(
      'No settings row exists in public.app_settings yet. Run Migration 17 SQL to seed the singleton settings row safely.'
    );
  }

  const patch: Record<string, unknown> = {
    support_whatsapp: cleanWhatsapp,
    support_phone: cleanPhone,
  };
  if (!tableInfo.checked || tableInfo.columns.includes('updated_at')) {
    patch.updated_at = nowIso;
  }

  const { data: updatedRow, error: updateErr } = await supabase
    .from('app_settings')
    .update(patch)
    .eq('id', existingRow.id)
    .select('support_whatsapp, support_phone, updated_at')
    .maybeSingle();

  if (updateErr) {
    throw new Error(`Failed saving support contacts to public.app_settings: ${updateErr.message}`);
  }

  const snapshot: SupportContactsSnapshot = {
    support_whatsapp: String(updatedRow?.support_whatsapp ?? cleanWhatsapp).trim(),
    support_phone: String(updatedRow?.support_phone ?? cleanPhone).trim(),
    updated_at: updatedRow?.updated_at ? String(updatedRow.updated_at) : nowIso,
    isLiveDb: true,
    error: null,
  };

  await logAdminActivity({
    action: 'update_support_contacts',
    module: 'settings',
    targetId: String(existingRow.id),
    details: `Updated support contacts (WhatsApp: ${cleanWhatsapp ? 'set' : 'cleared'}, Helpline: ${cleanPhone ? 'set' : 'cleared'})`,
    beforeData: {
      support_whatsapp: existingRow.support_whatsapp ?? '',
      support_phone: existingRow.support_phone ?? '',
    },
    afterData: {
      support_whatsapp: snapshot.support_whatsapp,
      support_phone: snapshot.support_phone,
    },
  });

  emitSupportContactsUpdated(snapshot);
  return snapshot;
}

/**
 * Helper to derive resolved UI contact data from a snapshot.
 */
export function resolveContactsFromSnapshot(
  snapshot: SupportContactsSnapshot | null | undefined
): ResolvedSupportContacts {
  return resolveSupportContacts(snapshot);
}
