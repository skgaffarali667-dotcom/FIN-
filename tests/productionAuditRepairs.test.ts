import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { isDebugApkFilename, validateApkFile } from '../src/lib/apkUtils.ts';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function buildMinimalZipFile(
  fileName: string,
  entries: { name: string; content: string }[]
): File {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = encoder.encode(entry.content);

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint16(8, 0, true); // stored (uncompressed)
    lfhView.setUint32(18, dataBytes.length, true);
    lfhView.setUint32(22, dataBytes.length, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, dataBytes);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cdhView = new DataView(cdh.buffer);
    cdhView.setUint32(0, 0x02014b50, true);
    cdhView.setUint16(4, 20, true);
    cdhView.setUint16(6, 20, true);
    cdhView.setUint16(10, 0, true); // stored
    cdhView.setUint32(20, dataBytes.length, true);
    cdhView.setUint32(24, dataBytes.length, true);
    cdhView.setUint16(28, nameBytes.length, true);
    cdhView.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    cdParts.push(cdh);
    offset += lfh.length + dataBytes.length;
  }

  const cdOffset = offset;
  const cdSize = cdParts.reduce((acc, part) => acc + part.length, 0);

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, cdOffset, true);

  const allParts = [...localParts, ...cdParts, eocd];
  const totalLen = allParts.reduce((acc, part) => acc + part.length, 0);
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of allParts) {
    out.set(part, cursor);
    cursor += part.length;
  }

  return new File([out], fileName, { type: 'application/vnd.android.package-archive' });
}

test('Issue 1: PublicLiveMarketSection is mounted, read-only, and subscribes to market_settings', () => {
  const appSrc = readProjectFile('src/App.tsx');
  const navSrc = readProjectFile('src/components/Navbar.tsx');
  const publicMarketSrc = readProjectFile('src/components/PublicLiveMarketSection.tsx');
  const adminMarketSrc = readProjectFile('src/components/admin/sections/LiveMarketControlSection.tsx');

  assert.match(appSrc, /<PublicLiveMarketSection\s*\/>/);
  assert.match(navSrc, /#live-market/);

  assert.match(publicMarketSrc, /resolvePublicLiveMarketVisibility/);
  assert.match(publicMarketSrc, /table:\s*'market_settings'/);
  assert.match(publicMarketSrc, /table:\s*'market_sessions'/);
  assert.match(publicMarketSrc, /table:\s*'market_price_history'/);
  assert.match(publicMarketSrc, /shouldApplyMarketUpdate/);
  assert.match(publicMarketSrc, /Live Trading is Currently Closed/);
  assert.doesNotMatch(publicMarketSrc, /admin_update_market_settings/);
  assert.doesNotMatch(publicMarketSrc, /admin_create_market_session/);
  assert.doesNotMatch(publicMarketSrc, /admin_control_market_session/);
  assert.doesNotMatch(publicMarketSrc, /advance_live_market_tick/);

  assert.match(adminMarketSrc, /table:\s*'market_settings'/);
});

test('Issue 2: debug APK filename and v1 Android Debug certificate are rejected', async () => {
  assert.equal(isDebugApkFilename('app-debug.apk'), true);
  assert.equal(isDebugApkFilename('finvoyage_debug.apk'), true);
  assert.equal(isDebugApkFilename('finvoyage-v1.0.5-unsigned-release.apk'), true);
  assert.equal(isDebugApkFilename('finvoyage-v1.0.5-release.apk'), false);

  const debugNamedFile = buildMinimalZipFile('finvoyage-debug.apk', [
    { name: 'AndroidManifest.xml', content: 'A'.repeat(1200) },
    { name: 'classes.dex', content: 'DEX' },
    { name: 'META-INF/CERT.RSA', content: 'CN=Release Key' },
  ]);
  const debugNamedResult = await validateApkFile(debugNamedFile);
  assert.equal(debugNamedResult.isValid, false);
  assert.match(debugNamedResult.errorMessage || '', /Debug APK rejected/i);

  const debugCertFile = buildMinimalZipFile('finvoyage-v1.0.5-release.apk', [
    { name: 'AndroidManifest.xml', content: 'A'.repeat(1200) },
    { name: 'classes.dex', content: 'DEX' },
    { name: 'META-INF/CERT.RSA', content: 'CN=Android Debug, O=Android, C=US' },
  ]);
  const debugCertResult = await validateApkFile(debugCertFile);
  assert.equal(debugCertResult.isValid, false);
  assert.match(debugCertResult.errorMessage || '', /Android Debug key/i);

  const releaseLikeFile = buildMinimalZipFile('finvoyage-v1.0.5-release.apk', [
    { name: 'AndroidManifest.xml', content: 'A'.repeat(1200) },
    { name: 'classes.dex', content: 'DEX' },
    { name: 'META-INF/FINVOYAG.RSA', content: 'CN=FINVOYAGE Production Release' },
  ]);
  const releaseResult = await validateApkFile(releaseLikeFile);
  assert.equal(releaseResult.isValid, true);
  assert.match(releaseResult.sha256 || '', /^[a-f0-9]{64}$/);
});

test('Issue 2: bucket check rejects NoSuchBucket and validateVersionSafety blocks duplicate version_name', () => {
  const supabaseSrc = readProjectFile('src/lib/supabase.ts');
  const releasesSrc = readProjectFile('src/lib/releasesService.ts');
  const uploadFormSrc = readProjectFile('src/components/admin/UploadReleaseForm.tsx');

  assert.match(supabaseSrc, /\/storage\/v1\/object\/public\//);
  assert.match(supabaseSrc, /nosuchbucket/);
  assert.match(supabaseSrc, /bucket not found/);
  assert.doesNotMatch(supabaseSrc, /storage\.from\(APK_BUCKET_NAME\)\.list\(''/);

  assert.match(releasesSrc, /newVersionName\?:\s*string/);
  assert.match(releasesSrc, /duplicateName/);
  assert.match(uploadFormSrc, /validateVersionSafety\(versionCode,\s*existingReleases,\s*versionName\)/);
  assert.match(uploadFormSrc, /never debug builds/i);
});

test('Issue 3: send-fcm-broadcast and NotificationsSection enforce idempotency, retry, origin check, and logs', () => {
  const fnSrc = readProjectFile('supabase/functions/send-fcm-broadcast/index.ts');
  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  const uiSrc = readProjectFile('src/components/admin/sections/NotificationsSection.tsx');

  assert.match(fnSrc, /isOriginAllowed/);
  assert.match(fnSrc, /Forbidden: Origin is not allowed\./);
  assert.match(fnSrc, /notification_id must be a valid UUID\./);
  assert.match(fnSrc, /retry_failed_only/);
  assert.match(fnSrc, /already_sent/);
  assert.match(fnSrc, /skipped_duplicates/);
  assert.match(fnSrc, /SENDER_ID_MISMATCH/);
  assert.match(fnSrc, /INVALID_ARGUMENT/);
  assert.match(fnSrc, /authColMissing/);

  assert.match(serviceSrc, /export async function fetchFcmTokenStats/);
  assert.match(serviceSrc, /export async function fetchNotificationDeliveries/);
  assert.match(serviceSrc, /export async function retryNotificationDelivery/);

  assert.match(uiSrc, /Retry Failed/);
  assert.match(uiSrc, /fetchNotificationDeliveries/);
  assert.match(uiSrc, /fetchFcmTokenStats/);
  assert.match(uiSrc, /Copy to Composer/);
});
