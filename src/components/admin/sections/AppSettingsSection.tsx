import React, { useState, useEffect } from 'react';
import { Settings, Save, CheckCircle2, ShieldAlert, Loader2, X, Database, AlertTriangle, MessageCircle } from 'lucide-react';
import { AppSettings } from '../../../types/finvoyage';
import { WHATSAPP_SUPPORT_NUMBER, WHATSAPP_SUPPORT_URL } from '../../../lib/finvoyageDomainHelpers';
import { fetchAppSettingsWithMeta, saveAppSettings } from '../../../lib/finvoyageService';

export const AppSettingsSection: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [seatPrice, setSeatPrice] = useState(500);
  const [drawDate, setDrawDate] = useState('2026-11-28');
  const [eventStatus, setEventStatus] = useState<'open' | 'closed' | 'completed'>('open');
  const [minDeposit, setMinDeposit] = useState(100);
  const [maxDeposit, setMaxDeposit] = useState(50000);
  const [minWithdrawal, setMinWithdrawal] = useState(500);
  const [referralBonus, setReferralBonus] = useState(100);
  const [supportWhatsapp, setSupportWhatsapp] = useState('');
  const [supportPhone, setSupportPhone] = useState('');
  const [isMaintenance, setIsMaintenance] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showMaintenanceConfirm, setShowMaintenanceConfirm] = useState(false);
  const [dbMeta, setDbMeta] = useState<{
    sourceTable: string | null;
    isLiveDb: boolean;
    error?: string;
  }>({ sourceTable: null, isLiveDb: false });

  useEffect(() => {
    fetchAppSettingsWithMeta().then(res => {
      const data = res.settings;
      setDbMeta({ sourceTable: res.sourceTable, isLiveDb: res.isLiveDb, error: res.error });
      setSettings(data);
      setSeatPrice(data.seat_price);
      if (data.draw_date) setDrawDate(data.draw_date);
      setEventStatus(data.event_status);
      setMinDeposit(data.min_deposit);
      if (data.max_deposit !== undefined) setMaxDeposit(data.max_deposit);
      setMinWithdrawal(data.min_withdrawal);
      setReferralBonus(data.referral_bonus);
      setSupportWhatsapp(data.support_whatsapp);
      if (data.support_phone) setSupportPhone(data.support_phone);
      setIsMaintenance(data.is_maintenance_mode);
    });
  }, []);

  const executeSave = async () => {
    if (Number(seatPrice) <= 0) {
      setSaveError('Seat Price must be greater than zero.');
      return;
    }
    if (Number(minDeposit) < 0 || Number(minWithdrawal) < 0 || Number(referralBonus) < 0) {
      setSaveError('Deposit, withdrawal, and referral bonus values cannot be negative.');
      return;
    }
    if (maxDeposit < minDeposit) {
      setSaveError('Maximum Deposit cannot be less than Minimum Deposit.');
      return;
    }

    setIsSaving(true);
    setSaveSuccess(false);
    setSaveError(null);

    try {
      const updated = await saveAppSettings({
        seat_price: Number(seatPrice),
        draw_date: drawDate,
        event_status: eventStatus,
        min_deposit: Number(minDeposit),
        max_deposit: Number(maxDeposit),
        min_withdrawal: Number(minWithdrawal),
        referral_bonus: Number(referralBonus),
        support_whatsapp: supportWhatsapp.trim(),
        support_phone: supportPhone.trim(),
        is_maintenance_mode: isMaintenance,
      });
      setSettings(updated);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3500);
    } catch (err) {
      setSaveError(`Error saving app settings: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isMaintenance && !settings?.is_maintenance_mode) {
      setShowMaintenanceConfirm(true);
      return;
    }
    executeSave();
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Settings className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-bold text-slate-900">Application Global Parameters &amp; Settings</h2>
          </div>
          <p className="text-xs text-slate-500">
            Configure real-time business rules, 180-seat pricing, limits, support channels, and maintenance mode in{' '}
            <code className="font-mono text-slate-700">public.{dbMeta.sourceTable || 'app_settings'}</code>.
          </p>
        </div>
        <div
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold shrink-0 ${
            dbMeta.isLiveDb
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-amber-50 border-amber-200 text-amber-800'
          }`}
        >
          <Database className="w-3.5 h-3.5" />
          <span>
            {dbMeta.isLiveDb
              ? `Live: public.${dbMeta.sourceTable}`
              : 'Pending SQL Migration (Preview Defaults)'}
          </span>
        </div>
      </div>

      {!dbMeta.isLiveDb && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">
              public.app_settings is not provisioned in Supabase (Showing Preview Defaults Only)
            </span>
            <span className="text-[11px] text-amber-800 block mt-0.5">
              {dbMeta.error ||
                'Settings cannot be saved live until the Master SQL Migration creates public.app_settings.'}
            </span>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
        {saveError && (
          <div className="mb-6 p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-medium">
            {saveError}
          </div>
        )}
        {saveSuccess && (
          <div className="mb-6 p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>Settings successfully saved and synchronized across Web and Android APK!</span>
          </div>
        )}

        <form onSubmit={handleSaveSubmit} className="space-y-6">
          {/* Seat & Event Configuration */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-blue-600">
                1. 180-Seat Draw Parameters
              </h3>
              <span className="text-[11px] font-mono font-semibold text-slate-500">
                Total Pool: 180 Seats (Fixed)
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Ticket Price Per Seat (₹)</label>
                <input
                  type="number"
                  required
                  min={1}
                  value={seatPrice}
                  onChange={e => setSeatPrice(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Event Status</label>
                <select
                  value={eventStatus}
                  onChange={e => setEventStatus(e.target.value as 'open' | 'closed' | 'completed')}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="open">Open for Booking (Active)</option>
                  <option value="closed">Booking Closed (Awaiting Draw)</option>
                  <option value="completed">Completed / Result Announced</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Draw Date</label>
                <input
                  type="date"
                  required
                  value={drawDate}
                  onChange={e => setDrawDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          </div>

          {/* Financial Limits */}
          <div className="pt-4 border-t border-slate-100">
            <h3 className="text-xs font-bold uppercase tracking-wider mb-3 text-blue-600">
              2. Transaction Limits &amp; Referral Bonus
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Min Deposit (₹)</label>
                <input
                  type="number"
                  required
                  min={10}
                  value={minDeposit}
                  onChange={e => setMinDeposit(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Max Deposit (₹)</label>
                <input
                  type="number"
                  required
                  min={100}
                  value={maxDeposit}
                  onChange={e => setMaxDeposit(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Min Withdrawal (₹)</label>
                <input
                  type="number"
                  required
                  min={100}
                  value={minWithdrawal}
                  onChange={e => setMinWithdrawal(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Referral Bonus (₹)</label>
                <input
                  type="number"
                  required
                  min={0}
                  value={referralBonus}
                  onChange={e => setReferralBonus(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          </div>

          {/* Support Contacts & Maintenance */}
          <div className="pt-4 border-t border-slate-100">
            <h3 className="text-xs font-bold uppercase tracking-wider mb-3 text-blue-600">
              3. Help Channels &amp; Maintenance Control
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-bold text-slate-800">WhatsApp Support</label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSupportWhatsapp(WHATSAPP_SUPPORT_NUMBER)}
                      className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer"
                    >
                      Use {WHATSAPP_SUPPORT_NUMBER}
                    </button>
                    <a
                      href={WHATSAPP_SUPPORT_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-700"
                    >
                      <MessageCircle className="w-3 h-3" />
                      <span>Test</span>
                    </a>
                  </div>
                </div>
                <input
                  type="text"
                  value={supportWhatsapp}
                  onChange={e => setSupportWhatsapp(e.target.value)}
                  placeholder="Enter official WhatsApp support number"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Support Helpline Phone</label>
                <input
                  type="text"
                  value={supportPhone}
                  onChange={e => setSupportPhone(e.target.value)}
                  placeholder="Enter official helpline phone"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="pt-4 sm:pt-5">
                <label className="flex items-start gap-3 cursor-pointer p-3 rounded-xl border border-slate-200 bg-slate-50">
                  <input
                    type="checkbox"
                    checked={isMaintenance}
                    onChange={e => setIsMaintenance(e.target.checked)}
                    className="mt-0.5 w-4 h-4 text-rose-600 rounded border-slate-300 focus:ring-rose-500"
                  />
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">Enable Maintenance Mode</span>
                    <span className="text-[11px] text-slate-500">
                      Blocks non-admin logins in the Android APK until disabled.
                    </span>
                  </div>
                </label>
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100 flex justify-end">
            <button
              type="submit"
              disabled={isSaving || !dbMeta.isLiveDb}
              className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-sm transition-all cursor-pointer flex items-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : !dbMeta.isLiveDb ? (
                <>
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Save Unavailable (public.app_settings Pending SQL)</span>
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Global Settings</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* Maintenance Mode Confirmation Modal */}
      {showMaintenanceConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2 text-rose-700 font-bold text-sm">
                <ShieldAlert className="w-5 h-5 text-rose-600" />
                <span>Confirm Maintenance Mode Activation</span>
              </div>
              <button
                type="button"
                onClick={() => setShowMaintenanceConfirm(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Enabling <strong className="text-rose-700">Maintenance Mode</strong> will instruct the FINVOYAGE Android APK to block non-admin user logins and display your maintenance banner until you turn it off. Continue?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowMaintenanceConfirm(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMaintenanceConfirm(false);
                  executeSave();
                }}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg cursor-pointer"
              >
                Confirm &amp; Enable Maintenance Mode
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
