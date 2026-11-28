import React, { useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  XCircle,
  Clock,
  Search,
  Check,
  X,
  Loader2,
  AlertTriangle,
  Eye,
  EyeOff,
  PlayCircle,
} from 'lucide-react';
import { FeatureQueryResult, PaymentTransaction } from '../../../types/finvoyage';
import { maskBankOrUpi, processWithdrawalAction } from '../../../lib/finvoyageService';

interface WithdrawalsSectionProps {
  transactions: PaymentTransaction[];
  paymentsDiagnostic?: FeatureQueryResult<PaymentTransaction[]> | null;
  onRefresh: () => void;
}

export const WithdrawalsSection: React.FC<WithdrawalsSectionProps> = ({
  transactions,
  paymentsDiagnostic,
  onRefresh,
}) => {
  const [filter, setFilter] = useState<'all' | 'pending' | 'processing' | 'completed' | 'rejected'>('pending');
  const [searchTerm, setSearchTerm] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [unmaskedIds, setUnmaskedIds] = useState<Set<string>>(new Set());

  // Complete Payout UTR Modal & Reject Modal
  const [completingTx, setCompletingTx] = useState<PaymentTransaction | null>(null);
  const [payoutUtr, setPayoutUtr] = useState('');
  const [rejectingTx, setRejectingTx] = useState<PaymentTransaction | null>(null);
  const [rejectReason, setRejectReason] = useState('Invalid UPI ID / Bank rejected');

  const withdrawals = transactions.filter(t => t.type === 'withdrawal');

  const isCompletedStatus = (s: PaymentTransaction['status']) => s === 'completed' || s === 'approved';

  const filteredWithdrawals = withdrawals.filter(t => {
    if (filter === 'pending' && t.status !== 'pending') return false;
    if (filter === 'processing' && t.status !== 'processing') return false;
    if (filter === 'completed' && !isCompletedStatus(t.status)) return false;
    if (filter === 'rejected' && t.status !== 'rejected') return false;

    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      return (
        (t.user_name && t.user_name.toLowerCase().includes(q)) ||
        (t.upi_id && t.upi_id.toLowerCase().includes(q)) ||
        (t.bank_account && t.bank_account.toLowerCase().includes(q)) ||
        (t.user_phone && t.user_phone.toLowerCase().includes(q)) ||
        String(t.amount).includes(q)
      );
    }
    return true;
  });

  const getTxKey = (tx: PaymentTransaction) => `${tx.source_table || 'tx'}:${tx.type}:${tx.id}`;

  const toggleMask = (txKey: string) => {
    setUnmaskedIds(prev => {
      const next = new Set(prev);
      if (next.has(txKey)) next.delete(txKey);
      else next.add(txKey);
      return next;
    });
  };

  const handleMarkProcessing = async (tx: PaymentTransaction) => {
    setProcessingId(getTxKey(tx));
    setFeedback(null);
    try {
      const res = await processWithdrawalAction(tx, 'processing');
      setFeedback({
        type: res?.warning ? 'warning' : 'success',
        message: res?.warning
          ? `Withdrawal ₹${tx.amount.toLocaleString()} moved to PROCESSING queue. Note: ${res.warning}`
          : `Withdrawal ₹${tx.amount.toLocaleString()} moved to PROCESSING queue.`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setProcessingId(null);
    }
  };

  const handleCompleteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completingTx || !payoutUtr.trim()) return;

    setProcessingId(getTxKey(completingTx));
    setFeedback(null);
    try {
      const res = await processWithdrawalAction(completingTx, 'completed', {
        payoutUtr: payoutUtr.trim(),
      });
      setFeedback({
        type: res?.warning ? 'warning' : 'success',
        message: res?.warning
          ? `Withdrawal ₹${completingTx.amount.toLocaleString()} confirmed COMPLETED (UTR: ${payoutUtr.trim()}). Note: ${res.warning}`
          : `Withdrawal ₹${completingTx.amount.toLocaleString()} confirmed COMPLETED (UTR: ${payoutUtr.trim()}).`,
      });
      setCompletingTx(null);
      setPayoutUtr('');
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setProcessingId(null);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingTx || !rejectReason.trim()) return;

    setProcessingId(getTxKey(rejectingTx));
    setFeedback(null);
    try {
      const res = await processWithdrawalAction(rejectingTx, 'rejected', {
        reason: rejectReason.trim(),
      });
      setFeedback({
        type: res?.warning ? 'warning' : 'success',
        message: res?.warning
          ? `Rejected withdrawal & atomically refunded ₹${rejectingTx.amount.toLocaleString()}. Note: ${res.warning}`
          : `Rejected withdrawal & atomically refunded ₹${rejectingTx.amount.toLocaleString()} to user wallet.`,
      });
      setRejectingTx(null);
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <ArrowUpRight className="w-5 h-5 text-indigo-600" />
              <h2 className="text-lg font-bold text-slate-900">Withdrawal &amp; Payout Lifecycle</h2>
            </div>
            <p className="text-xs text-slate-500">
              Safe payout progression (Pending &rarr; Processing &rarr; Completed or Rejected w/ single refund protection).
            </p>
          </div>

          <div className="relative w-56">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search UPI / Bank / User..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 text-xs font-medium">
          {(
            [
              { id: 'pending', label: `Pending (${withdrawals.filter(t => t.status === 'pending').length})` },
              { id: 'processing', label: `Processing (${withdrawals.filter(t => t.status === 'processing').length})` },
              { id: 'completed', label: `Completed (${withdrawals.filter(t => isCompletedStatus(t.status)).length})` },
              { id: 'rejected', label: `Rejected (${withdrawals.filter(t => t.status === 'rejected').length})` },
              { id: 'all', label: `All (${withdrawals.length})` },
            ] as const
          ).map(tab => (
            <button
              key={tab.id}
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                filter === tab.id ? 'bg-blue-600 text-white shadow-xs font-bold' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {paymentsDiagnostic?.status === 'error' && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-900 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">Data unavailable – Database query failed</span>
            <span className="font-mono text-[11px] text-rose-700">{paymentsDiagnostic.error}</span>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : feedback.type === 'warning'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedback.message}</span>
          <button onClick={() => setFeedback(null)} className="cursor-pointer shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                <th className="py-3 px-4">User</th>
                <th className="py-3 px-4">Payout Amount</th>
                <th className="py-3 px-4">Masked Bank / UPI Destination</th>
                <th className="py-3 px-4">Requested / Processed</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paymentsDiagnostic?.status === 'error' ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-rose-600 font-bold">
                    Data unavailable – Database query failed
                  </td>
                </tr>
              ) : filteredWithdrawals.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    No withdrawal requests found matching filter.
                  </td>
                </tr>
              ) : (
                filteredWithdrawals.map((tx, idx) => {
                  const txKey = getTxKey(tx);
                  const isBusy = processingId === txKey;
                  const isUnmasked = unmaskedIds.has(txKey);
                  const rawDest = tx.bank_account || tx.upi_id || 'Bank Transfer';
                  const displayDest = isUnmasked
                    ? rawDest
                    : tx.payout_destination_masked || maskBankOrUpi(rawDest);

                  return (
                    <tr key={`${txKey}:${idx}`} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-4 px-4">
                        <div>
                          <span className="font-bold text-slate-900 block">{tx.user_name || 'User'}</span>
                          <span className="text-[11px] text-slate-400 font-mono">{tx.user_phone || tx.user_id}</span>
                        </div>
                      </td>

                      <td className="py-4 px-4 font-mono font-bold text-sm text-slate-900 tabular-nums">
                        ₹{tx.amount.toLocaleString()}
                      </td>

                      <td className="py-4 px-4 font-mono text-xs">
                        <div className="flex items-center gap-1.5">
                          <span className="text-blue-700 font-semibold">{displayDest}</span>
                          <button
                            type="button"
                            onClick={() => toggleMask(txKey)}
                            className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                            title={isUnmasked ? 'Mask destination' : 'Reveal full destination for payout'}
                          >
                            {isUnmasked ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                        {(tx.ifsc_code || tx.account_holder) && (
                          <span className="text-[10px] text-slate-400 block">
                            {tx.account_holder || ''} {tx.ifsc_code ? `· IFSC: ${tx.ifsc_code}` : ''}
                          </span>
                        )}
                      </td>

                      <td className="py-4 px-4 text-slate-500 text-[11px]">
                        <div>Req: {new Date(tx.created_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</div>
                        {tx.processed_at && (
                          <span className="text-[10px] font-mono text-slate-400 block">
                            Proc: {new Date(tx.processed_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                          </span>
                        )}
                      </td>

                      <td className="py-4 px-4">
                        {isCompletedStatus(tx.status) ? (
                          <div>
                            <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-xs font-semibold">
                              <CheckCircle2 className="w-3 h-3" />
                              Completed
                            </span>
                            {tx.payout_reference && (
                              <span className="block text-[10px] font-mono text-slate-400 mt-0.5">
                                Ref: {tx.payout_reference}
                              </span>
                            )}
                          </div>
                        ) : tx.status === 'processing' ? (
                          <span className="inline-flex items-center gap-1 text-blue-700 bg-blue-50 px-2 py-0.5 rounded text-xs font-semibold">
                            <PlayCircle className="w-3 h-3" />
                            Processing
                          </span>
                        ) : tx.status === 'pending' ? (
                          <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 px-2 py-0.5 rounded text-xs font-semibold">
                            <Clock className="w-3 h-3" />
                            Pending
                          </span>
                        ) : (
                          <div>
                            <span className="inline-flex items-center gap-1 text-red-700 bg-red-50 px-2 py-0.5 rounded text-xs font-semibold">
                              <XCircle className="w-3 h-3" />
                              Rejected &amp; Refunded
                            </span>
                            {tx.rejection_reason && (
                              <span className="block text-[10px] text-rose-500 mt-0.5 max-w-[140px] truncate">
                                {tx.rejection_reason}
                              </span>
                            )}
                          </div>
                        )}
                        {tx.admin_notes && (
                          <span className="block text-[10px] text-slate-500 mt-0.5 max-w-[180px] truncate" title={tx.admin_notes}>
                            Note: {tx.admin_notes}
                          </span>
                        )}
                      </td>

                      <td className="py-4 px-4 text-right">
                        {isBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin text-blue-600 ml-auto" />
                        ) : tx.status === 'pending' || tx.status === 'processing' ? (
                          <div className="flex items-center justify-end gap-1.5 flex-wrap">
                            {tx.status === 'pending' && (
                              <button
                                onClick={() => handleMarkProcessing(tx)}
                                className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg text-xs font-bold cursor-pointer"
                              >
                                Processing
                              </button>
                            )}
                            <button
                              onClick={() => {
                                setCompletingTx(tx);
                                setPayoutUtr('');
                              }}
                              className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Confirm Payout</span>
                            </button>
                            <button
                              onClick={() => {
                                setRejectingTx(tx);
                                setRejectReason('Invalid UPI ID / Bank rejected');
                              }}
                              className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Reject &amp; Refund</span>
                            </button>
                          </div>
                        ) : (
                          <span className="text-slate-400 text-[11px]">Settled</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Confirm Payout UTR Modal */}
      {completingTx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full shadow-xl border border-slate-200">
            <h3 className="text-base font-bold text-slate-900 mb-1">Confirm Bank / UPI Payout</h3>
            <p className="text-xs text-slate-500 mb-4">
              Enter the real Bank UTR / IMPS reference number for ₹{completingTx.amount.toLocaleString()} paid to{' '}
              <strong>{completingTx.user_name || completingTx.user_id}</strong> ({completingTx.upi_id || completingTx.bank_account || 'Destination'}).
            </p>
            <form onSubmit={handleCompleteSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  Real Payout UTR / Reference Number *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. 432819402193"
                  value={payoutUtr}
                  onChange={e => setPayoutUtr(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCompletingTx(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg cursor-pointer"
                >
                  Mark Completed
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject & Refund Modal */}
      {rejectingTx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full shadow-xl border border-slate-200">
            <h3 className="text-base font-bold text-slate-900 mb-1">Reject &amp; Refund Withdrawal</h3>
            <p className="text-xs text-slate-500 mb-4">
              Rejecting ₹{rejectingTx.amount.toLocaleString()} atomically refunds the amount once back to the user&apos;s wallet.
            </p>
            <form onSubmit={handleRejectSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Rejection Reason</label>
                <input
                  type="text"
                  required
                  value={rejectReason}
                  onChange={e => setRejectReason(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectingTx(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg cursor-pointer"
                >
                  Reject &amp; Refund Wallet
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
