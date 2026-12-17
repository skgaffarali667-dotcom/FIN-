import React, { useEffect, useState } from 'react';
import {
  Users,
  Radio,
  CheckCircle2,
  Clock,
  ArrowDownLeft,
  ArrowUpRight,
  RefreshCw,
  Sparkles,
  AlertTriangle,
  Database,
  ChevronRight,
  Smartphone,
  Trophy,
  History,
  UserX,
  Activity,
} from 'lucide-react';
import {
  AdminActivityLog,
  AuthenticatedAdminContext,
  FeatureQueryResult,
  PaymentTransaction,
  SeatBooking,
  UserProfile,
  Winner,
} from '../../../types/finvoyage';
import { AppRelease } from '../../../types/release';
import {
  extractProjectRef,
  fetchAdminActivityLogs,
  maskBankOrUpi,
} from '../../../lib/finvoyageService';
import { getSupabaseConfig } from '../../../lib/supabase';
import { hasAdminPermission } from '../../../lib/authService';

interface DashboardSectionProps {
  users: UserProfile[];
  seats: SeatBooking[];
  winners: Winner[];
  transactions: PaymentTransaction[];
  releases?: AppRelease[];
  releasesError?: string | null;
  hasSupabaseJwt?: boolean;
  presenceNote?: string | null;
  adminContext?: AuthenticatedAdminContext | null;
  usersDiagnostic?: FeatureQueryResult<UserProfile[]> | null;
  seatsDiagnostic?: FeatureQueryResult<SeatBooking[]> | null;
  winnersDiagnostic?: FeatureQueryResult<Winner[]> | null;
  paymentsDiagnostic?: FeatureQueryResult<PaymentTransaction[]> | null;
  onNavigateTab: (tab: string) => void;
  onRefresh: () => void;
  isRealtimeActive: boolean;
  lastSyncedAt?: string | null;
}

