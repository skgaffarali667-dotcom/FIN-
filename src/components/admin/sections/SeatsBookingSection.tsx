import React, { useEffect, useState } from 'react';
import {
  Layers,
  CheckCircle2,
  Clock,
  Search,
  Check,
  X,
  Loader2,
  Trophy,
  History,
  AlertTriangle,
  Image as ImageIcon,
} from 'lucide-react';
import { SeatBooking, Winner } from '../../../types/finvoyage';
import {
  fetchSeatBookingHistory,
  resolveSignedStorageUrl,
  updateSeatStatus,
} from '../../../lib/finvoyageService';

interface SeatsBookingSectionProps {
  seats: SeatBooking[];
  winners?: Winner[];
  tableProbed?: string;
  onRefresh: () => void;
}

export const SeatsBookingSection: React.FC<SeatsBookingSectionProps> = ({
  seats,
  winners = [],
  tableProbed,
  onRefresh,
}) => {
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [statusFilter, setStatusFilter] = useState<'all' | 'confirmed' | 'pending' | 'available' | 'winner'>('all');
  const [selectedSeat, setSelectedSeat] = useState<SeatBooking | null>(null);
  const [seatHistory, setSeatHistory] = useState<SeatBooking[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{
    bookingId: string;
    nextStatus: 'confirmed' | 'cancelled' | 'rejected';
    label: string;
  } | null>(null);
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string | null>(null);
  const [proofPreviewError, setProofPreviewError] = useState<string | null>(null);

  const [searchNumber, setSearchNumber] = useState('');
  const [isUpdating, setIsUpdating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const winnerBySeat = new Map<number, Winner>();
  for (const w of winners) {
    if (w.seat_number >= 1 && w.seat_number <= 180) {
      if (!winnerBySeat.has(w.seat_number) || w.is_published) {
        winnerBySeat.set(w.seat_number, w);
      }
    }
  }

  useEffect(() => {
    if (!selectedSeat) {
      setSeatHistory([]);
      setConfirmAction(null);
      setProofPreviewUrl(null);
      setProofPreviewError(null);
      return;
    }
    setIsLoadingHistory(true);
    setConfirmAction(null);
    setProofPreviewUrl(null);
    setProofPreviewError(null);
    fetchSeatBookingHistory(selectedSeat.seat_number).then(rows => {
      setSeatHistory(rows);
      setIsLoadingHistory(false);
    });
  }, [selectedSeat?.seat_number]);

  const filteredSeats = seats.filter(seat => {
    if (searchNumber) {
      const q = searchNumber.toLowerCase().trim();
      const matchNum = String(seat.seat_number) === q;
      const matchUser = seat.user_name?.toLowerCase().includes(q);
      const matchPhone = seat.user_phone?.toLowerCase().includes(q);
      if (!matchNum && !matchUser && !matchPhone) return false;
    }

    if (statusFilter === 'confirmed') return seat.status === 'confirmed';
    if (statusFilter === 'pending') return seat.status === 'pending';
    if (statusFilter === 'available') return seat.status === 'cancelled' || !seat.user_id;
    if (statusFilter === 'winner') return winnerBySeat.has(seat.seat_number);
    return true;
  });

  const confirmedCount = seats.filter(s => s.status === 'confirmed').length;
  const pendingCount = seats.filter(s => s.status === 'pending').length;
  const cancelledOrAvailable = 180 - confirmedCount - pendingCount;
  const occupancyPct = ((confirmedCount / 180) * 100).toFixed(1);

  const handleOpenProof = async (rawProof?: string) => {
    if (!rawProof) return;
    setProofPreviewUrl(null);
    setProofPreviewError(null);
    try {
      const resolved = await resolveSignedStorageUrl(rawProof, 'payment-proofs');
      if (!resolved) {
        setProofPreviewError('Proof image URI is local-only or invalid.');
      } else {
        setProofPreviewUrl(resolved);
      }
    } catch (e: any) {
      setProofPreviewError(e?.message || 'Unable to load payment proof image.');
    }
  };

  const handleSeatAction = async (
    bookingId: string,
    newStatus: 'confirmed' | 'cancelled' | 'rejected'
  ) => {
    if (!selectedSeat) return;
    setIsUpdating(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await updateSeatStatus(bookingId, newStatus, {
        seatNumber: selectedSeat.seat_number,
      });
      if (selectedSeat.id === bookingId) {
        setSelectedSeat(prev => (prev ? { ...prev, status: newStatus } : null));
      }
      setConfirmAction(null);
      const updatedHistory = await fetchSeatBookingHistory(selectedSeat.seat_number);
      setSeatHistory(updatedHistory);
      setActionSuccess(
        `Booking #${bookingId} (Seat #${selectedSeat.seat_number}) updated to ${newStatus.toUpperCase()}.`
      );
      onRefresh();
    } catch (err) {
      setActionError(`Error updating booking: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <div className="space-y-6">
      {actionError && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-medium flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}
      {actionSuccess && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {/* Header + Counters */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Layers className="w-5 h-5 text-blue-600" />
              <h2 className="text-lg font-bold text-slate-900">180-Seat System Management</h2>
            </div>
            <p className="text-xs text-slate-500">
              Real-time seat grid synchronized with FINVOYAGE production bookings
              {tableProbed ? (
                <> (<code className="font-mono text-slate-700">public.{tableProbed}</code>)</>
              ) : null}{' '}
              and Android APK.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-44">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Seat # / User / Phone..."
                value={searchNumber}
                onChange={e => setSearchNumber(e.target.value)}
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-semibold">
              <button
                onClick={() => setViewMode('grid')}
                className={`px-3 py-1 rounded-md transition-colors cursor-pointer ${
                  viewMode === 'grid' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-600'
                }`}
              >
                Seat Grid
              </button>
              <button
                onClick={() => setViewMode('table')}
                className={`px-3 py-1 rounded-md transition-colors cursor-pointer ${
                  viewMode === 'table' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-600'
                }`}
              >
                Table List
              </button>
            </div>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-3 border-t border-slate-100 text-xs">
          <button
            onClick={() => setStatusFilter('confirmed')}
            className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
              statusFilter === 'confirmed'
                ? 'bg-blue-50 border-blue-300'
                : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <span className="text-[11px] font-bold text-slate-500 uppercase block">Confirmed</span>
            <span className="text-lg font-black text-blue-700 font-mono">{confirmedCount}</span>
          </button>
          <button
            onClick={() => setStatusFilter('available')}
            className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
              statusFilter === 'available'
                ? 'bg-emerald-50 border-emerald-300'
                : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <span className="text-[11px] font-bold text-slate-500 uppercase block">Available</span>
            <span className="text-lg font-black text-emerald-700 font-mono">{cancelledOrAvailable}</span>
          </button>
          <button
            onClick={() => setStatusFilter('pending')}
            className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
              statusFilter === 'pending'
                ? 'bg-amber-50 border-amber-300'
                : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <span className="text-[11px] font-bold text-slate-500 uppercase block">Pending</span>
            <span className="text-lg font-black text-amber-600 font-mono">{pendingCount}</span>
          </button>
          <button
            onClick={() => setStatusFilter('winner')}
            className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
              statusFilter === 'winner'
                ? 'bg-amber-50 border-amber-400'
                : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <span className="text-[11px] font-bold text-slate-500 uppercase block">Winner Seats</span>
            <span className="text-lg font-black text-amber-700 font-mono">{winnerBySeat.size}</span>
          </button>
          <button
            onClick={() => setStatusFilter('all')}
            className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
              statusFilter === 'all'
                ? 'bg-indigo-50 border-indigo-300'
                : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <span className="text-[11px] font-bold text-slate-500 uppercase block">Occupancy %</span>
            <span className="text-lg font-black text-indigo-700 font-mono">{occupancyPct}%</span>
          </button>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-6 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600">
        <span className="flex items-center gap-2">
          <span className="w-3.5 h-3.5 rounded bg-blue-600" />
          <span>Confirmed ({confirmedCount})</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="w-3.5 h-3.5 rounded bg-amber-400" />
          <span>Pending Review ({pendingCount})</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="w-3.5 h-3.5 rounded bg-white border border-slate-300" />
          <span>Available ({cancelledOrAvailable})</span>
        </span>
        <span className="flex items-center gap-2">
          <Trophy className="w-3.5 h-3.5 text-amber-500" />
          <span>Winner Seat ({winnerBySeat.size})</span>
        </span>
      </div>

      {/* Grid View of 180 Seats */}
      {viewMode === 'grid' ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="grid grid-cols-6 sm:grid-cols-10 md:grid-cols-12 lg:grid-cols-15 gap-2">
            {filteredSeats.map(seat => {
              const isConfirmed = seat.status === 'confirmed';
              const isPending = seat.status === 'pending';
              const isWinner = winnerBySeat.has(seat.seat_number);
              const isSelected = selectedSeat?.seat_number === seat.seat_number;

              return (
                <button
                  key={seat.seat_number}
                  type="button"
                  onClick={() => setSelectedSeat(seat)}
                  title={
                    isWinner
                      ? `Seat #${seat.seat_number} — Winner: ${winnerBySeat.get(seat.seat_number)?.user_name}`
                      : `Seat #${seat.seat_number} (${seat.status})`
                  }
                  className={`relative aspect-square rounded-xl text-xs font-bold font-mono transition-all transform hover:scale-105 cursor-pointer flex flex-col items-center justify-center border ${
                    isConfirmed
                      ? 'bg-blue-600 text-white border-blue-700 shadow-xs'
                      : isPending
                      ? 'bg-amber-400 text-slate-950 border-amber-500 shadow-xs'
                      : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                  } ${isWinner ? 'ring-2 ring-amber-400 ring-offset-1' : ''} ${
                    isSelected ? 'ring-3 ring-blue-500 ring-offset-2' : ''
                  }`}
                >
                  {isWinner && (
                    <Trophy
                      className={`w-2.5 h-2.5 absolute top-1 right-1 ${
                        isConfirmed ? 'text-amber-300' : 'text-amber-500'
                      }`}
                    />
                  )}
                  <span className="text-xs">{seat.seat_number}</span>
                  {isConfirmed && <span className="text-[9px] font-sans font-normal opacity-80">Booked</span>}
                  {isPending && <span className="text-[9px] font-sans font-normal opacity-90">Wait</span>}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                  <th className="py-3 px-4">Seat #</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Booker Details</th>
                  <th className="py-3 px-4">UTR Reference</th>
                  <th className="py-3 px-4">Booking Date</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSeats.map(seat => {
                  const win = winnerBySeat.get(seat.seat_number);
                  return (
                    <tr key={seat.seat_number} className="hover:bg-slate-50/60">
                      <td className="py-3 px-4 font-mono font-bold text-sm text-slate-900">
                        <div className="flex items-center gap-1.5">
                          <span>Seat #{seat.seat_number}</span>
                          {win && <Trophy className="w-3.5 h-3.5 text-amber-500" />}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        {seat.status === 'confirmed' ? (
                          <span className="inline-flex items-center gap-1 text-blue-700 bg-blue-50 px-2 py-0.5 rounded text-xs font-semibold">
                            <CheckCircle2 className="w-3 h-3" />
                            Confirmed
                          </span>
                        ) : seat.status === 'pending' ? (
                          <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 px-2 py-0.5 rounded text-xs font-semibold">
                            <Clock className="w-3 h-3" />
                            Pending Review
                          </span>
                        ) : (
                          <span className="text-slate-400 text-xs">Available</span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        {seat.user_name ? (
                          <div>
                            <span className="font-bold text-slate-900 block">{seat.user_name}</span>
                            <span className="text-[11px] text-slate-500 font-mono">{seat.user_phone}</span>
                          </div>
                        ) : (
                          <span className="text-slate-400 italic">None</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600">{seat.utr_reference || '—'}</td>
                      <td className="py-3 px-4 text-slate-500 text-[11px]">
                        {seat.booking_date ? new Date(seat.booking_date).toLocaleDateString() : '—'}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          onClick={() => setSelectedSeat(seat)}
                          className="px-3 py-1 text-xs font-medium text-blue-600 hover:bg-blue-50 rounded-lg cursor-pointer"
                        >
                          Details
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Seat Detail + History Modal */}
      {selectedSeat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 font-mono font-bold flex items-center justify-center text-sm">
                  #{selectedSeat.seat_number}
                </span>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Seat #{selectedSeat.seat_number} Details</h3>
                  <span className="text-[11px] font-mono text-slate-400">{selectedSeat.id}</span>
                </div>
              </div>
              <button
                onClick={() => setSelectedSeat(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {winnerBySeat.has(selectedSeat.seat_number) && (
              <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs flex items-center gap-2 text-amber-900">
                <Trophy className="w-4 h-4 text-amber-600 shrink-0" />
                <div>
                  <strong className="block">
                    Draw Winner Seat ({winnerBySeat.get(selectedSeat.seat_number)?.draw_month})
                  </strong>
                  <span>
                    {winnerBySeat.get(selectedSeat.seat_number)?.user_name} ·{' '}
                    {winnerBySeat.get(selectedSeat.seat_number)?.prize_title}
                  </span>
                </div>
              </div>
            )}

            {selectedSeat.confirmed_count_for_seat && selectedSeat.confirmed_count_for_seat > 1 && (
              <div className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs flex items-start gap-2 text-rose-900">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <strong className="block">
                    Historical Conflict Detected ({selectedSeat.confirmed_count_for_seat} Confirmed Rows)
                  </strong>
                  <span>
                    Seat #{selectedSeat.seat_number} has {selectedSeat.confirmed_count_for_seat} historical confirmed records. Manage individual rows below by exact Booking ID—bulk seat updates are disabled to preserve history.
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-2 text-xs mb-5">
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-500">Current Status:</span>
                <span className="font-bold uppercase tracking-wider text-slate-900">
                  {selectedSeat.status}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-500">Customer ID:</span>
                <span className="font-mono text-slate-800">{selectedSeat.customer_id || '—'}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-500">Booker Name:</span>
                <span className="font-semibold text-slate-900">{selectedSeat.user_name || 'Not booked'}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-500">Mobile / Phone:</span>
                <span className="font-mono text-slate-700">{selectedSeat.user_phone || '—'}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-500">Seat Price:</span>
                <span className="font-mono font-bold text-slate-900">₹{selectedSeat.amount || 500}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-500">UTR / Ref:</span>
                <span className="font-mono text-blue-600">{selectedSeat.utr_reference || '—'}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-500">Sender UPI ID:</span>
                <span className="font-mono text-slate-700">{selectedSeat.sender_upi_id || '—'}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <span className="text-slate-500">Payment Proof:</span>
                {selectedSeat.proof_image_base64 ? (
                  <button
                    type="button"
                    onClick={() => handleOpenProof(selectedSeat.proof_image_base64)}
                    className="inline-flex items-center gap-1 text-blue-600 hover:underline font-semibold cursor-pointer"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>View Proof</span>
                  </button>
                ) : (
                  <span className="text-amber-600 font-medium">Missing proof</span>
                )}
              </div>
            </div>

            {proofPreviewUrl && (
              <div className="mb-4 p-2 bg-slate-100 rounded-xl border border-slate-200">
                <div className="flex items-center justify-between mb-1.5 px-1">
                  <span className="text-[11px] font-bold text-slate-700">Submitted Payment Proof</span>
                  <button
                    type="button"
                    onClick={() => setProofPreviewUrl(null)}
                    className="text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Close
                  </button>
                </div>
                <img
                  src={proofPreviewUrl}
                  alt="Seat payment proof"
                  className="w-full max-h-60 object-contain rounded-lg bg-white"
                />
              </div>
            )}
            {proofPreviewError && (
              <div className="mb-4 p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-[11px] text-rose-800">
                {proofPreviewError}
              </div>
            )}

            {/* Confirmation Prompt or Primary Action Buttons */}
            {confirmAction ? (
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs space-y-3 mb-5">
                <p className="font-bold text-amber-900">{confirmAction.label}</p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-semibold text-slate-700 cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={isUpdating}
                    onClick={() => handleSeatAction(confirmAction.bookingId, confirmAction.nextStatus)}
                    className={`px-3 py-1.5 rounded-lg font-bold text-white cursor-pointer flex items-center gap-1 ${
                      confirmAction.nextStatus === 'confirmed'
                        ? 'bg-blue-600 hover:bg-blue-700'
                        : 'bg-rose-600 hover:bg-rose-700'
                    }`}
                  >
                    {isUpdating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                    <span>Confirm Action</span>
                  </button>
                </div>
              </div>
            ) : !selectedSeat.id.startsWith('seat-') ? (
              <div className="flex items-center gap-2 mb-5">
                {selectedSeat.status !== 'confirmed' && (
                  <button
                    type="button"
                    disabled={isUpdating}
                    onClick={() =>
                      setConfirmAction({
                        bookingId: selectedSeat.id,
                        nextStatus: 'confirmed',
                        label: `Confirm booking #${selectedSeat.id} for Seat #${selectedSeat.seat_number}? Duplicate confirmed bookings and duplicate UTRs are blocked.`,
                      })
                    }
                    className="flex-1 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Confirm Booking #{selectedSeat.id}</span>
                  </button>
                )}

                {selectedSeat.status !== 'cancelled' && selectedSeat.status !== 'rejected' && (
                  <button
                    type="button"
                    disabled={isUpdating}
                    onClick={() =>
                      setConfirmAction({
                        bookingId: selectedSeat.id,
                        nextStatus: 'cancelled',
                        label: `Release booking #${selectedSeat.id} on Seat #${selectedSeat.seat_number} and mark it cancelled? Sibling historical rows will not be altered.`,
                      })
                    }
                    className="flex-1 py-2 text-xs font-bold text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Release #{selectedSeat.id}</span>
                  </button>
                )}
              </div>
            ) : null}

            {/* Seat Booking History */}
            <div className="pt-3 border-t border-slate-100 text-xs">
              <h4 className="font-bold text-slate-800 flex items-center gap-1.5 mb-2">
                <History className="w-3.5 h-3.5 text-slate-500" />
                <span>Seat Booking History ({seatHistory.length})</span>
              </h4>
              {isLoadingHistory ? (
                <p className="text-slate-400">Loading history...</p>
              ) : seatHistory.length === 0 ? (
                <p className="text-slate-400 italic">No historical rows for Seat #{selectedSeat.seat_number}.</p>
              ) : (
                <div className="space-y-1.5 max-h-52 overflow-y-auto">
                  {seatHistory.map((h, idx) => (
                    <div
                      key={`${h.id || 'hist'}:${h.seat_number}:${idx}`}
                      className="flex items-center justify-between gap-2 p-2 bg-slate-50 rounded-lg border border-slate-100"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-900 block truncate">
                          #{h.id} · {h.user_name || h.customer_id || h.user_id || 'Unknown'}
                        </span>
                        <span className="block text-[10px] text-slate-400 font-mono truncate">
                          {h.customer_id ? `${h.customer_id} · ` : ''}
                          {h.utr_reference ? `UTR: ${h.utr_reference} · ` : ''}
                          {h.booking_date ? new Date(h.booking_date).toLocaleDateString() : '—'}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {h.proof_image_base64 && (
                          <button
                            type="button"
                            onClick={() => handleOpenProof(h.proof_image_base64)}
                            className="p-1 text-blue-600 hover:bg-blue-50 rounded cursor-pointer"
                            title="View proof"
                          >
                            <ImageIcon className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <span
                          className={`uppercase font-bold text-[10px] px-2 py-0.5 rounded ${
                            h.status === 'confirmed'
                              ? 'bg-blue-100 text-blue-700'
                              : h.status === 'pending'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {h.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
