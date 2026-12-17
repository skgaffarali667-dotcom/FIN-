import { getSupabase, getSupabaseConfig, normalizeSupabaseUrl } from './supabase';
import { requireAdminPermission } from './authService';
import {
  LiveMarketSnapshot,
  MarketDirection,
  MarketEvent,
  MarketPricePoint,
  MarketSession,
  MarketSessionStatus,
  MarketSettings,
  MarketTrend,
} from '../types/finvoyage';

export const SIMULATED_MARKET_DISCLAIMER =
  'Simulated market experience for FINVOYAGE. Not a real stock exchange, brokerage, or investment guarantee.';

export interface MarketConfigDraft {
  title?: string;
  is_enabled?: boolean;
  starting_price: number;
  current_price?: number;
  target_profit_offset: number;
  target_loss_offset: number;
  max_upward_movement: number;
  max_downward_movement: number;
  duration_seconds: number;
  movement_speed_ms: number;
  volatility: number;
  direction: MarketDirection;
  scheduled_start_at?: string | null;
  scheduled_end_at?: string | null;
  start_immediately?: boolean;
}

function toFiniteNumber(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function isLiveMarketMigrationMissingError(errorMessage?: string | null): boolean {
  if (!errorMessage) return false;
  return /does not exist|PGRST202|PGRST205|42P01|Could not find|schema cache|not deployed|Migration 16/i.test(
    errorMessage
  );
}

/**
 * Formats an ISO timestamp for <input type="datetime-local"> in the user's local timezone.
 * Returns '' safely when missing or invalid instead of throwing or shifting UTC.
 */
export function formatIsoForDateTimeLocal(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Parses a <input type="datetime-local"> value into an ISO UTC string without ever throwing RangeError.
 */
export function parseDateTimeLocalToIso(localValue: string | null | undefined): string | null {
  if (!localValue) return null;
  const trimmed = localValue.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function formatSafeClockTime(
  iso: string | null | undefined,
  options?: Intl.DateTimeFormatOptions
): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], options);
}

export function normalizeDirection(raw: unknown): MarketDirection {
  const upper = String(raw || 'AUTO').trim().toUpperCase();
  if (upper === 'UP' || upper === 'DOWN' || upper === 'SIDEWAYS' || upper === 'AUTO') {
    return upper;
  }
  return 'AUTO';
}

export function normalizeTrend(raw: unknown): MarketTrend {
  const upper = String(raw || 'SIDEWAYS').trim().toUpperCase();
  if (upper === 'UP' || upper === 'DOWN' || upper === 'SIDEWAYS') {
    return upper;
  }
  return 'SIDEWAYS';
}

export function normalizeSessionStatus(raw: unknown): MarketSessionStatus {
  const lower = String(raw || 'draft').trim().toLowerCase();
  if (
    lower === 'draft' ||
    lower === 'scheduled' ||
    lower === 'running' ||
    lower === 'paused' ||
    lower === 'stopped' ||
    lower === 'completed'
  ) {
    return lower;
  }
  return 'draft';
}

