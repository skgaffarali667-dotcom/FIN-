import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { assertOnline, getSupabase, getSupabaseConfig, isNetworkOnline, normalizeSupabaseUrl } from './supabase';
import finvoyageLogo from '../assets/images/finvoyage_logo_1793988190637.jpg';
import {
  buildAdminRecoveryRedirectUrl,
  extractSafeSupabaseAuthErrorDetails,
  getActiveAdminContext,
  getSafeRecoveryRequestDiagnostics,
  hasSupabaseJwtSession,
  logSafeRecoveryRequest,
  normalizePermissions,
  requireAdminPermission,
  requireSuperAdmin,
} from './authService';
import {
  AdminAccount,
  AdminActivityLog,
  AdminMfaOverview,
  AdminPermissions,
  AdminRole,
  AppNotification,
  AppSettings,
  Campaign,
  DEFAULT_SUBADMIN_PERMISSIONS,
  FeatureQueryResult,
  FULL_ADMIN_PERMISSIONS,
  FullSchemaInspectionReport,
  OpenApiTableSchema,
  PaymentQrSettings,
  PaymentStatus,
  PaymentTransaction,
  PROTECTED_SUPER_ADMIN_ID,
  ReferralCommissionRecord,
  ReferralCommissionSettings,
  ReferralCommissionSummary,
  ReferralRecord,
  SchemaRequirementCheck,
  SeatBooking,
  SupportTicket,
  SupportTicketReply,
  UserActivityState,
  UserProfile,
  UserReferralDashboardData,
  VERIFIED_MERCHANT_UPI_ID,
  WalletLedgerEntry,
  Winner,
} from '../types/finvoyage';
import {
  appendSupportTicketReply,
  buildNotificationInsertPayload,
  DEFAULT_CLEAN_APP_SETTINGS,
  DEFAULT_REFERRAL_COMMISSION_SETTINGS,
  extractMissingColumnFromPgError,
  isMissingColumnPgError,
  normalizeCampaignDate,
  validateAndBuildMemberAuthPayload,
  normalizeSupportTicketReplyHistory,
  normalizeUserIdKey,
  validateAppSettingsInput,
  validateReferralCommissionSettingsInput,
} from './finvoyageDomainHelpers';

export interface DatabaseAuditReport {
  timestamp: string;
  supabaseUrl: string;
  projectRef: string;
  authRole: 'authenticated_admin' | 'anon_public' | 'not_connected';
  adminEmail: string | null;
  isConnected: boolean;
  openApiDiscoveredTables: OpenApiTableSchema[];
  tables: {
    name: string;
    status: 'connected' | 'empty' | 'missing' | 'rls_denied' | 'error';
    rowCount: number;
    detectedColumns: string[];
    error?: string;
  }[];
  rpcFunctions: {
    name: string;
    status: 'detected' | 'not_found' | 'error';
    note: string;
  }[];
  realtimeStatus: string;
}

const LOCAL_AUDIT_LOGS_KEY = 'finvoyage_admin_activity_cache';

export function extractProjectRef(url: string): string {
  if (!url) return 'Not Configured';
  try {
    const cleanUrl = normalizeSupabaseUrl(url);
    const parsed = new URL(cleanUrl);
    const parts = parsed.hostname.split('.');
    return parts[0] || 'Unknown';
  } catch {
    return 'Invalid URL';
  }
}

export function maskBankOrUpi(raw?: string | null): string {
  if (!raw) return '—';
  const s = raw.trim();
  if (s.includes('@')) {
    const [handle, bank] = s.split('@');
    if (handle.length <= 3) return `***@${bank}`;
    return `${handle.slice(0, 2)}***${handle.slice(-1)}@${bank}`;
  }
  if (s.length > 6) {
    return `${'*'.repeat(Math.max(4, s.length - 4))}${s.slice(-4)}`;
  }
  return s;
}

// ====================================================================
// TIMESTAMP & PRESENCE UTILITIES (UTC-SAFE POSTGRES PARSING)
// ====================================================================

const HEARTBEAT_COLUMNS = [
  'last_active_at',
  'last_seen_at',
  'last_seen',
  'heartbeat_at',
  'last_heartbeat',
  'last_ping',
  'online_at',
  'active_at',
  'last_login_at',
  'last_login',
  'updated_at',
];

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const ONLINE_WINDOW_MS = 5 * 60 * 1000;

export function parsePostgresTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value < 1e11 ? value * 1000 : value;
  }

  const raw = String(value).trim();
  if (!raw) return null;

  if (/^\d+$/.test(raw)) {
    const num = Number(raw);
    return num < 1e11 ? num * 1000 : num;
  }

  let normalized = raw.replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(normalized)) {
    normalized += 'Z';
  }

  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

export function deriveUserActivityState(params: {
  isBlocked: boolean;
  isDeactivated: boolean;
  isOnline: boolean;
  lastActivityOrLogin?: string | null;
  createdAt?: string | null;
}): UserActivityState {
  if (params.isBlocked) return 'suspended';
  if (params.isDeactivated) return 'deactivated';
  if (params.isOnline) return 'online';

  const refMs =
    parsePostgresTimestampMs(params.lastActivityOrLogin) ??
    parsePostgresTimestampMs(params.createdAt);
  if (refMs !== null && Date.now() - refMs >= THIRTY_DAYS_MS) {
    return 'inactive';
  }
  return 'active';
}

export function normalizeUtr(raw?: string | null): string {
  if (!raw) return '';
  return String(raw).trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Safely validates and formats proof images stored as HTTPS URLs, Storage paths,
 * or base64 strings (`proof_image_base64`) without permitting non-image data URIs.
 */
export function sanitizeProofSource(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[a-zA-Z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed.replace(/\s+/g, '');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  // Raw base64 PNG (/9j/ = JPEG, iVBORw0KGgo = PNG, UklGR = WEBP)
  const compact = trimmed.replace(/\s+/g, '');
  if (/^(iVBORw0KGgo|\/9j\/|UklGR)[a-zA-Z0-9+/=]+$/.test(compact)) {
    const mime = compact.startsWith('/9j/')
      ? 'image/jpeg'
      : compact.startsWith('UklGR')
      ? 'image/webp'
      : 'image/png';
    return `data:${mime};base64,${compact}`;
  }
  // Relative storage path (non-HTML/JS)
  if (!/^[a-z]+:/i.test(trimmed) && !/[<>]/.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

// ====================================================================
// POSTGREST OPENAPI LIVE SCHEMA & RPC INTROSPECTION
// ====================================================================

interface OpenApiFullCache {
  fetchedAt: number;
  url: string;
  bearerKey: string;
  ok: boolean;
  tables: OpenApiTableSchema[];
  columnTypes: Map<string, Record<string, string>>;
  rpcs: string[];
}

const SENSITIVE_COLUMNS_BLACKLIST = new Set([
  'password_hash',
  'password_has',
  'password',
  'secret',
  'service_role_key',
  'private_key',
]);

const SAFE_FALLBACK_COLUMNS: Record<string, string[]> = {
  users: [
    'id',
    'mobile',
    'full_name',
    'referred_by',
    'is_active',
    'wallet_balance',
    'total_earning',
    'role',
    'created_at',
    'referral_code',
    'auth_user_id',
  ],
  admin_users: [
    'id',
    'identifier',
    'full_name',
    'role',
    'permissions',
    'is_active',
    'created_by',
    'created_at',
    'updated_at',
  ],
};

function buildSafeSelectClause(tableName: string, openApiColumns: string[]): string {
  if (openApiColumns.length > 0) {
    const safeCols = openApiColumns.filter(
      c => !SENSITIVE_COLUMNS_BLACKLIST.has(c.toLowerCase())
    );
    if (safeCols.length > 0) {
      return safeCols.join(', ');
    }
  }
  const fallback = SAFE_FALLBACK_COLUMNS[tableName];
  if (fallback && fallback.length > 0) {
    return fallback.join(', ');
  }
  return '*';
}

let cachedOpenApiFull: OpenApiFullCache | null = null;

export async function inspectPostgrestOpenApiFull(forceRefresh = false): Promise<{
  ok: boolean;
  tables: OpenApiTableSchema[];
  rpcs: string[];
}> {
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    cachedOpenApiFull = null;
    return { ok: false, tables: [], rpcs: [] };
  }

  if (forceRefresh) {
    cachedOpenApiFull = null;
  }

  try {
    const baseUrl = normalizeSupabaseUrl(config.url);
    const supabase = getSupabase();
    let bearer = config.anonKey;
    let bearerKey = 'anon';
    if (supabase) {
      try {
        const { data } = await supabase.auth.getSession();
        if (data.session?.access_token) {
          bearer = data.session.access_token;
          bearerKey = `auth:${data.session.user?.id || 'session'}:${bearer.slice(-16)}`;
        }
      } catch {
        // fallback anon
      }
    }

    if (
      !forceRefresh &&
      cachedOpenApiFull &&
      cachedOpenApiFull.url === config.url &&
      cachedOpenApiFull.bearerKey === bearerKey &&
      Date.now() - cachedOpenApiFull.fetchedAt < 30000
    ) {
      return {
        ok: cachedOpenApiFull.ok,
        tables: cachedOpenApiFull.tables,
        rpcs: cachedOpenApiFull.rpcs,
      };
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
      return { ok: false, tables: [], rpcs: [] };
    }

    const spec = await res.json();
    const definitions = spec?.definitions || spec?.components?.schemas || {};
    const columnTypes = new Map<string, Record<string, string>>();
    const tables: OpenApiTableSchema[] = Object.entries(definitions).map(([name, def]: [string, any]) => {
      const props = def?.properties && typeof def.properties === 'object' ? def.properties : {};
      const typesForTable: Record<string, string> = {};
      for (const [col, meta] of Object.entries<any>(props)) {
        typesForTable[col] = String(meta?.type || meta?.format || '').toLowerCase();
      }
      columnTypes.set(name, typesForTable);
      return {
        name,
        columns: Object.keys(props).filter(c => !SENSITIVE_COLUMNS_BLACKLIST.has(c.toLowerCase())),
        requiredColumns: Array.isArray(def?.required) ? def.required : [],
      };
    });

    const rawPaths = spec?.paths && typeof spec.paths === 'object' ? Object.keys(spec.paths) : [];
    const rpcs = rawPaths
      .filter(p => p.startsWith('/rpc/'))
      .map(p => p.slice('/rpc/'.length).trim())
      .filter(Boolean);

    cachedOpenApiFull = {
      fetchedAt: Date.now(),
      url: config.url,
      bearerKey,
      ok: true,
      tables,
      columnTypes,
      rpcs,
    };

    return { ok: true, tables, rpcs };
  } catch {
    return { ok: false, tables: [], rpcs: [] };
  }
}

export async function inspectPostgrestOpenApiSchema(forceRefresh = false): Promise<OpenApiTableSchema[]> {
  const full = await inspectPostgrestOpenApiFull(forceRefresh);
  return full.tables;
}

export async function getExposedTableInfo(
  tableName: string,
  forceRefresh = false
): Promise<{ checked: boolean; exists: boolean; columns: string[]; columnTypes?: Record<string, string> }> {
  const full = await inspectPostgrestOpenApiFull(forceRefresh);
  if (!full.ok) {
    return { checked: false, exists: true, columns: [] };
  }
  const match = full.tables.find(t => t.name === tableName);
  return {
    checked: true,
    exists: Boolean(match),
    columns: match?.columns || [],
    columnTypes: cachedOpenApiFull?.columnTypes.get(tableName),
  };
}

export async function isRpcAvailableInOpenApi(
  rpcName: string,
  forceRefresh = false
): Promise<boolean | null> {
  const full = await inspectPostgrestOpenApiFull(forceRefresh);
  if (!full.ok) return null;
  return full.rpcs.includes(rpcName);
}

export async function filterPayloadToExistingColumns(
  tableName: string,
  payload: Record<string, any>
): Promise<{ filtered: Record<string, any>; strippedColumns: string[]; knownColumns: string[] }> {
  const info = await getExposedTableInfo(tableName);
  if (!info.checked || !info.exists || info.columns.length === 0) {
    return { filtered: { ...payload }, strippedColumns: [], knownColumns: info.columns };
  }
  const allowed = new Set(info.columns);
  const filtered: Record<string, any> = {};
  const strippedColumns: string[] = [];
  for (const [k, v] of Object.entries(payload)) {
    if (allowed.has(k)) {
      filtered[k] = v;
    } else {
      strippedColumns.push(k);
    }
  }
  return { filtered, strippedColumns, knownColumns: info.columns };
}

// ====================================================================
// DIRECT TABLE QUERY EXECUTOR
// ====================================================================

interface DirectQueryResult<T> {
  data: T[];
  tableName: string;
  detectedColumns: string[];
  rowCount: number;
  error: string | null;
  httpStatus?: number;
  statusCode?: string;
}

export async function queryExactTable<T>(
  tableName: string,
  transformRow: (row: any) => T,
  options?: { orderCol?: string; ascending?: boolean; limit?: number; fetchAll?: boolean }
): Promise<DirectQueryResult<T>> {
  const supabase = getSupabase();
  if (!supabase) {
    return {
      data: [],
      tableName,
      detectedColumns: [],
      rowCount: 0,
      error: 'Supabase client is not connected. Configure credentials in the Supabase Setup tab.',
      httpStatus: 0,
    };
  }

  try {
    let tableInfo = await getExposedTableInfo(tableName);
    if (tableInfo.checked && !tableInfo.exists) {
      tableInfo = await getExposedTableInfo(tableName, true);
    }
    if (tableInfo.checked && !tableInfo.exists) {
      return {
        data: [],
        tableName,
        detectedColumns: [],
        rowCount: 0,
        error: `Table public.${tableName} does not exist or is not exposed in PostgREST schema cache (PGRST205).`,
        httpStatus: 404,
        statusCode: 'PGRST205',
      };
    }

    const safeColumnsFromOpenApi = tableInfo.columns.filter(
      c => !SENSITIVE_COLUMNS_BLACKLIST.has(c.toLowerCase())
    );
    let selectedCols: string[] | null =
      safeColumnsFromOpenApi.length > 0
        ? [...safeColumnsFromOpenApi]
        : SAFE_FALLBACK_COLUMNS[tableName]
        ? [...SAFE_FALLBACK_COLUMNS[tableName]]
        : null;

    const droppedCols = new Set<string>();
    const pageLimit = options?.limit ?? 500;

    let data: any[] | null = null;
    let error: any = null;
    let status = 200;
    let totalCount: number | null = null;

    for (let attempt = 0; attempt < 12; attempt++) {
      const selectClause =
        selectedCols && selectedCols.length > 0
          ? selectedCols.join(', ')
          : buildSafeSelectClause(tableName, tableInfo.columns);

      let q = supabase
        .from(tableName)
        .select(selectClause, { count: 'exact' })
        .limit(pageLimit);

      if (
        options?.orderCol &&
        !droppedCols.has(options.orderCol) &&
        (tableInfo.columns.length === 0 || tableInfo.columns.includes(options.orderCol))
      ) {
        q = q.order(options.orderCol, { ascending: options.ascending ?? false });
      }

      const res = await q;
      data = res.data as any[] | null;
      error = res.error;
      status = res.status;
      totalCount = typeof res.count === 'number' ? res.count : null;

      if (!error) break;

      if (isMissingColumnPgError(error.code, error.message)) {
        const missingCol = extractMissingColumnFromPgError(error.message);
        if (missingCol && !droppedCols.has(missingCol)) {
          droppedCols.add(missingCol);
          if (selectedCols) {
            const nextCols = selectedCols.filter(c => c.toLowerCase() !== missingCol.toLowerCase());
            if (nextCols.length > 0) {
              selectedCols = nextCols;
              continue;
            }
            if (!droppedCols.has('id')) {
              selectedCols = ['id'];
              continue;
            }
          } else if (options?.orderCol && options.orderCol.toLowerCase() === missingCol.toLowerCase()) {
            continue;
          }
        }
      }
      break;
    }

    if (error) {
      const isMissingCol = isMissingColumnPgError(error.code, error.message);
      const isMissingTable =
        !isMissingCol &&
        (error.code === '42P01' ||
          error.code === 'PGRST205' ||
          /relation\s+.*\s+does not exist|could not find the table/i.test(error.message || '') ||
          error.message?.includes('schema cache'));
      const isRls =
        error.code === '42501' ||
        error.message?.toLowerCase().includes('policy') ||
        error.message?.toLowerCase().includes('permission denied');
      const isInvalidPath =
        status === 404 &&
        (error.message?.includes('Invalid path') || error.message?.includes('not found'));

      let detailedError = `Query to public.${tableName} failed (HTTP ${status || 0}, Code ${error.code || 'None'}): ${error.message}`;

      if (isInvalidPath) {
        detailedError = `Endpoint Error 404: "Invalid path specified in request URL". Root cause: /rest/v1 was duplicated in request path.`;
      } else if (isMissingCol) {
        detailedError = `Column mismatch on public.${tableName} (${error.code || '42703'}): ${error.message}`;
      } else if (isMissingTable) {
        detailedError = `Table public.${tableName} does not exist or is not exposed in PostgREST schema cache (${error.code || 'PGRST205'}).`;
      } else if (isRls) {
        detailedError = `Row-Level Security (RLS) denied SELECT access to public.${tableName} for the current role.`;
      }

      return {
        data: [],
        tableName,
        detectedColumns: [],
        rowCount: 0,
        error: detailedError,
        httpStatus: status,
        statusCode: error.code,
      };
    }

    if (Array.isArray(data)) {
      const allRows = [...data];
      if (
        options?.fetchAll &&
        totalCount !== null &&
        allRows.length > 0 &&
        allRows.length < totalCount &&
        allRows.length < 10000
      ) {
        const selectClause =
          selectedCols && selectedCols.length > 0
            ? selectedCols.join(', ')
            : buildSafeSelectClause(tableName, tableInfo.columns);
        let offset = allRows.length;
        const maxCap = Math.min(totalCount, 10000);
        while (offset < maxCap) {
          let pageQ = supabase
            .from(tableName)
            .select(selectClause)
            .range(offset, Math.min(offset + pageLimit - 1, maxCap - 1));
          if (
            options?.orderCol &&
            !droppedCols.has(options.orderCol) &&
            (tableInfo.columns.length === 0 || tableInfo.columns.includes(options.orderCol))
          ) {
            pageQ = pageQ.order(options.orderCol, { ascending: options.ascending ?? false });
          }
          const pageRes = await pageQ;
          if (pageRes.error || !Array.isArray(pageRes.data) || pageRes.data.length === 0) {
            break;
          }
          allRows.push(...pageRes.data);
          offset += pageRes.data.length;
        }
      }

      const columns =
        allRows.length > 0
          ? Object.keys(allRows[0]).filter(c => !SENSITIVE_COLUMNS_BLACKLIST.has(c.toLowerCase()))
          : safeColumnsFromOpenApi;
      const transformed = allRows.map(transformRow);
      return {
        data: transformed,
        tableName,
        detectedColumns: columns,
        rowCount: totalCount !== null && totalCount > allRows.length ? totalCount : allRows.length,
        error: null,
        httpStatus: status,
      };
    }

    return {
      data: [],
      tableName,
      detectedColumns: [],
      rowCount: 0,
      error: `Unexpected response format from public.${tableName}`,
      httpStatus: status,
    };
  } catch (err: any) {
    return {
      data: [],
      tableName,
      detectedColumns: [],
      rowCount: 0,
      error: `Network error querying public.${tableName}: ${err.message || String(err)}`,
      httpStatus: 500,
    };
  }
}

// ====================================================================
// ADMIN ACTIVITY LOGGING (IMMUTABLE AUDIT TRAIL)
// ====================================================================

export async function logAdminActivity(params: {
  action: string;
  module: string;
  targetId?: string;
  details: string;
  beforeData?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  result?: 'success' | 'error';
  errorMessage?: string | null;
}): Promise<void> {
  const ctx = getActiveAdminContext();
  const clientInfo =
    typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 140) : 'server';

  const entry: AdminActivityLog = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    admin_email: ctx?.email || 'unknown_admin',
    admin_name: ctx?.fullName || null,
    admin_role: ctx?.role || 'admin',
    action: params.action,
    module: params.module,
    target_id: params.targetId || null,
    details: params.details,
    before_data: params.beforeData || null,
    after_data: params.afterData || null,
    result: params.result || 'success',
    error_message: params.errorMessage || null,
    client_info: clientInfo,
    created_at: new Date().toISOString(),
  };

  try {
    const raw = localStorage.getItem(LOCAL_AUDIT_LOGS_KEY);
    const existing: AdminActivityLog[] = raw ? JSON.parse(raw) : [];
    existing.unshift(entry);
    localStorage.setItem(LOCAL_AUDIT_LOGS_KEY, JSON.stringify(existing.slice(0, 200)));
  } catch {
    // ignore storage quota
  }

  const supabase = getSupabase();
  if (supabase) {
    try {
      const tableInfo = await getExposedTableInfo('admin_activity_logs');
      if (tableInfo.checked && !tableInfo.exists) {
        return; // Keep browser-session log silently without firing PGRST205 404
      }

      const fullRow: Record<string, any> = {
        admin_email: entry.admin_email,
        admin_name: entry.admin_name,
        admin_role: entry.admin_role,
        action: entry.action,
        module: entry.module,
        target_id: entry.target_id,
        details: entry.details,
        before_data: entry.before_data,
        after_data: entry.after_data,
        result: entry.result,
        error_message: entry.error_message,
        client_info: entry.client_info,
        created_at: entry.created_at,
      };
      const { filtered } = await filterPayloadToExistingColumns('admin_activity_logs', fullRow);
      await supabase.from('admin_activity_logs').insert([filtered]);
    } catch {
      // Non-blocking audit hook
    }
  }
}

export async function fetchAdminActivityLogs(): Promise<FeatureQueryResult<AdminActivityLog[]>> {
  const startTime = Date.now();
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    return {
      data: [],
      status: 'unconfigured',
      error: 'Supabase not configured.',
      tableProbed: 'admin_activity_logs',
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: 0,
    };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return {
      data: [],
      status: 'error',
      error: 'Supabase client unavailable.',
      tableProbed: 'admin_activity_logs',
      rowCount: 0,
      detectedColumns: [],
    };
  }

  try {
    let sessionLogs: AdminActivityLog[] = [];
    try {
      const raw = localStorage.getItem(LOCAL_AUDIT_LOGS_KEY);
      if (raw) sessionLogs = JSON.parse(raw);
    } catch {
      // ignore
    }

    const tableInfo = await getExposedTableInfo('admin_activity_logs');
    if (tableInfo.checked && !tableInfo.exists) {
      return {
        data: sessionLogs,
        status: 'error',
        error: 'public.admin_activity_logs is not provisioned yet (PGRST205).',
        tableProbed: 'admin_activity_logs',
        rowCount: sessionLogs.length,
        detectedColumns: [],
        httpStatus: 404,
        queryDurationMs: Date.now() - startTime,
        diagnosticNote:
          'Showing current browser-session audit actions while public.admin_activity_logs awaits SQL migration.',
      };
    }

    const { data, error, status } = await supabase
      .from('admin_activity_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(300);

    if (error) {
      return {
        data: sessionLogs,
        status: 'error',
        error: `public.admin_activity_logs query failed (${error.code || status}): ${error.message}`,
        tableProbed: 'admin_activity_logs',
        rowCount: sessionLogs.length,
        detectedColumns: [],
        httpStatus: status,
        queryDurationMs: Date.now() - startTime,
        diagnosticNote:
          'Showing current browser-session audit actions while public.admin_activity_logs awaits SQL migration.',
      };
    }

    const rows = Array.isArray(data) ? (data as AdminActivityLog[]) : [];
    return {
      data: rows,
      status: rows.length === 0 ? 'empty' : 'success',
      error: null,
      tableProbed: 'admin_activity_logs',
      rowCount: rows.length,
      detectedColumns: rows.length > 0 ? Object.keys(rows[0]) : [],
      httpStatus: status,
      queryDurationMs: Date.now() - startTime,
    };
  } catch (err: any) {
    return {
      data: [],
      status: 'error',
      error: err.message || String(err),
      tableProbed: 'admin_activity_logs',
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: Date.now() - startTime,
    };
  }
}

// ====================================================================
// SUPER ADMIN: ADMIN & SUB-ADMIN ACCOUNT MANAGEMENT
// ====================================================================

export async function fetchAdminAccounts(): Promise<FeatureQueryResult<AdminAccount[]>> {
  const startTime = Date.now();
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    return {
      data: [],
      status: 'unconfigured',
      error: 'Supabase not configured.',
      tableProbed: 'admin_users',
      rowCount: 0,
      detectedColumns: [],
    };
  }

  const res = await queryExactTable<AdminAccount>('admin_users', (row: any) => {
    const rawRole = String(row.role || 'sub_admin').toLowerCase().trim();
    const role: AdminRole =
      rawRole === 'super_admin'
        ? 'super_admin'
        : rawRole === 'sub_admin'
          ? 'sub_admin'
          : 'admin';
    const resolvedEmail = String(row.identifier || '');
    return {
      id: String(row.id),
      email: resolvedEmail,
      full_name: String(row.full_name || resolvedEmail || 'Admin'),
      role,
      is_active: row.is_active !== false,
      permissions: normalizePermissions(row.permissions, role),
      created_by: row.created_by || null,
      created_at: String(row.created_at || new Date().toISOString()),
      updated_at: row.updated_at ? String(row.updated_at) : undefined,
      last_login_at: row.last_login_at ? String(row.last_login_at) : null,
    };
  });

  return {
    data: res.data,
    status: res.error ? 'error' : res.data.length === 0 ? 'empty' : 'success',
    error: res.error,
    tableProbed: 'admin_users',
    rowCount: res.rowCount,
    detectedColumns: res.detectedColumns,
    httpStatus: res.httpStatus,
    queryDurationMs: Date.now() - startTime,
  };
}

