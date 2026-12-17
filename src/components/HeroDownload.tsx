import React, { useState } from 'react';
import {
  Download,
  QrCode,
  ShieldCheck,
  Check,
  Copy,
  Calendar,
  HardDrive,
  Cpu,
  Layers,
  Sparkles,
  WifiOff,
  AlertTriangle,
} from 'lucide-react';
import { AppRelease } from '../types/release';
import {
  formatBytes,
  formatDate,
  getAndroidDownloadUrl,
  triggerAndroidFriendlyDownload,
} from '../lib/apkUtils';
import { isNetworkOnline } from '../lib/supabase';
import { recordApkDownload } from '../lib/releasesService';
import { QrCodeModal } from './QrCodeModal';
import finvoyageHeroPreview from '../assets/images/finvoyage_hero_preview_1793988190957.jpg';
import finvoyageLogo from '../assets/images/finvoyage_logo_1793988190637.jpg';

interface HeroDownloadProps {
  release: AppRelease | null;
  errorMessage?: string | null;
  onScrollToInstall: () => void;
  onScrollToVerify: () => void;
}

export const HeroDownload: React.FC<HeroDownloadProps> = ({
  release,
  errorMessage = null,
  onScrollToInstall,
  onScrollToVerify,
}) => {
  const [copiedHash, setCopiedHash] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [isInitiatingDownload, setIsInitiatingDownload] = useState(false);
  const [downloadSuccess, setDownloadSuccess] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const handleCopySha256 = () => {
    if (!release) return;
    navigator.clipboard?.writeText(release.sha256_checksum).catch(() => {});
    setCopiedHash(true);
    setTimeout(() => setCopiedHash(false), 2000);
  };

  const handleDownload = () => {
    if (!release || isInitiatingDownload) return;
    if (!isNetworkOnline()) {
      setDownloadError('Offline: Active internet connection required to download FINVOYAGE APK.');
      return;
    }
    setDownloadError(null);
    setIsInitiatingDownload(true);

    // Trigger Android-friendly download immediately inside user gesture so mobile browsers never block it
    triggerAndroidFriendlyDownload(
      release.apk_download_url,
      release.apk_file_name || `finvoyage-v${release.version_name}.apk`
    );

    recordApkDownload(release.id).catch(e => {
      console.warn('Failed recording download count:', e);
    });

    setDownloadSuccess(true);
    setIsInitiatingDownload(false);
    setTimeout(() => setDownloadSuccess(false), 5000);
  };

  if (!release) {
    return (
      <section id="overview" className="py-20 bg-gradient-to-b from-blue-50/60 to-white text-center">
        <div className="max-w-xl mx-auto px-4">
          {errorMessage ? (
            <div className="p-5 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 inline-flex items-start gap-3 text-left">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold block text-sm mb-1">APK Feed Temporarily Unavailable</span>
                <span className="text-amber-800">{errorMessage}</span>
              </div>
            </div>
          ) : (
            <p className="text-slate-500">No published FINVOYAGE APK releases currently available.</p>
          )}
        </div>
      </section>
    );
  }

  const formattedSize = formatBytes(release.file_size_bytes);
  const formattedDate = formatDate(release.created_at);

  return (
    <section id="overview" className="relative pt-10 pb-16 lg:pt-16 lg:pb-24 overflow-hidden bg-gradient-to-b from-blue-50/50 via-slate-50/30 to-white">
      {/* Background Decorative Gradient Orbs */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[1000px] h-[500px] bg-gradient-to-tr from-blue-200/20 to-sky-300/20 blur-3xl -z-10 rounded-full pointer-events-none" />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-8 items-center">
          {/* Left Column: APK Details & Primary CTA */}
          <div className="lg:col-span-7 flex flex-col justify-center">
            {/* Unboxed Metadata Header (Design Principle §1.A) */}
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500 mb-4">
              <span className="text-blue-700 font-semibold uppercase tracking-wider">Official Android Release</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-700 font-semibold">v{release.version_name}</span>
              <span aria-hidden="true">·</span>
              <span>Code {release.version_code}</span>
              <span aria-hidden="true">·</span>
              <span>{formattedDate}</span>
              {release.is_mandatory && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-rose-600 font-semibold uppercase tracking-wider bg-rose-50 px-2 py-0.5 rounded text-[10px]">
                    Mandatory Update
                  </span>
                </>
              )}
            </div>

            {/* Headline with text-wrap: balance */}
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold tracking-tight text-slate-900 leading-[1.15] text-balance">
              {release.release_title?.trim() || 'Take Charge of Your Financial Voyage on Android'}
            </h1>

            <p className="mt-4 text-base sm:text-lg text-slate-600 leading-relaxed max-w-2xl">
              Download the official FINVOYAGE APK directly to your phone. Experience seamless multi-wallet management, fast expense intelligence, and verified bank-grade privacy.
            </p>

            {/* Release Specifications Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-4 my-6 border-y border-slate-200 text-xs">
              <div className="flex flex-col">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5 text-blue-600" />
                  File Size
                </span>
                <span className="text-sm font-semibold text-slate-900 font-mono mt-0.5 tabular-nums">
                  {formattedSize}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-blue-600" />
                  Released
                </span>
                <span className="text-sm font-semibold text-slate-900 mt-0.5">
                  {formattedDate}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-blue-600" />
                  Architecture
                </span>
                <span className="text-sm font-semibold text-slate-900 mt-0.5 truncate" title={release.architecture}>
                  {(release.architecture || 'Universal').split(' ')[0]}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-blue-600" />
                  Target OS
                </span>
                <span className="text-sm font-semibold text-slate-900 mt-0.5 truncate" title={release.min_android_version}>
                  Android 8.0+
                </span>
              </div>
            </div>

            {/* Primary Action Buttons */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <button
                type="button"
                onClick={handleDownload}
                disabled={isInitiatingDownload}
                className="relative overflow-hidden flex-1 sm:flex-initial inline-flex items-center justify-center gap-3 px-8 py-4 text-base font-bold text-white bg-blue-600 hover:bg-blue-700 active:bg-blue-800 rounded-xl shadow-lg shadow-blue-500/25 hover:shadow-blue-500/35 transition-all transform hover:-translate-y-0.5 cursor-pointer disabled:cursor-not-allowed"
              >
                <Download className="w-5 h-5" />
                <span>Download APK ({formattedSize})</span>
              </button>

              <button
                type="button"
                onClick={() => setShowQrModal(true)}
                className="inline-flex items-center justify-center gap-2 px-5 py-4 text-sm font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl shadow-xs transition-colors cursor-pointer"
                title="Scan QR Code to download directly on your Android phone"
              >
                <QrCode className="w-4 h-4 text-blue-600" />
                <span>Scan for Phone</span>
              </button>
            </div>

            {/* Download Error / Success Banner */}
            {downloadError && (
              <div className="mt-4 p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-2 text-xs text-rose-800 font-semibold">
                <WifiOff className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{downloadError}</span>
              </div>
            )}

            {downloadSuccess && (
              <div className="mt-4 p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between text-xs text-emerald-800 animate-in fade-in">
                <div className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    <strong>APK download initiated!</strong> Check your browser downloads folder to install.
                  </span>
                </div>
                <button
                  onClick={onScrollToInstall}
                  className="font-bold underline text-emerald-900 hover:text-emerald-700 ml-2 whitespace-nowrap cursor-pointer"
                >
                  View Install Steps →
                </button>
              </div>
            )}

            {/* Checksum & Trust Strip */}
            <div className="mt-6 p-3.5 bg-slate-100/80 rounded-xl border border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-slate-700 min-w-0">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="font-semibold shrink-0">SHA-256:</span>
                <span className="font-mono text-slate-600 truncate max-w-[200px] sm:max-w-[280px]">
                  {release.sha256_checksum}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                <button
                  type="button"
                  onClick={handleCopySha256}
                  className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-slate-700 hover:text-blue-600 hover:bg-white rounded transition-colors cursor-pointer"
                >
                  {copiedHash ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Hash</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={onScrollToVerify}
                  className="text-blue-600 hover:text-blue-700 hover:underline font-medium cursor-pointer"
                >
                  Verify Integrity
                </button>
              </div>
            </div>

            {/* Android Direct Sideload Notice */}
            <p className="mt-3 text-xs text-slate-500 leading-normal flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-blue-500 shrink-0" />
              <span>
                Direct APK sideload build. When prompted by Android, tap <strong>"Download anyway"</strong> and allow installation from this source.
              </span>
            </p>
          </div>

          {/* Right Column: High Fidelity App Mockup Showcase */}
          <div className="lg:col-span-5 flex justify-center">
            <div className="relative w-full max-w-md">
              <div className="relative rounded-3xl overflow-hidden shadow-2xl border-4 border-white bg-slate-900 group">
                <img
                  src={finvoyageHeroPreview}
                  alt="FINVOYAGE Android Mobile App Interface"
                  referrerPolicy="no-referrer"
                  className="w-full h-auto object-cover transform group-hover:scale-102 transition-transform duration-500"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-transparent to-transparent flex flex-col justify-end p-6 text-white">
                  <div className="flex items-center gap-3">
                    <img
                      src={finvoyageLogo}
                      alt="Logo"
                      className="w-10 h-10 rounded-xl shadow-md"
                    />
                    <div>
                      <h4 className="font-bold text-base leading-tight">FINVOYAGE for Android</h4>
                      <p className="text-xs text-blue-200">v{release.version_name} · Package: {release.package_name}</p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Floating Verified Badge */}
              <div className="absolute -bottom-4 -left-4 bg-white/95 backdrop-blur-md border border-slate-200/80 rounded-2xl p-3 shadow-lg flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-xs font-bold text-slate-900">Signed Official Build</p>
                  <p className="text-[11px] text-slate-500">Zero Malware · Scanned Safe</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* QR Code Scanning Modal */}
      <QrCodeModal
        isOpen={showQrModal}
        onClose={() => setShowQrModal(false)}
        downloadUrl={getAndroidDownloadUrl(release.apk_download_url, release.apk_file_name)}
        versionName={release.version_name}
      />
    </section>
  );
};
