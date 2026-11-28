import React, { useState, useEffect, useMemo } from 'react';
import {
  History,
  RefreshCw,
  Search,
  Shield,
  AlertTriangle,
  Loader2,
  Download,
  Eye,
  X,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { AdminActivityLog, FeatureQueryResult } from '../../../types/finvoyage';
import { fetchAdminActivityLogs } from '../../../lib/finvoyageService';

function downloadLogsCsv(logs: AdminActivityLog[]) {
  const escape = (val: string) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const headers = [
    'Timestamp',
    'Admin Name',
    'Admin Email',
    'Role',
    'Module',
    'Action',
    'Target ID',
    'Result',
    'Details',
    'Error',
  ];
  const rows = logs.map(l => [
    l.created_at,
    l.admin_name || '',
    l.admin_email,
    l.admin_role,
    l.module,
    l.action,
    l.target_id || '',
    l.result || 'success',
    l.details,
    l.error_message || '',
  ]);
  const csv = [headers.map(escape).join(','), ...rows.map(r => r.map(escape).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `finvoyage-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export const ActivityLogsSection: React.FC = () => {
  const [logsRes, setLogsRes] = useState<FeatureQueryResult<AdminActivityLog[]> | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [resultFilter, setResultFilter] = useState<'all' | 'success' | 'error'>('all');
  const [inspectedLog, setInspectedLog] = useState<AdminActivityLog | null>(null);

  const loadLogs = async () => {
    setIsLoading(true);
    const res = await fetchAdminActivityLogs();
    setLogsRes(res);
    setIsLoading(false);
  };

  useEffect(() => {
    loadLogs();
  }, []);

  const logs = logsRes?.data || [];
  const modules = useMemo(() => Array.from(new Set(logs.map(l => l.module))), [logs]);

  const filtered = useMemo(() => {
    return logs.filter(l => {
      if (moduleFilter !== 'all' && l.module !== moduleFilter) return false;
      const logResult = l.result || 'success';
      if (resultFilter !== 'all' && logResult !== resultFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          l.admin_email.toLowerCase().includes(q) ||
          (l.admin_name || '').toLowerCase().includes(q) ||
          l.action.toLowerCase().includes(q) ||
          l.details.toLowerCase().includes(q) ||
          l.module.toLowerCase().includes(q) ||
          (l.target_id || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [logs, moduleFilter, resultFilter, search]);

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <History className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-bold text-slate-900">Admin Security Audit &amp; Activity Logs</h2>
          </div>
          <p className="text-xs text-slate-500">
            Append-only operational trail with before/after JSON snapshots, actor identity, target IDs, and outcome tracking.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-48">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Filter admin, action, target..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            />
          </div>

          <select
            value={moduleFilter}
            onChange={e => setModuleFilter(e.target.value)}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          >
            <option value="all">All Modules</option>
            {modules.map(m => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            value={resultFilter}
            onChange={e => setResultFilter(e.target.value as 'all' | 'success' | 'error')}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          >
            <option value="all">All Outcomes</option>
            <option value="success">Success Only</option>
            <option value="error">Errors Only</option>
          </select>

          <button
            onClick={() => downloadLogsCsv(filtered)}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>

          <button
            onClick={loadLogs}
            disabled={isLoading}
            className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg cursor-pointer"
            title="Refresh Logs"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {logsRes?.error && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">Database Audit Table Notice</span>
            <span className="font-mono text-[11px]">{logsRes.error}</span>
            {logsRes.diagnosticNote && <p className="mt-1 text-amber-800">{logsRes.diagnosticNote}</p>}
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-wider font-semibold text-[11px]">
              <tr>
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">Admin Actor</th>
                <th className="py-3 px-4">Module / Action</th>
                <th className="py-3 px-4">Target ID</th>
                <th className="py-3 px-4">Outcome</th>
                <th className="py-3 px-4">Details</th>
                <th className="py-3 px-4 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-blue-600" />
                    Loading activity trail...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    <Shield className="w-6 h-6 text-slate-300 mx-auto mb-2" />
                    No admin activity matches this filter.
                  </td>
                </tr>
              ) : (
                filtered.map((log, idx) => {
                  const isErr = log.result === 'error';
                  return (
                    <tr
                      key={`${log.id || 'log'}:${log.created_at}:${idx}`}
                      onClick={() => setInspectedLog(log)}
                      className="hover:bg-slate-50/80 cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {new Date(log.created_at).toLocaleString()}
                      </td>
                      <td className="py-3 px-4">
                        {log.admin_name && (
                          <span className="font-bold text-slate-900 block">{log.admin_name}</span>
                        )}
                        <span className="font-mono text-[11px] text-slate-600 block">{log.admin_email}</span>
                        <span className="text-[10px] text-indigo-600 uppercase font-bold">
                          {log.admin_role}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px] mr-1.5">
                          {log.module}
                        </span>
                        <span className="font-mono font-bold text-blue-700 text-[11px] block mt-1">
                          {log.action}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-500 max-w-[140px] truncate">
                        {log.target_id || '—'}
                      </td>
                      <td className="py-3 px-4">
                        {isErr ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-bold text-[10px] uppercase">
                            <XCircle className="w-3 h-3" />
                            error
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold text-[10px] uppercase">
                            <CheckCircle2 className="w-3 h-3" />
                            success
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-700 max-w-xs truncate">{log.details}</td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            setInspectedLog(log);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          View
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Before / After Diff Inspector Modal */}
      {inspectedLog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-2xl w-full border border-slate-200 shadow-2xl max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Audit Event Inspector — <span className="font-mono text-blue-700">{inspectedLog.action}</span>
                </h3>
                <p className="text-[11px] text-slate-500 font-mono">
                  {new Date(inspectedLog.created_at).toLocaleString()} · Target: {inspectedLog.target_id || 'N/A'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedLog(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 p-3.5 rounded-xl border border-slate-200">
              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase block">Actor</span>
                <span className="font-bold text-slate-900">{inspectedLog.admin_name || inspectedLog.admin_email}</span>
                <span className="font-mono text-[11px] text-slate-600 block">{inspectedLog.admin_email}</span>
              </div>
              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase block">Outcome &amp; Module</span>
                <span className="font-mono font-bold text-slate-800">
                  {inspectedLog.module} · {(inspectedLog.result || 'success').toUpperCase()}
                </span>
              </div>
              <div className="sm:col-span-2">
                <span className="text-[10px] font-bold text-slate-400 uppercase block">Summary</span>
                <p className="text-slate-800 mt-0.5">{inspectedLog.details}</p>
              </div>
              {inspectedLog.error_message && (
                <div className="sm:col-span-2 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
                  <span className="text-[10px] font-bold text-rose-700 uppercase block">Error Message</span>
                  <span className="font-mono text-[11px] text-rose-900">{inspectedLog.error_message}</span>
                </div>
              )}
              {inspectedLog.client_info && (
                <div className="sm:col-span-2">
                  <span className="text-[10px] font-bold text-slate-400 uppercase block">Client User-Agent</span>
                  <span className="font-mono text-[10px] text-slate-500 break-all">{inspectedLog.client_info}</span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <span className="text-[11px] font-bold text-slate-600 uppercase block mb-1">Before JSON</span>
                <pre className="p-3 bg-slate-900 text-slate-200 rounded-xl text-[11px] font-mono overflow-x-auto max-h-56">
                  {inspectedLog.before_data
                    ? JSON.stringify(inspectedLog.before_data, null, 2)
                    : '// No prior snapshot recorded'}
                </pre>
              </div>
              <div>
                <span className="text-[11px] font-bold text-slate-600 uppercase block mb-1">After JSON</span>
                <pre className="p-3 bg-slate-900 text-emerald-300 rounded-xl text-[11px] font-mono overflow-x-auto max-h-56">
                  {inspectedLog.after_data
                    ? JSON.stringify(inspectedLog.after_data, null, 2)
                    : '// No post snapshot recorded'}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
