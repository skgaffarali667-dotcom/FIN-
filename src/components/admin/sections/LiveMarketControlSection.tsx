import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BookOpen,
  Check,
  Clock,
  Copy,
  History,
  Lock,
  Minus,
  Pause,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Settings2,
  Smartphone,
  Square,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  LiveMarketSnapshot,
  MarketDirection,
  MarketEvent,
  MarketPricePoint,
  MarketSession,
} from '../../../types/finvoyage';
import {
  MarketConfigDraft,
  SIMULATED_MARKET_DISCLAIMER,
  checkLiveMarketSchemaReady,
  controlMarketSessionInCloud,
  createMarketSessionInCloud,
  fetchLiveMarketHistory,
  fetchLiveMarketState,
  fetchMarketEventsLog,
  fetchMarketSessionsList,
  formatIsoForDateTimeLocal,
  formatSafeClockTime,
  isLiveMarketMigrationMissingError,
  parseDateTimeLocalToIso,
  shouldApplyMarketUpdate,
  triggerServerMarketTick,
  updateMarketGlobalSettings,
  validateMarketDraftConfig,
} from '../../../lib/marketService';
import { getSupabase } from '../../../lib/supabase';

interface LiveMarketControlSectionProps {
  isSuperAdmin: boolean;
}

type MarketSubTab = 'monitor' | 'sessions' | 'audit' | 'contract';

const DIRECTION_OPTIONS: { value: MarketDirection; label: string; hint: string }[] = [
  { value: 'UP', label: 'UP', hint: 'Smooth bullish bias' },
  { value: 'DOWN', label: 'DOWN', hint: 'Smooth bearish bias' },
  { value: 'SIDEWAYS', label: 'SIDEWAYS', hint: 'Mean-reverting range' },
  { value: 'AUTO', label: 'AUTO', hint: 'Guided target oscillation' },
];

const DEFAULT_DRAFT: MarketConfigDraft = {
  title: 'FINVOYAGE Live Market Session',
  is_enabled: true,
  starting_price: 10000,
  current_price: 10000,
  target_profit_offset: 500,
  target_loss_offset: 300,
  max_upward_movement: 800,
  max_downward_movement: 600,
  duration_seconds: 1800,
  movement_speed_ms: 2000,
  volatility: 0.35,
  direction: 'AUTO',
  start_immediately: false,
};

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

function getStatusStyles(status?: string): { label: string; color: string; bg: string } {
  switch ((status || '').toLowerCase()) {
    case 'running':
      return { label: 'ACTIVE · RUNNING', color: 'text-emerald-700', bg: 'bg-emerald-50 border-emerald-200' };
    case 'paused':
      return { label: 'PAUSED', color: 'text-amber-700', bg: 'bg-amber-50 border-amber-200' };
    case 'stopped':
      return { label: 'STOPPED', color: 'text-red-700', bg: 'bg-red-50 border-red-200' };
    case 'completed':
      return { label: 'COMPLETED', color: 'text-slate-700', bg: 'bg-slate-100 border-slate-300' };
    case 'scheduled':
      return { label: 'SCHEDULED', color: 'text-blue-700', bg: 'bg-blue-50 border-blue-200' };
    default:
      return { label: 'DRAFT', color: 'text-slate-600', bg: 'bg-slate-50 border-slate-200' };
  }
}

interface LiveMarketChartProps {
  session: MarketSession | null;
  points: MarketPricePoint[];
  windowSize: number;
}

