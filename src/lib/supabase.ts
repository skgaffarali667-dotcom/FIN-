import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { SupabaseConfig } from '../types/release';

const STORAGE_KEY = 'finvoyage_supabase_config';
export const APK_BUCKET_NAME = 'finvoyage-apk-releases';
export const CANONICAL_SUPABASE_URL = 'https://qpotumngfypjpaazbdgz.supabase.co';
export const CANONICAL_PROJECT_REF = 'qpotumngfypjpaazbdgz';

/**
 * Extracts the Supabase project reference subdomain from a project URL.
 */
export function extractSupabaseProjectRef(rawUrl: string): string {
  const normalized = normalizeSupabaseUrl(rawUrl);
  if (!normalized) return '';
  try {
    const parsed = new URL(normalized);
    return parsed.hostname.split('.')[0] || '';
  } catch {
    return '';
  }
}

/**
 * Returns true if the URL targets the single shared FINVOYAGE production Supabase project.
 */
export function isCanonicalProductionUrl(rawUrl: string): boolean {
  return extractSupabaseProjectRef(rawUrl).toLowerCase() === CANONICAL_PROJECT_REF;
}

/**
 * Returns a warning string if the configured Supabase URL points to a different project ref.
 */
export function getProjectMismatchWarning(rawUrl: string): string | null {
  const normalized = normalizeSupabaseUrl(rawUrl);
  if (!normalized) return null;
  const ref = extractSupabaseProjectRef(normalized);
  if (!ref) return `Invalid Supabase URL "${rawUrl}". Expected ${CANONICAL_SUPABASE_URL}.`;
  if (ref.toLowerCase() !== CANONICAL_PROJECT_REF) {
    return `Project Mismatch: Currently pointing to "${ref}" instead of shared production project "${CANONICAL_PROJECT_REF}" (${CANONICAL_SUPABASE_URL}).`;
  }
  return null;
}

/**
 * Returns true if the browser reports active network connectivity.
 * Critical FINVOYAGE operations must fail explicitly when offline.
 */
export function isNetworkOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

/**
 * Throws a clear error if the device is currently offline.
 */
export function assertOnline(actionLabel: string = 'This operation'): void {
  if (!isNetworkOnline()) {
    throw new Error(
      `Offline: ${actionLabel} requires a live online connection to Supabase. Please reconnect and try again.`
    );
  }
}

/**
 * Normalizes and sanitizes any Supabase URL.
 * 
 * CRITICAL FIX FOR 404 / "Invalid path specified in request URL":
 * 1. Supabase JS createClient expects strictly the base project URL (e.g. "https://xxxx.supabase.co").
 * 2. If a user pastes the REST endpoint "https://xxxx.supabase.co/rest/v1" or has a trailing slash,
 *    @supabase/supabase-js internally appends "/rest/v1", causing queries to hit
 *    "/rest/v1/rest/v1/users", which fails with HTTP 404: "Invalid path specified in request URL".
 * 3. This function strips "/rest/v1", "/rest", "/auth/v1", trailing slashes, and paths, keeping strictly
 *    the base protocol + hostname.
 */
