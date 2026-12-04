import React, { useState, useEffect, useMemo } from 'react';
import {
  Share2,
  CheckCircle2,
  Clock,
  AlertTriangle,
  RefreshCw,
  XCircle,
  Search,
  Users,
  IndianRupee,
  Loader2,
} from 'lucide-react';
import { FeatureQueryResult, ReferralRecord, UserProfile } from '../../../types/finvoyage';
import { fetchReferralsWithDiagnostics, updateReferralStatus } from '../../../lib/finvoyageService';

interface ReferralManagementSectionProps {
  users?: UserProfile[];
}

export const ReferralManagementSection: React.FC<ReferralManagementSectionProps> = ({ users = [] }) => {
  const [referralsResult, setReferralsResult] = useState<FeatureQueryResult<ReferralRecord[]> | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'paid' | 'cancelled'>('all');
  const [search, setSearch] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [pendingAction, setPendingAction] = useState<{
    record: ReferralRecord;
    nextStatus: 'paid' | 'cancelled';
  } | null>(null);

  const loadReferrals = async () => {
    setIsLoading(true);
    const res = await fetchReferralsWithDiagnostics();
    setReferralsResult(res);
    setIsLoading(false);
  };

  useEffect(() => {
    loadReferrals();
    const handleRealtime = (event: Event) => {
      const table = (event as CustomEvent<{ table?: string }>).detail?.table;
      if (table === 'referrals') {
        loadReferrals();
      }
    };
    window.addEventListener('finvoyage:realtime', handleRealtime);
    return () => window.removeEventListener('finvoyage:realtime', handleRealtime);
  }, []);

  const referrals = referralsResult?.data || [];

  const usersWithReferralCode = useMemo(
    () => users.filter(u => Boolean(u.referral_code)).length,
    [users]
  );

  const totalRewardsPaid = useMemo(
    () => referrals.filter(r => r.status === 'paid').reduce((a, b) => a + b.reward_amount, 0),
    [referrals]
  );

  const totalPendingRewards = useMemo(
    () => referrals.filter(r => r.status === 'pending').reduce((a, b) => a + b.reward_amount, 0),
    [referrals]
  );

  const filtered = useMemo(() => {
    return referrals.filter(ref => {
      if (statusFilter !== 'all' && ref.status !== statusFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          (ref.referrer_name || '').toLowerCase().includes(q) ||
          (ref.referrer_phone || '').toLowerCase().includes(q) ||
          ref.referrer_id.toLowerCase().includes(q) ||
          (ref.referred_user_name || '').toLowerCase().includes(q) ||
          (ref.referred_user_phone || '').toLowerCase().includes(q) ||
          ref.referred_user_id.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [referrals, statusFilter, search]);

  const handleConfirmAction = async () => {
    if (!pendingAction) return;
    const { record, nextStatus } = pendingAction;
    setPendingAction(null);
    setBusyId(record.id);
    setActionError(null);
    try {
      await updateReferralStatus(record.id, nextStatus);
      await loadReferrals();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Share2 className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-bold text-slate-900">User Referral Program &amp; Rewards</h2>
          </div>
          <p className="text-xs text-slate-500">
            Live referral conversions and bonus payout logs from <code className="font-mono">public.referrals</code>.
          </p>
        </div>

        <button
          onClick={loadReferrals}
          className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer self-start sm:self-auto"
          title="Refresh Referrals"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-bold text-slate-500 uppercase">Total Referrals</span>
          <div className="text-2xl font-black text-slate-900 font-mono mt-1">{referrals.length}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-bold text-slate-500 uppercase flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 text-amber-500" />
            Pending Rewards
          </span>
          <div className="text-2xl font-black text-amber-600 font-mono mt-1">
            {referralsResult?.status === 'error' ? 'N/A' : `₹${totalPendingRewards.toLocaleString()}`}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-bold text-slate-500 uppercase flex items-center gap-1">
            <IndianRupee className="w-3.5 h-3.5 text-emerald-600" />
            Paid Rewards
          </span>
          <div className="text-2xl font-black text-emerald-600 font-mono mt-1">
            {referralsResult?.status === 'error' ? 'N/A' : `₹${totalRewardsPaid.toLocaleString()}`}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-bold text-slate-500 uppercase flex items-center gap-1">
            <Users className="w-3.5 h-3.5 text-blue-600" />
            Users w/ Ref Code
          </span>
          <div className="text-2xl font-black text-blue-600 font-mono mt-1">{usersWithReferralCode}</div>
        </div>
      </div>

      {referralsResult?.status === 'error' && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">Data unavailable – Database query failed</span>
            <span className="font-mono text-[11px] text-rose-700">{referralsResult.error}</span>
          </div>
        </div>
      )}

      {actionError && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Filters Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(['all', 'pending', 'paid', 'cancelled'] as const).map(st => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg capitalize cursor-pointer ${
                statusFilter === st
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search referrer, phone, ID..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          />
        </div>
      </div>

      {/* Referrals Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                <th className="py-3 px-4">Referrer (Invited By)</th>
                <th className="py-3 px-4">Referred New User</th>
                <th className="py-3 px-4">Bonus Reward</th>
                <th className="py-3 px-4">Date Joined</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-400">
                    <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-blue-600" />
                    Loading referrals...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-400">
                    {referralsResult?.status === 'error'
                      ? 'Data unavailable – Database query failed'
                      : 'No referral records match this filter.'}
                  </td>
                </tr>
              ) : (
                filtered.map(ref => (
                  <tr key={ref.id} className="hover:bg-slate-50/60">
                    <td className="py-3.5 px-4">
                      <div>
                        <span className="font-bold text-slate-900 block">
                          {ref.referrer_name || ref.referrer_id}
                        </span>
                        <span className="text-[11px] text-slate-500 font-mono">
                          {ref.referrer_phone ? `${ref.referrer_phone} · ` : ''}ID: {ref.referrer_id}
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 px-4">
                      <div>
                        <span className="font-bold text-slate-900 block">
                          {ref.referred_user_name || ref.referred_user_id}
                        </span>
                        <span className="text-[11px] text-slate-500 font-mono">
                          {ref.referred_user_phone ? `${ref.referred_user_phone} · ` : ''}ID: {ref.referred_user_id}
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 px-4 font-mono font-bold text-emerald-600">
                      ₹{ref.reward_amount}
                    </td>

                    <td className="py-3.5 px-4 text-slate-500 text-[11px]">
                      {new Date(ref.created_at).toLocaleDateString()}
                      {ref.paid_at && (
                        <span className="block text-[10px] text-emerald-700 font-mono">
                          Paid {new Date(ref.paid_at).toLocaleDateString()}
                        </span>
                      )}
                    </td>

                    <td className="py-3.5 px-4">
                      {ref.status === 'paid' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-xs font-semibold">
                          <CheckCircle2 className="w-3 h-3" />
                          Paid
                        </span>
                      ) : ref.status === 'cancelled' ? (
                        <span className="inline-flex items-center gap-1 text-rose-700 bg-rose-50 px-2 py-0.5 rounded text-xs font-semibold">
                          <XCircle className="w-3 h-3" />
                          Cancelled
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 px-2 py-0.5 rounded text-xs font-semibold">
                          <Clock className="w-3 h-3" />
                          Pending
                        </span>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-right">
                      {ref.status === 'pending' ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyId === ref.id}
                            onClick={() => setPendingAction({ record: ref, nextStatus: 'paid' })}
                            className="px-2.5 py-1 text-[11px] font-bold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg cursor-pointer"
                          >
                            Mark Settled
                          </button>
                          <button
                            type="button"
                            disabled={busyId === ref.id}
                            onClick={() => setPendingAction({ record: ref, nextStatus: 'cancelled' })}
                            className="px-2.5 py-1 text-[11px] font-bold bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-lg cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400 font-mono">Settled</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Confirmation Modal */}
      {pendingAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full border border-slate-200 shadow-xl space-y-4">
            <h3 className="text-sm font-bold text-slate-900">
              {pendingAction.nextStatus === 'paid' ? 'Confirm Referral Status Update' : 'Cancel Referral Record'}
            </h3>
            <p className="text-xs text-slate-600">
              Update referral for{' '}
              <strong className="text-slate-900">
                {pendingAction.record.referrer_name || pendingAction.record.referrer_id}
              </strong>{' '}
              (₹{pendingAction.record.reward_amount}) to{' '}
              <strong className="uppercase">{pendingAction.nextStatus}</strong>?
            </p>
            <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
              This updates referral tracking status in <code className="font-mono">public.referrals</code> only and does NOT automatically credit <code className="font-mono">wallet_balance</code>. Use Wallets &amp; Ledger to credit a user wallet directly.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={handleConfirmAction}
                className={`px-4 py-2 text-xs font-bold text-white rounded-lg cursor-pointer ${
                  pendingAction.nextStatus === 'paid'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                Confirm Update
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