const LiveMarketChart: React.FC<LiveMarketChartProps> = ({ session, points, windowSize }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const visiblePoints = useMemo(() => {
    if (windowSize <= 0 || points.length <= windowSize) return points;
    return points.slice(points.length - windowSize);
  }, [points, windowSize]);

  if (!session || visiblePoints.length === 0) {
    return (
      <div className="h-72 border border-dashed border-slate-200 rounded-xl bg-slate-50/50 flex flex-col items-center justify-center text-center px-6">
        <Activity className="w-8 h-8 text-slate-400 mb-2" />
        <p className="text-sm font-semibold text-slate-800">No simulated price points yet</p>
        <p className="text-xs text-slate-500 mt-1 max-w-md">
          Create and start a market session to record server-authoritative price ticks and inspect live movement bounds.
        </p>
      </div>
    );
  }

  const width = 820;
  const height = 270;
  const padLeft = 64;
  const padRight = 20;
  const padTop = 20;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const candidateValues = [
    ...visiblePoints.map(p => p.price),
    session.starting_price,
    session.target_profit_price,
    session.target_loss_price,
  ];
  const rawMin = Math.min(...candidateValues);
  const rawMax = Math.max(...candidateValues);
  const padRange = Math.max(25, (rawMax - rawMin) * 0.14);
  const yMin = Math.max(0, rawMin - padRange);
  const yMax = rawMax + padRange;
  const ySpan = Math.max(1, yMax - yMin);

  const toX = (idx: number) => {
    if (visiblePoints.length <= 1) return padLeft + plotW / 2;
    return padLeft + (idx / (visiblePoints.length - 1)) * plotW;
  };
  const toY = (val: number) => padTop + plotH - ((val - yMin) / ySpan) * plotH;

  const polylineCoords = visiblePoints.map((p, idx) => `${toX(idx).toFixed(1)},${toY(p.price).toFixed(1)}`);
  const linePath = `M ${polylineCoords.join(' L ')}`;
  const firstX = toX(0).toFixed(1);
  const lastX = toX(visiblePoints.length - 1).toFixed(1);
  const baseLineY = (padTop + plotH).toFixed(1);
  const areaPath = `${linePath} L ${lastX},${baseLineY} L ${firstX},${baseLineY} Z`;

  const isPositive = session.current_price >= session.starting_price;
  const strokeColor = isPositive ? '#16A34A' : '#DC2626';
  const fillId = isPositive ? 'marketAreaUp' : 'marketAreaDown';

  const hoveredPoint =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < visiblePoints.length
      ? visiblePoints[hoveredIdx]
      : visiblePoints[visiblePoints.length - 1];
  const hoveredX = toX(
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < visiblePoints.length
      ? hoveredIdx
      : visiblePoints.length - 1
  );
  const hoveredY = toY(hoveredPoint.price);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(ratio => yMin + ratio * ySpan);

  return (
    <div className="relative">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 mb-3">
        <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
          <span>
            Hovered: <strong className="text-slate-900">{formatPrice(hoveredPoint.price)}</strong>
          </span>
          <span className={hoveredPoint.price >= session.starting_price ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
            {hoveredPoint.price >= session.starting_price ? '+' : ''}
            {formatPrice(hoveredPoint.price - session.starting_price)} ({(hoveredPoint.pct_change || 0) >= 0 ? '+' : ''}
            {(hoveredPoint.pct_change || 0).toFixed(2)}%)
          </span>
          <span className="text-slate-400">
            Seq #{hoveredPoint.sequence_number} · {formatSafeClockTime(hoveredPoint.recorded_at)}
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11px] font-mono text-slate-500">
          <span className="inline-flex items-center gap-1">
            <span className="w-3 border-t-2 border-dashed border-slate-400 inline-block" /> Start
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 border-t-2 border-dashed border-emerald-500 inline-block" /> Profit Target
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 border-t-2 border-dashed border-red-500 inline-block" /> Loss Target
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-72 select-none overflow-visible"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <defs>
          <linearGradient id="marketAreaUp" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#16A34A" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#16A34A" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id="marketAreaDown" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#DC2626" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#DC2626" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Horizontal grid lines + Y labels */}
        {yTicks.map((val, i) => {
          const y = toY(val);
          return (
            <g key={i}>
              <line x1={padLeft} x2={width - padRight} y1={y} y2={y} stroke="#E2E8F0" strokeWidth="1" />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono"
              >
                {val.toFixed(0)}
              </text>
            </g>
          );
        })}

        {/* Target Profit & Target Loss & Starting Price reference lines */}
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={toY(session.starting_price)}
          y2={toY(session.starting_price)}
          stroke="#64748B"
          strokeWidth="1.2"
          strokeDasharray="4 4"
        />
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={toY(session.target_profit_price)}
          y2={toY(session.target_profit_price)}
          stroke="#16A34A"
          strokeWidth="1.2"
          strokeDasharray="5 4"
        />
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={toY(session.target_loss_price)}
          y2={toY(session.target_loss_price)}
          stroke="#DC2626"
          strokeWidth="1.2"
          strokeDasharray="5 4"
        />

        {/* Area & Price trajectory */}
        <path d={areaPath} fill={`url(#${fillId})`} />
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Active hover crosshair & point marker */}
        <line
          x1={hoveredX}
          x2={hoveredX}
          y1={padTop}
          y2={padTop + plotH}
          stroke="#CBD5E1"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        <circle cx={hoveredX} cy={hoveredY} r="4.5" fill={strokeColor} stroke="#FFFFFF" strokeWidth="2" />

        {/* Invisible vertical hover columns */}
        {visiblePoints.map((pt, idx) => {
          const x = toX(idx);
          const colW = Math.max(8, plotW / Math.max(1, visiblePoints.length));
          return (
            <rect
              key={pt.sequence_number}
              x={x - colW / 2}
              y={padTop}
              width={colW}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoveredIdx(idx)}
            />
          );
        })}

        {/* X-axis endpoints */}
        <text x={padLeft} y={height - 6} textAnchor="start" className="fill-slate-400 text-[10px] font-mono">
          #{visiblePoints[0].sequence_number} ({formatSafeClockTime(visiblePoints[0].recorded_at, { hour: '2-digit', minute: '2-digit', second: '2-digit' })})
        </text>
        <text x={width - padRight} y={height - 6} textAnchor="end" className="fill-slate-400 text-[10px] font-mono">
          #{visiblePoints[visiblePoints.length - 1].sequence_number} ({formatSafeClockTime(visiblePoints[visiblePoints.length - 1].recorded_at, { hour: '2-digit', minute: '2-digit', second: '2-digit' })})
        </text>
      </svg>
    </div>
  );
};