export function normalizeSupabaseUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  let cleaned = rawUrl.trim();

  // Strip enclosing single or double quotes
  cleaned = cleaned.replace(/^["']|["']$/g, '').trim();

  if (!cleaned) return '';

  // Ensure protocol
  if (!cleaned.startsWith('http://') && !cleaned.startsWith('https://')) {
    cleaned = 'https://' + cleaned;
  }

  try {
    const parsed = new URL(cleaned);
    // Keep strictly protocol + host (e.g. "https://qpotumngfypjpaazbdgz.supabase.co")
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    // Fallback regex cleaning if URL parsing fails
    return cleaned
      .replace(/\/rest\/v1\/?$/i, '')
      .replace(/\/rest\/?$/i, '')
      .replace(/\/auth\/v1\/?$/i, '')
      .replace(/\/v1\/?$/i, '')
      .replace(/\/+$/, '');
  }
}

/**
 * Retrieves the current Supabase configuration from environment variables
 * or local storage overrides, guaranteeing a sanitized base URL and defaulting
 * to the canonical shared FINVOYAGE backend when VITE_SUPABASE_URL is unset.
 */
export function getSupabaseConfig(): SupabaseConfig {
  const viteEnv =
    typeof import.meta !== 'undefined' &&
    (import.meta as { env?: Record<string, string | undefined> }).env
      ? (import.meta as { env: Record<string, string | undefined> }).env
      : {};
  const envUrl = viteEnv.VITE_SUPABASE_URL || '';
  const envKey = viteEnv.VITE_SUPABASE_ANON_KEY || '';

  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed.url && parsed.anonKey) {
        const normalized = normalizeSupabaseUrl(parsed.url);
        const trimmedKey = String(parsed.anonKey).trim();
        // If stored URL had unwanted paths, self-heal localStorage
        if (normalized !== parsed.url || trimmedKey !== parsed.anonKey) {
          localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({ url: normalized, anonKey: trimmedKey })
          );
        }
        return {
          url: normalized,
          anonKey: trimmedKey,
          isConfigured: Boolean(normalized && trimmedKey && !normalized.includes('your-project')),
        };
      }
    }
  } catch (e) {
    console.warn('Could not read stored Supabase configuration', e);
  }

  const rawNormalizedEnvUrl = normalizeSupabaseUrl(envUrl);
  const resolvedUrl =
    !rawNormalizedEnvUrl || rawNormalizedEnvUrl.includes('your-project')
      ? CANONICAL_SUPABASE_URL
      : rawNormalizedEnvUrl;
  const cleanedEnvKey = envKey.trim();
  const resolvedKey = cleanedEnvKey === 'your-anon-key' ? '' : cleanedEnvKey;
  const isConfigured = Boolean(resolvedUrl && resolvedKey);

  return {
    url: resolvedUrl,
    anonKey: resolvedKey,
    isConfigured,
  };
}

export function saveSupabaseConfig(url: string, anonKey: string): void {
  const normalizedUrl = normalizeSupabaseUrl(url) || CANONICAL_SUPABASE_URL;
  const cleanedKey = anonKey.trim();

  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        url: normalizedUrl,
        anonKey: cleanedKey,
      })
    );
  }

  // Reinitialize client
  initSupabaseClient();
}

export function clearSupabaseConfig(): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(STORAGE_KEY);
  }
  initSupabaseClient();
}

let activeClient: SupabaseClient | null = null;
let passwordRecoveryEventObserved = false;
let clientAuthSubscription: { unsubscribe: () => void } | null = null;
const RECOVERY_FLOW_STORAGE_KEY = 'finvoyage_admin_recovery_flow';
export const HANDLED_RECOVERY_KEYS_STORAGE_KEY = 'finvoyage_handled_recovery_keys';
const RECOVERY_FLOW_TTL_MS = 30 * 60 * 1000;

function hasActiveRecoveryUrlHint(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const sp = new URLSearchParams(window.location?.search || '');
    const rawHash = (window.location?.hash || '').replace(/^#/, '');
    const hp = new URLSearchParams(rawHash.includes('=') ? rawHash : '');
    const typeParam = (sp.get('type') || hp.get('type') || '').toLowerCase();
    return (
      sp.get('admin_recovery') === '1' ||
      typeParam === 'recovery' ||
      Boolean(sp.get('token_hash') && (sp.get('admin_recovery') === '1' || typeParam === 'recovery')) ||
      Boolean(sp.get('code') && sp.get('admin_recovery') === '1') ||
      Boolean(hp.get('access_token') && typeParam === 'recovery')
    );
  } catch {
    return false;
  }
}

export function markPasswordRecoveryObserved(): void {
  passwordRecoveryEventObserved = true;
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.setItem(
        RECOVERY_FLOW_STORAGE_KEY,
        JSON.stringify({ active: true, observedAt: Date.now() })
      );
    } catch {
      // ignore storage restrictions
    }
  }
}