export function normalizeMarketSession(row: Record<string, unknown> | null | undefined): MarketSession | null {
  if (!row || typeof row !== 'object' || !row.id) return null;
  const startPrice = Math.max(1, toFiniteNumber(row.starting_price, 10000));
  const currentPrice = Math.max(1, toFiniteNumber(row.current_price, startPrice));
  const maxUp = Math.max(0, toFiniteNumber(row.max_upward_movement, 800));
  const maxDown = Math.max(0, toFiniteNumber(row.max_downward_movement, 600));
  const targetProfit = Math.max(0, toFiniteNumber(row.target_profit_offset, 500));
  const targetLoss = Math.max(0, toFiniteNumber(row.target_loss_offset, 300));
  const durationSec = Math.max(30, Math.round(toFiniteNumber(row.duration_seconds, 1800)));
  const elapsedSec = Math.max(0, Math.round(toFiniteNumber(row.elapsed_active_seconds, 0)));
  const plAmount = Number((currentPrice - startPrice).toFixed(2));
  const plPct = startPrice > 0 ? Number((((currentPrice - startPrice) / startPrice) * 100).toFixed(4)) : 0;

  return {
    id: String(row.id),
    session_code: String(row.session_code || ''),
    title: String(row.title || 'FINVOYAGE Simulated Market Session'),
    status: normalizeSessionStatus(row.status),
    is_enabled: row.is_enabled !== false,
    is_simulated: true,
    starting_price: startPrice,
    current_price: currentPrice,
    high_price: Math.max(currentPrice, toFiniteNumber(row.high_price, currentPrice)),
    low_price: Math.min(currentPrice, toFiniteNumber(row.low_price, currentPrice)),
    profit_loss_amount: toFiniteNumber(row.profit_loss_amount, plAmount),
    profit_loss_percent: toFiniteNumber(row.profit_loss_percent, plPct),
    target_profit_offset: targetProfit,
    target_loss_offset: targetLoss,
    max_upward_movement: maxUp,
    max_downward_movement: maxDown,
    min_allowed_price: toFiniteNumber(row.min_allowed_price, Math.max(1, Number((startPrice - maxDown).toFixed(2)))),
    max_allowed_price: toFiniteNumber(row.max_allowed_price, Number((startPrice + maxUp).toFixed(2))),
    target_profit_price: toFiniteNumber(row.target_profit_price, Number((startPrice + targetProfit).toFixed(2))),
    target_loss_price: toFiniteNumber(row.target_loss_price, Math.max(1, Number((startPrice - targetLoss).toFixed(2)))),
    duration_seconds: durationSec,
    elapsed_active_seconds: elapsedSec,
    remaining_seconds: Math.max(
      0,
      Math.round(toFiniteNumber(row.remaining_seconds, Math.max(0, durationSec - elapsedSec)))
    ),
    movement_speed_ms: Math.min(60000, Math.max(500, Math.round(toFiniteNumber(row.movement_speed_ms, 2000)))),
    volatility: Math.min(5, Math.max(0.01, toFiniteNumber(row.volatility, 0.35))),
    direction: normalizeDirection(row.direction),
    actual_trend: normalizeTrend(row.actual_trend),
    scheduled_start_at: row.scheduled_start_at ? String(row.scheduled_start_at) : null,
    scheduled_end_at: row.scheduled_end_at ? String(row.scheduled_end_at) : null,
    started_at: row.started_at ? String(row.started_at) : null,
    paused_at: row.paused_at ? String(row.paused_at) : null,
    ended_at: row.ended_at ? String(row.ended_at) : null,
    last_tick_at: row.last_tick_at ? String(row.last_tick_at) : null,
    sequence_number: Math.max(0, Math.round(toFiniteNumber(row.sequence_number, 0))),
    disclaimer: String(row.disclaimer || row.disclaimer_text || SIMULATED_MARKET_DISCLAIMER),
    created_at: String(row.created_at || new Date().toISOString()),
    updated_at: String(row.updated_at || new Date().toISOString()),
  };
}

export function normalizeMarketState(raw: unknown): LiveMarketSnapshot {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawSettings =
    obj.default_settings && typeof obj.default_settings === 'object'
      ? (obj.default_settings as Record<string, unknown>)
      : null;

  return {
    is_simulated: true,
    disclaimer: String(obj.disclaimer || SIMULATED_MARKET_DISCLAIMER),
    market_enabled: Boolean(obj.market_enabled),
    settings_enabled: Boolean(obj.settings_enabled),
    total_sessions: Math.max(0, Math.round(toFiniteNumber(obj.total_sessions, 0))),
    server_time: String(obj.server_time || new Date().toISOString()),
    default_settings: rawSettings
      ? {
          is_enabled: Boolean(rawSettings.is_enabled),
          starting_price: Math.max(1, toFiniteNumber(rawSettings.starting_price, 10000)),
          target_profit_offset: Math.max(0, toFiniteNumber(rawSettings.target_profit_offset, 500)),
          target_loss_offset: Math.max(0, toFiniteNumber(rawSettings.target_loss_offset, 300)),
          max_upward_movement: Math.max(0, toFiniteNumber(rawSettings.max_upward_movement, 800)),
          max_downward_movement: Math.max(0, toFiniteNumber(rawSettings.max_downward_movement, 600)),
          duration_seconds: Math.max(30, Math.round(toFiniteNumber(rawSettings.duration_seconds, 1800))),
          movement_speed_ms: Math.max(500, Math.round(toFiniteNumber(rawSettings.movement_speed_ms, 2000))),
          volatility: Math.max(0.01, toFiniteNumber(rawSettings.volatility, 0.35)),
          direction: normalizeDirection(rawSettings.direction),
          updated_at: String(rawSettings.updated_at || new Date().toISOString()),
        }
      : null,
    session: normalizeMarketSession(obj.session as Record<string, unknown> | null),
  };
}

