import { AuthMFAVerifyResponse, Session, User } from '@supabase/supabase-js';
import {
  CANONICAL_PROJECT_REF,
  CANONICAL_SUPABASE_URL,
  HANDLED_RECOVERY_KEYS_STORAGE_KEY,
  clearPasswordRecoveryObserved,
  extractSupabaseProjectRef,
  getSupabase,
  getSupabaseConfig,
  isCanonicalProductionUrl,
  isNetworkOnline,
  markPasswordRecoveryObserved,
  normalizeSupabaseUrl,
} from './supabase';
import {
  AdminPermissionKey,
  AdminPermissions,
  AdminRole,
  AuthenticatedAdminContext,
  AuthenticatorAssuranceLevel,
  DEFAULT_SUBADMIN_PERMISSIONS,
  FULL_ADMIN_PERMISSIONS,
  MfaAssuranceStatus,
  MfaFactorSummary,
  MfaRecoveryCodesStatus,
} from '../types/finvoyage';

async function getExposedSchemaForAuth(): Promise<Map<string, string[]> | null> {
  const config = getSupabaseConfig();
  if (!config.url || !config.anonKey) return null;
  try {
    const supabase = getSupabase();
    let bearer = config.anonKey;
    if (supabase) {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) bearer = data.session.access_token;
    }
    const res = await fetch(`${normalizeSupabaseUrl(config.url)}/rest/v1/`, {
      method: 'GET',
      headers: {
        apikey: config.anonKey,
        Authorization: `Bearer ${bearer}`,
        Accept: 'application/openapi+json, application/json',
      },
    });
    if (!res.ok) return null;
    const spec = await res.json();
    const defs = (spec?.definitions || spec?.components?.schemas || {}) as Record<string, any>;
    const map = new Map<string, string[]>();
    for (const [tbl, def] of Object.entries(defs)) {
      const cols = def?.properties ? Object.keys(def.properties) : [];
      map.set(tbl, cols);
    }
    return map;
  } catch {
    return null;
  }
}

export async function hasSupabaseJwtSession(): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return false;
  try {
    const { data, error } = await supabase.auth.getSession();
    return Boolean(!error && data?.session?.access_token);
  } catch {
    return false;
  }
}

const ADMIN_SESSION_STORAGE_KEY = 'finvoyage_admin_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours strict session window
const RECENT_AUTH_WINDOW_MS = 1000 * 60 * 10; // 10 minutes for sensitive MFA security changes

let inMemoryAdminContext: AuthenticatedAdminContext | null = null;
let lastInteractiveReauthAt = 0;

// In-memory rate limiting for OTP / recovery code verification attempts per user
const otpAttemptMap = new Map<
  string,
  { failures: number; lockedUntil: number; mustReauthenticate: boolean }
>();

export interface OtpRateLimitState {
  isLocked: boolean;
  remainingSeconds: number;
  failures: number;
  mustReauthenticate: boolean;
}

export function getOtpRateLimitState(userId?: string | null): OtpRateLimitState {
  const key = userId || 'anonymous_admin';
  const entry = otpAttemptMap.get(key);
  if (!entry) {
    return { isLocked: false, remainingSeconds: 0, failures: 0, mustReauthenticate: false };
  }
  const remainingMs = Math.max(0, entry.lockedUntil - Date.now());
  return {
    isLocked: remainingMs > 0 || entry.mustReauthenticate,
    remainingSeconds: Math.ceil(remainingMs / 1000),
    failures: entry.failures,
    mustReauthenticate: entry.mustReauthenticate,
  };
}

function recordOtpFailure(userId?: string | null): OtpRateLimitState {
  const key = userId || 'anonymous_admin';
  const prev = otpAttemptMap.get(key) || { failures: 0, lockedUntil: 0, mustReauthenticate: false };
  const failures = prev.failures + 1;
  let lockedUntil = prev.lockedUntil;
  let mustReauthenticate = prev.mustReauthenticate;

  if (failures >= 10) {
    mustReauthenticate = true;
    lockedUntil = Date.now() + 1000 * 60 * 5;
  } else if (failures >= 5) {
    const extraBatches = Math.floor((failures - 5) / 2);
    const cooldownMs = Math.min(1000 * 60 * 5, 1000 * 60 * Math.pow(2, extraBatches));
    lockedUntil = Date.now() + cooldownMs;
  }

  otpAttemptMap.set(key, { failures, lockedUntil, mustReauthenticate });
  return getOtpRateLimitState(key);
}

function clearOtpFailures(userId?: string | null): void {
  const key = userId || 'anonymous_admin';
  otpAttemptMap.delete(key);
}

export type AdminAuthErrorCode =
  | 'invalid_input'
  | 'invalid_credentials'
  | 'not_authorized'
  | 'inactive'
  | 'mfa_required'
  | 'mfa_failed'
  | 'network_or_config'
  | 'session_expired';

export interface AdminAuthResult {
  success: boolean;
  user?: User;
  error?: string;
  errorCode?: AdminAuthErrorCode;
  isAdmin?: boolean;
  adminContext?: AuthenticatedAdminContext;
  mfaRequired?: boolean;
  mfaMode?: 'challenge' | 'enroll';
  mfaStatus?: MfaAssuranceStatus;
  remainingCooldownSec?: number;
  mustReauthenticate?: boolean;
}

export interface TotpEnrollmentStartResult {
  success: boolean;
  factorId?: string;
  qrCodeSvgDataUrl?: string;
  secret?: string;
  uri?: string;
  friendlyName?: string;
  error?: string;
}

export function normalizePermissions(
  raw: unknown,
  role: AdminRole
): AdminPermissions {
  if (role === 'super_admin') {
    return { ...FULL_ADMIN_PERMISSIONS };
  }
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    dashboard: Boolean(source.dashboard),
    users: Boolean(source.users),
    payments: Boolean(source.payments),
    withdrawals: Boolean(source.withdrawals),
    wallets: Boolean(source.wallets),
    qr_upi: Boolean(source.qr_upi),
    bookings: Boolean(source.bookings),
    winners: Boolean(source.winners),
    notifications: Boolean(source.notifications),
    campaigns: Boolean(source.campaigns),
    referrals: Boolean(source.referrals),
    support: Boolean(source.support),
    reports: Boolean(source.reports),
    market_control: Boolean(source.market_control),
    apk_management: false,
    settings: Boolean(source.settings),
    sql_management: Boolean(source.sql_management),
  };
}

