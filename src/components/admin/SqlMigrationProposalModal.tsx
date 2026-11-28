import React, { useState } from 'react';
import {
  FileCode,
  Copy,
  Check,
  X,
  ShieldCheck,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Database,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { ApkMigrationInspection } from '../../lib/sqlScripts';

interface SqlMigrationProposalModalProps {
  isOpen: boolean;
  onClose: () => void;
  sqlScript: string;
  inspection: ApkMigrationInspection | null;
  isInspecting: boolean;
  onReInspect: () => void;
}

export const SqlMigrationProposalModal: React.FC<SqlMigrationProposalModalProps> = ({
  isOpen,
  onClose,
  sqlScript,
  inspection,
  isInspecting,
  onReInspect,
}) => {
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(sqlScript);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback selection copy if clipboard permission blocked
      const textarea = document.createElement('textarea');
      textarea.value = sqlScript;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/65 backdrop-blur-sm animate-in fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sql-migration-modal-title"
    >
      <div className="bg-white rounded-2xl max-w-5xl w-full max-h-[92vh] flex flex-col border border-slate-200 shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="p-5 sm:p-6 border-b border-slate-200 flex items-start sm:items-center justify-between gap-4 bg-slate-50">
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <FileCode className="w-5 h-5" />
            </div>
            <div>
              <h3 id="sql-migration-modal-title" className="text-base font-extrabold text-slate-900">
                FINVOYAGE APK System — SQL Migration Proposal
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Review-only non-destructive SQL generated from your live Supabase schema &amp; Storage inspection. Never executed automatically.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopySql}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer shadow-xs"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-300" />
                  <span>Copied SQL!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy SQL</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200 transition-colors cursor-pointer"
              aria-label="Close SQL Migration Modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* Live Schema & Bucket Inspection Strip */}
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                <Database className="w-4 h-4 text-blue-600" />
                <span>Live Pre-Migration Audit</span>
              </div>
              <button
                type="button"
                onClick={onReInspect}
                disabled={isInspecting}
                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold text-blue-700 bg-white hover:bg-blue-50 border border-blue-200 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
              >
                {isInspecting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>{isInspecting ? 'Inspecting Supabase...' : 'Re-Inspect Live Schema'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="p-3 bg-white rounded-lg border border-slate-200">
                <span className="text-[11px] text-slate-500 block">public.app_releases</span>
                {inspection?.appReleasesStatus === 'exists' ? (
                  <span className="font-bold text-emerald-700 inline-flex items-center gap-1 mt-0.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Exists ({inspection.appReleasesColumns.length} cols)
                  </span>
                ) : (
                  <span className="font-bold text-rose-700 inline-flex items-center gap-1 mt-0.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Missing (Will Create)
                  </span>
                )}
              </div>

              <div className="p-3 bg-white rounded-lg border border-slate-200">
                <span className="text-[11px] text-slate-500 block">Bucket: finvoyage-apk-releases</span>
                {inspection?.bucketExists ? (
                  <span className="font-bold text-emerald-700 inline-flex items-center gap-1 mt-0.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Bucket Exists
                  </span>
                ) : (
                  <span className="font-bold text-amber-700 inline-flex items-center gap-1 mt-0.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Missing (Will Create)
                  </span>
                )}
              </div>

              <div className="p-3 bg-white rounded-lg border border-slate-200">
                <span className="text-[11px] text-slate-500 block">Super Admin RLS Helpers</span>
                {inspection?.isSuperAdminRpcExists ? (
                  <span className="font-bold text-emerald-700 inline-flex items-center gap-1 mt-0.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Active &amp; Detected
                  </span>
                ) : (
                  <span className="font-bold text-blue-700 inline-flex items-center gap-1 mt-0.5">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Included in SQL
                  </span>
                )}
              </div>

              <div className="p-3 bg-white rounded-lg border border-slate-200">
                <span className="text-[11px] text-slate-500 block">Existing Tables Preserved</span>
                <span className="font-bold text-slate-800 inline-flex items-center gap-1 mt-0.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  {inspection?.existingTables.length
                    ? `${inspection.existingTables.length} tables untouched`
                    : '100% Non-Destructive'}
                </span>
              </div>
            </div>

            {inspection?.existingTables && inspection.existingTables.length > 0 && (
              <p className="text-[11px] text-slate-600">
                <strong className="text-slate-800">Detected production objects (untouched):</strong>{' '}
                <span className="font-mono">{inspection.existingTables.map(t => `public.${t}`).join(', ')}</span>
              </p>
            )}
          </div>

          {/* Manual Execution Instructions */}
          <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-xl text-xs space-y-2 text-blue-950">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-blue-900">
                How to Run Manually in Supabase SQL Editor (Required Step)
              </span>
              <a
                href="https://supabase.com/dashboard"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-900 font-bold underline"
              >
                <span>Open Supabase Dashboard</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <ol className="list-decimal pl-4 space-y-1 text-blue-900 leading-relaxed">
              <li>
                Click <strong>Copy SQL</strong> above to copy the complete non-destructive migration script.
              </li>
              <li>
                Open your existing FINVOYAGE production project in <strong>Supabase Dashboard &rarr; SQL Editor &rarr; New Query</strong>.
              </li>
              <li>
                Paste the SQL and click <strong>Run</strong>. Existing users, bookings, winners, deposits, and wallets remain untouched.
              </li>
              <li>
                Return here and click the <strong>Refresh</strong> button in APK Release Management to confirm <code className="font-mono font-bold">Bucket Ready</code> and <code className="font-mono font-bold">public.app_releases</code> connected.
              </li>
            </ol>
          </div>

          {/* Readable SQL Code Block */}
          <div className="rounded-xl overflow-hidden border border-slate-800 bg-slate-950">
            <div className="px-4 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-xs text-slate-300">
              <span className="font-mono font-semibold">
                finvoyage_apk_migration_proposal.sql
              </span>
              <button
                type="button"
                onClick={handleCopySql}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded text-[11px] font-bold transition-colors cursor-pointer"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? 'Copied!' : 'Copy SQL'}</span>
              </button>
            </div>
            <pre className="p-4 text-slate-100 text-[11px] sm:text-xs font-mono overflow-x-auto max-h-[420px] leading-relaxed select-all">
              {sqlScript}
            </pre>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              <strong>Zero Auto-Execution:</strong> Website only generates and displays this SQL for Super Admin manual review.
            </span>
          </div>
          <div className="flex items-center gap-2 self-end sm:self-auto">
            <button
              type="button"
              onClick={handleCopySql}
              className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold transition-colors cursor-pointer"
            >
              {copied ? 'Copied SQL!' : 'Copy SQL'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-lg font-bold transition-colors cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
