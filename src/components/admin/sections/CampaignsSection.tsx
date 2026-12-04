import React, { useState, useEffect } from 'react';
import {
  Megaphone,
  Plus,
  Trash2,
  Calendar,
  Loader2,
  Pencil,
  Power,
  AlertTriangle,
  RefreshCw,
  X,
  Users,
} from 'lucide-react';
import { Campaign, FeatureQueryResult } from '../../../types/finvoyage';
import {
  fetchCampaignsWithDiagnostics,
  saveCampaign,
  updateCampaign,
  deleteCampaign,
} from '../../../lib/finvoyageService';
import finvoyageHeroPreview from '../../../assets/images/finvoyage_hero_preview_1793988190957.jpg';

type Audience = NonNullable<Campaign['target_audience']>;

const DEFAULT_BANNER_URL = finvoyageHeroPreview;

export const CampaignsSection: React.FC = () => {
  const [campaignsRes, setCampaignsRes] = useState<FeatureQueryResult<Campaign[]> | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Create / Edit Modal state
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<Campaign | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [discountPercent, setDiscountPercent] = useState<number | ''>(20);
  const [targetAudience, setTargetAudience] = useState<Audience>('all');
  const [bannerUrl, setBannerUrl] = useState(DEFAULT_BANNER_URL);
  const [startDate, setStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(() => {
    const d = new Date(Date.now() + 14 * 86400000);
    return d.toISOString().slice(0, 10);
  });
  const [isActive, setIsActive] = useState(true);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [campError, setCampError] = useState<string | null>(null);

  // Styled Delete Confirmation Modal
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<Campaign | null>(null);

  useEffect(() => {
    loadData();
    const handleRealtime = (event: Event) => {
      const table = (event as CustomEvent<{ table?: string }>).detail?.table;
      if (table === 'campaigns') {
        loadData();
      }
    };
    window.addEventListener('finvoyage:realtime', handleRealtime);
    return () => window.removeEventListener('finvoyage:realtime', handleRealtime);
  }, []);

  const loadData = async () => {
    setIsLoading(true);
    const res = await fetchCampaignsWithDiagnostics();
    setCampaignsRes(res);
    setIsLoading(false);
  };

  const openCreateModal = () => {
    setEditingCampaign(null);
    setTitle('');
    setDescription('');
    setDiscountPercent(20);
    setTargetAudience('all');
    setBannerUrl(DEFAULT_BANNER_URL);
    setStartDate(new Date().toISOString().slice(0, 10));
    setEndDate(new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10));
    setIsActive(true);
    setCampError(null);
    setShowFormModal(true);
  };

  const openEditModal = (camp: Campaign) => {
    setEditingCampaign(camp);
    setTitle(camp.title);
    setDescription(camp.description);
    setDiscountPercent(camp.discount_percentage ?? 0);
    setTargetAudience(camp.target_audience || 'all');
    setBannerUrl(camp.banner_url || DEFAULT_BANNER_URL);
    setStartDate(camp.start_date || new Date().toISOString().slice(0, 10));
    setEndDate(camp.end_date || new Date().toISOString().slice(0, 10));
    setIsActive(camp.is_active);
    setCampError(null);
    setShowFormModal(true);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !description.trim()) return;
    if (endDate < startDate) {
      setCampError('End Date cannot be earlier than Start Date.');
      return;
    }

    setIsSubmitting(true);
    setCampError(null);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim(),
        discount_percentage: Number(discountPercent) || 0,
        target_audience: targetAudience,
        start_date: startDate,
        end_date: endDate,
        is_active: isActive,
        banner_url: bannerUrl.trim() || DEFAULT_BANNER_URL,
      };

      if (editingCampaign) {
        await updateCampaign(editingCampaign.id, payload);
      } else {
        await saveCampaign(payload);
      }
      setShowFormModal(false);
      await loadData();
    } catch (err) {
      setCampError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleActive = async (camp: Campaign) => {
    setBusyId(camp.id);
    setCampError(null);
    try {
      await updateCampaign(camp.id, { is_active: !camp.is_active });
      await loadData();
    } catch (err) {
      setCampError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteTarget) return;
    const target = confirmDeleteTarget;
    setConfirmDeleteTarget(null);
    setBusyId(target.id);
    setCampError(null);
    try {
      await deleteCampaign(target.id);
      await loadData();
    } catch (err) {
      setCampError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const campaigns = campaignsRes?.data || [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Megaphone className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-bold text-slate-900">Campaigns &amp; Promotional Banners</h2>
          </div>
          <p className="text-xs text-slate-500">
            Create, edit, activate, or pause voyage discounts and promo banners in{' '}
            <code className="font-mono text-slate-700">public.campaigns</code>.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            onClick={loadData}
            disabled={isLoading}
            className="p-2 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            title="Refresh Campaigns"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={openCreateModal}
            className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-colors cursor-pointer flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>New Campaign</span>
          </button>
        </div>
      </div>

      {campError && (
        <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-medium flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{campError}</span>
        </div>
      )}

      {campaignsRes?.status === 'error' && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">Campaign Table Diagnostic</span>
            <span className="font-mono text-[11px]">{campaignsRes.error}</span>
          </div>
        </div>
      )}

      {/* Campaigns Grid */}
      {isLoading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-xs text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
          Loading campaigns from Supabase...
        </div>
      ) : campaigns.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-xs text-slate-400">
          <Megaphone className="w-8 h-8 text-slate-300 mx-auto mb-2" />
          No promotional campaigns found in <code className="font-mono">public.campaigns</code>.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {campaigns.map(camp => (
            <div
              key={camp.id}
              className={`bg-white border rounded-2xl overflow-hidden shadow-xs flex flex-col justify-between transition-opacity ${
                camp.is_active ? 'border-slate-200' : 'border-slate-200 opacity-75'
              }`}
            >
              <div>
                <div className="h-32 bg-slate-100 overflow-hidden relative">
                  <img
                    src={camp.banner_url || DEFAULT_BANNER_URL}
                    alt={camp.title}
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute top-2 right-2 bg-blue-600 text-white font-mono font-bold text-[10px] px-2 py-0.5 rounded shadow">
                    {camp.discount_percentage ? `${camp.discount_percentage}% OFF` : 'PROMO'}
                  </div>
                  <div className="absolute bottom-2 left-2 bg-slate-900/80 text-white text-[10px] px-2 py-0.5 rounded flex items-center gap-1 font-mono">
                    <Users className="w-3 h-3" />
                    <span>{camp.target_audience || 'all'}</span>
                  </div>
                </div>

                <div className="p-5">
                  <h3 className="font-bold text-slate-900 text-sm mb-1">{camp.title}</h3>
                  <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed mb-3">
                    {camp.description}
                  </p>
                  <div className="flex items-center gap-2 text-[11px] text-slate-500 font-mono">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    <span>
                      {camp.start_date} &rarr; {camp.end_date}
                    </span>
                  </div>
                </div>
              </div>

              <div className="p-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={busyId === camp.id}
                  onClick={() => handleToggleActive(camp)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                    camp.is_active
                      ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                      : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                  }`}
                >
                  <Power className="w-3 h-3" />
                  <span>{camp.is_active ? 'Active' : 'Paused'}</span>
                </button>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openEditModal(camp)}
                    className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded cursor-pointer transition-colors"
                    title="Edit Campaign"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={busyId === camp.id}
                    onClick={() => setConfirmDeleteTarget(camp)}
                    className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded cursor-pointer transition-colors"
                    title="Delete Campaign"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Campaign Modal */}
      {showFormModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-lg w-full border border-slate-200 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900">
                {editingCampaign ? 'Edit Promotional Campaign' : 'Create Promotional Campaign'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFormModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitForm} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Campaign Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Mega Weekend Cashback"
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Offer Description *</label>
                <textarea
                  rows={3}
                  required
                  placeholder="Offer details visible on the Android APK banner..."
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Discount % / Bonus</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={discountPercent}
                    onChange={e => setDiscountPercent(e.target.value ? Number(e.target.value) : '')}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Target Audience</label>
                  <select
                    value={targetAudience}
                    onChange={e => setTargetAudience(e.target.value as Audience)}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="all">All APK Users</option>
                    <option value="active">Active Users</option>
                    <option value="inactive">Inactive Users (Re-engagement)</option>
                    <option value="booked_users">Seat Bookers</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Start Date *</label>
                  <input
                    type="date"
                    required
                    value={startDate}
                    onChange={e => setStartDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">End Date *</label>
                  <input
                    type="date"
                    required
                    value={endDate}
                    onChange={e => setEndDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Banner Image URL</label>
                <input
                  type="text"
                  value={bannerUrl}
                  onChange={e => setBannerUrl(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={e => setIsActive(e.target.checked)}
                  className="w-4 h-4 rounded text-blue-600"
                />
                <span>Active immediately in Android APK</span>
              </label>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowFormModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm cursor-pointer flex items-center gap-1.5"
                >
                  {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  <span>{editingCampaign ? 'Save Changes' : 'Publish Campaign'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDeleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full border border-slate-200 shadow-xl space-y-4">
            <h3 className="text-sm font-bold text-slate-900">Delete Campaign?</h3>
            <p className="text-xs text-slate-600">
              Permanently remove <strong className="text-slate-900">{confirmDeleteTarget.title}</strong> from{' '}
              <code className="font-mono">public.campaigns</code>?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg cursor-pointer"
              >
                Delete Campaign
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
