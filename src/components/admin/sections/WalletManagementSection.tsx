import React, { useEffect, useRef, useState } from 'react';
import {
  Wallet,
  PlusCircle,
  MinusCircle,
  Search,
  History,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  X,
} from 'lucide-react';
import { UserProfile, PaymentTransaction, WalletLedgerEntry, FeatureQueryResult } from '../../../types/finvoyage';
import {
  adjustUserWallet,
  fetchWalletLedgerWithDiagnostics,
  isRpcAvailableInOpenApi,
} from '../../../lib/finvoyageService';

interface WalletManagementSectionProps {
  users: UserProfile[];
  transactions: PaymentTransaction[];
  usersDiagnostic?: FeatureQueryResult<UserProfile[]> | null;
  onRefresh: () => void;
}

export const WalletManagementSection: React.FC<WalletManagementSectionProps> = ({
  users,
  usersDiagnostic,
  onRefresh,
}) => {
  const [subTab, setSubTab] = useState<'wallets' | 'ledger'>('wallets');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedUser, setSelectedUser] = useState<UserProfile | null>(null);
  const [amount, setAmount] = useState<number | ''>('');
  const [type, setType] = useState<'credit' | 'debit'>('credit');
  const [reason, setReason] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const pendingIdempotencyRef = useRef<{ fingerprint: string; referenceId: string } | null>(null);

  const [ledgerRes, setLedgerRes] = useState<FeatureQueryResult<WalletLedgerEntry[]> | null>(null);
  const [isLoadingLedger, setIsLoadingLedger] = useState(false);
  const [walletRpcStatus, setWalletRpcStatus] = useState<'checking' | 'available' | 'unavailable'>('checking');

  const loadLedger = async () => {
    setIsLoadingLedger(true);
    const res = await fetchWalletLedgerWithDiagnostics();
    setLedgerRes(res);
    setIsLoadingLedger(false);
  };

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
  }, [selectedUser?.id]);

  useEffect(() => {
    if (subTab !== 'ledger') return;
    loadLedger();
    const handleRealtime = (event: Event) => {
      const table = (event as CustomEvent<{ table?: string }>).detail?.table;
      if (table === 'wallet_transactions') {
        loadLedger();
      }
    };
    window.addEventListener('finvoyage:realtime', handleRealtime);
    return () => window.removeEventListener('finvoyage:realtime', handleRealtime);
  }, [subTab]);

  const usersQueryFailed = usersDiagnostic?.status === 'error';
  const walletColumnsAvailable =
    !usersQueryFailed &&
    users.length > 0 &&
    users.some(u => Boolean(u.wallet_balance_available));
  const bonusColumnsAvailable =
    !usersQueryFailed &&
    users.length > 0 &&
    users.some(u => Boolean(u.bonus_balance_available));
  const totalBalance = users.reduce(
    (acc, u) => acc + (u.wallet_balance_available ? u.wallet_balance : 0),
    0
  );
  const totalBonus = users.reduce(
    (acc, u) => acc + (u.bonus_balance_available ? (u.bonus_balance ?? 0) : 0),
    0
  );
  const canAdjustSelectedUser =
    Boolean(selectedUser?.wallet_balance_available) && walletRpcStatus === 'available';

  const filteredUsers = users.filter(u => {
    const q = searchTerm.toLowerCase();
    return (
      (u.full_name && u.full_name.toLowerCase().includes(q)) ||
      (u.phone && u.phone.includes(q)) ||
      u.id.toLowerCase().includes(q)
    );
  });

  const ledgerEntries = (ledgerRes?.data || []).filter(l => {
    if (!searchTerm.trim()) return true;
    const q = searchTerm.toLowerCase();
    return (
      l.user_id.toLowerCase().includes(q) ||
      (l.user_name && l.user_name.toLowerCase().includes(q)) ||
      l.description.toLowerCase().includes(q) ||
      l.type.toLowerCase().includes(q)
    );
  });

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser || !amount || amount <= 0) return;
    if (!selectedUser.wallet_balance_available || walletRpcStatus !== 'available') {
      setFeedback({
        type: 'error',
        message:
          !selectedUser.wallet_balance_available
            ? 'Wallet adjustment is unavailable: wallet_balance data could not be loaded for this user.'
            : 'Wallet adjustment is unavailable: atomic RPC public.adjust_fundora_wallet_atomic is not available in Supabase.',
      });
      return;
    }

    const cleanReason = reason.trim() || 'Admin Manual Ledger Adjustment';
    const delta = type === 'credit' ? Number(amount) : -Number(amount);
    const fingerprint = `${selectedUser.id}|${type}|${delta}|${cleanReason}`;
    if (!pendingIdempotencyRef.current || pendingIdempotencyRef.current.fingerprint !== fingerprint) {
      const uniqueToken =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      pendingIdempotencyRef.current = {
        fingerprint,
        referenceId: `wallet:${selectedUser.id}:${type}:${uniqueToken}`,
      };
    }
    const stableReferenceId = pendingIdempotencyRef.current.referenceId;

    setIsBusy(true);
    setFeedback(null);
    try {
      await adjustUserWallet(
        selectedUser.id,
        delta,
        cleanReason,
        type,
        stableReferenceId
      );
      pendingIdempotencyRef.current = null;
      setFeedback({
        type: 'success',
        message: `Wallet adjusted by ₹${delta > 0 ? '+' : ''}${delta} for ${selectedUser.full_name || selectedUser.id}.`,
      });
      setSelectedUser(null);
      setAmount('');
      setReason('');
      onRefresh();
      if (subTab === 'ledger') loadLedger();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: `Error adjusting balance: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600" />
            )}
            {feedback.message}
          </span>
          <button onClick={() => setFeedback(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {usersDiagnostic?.status === 'error' && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-900 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">User Wallet Query Failed</span>
            <span className="font-mono text-[11px] text-rose-700">{usersDiagnostic.error}</span>
          </div>
        </div>
      )}

      {/* Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
          <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block mb-1">
            Total User Wallets Balance
          </span>
          <div className="text-2xl font-black text-slate-900 font-mono tabular-nums">
            {usersQueryFailed ? (
              <span className="text-xs font-sans font-bold text-rose-600">Unavailable (Query failed)</span>
            ) : !walletColumnsAvailable ? (
              <span className="text-xs font-sans font-bold text-amber-700">Unavailable</span>
            ) : (
              `₹${totalBalance.toLocaleString()}`
            )}
          </div>
          <span className="text-[11px] text-slate-400 mt-1 block">
            {walletColumnsAvailable
              ? 'Circulating in active Android accounts'
              : usersQueryFailed
              ? 'Unable to load wallet_balance from public.users'
              : 'No verified wallet_balance data loaded'}
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
          <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block mb-1">
            Total Promotional Bonus
          </span>
          <div className="text-2xl font-black text-amber-600 font-mono tabular-nums">
            {usersQueryFailed ? (
              <span className="text-xs font-sans font-bold text-rose-600">Unavailable (Query failed)</span>
            ) : !bonusColumnsAvailable ? (
              <span className="text-xs font-sans font-bold text-amber-700">Unavailable</span>
            ) : (
              `₹${totalBonus.toLocaleString()}`
            )}
          </div>
          <span className="text-[11px] text-slate-400 mt-1 block">
            {bonusColumnsAvailable
              ? 'Granted via referral & welcome rewards'
              : 'bonus_balance column not exposed in public.users'}
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
          <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block mb-1">
            Total Accounts Tracked
          </span>
          <div className="text-2xl font-black text-blue-600 font-mono tabular-nums">
            {users.length} Wallets
          </div>
          <span className="text-[11px] text-slate-400 mt-1 block">Atomic ledger synchronized</span>
        </div>
      </div>

      {/* Users Wallets or Wallet Ledger Panel */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl text-xs font-bold self-start">
            <button
              onClick={() => setSubTab('wallets')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg cursor-pointer ${
                subTab === 'wallets' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              <Wallet className="w-3.5 h-3.5 text-blue-600" />
              <span>User Wallets ({users.length})</span>
            </button>
            <button
              onClick={() => setSubTab('ledger')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg cursor-pointer ${
                subTab === 'ledger' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              <History className="w-3.5 h-3.5 text-indigo-600" />
              <span>Wallet Ledger</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder={subTab === 'wallets' ? 'Search user name or phone...' : 'Search ledger entry...'}
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            {subTab === 'ledger' && (
              <button
                onClick={loadLedger}
                className="p-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-slate-700 cursor-pointer"
                title="Refresh Ledger"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLedger ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {subTab === 'wallets' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                  <th className="py-3 px-4">User</th>
                  <th className="py-3 px-4">Current Main Balance</th>
                  <th className="py-3 px-4">Bonus Balance</th>
                  <th className="py-3 px-4">Last Activity</th>
                  <th className="py-3 px-4 text-right">Quick Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUsers.map((user, idx) => (
                  <tr key={user.id || `wallet-user-${idx}`} className="hover:bg-slate-50/60">
                    <td className="py-3 px-4">
                      <div>
                        <span className="font-bold text-slate-900 block">{user.full_name || 'User'}</span>
                        <span className="text-[11px] text-slate-400 font-mono">{user.phone || user.id}</span>
                      </div>
                    </td>

                    <td className="py-3 px-4 font-mono font-bold text-sm text-slate-900 tabular-nums">
                      {user.wallet_balance_available ? (
                        `₹${user.wallet_balance.toLocaleString()}`
                      ) : (
                        <span className="text-[11px] font-sans font-semibold text-amber-700">Unavailable</span>
                      )}
                    </td>

                    <td className="py-3 px-4 font-mono text-amber-600 font-bold tabular-nums">
                      {user.bonus_balance_available ? (
                        `₹${user.bonus_balance ?? 0}`
                      ) : (
                        <span className="text-[11px] font-sans font-semibold text-slate-400">Unavailable</span>
                      )}
                    </td>

                    <td className="py-3 px-4 text-slate-500 text-[11px]">
                      {new Date(user.last_active_at || user.created_at).toLocaleDateString()}
                    </td>

                    <td className="py-3 px-4 text-right">
                      <button
                        onClick={() => {
                          pendingIdempotencyRef.current = null;
                          setSelectedUser(user);
                        }}
                        disabled={!user.wallet_balance_available || walletRpcStatus !== 'available'}
                        title={
                          !user.wallet_balance_available
                            ? 'Wallet balance unavailable for this account'
                            : walletRpcStatus !== 'available'
                            ? 'Atomic RPC adjust_fundora_wallet_atomic is unavailable'
                            : 'Adjust wallet balance'
                        }
                        className="px-3 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold rounded-lg text-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Adjust Balance
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="space-y-4">
            {ledgerRes?.status === 'error' && (
              <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-900 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold block">
                    {/permission denied|42501|401|403/i.test(ledgerRes.error || '')
                      ? 'Wallet Ledger Permission Denied'
                      : 'Wallet Ledger Unavailable'}
                  </span>
                  <span className="font-mono text-[11px]">{ledgerRes.error}</span>
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">User ID / Name</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Description</th>
                    <th className="py-3 px-4">Before &rarr; After</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ledgerEntries.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        {ledgerRes?.status === 'error'
                          ? ledgerRes.error || 'Unable to load public.wallet_transactions.'
                          : 'No wallet ledger entries recorded yet.'}
                      </td>
                    </tr>
                  ) : (
                    ledgerEntries.map((row, idx) => (
                      <tr key={`${row.id || 'ledger'}:${row.created_at}:${idx}`} className="hover:bg-slate-50/60">
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {new Date(row.created_at).toLocaleString()}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-800">
                          {row.user_name || row.user_id.slice(0, 14)}
                        </td>
                        <td className="py-3 px-4">
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 uppercase font-bold text-[10px]">
                            {row.type}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-slate-700">{row.description}</td>
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                          {row.balance_before !== null && row.balance_after !== null
                            ? `₹${row.balance_before} → ₹${row.balance_after}`
                            : '—'}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono font-bold ${
                            row.amount >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {row.amount >= 0 ? `+₹${row.amount}` : `-₹${Math.abs(row.amount)}`}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Manual Adjustment Modal */}
      {selectedUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl">
            <h3 className="text-base font-bold text-slate-900 mb-1">Adjust Wallet Balance</h3>
            <p className="text-xs text-slate-500 mb-4">
              User: <strong>{selectedUser.full_name}</strong> · Current Balance:{' '}
              {selectedUser.wallet_balance_available
                ? `₹${selectedUser.wallet_balance.toLocaleString()}`
                : 'Unavailable'}
            </p>

            {!canAdjustSelectedUser && (
              <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900">
                {walletRpcStatus === 'checking'
                  ? 'Checking availability of atomic RPC adjust_fundora_wallet_atomic...'
                  : !selectedUser.wallet_balance_available
                  ? 'Wallet adjustment is unavailable because wallet_balance data could not be loaded for this account.'
                  : 'Wallet adjustment is disabled because atomic RPC adjust_fundora_wallet_atomic is not available on Supabase. No balance changes will be simulated.'}
              </div>
            )}

            <form onSubmit={handleAdjust} className="space-y-4">
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  disabled={!canAdjustSelectedUser}
                  onClick={() => setType('credit')}
                  className={`py-1.5 text-xs font-bold rounded-md flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    type === 'credit' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>Credit (+)</span>
                </button>
                <button
                  type="button"
                  disabled={!canAdjustSelectedUser}
                  onClick={() => setType('debit')}
                  className={`py-1.5 text-xs font-bold rounded-md flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    type === 'debit' ? 'bg-white text-red-700 shadow-xs' : 'text-slate-600'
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
                  disabled={!canAdjustSelectedUser}
                  value={amount}
                  onChange={e => setAmount(e.target.value ? Number(e.target.value) : '')}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60 disabled:cursor-not-allowed"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Audit Reason / Reference</label>
                <input
                  type="text"
                  required
                  disabled={!canAdjustSelectedUser}
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  placeholder="e.g. Compensation / Reconciled bank credit"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60 disabled:cursor-not-allowed"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    pendingIdempotencyRef.current = null;
                    setSelectedUser(null);
                  }}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isBusy || !canAdjustSelectedUser}
                  className="px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Confirm Adjustment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
