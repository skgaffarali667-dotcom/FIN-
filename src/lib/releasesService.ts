import { AndroidLatestReleasePayload, AppRelease } from '../types/release';
import {
  APK_BUCKET_NAME,
  assertOnline,
  checkStorageBucketExists,
  getSupabase,
  getSupabaseConfig,
  isNetworkOnline,
  normalizeSupabaseUrl,
} from './supabase';
import { APK_PACKAGE_NAME, MAX_APK_SIZE_BYTES } from './apkUtils';
import { requireSuperAdmin } from './authService';
import {
  getExposedTableInfo,
  inspectPostgrestOpenApiFull,
  isRpcAvailableInOpenApi,
  logAdminActivity,
} from './finvoyageService';
import { ApkMigrationInspection } from './sqlScripts';

const EDITABLE_RELEASE_FIELDS = new Set<keyof AppRelease>([
  'version_name',
  'release_title',
  'release_notes',
  'min_android_version',
  'architecture',
  'is_published',
  'is_latest',
  'is_mandatory',
]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface UploadProgressInfo {
  percent: number;
  loadedBytes: number;
  totalBytes: number;
}

export interface StorageVerificationResult {
  exists: boolean;
  sizeBytes?: number;
  error?: string;
}

function normalizeReleaseRow(row: Record<string, any>): AppRelease {
  return {
    id: String(row.id),
    version_name: String(row.version_name || ''),
    version_code: Number(row.version_code || 0),
    release_title: row.release_title ? String(row.release_title) : '',
    release_notes: String(row.release_notes || ''),
    apk_file_name: String(row.apk_file_name || ''),
    apk_file_path: String(row.apk_file_path || ''),
    apk_download_url: String(row.apk_download_url || ''),
    file_size_bytes: Number(row.file_size_bytes || 0),
    sha256_checksum: String(row.sha256_checksum || ''),
    min_android_version: String(row.min_android_version || 'Android 8.0 (API 26)'),
    architecture: String(row.architecture || 'Universal (arm64-v8a, armeabi-v7a)'),
    package_name: String(row.package_name || 'com.aistudio.finvoyage.bktix'),
    is_published: Boolean(row.is_published),
    is_latest: Boolean(row.is_latest),
    is_mandatory: Boolean(row.is_mandatory),
    download_count: Number(row.download_count || 0),
    created_at: String(row.created_at || new Date().toISOString()),
    updated_at: String(row.updated_at || row.created_at || new Date().toISOString()),
    created_by: row.created_by ? String(row.created_by) : undefined,
  };
}

/**
 * Public function: Retrieves ONLY published real releases from Supabase.
 * Never injects fake sample or cached localStorage releases.
 */
export async function fetchPublishedReleases(): Promise<{
  releases: AppRelease[];
  source: 'supabase';
  error?: string;
}> {
  const config = getSupabaseConfig();
  const supabase = getSupabase();

  if (!isNetworkOnline()) {
    return {
      releases: [],
      source: 'supabase',
      error: 'Offline: Online Supabase connection is required to verify APK versions.',
    };
  }

  if (!supabase || !config.isConfigured) {
    return {
      releases: [],
      source: 'supabase',
      error: 'Supabase is not configured. Connect your production Supabase project to load APK releases.',
    };
  }

  try {
    const tableInfo = await getExposedTableInfo('app_releases');
    if (tableInfo.checked && !tableInfo.exists) {
      return {
        releases: [],
        source: 'supabase',
        error: 'PGRST205: Could not find public.app_releases in schema cache. Run the APK SQL Migration in Supabase SQL Editor.',
      };
    }

    const { data, error } = await supabase
      .from('app_releases')
      .select('*')
      .eq('package_name', APK_PACKAGE_NAME)
      .eq('is_published', true)
      .order('is_latest', { ascending: false })
      .order('version_code', { ascending: false });

    if (error) {
      return {
        releases: [],
        source: 'supabase',
        error: `public.app_releases query failed: ${error.message}`,
      };
    }

    const normalized = Array.isArray(data)
      ? data
          .map(normalizeReleaseRow)
          .filter(
            r =>
              r.is_published &&
              r.package_name === APK_PACKAGE_NAME &&
              isValidHttpsUrl(r.apk_download_url)
          )
      : [];

    return {
      releases: normalized,
      source: 'supabase',
    };
  } catch (err: unknown) {
    return {
      releases: [],
      source: 'supabase',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Admin function: Retrieves ALL real releases (active and inactive) from Supabase.
 * Never injects fake sample releases when table is missing or empty.
 */
export async function fetchAllReleasesAdmin(): Promise<{
  releases: AppRelease[];
  source: 'supabase';
  error?: string;
}> {
  const config = getSupabaseConfig();
  const supabase = getSupabase();

  if (!isNetworkOnline()) {
    return {
      releases: [],
      source: 'supabase',
      error: 'Offline: Online Supabase connection is required to load APK releases.',
    };
  }

  if (!supabase || !config.isConfigured) {
    return {
      releases: [],
      source: 'supabase',
      error: 'Supabase is not configured. Connect your production Supabase project in Supabase SQL/Setup.',
    };
  }

  try {
    const tableInfo = await getExposedTableInfo('app_releases');
    if (tableInfo.checked && !tableInfo.exists) {
      return {
        releases: [],
        source: 'supabase',
        error: 'PGRST205: Could not find public.app_releases in schema cache. Click Review SQL Migration to set up the APK release table & storage bucket.',
      };
    }

    const { data, error } = await supabase
      .from('app_releases')
      .select('*')
      .order('is_latest', { ascending: false })
      .order('version_code', { ascending: false });

    if (error) {
      return {
        releases: [],
        source: 'supabase',
        error: `public.app_releases query failed: ${error.message}`,
      };
    }

    return {
      releases: Array.isArray(data) ? data.map(normalizeReleaseRow) : [],
      source: 'supabase',
    };
  } catch (err: unknown) {
    return {
      releases: [],
      source: 'supabase',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Verifies that an APK file actually exists inside Supabase Storage bucket
 * before allowing release publishing or marking as latest.
 */
export async function verifyApkExistsInStorage(
  storagePath: string,
  expectedMinBytes = 1024
): Promise<StorageVerificationResult> {
  const supabase = getSupabase();
  if (!supabase) {
    return { exists: false, error: 'Supabase client not connected.' };
  }

  const trimmed = (storagePath || '').replace(/^\/+/, '');
  if (!trimmed) {
    return { exists: false, error: 'Storage file path is empty.' };
  }

  const lastSlash = trimmed.lastIndexOf('/');
  const folder = lastSlash >= 0 ? trimmed.slice(0, lastSlash) : '';
  const fileName = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;

  try {
    const { data, error } = await supabase.storage
      .from(APK_BUCKET_NAME)
      .list(folder, {
        limit: 100,
        search: fileName,
      });

    if (error) {
      return { exists: false, error: `Storage verification failed: ${error.message}` };
    }

    const match = Array.isArray(data) ? data.find(item => item.name === fileName) : undefined;
    if (!match) {
      return {
        exists: false,
        error: `APK binary "${trimmed}" was not found in Storage bucket "${APK_BUCKET_NAME}".`,
      };
    }

    const reportedSize =
      typeof match.metadata?.size === 'number'
        ? match.metadata.size
        : typeof match.metadata?.contentLength === 'number'
        ? match.metadata.contentLength
        : undefined;

    if (reportedSize !== undefined && reportedSize < Math.min(expectedMinBytes, 1024)) {
      return {
        exists: false,
        sizeBytes: reportedSize,
        error: `Uploaded file "${trimmed}" is incomplete (${reportedSize} bytes).`,
      };
    }

    return {
      exists: true,
      sizeBytes: reportedSize,
    };
  } catch (err: unknown) {
    return {
      exists: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Uploads real APK binary directly to Supabase Storage with real byte progress events
 * and verifies Storage object existence before returning. Restricted strictly to Super Admin.
 */
export async function uploadApkFile(
  file: File,
  versionName: string,
  versionCode: number,
  onProgress?: (progress: UploadProgressInfo) => void
): Promise<{ path: string; publicUrl: string }> {
  requireSuperAdmin();
  assertOnline('Uploading APK binaries');

  const config = getSupabaseConfig();
  const supabase = getSupabase();

  if (!supabase || !config.isConfigured) {
    throw new Error(
      'Supabase connection is required for real APK uploads. Demo/local uploads are disabled.'
    );
  }

  const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
  if (sessionErr || !sessionData.session?.access_token) {
    throw new Error(
      'Valid Supabase Auth Super Admin session token is required to upload binaries to Supabase Storage. Please sign in with your authenticated Supabase Super Admin account.'
    );
  }

  if (!file.name.toLowerCase().endsWith('.apk')) {
    throw new Error('Only Android APK (.apk) files are allowed.');
  }
  if (!Number.isFinite(file.size) || file.size < 1024) {
    throw new Error('Selected APK file is empty or corrupt (under 1 KB).');
  }
  if (file.size > MAX_APK_SIZE_BYTES) {
    throw new Error('Selected APK file exceeds the 300 MB maximum upload size.');
  }
  if (!versionName.trim()) {
    throw new Error('Version Name is required before uploading.');
  }
  if (!Number.isInteger(versionCode) || versionCode <= 0) {
    throw new Error('Version Code must be a positive integer.');
  }

  const safeVersion = versionName.trim().replace(/[^a-zA-Z0-9.-]/g, '_');
  const filePath = `releases/finvoyage-v${safeVersion}-${versionCode}.apk`;
  const baseUrl = normalizeSupabaseUrl(config.url);
  const uploadUrl = `${baseUrl}/storage/v1/object/${APK_BUCKET_NAME}/${filePath}`;
  const accessToken = sessionData.session.access_token;

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadUrl, true);
    xhr.setRequestHeader('apikey', config.anonKey);
    xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.setRequestHeader('cache-control', '3600');
    xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');

    xhr.upload.onprogress = event => {
      if (event.lengthComputable && onProgress) {
        const percent = Math.min(99, Math.round((event.loaded / event.total) * 100));
        onProgress({
          percent,
          loadedBytes: event.loaded,
          totalBytes: event.total,
        });
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        if (onProgress) {
          onProgress({
            percent: 100,
            loadedBytes: file.size,
            totalBytes: file.size,
          });
        }
        resolve();
        return;
      }

      let serverMsg = `HTTP ${xhr.status}`;
      try {
        const parsed = JSON.parse(xhr.responseText);
        serverMsg = parsed.message || parsed.error || serverMsg;
      } catch {
        if (xhr.responseText) {
          serverMsg = xhr.responseText;
        }
      }
      reject(new Error(`Supabase Storage upload failed: ${serverMsg}`));
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading APK binary to Supabase Storage.'));
    };

    xhr.onabort = () => {
      reject(new Error('APK upload was aborted before completion.'));
    };

    xhr.send(file);
  });

  // Verify binary truly landed in Supabase Storage and is not empty/incomplete
  const verification = await verifyApkExistsInStorage(filePath, file.size);
  if (!verification.exists) {
    try {
      await supabase.storage.from(APK_BUCKET_NAME).remove([filePath]);
    } catch {
      // ignore cleanup failure
    }
    throw new Error(
      verification.error || 'APK upload verification failed: file missing or incomplete in Storage.'
    );
  }

  const { data: urlData } = supabase.storage
    .from(APK_BUCKET_NAME)
    .getPublicUrl(filePath);

  if (!urlData?.publicUrl || !isValidHttpsUrl(urlData.publicUrl)) {
    throw new Error('Could not derive a valid HTTPS download URL for the uploaded APK.');
  }

  return {
    path: filePath,
    publicUrl: urlData.publicUrl,
  };
}

/**
 * Validates version safety and APK metadata integrity before creating a release.
 */
export function validateVersionSafety(
  newVersionCode: number,
  existingReleases: AppRelease[],
  newVersionName?: string
): { valid: boolean; reason?: string } {
  if (!Number.isInteger(newVersionCode) || newVersionCode <= 0) {
    return { valid: false, reason: 'Version code must be a positive integer.' };
  }

  const duplicate = existingReleases.find(r => r.version_code === newVersionCode);
  if (duplicate) {
    return {
      valid: false,
      reason: `Version code ${newVersionCode} is already used by version ${duplicate.version_name}. Each release must have a unique version code.`,
    };
  }

  const normalizedName = String(newVersionName || '').trim().toLowerCase();
  if (normalizedName) {
    const duplicateName = existingReleases.find(
      r => String(r.version_name || '').trim().toLowerCase() === normalizedName
    );
    if (duplicateName) {
      return {
        valid: false,
        reason: `Version name "${newVersionName?.trim()}" is already used by version code ${duplicateName.version_code}. Each release must have a unique version name.`,
      };
    }
  }

  const published = existingReleases.filter(r => r.is_published);
  if (published.length > 0) {
    const highestPublishedCode = Math.max(...published.map(r => r.version_code));
    if (newVersionCode <= highestPublishedCode) {
      return {
        valid: false,
        reason: `New version code (${newVersionCode}) must be strictly greater than the current highest published version code (${highestPublishedCode}).`,
      };
    }
  }

  return { valid: true };
}

/**
 * Creates a new release in Supabase after verifying the binary exists in Storage.
 * Automatically cleans up the uploaded Storage file if database insertion fails.
 * Restricted strictly to Super Admin.
 */
export async function createReleaseRecord(
  releaseData: Omit<AppRelease, 'id' | 'created_at' | 'updated_at' | 'download_count'>
): Promise<AppRelease> {
  const adminCtx = requireSuperAdmin();
  assertOnline('Publishing APK releases');

  const config = getSupabaseConfig();
  const supabase = getSupabase();
  if (!supabase || !config.isConfigured) {
    throw new Error('Supabase connection is required to save APK releases.');
  }

  if (!releaseData.version_name.trim()) {
    throw new Error('Version Name is required.');
  }
  if (!Number.isInteger(releaseData.version_code) || releaseData.version_code <= 0) {
    throw new Error('Version Code must be a positive integer.');
  }
  if (!releaseData.apk_file_name.toLowerCase().endsWith('.apk')) {
    throw new Error('APK file name must end with .apk.');
  }
  if (!releaseData.apk_file_path || releaseData.apk_file_path.includes('..')) {
    throw new Error('Invalid APK storage path.');
  }
  if (!isValidHttpsUrl(releaseData.apk_download_url)) {
    throw new Error('APK download URL must be a valid HTTPS URL.');
  }
  if (releaseData.package_name !== APK_PACKAGE_NAME) {
    throw new Error(`Invalid APK package name. Expected "${APK_PACKAGE_NAME}".`);
  }
  if (!/^[a-f0-9]{64}$/i.test(releaseData.sha256_checksum || '')) {
    throw new Error('Invalid SHA-256 checksum format. Must be a 64-character hex digest.');
  }
  if (
    !Number.isFinite(releaseData.file_size_bytes) ||
    releaseData.file_size_bytes <= 0 ||
    releaseData.file_size_bytes > MAX_APK_SIZE_BYTES
  ) {
    throw new Error('APK file size must be between 1 byte and 300 MB.');
  }

  // Always verify Storage object exists before creating release row (prevents publishing broken links)
  const storageCheck = await verifyApkExistsInStorage(
    releaseData.apk_file_path,
    releaseData.file_size_bytes
  );
  if (!storageCheck.exists) {
    throw new Error(
      storageCheck.error ||
        'Cannot publish release: APK binary could not be verified inside Supabase Storage.'
    );
  }

  const effectiveLatest = Boolean(releaseData.is_published && releaseData.is_latest);

  const basePayload: Record<string, any> = {
    version_name: releaseData.version_name.trim(),
    version_code: releaseData.version_code,
    release_title: (releaseData.release_title || `FINVOYAGE v${releaseData.version_name.trim()}`).trim(),
    release_notes: releaseData.release_notes.trim(),
    apk_file_name: releaseData.apk_file_name,
    apk_file_path: releaseData.apk_file_path,
    apk_download_url: releaseData.apk_download_url,
    file_size_bytes: Math.trunc(releaseData.file_size_bytes),
    sha256_checksum: releaseData.sha256_checksum.toLowerCase(),
    min_android_version: releaseData.min_android_version,
    architecture: releaseData.architecture,
    package_name: releaseData.package_name,
    is_published: Boolean(releaseData.is_published),
    is_latest: effectiveLatest,
    is_mandatory: Boolean(releaseData.is_mandatory),
    download_count: 0,
  };

  if (UUID_REGEX.test(adminCtx.userId)) {
    basePayload.created_by = adminCtx.userId;
  }

  // Insert directly first so the database trigger handles single-latest atomically
  // without leaving a window where no release is marked latest.
  let { data, error } = await supabase
    .from('app_releases')
    .insert([basePayload])
    .select()
    .single();

  let previousLatestId: string | null = null;

  // Fallback only if an older DB lacks the trigger and raises unique violation on uq_app_releases_single_latest
  if (
    effectiveLatest &&
    error &&
    error.code === '23505' &&
    error.message.toLowerCase().includes('uq_app_releases_single_latest')
  ) {
    const { data: prevRows } = await supabase
      .from('app_releases')
      .select('id')
      .eq('is_latest', true)
      .limit(1);

    if (Array.isArray(prevRows) && prevRows[0]?.id) {
      previousLatestId = String(prevRows[0].id);
      await supabase
        .from('app_releases')
        .update({ is_latest: false })
        .eq('id', previousLatestId);

      const retryLatest = await supabase
        .from('app_releases')
        .insert([basePayload])
        .select()
        .single();
      data = retryLatest.data;
      error = retryLatest.error;
    }
  }

  // Backward-compatible retry if release_title column has not been added via SQL migration yet
  if (
    error &&
    (error.code === 'PGRST204' || error.message.toLowerCase().includes('release_title'))
  ) {
    const { release_title: _omitted, ...legacyPayload } = basePayload;
    const retry = await supabase
      .from('app_releases')
      .insert([legacyPayload])
      .select()
      .single();
    data = retry.data;
    error = retry.error;
  }

  if (error || !data) {
    if (previousLatestId) {
      try {
        await supabase
          .from('app_releases')
          .update({ is_latest: true })
          .eq('id', previousLatestId);
      } catch {
        // ignore rollback error
      }
    }
    // Remove orphaned APK binary from Storage so failed DB insert leaves zero incomplete uploads
    try {
      await supabase.storage.from(APK_BUCKET_NAME).remove([releaseData.apk_file_path]);
    } catch {
      // ignore cleanup error
    }
    throw new Error(`Failed to save release to Supabase: ${error?.message || 'Unknown database error'}`);
  }

  await logAdminActivity({
    action: 'create_apk_release',
    module: 'apk_management',
    targetId: String(data.id),
    details: `Uploaded APK v${basePayload.version_name} (Code ${basePayload.version_code}, Active: ${basePayload.is_published}, Latest: ${basePayload.is_latest}, Force Update: ${basePayload.is_mandatory})`,
  });

  return normalizeReleaseRow(data);
}

/**
 * Updates release metadata, active/publish status, force update flag, or latest marker.
 * Verifies APK binary exists in Storage before activating or setting latest.
 * Restricted strictly to Super Admin.
 */
export async function updateRelease(
  id: string,
  updates: Partial<AppRelease>
): Promise<void> {
  requireSuperAdmin();
  assertOnline('Updating APK release status');

  const config = getSupabaseConfig();
  const supabase = getSupabase();
  if (!supabase || !config.isConfigured) {
    throw new Error('Supabase connection is required to update APK releases.');
  }

  // Strictly allowlist editable metadata & status fields (never mutate checksum/size/path/counters/owner)
  const cleanUpdates: Record<string, any> = {};
  for (const [key, value] of Object.entries(updates)) {
    if (EDITABLE_RELEASE_FIELDS.has(key as keyof AppRelease) && value !== undefined) {
      cleanUpdates[key] = typeof value === 'string' ? value.trim() : value;
    }
  }

  if (Object.keys(cleanUpdates).length === 0) {
    throw new Error('No valid editable release fields provided.');
  }
  if ('version_name' in cleanUpdates && !cleanUpdates.version_name) {
    throw new Error('Version Name cannot be empty.');
  }

  // Safety guard: inactive releases cannot remain marked as latest
  if (cleanUpdates.is_published === false) {
    cleanUpdates.is_latest = false;
  }

  if (cleanUpdates.is_latest === true) {
    cleanUpdates.is_published = true;
  }

  // Verify Storage binary before activating or setting as latest
  if (cleanUpdates.is_published === true || cleanUpdates.is_latest === true) {
    const { data: row, error: fetchErr } = await supabase
      .from('app_releases')
      .select('apk_file_path, file_size_bytes')
      .eq('id', id)
      .single();

    if (fetchErr || !row) {
      throw new Error(`Cannot verify release record: ${fetchErr?.message || 'Record not found'}`);
    }

    const verify = await verifyApkExistsInStorage(row.apk_file_path, Number(row.file_size_bytes || 1024));
    if (!verify.exists) {
      throw new Error(verify.error || 'Cannot activate release because APK binary is missing from Storage.');
    }
  }

  let { error } = await supabase
    .from('app_releases')
    .update({
      ...cleanUpdates,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);

  // Fallback only if DB lacks single-latest trigger and raises unique index violation
  if (
    cleanUpdates.is_latest === true &&
    error &&
    error.code === '23505' &&
    error.message.toLowerCase().includes('uq_app_releases_single_latest')
  ) {
    await supabase
      .from('app_releases')
      .update({ is_latest: false })
      .neq('id', id)
      .eq('is_latest', true);

    const retryLatest = await supabase
      .from('app_releases')
      .update({
        ...cleanUpdates,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id);
    error = retryLatest.error;
  }

  if (
    error &&
    'release_title' in cleanUpdates &&
    (error.code === 'PGRST204' || error.message.toLowerCase().includes('release_title'))
  ) {
    const { release_title: _omitted, ...legacyUpdates } = cleanUpdates;
    const retry = await supabase
      .from('app_releases')
      .update({
        ...legacyUpdates,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id);
    error = retry.error;
  }

  if (error) {
    throw new Error(`Failed to update release: ${error.message}`);
  }

  await logAdminActivity({
    action: 'update_apk_release',
    module: 'apk_management',
    targetId: id,
    details: `Updated release ${id}: ${Object.keys(cleanUpdates).join(', ')}`,
  });
}

/**
 * Safely deletes an old INACTIVE release and its Storage object.
 * Blocks accidental deletion of any active/published or latest working release.
 * Restricted strictly to Super Admin.
 */
export async function deleteRelease(id: string, storagePath?: string): Promise<void> {
  requireSuperAdmin();
  assertOnline('Deleting APK releases');

  const config = getSupabaseConfig();
  const supabase = getSupabase();
  if (!supabase || !config.isConfigured) {
    throw new Error('Supabase connection is required to delete APK releases.');
  }

  const { data: targetRow, error: fetchError } = await supabase
    .from('app_releases')
    .select('id, version_name, version_code, is_published, is_latest, apk_file_path')
    .eq('id', id)
    .single();

  if (fetchError || !targetRow) {
    throw new Error(`Cannot locate release for deletion: ${fetchError?.message || 'Not found'}`);
  }

  if (targetRow.is_published || targetRow.is_latest) {
    throw new Error(
      `Safety Lock: Release v${targetRow.version_name} (Code ${targetRow.version_code}) is currently active or marked as Latest. Deactivate it before removing.`
    );
  }

  const { error: dbDeleteError } = await supabase
    .from('app_releases')
    .delete()
    .eq('id', id);

  if (dbDeleteError) {
    throw new Error(`Failed to delete release record: ${dbDeleteError.message}`);
  }

  const pathToRemove = targetRow.apk_file_path || storagePath;
  if (pathToRemove) {
    const { error: storageErr } = await supabase.storage
      .from(APK_BUCKET_NAME)
      .remove([pathToRemove]);
    if (storageErr) {
      console.warn('Release deleted from DB, but Storage cleanup returned a warning:', storageErr.message);
    }
  }

  await logAdminActivity({
    action: 'delete_apk_release',
    module: 'apk_management',
    targetId: id,
    details: `Removed inactive APK release v${targetRow.version_name} (Code ${targetRow.version_code})`,
  });
}

/**
 * Queries the exact Android Update API payload from Supabase (RPC -> View -> Table fallback)
 * so Admins can inspect live JSON responses served to com.aistudio.finvoyage.bktix.
 */
export async function fetchLatestAndroidReleaseApiPreview(): Promise<{
  payload: AndroidLatestReleasePayload | null;
  source: 'rpc' | 'view' | 'table' | 'none';
  endpoints: {
    rpc: string;
    view: string;
    rest: string;
  };
  error?: string;
}> {
  const config = getSupabaseConfig();
  const supabase = getSupabase();
  const baseUrl = normalizeSupabaseUrl(config.url || '');

  const endpoints = {
    rpc: baseUrl ? `${baseUrl}/rest/v1/rpc/get_latest_apk_release` : '',
    view: baseUrl ? `${baseUrl}/rest/v1/latest_apk_release?select=*&limit=1` : '',
    rest: baseUrl
      ? `${baseUrl}/rest/v1/app_releases?package_name=eq.com.aistudio.finvoyage.bktix&is_published=eq.true&order=is_latest.desc,version_code.desc&limit=1`
      : '',
  };

  if (!isNetworkOnline()) {
    return {
      payload: null,
      source: 'none',
      endpoints,
      error: 'Offline: Online connection required to test Android Update API.',
    };
  }

  if (!supabase || !config.isConfigured) {
    return {
      payload: null,
      source: 'none',
      endpoints,
      error: 'Supabase is not configured.',
    };
  }

  const fullSchema = await inspectPostgrestOpenApiFull();
  const exposedTables = new Set(fullSchema.tables.map(t => t.name));
  const exposedRpcs = new Set(fullSchema.rpcs);

  // 1. Try hardened RPC get_latest_apk_release() only if exposed
  if (!fullSchema.ok || exposedRpcs.has('get_latest_apk_release')) {
    try {
      const { data, error } = await supabase.rpc('get_latest_apk_release');
      if (!error && data && typeof data === 'object' && 'version_code' in data) {
        return {
          payload: data as AndroidLatestReleasePayload,
          source: 'rpc',
          endpoints,
        };
      }
    } catch {
      // RPC might not be migrated yet
    }
  }

  // 2. Try SQL View public.latest_apk_release only if exposed
  if (!fullSchema.ok || exposedTables.has('latest_apk_release')) {
    try {
      const { data, error } = await supabase
        .from('latest_apk_release')
        .select('*')
        .limit(1)
        .maybeSingle();

      if (!error && data) {
        return {
          payload: {
            id: data.id ? String(data.id) : undefined,
            version_name: String(data.version_name),
            version_code: Number(data.version_code),
            release_title: String(data.release_title || `FINVOYAGE v${data.version_name}`),
            release_notes: String(data.release_notes || ''),
            apk_download_url: String(data.apk_download_url),
            file_size_bytes: Number(data.file_size_bytes || 0),
            min_android_version: data.min_android_version
              ? String(data.min_android_version)
              : 'Android 8.0 (API 26)',
            force_update: Boolean(data.force_update),
            release_date: String(data.release_date),
            sha256_checksum: String(data.sha256_checksum || ''),
            package_name: String(data.package_name || 'com.aistudio.finvoyage.bktix'),
          },
          source: 'view',
          endpoints,
        };
      }
    } catch {
      // View might not be migrated yet
    }
  }

  // 3. Fallback directly to public.app_releases table only if exposed
  if (fullSchema.ok && !exposedTables.has('app_releases')) {
    return {
      payload: null,
      source: 'none',
      endpoints,
      error: 'public.app_releases table is not created in Supabase yet.',
    };
  }

  try {
    const { data, error } = await supabase
      .from('app_releases')
      .select('*')
      .eq('package_name', 'com.aistudio.finvoyage.bktix')
      .eq('is_published', true)
      .order('is_latest', { ascending: false })
      .order('version_code', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      return {
        payload: null,
        source: 'none',
        endpoints,
        error: error.message,
      };
    }

    if (!data) {
      return {
        payload: null,
        source: 'none',
        endpoints,
      };
    }

    const row = normalizeReleaseRow(data);
    return {
      payload: {
        id: row.id,
        version_name: row.version_name,
        version_code: row.version_code,
        release_title: row.release_title?.trim() || `FINVOYAGE v${row.version_name}`,
        release_notes: row.release_notes,
        apk_download_url: row.apk_download_url,
        file_size_bytes: row.file_size_bytes,
        min_android_version: row.min_android_version,
        force_update: row.is_mandatory,
        release_date: row.created_at,
        sha256_checksum: row.sha256_checksum,
        package_name: row.package_name,
      },
      source: 'table',
      endpoints,
    };
  } catch (err: unknown) {
    return {
      payload: null,
      source: 'none',
      endpoints,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Increments real download count via hardened Postgres RPC
 */
export async function recordApkDownload(releaseId: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase || !UUID_REGEX.test(releaseId || '')) return;

  try {
    const rpcExists = await isRpcAvailableInOpenApi('increment_release_downloads');
    if (rpcExists === false) return;
    const { error } = await supabase.rpc('increment_release_downloads', { release_id: releaseId });
    if (error) {
      console.warn('Could not record download counter via RPC:', error.message);
    }
  } catch (err) {
    console.warn('Could not record download counter via RPC:', err);
  }
}

const EXPECTED_APP_RELEASE_COLUMNS = [
  'release_title',
  'release_notes',
  'sha256_checksum',
  'min_android_version',
  'architecture',
  'package_name',
  'is_published',
  'is_latest',
  'is_mandatory',
  'download_count',
  'created_at',
  'updated_at',
  'created_by',
];

/**
 * Read-only live inspection of Supabase tables, columns, Storage buckets, and APK RPCs.
 * Never executes DDL or mutates any production data.
 */
export async function inspectApkMigrationState(): Promise<ApkMigrationInspection> {
  const config = getSupabaseConfig();
  const supabase = getSupabase();
  const baseUrl = normalizeSupabaseUrl(config.url || '');

  const baseInspection: ApkMigrationInspection = {
    inspectedAt: new Date().toISOString(),
    projectUrl: baseUrl || 'Not Configured',
    isConnected: Boolean(supabase && config.isConfigured),
    existingTables: [],
    existingBuckets: [],
    appReleasesStatus: 'unknown',
    appReleasesColumns: [],
    missingAppReleasesColumns: [...EXPECTED_APP_RELEASE_COLUMNS],
    adminUsersStatus: 'unknown',
    bucketExists: false,
    isSuperAdminRpcExists: false,
    latestApkRpcExists: false,
    incrementDownloadsRpcExists: false,
  };

  if (!supabase || !config.isConfigured) {
    baseInspection.inspectionError =
      'Supabase client is not configured yet. Showing complete non-destructive migration template.';
    return baseInspection;
  }

  try {
    const [fullSchema, bucketCheck] = await Promise.all([
      inspectPostgrestOpenApiFull(true),
      checkStorageBucketExists(APK_BUCKET_NAME),
    ]);

    const openApiTables = fullSchema.tables;
    const exposedSet = new Set(openApiTables.map(t => t.name));
    const exposedRpcSet = new Set(fullSchema.rpcs);

    baseInspection.existingTables = openApiTables.map(t => t.name);
    baseInspection.existingBuckets = bucketCheck.bucketsFound;
    baseInspection.bucketExists = bucketCheck.exists;

    const openApiAppReleases = openApiTables.find(t => t.name === 'app_releases');
    if (openApiAppReleases) {
      baseInspection.appReleasesStatus = 'exists';
      baseInspection.appReleasesColumns = openApiAppReleases.columns;
      baseInspection.missingAppReleasesColumns = EXPECTED_APP_RELEASE_COLUMNS.filter(
        col => !openApiAppReleases.columns.includes(col)
      );
    }

    // Probe app_releases only when present in OpenAPI (or OpenAPI failed) to check RLS without 404 noise
    if (fullSchema.ok && !exposedSet.has('app_releases')) {
      baseInspection.appReleasesStatus = 'missing';
    } else {
      const { error: relErr } = await supabase.from('app_releases').select('id').limit(1);
      if (!relErr) {
        baseInspection.appReleasesStatus = 'exists';
      } else if (
        relErr.code === '42P01' ||
        relErr.code === 'PGRST205' ||
        relErr.message.includes('does not exist') ||
        relErr.message.includes('schema cache')
      ) {
        baseInspection.appReleasesStatus = 'missing';
      } else if (relErr.code === '42501' || relErr.message.toLowerCase().includes('policy')) {
        baseInspection.appReleasesStatus = 'rls_denied';
      }
    }

    // Probe admin_users only when present in OpenAPI (or OpenAPI failed) to check RLS without 404 noise
    if (fullSchema.ok && !exposedSet.has('admin_users')) {
      baseInspection.adminUsersStatus = 'missing';
    } else {
      const { error: adminErr } = await supabase.from('admin_users').select('id').limit(1);
      if (!adminErr) {
        baseInspection.adminUsersStatus = 'exists';
      } else if (
        adminErr.code === '42P01' ||
        adminErr.code === 'PGRST205' ||
        adminErr.message.includes('does not exist') ||
        adminErr.message.includes('schema cache')
      ) {
        baseInspection.adminUsersStatus = 'missing';
      } else if (adminErr.code === '42501' || adminErr.message.toLowerCase().includes('policy')) {
        baseInspection.adminUsersStatus = 'rls_denied';
      }
    }

    // Zero-error RPC detection from OpenAPI paths when available;
    // when OpenAPI is restricted (401), safely probe read-only get_latest_apk_release()
    if (fullSchema.ok) {
      baseInspection.isSuperAdminRpcExists = exposedRpcSet.has('is_super_admin');
      baseInspection.latestApkRpcExists = exposedRpcSet.has('get_latest_apk_release');
      baseInspection.incrementDownloadsRpcExists = exposedRpcSet.has('increment_release_downloads');
    } else {
      const { error: latestRpcErr } = await supabase.rpc('get_latest_apk_release');
      baseInspection.latestApkRpcExists =
        !latestRpcErr ||
        (latestRpcErr.code !== 'PGRST202' && latestRpcErr.code !== '42883');
    }

    return baseInspection;
  } catch (err: unknown) {
    baseInspection.inspectionError = err instanceof Error ? err.message : String(err);
    return baseInspection;
  }
}
