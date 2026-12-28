import React, { useState, useEffect, useMemo } from 'react';
import {
  Bell,
  Send,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  Search,
  Users,
  Smartphone,
  Clock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Info,
  X,
  ChevronDown,
  ChevronUp,
  Copy,
} from 'lucide-react';
import { AppNotification, SeatBooking, UserProfile, Winner } from '../../../types/finvoyage';
import {
  fetchFcmTokenStats,
  fetchNotificationDeliveries,
  fetchNotifications,
  inspectPostgrestOpenApiFull,
  NotificationDeliveryLog,
  retryNotificationDelivery,
  sendAppNotification,
} from '../../../lib/finvoyageService';

interface NotificationsSectionProps {
  users?: UserProfile[];
  seats?: SeatBooking[];
  winners?: Winner[];
}

type AudienceType = AppNotification['target_audience'];
type NotifType = NonNullable<AppNotification['notification_type']>;

const NOTIFICATION_TYPES: { value: NotifType; label: string; badgeClass: string }[] = [
  { value: 'general', label: 'General Announcement', badgeClass: 'bg-slate-100 text-slate-700' },
  { value: 'winner', label: 'Draw Winner Alert', badgeClass: 'bg-amber-100 text-amber-800' },
  { value: 'payment', label: 'Payment / Wallet Notice', badgeClass: 'bg-emerald-100 text-emerald-800' },
  { value: 'update', label: 'APK App Update', badgeClass: 'bg-blue-100 text-blue-800' },
  { value: 'promo', label: 'Offer / Campaign', badgeClass: 'bg-indigo-100 text-indigo-800' },
  { value: 'alert', label: 'Urgent System Alert', badgeClass: 'bg-rose-100 text-rose-800' },
];

