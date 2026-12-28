/**
 * Utility functions for APK validation, SHA-256 hashing, and file formatting.
 */

export const APK_PACKAGE_NAME = 'com.aistudio.finvoyage.bktix';
export const MAX_APK_SIZE_BYTES = 314572800; // 300 MB

export async function calculateSha256(file: File | Blob): Promise<string> {
  const arrayBuffer = await file.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export function formatBytes(bytes: number, decimals = 1): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

export function formatDate(dateString: string): string {
  try {
    const d = new Date(dateString);
    return d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return dateString;
  }
}

export interface ApkBinaryChecks {
  hasManifest: boolean;
  hasDexOrResources: boolean;
  hasV1Signature: boolean;
  hasV2PlusSignature: boolean;
  entryCount: number;
}

export function isDebugApkFilename(fileName: string): boolean {
  const lower = String(fileName || '').trim().toLowerCase();
  return /(^|[-_.])debug\.apk$/i.test(lower) || /[-_.](unsigned|debuggable)[-_.]/.test(lower);
}

export async function validateApkFile(file: File): Promise<{
  isValid: boolean;
  errorMessage?: string;
  sha256?: string;
  sizeBytes?: number;
  checks?: ApkBinaryChecks;
  binaryInspectionNote?: string;
}> {
  const name = file.name.toLowerCase();
  if (!name.endsWith('.apk')) {
    return {
      isValid: false,
      errorMessage: 'The selected file is not an Android APK file. Expected a file ending with .apk',
    };
  }

  if (isDebugApkFilename(name)) {
    return {
      isValid: false,
      errorMessage:
        'Debug APK rejected: Do not upload debug or unsigned builds as production releases. Build and sign a release APK with the existing production keystore for com.aistudio.finvoyage.bktix.',
    };
  }

  if (file.size < 1024) {
    return {
      isValid: false,
      errorMessage: 'The APK file is unusually small (under 1 KB) and appears corrupt.',
    };
  }

  if (file.size > MAX_APK_SIZE_BYTES) {
    return {
      isValid: false,
      errorMessage: 'The APK file exceeds the 300 MB maximum allowed upload size.',
    };
  }

  // Verify ZIP local file header magic bytes (PK\x03\x04)
  const headerBuffer = await file.slice(0, 4).arrayBuffer();
  const headerBytes = new Uint8Array(headerBuffer);
  const isZip =
    headerBytes[0] === 0x50 &&
    headerBytes[1] === 0x4b &&
    headerBytes[2] === 0x03 &&
    headerBytes[3] === 0x04;

  if (!isZip) {
    return {
      isValid: false,
      errorMessage: 'File magic header does not match valid Android APK / ZIP format.',
    };
  }

  // Locate ZIP End of Central Directory (EOCD: 0x06054b50) in last 65,557 bytes
  const tailStart = Math.max(0, file.size - 65557);
  const tailBuffer = await file.slice(tailStart, file.size).arrayBuffer();
  const tailBytes = new Uint8Array(tailBuffer);
  const tailView = new DataView(tailBuffer);

  let eocdOffset = -1;
  for (let i = tailBytes.length - 22; i >= 0; i--) {
    if (
      tailBytes[i] === 0x50 &&
      tailBytes[i + 1] === 0x4b &&
      tailBytes[i + 2] === 0x05 &&
      tailBytes[i + 3] === 0x06
    ) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen === tailBytes.length) {
        eocdOffset = i;
        break;
      }
    }
  }

  if (eocdOffset < 0) {
    return {
      isValid: false,
      errorMessage: 'Corrupt or truncated APK: ZIP End-of-Central-Directory record not found.',
    };
  }

  const cdSize = tailView.getUint32(eocdOffset + 12, true);
  const cdOffset = tailView.getUint32(eocdOffset + 16, true);

  if (cdSize === 0 || cdOffset + cdSize > tailStart + eocdOffset || cdSize > 32 * 1024 * 1024) {
    return {
      isValid: false,
      errorMessage: 'Invalid APK ZIP Central Directory bounds.',
    };
  }

  const cdBuffer = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdBytes = new Uint8Array(cdBuffer);
  const cdView = new DataView(cdBuffer);
  const decoder = new TextDecoder('utf-8', { fatal: false });

  let pos = 0;
  let entryCount = 0;
  let hasManifest = false;
  let hasDexOrResources = false;
  let hasV1Signature = false;
  let v1SigLocalOffsets: { localHeaderOffset: number; compressedSize: number; method: number }[] = [];

  while (pos + 46 <= cdBytes.length) {
    if (
      cdBytes[pos] !== 0x50 ||
      cdBytes[pos + 1] !== 0x4b ||
      cdBytes[pos + 2] !== 0x01 ||
      cdBytes[pos + 3] !== 0x02
    ) {
      break;
    }

    const method = cdView.getUint16(pos + 10, true);
    const compressedSize = cdView.getUint32(pos + 20, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    const localHeaderOffset = cdView.getUint32(pos + 42, true);
    if (pos + 46 + nameLen > cdBytes.length) break;

    const entryName = decoder.decode(cdBytes.subarray(pos + 46, pos + 46 + nameLen));
    entryCount++;

    if (entryName === 'AndroidManifest.xml') {
      hasManifest = true;
    } else if (/^classes\d*\.dex$/i.test(entryName) || entryName === 'resources.arsc') {
      hasDexOrResources = true;
    } else if (/^META-INF\/.+\.(RSA|DSA|EC)$/i.test(entryName)) {
      hasV1Signature = true;
      v1SigLocalOffsets.push({ localHeaderOffset, compressedSize, method });
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }

  // Reject v1 JAR signatures whose embedded X.509 cert contains "Android Debug"
  for (const sigEntry of v1SigLocalOffsets) {
    if (
      sigEntry.method === 0 &&
      sigEntry.compressedSize > 0 &&
      sigEntry.compressedSize <= 256 * 1024 &&
      sigEntry.localHeaderOffset + 30 < file.size
    ) {
      const lfhBuf = await file
        .slice(sigEntry.localHeaderOffset, sigEntry.localHeaderOffset + 30)
        .arrayBuffer();
      const lfhView = new DataView(lfhBuf);
      if (lfhView.getUint32(0, true) === 0x04034b50) {
        const lfhNameLen = lfhView.getUint16(26, true);
        const lfhExtraLen = lfhView.getUint16(28, true);
        const dataStart = sigEntry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
        const dataEnd = Math.min(file.size, dataStart + sigEntry.compressedSize);
        if (dataEnd > dataStart) {
          const certBuf = await file.slice(dataStart, dataEnd).arrayBuffer();
          const certText = new TextDecoder('latin1', { fatal: false }).decode(new Uint8Array(certBuf));
          if (certText.includes('Android Debug')) {
            return {
              isValid: false,
              errorMessage:
                'Debug APK rejected: v1 signing certificate appears to be an Android Debug key. Sign with the production release keystore before uploading.',
            };
          }
        }
      }
    }
  }

  // Check APK Signature Scheme v2/v3 signing block magic ("APK Sig Block 42") immediately before Central Directory
  let hasV2PlusSignature = false;
  if (cdOffset >= 32) {
    const sigTrailerBuffer = await file.slice(cdOffset - 24, cdOffset).arrayBuffer();
    const sigMagic = decoder.decode(new Uint8Array(sigTrailerBuffer).subarray(8, 24));
    if (sigMagic === 'APK Sig Block 42') {
      hasV2PlusSignature = true;
    }
  }

  if (!hasManifest) {
    return {
      isValid: false,
      errorMessage:
        'Invalid APK archive: AndroidManifest.xml is missing. Do not rename generic .zip archives to .apk.',
    };
  }

  if (!hasDexOrResources) {
    return {
      isValid: false,
      errorMessage:
        'Invalid APK archive: Missing compiled Android bytecode/resources (classes*.dex or resources.arsc).',
    };
  }

  if (!hasV1Signature && !hasV2PlusSignature) {
    return {
      isValid: false,
      errorMessage:
        'Unsigned APK rejected: Neither JAR v1 signature (META-INF/*.RSA|DSA|EC) nor APK Signature Scheme v2/v3 block was found.',
    };
  }

  const sha256 = await calculateSha256(file);

  return {
    isValid: true,
    sha256,
    sizeBytes: file.size,
    checks: {
      hasManifest,
      hasDexOrResources,
      hasV1Signature,
      hasV2PlusSignature,
      entryCount,
    },
    binaryInspectionNote:
      'Verified ZIP Central Directory, AndroidManifest.xml, bytecode/resources, signing block, and debug-filename/cert guards in-browser. Full apksigner certificate fingerprint, v2/v3 debug cert inspection, and binary AXML package="com.aistudio.finvoyage.bktix" require the Android build toolchain and production keystore.',
  };
}

/**
 * Ensures Supabase Storage public URLs include ?download=<filename>
 * so Android browsers save the file with a proper .apk extension and MIME disposition.
 */
export function getAndroidDownloadUrl(rawUrl: string, fileName?: string): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    if (parsed.pathname.includes('/storage/v1/object/public/')) {
      const safeName = (fileName || 'finvoyage-update.apk').replace(/[^a-zA-Z0-9._-]/g, '_');
      if (!parsed.searchParams.has('download')) {
        parsed.searchParams.set('download', safeName);
      }
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function triggerAndroidFriendlyDownload(rawUrl: string, fileName?: string): void {
  const finalUrl = getAndroidDownloadUrl(rawUrl, fileName);
  if (!finalUrl) return;
  const link = document.createElement('a');
  link.href = finalUrl;
  link.download = fileName || 'finvoyage-update.apk';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
