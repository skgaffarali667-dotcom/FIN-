import React, { useState, useMemo } from 'react';
import {
  BarChart3,
  Download,
  Users,
  Layers,
  Trophy,
  ArrowDownLeft,
  ArrowUpRight,
  AlertTriangle,
  Smartphone,
  Search,
  Filter,
  Loader2,
  Wallet,
  Share2,
  Bell,
  History,
} from 'lucide-react';
import {
  FeatureQueryResult,
  PaymentTransaction,
  SeatBooking,
  UserProfile,
  Winner,
} from '../../../types/finvoyage';
import { AppRelease } from '../../../types/release';
import {
  fetchWalletLedgerWithDiagnostics,
  fetchReferralsWithDiagnostics,
  fetchNotifications,
  fetchAdminActivityLogs,
} from '../../../lib/finvoyageService';

interface ReportsSectionProps {
  users: UserProfile[];
  seats: SeatBooking[];
  winners: Winner[];
  transactions: PaymentTransaction[];
  releases: AppRelease[];
  isSuperAdmin?: boolean;
  usersDiagnostic?: FeatureQueryResult<UserProfile[]> | null;
  seatsDiagnostic?: FeatureQueryResult<SeatBooking[]> | null;
  winnersDiagnostic?: FeatureQueryResult<Winner[]> | null;
  paymentsDiagnostic?: FeatureQueryResult<PaymentTransaction[]> | null;
}

