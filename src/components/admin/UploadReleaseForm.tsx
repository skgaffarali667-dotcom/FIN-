import React, { useState } from 'react';
import {
  Upload,
  FileCheck,
  AlertCircle,
  Loader2,
  Shield,
  Lock,
  CheckCircle2,
} from 'lucide-react';
import { AppRelease } from '../../types/release';
import { validateApkFile, formatBytes } from '../../lib/apkUtils';
import {
  uploadApkFile,
  validateVersionSafety,
  createReleaseRecord,
  UploadProgressInfo,
} from '../../lib/releasesService';

interface UploadReleaseFormProps {
  existingReleases: AppRelease[];
  onReleaseCreated: (newRelease: AppRelease) => void;
  isSuperAdmin?: boolean;
}

export const UploadReleaseForm: React.FC<UploadReleaseFormProps> = ({
  existingReleases,
  onReleaseCreated,
  isSuperAdmin = false,
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [fileValidation, setFileValidation] = useState<{
    isValid: boolean;
    sha256?: string;
    sizeBytes?: number;
    errorMessage?: string;
    binaryInspectionNote?: string;
  } | null>(null);

  // Form fields required for FINVOYAGE APK Portal
  const [versionName, setVersionName] = useState('');
  const [versionCode, setVersionCode] = useState<number | ''>('');
  const [releaseTitle, setReleaseTitle] = useState('');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [minAndroid, setMinAndroid] = useState('Android 8.0 (API 26)');
  const [architecture, setArchitecture] = useState('Universal (arm64-v8a, armeabi-v7a)');
  const [packageName] = useState('com.aistudio.finvoyage.bktix');
  const [isPublished, setIsPublished] = useState(true); // Active Release (Yes/No)
  const [isLatest, setIsLatest] = useState(true); // Automatically mark as latest active release
  const [isMandatory, setIsMandatory] = useState(false); // Force Update (Yes/No)

  // Real upload status & telemetry
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressInfo | null>(null);
  const [uploadStage, setUploadStage] = useState<'idle' | 'hashing' | 'uploading' | 'verifying' | 'saving' | 'done'>('idle');

  // Highest published version code for upgrade safety reference
  const publishedReleases = existingReleases.filter(r => r.is_published);
  const highestPublishedCode =
    publishedReleases.length > 0
      ? Math.max(...publishedReleases.map(r => r.version_code))
      : 0;

  const handleFileSelect = async (selected: File) => {
    setErrorMessage(null);
    setStatusMessage('Validating APK binary headers and calculating SHA-256 checksum...');
    setUploadStage('hashing');
    setIsProcessing(true);

    try {
      const validation = await validateApkFile(selected);
      setFile(selected);
      setFileValidation(validation);

      if (!validation.isValid) {
        setErrorMessage(validation.errorMessage || 'Invalid APK file.');
        setStatusMessage(null);
      } else {
        setStatusMessage(null);
        // Auto-suggest version name & code from filename pattern (e.g. finvoyage-v1.0.5-105.apk)
        const match = selected.name.match(/v?(\d+\.\d+\.\d+)(?:-(\d+))?/i);
        if (match) {
          if (!versionName && match[1]) {
            setVersionName(match[1]);
            if (!releaseTitle) {
              setReleaseTitle(`FINVOYAGE v${match[1]} Official Release`);
            }
          }
          if (versionCode === '' && match[2]) {
            setVersionCode(parseInt(match[2], 10));
          }
        } else if (versionCode === '') {
          setVersionCode(highestPublishedCode + 1);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(`Error inspecting APK file: ${msg}`);
      setStatusMessage(null);
    } finally {
      setIsProcessing(false);
      setUploadStage('idle');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!isSuperAdmin) {
      setErrorMessage('Super Admin authorization required: Only Super Admin can upload or publish APK releases.');
      return;
    }

    if (
      !file ||
      !fileValidation?.isValid ||
      !fileValidation.sha256 ||
      !/^[a-f0-9]{64}$/i.test(fileValidation.sha256) ||
      fileValidation.sizeBytes !== file.size
    ) {
      setErrorMessage('Please select a valid Android APK (.apk) binary file with verified SHA-256 checksum.');
      return;
    }

    if (!versionName.trim()) {
      setErrorMessage('Version Name is required (e.g. 1.0.5).');
      return;
    }

    if (versionCode === '' || !Number.isInteger(versionCode)) {
      setErrorMessage('Integer Version Code is required (e.g. 105).');
      return;
    }

    if (!releaseTitle.trim()) {
      setErrorMessage('Release Title is required.');
      return;
    }

    if (!releaseNotes.trim()) {
      setErrorMessage("Release Notes / What's New is required.");
      return;
    }

    // Enforce monotonic upgrade safety and unique version name
    const safetyCheck = validateVersionSafety(versionCode, existingReleases, versionName);
    if (!safetyCheck.valid) {
      setErrorMessage(safetyCheck.reason || 'Version code or name failed safety validation.');
      return;
    }

    setIsProcessing(true);
    setUploadStage('uploading');
    setUploadProgress({ percent: 0, loadedBytes: 0, totalBytes: file.size });
    setStatusMessage('Uploading APK binary to Supabase Storage (finvoyage-apk-releases)...');

    try {
      // 1. Real byte-tracked upload + Storage verification
      const { path: storagePath, publicUrl } = await uploadApkFile(
        file,
        versionName.trim(),
        versionCode,
        progress => {
          setUploadProgress(progress);
          if (progress.percent >= 100) {
            setUploadStage('verifying');
            setStatusMessage('Verifying uploaded APK binary inside Supabase Storage...');
          }
        }
      );

      setUploadStage('saving');
      setStatusMessage('Saving verified release metadata into public.app_releases...');

      // 2. Save release metadata to database (cleans up Storage automatically if DB insert fails)
      const created = await createReleaseRecord({
        version_name: versionName.trim(),
        version_code: versionCode,
        release_title: releaseTitle.trim(),
        release_notes: releaseNotes.trim(),
        apk_file_name: file.name,
        apk_file_path: storagePath,
        apk_download_url: publicUrl,
        file_size_bytes: file.size,
        sha256_checksum: fileValidation.sha256,
        min_android_version: minAndroid,
        architecture,
        package_name: packageName,
        is_published: isPublished,
        is_latest: isPublished ? isLatest : false,
        is_mandatory: isMandatory,
      });

      setUploadStage('done');
      setStatusMessage(
        isPublished
          ? `Verified & published v${created.version_name} (Code ${created.version_code}) to Supabase!`
          : `Saved inactive release v${created.version_name} (Code ${created.version_code}) to Supabase!`
      );

      setTimeout(() => {
        onReleaseCreated(created);
        setFile(null);
        setFileValidation(null);
        setVersionName('');
        setVersionCode('');
        setReleaseTitle('');
        setReleaseNotes('');
        setIsProcessing(false);
        setStatusMessage(null);
        setUploadProgress(null);
        setUploadStage('idle');
      }, 900);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      setIsProcessing(false);
      setUploadProgress(null);
      setStatusMessage(null);
      setUploadStage('idle');
    }
  };

  if (!isSuperAdmin) {
    return (
      <div className="bg-white border border-amber-200 rounded-2xl p-8 text-center shadow-xs">
        <Lock className="w-10 h-10 text-amber-500 mx-auto mb-3" />
        <h3 className="text-base font-bold text-slate-900">Super Admin Authorization Required</h3>
        <p className="text-xs text-slate-600 mt-1 max-w-md mx-auto leading-relaxed">
          Uploading, publishing, or activating FINVOYAGE Android APK builds is restricted strictly to verified Super Admin accounts to protect over-the-air distribution integrity.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
      <div className="mb-6">
        <h3 className="text-lg font-bold text-slate-900">Upload &amp; Publish New Android APK</h3>
        <p className="text-xs text-slate-500 mt-0.5">
          Uploads verified APK binary directly to Supabase Storage (<code className="font-mono">finvoyage-apk-releases</code>) and updates the live Android update API.
        </p>
      </div>

      {/* Safety Notice Banner */}
      <div className="mb-6 p-4 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 flex items-start gap-3">
        <Shield className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
        <div>
          <span className="font-bold">APK Version &amp; Binary Integrity Enforced:</span>
          <p className="mt-0.5 text-blue-800">
            Current highest active version code is{' '}
            <strong className="font-mono text-blue-950">{highestPublishedCode}</strong>. New version code must be at least{' '}
            <strong className="font-mono text-blue-950">{highestPublishedCode + 1}</strong> with a unique version name. Upload only production-signed APKs (never debug builds) signed with the existing <code className="font-mono">com.aistudio.finvoyage.bktix</code> release keystore. Binary presence in Supabase Storage is verified before publishing.
          </p>
        </div>
      </div>

      {errorMessage && (
        <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-xl flex items-start gap-3 text-xs text-red-800">
          <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div className="leading-relaxed font-medium break-words">{errorMessage}</div>
        </div>
      )}

      {statusMessage && (
        <div className="mb-6 p-4 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-3 text-xs text-emerald-800">
          {uploadStage === 'done' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <Loader2 className="w-4 h-4 text-emerald-600 animate-spin shrink-0" />
          )}
          <span className="font-medium">{statusMessage}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* 1. APK File Picker */}
        <div>
          <label className="block text-xs font-bold text-slate-800 mb-2">
            APK File (.apk) <span className="text-red-500">*</span>
          </label>
          <div
            onDragOver={e => e.preventDefault()}
            onDrop={e => {
              e.preventDefault();
              if (!isProcessing && e.dataTransfer.files && e.dataTransfer.files[0]) {
                handleFileSelect(e.dataTransfer.files[0]);
              }
            }}
            className="border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-xl p-6 text-center bg-slate-50/50 hover:bg-blue-50/30 transition-all cursor-pointer relative"
          >
            <input
              type="file"
              accept=".apk,application/vnd.android.package-archive"
              disabled={isProcessing}
              onChange={e => {
                if (e.target.files && e.target.files[0]) {
                  handleFileSelect(e.target.files[0]);
                }
              }}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
            />
            <div className="flex flex-col items-center justify-center pointer-events-none">
              <Upload className="w-8 h-8 text-blue-600 mb-2" />
              <p className="text-xs font-bold text-slate-800">
                {file ? file.name : 'Click to browse or drop signed FINVOYAGE APK here'}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                {file ? `${formatBytes(file.size)} · Ready for upload` : 'Supported: .apk up to 300 MB'}
              </p>
            </div>
          </div>

          {fileValidation && fileValidation.isValid && (
            <div className="mt-3 p-3 bg-slate-100 rounded-xl text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-700 flex items-center gap-1.5">
                  <FileCheck className="w-4 h-4 text-emerald-600" />
                  APK Header &amp; Digest Verified
                </span>
                <span className="font-mono text-slate-700 font-semibold">
                  {formatBytes(fileValidation.sizeBytes || 0)}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                <span className="font-semibold">SHA-256:</span>
                <span className="font-mono truncate select-all">{fileValidation.sha256}</span>
              </div>
              {fileValidation.binaryInspectionNote && (
                <p className="text-[11px] text-slate-500 leading-relaxed pt-1">
                  {fileValidation.binaryInspectionNote}
                </p>
              )}
            </div>
          )}
        </div>

        {/* 2. Version Name, Version Code, Release Title */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">
              Version Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              disabled={isProcessing}
              placeholder="e.g. 1.0.5"
              value={versionName}
              onChange={e => setVersionName(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
            />
            <span className="text-[11px] text-slate-400 mt-0.5 block">Example: 1.0.5</span>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">
              Version Code <span className="text-red-500">*</span>
            </label>
            <input
              type="number"
              required
              disabled={isProcessing}
              min={1}
              step={1}
              placeholder={`e.g. ${highestPublishedCode + 1}`}
              value={versionCode}
              onChange={e => setVersionCode(e.target.value ? parseInt(e.target.value, 10) : '')}
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
            />
            <span className="text-[11px] text-slate-400 mt-0.5 block">
              Must be strictly greater than {highestPublishedCode}.
            </span>
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-800 mb-1">
            Release Title <span className="text-red-500">*</span>
          </label>
          <input
            type="text"
            required
            disabled={isProcessing}
            placeholder="e.g. FINVOYAGE v1.0.5 – Fast Draw & Security Update"
            value={releaseTitle}
            onChange={e => setReleaseTitle(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
          />
          <span className="text-[11px] text-slate-400 mt-0.5 block">
            Shown in Android in-app update dialog and release portal header.
          </span>
        </div>

        {/* 3. Specifications */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">Target Android OS</label>
            <input
              type="text"
              disabled={isProcessing}
              value={minAndroid}
              onChange={e => setMinAndroid(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">CPU Architecture</label>
            <select
              disabled={isProcessing}
              value={architecture}
              onChange={e => setArchitecture(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="Universal (arm64-v8a, armeabi-v7a)">Universal (All Devices)</option>
              <option value="arm64-v8a (64-bit)">arm64-v8a (64-bit only)</option>
              <option value="armeabi-v7a (32-bit)">armeabi-v7a (32-bit only)</option>
              <option value="x86_64">x86_64</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">Package Name</label>
            <input
              type="text"
              readOnly
              value={packageName}
              className="w-full px-3 py-2 text-xs bg-slate-100 border border-slate-200 rounded-lg text-slate-600 font-mono cursor-not-allowed"
            />
          </div>
        </div>

        {/* 4. Release Notes / What's New */}
        <div>
          <label className="block text-xs font-bold text-slate-800 mb-1">
            Release Notes / What&apos;s New <span className="text-red-500">*</span>
          </label>
          <textarea
            rows={5}
            required
            disabled={isProcessing}
            placeholder="• Instant UPI deposit & payout status sync
• Performance and stability upgrades
• Security & Android 14/15 compatibility fixes"
            value={releaseNotes}
            onChange={e => setReleaseNotes(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
          />
        </div>

        {/* 5. Force Update (Yes/No) & Active Release (Yes/No) */}
        <div className="pt-4 border-t border-slate-200/80 grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
            <span className="block text-xs font-bold text-slate-800 mb-1">Force Update</span>
            <p className="text-[11px] text-slate-500 mb-2.5">
              Require Android users to install before continuing.
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => setIsMandatory(true)}
                className={`py-1.5 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
                  isMandatory
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                Yes (Forced)
              </button>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => setIsMandatory(false)}
                className={`py-1.5 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
                  !isMandatory
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                No (Optional)
              </button>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
            <span className="block text-xs font-bold text-slate-800 mb-1">Active Release</span>
            <p className="text-[11px] text-slate-500 mb-2.5">
              Expose this APK to Android update checks &amp; portal.
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => {
                  setIsPublished(true);
                  setIsLatest(true);
                }}
                className={`py-1.5 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
                  isPublished
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                Yes (Active)
              </button>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => {
                  setIsPublished(false);
                  setIsLatest(false);
                }}
                className={`py-1.5 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
                  !isPublished
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                No (Inactive)
              </button>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
            <span className="block text-xs font-bold text-slate-800 mb-1">Mark as Latest Active</span>
            <p className="text-[11px] text-slate-500 mb-2.5">
              Automatically becomes the primary target for Android updates.
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isProcessing || !isPublished}
                onClick={() => setIsLatest(true)}
                className={`py-1.5 text-xs font-bold rounded-lg border transition-colors cursor-pointer disabled:opacity-50 ${
                  isPublished && isLatest
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                Yes (Latest)
              </button>
              <button
                type="button"
                disabled={isProcessing || !isPublished}
                onClick={() => setIsLatest(false)}
                className={`py-1.5 text-xs font-bold rounded-lg border transition-colors cursor-pointer disabled:opacity-50 ${
                  !isPublished || !isLatest
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                No
              </button>
            </div>
          </div>
        </div>

        {/* Real Upload Progress Bar */}
        {uploadProgress && (
          <div className="p-4 bg-blue-50/60 border border-blue-200 rounded-xl space-y-2">
            <div className="flex justify-between text-xs text-slate-800 font-semibold">
              <span>
                {uploadStage === 'verifying'
                  ? 'Verifying APK in Supabase Storage...'
                  : uploadStage === 'saving'
                  ? 'Writing release metadata to PostgreSQL...'
                  : 'Uploading APK binary to Supabase Storage...'}
              </span>
              <span className="font-mono">
                {formatBytes(uploadProgress.loadedBytes)} / {formatBytes(uploadProgress.totalBytes)} ({uploadProgress.percent}%)
              </span>
            </div>
            <div className="w-full bg-blue-100 rounded-full h-2.5 overflow-hidden">
              <div
                className="bg-blue-600 h-2.5 rounded-full transition-all duration-150"
                style={{ width: `${uploadProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {/* Submit Button */}
        <button
          type="submit"
          disabled={isProcessing}
          className="w-full py-3 px-4 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs hover:shadow transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
        >
          {isProcessing ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Uploading &amp; Verifying APK...</span>
            </>
          ) : (
            <>
              <Upload className="w-4 h-4" />
              <span>{isPublished ? 'Upload & Activate APK Release' : 'Upload as Inactive Release'}</span>
            </>
          )}
        </button>
      </form>
    </div>
  );
};
