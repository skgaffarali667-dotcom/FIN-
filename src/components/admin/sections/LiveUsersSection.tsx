import React, { useState, useEffect, useRef } from 'react';
import {
  Users,
  Search,
  ShieldAlert,
  Wallet,
  Phone,
  Mail,
  Lock,
  Unlock,
  PlusCircle,
  MinusCircle,
  X,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Eye,
  CheckCircle2,
  AlertTriangle,
  Layers,
  CreditCard,
  Download,
  UserX,
  UserCheck,
  FileText,
  Save,
  Clock,
} from 'lucide-react';
import {
  FeatureQueryResult,
  PaymentTransaction,
  ReferralRecord,
  SeatBooking,
  UserActivityState,
  UserProfile,
  WalletLedgerEntry,
} from '../../../types/finvoyage';
import {
  updateUserBlockStatus,
  toggleUserDeactivation,
  updateUserAdminNotes,
  adjustUserWallet,
  fetchWalletLedgerWithDiagnostics,
  fetchReferralsWithDiagnostics,
  isRpcAvailableInOpenApi,
} from '../../../lib/finvoyageService';
import {
  countUserReferralsFromRecords,
  doesRecordMatchUser,
} from '../../../lib/finvoyageDomainHelpers';

interface LiveUsersSectionProps {
  users: UserProfile[];
  seats?: SeatBooking[];
  transactions?: PaymentTransaction[];
  usersDiagnostic?: FeatureQueryResult<UserProfile[]> | null;
  presenceNote?: string | null;
  onRefresh: () => void;
}

function getSafeImageSrc(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)) return trimmed;
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  if (/^[A-Za-z0-9+/=\s]{64,}$/.test(trimmed)) {
    return `data:image/jpeg;base64,${trimmed.replace(/\s+/g, '')}`;
  }
  return null;
}