async function parseEdgeFunctionInvokeError(
  fnErr: any,
  fnData: any
): Promise<{ message: string; code: string; isNotDeployed: boolean }> {
  let serverMsg = '';
  let serverCode = '';
  let httpStatus = 0;
  try {
    const errCtx = fnErr?.context;
    if (errCtx && typeof errCtx.status === 'number') {
      httpStatus = errCtx.status;
    }
    if (errCtx && typeof errCtx.json === 'function') {
      const parsed = await errCtx.json();
      serverMsg = parsed?.error || '';
      serverCode = parsed?.code || '';
    }
  } catch {
    // ignore non-JSON body
  }

  const rawMsg = serverMsg || fnData?.error || fnErr?.message || '';
  const code = serverCode || fnData?.code || '';
  const isNotDeployed =
    httpStatus === 404 ||
    (/404|not found|failed to send a request|relay|edge function/i.test(rawMsg) && !serverMsg);

  return {
    message: rawMsg || 'Edge Function invocation failed.',
    code,
    isNotDeployed,
  };
}

function mapAdminAccountRow(row: Record<string, any>): AdminAccount {
  const rawRole = String(row.role || 'sub_admin').toLowerCase().trim();
  const role: AdminRole =
    rawRole === 'super_admin'
      ? 'super_admin'
      : rawRole === 'sub_admin'
        ? 'sub_admin'
        : 'admin';
  const resolvedEmail = String(row.identifier || row.email || '');
  return {
    id: String(row.id),
    email: resolvedEmail,
    full_name: String(row.full_name || resolvedEmail || 'Admin'),
    role,
    is_active: row.is_active !== false,
    permissions: normalizePermissions(row.permissions, role),
    created_by: row.created_by || null,
    created_at: String(row.created_at || new Date().toISOString()),
    updated_at: row.updated_at ? String(row.updated_at) : undefined,
    last_login_at: row.last_login_at ? String(row.last_login_at) : null,
  };
}

function isMissingRpcOrTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const msg = String(err.message || '');
  return (
    err.code === 'PGRST202' ||
    err.code === '42883' ||
    /could not find the function|does not exist|schema cache/i.test(msg)
  );
}

export async function createAdminAccount(params: {
  email: string;
  full_name: string;
  role: AdminRole;
  permissions: AdminPermissions;
  initialPassword?: string;
  is_active?: boolean;
}): Promise<AdminAccount> {
  requireSuperAdmin();
  assertOnline('Creating admin accounts');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  const hasJwt = await hasSupabaseJwtSession();
  if (!hasJwt) {
    throw new Error(
      'Authenticated Supabase Admin JWT session required to provision admin accounts via server-side Edge Function.'
    );
  }

  const cleanEmail = params.email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Please provide a valid admin email address.');
  }

  const rawInitialPassword =
    typeof params.initialPassword === 'string' ? params.initialPassword : '';
  if (rawInitialPassword && rawInitialPassword.length < 8) {
    throw new Error('Initial password must be at least 8 characters long.');
  }

  const rawRequestedRole = String(params.role || 'sub_admin').toLowerCase().trim();
  if (rawRequestedRole === 'super_admin') {
    throw new Error(
      'Security Guard: Exactly one Super Admin is permitted. Creating a second Super Admin is prohibited.'
    );
  }

  const targetRole: AdminRole = 'sub_admin';
  const normalizedPerms = normalizePermissions(params.permissions, targetRole);
  const initialIsActive = params.is_active !== false;

  const { data: fnData, error: fnErr } = await supabase.functions.invoke('create-admin-user', {
    body: {
      action: 'create',
      email: cleanEmail,
      full_name: params.full_name.trim() || cleanEmail.split('@')[0],
      role: targetRole,
      permissions: normalizedPerms,
      initial_password: rawInitialPassword || undefined,
      is_active: initialIsActive,
    },
  });

  if (fnErr || !fnData?.admin) {
    const parsedErr = await parseEdgeFunctionInvokeError(fnErr, fnData);
    const finalMsg = parsedErr.isNotDeployed
      ? 'Server-side Edge Function "create-admin-user" is not deployed or unreachable. Deploy supabase/functions/create-admin-user first (direct client signUp/insert is disabled for security).'
      : parsedErr.message || 'Failed to provision Sub Admin account via create-admin-user Edge Function.';

    await logAdminActivity({
      action: 'create_admin',
      module: 'admin_management',
      details: `Failed creating Sub Admin ${cleanEmail}`,
      result: 'error',
      errorMessage: finalMsg,
    });
    throw new Error(finalMsg);
  }

  const created = fnData.admin as Record<string, any>;

  await logAdminActivity({
    action: 'create_admin',
    module: 'admin_management',
    targetId: String(created.id),
    details: `Provisioned ${targetRole} account for ${cleanEmail} via create-admin-user Edge Function`,
    afterData: {
      identifier: cleanEmail,
      role: targetRole,
      is_active: created.is_active !== false,
      permissions: normalizedPerms,
      auth_created: Boolean(fnData.auth_created),
    },
  });

  return mapAdminAccountRow({ ...created, identifier: created.identifier || cleanEmail });
}

export async function updateAdminAccountPermissions(
  adminId: string,
  updates: {
    full_name?: string;
    role?: AdminRole;
    permissions?: AdminPermissions;
    is_active?: boolean;
    newPassword?: string;
  }
): Promise<void> {
  const ctx = requireSuperAdmin();
  assertOnline('Updating admin permissions');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  if (adminId === PROTECTED_SUPER_ADMIN_ID || adminId === ctx.userId) {
    throw new Error(
      'Security Guard: The existing Super Admin record is protected and cannot be modified.'
    );
  }

  if (updates.role && String(updates.role).toLowerCase().trim() === 'super_admin') {
    throw new Error(
      'Security Guard: Promoting any Sub Admin to Super Admin is prohibited (exactly one Super Admin allowed).'
    );
  }

  const rawNewPassword = typeof updates.newPassword === 'string' ? updates.newPassword : '';
  if (rawNewPassword && rawNewPassword.length < 8) {
    throw new Error('New password must be at least 8 characters long.');
  }

  const sanitizedPerms =
    updates.permissions !== undefined
      ? normalizePermissions(updates.permissions, 'sub_admin')
      : undefined;

  let edgeHandled = false;
  let edgeErrorToThrow: Error | null = null;

  // 1. Primary path: server-side Edge Function (supports full Auth + bcrypt password sync & active cap check)
  try {
    const { data: fnData, error: fnErr } = await supabase.functions.invoke('create-admin-user', {
      body: {
        action: 'update',
        admin_id: adminId,
        full_name: updates.full_name?.trim(),
        role: updates.role === 'admin' ? 'admin' : updates.role ? 'sub_admin' : undefined,
        permissions: sanitizedPerms,
        is_active: updates.is_active,
        new_password: rawNewPassword || undefined,
      },
    });

    if (!fnErr && fnData?.admin && fnData?.action === 'update') {
      edgeHandled = true;
    } else if (fnErr || fnData?.error) {
      const parsedErr = await parseEdgeFunctionInvokeError(fnErr, fnData);
      if (!parsedErr.isNotDeployed && parsedErr.message) {
        edgeErrorToThrow = new Error(parsedErr.message);
      }
    }
  } catch (edgeErr: any) {
    const msg = edgeErr?.message || String(edgeErr);
    if (!/404|not found|failed to send a request|relay/i.test(msg)) {
      edgeErrorToThrow = new Error(msg);
    }
  }

  if (edgeErrorToThrow) throw edgeErrorToThrow;
  if (edgeHandled) return;

  // 2. Secondary path: server-side Postgres RPC (enforces active cap, pgcrypto bcrypt, and audit log)
  let rpcHandled = false;
  let rpcErrorToThrow: Error | null = null;
  try {
    const { data: rpcData, error: rpcErr } = await supabase.rpc('admin_upsert_sub_admin', {
      p_id: adminId,
      p_full_name: updates.full_name?.trim() ?? null,
      p_password: rawNewPassword || null,
      p_permissions: sanitizedPerms ?? null,
      p_is_active: updates.is_active ?? null,
    });
    if (!rpcErr && rpcData && typeof rpcData === 'object' && (rpcData as any).id) {
      rpcHandled = true;
    } else if (rpcErr && !isMissingRpcOrTableError(rpcErr)) {
      rpcErrorToThrow = new Error(rpcErr.message);
    }
  } catch (rpcCatchErr: any) {
    const msg = rpcCatchErr?.message || String(rpcCatchErr);
    if (!/does not exist|PGRST202|42883|schema cache/i.test(msg)) {
      rpcErrorToThrow = new Error(msg);
    }
  }

  if (rpcErrorToThrow) throw rpcErrorToThrow;
  if (rpcHandled) return;

  if (rawNewPassword) {
    throw new Error(
      'Password update requires deployed "create-admin-user" Edge Function or Migration 15 RPCs.'
    );
  }

  // 3. RLS-protected direct table update (metadata/permissions/status only; trigger still enforces invariants)
  const adminInfo = await getExposedTableInfo('admin_users');
  const adminSafeSelect = buildSafeSelectClause('admin_users', adminInfo.columns);
  const { data: beforeRaw } = await supabase
    .from('admin_users')
    .select(adminSafeSelect)
    .eq('id', adminId)
    .maybeSingle();
  const beforeRow = (beforeRaw as unknown as Record<string, any> | null) || null;

  const beforeIdentifier = beforeRow ? String(beforeRow.identifier || beforeRow.email || '') : '';

  if (
    beforeRow &&
    (String(beforeRow.role || '').toLowerCase().trim() === 'super_admin' ||
      String(beforeRow.id || '').trim() === PROTECTED_SUPER_ADMIN_ID)
  ) {
    throw new Error(
      'Security Guard: The existing Super Admin record is protected and cannot be modified.'
    );
  }

  const rawPayload: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };
  if (updates.full_name !== undefined) rawPayload.full_name = updates.full_name.trim();
  if (updates.role !== undefined) {
    rawPayload.role = updates.role === 'admin' ? 'admin' : 'sub_admin';
  }
  if (updates.is_active !== undefined) rawPayload.is_active = updates.is_active;
  if (sanitizedPerms !== undefined) {
    rawPayload.permissions = sanitizedPerms;
  }

  const { filtered } = await filterPayloadToExistingColumns('admin_users', rawPayload);
  const { error } = await supabase.from('admin_users').update(filtered).eq('id', adminId);
  if (error) {
    throw new Error(`Failed to update admin permissions: ${error.message}`);
  }

  const safeBeforeRow = beforeRow
    ? (({ password_hash: _pHash, password_has: _pLegacy, ...rest }) => rest)(beforeRow)
    : null;

  await logAdminActivity({
    action: 'update_admin_permissions',
    module: 'admin_management',
    targetId: adminId,
    details: `Updated Sub Admin configuration for ${beforeIdentifier || adminId} (${Object.keys(updates).join(', ')})`,
    beforeData: safeBeforeRow,
    afterData: filtered,
  });
}

export async function upsertSubAdminToCloud(params: {
  id?: string;
  email: string;
  full_name: string;
  role?: AdminRole;
  permissions: AdminPermissions;
  password?: string;
  is_active?: boolean;
}): Promise<AdminAccount | null> {
  if (params.id) {
    await updateAdminAccountPermissions(params.id, {
      full_name: params.full_name,
      role: params.role || 'sub_admin',
      permissions: params.permissions,
      is_active: params.is_active,
      newPassword: params.password || undefined,
    });
    const listRes = await fetchAdminAccounts();
    return listRes.data.find(a => a.id === params.id) || null;
  }

  return createAdminAccount({
    email: params.email,
    full_name: params.full_name,
    role: params.role || 'sub_admin',
    permissions: params.permissions,
    initialPassword: params.password || undefined,
    is_active: params.is_active,
  });
}

export async function toggleSubAdminStatusInCloud(
  adminId: string,
  isActive: boolean
): Promise<void> {
  const ctx = requireSuperAdmin();
  assertOnline('Toggling Sub Admin status');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  if (adminId === PROTECTED_SUPER_ADMIN_ID || adminId === ctx.userId) {
    throw new Error(
      'Security Guard: The existing Super Admin account status cannot be modified.'
    );
  }

  let edgeHandled = false;
  let edgeErrorToThrow: Error | null = null;

  // 1. Primary path: server-side Edge Function (enforces active cap & revokes Auth sessions on disable)
  try {
    const { data: fnData, error: fnErr } = await supabase.functions.invoke('create-admin-user', {
      body: {
        action: 'toggle_status',
        admin_id: adminId,
        is_active: isActive,
      },
    });

    if (!fnErr && fnData?.admin && fnData?.action === 'toggle_status') {
      edgeHandled = true;
    } else if (fnErr || fnData?.error) {
      const parsedErr = await parseEdgeFunctionInvokeError(fnErr, fnData);
      if (!parsedErr.isNotDeployed && parsedErr.message) {
        edgeErrorToThrow = new Error(parsedErr.message);
      }
    }
  } catch (edgeErr: any) {
    const msg = edgeErr?.message || String(edgeErr);
    if (!/404|not found|failed to send a request|relay/i.test(msg)) {
      edgeErrorToThrow = new Error(msg);
    }
  }

  if (edgeErrorToThrow) throw edgeErrorToThrow;
  if (edgeHandled) return;

  // 2. Secondary path: server-side Postgres RPC
  let rpcHandled = false;
  let rpcErrorToThrow: Error | null = null;
  try {
    const { data: rpcData, error: rpcErr } = await supabase.rpc('admin_toggle_sub_admin_status', {
      p_admin_id: adminId,
      p_is_active: isActive,
    });
    if (!rpcErr && rpcData && typeof rpcData === 'object' && (rpcData as any).id) {
      rpcHandled = true;
    } else if (rpcErr && !isMissingRpcOrTableError(rpcErr)) {
      rpcErrorToThrow = new Error(rpcErr.message);
    }
  } catch (rpcCatchErr: any) {
    const msg = rpcCatchErr?.message || String(rpcCatchErr);
    if (!/does not exist|PGRST202|42883|schema cache/i.test(msg)) {
      rpcErrorToThrow = new Error(msg);
    }
  }

  if (rpcErrorToThrow) throw rpcErrorToThrow;
  if (rpcHandled) return;

  // 3. Fallback to RLS-protected direct table update
  await updateAdminAccountPermissions(adminId, { is_active: isActive });
}

export async function resetSubAdminAccess(
  adminId: string,
  options?: { sendPasswordResetEmail?: boolean }
): Promise<{ passwordResetSent: boolean; note: string }> {
  requireSuperAdmin();
  assertOnline('Resetting Sub-Admin access');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  if (adminId === PROTECTED_SUPER_ADMIN_ID) {
    throw new Error('Security Guard: Super Admin accounts cannot be reset via Sub-Admin reset.');
  }
  const adminInfo = await getExposedTableInfo('admin_users');
  const adminSafeSelect = buildSafeSelectClause('admin_users', adminInfo.columns);
  const { data: beforeRaw, error: fetchErr } = await supabase
    .from('admin_users')
    .select(adminSafeSelect)
    .eq('id', adminId)
    .maybeSingle();
  const beforeRow = (beforeRaw as unknown as Record<string, any> | null) || null;

  const targetEmail = beforeRow ? String(beforeRow.identifier || beforeRow.email || '') : '';

  if (fetchErr || !beforeRow) {
    throw new Error(fetchErr?.message || 'Sub-Admin account not found.');
  }
  if (beforeRow.role === 'super_admin' || beforeRow.id === PROTECTED_SUPER_ADMIN_ID) {
    throw new Error('Security Guard: Super Admin accounts cannot be reset via Sub-Admin reset.');
  }

  const resetPerms = { ...DEFAULT_SUBADMIN_PERMISSIONS };
  await updateAdminAccountPermissions(adminId, {
    is_active: true,
    permissions: resetPerms,
  });

  let passwordResetSent = false;
  let note = `Permissions reset to strict baseline (all module permissions disabled) and access enabled for ${targetEmail || adminId}.`;

  if (options?.sendPasswordResetEmail && targetEmail && targetEmail.includes('@')) {
    const redirectTo = buildAdminRecoveryRedirectUrl();
    const diagnostics = getSafeRecoveryRequestDiagnostics(redirectTo);
    if (!diagnostics.isCanonicalProject) {
      note = `Permissions reset to baseline, but password reset email blocked: configured Supabase host "${diagnostics.supabaseHost || 'unknown'}" does not match canonical project "${diagnostics.supabaseProjectRef || 'qpotumngfypjpaazbdgz'}".`;
    } else {
      logSafeRecoveryRequest('reset_subadmin_access', diagnostics);
      const { error: pwErr } = await supabase.auth.resetPasswordForEmail(targetEmail, {
        redirectTo,
      });
      if (!pwErr) {
        passwordResetSent = true;
        note = `Permissions reset to baseline and password recovery email dispatched to ${targetEmail} via ${diagnostics.supabaseHost} (redirectTo: ${diagnostics.redirectTo}).`;
      } else {
        const details = extractSafeSupabaseAuthErrorDetails(pwErr);
        note = `Permissions reset to baseline, but password reset email failed (${details.status ? `HTTP ${details.status}, ` : ''}${details.name || 'AuthError'}${details.code ? `, ${details.code}` : ''}): ${details.message}`;
      }
    }
  }

  await logAdminActivity({
    action: 'reset_subadmin_access',
    module: 'admin_management',
    targetId: adminId,
    details: note,
    beforeData: { is_active: beforeRow.is_active, permissions: beforeRow.permissions },
    afterData: { is_active: true, permissions: resetPerms, passwordResetSent },
  });

  return { passwordResetSent, note };
}

export async function deleteAdminAccount(adminId: string, email: string): Promise<void> {
  const ctx = requireSuperAdmin();
  assertOnline('Removing admin accounts');
  if (
    adminId === PROTECTED_SUPER_ADMIN_ID ||
    adminId === ctx.userId ||
    email.toLowerCase() === ctx.email.toLowerCase()
  ) {
    throw new Error('Safety rule: The protected Super Admin account cannot be deleted.');
  }
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  let edgeHandled = false;
  let edgeErrorToThrow: Error | null = null;

  // 1. Primary path: server-side Edge Function (deletes admin_users & auth.users cleanly, preserves historical audit logs)
  try {
    const { data: fnData, error: fnErr } = await supabase.functions.invoke('create-admin-user', {
      body: {
        action: 'delete',
        admin_id: adminId,
      },
    });
    if (!fnErr && fnData?.deleted && fnData?.action === 'delete') {
      edgeHandled = true;
    } else if (fnErr || fnData?.error) {
      const parsedErr = await parseEdgeFunctionInvokeError(fnErr, fnData);
      if (!parsedErr.isNotDeployed && parsedErr.message) {
        edgeErrorToThrow = new Error(parsedErr.message);
      }
    }
  } catch (edgeErr: any) {
    const msg = edgeErr?.message || String(edgeErr);
    if (!/404|not found|failed to send a request|relay/i.test(msg)) {
      edgeErrorToThrow = new Error(msg);
    }
  }

  if (edgeErrorToThrow) throw edgeErrorToThrow;
  if (edgeHandled) return;

  // 2. Secondary path: server-side Postgres RPC
  let rpcHandled = false;
  let rpcErrorToThrow: Error | null = null;
  try {
    const { data: rpcData, error: rpcErr } = await supabase.rpc('admin_delete_sub_admin', {
      p_admin_id: adminId,
    });
    if (!rpcErr && rpcData && typeof rpcData === 'object' && (rpcData as any).deleted) {
      rpcHandled = true;
    } else if (rpcErr && !isMissingRpcOrTableError(rpcErr)) {
      rpcErrorToThrow = new Error(rpcErr.message);
    }
  } catch (rpcCatchErr: any) {
    const msg = rpcCatchErr?.message || String(rpcCatchErr);
    if (!/does not exist|PGRST202|42883|schema cache/i.test(msg)) {
      rpcErrorToThrow = new Error(msg);
    }
  }

  if (rpcErrorToThrow) throw rpcErrorToThrow;
  if (rpcHandled) return;

  // 3. Fallback to RLS-protected direct table delete (historical admin_activity_logs remain preserved)
  const adminInfo = await getExposedTableInfo('admin_users');
  const adminSafeSelect = buildSafeSelectClause('admin_users', adminInfo.columns);
  const { data: rawRow } = await supabase
    .from('admin_users')
    .select(adminSafeSelect)
    .eq('id', adminId)
    .maybeSingle();
  const row = (rawRow as unknown as Record<string, any> | null) || null;

  const targetEmail = String(row?.identifier || row?.email || email || '');
  if (row?.role === 'super_admin' || row?.id === PROTECTED_SUPER_ADMIN_ID) {
    throw new Error('Safety rule: Super Admin accounts cannot be deleted.');
  }

  const { error } = await supabase.from('admin_users').delete().eq('id', adminId);
  if (error) {
    throw new Error(`Failed to delete admin account: ${error.message}`);
  }

  await logAdminActivity({
    action: 'delete_admin',
    module: 'admin_management',
    targetId: adminId,
    details: `Removed Sub Admin account ${targetEmail} (historical audit logs preserved)`,
    beforeData: { identifier: targetEmail, id: adminId },
  });
}

