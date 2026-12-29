import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  LayoutDashboard,
  Users,
  Layers,
  Trophy,
  ArrowDownLeft,
  ArrowUpRight,
  Wallet,
  QrCode,
  Megaphone,
  Share2,
  Bell,
  Headphones,
  Settings,
  Download,
  Database,
  LogOut,
  ShieldCheck,
  Shield,
  UserCog,
  BarChart3,
  History,
  ArrowLeft,
  RefreshCw,
  Radio,
  Lock,
  Smartphone,
  IndianRupee,
  TrendingUp,
} from 'lucide-react';
import { AppRelease } from '../../types/release';
import {
  AdminPermissionKey,
  AuthenticatedAdminContext,
  UserProfile,
  SeatBooking,
  Winner,
  PaymentTransaction,
  FeatureQueryResult,
} from '../../types/finvoyage';
import {
  fetchUsersWithDiagnostics,
  fetchSeatsWithDiagnostics,
  fetchWinnersWithDiagnostics,
  fetchPaymentsWithDiagnostics,
  fetchOnlineUserPresenceSnapshot,
  deriveUserActivityState,
  inspectPostgrestOpenApiFull,
} from '../../lib/finvoyageService';
import {
  getActiveAdminContext,
  hasAdminPermission,
  hasSupabaseJwtSession,
} from '../../lib/authService';
import { enrichTransactionsWithUsers } from '../../lib/finvoyageDomainHelpers';
import { getSupabase } from '../../lib/supabase';

// Section Components
import { DashboardSection } from './sections/DashboardSection';
import { LiveUsersSection } from './sections/LiveUsersSection';
import { SeatsBookingSection } from './sections/SeatsBookingSection';
import { WinnerManagementSection } from './sections/WinnerManagementSection';
import { PaymentsDepositsSection } from './sections/PaymentsDepositsSection';
import { WithdrawalsSection } from './sections/WithdrawalsSection';
import { WalletManagementSection } from './sections/WalletManagementSection';
import { QrUpiManagementSection } from './sections/QrUpiManagementSection';
import { CampaignsSection } from './sections/CampaignsSection';
import { ReferralManagementSection } from './sections/ReferralManagementSection';
import { NotificationsSection } from './sections/NotificationsSection';
import { HelpDeskSection } from './sections/HelpDeskSection';
import { AppSettingsSection } from './sections/AppSettingsSection';
import { ApkVersionManagementSection } from './sections/ApkVersionManagementSection';
import { AdminManagementSection } from './sections/AdminManagementSection';
import { ReportsSection } from './sections/ReportsSection';
import { ActivityLogsSection } from './sections/ActivityLogsSection';
import { LiveMarketControlSection } from './sections/LiveMarketControlSection';
import { SupabaseSetupTab } from './SupabaseSetupTab';
import { AdminSecurityModal } from './AdminSecurityModal';
import finvoyageLogo from '../../assets/images/finvoyage_logo_1793988190637.jpg';

interface AdminDashboardProps {
  adminEmail: string;
  adminContext?: AuthenticatedAdminContext | null;
  releases: AppRelease[];
  releasesError?: string | null;
  onRefreshReleases: () => void;
  onLogout: () => void;
  onReturnToPublic: () => void;
}

type AdminTab =
  | 'dashboard'
  | 'users'
  | 'bookings'
  | 'winners'
  | 'payments'
  | 'withdrawals'
  | 'wallet'
  | 'qr_upi'
  | 'campaigns'
  | 'referrals'
  | 'referral_commissions'
  | 'notifications'
  | 'helpdesk'
  | 'reports'
  | 'admin_management'
  | 'live_market_control'
  | 'activity_logs'
  | 'settings'
  | 'apk_version_management'
  | 'apk_releases'
  | 'apk_upload'
  | 'supabase';

