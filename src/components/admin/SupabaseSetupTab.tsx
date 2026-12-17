import React, { useState, useEffect, useMemo } from 'react';
import {
  Database,
  CheckCircle2,
  AlertTriangle,
  Copy,
  Check,
  RefreshCw,
  Shield,
  Activity,
  ChevronDown,
  ChevronUp,
  Smartphone,
  Server,
} from 'lucide-react';
import {
  CANONICAL_PROJECT_REF,
  CANONICAL_SUPABASE_URL,
  getProjectMismatchWarning,
  getSupabaseConfig,
  saveSupabaseConfig,
  clearSupabaseConfig,
  testSupabaseConnection,
  normalizeSupabaseUrl,
} from '../../lib/supabase';
import {
  BackendVerificationSuiteResult,
  runBackendConnectionDiagnostics,
} from '../../lib/connectionDiagnostics';
import {
  auditDatabaseSchema,
  DatabaseAuditReport,
  inspectFullSystemSchema,
} from '../../lib/finvoyageService';
import {
  FINVOYAGE_RLS_POLICIES_SCRIPT,
  buildMasterSystemMigrationSql,
  ANDROID_PRESENCE_KOTLIN_SNIPPET,
} from '../../lib/sqlScripts';
import { FullSchemaInspectionReport } from '../../types/finvoyage';

