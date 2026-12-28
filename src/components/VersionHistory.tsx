import React, { useState } from 'react';
import { History, Download, ChevronDown, Copy, Check, Search, HardDrive, Calendar } from 'lucide-react';
import { AppRelease } from '../types/release';
import { formatBytes, formatDate, triggerAndroidFriendlyDownload } from '../lib/apkUtils';
import { recordApkDownload } from '../lib/releasesService';

interface VersionHistoryProps {
  releases: AppRelease[];
}

export const VersionHistory: React.FC<VersionHistoryProps> = ({ releases }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Filter ONLY published releases for the official Android package (never expose drafts)
  const publishedReleases = releases.filter(
    r => r.is_published && r.package_name === 'com.aistudio.finvoyage.bktix'
  );

  const filtered = publishedReleases.filter(r => {
    const q = searchTerm.toLowerCase();
    return (
      r.version_name.toLowerCase().includes(q) ||
      (r.release_title || '').toLowerCase().includes(q) ||
      String(r.version_code).includes(q) ||
      r.release_notes.toLowerCase().includes(q)
    );
  });

  const handleCopyHash = (id: string, hash: string) => {
    navigator.clipboard?.writeText(hash).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleDownload = (release: AppRelease) => {
    recordApkDownload(release.id).catch(console.warn);
    triggerAndroidFriendlyDownload(
      release.apk_download_url,
      release.apk_file_name || `finvoyage-v${release.version_name}.apk`
    );
  };

  return (
    <section id="history" className="py-16 bg-white border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-blue-600 uppercase tracking-wider mb-1">
              <History className="w-4 h-4" />
              <span>Changelog Archive</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              Previous Releases & History
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Access previous stable FINVOYAGE APK builds for testing or rollback purposes.
            </p>
          </div>

          {/* Search filter */}
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search version (e.g. 2.0.0)..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
            />
          </div>
        </div>

        {/* Releases List */}
        {filtered.length === 0 ? (
          <div className="text-center py-12 bg-slate-50 rounded-2xl border border-dashed border-slate-300">
            <p className="text-sm text-slate-500">No published releases match your query.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {filtered.map(release => {
              const isExpanded = expandedId === release.id;
              const formattedDate = formatDate(release.created_at);
              const formattedSize = formatBytes(release.file_size_bytes);

              return (
                <div
                  key={release.id}
                  className="bg-white border border-slate-200 rounded-xl overflow-hidden hover:border-slate-300 transition-colors shadow-xs"
                >
                  <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    {/* Release Identity */}
                    <div className="flex items-start gap-4">
                      <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center font-bold text-xs font-mono shrink-0">
                        v{(release.version_name || '0').split('.')[0]}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-bold text-slate-900">
                            {release.release_title?.trim() || `FINVOYAGE v${release.version_name}`}
                          </h3>
                          {release.is_latest && (
                            <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded">
                              Latest
                            </span>
                          )}
                          {release.is_mandatory && (
                            <span className="text-[11px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded">
                              Mandatory
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 text-xs text-slate-500 mt-1">
                          <span className="font-mono">Code {release.version_code}</span>
                          <span aria-hidden="true">·</span>
                          <span className="flex items-center gap-1">
                            <Calendar className="w-3 h-3" />
                            {formattedDate}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="flex items-center gap-1 font-mono">
                            <HardDrive className="w-3 h-3" />
                            {formattedSize}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-2 self-end sm:self-auto">
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : release.id)}
                        className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                      >
                        <span>Notes</span>
                        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDownload(release)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download APK</span>
                      </button>
                    </div>
                  </div>

                  {/* Expanded Release Notes and SHA-256 */}
                  {isExpanded && (
                    <div className="px-5 pb-5 pt-3 bg-slate-50 border-t border-slate-100 text-xs">
                      <h4 className="font-bold text-slate-700 mb-2">Release Notes:</h4>
                      <div className="text-slate-600 whitespace-pre-line leading-relaxed mb-4 pl-1">
                        {release.release_notes || 'No release notes provided.'}
                      </div>

                      <div className="pt-3 border-t border-slate-200/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-slate-500">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-semibold text-slate-700">SHA-256:</span>
                          <code className="font-mono text-slate-600 truncate">{release.sha256_checksum}</code>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopyHash(release.id, release.sha256_checksum)}
                          className="self-end sm:self-auto font-medium text-blue-600 hover:text-blue-800 flex items-center gap-1 cursor-pointer"
                        >
                          {copiedId === release.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              <span>Copied Hash</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copy Checksum</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
