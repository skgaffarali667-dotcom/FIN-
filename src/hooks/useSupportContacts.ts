import { useCallback, useEffect, useMemo, useState } from 'react';
import { resolveSupportContacts, ResolvedSupportContacts } from '../lib/finvoyageDomainHelpers';
import {
  fetchSupportContacts,
  SUPPORT_CONTACTS_UPDATED_EVENT,
  SupportContactsSnapshot,
} from '../lib/supportContactsService';
import { getSupabase } from '../lib/supabase';

const REFRESH_INTERVAL_MS = 30000;

export function useSupportContacts(): {
  snapshot: SupportContactsSnapshot;
  contacts: ResolvedSupportContacts;
  isLoading: boolean;
  refresh: () => Promise<void>;
} {
  const [snapshot, setSnapshot] = useState<SupportContactsSnapshot>({
    support_whatsapp: '',
    support_phone: '',
    updated_at: null,
    isLiveDb: false,
    error: null,
  });
  const [isLoading, setIsLoading] = useState(true);

  const refresh = useCallback(async () => {
    const next = await fetchSupportContacts();
    setSnapshot(next);
    setIsLoading(false);
  }, []);

  useEffect(() => {
    let active = true;

    fetchSupportContacts().then(next => {
      if (!active) return;
      setSnapshot(next);
      setIsLoading(false);
    });

    // Listen for immediate same-tab saves from Admin Panel
    const handleLocalUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<SupportContactsSnapshot>).detail;
      if (detail && active) {
        setSnapshot(detail);
        setIsLoading(false);
      }
    };
    window.addEventListener(SUPPORT_CONTACTS_UPDATED_EVENT, handleLocalUpdate);

    // Subscribe to Supabase Realtime updates on public.app_settings
    const supabase = getSupabase();
    let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;
    if (supabase) {
      channel = supabase
        .channel('finvoyage-support-contacts')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'app_settings' },
          () => {
            if (active) void refresh();
          }
        )
        .subscribe();
    }

    // Safe periodic refresh fallback in case Realtime WebSocket drops
    const poll = window.setInterval(() => {
      if (!active || document.visibilityState === 'hidden') return;
      void refresh();
    }, REFRESH_INTERVAL_MS);

    return () => {
      active = false;
      window.removeEventListener(SUPPORT_CONTACTS_UPDATED_EVENT, handleLocalUpdate);
      window.clearInterval(poll);
      if (supabase && channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [refresh]);

  const contacts = useMemo(() => resolveSupportContacts(snapshot), [snapshot]);

  return { snapshot, contacts, isLoading, refresh };
}