/**
 * Monotonic sequence + server timestamp stale-update guard.
 * Prevents delayed network responses or out-of-order Realtime packets from
 * rolling back the visible price or sequence number.
 */
export function shouldApplyMarketUpdate(
  current: MarketSession | null,
  incoming: MarketSession | null
): boolean {
  if (!incoming) return false;
  if (!current) return true;
  if (incoming.id !== current.id) {
    // Allow switching when a newer session takes priority
    return new Date(incoming.created_at).getTime() >= new Date(current.created_at).getTime();
  }
  if (incoming.sequence_number < current.sequence_number) {
    return false;
  }
  if (incoming.sequence_number === current.sequence_number) {
    const incomingUpdated = new Date(incoming.updated_at).getTime();
    const currentUpdated = new Date(current.updated_at).getTime();
    if (Number.isFinite(incomingUpdated) && Number.isFinite(currentUpdated) && incomingUpdated < currentUpdated) {
      return false;
    }
  }
  return true;
}

export function validateMarketDraftConfig(draft: MarketConfigDraft): string | null {
  if (!Number.isFinite(draft.starting_price) || draft.starting_price <= 0) {
    return 'Starting price must be greater than 0.';
  }
  if (
    !Number.isFinite(draft.max_upward_movement) ||
    !Number.isFinite(draft.max_downward_movement) ||
    draft.max_upward_movement < 0 ||
    draft.max_downward_movement < 0
  ) {
    return 'Maximum upward and downward movement bounds cannot be negative.';
  }
  if (
    !Number.isFinite(draft.target_profit_offset) ||
    !Number.isFinite(draft.target_loss_offset) ||
    draft.target_profit_offset < 0 ||
    draft.target_loss_offset < 0
  ) {
    return 'Target profit and target loss offsets cannot be negative.';
  }
  if (draft.target_profit_offset > draft.max_upward_movement) {
    return 'Target Profit offset cannot exceed Maximum Upward Movement bound.';
  }
  if (draft.target_loss_offset > draft.max_downward_movement) {
    return 'Target Loss offset cannot exceed Maximum Downward Movement bound.';
  }
  const minAllowed = Math.max(1, draft.starting_price - draft.max_downward_movement);
  const maxAllowed = draft.starting_price + draft.max_upward_movement;
  if (draft.current_price !== undefined) {
    if (!Number.isFinite(draft.current_price) || draft.current_price < minAllowed || draft.current_price > maxAllowed) {
      return `Current price must stay between ${minAllowed.toFixed(2)} and ${maxAllowed.toFixed(2)}.`;
    }
  }
  if (!Number.isFinite(draft.duration_seconds) || draft.duration_seconds < 30 || draft.duration_seconds > 604800) {
    return 'Market duration must be between 30 seconds and 7 days (604,800s).';
  }
  if (!Number.isFinite(draft.movement_speed_ms) || draft.movement_speed_ms < 500 || draft.movement_speed_ms > 60000) {
    return 'Movement speed interval must be between 500ms and 60,000ms.';
  }
  if (!Number.isFinite(draft.volatility) || draft.volatility < 0.01 || draft.volatility > 5) {
    return 'Volatility must be between 0.01 and 5.00.';
  }
  return null;
}

let cachedMarketOpenApi: {
  fetchedAt: number;
  url: string;
  ok: boolean;
  tables: Set<string>;
  rpcs: Set<string>;
} | null = null;