export function wasPasswordRecoveryEventObserved(): boolean {
  if (passwordRecoveryEventObserved) return true;
  if (typeof sessionStorage !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(RECOVERY_FLOW_STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as { active?: boolean; observedAt?: number };
      if (
        parsed?.active === true &&
        typeof parsed.observedAt === 'number' &&
        Date.now() - parsed.observedAt < RECOVERY_FLOW_TTL_MS
      ) {
        passwordRecoveryEventObserved = true;
        return true;
      }
      sessionStorage.removeItem(RECOVERY_FLOW_STORAGE_KEY);
    } catch {
      // ignore invalid JSON
    }
  }
  return false;
}

export function clearPasswordRecoveryObserved(): void {
  passwordRecoveryEventObserved = false;
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.removeItem(RECOVERY_FLOW_STORAGE_KEY);
      sessionStorage.removeItem(HANDLED_RECOVERY_KEYS_STORAGE_KEY);
    } catch {
      // ignore storage restrictions
    }
  }
}

export function initSupabaseClient(): SupabaseClient | null {
  const config = getSupabaseConfig();

  if (clientAuthSubscription) {
    try {
      clientAuthSubscription.unsubscribe();
    } catch {
      // ignore unsubscribe errors on re-init
    }
    clientAuthSubscription = null;
  }

  if (!config.url || !config.anonKey) {
    activeClient = null;
    return null;
  }

  try {
    const normalizedUrl = normalizeSupabaseUrl(config.url);
    activeClient = createClient(normalizedUrl, config.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        experimental: {
          recoveryCodes: true,
        },
      },
    });
    const { data: listener } = activeClient.auth.onAuthStateChange(event => {
      if (event === 'PASSWORD_RECOVERY') {
        markPasswordRecoveryObserved();
      } else if (event === 'SIGNED_OUT' && !hasActiveRecoveryUrlHint()) {
        clearPasswordRecoveryObserved();
      }
    });
    clientAuthSubscription = listener?.subscription || null;
    return activeClient;
  } catch (err) {
    console.error('Failed to initialize Supabase client:', err);
    activeClient = null;
    return null;
  }
}

// Initial client
activeClient = initSupabaseClient();

export function getSupabase(): SupabaseClient | null {
  if (!activeClient) {
    activeClient = initSupabaseClient();
  }
  return activeClient;
}

/**
 * Tests connection to the Supabase instance, verifies table and bucket existence.
 */
export async function testSupabaseConnection(): Promise<{
  connected: boolean;
  tableExists: boolean;
  bucketExists: boolean;
  message: string;
}> {
  const client = getSupabase();
  const config = getSupabaseConfig();
  if (!client || !config.isConfigured) {
    return {
      connected: false,
      tableExists: false,
      bucketExists: false,
      message: 'Supabase URL or Anon Key is missing. Please configure credentials in the Supabase Setup tab.',
    };
  }

  try {
    // 1. Test Auth service connectivity & get active session token if signed in
    let bearer = config.anonKey;
    const { data: sessionData, error: authError } = await client.auth.getSession();
    if (authError) {
      console.warn('Supabase Auth warning:', authError);
    } else if (sessionData?.session?.access_token) {
      bearer = sessionData.session.access_token;
    }

    // 2. Inspect OpenAPI schema first (single GET /rest/v1/, avoids PGRST205 404 table probe errors)
    let tableExists = false;
    let openApiChecked = false;
    try {
      const baseUrl = normalizeSupabaseUrl(config.url);
      const specRes = await fetch(`${baseUrl}/rest/v1/`, {
        method: 'GET',
        headers: {
          apikey: config.anonKey,
          Authorization: `Bearer ${bearer}`,
          Accept: 'application/openapi+json, application/json',
        },
      });
      if (specRes.ok) {
        const spec = await specRes.json();
        const defs = spec?.definitions || spec?.components?.schemas || {};
        tableExists = Boolean(defs && Object.prototype.hasOwnProperty.call(defs, 'app_releases'));
        openApiChecked = true;
      }
    } catch {
      // Fallback below if OpenAPI endpoint unavailable
    }

    if (!openApiChecked) {
      const { error: tableError } = await client
        .from('app_releases')
        .select('id')
        .limit(1);

      const isMissing =
        Boolean(tableError) &&
        (tableError!.code === '42P01' ||
          tableError!.code === 'PGRST205' ||
          tableError!.message.includes('does not exist') ||
          tableError!.message.includes('schema cache'));
      tableExists = !isMissing;
    }

    // 3. Test storage bucket existence without trusting storage.from(bucket).list() which returns 200 [] on missing buckets
    const bucketProbe = await checkStorageBucketExists(APK_BUCKET_NAME);
    const bucketExists = bucketProbe.exists;

    if (!tableExists) {
      return {
        connected: true,
        tableExists: false,
        bucketExists,
        message: 'Connected to Supabase Auth & Database, but `app_releases` table has not been created yet. Run the SQL setup script.',
      };
    }

    return {
      connected: true,
      tableExists,
      bucketExists,
      message: bucketExists
        ? 'Supabase Authentication, Database, and Storage are fully operational!'
        : `Connected to Supabase Database, but Storage bucket "${APK_BUCKET_NAME}" was not found. Create it before uploading APKs.`,
    };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return {
      connected: false,
      tableExists: false,
      bucketExists: false,
      message: `Connection failed: ${errorMsg}`,
    };
  }
}

