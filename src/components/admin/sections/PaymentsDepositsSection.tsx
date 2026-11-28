import React, { useState } from 'react';
import {
  ArrowDownLeft,
  CheckCircle2,
  XCircle,
  Clock,
  Search,
  Check,
  X,
  Loader2,
  Image,
  AlertTriangle,
  ShieldCheck,
} from 'lucide-react';
import { FeatureQueryResult, PaymentTransaction } from '../../../types/finvoyage';
import {
  approveDepositAtomic,
  rejectDepositAtomic,
  resolveSignedStorageUrl,
} from '../../../lib/finvoyageService';

interface PaymentsDepositsSectionProps {
  transactions: PaymentTransaction[];
  paymentsDiagnostic?: FeatureQueryResult<PaymentTransaction[]> | null;
  onRefresh: () => void;
}

export const PaymentsDepositsSection: React.FC<PaymentsDepositsSectionProps> = ({
  transactions,
  paymentsDiagnostic,
  onRefresh,
}) => {
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('pending');
  const [typeFilter, setTypeFilter] = useState<'all' | 'booking' | 'deposit'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Signed Screenshot Lightbox
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isResolvingProof, setIsResolvingProof] = useState(false);

  // Approve & Reject Modals
  const [approvingTx, setApprovingTx] = useState<PaymentTransaction | null>(null);
  const [approveNotes, setApproveNotes] = useState('UTR matched on merchant bank statement');
  const [rejectingTx, setRejectingTx] = useState<PaymentTransaction | null>(null);
  const [rejectReason, setRejectReason] = useState('UTR mismatch or payment not received');

  const deposits = transactions.filter(t => t.type === 'deposit' || t.type === 'booking');

  const filteredDeposits = deposits.filter(t => {
    if (typeFilter !== 'all' && t.type !== typeFilter) return false;
    if (filter !== 'all' && t.status !== filter) return false;
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      return (
        (t.user_name && t.user_name.toLowerCase().includes(q)) ||
        (t.customer_id && t.customer_id.toLowerCase().includes(q)) ||
        (t.utr_id && t.utr_id.toLowerCase().includes(q)) ||
        (t.upi_id && t.upi_id.toLowerCase().includes(q)) ||
        (t.user_phone && t.user_phone.toLowerCase().includes(q)) ||
        (t.seat_number !== undefined && String(t.seat_number) === q) ||
        (t.payment_method && t.payment_method.toLowerCase().includes(q)) ||
        String(t.amount).includes(q)
      );
    }
    return true;
  });

  const handleOpenProof = async (rawUrl?: string) => {
    if (!rawUrl) return;
    setPreviewUrl(null);
    setPreviewError(null);
    setIsResolvingProof(true);
    try {
      const signed = await resolveSignedStorageUrl(rawUrl, 'payment-proofs');
      if (!signed) {
        setPreviewError(
          'This record holds a local device URI (content:// or file://) from an older app build that cannot be opened remotely.'
        );
      } else {
        setPreviewUrl(signed);
      }
    } catch (e: any) {
      setPreviewError(e?.message || 'Unable to generate signed receipt URL.');
    } finally {
      setIsResolvingProof(false);
    }
  };

  const getTxKey = (tx: PaymentTransaction) => `${tx.source_table || 'tx'}:${tx.type}:${tx.id}`;

  const handleApproveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approvingTx) return;
    setProcessingId(getTxKey(approvingTx));
    setFeedback(null);
    try {
      await approveDepositAtomic(
        approvingTx,
        approveNotes.trim() || 'Verified via Central Admin Panel'
      );
      setFeedback({
        type: 'success',
        message:
          approvingTx.source_table === 'fundora_bookings'
            ? `Atomically confirmed Seat #${approvingTx.seat_number || '?'} booking #${approvingTx.id} (UTR: ${approvingTx.utr_id || 'Direct'}).`
            : `Atomically approved ₹${approvingTx.amount.toLocaleString()} deposit & credited user wallet (UTR: ${approvingTx.utr_id || 'Direct'}).`,
      });
      setApprovingTx(null);
      onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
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
      await rejectDepositAtomic(rejectingTx, rejectReason.trim());
      setFeedback({
        type: 'success',
        message: `Rejected deposit ₹${rejectingTx.amount.toLocaleString()} (${rejectReason.trim()}).`,
      });
      setRejectingTx(null);
      onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <ArrowDownLeft className="w-5 h-5 text-emerald-600" />
            <h2 className="text-lg font-bold text-slate-900">Deposit Requests &amp; UTR Verification</h2>
          </div>
          <p className="text-xs text-slate-500">
            Verify user UPI / QR screenshots, enforce duplicate-UTR locks, and atomically credit user wallets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-52">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search UTR / User / Phone..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium">
            {(
              [
                { id: 'all', label: `All Types (${deposits.length})` },
                { id: 'booking', label: `Seat Bookings (${deposits.filter(t => t.type === 'booking').length})` },
                { id: 'deposit', label: `Wallet Deposits (${deposits.filter(t => t.type === 'deposit').length})` },
              ] as const
            ).map(tab => (
              <button
                key={tab.id}
                onClick={() => setTypeFilter(tab.id)}
                className={`px-2.5 py-1.5 rounded-md transition-colors cursor-pointer ${
                  typeFilter === tab.id ? 'bg-white text-blue-700 shadow-xs font-bold' : 'text-slate-600'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium">
            {(
              [
                { id: 'pending', label: `Pending (${deposits.filter(t => t.status === 'pending').length})` },
                { id: 'approved', label: `Approved (${deposits.filter(t => t.status === 'approved').length})` },
                { id: 'rejected', label: `Rejected (${deposits.filter(t => t.status === 'rejected').length})` },
                { id: 'all', label: `All (${deposits.length})` },
              ] as const
            ).map(tab => (
              <button
                key={tab.id}
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                  filter === tab.id ? 'bg-white text-slate-900 shadow-xs font-bold' : 'text-slate-600'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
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
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedback.message}</span>
          <button onClick={() => setFeedback(null)} className="cursor-pointer">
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
                <th className="py-3 px-4">Amount (₹)</th>
                <th className="py-3 px-4">UTR / Method</th>
                <th className="py-3 px-4">Proof</th>
                <th className="py-3 px-4">Submitted / Verified</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paymentsDiagnostic?.status === 'error' ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-rose-600 font-bold">
                    Data unavailable – Database query failed
                  </td>
                </tr>
              ) : filteredDeposits.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">
                    No deposits found matching criteria.
                  </td>
                </tr>
              ) : (
                filteredDeposits.map((tx, idx) => {
                  const txKey = getTxKey(tx);
                  const isBusy = processingId === txKey;

                  return (
                    <tr key={`${txKey}:${idx}`} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-4 px-4">
                        <div>
                          <span className="font-bold text-slate-900 block">
                            {tx.user_name || 'User'}
                            {tx.type === 'booking' ? (
                              <span className="ml-1.5 text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-50 text-blue-700">
                                Seat #{tx.seat_number ?? '?'}
                              </span>
                            ) : (
                              <span className="ml-1.5 text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">
                                Wallet Deposit
                              </span>
                            )}
                          </span>
                          <span className="text-[11px] text-slate-400 font-mono">
                            {tx.customer_id ? `${tx.customer_id} · ` : ''}
                            {tx.user_phone || tx.user_id}
                          </span>
                          {(tx.seat_confirmed_count ?? 0) > 1 && (
                            <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                              <AlertTriangle className="w-3 h-3" />
                              Seat #{tx.seat_number} has {tx.seat_confirmed_count} confirmed rows
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-4 px-4">
                        <span className="font-mono font-black text-sm text-emerald-600 tabular-nums">
                          +₹{tx.amount.toLocaleString()}
                        </span>
                      </td>

                      <td className="py-4 px-4 font-mono text-slate-700">
                        <div>
                          <span className="font-bold block text-blue-600">{tx.utr_id || 'Direct'}</span>
                          <span className="text-[11px] text-slate-400">
                            {tx.payment_method || 'UPI'} {tx.upi_id ? `· ${tx.upi_id}` : ''}
                          </span>
                          {(tx.duplicate_utr_count ?? 0) > 1 && (
                            <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-sans font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                              <AlertTriangle className="w-3 h-3" />
                              Duplicate UTR ({tx.duplicate_utr_count}x)
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-4 px-4">
                        {tx.screenshot_url ? (
                          <button
                            onClick={() => handleOpenProof(tx.screenshot_url)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer"
                          >
                            <Image className="w-3.5 h-3.5" />
                            <span>View Receipt</span>
                          </button>
                        ) : (
                          <span className="text-slate-400 text-[11px]">No image</span>
                        )}
                      </td>

                      <td className="py-4 px-4 text-slate-500 text-[11px]">
                        <div>{new Date(tx.created_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</div>
                        {tx.verified_by && (
                          <span className="text-[10px] font-mono text-slate-400 block truncate max-w-[140px]">
                            By: {tx.verified_by}
                          </span>
                        )}
                      </td>

                      <td className="py-4 px-4">
                        {tx.status === 'approved' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-xs font-semibold">
                            <CheckCircle2 className="w-3 h-3" />
                            Approved
                          </span>
                        ) : tx.status === 'pending' ? (
                          <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 px-2 py-0.5 rounded text-xs font-semibold">
                            <Clock className="w-3 h-3" />
                            Pending Review
                          </span>
                        ) : (
                          <div>
                            <span className="inline-flex items-center gap-1 text-red-700 bg-red-50 px-2 py-0.5 rounded text-xs font-semibold">
                              <XCircle className="w-3 h-3" />
                              Rejected
                            </span>
                            {tx.rejection_reason && (
                              <span className="block text-[10px] text-rose-500 mt-0.5 max-w-[140px] truncate">
                                {tx.rejection_reason}
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-4 text-right">
                        {isBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin text-blue-600 ml-auto" />
                        ) : tx.status === 'pending' ? (
                          <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => {
                                setApprovingTx(tx);
                                setApproveNotes('UTR matched on merchant bank statement');
                              }}
                              className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Verify &amp; Approve</span>
                            </button>
                            <button
                              onClick={() => {
                                setRejectingTx(tx);
                                setRejectReason('UTR mismatch or payment not received');
                              }}
                              className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Reject</span>
                            </button>
                          </div>
                        ) : (
                          <span className="text-slate-400 text-[11px]">
                            {tx.verified_at
                              ? `Settled ${new Date(tx.verified_at).toLocaleDateString()}`
                              : 'Settled'}
                          </span>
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

      {/* Receipt Screenshot Lightbox */}
      {(isResolvingProof || previewUrl || previewError) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/75 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-4 max-w-lg w-full shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-slate-900">Deposit Payment Screenshot</h3>
              <button
                onClick={() => {
                  setPreviewUrl(null);
                  setPreviewError(null);
                  setIsResolvingProof(false);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {isResolvingProof ? (
              <div className="py-12 text-center text-xs text-slate-500">
                <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
                Signing private storage URL...
              </div>
            ) : previewError ? (
              <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800">
                {previewError}
              </div>
            ) : (
              <img
                src={previewUrl || ''}
                alt="Payment Receipt Screenshot"
                className="w-full max-h-[70vh] object-contain rounded-xl bg-slate-100"
              />
            )}
          </div>
        </div>
      )}

      {/* Atomic Approve Confirmation Modal */}
      {approvingTx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full shadow-xl border border-slate-200">
            <div className="flex items-center gap-2 mb-2 text-emerald-700">
              <ShieldCheck className="w-5 h-5" />
              <h3 className="text-base font-bold text-slate-900">
                {approvingTx.source_table === 'fundora_bookings'
                  ? `Confirm Seat #${approvingTx.seat_number || '?'} Payment`
                  : 'Confirm Atomic Deposit Credit'}
              </h3>
            </div>
            <p className="text-xs text-slate-600 mb-4">
              {approvingTx.source_table === 'fundora_bookings' ? (
                <>
                  Confirming Seat #{approvingTx.seat_number || '?'} (₹{approvingTx.amount.toLocaleString()}) for{' '}
                  <strong>{approvingTx.user_name || approvingTx.customer_id || approvingTx.user_id}</strong> (UTR:{' '}
                  <code className="font-mono text-blue-700">{approvingTx.utr_id || 'Direct'}</code>). Seat &amp; UTR duplicate locks apply.
                </>
              ) : (
                <>
                  Crediting <strong>₹{approvingTx.amount.toLocaleString()}</strong> to{' '}
                  <strong>{approvingTx.user_name || approvingTx.user_id}</strong> (UTR:{' '}
                  <code className="font-mono text-blue-700">{approvingTx.utr_id || 'Direct'}</code>). Duplicate credits are locked.
                </>
              )}
            </p>
            <form onSubmit={handleApproveSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Verification Remark</label>
                <input
                  type="text"
                  required
                  value={approveNotes}
                  onChange={e => setApproveNotes(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setApprovingTx(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg cursor-pointer"
                >
                  {approvingTx.source_table === 'fundora_bookings'
                    ? 'Confirm Seat Booking'
                    : 'Confirm & Credit Wallet'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectingTx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full shadow-xl border border-slate-200">
            <h3 className="text-base font-bold text-slate-900 mb-1">
              {rejectingTx.source_table === 'fundora_bookings'
                ? 'Reject Seat Booking Payment'
                : 'Reject Deposit Request'}
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              Rejecting ₹{rejectingTx.amount} from <strong>{rejectingTx.user_name || rejectingTx.user_id}</strong>.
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
                  Confirm Rejection
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