function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]) {
  const escape = (val: string | number) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const csv = [headers.map(escape).join(','), ...rows.map(r => r.map(escape).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export const ReportsSection: React.FC<ReportsSectionProps> = ({
  users,
  seats,
  winners,
  transactions,
  releases,
  isSuperAdmin = false,
  usersDiagnostic,
  seatsDiagnostic,
  winnersDiagnostic,
  paymentsDiagnostic,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [asyncExportBusy, setAsyncExportBusy] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const paymentsFailed = paymentsDiagnostic?.status === 'error';
  const usersFailed = usersDiagnostic?.status === 'error';
  const seatsFailed = seatsDiagnostic?.status === 'error';
  const winnersFailed = winnersDiagnostic?.status === 'error';

  const matchesDateRange = (dateStr?: string | null) => {
    if (!startDate && !endDate) return true;
    if (!dateStr) return false;
    const isoDay = String(dateStr).slice(0, 10);
    if (startDate && isoDay < startDate) return false;
    if (endDate && isoDay > endDate) return false;
    return true;
  };

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter(u => {
      if (!matchesDateRange(u.created_at)) return false;
      if (q) {
        const hit =
          (u.full_name || '').toLowerCase().includes(q) ||
          (u.phone || '').toLowerCase().includes(q) ||
          (u.email || '').toLowerCase().includes(q) ||
          u.id.toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (statusFilter === 'active') return !u.is_blocked && !u.is_deactivated && u.account_status !== 'inactive';
      if (statusFilter === 'inactive') return u.account_status === 'inactive';
      if (statusFilter === 'blocked') return u.is_blocked;
      return true;
    });
  }, [users, searchQuery, statusFilter, startDate, endDate]);

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return transactions.filter(t => {
      if (!matchesDateRange(t.created_at)) return false;
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (q) {
        const hit =
          (t.user_name || '').toLowerCase().includes(q) ||
          (t.user_phone || '').toLowerCase().includes(q) ||
          (t.utr_id || '').toLowerCase().includes(q) ||
          t.user_id.toLowerCase().includes(q) ||
          t.id.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [transactions, searchQuery, statusFilter, startDate, endDate]);

  const filteredSeats = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return seats.filter(s => {
      if (s.status === 'cancelled') return false;
      if (!matchesDateRange(s.booking_date)) return false;
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (q) {
        const hit =
          String(s.seat_number).includes(q) ||
          (s.user_name || '').toLowerCase().includes(q) ||
          (s.user_phone || '').toLowerCase().includes(q) ||
          (s.utr_reference || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [seats, searchQuery, statusFilter, startDate, endDate]);

  const filteredWinners = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return winners.filter(w => {
      if (!matchesDateRange(w.published_at || w.created_at)) return false;
      if (statusFilter === 'published' && !w.is_published) return false;
      if (q) {
        const hit =
          w.user_name.toLowerCase().includes(q) ||
          w.draw_month.toLowerCase().includes(q) ||
          w.prize_title.toLowerCase().includes(q) ||
          String(w.seat_number).includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [winners, searchQuery, statusFilter, startDate, endDate]);

  const confirmedSeats = filteredSeats.filter(s => s.status === 'confirmed');
  const pendingSeats = filteredSeats.filter(s => s.status === 'pending');
  const totalSeatRevenue = confirmedSeats.reduce((sum, s) => sum + (s.amount || 0), 0);

  const deposits = filteredTransactions.filter(t => t.type === 'deposit');
  const bookingPayments = filteredTransactions.filter(t => t.type === 'booking');
  const withdrawals = filteredTransactions.filter(t => t.type === 'withdrawal');
  const depositsApproved = deposits.filter(t => t.status === 'approved' || t.status === 'completed');
  const bookingPaymentsApproved = bookingPayments.filter(
    t => t.status === 'approved' || t.status === 'completed'
  );
  const withdrawalsSettled = withdrawals.filter(t => t.status === 'completed' || t.status === 'approved');
  const totalDeposited = depositsApproved.reduce((sum, t) => sum + t.amount, 0);
  const totalBookingPaid = bookingPaymentsApproved.reduce((sum, t) => sum + t.amount, 0);
  const totalWithdrawn = withdrawalsSettled.reduce((sum, t) => sum + t.amount, 0);

  const walletColumnsAvailable =
    !usersFailed &&
    filteredUsers.length > 0 &&
    filteredUsers.some(u => Boolean(u.wallet_balance_available));
  const totalWalletBalance = filteredUsers.reduce(
    (sum, u) => sum + (u.wallet_balance_available ? u.wallet_balance : 0),
    0
  );
  const totalWinnerPrizes = filteredWinners.reduce((sum, w) => sum + (w.prize_amount || 0), 0);
  const totalApkDownloads = releases.reduce((sum, r) => sum + (r.download_count || 0), 0);

  const dateSuffix = new Date().toISOString().slice(0, 10);

  const exportUsersCsv = () => {
    downloadCsv(
      `finvoyage-users-${dateSuffix}.csv`,
      ['ID', 'Full Name', 'Phone', 'Email', 'Wallet Balance', 'Status', 'Last Active', 'Registered At'],
      filteredUsers.map(u => [
        u.id,
        u.full_name || '',
        u.phone || '',
        u.email || '',
        u.wallet_balance_available ? u.wallet_balance : 'Unavailable',
        u.account_status || (u.is_blocked ? 'suspended' : 'active'),
        u.last_active_at || u.last_login_at || '',
        u.created_at,
      ])
    );
  };

  const exportActivityStatusUsersCsv = () => {
    const target = filteredUsers.filter(
      u => u.account_status === 'active' || u.account_status === 'inactive' || u.account_status === 'online'
    );
    downloadCsv(
      `finvoyage-active-inactive-users-${dateSuffix}.csv`,
      ['ID', 'Full Name', 'Phone', 'Presence State', 'Last Active', 'Last Login', 'Registered At'],
      target.map(u => [
        u.id,
        u.full_name || '',
        u.phone || '',
        u.account_status || 'active',
        u.last_active_at || '',
        u.last_login_at || '',
        u.created_at,
      ])
    );
  };

  const exportDepositsCsv = () => {
    downloadCsv(
      `finvoyage-deposits-${dateSuffix}.csv`,
      ['ID', 'User Name', 'Phone', 'Amount', 'UTR / Ref', 'Status', 'Verified By', 'Verified At', 'Created At'],
      deposits.map(t => [
        t.id,
        t.user_name || t.user_id,
        t.user_phone || '',
        t.amount,
        t.utr_id || t.upi_id || '',
        t.status,
        t.verified_by || '',
        t.verified_at || '',
        t.created_at,
      ])
    );
  };

  const exportWithdrawalsCsv = () => {
    downloadCsv(
      `finvoyage-withdrawals-${dateSuffix}.csv`,
      ['ID', 'User Name', 'Phone', 'Amount', 'Destination', 'Payout Ref', 'Status', 'Processed At', 'Created At'],
      withdrawals.map(t => [
        t.id,
        t.user_name || t.user_id,
        t.user_phone || '',
        t.amount,
        t.payout_destination_masked || t.upi_id || t.bank_account || '',
        t.payout_reference || t.utr_id || '',
        t.status,
        t.processed_at || '',
        t.created_at,
      ])
    );
  };

  const exportBookingsCsv = () => {
    downloadCsv(
      `finvoyage-180-seats-${dateSuffix}.csv`,
      ['Seat #', 'Status', 'Booker Name', 'Phone', 'Amount', 'UTR Ref', 'Booking Date'],
      filteredSeats.map(s => [
        s.seat_number,
        s.status,
        s.user_name || '',
        s.user_phone || '',
        s.amount,
        s.utr_reference || '',
        s.booking_date,
      ])
    );
  };

  const exportWinnersCsv = () => {
    downloadCsv(
      `finvoyage-winners-${dateSuffix}.csv`,
      ['Draw Month', 'Seat #', 'Winner Name', 'Phone', 'Prize Title', 'Prize Amount', 'Published', 'Broadcast Status', 'Published At'],
      filteredWinners.map(w => [
        w.draw_month,
        w.seat_number,
        w.user_name,
        w.user_phone || '',
        w.prize_title,
        w.prize_amount,
        w.is_published ? 'Yes' : 'Draft',
        w.broadcast_status || 'queued',
        w.published_at || w.created_at,
      ])
    );
  };

  const exportApkCsv = () => {
    downloadCsv(
      `finvoyage-apk-releases-${dateSuffix}.csv`,
      ['Version Name', 'Version Code', 'Title', 'Published', 'Latest', 'Force Update', 'Downloads', 'Size (Bytes)', 'Created At'],
      releases.map(r => [
        r.version_name,
        r.version_code,
        r.release_title || '',
        r.is_published ? 'Yes' : 'Draft',
        r.is_latest ? 'Yes' : 'No',
        r.is_mandatory ? 'Yes' : 'No',
        r.download_count || 0,
        r.file_size_bytes || 0,
        r.created_at,
      ])
    );
  };

  const exportAsyncDataset = async (kind: 'ledger' | 'referrals' | 'notifications' | 'audit') => {
    setAsyncExportBusy(kind);
    setExportNotice(null);
    try {
      if (kind === 'ledger') {
        const res = await fetchWalletLedgerWithDiagnostics();
        if (res.status === 'error') throw new Error(res.error || 'Wallet ledger unavailable');
        const rows = res.data.filter(r => matchesDateRange(r.created_at));
        downloadCsv(
          `finvoyage-wallet-ledger-${dateSuffix}.csv`,
          ['ID', 'User ID', 'Type', 'Amount', 'Before', 'After', 'Description', 'Ref ID', 'Admin', 'Created At'],
          rows.map(r => [
            r.id,
            r.user_id,
            r.type,
            r.amount,
            r.balance_before ?? '',
            r.balance_after ?? '',
            r.description,
            r.reference_id || '',
            r.admin_email || '',
            r.created_at,
          ])
        );
      } else if (kind === 'referrals') {
        const res = await fetchReferralsWithDiagnostics();
        if (res.status === 'error') throw new Error(res.error || 'Referrals table unavailable');
        const rows = res.data.filter(r => matchesDateRange(r.created_at));
        downloadCsv(
          `finvoyage-referrals-${dateSuffix}.csv`,
          ['ID', 'Referrer', 'Referrer ID', 'Referred User', 'Referred ID', 'Reward Amount', 'Status', 'Created At'],
          rows.map(r => [
            r.id,
            r.referrer_name || '',
            r.referrer_id,
            r.referred_user_name || '',
            r.referred_user_id,
            r.reward_amount,
            r.status,
            r.created_at,
          ])
        );
      } else if (kind === 'notifications') {
        const res = await fetchNotifications();
        if (res.error) throw new Error(res.error);
        const rows = res.notifications.filter(n => matchesDateRange(n.sent_at));
        downloadCsv(
          `finvoyage-notifications-${dateSuffix}.csv`,
          ['ID', 'Type', 'Title', 'Message', 'Audience', 'Delivery Status', 'Targeted Count', 'Sent By', 'Sent At'],
          rows.map(n => [
            n.id,
            n.notification_type || 'general',
            n.title,
            n.message,
            n.target_audience,
            n.delivery_status || 'queued',
            n.delivery_count ?? 0,
            n.sent_by,
            n.sent_at,
          ])
        );
      } else if (kind === 'audit') {
        const res = await fetchAdminActivityLogs();
        if (res.status === 'error' && res.data.length === 0) {
          throw new Error(res.error || 'Activity logs unavailable');
        }
        const rows = res.data.filter(l => matchesDateRange(l.created_at));
        downloadCsv(
          `finvoyage-admin-audit-logs-${dateSuffix}.csv`,
          ['Timestamp', 'Admin Email', 'Role', 'Module', 'Action', 'Target ID', 'Result', 'Details'],
          rows.map(l => [
            l.created_at,
            l.admin_email,
            l.admin_role,
            l.module,
            l.action,
            l.target_id || '',
            l.result || 'success',
            l.details,
          ])
        );
      }
    } catch (err) {
      setExportNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setAsyncExportBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
        <div className="flex items-center gap-2 mb-1">
          <BarChart3 className="w-5 h-5 text-blue-600" />
          <h2 className="text-lg font-bold text-slate-900">Production Reports, Filtering &amp; CSV Exports</h2>
        </div>
        <p className="text-xs text-slate-500">
          Filter live operational records across custom date ranges, transaction states, or user queries before exporting CSVs.
        </p>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-800 uppercase tracking-wider">
          <Filter className="w-3.5 h-3.5 text-blue-600" />
          <span>Dynamic Report Filters</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search user, phone, UTR, seat..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            />
          </div>

          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          >
            <option value="all">All Statuses</option>
            <option value="pending">Pending</option>
            <option value="processing">Processing</option>
            <option value="approved">Approved</option>
            <option value="completed">Completed</option>
            <option value="confirmed">Confirmed (Seats)</option>
            <option value="rejected">Rejected</option>
            <option value="active">Active Users</option>
            <option value="inactive">Inactive 30d+ Users</option>
            <option value="blocked">Suspended Users</option>
          </select>

          <input
            type="date"
            value={startDate}
            onChange={e => setStartDate(e.target.value)}
            title="Start Date"
            className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          />

          <div className="flex items-center gap-2">
            <input
              type="date"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              title="End Date"
              className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            />
            {(searchQuery || statusFilter !== 'all' || startDate || endDate) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setStatusFilter('all');
                  setStartDate('');
                  setEndDate('');
                }}
                className="px-2.5 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {exportNotice && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{exportNotice}</span>
        </div>
      )}

      {/* CSV Export Matrix */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-3">
        <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
          Exportable CSV Reports ({isSuperAdmin ? 11 : 10} Datasets)
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <button
            onClick={exportUsersCsv}
            disabled={usersFailed || filteredUsers.length === 0}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              All Users ({filteredUsers.length})
            </span>
            <Download className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={exportActivityStatusUsersCsv}
            disabled={usersFailed || filteredUsers.length === 0}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              Active / Inactive Users
            </span>
            <Download className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={exportDepositsCsv}
            disabled={paymentsFailed || deposits.length === 0}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <ArrowDownLeft className="w-3.5 h-3.5" />
              Deposits ({deposits.length})
            </span>
            <Download className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={exportWithdrawalsCsv}
            disabled={paymentsFailed || withdrawals.length === 0}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <ArrowUpRight className="w-3.5 h-3.5" />
              Withdrawals ({withdrawals.length})
            </span>
            <Download className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => exportAsyncDataset('ledger')}
            disabled={asyncExportBusy === 'ledger'}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <Wallet className="w-3.5 h-3.5" />
              Wallet Ledger
            </span>
            {asyncExportBusy === 'ledger' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            onClick={exportBookingsCsv}
            disabled={seatsFailed || filteredSeats.length === 0}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5" />
              180 Seats ({filteredSeats.length})
            </span>
            <Download className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={exportWinnersCsv}
            disabled={winnersFailed || filteredWinners.length === 0}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <Trophy className="w-3.5 h-3.5" />
              Winners ({filteredWinners.length})
            </span>
            <Download className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => exportAsyncDataset('referrals')}
            disabled={asyncExportBusy === 'referrals'}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <Share2 className="w-3.5 h-3.5" />
              Referrals
            </span>
            {asyncExportBusy === 'referrals' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            onClick={() => exportAsyncDataset('notifications')}
            disabled={asyncExportBusy === 'notifications'}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5" />
              Notifications
            </span>
            {asyncExportBusy === 'notifications' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            onClick={exportApkCsv}
            disabled={releases.length === 0}
            className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <Smartphone className="w-3.5 h-3.5" />
              APK Downloads ({releases.length})
            </span>
            <Download className="w-3.5 h-3.5" />
          </button>

          {isSuperAdmin && (
            <button
              onClick={() => exportAsyncDataset('audit')}
              disabled={asyncExportBusy === 'audit'}
              className="inline-flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-40"
            >
              <span className="flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" />
                Admin Activity Logs
              </span>
              {asyncExportBusy === 'audit' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Report Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">User Base &amp; Wallets</span>
            <Users className="w-4 h-4 text-blue-600" />
          </div>
          {usersFailed ? (
            <p className="text-xs font-bold text-rose-600 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" /> Data unavailable – Database query failed
            </p>
          ) : (
            <div className="space-y-1.5 text-xs">
              <div className="text-2xl font-black text-slate-900 font-mono">
                {filteredUsers.length.toLocaleString()} Users
              </div>
              <div className="flex justify-between text-slate-600 pt-2 border-t border-slate-100">
                <span>Wallet Liquidity:</span>
                {walletColumnsAvailable ? (
                  <span className="font-mono font-bold text-slate-900">₹{totalWalletBalance.toLocaleString()}</span>
                ) : (
                  <span className="font-sans font-bold text-amber-700">Unavailable</span>
                )}
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Suspended Accounts:</span>
                <span className="font-mono font-bold text-rose-600">
                  {filteredUsers.filter(u => u.is_blocked).length}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">180-Seat Occupancy</span>
            <Layers className="w-4 h-4 text-indigo-600" />
          </div>
          {seatsFailed ? (
            <p className="text-xs font-bold text-rose-600 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" /> Data unavailable – Database query failed
            </p>
          ) : (
            <div className="space-y-1.5 text-xs">
              <div className="text-2xl font-black text-indigo-600 font-mono">
                {confirmedSeats.length} / 180 ({((confirmedSeats.length / 180) * 100).toFixed(1)}%)
              </div>
              <div className="flex justify-between text-slate-600 pt-2 border-t border-slate-100">
                <span>Confirmed Volume:</span>
                <span className="font-mono font-bold text-slate-900">₹{totalSeatRevenue.toLocaleString()}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Pending Verification:</span>
                <span className="font-mono font-bold text-amber-600">{pendingSeats.length} seats</span>
              </div>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Deposits Verified</span>
            <ArrowDownLeft className="w-4 h-4 text-emerald-600" />
          </div>
          {paymentsFailed ? (
            <p className="text-xs font-bold text-rose-600 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" /> Data unavailable – Database query failed
            </p>
          ) : (
            <div className="space-y-1.5 text-xs">
              <div className="text-2xl font-black text-emerald-600 font-mono">
                ₹{totalDeposited.toLocaleString()}
              </div>
              <div className="flex justify-between text-slate-600 pt-2 border-t border-slate-100">
                <span>Wallet Deposits (Approved):</span>
                <span className="font-mono font-bold">{depositsApproved.length}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Seat Booking Payments:</span>
                <span className="font-mono font-bold text-blue-700">
                  ₹{totalBookingPaid.toLocaleString()} ({bookingPaymentsApproved.length} conf.)
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Pending Review:</span>
                <span className="font-mono font-bold text-amber-600">
                  {deposits.filter(t => t.status === 'pending').length} dep · {bookingPayments.filter(t => t.status === 'pending').length} seat
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Withdrawals Settled</span>
            <ArrowUpRight className="w-4 h-4 text-rose-600" />
          </div>
          {paymentsFailed ? (
            <p className="text-xs font-bold text-rose-600 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" /> Data unavailable – Database query failed
            </p>
          ) : (
            <div className="space-y-1.5 text-xs">
              <div className="text-2xl font-black text-rose-600 font-mono">
                ₹{totalWithdrawn.toLocaleString()}
              </div>
              <div className="flex justify-between text-slate-600 pt-2 border-t border-slate-100">
                <span>Completed Payouts:</span>
                <span className="font-mono font-bold">{withdrawalsSettled.length}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Pending / Processing:</span>
                <span className="font-mono font-bold text-amber-600">
                  {withdrawals.filter(t => t.status === 'pending' || t.status === 'processing').length}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Winners &amp; Rewards</span>
            <Trophy className="w-4 h-4 text-amber-500" />
          </div>
          {winnersFailed ? (
            <p className="text-xs font-bold text-rose-600 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" /> Data unavailable – Database query failed
            </p>
          ) : (
            <div className="space-y-1.5 text-xs">
              <div className="text-2xl font-black text-slate-900 font-mono">
                {filteredWinners.length} Winners
              </div>
              <div className="flex justify-between text-slate-600 pt-2 border-t border-slate-100">
                <span>Declared Prize Value:</span>
                <span className="font-mono font-bold text-amber-700">₹{totalWinnerPrizes.toLocaleString()}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Published Results:</span>
                <span className="font-mono font-bold text-emerald-700">
                  {filteredWinners.filter(w => w.is_published).length}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">APK Distribution</span>
            <Smartphone className="w-4 h-4 text-blue-600" />
          </div>
          <div className="space-y-1.5 text-xs">
            <div className="text-2xl font-black text-blue-600 font-mono">
              {totalApkDownloads.toLocaleString()} Downloads
            </div>
            <div className="flex justify-between text-slate-600 pt-2 border-t border-slate-100">
              <span>Published Versions:</span>
              <span className="font-mono font-bold">{releases.filter(r => r.is_published).length}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Mandatory Releases:</span>
              <span className="font-mono font-bold text-rose-600">
                {releases.filter(r => r.is_mandatory).length}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