export async function fetchAdminMfaStatuses(adminIds?: string[]): Promise<{
  supported: boolean;
  statuses: Record<string, AdminMfaOverview>;
  error?: string;
}> {
  requireSuperAdmin();
  if (!isNetworkOnline()) {
    return { supported: false, statuses: {}, error: 'Offline' };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return { supported: false, statuses: {}, error: 'Supabase not configured' };
  }

  try {
    const { data, error } = await supabase.functions.invoke('manage-admin-mfa', {
      body: { action: 'status', admin_ids: adminIds },
    });

    if (error || !data?.statuses) {
      let serverMsg = '';
      try {
        const errCtx = (error as any)?.context;
        if (errCtx && typeof errCtx.json === 'function') {
          const parsed = await errCtx.json();
          serverMsg = parsed?.error || '';
        }
      } catch {
        // ignore
      }
      const rawMsg = serverMsg || data?.error || error?.message || 'Unable to inspect admin MFA factors.';
      const notDeployed = /404|not found|failed to send a request|relay|edge function/i.test(rawMsg) && !serverMsg;
      return {
        supported: !notDeployed,
        statuses: {},
        error: notDeployed
          ? 'Edge Function "manage-admin-mfa" is not deployed yet. Deploy supabase/functions/manage-admin-mfa to view per-admin MFA status and reset Sub-Admin MFA remotely.'
          : rawMsg,
      };
    }

    return {
      supported: true,
      statuses: data.statuses as Record<string, AdminMfaOverview>,
    };
  } catch (err: unknown) {
    return {
      supported: false,
      statuses: {},
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function resetSubAdminMfa(
  adminId: string,
  targetEmail: string
): Promise<{ deletedFactors: number; message: string }> {
  requireSuperAdmin();
  assertOnline('Resetting Sub-Admin MFA');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  if (adminId === PROTECTED_SUPER_ADMIN_ID) {
    throw new Error('Security Guard: Super Admin MFA cannot be reset via Sub-Admin MFA reset.');
  }
  const adminInfo = await getExposedTableInfo('admin_users');
  const adminSafeSelect = buildSafeSelectClause('admin_users', adminInfo.columns);
  const { data: rawRow } = await supabase
    .from('admin_users')
    .select(adminSafeSelect)
    .eq('id', adminId)
    .maybeSingle();
  const row = (rawRow as unknown as Record<string, any> | null) || null;
  if (row && (String(row.role || '').toLowerCase() === 'super_admin' || row.id === PROTECTED_SUPER_ADMIN_ID)) {
    throw new Error('Security Guard: Super Admin MFA cannot be reset via Sub-Admin MFA reset.');
  }

  const { data, error } = await supabase.functions.invoke('manage-admin-mfa', {
    body: { action: 'reset_mfa', admin_id: adminId },
  });

  if (error || !data?.reset) {
    let serverMsg = '';
    try {
      const errCtx = (error as any)?.context;
      if (errCtx && typeof errCtx.json === 'function') {
        const parsed = await errCtx.json();
        serverMsg = parsed?.error || '';
      }
    } catch {
      // ignore
    }
    const rawMsg = serverMsg || data?.error || error?.message || '';
    const notDeployed = /404|not found|failed to send a request|relay|edge function/i.test(rawMsg) && !serverMsg;
    const finalMsg = notDeployed
      ? 'Edge Function "manage-admin-mfa" is not deployed or unreachable. Deploy supabase/functions/manage-admin-mfa first.'
      : rawMsg || 'Failed to reset Sub-Admin MFA factors.';

    await logAdminActivity({
      action: 'reset_subadmin_mfa',
      module: 'admin_management',
      targetId: adminId,
      details: `Failed resetting MFA for ${targetEmail}`,
      result: 'error',
      errorMessage: finalMsg,
    });
    throw new Error(finalMsg);
  }

  await logAdminActivity({
    action: 'reset_subadmin_mfa',
    module: 'admin_management',
    targetId: adminId,
    details: String(data.message || `Reset MFA factors for Sub-Admin ${targetEmail}`),
    afterData: { deleted_factors: data.deleted_factors ?? 0, target_email: targetEmail },
  });

  return {
    deletedFactors: Number(data.deleted_factors ?? 0),
    message: String(data.message || `MFA reset completed for ${targetEmail}.`),
  };
}

// ====================================================================
// 1. USER MANAGEMENT (Exact base table: public.users)
// ====================================================================

function mapRawUserRow(row: any): {
  profile: UserProfile;
  matchedCol: string | null;
  explicitOnline: boolean;
} {
  const rawId = String(row.id ?? row.user_id ?? row.userId ?? row._id ?? '');
  const fullName =
    row.full_name || row.name || row.username || row.user_name || row.display_name || 'Registered User';
  const phone = String(row.mobile || row.phone || row.mobile_number || row.phone_number || row.contact || '');
  const email = String(row.email || row.user_email || '');

  const hasWalletBalanceCol =
    'wallet_balance' in row || 'balance' in row || 'wallet' in row || 'coins' in row || 'credits' in row;
  const rawWalletValue =
    row.wallet_balance ?? row.balance ?? row.wallet ?? row.coins ?? row.credits;
  const parsedWallet =
    rawWalletValue !== undefined && rawWalletValue !== null && rawWalletValue !== ''
      ? Number(rawWalletValue)
      : NaN;
  const walletBalanceAvailable = hasWalletBalanceCol && Number.isFinite(parsedWallet);
  const walletBalance = walletBalanceAvailable ? parsedWallet : 0;
  const totalEarning =
    row.total_earning !== undefined && row.total_earning !== null && Number.isFinite(Number(row.total_earning))
      ? Number(row.total_earning)
      : undefined;
  const hasBonusBalanceCol = 'bonus_balance' in row || 'bonus' in row;
  const rawBonusValue = row.bonus_balance ?? row.bonus;
  const parsedBonus =
    rawBonusValue !== undefined && rawBonusValue !== null && rawBonusValue !== ''
      ? Number(rawBonusValue)
      : NaN;
  const bonusBalanceAvailable = hasBonusBalanceCol && Number.isFinite(parsedBonus);
  const bonusBalance = bonusBalanceAvailable ? parsedBonus : 0;
  const referralCodeAvailable = 'referral_code' in row && row.referral_code !== undefined;
  const authUserIdAvailable = 'auth_user_id' in row;

  const rawStatus = String(row.account_status || row.status || '').toLowerCase();
  const isBlocked = Boolean(
    row.is_blocked || rawStatus === 'blocked' || rawStatus === 'suspended' || row.blocked === true
  );
  const isDeactivated = Boolean(
    row.is_deactivated || rawStatus === 'deactivated' || row.is_active === false
  );
  const role = String(row.role || 'user');
  const createdAt =
    row.created_at || row.createdAt || row.registration_date || row.joined_at || new Date().toISOString();
  const lastLoginAt = row.last_login_at || row.last_login || undefined;

  let matchedCol: string | null = null;
  let rawHeartbeat: unknown = null;
  for (const col of HEARTBEAT_COLUMNS) {
    if (row[col] !== undefined && row[col] !== null && row[col] !== '') {
      matchedCol = col;
      rawHeartbeat = row[col];
      break;
    }
  }

  const heartbeatMs = parsePostgresTimestampMs(rawHeartbeat);
  const isRecentlyActive =
    heartbeatMs !== null
      ? Date.now() - heartbeatMs <= ONLINE_WINDOW_MS && Date.now() - heartbeatMs >= -60000
      : false;

  const explicitOnline =
    row.is_online === true ||
    row.online === true ||
    String(row.presence || row.online_status || '').toLowerCase() === 'online';

  const presenceAvailable =
    matchedCol !== null ||
    'is_online' in row ||
    'online' in row ||
    'presence' in row ||
    'online_status' in row;

  const isOnline = !isBlocked && !isDeactivated && Boolean(explicitOnline || isRecentlyActive);

  const accountStatus = deriveUserActivityState({
    isBlocked,
    isDeactivated,
    isOnline,
    lastActivityOrLogin: (rawHeartbeat ? String(rawHeartbeat) : null) || lastLoginAt || null,
    createdAt: String(createdAt),
  });

  const customerId = row.customer_id
    ? String(row.customer_id)
    : /^\d+$/.test(rawId)
    ? `FV-${rawId}`
    : undefined;

  return {
    matchedCol,
    explicitOnline,
    profile: {
      id: rawId,
      customer_id: customerId,
      full_name: fullName,
      phone,
      email,
      wallet_balance: walletBalance,
      total_earning: totalEarning,
      bonus_balance: bonusBalance,
      is_blocked: isBlocked,
      is_deactivated: isDeactivated,
      account_status: accountStatus,
      admin_notes: row.admin_notes || '',
      referral_code: row.referral_code || undefined,
      referred_by: row.referred_by || undefined,
      referred_by_user_id:
        row.referred_by_user_id !== undefined && row.referred_by_user_id !== null
          ? String(row.referred_by_user_id)
          : null,
      is_root_user: Boolean(row.is_root_user),
      is_legacy_user: Boolean(row.is_legacy_user),
      referral_status:
        String(row.referral_status || 'active').toLowerCase() === 'disabled'
          ? 'disabled'
          : 'active',
      auth_user_id: row.auth_user_id ? String(row.auth_user_id) : null,
      role,
      bio: 'bio' in row ? (row.bio === null ? null : String(row.bio)) : undefined,
      address: 'address' in row ? (row.address === null ? null : String(row.address)) : undefined,
      nominee_name:
        'nominee_name' in row
          ? row.nominee_name === null
            ? null
            : String(row.nominee_name)
          : undefined,
      nominee_address:
        'nominee_address' in row
          ? row.nominee_address === null
            ? null
            : String(row.nominee_address)
          : undefined,
      nominee_relation:
        'nominee_relation' in row
          ? row.nominee_relation === null
            ? null
            : String(row.nominee_relation)
          : undefined,
      profile_photo_base64:
        'profile_photo_base64' in row
          ? row.profile_photo_base64 === null
            ? null
            : String(row.profile_photo_base64)
          : undefined,
      cover_photo_base64:
        'cover_photo_base64' in row
          ? row.cover_photo_base64 === null
            ? null
            : String(row.cover_photo_base64)
          : undefined,
      created_at: String(createdAt),
      last_login_at: lastLoginAt ? String(lastLoginAt) : undefined,
      last_active_at: rawHeartbeat ? String(rawHeartbeat) : undefined,
      heartbeat_source: matchedCol || (explicitOnline ? 'is_online boolean' : 'none detected'),
      is_online: isOnline,
      wallet_balance_available: walletBalanceAvailable,
      bonus_balance_available: bonusBalanceAvailable,
      referral_code_available: referralCodeAvailable,
      auth_user_id_available: authUserIdAvailable,
      presence_available: presenceAvailable,
      is_blocked_available:
        'is_blocked' in row || 'blocked' in row || 'account_status' in row || 'status' in row,
      is_deactivated_available: 'is_deactivated' in row,
      is_active_available: 'is_active' in row,
      admin_notes_available: 'admin_notes' in row,
    },
  };
}

const USER_TABLE_NAME = 'users';
const activeResolvedUsersTable = USER_TABLE_NAME;

export function getResolvedUsersTable(): string {
  return activeResolvedUsersTable;
}

export async function fetchUsersWithDiagnostics(): Promise<FeatureQueryResult<UserProfile[]>> {
  const startTime = Date.now();
  const config = getSupabaseConfig();
  const baseUrl = normalizeSupabaseUrl(config.url);
  const endpointUrl = baseUrl ? `${baseUrl}/rest/v1/${USER_TABLE_NAME}` : `/rest/v1/${USER_TABLE_NAME}`;

  if (!config.url || !config.anonKey) {
    return {
      data: [],
      status: 'unconfigured',
      error: 'Supabase URL or Anon Key is missing. Configure Supabase in the Supabase Setup tab.',
      tableProbed: USER_TABLE_NAME,
      endpointProbed: endpointUrl,
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: 0,
    };
  }

  let fullSchema = await inspectPostgrestOpenApiFull();
  let exposedSet = new Set(fullSchema.tables.map(t => t.name));

  if (fullSchema.ok && !exposedSet.has(USER_TABLE_NAME)) {
    fullSchema = await inspectPostgrestOpenApiFull(true);
    exposedSet = new Set(fullSchema.tables.map(t => t.name));
    if (fullSchema.ok && !exposedSet.has(USER_TABLE_NAME)) {
      return {
        data: [],
        status: 'error',
        error: 'PGRST205: public.users base table was not found in live schema.',
        tableProbed: USER_TABLE_NAME,
        endpointProbed: endpointUrl,
        rowCount: 0,
        detectedColumns: [],
        httpStatus: 404,
        queryDurationMs: Date.now() - startTime,
      };
    }
  }

  let detectedHeartbeatColumn: string | null = null;
  let onlineByBooleanCount = 0;

  const result = await queryExactTable<UserProfile>(
    USER_TABLE_NAME,
    (row: any) => {
      const mapped = mapRawUserRow(row);
      if (mapped.matchedCol && !detectedHeartbeatColumn) detectedHeartbeatColumn = mapped.matchedCol;
      if (mapped.explicitOnline) onlineByBooleanCount++;
      return mapped.profile;
    },
    { orderCol: 'created_at', ascending: false, limit: 1000, fetchAll: true }
  );

  const duration = Date.now() - startTime;
  const selectSuffix =
    result.detectedColumns.length > 0 ? `?select=${result.detectedColumns.join(',')}` : '';
  const queriedEndpoint = `${endpointUrl}${selectSuffix}`;

  if (result.error) {
    return {
      data: [],
      status: 'error',
      error: result.error,
      tableProbed: USER_TABLE_NAME,
      endpointProbed: queriedEndpoint,
      rowCount: 0,
      detectedColumns: [],
      httpStatus: result.httpStatus,
      queryDurationMs: duration,
    };
  }

  let diagnosticNote = '';
  if (detectedHeartbeatColumn) {
    diagnosticNote = `Presence via public.${USER_TABLE_NAME}.${detectedHeartbeatColumn} (5m Online / <30d Active / >=30d Inactive).`;
  } else if (onlineByBooleanCount > 0) {
    diagnosticNote = `Presence via boolean flag in public.${USER_TABLE_NAME}.`;
  } else if (result.detectedColumns.length > 0) {
    diagnosticNote = `No APK heartbeat column (${HEARTBEAT_COLUMNS.slice(0, 4).join(', ')}) found yet in public.${USER_TABLE_NAME}.`;
  }

  return {
    data: result.data,
    status: result.data.length === 0 ? 'empty' : 'success',
    error: null,
    tableProbed: USER_TABLE_NAME,
    endpointProbed: queriedEndpoint,
    rowCount: result.rowCount,
    detectedColumns: result.detectedColumns,
    httpStatus: result.httpStatus,
    queryDurationMs: duration,
    diagnosticNote,
  };
}

let cachedPresenceBackoff: { url: string; until: number; reason: string } | null = null;

/**
 * Lightweight polling snapshot to refresh live online & active presence
 * safely: checks OpenAPI columns FIRST so missing last_active_at / last_login_at
 * NEVER triggers repeated 42703 Postgres errors every 5 seconds.
 */
export async function fetchOnlineUserPresenceSnapshot(): Promise<{
  onlineUserIds: Set<string>;
  lastActiveMap: Map<string, string>;
  unsupported?: boolean;
  error?: string;
}> {
  const supabase = getSupabase();
  const config = getSupabaseConfig();
  if (!supabase || !config.isConfigured) {
    return { onlineUserIds: new Set(), lastActiveMap: new Map(), error: 'Not connected' };
  }

  if (
    cachedPresenceBackoff &&
    cachedPresenceBackoff.url === config.url &&
    Date.now() < cachedPresenceBackoff.until
  ) {
    return {
      onlineUserIds: new Set(),
      lastActiveMap: new Map(),
      unsupported: true,
      error: cachedPresenceBackoff.reason,
    };
  }

  try {
    const targetTable = USER_TABLE_NAME;
    const tableInfo = await getExposedTableInfo(targetTable);

    if (tableInfo.checked && !tableInfo.exists) {
      const reason = `Table public.${targetTable} not found in schema.`;
      cachedPresenceBackoff = { url: config.url, until: Date.now() + 60000, reason };
      return { onlineUserIds: new Set(), lastActiveMap: new Map(), unsupported: true, error: reason };
    }

    const availableCols = tableInfo.columns;
    if (!tableInfo.checked || availableCols.length === 0) {
      const reason = `Presence schema check skipped until public.${targetTable} columns are verified in OpenAPI.`;
      cachedPresenceBackoff = { url: config.url, until: Date.now() + 30000, reason };
      return { onlineUserIds: new Set(), lastActiveMap: new Map(), unsupported: true, error: reason };
    }

    const heartbeatColsToSelect = HEARTBEAT_COLUMNS.filter(c => availableCols.includes(c));
    const boolColsToSelect = ['is_online', 'online', 'is_blocked', 'is_deactivated', 'is_active'].filter(c =>
      availableCols.includes(c)
    );

    const idCol = availableCols.includes('id')
      ? 'id'
      : availableCols.includes('user_id')
      ? 'user_id'
      : availableCols[0];

    if (
      heartbeatColsToSelect.length === 0 &&
      !boolColsToSelect.includes('is_online') &&
      !boolColsToSelect.includes('online')
    ) {
      const reason = `Presence columns pending SQL migration on public.${targetTable}.`;
      cachedPresenceBackoff = { url: config.url, until: Date.now() + 60000, reason };
      return {
        onlineUserIds: new Set(),
        lastActiveMap: new Map(),
        unsupported: true,
        error: reason,
      };
    }

    const selectClause = Array.from(
      new Set([idCol, ...heartbeatColsToSelect, ...boolColsToSelect])
    ).join(', ');

    const { data, error } = await supabase.from(targetTable).select(selectClause).limit(1000);

    if (error || !Array.isArray(data)) {
      const msg = error?.message || 'Presence fetch skipped';
      // Back off 60s on schema/RLS errors so loop never floods Postgres logs
      cachedPresenceBackoff = { url: config.url, until: Date.now() + 60000, reason: msg };
      return {
        onlineUserIds: new Set(),
        lastActiveMap: new Map(),
        unsupported: Boolean(error?.code === '42703' || error?.code === 'PGRST204' || error?.code === '42501'),
        error: msg,
      };
    }

    const onlineUserIds = new Set<string>();
    const lastActiveMap = new Map<string, string>();
    const now = Date.now();

    for (const row of data as any[]) {
      const uid = String(row[idCol] || row.id || '');
      if (!uid || row.is_blocked || row.is_deactivated || row.is_active === false) continue;

      let rawTs: unknown = null;
      for (const col of heartbeatColsToSelect) {
        if (row[col]) {
          rawTs = row[col];
          break;
        }
      }
      if (rawTs) lastActiveMap.set(uid, String(rawTs));

      const ms = parsePostgresTimestampMs(rawTs);
      const explicitBoolOnline = row.is_online === true || row.online === true;
      if (
        explicitBoolOnline ||
        (ms !== null && now - ms <= ONLINE_WINDOW_MS && now - ms >= -60000)
      ) {
        onlineUserIds.add(uid);
      }
    }
    return { onlineUserIds, lastActiveMap };
  } catch (err: any) {
    const msg = err.message || String(err);
    cachedPresenceBackoff = { url: config.url, until: Date.now() + 30000, reason: msg };
    return { onlineUserIds: new Set(), lastActiveMap: new Map(), error: msg };
  }
}

export async function toggleUserBlockStatus(userId: string, shouldBlock: boolean): Promise<void> {
  requireAdminPermission('users');
  assertOnline('Updating user suspension status');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not connected');

  const targetTable = activeResolvedUsersTable || 'users';
  const tableInfo = await getExposedTableInfo(targetTable);
  const schemaVerified = tableInfo.checked && tableInfo.exists && tableInfo.columns.length > 0;

  if (!schemaVerified) {
    throw new Error(
      `User suspension is unavailable: schema columns for public.${targetTable} could not be verified.`
    );
  }
  if (!tableInfo.columns.includes('is_blocked')) {
    throw new Error(
      `User suspension is unavailable: column "is_blocked" is not present on public.${targetTable}.`
    );
  }

  const { data: beforeRow } = await supabase
    .from(targetTable)
    .select('id, is_blocked')
    .eq('id', userId)
    .maybeSingle();

  const payload: Record<string, any> = { is_blocked: shouldBlock };
  if (tableInfo.columns.includes('updated_at')) {
    payload.updated_at = new Date().toISOString();
  }

  const { error } = await supabase.from(targetTable).update(payload).eq('id', userId);

  if (error) {
    throw new Error(`Failed to update user block status in public.${targetTable}: ${error.message}`);
  }

  await logAdminActivity({
    action: shouldBlock ? 'suspend_user' : 'unsuspend_user',
    module: 'users',
    targetId: userId,
    details: `${shouldBlock ? 'Suspended' : 'Restored'} user account ${userId}`,
    beforeData: beforeRow ? { is_blocked: beforeRow.is_blocked } : null,
    afterData: payload,
  });
}

export async function toggleUserDeactivation(userId: string, deactivate: boolean): Promise<void> {
  requireAdminPermission('users');
  assertOnline('Updating user activation status');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not connected');

  const targetTable = activeResolvedUsersTable || 'users';
  const tableInfo = await getExposedTableInfo(targetTable);
  const schemaVerified = tableInfo.checked && tableInfo.exists && tableInfo.columns.length > 0;

  // Fail-safe: when OpenAPI inspection fails or returns no verified columns,
  // never assume optional columns (is_deactivated / updated_at) exist — update only is_active.
  const hasIsDeactivated = schemaVerified && tableInfo.columns.includes('is_deactivated');
  const hasIsActive = schemaVerified ? tableInfo.columns.includes('is_active') : true;
  const hasUpdatedAt = schemaVerified && tableInfo.columns.includes('updated_at');

  if (schemaVerified && !hasIsDeactivated && !hasIsActive) {
    throw new Error(
      `Account activation/deactivation is unavailable: neither "is_deactivated" nor "is_active" column is present on public.${targetTable}.`
    );
  }

  const selectCols = ['id'];
  if (hasIsDeactivated) selectCols.push('is_deactivated');
  if (hasIsActive) selectCols.push('is_active');

  const { data: beforeRow } = await supabase
    .from(targetTable)
    .select(selectCols.join(', '))
    .eq('id', userId)
    .maybeSingle();
  const beforeObj = (beforeRow as unknown as Record<string, any> | null) || null;

  const payload: Record<string, any> = {};
  if (hasIsDeactivated) {
    payload.is_deactivated = deactivate;
  }
  if (hasIsActive) {
    payload.is_active = !deactivate;
  }
  if (hasUpdatedAt) {
    payload.updated_at = new Date().toISOString();
  }

  const { error } = await supabase.from(targetTable).update(payload).eq('id', userId);

  if (error) {
    throw new Error(
      `Failed to ${deactivate ? 'deactivate' : 'activate'} user in public.${targetTable}: ${error.message}.`
    );
  }

  await logAdminActivity({
    action: deactivate ? 'deactivate_user' : 'activate_user',
    module: 'users',
    targetId: userId,
    details: `${deactivate ? 'Deactivated' : 'Reactivated'} user account ${userId} (user preserved, never deleted)`,
    beforeData: beforeObj
      ? {
          ...(hasIsDeactivated ? { is_deactivated: beforeObj.is_deactivated } : {}),
          ...(hasIsActive ? { is_active: beforeObj.is_active } : {}),
        }
      : null,
    afterData: payload,
  });
}

export async function updateUserAdminNotes(userId: string, notes: string): Promise<void> {
  requireAdminPermission('users');
  assertOnline('Saving user admin notes');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not connected');

  const targetTable = activeResolvedUsersTable || 'users';
  const tableInfo = await getExposedTableInfo(targetTable);
  const schemaVerified = tableInfo.checked && tableInfo.exists && tableInfo.columns.length > 0;

  if (!schemaVerified) {
    throw new Error(
      `Admin Notes are unavailable: schema columns for public.${targetTable} could not be verified.`
    );
  }
  if (!tableInfo.columns.includes('admin_notes')) {
    throw new Error(
      `Admin Notes are unavailable: column "admin_notes" is not present on public.${targetTable}.`
    );
  }

  const payload: Record<string, any> = {
    admin_notes: notes.trim(),
  };
  if (tableInfo.columns.includes('updated_at')) {
    payload.updated_at = new Date().toISOString();
  }

  const { data: beforeRow } = await supabase
    .from(targetTable)
    .select('id, admin_notes')
    .eq('id', userId)
    .maybeSingle();

  const { error } = await supabase.from(targetTable).update(payload).eq('id', userId);

  if (error) {
    throw new Error(
      `Failed to save admin notes on public.${targetTable}: ${error.message}.`
    );
  }

  await logAdminActivity({
    action: 'update_user_notes',
    module: 'users',
    targetId: userId,
    details: `Updated admin notes for user ${userId}`,
    beforeData: { admin_notes: beforeRow?.admin_notes ?? '' },
    afterData: { admin_notes: notes.trim() },
  });
}

// ====================================================================
// 2. SEAT MANAGEMENT & 180 BOOKINGS (Resolved: fundora_bookings / bookings)
// ====================================================================

const BOOKING_TABLE_CANDIDATES = ['fundora_bookings'];
let activeResolvedBookingsTable = 'fundora_bookings';

export function getResolvedBookingsTable(): string {
  return activeResolvedBookingsTable;
}

export async function fetchSeatsWithDiagnostics(): Promise<FeatureQueryResult<SeatBooking[]>> {
  const startTime = Date.now();
  const config = getSupabaseConfig();

  const emptyGrid: SeatBooking[] = [];
  for (let i = 1; i <= 180; i++) {
    emptyGrid.push({
      id: `seat-${i}`,
      seat_number: i,
      user_id: '',
      amount: 500,
      status: 'cancelled',
      booking_date: '',
    });
  }

  if (!config.url || !config.anonKey) {
    return {
      data: emptyGrid,
      status: 'unconfigured',
      error: 'Supabase URL or Anon Key is missing.',
      tableProbed: activeResolvedBookingsTable,
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: 0,
    };
  }

  const fullSchema = await inspectPostgrestOpenApiFull();
  const exposedSet = new Set(fullSchema.tables.map(t => t.name));

  let candidates = BOOKING_TABLE_CANDIDATES;
  if (fullSchema.ok) {
    const present = BOOKING_TABLE_CANDIDATES.filter(t => exposedSet.has(t));
    if (present.length === 0) {
      return {
        data: emptyGrid,
        status: 'error',
        error: 'PGRST205: public.fundora_bookings base table not found in live Supabase schema.',
        tableProbed: 'fundora_bookings',
        rowCount: 0,
        detectedColumns: [],
        httpStatus: 404,
        queryDurationMs: Date.now() - startTime,
      };
    }
    candidates = present;
  }

  // Prefer fundora_bookings (confirmed 14 prod rows) unless missing/empty and sibling has rows
  let rawResult: DirectQueryResult<any> | null = null;
  for (const tbl of candidates) {
    const res = await queryExactTable<any>(tbl, row => row, { limit: 1000 });
    if (!res.error) {
      if (!rawResult || (rawResult.rowCount === 0 && res.rowCount > 0)) {
        rawResult = res;
        activeResolvedBookingsTable = tbl;
      }
      if (res.rowCount > 0) break;
    } else if (!rawResult) {
      rawResult = res;
    }
  }

  const duration = Date.now() - startTime;
  const finalResult = rawResult!;

  if (finalResult.error) {
    return {
      data: emptyGrid,
      status: 'error',
      error: finalResult.error,
      tableProbed: finalResult.tableName,
      rowCount: 0,
      detectedColumns: finalResult.detectedColumns,
      httpStatus: finalResult.httpStatus,
      queryDurationMs: duration,
    };
  }

  // Prioritize active bookings: confirmed > active pending > expired > cancelled/rejected
  const normalizeBookingStatus = (row: any): SeatBooking['status'] => {
    const rawStatus = String(row.status || row.booking_status || 'confirmed').toLowerCase();
    if (rawStatus === 'confirmed' || rawStatus === 'approved') return 'confirmed';
    if (rawStatus === 'pending') {
      const expMs = parsePostgresTimestampMs(row.expires_at);
      if (expMs !== null && expMs < Date.now()) return 'expired';
      return 'pending';
    }
    if (rawStatus === 'expired') return 'expired';
    if (rawStatus === 'rejected') return 'rejected';
    return 'cancelled';
  };

  const priority = (s: SeatBooking['status']) => {
    if (s === 'confirmed') return 4;
    if (s === 'pending') return 3;
    if (s === 'expired') return 2;
    return 1;
  };

  const bookingMap = new Map<number, any>();
  const confirmedCountBySeat = new Map<number, number>();
  for (const b of finalResult.data) {
    const seatNum = Number(
      b.seat_number ?? b.seat_no ?? b.seat ?? b.seat_id ?? b.ticket_number ?? b.ticket_no
    );
    if (seatNum >= 1 && seatNum <= 180) {
      const normStatus = normalizeBookingStatus(b);
      if (normStatus === 'confirmed') {
        confirmedCountBySeat.set(seatNum, (confirmedCountBySeat.get(seatNum) || 0) + 1);
      }
      const existing = bookingMap.get(seatNum);
      if (!existing) {
        bookingMap.set(seatNum, { ...b, __normStatus: normStatus });
      } else {
        const curP = priority(normStatus);
        const prevP = priority(existing.__normStatus);
        if (curP > prevP) {
          bookingMap.set(seatNum, { ...b, __normStatus: normStatus });
        }
      }
    }
  }

  const full180Seats: SeatBooking[] = [];
  for (let seatNum = 1; seatNum <= 180; seatNum++) {
    const booked = bookingMap.get(seatNum);
    if (booked) {
      const status: SeatBooking['status'] = booked.__normStatus;
      const proofSafe = sanitizeProofSource(
        booked.proof_image_base64 || booked.screenshot_url || booked.receipt_url
      );

      full180Seats.push({
        id: String(booked.id || `seat-${seatNum}`),
        seat_number: seatNum,
        user_id: String(
          booked.user_id ||
            booked.userId ||
            booked.customer_id ||
            booked.user_mobile ||
            booked.user_name ||
            booked.user_phone ||
            ''
        ),
        customer_id: booked.customer_id ? String(booked.customer_id) : undefined,
        user_name: booked.user_name || booked.userName || booked.full_name || undefined,
        user_phone:
          booked.user_mobile || booked.user_phone || booked.userPhone || booked.phone || booked.mobile || undefined,
        amount: Number(booked.amount ?? booked.price ?? 500),
        status,
        booking_date:
          booked.payment_submitted_at ||
          booked.booking_date ||
          booked.bookingDate ||
          booked.created_at ||
          new Date().toISOString(),
        utr_reference:
          booked.utr_number || booked.transaction_id || booked.tx_id || booked.utr || undefined,
        sender_upi_id: booked.sender_upi_id || booked.upi_id || undefined,
        qr_payload: booked.qr_payload || undefined,
        proof_image_base64: proofSafe,
        png_uploaded_at: booked.png_uploaded_at || undefined,
        payment_submitted_at: booked.payment_submitted_at || undefined,
        expires_at: booked.expires_at || undefined,
        confirmed_count_for_seat: confirmedCountBySeat.get(seatNum) || 0,
        payment_method: booked.payment_method || booked.method || (booked.sender_upi_id ? 'UPI' : undefined),
        notes: booked.notes || booked.admin_notes || undefined,
        created_at: booked.created_at || undefined,
        updated_at: booked.updated_at || undefined,
      });
    } else {
      full180Seats.push({
        id: `seat-${seatNum}`,
        seat_number: seatNum,
        user_id: '',
        amount: 500,
        status: 'cancelled',
        booking_date: '',
        confirmed_count_for_seat: 0,
      });
    }
  }

  return {
    data: full180Seats,
    status: finalResult.rowCount === 0 ? 'empty' : 'success',
    error: null,
    tableProbed: activeResolvedBookingsTable,
    rowCount: finalResult.rowCount,
    detectedColumns: finalResult.detectedColumns,
    httpStatus: finalResult.httpStatus,
    queryDurationMs: duration,
  };
}

export async function fetchSeatBookingHistory(seatNumber: number): Promise<SeatBooking[]> {
  const supabase = getSupabase();
  if (!supabase) return [];
  const targetTable = activeResolvedBookingsTable || 'fundora_bookings';
  try {
    const info = await getExposedTableInfo(targetTable);
    if (info.checked && !info.exists) return [];

    let q = supabase.from(targetTable).select('*').eq('seat_number', seatNumber);
    if (info.columns.length === 0 || info.columns.includes('created_at')) {
      q = q.order('created_at', { ascending: false });
    }
    const { data, error } = await q;

    if (error || !Array.isArray(data)) return [];
    return data.map((booked: any) => {
      const rawStatus = String(booked.status || 'confirmed').toLowerCase();
      let status: SeatBooking['status'] = 'confirmed';
      if (rawStatus === 'pending') {
        const expMs = parsePostgresTimestampMs(booked.expires_at);
        status = expMs !== null && expMs < Date.now() ? 'expired' : 'pending';
      } else if (rawStatus === 'expired') status = 'expired';
      else if (rawStatus === 'rejected') status = 'rejected';
      else if (rawStatus === 'cancelled' || rawStatus === 'available') status = 'cancelled';

      return {
        id: String(booked.id || `seat-${seatNumber}`),
        seat_number: seatNumber,
        user_id: String(booked.user_id || booked.userId || booked.customer_id || ''),
        customer_id: booked.customer_id ? String(booked.customer_id) : undefined,
        user_name: booked.user_name || booked.userName || booked.full_name || undefined,
        user_phone: booked.user_mobile || booked.user_phone || booked.userPhone || booked.phone || undefined,
        amount: Number(booked.amount ?? booked.price ?? 500),
        status,
        booking_date: booked.payment_submitted_at || booked.booking_date || booked.created_at || '',
        utr_reference: booked.utr_number || booked.transaction_id || booked.tx_id || booked.utr || undefined,
        sender_upi_id: booked.sender_upi_id || booked.upi_id || undefined,
        qr_payload: booked.qr_payload || undefined,
        proof_image_base64: sanitizeProofSource(booked.proof_image_base64 || booked.screenshot_url),
        png_uploaded_at: booked.png_uploaded_at || undefined,
        payment_submitted_at: booked.payment_submitted_at || undefined,
        expires_at: booked.expires_at || undefined,
        notes: booked.admin_notes || booked.rejection_reason || undefined,
        created_at: booked.created_at,
        updated_at: booked.updated_at,
      };
    });
  } catch {
    return [];
  }
}

export async function updateSeatStatus(
  bookingIdentifier: string,
  newStatus: 'confirmed' | 'pending' | 'cancelled' | 'rejected',
  opts?: { seatNumber?: number; note?: string }
): Promise<void> {
  const ctx = requireAdminPermission('bookings');
  assertOnline('Updating 180-seat booking status');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not connected');

  const bookingId = String(bookingIdentifier || '').trim();
  if (!bookingId || bookingId.startsWith('seat-')) {
    throw new Error('Cannot update an unbooked placeholder slot. Select an actual booking record ID.');
  }
  if (opts?.seatNumber !== undefined && (opts.seatNumber < 1 || opts.seatNumber > 180)) {
    throw new Error(`Invalid seat number ${opts.seatNumber}. Must be between 1 and 180.`);
  }

  let action: 'approve' | 'reject' | 'release';
  if (newStatus === 'confirmed') action = 'approve';
  else if (newStatus === 'rejected') action = 'reject';
  else if (newStatus === 'cancelled') action = 'release';
  else {
    throw new Error(
      'Reverting a booking back to "pending" is disabled; only approve, reject, or release actions are permitted.'
    );
  }

  const targetTable = activeResolvedBookingsTable || 'fundora_bookings';
  if (targetTable !== 'fundora_bookings') {
    throw new Error(`Unsupported booking table "${targetTable}". Expected public.fundora_bookings.`);
  }

  const { data: currentRow, error: fetchErr } = await supabase
    .from(targetTable)
    .select('id, seat_number, status')
    .eq('id', bookingId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed loading booking #${bookingId}: ${fetchErr.message}`);
  }
  if (!currentRow) {
    throw new Error(`Booking record #${bookingId} not found in public.${targetTable}.`);
  }

  const rpcAvailable = await isRpcAvailableInOpenApi('verify_booking_payment_atomic');
  if (rpcAvailable !== true) {
    throw new Error(
      'Atomic RPC public.verify_booking_payment_atomic is not deployed in Supabase. Run Migration 01 first (direct client seat status updates are disabled for security).'
    );
  }

  const resolvedSeatNum = Number(currentRow.seat_number || opts?.seatNumber || 0);
  const { error: rpcErr } = await supabase.rpc('verify_booking_payment_atomic', {
    p_booking_id: String(bookingId),
    p_action: action,
    p_admin_email: ctx.email,
    p_note: opts?.note?.trim() || null,
  });

  if (rpcErr) {
    throw new Error(rpcErr.message);
  }

  await logAdminActivity({
    action: `seat_${action}_atomic`,
    module: 'bookings',
    targetId: bookingId,
    details: `Atomically updated booking #${bookingId} (Seat #${resolvedSeatNum}) via verify_booking_payment_atomic(${action})`,
    beforeData: { status: currentRow.status },
    afterData: { status: newStatus, action },
  });
}

// ====================================================================
// 3. WINNER MANAGEMENT (Exact base table: public.fundora_winners)
// ====================================================================

const WINNER_TABLE_CANDIDATES = ['fundora_winners'];
let activeResolvedWinnersTable = 'fundora_winners';

export async function fetchWinnersWithDiagnostics(): Promise<FeatureQueryResult<Winner[]>> {
  const startTime = Date.now();
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    return {
      data: [],
      status: 'unconfigured',
      error: 'Supabase credentials missing.',
      tableProbed: 'fundora_winners',
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: 0,
    };
  }

  const fullSchema = await inspectPostgrestOpenApiFull();
  const exposedSet = new Set(fullSchema.tables.map(t => t.name));

  let candidates = WINNER_TABLE_CANDIDATES;
  if (fullSchema.ok) {
    const present = WINNER_TABLE_CANDIDATES.filter(t => exposedSet.has(t));
    if (present.length === 0) {
      return {
        data: [],
        status: 'error',
        error: 'PGRST205: No winners table found in live Supabase schema.',
        tableProbed: 'fundora_winners',
        rowCount: 0,
        detectedColumns: [],
        httpStatus: 404,
        queryDurationMs: Date.now() - startTime,
      };
    }
    candidates = present;
  }

  const mapWinnerRow = (row: any): Winner => {
    const rawId = String(row.id || `winner-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    const month = String(row.draw_month || row.month_name || row.month || row.event_month || 'Current Month');
    const prizeTitle = String(row.prize_title || row.prize_name || row.prize || row.rank || 'Grand Prize');
    const rawPrizeVal = row.prize_amount ?? row.winning_amount ?? row.amount ?? row.reward ?? 0;
    const prizeAmount =
      typeof rawPrizeVal === 'number'
        ? rawPrizeVal
        : Number(String(rawPrizeVal).replace(/[^0-9.]/g, '') || 0);
    const winnerName = String(row.user_name || row.winner_name || row.name || 'Declared Winner');
    const winnerPhone = String(row.user_phone || row.winner_phone || row.winner_mobile || row.phone || row.mobile || '');
    const seatNumber = row.seat_number ?? row.winning_seat ?? row.ticket_no ?? 0;
    const isPublished = row.is_published !== undefined ? Boolean(row.is_published) : Boolean(row.published ?? true);
    const announcedAt = String(row.published_at || row.announced_at || row.created_at || row.draw_date || new Date().toISOString());

    return {
      id: rawId,
      draw_month: month,
      seat_number: Number(seatNumber),
      booking_id: row.booking_id ? String(row.booking_id) : null,
      user_id: String(row.user_id || row.customer_id || ''),
      user_name: winnerName,
      user_phone: winnerPhone,
      prize_title: prizeTitle,
      prize_amount: Number.isFinite(prizeAmount) ? prizeAmount : 0,
      winner_date: row.winner_date || row.draw_date || announcedAt.slice(0, 10),
      is_published: isPublished,
      published_at: announcedAt,
      broadcast_status: row.broadcast_status || (isPublished ? 'queued' : 'not_sent'),
      broadcast_error: row.broadcast_error || null,
      broadcast_at: row.broadcast_at || null,
      created_at: announcedAt,
    };
  };

  let chosen: DirectQueryResult<Winner> | null = null;
  for (const tbl of candidates) {
    const res = await queryExactTable<Winner>(tbl, mapWinnerRow, { orderCol: 'created_at', ascending: false });
    if (!res.error) {
      if (!chosen || (chosen.rowCount === 0 && res.rowCount > 0)) {
        chosen = res;
        activeResolvedWinnersTable = tbl;
      }
      if (res.rowCount > 0) break;
    } else if (!chosen) {
      chosen = res;
    }
  }

  const duration = Date.now() - startTime;
  const result = chosen!;

  if (result.error) {
    return {
      data: [],
      status: 'error',
      error: result.error,
      tableProbed: result.tableName,
      rowCount: 0,
      detectedColumns: [],
      httpStatus: result.httpStatus,
      queryDurationMs: duration,
    };
  }

  return {
    data: result.data,
    status: result.data.length === 0 ? 'empty' : 'success',
    error: null,
    tableProbed: activeResolvedWinnersTable,
    rowCount: result.rowCount,
    detectedColumns: result.detectedColumns,
    httpStatus: result.httpStatus,
    queryDurationMs: duration,
  };
}

export async function publishMonthlyWinner(params: {
  month: string;
  prize_name: string;
  prize_amount: number;
  winner_name: string;
  winner_phone: string;
  seat_number?: number;
  booking_id?: string | null;
  user_id?: string;
  winner_date?: string;
  is_published?: boolean;
  sendBroadcast?: boolean;
}): Promise<{ winnerId?: string; broadcastStatus: 'not_sent' | 'queued' | 'sent' | 'failed'; broadcastNote: string }> {
  requireAdminPermission('winners');
  assertOnline('Publishing monthly winner');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected');

  const targetTable = activeResolvedWinnersTable || 'fundora_winners';
  const isPublished = params.is_published !== false;

  const rpcAvailable = await isRpcAvailableInOpenApi('publish_monthly_winner');
  if (rpcAvailable !== true) {
    throw new Error(
      'Atomic RPC public.publish_monthly_winner is not deployed in Supabase. Run Migration 01 before saving or publishing winners (direct client inserts are disabled for safety).'
    );
  }

  const validatedWinnerDate = params.winner_date?.trim()
    ? normalizeCampaignDate(params.winner_date, 'Winner Date')
    : null;

  const { data: rpcWinnerId, error: rpcError } = await supabase.rpc('publish_monthly_winner', {
    p_month: params.month.trim(),
    p_prize_name: params.prize_name.trim(),
    p_prize_amount: Number(params.prize_amount) || 0,
    p_winner_name: params.winner_name.trim(),
    p_winner_phone: params.winner_phone.trim(),
    p_seat_number: params.seat_number ?? null,
    p_booking_id: params.booking_id ? String(params.booking_id).trim() : null,
    p_winner_date: validatedWinnerDate,
    p_is_published: isPublished,
  });

  if (rpcError) {
    throw new Error(rpcError.message);
  }

  const savedWinnerId = rpcWinnerId ? String(rpcWinnerId) : undefined;
  let broadcastStatus: 'not_sent' | 'queued' | 'sent' | 'failed' = 'not_sent';
  let broadcastNote = `Saved to public.${targetTable} (no push broadcast requested).`;
  let broadcastAt: string | null = null;
  let broadcastError: string | null = null;

  if (isPublished && params.sendBroadcast) {
    try {
      const title = `Winner Announced — ${params.month}!`;
      const message = `Congratulations ${params.winner_name} (Seat #${params.seat_number || '-'}) on winning ${params.prize_name}!`;
      const sentNotif = await sendAppNotification(title, message, 'all', {
        notificationType: 'winner',
      });
      if (sentNotif.delivery_status === 'sent') {
        broadcastStatus = 'sent';
        broadcastAt = new Date().toISOString();
        broadcastNote = `Winner published & FCM push delivered (${sentNotif.delivery_count ?? 0} device(s)).`;
      } else if (sentNotif.delivery_status === 'partial') {
        broadcastStatus = 'queued';
        broadcastAt = new Date().toISOString();
        broadcastError = sentNotif.failed_reason || `${sentNotif.failed_count ?? 0} device(s) failed delivery.`;
        broadcastNote = `Winner published with partial FCM push (${sentNotif.delivery_count ?? 0} sent, ${sentNotif.failed_count ?? 0} failed). ${sentNotif.failed_reason || ''}`.trim();
      } else if (sentNotif.delivery_status === 'failed') {
        broadcastStatus = 'failed';
        broadcastError = sentNotif.failed_reason || 'FCM delivery failed.';
        broadcastNote = `Winner published, but push broadcast failed: ${broadcastError}`;
      } else {
        broadcastStatus = 'queued';
        broadcastError = sentNotif.failed_reason || null;
        broadcastNote = sentNotif.failed_reason
          ? `Winner published & queued in public.notifications (${sentNotif.failed_reason}).`
          : 'Winner published & saved into public.notifications feed as queued (FCM not dispatched).';
      }
    } catch (bErr: any) {
      broadcastStatus = 'failed';
      broadcastError = bErr?.message || String(bErr);
      broadcastNote = `Winner saved, but notification broadcast failed: ${broadcastError}`;
    }

    if (savedWinnerId) {
      const { filtered: bUpdate } = await filterPayloadToExistingColumns(targetTable, {
        broadcast_status: broadcastStatus,
        broadcast_at: broadcastAt,
        broadcast_error: broadcastError,
      });
      if (Object.keys(bUpdate).length > 0) {
        await supabase.from(targetTable).update(bUpdate).eq('id', savedWinnerId);
      }
    }
  }

  await logAdminActivity({
    action: isPublished ? 'publish_winner_atomic' : 'save_winner_draft_atomic',
    module: 'winners',
    targetId: savedWinnerId || String(params.seat_number || ''),
    details: `${isPublished ? 'Published' : 'Drafted'} winner ${params.winner_name} (Seat #${params.seat_number || '-'}) for ${params.month} · Broadcast: ${broadcastStatus}`,
    afterData: { ...params, winnerId: savedWinnerId, broadcastStatus },
  });

  return { winnerId: savedWinnerId, broadcastStatus, broadcastNote };
}

export async function rebroadcastWinnerAnnouncement(
  winner: Winner
): Promise<{ broadcastStatus: 'queued' | 'sent' | 'failed'; broadcastNote: string }> {
  requireAdminPermission('winners');
  assertOnline('Rebroadcasting winner announcement');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected');

  const targetTable = activeResolvedWinnersTable || 'fundora_winners';
  let broadcastStatus: 'queued' | 'sent' | 'failed' = 'queued';
  let broadcastError: string | null = null;
  let broadcastAt: string | null = null;
  let broadcastNote = '';

  const sentNotif = await sendAppNotification(
    `Winner Announced — ${winner.draw_month}!`,
    `Congratulations ${winner.user_name} (Seat #${winner.seat_number}) on winning ${winner.prize_title}!`,
    'all',
    { notificationType: 'winner' }
  );

  if (sentNotif.delivery_status === 'sent') {
    broadcastStatus = 'sent';
    broadcastAt = new Date().toISOString();
    broadcastNote = `FCM push delivered (${sentNotif.delivery_count ?? 0} device(s)) for ${winner.user_name}.`;
  } else if (sentNotif.delivery_status === 'partial') {
    broadcastStatus = 'queued';
    broadcastAt = new Date().toISOString();
    broadcastError = sentNotif.failed_reason || `${sentNotif.failed_count ?? 0} device(s) failed delivery.`;
    broadcastNote = `Partial FCM delivery (${sentNotif.delivery_count ?? 0} sent, ${sentNotif.failed_count ?? 0} failed).`;
  } else if (sentNotif.delivery_status === 'failed') {
    broadcastStatus = 'failed';
    broadcastError = sentNotif.failed_reason || 'FCM delivery failed.';
    broadcastNote = `Winner broadcast failed: ${broadcastError}`;
  } else {
    broadcastStatus = 'queued';
    broadcastError = sentNotif.failed_reason || null;
    broadcastNote = sentNotif.failed_reason
      ? `Queued in public.notifications (${sentNotif.failed_reason}).`
      : `Broadcast queued for ${winner.user_name} in public.notifications.`;
  }

  const { filtered: bUpdate } = await filterPayloadToExistingColumns(targetTable, {
    broadcast_status: broadcastStatus,
    broadcast_at: broadcastAt,
    broadcast_error: broadcastError,
  });
  if (Object.keys(bUpdate).length > 0) {
    await supabase.from(targetTable).update(bUpdate).eq('id', winner.id);
  }

  return { broadcastStatus, broadcastNote };
}

export async function updateWinnerRecord(
  winnerId: string,
  updates: Partial<{
    draw_month: string;
    seat_number: number;
    user_name: string;
    user_phone: string;
    prize_title: string;
    prize_amount: number;
    winner_date: string;
    booking_id: string | null;
    is_published: boolean;
  }>
): Promise<void> {
  requireAdminPermission('winners');
  assertOnline('Updating winner record');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected');

  const targetTable = activeResolvedWinnersTable || 'fundora_winners';

  const { data: beforeRow } = await supabase
    .from(targetTable)
    .select('*')
    .eq('id', winnerId)
    .maybeSingle();

  const payload: Record<string, any> = {};
  if (updates.draw_month !== undefined) {
    payload.month_name = updates.draw_month;
    payload.draw_month = updates.draw_month;
    payload.month = updates.draw_month;
  }
  if (updates.seat_number !== undefined) payload.seat_number = updates.seat_number;
  if (updates.user_name !== undefined) {
    payload.user_name = updates.user_name;
    payload.winner_name = updates.user_name;
  }
  if (updates.user_phone !== undefined) {
    payload.winner_mobile = updates.user_phone;
    payload.user_phone = updates.user_phone;
    payload.winner_phone = updates.user_phone;
  }
  if (updates.prize_title !== undefined) {
    payload.prize_title = updates.prize_title;
    payload.prize_name = updates.prize_title;
  }
  if (updates.prize_amount !== undefined) {
    payload.prize_amount = updates.prize_amount;
    payload.winning_amount = String(updates.prize_amount);
  }
  if (updates.winner_date !== undefined && updates.winner_date.trim()) {
    const cleanDate = normalizeCampaignDate(updates.winner_date, 'Winner Date');
    payload.winner_date = cleanDate;
    payload.draw_date = cleanDate;
  }
  if (updates.booking_id !== undefined) {
    const cleanBid = updates.booking_id ? String(updates.booking_id).trim() : '';
    if (!cleanBid) {
      payload.booking_id = null;
    } else if (/^\d+$/.test(cleanBid)) {
      payload.booking_id = Number(cleanBid);
    } else {
      payload.booking_id = cleanBid;
    }
  }
  if (updates.is_published !== undefined) {
    payload.is_published = updates.is_published;
    payload.published_at = updates.is_published ? new Date().toISOString() : null;
  }

  const { filtered } = await filterPayloadToExistingColumns(targetTable, payload);
  const { error } = await supabase.from(targetTable).update(filtered).eq('id', winnerId);
  if (error) {
    throw new Error(`Failed to update winner in public.${targetTable}: ${error.message}`);
  }

  await logAdminActivity({
    action: 'update_winner',
    module: 'winners',
    targetId: winnerId,
    details: `Updated winner record ${winnerId}`,
    beforeData: beforeRow || null,
    afterData: filtered,
  });
}

// ====================================================================
// 4. PAYMENT, DEPOSITS, WITHDRAWALS & ATOMIC LEDGER RPCs
// ====================================================================

const PAYMENT_BASE_TABLE_CANDIDATES = [
  'payment_requests',
  'fundora_withdrawals',
  'fundora_bookings',
];

let activeResolvedPaymentTable = 'payment_requests';
let activeResolvedWithdrawalTable = 'fundora_withdrawals';

export function getResolvedPaymentTables(): { primary: string; withdrawal: string } {
  return {
    primary: activeResolvedPaymentTable,
    withdrawal: activeResolvedWithdrawalTable,
  };
}

function mapPaymentRow(row: any, sourceTable: string): PaymentTransaction | null {
  if (sourceTable === 'fundora_bookings') {
    const hasPaymentInfo =
      Boolean(row.utr_number || row.proof_image_base64 || row.payment_submitted_at || row.sender_upi_id) ||
      String(row.status || '').toLowerCase() === 'pending';
    if (!hasPaymentInfo) return null;

    const rawStatus = String(row.status || 'pending').toLowerCase();
    let status: PaymentStatus = 'pending';
    if (rawStatus === 'confirmed' || rawStatus === 'approved') status = 'approved';
    else if (rawStatus === 'rejected' || rawStatus === 'cancelled' || rawStatus === 'expired') status = 'rejected';

    return {
      id: String(row.id),
      user_id: String(row.customer_id || row.user_id || row.user_mobile || ''),
      customer_id: row.customer_id ? String(row.customer_id) : undefined,
      seat_number: row.seat_number !== undefined ? Number(row.seat_number) : undefined,
      user_name: row.user_name || undefined,
      user_phone: row.user_mobile || row.user_phone || undefined,
      type: 'booking',
      amount: Number(row.amount ?? 500),
      utr_id: row.utr_number || row.transaction_id || undefined,
      upi_id: row.sender_upi_id || row.upi_id || undefined,
      payment_method: row.sender_upi_id ? 'UPI' : 'UPI / QR',
      screenshot_url: sanitizeProofSource(row.proof_image_base64 || row.screenshot_url),
      source_table: 'fundora_bookings',
      status,
      admin_notes: row.admin_notes || undefined,
      rejection_reason: row.rejection_reason || undefined,
      verified_by: row.verified_by || undefined,
      verified_at: row.verified_at || undefined,
      created_at: String(row.payment_submitted_at || row.created_at || new Date().toISOString()),
      updated_at: row.updated_at ? String(row.updated_at) : undefined,
    };
  }

  const rawId = String(row.id || `tx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  const defaultType =
    sourceTable.includes('withdraw') || sourceTable.includes('payout') ? 'withdrawal' : 'deposit';
  const rawType = String(row.type || row.transaction_type || row.tx_type || row.kind || defaultType).toLowerCase();
  let type: 'deposit' | 'withdrawal' | 'booking' | 'bonus' | 'refund' = 'deposit';
  if (rawType.includes('with') || rawType.includes('payout') || rawType.includes('debit')) type = 'withdrawal';
  else if (rawType.includes('book') || rawType.includes('seat')) type = 'booking';
  else if (rawType.includes('bon')) type = 'bonus';
  else if (rawType.includes('ref')) type = 'refund';

  const rawStatus = String(row.status || row.payment_status || row.state || 'pending').toLowerCase();
  let status: PaymentStatus = 'pending';
  if (rawStatus === 'processing' || rawStatus === 'in_progress') {
    status = 'processing';
  } else if (rawStatus === 'completed' || rawStatus === 'paid' || rawStatus === 'settled') {
    status = type === 'withdrawal' ? 'completed' : 'approved';
  } else if (
    rawStatus.includes('app') ||
    rawStatus === 'success' ||
    rawStatus === 'succeeded' ||
    rawStatus === 'verified'
  ) {
    status = 'approved';
  } else if (
    rawStatus.includes('rej') ||
    rawStatus === 'failed' ||
    rawStatus === 'declined' ||
    rawStatus === 'cancelled'
  ) {
    status = 'rejected';
  }

  const rawAccountDetails = row.account_details ? String(row.account_details).trim() : '';
  const bankAcct =
    row.bank_account ||
    row.account_number ||
    (rawAccountDetails && !rawAccountDetails.includes('@') ? rawAccountDetails : undefined);
  const upi =
    row.upi_id ||
    row.sender_upi_id ||
    row.vpa ||
    row.upi ||
    (rawAccountDetails && rawAccountDetails.includes('@') ? rawAccountDetails : undefined);

  return {
    id: rawId,
    user_id: String(row.user_id || row.userId || row.customer_id || row.user_mobile || ''),
    customer_id: row.customer_id ? String(row.customer_id) : undefined,
    user_name: row.user_name || row.name || row.full_name || undefined,
    user_phone: row.user_phone || row.user_mobile || row.phone || row.mobile || undefined,
    type,
    amount: Number(row.amount ?? row.tx_amount ?? row.withdraw_amount ?? row.deposit_amount ?? row.value ?? 0),
    utr_id:
      row.utr_number ||
      row.utr_id ||
      row.utr ||
      row.transaction_id ||
      row.ref_no ||
      row.reference_id ||
      undefined,
    upi_id: upi,
    bank_account: bankAcct,
    ifsc_code: row.ifsc_code || row.ifsc || undefined,
    account_holder: row.account_holder || row.beneficiary_name || undefined,
    payout_destination_masked: rawAccountDetails
      ? maskBankOrUpi(rawAccountDetails)
      : bankAcct
      ? maskBankOrUpi(bankAcct)
      : maskBankOrUpi(upi),
    payout_reference: row.payout_reference || row.payout_utr || row.utr_number || row.utr_id || undefined,
    payment_method: row.payment_method || row.method || (bankAcct ? 'Bank Transfer' : 'UPI'),
    screenshot_url: sanitizeProofSource(
      row.proof_image_base64 || row.screenshot_url || row.receipt_url || row.proof_url || row.image_url
    ),
    source_table: sourceTable,
    status,
    admin_notes: row.admin_notes || row.remark || row.remarks || row.notes || undefined,
    rejection_reason: row.rejection_reason || undefined,
    verified_by: row.verified_by || row.approved_by || undefined,
    verified_at: row.verified_at || undefined,
    processed_at: row.processed_at || undefined,
    created_at: String(row.created_at || row.createdAt || row.requested_at || new Date().toISOString()),
    updated_at: row.updated_at ? String(row.updated_at) : undefined,
  };
}

export async function fetchPaymentsWithDiagnostics(): Promise<FeatureQueryResult<PaymentTransaction[]>> {
  const startTime = Date.now();
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    return {
      data: [],
      status: 'unconfigured',
      error: 'Supabase credentials missing.',
      tableProbed: 'fundora_bookings',
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: 0,
    };
  }

  const fullSchema = await inspectPostgrestOpenApiFull();
  const exposedNames = new Set(fullSchema.tables.map(t => t.name));

  let tablesToQuery: string[] = [];
  if (fullSchema.ok) {
    // Query only verified base tables; never query SQL views (deposits, withdrawals)
    tablesToQuery = PAYMENT_BASE_TABLE_CANDIDATES.filter(name => exposedNames.has(name));
  } else {
    tablesToQuery = ['payment_requests', 'fundora_withdrawals', 'fundora_bookings'];
  }

  if (fullSchema.ok && tablesToQuery.length === 0) {
    return {
      data: [],
      status: 'error',
      error: `PGRST205: No payment/booking/withdrawal base table found in live Supabase public schema.`,
      tableProbed: 'fundora_bookings',
      rowCount: 0,
      detectedColumns: [],
      httpStatus: 404,
      queryDurationMs: Date.now() - startTime,
    };
  }

  const combinedData: PaymentTransaction[] = [];
  const connectedTables: string[] = [];
  const allDetectedColumns = new Set<string>();
  const seenKeys = new Set<string>();
  let firstError: DirectQueryResult<PaymentTransaction | null> | null = null;

  for (const tableName of tablesToQuery) {
    const res = await queryExactTable<PaymentTransaction | null>(tableName, row =>
      mapPaymentRow(row, tableName)
    );
    if (!res.error) {
      connectedTables.push(tableName);
      res.detectedColumns.forEach(c => allDetectedColumns.add(c));
      for (const tx of res.data) {
        if (!tx) continue;
        const dedupKey = `${tx.source_table}:${tx.type}:${tx.id}`;
        if (!seenKeys.has(dedupKey)) {
          seenKeys.add(dedupKey);
          combinedData.push(tx);
        }
      }
    } else if (!firstError) {
      firstError = res;
    }
  }

  const duration = Date.now() - startTime;

  if (connectedTables.length > 0) {
    activeResolvedPaymentTable = connectedTables.includes('payment_requests')
      ? 'payment_requests'
      : connectedTables.includes('fundora_bookings')
      ? 'fundora_bookings'
      : connectedTables[0];
    const withdrawalSpecific = connectedTables.find(
      t => t.includes('withdraw') || t.includes('payout')
    );
    activeResolvedWithdrawalTable = withdrawalSpecific || activeResolvedPaymentTable;

    // Annotate duplicate normalized UTR counts and multi-confirmed seat anomalies
    const utrCounts = new Map<string, number>();
    const confirmedSeatCounts = new Map<number, number>();
    for (const tx of combinedData) {
      const norm = normalizeUtr(tx.utr_id);
      if (norm) {
        utrCounts.set(norm, (utrCounts.get(norm) || 0) + 1);
      }
      if (tx.source_table === 'fundora_bookings' && tx.seat_number && tx.status === 'approved') {
        confirmedSeatCounts.set(tx.seat_number, (confirmedSeatCounts.get(tx.seat_number) || 0) + 1);
      }
    }

    for (const tx of combinedData) {
      const norm = normalizeUtr(tx.utr_id);
      tx.duplicate_utr_count = norm ? utrCounts.get(norm) || 1 : 0;
      if (tx.source_table === 'fundora_bookings' && tx.seat_number) {
        tx.seat_confirmed_count = confirmedSeatCounts.get(tx.seat_number) || 0;
      }
    }

    combinedData.sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
    return {
      data: combinedData,
      status: combinedData.length === 0 ? 'empty' : 'success',
      error: null,
      tableProbed: connectedTables.join(' + '),
      rowCount: combinedData.length,
      detectedColumns: Array.from(allDetectedColumns),
      httpStatus: 200,
      queryDurationMs: duration,
    };
  }

  return {
    data: [],
    status: 'error',
    error:
      firstError?.error ||
      'PGRST205: Could not find any payment/booking/withdrawal base table in the schema cache.',
    tableProbed: tablesToQuery[0] || 'fundora_bookings',
    rowCount: 0,
    detectedColumns: [],
    httpStatus: firstError?.httpStatus || 404,
    queryDurationMs: duration,
  };
}

/**
 * Resolves a short-lived signed URL for private Supabase Storage buckets or validates safe base64 image proofs.
 */
export async function resolveSignedStorageUrl(
  rawUrl?: string | null,
  defaultBucket = 'payment-proofs'
): Promise<string | null> {
  if (!rawUrl) return null;
  if (rawUrl.startsWith('content://') || rawUrl.startsWith('file://')) {
    return null; // Never attempt loading local Android URIs
  }

  // Safely support validated inline image proofs (e.g. fundora_bookings.proof_image_base64)
  if (rawUrl.startsWith('data:')) {
    const safe = sanitizeProofSource(rawUrl);
    return safe || null;
  }

  const safeMaybeBase64 = sanitizeProofSource(rawUrl);
  if (safeMaybeBase64 && safeMaybeBase64.startsWith('data:image/')) {
    return safeMaybeBase64;
  }

  const supabase = getSupabase();
  if (!supabase) return rawUrl;

  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    const pathWithoutQuery = rawUrl.split('?')[0].split('#')[0];
    const signedMatch = pathWithoutQuery.match(
      /\/storage\/v1\/object\/(?:authenticated|public|sign)\/([^/]+)\/(.+)$/
    );
    if (!signedMatch) return rawUrl;
    const [, bucket, encodedObjPath] = signedMatch;
    const objPath = decodeURIComponent(encodedObjPath);
    if (
      bucket === 'payment-proofs' ||
      bucket === 'payment-receipts' ||
      bucket === 'support-attachments'
    ) {
      const { data } = await supabase.storage.from(bucket).createSignedUrl(objPath, 300);
      if (data?.signedUrl) return data.signedUrl;
    }
    return rawUrl;
  }

  // Relative storage path
  const cleanPath = rawUrl.split('?')[0].replace(/^\/+/, '');
  const { data } = await supabase.storage.from(defaultBucket).createSignedUrl(cleanPath, 300);
  if (data?.signedUrl) return data.signedUrl;
  if (defaultBucket === 'payment-proofs') {
    const fallbackRes = await supabase.storage.from('payment-receipts').createSignedUrl(cleanPath, 300);
    if (fallbackRes.data?.signedUrl) return fallbackRes.data.signedUrl;
  }
  return rawUrl;
}

/**
 * Atomically approves a pending deposit or booking payment submission:
 * 1) For `fundora_bookings`, delegates to `verify_booking_payment_atomic` or guarded single-row seat confirmation (never credits cash wallet on seat booking).
 * 2) For `payment_requests` deposits, uses `approve_deposit_atomic` or guarded update + wallet credit with rollback safety.
 */
function classifyRpcError(
  rpcName: string,
  rpcErr: { code?: string; message?: string; details?: string | null; hint?: string | null },
  httpStatus?: number
): string {
  const code = String(rpcErr.code || '').trim();
  const message = String(rpcErr.message || 'Unknown RPC error').trim();
  const details = String(rpcErr.details || '').trim();
  const combined = `${code} ${message} ${details}`.toLowerCase();
  const ref = code || (httpStatus ? `HTTP ${httpStatus}` : 'RPC');

  if (code === 'PGRST202' || combined.includes('schema cache')) {
    return `Schema cache issue: PostgREST could not resolve public.${rpcName} (${ref}). Reload the API schema cache and confirm parameter types (p_tx_id uuid, p_admin_email text, p_note text). Details: ${message}`;
  }
  if (
    code === '42883' ||
    /function\s+.*does not exist/i.test(message) ||
    (httpStatus === 404 && !combined.includes('permission'))
  ) {
    return `Function missing: public.${rpcName} was not found in Supabase (${ref}). Details: ${message}`;
  }
  if (
    code === '42501' ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    /permission denied|insufficient privilege|not authorized|unauthorized|jwt|aal2|mfa/i.test(combined)
  ) {
    return `Permission denied executing public.${rpcName} (${ref}). Verify your session is MFA-verified and has required admin permissions. Details: ${message}`;
  }
  return `RPC execution failure in public.${rpcName} (${ref}): ${message}`;
}

export async function approveDepositAtomic(
  tx: PaymentTransaction,
  notes = 'Verified via Central Admin Panel'
): Promise<void> {
  const ctx = requireAdminPermission(tx.source_table === 'fundora_bookings' ? 'bookings' : 'payments');
  assertOnline('Approving payment');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  if (tx.status !== 'pending') {
    throw new Error(`Payment ${tx.id} is already "${tx.status}" — cannot approve twice.`);
  }

  const targetTable = tx.source_table || activeResolvedPaymentTable || 'payment_requests';

  if (targetTable === 'fundora_bookings') {
    await updateSeatStatus(tx.id, 'confirmed', {
      seatNumber: tx.seat_number,
      note: notes,
    });
    return;
  }

  if (targetTable !== 'payment_requests') {
    throw new Error(
      `Unsupported deposit table "${targetTable}". Atomic deposit approvals require public.payment_requests and approve_deposit_atomic().`
    );
  }

  // Invoke the atomic RPC directly (do not hard-block on OpenAPI introspection, which can be
  // unavailable, stale, or filtered by an earlier anon session). Never fall back to direct writes.
  const { error: rpcErr, status: rpcStatus } = await supabase.rpc('approve_deposit_atomic', {
    p_tx_id: tx.id,
    p_admin_email: ctx.email,
    p_note: notes,
  });

  if (rpcErr) {
    throw new Error(classifyRpcError('approve_deposit_atomic', rpcErr, rpcStatus));
  }

  await logAdminActivity({
    action: 'deposit_approved_atomic',
    module: 'payments',
    targetId: tx.id,
    details: `Atomically approved ₹${tx.amount} deposit (UTR: ${tx.utr_id || 'Direct'})`,
    beforeData: { status: tx.status },
    afterData: { status: 'approved', amount: tx.amount },
  });
}

export async function rejectDepositAtomic(
  tx: PaymentTransaction,
  reason: string
): Promise<void> {
  const ctx = requireAdminPermission(tx.source_table === 'fundora_bookings' ? 'bookings' : 'payments');
  assertOnline('Rejecting payment');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  if (tx.status !== 'pending') {
    throw new Error(`Payment ${tx.id} is already "${tx.status}".`);
  }

  const targetTable = tx.source_table || activeResolvedPaymentTable || 'payment_requests';

  if (targetTable === 'fundora_bookings') {
    await updateSeatStatus(tx.id, 'rejected', {
      seatNumber: tx.seat_number,
      note: reason.trim(),
    });
    return;
  }

  if (targetTable !== 'payment_requests') {
    throw new Error(
      `Unsupported deposit table "${targetTable}". Atomic deposit rejections require public.payment_requests and reject_deposit_atomic().`
    );
  }

  const rpcAvailable = await isRpcAvailableInOpenApi('reject_deposit_atomic');
  if (rpcAvailable !== true) {
    throw new Error(
      'Atomic RPC public.reject_deposit_atomic is not deployed in Supabase. Run Migration 01 first (non-atomic client deposit updates are disabled).'
    );
  }

  const { error: rpcErr } = await supabase.rpc('reject_deposit_atomic', {
    p_tx_id: tx.id,
    p_admin_email: ctx.email,
    p_reason: reason.trim(),
  });

  if (rpcErr) {
    throw new Error(rpcErr.message);
  }

  await logAdminActivity({
    action: 'deposit_rejected_atomic',
    module: 'payments',
    targetId: tx.id,
    details: `Atomically rejected ₹${tx.amount} deposit (${reason.trim()})`,
    beforeData: { status: tx.status },
    afterData: { status: 'rejected', reason: reason.trim() },
  });
}

/**
 * Atomic Withdrawal Payout state machine (strict fail-closed RPC enforcement):
 * - public.fundora_withdrawals -> process_fundora_withdrawal_atomic
 * - public.payment_requests -> process_withdrawal_atomic
 */
export async function processWithdrawalAction(
  tx: PaymentTransaction,
  nextStatus: 'processing' | 'completed' | 'rejected',
  opts?: { payoutUtr?: string; reason?: string; adminNotes?: string }
): Promise<{ warning?: string }> {
  const ctx = requireAdminPermission('withdrawals');
  assertOnline('Processing withdrawal payout');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  if (tx.status === 'completed' || tx.status === 'approved' || tx.status === 'rejected') {
    throw new Error(`Withdrawal ${tx.id} is already settled as "${tx.status}".`);
  }
  if (nextStatus === 'completed' && !opts?.payoutUtr?.trim()) {
    throw new Error('Payout confirmation UTR / Bank reference is required before marking Completed.');
  }

  const targetTable =
    tx.source_table || activeResolvedWithdrawalTable || activeResolvedPaymentTable || 'fundora_withdrawals';

  if (targetTable === 'fundora_withdrawals') {
    const rpcAvailable = await isRpcAvailableInOpenApi('process_fundora_withdrawal_atomic');
    if (rpcAvailable !== true) {
      throw new Error(
        'Atomic RPC public.process_fundora_withdrawal_atomic is not deployed in Supabase. Run Migration 01 first (non-atomic client withdrawal updates are disabled).'
      );
    }

    const { error: rpcErr } = await supabase.rpc('process_fundora_withdrawal_atomic', {
      p_withdrawal_id: String(tx.id),
      p_next_status: nextStatus,
      p_admin_email: ctx.email,
      p_payout_utr: opts?.payoutUtr?.trim() || null,
      p_reason: (opts?.reason || opts?.adminNotes)?.trim() || null,
    });

    if (rpcErr) {
      throw new Error(rpcErr.message);
    }

    await logAdminActivity({
      action: `withdrawal_${nextStatus}_atomic`,
      module: 'withdrawals',
      targetId: tx.id,
      details: `Withdrawal ₹${tx.amount} -> ${nextStatus.toUpperCase()} (${opts?.payoutUtr || opts?.reason || ''})`,
      beforeData: { status: tx.status },
      afterData: { status: nextStatus, payout_utr: opts?.payoutUtr },
    });
    return {};
  }

  if (targetTable === 'payment_requests') {
    const rpcAvailable = await isRpcAvailableInOpenApi('process_withdrawal_atomic');
    if (rpcAvailable !== true) {
      throw new Error(
        'Atomic RPC public.process_withdrawal_atomic is not deployed in Supabase. Run Migration 01 first (non-atomic client withdrawal updates are disabled).'
      );
    }

    const { error: rpcErr } = await supabase.rpc('process_withdrawal_atomic', {
      p_tx_id: tx.id,
      p_next_status: nextStatus,
      p_admin_email: ctx.email,
      p_payout_utr: opts?.payoutUtr?.trim() || null,
      p_reason: (opts?.reason || opts?.adminNotes)?.trim() || null,
    });

    if (rpcErr) {
      throw new Error(rpcErr.message);
    }

    await logAdminActivity({
      action: `withdrawal_${nextStatus}_atomic`,
      module: 'withdrawals',
      targetId: tx.id,
      details: `Withdrawal ₹${tx.amount} -> ${nextStatus.toUpperCase()} (${opts?.payoutUtr || opts?.reason || ''})`,
      beforeData: { status: tx.status },
      afterData: { status: nextStatus, payout_utr: opts?.payoutUtr },
    });
    return {};
  }

  throw new Error(
    `Unsupported withdrawal source table "${targetTable}". Expected public.fundora_withdrawals or public.payment_requests with atomic RPC.`
  );
}

export async function updateTransactionStatus(
  _txId: string,
  _newStatus: 'approved' | 'rejected',
  _notes?: string,
  txType: 'deposit' | 'withdrawal' = 'deposit'
): Promise<void> {
  requireAdminPermission(txType === 'withdrawal' ? 'withdrawals' : 'payments');
  throw new Error(
    'Direct non-atomic transaction updates are disabled. Use approveDepositAtomic / rejectDepositAtomic or processWithdrawalAction instead.'
  );
}

// ====================================================================
// 5. WALLET LEDGER & DIRECT ADJUSTMENT
// ====================================================================

export async function fetchWalletLedgerWithDiagnostics(
  userId?: string
): Promise<FeatureQueryResult<WalletLedgerEntry[]>> {
  const startTime = Date.now();
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    return {
      data: [],
      status: 'unconfigured',
      error: 'Supabase not configured.',
      tableProbed: 'wallet_transactions',
      rowCount: 0,
      detectedColumns: [],
    };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return {
      data: [],
      status: 'error',
      error: 'Supabase unavailable.',
      tableProbed: 'wallet_transactions',
      rowCount: 0,
      detectedColumns: [],
    };
  }

  try {
    const wtInfo = await getExposedTableInfo('wallet_transactions');
    if (wtInfo.checked && !wtInfo.exists) {
      return {
        data: [],
        status: 'error',
        error: 'PGRST205: public.wallet_transactions is not provisioned yet. Run Master SQL Migration in Database Setup to enable the immutable wallet ledger.',
        tableProbed: 'wallet_transactions',
        rowCount: 0,
        detectedColumns: [],
        httpStatus: 404,
        queryDurationMs: Date.now() - startTime,
      };
    }

    let q = supabase
      .from('wallet_transactions')
      .select('*')
      .limit(userId ? 150 : 300);

    if (wtInfo.columns.length === 0 || wtInfo.columns.includes('created_at')) {
      q = q.order('created_at', { ascending: false });
    }
    if (userId) {
      const normKey = normalizeUserIdKey(userId);
      const idCandidates = Array.from(
        new Set(
          [userId.trim(), normKey, normKey ? `FV-${normKey}` : ''].filter(Boolean)
        )
      );
      q = idCandidates.length > 1 ? q.in('user_id', idCandidates) : q.eq('user_id', userId);
    }

    const { data, error, status } = await q;
    const duration = Date.now() - startTime;

    if (error) {
      const isPermissionError =
        error.code === '42501' ||
        status === 401 ||
        status === 403 ||
        /permission denied|row-level security|insufficient privilege/i.test(error.message || '');
      const prefix = isPermissionError
        ? 'Permission denied reading public.wallet_transactions'
        : 'public.wallet_transactions query failed';
      return {
        data: [],
        status: 'error',
        error: `${prefix} (${error.code || status}): ${error.message}`,
        tableProbed: 'wallet_transactions',
        rowCount: 0,
        detectedColumns: [],
        httpStatus: status,
        queryDurationMs: duration,
      };
    }

    const rows: WalletLedgerEntry[] = (Array.isArray(data) ? data : []).map((r: any) => ({
      id: String(r.id),
      user_id: String(r.user_id || ''),
      user_name: r.user_name || undefined,
      user_phone: r.user_phone || undefined,
      type: (r.type || (Number(r.amount) >= 0 ? 'credit' : 'debit')) as WalletLedgerEntry['type'],
      amount: Number(r.amount ?? 0),
      balance_before: r.balance_before !== undefined && r.balance_before !== null ? Number(r.balance_before) : null,
      balance_after: r.balance_after !== undefined && r.balance_after !== null ? Number(r.balance_after) : null,
      description: String(r.description || r.note || r.reason || 'Wallet transaction'),
      reference_id: r.reference_id || null,
      admin_email: r.admin_email || null,
      created_at: String(r.created_at || new Date().toISOString()),
    }));

    return {
      data: rows,
      status: rows.length === 0 ? 'empty' : 'success',
      error: null,
      tableProbed: 'wallet_transactions',
      rowCount: rows.length,
      detectedColumns: Array.isArray(data) && data.length > 0 ? Object.keys(data[0]) : [],
      httpStatus: status,
      queryDurationMs: duration,
    };
  } catch (err: any) {
    return {
      data: [],
      status: 'error',
      error: err.message || String(err),
      tableProbed: 'wallet_transactions',
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: Date.now() - startTime,
    };
  }
}

export async function adjustUserWallet(
  userId: string,
  amountDelta: number,
  reason: string,
  ledgerType: WalletLedgerEntry['type'] = amountDelta >= 0 ? 'credit' : 'debit',
  referenceId: string
): Promise<number> {
  requireAdminPermission('wallets');

  const cleanRef = (referenceId || '').trim();
  if (!cleanRef) {
    throw new Error('Idempotency referenceId is required for every wallet adjustment.');
  }
  if (!Number.isFinite(amountDelta) || amountDelta === 0) {
    throw new Error('Wallet adjustment delta must be a non-zero number.');
  }

  assertOnline('Updating user wallet balance');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase is not connected');

  const rpcFundoraAvailable = await isRpcAvailableInOpenApi('adjust_fundora_wallet_atomic');
  if (rpcFundoraAvailable !== true) {
    throw new Error(
      'Atomic RPC public.adjust_fundora_wallet_atomic is not deployed in Supabase. Run the Booking & Wallet Repair SQL migration (direct wallet_balance updates are disabled for safety).'
    );
  }

  const { data: newBalance, error: rpcErr } = await supabase.rpc('adjust_fundora_wallet_atomic', {
    p_user_identifier: String(userId),
    p_delta: amountDelta,
    p_type: ledgerType,
    p_description: reason,
    p_reference_id: cleanRef,
  });

  if (rpcErr) {
    throw new Error(rpcErr.message);
  }

  const resolvedBalance = Number(newBalance ?? 0);

  await logAdminActivity({
    action: 'adjust_wallet',
    module: 'wallets',
    targetId: userId,
    details: `Atomically adjusted wallet delta ₹${amountDelta} for user ${userId} (${reason}) [Ref: ${cleanRef}]`,
    afterData: { delta: amountDelta, reason, ledgerType, referenceId: cleanRef, wallet_balance: resolvedBalance },
  });

  return resolvedBalance;
}

// ====================================================================
// 6. HELP DESK / SUPPORT TICKETS
// ====================================================================

const SUPPORT_TABLE_CANDIDATES = [
  'support_tickets',
  'tickets',
  'support',
  'helpdesk',
  'help_desk',
  'user_tickets',
];

let activeResolvedTicketTable = 'support_tickets';

export async function fetchTicketsWithDiagnostics(): Promise<FeatureQueryResult<SupportTicket[]>> {
  const startTime = Date.now();
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    return {
      data: [],
      status: 'unconfigured',
      error: 'Supabase credentials missing.',
      tableProbed: 'support_tickets',
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: 0,
    };
  }

  const fullSchema = await inspectPostgrestOpenApiFull();
  const exposedNames = new Set(fullSchema.tables.map(t => t.name));

  let tablesToProbe = SUPPORT_TABLE_CANDIDATES;
  if (fullSchema.ok) {
    const matched = SUPPORT_TABLE_CANDIDATES.filter(name => exposedNames.has(name));
    if (matched.length === 0) {
      return {
        data: [],
        status: 'error',
        error: `PGRST205: No support_tickets table exists in your live Supabase schema.`,
        tableProbed: 'support_tickets',
        rowCount: 0,
        detectedColumns: [],
        httpStatus: 404,
        queryDurationMs: Date.now() - startTime,
      };
    }
    tablesToProbe = matched;
  }

  let firstError: DirectQueryResult<SupportTicket> | null = null;
  for (const tbl of tablesToProbe) {
    const result = await queryExactTable<SupportTicket>(
      tbl,
      (row: any) => ({
        id: String(row.id),
        user_id: String(row.user_id || ''),
        user_name: row.user_name || row.name || 'User',
        user_phone: row.user_phone || row.phone || '',
        subject: row.subject || row.title || 'Inquiry',
        message: row.message || row.description || '',
        attachment_url: row.attachment_url || row.image_url || undefined,
        priority: (row.priority || 'medium') as 'low' | 'medium' | 'high',
        admin_reply: row.admin_reply || row.reply || undefined,
        reply_history: normalizeSupportTicketReplyHistory(row.reply_history, {
          admin_reply: row.admin_reply || row.reply,
          assigned_admin: row.assigned_admin,
          status: row.status,
          replied_at: row.replied_at,
          updated_at: row.updated_at,
          created_at: row.created_at,
        }),
        assigned_admin: row.assigned_admin || undefined,
        replied_at: row.replied_at || undefined,
        status: (row.status || 'open') as 'open' | 'in_progress' | 'resolved',
        created_at: String(row.created_at || new Date().toISOString()),
        updated_at: row.updated_at ? String(row.updated_at) : undefined,
      }),
      { orderCol: 'created_at', ascending: false }
    );

    if (!result.error) {
      activeResolvedTicketTable = tbl;
      return {
        data: result.data,
        status: result.data.length === 0 ? 'empty' : 'success',
        error: null,
        tableProbed: tbl,
        rowCount: result.rowCount,
        detectedColumns: result.detectedColumns,
        httpStatus: result.httpStatus,
        queryDurationMs: Date.now() - startTime,
      };
    }
    if (!firstError) firstError = result;
  }

  return {
    data: [],
    status: 'error',
    error: firstError?.error || 'Could not query support tickets table.',
    tableProbed: 'support_tickets',
    rowCount: 0,
    detectedColumns: [],
    httpStatus: firstError?.httpStatus,
    queryDurationMs: Date.now() - startTime,
  };
}

export async function replyToSupportTicket(
  ticketId: string,
  replyText: string,
  newStatus: 'open' | 'in_progress' | 'resolved' = 'resolved',
  assignedAdmin?: string
): Promise<void> {
  const ctx = requireAdminPermission('support');
  assertOnline('Replying to support ticket');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase is not connected');

  const cleanReply = replyText.trim();
  if (!cleanReply) {
    throw new Error('Reply message cannot be empty.');
  }
  const assignee = (assignedAdmin || ctx.email).trim();

  const rpcAvailable = await isRpcAvailableInOpenApi('reply_support_ticket_atomic');
  if (rpcAvailable === true) {
    const { error: rpcError } = await supabase.rpc('reply_support_ticket_atomic', {
      p_ticket_id: ticketId,
      p_reply: cleanReply,
      p_status: newStatus,
      p_assigned_admin: assignee,
    });
    if (rpcError) {
      throw new Error(`Failed replying via reply_support_ticket_atomic: ${rpcError.message}`);
    }

    await logAdminActivity({
      action: 'reply_ticket_atomic',
      module: 'support',
      targetId: ticketId,
      details: `Appended official reply & marked ticket ${ticketId} as ${newStatus}`,
      afterData: { status: newStatus, assigned_admin: assignee, reply: cleanReply },
    });
    return;
  }

  // Safe fallback when Migration 03's atomic RPC is not deployed yet: preserve existing reply_history
  const nowIso = new Date().toISOString();
  const ticketInfo = await getExposedTableInfo(activeResolvedTicketTable);
  const { data: currentRow } = await supabase
    .from(activeResolvedTicketTable)
    .select(buildSafeSelectClause(activeResolvedTicketTable, ticketInfo.columns))
    .eq('id', ticketId)
    .maybeSingle();
  const rowObj = (currentRow as unknown as Record<string, any> | null) || {};
  const existingHistory = normalizeSupportTicketReplyHistory(rowObj.reply_history, {
    admin_reply: rowObj.admin_reply,
    assigned_admin: rowObj.assigned_admin,
    status: rowObj.status,
    replied_at: rowObj.replied_at,
    updated_at: rowObj.updated_at,
    created_at: rowObj.created_at,
  });
  const nextHistory: SupportTicketReply[] = appendSupportTicketReply(existingHistory, {
    sender_role: 'admin',
    sender_email: ctx.email,
    message: cleanReply,
    status: newStatus,
    created_at: nowIso,
  });

  const { filtered } = await filterPayloadToExistingColumns(activeResolvedTicketTable, {
    admin_reply: cleanReply,
    reply_history: nextHistory,
    status: newStatus,
    assigned_admin: assignee,
    replied_at: nowIso,
    updated_at: nowIso,
  });

  const { error } = await supabase
    .from(activeResolvedTicketTable)
    .update(filtered)
    .eq('id', ticketId);

  if (error) {
    throw new Error(`Failed to update ticket in public.${activeResolvedTicketTable}: ${error.message}`);
  }

  await logAdminActivity({
    action: 'reply_ticket',
    module: 'support',
    targetId: ticketId,
    details: `Replied & marked ticket ${ticketId} as ${newStatus}`,
    afterData: filtered,
  });
}

export async function assignSupportTicket(
  ticketId: string,
  assignedAdmin: string,
  newStatus?: 'open' | 'in_progress' | 'resolved'
): Promise<void> {
  requireAdminPermission('support');
  assertOnline('Assigning support ticket');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase is not connected');

  const rawPayload: Record<string, any> = {
    assigned_admin: assignedAdmin,
    updated_at: new Date().toISOString(),
  };
  if (newStatus) rawPayload.status = newStatus;

  const { filtered } = await filterPayloadToExistingColumns(activeResolvedTicketTable, rawPayload);

  const { error } = await supabase
    .from(activeResolvedTicketTable)
    .update(filtered)
    .eq('id', ticketId);

  if (error) {
    throw new Error(`Failed to assign ticket: ${error.message}`);
  }

  await logAdminActivity({
    action: 'assign_ticket',
    module: 'support',
    targetId: ticketId,
    details: `Assigned ticket ${ticketId} to ${assignedAdmin}`,
    afterData: filtered,
  });
}

// ====================================================================
// 7. QR & UPI GATEWAY (PRESERVING VERIFIED UPI Q164166564@ybl)
// ====================================================================

export async function uploadQrCodeImage(file: File): Promise<string> {
  requireAdminPermission('qr_upi');
  assertOnline('Uploading QR image');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
  if (!allowedTypes.includes(file.type.toLowerCase())) {
    throw new Error('Invalid image file type. Only PNG, JPG, or WEBP QR images are allowed.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('QR image exceeds 5 MB limit.');
  }

  const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
  const storagePath = `qr-${Date.now()}.${ext || 'png'}`;

  const { error: uploadErr } = await supabase.storage
    .from('qr-codes')
    .upload(storagePath, file, { contentType: file.type, upsert: true });

  if (uploadErr) {
    throw new Error(
      `Storage upload to bucket "qr-codes" failed: ${uploadErr.message}. Run the Master SQL Migration in Supabase SQL to create the qr-codes bucket.`
    );
  }

  const { data: pub } = supabase.storage.from('qr-codes').getPublicUrl(storagePath);
  if (!pub?.publicUrl) {
    throw new Error('Failed to generate public Storage URL for uploaded QR image.');
  }

  return pub.publicUrl;
}

const DEFAULT_QR_SETTINGS: PaymentQrSettings = {
  id: 'qr-1',
  upi_id: VERIFIED_MERCHANT_UPI_ID,
  payee_name: 'FINVOYAGE',
  qr_image_url: finvoyageLogo,
  payment_instructions:
    'Scan the QR code or pay via any UPI app to the verified merchant UPI ID above, then enter the 12-digit UTR/reference number and upload your payment screenshot.',
  supported_methods: ['Google Pay', 'PhonePe', 'Paytm', 'BHIM UPI', 'Dynamic QR'],
  min_deposit: 100,
  max_deposit: 50000,
  preset_amounts: [500, 1000, 2000, 5000],
  is_active: true,
  updated_at: new Date().toISOString(),
};

const PAYMENT_SETTINGS_CANDIDATES = ['payment_settings'];

export async function fetchPaymentQrSettingsWithMeta(): Promise<{
  settings: PaymentQrSettings;
  sourceTable: string | null;
  isLiveDb: boolean;
  error?: string;
}> {
  const defaultSettings: PaymentQrSettings = {
    ...DEFAULT_QR_SETTINGS,
    updated_at: new Date().toISOString(),
  };

  const supabase = getSupabase();
  if (!supabase) {
    return { settings: defaultSettings, sourceTable: null, isLiveDb: false, error: 'Supabase not connected.' };
  }

  const fullSchema = await inspectPostgrestOpenApiFull();
  const exposedSet = new Set(fullSchema.tables.map(t => t.name));
  const candidates = fullSchema.ok
    ? PAYMENT_SETTINGS_CANDIDATES.filter(t => exposedSet.has(t))
    : ['payment_settings'];

  if (fullSchema.ok && candidates.length === 0) {
    return {
      settings: defaultSettings,
      sourceTable: null,
      isLiveDb: false,
      error: `public.payment_settings is not provisioned yet (PGRST205). Showing verified FINVOYAGE default (${VERIFIED_MERCHANT_UPI_ID}) until Master SQL Migration is run.`,
    };
  }

  for (const tbl of candidates) {
    try {
      const { data, error } = await supabase.from(tbl).select('*').limit(1).maybeSingle();
      if (!error && data) {
        return {
          sourceTable: tbl,
          isLiveDb: true,
          settings: {
            id: String(data.id || 'qr-1'),
            upi_id: data.upi_id || VERIFIED_MERCHANT_UPI_ID,
            payee_name: data.payee_name || defaultSettings.payee_name,
            qr_image_url: data.qr_image_url || defaultSettings.qr_image_url,
            payment_instructions: data.payment_instructions || defaultSettings.payment_instructions,
            supported_methods: Array.isArray(data.supported_methods)
              ? data.supported_methods
              : defaultSettings.supported_methods,
            min_deposit:
              data.min_deposit !== undefined && data.min_deposit !== null
                ? Number(data.min_deposit)
                : defaultSettings.min_deposit,
            max_deposit:
              data.max_deposit !== undefined && data.max_deposit !== null
                ? Number(data.max_deposit)
                : defaultSettings.max_deposit,
            preset_amounts: Array.isArray(data.preset_amounts)
              ? data.preset_amounts.map(Number)
              : defaultSettings.preset_amounts,
            is_active: data.is_active !== false,
            updated_by: data.updated_by || undefined,
            updated_at: data.updated_at || new Date().toISOString(),
          },
        };
      }
      if (!error && !data) {
        return {
          settings: defaultSettings,
          sourceTable: tbl,
          isLiveDb: true,
        };
      }
    } catch {
      // continue candidate scan
    }
  }

  return {
    settings: defaultSettings,
    sourceTable: null,
    isLiveDb: false,
    error: 'Could not read QR/UPI settings from Supabase.',
  };
}

export async function fetchPaymentQrSettings(): Promise<PaymentQrSettings> {
  const res = await fetchPaymentQrSettingsWithMeta();
  return res.settings;
}

export async function savePaymentQrSettings(
  settings: Partial<PaymentQrSettings>
): Promise<PaymentQrSettings> {
  const ctx = requireAdminPermission('qr_upi');
  assertOnline('Saving QR & UPI settings');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  const qrUrl = (settings.qr_image_url || '').trim();
  if (qrUrl.startsWith('content://') || qrUrl.startsWith('file://')) {
    throw new Error('Invalid QR Image URL: Local device URIs (content:// or file://) cannot be saved. Upload the image file directly.');
  }

  const meta = await fetchPaymentQrSettingsWithMeta();
  const targetTable = meta.sourceTable || 'payment_settings';
  const tableInfo = await getExposedTableInfo(targetTable);
  if (tableInfo.checked && !tableInfo.exists) {
    throw new Error(
      'public.payment_settings is not created in Supabase yet. Run the Master SQL Migration in Supabase SQL tab to persist QR & UPI Gateway settings.'
    );
  }

  const current = meta.settings;
  const idColType = tableInfo.columnTypes?.id || '';
  const isIntegerId = idColType
    ? idColType.includes('int')
    : /^\d+$/.test(String(current.id || ''));
  const resolvedId: string | number = isIntegerId
    ? /^\d+$/.test(String(settings.id ?? current.id ?? ''))
      ? Number(settings.id ?? current.id)
      : 1
    : String(settings.id ?? current.id ?? 'qr-1');

  const updated: Record<string, any> = {
    ...current,
    ...settings,
    id: resolvedId,
    updated_by: ctx.email,
    updated_at: new Date().toISOString(),
  };

  const { filtered } = await filterPayloadToExistingColumns(targetTable, updated);
  const { data, error } = await supabase.from(targetTable).upsert(filtered).select().maybeSingle();

  if (error) {
    throw new Error(`Failed to save payment QR settings in public.${targetTable}: ${error.message}`);
  }

  await logAdminActivity({
    action: 'update_qr_settings',
    module: 'qr_upi',
    targetId: updated.id,
    details: `Saved UPI Gateway in public.${targetTable} (${updated.upi_id}, active=${updated.is_active})`,
    beforeData: { upi_id: current.upi_id, is_active: current.is_active },
    afterData: { upi_id: updated.upi_id, is_active: updated.is_active },
  });

  return (data as PaymentQrSettings) || updated;
}

// ====================================================================
// 8. CAMPAIGNS, REFERRALS, NOTIFICATIONS & GLOBAL APP SETTINGS
// ====================================================================

export async function fetchCampaigns(): Promise<Campaign[]> {
  const supabase = getSupabase();
  if (!supabase) return [];
  try {
    const info = await getExposedTableInfo('campaigns');
    if (info.checked && !info.exists) return [];

    let q = supabase.from('campaigns').select('*');
    if (info.columns.length === 0 || info.columns.includes('created_at')) {
      q = q.order('created_at', { ascending: false });
    }
    const { data, error } = await q;
    if (!error && Array.isArray(data)) return data as Campaign[];
  } catch {
    // ignore
  }
  return [];
}

export async function fetchCampaignsWithDiagnostics(): Promise<FeatureQueryResult<Campaign[]>> {
  const startTime = Date.now();
  const res = await queryExactTable<Campaign>('campaigns', (row: any) => ({
    id: String(row.id),
    title: String(row.title || ''),
    description: String(row.description || ''),
    banner_url: row.banner_url || row.banner_image_url || undefined,
    discount_percentage:
      row.discount_percentage !== undefined
        ? Number(row.discount_percentage)
        : row.reward_amount !== undefined
        ? Number(row.reward_amount)
        : undefined,
    target_audience: row.target_audience || 'all',
    start_date: String(row.start_date || ''),
    end_date: String(row.end_date || ''),
    is_active: row.is_active !== false,
    created_at: String(row.created_at || new Date().toISOString()),
    updated_at: row.updated_at || undefined,
  }), { orderCol: 'created_at', ascending: false });

  return {
    data: res.data,
    status: res.error ? 'error' : res.data.length === 0 ? 'empty' : 'success',
    error: res.error,
    tableProbed: 'campaigns',
    rowCount: res.rowCount,
    detectedColumns: res.detectedColumns,
    httpStatus: res.httpStatus,
    queryDurationMs: Date.now() - startTime,
  };
}

export async function saveCampaign(campaign: Omit<Campaign, 'id' | 'created_at'>): Promise<Campaign> {
  requireAdminPermission('campaigns');
  assertOnline('Creating campaign');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not connected');

  const startDate = normalizeCampaignDate(campaign.start_date, 'Start Date');
  const endDate = normalizeCampaignDate(campaign.end_date, 'End Date');
  if (endDate < startDate) {
    throw new Error('Campaign End Date cannot be earlier than Start Date.');
  }

  const newCamp: Record<string, any> = {
    ...campaign,
    start_date: startDate,
    end_date: endDate,
    banner_image_url: campaign.banner_url ?? null,
    reward_amount: campaign.discount_percentage ?? 0,
    created_at: new Date().toISOString(),
  };
  const { filtered } = await filterPayloadToExistingColumns('campaigns', newCamp);
  const { data, error } = await supabase.from('campaigns').insert([filtered]).select().single();
  if (error) throw new Error(`Failed to create campaign: ${error.message}`);

  await logAdminActivity({
    action: 'create_campaign',
    module: 'campaigns',
    targetId: data.id,
    details: `Created campaign "${campaign.title}"`,
    afterData: filtered,
  });

  return data as Campaign;
}

export async function updateCampaign(id: string, updates: Partial<Campaign>): Promise<void> {
  requireAdminPermission('campaigns');
  assertOnline('Updating campaign');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not connected');

  const payload: Record<string, any> = { ...updates, updated_at: new Date().toISOString() };
  if (updates.start_date !== undefined) {
    payload.start_date = normalizeCampaignDate(updates.start_date, 'Start Date');
  }
  if (updates.end_date !== undefined) {
    payload.end_date = normalizeCampaignDate(updates.end_date, 'End Date');
  }
  if (payload.start_date && payload.end_date && payload.end_date < payload.start_date) {
    throw new Error('Campaign End Date cannot be earlier than Start Date.');
  }
  if (updates.banner_url !== undefined) payload.banner_image_url = updates.banner_url;
  if (updates.discount_percentage !== undefined) payload.reward_amount = updates.discount_percentage;
  const { filtered } = await filterPayloadToExistingColumns('campaigns', payload);
  const { error } = await supabase.from('campaigns').update(filtered).eq('id', id);
  if (error) throw new Error(`Failed to update campaign: ${error.message}`);

  await logAdminActivity({
    action: 'update_campaign',
    module: 'campaigns',
    targetId: id,
    details: `Updated campaign ${id}`,
    afterData: filtered,
  });
}

export async function deleteCampaign(id: string): Promise<void> {
  requireAdminPermission('campaigns');
  assertOnline('Deleting campaign');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not connected');
  const { error } = await supabase.from('campaigns').delete().eq('id', id);
  if (error) throw new Error(`Failed to delete campaign: ${error.message}`);

  await logAdminActivity({
    action: 'delete_campaign',
    module: 'campaigns',
    targetId: id,
    details: `Deleted campaign ${id}`,
  });
}

export async function fetchReferralsWithDiagnostics(): Promise<FeatureQueryResult<ReferralRecord[]>> {
  const startTime = Date.now();
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    return {
      data: [],
      status: 'unconfigured',
      error: 'Supabase not configured.',
      tableProbed: 'referrals',
      rowCount: 0,
      detectedColumns: [],
    };
  }

  const res = await queryExactTable<ReferralRecord>(
    'referrals',
    (row: any) => ({
      id: String(row.id),
      referrer_id: String(row.referrer_id || row.referred_by || ''),
      referrer_name: row.referrer_name || row.referrer_phone || undefined,
      referrer_phone: row.referrer_phone || undefined,
      referred_user_id: String(row.referred_user_id || row.user_id || ''),
      referred_user_name: row.referred_user_name || row.user_name || undefined,
      referred_user_phone: row.referred_user_phone || undefined,
      reward_amount: Number(row.reward_amount ?? row.bonus ?? 0),
      status:
        String(row.status || 'pending').toLowerCase() === 'paid'
          ? 'paid'
          : String(row.status || '').toLowerCase() === 'cancelled'
          ? 'cancelled'
          : 'pending',
      created_at: String(row.created_at || new Date().toISOString()),
      paid_at: row.paid_at || undefined,
    }),
    { orderCol: 'created_at', ascending: false }
  );

  return {
    data: res.data,
    status: res.error ? 'error' : res.data.length === 0 ? 'empty' : 'success',
    error: res.error,
    tableProbed: 'referrals',
    rowCount: res.rowCount,
    detectedColumns: res.detectedColumns,
    httpStatus: res.httpStatus,
    queryDurationMs: Date.now() - startTime,
  };
}

export async function updateReferralStatus(
  referralId: string,
  newStatus: 'pending' | 'paid' | 'cancelled'
): Promise<void> {
  requireAdminPermission('referrals');
  assertOnline('Updating referral status');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not connected');

  const { filtered } = await filterPayloadToExistingColumns('referrals', {
    status: newStatus,
    paid_at: newStatus === 'paid' ? new Date().toISOString() : null,
  });

  const { error } = await supabase.from('referrals').update(filtered).eq('id', referralId);
  if (error) throw new Error(`Failed to update referral status: ${error.message}`);

  await logAdminActivity({
    action: 'update_referral_status',
    module: 'referrals',
    targetId: referralId,
    details: `Marked referral ${referralId} status as ${newStatus} (status tracking only — wallet_balance unchanged)`,
    afterData: filtered,
  });
}

async function extractEdgeFunctionErrorMessage(error: unknown, data: any, fallback: string): Promise<string> {
  let serverMsg = '';
  try {
    const errCtx = (error as any)?.context;
    if (errCtx && typeof errCtx.json === 'function') {
      const parsed = await errCtx.json();
      serverMsg = parsed?.error || '';
    }
  } catch {
    // ignore context parsing failure
  }
  const rawMsg = serverMsg || data?.error || (error as any)?.message || '';
  const notDeployed =
    /404|not found|failed to send a request|relay|edge function/i.test(rawMsg) && !serverMsg;
  if (notDeployed) {
    return 'Edge Function "create-root-user" is not deployed or unreachable. Deploy supabase/functions/create-root-user first.';
  }
  return rawMsg || fallback;
}

export async function createRootUserAccount(params: {
  fullName: string;
  mobile: string;
  initialPassword?: string;
  referralStatus?: 'active' | 'disabled';
}): Promise<{
  user: UserProfile;
  referralCode: string;
  generatedTemporaryPassword?: string;
}> {
  requireSuperAdmin();
  assertOnline('Creating Root User');

  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  const cleanName = params.fullName.trim();
  const digits = params.mobile.replace(/\D/g, '');
  const last10 = digits.length >= 10 ? digits.slice(-10) : digits;

  if (cleanName.length < 2) {
    throw new Error('Full name (at least 2 characters) is required.');
  }
  if (!/^\d{10}$/.test(last10)) {
    throw new Error('Valid 10-digit mobile number is required.');
  }
  if (params.initialPassword && params.initialPassword.trim().length < 6) {
    throw new Error('Initial password must be at least 6 characters.');
  }

  const { data, error } = await supabase.functions.invoke('create-root-user', {
    body: {
      action: 'create_root_user',
      full_name: cleanName,
      mobile: last10,
      initial_password: params.initialPassword?.trim() || undefined,
      referral_status: params.referralStatus || 'active',
    },
  });

  if (error || !data?.user) {
    const msg = await extractEdgeFunctionErrorMessage(error, data, 'Failed to create Root User.');
    await logAdminActivity({
      action: 'create_root_user',
      module: 'referrals',
      targetId: last10,
      details: `Failed creating Root User ${cleanName} (${last10})`,
      result: 'error',
      errorMessage: msg,
    });
    throw new Error(msg);
  }

  const mapped = mapRawUserRow(data.user).profile;
  const referralCode = String(data.referral_code || mapped.referral_code || '');

  return {
    user: mapped,
    referralCode,
    generatedTemporaryPassword:
      typeof data.generated_temporary_password === 'string'
        ? data.generated_temporary_password
        : undefined,
  };
}

export async function assignUserSponsorAudited(params: {
  targetUserId: string;
  sponsorReferralCode: string;
  reason?: string;
}): Promise<void> {
  requireSuperAdmin();
  assertOnline('Updating user referral sponsor');

  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  const cleanCode = params.sponsorReferralCode.trim().toUpperCase();
  if (!cleanCode) {
    throw new Error('Sponsor Referral Number is required.');
  }

  const { data, error } = await supabase.functions.invoke('create-root-user', {
    body: {
      action: 'assign_sponsor',
      target_user_id: params.targetUserId,
      sponsor_referral_code: cleanCode,
      reason: params.reason?.trim() || 'Sponsor assignment via Admin Dashboard',
    },
  });

  if (error || !data?.updated) {
    const msg = await extractEdgeFunctionErrorMessage(
      error,
      data,
      'Failed updating user sponsor relationship.'
    );
    throw new Error(msg);
  }
}

export async function toggleUserReferralStatus(
  targetUserId: string,
  nextStatus: 'active' | 'disabled'
): Promise<void> {
  requireSuperAdmin();
  assertOnline('Updating referral number status');

  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  const { data, error } = await supabase.functions.invoke('create-root-user', {
    body: {
      action: 'toggle_referral_status',
      target_user_id: targetUserId,
      referral_status: nextStatus,
    },
  });

  if (error || !data?.updated) {
    const msg = await extractEdgeFunctionErrorMessage(
      error,
      data,
      'Failed updating Referral Number status.'
    );
    throw new Error(msg);
  }
}

export async function fetchNotifications(): Promise<{
  notifications: AppNotification[];
  error: string | null;
}> {
  const supabase = getSupabase();
  if (!supabase) return { notifications: [], error: 'Supabase not connected.' };
  try {
    const info = await getExposedTableInfo('notifications');
    if (info.checked && !info.exists) {
      return {
        notifications: [],
        error: 'public.notifications is not provisioned yet (PGRST205). Run the Master SQL Migration to enable push broadcast history.',
      };
    }

    let q = supabase.from('notifications').select('*');
    const orderCol = info.columns.includes('sent_at')
      ? 'sent_at'
      : info.columns.includes('created_at')
      ? 'created_at'
      : info.columns.length === 0
      ? 'sent_at'
      : null;

    if (orderCol) {
      q = q.order(orderCol, { ascending: false });
    }

    const { data, error } = await q;
    if (error) {
      return { notifications: [], error: `public.notifications query failed: ${error.message}` };
    }
    return {
      notifications: Array.isArray(data) ? (data as AppNotification[]) : [],
      error: null,
    };
  } catch (err: any) {
    return { notifications: [], error: err.message || String(err) };
  }
}

export async function sendAppNotification(
  title: string,
  message: string,
  target: AppNotification['target_audience'],
  options?: {
    targetUserIds?: string[];
    estimatedRecipientCount?: number;
    notificationType?: AppNotification['notification_type'];
    scheduledAt?: string | null;
  }
): Promise<AppNotification> {
  const ctx = requireAdminPermission('notifications');
  assertOnline('Sending push notification');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  if (options?.scheduledAt && options.scheduledAt.trim()) {
    throw new Error(
      'Scheduled dispatch is unavailable until a server-side scheduler is deployed. Clear Schedule to send immediately.'
    );
  }

  const cleanTargetIds =
    target === 'selected'
      ? Array.from(new Set((options?.targetUserIds || []).map(id => String(id).trim()).filter(Boolean)))
      : [];

  if (target === 'selected' && cleanTargetIds.length === 0) {
    throw new Error('Select at least one target user before sending a targeted notification.');
  }

  const fullSchema = await inspectPostgrestOpenApiFull();
  if (target !== 'all') {
    if (!fullSchema.ok) {
      throw new Error(
        'Cannot verify targeted notification schema (OpenAPI inspection failed). Targeted audiences are blocked to prevent misrouted notifications.'
      );
    }
    const fuSchema = fullSchema.tables.find(t => t.name === 'users');
    const hasAuthUserMapping = Boolean(fuSchema?.columns.includes('auth_user_id'));
    const hasTargetRpc = fullSchema.rpcs.includes('get_notification_target_tokens');
    if (!hasAuthUserMapping || !hasTargetRpc) {
      const usersTblName = fuSchema?.name || 'users';
      throw new Error(
        `Targeted push delivery is unavailable until ${usersTblName}.auth_user_id (id -> auth.uid() UUID mapping) and get_notification_target_tokens() are deployed. Use "All Users" broadcast or run the Notification SQL migration first.`
      );
    }

    if (target === 'selected') {
      const notifSchema = fullSchema.tables.find(t => t.name === 'notifications');
      if (!notifSchema) {
        throw new Error(
          'public.notifications is not exposed in Supabase schema yet. Run Migration 03 before sending targeted notifications.'
        );
      }
      if (!notifSchema.columns.includes('target_user_ids')) {
        throw new Error(
          'Selected-user notification aborted: public.notifications.target_user_ids column is missing in the live schema. Run Migration 03 first (never silently stripped or converted to all-users).'
        );
      }
    }
  }

  const info = await getExposedTableInfo('notifications');
  if (info.checked && !info.exists) {
    throw new Error(
      'public.notifications is not created in Supabase yet. Run the Master SQL Migration in Supabase SQL tab to save and broadcast notifications.'
    );
  }
  if (target === 'selected' && info.checked && !info.columns.includes('target_user_ids')) {
    throw new Error(
      'Selected-user notification aborted: public.notifications.target_user_ids column is not verified in schema.'
    );
  }

  const nowIso = new Date().toISOString();
  const payload = buildNotificationInsertPayload({
    title,
    message,
    target,
    notificationType: options?.notificationType,
    sentBy: ctx.email,
    nowIso,
  });

  const { filtered } = await filterPayloadToExistingColumns('notifications', payload);
  if (target === 'selected') {
    filtered.target_audience = 'selected';
    filtered.target_user_ids = cleanTargetIds;
  }

  const { data, error } = await supabase
    .from('notifications')
    .insert([filtered])
    .select()
    .single();

  if (error) {
    throw new Error(
      `Database write failed on public.notifications: ${error.message}. Ensure the notifications table & admin INSERT RLS policy exist.`
    );
  }

  const persistNotificationDeliveryState = async (patch: {
    delivery_status: 'sent' | 'partial' | 'queued' | 'failed';
    delivery_count: number;
    failed_count: number;
    failed_reason: string | null;
  }) => {
    try {
      const { filtered: updFiltered } = await filterPayloadToExistingColumns('notifications', patch);
      if (Object.keys(updFiltered).length > 0) {
        await supabase.from('notifications').update(updFiltered).eq('id', data.id);
      }
    } catch {
      // Non-fatal if column schema lacks optional tracking fields
    }
    data.delivery_status = patch.delivery_status;
    data.delivery_count = patch.delivery_count;
    data.failed_count = patch.failed_count;
    data.failed_reason = patch.failed_reason;
  };

  // Attempt Edge Function FCM dispatch; reflect exact server-confirmed status without faking 'sent'
  try {
    const { data: fnData, error: fnErr } = await supabase.functions.invoke('send-fcm-broadcast', {
      body: { notification_id: data.id, title: payload.title, message: payload.message },
    });

    const serverSentCount = Number(fnData?.sent_count ?? 0);
    const serverFailedCount = Number(fnData?.failed_count ?? 0);

    if (!fnErr && fnData?.ok === true && fnData?.delivery_status === 'sent' && serverSentCount > 0) {
      await persistNotificationDeliveryState({
        delivery_status: 'sent',
        delivery_count: serverSentCount,
        failed_count: 0,
        failed_reason: null,
      });
    } else if (!fnErr && fnData?.delivery_status === 'partial' && serverSentCount > 0) {
      await persistNotificationDeliveryState({
        delivery_status: 'partial',
        delivery_count: serverSentCount,
        failed_count: serverFailedCount,
        failed_reason: fnData?.error || `${serverFailedCount} device(s) failed delivery.`,
      });
    } else {
      let fnErrMsg = '';
      try {
        const errCtx = (fnErr as any)?.context;
        if (errCtx && typeof errCtx.json === 'function') {
          const parsed = await errCtx.json();
          fnErrMsg = parsed?.error || '';
        }
      } catch {
        // ignore non-JSON body
      }
      const reason =
        fnErrMsg ||
        fnData?.error ||
        fnData?.note ||
        fnErr?.message ||
        'FCM Edge Function unavailable or no registered device tokens.';
      const resolvedStatus =
        fnData?.delivery_status === 'failed' ? 'failed' : 'queued';
      await persistNotificationDeliveryState({
        delivery_status: resolvedStatus,
        delivery_count: 0,
        failed_count: serverFailedCount,
        failed_reason: reason,
      });
    }
  } catch (invokeErr: any) {
    const reason =
      invokeErr?.message || 'FCM Edge Function unreachable; kept queued in in-app feed.';
    await persistNotificationDeliveryState({
      delivery_status: 'queued',
      delivery_count: 0,
      failed_count: 0,
      failed_reason: reason,
    });
  }

  await logAdminActivity({
    action: 'send_notification',
    module: 'notifications',
    targetId: data.id,
    details: `Broadcast "${title.trim()}" to ${target} (${data.delivery_count ?? 0} FCM confirmed, status: ${data.delivery_status || 'queued'})`,
    afterData: {
      target,
      selected_count: target === 'selected' ? cleanTargetIds.length : undefined,
      delivery_status: data.delivery_status || 'queued',
      delivery_count: data.delivery_count ?? 0,
      failed_reason: data.failed_reason || null,
    },
  });

  return data as AppNotification;
}

export interface NotificationDeliveryLog {
  id: string;
  notification_id: string;
  user_id: string;
  device_token_id?: string | null;
  status: 'sent' | 'failed' | string;
  fcm_message_id?: string | null;
  error_message?: string | null;
  sent_at?: string | null;
}

export async function fetchFcmTokenStats(): Promise<{
  activeCount: number;
  tableMissing: boolean;
  error: string | null;
}> {
  const supabase = getSupabase();
  if (!supabase) {
    return { activeCount: 0, tableMissing: false, error: 'Supabase client is not connected.' };
  }
  try {
    const { count, error } = await supabase
      .from('user_device_tokens')
      .select('id', { count: 'exact', head: true })
      .eq('is_active', true);

    if (error) {
      const code = String(error.code || '').toUpperCase();
      const msg = String(error.message || '');
      const isMissing =
        code === 'PGRST205' || code === '42P01' || msg.toLowerCase().includes('schema cache') || msg.toLowerCase().includes('does not exist');
      return {
        activeCount: 0,
        tableMissing: isMissing,
        error: isMissing ? 'public.user_device_tokens table missing' : msg,
      };
    }

    return {
      activeCount: typeof count === 'number' ? count : 0,
      tableMissing: false,
      error: null,
    };
  } catch (err: unknown) {
    return {
      activeCount: 0,
      tableMissing: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchNotificationDeliveries(notificationId: string): Promise<{
  deliveries: NotificationDeliveryLog[];
  tableMissing: boolean;
  error: string | null;
}> {
  const supabase = getSupabase();
  if (!supabase) {
    return { deliveries: [], tableMissing: false, error: 'Supabase client is not connected.' };
  }
  const cleanId = String(notificationId || '').trim();
  if (!cleanId) {
    return { deliveries: [], tableMissing: false, error: 'Notification ID is required.' };
  }

  try {
    const { data, error } = await supabase
      .from('notification_deliveries')
      .select('id, notification_id, user_id, device_token_id, status, fcm_message_id, error_message, sent_at')
      .eq('notification_id', cleanId)
      .order('sent_at', { ascending: false })
      .limit(100);

    if (error) {
      const code = String(error.code || '').toUpperCase();
      const msg = String(error.message || '');
      const isMissing =
        code === 'PGRST205' || code === '42P01' || msg.toLowerCase().includes('schema cache') || msg.toLowerCase().includes('does not exist');
      return {
        deliveries: [],
        tableMissing: isMissing,
        error: isMissing
          ? 'public.notification_deliveries table is missing. Deploy Migration 03 in Supabase.'
          : msg,
      };
    }

    return {
      deliveries: Array.isArray(data) ? (data as NotificationDeliveryLog[]) : [],
      tableMissing: false,
      error: null,
    };
  } catch (err: unknown) {
    return {
      deliveries: [],
      tableMissing: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function retryNotificationDelivery(notificationId: string): Promise<{
  ok: boolean;
  delivery_status: string;
  sent_count: number;
  failed_count: number;
  skipped_duplicates: number;
  message: string;
}> {
  requireAdminPermission('notifications');
  assertOnline('Retrying push notification delivery');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  const cleanId = String(notificationId || '').trim();
  if (!cleanId) throw new Error('Notification ID is required.');

  const { data: fnData, error: fnErr } = await supabase.functions.invoke('send-fcm-broadcast', {
    body: { notification_id: cleanId, retry_failed_only: true },
  });

  let fnErrMsg = '';
  if (fnErr) {
    try {
      const errCtx = (fnErr as any)?.context;
      if (errCtx && typeof errCtx.json === 'function') {
        const parsed = await errCtx.json();
        fnErrMsg = parsed?.error || '';
      }
    } catch {
      // ignore non-JSON body
    }
  }

  const sentCount = Number(fnData?.sent_count ?? 0);
  const failedCount = Number(fnData?.failed_count ?? 0);
  const skippedDuplicates = Number(fnData?.skipped_duplicates ?? 0);
  const deliveryStatus = String(fnData?.delivery_status || (fnErr ? 'failed' : 'queued'));

  const message = fnErr
    ? fnErrMsg || fnErr.message || 'Retry failed: send-fcm-broadcast is unreachable or not deployed.'
    : deliveryStatus === 'already_sent'
    ? `Already delivered to all matched devices (${skippedDuplicates} duplicate(s) skipped).`
    : deliveryStatus === 'sent'
    ? `Retry succeeded: ${sentCount} device(s) sent${skippedDuplicates > 0 ? `, ${skippedDuplicates} already-sent skipped` : ''}.`
    : deliveryStatus === 'partial'
    ? `Retry partial: ${sentCount} sent, ${failedCount} failed${skippedDuplicates > 0 ? `, ${skippedDuplicates} skipped` : ''}.`
    : String(fnData?.error || fnData?.note || `Retry status: ${deliveryStatus}.`);

  await logAdminActivity({
    action: 'retry_notification_delivery',
    module: 'notifications',
    targetId: cleanId,
    details: message,
  });

  return {
    ok: !fnErr && Boolean(fnData?.ok),
    delivery_status: deliveryStatus,
    sent_count: sentCount,
    failed_count: failedCount,
    skipped_duplicates: skippedDuplicates,
    message,
  };
}

const DEFAULT_APP_SETTINGS: AppSettings = {
  ...DEFAULT_CLEAN_APP_SETTINGS,
};

const APP_SETTINGS_CANDIDATES = ['app_settings'];

export async function fetchAppSettingsWithMeta(): Promise<{
  settings: AppSettings;
  sourceTable: string | null;
  isLiveDb: boolean;
  error?: string;
}> {
  const supabase = getSupabase();
  if (!supabase) {
    return {
      settings: { ...DEFAULT_APP_SETTINGS },
      sourceTable: null,
      isLiveDb: false,
      error: 'Supabase not connected.',
    };
  }

  const fullSchema = await inspectPostgrestOpenApiFull();
  const exposedSet = new Set(fullSchema.tables.map(t => t.name));
  const candidates = fullSchema.ok
    ? APP_SETTINGS_CANDIDATES.filter(t => exposedSet.has(t))
    : ['app_settings'];

  if (fullSchema.ok && candidates.length === 0) {
    return {
      settings: { ...DEFAULT_APP_SETTINGS },
      sourceTable: null,
      isLiveDb: false,
      error:
        'public.app_settings is not provisioned yet (PGRST205). Showing default preview parameters until Master SQL Migration is executed.',
    };
  }

  for (const tbl of candidates) {
    try {
      const { data, error } = await supabase.from(tbl).select('*').limit(1).maybeSingle();
      if (!error && data) {
        return {
          settings: { ...DEFAULT_APP_SETTINGS, ...data },
          sourceTable: tbl,
          isLiveDb: true,
        };
      }
      if (!error && !data) {
        return {
          settings: { ...DEFAULT_APP_SETTINGS },
          sourceTable: tbl,
          isLiveDb: true,
        };
      }
    } catch {
      // try next candidate
    }
  }

  return {
    settings: { ...DEFAULT_APP_SETTINGS },
    sourceTable: null,
    isLiveDb: false,
    error: 'Failed reading application settings from Supabase.',
  };
}

export async function fetchAppSettings(): Promise<AppSettings> {
  const res = await fetchAppSettingsWithMeta();
  return res.settings;
}

export async function saveAppSettings(settings: Partial<AppSettings>): Promise<AppSettings> {
  requireAdminPermission('settings');
  assertOnline('Saving application settings');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  const meta = await fetchAppSettingsWithMeta();
  const targetTable = meta.sourceTable || 'app_settings';
  const tableInfo = await getExposedTableInfo(targetTable);
  if (tableInfo.checked && !tableInfo.exists) {
    throw new Error(
      'public.app_settings does not exist yet in Supabase. Run the Master SQL Migration in Supabase SQL tab to persist global app settings.'
    );
  }

  const current = meta.settings;
  const idColType = tableInfo.columnTypes?.id || '';
  const isIntegerId = idColType
    ? idColType.includes('int')
    : /^\d+$/.test(String(current.id || ''));
  const resolvedId: string | number = isIntegerId
    ? /^\d+$/.test(String(settings.id ?? current.id ?? ''))
      ? Number(settings.id ?? current.id)
      : 1
    : String(settings.id ?? current.id ?? 'settings-global');

  const updated = validateAppSettingsInput(current, settings, resolvedId);

  const { filtered } = await filterPayloadToExistingColumns(targetTable, updated);
  const { data, error } = await supabase.from(targetTable).upsert(filtered).select().maybeSingle();

  if (error) {
    throw new Error(`Failed to save global settings to public.${targetTable}: ${error.message}`);
  }

  await logAdminActivity({
    action: 'update_app_settings',
    module: 'settings',
    targetId: String(resolvedId),
    details: `Updated app settings in public.${targetTable} (seat_price: ₹${updated.seat_price}, status: ${updated.event_status}, maintenance: ${updated.is_maintenance_mode})`,
    beforeData: current as unknown as Record<string, unknown>,
    afterData: filtered,
  });

  return (data as AppSettings) || (updated as unknown as AppSettings);
}

// ====================================================================
// COMPREHENSIVE LIVE SCHEMA INSPECTOR & LEGACY AUDITOR
// ====================================================================

const MASTER_SCHEMA_REQUIREMENTS: {
  table: string;
  purpose: string;
  expectedColumns: string[];
}[] = [
  {
    table: 'users',
    purpose: 'Core APK user profiles (id, mobile/phone, full_name/name), total_earning & wallet_balance',
    expectedColumns: [
      'id',
      'mobile',
      'full_name',
      'referred_by',
      'is_active',
      'total_earning',
      'wallet_balance',
      'role',
      'created_at',
    ],
  },
  {
    table: 'fundora_bookings',
    purpose: '180-seat bookings, UTR & base64 payment proofs (Preserved)',
    expectedColumns: [
      'id',
      'seat_number',
      'user_mobile',
      'user_name',
      'amount',
      'utr_number',
      'qr_payload',
      'status',
      'sender_upi_id',
      'customer_id',
      'proof_image_base64',
      'png_uploaded_at',
      'payment_submitted_at',
      'created_at',
    ],
  },
  {
    table: 'fundora_winners',
    purpose: 'Monthly draw winners & broadcast status (Preserved)',
    expectedColumns: [
      'id',
      'month_name',
      'winner_name',
      'winning_amount',
      'prize_title',
      'draw_date',
      'is_published',
      'seat_number',
      'winner_mobile',
      'booking_id',
      'created_at',
    ],
  },
  {
    table: 'fundora_withdrawals',
    purpose: 'User withdrawal & payout queue (Preserved base table)',
    expectedColumns: ['id', 'user_mobile', 'user_name', 'amount', 'payment_method', 'account_details', 'status', 'created_at'],
  },
  {
    table: 'payment_requests',
    purpose: 'Deposits & Withdrawal payout verification queue',
    expectedColumns: [
      'id',
      'user_id',
      'type',
      'amount',
      'utr_number',
      'upi_id',
      'screenshot_url',
      'status',
      'admin_notes',
      'verified_by',
      'verified_at',
      'processed_at',
      'rejection_reason',
      'payout_reference',
      'created_at',
    ],
  },
  {
    table: 'wallet_transactions',
    purpose: 'Immutable wallet credit/debit ledger entries',
    expectedColumns: ['id', 'user_id', 'type', 'amount', 'balance_before', 'balance_after', 'description', 'reference_id', 'created_at'],
  },
  {
    table: 'payment_settings',
    purpose: 'Merchant QR & UPI gateway config (Preserving Q164166564@ybl)',
    expectedColumns: [
      'id',
      'upi_id',
      'payee_name',
      'qr_image_url',
      'payment_instructions',
      'supported_methods',
      'min_deposit',
      'max_deposit',
      'preset_amounts',
      'is_active',
    ],
  },
  {
    table: 'app_releases',
    purpose: 'Android APK distribution & Force Update metadata',
    expectedColumns: [
      'id',
      'version_name',
      'version_code',
      'release_title',
      'release_notes',
      'apk_download_url',
      'sha256_checksum',
      'is_published',
      'is_latest',
      'is_mandatory',
      'download_count',
    ],
  },
  {
    table: 'admin_users',
    purpose: 'Super Admin & Sub-Admin accounts + 16 granular permissions',
    expectedColumns: ['id', 'identifier', 'full_name', 'role', 'is_active', 'permissions', 'created_by', 'created_at', 'updated_at'],
  },
  {
    table: 'admin_activity_logs',
    purpose: 'Append-only before/after audit log of every admin action',
    expectedColumns: ['id', 'admin_email', 'admin_name', 'admin_role', 'action', 'module', 'target_id', 'before_data', 'after_data', 'result', 'created_at'],
  },
  {
    table: 'notifications',
    purpose: 'Push broadcast composer, targeted audience & delivery status',
    expectedColumns: ['id', 'title', 'message', 'notification_type', 'target_audience', 'delivery_status', 'sent_by', 'sent_at'],
  },
  {
    table: 'user_device_tokens',
    purpose: 'FCM device token registry for Android APK push notifications',
    expectedColumns: ['id', 'user_id', 'fcm_token', 'device_id', 'platform', 'is_active', 'last_seen_at'],
  },
  {
    table: 'notification_deliveries',
    purpose: 'Per-device push delivery history & failure diagnostics',
    expectedColumns: ['id', 'notification_id', 'user_id', 'device_token_id', 'status', 'sent_at'],
  },
  {
    table: 'campaigns',
    purpose: 'Promotional banners, discounts & dates synced to APK',
    expectedColumns: ['id', 'title', 'description', 'banner_url', 'discount_percentage', 'target_audience', 'start_date', 'end_date', 'is_active'],
  },
  {
    table: 'referrals',
    purpose: 'Referral conversion history & reward payout tracking',
    expectedColumns: ['id', 'referrer_id', 'referred_user_id', 'reward_amount', 'status', 'created_at'],
  },
  {
    table: 'referral_commission_settings',
    purpose: 'Super Admin fixed INR referral commission toggle & rate',
    expectedColumns: ['id', 'is_enabled', 'commission_amount', 'updated_by', 'updated_at'],
  },
  {
    table: 'referral_commissions',
    purpose: 'Immutable first-approved-deposit referral commission ledger (1 per referred user)',
    expectedColumns: ['id', 'referrer_user_id', 'referred_user_id', 'deposit_id', 'deposit_amount', 'commission_amount', 'status', 'created_at'],
  },
  {
    table: 'support_tickets',
    purpose: 'User Help Desk inquiries, attachments, assignment & replies',
    expectedColumns: ['id', 'user_id', 'subject', 'message', 'attachment_url', 'priority', 'status', 'assigned_admin', 'admin_reply', 'replied_at'],
  },
  {
    table: 'app_settings',
    purpose: 'Global 180-seat pricing, limits, WhatsApp support & maintenance toggle',
    expectedColumns: ['id', 'seat_price', 'total_seats', 'event_status', 'min_deposit', 'min_withdrawal', 'referral_bonus', 'is_maintenance_mode'],
  },
  {
    table: 'market_settings',
    purpose: 'Live Simulated Market configuration (starting price, targets, bounds, speed, volatility, direction)',
    expectedColumns: ['id', 'is_enabled', 'starting_price', 'target_profit_offset', 'target_loss_offset', 'max_upward_movement', 'max_downward_movement', 'duration_seconds', 'movement_speed_ms', 'volatility', 'direction'],
  },
  {
    table: 'market_sessions',
    purpose: 'Server-authoritative Live Simulated Market sessions synced via Realtime',
    expectedColumns: ['id', 'session_code', 'status', 'direction', 'starting_price', 'current_price', 'high_price', 'low_price', 'sequence_number', 'started_at', 'ended_at', 'is_simulated'],
  },
  {
    table: 'market_price_history',
    purpose: 'Tick-by-tick price history points for simulated market chart rendering',
    expectedColumns: ['id', 'session_id', 'sequence_number', 'price', 'delta', 'actual_trend', 'recorded_at'],
  },
  {
    table: 'market_events',
    purpose: 'Immutable Live Simulated Market admin control & lifecycle audit log',
    expectedColumns: ['id', 'session_id', 'event_type', 'actor_id', 'actor_email', 'summary', 'created_at'],
  },
];

export async function inspectFullSystemSchema(): Promise<FullSchemaInspectionReport> {
  const supabase = getSupabase();
  const config = getSupabaseConfig();
  const projectRef = extractProjectRef(config.url);
  const fullSchema = await inspectPostgrestOpenApiFull(true);
  const openApiTables = fullSchema.tables;

  const report: FullSchemaInspectionReport = {
    inspectedAt: new Date().toISOString(),
    projectUrl: config.url || 'Not Configured',
    projectRef,
    isConnected: Boolean(supabase),
    openApiTableCount: openApiTables.length,
    requirements: [],
    existingBuckets: [],
    missingBuckets: [],
    rpcChecks: [],
    preservedMerchantUpi: VERIFIED_MERCHANT_UPI_ID,
  };

  if (!supabase) {
    report.missingBuckets = ['finvoyage-apk-releases', 'qr-codes', 'payment-proofs', 'support-attachments'];
    return report;
  }

  for (const req of MASTER_SCHEMA_REQUIREMENTS) {
    const openApiMatch = openApiTables.find(t => t.name === req.table);
    if (fullSchema.ok && !openApiMatch) {
      report.requirements.push({
        table: req.table,
        purpose: req.purpose,
        status: 'missing',
        existingColumns: [],
        missingColumns: [...req.expectedColumns],
        rowCount: 0,
        error: `PGRST205: public.${req.table} is not exposed in PostgREST schema yet.`,
      });
      continue;
    }

    try {
      const openApiCols = openApiMatch?.columns || [];
      const countCol = openApiCols.includes('id') ? 'id' : openApiCols[0] || 'id';
      const useHeadCount = openApiCols.length > 0;
      const { error, count } = useHeadCount
        ? await supabase.from(req.table).select(countCol, { count: 'exact', head: true })
        : await supabase.from(req.table).select(buildSafeSelectClause(req.table, openApiCols), { count: 'exact' }).limit(1);

      if (error) {
        const isMissingCol = isMissingColumnPgError(error.code, error.message);
        const isMissing =
          !isMissingCol &&
          (error.code === '42P01' ||
            error.code === 'PGRST205' ||
            error.message.includes('schema cache') ||
            /relation\s+.*\s+does not exist|could not find the table/i.test(error.message));
        const isRls = error.code === '42501' || error.message.toLowerCase().includes('policy');
        const cols = openApiMatch?.columns || [];
        report.requirements.push({
          table: req.table,
          purpose: req.purpose,
          status: isMissingCol ? 'partial' : isMissing ? 'missing' : isRls ? 'rls_denied' : 'missing',
          existingColumns: cols,
          missingColumns: req.expectedColumns.filter(c => !cols.includes(c)),
          rowCount: 0,
          error: error.message,
        });
      } else {
        const cols = openApiCols;
        const missing =
          cols.length > 0 ? req.expectedColumns.filter(c => !cols.includes(c)) : [];
        report.requirements.push({
          table: req.table,
          purpose: req.purpose,
          status: missing.length > 0 ? 'partial' : 'exists',
          existingColumns: cols,
          missingColumns: missing,
          rowCount: count ?? 0,
        });
      }
    } catch (e: any) {
      report.requirements.push({
        table: req.table,
        purpose: req.purpose,
        status: 'missing',
        existingColumns: [],
        missingColumns: req.expectedColumns,
        rowCount: 0,
        error: e.message || String(e),
      });
    }
  }

  // Storage buckets check
  const requiredBuckets = ['finvoyage-apk-releases', 'qr-codes', 'payment-proofs', 'support-attachments'];
  try {
    const { data: buckets } = await supabase.storage.listBuckets();
    const names = Array.isArray(buckets) ? buckets.map(b => b.name) : [];
    report.existingBuckets = names;
    report.missingBuckets = requiredBuckets.filter(b => !names.includes(b));
  } catch {
    report.missingBuckets = requiredBuckets;
  }

  // Zero-error RPC detection via PostgREST OpenAPI spec (no PGRST202 404 probes)
  const expectedRpcs = [
    'is_super_admin',
    'is_admin',
    'has_admin_permission',
    'get_latest_apk_release',
    'get_seat_availability',
    'submit_booking_payment_atomic',
    'verify_booking_payment_atomic',
    'cancel_own_pending_booking_atomic',
    'submit_withdrawal_request_atomic',
    'adjust_fundora_wallet_atomic',
    'process_fundora_withdrawal_atomic',
    'approve_deposit_atomic',
    'reject_deposit_atomic',
    'process_withdrawal_atomic',
    'publish_monthly_winner',
    'reply_support_ticket_atomic',
    'upsert_user_fcm_token',
    'get_notification_target_tokens',
    'update_referral_commission_settings',
    'get_admin_referral_commission_summary',
    'get_admin_referral_commission_history',
    'get_my_referral_commission_dashboard',
    'admin_get_sub_admin_capacity',
    'admin_list_sub_admins',
    'admin_upsert_sub_admin',
    'admin_toggle_sub_admin_status',
    'admin_delete_sub_admin',
    'get_live_market_state',
    'get_live_market_history',
    'advance_live_market_tick',
    'admin_update_market_settings',
    'admin_create_market_session',
    'admin_control_market_session',
  ];

  if (fullSchema.ok) {
    const exposedRpcSet = new Set(fullSchema.rpcs);
    for (const fnName of expectedRpcs) {
      const exists = exposedRpcSet.has(fnName);
      report.rpcChecks.push({
        name: `${fnName}()`,
        exists,
        note: exists ? 'Active in PostgreSQL (OpenAPI verified)' : 'Pending SQL Migration',
      });
    }
  } else {
    for (const fnName of expectedRpcs) {
      report.rpcChecks.push({
        name: `${fnName}()`,
        exists: false,
        note: 'Unable to inspect OpenAPI RPC paths',
      });
    }
  }

  return report;
}

export async function auditDatabaseSchema(): Promise<DatabaseAuditReport> {
  const supabase = getSupabase();
  const config = getSupabaseConfig();
  const projectRef = extractProjectRef(config.url);

  let authRole: 'authenticated_admin' | 'anon_public' | 'not_connected' = 'not_connected';
  let adminEmail: string | null = null;

  if (supabase) {
    try {
      const { data: sessData } = await supabase.auth.getSession();
      if (sessData.session?.user) {
        authRole = 'authenticated_admin';
        adminEmail = sessData.session.user.email || null;
      } else {
        authRole = 'anon_public';
      }
    } catch {
      authRole = 'anon_public';
    }
  }

  const fullSchema = await inspectPostgrestOpenApiFull(true);
  const openApiDiscoveredTables = fullSchema.tables;
  const openApiSet = new Set(openApiDiscoveredTables.map(t => t.name));

  const report: DatabaseAuditReport = {
    timestamp: new Date().toISOString(),
    supabaseUrl: config.url || 'Not Configured',
    projectRef,
    authRole,
    adminEmail,
    isConnected: Boolean(supabase),
    openApiDiscoveredTables,
    tables: [],
    rpcFunctions: [],
    realtimeStatus: 'Connected',
  };

  if (!supabase) {
    return report;
  }

  const knownTargets = [
    'users',
    'fundora_bookings',
    'bookings',
    'winners',
    'fundora_winners',
    'payment_requests',
    'withdrawals',
    'fundora_withdrawals',
    'deposits',
    'wallet_transactions',
    'payment_settings',
    'settings',
    'fundora_settings',
    'support_tickets',
    'app_releases',
    'admin_users',
    'admin_activity_logs',
    'notifications',
    'user_device_tokens',
    'notification_deliveries',
    'campaigns',
    'referrals',
    'referral_commission_settings',
    'referral_commissions',
    'app_settings',
    'market_settings',
    'market_sessions',
    'market_price_history',
    'market_events',
  ];

  const allTargets = Array.from(
    new Set([...knownTargets, ...openApiDiscoveredTables.map(t => t.name)])
  );

  for (const tableName of allTargets) {
    if (fullSchema.ok && !openApiSet.has(tableName)) {
      report.tables.push({
        name: tableName,
        status: 'missing',
        rowCount: 0,
        detectedColumns: [],
        error: `Not exposed in public schema (PGRST205)`,
      });
      continue;
    }

    try {
      const openApiCols =
        openApiDiscoveredTables.find(t => t.name === tableName)?.columns || [];
      const countCol = openApiCols.includes('id') ? 'id' : openApiCols[0] || 'id';
      const useHeadCount = openApiCols.length > 0;
      const { data, error, count } = useHeadCount
        ? await supabase.from(tableName).select(countCol, { count: 'exact', head: true })
        : await supabase.from(tableName).select(buildSafeSelectClause(tableName, openApiCols), { count: 'exact' }).limit(1);

      if (error) {
        const isMissingCol = isMissingColumnPgError(error.code, error.message);
        if (
          !isMissingCol &&
          (error.code === '42P01' ||
            error.code === 'PGRST205' ||
            /relation\s+.*\s+does not exist|could not find the table/i.test(error.message) ||
            error.message.includes('schema cache'))
        ) {
          report.tables.push({
            name: tableName,
            status: 'missing',
            rowCount: 0,
            detectedColumns: [],
            error: error.message,
          });
        } else if (error.code === '42501' || error.message.toLowerCase().includes('policy')) {
          report.tables.push({
            name: tableName,
            status: 'rls_denied',
            rowCount: 0,
            detectedColumns: [],
            error: error.message,
          });
        } else {
          report.tables.push({
            name: tableName,
            status: 'error',
            rowCount: 0,
            detectedColumns: [],
            error: error.message,
          });
        }
      } else {
        const rows = Array.isArray(data) ? data : [];
        const detectedColumns =
          rows.length > 0 ? Object.keys(rows[0]).filter(c => !SENSITIVE_COLUMNS_BLACKLIST.has(c.toLowerCase())) : openApiCols;
        const finalCount = count !== null ? count : rows.length;

        report.tables.push({
          name: tableName,
          status: finalCount > 0 ? 'connected' : 'empty',
          rowCount: finalCount,
          detectedColumns,
        });
      }
    } catch (e: any) {
      report.tables.push({
        name: tableName,
        status: 'error',
        rowCount: 0,
        detectedColumns: [],
        error: e.message || String(e),
      });
    }
  }

  if (fullSchema.ok) {
    const hasPubWinner = fullSchema.rpcs.includes('publish_monthly_winner');
    report.rpcFunctions.push({
      name: 'publish_monthly_winner()',
      status: hasPubWinner ? 'detected' : 'not_found',
      note: hasPubWinner
        ? 'Function is registered and callable in PostgreSQL.'
        : 'Function not defined in public schema.',
    });
  } else {
    report.rpcFunctions.push({
      name: 'publish_monthly_winner()',
      status: 'not_found',
      note: 'Unable to verify RPC paths in OpenAPI.',
    });
  }

  return report;
}

// ====================================================================
// COMPATIBILITY EXPORTS
// ====================================================================

export const updateUserBlockStatus = toggleUserBlockStatus;

export async function publishWinner(params: {
  draw_month?: string;
  month?: string;
  prize_title?: string;
  prize_name?: string;
  prize_amount: number;
  winner_name?: string;
  user_name?: string;
  winner_phone?: string;
  user_phone?: string;
  seat_number?: number;
  booking_id?: string | null;
  winner_date?: string;
  user_id?: string;
  is_published?: boolean;
  published_at?: string;
  sendBroadcast?: boolean;
}): Promise<{ winnerId?: string; broadcastStatus: string; broadcastNote: string }> {
  return publishMonthlyWinner({
    month: params.month || params.draw_month || 'Current Month',
    prize_name: params.prize_name || params.prize_title || 'Grand Prize',
    prize_amount: params.prize_amount,
    winner_name: params.winner_name || params.user_name || 'Declared Winner',
    winner_phone: params.winner_phone || params.user_phone || '',
    seat_number: params.seat_number,
    booking_id: params.booking_id,
    winner_date: params.winner_date,
    user_id: params.user_id,
    is_published: params.is_published,
    sendBroadcast: params.sendBroadcast ?? true,
  });
}

export async function fetchSupportTickets(): Promise<SupportTicket[]> {
  const result = await fetchTicketsWithDiagnostics();
  return result.data;
}

export const replySupportTicket = replyToSupportTicket;

// ====================================================================
// 9. REFERRAL COMMISSION MANAGEMENT & MEMBER REFERRAL PORTAL
// ====================================================================

export async function fetchReferralCommissionOverview(): Promise<{
  summary: ReferralCommissionSummary;
  isLiveDb: boolean;
  error?: string;
}> {
  const fallback: ReferralCommissionSummary = {
    is_enabled: DEFAULT_REFERRAL_COMMISSION_SETTINGS.is_enabled,
    commission_amount: DEFAULT_REFERRAL_COMMISSION_SETTINGS.commission_amount,
    updated_by: null,
    updated_at: null,
    total_commission_paid: 0,
    total_successful_rewards: 0,
    pending_referred_users: 0,
    pending_deposit_reviews: 0,
    total_pending_rewards: 0,
  };

  const supabase = getSupabase();
  if (!supabase) {
    return { summary: fallback, isLiveDb: false, error: 'Supabase client is not connected.' };
  }

  try {
    const { data, error } = await supabase.rpc('get_admin_referral_commission_summary');
    if (!error && data && typeof data === 'object') {
      const row = data as Record<string, unknown>;
      return {
        summary: {
          is_enabled: row.is_enabled !== false,
          commission_amount: Number(row.commission_amount ?? 100),
          updated_by: row.updated_by ? String(row.updated_by) : null,
          updated_at: row.updated_at ? String(row.updated_at) : null,
          total_commission_paid: Number(row.total_commission_paid ?? 0),
          total_successful_rewards: Number(row.total_successful_rewards ?? 0),
          pending_referred_users: Number(row.pending_referred_users ?? 0),
          pending_deposit_reviews: Number(row.pending_deposit_reviews ?? 0),
          total_pending_rewards: Number(row.total_pending_rewards ?? 0),
        },
        isLiveDb: true,
      };
    }

    // Fallback check when Migration 14 RPC has not been applied yet: inspect base settings table if present
    const settingsInfo = await getExposedTableInfo('referral_commission_settings');
    if (settingsInfo.checked && !settingsInfo.exists) {
      const appSettings = await fetchAppSettingsWithMeta();
      return {
        summary: {
          ...fallback,
          commission_amount: Number(appSettings.settings.referral_bonus ?? 100),
        },
        isLiveDb: false,
        error:
          'Migration 14 (`public.referral_commission_settings` & `public.referral_commissions`) is not deployed in Supabase yet.',
      };
    }

    const { data: sRow, error: sErr } = await supabase
      .from('referral_commission_settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle();

    if (sErr) {
      return { summary: fallback, isLiveDb: false, error: error?.message || sErr.message };
    }

    return {
      summary: {
        ...fallback,
        is_enabled: sRow?.is_enabled !== false,
        commission_amount: Number(sRow?.commission_amount ?? 100),
        updated_by: sRow?.updated_by || null,
        updated_at: sRow?.updated_at || null,
      },
      isLiveDb: true,
      error: error?.message,
    };
  } catch (err: unknown) {
    return {
      summary: fallback,
      isLiveDb: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function saveReferralCommissionSettings(input: {
  is_enabled: boolean;
  commission_amount: number;
}): Promise<ReferralCommissionSettings> {
  requireSuperAdmin();
  assertOnline('Updating referral commission settings');
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not connected.');

  const validated = validateReferralCommissionSettingsInput(input);

  const { data, error } = await supabase.rpc('update_referral_commission_settings', {
    p_is_enabled: validated.is_enabled,
    p_commission_amount: validated.commission_amount,
  });

  if (error) {
    if (/PGRST202|does not exist|schema cache/i.test(error.message)) {
      throw new Error(
        'Migration 14 RPC `update_referral_commission_settings` is not deployed in Supabase yet. Run Migration 14 in Supabase SQL Editor first.'
      );
    }
    throw new Error(`Failed saving referral commission settings: ${error.message}`);
  }

  const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  return {
    id: 1,
    is_enabled: row.is_enabled !== undefined ? Boolean(row.is_enabled) : validated.is_enabled,
    commission_amount: Number(row.commission_amount ?? validated.commission_amount),
    updated_by: row.updated_by ? String(row.updated_by) : null,
    updated_at: row.updated_at ? String(row.updated_at) : new Date().toISOString(),
  };
}

export async function fetchReferralCommissionsWithDiagnostics(): Promise<
  FeatureQueryResult<ReferralCommissionRecord[]>
> {
  const startTime = Date.now();
  const config = getSupabaseConfig();
  const supabase = getSupabase();
  if (!supabase || !config.url || !config.anonKey) {
    return {
      data: [],
      status: 'unconfigured',
      error: 'Supabase credentials missing.',
      tableProbed: 'referral_commissions',
      rowCount: 0,
      detectedColumns: [],
    };
  }

  try {
    const { data, error } = await supabase.rpc('get_admin_referral_commission_history');
    if (!error && Array.isArray(data)) {
      const mapped: ReferralCommissionRecord[] = data.map((row: any) => ({
        id: String(row.id),
        referrer_user_id: String(row.referrer_user_id),
        referrer_name: String(row.referrer_name || `User FV-${row.referrer_user_id}`),
        referrer_referral_id: String(row.referrer_referral_id || `FV-${row.referrer_user_id}`),
        referred_user_id: String(row.referred_user_id),
        referred_user_name: String(row.referred_user_name || `User FV-${row.referred_user_id}`),
        referred_user_code: String(row.referred_user_code || `FV-${row.referred_user_id}`),
        deposit_id: String(row.deposit_id),
        first_approved_deposit_amount: Number(row.first_approved_deposit_amount ?? row.deposit_amount ?? 0),
        commission_amount: Number(row.commission_amount ?? 0),
        deposit_verification_status:
          row.deposit_verification_status === 'rejected'
            ? 'rejected'
            : row.deposit_verification_status === 'pending'
            ? 'pending'
            : 'approved',
        commission_status:
          row.commission_status === 'reversed'
            ? 'reversed'
            : row.commission_status === 'pending'
            ? 'pending'
            : 'credited',
        approved_by: row.approved_by || null,
        created_at: String(row.created_at || new Date().toISOString()),
      }));

      return {
        data: mapped,
        status: mapped.length === 0 ? 'empty' : 'success',
        error: null,
        tableProbed: 'referral_commissions',
        rowCount: mapped.length,
        detectedColumns: [
          'referrer_name',
          'referrer_referral_id',
          'referred_user_name',
          'referred_user_id',
          'first_approved_deposit_amount',
          'commission_amount',
          'deposit_verification_status',
          'commission_status',
          'created_at',
        ],
        httpStatus: 200,
        queryDurationMs: Date.now() - startTime,
      };
    }

    const tblInfo = await getExposedTableInfo('referral_commissions');
    if (tblInfo.checked && !tblInfo.exists) {
      return {
        data: [],
        status: 'error',
        error:
          'Migration 14 (`public.referral_commissions`) is not deployed in Supabase yet. Run Migration 14 in Supabase SQL Editor.',
        tableProbed: 'referral_commissions',
        rowCount: 0,
        detectedColumns: [],
        httpStatus: 404,
        queryDurationMs: Date.now() - startTime,
      };
    }

    return {
      data: [],
      status: 'error',
      error: error?.message || 'Failed fetching referral commission history.',
      tableProbed: 'referral_commissions',
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: Date.now() - startTime,
    };
  } catch (err: unknown) {
    return {
      data: [],
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      tableProbed: 'referral_commissions',
      rowCount: 0,
      detectedColumns: [],
      queryDurationMs: Date.now() - startTime,
    };
  }
}

export interface MemberPortalSessionBundle {
  accessToken: string;
  refreshToken: string;
  userSummary: {
    id: string;
    fullName: string;
    referralCode: string;
  };
}

/**
 * Creates an isolated in-memory Supabase client (persistSession: false) for Member Referral Dashboard
 * requests so user logins NEVER overwrite or conflict with Admin Panel sessions or recovery tokens.
 */
function createIsolatedMemberSupabaseClient(accessToken?: string): SupabaseClient {
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) {
    throw new Error('Supabase configuration is missing.');
  }
  return createClient(normalizeSupabaseUrl(config.url), config.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: accessToken
      ? {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      : undefined,
  });
}

export { validateAndBuildMemberAuthPayload };

export async function authenticateMemberPortal(params: {
  mode: 'login' | 'signup';
  mobile: string;
  password: string;
  fullName?: string;
  email?: string;
  referralCode?: string;
}): Promise<{
  session: MemberPortalSessionBundle;
  dashboard: UserReferralDashboardData;
}> {
  assertOnline(params.mode === 'signup' ? 'Member registration' : 'Member login');

  const requestBody = validateAndBuildMemberAuthPayload(params);

  const memberClient = createIsolatedMemberSupabaseClient();
  const { data, error } = await memberClient.functions.invoke('mobile-auth-bridge', {
    body: requestBody,
  });

  if (error || !data?.session?.access_token) {
    let serverErr = data?.error || '';
    try {
      const ctx = (error as any)?.context;
      if (!serverErr && ctx && typeof ctx.json === 'function') {
        const parsed = await ctx.json();
        serverErr = parsed?.error || '';
      }
    } catch {
      // ignore non-JSON body
    }
    throw new Error(serverErr || error?.message || 'Unable to authenticate member account.');
  }

  const accessToken = String(data.session.access_token);
  const refreshToken = String(data.session.refresh_token || '');
  const session: MemberPortalSessionBundle = {
    accessToken,
    refreshToken,
    userSummary: {
      id: String(data.user?.id || ''),
      fullName: String(data.user?.full_name || params.fullName || 'FINVOYAGE Member'),
      referralCode: String(data.user?.referral_code || `FV-${data.user?.id || ''}`),
    },
  };

  const dashboard = await fetchMemberReferralDashboardWithSession(session);
  return { session, dashboard };
}

export async function fetchMemberReferralDashboardWithSession(
  session: MemberPortalSessionBundle
): Promise<UserReferralDashboardData> {
  assertOnline('Loading member referral dashboard');
  const authedMemberClient = createIsolatedMemberSupabaseClient(session.accessToken);
  if (session.refreshToken) {
    await authedMemberClient.auth.setSession({
      access_token: session.accessToken,
      refresh_token: session.refreshToken,
    });
  }

  const { data, error } = await authedMemberClient.rpc('get_my_referral_commission_dashboard');
  if (error) {
    if (/PGRST202|does not exist|schema cache/i.test(error.message)) {
      throw new Error(
        'Referral Commission Dashboard RPC (`get_my_referral_commission_dashboard`) is not deployed yet. Deploy Migration 14 first.'
      );
    }
    throw new Error(error.message);
  }

  const payload = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const rawHistory = Array.isArray(payload.history) ? payload.history : [];

  return {
    user_id: String(payload.user_id ?? session.userSummary.id ?? ''),
    full_name: String(payload.full_name ?? session.userSummary.fullName ?? 'FINVOYAGE Member'),
    my_referral_id: String(payload.my_referral_id ?? session.userSummary.referralCode ?? ''),
    referral_status: payload.referral_status === 'disabled' ? 'disabled' : 'active',
    commission_enabled: payload.commission_enabled !== false,
    active_commission_amount: Number(payload.active_commission_amount ?? 0),
    total_referred_users: Number(payload.total_referred_users ?? 0),
    pending_referred_users: Number(payload.pending_referred_users ?? 0),
    pending_referral_rewards: Number(payload.pending_referral_rewards ?? 0),
    successful_referral_rewards: Number(payload.successful_referral_rewards ?? 0),
    total_earned_commission: Number(payload.total_earned_commission ?? 0),
    history: rawHistory.map((item: any) => ({
      referred_user_name: String(item.referred_user_name || 'FINVOYAGE Member'),
      referred_user_referral_id: String(item.referred_user_referral_id || ''),
      joined_at: String(item.joined_at || new Date().toISOString()),
      first_deposit_status:
        item.first_deposit_status === 'approved'
          ? 'approved'
          : item.first_deposit_status === 'pending_review'
          ? 'pending_review'
          : 'awaiting_deposit',
      commission_amount: Number(item.commission_amount ?? 0),
      commission_status:
        item.commission_status === 'credited'
          ? 'credited'
          : item.commission_status === 'reversed'
          ? 'reversed'
          : item.commission_status === 'disabled'
          ? 'disabled'
          : item.commission_status === 'not_eligible'
          ? 'not_eligible'
          : 'pending',
      commission_date: item.commission_date ? String(item.commission_date) : null,
    })),
  };
}

