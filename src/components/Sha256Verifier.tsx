import React, { useState } from 'react';
import { ShieldCheck, ShieldAlert, Upload, CheckCircle2, FileCheck, Loader2 } from 'lucide-react';
import { AppRelease } from '../types/release';
import { calculateSha256, formatBytes } from '../lib/apkUtils';
import { OFFICIAL_WEBSITE_HOST } from '../lib/finvoyageDomainHelpers';

interface Sha256VerifierProps {
  latestRelease: AppRelease | null;
  allReleases: AppRelease[];
}

export const Sha256Verifier: React.FC<Sha256VerifierProps> = ({ latestRelease, allReleases }) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isHashing, setIsHashing] = useState(false);
  const [calculatedHash, setCalculatedHash] = useState<string | null>(null);
  const [matchResult, setMatchResult] = useState<{
    matched: boolean;
    matchedRelease?: AppRelease;
  } | null>(null);

  const handleFileChange = async (file: File) => {
    setSelectedFile(file);
    setIsHashing(true);
    setMatchResult(null);

    try {
      const hash = await calculateSha256(file);
      setCalculatedHash(hash);

      // Check if hash matches any published release for the official package
      const matched = allReleases.find(
        r =>
          r.is_published &&
          r.package_name === 'com.aistudio.finvoyage.bktix' &&
          r.sha256_checksum.toLowerCase() === hash.toLowerCase()
      );

      setMatchResult({
        matched: Boolean(matched),
        matchedRelease: matched,
      });
    } catch (err) {
      console.error('Failed to hash file:', err);
    } finally {
      setIsHashing(false);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileChange(e.dataTransfer.files[0]);
    }
  };

  return (
    <section id="verify" className="py-16 bg-slate-50 border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="max-w-3xl mx-auto">
          {/* Section Header */}
          <div className="text-center mb-8">
            <div className="flex items-center justify-center gap-2 text-xs font-semibold text-blue-600 uppercase tracking-wider mb-1">
              <ShieldCheck className="w-4 h-4" />
              <span>Integrity Verification</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              Verify Downloaded APK Checksum
            </h2>
            <p className="mt-2 text-sm text-slate-500">
              Ensure your downloaded APK is 100% authentic, signed, and untampered by checking its SHA-256 fingerprint client-side.
            </p>
          </div>

          {/* Interactive Verifier Box */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
            {/* Drag & Drop Area */}
            <div
              onDragOver={e => e.preventDefault()}
              onDrop={onDrop}
              className="border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-xl p-8 text-center bg-slate-50/50 hover:bg-blue-50/20 transition-all cursor-pointer relative"
            >
              <input
                type="file"
                accept=".apk,application/vnd.android.package-archive"
                onChange={e => {
                  if (e.target.files && e.target.files[0]) {
                    handleFileChange(e.target.files[0]);
                  }
                }}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
              <div className="flex flex-col items-center justify-center gap-2 pointer-events-none">
                <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mb-1">
                  <Upload className="w-6 h-6" />
                </div>
                <p className="text-sm font-semibold text-slate-900">
                  Select or drag & drop your downloaded <code className="font-mono text-blue-600">.apk</code> file here
                </p>
                <p className="text-xs text-slate-500">
                  Computed locally in your browser using the Web Crypto API. Your file is never uploaded to any server.
                </p>
              </div>
            </div>

            {/* Hashing In Progress */}
            {isHashing && (
              <div className="mt-6 p-4 bg-slate-50 rounded-xl flex items-center justify-center gap-3 text-sm text-slate-600">
                <Loader2 className="w-5 h-5 text-blue-600 animate-spin" />
                <span>Computing SHA-256 cryptographic checksum...</span>
              </div>
            )}

            {/* Match Results */}
            {!isHashing && calculatedHash && selectedFile && (
              <div className="mt-6 space-y-4">
                <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 text-xs">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="font-semibold text-slate-700 flex items-center gap-1.5">
                      <FileCheck className="w-4 h-4 text-blue-600" />
                      {selectedFile.name}
                    </span>
                    <span className="font-mono text-slate-500">{formatBytes(selectedFile.size)}</span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-600 bg-white p-2.5 rounded border border-slate-200 break-all select-all">
                    {calculatedHash}
                  </div>
                </div>

                {matchResult?.matched ? (
                  <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-3">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-sm font-bold text-emerald-900">
                        Cryptographically Verified Official Build
                      </h4>
                      <p className="text-xs text-emerald-800 mt-1">
                        The SHA-256 checksum matches official published release{' '}
                        <strong>FINVOYAGE v{matchResult.matchedRelease?.version_name}</strong> (Code{' '}
                        {matchResult.matchedRelease?.version_code}). The APK file is 100% genuine and safe to install.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-3">
                    <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-sm font-bold text-amber-900">
                        Checksum Did Not Match Published Releases
                      </h4>
                      <p className="text-xs text-amber-800 mt-1">
                        The calculated checksum does not match any official published FINVOYAGE release. Please ensure you downloaded the APK directly from <code>{OFFICIAL_WEBSITE_HOST}</code>.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Reference latest published checksum */}
            {latestRelease && (
              <div className="mt-6 pt-6 border-t border-slate-200/80 text-xs">
                <div className="flex items-center justify-between text-slate-500 mb-1.5">
                  <span className="font-semibold text-slate-700">
                    Latest Published Release (v{latestRelease.version_name}) Expected Hash:
                  </span>
                  <span className="font-mono text-slate-400">SHA-256</span>
                </div>
                <div className="font-mono text-[11px] text-slate-600 bg-slate-50 p-2.5 rounded border border-slate-200 break-all select-all">
                  {latestRelease.sha256_checksum}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