interface NavItem {
  id: AdminTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  requiredPermission?: AdminPermissionKey;
  superAdminOnly?: boolean;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  adminEmail,
  adminContext,
  releases,
  releasesError,
  onRefreshReleases,
  onLogout,
  onReturnToPublic,
}) => {
  const effectiveContext = adminContext || getActiveAdminContext();
  const isSuperAdmin = effectiveContext?.role === 'super_admin';

  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [seats, setSeats] = useState<SeatBooking[]>([]);
  const [winners, setWinners] = useState<Winner[]>([]);
  const [transactions, setTransactions] = useState<PaymentTransaction[]>([]);
  const [usersDiagnostic, setUsersDiagnostic] = useState<FeatureQueryResult<UserProfile[]> | null>(null);
  const [seatsDiagnostic, setSeatsDiagnostic] = useState<FeatureQueryResult<SeatBooking[]> | null>(null);
  const [winnersDiagnostic, setWinnersDiagnostic] = useState<FeatureQueryResult<Winner[]> | null>(null);
  const [paymentsDiagnostic, setPaymentsDiagnostic] = useState<FeatureQueryResult<PaymentTransaction[]> | null>(null);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isRealtimeActive, setIsRealtimeActive] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [hasSupabaseJwt, setHasSupabaseJwt] = useState<boolean>(true);
  const [presenceNote, setPresenceNote] = useState<string | null>(null);
  const [showSecurityModal, setShowSecurityModal] = useState<boolean>(false);
  const usersRef = useRef<UserProfile[]>([]);

  useEffect(() => {
    let isMounted = true;
    let channel: any = null;
    let presenceInterval: number | null = null;
    let usersFallbackInterval: number | null = null;

    loadAllOperationalData();

    const supabase = getSupabase();

    // Only subscribe Realtime listeners to verified base tables in the live OpenAPI schema.
    if (supabase) {
      Promise.all([inspectPostgrestOpenApiFull(), hasSupabaseJwtSession()]).then(
        ([fullSchema, jwtValid]) => {
          if (!isMounted) return;
          setHasSupabaseJwt(jwtValid);

          const exposed = new Set(fullSchema.tables.map(t => t.name));
          const hasTable = (name: string) => !fullSchema.ok || exposed.has(name);

          // Postgres Realtime does not stream events from views.
          // Never subscribe to public.users; watch the base table public.fundora_users
          // strictly for authenticated Super Admin sessions.
          const bookingsWatch = ['fundora_bookings'].filter(hasTable);
          const usersWatch =
            isSuperAdmin && jwtValid && fullSchema.ok && exposed.has('fundora_users')
              ? ['fundora_users']
              : [];
          const winnersWatch = ['fundora_winners'].filter(hasTable);
          const paymentsWatch = Array.from(
            new Set(
              ['payment_requests', 'fundora_withdrawals', 'fundora_bookings'].filter(hasTable)
            )
          );
          const releasesWatch = hasTable('app_releases');
          const secondaryWatch = [
            'notifications',
            'support_tickets',
            'referrals',
            'referral_commissions',
            'referral_commission_settings',
            'campaigns',
            'wallet_transactions',
            'payment_settings',
            'app_settings',
            'admin_users',
            'market_sessions',
          ].filter(hasTable);

          const startSafeUsersPolling = () => {
            if (usersFallbackInterval !== null || !isSuperAdmin || !jwtValid) return;
            usersFallbackInterval = window.setInterval(() => {
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
              fetchUsersWithDiagnostics().then(res => {
                if (!isMounted) return;
                usersRef.current = res.data;
                setUsersDiagnostic(res);
                setUsers(res.data);
                setTransactions(prev => enrichTransactionsWithUsers(prev, res.data));
                setLastSyncedAt(new Date().toISOString());
              });
            }, 60000);
          };

          if (usersWatch.length === 0) {
            startSafeUsersPolling();
          }

          if (
            bookingsWatch.length === 0 &&
            usersWatch.length === 0 &&
            winnersWatch.length === 0 &&
            paymentsWatch.length === 0 &&
            secondaryWatch.length === 0 &&
            !releasesWatch
          ) {
            setIsRealtimeActive(false);
            return;
          }

          const emitRealtimeTable = (table: string) => {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('finvoyage:realtime', { detail: { table } }));
            }
          };

          try {
            let builder = supabase.channel('finvoyage-admin-sync');
            for (const tbl of bookingsWatch) {
              builder = builder.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, () => {
                fetchSeatsWithDiagnostics().then(res => {
                  if (!isMounted) return;
                  setSeatsDiagnostic(res);
                  setSeats(res.data);
                  setLastSyncedAt(new Date().toISOString());
                  emitRealtimeTable(tbl);
                });
              });
            }
            for (const tbl of usersWatch) {
              builder = builder.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, () => {
                // Never consume raw base-table payloads (may contain password_hash).
                // Always refresh safely through fetchUsersWithDiagnostics() on public.users.
                fetchUsersWithDiagnostics().then(res => {
                  if (!isMounted) return;
                  usersRef.current = res.data;
                  setUsersDiagnostic(res);
                  setUsers(res.data);
                  setTransactions(prev => enrichTransactionsWithUsers(prev, res.data));
                  setLastSyncedAt(new Date().toISOString());
                  emitRealtimeTable(tbl);
                });
              });
            }
            for (const tbl of winnersWatch) {
              builder = builder.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, () => {
                fetchWinnersWithDiagnostics().then(res => {
                  if (!isMounted) return;
                  setWinnersDiagnostic(res);
                  setWinners(res.data);
                  setLastSyncedAt(new Date().toISOString());
                  emitRealtimeTable(tbl);
                });
              });
            }
            for (const tbl of paymentsWatch) {
              builder = builder.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, () => {
                fetchPaymentsWithDiagnostics().then(res => {
                  if (!isMounted) return;
                  const enriched = enrichTransactionsWithUsers(res.data, usersRef.current);
                  setPaymentsDiagnostic({ ...res, data: enriched });
                  setTransactions(enriched);
                  setLastSyncedAt(new Date().toISOString());
                  emitRealtimeTable(tbl);
                });
              });
            }
            for (const tbl of secondaryWatch) {
              builder = builder.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, () => {
                if (!isMounted) return;
                setLastSyncedAt(new Date().toISOString());
                emitRealtimeTable(tbl);
              });
            }
            if (releasesWatch) {
              builder = builder.on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'app_releases' },
                () => {
                  onRefreshReleases();
                  setLastSyncedAt(new Date().toISOString());
                  emitRealtimeTable('app_releases');
                }
              );
            }

            channel = builder.subscribe((status: string) => {
              if (!isMounted) return;
              const subscribed = status === 'SUBSCRIBED';
              setIsRealtimeActive(subscribed);
              if (!subscribed && (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED')) {
                startSafeUsersPolling();
              }
            });
          } catch (err) {
            console.warn('Realtime subscription error:', err);
            startSafeUsersPolling();
          }
        }
      );
    } else {
      hasSupabaseJwtSession().then(valid => {
        if (isMounted) setHasSupabaseJwt(valid);
      });
    }

    // Guarded 5-second presence polling that automatically halts if heartbeat columns do not exist yet
    presenceInterval = window.setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const snap = await fetchOnlineUserPresenceSnapshot();
      if (!isMounted) return;
      if (snap.unsupported) {
        setPresenceNote(snap.error || 'Presence heartbeat columns pending SQL migration');
        if (presenceInterval !== null) {
          window.clearInterval(presenceInterval);
          presenceInterval = null;
        }
        return;
      }
      if (snap.error) return;
      setPresenceNote(null);
      setUsers(prev => {
        if (prev.length === 0) return prev;
        let changed = false;
        const next = prev.map(u => {
          const isNowOnline = !u.is_blocked && !u.is_deactivated && snap.onlineUserIds.has(u.id);
          const nextActive = snap.lastActiveMap.get(u.id) || u.last_active_at;
          if (Boolean(u.is_online) !== isNowOnline || nextActive !== u.last_active_at) {
            changed = true;
            return {
              ...u,
              is_online: isNowOnline,
              last_active_at: nextActive,
              account_status: deriveUserActivityState({
                isBlocked: u.is_blocked,
                isDeactivated: Boolean(u.is_deactivated),
                isOnline: isNowOnline,
                lastActivityOrLogin: nextActive || u.last_login_at || null,
                createdAt: u.created_at,
              }),
            };
          }
          return u;
        });
        return changed ? next : prev;
      });
    }, 5000);

    return () => {
      isMounted = false;
      if (presenceInterval !== null) window.clearInterval(presenceInterval);
      if (usersFallbackInterval !== null) window.clearInterval(usersFallbackInterval);
      if (channel && supabase) {
        supabase.removeChannel(channel);
      }
    };
  }, [isSuperAdmin]);

  const loadAllOperationalData = async () => {
    setIsRefreshing(true);
    try {
      const [uRes, sRes, wRes, pRes, jwtValid] = await Promise.all([
        fetchUsersWithDiagnostics(),
        fetchSeatsWithDiagnostics(),
        fetchWinnersWithDiagnostics(),
        fetchPaymentsWithDiagnostics(),
        hasSupabaseJwtSession(),
      ]);

      const enrichedTransactions = enrichTransactionsWithUsers(pRes.data, uRes.data);
      usersRef.current = uRes.data;
      setHasSupabaseJwt(jwtValid);
      setUsersDiagnostic(uRes);
      setSeatsDiagnostic(sRes);
      setWinnersDiagnostic(wRes);
      setPaymentsDiagnostic({ ...pRes, data: enrichedTransactions });

      setUsers(uRes.data);
      setSeats(sRes.data);
      setWinners(wRes.data);
      setTransactions(enrichedTransactions);
      setLastSyncedAt(new Date().toISOString());
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('finvoyage:realtime', { detail: { table: 'wallet_transactions' } })
        );
      }
    } catch (e) {
      console.warn('Data sync note:', e);
    } finally {
      setIsRefreshing(false);
    }
  };

  const canAccessNavItem = (item: NavItem): boolean => {
    if (isSuperAdmin) return true;
    if (item.superAdminOnly) return false;
    if (item.requiredPermission) {
      return hasAdminPermission(effectiveContext, item.requiredPermission);
    }
    return Boolean(effectiveContext?.isActive);
  };

  const navCategories: { label: string; items: NavItem[] }[] = [
    {
      label: 'Core Operations',
      items: [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, requiredPermission: 'dashboard' },
        {
          id: 'users',
          label: 'Live Users',
          icon: Users,
          badge:
            users.length > 0 && !users.some(u => u.presence_available)
              ? '—'
              : users.filter(u => u.is_online).length,
          requiredPermission: 'users',
        },
        { id: 'bookings', label: '180 Seats', icon: Layers, badge: `${seats.filter(s => s.status === 'confirmed').length}/180`, requiredPermission: 'bookings' },
        { id: 'winners', label: 'Winners', icon: Trophy, requiredPermission: 'winners' },
      ],
    },
    {
      label: 'Finance & Payments',
      items: [
        {
          id: 'payments',
          label: 'Deposits',
          icon: ArrowDownLeft,
          badge: transactions.filter(t => t.type === 'deposit' && t.status === 'pending').length || undefined,
          requiredPermission: 'payments',
        },
        {
          id: 'withdrawals',
          label: 'Payouts',
          icon: ArrowUpRight,
          badge: transactions.filter(t => t.type === 'withdrawal' && (t.status === 'pending' || t.status === 'processing')).length || undefined,
          requiredPermission: 'withdrawals',
        },
        { id: 'wallet', label: 'Wallets & Ledger', icon: Wallet, requiredPermission: 'wallets' },
        { id: 'qr_upi', label: 'QR & UPI Gateway', icon: QrCode, requiredPermission: 'qr_upi' },
      ],
    },
    {
      label: 'Marketing & CRM',
      items: [
        { id: 'campaigns', label: 'Campaigns', icon: Megaphone, requiredPermission: 'campaigns' },
        { id: 'referrals', label: 'Referrals', icon: Share2, requiredPermission: 'referrals' },
        { id: 'referral_commissions', label: 'Referral Commissions', icon: IndianRupee, requiredPermission: 'referrals' },
        { id: 'notifications', label: 'Push Notifications', icon: Bell, requiredPermission: 'notifications' },
        { id: 'helpdesk', label: 'Help Desk', icon: Headphones, requiredPermission: 'support' },
        { id: 'reports', label: 'Reports & Export', icon: BarChart3, requiredPermission: 'reports' },
      ],
    },
    {
      label: 'Super Admin & APK Portal',
      items: [
        { id: 'live_market_control', label: 'LIVE MARKET CONTROL', icon: TrendingUp, requiredPermission: 'market_control' },
        { id: 'apk_version_management', label: 'APK Management', icon: Download, badge: releases.length, superAdminOnly: true },
        { id: 'admin_management', label: 'Admin Management', icon: UserCog, superAdminOnly: true },
        { id: 'activity_logs', label: 'Activity Logs', icon: History, superAdminOnly: true },
        { id: 'settings', label: 'App Settings', icon: Settings, requiredPermission: 'settings' },
        { id: 'supabase', label: 'Supabase SQL', icon: Database, requiredPermission: 'sql_management' },
      ],
    },
  ];

  const permittedItems = useMemo(
    () => navCategories.flatMap(cat => cat.items).filter(canAccessNavItem),
    [effectiveContext, isSuperAdmin, users, seats, transactions, releases]
  );

  const isTabPermitted = (tab: AdminTab): boolean => {
    if (isSuperAdmin) return true;
    if (
      tab === 'apk_releases' ||
      tab === 'apk_upload' ||
      tab === 'apk_version_management' ||
      tab === 'activity_logs' ||
      tab === 'admin_management'
    ) {
      return false;
    }
    const found = navCategories.flatMap(c => c.items).find(i => i.id === tab);
    return found ? canAccessNavItem(found) : false;
  };

  // Ensure activeTab is always within the user's permitted tabs
  useEffect(() => {
    if (!isTabPermitted(activeTab) && permittedItems.length > 0) {
      setActiveTab(permittedItems[0].id);
    }
  }, [activeTab, permittedItems]);

  const handleNavigateTab = (tab: string) => {
    const target = tab as AdminTab;
    if (isTabPermitted(target)) {
      setActiveTab(target);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              onClick={onReturnToPublic}
              className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors cursor-pointer"
              title="Return to Public APK Download Portal"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2.5">
              <img
                src={finvoyageLogo}
                alt="Logo"
                className="w-8 h-8 rounded-lg shadow-xs"
              />
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-sm font-extrabold text-slate-900 leading-tight">
                    FINVOYAGE Central Admin
                  </h1>
                  <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded font-bold font-mono">
                    <Radio className="w-2.5 h-2.5 text-emerald-600 animate-pulse" />
                    APK Synced
                  </span>
                </div>
                <p className="text-[10px] text-slate-400 font-mono">finvoyage.xyz/admin</p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {lastSyncedAt && (
              <span className="hidden lg:inline-block text-[10px] font-mono text-slate-400">
                Synced {new Date(lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </span>
            )}
            <button
              onClick={loadAllOperationalData}
              disabled={isRefreshing}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>Refresh Data</span>
            </button>

            <div className="text-right hidden md:block">
              <div className="flex items-center gap-1.5 justify-end text-[11px] font-bold">
                {isSuperAdmin ? (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                    <ShieldCheck className="w-3 h-3" />
                    Super Admin
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 border border-blue-200">
                    <Shield className="w-3 h-3" />
                    Sub-Admin
                  </span>
                )}
              </div>
              <span className="text-xs font-semibold text-slate-800 font-mono">{adminEmail}</span>
            </div>

            <button
              onClick={() => setShowSecurityModal(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer"
              title="Manage Authenticator 2FA, Backup Codes & Password"
            >
              <Smartphone className="w-3.5 h-3.5 text-emerald-600" />
              <span className="hidden sm:inline">2FA (AAL2)</span>
            </button>

            <button
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:text-red-700 bg-slate-100 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>

        {/* Horizontal Scrollable Tabs */}
        <div className="bg-slate-50/70 border-t border-slate-200 overflow-x-auto">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2 flex items-center gap-1">
            {permittedItems.map(item => {
              const Icon = item.icon;
              const isActive =
                activeTab === item.id ||
                (item.id === 'apk_version_management' &&
                  (activeTab === 'apk_releases' || activeTab === 'apk_upload'));

              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap transition-all cursor-pointer ${
                    isActive
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                  {item.badge !== undefined && (
                    <span
                      className={`text-[10px] font-mono font-bold px-1.5 py-0.2 rounded ${
                        isActive ? 'bg-blue-800 text-white' : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Main Admin Content Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {permittedItems.length === 0 ? (
          <div className="bg-white border border-red-200 rounded-2xl p-10 text-center max-w-lg mx-auto">
            <Lock className="w-10 h-10 text-red-500 mx-auto mb-3" />
            <h2 className="text-lg font-bold text-slate-900">No Active Permissions Assigned</h2>
            <p className="text-xs text-slate-600 mt-1">
              Your admin account currently has all module permissions disabled. Contact a Super Admin to enable permissions for {adminEmail}.
            </p>
          </div>
        ) : (
          <>
            {activeTab === 'dashboard' && isTabPermitted('dashboard') && (
              <DashboardSection
                users={users}
                seats={seats}
                winners={winners}
                transactions={transactions}
                releases={releases}
                releasesError={releasesError}
                hasSupabaseJwt={hasSupabaseJwt}
                presenceNote={presenceNote}
                adminContext={effectiveContext}
                usersDiagnostic={usersDiagnostic}
                seatsDiagnostic={seatsDiagnostic}
                winnersDiagnostic={winnersDiagnostic}
                paymentsDiagnostic={paymentsDiagnostic}
                onNavigateTab={handleNavigateTab}
                onRefresh={loadAllOperationalData}
                isRealtimeActive={isRealtimeActive}
                lastSyncedAt={lastSyncedAt}
              />
            )}

            {activeTab === 'users' && isTabPermitted('users') && (
              <LiveUsersSection
                users={users}
                seats={seats}
                transactions={transactions}
                usersDiagnostic={usersDiagnostic}
                presenceNote={presenceNote}
                onRefresh={loadAllOperationalData}
              />
            )}

            {activeTab === 'bookings' && isTabPermitted('bookings') && (
              <SeatsBookingSection
                seats={seats}
                winners={winners}
                tableProbed={seatsDiagnostic?.tableProbed}
                onRefresh={loadAllOperationalData}
              />
            )}

            {activeTab === 'winners' && isTabPermitted('winners') && (
              <WinnerManagementSection
                winners={winners}
                seats={seats}
                onRefresh={loadAllOperationalData}
              />
            )}

            {activeTab === 'payments' && isTabPermitted('payments') && (
              <PaymentsDepositsSection
                transactions={transactions}
                paymentsDiagnostic={paymentsDiagnostic}
                onRefresh={loadAllOperationalData}
              />
            )}

            {activeTab === 'withdrawals' && isTabPermitted('withdrawals') && (
              <WithdrawalsSection
                transactions={transactions}
                paymentsDiagnostic={paymentsDiagnostic}
                onRefresh={loadAllOperationalData}
              />
            )}

            {activeTab === 'wallet' && isTabPermitted('wallet') && (
              <WalletManagementSection
                users={users}
                transactions={transactions}
                usersDiagnostic={usersDiagnostic}
                onRefresh={loadAllOperationalData}
              />
            )}

            {activeTab === 'qr_upi' && isTabPermitted('qr_upi') && (
              <QrUpiManagementSection onRefresh={loadAllOperationalData} />
            )}

            {activeTab === 'campaigns' && isTabPermitted('campaigns') && <CampaignsSection />}

            {activeTab === 'referrals' && isTabPermitted('referrals') && (
              <ReferralManagementSection
                users={users}
                isSuperAdmin={isSuperAdmin}
                usersDiagnostic={usersDiagnostic}
                initialSubTab="directory"
                onRefresh={loadAllOperationalData}
              />
            )}

            {activeTab === 'referral_commissions' && isTabPermitted('referral_commissions') && (
              <ReferralManagementSection
                users={users}
                isSuperAdmin={isSuperAdmin}
                usersDiagnostic={usersDiagnostic}
                initialSubTab="commissions"
                onRefresh={loadAllOperationalData}
              />
            )}

            {activeTab === 'notifications' && isTabPermitted('notifications') && (
              <NotificationsSection users={users} seats={seats} winners={winners} />
            )}

            {activeTab === 'helpdesk' && isTabPermitted('helpdesk') && (
              <HelpDeskSection currentAdminEmail={adminEmail} />
            )}

            {activeTab === 'reports' && isTabPermitted('reports') && (
              <ReportsSection
                users={users}
                seats={seats}
                winners={winners}
                transactions={transactions}
                releases={releases}
                isSuperAdmin={isSuperAdmin}
                usersDiagnostic={usersDiagnostic}
                seatsDiagnostic={seatsDiagnostic}
                winnersDiagnostic={winnersDiagnostic}
                paymentsDiagnostic={paymentsDiagnostic}
              />
            )}

            {activeTab === 'admin_management' && isSuperAdmin && (
              <AdminManagementSection
                currentAdminEmail={adminEmail}
                onNavigateTab={handleNavigateTab}
              />
            )}

            {activeTab === 'live_market_control' && isTabPermitted('live_market_control') && (
              <LiveMarketControlSection isSuperAdmin={isSuperAdmin} />
            )}

            {activeTab === 'activity_logs' && isTabPermitted('activity_logs') && (
              <ActivityLogsSection />
            )}

            {activeTab === 'settings' && isTabPermitted('settings') && (
              <AppSettingsSection isSuperAdmin={isSuperAdmin} />
            )}

            {(activeTab === 'apk_version_management' || activeTab === 'apk_releases') &&
              isSuperAdmin && (
                <ApkVersionManagementSection
                  releases={releases}
                  releasesError={releasesError}
                  onRefreshReleases={onRefreshReleases}
                  initialTab="history"
                  isSuperAdmin={isSuperAdmin}
                />
              )}

            {activeTab === 'apk_upload' && isSuperAdmin && (
              <ApkVersionManagementSection
                releases={releases}
                releasesError={releasesError}
                onRefreshReleases={onRefreshReleases}
                initialTab="upload"
                isSuperAdmin={isSuperAdmin}
              />
            )}

            {activeTab === 'supabase' && isTabPermitted('supabase') && <SupabaseSetupTab />}
          </>
        )}
      </main>

      <AdminSecurityModal
        isOpen={showSecurityModal}
        adminEmail={adminEmail}
        onClose={() => setShowSecurityModal(false)}
      />
    </div>
  );
};
