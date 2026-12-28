import React, { useState } from 'react';
import {
  Download,
  Copy,
  Check,
  Trash2,
  Eye,
  EyeOff,
  Star,
  Loader2,
  RefreshCw,
  Pencil,
  X,
  AlertTriangle,
  CheckCircle2,
  Smartphone,
  Lock,
} from 'lucide-react';
import { AppRelease } from '../../types/release';
import { formatBytes, formatDate, getAndroidDownloadUrl } from '../../lib/apkUtils';
import { updateRelease, deleteRelease } from '../../lib/releasesService';
import { AndroidIntegrationModal } from './AndroidIntegrationModal';

interface ReleasesManagerTableProps {
  releases: AppRelease[];
  onRefresh: () => void;
  onSelectUploadTab: () => void;
  isSuperAdmin?: boolean;
}

export const ReleasesManagerTable: React.FC<ReleasesManagerTableProps> = ({
  releases,
  onRefresh,
  onSelectUploadTab,
  isSuperAdmin = false,
}) => {
  const [filter, setFilter] = useState<'all' | 'published' | 'drafts'>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [showIntegrationModal, setShowIntegrationModal] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Edit Release Modal state
  const [editingRelease, setEditingRelease] = useState<AppRelease | null>(null);
  const [editVersionName, setEditVersionName] = useState('');
  const [editReleaseTitle, setEditReleaseTitle] = useState('');
  const [editReleaseNotes, setEditReleaseNotes] = useState('');
  const [editMinAndroid, setEditMinAndroid] = useState('');
  const [editArchitecture, setEditArchitecture] = useState('');
  const [editIsPublished, setEditIsPublished] = useState(false);
  const [editIsMandatory, setEditIsMandatory] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const filteredReleases = releases.filter(r => {
    if (filter === 'published') return r.is_published;
    if (filter === 'drafts') return !r.is_published;
    return true;
  });

  const handleCopyHash = async (id: string, hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = hash;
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
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleToggleActive = async (release: AppRelease) => {
    if (!isSuperAdmin) return;
    const activating = !release.is_published;

    setActionLoadingId(release.id);
    setFeedback(null);
    try {
      await updateRelease(release.id, {
        is_published: activating,
        ...(activating ? { is_latest: true } : { is_latest: false }),
      });
      setFeedback({
        type: 'success',
        message: activating
          ? `v${release.version_name} activated and set as the Latest Active Release.`
          : `v${release.version_name} deactivated. Old release is now safely offline.`,
      });
      onRefresh();
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        message: `Error updating active status: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleSetLatest = async (release: AppRelease) => {
    if (!isSuperAdmin) return;
    setActionLoadingId(release.id);
    setFeedback(null);
    try {
      await updateRelease(release.id, {
        is_latest: true,
        is_published: true,
      });
      setFeedback({
        type: 'success',
        message: `v${release.version_name} activated and promoted as Latest Active Release.`,
      });
      onRefresh();
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        message: `Error setting latest release: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleToggleForceUpdate = async (release: AppRelease) => {
    if (!isSuperAdmin) return;
    setActionLoadingId(release.id);
    setFeedback(null);
    try {
      await updateRelease(release.id, {
        is_mandatory: !release.is_mandatory,
      });
      setFeedback({
        type: 'success',
        message: `Force Update for v${release.version_name} set to ${!release.is_mandatory ? 'Yes' : 'No'}.`,
      });
      onRefresh();
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        message: `Error updating Force Update policy: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleOpenEdit = (release: AppRelease) => {
    if (!isSuperAdmin) return;
    setEditingRelease(release);
    setEditVersionName(release.version_name);
    setEditReleaseTitle(release.release_title || `FINVOYAGE v${release.version_name}`);
    setEditReleaseNotes(release.release_notes);
    setEditMinAndroid(release.min_android_version);
    setEditArchitecture(release.architecture);
    setEditIsPublished(Boolean(release.is_published));
    setEditIsMandatory(Boolean(release.is_mandatory));
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRelease || !isSuperAdmin) return;

    if (!editVersionName.trim() || !editReleaseTitle.trim() || !editReleaseNotes.trim()) {
      setFeedback({
        type: 'error',
        message: 'Version Name, Release Title, and Release Notes cannot be empty.',
      });
      return;
    }

    setIsSavingEdit(true);
    setFeedback(null);
    try {
      await updateRelease(editingRelease.id, {
        version_name: editVersionName.trim(),
        release_title: editReleaseTitle.trim(),
        release_notes: editReleaseNotes.trim(),
        min_android_version: editMinAndroid.trim(),
        architecture: editArchitecture.trim(),
        is_published: editIsPublished,
        ...(!editIsPublished ? { is_latest: false } : {}),
        is_mandatory: editIsMandatory,
      });
      setFeedback({
        type: 'success',
        message: `Saved updated metadata for v${editVersionName.trim()}.`,
      });
      setEditingRelease(null);
      onRefresh();
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        message: `Error saving release updates: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleDelete = async (release: AppRelease) => {
    if (!isSuperAdmin) return;
    if (release.is_published || release.is_latest) {
      setFeedback({
        type: 'error',
        message: 'Safety Lock: Active or Latest working APK releases cannot be deleted. Deactivate first.',
      });
      setDeleteConfirmId(null);
      return;
    }

    setActionLoadingId(release.id);
    setFeedback(null);
    try {
      await deleteRelease(release.id, release.apk_file_path);
      setDeleteConfirmId(null);
      setFeedback({
        type: 'success',
        message: `Removed old inactive release v${release.version_name} and cleaned Storage object.`,
      });
      onRefresh();
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        message: `Error removing release: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
      {/* Header and Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-lg font-bold text-slate-900">APK Version History &amp; Release Controls</h3>
            {!isSuperAdmin && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 rounded">
                <Lock className="w-3 h-3" />
                Read-Only (Super Admin Only)
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Activate, deactivate, toggle Force Update, verify downloads, or safely remove old inactive releases.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium">
            <button
              onClick={() => setFilter('all')}
              className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                filter === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All ({releases.length})
            </button>
            <button
              onClick={() => setFilter('published')}
              className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                filter === 'published' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Active ({releases.filter(r => r.is_published).length})
            </button>
            <button
              onClick={() => setFilter('drafts')}
              className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                filter === 'drafts' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Inactive ({releases.filter(r => !r.is_published).length})
            </button>
          </div>

          <button
            onClick={() => setShowIntegrationModal(true)}
            className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
          >
            <Smartphone className="w-3.5 h-3.5 text-blue-600" />
            <span>Android Update Code</span>
          </button>

          <button
            onClick={onRefresh}
            className="p-2 text-slate-600 hover:text-blue-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            title="Refresh Releases"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`mb-4 p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button onClick={() => setFeedback(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Table */}
      {filteredReleases.length === 0 ? (
        <div className="text-center py-12 bg-slate-50 rounded-xl border border-dashed border-slate-300">
          <p className="text-sm text-slate-500 mb-3">
            No APK releases found in Supabase <code className="font-mono">public.app_releases</code>.
          </p>
          {isSuperAdmin && (
            <button
              onClick={onSelectUploadTab}
              className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer"
            >
              Upload First APK Release
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto -mx-6 sm:mx-0">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                <th className="py-3 px-4">Release &amp; Version</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Force Update</th>
                <th className="py-3 px-4">File Size</th>
                <th className="py-3 px-4">SHA-256</th>
                <th className="py-3 px-4">Downloads</th>
                <th className="py-3 px-4">Release Date</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredReleases.map(release => {
                const isWorking = actionLoadingId === release.id;
                const isProtectedWorkingRelease = release.is_published || release.is_latest;
                const androidUrl = getAndroidDownloadUrl(
                  release.apk_download_url,
                  release.apk_file_name
                );

                return (
                  <tr key={release.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-4 px-4">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-slate-900 text-sm">
                          v{release.version_name}
                        </span>
                        {release.is_latest && (
                          <span className="px-1.5 py-0.5 text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded">
                            Latest Active
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-slate-700 mt-0.5 truncate max-w-[230px]">
                        {release.release_title || `FINVOYAGE v${release.version_name}`}
                      </p>
                      <span className="font-mono text-slate-400 text-[11px] block mt-0.5">
                        Code {release.version_code} · {release.package_name}
                      </span>
                    </td>

                    <td className="py-4 px-4">
                      {release.is_published ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-700 font-semibold text-xs">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                          Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-amber-700 font-semibold text-xs">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                          Inactive
                        </span>
                      )}
                    </td>

                    <td className="py-4 px-4">
                      <button
                        disabled={!isSuperAdmin || isWorking}
                        onClick={() => handleToggleForceUpdate(release)}
                        className={`px-2 py-0.5 rounded text-[11px] font-bold transition-colors disabled:opacity-60 ${
                          isSuperAdmin ? 'cursor-pointer' : 'cursor-not-allowed'
                        } ${
                          release.is_mandatory
                            ? 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {release.is_mandatory ? 'Yes (Forced)' : 'No (Optional)'}
                      </button>
                    </td>

                    <td className="py-4 px-4 font-mono text-slate-700 font-medium">
                      {formatBytes(release.file_size_bytes)}
                    </td>

                    <td className="py-4 px-4">
                      <div className="flex items-center gap-1.5">
                        <code className="font-mono text-[11px] text-slate-500 max-w-[120px] truncate">
                          {release.sha256_checksum}
                        </code>
                        <button
                          onClick={() => handleCopyHash(release.id, release.sha256_checksum)}
                          className="p-1 text-slate-400 hover:text-blue-600 rounded transition-colors cursor-pointer"
                          title="Copy Full SHA-256"
                        >
                          {copiedId === release.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </td>

                    <td className="py-4 px-4 font-mono font-semibold text-slate-800">
                      {release.download_count.toLocaleString()}
                    </td>

                    <td className="py-4 px-4 text-slate-500 text-[11px] whitespace-nowrap">
                      {formatDate(release.created_at)}
                    </td>

                    <td className="py-4 px-4 text-right">
                      {isWorking ? (
                        <div className="inline-flex items-center justify-end">
                          <Loader2 className="w-4 h-4 text-blue-600 animate-spin" />
                        </div>
                      ) : (
                        <div className="flex items-center justify-end gap-1.5">
                          {isSuperAdmin && (
                            <>
                              <button
                                onClick={() => handleOpenEdit(release)}
                                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:text-blue-600 hover:bg-slate-50 transition-colors cursor-pointer"
                                title="Edit Release Title, Version & Notes"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>

                              <button
                                onClick={() => handleToggleActive(release)}
                                className={`p-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                                  release.is_published
                                    ? 'border-amber-200 text-amber-700 hover:bg-amber-50'
                                    : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                                }`}
                                title={
                                  release.is_published
                                    ? 'Deactivate release'
                                    : 'Activate & mark as Latest'
                                }
                              >
                                {release.is_published ? (
                                  <EyeOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Eye className="w-3.5 h-3.5" />
                                )}
                              </button>

                              {!release.is_latest && (
                                <button
                                  onClick={() => handleSetLatest(release)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-blue-200 text-blue-700 hover:bg-blue-50 text-[11px] font-bold transition-colors cursor-pointer"
                                  title="Activate & Roll Back / Promote as Latest Active Release"
                                >
                                  <Star className="w-3 h-3" />
                                  <span>{release.is_published ? 'Set Latest' : 'Rollback'}</span>
                                </button>
                              )}
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() => handleCopyHash(`url-${release.id}`, androidUrl)}
                            className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:text-blue-600 hover:bg-slate-50 transition-colors cursor-pointer"
                            title="Copy Direct Android APK Download URL"
                          >
                            {copiedId === `url-${release.id}` ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>

                          {/^https:\/\//i.test(androidUrl) && (
                            <a
                              href={androidUrl}
                              download={release.apk_file_name}
                              className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:text-blue-600 hover:bg-slate-50 transition-colors cursor-pointer"
                              title="Test Android APK Download"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          )}

                          {isSuperAdmin && (
                            <button
                              disabled={isProtectedWorkingRelease}
                              onClick={() => setDeleteConfirmId(release.id)}
                              className={`p-1.5 rounded-lg border transition-colors ${
                                isProtectedWorkingRelease
                                  ? 'border-slate-200 text-slate-300 cursor-not-allowed'
                                  : 'border-red-200 text-red-600 hover:bg-red-50 cursor-pointer'
                              }`}
                              title={
                                isProtectedWorkingRelease
                                  ? 'Safety Lock: Deactivate active/latest release before deleting'
                                  : 'Remove Old Inactive Release'
                              }
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}

                      {deleteConfirmId === release.id && !isProtectedWorkingRelease && (
                        <div className="mt-2 p-2.5 bg-red-50 border border-red-200 rounded-lg text-left text-[11px] text-red-800">
                          <p className="font-bold mb-1">
                            Permanently remove inactive v{release.version_name}?
                          </p>
                          <div className="flex gap-2">
                            <button
                              onClick={() => handleDelete(release)}
                              className="px-2 py-0.5 bg-red-600 text-white font-bold rounded cursor-pointer"
                            >
                              Confirm Remove
                            </button>
                            <button
                              onClick={() => setDeleteConfirmId(null)}
                              className="px-2 py-0.5 bg-slate-200 text-slate-700 rounded cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Edit Existing Release Modal */}
      {editingRelease && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-lg w-full border border-slate-200 shadow-xl">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-base font-bold text-slate-900">Edit APK Release Metadata</h3>
                <p className="text-xs text-slate-500 font-mono">
                  Code {editingRelease.version_code} · {editingRelease.apk_file_name}
                </p>
              </div>
              <button
                onClick={() => setEditingRelease(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-800 mb-1">Release Title</label>
                <input
                  type="text"
                  required
                  value={editReleaseTitle}
                  onChange={e => setEditReleaseTitle(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Version Name</label>
                  <input
                    type="text"
                    required
                    value={editVersionName}
                    onChange={e => setEditVersionName(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Min Android OS</label>
                  <input
                    type="text"
                    required
                    value={editMinAndroid}
                    onChange={e => setEditMinAndroid(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-800 mb-1">CPU Architecture</label>
                <input
                  type="text"
                  required
                  value={editArchitecture}
                  onChange={e => setEditArchitecture(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-800 mb-1">Release Notes / What&apos;s New</label>
                <textarea
                  rows={5}
                  required
                  value={editReleaseNotes}
                  onChange={e => setEditReleaseNotes(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editIsPublished}
                    onChange={e => setEditIsPublished(e.target.checked)}
                    className="w-4 h-4 text-emerald-600 rounded"
                  />
                  <span className="font-bold text-slate-800">Published / Active Release</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editIsMandatory}
                    onChange={e => setEditIsMandatory(e.target.checked)}
                    className="w-4 h-4 text-rose-600 rounded"
                  />
                  <span className="font-bold text-slate-800">Force Update (Yes / No)</span>
                </label>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingRelease(null)}
                  className="px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingEdit}
                  className="px-5 py-2 font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer flex items-center gap-1.5"
                >
                  {isSavingEdit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  <span>Save Changes</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <AndroidIntegrationModal
        isOpen={showIntegrationModal}
        onClose={() => setShowIntegrationModal(false)}
      />
    </div>
  );
};