async function inspectMarketOpenApi(forceRefresh = false): Promise<{
  ok: boolean;
  tables: Set<string>;
  rpcs: Set<string>;
}> {
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    return { ok: false, tables: new Set(), rpcs: new Set() };
  }

  if (
    !forceRefresh &&
    cachedMarketOpenApi &&
    cachedMarketOpenApi.url === config.url &&
    Date.now() - cachedMarketOpenApi.fetchedAt < 30000
  ) {
    return {
      ok: cachedMarketOpenApi.ok,
      tables: cachedMarketOpenApi.tables,
      rpcs: cachedMarketOpenApi.rpcs,
    };
  }

  try {
    const baseUrl = normalizeSupabaseUrl(config.url);
    const supabase = getSupabase();
    let bearer = config.anonKey;
    if (supabase) {
      try {
        const { data } = await supabase.auth.getSession();
        if (data.session?.access_token) {
          bearer = data.session.access_token;
        }
      } catch {
        // fallback anon
      }
    }

    const res = await fetch(`${baseUrl}/rest/v1/`, {
      method: 'GET',
      headers: {
        apikey: config.anonKey,
        Authorization: `Bearer ${bearer}`,
        Accept: 'application/openapi+json, application/json',
      },
    });
    if (!res.ok) {
      return { ok: false, tables: new Set(), rpcs: new Set() };
    }
    const spec = (await res.json()) as {
      definitions?: Record<string, unknown>;
      components?: { schemas?: Record<string, unknown> };
      paths?: Record<string, unknown>;
    };
    const definitions = spec?.definitions || spec?.components?.schemas || {};
    const tables = new Set(Object.keys(definitions));
    const rawPaths = spec?.paths && typeof spec.paths === 'object' ? Object.keys(spec.paths) : [];
    const rpcs = new Set(
      rawPaths
        .filter(p => p.startsWith('/rpc/'))
        .map(p => p.slice('/rpc/'.length).trim())
        .filter(Boolean)
    );
    cachedMarketOpenApi = {
      fetchedAt: Date.now(),
      url: config.url,
      ok: true,
      tables,
      rpcs,
    };
    return { ok: true, tables, rpcs };
  } catch {
    return { ok: false, tables: new Set(), rpcs: new Set() };
  }
}

export async function checkLiveMarketSchemaReady(forceRefresh = false): Promise<{
  ready: boolean;
  hasSessionsTable: boolean;
  hasHistoryTable: boolean;
  reason?: string;
}> {
  const full = await inspectMarketOpenApi(forceRefresh);
  if (!full.ok) {
    return {
      ready: true,
      hasSessionsTable: true,
      hasHistoryTable: true,
    };
  }
  const hasSessionsTable = full.tables.has('market_sessions');
  const hasHistoryTable = full.tables.has('market_price_history');
  const hasStateRpc = full.rpcs.has('get_live_market_state');
  if (!hasSessionsTable || !hasStateRpc) {
    return {
      ready: false,
      hasSessionsTable,
      hasHistoryTable,
      reason: 'PGRST205: Live Market Control tables/RPCs are not found in schema cache. Run Migration 16 in Supabase SQL Editor.',
    };
  }
  return {
    ready: true,
    hasSessionsTable,
    hasHistoryTable,
  };
}

function getEdgeFunctionUrl(): string | null {
  const cfg = getSupabaseConfig();
  if (!cfg.url) return null;
  return `${normalizeSupabaseUrl(cfg.url)}/functions/v1/live-market-engine`;
}

async function callMarketEngineEdge(
  body: Record<string, unknown>,
  accessToken?: string
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string; notDeployed?: boolean }> {
  const endpoint = getEdgeFunctionUrl();
  const cfg = getSupabaseConfig();
  if (!endpoint || !cfg.anonKey) {
    return { ok: false, error: 'Supabase configuration is incomplete.', notDeployed: true };
  }
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${accessToken || cfg.anonKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      if (res.status === 404) {
        return { ok: false, error: 'live-market-engine Edge Function not deployed yet.', notDeployed: true };
      }
      return { ok: false, error: String(parsed.error || `Market engine error (${res.status})`) };
    }
    return { ok: true, data: parsed };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      notDeployed: true,
    };
  }
}