export const LiveMarketControlSection: React.FC<LiveMarketControlSectionProps> = ({
  isSuperAdmin,
}) => {
  const [subTab, setSubTab] = useState<MarketSubTab>('monitor');
  const [snapshot, setSnapshot] = useState<LiveMarketSnapshot | null>(null);
  const [sessions, setSessions] = useState<MarketSession[]>([]);
  const [selectedHistorySessionId, setSelectedHistorySessionId] = useState<string | null>(null);
  const [priceHistory, setPriceHistory] = useState<MarketPricePoint[]>([]);
  const [eventsLog, setEventsLog] = useState<MarketEvent[]>([]);
  const [chartWindow, setChartWindow] = useState<number>(100);

  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [migrationMissing, setMigrationMissing] = useState(false);

  // Create session modal & form
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newDraft, setNewDraft] = useState<MarketConfigDraft>({ ...DEFAULT_DRAFT });

  // Editable draft / live controls bound to active session
  const [formState, setFormState] = useState<MarketConfigDraft>({ ...DEFAULT_DRAFT });
  const [countdownSec, setCountdownSec] = useState<number>(0);
  const [copiedContract, setCopiedContract] = useState(false);

  const activeSessionRef = useRef<MarketSession | null>(null);
  const isMountedRef = useRef(true);
  const isFormDirtyRef = useRef(false);
  const syncedSessionKeyRef = useRef<string | null>(null);
  const tickInFlightRef = useRef(false);
  const [schemaCheckedReady, setSchemaCheckedReady] = useState(false);

  const activeSession = snapshot?.session || null;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const updateFormField = <K extends keyof MarketConfigDraft>(
    key: K,
    value: MarketConfigDraft[K]
  ) => {
    isFormDirtyRef.current = true;
    setFormState(prev => ({ ...prev, [key]: value }));
  };

  useEffect(() => {
    activeSessionRef.current = activeSession;
    if (activeSession) {
      setCountdownSec(activeSession.remaining_seconds);
      const nextKey = `${activeSession.id}:${activeSession.status}`;
      const sessionChanged = syncedSessionKeyRef.current !== nextKey;
      // Sync form inputs only when switching session/status (or clean after save), never on 2s sequence ticks
      if (sessionChanged && (!isFormDirtyRef.current || syncedSessionKeyRef.current?.split(':')[0] !== activeSession.id)) {
        syncedSessionKeyRef.current = nextKey;
        isFormDirtyRef.current = false;
        setFormState({
          title: activeSession.title,
          is_enabled: activeSession.is_enabled,
          starting_price: activeSession.starting_price,
          current_price: activeSession.current_price,
          target_profit_offset: activeSession.target_profit_offset,
          target_loss_offset: activeSession.target_loss_offset,
          max_upward_movement: activeSession.max_upward_movement,
          max_downward_movement: activeSession.max_downward_movement,
          duration_seconds: activeSession.duration_seconds,
          movement_speed_ms: activeSession.movement_speed_ms,
          volatility: activeSession.volatility,
          direction: activeSession.direction,
          scheduled_start_at: activeSession.scheduled_start_at,
          scheduled_end_at: activeSession.scheduled_end_at,
        });
      }
    } else if (snapshot?.default_settings) {
      const nextKey = 'default';
      if (syncedSessionKeyRef.current !== nextKey && !isFormDirtyRef.current) {
        syncedSessionKeyRef.current = nextKey;
        setFormState({
          title: DEFAULT_DRAFT.title,
          is_enabled: snapshot.default_settings.is_enabled,
          starting_price: snapshot.default_settings.starting_price,
          current_price: snapshot.default_settings.starting_price,
          target_profit_offset: snapshot.default_settings.target_profit_offset,
          target_loss_offset: snapshot.default_settings.target_loss_offset,
          max_upward_movement: snapshot.default_settings.max_upward_movement,
          max_downward_movement: snapshot.default_settings.max_downward_movement,
          duration_seconds: snapshot.default_settings.duration_seconds,
          movement_speed_ms: snapshot.default_settings.movement_speed_ms,
          volatility: snapshot.default_settings.volatility,
          direction: snapshot.default_settings.direction,
        });
      }
    }
  }, [activeSession?.id, activeSession?.status, activeSession?.remaining_seconds, snapshot?.default_settings]);

  const loadAllMarketData = async (silent = false, forceSchemaRefresh = false) => {
    if (!silent) setIsLoading(true);
    try {
      const schemaCheck = await checkLiveMarketSchemaReady(forceSchemaRefresh);
      if (!isMountedRef.current) return;
      if (!schemaCheck.ready) {
        setMigrationMissing(true);
        setSchemaCheckedReady(false);
        return;
      }

      const [stateRes, listRes] = await Promise.all([
        fetchLiveMarketState(forceSchemaRefresh),
        fetchMarketSessionsList(40),
      ]);
      if (!isMountedRef.current) return;

      if (
        stateRes.migrationMissing ||
        isLiveMarketMigrationMissingError(stateRes.error) ||
        isLiveMarketMigrationMissingError(listRes.error)
      ) {
        setMigrationMissing(true);
        setSchemaCheckedReady(false);
        return;
      }

      setMigrationMissing(false);
      setSchemaCheckedReady(true);

      if (stateRes.snapshot) {
        setSnapshot(prev => {
          if (!prev?.session || !stateRes.snapshot?.session) return stateRes.snapshot;
          if (shouldApplyMarketUpdate(prev.session, stateRes.snapshot.session)) {
            return stateRes.snapshot;
          }
          return prev;
        });
      } else if (stateRes.error) {
        setFeedback({ type: 'error', message: stateRes.error });
      }

      if (!listRes.error) {
        setSessions(listRes.sessions);
      }

      const targetSessionId =
        selectedHistorySessionId || stateRes.snapshot?.session?.id || listRes.sessions[0]?.id || null;
      if (targetSessionId) {
        const histRes = await fetchLiveMarketHistory(targetSessionId, 300);
        if (isMountedRef.current && !histRes.error) {
          setPriceHistory(histRes.points);
        }
      } else {
        setPriceHistory([]);
      }

      try {
        const evRes = await fetchMarketEventsLog(50);
        if (isMountedRef.current && !evRes.error) setEventsLog(evRes.events);
      } catch {
        // Ignore if event audit read is unavailable
      }
    } finally {
      if (isMountedRef.current && !silent) setIsLoading(false);
    }
  };

  useEffect(() => {
    loadAllMarketData(false, false);
  }, []);

  // Load history when inspecting a specific previous session
  useEffect(() => {
    if (!selectedHistorySessionId || migrationMissing || !schemaCheckedReady) return;
    fetchLiveMarketHistory(selectedHistorySessionId, 500).then(res => {
      if (isMountedRef.current && !res.error) setPriceHistory(res.points);
    });
  }, [selectedHistorySessionId, migrationMissing, schemaCheckedReady]);

  // Smooth local second countdown synced cleanly to server session state
  useEffect(() => {
    if (!activeSession || activeSession.status !== 'running' || !snapshot?.market_enabled) return;
    const timer = window.setInterval(() => {
      setCountdownSec(prev => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeSession?.id, activeSession?.status, snapshot?.market_enabled]);

  // Supabase Realtime subscription (only after schema check confirms tables exist)
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase || migrationMissing || !schemaCheckedReady) return;

    let activeChannel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;

    void checkLiveMarketSchemaReady(false).then(schema => {
      if (cancelled || !isMountedRef.current || !schema.ready) return;

      let builder = supabase.channel('finvoyage-live-market-admin');
      builder = builder.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'market_settings' },
        () => {
          fetchLiveMarketState().then(res => {
            if (!isMountedRef.current || !res.snapshot) return;
            setSnapshot(res.snapshot);
          });
        }
      );
      if (schema.hasSessionsTable) {
        builder = builder.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'market_sessions' },
          () => {
            fetchLiveMarketState().then(res => {
              if (!isMountedRef.current || !res.snapshot) return;
              setSnapshot(prev => {
                if (prev && prev.market_enabled !== res.snapshot?.market_enabled) return res.snapshot;
                if (!prev?.session || !res.snapshot?.session) return res.snapshot;
                return shouldApplyMarketUpdate(prev.session, res.snapshot.session) ? res.snapshot : prev;
              });
            });
            fetchMarketSessionsList(40).then(r => {
              if (isMountedRef.current && !r.error) setSessions(r.sessions);
            });
          }
        );
      }

      if (schema.hasHistoryTable) {
        builder = builder.on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'market_price_history' },
          payload => {
            const rec = payload.new as Record<string, unknown> | undefined;
            if (!rec || !isMountedRef.current) return;
            const activeId = selectedHistorySessionId || activeSessionRef.current?.id;
            if (!activeId || String(rec.session_id) !== activeId) return;
            const newPt: MarketPricePoint = {
              session_id: String(rec.session_id),
              sequence_number: Number(rec.sequence_number || 0),
              price: Number(rec.price || 0),
              delta: Number(rec.delta || 0),
              pct_change: Number(rec.pct_change || 0),
              direction: (String(rec.direction || 'AUTO').toUpperCase() as MarketDirection) || 'AUTO',
              actual_trend: (String(rec.actual_trend || 'SIDEWAYS').toUpperCase() as 'UP' | 'DOWN' | 'SIDEWAYS') || 'SIDEWAYS',
              recorded_at: String(rec.recorded_at || new Date().toISOString()),
              is_simulated: true,
            };
            setPriceHistory(prev => {
              if (prev.some(p => p.sequence_number === newPt.sequence_number)) return prev;
              return [...prev, newPt].sort((a, b) => a.sequence_number - b.sequence_number).slice(-300);
            });
          }
        );
      }

      if (schema.hasSessionsTable || schema.hasHistoryTable) {
        activeChannel = builder.subscribe();
      }
    });

    return () => {
      cancelled = true;
      if (activeChannel) {
        supabase.removeChannel(activeChannel);
      }
    };
  }, [migrationMissing, schemaCheckedReady, selectedHistorySessionId]);

  // Server-Authoritative Heartbeat Driver: triggers server RPC tick at configured speed
  useEffect(() => {
    if (
      migrationMissing ||
      !schemaCheckedReady ||
      !activeSession ||
      activeSession.status !== 'running' ||
      !snapshot?.market_enabled
    ) {
      return;
    }

    const intervalMs = Math.max(500, Math.min(60000, activeSession.movement_speed_ms || 2000));
    const tickTimer = window.setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (tickInFlightRef.current) return;
      tickInFlightRef.current = true;
      try {
        const res = await triggerServerMarketTick(activeSession.id, false);
        if (!isMountedRef.current) return;
        if (res.snapshot) {
          setSnapshot(prev => {
            if (!prev?.session || !res.snapshot?.session) return res.snapshot;
            return shouldApplyMarketUpdate(prev.session, res.snapshot.session) ? res.snapshot : prev;
          });
          if (!selectedHistorySessionId && res.tickApplied && res.snapshot.session) {
            const hist = await fetchLiveMarketHistory(res.snapshot.session.id, 300);
            if (isMountedRef.current && !hist.error) setPriceHistory(hist.points);
          }
        }
      } catch {
        // Ignore transient interval error; next server cadence retries
      } finally {
        tickInFlightRef.current = false;
      }
    }, intervalMs);

    return () => window.clearInterval(tickTimer);
  }, [
    migrationMissing,
    schemaCheckedReady,
    activeSession?.id,
    activeSession?.status,
    activeSession?.movement_speed_ms,
    snapshot?.market_enabled,
    selectedHistorySessionId,
  ]);

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsMutating(true);
    setFeedback(null);
    try {
      const res = await createMarketSessionInCloud(newDraft);
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
        return;
      }
      isFormDirtyRef.current = false;
      syncedSessionKeyRef.current = null;
      setShowCreateModal(false);
      setSelectedHistorySessionId(null);
      setFeedback({
        type: 'success',
        message: newDraft.start_immediately
          ? 'Created and started new simulated market session.'
          : 'Created new draft market session. Review settings and press Start Market when ready.',
      });
      await loadAllMarketData(true);
    } catch (err: unknown) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setIsMutating(false);
    }
  };

  const handleLifecycleAction = async (
    action: 'start' | 'pause' | 'resume' | 'stop' | 'restart'
  ) => {
    if (!activeSession) return;
    setIsMutating(true);
    setFeedback(null);
    try {
      const res = await controlMarketSessionInCloud(activeSession.id, action);
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
        return;
      }
      isFormDirtyRef.current = false;
      syncedSessionKeyRef.current = null;
      if (res.snapshot) setSnapshot(res.snapshot);
      setSelectedHistorySessionId(null);
      setFeedback({
        type: 'success',
        message: `Market session ${action} action applied on server.`,
      });
      await loadAllMarketData(true);
    } catch (err: unknown) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setIsMutating(false);
    }
  };

  const handleSaveSessionConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const validationErr = validateMarketDraftConfig(
      activeSession && (activeSession.status === 'running' || activeSession.status === 'paused')
        ? {
            ...formState,
            starting_price: activeSession.starting_price,
            current_price: activeSession.current_price,
            duration_seconds: activeSession.duration_seconds,
          }
        : formState
    );
    if (validationErr) {
      setFeedback({ type: 'error', message: validationErr });
      return;
    }

    setIsMutating(true);
    setFeedback(null);
    try {
      if (activeSession && (activeSession.status === 'draft' || activeSession.status === 'scheduled')) {
        const res = await controlMarketSessionInCloud(activeSession.id, 'update_draft', {
          title: formState.title,
          starting_price: formState.starting_price,
          current_price: formState.current_price,
          target_profit_offset: formState.target_profit_offset,
          target_loss_offset: formState.target_loss_offset,
          max_upward_movement: formState.max_upward_movement,
          max_downward_movement: formState.max_downward_movement,
          duration_seconds: formState.duration_seconds,
          movement_speed_ms: formState.movement_speed_ms,
          volatility: formState.volatility,
          direction: formState.direction,
          scheduled_start_at: formState.scheduled_start_at || null,
          scheduled_end_at: formState.scheduled_end_at || null,
        });
        if (res.error) {
          setFeedback({ type: 'error', message: res.error });
          return;
        }
        isFormDirtyRef.current = false;
        setFeedback({ type: 'success', message: 'Draft session configuration saved.' });
      } else if (activeSession && (activeSession.status === 'running' || activeSession.status === 'paused')) {
        const res = await controlMarketSessionInCloud(activeSession.id, 'update_live_controls', {
          direction: formState.direction,
          movement_speed_ms: formState.movement_speed_ms,
          volatility: formState.volatility,
          target_profit_offset: formState.target_profit_offset,
          target_loss_offset: formState.target_loss_offset,
          max_upward_movement: formState.max_upward_movement,
          max_downward_movement: formState.max_downward_movement,
        });
        if (res.error) {
          setFeedback({ type: 'error', message: res.error });
          return;
        }
        isFormDirtyRef.current = false;
        setFeedback({
          type: 'success',
          message: 'Live direction, speed, volatility, and movement limits updated cleanly without altering historical data.',
        });
      } else {
        const res = await updateMarketGlobalSettings({
          starting_price: formState.starting_price,
          target_profit_offset: formState.target_profit_offset,
          target_loss_offset: formState.target_loss_offset,
          max_upward_movement: formState.max_upward_movement,
          max_downward_movement: formState.max_downward_movement,
          duration_seconds: formState.duration_seconds,
          movement_speed_ms: formState.movement_speed_ms,
          volatility: formState.volatility,
          direction: formState.direction,
        });
        if (res.error) {
          setFeedback({ type: 'error', message: res.error });
          return;
        }
        isFormDirtyRef.current = false;
        setFeedback({ type: 'success', message: 'Global default market settings updated.' });
      }
      await loadAllMarketData(true);
    } catch (err: unknown) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setIsMutating(false);
    }
  };

  const handleToggleMarketEnabled = async () => {
    setIsMutating(true);
    setFeedback(null);
    try {
      const nextEnabled = !(snapshot?.settings_enabled ?? false);
      const res = await updateMarketGlobalSettings({ is_enabled: nextEnabled });
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
        return;
      }
      if (res.snapshot) setSnapshot(res.snapshot);
      setFeedback({
        type: 'success',
        message: nextEnabled
          ? 'Simulated market enabled globally for web & Android viewers.'
          : 'Simulated market disabled globally.',
      });
    } catch (err: unknown) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setIsMutating(false);
    }
  };

  const handleManualServerTick = async () => {
    if (!activeSession || activeSession.status !== 'running') return;
    setIsMutating(true);
    try {
      const res = await triggerServerMarketTick(activeSession.id, true);
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      } else if (res.snapshot) {
        setSnapshot(res.snapshot);
        await loadAllMarketData(true);
      }
    } catch (err: unknown) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setIsMutating(false);
    }
  };

  const inspectedSession = useMemo(() => {
    if (selectedHistorySessionId) {
      return sessions.find(s => s.id === selectedHistorySessionId) || activeSession;
    }
    return activeSession;
  }, [selectedHistorySessionId, sessions, activeSession]);

  const statusMeta = getStatusStyles(activeSession?.status);
  const plAmount = activeSession?.profit_loss_amount ?? 0;
  const plPercent = activeSession?.profit_loss_percent ?? 0;
  const isUp = plAmount >= 0;
  const isDraftOrScheduled =
    !activeSession || activeSession.status === 'draft' || activeSession.status === 'scheduled';
  const isStartedOrLocked =
    Boolean(activeSession) && activeSession!.status !== 'draft' && activeSession!.status !== 'scheduled';

  return (
    <div className="space-y-6">
      {/* Header & Top Action Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
              LIVE MARKET CONTROL
            </h2>
            <span className={`text-[11px] font-mono font-bold px-2 py-0.5 border rounded ${statusMeta.bg} ${statusMeta.color}`}>
              {statusMeta.label}
            </span>
          </div>
          <p className="text-xs text-slate-600 mt-1">
            Simulated market experience · Server-authoritative state synchronized via monotonic sequence numbers ·{' '}
            {isSuperAdmin ? 'Super Admin Control' : 'Authorized Sub Admin'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleToggleMarketEnabled}
            disabled={isMutating}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
              snapshot?.settings_enabled
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            <span>{snapshot?.settings_enabled ? 'Market Enabled' : 'Market Disabled'}</span>
          </button>

          <button
            onClick={() => {
              setNewDraft({
                ...DEFAULT_DRAFT,
                starting_price: formState.starting_price || 10000,
                current_price: formState.starting_price || 10000,
                target_profit_offset: formState.target_profit_offset,
                target_loss_offset: formState.target_loss_offset,
                max_upward_movement: formState.max_upward_movement,
                max_downward_movement: formState.max_downward_movement,
                duration_seconds: formState.duration_seconds,
                movement_speed_ms: formState.movement_speed_ms,
                volatility: formState.volatility,
                direction: formState.direction,
              });
              setShowCreateModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Market Session</span>
          </button>

          <button
            onClick={() => loadAllMarketData(false, true)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {/* Mandatory Simulated Market Notice */}
      <div className="bg-amber-50/80 border border-amber-200 rounded-xl px-4 py-3 flex items-start gap-3 text-xs text-amber-900">
        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <div>
          <span className="font-bold">Simulated Market Notice:</span>{' '}
          {snapshot?.disclaimer || SIMULATED_MARKET_DISCLAIMER}
        </div>
      </div>

      {migrationMissing && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-xs text-red-900 space-y-1">
          <p className="font-bold">Migration 16 Required in Supabase SQL Editor</p>
          <p>
            Run <code className="font-mono bg-red-100 px-1 rounded">supabase/migrations/20261214_16_live_market_control_system.sql</code>{' '}
            and deploy Edge Function <code className="font-mono bg-red-100 px-1 rounded">live-market-engine</code> to activate live database tables and RPCs.
          </p>
        </div>
      )}

      {feedback && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{feedback.message}</span>
          <button onClick={() => setFeedback(null)} className="text-slate-500 hover:text-slate-900 cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* 8-Metric Live Telemetry Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Current Price</p>
          <p className={`text-lg font-extrabold font-mono tabular-nums mt-1 ${isUp ? 'text-emerald-700' : 'text-red-700'}`}>
            {activeSession ? formatPrice(activeSession.current_price) : '—'}
          </p>
          <p className="text-[10px] font-mono text-slate-400 mt-0.5">
            Seq #{activeSession?.sequence_number ?? 0}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Starting Price</p>
          <p className="text-lg font-extrabold font-mono tabular-nums text-slate-900 mt-1">
            {activeSession ? formatPrice(activeSession.starting_price) : '—'}
          </p>
          <p className="text-[10px] font-mono text-slate-400 mt-0.5">Locked at start</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Profit / Loss</p>
          <p className={`text-lg font-extrabold font-mono tabular-nums mt-1 flex items-center gap-1 ${isUp ? 'text-emerald-700' : 'text-red-700'}`}>
            {isUp ? <ArrowUpRight className="w-4 h-4 shrink-0" /> : <ArrowDownRight className="w-4 h-4 shrink-0" />}
            <span>
              {plAmount >= 0 ? '+' : ''}
              {formatPrice(plAmount)}
            </span>
          </p>
          <p className={`text-[10px] font-mono tabular-nums mt-0.5 ${isUp ? 'text-emerald-600' : 'text-red-600'}`}>
            {plPercent >= 0 ? '+' : ''}
            {plPercent.toFixed(2)}%
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Direction</p>
          <p className="text-lg font-extrabold font-mono text-slate-900 mt-1 flex items-center gap-1">
            {activeSession?.direction === 'UP' && <TrendingUp className="w-4 h-4 text-emerald-600" />}
            {activeSession?.direction === 'DOWN' && <TrendingDown className="w-4 h-4 text-red-600" />}
            {activeSession?.direction === 'SIDEWAYS' && <Minus className="w-4 h-4 text-slate-500" />}
            {(!activeSession || activeSession.direction === 'AUTO') && <Zap className="w-4 h-4 text-blue-600" />}
            <span>{activeSession?.direction || 'AUTO'}</span>
          </p>
          <p className="text-[10px] font-mono text-slate-400 mt-0.5">
            Trend: {activeSession?.actual_trend || 'SIDEWAYS'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Movement Speed</p>
          <p className="text-lg font-extrabold font-mono tabular-nums text-slate-900 mt-1">
            {activeSession ? `${(activeSession.movement_speed_ms / 1000).toFixed(1)}s` : '—'}
          </p>
          <p className="text-[10px] font-mono text-slate-400 mt-0.5">
            Vol {activeSession?.volatility ?? '0.35'}x
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Remaining</p>
          <p className="text-lg font-extrabold font-mono tabular-nums text-slate-900 mt-1">
            {activeSession ? formatDurationClock(countdownSec) : '00:00'}
          </p>
          <p className="text-[10px] font-mono text-slate-400 mt-0.5">
            of {activeSession ? formatDurationClock(activeSession.duration_seconds) : '00:00'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Total Sessions</p>
          <p className="text-lg font-extrabold font-mono tabular-nums text-slate-900 mt-1">
            {snapshot?.total_sessions ?? sessions.length}
          </p>
          <p className="text-[10px] font-mono text-slate-400 mt-0.5">Recorded history</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Status</p>
          <p className={`text-sm font-extrabold font-mono uppercase mt-1.5 ${statusMeta.color}`}>
            {activeSession?.status || 'NONE'}
          </p>
          <p className="text-[10px] font-mono text-slate-400 mt-1 truncate">
            {activeSession?.session_code || 'No active session'}
          </p>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 pb-2">
        {(
          [
            { id: 'monitor', label: 'Live Monitor & Controls', icon: Activity },
            { id: 'sessions', label: `Previous Sessions (${sessions.length})`, icon: History },
            { id: 'audit', label: `Audit Trail (${eventsLog.length})`, icon: Lock },
            { id: 'contract', label: 'Android API Contract', icon: BookOpen },
          ] as const
        ).map(tab => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                active ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: LIVE MONITOR & CONTROLS */}
      {subTab === 'monitor' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left 8 Cols: Chart + Lifecycle Controls + APK User Preview */}
          <div className="xl:col-span-8 space-y-5">
            {/* Quick Lifecycle Action Strip */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {(activeSession?.status === 'draft' || activeSession?.status === 'scheduled') && (
                  <button
                    onClick={() => handleLifecycleAction('start')}
                    disabled={isMutating}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Start Market</span>
                  </button>
                )}

                {activeSession?.status === 'running' && (
                  <button
                    onClick={() => handleLifecycleAction('pause')}
                    disabled={isMutating}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    <span>Pause Market</span>
                  </button>
                )}

                {activeSession?.status === 'paused' && (
                  <button
                    onClick={() => handleLifecycleAction('resume')}
                    disabled={isMutating}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Resume From {formatPrice(activeSession.current_price)}</span>
                  </button>
                )}

                {(activeSession?.status === 'running' || activeSession?.status === 'paused') && (
                  <button
                    onClick={() => handleLifecycleAction('stop')}
                    disabled={isMutating}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>Stop Market</span>
                  </button>
                )}

                {activeSession && (
                  <button
                    onClick={() => handleLifecycleAction('restart')}
                    disabled={isMutating}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restart New Session</span>
                  </button>
                )}

                {activeSession?.status === 'running' && (
                  <button
                    onClick={handleManualServerTick}
                    disabled={isMutating}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>Force Server Tick</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-slate-500">Points:</span>
                {[30, 100, 300].map(win => (
                  <button
                    key={win}
                    onClick={() => setChartWindow(win)}
                    className={`px-2 py-1 rounded font-mono text-[11px] font-bold cursor-pointer ${
                      chartWindow === win ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {win === 300 ? 'All' : `Last ${win}`}
                  </button>
                ))}
              </div>
            </div>

            {/* Chart Surface */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {inspectedSession ? inspectedSession.title : 'Live Price Trajectory'}{' '}
                    {selectedHistorySessionId && (
                      <span className="text-xs font-mono text-blue-600">(Historical Inspection)</span>
                    )}
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {inspectedSession
                      ? `Bounds [${formatPrice(inspectedSession.min_allowed_price)} – ${formatPrice(inspectedSession.max_allowed_price)}] · High ${formatPrice(inspectedSession.high_price)} · Low ${formatPrice(inspectedSession.low_price)}`
                      : 'No session selected'}
                  </p>
                </div>
                {selectedHistorySessionId && (
                  <button
                    onClick={() => {
                      setSelectedHistorySessionId(null);
                      loadAllMarketData(true);
                    }}
                    className="text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
                  >
                    Return to Live Session
                  </button>
                )}
              </div>

              <LiveMarketChart session={inspectedSession} points={priceHistory} windowSize={chartWindow} />
            </div>

            {/* User-Facing APK Preview Card */}
            <div className="bg-slate-900 text-white border border-slate-800 rounded-xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
                  <Smartphone className="w-4 h-4 text-emerald-400" />
                  <span>User-Facing Android Display Preview</span>
                </div>
                <span className="text-[11px] font-mono text-amber-300">
                  Simulated Market · Read-Only Sync
                </span>
              </div>

              {activeSession ? (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 pt-4">
                  <div>
                    <p className="text-[11px] text-slate-400">Live Price</p>
                    <p className={`text-xl font-extrabold font-mono tabular-nums mt-0.5 ${isUp ? 'text-emerald-400' : 'text-red-400'}`}>
                      {formatPrice(activeSession.current_price)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-400">Movement</p>
                    <p className={`text-sm font-bold font-mono tabular-nums mt-1 ${isUp ? 'text-emerald-400' : 'text-red-400'}`}>
                      {isUp ? '▲' : '▼'} {plAmount >= 0 ? '+' : ''}
                      {formatPrice(plAmount)} ({plPercent >= 0 ? '+' : ''}
                      {plPercent.toFixed(2)}%)
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-400">Duration Left</p>
                    <p className="text-sm font-bold font-mono tabular-nums text-white mt-1">
                      {formatDurationClock(countdownSec)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-400">Status</p>
                    <p className="text-sm font-bold font-mono text-slate-100 uppercase mt-1">
                      {snapshot?.market_enabled ? activeSession.status : 'DISABLED'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-400">Last Updated</p>
                    <p className="text-xs font-mono tabular-nums text-slate-300 mt-1">
                      {formatSafeClockTime(activeSession.last_tick_at || activeSession.updated_at)}
                    </p>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-400 pt-4">
                  No active session broadcast to APK clients yet.
                </p>
              )}
            </div>
          </div>

          {/* Right 4 Cols: Configuration & Dynamic Direction Controls */}
          <div className="xl:col-span-4">
            <form
              onSubmit={handleSaveSessionConfig}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <Settings2 className="w-4 h-4 text-slate-700" />
                  <h3 className="text-sm font-bold text-slate-900">
                    {isDraftOrScheduled ? 'Session Parameters (Pre-Start)' : 'Live Market Controls'}
                  </h3>
                </div>
                {isStartedOrLocked && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-500">
                    <Lock className="w-3 h-3" /> History Locked
                  </span>
                )}
              </div>

              {isStartedOrLocked && (
                <p className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  Starting price, start timestamp, and historical price points are locked for running/completed sessions. Direction, speed, volatility, and bounds update live cleanly.
                </p>
              )}

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1.5">
                  Market Direction
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  {DIRECTION_OPTIONS.map(opt => {
                    const selected = formState.direction === opt.value;
                    return (
                      <button
                        type="button"
                        key={opt.value}
                        onClick={() => updateFormField('direction', opt.value)}
                        className={`py-2 px-1 text-xs font-extrabold font-mono rounded-lg border cursor-pointer transition-colors ${
                          selected
                            ? opt.value === 'UP'
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : opt.value === 'DOWN'
                                ? 'bg-red-600 text-white border-red-600'
                                : 'bg-blue-600 text-white border-blue-600'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                        title={opt.hint}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Starting Price
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    disabled={isStartedOrLocked}
                    value={formState.starting_price}
                    onChange={e =>
                      updateFormField('starting_price', Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)
                    }
                    className="w-full px-3 py-2 text-xs font-mono bg-white disabled:bg-slate-100 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Current Price
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    disabled={isStartedOrLocked}
                    value={formState.current_price ?? formState.starting_price}
                    onChange={e =>
                      updateFormField('current_price', Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)
                    }
                    className="w-full px-3 py-2 text-xs font-mono bg-white disabled:bg-slate-100 border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Target Profit (+Offset)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={formState.target_profit_offset}
                    onChange={e =>
                      updateFormField('target_profit_offset', Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)
                    }
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Target Loss (-Offset)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={formState.target_loss_offset}
                    onChange={e =>
                      updateFormField('target_loss_offset', Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)
                    }
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Max Upward Limit (+)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={formState.max_upward_movement}
                    onChange={e =>
                      updateFormField('max_upward_movement', Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)
                    }
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Max Downward Limit (-)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={formState.max_downward_movement}
                    onChange={e =>
                      updateFormField('max_downward_movement', Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)
                    }
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Duration (min)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="10080"
                    disabled={isStartedOrLocked}
                    value={Math.max(1, Math.round(formState.duration_seconds / 60))}
                    onChange={e => {
                      const mins = Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 1;
                      updateFormField('duration_seconds', Math.max(30, Math.round(mins * 60)));
                    }}
                    className="w-full px-2.5 py-2 text-xs font-mono bg-white disabled:bg-slate-100 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Speed (ms)
                  </label>
                  <input
                    type="number"
                    step="250"
                    min="500"
                    max="60000"
                    value={formState.movement_speed_ms}
                    onChange={e =>
                      updateFormField('movement_speed_ms', Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 500)
                    }
                    className="w-full px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Volatility
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    min="0.01"
                    max="5"
                    value={formState.volatility}
                    onChange={e =>
                      updateFormField('volatility', Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0.01)
                    }
                    className="w-full px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              {isDraftOrScheduled && (
                <div className="grid grid-cols-1 gap-2.5 pt-1">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Scheduled Start Time (Optional)
                    </label>
                    <input
                      type="datetime-local"
                      value={formatIsoForDateTimeLocal(formState.scheduled_start_at)}
                      onChange={e =>
                        updateFormField('scheduled_start_at', parseDateTimeLocalToIso(e.target.value))
                      }
                      className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Scheduled End Time (Optional)
                    </label>
                    <input
                      type="datetime-local"
                      value={formatIsoForDateTimeLocal(formState.scheduled_end_at)}
                      onChange={e =>
                        updateFormField('scheduled_end_at', parseDateTimeLocalToIso(e.target.value))
                      }
                      className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={isMutating}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                <span>
                  {activeSession?.status === 'running' || activeSession?.status === 'paused'
                    ? 'Apply Live Control Update'
                    : activeSession?.status === 'draft' || activeSession?.status === 'scheduled'
                      ? 'Save Draft Session'
                      : 'Save Global Default Settings'}
                </span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 2: PREVIOUS SESSIONS */}
      {subTab === 'sessions' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Market Sessions History</h3>
            <span className="text-xs text-slate-500">Click any session to inspect its chart</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-bold">Session Code</th>
                  <th className="px-4 py-2.5 font-bold">Status</th>
                  <th className="px-4 py-2.5 font-bold text-right">Start Price</th>
                  <th className="px-4 py-2.5 font-bold text-right">Final / Current</th>
                  <th className="px-4 py-2.5 font-bold text-right">P&amp;L</th>
                  <th className="px-4 py-2.5 font-bold">Direction</th>
                  <th className="px-4 py-2.5 font-bold text-right">Ticks</th>
                  <th className="px-4 py-2.5 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sessions.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      No market sessions recorded yet. Create your first session above.
                    </td>
                  </tr>
                ) : (
                  sessions.map(s => {
                    const st = getStatusStyles(s.status);
                    const up = s.profit_loss_amount >= 0;
                    return (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                          <div>{s.session_code}</div>
                          <div className="text-[10px] font-sans text-slate-500">{s.title}</div>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className={`text-[10px] font-mono font-bold px-2 py-0.5 border rounded ${st.bg} ${st.color}`}>
                            {s.status.toUpperCase()}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {formatPrice(s.starting_price)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums font-bold">
                          {formatPrice(s.current_price)}
                        </td>
                        <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-bold ${up ? 'text-emerald-700' : 'text-red-700'}`}>
                          {up ? '+' : ''}
                          {formatPrice(s.profit_loss_amount)} ({up ? '+' : ''}
                          {s.profit_loss_percent.toFixed(2)}%)
                        </td>
                        <td className="px-4 py-2.5 font-mono">{s.direction}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          #{s.sequence_number}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            onClick={() => {
                              setSelectedHistorySessionId(s.id);
                              setSubTab('monitor');
                            }}
                            className="px-2.5 py-1 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded cursor-pointer"
                          >
                            View Chart
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: IMMUTABLE AUDIT TRAIL */}
      {subTab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-bold text-slate-900">Market Control Audit Trail</h3>
            <p className="text-xs text-slate-500">
              Append-only ledger of all Admin setting changes, starts, pauses, resumes, and stops.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-bold">Timestamp</th>
                  <th className="px-4 py-2.5 font-bold">Event</th>
                  <th className="px-4 py-2.5 font-bold">Actor</th>
                  <th className="px-4 py-2.5 font-bold">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {eventsLog.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                      No market audit events recorded yet.
                    </td>
                  </tr>
                ) : (
                  eventsLog.map(ev => (
                    <tr key={ev.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono text-slate-500 whitespace-nowrap">
                        {new Date(ev.created_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 font-mono font-bold text-slate-800">
                        {ev.event_type}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-700">
                        {ev.actor_email} ({ev.actor_role})
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{ev.summary}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: ANDROID API CONTRACT */}
      {subTab === 'contract' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Android APK Read-Only Market API Contract
              </h3>
              <p className="text-xs text-slate-500">
                Full specification in <code className="font-mono">docs/ANDROID_LIVE_MARKET_CONTRACT.md</code>. All Android clients receive synchronized server state.
              </p>
            </div>
            <button
              onClick={() => {
                navigator.clipboard
                  ?.writeText(
                    `RPC 1: POST /rest/v1/rpc/get_live_market_state\nRPC 2: POST /rest/v1/rpc/get_live_market_history { "p_session_id": null, "p_limit": 200 }\nEdge: GET /functions/v1/live-market-engine?action=state\nRealtime Tables: public.market_sessions, public.market_price_history`
                  )
                  .catch(() => {});
                setCopiedContract(true);
                setTimeout(() => setCopiedContract(false), 2000);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              {copiedContract ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedContract ? 'Copied' : 'Copy Endpoints'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="border border-slate-200 rounded-lg p-3.5">
              <p className="font-mono font-bold text-slate-900">1. get_live_market_state</p>
              <p className="text-slate-600 mt-1">
                Returns active simulated session price, profit/loss, direction, remaining duration, status, sequence_number, and server_time.
              </p>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <p className="font-mono font-bold text-slate-900">2. get_live_market_history</p>
              <p className="text-slate-600 mt-1">
                Returns strictly ascending price ticks (sequence_number, price, delta, pct_change, recorded_at) for line chart rendering.
              </p>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <p className="font-mono font-bold text-slate-900">3. Supabase Realtime</p>
              <p className="text-slate-600 mt-1">
                Subscribe to <code className="font-mono">market_sessions</code> &amp; <code className="font-mono">market_price_history</code> and drop stale updates where <code className="font-mono">seq &lt; currentSeq</code>.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Create New Session Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateSession}
            className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-extrabold text-slate-900">
                Create Simulated Market Session
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-xs font-bold text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                Close
              </button>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Session Title</label>
              <input
                type="text"
                required
                value={newDraft.title}
                onChange={e => setNewDraft(p => ({ ...p, title: e.target.value }))}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Starting Price</label>
                <input
                  type="number"
                  step="0.01"
                  min="1"
                  required
                  value={newDraft.starting_price}
                  onChange={e =>
                    setNewDraft(p => ({
                      ...p,
                      starting_price: Number(e.target.value),
                      current_price: Number(e.target.value),
                    }))
                  }
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Initial Direction</label>
                <select
                  value={newDraft.direction}
                  onChange={e =>
                    setNewDraft(p => ({ ...p, direction: e.target.value as MarketDirection }))
                  }
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                >
                  <option value="AUTO">AUTO</option>
                  <option value="UP">UP</option>
                  <option value="DOWN">DOWN</option>
                  <option value="SIDEWAYS">SIDEWAYS</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Target Profit (+)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={newDraft.target_profit_offset}
                  onChange={e =>
                    setNewDraft(p => ({ ...p, target_profit_offset: Number(e.target.value) }))
                  }
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Target Loss (-)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={newDraft.target_loss_offset}
                  onChange={e =>
                    setNewDraft(p => ({ ...p, target_loss_offset: Number(e.target.value) }))
                  }
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Max Upward Move</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={newDraft.max_upward_movement}
                  onChange={e =>
                    setNewDraft(p => ({ ...p, max_upward_movement: Number(e.target.value) }))
                  }
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Max Downward Move</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={newDraft.max_downward_movement}
                  onChange={e =>
                    setNewDraft(p => ({ ...p, max_downward_movement: Number(e.target.value) }))
                  }
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Duration (min)</label>
                <input
                  type="number"
                  min="1"
                  max="10080"
                  required
                  value={Math.max(1, Math.round(newDraft.duration_seconds / 60))}
                  onChange={e =>
                    setNewDraft(p => ({
                      ...p,
                      duration_seconds: Math.max(30, Number(e.target.value) * 60),
                    }))
                  }
                  className="w-full px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Speed (ms)</label>
                <input
                  type="number"
                  min="500"
                  max="60000"
                  step="250"
                  required
                  value={newDraft.movement_speed_ms}
                  onChange={e =>
                    setNewDraft(p => ({ ...p, movement_speed_ms: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Volatility</label>
                <input
                  type="number"
                  min="0.01"
                  max="5"
                  step="0.05"
                  required
                  value={newDraft.volatility}
                  onChange={e => setNewDraft(p => ({ ...p, volatility: Number(e.target.value) }))}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(newDraft.start_immediately)}
                onChange={e =>
                  setNewDraft(p => ({ ...p, start_immediately: e.target.checked }))
                }
              />
              <span>Start market immediately upon creation</span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isMutating}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-60"
              >
                <Clock className="w-3.5 h-3.5" />
                <span>{newDraft.start_immediately ? 'Create & Start' : 'Create Draft'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