/**
 * Checks whether a specific Supabase Storage bucket exists.
 * Note: Supabase Storage object .list() can return HTTP 200 [] even for a non-existent
 * bucket under anon/authenticated sessions, so we probe the public object endpoint and
 * explicitly detect NoSuchBucket / "Bucket not found".
 */
export async function checkStorageBucketExists(bucketName: string = APK_BUCKET_NAME): Promise<{
  exists: boolean;
  bucketsFound: string[];
  error?: string;
}> {
  const client = getSupabase();
  const config = getSupabaseConfig();
  if (!client || !config.isConfigured) {
    return { exists: false, bucketsFound: [], error: 'Supabase client not connected' };
  }
  try {
    const { data, error } = await client.storage.listBuckets();
    const found = !error && Array.isArray(data) ? data.map(b => b.name) : [];
    if (found.includes(bucketName)) {
      return {
        exists: true,
        bucketsFound: found,
      };
    }

    const baseUrl = normalizeSupabaseUrl(config.url);
    const probeUrl = `${baseUrl}/storage/v1/object/public/${encodeURIComponent(bucketName)}/__finvoyage_bucket_probe__.apk`;
    const probeRes = await fetch(probeUrl, { method: 'GET' });
    const probeText = await probeRes.text().catch(() => '');
    const lowerText = probeText.toLowerCase();

    if (
      lowerText.includes('nosuchbucket') ||
      lowerText.includes('bucket not found')
    ) {
      return {
        exists: false,
        bucketsFound: found,
        error: `Bucket "${bucketName}" does not exist (NoSuchBucket).`,
      };
    }

    // Also try authenticated bucket metadata GET if a session exists
    const { data: sessionData } = await client.auth.getSession();
    const bearer = sessionData.session?.access_token || config.anonKey;
    const metaRes = await fetch(`${baseUrl}/storage/v1/bucket/${encodeURIComponent(bucketName)}`, {
      method: 'GET',
      headers: {
        apikey: config.anonKey,
        Authorization: `Bearer ${bearer}`,
      },
    });
    const metaText = await metaRes.text().catch(() => '');
    const lowerMeta = metaText.toLowerCase();

    if (
      lowerMeta.includes('nosuchbucket') ||
      lowerMeta.includes('bucket not found')
    ) {
      return {
        exists: false,
        bucketsFound: found,
        error: `Bucket "${bucketName}" does not exist (NoSuchBucket).`,
      };
    }

    if (metaRes.ok || probeRes.ok || lowerText.includes('object not found')) {
      return {
        exists: true,
        bucketsFound: Array.from(new Set([...found, bucketName])),
      };
    }

    return {
      exists: false,
      bucketsFound: found,
      error: metaText || probeText || error?.message || `Bucket check returned HTTP ${probeRes.status}`,
    };
  } catch (err: any) {
    return { exists: false, bucketsFound: [], error: err.message || String(err) };
  }
}