export async function fetchLiveMarketState(forceSchemaRefresh = false): Promise<{
  snapshot: LiveMarketSnapshot | null;
  error: string | null;
  migrationMissing?: boolean;
}> {
  const supabase = getSupabase();
  if (!supabase) {
    return { snapshot: null, error: 'Supabase client is not configured.' };
  }

  const schema = await inspectMarketOpenApi(forceSchemaRefresh);
  if (schema.ok && !schema.rpcs.has('get_live_market_state')) {
    return {
      snapshot: null,
      error: 'PGRST202: Could not find get_live_market_state in schema cache. Run Migration 16 in Supabase SQL Editor.',
      migrationMissing: true,
    };
  }

  const { data, error } = await supabase.rpc('get_live_market_state');
  if (!error && data) {
    return { snapshot: normalizeMarketState(data), error: null };
  }

  if (error && isLiveMarketMigrationMissingError(error.message)) {
    return { snapshot: null, error: error.message, migrationMissing: true };
  }

  // Fallback to Edge Function if RPC schema cache is cold
  const edgeRes = await callMarketEngineEdge({ action: 'state' });
  if (edgeRes.ok && edgeRes.data) {
    return { snapshot: normalizeMarketState(edgeRes.data), error: null };
  }

  const errMsg = error?.message || edgeRes.error || 'Unable to load live market state.';
  return {
    snapshot: null,
    error: errMsg,
    migrationMissing: isLiveMarketMigrationMissingError(errMsg),
  };
}

export async function fetchLiveMarketHistory(
  sessionId?: string | null,
  limit = 200
): Promise<{ points: MarketPricePoint[]; error: string | null }> {
  const supabase = getSupabase();
  if (!supabase) {
    return { points: [], error: 'Supabase client is not configured.' };
  }

  const schema = await inspectMarketOpenApi(false);
  if (schema.ok && !schema.rpcs.has('get_live_market_history')) {
    return { points: [], error: 'PGRST202: Could not find get_live_market_history in schema cache.' };
  }

  const { data, error } = await supabase.rpc('get_live_market_history', {
    p_session_id: sessionId || null,
    p_limit: limit,
  });

  if (error) {
    return { points: [], error: error.message };
  }

  const rows = Array.isArray(data) ? data : [];
  const normalized: MarketPricePoint[] = rows.map((r: Record<string, unknown>) => ({
    session_id: String(r.session_id || ''),
    sequence_number: Math.max(0, Math.round(toFiniteNumber(r.sequence_number, 0))),
    price: toFiniteNumber(r.price, 0),
    delta: toFiniteNumber(r.delta, 0),
    pct_change: toFiniteNumber(r.pct_change, 0),
    direction: normalizeDirection(r.direction),
    actual_trend: normalizeTrend(r.actual_trend),
    recorded_at: String(r.recorded_at || new Date().toISOString()),
    is_simulated: true,
  }));

  return { points: normalized, error: null };
}

export async function fetchMarketSessionsList(limit = 30): Promise<{
  sessions: MarketSession[];
  error: string | null;
}> {
  const supabase = getSupabase();
  if (!supabase) {
    return { sessions: [], error: 'Supabase client is not configured.' };
  }

  const schema = await inspectMarketOpenApi(false);
  if (schema.ok && !schema.tables.has('market_sessions')) {
    return {
      sessions: [],
      error: 'PGRST205: Could not find public.market_sessions in schema cache.',
    };
  }

  const { data, error } = await supabase
    .from('market_sessions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    return { sessions: [], error: error.message };
  }

  const sessions = (Array.isArray(data) ? data : [])
    .map(row => normalizeMarketSession(row as Record<string, unknown>))
    .filter((s): s is MarketSession => s !== null);

  return { sessions, error: null };
}

export async function fetchMarketEventsLog(limit = 50): Promise<{
  events: MarketEvent[];
  error: string | null;
}> {
  requireAdminPermission('market_control');
  const supabase = getSupabase();
  if (!supabase) {
    return { events: [], error: 'Supabase client is not configured.' };
  }

  const schema = await inspectMarketOpenApi(false);
  if (schema.ok && !schema.tables.has('market_events')) {
    return {
      events: [],
      error: 'PGRST205: Could not find public.market_events in schema cache.',
    };
  }

  const { data, error } = await supabase
    .from('market_events')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    return { events: [], error: error.message };
  }

  return {
    events: (Array.isArray(data) ? data : []) as MarketEvent[],
    error: null,
  };
}