function clearLocalAdminSessionState(): void {
  inMemoryAdminContext = null;
  try {
    localStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function getActiveAdminContext(): AuthenticatedAdminContext | null {
  if (
    inMemoryAdminContext &&
    inMemoryAdminContext.aal === 'aal2' &&
    Date.now() < inMemoryAdminContext.sessionExpiresAt
  ) {
    return inMemoryAdminContext;
  }
  try {
    const raw = localStorage.getItem(ADMIN_SESSION_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const expiresAt = parsed.expiresAt || (parsed.timestamp ? parsed.timestamp + SESSION_TTL_MS : 0);
      const ctx = parsed.adminContext as AuthenticatedAdminContext | undefined;
      if (parsed.email && Date.now() < expiresAt && ctx && ctx.aal === 'aal2') {
        inMemoryAdminContext = ctx;
        return inMemoryAdminContext;
      }
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function hasAdminPermission(
  context: AuthenticatedAdminContext | null | undefined,
  permission: AdminPermissionKey
): boolean {
  if (!context || !context.isActive) return false;
  if (context.aal !== 'aal2') return false;
  if (Date.now() >= context.sessionExpiresAt) return false;
  if (context.role === 'super_admin') return true;
  const key = String(permission || '').trim().toLowerCase();
  if (key === 'apk_management' || key === 'admin_management' || key === 'activity_logs') {
    return false;
  }
  return Boolean(context.permissions?.[permission]);
}

export function requireAdminPermission(permission: AdminPermissionKey): AuthenticatedAdminContext {
  const ctx = getActiveAdminContext();
  if (!ctx) {
    throw new Error('Unauthorized: Verified AAL2 Admin session is missing or expired. Please sign in again.');
  }
  if (!ctx.isActive) {
    throw new Error('Account Disabled: This admin account has been deactivated by a Super Admin.');
  }
  if (ctx.aal !== 'aal2') {
    throw new Error('MFA Verification Required: Complete Authenticator 2FA verification to proceed.');
  }
  if (!hasAdminPermission(ctx, permission)) {
    throw new Error(`Permission Denied: Your role lacks the "${permission}" permission.`);
  }
  return ctx;
}

export function requireSuperAdmin(): AuthenticatedAdminContext {
  const ctx = getActiveAdminContext();
  if (!ctx || ctx.role !== 'super_admin' || !ctx.isActive || ctx.aal !== 'aal2') {
    throw new Error(
      'Super Admin AAL2 Required: Only an MFA-verified Super Admin can manage Admin accounts & security.'
    );
  }
  return ctx;
}

export async function requireAuthenticatedAdminAal2(): Promise<{
  user: User;
  context: AuthenticatedAdminContext;
  mfaStatus: MfaAssuranceStatus;
}> {
  if (!isNetworkOnline()) {
    throw new Error('Offline: active internet connection to Supabase is required.');
  }
  const supabase = getSupabase();
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  const { data: sessionRes, error: sessionErr } = await supabase.auth.getSession();
  if (sessionErr || !sessionRes?.session?.user) {
    throw new Error('No active Supabase Auth session found. Please sign in again.');
  }
  const user = sessionRes.session.user;
  const roleInfo = await verifyUserAdminRole(user);
  if (!roleInfo.isAdmin || !roleInfo.isActive) {
    throw new Error(roleInfo.deniedReason || 'Active Admin authorization is required.');
  }
  const mfaStatus = await getMfaAssuranceStatus();
  if (mfaStatus.currentLevel !== 'aal2') {
    throw new Error('AAL2 MFA verification is required before performing this security action.');
  }
  const context: AuthenticatedAdminContext = {
    email: user.email || '',
    userId: user.id,
    fullName: roleInfo.fullName,
    role: roleInfo.role,
    permissions: roleInfo.permissions,
    isActive: true,
    roleSource: roleInfo.roleSource || 'supabase_mfa_aal2',
    sessionExpiresAt: getActiveAdminContext()?.sessionExpiresAt || Date.now() + SESSION_TTL_MS,
    aal: 'aal2',
    mfaVerifiedAt: mfaStatus.lastMfaVerifiedAt || Date.now(),
  };
  return { user, context, mfaStatus };
}

const VALID_ADMIN_DB_ROLES = new Set([
  'super_admin',
  'sub_admin',
  'admin',
]);

function isExplicitlyUnverifiedAuthUser(user: User): boolean {
  const userAny = user as unknown as Record<string, any>;
  if (!userAny.email_confirmed_at && !userAny.confirmed_at) {
    return true;
  }
  if (user.user_metadata && user.user_metadata.email_verified === false) {
    return true;
  }
  if (user.app_metadata && user.app_metadata.email_verified === false) {
    return true;
  }
  return false;
}

function selectBestMatchingAdminRow(
  rows: Record<string, any>[],
  userId: string,
  emailLower: string
): { row: Record<string, any> | null; identityMismatch: boolean } {
  if (rows.length === 0) return { row: null, identityMismatch: false };

  const uidLower = (userId || '').toLowerCase().trim();
  if (!uidLower) return { row: null, identityMismatch: false };

  const conflictingEmailRow = rows.find(r => {
    const rowId = String(r.id || '').toLowerCase().trim();
    const rowIdentifier = String(r.identifier || '').toLowerCase().trim();
    return Boolean(emailLower && rowIdentifier === emailLower && rowId && rowId !== uidLower);
  });

  if (conflictingEmailRow) {
    return { row: conflictingEmailRow, identityMismatch: true };
  }

  const exactIdMatch = rows.find(
    r => r.id && String(r.id).toLowerCase().trim() === uidLower
  );

  if (!exactIdMatch) {
    const anyEmailRow = rows.find(
      r => r.identifier && String(r.identifier).toLowerCase().trim() === emailLower
    );
    return { row: anyEmailRow || null, identityMismatch: Boolean(anyEmailRow) };
  }

  const matchedIdentifier = String(exactIdMatch.identifier || '').toLowerCase().trim();
  if (emailLower && matchedIdentifier && matchedIdentifier !== emailLower) {
    return { row: exactIdMatch, identityMismatch: true };
  }

  return { row: exactIdMatch, identityMismatch: false };
}

/**
 * Verifies if an authenticated Supabase user possesses the Super Admin or Admin role
 * against the verified live public.admin_users table (id = auth.users.id::text).
 * Never assumes user_id or password_hash columns, never trusts email-only matches,
 * never trusts app_metadata alone, and never depends on fundora_users.
 */
export async function verifyUserAdminRole(user: User): Promise<{
  isAdmin: boolean;
  role: AdminRole;
  permissions: AdminPermissions;
  isActive: boolean;
  fullName: string;
  roleSource?: string;
  deniedCode?: 'not_authorized' | 'inactive' | 'network_or_config';
  deniedReason?: string;
}> {
  const emailLower = (user.email || '').toLowerCase().trim();
  const displayName =
    String(user.user_metadata?.full_name || user.email?.split('@')[0] || 'Administrator');

  if (!user.id || isExplicitlyUnverifiedAuthUser(user)) {
    return {
      isAdmin: false,
      role: 'admin',
      permissions: { ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false },
      isActive: false,
      fullName: displayName,
      deniedCode: 'not_authorized',
      deniedReason:
        'Access Denied: Supabase Auth identity or email verification could not be confirmed.',
    };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return {
      isAdmin: false,
      role: 'admin',
      permissions: { ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false },
      isActive: false,
      fullName: displayName,
      deniedCode: 'network_or_config',
      deniedReason: 'Supabase client is not configured.',
    };
  }

  const exposedSchema = await getExposedSchemaForAuth();
  let adminLookupError: string | null = null;
  let adminTableReachable = false;

  // Authoritative public.admin_users check against verified live columns only (no user_id, no password_has)
  try {
    const adminCols = exposedSchema?.get('admin_users') || [];
    const safeLiveCols = ['id', 'identifier', 'full_name', 'role', 'is_active', 'permissions'];
    const requiredSecurityCols = ['id', 'identifier', 'role', 'is_active'];

    if (
      exposedSchema?.has('admin_users') &&
      adminCols.length > 0 &&
      !requiredSecurityCols.every(col => adminCols.includes(col))
    ) {
      return {
        isAdmin: false,
        role: 'admin',
        permissions: { ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false },
        isActive: false,
        fullName: displayName,
        deniedCode: 'network_or_config',
        deniedReason:
          'public.admin_users SELECT column grants are incomplete for this authenticated session. Apply the latest Supabase SQL migration and retry.',
      };
    }

    const selectCols =
      adminCols.length > 0
        ? safeLiveCols.filter(c => adminCols.includes(c))
        : safeLiveCols;

    const sanitizedEmail = emailLower.replace(/[,()]/g, '');
    const sanitizedUid = (user.id || '').replace(/[,()]/g, '');
    const filters: string[] = [];
    if (sanitizedUid) {
      filters.push(`id.eq.${sanitizedUid}`);
    }
    if (sanitizedEmail) {
      filters.push(`identifier.ilike.${sanitizedEmail}`);
    }

    if (filters.length > 0 && selectCols.length > 0) {
      const primaryRes = await supabase
        .from('admin_users')
        .select(selectCols.join(', '))
        .or(filters.join(','))
        .limit(5);

      const adminRows: Record<string, any>[] = Array.isArray(primaryRes.data)
        ? (primaryRes.data as Record<string, any>[])
        : primaryRes.data
          ? [primaryRes.data as Record<string, any>]
          : [];
      const adminErr = primaryRes.error;

      if (adminErr) {
        const msg = adminErr.message || 'Database error';
        adminLookupError = msg;
      } else {
        adminTableReachable = true;
        const { row: adminRow, identityMismatch } = selectBestMatchingAdminRow(
          adminRows,
          user.id,
          emailLower
        );

        if (identityMismatch) {
          return {
            isAdmin: false,
            role: 'admin',
            permissions: { ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false },
            isActive: false,
            fullName: String(adminRow?.full_name || displayName),
            roleSource: 'public.admin_users',
            deniedCode: 'not_authorized',
            deniedReason:
              'Access Denied: Authenticated Supabase user UUID does not match the authorized Admin record.',
          };
        }

        if (adminRow) {
          const rowAny = adminRow as Record<string, any>;
          if (rowAny.is_active === false) {
            return {
              isAdmin: false,
              role: 'admin',
              permissions: { ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false },
              isActive: false,
              fullName: String(rowAny.full_name || displayName),
              roleSource: 'public.admin_users',
              deniedCode: 'inactive',
              deniedReason: 'This Admin account is inactive or disabled. Contact a Super Admin.',
            };
          }

          const rawRole = String(rowAny.role || '').toLowerCase().trim();
          if (!VALID_ADMIN_DB_ROLES.has(rawRole)) {
            return {
              isAdmin: false,
              role: 'admin',
              permissions: { ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false },
              isActive: false,
              fullName: String(rowAny.full_name || displayName),
              roleSource: 'public.admin_users',
              deniedCode: 'not_authorized',
              deniedReason:
                'Access Denied: Admin record does not have an authorized admin role.',
            };
          }

          const role: AdminRole =
            rawRole === 'super_admin'
              ? 'super_admin'
              : rawRole === 'sub_admin'
                ? 'sub_admin'
                : 'admin';

          return {
            isAdmin: true,
            role,
            permissions: normalizePermissions(rowAny.permissions, role),
            isActive: true,
            fullName: String(rowAny.full_name || displayName),
            roleSource: 'public.admin_users',
          };
        }
      }
    }
  } catch (err: unknown) {
    adminLookupError = err instanceof Error ? err.message : String(err);
  }

  if (adminLookupError) {
    return {
      isAdmin: false,
      role: 'admin',
      permissions: { ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false },
      isActive: false,
      fullName: displayName,
      deniedCode: 'network_or_config',
      deniedReason: `Unable to verify admin authorization in Supabase: ${adminLookupError}`,
    };
  }

  // If OpenAPI schema is active and does not even grant SELECT on admin_users to authenticated,
  // surface that permission issue instead of mislabeling the account as a regular user.
  if (exposedSchema && !exposedSchema.has('admin_users') && !adminTableReachable) {
    return {
      isAdmin: false,
      role: 'admin',
      permissions: { ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false },
      isActive: false,
      fullName: displayName,
      deniedCode: 'network_or_config',
      deniedReason:
        'Unable to read public.admin_users for this authenticated session. Verify GRANT SELECT and RLS SELECT policies on public.admin_users in Supabase.',
    };
  }

  return {
    isAdmin: false,
    role: 'admin',
    permissions: { ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false },
    isActive: false,
    fullName: displayName,
    deniedCode: 'not_authorized',
    deniedReason:
      'Access Denied: This account is not authorized for the FINVOYAGE Admin Panel. Regular FINVOYAGE user accounts cannot access Admin controls.',
  };
}

/**
 * Normalizes admin email input without injecting or assuming any hardcoded addresses.
 */
export function normalizeAdminIdentifier(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidAdminEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function persistAdminSession(ctx: AuthenticatedAdminContext): void {
  if (ctx.aal !== 'aal2') {
    clearLocalAdminSessionState();
    return;
  }
  inMemoryAdminContext = ctx;
  try {
    localStorage.setItem(
      ADMIN_SESSION_STORAGE_KEY,
      JSON.stringify({
        email: ctx.email,
        id: ctx.userId,
        timestamp: Date.now(),
        expiresAt: ctx.sessionExpiresAt,
        adminContext: ctx,
      })
    );
  } catch (e) {
    console.warn('Could not persist local admin session', e);
  }
}

async function fetchRecoveryCodesStatusSafe(): Promise<MfaRecoveryCodesStatus> {
  const supabase = getSupabase();
  if (!supabase) {
    return { supported: false, configured: false, total: 0, remaining: 0, disabledReason: 'Supabase unconfigured' };
  }
  try {
    const { data, error } = await supabase.auth.mfa.recoveryCodes.getStatus();
    if (error) {
      const code = (error as { code?: string }).code || '';
      const msg = error.message || '';
      if (
        code === 'mfa_recovery_codes_enroll_not_enabled' ||
        code === 'mfa_recovery_codes_verify_not_enabled' ||
        /not enabled|disabled|not found.*endpoint|404/i.test(msg)
      ) {
        return {
          supported: false,
          configured: false,
          total: 0,
          remaining: 0,
          disabledReason: 'Recovery codes are not enabled in Supabase Auth settings.',
        };
      }
      if (code === 'mfa_factor_not_found') {
        return { supported: true, configured: false, total: 0, remaining: 0 };
      }
      return {
        supported: true,
        configured: false,
        total: 0,
        remaining: 0,
        disabledReason: msg,
      };
    }
    return {
      supported: true,
      configured: Boolean(data && data.total > 0),
      total: data?.total ?? 0,
      remaining: data?.remaining ?? 0,
    };
  } catch (err: unknown) {
    return {
      supported: false,
      configured: false,
      total: 0,
      remaining: 0,
      disabledReason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Reads native Supabase Auth MFA Assurance Level (aal1/aal2), enrolled TOTP factors,
 * AMR timestamps, and recovery codes status.
 */
export async function getMfaAssuranceStatus(): Promise<MfaAssuranceStatus> {
  const supabase = getSupabase();
  if (!supabase) {
    return {
      currentLevel: null,
      nextLevel: null,
      verifiedTotpFactors: [],
      unverifiedTotpFactors: [],
      allFactors: [],
      recoveryCodes: { supported: false, configured: false, total: 0, remaining: 0 },
    };
  }

  const [{ data: aalData }, { data: factorsData }, recoveryCodes] = await Promise.all([
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    supabase.auth.mfa.listFactors(),
    fetchRecoveryCodesStatusSafe(),
  ]);

  const rawAll = Array.isArray(factorsData?.all) ? factorsData.all : [];
  const allFactors: MfaFactorSummary[] = rawAll.map(f => ({
    id: f.id,
    friendlyName: f.friendly_name || 'Authenticator App',
    factorType: f.factor_type,
    status: f.status === 'verified' ? 'verified' : 'unverified',
    createdAt: f.created_at,
    updatedAt: f.updated_at,
  }));

  const verifiedTotpFactors = allFactors.filter(
    f => f.factorType === 'totp' && f.status === 'verified'
  );
  const unverifiedTotpFactors = allFactors.filter(
    f => f.factorType === 'totp' && f.status === 'unverified'
  );

  let lastMfaVerifiedAt: number | null = null;
  let lastPasswordVerifiedAt: number | null = null;
  const amrList = aalData?.currentAuthenticationMethods || [];
  for (const entry of amrList) {
    if (typeof entry === 'object' && entry !== null && 'method' in entry) {
      const tsMs = typeof entry.timestamp === 'number' ? entry.timestamp * 1000 : 0;
      const method = String(entry.method || '').toLowerCase();
      if (method.includes('totp') || method.includes('mfa') || method.includes('recovery')) {
        if (!lastMfaVerifiedAt || tsMs > lastMfaVerifiedAt) lastMfaVerifiedAt = tsMs;
      }
      if (method === 'password') {
        if (!lastPasswordVerifiedAt || tsMs > lastPasswordVerifiedAt) lastPasswordVerifiedAt = tsMs;
      }
    }
  }

  return {
    currentLevel: (aalData?.currentLevel as AuthenticatorAssuranceLevel | null) ?? null,
    nextLevel: (aalData?.nextLevel as AuthenticatorAssuranceLevel | null) ?? null,
    verifiedTotpFactors,
    unverifiedTotpFactors,
    allFactors,
    recoveryCodes,
    lastMfaVerifiedAt,
    lastPasswordVerifiedAt,
  };
}

export function isRecentAuthenticationValid(mfaStatus?: MfaAssuranceStatus | null): boolean {
  const now = Date.now();
  if (lastInteractiveReauthAt && now - lastInteractiveReauthAt <= RECENT_AUTH_WINDOW_MS) {
    return true;
  }
  const mfaTs = mfaStatus?.lastMfaVerifiedAt || 0;
  if (mfaTs && now - mfaTs <= RECENT_AUTH_WINDOW_MS) {
    return true;
  }
  return false;
}

async function bestEffortTouchAdminLastLogin(email: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase || !email) return;
  try {
    const postAuthSchema = await getExposedSchemaForAuth();
    const adminCols = postAuthSchema?.get('admin_users') || [];
    if (postAuthSchema?.has('admin_users') && adminCols.includes('last_login_at')) {
      const matchCol = adminCols.includes('identifier') ? 'identifier' : 'email';
      await supabase
        .from('admin_users')
        .update({ last_login_at: new Date().toISOString() })
        .ilike(matchCol, email.toLowerCase());
    }
  } catch {
    // ignore if column/table isn't provisioned yet
  }
}

async function finalizeAal2AdminContext(
  user: User,
  roleInfo: Awaited<ReturnType<typeof verifyUserAdminRole>>,
  mfaStatus: MfaAssuranceStatus,
  existingExpiresAt?: number
): Promise<AuthenticatedAdminContext> {
  const ctx: AuthenticatedAdminContext = {
    email: user.email || '',
    userId: user.id,
    fullName: roleInfo.fullName,
    role: roleInfo.role,
    permissions: roleInfo.permissions,
    isActive: true,
    roleSource: roleInfo.roleSource || 'supabase_mfa_aal2',
    sessionExpiresAt: existingExpiresAt || Date.now() + SESSION_TTL_MS,
    aal: 'aal2',
    mfaVerifiedAt: mfaStatus.lastMfaVerifiedAt || Date.now(),
  };
  persistAdminSession(ctx);
  return ctx;
}

/**
 * Step 1 of Admin Sign-In: Authenticates email + password via Supabase Auth and verifies
 * active Admin/Super Admin role. Never grants Admin Panel access without verified AAL2 MFA.
 */
export async function signInAdmin(
  identifier: string,
  password: string
): Promise<AdminAuthResult> {
  const supabase = getSupabase();
  const cleanEmail = normalizeAdminIdentifier(identifier);

  if (!cleanEmail || !password || password.length === 0) {
    return {
      success: false,
      errorCode: 'invalid_input',
      error: 'Please enter both your authorized Admin email address and password.',
    };
  }

  if (!isValidAdminEmail(cleanEmail)) {
    return {
      success: false,
      errorCode: 'invalid_input',
      error: 'Please enter a valid Admin email address (for example, name@domain.com).',
    };
  }

  if (!isNetworkOnline()) {
    return {
      success: false,
      errorCode: 'network_or_config',
      error: 'No internet connection detected. Admin login requires an active online Supabase connection.',
    };
  }

  if (!supabase) {
    return {
      success: false,
      errorCode: 'network_or_config',
      error: 'Supabase URL or Public Anon Key is not configured. Configure Supabase connection settings first.',
    };
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password,
    });

    if (error) {
      const rawMsg = error.message || '';
      const msgLower = rawMsg.toLowerCase();
      const isNetworkErr =
        !isNetworkOnline() ||
        /failed to fetch|network|err_internet|err_name_not_resolved|load failed|fetcherror/i.test(rawMsg);

      if (isNetworkErr) {
        return {
          success: false,
          errorCode: 'network_or_config',
          error: 'Unable to reach Supabase Authentication server. Check your internet connection and Supabase configuration.',
        };
      }

      if (/email not confirmed|email_not_confirmed/i.test(msgLower)) {
        return {
          success: false,
          errorCode: 'invalid_credentials',
          error: 'Your email address is not confirmed in Supabase Authentication yet.',
        };
      }

      if (/too many requests|rate limit|429/i.test(msgLower)) {
        return {
          success: false,
          errorCode: 'invalid_credentials',
          error: 'Too many sign-in attempts. Please wait a moment and try again.',
        };
      }

      if (
        msgLower.includes('invalid login credentials') ||
        msgLower.includes('invalid grant') ||
        msgLower.includes('user not found')
      ) {
        return {
          success: false,
          errorCode: 'invalid_credentials',
          error: 'Invalid email or password. Verify your Supabase Auth admin credentials and try again.',
        };
      }

      return {
        success: false,
        errorCode: 'invalid_credentials',
        error: rawMsg || 'Authentication failed. Please check your credentials and try again.',
      };
    }

    if (!data.user) {
      return {
        success: false,
        errorCode: 'invalid_credentials',
        error: 'Authentication failed. No verified user session was returned.',
      };
    }

    const roleInfo = await verifyUserAdminRole(data.user);

    if (!roleInfo.isAdmin || !roleInfo.isActive) {
      await supabase.auth.signOut();
      clearLocalAdminSessionState();
      return {
        success: false,
        isAdmin: false,
        errorCode: roleInfo.deniedCode || 'not_authorized',
        error:
          roleInfo.deniedReason ||
          'Access Denied: This account is not authorized for the FINVOYAGE Admin Panel.',
      };
    }

    clearOtpFailures(data.user.id);
    const mfaStatus = await getMfaAssuranceStatus();

    // Enforce AAL2 strictly before issuing Admin context
    if (mfaStatus.currentLevel !== 'aal2') {
      clearLocalAdminSessionState();
      const mfaMode: 'challenge' | 'enroll' =
        mfaStatus.verifiedTotpFactors.length > 0 ? 'challenge' : 'enroll';

      return {
        success: false,
        user: data.user,
        isAdmin: true,
        errorCode: 'mfa_required',
        mfaRequired: true,
        mfaMode,
        mfaStatus,
      };
    }

    const ctx = await finalizeAal2AdminContext(data.user, roleInfo, mfaStatus);
    await bestEffortTouchAdminLastLogin(ctx.email);

    return {
      success: true,
      user: data.user,
      isAdmin: true,
      adminContext: ctx,
      mfaRequired: false,
      mfaStatus,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      errorCode: 'network_or_config',
      error: `Unable to complete Admin sign-in: ${msg}`,
    };
  }
}

/**
 * Initiates genuine Supabase Auth TOTP enrollment for an authenticated active Admin.
 * Cleans up stale unverified TOTP factors first so setup never conflicts.
 * Never persists TOTP secrets or QR URIs in localStorage.
 */
export async function startTotpMfaEnrollment(
  friendlyName?: string
): Promise<TotpEnrollmentStartResult> {
  if (!isNetworkOnline()) {
    return { success: false, error: 'Offline: active Supabase connection is required for MFA setup.' };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return { success: false, error: 'Supabase client is not configured.' };
  }

  try {
    const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
    if (sessionErr || !sessionData?.session?.user) {
      return { success: false, error: 'Please sign in with email and password before configuring Authenticator MFA.' };
    }
    const user = sessionData.session.user;
    const roleInfo = await verifyUserAdminRole(user);
    if (!roleInfo.isAdmin || !roleInfo.isActive) {
      await signOutAdmin();
      return {
        success: false,
        error: roleInfo.deniedReason || 'Access Denied: Active Admin authorization is required for MFA enrollment.',
      };
    }

    // Clean up any stale unverified TOTP factors from abandoned setups
    const { data: listed } = await supabase.auth.mfa.listFactors();
    const existingAll = Array.isArray(listed?.all) ? listed.all : [];
    for (const f of existingAll) {
      if (f.factor_type === 'totp' && f.status === 'unverified') {
        try {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        } catch {
          // ignore cleanup failure if server forbids; friendlyName suffix below prevents collision
        }
      }
    }

    const verifiedCount = existingAll.filter(
      f => f.factor_type === 'totp' && f.status === 'verified'
    ).length;
    const baseName = friendlyName?.trim() || 'FINVOYAGE Authenticator';
    const resolvedFriendlyName =
      verifiedCount > 0 ? `${baseName} (${new Date().toISOString().slice(11, 19)})` : baseName;

    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      issuer: 'FINVOYAGE Admin',
      friendlyName: resolvedFriendlyName,
    });

    if (error || !data?.totp) {
      return {
        success: false,
        error: error?.message || 'Failed to initiate TOTP enrollment with Supabase Auth.',
      };
    }

    return {
      success: true,
      factorId: data.id,
      qrCodeSvgDataUrl: data.totp.qr_code,
      secret: data.totp.secret,
      uri: data.totp.uri,
      friendlyName: data.friendly_name || resolvedFriendlyName,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Cancels an unverified TOTP enrollment cleanly without leaving dangling unverified factors.
 */
export async function cancelUnverifiedTotpEnrollment(factorId: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase || !factorId) return;
  try {
    await supabase.auth.mfa.unenroll({ factorId });
  } catch {
    // ignore cleanup errors
  }
}

function mapMfaErrorToFriendlyMessage(rawMsg: string, rateState: OtpRateLimitState): string {
  if (rateState.mustReauthenticate) {
    return 'অতিরিক্ত ভুল কোড দেওয়া হয়েছে। নিরাপত্তার জন্য অনুগ্রহ করে পুনরায় ইমেইল ও পাসওয়ার্ড দিয়ে লগইন করুন। (Too many failed attempts; please sign in again)';
  }
  if (rateState.isLocked && rateState.remainingSeconds > 0) {
    return `অতিরিক্ত ভুল OTP চেষ্টা। অনুগ্রহ করে ${rateState.remainingSeconds} সেকেন্ড অপেক্ষা করে আবার চেষ্টা করুন।`;
  }
  if (/invalid.*totp|invalid.*code|verification_failed|mfa_verification_failed/i.test(rawMsg)) {
    return 'ভুল 6-অঙ্কের Authenticator কোড। আপনার Google/Microsoft Authenticator অ্যাপের সর্বশেষ কোড লিখুন।';
  }
  if (/expired|challenge/i.test(rawMsg)) {
    return 'OTP চ্যালেঞ্জের সময় শেষ হয়েছে। অনুগ্রহ করে নতুন 6-অঙ্কের কোড দিয়ে পুনরায় চেষ্টা করুন।';
  }
  if (/rate limit|too many|429|locked/i.test(rawMsg)) {
    return 'সার্ভার থেকে সাময়িকভাবে অনেক বেশি চেষ্টা শনাক্ত হয়েছে। কিছুক্ষণ অপেক্ষা করে আবার চেষ্টা করুন।';
  }
  return rawMsg;
}

/**
 * Step 2 of Admin Sign-In & First-Time Enrollment Activation:
 * Verifies a 6-digit TOTP code via Supabase Auth MFA challenge + verify APIs,
 * confirms AAL2 promotion + active Admin role, and only then grants dashboard access.
 */
export async function verifyTotpAndCompleteAdminLogin(
  factorId: string,
  rawCode: string
): Promise<AdminAuthResult> {
  const code = rawCode.replace(/\s+/g, '').trim();
  if (!/^\d{6}$/.test(code)) {
    return {
      success: false,
      error: 'অনুগ্রহ করে Authenticator অ্যাপ থেকে সঠিক 6-অঙ্কের কোড লিখুন।',
    };
  }

  if (!isNetworkOnline()) {
    return {
      success: false,
      error: 'Offline: active Supabase connection is required to verify MFA.',
    };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return { success: false, error: 'Supabase client is not configured.' };
  }

  const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
  const sessionUser = sessionData?.session?.user;
  if (sessionErr || !sessionUser) {
    clearLocalAdminSessionState();
    return {
      success: false,
      mustReauthenticate: true,
      error: 'Session expired. Please sign in with your email and password again.',
    };
  }

  const lockState = getOtpRateLimitState(sessionUser.id);
  if (lockState.mustReauthenticate) {
    await signOutAdmin();
    return {
      success: false,
      mustReauthenticate: true,
      error: 'Too many invalid OTP attempts. For security, please re-authenticate with email and password.',
    };
  }
  if (lockState.isLocked) {
    return {
      success: false,
      remainingCooldownSec: lockState.remainingSeconds,
      error: `Too many invalid attempts. Please wait ${lockState.remainingSeconds} seconds before trying again.`,
    };
  }

  // Always re-verify active Admin role (never auto-creates admin records)
  const roleInfo = await verifyUserAdminRole(sessionUser);
  if (!roleInfo.isAdmin || !roleInfo.isActive) {
    await signOutAdmin();
    return {
      success: false,
      isAdmin: false,
      error: roleInfo.deniedReason || 'Access Denied: Admin privileges revoked or inactive.',
    };
  }

  try {
    const { data: challengeData, error: challengeErr } = await supabase.auth.mfa.challenge({
      factorId,
    });

    if (challengeErr || !challengeData?.id) {
      return {
        success: false,
        error: challengeErr?.message || 'Unable to create MFA challenge. Please try again.',
      };
    }

    const { data: verifyData, error: verifyErr } = await supabase.auth.mfa.verify({
      factorId,
      challengeId: challengeData.id,
      code,
    });

    if (verifyErr || !verifyData) {
      const nextRate = recordOtpFailure(sessionUser.id);
      if (nextRate.mustReauthenticate) {
        await signOutAdmin();
      }
      return {
        success: false,
        errorCode: 'mfa_failed',
        remainingCooldownSec: nextRate.remainingSeconds,
        mustReauthenticate: nextRate.mustReauthenticate,
        error: mapMfaErrorToFriendlyMessage(verifyErr?.message || 'Verification failed', nextRate),
      };
    }

    // Confirm server-promoted AAL2 assurance level
    const mfaStatus = await getMfaAssuranceStatus();
    if (mfaStatus.currentLevel !== 'aal2') {
      clearLocalAdminSessionState();
      return {
        success: false,
        errorCode: 'mfa_failed',
        error: 'Supabase session did not upgrade to AAL2 after OTP verification. Please retry.',
      };
    }

    clearOtpFailures(sessionUser.id);
    lastInteractiveReauthAt = Date.now();

    const verifiedUser = verifyData.user || sessionUser;
    const ctx = await finalizeAal2AdminContext(verifiedUser, roleInfo, mfaStatus);
    await bestEffortTouchAdminLastLogin(ctx.email);

    return {
      success: true,
      user: verifiedUser,
      isAdmin: true,
      adminContext: ctx,
      mfaRequired: false,
      mfaStatus,
    };
  } catch (err: unknown) {
    const nextRate = recordOtpFailure(sessionUser.id);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      errorCode: 'mfa_failed',
      remainingCooldownSec: nextRate.remainingSeconds,
      mustReauthenticate: nextRate.mustReauthenticate,
      error: mapMfaErrorToFriendlyMessage(msg, nextRate),
    };
  }
}

/**
 * Verifies a single-use Supabase Auth MFA Recovery Code and promotes session to AAL2.
 */
export async function verifyRecoveryCodeAndCompleteAdminLogin(
  rawCode: string
): Promise<AdminAuthResult> {
  const cleanCode = rawCode.trim();
  if (!cleanCode || cleanCode.length < 8) {
    return { success: false, error: 'Please enter a valid MFA recovery code.' };
  }

  if (!isNetworkOnline()) {
    return { success: false, error: 'Offline: active Supabase connection is required.' };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return { success: false, error: 'Supabase client is not configured.' };
  }

  const { data: sessionData } = await supabase.auth.getSession();
  const sessionUser = sessionData?.session?.user;
  if (!sessionUser) {
    clearLocalAdminSessionState();
    return {
      success: false,
      mustReauthenticate: true,
      error: 'Session expired. Please sign in with email and password again.',
    };
  }

  const lockState = getOtpRateLimitState(sessionUser.id);
  if (lockState.mustReauthenticate) {
    await signOutAdmin();
    return {
      success: false,
      mustReauthenticate: true,
      error: 'Too many failed verification attempts. Please sign in again.',
    };
  }
  if (lockState.isLocked) {
    return {
      success: false,
      remainingCooldownSec: lockState.remainingSeconds,
      error: `Please wait ${lockState.remainingSeconds} seconds before trying another code.`,
    };
  }

  const roleInfo = await verifyUserAdminRole(sessionUser);
  if (!roleInfo.isAdmin || !roleInfo.isActive) {
    await signOutAdmin();
    return {
      success: false,
      isAdmin: false,
      error: roleInfo.deniedReason || 'Access Denied: Admin privileges revoked or inactive.',
    };
  }

  try {
    const { data, error }: AuthMFAVerifyResponse = await supabase.auth.mfa.recoveryCodes.verify({
      code: cleanCode,
    });

    if (error || !data) {
      const errCode = (error as { code?: string } | null)?.code || '';
      if (errCode === 'mfa_recovery_codes_verify_not_enabled') {
        return {
          success: false,
          error:
            'Recovery codes are disabled on this Supabase Auth server. Contact a Super Admin to reset your MFA factor.',
        };
      }
      const nextRate = recordOtpFailure(sessionUser.id);
      if (nextRate.mustReauthenticate) {
        await signOutAdmin();
      }
      return {
        success: false,
        remainingCooldownSec: nextRate.remainingSeconds,
        mustReauthenticate: nextRate.mustReauthenticate,
        error:
          errCode === 'mfa_recovery_codes_locked'
            ? 'Recovery code verification is temporarily locked due to repeated invalid attempts.'
            : mapMfaErrorToFriendlyMessage(error?.message || 'Invalid or already used recovery code.', nextRate),
      };
    }

    const mfaStatus = await getMfaAssuranceStatus();
    if (mfaStatus.currentLevel !== 'aal2') {
      return {
        success: false,
        error: 'Session did not upgrade to AAL2 after recovery code verification.',
      };
    }

    clearOtpFailures(sessionUser.id);
    lastInteractiveReauthAt = Date.now();
    const verifiedUser = data.user || sessionUser;
    const ctx = await finalizeAal2AdminContext(verifiedUser, roleInfo, mfaStatus);
    await bestEffortTouchAdminLastLogin(ctx.email);

    return {
      success: true,
      user: verifiedUser,
      isAdmin: true,
      adminContext: ctx,
      mfaRequired: false,
      mfaStatus,
    };
  } catch (err: unknown) {
    const nextRate = recordOtpFailure(sessionUser.id);
    return {
      success: false,
      remainingCooldownSec: nextRate.remainingSeconds,
      mustReauthenticate: nextRate.mustReauthenticate,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Generates or regenerates native Supabase MFA Recovery Codes (requires AAL2).
 */
export async function generateAdminRecoveryCodes(regenerate = false): Promise<{
  success: boolean;
  codes?: string[];
  total?: number;
  error?: string;
}> {
  try {
    const { mfaStatus } = await requireAuthenticatedAdminAal2();
    const supabase = getSupabase()!;

    if (mfaStatus.verifiedTotpFactors.length === 0) {
      return {
        success: false,
        error: 'At least one verified Authenticator (TOTP) factor is required before generating recovery codes.',
      };
    }

    const runCall = async (useRegen: boolean) =>
      useRegen
        ? supabase.auth.mfa.recoveryCodes.regenerate()
        : supabase.auth.mfa.recoveryCodes.generate({ friendlyName: 'FINVOYAGE Admin Backup Codes' });

    let { data, error } = await runCall(regenerate);
    const errCode = (error as { code?: string } | null)?.code || '';

    if (!regenerate && errCode === 'mfa_verified_factor_exists') {
      const retry = await runCall(true);
      data = retry.data;
      error = retry.error;
    } else if (regenerate && errCode === 'mfa_factor_not_found') {
      const retry = await runCall(false);
      data = retry.data;
      error = retry.error;
    }

    if (error || !data?.codes) {
      const finalCode = (error as { code?: string } | null)?.code || '';
      if (finalCode === 'mfa_recovery_codes_enroll_not_enabled') {
        return {
          success: false,
          error:
            'Backup Recovery Codes are not enabled on your Supabase Auth project yet. Enable "MFA Recovery Codes" in Supabase Dashboard -> Authentication -> Multi-Factor Authentication.',
        };
      }
      return {
        success: false,
        error: error?.message || 'Unable to generate recovery codes.',
      };
    }

    const formatted = data.codes.map(c => (c.match(/.{1,4}/g) || [c]).join('-').toUpperCase());
    return {
      success: true,
      codes: formatted,
      total: data.total,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Step-up OTP verification for recent-authentication enforcement inside the dashboard
 * before sensitive MFA changes (factor replacement / recovery code regeneration).
 */
export async function stepUpVerifyCurrentTotp(
  factorId: string,
  rawCode: string
): Promise<{ success: boolean; error?: string }> {
  const code = rawCode.replace(/\s+/g, '').trim();
  if (!/^\d{6}$/.test(code)) {
    return { success: false, error: 'Enter a valid 6-digit code from your Authenticator app.' };
  }
  try {
    await requireAuthenticatedAdminAal2();
    const supabase = getSupabase()!;
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) {
      return { success: false, error: error.message };
    }
    lastInteractiveReauthAt = Date.now();
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Password re-verification for recent-authentication enforcement before sensitive security changes.
 */
export async function reVerifyAdminPassword(password: string): Promise<{
  success: boolean;
  error?: string;
}> {
  if (!password || password.length === 0) {
    return { success: false, error: 'Current password is required.' };
  }
  try {
    const { user } = await requireAuthenticatedAdminAal2();
    const supabase = getSupabase()!;
    const { error } = await supabase.auth.signInWithPassword({
      email: user.email || '',
      password,
    });
    if (error) {
      return { success: false, error: 'Incorrect password.' };
    }
    // Re-check AAL2; note signInWithPassword may return aal1 if session wasn't preserved,
    // so callers replacing a factor should prefer stepUpVerifyCurrentTotp when possible.
    lastInteractiveReauthAt = Date.now();
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Safely unenrolls an old verified TOTP factor ONLY when at AAL2, recently authenticated,
 * and at least one other verified TOTP factor remains active (preventing accidental lockout).
 */
export async function unenrollOldTotpFactor(factorId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const { mfaStatus } = await requireAuthenticatedAdminAal2();
    if (!isRecentAuthenticationValid(mfaStatus)) {
      return {
        success: false,
        error: 'Recent MFA verification required (last 10 minutes). Verify a 6-digit OTP first.',
      };
    }

    const remainingVerified = mfaStatus.verifiedTotpFactors.filter(f => f.id !== factorId);
    if (remainingVerified.length === 0) {
      return {
        success: false,
        error:
          'Security Rule: Enroll and verify your new Authenticator app first before removing your existing TOTP factor.',
      };
    }

    const supabase = getSupabase()!;
    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Checks current active Supabase JWT session, verifies online status + admin privileges + AAL2 MFA + expiry,
 * and refreshes live permissions from public.admin_users.
 * NEVER grants Admin Panel access for an `aal1` session.
 */
export async function validateCurrentAdminSession(): Promise<AdminAuthResult> {
  if (!isNetworkOnline()) {
    return {
      success: false,
      errorCode: 'network_or_config',
      error: 'Offline: active internet connection to Supabase is required.',
    };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return {
      success: false,
      errorCode: 'network_or_config',
      error: 'Supabase is not configured.',
    };
  }

  let storedExpiresAt = 0;
  try {
    const rawStored = localStorage.getItem(ADMIN_SESSION_STORAGE_KEY);
    if (rawStored) {
      const storedData = JSON.parse(rawStored);
      storedExpiresAt =
        storedData.expiresAt ||
        (storedData.timestamp ? storedData.timestamp + SESSION_TTL_MS : 0);
      if (storedExpiresAt && Date.now() >= storedExpiresAt) {
        await signOutAdmin();
        return {
          success: false,
          errorCode: 'session_expired',
          error: 'Admin session expired after 12 hours. Please sign in again.',
        };
      }
    }
  } catch {
    // ignore
  }

  try {
    const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
    if (!sessionErr && sessionData.session?.user && sessionData.session.access_token) {
      const user = sessionData.session.user;
      const roleInfo = await verifyUserAdminRole(user);

      if (!roleInfo.isAdmin || !roleInfo.isActive) {
        await signOutAdmin();
        return {
          success: false,
          errorCode: roleInfo.deniedCode || 'not_authorized',
          error: roleInfo.deniedReason || 'Admin access revoked or inactive.',
        };
      }

      const mfaStatus = await getMfaAssuranceStatus();

      // Strict AAL2 Gate: hold AAL1 admin sessions on the MFA Challenge / Enrollment step
      if (mfaStatus.currentLevel !== 'aal2') {
        clearLocalAdminSessionState();
        const mfaMode: 'challenge' | 'enroll' =
          mfaStatus.verifiedTotpFactors.length > 0 ? 'challenge' : 'enroll';
        return {
          success: false,
          user,
          isAdmin: true,
          errorCode: 'mfa_required',
          mfaRequired: true,
          mfaMode,
          mfaStatus,
        };
      }

      const ctx = await finalizeAal2AdminContext(user, roleInfo, mfaStatus, storedExpiresAt || undefined);
      return {
        success: true,
        user,
        isAdmin: true,
        adminContext: ctx,
        mfaRequired: false,
        mfaStatus,
      };
    }
  } catch (err) {
    console.warn('Supabase getSession check failed:', err);
  }

  clearLocalAdminSessionState();
  return { success: false };
}

/**
 * Securely signs out the admin and clears all MFA/admin state.
 */
export async function signOutAdmin(): Promise<void> {
  lastInteractiveReauthAt = 0;
  clearHandledRecoveryExchangeKeys();
  clearPasswordRecoveryObserved();
  clearLocalAdminSessionState();

  const supabase = getSupabase();
  if (supabase) {
    try {
      await supabase.auth.signOut();
    } catch (e) {
      console.warn('Supabase signout warning:', e);
    }
  }
}

/**
 * Allows the currently signed-in AAL2 Admin/Super Admin to update their own Supabase Auth password.
 */
export async function changeAdminPassword(newPassword: string): Promise<{
  success: boolean;
  error?: string;
}> {
  if (!isNetworkOnline()) {
    return { success: false, error: 'Offline: active Supabase connection is required.' };
  }
  if (!newPassword || newPassword.length < 8) {
    return { success: false, error: 'New password must be at least 8 characters long.' };
  }
  try {
    await requireAuthenticatedAdminAal2();
    const supabase = getSupabase()!;
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export const CANONICAL_ADMIN_RECOVERY_URL = 'https://finvoyage.xyz/?admin_recovery=1';

function isLocalDevelopmentOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

/**
 * Builds the password recovery redirectTo URL.
 * - Production builds & non-local origins always use https://finvoyage.xyz/?admin_recovery=1
 * - Localhost / 127.0.0.1 is supported strictly for local development mode.
 */
export function buildAdminRecoveryRedirectUrl(overrideOrigin?: string): string {
  const viteEnv =
    typeof import.meta !== 'undefined' &&
    (import.meta as { env?: Record<string, string | boolean | undefined> }).env
      ? (import.meta as { env: Record<string, string | boolean | undefined> }).env
      : {};
  const isProdBuild = viteEnv.PROD === true || viteEnv.PROD === 'true';

  const candidateOrigin =
    overrideOrigin ||
    (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '');

  if (!isProdBuild && candidateOrigin && isLocalDevelopmentOrigin(candidateOrigin)) {
    const normalizedLocal = candidateOrigin.replace(/\/+$/, '');
    return `${normalizedLocal}/?admin_recovery=1`;
  }

  return CANONICAL_ADMIN_RECOVERY_URL;
}

/**
 * Inspects URL query/hash parameters for Supabase Auth password recovery callbacks or errors.
 * Never logs or exposes token values.
 */
export function extractRecoveryCallbackState(
  search?: string,
  hash?: string
): {
  isRecoveryCallback: boolean;
  hasRecoveryError: boolean;
  errorMessage?: string;
} {
  const safeSearch =
    typeof search === 'string'
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';
  const safeHash =
    typeof hash === 'string'
      ? hash
      : typeof window !== 'undefined'
        ? window.location.hash
        : '';

  const searchParams = new URLSearchParams(safeSearch.startsWith('?') ? safeSearch.slice(1) : safeSearch);
  const rawHash = safeHash.startsWith('#') ? safeHash.slice(1) : safeHash;
  const hashParams = new URLSearchParams(rawHash.includes('=') ? rawHash : '');

  const isAdminRecoveryQuery = searchParams.get('admin_recovery') === '1';
  const typeParam = (hashParams.get('type') || searchParams.get('type') || '').toLowerCase();
  const hasCodeParam = Boolean(searchParams.get('code'));
  const hasTokenHash = Boolean(searchParams.get('token_hash'));
  const hasAccessTokenInHash = Boolean(hashParams.get('access_token'));

  const errorCode = (hashParams.get('error_code') || searchParams.get('error_code') || '').toLowerCase();
  const errorDesc = hashParams.get('error_description') || searchParams.get('error_description') || '';
  const errorType = hashParams.get('error') || searchParams.get('error') || '';

  const isRecoveryType = typeParam === 'recovery';
  const isRecoveryCallback =
    isRecoveryType ||
    (isAdminRecoveryQuery && (hasCodeParam || hasTokenHash || hasAccessTokenInHash || Boolean(errorType || errorCode)));

  if (errorType || errorCode || errorDesc) {
    if (isAdminRecoveryQuery || isRecoveryType || /otp_expired|access_denied/i.test(errorCode)) {
      const friendlyError =
        errorCode === 'otp_expired'
          ? 'This password recovery link has expired or has already been used. Please request a new recovery email.'
          : errorDesc
            ? `Password recovery link error: ${errorDesc.replace(/\+/g, ' ')}`
            : 'Invalid or expired password recovery link. Please request a new recovery email.';
      return {
        isRecoveryCallback: true,
        hasRecoveryError: true,
        errorMessage: friendlyError,
      };
    }
  }

  return {
    isRecoveryCallback,
    hasRecoveryError: false,
  };
}

export interface AdminAuthErrorDetails {
  message: string;
  status?: number;
  code?: string;
  name?: string;
  isServerSideSmtpOrAuthError: boolean;
}

export interface RecoveryRequestDiagnostics {
  redirectTo: string;
  supabaseHost: string;
  supabaseProjectRef: string;
  isCanonicalProject: boolean;
}

/**
 * Builds non-sensitive diagnostic metadata for recovery dispatch.
 * Strictly strips any tokens, codes, hashes, or user identifiers from the logged URL.
 */
export function getSafeRecoveryRequestDiagnostics(redirectTo: string): RecoveryRequestDiagnostics {
  const config = getSupabaseConfig();
  const normalizedUrl = normalizeSupabaseUrl(config.url || CANONICAL_SUPABASE_URL);
  let supabaseHost = '';
  try {
    supabaseHost = normalizedUrl ? new URL(normalizedUrl).hostname : '';
  } catch {
    supabaseHost = '';
  }
  const supabaseProjectRef = extractSupabaseProjectRef(normalizedUrl) || '';
  const isCanonicalProject =
    Boolean(normalizedUrl) && isCanonicalProductionUrl(normalizedUrl);

  let safeRedirectTo = CANONICAL_ADMIN_RECOVERY_URL;
  try {
    const parsed = new URL(redirectTo);
    const hasAdminRecovery = parsed.searchParams.get('admin_recovery') === '1';
    safeRedirectTo = `${parsed.origin}${parsed.pathname}${hasAdminRecovery ? '?admin_recovery=1' : ''}`;
  } catch {
    safeRedirectTo = CANONICAL_ADMIN_RECOVERY_URL;
  }

  return {
    redirectTo: safeRedirectTo,
    supabaseHost,
    supabaseProjectRef,
    isCanonicalProject,
  };
}

/**
 * Logs only non-sensitive destination metadata (redirectTo base URL and Supabase hostname).
 * NEVER logs emails, recovery tokens, codes, passwords, or API keys.
 */
export function logSafeRecoveryRequest(
  source: 'admin_forgot_password' | 'reset_subadmin_access',
  diagnostics: RecoveryRequestDiagnostics
): void {
  console.info('[FINVOYAGE Auth Recovery] Dispatching password recovery email', {
    source,
    redirectTo: diagnostics.redirectTo,
    supabaseHost: diagnostics.supabaseHost,
    supabaseProjectRef: diagnostics.supabaseProjectRef,
    isCanonicalProject: diagnostics.isCanonicalProject,
  });
}

/**
 * Safely extracts non-sensitive diagnostic fields from a Supabase Auth error object.
 * Never includes tokens, passwords, SMTP credentials, headers, or request payloads.
 */
export function extractSafeSupabaseAuthErrorDetails(err: unknown): AdminAuthErrorDetails {
  const errObj = (err && typeof err === 'object' ? err : {}) as {
    message?: unknown;
    msg?: unknown;
    error_description?: unknown;
    status?: unknown;
    code?: unknown;
    name?: unknown;
  };

  const rawMessage =
    typeof errObj.message === 'string' && errObj.message.trim()
      ? errObj.message.trim()
      : typeof errObj.msg === 'string' && errObj.msg.trim()
        ? errObj.msg.trim()
        : typeof errObj.error_description === 'string' && errObj.error_description.trim()
          ? errObj.error_description.trim()
          : err instanceof Error && err.message
            ? err.message
            : 'Unable to send password recovery email.';

  const status =
    typeof errObj.status === 'number' && Number.isFinite(errObj.status)
      ? errObj.status
      : undefined;
  const code =
    typeof errObj.code === 'string' && errObj.code.trim() ? errObj.code.trim() : undefined;
  const name =
    typeof errObj.name === 'string' && errObj.name.trim()
      ? errObj.name.trim()
      : err instanceof Error && err.name
        ? err.name
        : undefined;

  const codeLower = (code || '').toLowerCase();
  const isRateLimitError =
    status === 429 ||
    codeLower === 'over_email_send_rate_limit' ||
    /over_email_send_rate_limit|rate limit|too many/i.test(rawMessage);
  const isServerSideSmtpOrAuthError =
    !isRateLimitError &&
    ((typeof status === 'number' && status >= 500) ||
      /error sending recovery email|unexpected_failure|smtp|\bmail\b/i.test(rawMessage));

  return {
    message: rawMessage,
    status,
    code,
    name,
    isServerSideSmtpOrAuthError,
  };
}

export function parseRetryAfterSeconds(message?: string, fallbackSeconds: number = 60): number {
  const safeFallback = Number.isFinite(fallbackSeconds) && fallbackSeconds > 0 ? Math.ceil(fallbackSeconds) : 60;
  if (!message) return safeFallback;

  const minMatch = message.match(/(\d+)\s*(?:minute|minutes|min|mins|m)\b/i);
  if (minMatch) {
    const mins = Number(minMatch[1]);
    if (Number.isFinite(mins) && mins > 0) return mins * 60;
  }

  const secMatch = message.match(/(\d+)\s*(?:second|seconds|sec|secs|s)\b/i);
  if (secMatch) {
    const secs = Number(secMatch[1]);
    if (Number.isFinite(secs) && secs > 0) return secs;
  }

  return safeFallback;
}

const inFlightPasswordResets = new Map<
  string,
  Promise<{
    success: boolean;
    error?: string;
    isRateLimited?: boolean;
    retryAfterSeconds?: number;
    errorDetails?: AdminAuthErrorDetails;
    diagnostics?: RecoveryRequestDiagnostics;
  }>
>();

/**
 * Triggers an official Supabase Auth password reset email for an admin email address.
 * Never retries automatically, coalesces concurrent duplicate submissions, parses HTTP 429 retry intervals,
 * and exposes safe diagnostic metadata on error.
 */
export async function requestAdminPasswordReset(identifier: string): Promise<{
  success: boolean;
  error?: string;
  isRateLimited?: boolean;
  retryAfterSeconds?: number;
  errorDetails?: AdminAuthErrorDetails;
  diagnostics?: RecoveryRequestDiagnostics;
}> {
  if (!isNetworkOnline()) {
    return { success: false, error: 'Offline: active Supabase connection is required.' };
  }
  const cleanEmail = normalizeAdminIdentifier(identifier);
  if (!cleanEmail || !isValidAdminEmail(cleanEmail)) {
    return { success: false, error: 'Please provide a valid admin email address.' };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return { success: false, error: 'Supabase client is not configured.' };
  }

  const existingInFlight = inFlightPasswordResets.get(cleanEmail);
  if (existingInFlight) {
    return existingInFlight;
  }

  const promise = Promise.resolve().then(async () => {
    const redirectTo = buildAdminRecoveryRedirectUrl();
    const diagnostics = getSafeRecoveryRequestDiagnostics(redirectTo);
    try {
      if (!diagnostics.isCanonicalProject) {
        return {
          success: false,
          error: `Supabase project mismatch: configured host "${diagnostics.supabaseHost || 'unknown'}" does not match canonical production project "${CANONICAL_PROJECT_REF}".`,
          diagnostics,
        };
      }
      logSafeRecoveryRequest('admin_forgot_password', diagnostics);
      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo,
      });
      if (error) {
        const details = extractSafeSupabaseAuthErrorDetails(error);
        const msgLower = details.message.toLowerCase();
        const codeLower = (details.code || '').toLowerCase();
        if (
          details.status === 429 ||
          codeLower === 'over_email_send_rate_limit' ||
          /over_email_send_rate_limit|rate limit|too many|429|for security purposes/i.test(msgLower)
        ) {
          const retryAfterSeconds = parseRetryAfterSeconds(details.message, 60);
          return {
            success: false,
            isRateLimited: true,
            retryAfterSeconds,
            error: `Email rate limit reached (HTTP 429${details.code ? ` / ${details.code}` : ''}). Please wait ${retryAfterSeconds} seconds before requesting another reset email.`,
            errorDetails: details,
            diagnostics,
          };
        }
        if (details.isServerSideSmtpOrAuthError) {
          return {
            success: false,
            error: `Supabase Auth server error${details.status ? ` (HTTP ${details.status})` : ''}: ${details.message}`,
            errorDetails: details,
            diagnostics,
          };
        }
        return {
          success: false,
          error: details.message,
          errorDetails: details,
          diagnostics,
        };
      }
      return { success: true, diagnostics };
    } catch (err: unknown) {
      const details = extractSafeSupabaseAuthErrorDetails(err);
      return {
        success: false,
        error: details.message,
        errorDetails: details,
        diagnostics,
      };
    } finally {
      inFlightPasswordResets.delete(cleanEmail);
    }
  });

  inFlightPasswordResets.set(cleanEmail, promise);
  return promise;
}

const handledRecoveryExchangeKeys = new Set<string>();

function hasHandledRecoveryExchangeKey(key: string): boolean {
  if (handledRecoveryExchangeKeys.has(key)) return true;
  if (typeof sessionStorage !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(HANDLED_RECOVERY_KEYS_STORAGE_KEY);
      if (!raw) return false;
      const list = JSON.parse(raw);
      if (Array.isArray(list) && list.includes(key)) {
        handledRecoveryExchangeKeys.add(key);
        return true;
      }
    } catch {
      // ignore invalid sessionStorage state
    }
  }
  return false;
}

function markHandledRecoveryExchangeKey(key: string): void {
  handledRecoveryExchangeKeys.add(key);
  if (typeof sessionStorage !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(HANDLED_RECOVERY_KEYS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      const list: string[] = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
      if (!list.includes(key)) {
        list.push(key);
        if (list.length > 10) list.shift();
        sessionStorage.setItem(HANDLED_RECOVERY_KEYS_STORAGE_KEY, JSON.stringify(list));
      }
    } catch {
      // ignore sessionStorage restrictions
    }
  }
}

function clearHandledRecoveryExchangeKeys(): void {
  handledRecoveryExchangeKeys.clear();
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.removeItem(HANDLED_RECOVERY_KEYS_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

function stripSensitiveRecoveryParamsFromUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    if (!window.history || typeof window.history.replaceState !== 'function') return;
    const pathname = window.location?.pathname || '/';
    const sp = new URLSearchParams(window.location?.search || '');
    const hadAdminRecovery = sp.get('admin_recovery') === '1';

    const nextSearch = hadAdminRecovery ? '?admin_recovery=1' : '';
    const nextUrl = `${pathname}${nextSearch}#admin`;
    window.history.replaceState(null, '', nextUrl);
  } catch {
    // ignore history restrictions in non-browser/test environments
  }
}

function isNetworkFailureMessage(msg?: string): boolean {
  if (!isNetworkOnline()) return true;
  if (!msg) return false;
  return /failed to fetch|network|err_internet|err_name_not_resolved|load failed|fetcherror|timed out|timeout/i.test(
    msg
  );
}

function isSessionMissingMessage(msg?: string): boolean {
  if (!msg) return false;
  return /auth session missing|session_not_found|session missing|session from session_id claim|session.*does not exist/i.test(
    msg
  );
}

/**
 * Inspects a Supabase JWT access token for a native `recovery` AMR claim.
 * Used strictly as a UI routing hint (never grants admin authorization).
 */
export function isRecoveryJwtSession(accessToken?: string | null): boolean {
  if (!accessToken || typeof accessToken !== 'string') return false;
  try {
    const parts = accessToken.split('.');
    if (parts.length < 2) return false;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const decoded =
      typeof atob === 'function'
        ? atob(padded)
        : Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(decoded) as { amr?: Array<{ method?: string } | string> };
    if (!Array.isArray(payload.amr)) return false;
    return payload.amr.some(entry =>
      typeof entry === 'string'
        ? entry.toLowerCase() === 'recovery'
        : String(entry?.method || '').toLowerCase() === 'recovery'
    );
  } catch {
    return false;
  }
}

export interface RecoverySessionVerificationResult {
  valid: boolean;
  email?: string;
  userId?: string;
  deniedCode?: 'not_authorized' | 'inactive' | 'network_or_config';
  requiresMfaStepUp?: boolean;
  mfaStatus?: MfaAssuranceStatus;
  error?: string;
}

async function ensureRecoverySessionPersisted(
  supabase: NonNullable<ReturnType<typeof getSupabase>>,
  candidateSession: Session | null | undefined
): Promise<{ session: Session | null; error?: string }> {
  let resolved = candidateSession || null;
  if (!resolved?.access_token) {
    const { data: current } = await supabase.auth.getSession();
    resolved = current?.session || null;
  }
  if (!resolved?.access_token || !resolved?.user) {
    return {
      session: null,
      error:
        'Auth session missing! Password recovery session could not be established. Please request a new reset email and open the link in the same browser.',
    };
  }

  // Ensure Supabase storage actually holds this exact recovery session before calling getUser()/updateUser()
  const { data: storedData } = await supabase.auth.getSession();
  if (
    storedData?.session?.access_token !== resolved.access_token &&
    resolved.refresh_token
  ) {
    const { data: synced, error: syncErr } = await supabase.auth.setSession({
      access_token: resolved.access_token,
      refresh_token: resolved.refresh_token,
    });
    if (syncErr || !synced?.session?.access_token) {
      return {
        session: null,
        error:
          syncErr?.message ||
          'Auth session missing! Unable to persist recovery session. Please request a new recovery email.',
      };
    }
    resolved = synced.session;
  }

  return { session: resolved };
}

let inFlightRecoveryVerification: Promise<RecoverySessionVerificationResult> | null = null;

/**
 * Validates that an active Supabase recovery session belongs to an authorized active Admin/Super Admin
 * (never grants access to regular users or bypasses MFA).
 */
export async function verifyRecoverySessionAdminAccess(): Promise<RecoverySessionVerificationResult> {
  if (inFlightRecoveryVerification) {
    return inFlightRecoveryVerification;
  }
  const run = runVerifyRecoverySessionAdminAccess().finally(() => {
    inFlightRecoveryVerification = null;
  });
  inFlightRecoveryVerification = run;
  return run;
}

async function runVerifyRecoverySessionAdminAccess(): Promise<RecoverySessionVerificationResult> {
  if (!isNetworkOnline()) {
    return {
      valid: false,
      deniedCode: 'network_or_config',
      error: 'Offline: active Supabase connection is required for password recovery.',
    };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return {
      valid: false,
      deniedCode: 'network_or_config',
      error: 'Supabase client is not configured.',
    };
  }

  // Never let an expired 12h normal-login localStorage marker kill a new recovery session
  clearLocalAdminSessionState();

  try {
    // 1. Inspect fresh URL recovery callback parameters BEFORE trusting any pre-existing localStorage session
    let code: string | null = null;
    let tokenHash: string | null = null;
    let typeParam = '';
    let accessToken: string | null = null;
    let refreshToken: string | null = null;
    let isRecoveryHint = false;
    let urlCallbackState: ReturnType<typeof extractRecoveryCallbackState> = {
      isRecoveryCallback: false,
      hasRecoveryError: false,
    };

    if (
      typeof window !== 'undefined' &&
      (window.location?.search || window.location?.hash)
    ) {
      urlCallbackState = extractRecoveryCallbackState(window.location.search, window.location.hash);
      const sp = new URLSearchParams(window.location.search || '');
      const rawHash = (window.location.hash || '').replace(/^#/, '');
      const hp = new URLSearchParams(rawHash.includes('=') ? rawHash : '');

      code = sp.get('code');
      tokenHash = sp.get('token_hash');
      typeParam = (sp.get('type') || hp.get('type') || '').toLowerCase();
      accessToken = hp.get('access_token');
      refreshToken = hp.get('refresh_token');
      isRecoveryHint = sp.get('admin_recovery') === '1' || typeParam === 'recovery';

      if (urlCallbackState.hasRecoveryError) {
        stripSensitiveRecoveryParamsFromUrl();
        return {
          valid: false,
          error:
            urlCallbackState.errorMessage ||
            'Invalid or expired password recovery link. Please request a new recovery email.',
        };
      }
    }

    // 2. Allow Supabase GoTrue initialization (initializePromise) to settle before running verifyOtp/exchangeCode
    // so an older expired localStorage session refresh failure cannot race and wipe the new recovery session.
    const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
    let activeSession: Session | null = null;
    let callbackExchangeError: string | null = null;
    let callbackExchangeDeniedCode: 'network_or_config' | undefined;

    if (tokenHash && isRecoveryHint) {
      const otpKey = `otp:${tokenHash}`;
      if (hasHandledRecoveryExchangeKey(otpKey)) {
        if (sessionData?.session?.access_token && sessionData.session.user) {
          activeSession = sessionData.session;
          stripSensitiveRecoveryParamsFromUrl();
        } else {
          stripSensitiveRecoveryParamsFromUrl();
          return {
            valid: false,
            error:
              'This password recovery link has already been used and its session is no longer active. Please request a new recovery email.',
          };
        }
      } else {
        const { data: verified, error: verifyErr } = await supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: 'recovery',
        });
        if (verifyErr) {
          callbackExchangeError = verifyErr.message || 'Recovery token verification failed.';
          if (isNetworkFailureMessage(callbackExchangeError)) {
            callbackExchangeDeniedCode = 'network_or_config';
          }
          return {
            valid: false,
            deniedCode: callbackExchangeDeniedCode,
            error: callbackExchangeError,
          };
        }
        const persisted = await ensureRecoverySessionPersisted(supabase, verified?.session);
        if (!persisted.session) {
          return {
            valid: false,
            error: persisted.error,
          };
        }
        markHandledRecoveryExchangeKey(otpKey);
        markPasswordRecoveryObserved();
        activeSession = persisted.session;
        stripSensitiveRecoveryParamsFromUrl();
      }
    } else if (code && isRecoveryHint) {
      const pkceKey = `pkce:${code}`;
      if (hasHandledRecoveryExchangeKey(pkceKey)) {
        if (sessionData?.session?.access_token && sessionData.session.user) {
          activeSession = sessionData.session;
          stripSensitiveRecoveryParamsFromUrl();
        } else {
          stripSensitiveRecoveryParamsFromUrl();
          return {
            valid: false,
            error:
              'This password recovery link has already been used and its session is no longer active. Please request a new recovery email.',
          };
        }
      } else {
        const { data: exchanged, error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
        if (exchangeErr) {
          const msg = exchangeErr.message || 'Recovery code verification failed.';
          callbackExchangeError = /code verifier|both auth code and code verifier/i.test(msg)
            ? 'This recovery link must be opened in the same browser where you requested it (PKCE verification failed). Please request a new reset email here.'
            : msg;
          if (isNetworkFailureMessage(msg)) {
            callbackExchangeDeniedCode = 'network_or_config';
          }
          return {
            valid: false,
            deniedCode: callbackExchangeDeniedCode,
            error: callbackExchangeError,
          };
        }
        const persisted = await ensureRecoverySessionPersisted(supabase, exchanged?.session);
        if (!persisted.session) {
          return {
            valid: false,
            error: persisted.error,
          };
        }
        markHandledRecoveryExchangeKey(pkceKey);
        markPasswordRecoveryObserved();
        activeSession = persisted.session;
        stripSensitiveRecoveryParamsFromUrl();
      }
    } else if (accessToken && refreshToken && isRecoveryHint) {
      if (sessionData?.session?.access_token === accessToken && sessionData.session.user) {
        activeSession = sessionData.session;
      } else {
        const { data: hydrated, error: hydrateErr } = await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken,
        });
        if (hydrateErr) {
          callbackExchangeError = hydrateErr.message || 'Recovery session hydration failed.';
          if (isNetworkFailureMessage(callbackExchangeError)) {
            callbackExchangeDeniedCode = 'network_or_config';
          }
          return {
            valid: false,
            deniedCode: callbackExchangeDeniedCode,
            error: callbackExchangeError,
          };
        }
        const persisted = await ensureRecoverySessionPersisted(supabase, hydrated?.session);
        if (!persisted.session) {
          return {
            valid: false,
            error: persisted.error,
          };
        }
        activeSession = persisted.session;
      }
      markPasswordRecoveryObserved();
      stripSensitiveRecoveryParamsFromUrl();
    } else if (accessToken && !refreshToken && isRecoveryHint) {
      return {
        valid: false,
        error: 'Incomplete password recovery token in URL. Please request a new recovery email.',
      };
    } else {
      // No fresh URL credentials: reuse an already-established recovery session (e.g., after GoTrue _initialize,
      // on browser refresh mid-recovery, or when submitting the new password form).
      activeSession = sessionData?.session || null;
      if (
        activeSession?.access_token &&
        activeSession.refresh_token &&
        activeSession.expires_at &&
        activeSession.expires_at * 1000 <= Date.now() + 30_000
      ) {
        const { data: refreshedData, error: refreshErr } = await supabase.auth.refreshSession({
          refresh_token: activeSession.refresh_token,
        });
        if (!refreshErr && refreshedData?.session?.access_token) {
          activeSession = refreshedData.session;
        }
      }
    }

    if ((sessionErr && !activeSession?.access_token) || !activeSession?.access_token || !activeSession?.user) {
      return {
        valid: false,
        deniedCode: callbackExchangeDeniedCode,
        error:
          callbackExchangeError ||
          'Auth session missing! No active password recovery session found. Please open the link from your email or request a new reset email.',
      };
    }

    markPasswordRecoveryObserved();

    // Confirm authoritative user identity & email_confirmed_at with Supabase Auth server
    let verifiedUser = activeSession.user;
    try {
      const { data: userRes, error: userErr } = await supabase.auth.getUser();
      if (userErr) {
        const errMsg = userErr.message || 'Recovery session is invalid or expired. Please request a new reset email.';
        if (isSessionMissingMessage(errMsg)) {
          return {
            valid: false,
            error:
              'Auth session missing! Your Supabase recovery session has expired or is no longer active. Please request a new recovery email.',
          };
        }
        return {
          valid: false,
          deniedCode: isNetworkFailureMessage(errMsg) ? 'network_or_config' : undefined,
          error: errMsg,
        };
      }
      if (!userRes?.user) {
        return {
          valid: false,
          error: 'Recovery session is invalid or expired. Please request a new reset email.',
        };
      }
      verifiedUser = userRes.user;
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Unable to verify recovery session with Supabase Auth.';
      return {
        valid: false,
        deniedCode: 'network_or_config',
        error: `Unable to verify recovery session with Supabase Auth: ${errMsg}`,
      };
    }

    const roleInfo = await verifyUserAdminRole(verifiedUser);
    if (!roleInfo.isAdmin || !roleInfo.isActive) {
      if (roleInfo.deniedCode !== 'network_or_config') {
        await signOutAdmin();
      } else {
        clearLocalAdminSessionState();
      }
      return {
        valid: false,
        deniedCode: roleInfo.deniedCode || 'not_authorized',
        error:
          roleInfo.deniedReason ||
          'Access Denied: Only active authorized Admin accounts may use Admin password recovery.',
      };
    }

    const mfaStatus = await getMfaAssuranceStatus();
    const requiresMfaStepUp =
      mfaStatus.verifiedTotpFactors.length > 0 && mfaStatus.currentLevel !== 'aal2';

    return {
      valid: true,
      email: verifiedUser.email || '',
      userId: verifiedUser.id,
      requiresMfaStepUp,
      mfaStatus,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to validate password recovery session.';
    return {
      valid: false,
      deniedCode: isNetworkFailureMessage(msg) ? 'network_or_config' : undefined,
      error: msg,
    };
  }
}

/**
 * Verifies an existing enrolled TOTP code during PASSWORD_RECOVERY if Supabase Auth
 * requires AAL2 before updating the password.
 */
export async function stepUpRecoveryTotp(
  factorId: string,
  rawCode: string
): Promise<{ success: boolean; error?: string }> {
  const code = rawCode.replace(/\s+/g, '').trim();
  if (!/^\d{6}$/.test(code)) {
    return { success: false, error: 'Please enter a valid 6-digit code from your Authenticator app.' };
  }
  if (!isNetworkOnline()) {
    return { success: false, error: 'Offline: active Supabase connection is required.' };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return { success: false, error: 'Supabase client is not configured.' };
  }

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const sessionUser = sessionData?.session?.user;
    if (!sessionUser || !sessionData?.session?.access_token) {
      return { success: false, error: 'Auth session missing! Recovery session expired. Please request a new reset link.' };
    }
    const roleInfo = await verifyUserAdminRole(sessionUser);
    if (!roleInfo.isAdmin || !roleInfo.isActive) {
      if (roleInfo.deniedCode !== 'network_or_config') {
        await signOutAdmin();
      }
      return { success: false, error: roleInfo.deniedReason || 'Admin access revoked or inactive.' };
    }

    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Completes the official Supabase Auth password recovery flow by updating the authenticated
 * Admin's password via `supabase.auth.updateUser({ password })`, preserves the verified recovery
 * session, re-validates admin identity + AAL2 MFA assurance, and transitions either directly to
 * the Admin Dashboard (when AAL2 is already verified) or to the required MFA step-up/enrollment screen.
 */
export async function completeAdminPasswordRecovery(newPassword: string): Promise<{
  success: boolean;
  authenticated?: boolean;
  email?: string;
  userId?: string;
  adminContext?: AuthenticatedAdminContext;
  requiresMfaStepUp?: boolean;
  mfaMode?: 'challenge' | 'enroll';
  mfaStatus?: MfaAssuranceStatus;
  deniedCode?: AdminAuthErrorCode;
  error?: string;
}> {
  if (!isNetworkOnline()) {
    return {
      success: false,
      deniedCode: 'network_or_config',
      error: 'Offline: active Supabase connection is required.',
    };
  }
  if (!newPassword || newPassword.length < 8) {
    return {
      success: false,
      deniedCode: 'invalid_input',
      error: 'New password must be at least 8 characters long.',
    };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return {
      success: false,
      deniedCode: 'network_or_config',
      error: 'Supabase client is not configured.',
    };
  }

  try {
    const check = await verifyRecoverySessionAdminAccess();
    if (!check.valid) {
      return {
        success: false,
        deniedCode: check.deniedCode,
        error: check.error,
      };
    }

    // Confirm the recovery session token is still present in Supabase Auth storage right before updateUser()
    const { data: preUpdateSession, error: preUpdateErr } = await supabase.auth.getSession();
    if (preUpdateErr || !preUpdateSession?.session?.access_token) {
      return {
        success: false,
        error:
          'Auth session missing! Your Supabase recovery session expired before updating your password. Please request a new reset email.',
      };
    }

    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      const msg = error.message || 'Unable to update password.';
      const msgLower = msg.toLowerCase();
      if (isSessionMissingMessage(msg)) {
        return {
          success: false,
          error:
            'Auth session missing! Your Supabase recovery session is missing or expired. Please request a new recovery email.',
        };
      }
      if (/aal2|insufficient_aal|mfa/i.test(msgLower) && check.mfaStatus?.verifiedTotpFactors.length) {
        return {
          success: false,
          requiresMfaStepUp: true,
          mfaMode: 'challenge',
          mfaStatus: check.mfaStatus,
          error: 'Please enter your 6-digit Authenticator code to authorize changing your password.',
        };
      }
      if (/same password|different from the old/i.test(msgLower)) {
        return {
          success: false,
          error: 'New password must be different from your previous password.',
        };
      }
      return { success: false, error: msg };
    }

    clearHandledRecoveryExchangeKeys();
    clearPasswordRecoveryObserved();
    clearLocalAdminSessionState();

    // Preserve authenticated session and enforce strict Admin RBAC + AAL2 MFA check
    const postUpdateSession = await validateCurrentAdminSession();
    if (postUpdateSession.success && postUpdateSession.adminContext?.aal === 'aal2') {
      return {
        success: true,
        authenticated: true,
        email: postUpdateSession.user?.email || check.email || '',
        userId: postUpdateSession.user?.id || check.userId,
        adminContext: postUpdateSession.adminContext,
        mfaStatus: postUpdateSession.mfaStatus,
      };
    }

    if (postUpdateSession.mfaRequired && postUpdateSession.mfaStatus) {
      return {
        success: true,
        authenticated: false,
        requiresMfaStepUp: true,
        mfaMode: postUpdateSession.mfaMode || 'challenge',
        email: postUpdateSession.user?.email || check.email || '',
        userId: postUpdateSession.user?.id || check.userId,
        mfaStatus: postUpdateSession.mfaStatus,
      };
    }

    if (postUpdateSession.errorCode !== 'network_or_config') {
      await signOutAdmin();
    }
    return {
      success: false,
      deniedCode: postUpdateSession.errorCode,
      error:
        postUpdateSession.error ||
        'Access Denied: Admin authorization or session could not be verified after password update.',
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Unable to complete password recovery.',
    };
  }
}