export const SupabaseSetupTab: React.FC = () => {
  const [config, setConfig] = useState(getSupabaseConfig());
  const [urlInput, setUrlInput] = useState(config.url);
  const [keyInput, setKeyInput] = useState(config.anonKey);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    connected: boolean;
    tableExists: boolean;
    bucketExists: boolean;
    message: string;
  } | null>(null);

  const [copiedMasterSql, setCopiedMasterSql] = useState(false);
  const [copiedRlsSql, setCopiedRlsSql] = useState(false);
  const [copiedKotlin, setCopiedKotlin] = useState(false);
  const [showKotlinSnippet, setShowKotlinSnippet] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  // Full Schema + Buckets + RPC Schema Inspector & Legacy Auditor
  const [fullReport, setFullReport] = useState<FullSchemaInspectionReport | null>(null);
  const [auditReport, setAuditReport] = useState<DatabaseAuditReport | null>(null);
  const [isAuditing, setIsAuditing] = useState(false);
  const [suiteResult, setSuiteResult] = useState<BackendVerificationSuiteResult | null>(null);
  const [isRunningSuite, setIsRunningSuite] = useState(false);

  const projectMismatchWarning = useMemo(() => getProjectMismatchWarning(urlInput || config.url), [urlInput, config.url]);

  useEffect(() => {
    runConnectionTest();
    runFullInspection();
    runVerificationSuite();
  }, []);

  const runConnectionTest = async () => {
    setIsTesting(true);
    const result = await testSupabaseConnection();
    setTestResult(result);
    setIsTesting(false);
  };

  const runVerificationSuite = async () => {
    setIsRunningSuite(true);
    try {
      const res = await runBackendConnectionDiagnostics();
      setSuiteResult(res);
    } catch (e) {
      console.warn('10-point diagnostics error:', e);
    } finally {
      setIsRunningSuite(false);
    }
  };

  const runFullInspection = async () => {
    setIsAuditing(true);
    try {
      const [sysRep, legacyRep] = await Promise.all([
        inspectFullSystemSchema(),
        auditDatabaseSchema(),
      ]);
      setFullReport(sysRep);
      setAuditReport(legacyRep);
    } catch (e) {
      console.warn('Schema inspection error:', e);
    } finally {
      setIsAuditing(false);
    }
  };

  const masterMigrationSql = useMemo(
    () => buildMasterSystemMigrationSql(fullReport),
    [fullReport]
  );

  const handleSaveCredentials = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = normalizeSupabaseUrl(urlInput);
    setUrlInput(cleanUrl);
    saveSupabaseConfig(cleanUrl, keyInput);
    setConfig(getSupabaseConfig());
    setSaveSuccess(true);
    setTimeout(() => setSaveSuccess(false), 2500);
    runConnectionTest();
    runFullInspection();
    runVerificationSuite();
  };

  const handleUseCanonicalUrl = () => {
    setUrlInput(CANONICAL_SUPABASE_URL);
    if (keyInput.trim()) {
      saveSupabaseConfig(CANONICAL_SUPABASE_URL, keyInput);
      setConfig(getSupabaseConfig());
      runConnectionTest();
      runFullInspection();
      runVerificationSuite();
    }
  };

  const handleClear = () => {
    clearSupabaseConfig();
    const resetCfg = getSupabaseConfig();
    setUrlInput(resetCfg.url);
    setKeyInput(resetCfg.anonKey);
    setConfig(resetCfg);
    setTestResult(null);
    setFullReport(null);
    setAuditReport(null);
    setSuiteResult(null);
  };

  const copyWithFallback = async (text: string, onDone: () => void) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        onDone();
        return;
      }
    } catch {
      // Fallback below
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      document.execCommand('copy');
      onDone();
    } finally {
      document.body.removeChild(ta);
    }
  };

  const handleCopyMasterSql = () => {
    void copyWithFallback(masterMigrationSql, () => {
      setCopiedMasterSql(true);
      setTimeout(() => setCopiedMasterSql(false), 2500);
    });
  };

  const handleCopyRlsSql = () => {
    void copyWithFallback(FINVOYAGE_RLS_POLICIES_SCRIPT, () => {
      setCopiedRlsSql(true);
      setTimeout(() => setCopiedRlsSql(false), 2500);
    });
  };

  const handleCopyKotlin = () => {
    void copyWithFallback(ANDROID_PRESENCE_KOTLIN_SNIPPET, () => {
      setCopiedKotlin(true);
      setTimeout(() => setCopiedKotlin(false), 2500);
    });
  };

  return (
    <div className="space-y-6">
      {/* Overview & Data Preservation Notice */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-900">
              Supabase Schema Inspector &amp; Master SQL Migration
            </h3>
            <p className="text-xs text-slate-500">
              Live system table audit, Storage bucket verification, atomic RPC status, and non-destructive SQL proposals.
            </p>
          </div>
        </div>

        <div className="mt-4 p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-start gap-3">
          <Shield className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Zero-Drop &amp; Production Preservation Guarantee:</span>
            <p className="mt-0.5 text-emerald-800">
              FINVOYAGE reads and writes your existing live production data in{' '}
              <code className="font-mono font-bold">public.users</code>,{' '}
              <code className="font-mono font-bold">public.fundora_bookings</code>,{' '}
              <code className="font-mono font-bold">public.fundora_winners</code>, and{' '}
              <code className="font-mono font-bold">public.app_releases</code> while preserving verified Merchant UPI{' '}
              <code className="font-mono font-bold">Q164166564@ybl</code>. SQL scripts below are review-only and never auto-executed.
            </p>
          </div>
        </div>
      </div>

      {/* Live System Requirements Inspector */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Activity className="w-4 h-4 text-blue-600" />
              <h4 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                {fullReport?.requirements.length || 22}-Table System Readiness &amp; Column Audit
              </h4>
            </div>
            <p className="text-xs text-slate-500">
              Real-time probe of required FINVOYAGE Central Admin tables (including FCM push &amp; APK release tables), missing columns, Storage buckets, and SECURITY DEFINER RPCs.
            </p>
          </div>

          <button
            onClick={runFullInspection}
            disabled={isAuditing}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer disabled:opacity-60 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isAuditing ? 'animate-spin' : ''}`} />
            <span>{isAuditing ? 'Inspecting Schema...' : 'Re-Inspect Live Schema'}</span>
          </button>
        </div>

        {fullReport ? (
          <div className="space-y-6">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-y border-slate-200 text-slate-500 uppercase tracking-wider font-semibold text-[11px]">
                  <tr>
                    <th className="py-2.5 px-3">Table</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Rows</th>
                    <th className="py-2.5 px-3">Purpose &amp; Column Gaps</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {fullReport.requirements.map(req => (
                    <tr key={req.table} className="hover:bg-slate-50/60">
                      <td className="py-3 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                        public.{req.table}
                      </td>
                      <td className="py-3 px-3">
                        {req.status === 'exists' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">
                            <CheckCircle2 className="w-3 h-3" />
                            Exists
                          </span>
                        ) : req.status === 'partial' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-50 px-2 py-0.5 rounded">
                            <AlertTriangle className="w-3 h-3" />
                            Partial
                          </span>
                        ) : req.status === 'rls_denied' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded">
                            <AlertTriangle className="w-3 h-3" />
                            RLS Blocked
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded">
                            Missing
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono font-bold text-slate-800 whitespace-nowrap">
                        {req.rowCount.toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-slate-600">
                        <span className="block">{req.purpose}</span>
                        {req.missingColumns.length > 0 && (
                          <span className="font-mono text-[10px] text-amber-700 block mt-0.5">
                            Missing columns: {req.missingColumns.join(', ')}
                          </span>
                        )}
                        {req.error && (
                          <span className="font-mono text-[10px] text-rose-600 block mt-0.5">{req.error}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Buckets & RPC Readiness Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-2">
                <span className="font-bold text-slate-900 flex items-center gap-1.5 uppercase tracking-wider text-[11px]">
                  <Server className="w-3.5 h-3.5 text-blue-600" />
                  Storage Buckets (APK, QR, Receipts, Support)
                </span>
                {['finvoyage-apk-releases', 'qr-codes', 'payment-proofs', 'support-attachments'].map(bucket => {
                  const exists = fullReport.existingBuckets.includes(bucket);
                  return (
                    <div key={bucket} className="flex items-center justify-between py-1 border-b border-slate-200/60 last:border-0">
                      <span className="font-mono text-slate-800">{bucket}</span>
                      <span
                        className={`text-[11px] font-bold ${
                          exists ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {exists ? 'Ready' : 'Pending SQL Migration'}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-2">
                <span className="font-bold text-slate-900 uppercase tracking-wider text-[11px] block">
                  Atomic &amp; RBAC RPC Readiness
                </span>
                {fullReport.rpcChecks.map(fn => (
                  <div key={fn.name} className="flex items-center justify-between py-1 border-b border-slate-200/60 last:border-0">
                    <span className="font-mono text-slate-800">{fn.name}</span>
                    <span
                      className={`text-[11px] font-bold ${
                        fn.exists ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {fn.note}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* OpenAPI Discovered Inventory */}
            {auditReport && auditReport.openApiDiscoveredTables.length > 0 && (
              <div className="p-4 bg-blue-50/60 border border-blue-200 rounded-xl text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-blue-900">
                    PostgREST OpenAPI Exposed Schema ({auditReport.openApiDiscoveredTables.length} tables in public)
                  </span>
                  <span className="text-[10px] font-mono text-blue-700">GET /rest/v1/</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {auditReport.openApiDiscoveredTables.map(tbl => (
                    <div key={tbl.name} className="p-2.5 bg-white rounded-lg border border-blue-100">
                      <span className="font-mono font-bold text-slate-900 block">public.{tbl.name}</span>
                      <span className="font-mono text-[10px] text-slate-500 break-all">
                        {tbl.columns.length > 0 ? tbl.columns.join(', ') : 'No columns exposed'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="py-8 text-center text-slate-400 text-xs">
            <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2" />
            <span>Inspecting Supabase database tables, buckets, and RPCs...</span>
          </div>
        )}
      </div>

      {/* Master Non-Destructive System SQL Migration */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div>
            <h4 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
              Master Non-Destructive SQL Migration Proposal (All Modules)
            </h4>
            <p className="text-xs text-slate-500 mt-0.5">
              Dynamically tailored to your inspection above. Adds missing tables, columns, atomic deposit/payout RPCs, buckets, and hardened RLS policies without altering existing data.
            </p>
          </div>

          <button
            onClick={handleCopyMasterSql}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            {copiedMasterSql ? (
              <>
                <Check className="w-4 h-4 text-emerald-600" />
                <span>Copied Master SQL!</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" />
                <span>Copy Master SQL</span>
              </>
            )}
          </button>
        </div>

        {/* 3 Step Instruction Guide */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4 text-xs">
          <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
            <span className="font-bold text-blue-600 block mb-1">Step 1: Open Supabase</span>
            <p className="text-slate-600 text-[11px]">
              Open your existing Supabase dashboard project ({fullReport?.projectRef || 'production'}) at{' '}
              <span className="font-mono text-slate-800">supabase.com</span>.
            </p>
          </div>
          <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
            <span className="font-bold text-blue-600 block mb-1">Step 2: SQL Editor</span>
            <p className="text-slate-600 text-[11px]">
              Open <strong>SQL Editor &rarr; New Query</strong> and paste the copied non-destructive SQL script.
            </p>
          </div>
          <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
            <span className="font-bold text-blue-600 block mb-1">Step 3: Review &amp; Run</span>
            <p className="text-slate-600 text-[11px]">
              Review statements and click <strong>Run</strong> (include <code className="font-mono">NOTIFY pgrst, &apos;reload schema&apos;;</code> if schema cache is stale), then click <strong>Re-Inspect Live Schema</strong> above to verify.
            </p>
          </div>
        </div>

        <pre className="p-4 bg-slate-900 text-slate-100 rounded-xl text-[11px] font-mono overflow-x-auto max-h-96 leading-relaxed">
          {masterMigrationSql}
        </pre>
      </div>

      {/* Collapsible Android Presence Sync Kotlin Snippet (Separate Repo Guide) */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
        <button
          type="button"
          onClick={() => setShowKotlinSnippet(v => !v)}
          className="w-full flex items-center justify-between text-left cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-blue-600" />
            <div>
              <h4 className="text-sm font-bold text-slate-900">
                Android APK Presence Sync Reference (<code className="font-mono">com.aistudio.finvoyage.bktix</code>)
              </h4>
              <p className="text-xs text-slate-500">
                Optional Kotlin snippet for your separate Android repository to update <code className="font-mono">users.last_active_at</code> &amp; <code className="font-mono">last_login_at</code>.
              </p>
            </div>
          </div>
          {showKotlinSnippet ? (
            <ChevronUp className="w-4 h-4 text-slate-500" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500" />
          )}
        </button>

        {showKotlinSnippet && (
          <div className="mt-4 pt-4 border-t border-slate-100 space-y-3">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleCopyKotlin}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer"
              >
                {copiedKotlin ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKotlin ? 'Copied Kotlin' : 'Copy Kotlin Snippet'}</span>
              </button>
            </div>
            <pre className="p-4 bg-slate-900 text-emerald-300 rounded-xl text-[11px] font-mono overflow-x-auto leading-relaxed">
              {ANDROID_PRESENCE_KOTLIN_SNIPPET}
            </pre>
          </div>
        )}
      </div>

      {/* Standalone Hardened RLS Fix Card */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Shield className="w-5 h-5 text-indigo-600" />
              <h4 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                Standalone Hardened RLS Policies Script
              </h4>
            </div>
            <p className="text-xs text-slate-500 max-w-2xl">
              Quick RLS-only script granting authorized Admins full operational access while restricting APK users strictly to their own rows.
            </p>
          </div>

          <button
            onClick={handleCopyRlsSql}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            {copiedRlsSql ? (
              <>
                <Check className="w-4 h-4 text-emerald-600" />
                <span>Copied RLS Script!</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" />
                <span>Copy RLS Fix SQL</span>
              </>
            )}
          </button>
        </div>

        <pre className="p-4 bg-slate-900 text-slate-100 rounded-xl text-[11px] font-mono overflow-x-auto max-h-72 leading-relaxed">
          {FINVOYAGE_RLS_POLICIES_SCRIPT}
        </pre>
      </div>

      {/* Connection Diagnostics & Credentials Config */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
        <div className="flex items-center justify-between mb-4">
          <h4 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
            Connection Diagnostics &amp; Credentials
          </h4>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={runVerificationSuite}
              disabled={isRunningSuite}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
            >
              <Activity className={`w-3.5 h-3.5 ${isRunningSuite ? 'animate-spin' : ''}`} />
              <span>{isRunningSuite ? 'Verifying...' : 'Run 10-Point Verification'}</span>
            </button>
            <button
              onClick={runConnectionTest}
              disabled={isTesting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} />
              <span>Test Connection</span>
            </button>
          </div>
        </div>

        {projectMismatchWarning && (
          <div className="mb-4 p-3.5 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>{projectMismatchWarning}</span>
            </div>
            <button
              type="button"
              onClick={handleUseCanonicalUrl}
              className="px-3 py-1.5 text-[11px] font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-lg shrink-0 cursor-pointer"
            >
              Bind {CANONICAL_PROJECT_REF}
            </button>
          </div>
        )}

        {testResult && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6 text-xs">
            <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
              <span className="text-slate-400 block mb-1">API Connection</span>
              <span className={`font-bold ${testResult.connected ? 'text-emerald-700' : 'text-amber-700'}`}>
                {testResult.connected ? 'Connected' : 'Not Connected'}
              </span>
            </div>
            <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
              <span className="text-slate-400 block mb-1">app_releases Table</span>
              <span className={`font-bold ${testResult.tableExists ? 'text-emerald-700' : 'text-amber-700'}`}>
                {testResult.tableExists ? 'Table Ready' : 'Pending SQL'}
              </span>
            </div>
            <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
              <span className="text-slate-400 block mb-1">APK Bucket</span>
              <span className={`font-bold ${testResult.bucketExists ? 'text-emerald-700' : 'text-amber-700'}`}>
                {testResult.bucketExists ? 'Bucket Ready' : 'finvoyage-apk-releases'}
              </span>
            </div>
          </div>
        )}

        {suiteResult && (
          <div className="mb-6 p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900">
                10-Point Shared Backend Verification ({suiteResult.projectRef || 'unconfigured'})
              </span>
              <div className="flex items-center gap-2 font-mono text-[11px]">
                <span className="text-emerald-700 font-bold">PASS: {suiteResult.summary.pass}</span>
                <span className="text-amber-700 font-bold">WARN: {suiteResult.summary.warn}</span>
                <span className="text-slate-600 font-bold">BLOCKED: {suiteResult.summary.blocked}</span>
                <span className="text-rose-700 font-bold">FAIL: {suiteResult.summary.fail}</span>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {suiteResult.checks.map(chk => (
                <div key={chk.id} className="p-2.5 bg-white rounded-lg border border-slate-200/80">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800">{chk.label}</span>
                    <span
                      className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                        chk.status === 'PASS'
                          ? 'bg-emerald-50 text-emerald-700'
                          : chk.status === 'FAIL'
                          ? 'bg-rose-50 text-rose-700'
                          : chk.status === 'WARN'
                          ? 'bg-amber-50 text-amber-800'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {chk.status}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 break-words">{chk.detail}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {saveSuccess && (
          <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>Credentials saved! Re-running connection test and schema audit...</span>
          </div>
        )}

        <form onSubmit={handleSaveCredentials} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">
              Supabase Project URL (Base Origin Only)
            </label>
            <input
              type="text"
              required
              placeholder={CANONICAL_SUPABASE_URL}
              value={urlInput}
              onChange={e => setUrlInput(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">
              Supabase Public Anon Key
            </label>
            <input
              type="text"
              required
              placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
              value={keyInput}
              onChange={e => setKeyInput(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="submit"
              className="px-5 py-2.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-colors cursor-pointer"
            >
              Save Credentials &amp; Connect
            </button>
            {config.isConfigured && (
              <button
                type="button"
                onClick={handleClear}
                className="px-4 py-2.5 text-xs font-medium text-slate-600 hover:text-red-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              >
                Reset to Default
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
