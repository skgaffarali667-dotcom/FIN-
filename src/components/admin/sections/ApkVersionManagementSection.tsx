import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Upload,
  History,
  Smartphone,
  AlertTriangle,
  FileCode,
  CheckCircle2,
  RefreshCw,
  Copy,
  Check,
  Radio,
  Lock,
  Maximize2,
  Database,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { AndroidLatestReleasePayload, AppRelease } from '../../../types/release';
import { ReleasesManagerTable } from '../ReleasesManagerTable';
import { UploadReleaseForm } from '../UploadReleaseForm';
import { SqlMigrationProposalModal } from '../SqlMigrationProposalModal';
import { checkStorageBucketExists, getSupabaseConfig } from '../../../lib/supabase';
import {
  ApkMigrationInspection,
  buildApkMigrationProposalSql,
} from '../../../lib/sqlScripts';
import {
  fetchLatestAndroidReleaseApiPreview,
  inspectApkMigrationState,
} from '../../../lib/releasesService';

interface ApkVersionManagementSectionProps {
  releases: AppRelease[];
  releasesError?: string | null;
  onRefreshReleases: () => void;
  initialTab?: 'history' | 'upload';
  isSuperAdmin?: boolean;
}

export const ApkVersionManagementSection: React.FC<ApkVersionManagementSectionProps> = ({
  releases,
  releasesError,
  onRefreshReleases,
  initialTab = 'history',
  isSuperAdmin = false,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'history' | 'upload' | 'android_code' | 'migration'>(
    initialTab
  );

  useEffect(() => {
    setActiveSubTab(initialTab);
  }, [initialTab]);
  const [bucketStatus, setBucketStatus] = useState<{
    checked: boolean;
    exists: boolean;
    bucketsFound: string[];
    error?: string;
  }>({ checked: false, exists: false, bucketsFound: [] });
  const [copiedSql, setCopiedSql] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState<string | null>(null);

  // Live SQL Migration Inspection & Modal state
  const [inspection, setInspection] = useState<ApkMigrationInspection | null>(null);
  const [isInspecting, setIsInspecting] = useState(false);
  const [isSqlModalOpen, setIsSqlModalOpen] = useState(false);
  const migrationPanelRef = useRef<HTMLDivElement | null>(null);

  // Live Android Update API Preview State
  const [apiPreview, setApiPreview] = useState<{
    loading: boolean;
    payload: AndroidLatestReleasePayload | null;
    source: 'rpc' | 'view' | 'table' | 'none';
    endpoints: { rpc: string; view: string; rest: string };
    error?: string;
  }>({
    loading: false,
    payload: null,
    source: 'none',
    endpoints: { rpc: '', view: '', rest: '' },
  });

  const checkBucket = async () => {
    try {
      const res = await checkStorageBucketExists('finvoyage-apk-releases');
      setBucketStatus({
        checked: true,
        exists: res.exists,
        bucketsFound: res.bucketsFound,
        error: res.error,
      });
    } catch (e: unknown) {
      setBucketStatus({
        checked: true,
        exists: false,
        bucketsFound: [],
        error: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const runLiveInspection = async () => {
    setIsInspecting(true);
    try {
      const result = await inspectApkMigrationState();
      setInspection(result);
    } catch (err: unknown) {
      console.warn('Live APK schema inspection warning:', err);
    } finally {
      setIsInspecting(false);
    }
  };

  const loadAndroidApiPreview = async () => {
    setApiPreview(prev => ({ ...prev, loading: true }));
    try {
      const res = await fetchLatestAndroidReleaseApiPreview();
      setApiPreview({
        loading: false,
        payload: res.payload,
        source: res.source,
        endpoints: res.endpoints,
        error: res.error,
      });
    } catch (e: unknown) {
      setApiPreview(prev => ({
        ...prev,
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      }));
    }
  };

  useEffect(() => {
    checkBucket();
    loadAndroidApiPreview();
    runLiveInspection();
  }, [releases]);

  const generatedMigrationSql = useMemo(
    () => buildApkMigrationProposalSql(inspection),
    [inspection]
  );

  // Unified handler for BOTH "Review SQL Migration" buttons -> opens working SQL proposal modal + selects tab
  const handleOpenSqlProposal = (openModal = true) => {
    setActiveSubTab('migration');
    if (openModal) {
      setIsSqlModalOpen(true);
    } else {
      window.setTimeout(() => {
        migrationPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
    runLiveInspection();
  };

  // Compute real release statistics
  const activeReleases = releases.filter(r => r.is_published);
  const inactiveReleases = releases.filter(r => !r.is_published);
  const latestRelease = releases.find(r => r.is_latest && r.is_published) || activeReleases[0];
  const totalDownloads = releases.reduce((sum, r) => sum + (r.download_count || 0), 0);

  const handleCopyMigration = async () => {
    try {
      await navigator.clipboard.writeText(generatedMigrationSql);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2500);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = generatedMigrationSql;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2500);
    }
  };

  const handleCopyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(textarea);
      }
    }
    setCopiedEndpoint(key);
    setTimeout(() => setCopiedEndpoint(null), 2000);
  };

  const sbConfig = getSupabaseConfig();
  const baseUrl = sbConfig.url || 'https://YOUR_PROJECT_ID.supabase.co';
  const anonKeyPreview = sbConfig.anonKey
    ? `${sbConfig.anonKey.slice(0, 14)}...${sbConfig.anonKey.slice(-8)}`
    : 'NOT CONFIGURED';

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-xs font-bold text-blue-600 uppercase tracking-wider">
                APK Release &amp; Update System
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="text-xs font-mono text-slate-500">
                com.aistudio.finvoyage.bktix
              </span>
            </div>
            <h2 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
              APK Release Management
            </h2>
            <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-relaxed">
              Upload verified Android APK binaries to Supabase Storage (<code className="font-mono text-slate-700 font-bold">finvoyage-apk-releases</code>), publish active releases to <code className="font-mono text-blue-700">finvoyage.xyz</code>, and serve live update checks to your Android app.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {isSuperAdmin ? (
              <button
                type="button"
                onClick={() => setActiveSubTab('upload')}
                className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold rounded-xl shadow-xs transition-colors cursor-pointer ${
                  activeSubTab === 'upload'
                    ? 'bg-blue-700 text-white'
                    : 'bg-blue-600 hover:bg-blue-700 text-white'
                }`}
              >
                <Upload className="w-4 h-4" />
                <span>Upload New APK</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-amber-50 text-amber-800 border border-amber-200">
                <Lock className="w-3.5 h-3.5" />
                <span>Super Admin Upload Only</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                onRefreshReleases();
                checkBucket();
                loadAndroidApiPreview();
                runLiveInspection();
              }}
              className="p-2.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
              title="Refresh Releases & Check Bucket"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 4 Summary Stat Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-6 pt-6 border-t border-slate-100">
          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200/80">
            <span className="text-xs text-slate-500 block mb-0.5 font-medium">Active Releases</span>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900 font-mono">{activeReleases.length}</span>
              <span className="text-[11px] text-slate-400 font-sans">({inactiveReleases.length} inactive)</span>
            </div>
          </div>

          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200/80">
            <span className="text-xs text-slate-500 block mb-0.5 font-medium">Latest Active Build</span>
            <div className="flex items-baseline gap-1.5">
              <span className="text-lg font-black text-blue-600 font-mono">
                {latestRelease ? `v${latestRelease.version_name}` : 'None'}
              </span>
              {latestRelease && (
                <span className="text-[11px] text-slate-500 font-mono">
                  (Code {latestRelease.version_code})
                </span>
              )}
            </div>
          </div>

          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200/80">
            <span className="text-xs text-slate-500 block mb-0.5 font-medium">Total Downloads</span>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-black text-emerald-600 font-mono tabular-nums">
                {totalDownloads.toLocaleString()}
              </span>
              <span className="text-[11px] text-slate-400">verified</span>
            </div>
          </div>

          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200/80">
            <span className="text-xs text-slate-500 block mb-0.5 font-medium">Storage Bucket Status</span>
            <div className="flex items-center gap-1.5 mt-1">
              {bucketStatus.exists ? (
                <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  Bucket Ready
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                  Bucket Pending SQL
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Real Database Query Error Banner (Button 1 -> Opens SQL Proposal Interface) */}
        {releasesError && (
          <div className="mt-6 p-4 bg-rose-50 border border-rose-200 rounded-xl text-rose-900 text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold block">Database Error Loading Releases</span>
                <span className="text-rose-800">{releasesError}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleOpenSqlProposal(true)}
              className="px-3.5 py-2 text-xs font-bold text-rose-900 bg-rose-200/90 hover:bg-rose-300 rounded-lg transition-colors cursor-pointer shrink-0"
            >
              Review SQL Migration &rarr;
            </button>
          </div>
        )}

        {/* Database & Bucket Notice if unprovisioned (Button 2 -> Opens SAME SQL Proposal Interface) */}
        {!bucketStatus.exists && bucketStatus.checked && (
          <div className="mt-4 p-4 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold block">
                  Supabase Storage Bucket &amp; public.app_releases Migration Required
                </span>
                <span className="text-amber-800">
                  {bucketStatus.error
                    ? `Bucket check detail: ${bucketStatus.error}. `
                    : 'Missing bucket: finvoyage-apk-releases. '}
                  Run the non-destructive SQL migration script in your Supabase SQL Editor to create{' '}
                  <code className="font-mono">public.app_releases</code>, bucket{' '}
                  <code className="font-mono">finvoyage-apk-releases</code>, and Super Admin RLS policies.
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleOpenSqlProposal(true)}
              className="px-3.5 py-2 text-xs font-bold text-amber-950 bg-amber-200/90 hover:bg-amber-300 rounded-lg transition-colors cursor-pointer shrink-0"
            >
              Review SQL Migration &rarr;
            </button>
          </div>
        )}

        {/* Sub-Tab Navigation Bar */}
        <div className="flex items-center gap-2 mt-6 pt-4 border-t border-slate-100 overflow-x-auto text-xs font-semibold">
          <button
            type="button"
            onClick={() => setActiveSubTab('history')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              activeSubTab === 'history'
                ? 'bg-slate-900 text-white font-bold'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Version History &amp; Controls ({releases.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('upload')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              activeSubTab === 'upload'
                ? 'bg-slate-900 text-white font-bold'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Upload APK Binary</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('android_code')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              activeSubTab === 'android_code'
                ? 'bg-slate-900 text-white font-bold'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span>Android Update API &amp; Live Tester</span>
          </button>

          <button
            type="button"
            onClick={() => handleOpenSqlProposal(false)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              activeSubTab === 'migration'
                ? 'bg-slate-900 text-white font-bold'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <FileCode className="w-3.5 h-3.5" />
            <span>SQL Migration Proposal</span>
          </button>
        </div>
      </div>

      {/* Sub-Tab 1: Version History & Controls */}
      {activeSubTab === 'history' && (
        <ReleasesManagerTable
          releases={releases}
          onRefresh={onRefreshReleases}
          onSelectUploadTab={() => setActiveSubTab('upload')}
          isSuperAdmin={isSuperAdmin}
        />
      )}

      {/* Sub-Tab 2: Upload New APK Binary */}
      {activeSubTab === 'upload' && (
        <UploadReleaseForm
          existingReleases={releases}
          isSuperAdmin={isSuperAdmin}
          onReleaseCreated={() => {
            onRefreshReleases();
            loadAndroidApiPreview();
            setActiveSubTab('history');
          }}
        />
      )}

      {/* Sub-Tab 3: Android Update API & Live Endpoint Tester */}
      {activeSubTab === 'android_code' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Android Update API &amp; Live Endpoint Tester
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Live production Supabase endpoints connecting your Android app (<code className="font-mono font-bold text-blue-700">com.aistudio.finvoyage.bktix</code>) to <code className="font-mono">finvoyage.xyz</code>.
              </p>
            </div>
            <button
              type="button"
              onClick={loadAndroidApiPreview}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer self-start"
            >
              <Radio className="w-3.5 h-3.5 text-blue-600" />
              <span>{apiPreview.loading ? 'Checking API...' : 'Test Live Update API'}</span>
            </button>
          </div>

          {/* Configured Endpoints */}
          <div className="grid grid-cols-1 gap-3 text-xs">
            {[
              {
                key: 'rpc',
                label: '1. Primary Hardened RPC Endpoint (POST)',
                url: apiPreview.endpoints.rpc || `${baseUrl}/rest/v1/rpc/get_latest_apk_release`,
              },
              {
                key: 'view',
                label: '2. Latest Release View Endpoint (GET)',
                url: apiPreview.endpoints.view || `${baseUrl}/rest/v1/latest_apk_release?select=*&limit=1`,
              },
              {
                key: 'rest',
                label: '3. Direct Table Fallback Endpoint (GET)',
                url:
                  apiPreview.endpoints.rest ||
                  `${baseUrl}/rest/v1/app_releases?package_name=eq.com.aistudio.finvoyage.bktix&is_published=eq.true&order=is_latest.desc,version_code.desc&limit=1`,
              },
            ].map(ep => (
              <div
                key={ep.key}
                className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <span className="font-bold text-slate-800 block mb-0.5">{ep.label}</span>
                  <code className="font-mono text-[11px] text-blue-700 break-all">{ep.url}</code>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyText(ep.key, ep.url)}
                  className="shrink-0 p-2 text-slate-500 hover:text-blue-600 bg-white border border-slate-200 rounded-lg cursor-pointer"
                  title="Copy Endpoint URL"
                >
                  {copiedEndpoint === ep.key ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            ))}
          </div>

          {/* Live Response JSON Preview */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-800">
                Live Android Update Payload Response
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                Source: <strong className="text-blue-700">{apiPreview.source.toUpperCase()}</strong> · Key:{' '}
                {anonKeyPreview}
              </span>
            </div>

            {apiPreview.error && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800">
                API Check Error: {apiPreview.error}
              </div>
            )}

            <pre className="p-4 bg-slate-900 text-emerald-300 rounded-xl text-xs font-mono overflow-x-auto leading-relaxed">
              {apiPreview.payload
                ? JSON.stringify(apiPreview.payload, null, 2)
                : '// No active published APK release found in Supabase yet.'}
            </pre>
          </div>
        </div>
      )}

      {/* Sub-Tab 4: SQL Migration Proposal (Inline Code Editor + Modal Trigger) */}
      {activeSubTab === 'migration' && (
        <div
          id="sql-migration-proposal-panel"
          ref={migrationPanelRef}
          className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                SQL Migration Proposal: public.app_releases &amp; Storage Bucket
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Live-inspected, non-destructive SQL script for manual execution in Supabase SQL Editor. Never auto-executed.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={runLiveInspection}
                disabled={isInspecting}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
              >
                {isInspecting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>{isInspecting ? 'Inspecting...' : 'Re-Inspect Schema'}</span>
              </button>

              <button
                type="button"
                onClick={() => setIsSqlModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Open Modal</span>
              </button>

              <button
                type="button"
                onClick={handleCopyMigration}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer shadow-xs"
              >
                {copiedSql ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSql ? 'Copied SQL!' : 'Copy SQL'}</span>
              </button>
            </div>
          </div>

          {/* Live Schema & Bucket Detection Summary */}
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-2 text-slate-700">
            <div className="flex items-center gap-2 font-bold text-slate-900">
              <Database className="w-4 h-4 text-blue-600" />
              <span>Live Supabase Inspection &amp; Non-Destructive Guarantee:</span>
            </div>
            <ul className="list-disc pl-4 space-y-1 text-slate-600">
              <li>
                <strong>public.app_releases:</strong>{' '}
                {inspection?.appReleasesStatus === 'exists'
                  ? `Detected (${inspection.appReleasesColumns.length} columns) — adds only missing columns safely.`
                  : 'Missing from schema cache — will safely create table, indexes, and single-latest trigger.'}
              </li>
              <li>
                <strong>Storage Bucket (finvoyage-apk-releases):</strong>{' '}
                {inspection?.bucketExists
                  ? 'Detected — preserves existing objects and updates file size/MIME configuration.'
                  : 'Missing — will create bucket and Super Admin–only upload/update/delete policies.'}
              </li>
              <li>
                <strong>Preserved Production Tables:</strong>{' '}
                {inspection?.existingTables.length
                  ? `${inspection.existingTables.map(t => `public.${t}`).join(', ')} will NOT be dropped, reset, or altered.`
                  : 'public.users, public.fundora_bookings, public.fundora_winners, public.fundora_withdrawals, wallets, and payments are completely untouched.'}
              </li>
              <li>
                <strong>Security Enforcement:</strong> Only verified Super Admins (<code className="font-mono">public.is_super_admin()</code>) can upload, publish, update, or delete releases. Authenticated users and Android clients can only read published releases.
              </li>
            </ul>
          </div>

          {/* Manual Supabase SQL Editor Instructions */}
          <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-xl text-xs text-blue-950 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-blue-900">Manual Execution Steps in Supabase SQL Editor</span>
              <a
                href="https://supabase.com/dashboard"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-bold text-blue-700 hover:text-blue-900 underline"
              >
                <span>Open Supabase Dashboard</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <p className="text-blue-900">
              1. Click <strong>Copy SQL</strong> above &rarr; 2. Open <strong>Supabase Dashboard &gt; SQL Editor &gt; New Query</strong> &rarr; 3. Paste and click <strong>Run</strong> &rarr; 4. Return here and click <strong>Refresh</strong>.
            </p>
          </div>

          <div className="rounded-xl overflow-hidden border border-slate-800 bg-slate-950">
            <div className="px-4 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-xs text-slate-300">
              <span className="font-mono font-semibold">finvoyage_apk_migration_proposal.sql</span>
              <button
                type="button"
                onClick={handleCopyMigration}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded text-[11px] font-bold transition-colors cursor-pointer"
              >
                {copiedSql ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedSql ? 'Copied!' : 'Copy SQL'}</span>
              </button>
            </div>
            <pre className="p-4 text-slate-100 text-[11px] sm:text-xs font-mono overflow-x-auto leading-relaxed max-h-[460px] select-all">
              {generatedMigrationSql}
            </pre>
          </div>
        </div>
      )}

      {/* Fullscreen Readable SQL Migration Proposal Modal */}
      <SqlMigrationProposalModal
        isOpen={isSqlModalOpen}
        onClose={() => setIsSqlModalOpen(false)}
        sqlScript={generatedMigrationSql}
        inspection={inspection}
        isInspecting={isInspecting}
        onReInspect={runLiveInspection}
      />
    </div>
  );
};