export const NotificationsSection: React.FC<NotificationsSectionProps> = ({
  users = [],
  seats = [],
  winners = [],
}) => {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [notificationType, setNotificationType] = useState<NotifType>('general');
  const [target, setTarget] = useState<AudienceType>('all');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [scheduledAt, setScheduledAt] = useState('');
  const [userSearch, setUserSearch] = useState('');

  const [isSending, setIsSending] = useState(false);
  const [targetedPushSupported, setTargetedPushSupported] = useState<boolean>(false);
  const [selectedAudienceSupported, setSelectedAudienceSupported] = useState<boolean>(false);
  const [schemaVerified, setSchemaVerified] = useState<boolean>(false);
  const [sendResultBanner, setSendResultBanner] = useState<{
    status: string;
    message: string;
  } | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [showConfirmModal, setShowConfirmModal] = useState(false);

  const [fcmTokenStats, setFcmTokenStats] = useState<{
    activeCount: number;
    tableMissing: boolean;
    error: string | null;
    loaded: boolean;
  }>({ activeCount: 0, tableMissing: false, error: null, loaded: false });
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [expandedNotifId, setExpandedNotifId] = useState<string | null>(null);
  const [deliveryLogsById, setDeliveryLogsById] = useState<
    Record<string, { loading: boolean; logs: NotificationDeliveryLog[]; error: string | null }>
  >({});

  useEffect(() => {
    loadData();
    inspectPostgrestOpenApiFull().then(fullSchema => {
      if (!fullSchema.ok) {
        setSchemaVerified(false);
        setTargetedPushSupported(false);
        setSelectedAudienceSupported(false);
        return;
      }
      setSchemaVerified(true);
      const fuSchema = fullSchema.tables.find(t => t.name === 'users');
      const notifSchema = fullSchema.tables.find(t => t.name === 'notifications');
      const hasTargetRpcAndAuthCol = Boolean(
        fuSchema?.columns.includes('auth_user_id') &&
          fullSchema.rpcs.includes('get_notification_target_tokens')
      );
      const hasTargetUserIdsCol = Boolean(notifSchema?.columns.includes('target_user_ids'));
      setTargetedPushSupported(hasTargetRpcAndAuthCol);
      setSelectedAudienceSupported(hasTargetRpcAndAuthCol && hasTargetUserIdsCol);
    });

    const handleRealtime = (event: Event) => {
      const table = (event as CustomEvent<{ table?: string }>).detail?.table;
      if (table === 'notifications' || table === 'notification_deliveries') {
        loadData();
      }
    };
    window.addEventListener('finvoyage:realtime', handleRealtime);
    return () => window.removeEventListener('finvoyage:realtime', handleRealtime);
  }, []);

  const loadData = async () => {
    setIsLoading(true);
    const [res, tokenStats] = await Promise.all([
      fetchNotifications(),
      fetchFcmTokenStats(),
    ]);
    setNotifications(res.notifications);
    setLoadError(res.error);
    setFcmTokenStats({ ...tokenStats, loaded: true });
    setIsLoading(false);
  };

  const activeUsersCount = useMemo(
    () =>
      users.filter(u => !u.is_blocked && !u.is_deactivated && u.account_status !== 'inactive').length,
    [users]
  );

  const inactiveUsersCount = useMemo(
    () => users.filter(u => u.account_status === 'inactive').length,
    [users]
  );

  const activeBookedCount = useMemo(() => {
    const uniqueBookers = new Set(
      seats
        .filter(s => s.status === 'confirmed' || s.status === 'pending')
        .map(s => s.user_id || s.user_phone || String(s.seat_number))
    );
    return uniqueBookers.size;
  }, [seats]);

  const estimatedCount = useMemo(() => {
    switch (target) {
      case 'all':
        return users.length;
      case 'active_users':
        return activeUsersCount;
      case 'inactive_users':
        return inactiveUsersCount;
      case 'booked_users':
        return activeBookedCount;
      case 'winners':
        return winners.length;
      case 'selected':
        return selectedUserIds.length;
      default:
        return 0;
    }
  }, [target, users.length, activeUsersCount, inactiveUsersCount, activeBookedCount, winners.length, selectedUserIds.length]);

  const toggleUserId = (uid: string) => {
    setSelectedUserIds(prev =>
      prev.includes(uid) ? prev.filter(id => id !== uid) : [...prev, uid]
    );
  };

  const filteredUsers = useMemo(() => {
    if (!userSearch.trim()) return users;
    const q = userSearch.toLowerCase();
    return users.filter(
      u =>
        (u.full_name && u.full_name.toLowerCase().includes(q)) ||
        (u.phone && u.phone.toLowerCase().includes(q)) ||
        (u.email && u.email.toLowerCase().includes(q)) ||
        u.id.toLowerCase().includes(q)
    );
  }, [users, userSearch]);

  const selectedUsersList = useMemo(
    () => users.filter(u => selectedUserIds.includes(u.id)),
    [users, selectedUserIds]
  );

  const selectedUnlinkedCount = useMemo(
    () => selectedUsersList.filter(u => !u.auth_user_id).length,
    [selectedUsersList]
  );

  const authUserIdSchemaAvailable = useMemo(
    () => users.some(u => u.auth_user_id_available),
    [users]
  );

  const handleRequestSend = (e: React.FormEvent) => {
    e.preventDefault();
    setSendError(null);
    if (!title.trim() || !message.trim()) {
      setSendError('Notification title and message body are required.');
      return;
    }
    if (target !== 'all' && !targetedPushSupported) {
      setSendError(
        'Targeted push audiences require users.auth_user_id and get_notification_target_tokens() to be verified in Supabase.'
      );
      return;
    }
    if (target === 'selected' && !selectedAudienceSupported) {
      setSendError(
        'Per-user targeting requires notifications.target_user_ids to be deployed in Supabase.'
      );
      return;
    }
    if (target === 'selected' && selectedUserIds.length === 0) {
      setSendError('Please select at least one recipient user.');
      return;
    }
    setShowConfirmModal(true);
  };

  const handleConfirmSend = async () => {
    setShowConfirmModal(false);
    setIsSending(true);
    setSendResultBanner(null);
    setSendError(null);

    try {
      const saved = await sendAppNotification(title, message, target, {
        targetUserIds: target === 'selected' ? selectedUserIds : undefined,
        estimatedRecipientCount: estimatedCount,
        notificationType,
      });

      const status = saved.delivery_status || 'queued';
      setSendResultBanner({
        status,
        message:
          status === 'sent'
            ? `Push broadcast saved to public.notifications and dispatched via FCM (${saved.delivery_count ?? 0} device(s)).`
            : status === 'partial'
            ? `Saved to public.notifications with partial FCM delivery (${saved.delivery_count ?? 0} sent, ${saved.failed_count ?? 0} failed). ${saved.failed_reason || ''}`.trim()
            : status === 'failed'
            ? `Saved to public.notifications, but FCM delivery failed: ${saved.failed_reason || 'FCM delivery error.'}`
            : `Saved to public.notifications as Queued (In-App Feed Only — FCM Not Sent${saved.failed_reason ? `: ${saved.failed_reason}` : ''}).`,
      });

      setTitle('');
      setMessage('');
      setSelectedUserIds([]);
      setScheduledAt('');
      await loadData();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSending(false);
    }
  };

  const handleResend = (notif: AppNotification) => {
    setTitle(notif.title);
    setMessage(notif.message);
    setNotificationType(notif.notification_type || 'general');
    setTarget(notif.target_audience || 'all');
    if (notif.target_audience === 'selected' && Array.isArray(notif.target_user_ids)) {
      setSelectedUserIds(notif.target_user_ids);
    }
    setScheduledAt('');
    setSendError(null);
    setSendResultBanner(null);
  };

  const handleRetryFailed = async (notifId: string) => {
    setRetryingId(notifId);
    setSendError(null);
    setSendResultBanner(null);
    try {
      const res = await retryNotificationDelivery(notifId);
      setSendResultBanner({
        status: res.ok ? 'sent' : res.delivery_status === 'partial' ? 'partial' : 'failed',
        message: res.message,
      });
      await loadData();
      if (expandedNotifId === notifId) {
        const logRes = await fetchNotificationDeliveries(notifId);
        setDeliveryLogsById(prev => ({
          ...prev,
          [notifId]: { loading: false, logs: logRes.deliveries, error: logRes.error },
        }));
      }
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setRetryingId(null);
    }
  };

  const handleToggleDeliveryLogs = async (notifId: string) => {
    if (expandedNotifId === notifId) {
      setExpandedNotifId(null);
      return;
    }
    setExpandedNotifId(notifId);
    setDeliveryLogsById(prev => ({
      ...prev,
      [notifId]: { loading: true, logs: prev[notifId]?.logs || [], error: null },
    }));
    const res = await fetchNotificationDeliveries(notifId);
    setDeliveryLogsById(prev => ({
      ...prev,
      [notifId]: { loading: false, logs: res.deliveries, error: res.error },
    }));
  };

  const getDeliveryBadge = (notif: AppNotification) => {
    const st = notif.delivery_status || 'queued';
    if (st === 'sent') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold text-[10px]">
          <CheckCircle2 className="w-3 h-3" />
          Sent (FCM)
        </span>
      );
    }
    if (st === 'partial') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 font-bold text-[10px]">
          <AlertTriangle className="w-3 h-3" />
          Partial ({notif.failed_count ?? 0} failed)
        </span>
      );
    }
    if (st === 'failed') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-bold text-[10px]">
          <ShieldAlert className="w-3 h-3" />
          Failed
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-bold text-[10px]">
        <Clock className="w-3 h-3" />
        Queued (Realtime)
      </span>
    );
  };

  const activeTypeMeta =
    NOTIFICATION_TYPES.find(t => t.value === notificationType) || NOTIFICATION_TYPES[0];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Bell className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-bold text-slate-900">Push Notifications &amp; Broadcasts</h2>
          </div>
          <p className="text-xs text-slate-500">
            Compose targeted announcements written directly to{' '}
            <code className="font-mono text-slate-700">public.notifications</code> for the FINVOYAGE Android APK.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {fcmTokenStats.loaded && (
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-[11px] font-bold rounded-xl border ${
                fcmTokenStats.tableMissing || fcmTokenStats.error
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : fcmTokenStats.activeCount > 0
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
              title={fcmTokenStats.error || 'Active registered Android FCM device tokens'}
            >
              <Smartphone className="w-3.5 h-3.5" />
              {fcmTokenStats.tableMissing
                ? 'FCM table missing'
                : fcmTokenStats.error
                ? 'FCM tokens unavailable'
                : `${fcmTokenStats.activeCount} active FCM device(s)`}
            </span>
          )}
          <button
            onClick={loadData}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh History</span>
          </button>
        </div>
      </div>

      {/* Honest Push vs SMS Separation Notice */}
      <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl text-xs text-slate-700 flex items-start gap-3">
        <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
        <div>
          <span className="font-bold text-slate-900">Channel Honesty — Push vs SMS:</span>{' '}
          <span>
            SMS broadcasts are disabled until a server-side SMS gateway Edge Function is configured; push broadcasts never fake SMS delivery. Records saved here stream live to the APK via Supabase Realtime (<code className="font-mono">queued</code>) and invoke <code className="font-mono">send-fcm-broadcast</code> when deployed (<code className="font-mono">sent</code>).
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Composer + Mobile Preview */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
            <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider mb-4">
              Compose Push Broadcast
            </h3>

            {sendResultBanner && (
              <div
                className={`mb-4 p-3 border rounded-xl text-xs flex items-start gap-2 ${
                  sendResultBanner.status === 'sent'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : sendResultBanner.status === 'failed'
                    ? 'bg-rose-50 border-rose-200 text-rose-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                {sendResultBanner.status === 'sent' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      sendResultBanner.status === 'failed' ? 'text-rose-600' : 'text-amber-600'
                    }`}
                  />
                )}
                <span>{sendResultBanner.message}</span>
              </div>
            )}

            {sendError && (
              <div className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{sendError}</span>
              </div>
            )}

            <form onSubmit={handleRequestSend} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Notification Type</label>
                  <select
                    value={notificationType}
                    onChange={e => setNotificationType(e.target.value as NotifType)}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    {NOTIFICATION_TYPES.map(t => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">
                    Schedule (Server Scheduler Pending)
                  </label>
                  <input
                    type="datetime-local"
                    disabled
                    value=""
                    onChange={() => setScheduledAt('')}
                    className="w-full px-3 py-2 text-xs bg-slate-100 border border-slate-200 rounded-lg text-slate-400 cursor-not-allowed"
                    title="Scheduled dispatch requires a server-side cron/scheduler"
                  />
                  <span className="text-[10px] text-amber-700 block mt-1">
                    Scheduled delivery disabled until scheduler is deployed (immediate send only).
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Target Audience</label>
                <select
                  value={target}
                  onChange={e => setTarget(e.target.value as AudienceType)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="all">
                    All Registered APK Users ({users.length} accounts)
                  </option>
                  <option value="active_users">
                    Active Users Only ({activeUsersCount} accounts)
                  </option>
                  <option value="inactive_users">
                    Inactive 30d+ Users ({inactiveUsersCount} accounts)
                  </option>
                  <option value="booked_users">
                    Seat Bookers ({activeBookedCount} unique bookers)
                  </option>
                  <option value="winners">
                    Declared Winners ({winners.length} records)
                  </option>
                  <option value="selected">
                    Selected Specific Users ({selectedUserIds.length} chosen)
                  </option>
                </select>
                {target !== 'all' && (!schemaVerified || !targetedPushSupported) && (
                  <p className="mt-1.5 p-2 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-900">
                    {!schemaVerified ? (
                      <>
                        Live Supabase schema could not be verified, so targeted audiences are disabled fail-closed. Switch to &ldquo;All Registered APK Users&rdquo; to broadcast.
                      </>
                    ) : (
                      <>
                        Targeted audiences are unavailable until <code className="font-mono">users.auth_user_id</code> and{' '}
                        <code className="font-mono">get_notification_target_tokens()</code> are deployed in Supabase. Switch to &ldquo;All Registered APK Users&rdquo; to broadcast.
                      </>
                    )}
                  </p>
                )}
                {target === 'selected' && schemaVerified && targetedPushSupported && !selectedAudienceSupported && (
                  <p className="mt-1.5 p-2 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-900">
                    Selected-user targeting is disabled until <code className="font-mono">public.notifications.target_user_ids</code> is deployed in Supabase.
                  </p>
                )}
              </div>

              {target === 'selected' && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-slate-600">
                    <span className="font-semibold">
                      {selectedUserIds.length} user(s) selected
                    </span>
                    {selectedUserIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedUserIds([])}
                        className="text-blue-600 hover:underline font-semibold cursor-pointer"
                      >
                        Clear selection
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="Filter users by name, phone, or ID..."
                      value={userSearch}
                      onChange={e => setUserSearch(e.target.value)}
                      className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                    />
                  </div>
                  <div className="max-h-36 overflow-y-auto space-y-1">
                    {filteredUsers.length === 0 ? (
                      <p className="text-[11px] text-slate-400 py-2 text-center">No matching users.</p>
                    ) : (
                      filteredUsers.slice(0, 60).map(u => {
                        const isLegacyUnlinked = !u.auth_user_id;
                        return (
                          <label
                            key={u.id}
                            className="flex items-center gap-2 p-1.5 rounded hover:bg-white cursor-pointer text-xs"
                          >
                            <input
                              type="checkbox"
                              checked={selectedUserIds.includes(u.id)}
                              onChange={() => toggleUserId(u.id)}
                              className="rounded text-blue-600"
                            />
                            <span className="font-semibold text-slate-800 truncate">
                              {u.full_name || 'User'}
                            </span>
                            {isLegacyUnlinked && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-semibold shrink-0">
                                {authUserIdSchemaAvailable ? 'No auth_user_id (Legacy)' : 'Unlinked'}
                              </span>
                            )}
                            <span className="text-[10px] font-mono text-slate-500 ml-auto shrink-0">
                              {u.phone || u.id.slice(0, 8)}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                  {filteredUsers.length > 60 && (
                    <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      Showing first 60 of {filteredUsers.length} matching users. Refine your search above to locate and select users beyond 60.
                    </p>
                  )}
                  {selectedUnlinkedCount > 0 && (
                    <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      <strong>{selectedUnlinkedCount}</strong> selected user(s) have no <code className="font-mono">auth_user_id</code> (legacy unlinked APK account) and will not receive RLS-scoped targeted notifications or FCM pushes until linked.
                    </p>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Notification Title</label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  placeholder="e.g. Monthly Draw Result Published"
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Message Body</label>
                <textarea
                  rows={4}
                  required
                  maxLength={320}
                  placeholder="Write message displayed in the Android notification shade..."
                  value={message}
                  onChange={e => setMessage(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
                />
                <div className="flex justify-between text-[10px] text-slate-400 mt-1">
                  <span>Target audience size: {estimatedCount}</span>
                  <span>{message.length}/320</span>
                </div>
              </div>

              <button
                type="submit"
                disabled={
                  isSending ||
                  (target !== 'all' && !targetedPushSupported) ||
                  (target === 'selected' && !selectedAudienceSupported)
                }
                className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-sm transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSending ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Publishing to Supabase...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>Review &amp; Send Broadcast</span>
                  </>
                )}
              </button>
            </form>
          </div>

          {/* Live Android Notification Shade Preview */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                <Smartphone className="w-4 h-4 text-blue-600" />
                Live Mobile Push Preview
              </span>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${activeTypeMeta.badgeClass}`}>
                {activeTypeMeta.label}
              </span>
            </div>

            <div className="bg-slate-900 rounded-2xl p-4 text-white space-y-2 border border-slate-800">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <div className="flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded bg-blue-600 inline-flex items-center justify-center font-bold text-white text-[9px]">
                    F
                  </span>
                  <span className="font-semibold text-slate-200">FINVOYAGE</span>
                </div>
                <span>{scheduledAt ? new Date(scheduledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'now'}</span>
              </div>
              <p className="text-xs font-bold text-white leading-snug">
                {title.trim() || 'Notification Title Preview'}
              </p>
              <p className="text-[11px] text-slate-300 leading-relaxed break-words">
                {message.trim() || 'Your Android notification body text appears here before sending.'}
              </p>
            </div>
          </div>
        </div>

        {/* History / Delivery Logs */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
              Broadcast History ({notifications.length})
            </h3>
          </div>

          {loadError && (
            <div className="mb-4 p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span className="font-mono text-[11px]">{loadError}</span>
            </div>
          )}

          {isLoading ? (
            <div className="py-12 text-center text-slate-400 text-xs">
              <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
              Loading broadcast logs...
            </div>
          ) : notifications.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-xs">
              <Users className="w-7 h-7 text-slate-300 mx-auto mb-2" />
              No notifications recorded in <code className="font-mono">public.notifications</code>.
            </div>
          ) : (
            <div className="space-y-3 max-h-[680px] overflow-y-auto pr-1">
              {notifications.map(notif => (
                <div
                  key={notif.id}
                  className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-2"
                >
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="font-bold text-slate-900 text-sm">{notif.title}</h4>
                      {notif.notification_type && (
                        <span className="px-2 py-0.5 rounded bg-slate-200/80 text-slate-700 font-semibold text-[10px] uppercase">
                          {notif.notification_type}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {getDeliveryBadge(notif)}
                      <span className="font-mono text-slate-700 bg-white border border-slate-200 px-2 py-0.5 rounded font-bold text-[10px]">
                        {notif.delivery_status === 'sent' || notif.delivery_status === 'partial'
                          ? `${notif.delivery_count ?? 0} FCM sent`
                          : '0 FCM sent'}
                      </span>
                    </div>
                  </div>

                  <p className="text-slate-600 leading-relaxed">{notif.message}</p>

                  {notif.failed_reason && (
                    <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded px-2.5 py-1 font-mono">
                      Delivery note: {notif.failed_reason}
                    </p>
                  )}

                  <div className="flex items-center justify-between text-[11px] text-slate-500 pt-2 border-t border-slate-200/70 gap-2 flex-wrap">
                    <span>
                      Audience: <strong className="font-mono">{notif.target_audience}</strong> · By:{' '}
                      <span className="font-mono">{notif.sent_by}</span>
                    </span>
                    <div className="flex items-center gap-2 flex-wrap">
                      {notif.scheduled_at && (
                        <span className="text-blue-700 font-mono text-[10px]">
                          Scheduled: {new Date(notif.scheduled_at).toLocaleString()}
                        </span>
                      )}
                      <span>{new Date(notif.sent_at).toLocaleString()}</span>
                      {(notif.delivery_status === 'failed' ||
                        notif.delivery_status === 'partial' ||
                        notif.delivery_status === 'queued') && (
                        <button
                          type="button"
                          disabled={retryingId === notif.id}
                          onClick={() => handleRetryFailed(notif.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-amber-800 bg-amber-100 hover:bg-amber-200 rounded cursor-pointer disabled:opacity-60"
                          title="Retry sending only to unsent/failed devices without duplicating the notification"
                        >
                          {retryingId === notif.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3 h-3" />
                          )}
                          Retry Failed
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleToggleDeliveryLogs(notif.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-slate-700 bg-slate-200/80 hover:bg-slate-300/70 rounded cursor-pointer"
                        title="Inspect per-device delivery status and errors"
                      >
                        {expandedNotifId === notif.id ? (
                          <ChevronUp className="w-3 h-3" />
                        ) : (
                          <ChevronDown className="w-3 h-3" />
                        )}
                        Logs
                      </button>
                      <button
                        type="button"
                        onClick={() => handleResend(notif)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded cursor-pointer"
                        title="Copy title and message into composer"
                      >
                        <Copy className="w-3 h-3" />
                        Copy to Composer
                      </button>
                    </div>
                  </div>

                  {expandedNotifId === notif.id && (
                    <div className="mt-2 pt-2 border-t border-slate-200/80">
                      {deliveryLogsById[notif.id]?.loading ? (
                        <div className="text-[11px] text-slate-500 flex items-center gap-1.5 py-1">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Loading per-device delivery logs...
                        </div>
                      ) : deliveryLogsById[notif.id]?.error ? (
                        <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 font-mono">
                          {deliveryLogsById[notif.id].error}
                        </p>
                      ) : (deliveryLogsById[notif.id]?.logs || []).length === 0 ? (
                        <p className="text-[11px] text-slate-500 py-1">
                          No device delivery attempts recorded in <code className="font-mono">public.notification_deliveries</code> yet.
                        </p>
                      ) : (
                        <div className="space-y-1.5 max-h-40 overflow-y-auto">
                          {deliveryLogsById[notif.id].logs.map(log => (
                            <div
                              key={log.id}
                              className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 bg-white border border-slate-200 rounded px-2.5 py-1.5 text-[10px]"
                            >
                              <div className="flex items-center gap-2">
                                <span
                                  className={`font-bold uppercase ${
                                    log.status === 'sent' ? 'text-emerald-700' : 'text-rose-700'
                                  }`}
                                >
                                  {log.status}
                                </span>
                                <span className="font-mono text-slate-600">
                                  User: {log.user_id.slice(0, 8)}…
                                </span>
                              </div>
                              <div className="font-mono text-slate-500 truncate max-w-xs">
                                {log.error_message || log.fcm_message_id || (log.sent_at ? new Date(log.sent_at).toLocaleString() : '—')}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900">Confirm Push Broadcast</h3>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-slate-600 space-y-2">
              <p>
                Publish notification <strong className="text-slate-900">"{title}"</strong> to{' '}
                <strong className="font-mono text-blue-700">{target}</strong> ({estimatedCount}{' '}
                estimated recipients)?
              </p>
              {scheduledAt && (
                <p className="text-[11px] font-mono text-amber-700 bg-amber-50 p-2 rounded-lg">
                  Scheduled timestamp: {new Date(scheduledAt).toLocaleString()}
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmSend}
                className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
              >
                Confirm &amp; Broadcast
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
