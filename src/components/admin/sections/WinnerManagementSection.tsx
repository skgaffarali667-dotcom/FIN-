import React, { useState, useEffect, useCallback } from 'react';
import {
  Trophy,
  Sparkles,
  CheckCircle2,
  Send,
  Loader2,
  Edit3,
  EyeOff,
  Eye,
  X,
  Bell,
  AlertTriangle,
} from 'lucide-react';
import { Winner, SeatBooking } from '../../../types/finvoyage';
import {
  fetchSeatBookingHistory,
  publishMonthlyWinner,
  rebroadcastWinnerAnnouncement,
  updateWinnerRecord,
} from '../../../lib/finvoyageService';

interface WinnerManagementSectionProps {
  winners: Winner[];
  seats: SeatBooking[];
  onRefresh: () => void;
}

const getDefaultDrawMonth = () =>
  new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(new Date());

export const WinnerManagementSection: React.FC<WinnerManagementSectionProps> = ({
  winners,
  seats,
  onRefresh,
}) => {
  const [showPublishForm, setShowPublishForm] = useState(false);
  const [drawMonth, setDrawMonth] = useState(getDefaultDrawMonth);
  const [selectedSeatNum, setSelectedSeatNum] = useState<number | ''>(7);
  const [winnerName, setWinnerName] = useState('');
  const [winnerPhone, setWinnerPhone] = useState('');
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(null);
  const [seatBookingsForSelect, setSeatBookingsForSelect] = useState<SeatBooking[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [prizeTitle, setPrizeTitle] = useState('1st Grand Prize: Goa Luxury Voyage + ₹50,000 Cash');
  const [prizeAmount, setPrizeAmount] = useState<number | ''>(50000);
  const [sendBroadcast, setSendBroadcast] = useState(true);
  const [publishImmediately, setPublishImmediately] = useState(true);

  const [showConfirmPublish, setShowConfirmPublish] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoadingSeatHistory, setIsLoadingSeatHistory] = useState(false);
  const [seatValidationError, setSeatValidationError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Edit Winner Modal
  const [editingWinner, setEditingWinner] = useState<Winner | null>(null);
  const [editMonth, setEditMonth] = useState('');
  const [editWinnerDate, setEditWinnerDate] = useState('');
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editPrizeTitle, setEditPrizeTitle] = useState('');
  const [editPrizeAmount, setEditPrizeAmount] = useState<number>(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleSeatChange = useCallback(async (seatNum: number) => {
    setSelectedSeatNum(seatNum);
    setSeatValidationError(null);
    setSeatBookingsForSelect([]);
    setSelectedBookingId(null);
    setWinnerName('');
    setWinnerPhone('');
    setSelectedUserId('');

    if (seatNum >= 1 && seatNum <= 180) {
      setIsLoadingSeatHistory(true);
      try {
        const history = await fetchSeatBookingHistory(seatNum);
        const candidates = history.filter(h => h.status === 'confirmed' || h.status === 'pending');
        setSeatBookingsForSelect(candidates);
        if (candidates.length === 1) {
          const only = candidates[0];
          setSelectedBookingId(only.id || null);
          setWinnerName(only.user_name || '');
          setWinnerPhone(only.user_phone || '');
          setSelectedUserId(only.user_id || '');
        } else if (candidates.length > 1) {
          // Force explicit admin booking_id choice when multiple historical/active bookings exist
          setSelectedBookingId(null);
          setWinnerName('');
          setWinnerPhone('');
          setSelectedUserId('');
        }
      } finally {
        setIsLoadingSeatHistory(false);
      }
    }
  }, []);

  useEffect(() => {
    if (showPublishForm && selectedSeatNum !== '') {
      const seatNum = Number(selectedSeatNum);
      if (seatNum >= 1 && seatNum <= 180) {
        void handleSeatChange(seatNum);
      }
    }
    // Intentionally only trigger when opening the publish form
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPublishForm]);

  const executePublish = async () => {
    if (!selectedSeatNum || !winnerName || !prizeTitle || isLoadingSeatHistory) return;
    if (seatBookingsForSelect.length > 0 && !selectedBookingId) {
      setSeatValidationError(
        `Please select the exact booking ID for Seat #${selectedSeatNum} before publishing.`
      );
      setShowConfirmPublish(false);
      return;
    }
    setIsSubmitting(true);
    setFeedback(null);
    setShowConfirmPublish(false);
    try {
      const res = await publishMonthlyWinner({
        month: drawMonth.trim(),
        seat_number: Number(selectedSeatNum),
        booking_id: selectedBookingId,
        user_id: selectedUserId || undefined,
        winner_name: winnerName.trim(),
        winner_phone: winnerPhone.trim(),
        prize_name: prizeTitle.trim(),
        prize_amount: Number(prizeAmount) || 0,
        is_published: publishImmediately,
        sendBroadcast: publishImmediately && sendBroadcast,
      });
      setShowPublishForm(false);
      setFeedback({
        type: res.broadcastStatus === 'failed' ? 'error' : 'success',
        message: `${winnerName} (Seat #${selectedSeatNum}) recorded. ${res.broadcastNote}`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingWinner) return;
    setBusyId(editingWinner.id);
    setFeedback(null);
    try {
      await updateWinnerRecord(editingWinner.id, {
        draw_month: editMonth.trim(),
        winner_date: editWinnerDate.trim() || undefined,
        booking_id: editingWinner.booking_id ?? null,
        user_name: editName.trim(),
        user_phone: editPhone.trim(),
        prize_title: editPrizeTitle.trim(),
        prize_amount: Number(editPrizeAmount) || 0,
      });
      setEditingWinner(null);
      setFeedback({ type: 'success', message: 'Winner record updated successfully.' });
      onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePublish = async (w: Winner) => {
    setBusyId(w.id);
    setFeedback(null);
    try {
      await updateWinnerRecord(w.id, { is_published: !w.is_published });
      setFeedback({
        type: 'success',
        message: `${w.user_name} has been ${w.is_published ? 'unpublished (hidden from APK)' : 'published live'}.`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRebroadcast = async (w: Winner) => {
    setBusyId(w.id);
    setFeedback(null);
    try {
      const res = await rebroadcastWinnerAnnouncement(w);
      setFeedback({
        type: res.broadcastStatus === 'failed' ? 'error' : 'success',
        message: res.broadcastNote,
      });
      onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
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

      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Trophy className="w-5 h-5 text-amber-500" />
            <h2 className="text-lg font-bold text-slate-900">Winner Management &amp; Broadcasts</h2>
          </div>
          <p className="text-xs text-slate-500">
            Create, edit, publish/unpublish draw winners in <code className="font-mono text-slate-700">public.fundora_winners</code> with duplicate guard &amp; honest notification delivery tracking.
          </p>
        </div>

        <button
          onClick={() => setShowPublishForm(!showPublishForm)}
          className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-colors cursor-pointer flex items-center gap-1.5 self-start sm:self-auto"
        >
          <Sparkles className="w-4 h-4" />
          <span>{showPublishForm ? 'Close Winner Form' : 'Publish New Winner'}</span>
        </button>
      </div>

      {/* Publish Winner Form */}
      {showPublishForm && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
          <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider mb-4 flex items-center gap-2">
            <Trophy className="w-4 h-4 text-amber-500" />
            <span>Declare &amp; Announce Draw Winner</span>
          </h3>

          <form
            onSubmit={e => {
              e.preventDefault();
              setSeatValidationError(null);
              if (isLoadingSeatHistory) {
                setSeatValidationError('Waiting for seat booking history to finish loading.');
                return;
              }
              if (seatBookingsForSelect.length > 0 && !selectedBookingId) {
                setSeatValidationError(
                  `Seat #${selectedSeatNum} has ${seatBookingsForSelect.length} booking(s). Please select the exact booking ID before publishing.`
                );
                return;
              }
              setShowConfirmPublish(true);
            }}
            className="space-y-4"
          >
            {seatValidationError && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{seatValidationError}</span>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Draw Month / Event</label>
                <input
                  type="text"
                  required
                  value={drawMonth}
                  onChange={e => setDrawMonth(e.target.value)}
                  placeholder={`e.g. ${getDefaultDrawMonth()}`}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  Winning Seat # (Auto-fills Booked Holder)
                </label>
                <select
                  required
                  value={selectedSeatNum}
                  onChange={e => handleSeatChange(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">Select Seat</option>
                  {Array.from({ length: 180 }, (_, i) => i + 1).map(num => {
                    const b = seats.find(s => s.seat_number === num && s.status !== 'cancelled');
                    return (
                      <option key={num} value={num}>
                        Seat #{num} {b?.user_name ? `— ${b.user_name} (${b.status})` : '(Unbooked)'}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Cash Prize Amount (₹)</label>
                <input
                  type="number"
                  required
                  min={0}
                  value={prizeAmount}
                  onChange={e => setPrizeAmount(e.target.value ? Number(e.target.value) : '')}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>

            {isLoadingSeatHistory && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                <span>Checking booking history for Seat #{selectedSeatNum}...</span>
              </div>
            )}

            {!isLoadingSeatHistory && seatBookingsForSelect.length === 1 && selectedBookingId && (
              <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 font-mono">
                Linked Booking ID: <strong>#{selectedBookingId}</strong> ({seatBookingsForSelect[0].status.toUpperCase()})
              </div>
            )}

            {!isLoadingSeatHistory && seatBookingsForSelect.length > 1 && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-2 text-xs">
                <span className="font-bold text-amber-900 block">
                  Multiple active/confirmed bookings exist on Seat #{selectedSeatNum} — Select exact booking row (required):
                </span>
                <select
                  required
                  value={selectedBookingId || ''}
                  onChange={e => {
                    setSeatValidationError(null);
                    const picked = seatBookingsForSelect.find(b => b.id === e.target.value);
                    setSelectedBookingId(picked?.id || null);
                    if (picked) {
                      setWinnerName(picked.user_name || '');
                      setWinnerPhone(picked.user_phone || '');
                      setSelectedUserId(picked.user_id || '');
                    } else {
                      setWinnerName('');
                      setWinnerPhone('');
                      setSelectedUserId('');
                    }
                  }}
                  className="w-full px-3 py-2 bg-white border border-amber-300 rounded-lg text-slate-900 font-mono text-xs"
                >
                  <option value="">
                    -- Select exact booking ID ({seatBookingsForSelect.length} bookings found) --
                  </option>
                  {seatBookingsForSelect.map(b => (
                    <option key={b.id} value={b.id}>
                      Booking #{b.id} · {b.user_name || 'Unknown'} ({b.user_phone || 'No phone'}) · {b.status.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Winner Full Name</label>
                <input
                  type="text"
                  required
                  value={winnerName}
                  onChange={e => setWinnerName(e.target.value)}
                  placeholder="e.g. Amit Patel"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Winner Contact Phone</label>
                <input
                  type="text"
                  value={winnerPhone}
                  onChange={e => setWinnerPhone(e.target.value)}
                  placeholder="+91 97234 56789"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-800 mb-1">Prize Title &amp; Reward Details</label>
              <input
                type="text"
                required
                value={prizeTitle}
                onChange={e => setPrizeTitle(e.target.value)}
                placeholder="e.g. 1st Grand Prize: Goa Luxury Voyage + ₹50,000 Cash"
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-6 pt-1 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={publishImmediately}
                  onChange={e => setPublishImmediately(e.target.checked)}
                  className="rounded text-blue-600"
                />
                <span className="font-semibold text-slate-800">Publish Live in Android APK</span>
              </label>
              {publishImmediately && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sendBroadcast}
                    onChange={e => setSendBroadcast(e.target.checked)}
                    className="rounded text-blue-600"
                  />
                  <span className="font-semibold text-slate-800">
                    Queue Winner Broadcast in <code className="font-mono">public.notifications</code>
                  </span>
                </label>
              )}
            </div>

            <div className="pt-2 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowPublishForm(false)}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || isLoadingSeatHistory}
                className="px-6 py-2.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-all cursor-pointer flex items-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSubmitting || isLoadingSeatHistory ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>{publishImmediately ? 'Review & Publish Winner' : 'Save Draft'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Winner History List */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                <th className="py-3 px-4">Event Month</th>
                <th className="py-3 px-4">Seat #</th>
                <th className="py-3 px-4">Winner Name</th>
                <th className="py-3 px-4">Prize Reward</th>
                <th className="py-3 px-4">APK Status &amp; Broadcast</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {winners.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Trophy className="w-8 h-8 text-slate-300" />
                      <p className="text-sm font-semibold text-slate-700">No winner records yet</p>
                      <p className="text-xs text-slate-400 max-w-md">
                        The public.fundora_winners table currently contains 0 records. Use the form above to publish real draw winners.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                winners.map(winner => {
                  const isBusy = busyId === winner.id;
                  return (
                    <tr key={winner.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-4 px-4 font-bold text-slate-900">
                        <div>{winner.draw_month}</div>
                        <span className="text-[10px] font-normal text-slate-400">
                          {new Date(winner.created_at).toLocaleDateString()}
                        </span>
                      </td>
                      <td className="py-4 px-4">
                        <span className="font-mono font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded text-xs">
                          Seat #{winner.seat_number}
                        </span>
                      </td>
                      <td className="py-4 px-4">
                        <div>
                          <span className="font-bold text-slate-900 block">{winner.user_name}</span>
                          <span className="text-[11px] text-slate-400 font-mono">{winner.user_phone}</span>
                        </div>
                      </td>
                      <td className="py-4 px-4">
                        <div>
                          <span className="font-bold text-amber-700 block">{winner.prize_title}</span>
                          <span className="text-xs font-mono font-bold text-slate-900">
                            ₹{winner.prize_amount.toLocaleString()}
                          </span>
                        </div>
                      </td>
                      <td className="py-4 px-4">
                        <div className="space-y-1">
                          {winner.is_published ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-[11px] font-semibold">
                              <CheckCircle2 className="w-3 h-3" />
                              Published Live
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-slate-600 bg-slate-100 px-2 py-0.5 rounded text-[11px] font-semibold">
                              <EyeOff className="w-3 h-3" />
                              Unpublished
                            </span>
                          )}
                          {winner.broadcast_status && (
                            <span className="block text-[10px] font-mono text-slate-400">
                              Push: {winner.broadcast_status}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-4 px-4 text-right">
                        {isBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin text-blue-600 ml-auto" />
                        ) : (
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              onClick={() => {
                                setEditingWinner(winner);
                                setEditMonth(winner.draw_month);
                                setEditWinnerDate((winner.winner_date || '').slice(0, 10));
                                setEditName(winner.user_name);
                                setEditPhone(winner.user_phone || '');
                                setEditPrizeTitle(winner.prize_title);
                                setEditPrizeAmount(winner.prize_amount);
                              }}
                              className="p-1.5 text-slate-600 hover:text-blue-700 bg-slate-100 hover:bg-blue-50 rounded-lg cursor-pointer"
                              title="Edit Winner Details"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>

                            <button
                              onClick={() => handleTogglePublish(winner)}
                              className={`p-1.5 rounded-lg cursor-pointer ${
                                winner.is_published
                                  ? 'text-amber-700 bg-amber-50 hover:bg-amber-100'
                                  : 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                              }`}
                              title={winner.is_published ? 'Unpublish' : 'Publish Live'}
                            >
                              {winner.is_published ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>

                            {winner.is_published && (
                              <button
                                onClick={() => handleRebroadcast(winner)}
                                className="p-1.5 text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer"
                                title="Send / Re-queue Winner Broadcast"
                              >
                                <Bell className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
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

      {/* Confirm Publish & Broadcast Modal */}
      {showConfirmPublish && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl text-xs space-y-4">
            <h3 className="text-base font-bold text-slate-900">Confirm Winner Declaration</h3>
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1">
              <p>
                <strong>Month:</strong> {drawMonth}
              </p>
              <p>
                <strong>Seat #:</strong> {selectedSeatNum}
              </p>
              <p>
                <strong>Booking ID:</strong>{' '}
                {selectedBookingId ? `#${selectedBookingId}` : 'None (Unbooked seat)'}
              </p>
              <p>
                <strong>Winner:</strong> {winnerName} ({winnerPhone || 'No phone'})
              </p>
              <p>
                <strong>Prize:</strong> {prizeTitle} (₹{Number(prizeAmount || 0).toLocaleString()})
              </p>
              <p>
                <strong>Push Broadcast:</strong>{' '}
                {publishImmediately && sendBroadcast
                  ? 'Yes — queue live announcement in public.notifications'
                  : 'No notification broadcast'}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowConfirmPublish(false)}
                className="px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Back
              </button>
              <button
                type="button"
                onClick={executePublish}
                className="px-5 py-2 font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
              >
                Confirm &amp; Submit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Winner Modal */}
      {editingWinner && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl">
            <div className="flex items-center justify-between mb-4 pb-2 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900">
                Edit Winner (Seat #{editingWinner.seat_number})
              </h3>
              <button
                onClick={() => setEditingWinner(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Draw Month</label>
                  <input
                    type="text"
                    required
                    value={editMonth}
                    onChange={e => setEditMonth(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Winner Draw Date</label>
                  <input
                    type="date"
                    value={editWinnerDate}
                    onChange={e => setEditWinnerDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-800 mb-1">Winner Name</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={e => setEditName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-800 mb-1">Phone</label>
                <input
                  type="text"
                  value={editPhone}
                  onChange={e => setEditPhone(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-800 mb-1">Prize Title</label>
                <input
                  type="text"
                  required
                  value={editPrizeTitle}
                  onChange={e => setEditPrizeTitle(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-800 mb-1">Prize Amount (₹)</label>
                <input
                  type="number"
                  required
                  value={editPrizeAmount}
                  onChange={e => setEditPrizeAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-mono"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingWinner(null)}
                  className="px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