function downloadUsersCsv(rows: UserProfile[]) {
  const headers = [
    'ID',
    'Full Name',
    'Phone',
    'Email',
    'Wallet Balance',
    'Bonus Balance',
    'Activity State',
    'Referral Code',
    'Last Login',
    'Last Active',
    'Registered At',
  ];
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [
    headers.map(esc).join(','),
    ...rows.map(u =>
      [
        u.id,
        u.full_name || '',
        u.phone || '',
        u.email || '',
        u.wallet_balance_available ? u.wallet_balance : 'Unavailable',
        u.bonus_balance_available ? (u.bonus_balance ?? 0) : 'Unavailable',
        u.account_status || (u.is_blocked ? 'suspended' : 'active'),
        u.referral_code || '',
        u.last_login_at || '',
        u.last_active_at || '',
        u.created_at,
      ]
        .map(esc)
        .join(',')
    ),
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `finvoyage-users-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const LiveUsersSection: React.FC<LiveUsersSectionProps> = ({
  users,
  seats = [],
  transactions = [],
  usersDiagnostic,
  presenceNote,
  onRefresh,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState<
    'all' | 'online' | 'active' | 'inactive' | 'deactivated' | 'suspended'
  >('all');
  const [loadingUserId, setLoadingUserId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 15;

  // Profile Modal + Tabs
  const [selectedUserForView, setSelectedUserForView] = useState<UserProfile | null>(null);
  const [profileTab, setProfileTab] = useState<'overview' | 'ledger' | 'payments' | 'bookings'>('overview');
  const [adminNotesDraft, setAdminNotesDraft] = useState('');
  const [isSavingNotes, setIsSavingNotes] = useState(false);
  const [userLedger, setUserLedger] = useState<WalletLedgerEntry[]>([]);
  const [userLedgerNote, setUserLedgerNote] = useState<string | null>(null);
  const [isLoadingLedger, setIsLoadingLedger] = useState(false);

  // Confirm Lifecycle Modal (Activate / Deactivate / Suspend)
  const [confirmAction, setConfirmAction] = useState<{
    user: UserProfile;
    kind: 'suspend' | 'unsuspend' | 'deactivate' | 'activate';
  } | null>(null);

  // Wallet Modal
  const [selectedUserForWallet, setSelectedUserForWallet] = useState<UserProfile | null>(null);
  const [adjustAmount, setAdjustAmount] = useState<number | ''>('');
  const [adjustType, setAdjustType] = useState<'credit' | 'debit'>('credit');
  const [adjustReason, setAdjustReason] = useState('');
  const [isAdjusting, setIsAdjusting] = useState(false);
  const [walletRpcStatus, setWalletRpcStatus] = useState<'checking' | 'available' | 'unavailable'>('checking');
  const walletAdjustIdempotencyRef = useRef<{ fingerprint: string; referenceId: string } | null>(null);
  const [referralsResult, setReferralsResult] = useState<FeatureQueryResult<ReferralRecord[]> | null>(null);

  useEffect(() => {
    let cancelled = false;
    isRpcAvailableInOpenApi('adjust_fundora_wallet_atomic').then(avail => {
      if (!cancelled) {
        setWalletRpcStatus(avail === true ? 'available' : 'unavailable');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedUserForWallet?.id]);

  useEffect(() => {
    let cancelled = false;
    fetchReferralsWithDiagnostics().then(res => {
      if (!cancelled) {
        setReferralsResult(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [users.length]);

  useEffect(() => {
    if (!selectedUserForView) return;
    setAdminNotesDraft(selectedUserForView.admin_notes || '');
    setProfileTab('overview');
    const loadUserLedger = () => {
      setIsLoadingLedger(true);
      fetchWalletLedgerWithDiagnostics(selectedUserForView.id).then(res => {
        setUserLedger(res.data);
        setUserLedgerNote(res.error);
        setIsLoadingLedger(false);
      });
    };
    loadUserLedger();
    const handleRealtime = (event: Event) => {
      const table = (event as CustomEvent<{ table?: string }>).detail?.table;
      if (table === 'wallet_transactions') {
        loadUserLedger();
      }
    };
    window.addEventListener('finvoyage:realtime', handleRealtime);
    return () => window.removeEventListener('finvoyage:realtime', handleRealtime);
  }, [selectedUserForView]);

  const getUserState = (u: UserProfile): UserActivityState =>
    u.account_status ||
    (u.is_blocked ? 'suspended' : u.is_deactivated ? 'deactivated' : u.is_online ? 'online' : 'active');

  const filteredUsers = users.filter(user => {
    const q = searchTerm.toLowerCase().trim();
    const matchesSearch =
      !q ||
      (user.full_name && user.full_name.toLowerCase().includes(q)) ||
      (user.email && user.email.toLowerCase().includes(q)) ||
      (user.phone && user.phone.toLowerCase().includes(q)) ||
      (user.referral_code && user.referral_code.toLowerCase().includes(q)) ||
      (user.referred_by && user.referred_by.toLowerCase().includes(q)) ||
      (user.customer_id && user.customer_id.toLowerCase().includes(q)) ||
      `fv-${user.id}`.toLowerCase().includes(q) ||
      user.id.toLowerCase().includes(q);

    if (!matchesSearch) return false;
    const st = getUserState(user);
    if (filterStatus === 'online') return user.is_online;
    if (filterStatus === 'active') return st === 'active' || st === 'online';
    if (filterStatus === 'inactive') return st === 'inactive';
    if (filterStatus === 'deactivated') return Boolean(user.is_deactivated);
    if (filterStatus === 'suspended') return Boolean(user.is_blocked);
    return true;
  });

  const totalPages = Math.ceil(filteredUsers.length / pageSize) || 1;
  const paginatedUsers = filteredUsers.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const referralsTableReady =
    referralsResult !== null &&
    referralsResult.status !== 'error' &&
    referralsResult.status !== 'unconfigured' &&
    (referralsResult.status === 'success' ||
      (referralsResult.status === 'empty' && !users.some(u => Boolean(u.referred_by))));

  const detectedUserCols = usersDiagnostic?.detectedColumns || [];
  const userSchemaDetected = detectedUserCols.length > 0;
  const blockSupported = userSchemaDetected
    ? detectedUserCols.includes('is_blocked')
    : users.some(u => u.is_blocked_available);
  const adminNotesSupported = userSchemaDetected
    ? detectedUserCols.includes('admin_notes')
    : users.some(u => u.admin_notes_available);

  const countUserMetrics = (user: UserProfile) => {
    const uDeposits = transactions.filter(
      t => (t.type === 'deposit' || t.type === 'booking') && doesRecordMatchUser(user, t)
    );
    const uWithdrawals = transactions.filter(
      t => t.type === 'withdrawal' && doesRecordMatchUser(user, t)
    );
    const uSeats = seats.filter(
      s => s.status !== 'cancelled' && doesRecordMatchUser(user, s)
    );

    const uRefs: number | null = referralsTableReady
      ? countUserReferralsFromRecords(user, referralsResult.data)
      : null;

    return {
      depositsTotal: uDeposits
        .filter(t => t.status === 'approved' || t.status === 'completed')
        .reduce((a, b) => a + b.amount, 0),
      depositsCount: uDeposits.length,
      withdrawalsTotal: uWithdrawals
        .filter(t => t.status === 'completed' || t.status === 'approved')
        .reduce((a, b) => a + b.amount, 0),
      withdrawalsCount: uWithdrawals.length,
      seatsCount: uSeats.length,
      referralsCount: uRefs,
    };
  };

  const executeLifecycleConfirm = async () => {
    if (!confirmAction) return;
    const { user, kind } = confirmAction;
    setLoadingUserId(user.id);
    setConfirmAction(null);
    setFeedback(null);
    try {
      if (kind === 'suspend' || kind === 'unsuspend') {
        const block = kind === 'suspend';
        await updateUserBlockStatus(user.id, block);
        setFeedback({
          type: 'success',
          message: `${user.full_name || user.id} has been ${block ? 'suspended' : 'unsuspended'}.`,
        });
      } else {
        const deact = kind === 'deactivate';
        await toggleUserDeactivation(user.id, deact);
        setFeedback({
          type: 'success',
          message: `${user.full_name || user.id} has been ${deact ? 'deactivated (account & history preserved)' : 'reactivated'}.`,
        });
      }
      onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoadingUserId(null);
    }
  };

  const handleSaveNotes = async () => {
    if (!selectedUserForView) return;
    if (!adminNotesSupported) {
      setFeedback({
        type: 'error',
        message: 'Admin Notes are unavailable: column "admin_notes" is not present on public.users.',
      });
      return;
    }
    setIsSavingNotes(true);
    setFeedback(null);
    try {
      await updateUserAdminNotes(selectedUserForView.id, adminNotesDraft);
      setSelectedUserForView(prev => (prev ? { ...prev, admin_notes: adminNotesDraft } : null));
      setFeedback({
        type: 'success',
        message: `Admin notes saved for ${selectedUserForView.full_name || selectedUserForView.id}.`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsSavingNotes(false);
    }
  };

  const handleWalletAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUserForWallet || !adjustAmount || adjustAmount <= 0) return;
    if (!selectedUserForWallet.wallet_balance_available || walletRpcStatus !== 'available') {
      setFeedback({
        type: 'error',
        message: !selectedUserForWallet.wallet_balance_available
          ? 'Wallet adjustment is unavailable: wallet_balance data could not be loaded for this user.'
          : 'Wallet adjustment is unavailable: atomic RPC adjust_fundora_wallet_atomic is not available on Supabase.',
      });
      return;
    }

    const cleanReason = adjustReason.trim() || 'Admin Manual Adjustment';
    const delta = adjustType === 'credit' ? Number(adjustAmount) : -Number(adjustAmount);
    const fingerprint = `${selectedUserForWallet.id}|${adjustType}|${delta}|${cleanReason}`;
    if (
      !walletAdjustIdempotencyRef.current ||
      walletAdjustIdempotencyRef.current.fingerprint !== fingerprint
    ) {
      const uniqueToken =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      walletAdjustIdempotencyRef.current = {
        fingerprint,
        referenceId: `wallet:${selectedUserForWallet.id}:${adjustType}:${uniqueToken}`,
      };
    }
    const stableReferenceId = walletAdjustIdempotencyRef.current.referenceId;

    setIsAdjusting(true);
    setFeedback(null);
    try {
      await adjustUserWallet(
        selectedUserForWallet.id,
        delta,
        cleanReason,
        adjustType,
        stableReferenceId
      );
      walletAdjustIdempotencyRef.current = null;
      setFeedback({
        type: 'success',
        message: `Wallet updated (₹${delta > 0 ? '+' : ''}${delta}) for ${selectedUserForWallet.full_name || selectedUserForWallet.id}.`,
      });
      setSelectedUserForWallet(null);
      setAdjustAmount('');
      setAdjustReason('');
      onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: `Error adjusting wallet: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsAdjusting(false);
    }
  };

  const selectedUserBookings = selectedUserForView
    ? seats.filter(
        s => s.status !== 'cancelled' && doesRecordMatchUser(selectedUserForView, s)
      )
    : [];

  const selectedUserTransactions = selectedUserForView
    ? transactions.filter(t => doesRecordMatchUser(selectedUserForView, t))
    : [];

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Users className="w-5 h-5 text-blue-600" />
              <h2 className="text-lg font-bold text-slate-900">Live User Lifecycle &amp; Profile Management</h2>
            </div>
            <p className="text-xs text-slate-500">
              Real Android APK users (<code className="font-mono text-blue-700 font-semibold">public.{usersDiagnostic?.tableProbed || 'users'}</code>) with presence tracking, 30-day activity tracking, notes, and safe deactivation.
            </p>
            {usersDiagnostic?.endpointProbed && (
              <p className="text-[11px] font-mono text-slate-400 mt-0.5 break-all">
                Endpoint: {usersDiagnostic.endpointProbed}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search name, phone, email, ID..."
                value={searchTerm}
                onChange={e => {
                  setSearchTerm(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
              />
            </div>

            <button
              onClick={() => downloadUsersCsv(filteredUsers)}
              disabled={filteredUsers.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV ({filteredUsers.length})</span>
            </button>
          </div>
        </div>

        {/* Filter Chips */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 text-xs">
          {(
            [
              { id: 'all', label: `All (${users.length})` },
              { id: 'online', label: `Online Now (${users.filter(u => u.is_online).length})` },
              {
                id: 'active',
                label: `Active <30d (${users.filter(u => {
                  const s = getUserState(u);
                  return s === 'active' || s === 'online';
                }).length})`,
              },
              {
                id: 'inactive',
                label: `Inactive >=30d (${users.filter(u => getUserState(u) === 'inactive').length})`,
              },
              {
                id: 'deactivated',
                label: `Deactivated (${users.filter(u => u.is_deactivated).length})`,
              },
              {
                id: 'suspended',
                label: `Suspended (${users.filter(u => u.is_blocked).length})`,
              },
            ] as const
          ).map(tab => (
            <button
              key={tab.id}
              onClick={() => {
                setFilterStatus(tab.id);
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer ${
                filterStatus === tab.id
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {usersDiagnostic?.status === 'error' && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-900 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">
              User Directory Query Failed (Probed: public.{usersDiagnostic.tableProbed})
            </span>
            {usersDiagnostic.endpointProbed && (
              <span className="font-mono text-[10px] text-rose-800 block break-all">
                Endpoint: {usersDiagnostic.endpointProbed}
              </span>
            )}
            <span className="font-mono text-[11px] text-rose-700">{usersDiagnostic.error}</span>
          </div>
        </div>
      )}

      {(presenceNote || (users.length > 0 && !users.some(u => u.presence_available))) && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            {presenceNote || `Presence heartbeat columns (last_active_at / is_online) are not yet deployed on ${usersDiagnostic?.tableProbed || 'users'}.`}
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button onClick={() => setFeedback(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Users Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-semibold text-[11px]">
              <tr>
                <th className="py-3 px-4">User Details</th>
                <th className="py-3 px-4">Contact</th>
                <th className="py-3 px-4">Wallet &amp; Volume</th>
                <th className="py-3 px-4">Seats / Refs</th>
                <th className="py-3 px-4">Presence &amp; Last Active</th>
                <th className="py-3 px-4">Account State</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedUsers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-500">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Users className="w-8 h-8 text-slate-300" />
                      <p className="text-sm font-semibold text-slate-700">No matching users found</p>
                      <p className="text-xs text-slate-400 max-w-md">
                        {users.length === 0
                          ? `The public.${usersDiagnostic?.tableProbed || 'users'} table returned 0 records.`
                          : 'Try adjusting your search or activity filter.'}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                paginatedUsers.map((user, idx) => {
                  const metrics = countUserMetrics(user);
                  const state = getUserState(user);

                  return (
                    <tr key={user.id || `user-${user.phone || idx}-${idx}`} className="hover:bg-slate-50 transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center font-bold text-xs shrink-0">
                            {(user.full_name || 'U').charAt(0).toUpperCase()}
                          </div>
                          <div>
                            <button
                              onClick={() => setSelectedUserForView(user)}
                              className="font-bold text-slate-900 hover:text-blue-600 transition-colors text-left cursor-pointer flex items-center gap-1.5"
                            >
                              <span>{user.full_name || 'Anonymous User'}</span>
                              <Eye className="w-3 h-3 text-slate-400" />
                            </button>
                            <div className="text-[11px] text-slate-400 font-mono">
                              ID: {user.id.substring(0, 14)}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="space-y-0.5">
                          {user.phone ? (
                            <div className="flex items-center gap-1.5 text-slate-800 font-mono">
                              <Phone className="w-3 h-3 text-slate-400" />
                              <span>{user.phone}</span>
                            </div>
                          ) : (
                            <span className="text-slate-400 font-mono italic">No phone</span>
                          )}
                          {user.email && (
                            <div className="flex items-center gap-1.5 text-slate-500 text-[11px]">
                              <Mail className="w-3 h-3 text-slate-400" />
                              <span className="truncate max-w-[140px]">{user.email}</span>
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4 font-mono">
                        <div className="font-bold text-slate-900">
                          {user.wallet_balance_available ? (
                            `₹${user.wallet_balance.toLocaleString()}`
                          ) : (
                            <span className="text-[11px] font-sans font-semibold text-amber-700">Unavailable</span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {user.total_earning !== undefined
                            ? `Earned: ₹${Number(user.total_earning).toLocaleString()} · `
                            : ''}
                          Paid: ₹{metrics.depositsTotal.toLocaleString()} · Wd: ₹{metrics.withdrawalsTotal.toLocaleString()}
                        </div>
                      </td>

                      <td className="py-3 px-4 font-mono text-[11px] text-slate-700">
                        <div>{metrics.seatsCount} seats</div>
                        {metrics.referralsCount === null ? (
                          <div className="text-[10px] font-sans font-semibold text-amber-700">
                            Refs: Unavailable / Pending SQL
                          </div>
                        ) : (
                          <div className="text-[10px] text-slate-400">
                            {metrics.referralsCount} referrals
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        {user.is_online ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            Live Online
                          </span>
                        ) : (
                          <div className="text-[11px] text-slate-500">
                            <span>
                              {user.last_active_at || user.last_login_at
                                ? new Date(user.last_active_at || user.last_login_at!).toLocaleDateString()
                                : user.presence_available
                                ? 'No pulse yet'
                                : 'Pending SQL'}
                            </span>
                            <span className="block text-[10px] text-slate-400">
                              Joined {new Date(user.created_at).toLocaleDateString()}
                            </span>
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        {state === 'suspended' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-md">
                            <ShieldAlert className="w-3 h-3" />
                            Suspended
                          </span>
                        ) : state === 'deactivated' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 bg-slate-200 px-2 py-0.5 rounded-md">
                            <UserX className="w-3 h-3" />
                            Deactivated
                          </span>
                        ) : state === 'inactive' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-md">
                            <Clock className="w-3 h-3" />
                            Inactive (&ge;30d)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
                            <CheckCircle2 className="w-3 h-3" />
                            {state === 'online' ? 'Online' : 'Active'}
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => setSelectedUserForView(user)}
                            className="px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                          >
                            Profile
                          </button>

                          <button
                            onClick={() => {
                              setSelectedUserForWallet(user);
                              setAdjustAmount('');
                              setAdjustReason('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer"
                          >
                            <Wallet className="w-3.5 h-3.5 text-blue-600" />
                            <span>Wallet</span>
                          </button>

                          {loadingUserId === user.id ? (
                            <Loader2 className="w-4 h-4 text-slate-400 animate-spin" />
                          ) : (
                            <>
                              <button
                                onClick={() =>
                                  setConfirmAction({
                                    user,
                                    kind: user.is_deactivated ? 'activate' : 'deactivate',
                                  })
                                }
                                className={`p-1.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                                  user.is_deactivated
                                    ? 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                                    : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                                }`}
                                title={user.is_deactivated ? 'Reactivate user' : 'Deactivate user (preserve history)'}
                              >
                                {user.is_deactivated ? (
                                  <UserCheck className="w-3.5 h-3.5" />
                                ) : (
                                  <UserX className="w-3.5 h-3.5" />
                                )}
                              </button>

                              <button
                                disabled={!blockSupported}
                                onClick={() =>
                                  setConfirmAction({
                                    user,
                                    kind: user.is_blocked ? 'unsuspend' : 'suspend',
                                  })
                                }
                                className={`p-1.5 rounded-lg border text-xs transition-colors ${
                                  !blockSupported
                                    ? 'border-slate-200 text-slate-300 cursor-not-allowed'
                                    : user.is_blocked
                                    ? 'border-emerald-200 text-emerald-700 hover:bg-emerald-50 cursor-pointer'
                                    : 'border-rose-200 text-rose-600 hover:bg-rose-50 cursor-pointer'
                                }`}
                                title={
                                  !blockSupported
                                    ? 'Suspend unavailable — is_blocked column not present on public.users'
                                    : user.is_blocked
                                    ? 'Unsuspend user account'
                                    : 'Suspend user account'
                                }
                              >
                                {user.is_blocked ? (
                                  <Unlock className="w-3.5 h-3.5" />
                                ) : (
                                  <Lock className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Strip */}
        {filteredUsers.length > pageSize && (
          <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
            <div>
              Showing {(currentPage - 1) * pageSize + 1} to{' '}
              {Math.min(currentPage * pageSize, filteredUsers.length)} of {filteredUsers.length} users
            </div>
            <div className="flex items-center gap-2">
              <button
                disabled={currentPage === 1}
                onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                className="p-1.5 border border-slate-200 rounded-lg hover:bg-white disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="font-semibold text-slate-700">
                Page {currentPage} of {totalPages}
              </span>
              <button
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                className="p-1.5 border border-slate-200 rounded-lg hover:bg-white disabled:opacity-40 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Enhanced User Details Profile, Ledger & Notes Modal */}
      {selectedUserForView && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 sm:p-8 max-w-3xl w-full border border-slate-200 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-3">
                {getSafeImageSrc(selectedUserForView.profile_photo_base64) ? (
                  <img
                    src={getSafeImageSrc(selectedUserForView.profile_photo_base64)!}
                    alt={selectedUserForView.full_name || 'User profile'}
                    className="w-10 h-10 rounded-xl object-cover border border-slate-200"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center font-bold text-sm">
                    {(selectedUserForView.full_name || 'U').charAt(0).toUpperCase()}
                  </div>
                )}
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {selectedUserForView.full_name || 'Registered User'}
                  </h3>
                  <p className="text-xs text-slate-500 font-mono">ID: {selectedUserForView.id}</p>
                </div>
              </div>
              <button
                onClick={() => setSelectedUserForView(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Sub-Tabs */}
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl text-xs font-bold mb-5">
              {(
                [
                  { id: 'overview', label: 'Overview & Notes' },
                  { id: 'ledger', label: `Wallet Ledger (${userLedger.length})` },
                  { id: 'payments', label: `Deposits & Payouts (${selectedUserTransactions.length})` },
                  { id: 'bookings', label: `Bookings (${selectedUserBookings.length})` },
                ] as const
              ).map(t => (
                <button
                  key={t.id}
                  onClick={() => setProfileTab(t.id)}
                  className={`flex-1 py-1.5 px-3 rounded-lg transition-colors cursor-pointer ${
                    profileTab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {profileTab === 'overview' && (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <div>
                    <span className="text-slate-400 block mb-0.5">Mobile</span>
                    <span className="font-bold text-slate-900 font-mono">
                      {selectedUserForView.phone || 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block mb-0.5">Email</span>
                    <span className="font-semibold text-slate-800 truncate block">
                      {selectedUserForView.email || 'None'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block mb-0.5">Wallet Balance</span>
                    {selectedUserForView.wallet_balance_available ? (
                      <span className="font-extrabold text-blue-700 font-mono">
                        ₹{selectedUserForView.wallet_balance.toLocaleString()}
                      </span>
                    ) : (
                      <span className="font-semibold text-amber-700">Unavailable</span>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-400 block mb-0.5">Total Earning</span>
                    {selectedUserForView.total_earning !== undefined ? (
                      <span className="font-extrabold text-emerald-700 font-mono">
                        ₹{Number(selectedUserForView.total_earning).toLocaleString()}
                      </span>
                    ) : (
                      <span className="font-semibold text-slate-400">Unavailable</span>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-400 block mb-0.5">Referral Code</span>
                    {selectedUserForView.referral_code ? (
                      <span className="font-mono font-bold text-slate-800">
                        {selectedUserForView.referral_code}
                      </span>
                    ) : selectedUserForView.referral_code_available ? (
                      <span className="font-mono text-slate-400">Not assigned</span>
                    ) : (
                      <span className="font-semibold text-amber-700">Unavailable / Pending SQL</span>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-400 block mb-0.5">Referred By</span>
                    <span className="font-mono font-semibold text-slate-800">
                      {selectedUserForView.referred_by || '—'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                    <span className="text-slate-400 block mb-0.5">Registered On</span>
                    <span className="font-medium text-slate-800">
                      {new Date(selectedUserForView.created_at).toLocaleString()}
                    </span>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                    <span className="text-slate-400 block mb-0.5">Last Login</span>
                    <span className="font-medium text-slate-800">
                      {selectedUserForView.last_login_at
                        ? new Date(selectedUserForView.last_login_at).toLocaleString()
                        : 'Not recorded'}
                    </span>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                    <span className="text-slate-400 block mb-0.5">Last Active Pulse</span>
                    <span className="font-medium text-slate-800">
                      {selectedUserForView.last_active_at
                        ? new Date(selectedUserForView.last_active_at).toLocaleString()
                        : selectedUserForView.presence_available
                        ? 'Offline / No pulse'
                        : 'Pending SQL'}
                    </span>
                  </div>
                </div>

                {getSafeImageSrc(selectedUserForView.cover_photo_base64) && (
                  <div className="rounded-xl overflow-hidden border border-slate-200 h-28 bg-slate-100">
                    <img
                      src={getSafeImageSrc(selectedUserForView.cover_photo_base64)!}
                      alt="User cover"
                      className="w-full h-full object-cover"
                    />
                  </div>
                )}

                {/* Profile & Nominee Details */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <div>
                    <span className="text-slate-400 block mb-0.5">Bio</span>
                    <span className="font-medium text-slate-800 whitespace-pre-wrap">
                      {selectedUserForView.bio && selectedUserForView.bio.trim()
                        ? selectedUserForView.bio
                        : 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block mb-0.5">Address</span>
                    <span className="font-medium text-slate-800 whitespace-pre-wrap">
                      {selectedUserForView.address && selectedUserForView.address.trim()
                        ? selectedUserForView.address
                        : 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block mb-0.5">Nominee Name</span>
                    <span className="font-semibold text-slate-800">
                      {selectedUserForView.nominee_name && selectedUserForView.nominee_name.trim()
                        ? selectedUserForView.nominee_name
                        : 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block mb-0.5">Nominee Relation</span>
                    <span className="font-medium text-slate-800">
                      {selectedUserForView.nominee_relation && selectedUserForView.nominee_relation.trim()
                        ? selectedUserForView.nominee_relation
                        : 'Not provided'}
                    </span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-slate-400 block mb-0.5">Nominee Address</span>
                    <span className="font-medium text-slate-800 whitespace-pre-wrap">
                      {selectedUserForView.nominee_address && selectedUserForView.nominee_address.trim()
                        ? selectedUserForView.nominee_address
                        : 'Not provided'}
                    </span>
                  </div>
                </div>

                {/* Admin Notes */}
                <div className="pt-2 border-t border-slate-100">
                  <label className="font-bold text-slate-800 flex items-center gap-1.5 mb-2">
                    <FileText className="w-3.5 h-3.5 text-blue-600" />
                    <span>Internal Admin Notes</span>
                  </label>
                  {!adminNotesSupported && (
                    <div className="mb-2 p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900">
                      Unavailable — column <code className="font-mono font-semibold">admin_notes</code> is not present on <code className="font-mono font-semibold">public.users</code>.
                    </div>
                  )}
                  <textarea
                    rows={3}
                    value={adminNotesDraft}
                    disabled={!adminNotesSupported}
                    onChange={e => setAdminNotesDraft(e.target.value)}
                    placeholder={
                      adminNotesSupported
                        ? 'Record verification remarks, KYC status, or payout support context...'
                        : 'Admin notes unavailable on current schema'
                    }
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60 disabled:cursor-not-allowed"
                  />
                  <div className="mt-2 flex justify-end">
                    <button
                      type="button"
                      disabled={isSavingNotes || !adminNotesSupported}
                      onClick={handleSaveNotes}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isSavingNotes ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                      <span>Save Admin Notes</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {profileTab === 'ledger' && (
              <div className="space-y-3 text-xs">
                {userLedgerNote && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900">
                    <strong>Wallet Ledger Notice:</strong> {userLedgerNote}
                  </div>
                )}
                {isLoadingLedger ? (
                  <div className="py-8 text-center text-slate-400">
                    <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" />
                    Loading ledger...
                  </div>
                ) : userLedgerNote ? (
                  <p className="text-rose-600 py-6 text-center font-medium">
                    Unable to load wallet transactions for this user.
                  </p>
                ) : userLedger.length === 0 ? (
                  <p className="text-slate-400 italic py-6 text-center">
                    No entries found in public.wallet_transactions for this user.
                  </p>
                ) : (
                  <div className="space-y-1.5 max-h-64 overflow-y-auto">
                    {userLedger.map((item, idx) => (
                      <div
                        key={`${item.id || 'ledger'}:${item.created_at}:${idx}`}
                        className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl border border-slate-100"
                      >
                        <div>
                          <span className="font-bold uppercase text-[10px] px-2 py-0.5 rounded bg-slate-200 text-slate-700 mr-2">
                            {item.type}
                          </span>
                          <span className="font-medium text-slate-800">{item.description}</span>
                          <span className="block text-[10px] text-slate-400 mt-0.5 font-mono">
                            {new Date(item.created_at).toLocaleString()}
                            {item.balance_before !== null && item.balance_after !== null
                              ? ` · ₹${item.balance_before} → ₹${item.balance_after}`
                              : ''}
                          </span>
                        </div>
                        <span
                          className={`font-mono font-bold ${
                            item.amount >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {item.amount >= 0 ? `+₹${item.amount}` : `-₹${Math.abs(item.amount)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {profileTab === 'payments' && (
              <div className="space-y-1.5 max-h-64 overflow-y-auto text-xs">
                {selectedUserTransactions.length === 0 ? (
                  <p className="text-slate-400 italic py-6 text-center">
                    No deposit or withdrawal requests linked to this user.
                  </p>
                ) : (
                  selectedUserTransactions.map((t, idx) => (
                    <div
                      key={`${t.source_table || 'tx'}:${t.type}:${t.id}:${idx}`}
                      className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl border border-slate-100"
                    >
                      <div>
                        <span className="uppercase font-bold text-slate-800 mr-2">{t.type}</span>
                        <span className="font-mono text-slate-500">{t.utr_id || t.upi_id || '-'}</span>
                        <span className="block text-[10px] text-slate-400">
                          {new Date(t.created_at).toLocaleString()}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="font-mono font-bold text-slate-900 block">₹{t.amount}</span>
                        <span className="uppercase font-bold text-[10px] px-2 py-0.5 rounded bg-slate-200 text-slate-700">
                          {t.status}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {profileTab === 'bookings' && (
              <div className="space-y-1.5 max-h-64 overflow-y-auto text-xs">
                {selectedUserBookings.length === 0 ? (
                  <p className="text-slate-400 italic py-6 text-center">
                    No seat bookings linked to this user ID or phone.
                  </p>
                ) : (
                  selectedUserBookings.map((b, idx) => (
                    <div
                      key={`${b.id || 'bk'}:${b.seat_number}:${idx}`}
                      className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl border border-slate-100"
                    >
                      <span className="font-mono font-bold text-slate-900 flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-blue-600" />
                        Seat #{b.seat_number}
                      </span>
                      <span className="font-mono text-slate-600">₹{b.amount}</span>
                      <span className="uppercase font-bold text-[10px] px-2 py-0.5 rounded bg-blue-100 text-blue-800">
                        {b.status}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}

            <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setSelectedUserForView(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lifecycle Confirmation Modal (Never Delete User) */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl text-xs space-y-4">
            <h3 className="text-base font-bold text-slate-900 capitalize">
              Confirm Account {confirmAction.kind}
            </h3>
            <p className="text-slate-600 leading-relaxed">
              {confirmAction.kind === 'deactivate'
                ? `Deactivating ${confirmAction.user.full_name || confirmAction.user.id} sets is_active = false on public.${usersDiagnostic?.tableProbed || 'users'} while keeping all history intact. You can reactivate this account anytime.`
                : confirmAction.kind === 'activate'
                ? `Reactivating ${confirmAction.user.full_name || confirmAction.user.id} sets is_active = true on public.${usersDiagnostic?.tableProbed || 'users'}.`
                : confirmAction.kind === 'suspend'
                ? `Suspending ${confirmAction.user.full_name || confirmAction.user.id} flags is_blocked = true immediately in public.${usersDiagnostic?.tableProbed || 'users'}.`
                : `Restoring ${confirmAction.user.full_name || confirmAction.user.id} clears the suspension lock.`}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeLifecycleConfirm}
                className={`px-4 py-2 font-bold text-white rounded-lg cursor-pointer ${
                  confirmAction.kind === 'suspend' || confirmAction.kind === 'deactivate'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                Confirm {confirmAction.kind}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Wallet Adjustment Modal */}
      {selectedUserForWallet && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900">Adjust Real Wallet Balance</h3>
              <button
                onClick={() => setSelectedUserForWallet(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-500 mb-4">
              Audited balance update in Supabase database for <strong>{selectedUserForWallet.full_name}</strong> (Current:{' '}
              {selectedUserForWallet.wallet_balance_available
                ? `₹${selectedUserForWallet.wallet_balance.toLocaleString()}`
                : 'Unavailable'}
              ).
            </p>

            {(!selectedUserForWallet.wallet_balance_available || walletRpcStatus !== 'available') && (
              <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900">
                {walletRpcStatus === 'checking'
                  ? 'Checking availability of atomic RPC adjust_fundora_wallet_atomic...'
                  : !selectedUserForWallet.wallet_balance_available
                  ? 'Wallet adjustment is unavailable because wallet_balance data could not be loaded for this user.'
                  : 'Wallet adjustment is disabled because atomic RPC adjust_fundora_wallet_atomic is not available on Supabase. No balance changes will be simulated.'}
              </div>
            )}

            <form onSubmit={handleWalletAdjustSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  disabled={!selectedUserForWallet.wallet_balance_available || walletRpcStatus !== 'available'}
                  onClick={() => setAdjustType('credit')}
                  className={`py-1.5 text-xs font-bold rounded-md flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    adjustType === 'credit' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>Credit (+)</span>
                </button>
                <button
                  type="button"
                  disabled={!selectedUserForWallet.wallet_balance_available || walletRpcStatus !== 'available'}
                  onClick={() => setAdjustType('debit')}
                  className={`py-1.5 text-xs font-bold rounded-md flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    adjustType === 'debit' ? 'bg-white text-rose-700 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  <MinusCircle className="w-3.5 h-3.5" />
                  <span>Debit (-)</span>
                </button>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Amount (₹)</label>
                <input
                  type="number"
                  required
                  min={1}
                  disabled={!selectedUserForWallet.wallet_balance_available || walletRpcStatus !== 'available'}
                  value={adjustAmount}
                  onChange={e => setAdjustAmount(e.target.value ? Number(e.target.value) : '')}
                  placeholder="e.g. 500"
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Reason / Audit Reference</label>
                <input
                  type="text"
                  required
                  disabled={!selectedUserForWallet.wallet_balance_available || walletRpcStatus !== 'available'}
                  value={adjustReason}
                  onChange={e => setAdjustReason(e.target.value)}
                  placeholder="e.g. Deposit verified / Winner prize credit"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    walletAdjustIdempotencyRef.current = null;
                    setSelectedUserForWallet(null);
                  }}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isAdjusting ||
                    !selectedUserForWallet.wallet_balance_available ||
                    walletRpcStatus !== 'available'
                  }
                  className="px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                >
                  {isAdjusting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  <span>Execute {adjustType === 'credit' ? 'Credit' : 'Debit'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
