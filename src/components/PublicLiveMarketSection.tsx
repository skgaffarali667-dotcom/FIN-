import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  Minus,
  Pause,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { LiveMarketSnapshot, MarketDirection, MarketPricePoint, MarketSession } from '../types/finvoyage';
import {
  SIMULATED_MARKET_DISCLAIMER,
  fetchLiveMarketHistory,
  fetchLiveMarketState,
  formatSafeClockTime,
  shouldApplyMarketUpdate,
} from '../lib/marketService';
import { getSupabase } from '../lib/supabase';

function formatPrice(val: number): string {
  return val.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function resolvePublicLiveMarketVisibility(snapshot: LiveMarketSnapshot | null): {
  mode: 'loading' | 'disabled' | 'waiting_session' | 'live' | 'paused' | 'ended';
  headline: string;
  description: string;
} {
  if (!snapshot) {
    return {
      mode: 'loading',
      headline: 'Checking Live Market Status',
      description: 'Connecting to FINVOYAGE live market feed...',
    };
  }

  if (!snapshot.market_enabled) {
    return {
      mode: 'disabled',
      headline: 'Live Trading is Currently Closed',
      description:
        'Live Market is switched OFF by the FINVOYAGE Admin. This panel updates automatically in real time as soon as Admin enables a session.',
    };
  }

  const session = snapshot.session;
  if (!session) {
    return {
      mode: 'waiting_session',
      headline: 'Live Trading Enabled — Awaiting Session Start',
      description:
        'Admin has enabled Live Market. Prices will appear automatically once the active market session is launched.',
    };
  }

  if (session.status === 'running') {
    return {
      mode: 'live',
      headline: session.title || 'FINVOYAGE Live Market Session',
      description: 'Real-time simulated market feed controlled server-side by FINVOYAGE.',
    };
  }

  if (session.status === 'paused') {
    return {
      mode: 'paused',
      headline: `${session.title || 'Live Market Session'} (Paused)`,
      description: 'Market movement is temporarily paused by Admin. Price updates resume automatically.',
    };
  }

  if (session.status === 'scheduled' || session.status === 'draft') {
    return {
      mode: 'waiting_session',
      headline: `${session.title || 'Upcoming Market Session'}`,
      description: 'Session is queued by Admin and has not started ticking yet.',
    };
  }

  return {
    mode: 'ended',
    headline: `${session.title || 'Previous Market Session'} (${session.status.toUpperCase()})`,
    description: 'The latest market session has ended. Final recorded figures remain visible below.',
  };
}

const PublicMarketChart: React.FC<{ session: MarketSession; points: MarketPricePoint[] }> = ({
  session,
  points,
}) => {
  const visible = useMemo(() => points.slice(-120), [points]);

  if (visible.length === 0) {
    return (
      <div className="h-56 border border-dashed border-slate-200 rounded-xl bg-slate-50 flex flex-col items-center justify-center text-center px-6">
        <Activity className="w-7 h-7 text-slate-400 mb-2" />
        <p className="text-xs font-semibold text-slate-700">No price ticks recorded yet</p>
        <p className="text-[11px] text-slate-500 mt-1">
          The chart will populate automatically as soon as server ticks arrive.
        </p>
      </div>
    );
  }

  const width = 820;
  const height = 240;
  const padL = 62;
  const padR = 16;
  const padT = 18;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const vals = [...visible.map(p => p.price), session.starting_price];
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const padRange = Math.max(5, (rawMax - rawMin) * 0.14);
  const minVal = Math.max(0, rawMin - padRange);
  const maxVal = rawMax + padRange;
  const span = Math.max(1, maxVal - minVal);

  const toX = (idx: number) =>
    visible.length <= 1 ? padL + plotW / 2 : padL + (idx / (visible.length - 1)) * plotW;
  const toY = (price: number) => padT + ((maxVal - price) / span) * plotH;

  const linePath = visible
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(2)} ${toY(pt.price).toFixed(2)}`)
    .join(' ');
  const areaPath = `${linePath} L ${toX(visible.length - 1).toFixed(2)} ${(padT + plotH).toFixed(2)} L ${toX(0).toFixed(2)} ${(padT + plotH).toFixed(2)} Z`;

  const isPositive = session.current_price >= session.starting_price;
  const strokeColor = isPositive ? '#059669' : '#e11d48';
  const fillColor = isPositive ? 'rgba(16, 185, 129, 0.14)' : 'rgba(225, 29, 72, 0.12)';
  const startY = toY(session.starting_price);

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-56 select-none"
        role="img"
        aria-label="FINVOYAGE Live Simulated Market Chart"
      >
        {[0, 0.25, 0.5, 0.75, 1].map(ratio => {
          const val = maxVal - ratio * span;
          const y = padT + ratio * plotH;
          return (
            <g key={ratio}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} stroke="#e2e8f0" strokeDasharray="3 3" />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono"
              >
                {val.toFixed(0)}
              </text>
            </g>
          );
        })}

        <line
          x1={padL}
          x2={width - padR}
          y1={startY}
          y2={startY}
          stroke="#64748b"
          strokeDasharray="5 4"
          strokeWidth={1.2}
        />

        <path d={areaPath} fill={fillColor} />
        <path d={linePath} fill="none" stroke={strokeColor} strokeWidth={2.5} strokeLinejoin="round" />

        {visible.length > 0 && (
          <circle
            cx={toX(visible.length - 1)}
            cy={toY(visible[visible.length - 1].price)}
            r={4.5}
            fill={strokeColor}
            stroke="#ffffff"
            strokeWidth={2}
          />
        )}
      </svg>
    </div>
  );
};

export const PublicLiveMarketSection: React.FC = () => {
  const [snapshot, setSnapshot] = useState<LiveMarketSnapshot | null>(null);
  const [points, setPoints] = useState<MarketPricePoint[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [countdownSec, setCountdownSec] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const activeSessionIdRef = useRef<string | null>(null);

  const refreshMarket = async (silent = true) => {
    if (!silent) setIsRefreshing(true);
    try {
      const stateRes = await fetchLiveMarketState(false);
      if (!isMountedRef.current) return;

      if (stateRes.error || !stateRes.snapshot) {
        setErrorMessage(stateRes.error || 'Live Market data is temporarily unavailable.');
        return;
      }

      setErrorMessage(null);
      setLastSyncedAt(new Date().toISOString());

      setSnapshot(prev => {
        if (!stateRes.snapshot) return prev;
        // Always apply global ON/OFF toggle changes immediately
        if (prev && prev.market_enabled !== stateRes.snapshot.market_enabled) {
          return stateRes.snapshot;
        }
        if (!prev?.session || !stateRes.snapshot.session) return stateRes.snapshot;
        return shouldApplyMarketUpdate(prev.session, stateRes.snapshot.session)
          ? stateRes.snapshot
          : prev;
      });

      const session = stateRes.snapshot.session;
      activeSessionIdRef.current = session?.id || null;
      setCountdownSec(session?.remaining_seconds || 0);

      if (stateRes.snapshot.market_enabled && session?.id) {
        const histRes = await fetchLiveMarketHistory(session.id, 150);
        if (isMountedRef.current && !histRes.error) {
          setPoints(histRes.points);
        }
      } else if (!stateRes.snapshot.market_enabled) {
        setPoints([]);
      }
    } finally {
      if (isMountedRef.current && !silent) setIsRefreshing(false);
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    void refreshMarket(true);

    // Fallback polling keeps status synced even if WebSocket disconnects
    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void refreshMarket(true);
    }, 10000);

    const supabase = getSupabase();
    let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;

    if (supabase) {
      channel = supabase
        .channel('finvoyage-public-live-market')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'market_settings' },
          () => {
            void refreshMarket(true);
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'market_sessions' },
          () => {
            void refreshMarket(true);
          }
        )
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'market_price_history' },
          payload => {
            const rec = payload.new as Record<string, unknown> | undefined;
            if (!rec || !isMountedRef.current) return;
            const currentId = activeSessionIdRef.current;
            if (!currentId || String(rec.session_id) !== currentId) return;
            const nextPt: MarketPricePoint = {
              session_id: String(rec.session_id),
              sequence_number: Number(rec.sequence_number || 0),
              price: Number(rec.price || 0),
              delta: Number(rec.delta || 0),
              pct_change: Number(rec.pct_change || 0),
              direction: (String(rec.direction || 'AUTO').toUpperCase() as MarketDirection) || 'AUTO',
              actual_trend:
                (String(rec.actual_trend || 'SIDEWAYS').toUpperCase() as 'UP' | 'DOWN' | 'SIDEWAYS') ||
                'SIDEWAYS',
              recorded_at: String(rec.recorded_at || new Date().toISOString()),
              is_simulated: true,
            };
            setPoints(prev => {
              if (prev.some(p => p.sequence_number === nextPt.sequence_number)) return prev;
              return [...prev, nextPt]
                .sort((a, b) => a.sequence_number - b.sequence_number)
                .slice(-150);
            });
            setLastSyncedAt(new Date().toISOString());
          }
        )
        .subscribe();
    }

    return () => {
      isMountedRef.current = false;
      window.clearInterval(pollTimer);
      if (supabase && channel) {
        supabase.removeChannel(channel);
      }
    };
  }, []);

  useEffect(() => {
    if (!snapshot?.market_enabled || snapshot.session?.status !== 'running') return;
    const timer = window.setInterval(() => {
      setCountdownSec(prev => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [snapshot?.market_enabled, snapshot?.session?.id, snapshot?.session?.status]);

  const visibility = resolvePublicLiveMarketVisibility(snapshot);
  const session = snapshot?.session || null;
  const plAmount = session ? session.current_price - session.starting_price : 0;
  const plPct =
    session && session.starting_price > 0
      ? ((session.current_price - session.starting_price) / session.starting_price) * 100
      : 0;
  const isUp = plAmount >= 0;

  return (
    <section id="live-market" className="py-16 bg-slate-50 border-y border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        {/* Section Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-blue-700">
              <Activity className="w-4 h-4" />
              <span>Live Trading Market</span>
              {visibility.mode === 'live' && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-pulse" />
                  LIVE
                </span>
              )}
              {visibility.mode === 'paused' && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                  <Pause className="w-3 h-3" />
                  PAUSED
                </span>
              )}
              {visibility.mode === 'disabled' && (
                <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-bold">
                  CLOSED
                </span>
              )}
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              {visibility.headline}
            </h2>
            <p className="text-sm text-slate-600 max-w-2xl">{visibility.description}</p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {lastSyncedAt && (
              <span className="text-[11px] font-mono text-slate-500">
                Synced {formatSafeClockTime(lastSyncedAt)}
              </span>
            )}
            <button
              type="button"
              onClick={() => void refreshMarket(false)}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Simulated Disclaimer */}
        <div className="p-3 bg-blue-50/70 border border-blue-200/80 rounded-xl text-xs text-blue-900 flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
          <span>{snapshot?.disclaimer || SIMULATED_MARKET_DISCLAIMER}</span>
        </div>

        {errorMessage && (
          <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Active Session Display */}
        {!errorMessage && snapshot?.market_enabled && session && (
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
              <div className="col-span-2 lg:col-span-1 p-4 rounded-xl bg-slate-50 border border-slate-200">
                <p className="text-[11px] font-semibold uppercase text-slate-500">Current Price</p>
                <p className="text-2xl font-extrabold font-mono text-slate-900 mt-1 tabular-nums">
                  {formatPrice(session.current_price)}
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <p className="text-[11px] font-semibold uppercase text-slate-500">Session Change</p>
                <div
                  className={`flex items-center gap-1 text-lg font-extrabold font-mono mt-1 tabular-nums ${
                    isUp ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {isUp ? (
                    <ArrowUpRight className="w-4 h-4 shrink-0" />
                  ) : (
                    <ArrowDownRight className="w-4 h-4 shrink-0" />
                  )}
                  <span>
                    {isUp ? '+' : ''}
                    {plAmount.toFixed(2)}
                  </span>
                </div>
                <p className={`text-[11px] font-mono ${isUp ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {isUp ? '+' : ''}
                  {plPct.toFixed(2)}%
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <p className="text-[11px] font-semibold uppercase text-slate-500">Start Price</p>
                <p className="text-lg font-bold font-mono text-slate-900 mt-1 tabular-nums">
                  {formatPrice(session.starting_price)}
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <p className="text-[11px] font-semibold uppercase text-slate-500">High / Low</p>
                <p className="text-xs font-bold font-mono text-emerald-700 mt-1.5 tabular-nums">
                  H: {formatPrice(session.high_price)}
                </p>
                <p className="text-xs font-bold font-mono text-rose-700 tabular-nums">
                  L: {formatPrice(session.low_price)}
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <p className="text-[11px] font-semibold uppercase text-slate-500 flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  <span>Remaining</span>
                </p>
                <p className="text-lg font-extrabold font-mono text-slate-900 mt-1 tabular-nums">
                  {formatDurationClock(countdownSec)}
                </p>
                <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 mt-0.5">
                  {session.actual_trend === 'UP' ? (
                    <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
                  ) : session.actual_trend === 'DOWN' ? (
                    <TrendingDown className="w-3.5 h-3.5 text-rose-600" />
                  ) : (
                    <Minus className="w-3.5 h-3.5 text-slate-500" />
                  )}
                  <span>Trend: {session.actual_trend}</span>
                </div>
              </div>
            </div>

            <PublicMarketChart session={session} points={points} />
          </div>
        )}

        {/* Closed / Waiting State */}
        {!errorMessage && snapshot && (!snapshot.market_enabled || !session) && (
          <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
            <Activity className="w-10 h-10 text-slate-300 mx-auto mb-3" />
            <h3 className="text-sm font-bold text-slate-900">
              {snapshot.market_enabled
                ? 'Waiting for Active Market Session'
                : 'Live Trading is Turned Off'}
            </h3>
            <p className="text-xs text-slate-500 mt-1.5 max-w-md mx-auto leading-relaxed">
              {snapshot.market_enabled
                ? 'No running session has been launched yet. As soon as Admin starts a session, live updates appear here automatically.'
                : 'When Admin enables Live Trading and launches a session, live prices and charts appear here immediately in real time.'}
            </p>
          </div>
        )}
      </div>
    </section>
  );
};