export const DashboardSection: React.FC<DashboardSectionProps> = ({
  users,
  seats,
  winners,
  transactions,
  releases = [],
  releasesError = null,
  hasSupabaseJwt = true,
  presenceNote = null,
  adminContext,
  usersDiagnostic,
  seatsDiagnostic,
  winnersDiagnostic,
  paymentsDiagnostic,
  onNavigateTab,
  onRefresh,
  isRealtimeActive,
  lastSyncedAt,
}) => {
  const [recentLogs, setRecentLogs] = useState<AdminActivityLog[]>([]);
  const config = getSupabaseConfig();
  const projectRef = extractProjectRef(config.url);

  const isSuperAdmin = adminContext?.role === 'super_admin';

  useEffect(() => {
    if (!isSuperAdmin) {
      setRecentLogs([]);
      return;
    }
    fetchAdminActivityLogs().then(res => {
      setRecentLogs((res.data || []).slice(0, 6));
    });
  }, [lastSyncedAt, isSuperAdmin]);

  const usersError = usersDiagnostic?.status === 'error';
  const seatsError = seatsDiagnostic?.status === 'error';
  const winnersError = winnersDiagnostic?.status === 'error';
  const paymentsError = paymentsDiagnostic?.status === 'error';

  const totalUsers = usersError
    ? 0
    : Math.max(users.length, usersDiagnostic?.rowCount ?? 0);
  const onlineUsers = users.filter(u => u.is_online).length;
  const activeUsers = users.filter(
    u => u.account_status === 'active' || u.account_status === 'online'
  ).length;
  const inactiveUsers = users.filter(u => u.account_status === 'inactive').length;
  const deactivatedOrSuspendedUsers = users.filter(
    u => u.is_blocked || u.is_deactivated
  ).length;

  const totalSeats = 180;
  const confirmedSeats = seats.filter(s => s.status === 'confirmed').length;
  const pendingSeats = seats.filter(s => s.status === 'pending').length;
  const availableSeats = totalSeats - confirmedSeats - pendingSeats;

  const depositTxs = transactions.filter(t => t.type === 'deposit');
  const bookingPaymentTxs = transactions.filter(t => t.type === 'booking');
  const totalDepositVolume = depositTxs.reduce((sum, t) => sum + t.amount, 0);
  const approvedDeposits = depositTxs
    .filter(t => t.status === 'approved' || t.status === 'completed')
    .reduce((sum, t) => sum + t.amount, 0);
  const pendingDepositsList = depositTxs.filter(t => t.status === 'pending');
  const pendingDeposits = pendingDepositsList.reduce((sum, t) => sum + t.amount, 0);
  const approvedBookingPayments = bookingPaymentTxs
    .filter(t => t.status === 'approved' || t.status === 'completed')
    .reduce((sum, t) => sum + t.amount, 0);
  const pendingBookingPayments = bookingPaymentTxs.filter(t => t.status === 'pending');

  const presenceUnavailable =
    !usersError &&
    ((users.length > 0 && !users.some(u => u.presence_available)) ||
      Boolean(presenceNote && !users.some(u => u.is_online)));

  const withdrawalTxs = transactions.filter(t => t.type === 'withdrawal');
  const totalWithdrawalVolume = withdrawalTxs.reduce((sum, t) => sum + t.amount, 0);
  const completedWithdrawals = withdrawalTxs
    .filter(t => t.status === 'completed' || t.status === 'approved')
    .reduce((sum, t) => sum + t.amount, 0);
  const pendingWithdrawalsList = withdrawalTxs.filter(
    t => t.status === 'pending' || t.status === 'processing'
  );
  const pendingWithdrawals = pendingWithdrawalsList.reduce((sum, t) => sum + t.amount, 0);

  const publishedWinners = winners.filter(w => w.is_published);
  const latestWinner = publishedWinners[0] || winners[0] || null;

  const publishedReleases = releases.filter(r => r.is_published);
  const latestApk =
    publishedReleases.find(r => r.is_latest) ||
    [...publishedReleases].sort((a, b) => b.version_code - a.version_code)[0];
  const totalApkDownloads = releases.reduce((sum, r) => sum + (r.download_count || 0), 0);

  const activeErrors: {
    feature: string;
    table: string;
    endpoint?: string;
    error: string;
    code?: number;
  }[] = [];
  if (usersDiagnostic?.error) {
    activeErrors.push({
      feature: 'User Management',
      table: usersDiagnostic.tableProbed,
      endpoint: usersDiagnostic.endpointProbed,
      error: usersDiagnostic.error,
      code: usersDiagnostic.httpStatus,
    });
  }
  if (seatsDiagnostic?.error) {
    activeErrors.push({
      feature: 'Booking Management (180 Seats)',
      table: seatsDiagnostic.tableProbed,
      error: seatsDiagnostic.error,
      code: seatsDiagnostic.httpStatus,
    });
  }
  if (winnersDiagnostic?.error) {
    activeErrors.push({
      feature: 'Winner Management',
      table: winnersDiagnostic.tableProbed,
      error: winnersDiagnostic.error,
      code: winnersDiagnostic.httpStatus,
    });
  }
  if (paymentsDiagnostic?.error) {
    activeErrors.push({
      feature: 'Payment & Deposits',
      table: paymentsDiagnostic.tableProbed,
      error: paymentsDiagnostic.error,
      code: paymentsDiagnostic.httpStatus,
    });
  }

  const isUnconfigured = !config.url || !config.anonKey;

  const tryNavigate = (
    tab: string,
    perm?: Parameters<typeof hasAdminPermission>[1],
    superAdminOnly: boolean = false
  ) => {
    if (superAdminOnly && adminContext && adminContext.role !== 'super_admin') {
      return;
    }
    if (!perm || !adminContext || hasAdminPermission(adminContext, perm)) {
      onNavigateTab(tab);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-900 rounded-2xl p-6 text-white shadow-md flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            <span className="text-xs uppercase font-extrabold tracking-wider text-blue-200">
              FINVOYAGE Live Operations Console
            </span>
            <span aria-hidden="true" className="text-blue-300">
              ·
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-300 font-semibold bg-emerald-950/60 px-2 py-0.5 rounded-full border border-emerald-500/30">
              <span
                className={`w-2 h-2 rounded-full ${
                  isRealtimeActive ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                }`}
              />
              {isRealtimeActive ? 'Realtime Active' : 'Realtime Connecting'}
            </span>
            <span aria-hidden="true" className="text-blue-300">
              ·
            </span>
            <span className="text-xs font-mono text-blue-300">
              Project: <span className="text-white font-bold">{projectRef}</span>
            </span>
            {lastSyncedAt && (
              <>
                <span aria-hidden="true" className="text-blue-300">
                  ·
                </span>
                <span className="text-[11px] font-mono text-blue-200">
                  Last Synced: {new Date(lastSyncedAt).toLocaleTimeString()}
                </span>
              </>
            )}
          </div>
          <h2 className="text-xl sm:text-2xl font-black tracking-tight">
            {adminContext?.role === 'super_admin'
              ? 'Central Super Admin Control Panel'
              : 'Production APK & Web Sync Center'}
          </h2>
          <p className="text-xs text-blue-200 mt-1 max-w-2xl leading-relaxed">
            Connected to live FINVOYAGE production tables: <code className="font-mono text-white">public.{usersDiagnostic?.tableProbed || 'users'}</code>,{' '}
            <code className="font-mono text-white">public.{seatsDiagnostic?.tableProbed || 'fundora_bookings'}</code>,{' '}
            <code className="font-mono text-white">public.{winnersDiagnostic?.tableProbed || 'fundora_winners'}</code>, and{' '}
            <code className="font-mono text-white">public.app_releases</code>. Zero mock values used.
          </p>
          {usersDiagnostic?.endpointProbed && (
            <p className="text-[11px] font-mono text-blue-200/90 mt-1 break-all">
              User Query Endpoint: <span className="text-white">{usersDiagnostic.endpointProbed}</span>{' '}
              ({usersDiagnostic.httpStatus ? `HTTP ${usersDiagnostic.httpStatus}` : usersDiagnostic.status})
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {(!adminContext || hasAdminPermission(adminContext, 'sql_management')) && (
            <button
              onClick={() => onNavigateTab('supabase')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-blue-200 bg-white/10 hover:bg-white/20 rounded-xl backdrop-blur-xs transition-colors cursor-pointer"
            >
              <Database className="w-3.5 h-3.5" />
              <span>Database Setup</span>
            </button>
          )}
          <button
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-500 rounded-xl shadow-xs transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Sync Live</span>
          </button>
        </div>
      </div>

      {/* Unconfigured Alert */}
      {isUnconfigured && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex items-start gap-3 text-amber-900">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="flex-1">
            <h4 className="text-xs font-bold uppercase tracking-wider text-amber-800">
              Supabase Project Connection Required
            </h4>
            <p className="text-xs text-amber-700 mt-0.5">
              Connect your existing FINVOYAGE Supabase URL and Public Anon Key in the Supabase Setup tab to display live production records.
            </p>
            <button
              onClick={() => onNavigateTab('supabase')}
              className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-amber-900 bg-amber-200/80 hover:bg-amber-300 px-3 py-1.5 rounded-lg cursor-pointer"
            >
              <span>Open Supabase Setup Tab</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Non-blocking Warning when Supabase Auth JWT session is unavailable */}
      {!hasSupabaseJwt && !isUnconfigured && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex items-start gap-3 text-amber-900 text-xs">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="flex-1">
            <h4 className="font-bold uppercase tracking-wider text-amber-800">
              Supabase Auth JWT Session Inactive
            </h4>
            <p className="text-amber-800 mt-0.5 leading-relaxed">
              An active Supabase Auth JWT session is required for RLS-protected reads/writes and Storage operations. Please sign out and sign in again with your authorized Supabase Auth admin account.
            </p>
          </div>
        </div>
      )}

      {/* Diagnostics Alert */}
      {activeErrors.length > 0 && !isUnconfigured && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-rose-900 space-y-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
            <h4 className="text-xs font-bold uppercase tracking-wider text-rose-800">
              Database Query Diagnostics ({activeErrors.length} issues)
            </h4>
          </div>
          <p className="text-xs text-rose-700">
            The queries below returned real errors. Affected cards explicitly display unavailability instead of synthetic numbers:
          </p>
          <div className="space-y-1.5 pt-1">
            {activeErrors.map(err => (
              <div key={err.feature} className="p-2.5 bg-white rounded-lg border border-rose-200 text-xs">
                <div className="flex items-center justify-between font-bold text-slate-800 mb-0.5">
                  <span>
                    {err.feature} (Probed: <code className="font-mono text-rose-700">public.{err.table}</code>)
                  </span>
                  {err.code !== undefined && (
                    <span className="text-[10px] bg-rose-100 text-rose-800 px-1.5 py-0.5 rounded font-mono">
                      HTTP {err.code}
                    </span>
                  )}
                </div>
                {err.endpoint && (
                  <p className="text-[10px] font-mono text-slate-500 break-all mb-0.5">
                    Endpoint: {err.endpoint}
                  </p>
                )}
                <p className="text-slate-600 text-[11px] font-mono leading-relaxed">{err.error}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Registered / Active / Inactive Users */}
        <div
          onClick={() => tryNavigate('users', 'users')}
          className="bg-white border border-slate-200 rounded-2xl p-5 hover:border-blue-400 transition-all cursor-pointer shadow-xs"
        >
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">Registered Users</span>
            <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-black text-slate-900 font-mono tabular-nums">
            {usersError ? (
              <span className="text-xs font-sans font-bold text-rose-600">Query failed</span>
            ) : usersDiagnostic?.status === 'unconfigured' ? (
              <span className="text-xs font-sans font-semibold text-slate-400">Not Connected</span>
            ) : (
              totalUsers.toLocaleString()
            )}
          </div>
          {!usersError && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 mt-2">
              <span className="text-emerald-700 font-semibold font-mono">{activeUsers} active</span>
              <span>·</span>
              <span className="text-amber-700 font-semibold font-mono">{inactiveUsers} &ge;30d inactive</span>
              {deactivatedOrSuspendedUsers > 0 && (
                <>
                  <span>·</span>
                  <span className="text-rose-600 font-semibold font-mono">
                    {deactivatedOrSuspendedUsers} off
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Live Online Users (5-second presence sync) */}
        <div
          onClick={() => tryNavigate('users', 'users')}
          className="bg-white border border-slate-200 rounded-2xl p-5 hover:border-blue-400 transition-all cursor-pointer shadow-xs"
        >
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">Live Online</span>
            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <Radio className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-black text-emerald-600 font-mono tabular-nums flex items-center gap-2">
            {usersError ? (
              <span className="text-xs font-sans font-bold text-rose-600">Query failed</span>
            ) : presenceUnavailable ? (
              <span className="text-xs font-sans font-bold text-amber-700">Unavailable</span>
            ) : (
              <>
                <span>{onlineUsers}</span>
                <span className="text-xs font-normal text-slate-400 font-sans">active &lt; 5m (5s sync)</span>
              </>
            )}
          </div>
          <div className="text-[11px] text-slate-500 mt-2 truncate" title={presenceNote || usersDiagnostic?.diagnosticNote}>
            {presenceUnavailable
              ? presenceNote || 'Heartbeat columns pending SQL migration'
              : presenceNote || usersDiagnostic?.diagnosticNote || 'UTC heartbeat & presence sync'}
          </div>
        </div>

        {/* Confirmed / Available 180 Seats */}
        <div
          onClick={() => tryNavigate('bookings', 'bookings')}
          className="bg-white border border-slate-200 rounded-2xl p-5 hover:border-blue-400 transition-all cursor-pointer shadow-xs"
        >
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">180-Seat Occupancy</span>
            <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-black text-blue-600 font-mono tabular-nums flex items-center gap-2">
            {seatsError ? (
              <span className="text-xs font-sans font-bold text-rose-600">Query failed</span>
            ) : (
              <>
                <span>{confirmedSeats}</span>
                <span className="text-xs font-normal text-slate-400 font-mono">/ 180 booked</span>
              </>
            )}
          </div>
          {seatsError ? (
            <p className="text-[11px] text-rose-600 mt-2 truncate">Seat availability unavailable</p>
          ) : (
            <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-2 font-mono">
              <span className="text-emerald-700 font-semibold">{availableSeats} available</span>
              <span>·</span>
              <span className="text-amber-600 font-semibold">{pendingSeats} pending</span>
            </div>
          )}
        </div>

        {/* Latest APK Version + Downloads */}
        <div
          onClick={() => tryNavigate('apk_version_management', undefined, true)}
          className="bg-white border border-slate-200 rounded-2xl p-5 hover:border-blue-400 transition-all cursor-pointer shadow-xs"
        >
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">Latest APK Build</span>
            <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Smartphone className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-black text-indigo-600 font-mono tabular-nums flex items-baseline gap-2">
            {releasesError ? (
              <span className="text-xs font-sans font-bold text-amber-700">Setup Pending</span>
            ) : (
              <>
                <span>{latestApk ? `v${latestApk.version_name}` : 'No Release'}</span>
                {latestApk && (
                  <span className="text-xs font-normal text-slate-400">
                    #{latestApk.version_code}
                  </span>
                )}
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-2 truncate">
            {releasesError ? (
              <span className="text-amber-700 truncate" title={releasesError}>
                Run APK SQL Migration to publish
              </span>
            ) : latestApk ? (
              <>
                <span className="font-mono font-semibold text-indigo-700">
                  {totalApkDownloads.toLocaleString()} downloads
                </span>
                <span>· {new Date(latestApk.created_at).toLocaleDateString()}</span>
              </>
            ) : (
              <span>Upload APK in Version Management</span>
            )}
          </div>
        </div>
      </div>

      {/* Financial Health & Winners Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Deposits & Seat Booking Payments */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <ArrowDownLeft className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                Deposits &amp; Booking Payments
              </h3>
            </div>
            <button
              onClick={() => tryNavigate('payments', 'payments')}
              className="text-xs text-blue-600 hover:underline font-semibold cursor-pointer"
            >
              Review
            </button>
          </div>
          <div className="text-2xl font-black text-slate-900 font-mono">
            {paymentsError ? (
              <span className="text-xs font-sans font-bold text-rose-600">
                Data unavailable – Query failed
              </span>
            ) : (
              `₹${approvedDeposits.toLocaleString()}`
            )}
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            {paymentsError
              ? 'Unable to load deposit records'
              : `Wallet deposits (payment_requests): ₹${totalDepositVolume.toLocaleString()} (${depositTxs.length} reqs)`}
          </p>
          {!paymentsError && (
            <p className="text-[11px] text-blue-700 font-mono mt-1">
              Seat booking payments (fundora_bookings): ₹{approvedBookingPayments.toLocaleString()} confirmed ({pendingBookingPayments.length} pending)
            </p>
          )}
          <div className="mt-3 text-xs text-slate-500 flex items-center justify-between pt-2.5 border-t border-slate-100">
            <span>Pending wallet deposits ({pendingDepositsList.length}):</span>
            {paymentsError ? (
              <span className="font-bold text-rose-600 text-[11px]">Unavailable</span>
            ) : (
              <span className="font-bold text-amber-600 font-mono">₹{pendingDeposits.toLocaleString()}</span>
            )}
          </div>
        </div>

        {/* Withdrawals */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center">
                <ArrowUpRight className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                Withdrawals (Total / Paid / Pending)
              </h3>
            </div>
            <button
              onClick={() => tryNavigate('withdrawals', 'withdrawals')}
              className="text-xs text-blue-600 hover:underline font-semibold cursor-pointer"
            >
              Process
            </button>
          </div>
          <div className="text-2xl font-black text-slate-900 font-mono">
            {paymentsError ? (
              <span className="text-xs font-sans font-bold text-rose-600">
                Data unavailable – Query failed
              </span>
            ) : (
              `₹${completedWithdrawals.toLocaleString()}`
            )}
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            {paymentsError
              ? 'Unable to load withdrawal records'
              : `Total requested volume: ₹${totalWithdrawalVolume.toLocaleString()} (${withdrawalTxs.length} payouts)`}
          </p>
          <div className="mt-3 text-xs text-slate-500 flex items-center justify-between pt-2.5 border-t border-slate-100">
            <span>Pending / Processing ({pendingWithdrawalsList.length}):</span>
            {paymentsError ? (
              <span className="font-bold text-rose-600 text-[11px]">Unavailable</span>
            ) : (
              <span className="font-bold text-rose-600 font-mono">₹{pendingWithdrawals.toLocaleString()}</span>
            )}
          </div>
        </div>

        {/* Published Winners & Latest Winner Announcement */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                <Trophy className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                Published Winners
              </h3>
            </div>
            <button
              onClick={() => tryNavigate('winners', 'winners')}
              className="text-xs text-blue-600 hover:underline font-semibold cursor-pointer"
            >
              Manage
            </button>
          </div>
          <div className="text-2xl font-black text-slate-900 font-mono">
            {winnersError ? (
              <span className="text-xs font-sans font-bold text-rose-600">
                Data unavailable
              </span>
            ) : (
              `${publishedWinners.length} Live`
            )}
          </div>
          {latestWinner ? (
            <div className="mt-3 pt-2.5 border-t border-slate-100 text-xs">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 block">
                Latest Winner Announcement ({latestWinner.draw_month})
              </span>
              <span className="font-bold text-slate-900">
                {latestWinner.user_name} · Seat #{latestWinner.seat_number}
              </span>
              <span className="block text-[11px] text-slate-500 truncate">
                {latestWinner.prize_title} (₹{latestWinner.prize_amount.toLocaleString()})
              </span>
            </div>
          ) : (
            <p className="mt-3 pt-2.5 border-t border-slate-100 text-xs text-slate-400 italic">
              No published winner announcement yet.
            </p>
          )}
        </div>
      </div>

      {/* Live Operational Feed: Recent Deposits, Withdrawals & Admin Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recent Deposits */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-100">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
              <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600" />
              <span>Recent Deposits</span>
            </h4>
            <button
              onClick={() => tryNavigate('payments', 'payments')}
              className="text-[11px] text-blue-600 hover:underline font-semibold cursor-pointer"
            >
              All Deposits
            </button>
          </div>
          {depositTxs.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">No deposit records yet.</p>
          ) : (
            <div className="space-y-2">
              {depositTxs.slice(0, 5).map((tx, idx) => (
                <div
                  key={`${tx.source_table || 'tx'}:${tx.type}:${tx.id}:${idx}`}
                  className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs"
                >
                  <div className="min-w-0 pr-2">
                    <span className="font-bold text-slate-900 block truncate">
                      {tx.user_name || tx.user_phone || tx.user_id}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 block truncate">
                      UTR: {tx.utr_id || 'Direct'} · {new Date(tx.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="font-mono font-bold text-emerald-700 block">
                      +₹{tx.amount.toLocaleString()}
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase ${
                        tx.status === 'approved'
                          ? 'text-emerald-600'
                          : tx.status === 'pending'
                          ? 'text-amber-600'
                          : 'text-rose-600'
                      }`}
                    >
                      {tx.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Recent Withdrawals */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-100">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
              <ArrowUpRight className="w-3.5 h-3.5 text-rose-600" />
              <span>Recent Withdrawals</span>
            </h4>
            <button
              onClick={() => tryNavigate('withdrawals', 'withdrawals')}
              className="text-[11px] text-blue-600 hover:underline font-semibold cursor-pointer"
            >
              All Payouts
            </button>
          </div>
          {withdrawalTxs.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">No withdrawal requests yet.</p>
          ) : (
            <div className="space-y-2">
              {withdrawalTxs.slice(0, 5).map((tx, idx) => (
                <div
                  key={`${tx.source_table || 'tx'}:${tx.type}:${tx.id}:${idx}`}
                  className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs"
                >
                  <div className="min-w-0 pr-2">
                    <span className="font-bold text-slate-900 block truncate">
                      {tx.user_name || tx.user_phone || tx.user_id}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 block truncate">
                      To: {tx.payout_destination_masked || maskBankOrUpi(tx.upi_id || tx.bank_account)}
                    </span>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="font-mono font-bold text-slate-900 block">
                      ₹{tx.amount.toLocaleString()}
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase ${
                        tx.status === 'completed' || tx.status === 'approved'
                          ? 'text-emerald-600'
                          : tx.status === 'processing'
                          ? 'text-blue-600'
                          : tx.status === 'pending'
                          ? 'text-amber-600'
                          : 'text-rose-600'
                      }`}
                    >
                      {tx.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Recent Admin Activity */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-100">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-blue-600" />
              <span>Recent Admin Activity</span>
            </h4>
            {isSuperAdmin && (
              <button
                onClick={() => tryNavigate('activity_logs', undefined, true)}
                className="text-[11px] text-blue-600 hover:underline font-semibold cursor-pointer"
              >
                Audit Logs
              </button>
            )}
          </div>
          {!isSuperAdmin ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              Activity audit trail is restricted to Super Admins.
            </p>
          ) : recentLogs.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">No recent admin audit entries yet.</p>
          ) : (
            <div className="space-y-2">
              {recentLogs.map((log, idx) => (
                <div
                  key={`${log.id || 'log'}:${log.created_at}:${idx}`}
                  className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-blue-700 text-[11px] truncate">
                      {log.action}
                    </span>
                    <span className="text-[10px] text-slate-400 shrink-0">
                      {new Date(log.created_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 truncate mt-0.5">{log.details}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