export async function updateMarketGlobalSettings(
  settings: Partial<MarketSettings>
): Promise<{ snapshot: LiveMarketSnapshot | null; error: string | null }> {
  requireAdminPermission('market_control');
  const supabase = getSupabase();
  if (!supabase) return { snapshot: null, error: 'Supabase client is not configured.' };

  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;

  const { data, error } = await supabase.rpc('admin_update_market_settings', {
    p_settings: settings,
  });

  if (!error && data) {
    return { snapshot: normalizeMarketState(data), error: null };
  }

  if (token) {
    const edgeRes = await callMarketEngineEdge({ action: 'update_settings', settings }, token);
    if (edgeRes.ok && edgeRes.data?.state) {
      return { snapshot: normalizeMarketState(edgeRes.data.state), error: null };
    }
    return { snapshot: null, error: edgeRes.error || error?.message || 'Failed saving settings.' };
  }

  return { snapshot: null, error: error?.message || 'Failed updating market settings.' };
}

export async function createMarketSessionInCloud(
  draft: MarketConfigDraft
): Promise<{
  session: MarketSession | null;
  snapshot: LiveMarketSnapshot | null;
  error: string | null;
}> {
  requireAdminPermission('market_control');
  const validationErr = validateMarketDraftConfig(draft);
  if (validationErr) {
    return { session: null, snapshot: null, error: validationErr };
  }

  const supabase = getSupabase();
  if (!supabase) return { session: null, snapshot: null, error: 'Supabase client is not configured.' };

  const { data, error } = await supabase.rpc('admin_create_market_session', {
    p_params: draft,
  });

  if (error) {
    return { session: null, snapshot: null, error: error.message };
  }

  const resObj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  return {
    session: normalizeMarketSession(resObj.session as Record<string, unknown> | null),
    snapshot: resObj.state ? normalizeMarketState(resObj.state) : null,
    error: null,
  };
}

export async function controlMarketSessionInCloud(
  sessionId: string,
  action:
    | 'update_draft'
    | 'start'
    | 'pause'
    | 'resume'
    | 'stop'
    | 'restart'
    | 'update_live_controls',
  params: Record<string, unknown> = {}
): Promise<{
  session: MarketSession | null;
  snapshot: LiveMarketSnapshot | null;
  error: string | null;
}> {
  requireAdminPermission('market_control');
  const supabase = getSupabase();
  if (!supabase) return { session: null, snapshot: null, error: 'Supabase client is not configured.' };

  const { data, error } = await supabase.rpc('admin_control_market_session', {
    p_session_id: sessionId,
    p_action: action,
    p_params: params,
  });

  if (error) {
    return { session: null, snapshot: null, error: error.message };
  }

  const resObj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  return {
    session: normalizeMarketSession(resObj.session as Record<string, unknown> | null),
    snapshot: resObj.state ? normalizeMarketState(resObj.state) : null,
    error: null,
  };
}

export async function triggerServerMarketTick(
  sessionId?: string | null,
  force = false
): Promise<{
  tickApplied: boolean;
  reason?: string;
  snapshot: LiveMarketSnapshot | null;
  error: string | null;
}> {
  requireAdminPermission('market_control');
  const supabase = getSupabase();
  if (!supabase) {
    return { tickApplied: false, snapshot: null, error: 'Supabase client is not configured.' };
  }

  const { data, error } = await supabase.rpc('advance_live_market_tick', {
    p_session_id: sessionId || null,
    p_force: force,
  });

  if (error) {
    return { tickApplied: false, snapshot: null, error: error.message };
  }

  const resObj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  return {
    tickApplied: Boolean(resObj.tick_applied),
    reason: resObj.reason ? String(resObj.reason) : undefined,
    snapshot: resObj.state ? normalizeMarketState(resObj.state) : null,
    error: null,
  };
}
