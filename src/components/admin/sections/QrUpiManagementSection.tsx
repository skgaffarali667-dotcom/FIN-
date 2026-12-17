import React, { useState, useEffect, useRef } from 'react';
import {
  QrCode,
  Save,
  CheckCircle2,
  Upload,
  Smartphone,
  Copy,
  Check,
  Loader2,
  AlertTriangle,
  ShieldCheck,
} from 'lucide-react';
import { PaymentQrSettings, VERIFIED_MERCHANT_UPI_ID } from '../../../types/finvoyage';
import {
  fetchPaymentQrSettingsWithMeta,
  savePaymentQrSettings,
  uploadQrCodeImage,
} from '../../../lib/finvoyageService';
import finvoyageLogo from '../../../assets/images/finvoyage_logo_1793988190637.jpg';

interface QrUpiManagementSectionProps {
  onRefresh: () => void;
}

const ALL_PAYMENT_METHODS = ['Google Pay', 'PhonePe', 'Paytm', 'BHIM UPI', 'Dynamic QR'];

export const QrUpiManagementSection: React.FC<QrUpiManagementSectionProps> = ({ onRefresh }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [settings, setSettings] = useState<PaymentQrSettings | null>(null);
  const [upiId, setUpiId] = useState(VERIFIED_MERCHANT_UPI_ID);
  const [payeeName, setPayeeName] = useState('FINVOYAGE');
  const [qrImageUrl, setQrImageUrl] = useState(finvoyageLogo);
  const [instructions, setInstructions] = useState('');
  const [supportedMethods, setSupportedMethods] = useState<string[]>(ALL_PAYMENT_METHODS);
  const [minDeposit, setMinDeposit] = useState<number>(100);
  const [maxDeposit, setMaxDeposit] = useState<number>(50000);
  const [presetInput, setPresetInput] = useState<string>('500, 1000, 2000, 5000');
  const [isActive, setIsActive] = useState<boolean>(true);

  const [isUploadingQr, setIsUploadingQr] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [confirmUpiChange, setConfirmUpiChange] = useState(false);
  const [dbMeta, setDbMeta] = useState<{
    sourceTable: string | null;
    isLiveDb: boolean;
    error?: string;
  }>({ sourceTable: null, isLiveDb: false });

  useEffect(() => {
    fetchPaymentQrSettingsWithMeta().then(res => {
      const data = res.settings;
      setDbMeta({ sourceTable: res.sourceTable, isLiveDb: res.isLiveDb, error: res.error });
      setSettings(data);
      setUpiId(data.upi_id || VERIFIED_MERCHANT_UPI_ID);
      setPayeeName(data.payee_name || 'FINVOYAGE');
      setQrImageUrl(data.qr_image_url);
      setInstructions(data.payment_instructions || '');
      setSupportedMethods(data.supported_methods || ALL_PAYMENT_METHODS);
      setMinDeposit(data.min_deposit ?? 100);
      setMaxDeposit(data.max_deposit ?? 50000);
      setPresetInput((data.preset_amounts || [500, 1000, 2000, 5000]).join(', '));
      setIsActive(data.is_active !== false);
    });
  }, []);

  const handleQrFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploadingQr(true);
    setSaveError(null);
    try {
      const publicUrl = await uploadQrCodeImage(file);
      setQrImageUrl(publicUrl);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsUploadingQr(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const toggleMethod = (method: string) => {
    setSupportedMethods(prev =>
      prev.includes(method) ? prev.filter(m => m !== method) : [...prev, method]
    );
  };

  const executeSave = async () => {
    setIsSaving(true);
    setSaveSuccess(false);
    setSaveError(null);
    setConfirmUpiChange(false);

    const parsedPresets = presetInput
      .split(',')
      .map(s => Number(s.trim()))
      .filter(n => Number.isFinite(n) && n > 0);

    try {
      const updated = await savePaymentQrSettings({
        upi_id: upiId.trim(),
        payee_name: payeeName.trim(),
        qr_image_url: qrImageUrl.trim(),
        payment_instructions: instructions.trim(),
        supported_methods: supportedMethods,
        min_deposit: Number(minDeposit) || 100,
        max_deposit: Number(maxDeposit) || 50000,
        preset_amounts: parsedPresets.length > 0 ? parsedPresets : [500, 1000, 2000, 5000],
        is_active: isActive,
      });
      setSettings(updated);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3500);
      onRefresh();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (upiId.trim() !== VERIFIED_MERCHANT_UPI_ID) {
      setConfirmUpiChange(true);
      return;
    }
    executeSave();
  };

  const handleCopyUpi = async () => {
    try {
      await navigator.clipboard.writeText(upiId);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = upiId;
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
    setCopiedUpi(true);
    setTimeout(() => setCopiedUpi(false), 2000);
  };

  const previewPresets = presetInput
    .split(',')
    .map(s => Number(s.trim()))
    .filter(n => Number.isFinite(n) && n > 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <QrCode className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-bold text-slate-900">QR Code &amp; UPI Payment Gateway</h2>
          </div>
          <p className="text-xs text-slate-500">
            Configure the live merchant UPI ID, QR image uploaded to Supabase Storage, payment instructions, deposit limits, and preset amounts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold ${
              dbMeta.isLiveDb
                ? 'bg-blue-50 border-blue-200 text-blue-800'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
          >
            <span>
              {dbMeta.isLiveDb
                ? `Live: public.${dbMeta.sourceTable}`
                : 'Pending SQL Migration (Preview Defaults)'}
            </span>
          </div>
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span className="font-semibold text-emerald-900">Verified UPI:</span>
            <code className="font-mono font-bold text-emerald-700">{VERIFIED_MERCHANT_UPI_ID}</code>
          </div>
        </div>
      </div>

      {!dbMeta.isLiveDb && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">
              public.payment_settings is not provisioned in Supabase (Showing Preview Defaults Only)
            </span>
            <span className="text-[11px] text-amber-800 block mt-0.5">
              {dbMeta.error ||
                'Changes cannot be persisted live until the Master SQL Migration creates public.payment_settings.'}
            </span>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Editor Form */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
              Payment Gateway Configuration
            </h3>
            <label className="inline-flex items-center gap-2 text-xs font-bold cursor-pointer">
              <input
                type="checkbox"
                checked={isActive}
                onChange={e => setIsActive(e.target.checked)}
                className="w-4 h-4 text-blue-600 rounded"
              />
              <span className={isActive ? 'text-emerald-700' : 'text-rose-600'}>
                {isActive ? 'Gateway Active' : 'Gateway Paused'}
              </span>
            </label>
          </div>

          {saveError && (
            <div className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{saveError}</span>
            </div>
          )}

          {saveSuccess && (
            <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-bold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>Gateway settings saved in public.payment_settings!</span>
            </div>
          )}

          <form onSubmit={handleSaveSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  Active UPI ID <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    required
                    value={upiId}
                    onChange={e => setUpiId(e.target.value)}
                    placeholder={`e.g. ${VERIFIED_MERCHANT_UPI_ID}`}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
                  />
                  <button
                    type="button"
                    onClick={handleCopyUpi}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded cursor-pointer"
                    title="Copy UPI ID"
                  >
                    {copiedUpi ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  Merchant / Payee Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={payeeName}
                  onChange={e => setPayeeName(e.target.value)}
                  placeholder="FINVOYAGE"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-bold text-slate-800">
                  QR Code Image (Upload or Hosted URL) <span className="text-red-500">*</span>
                </label>
                <button
                  type="button"
                  disabled={isUploadingQr}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                >
                  {isUploadingQr ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                  <span>{isUploadingQr ? 'Uploading to Storage...' : 'Upload QR Image File'}</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleQrFileSelected}
                  className="hidden"
                />
              </div>
              <input
                type="text"
                required
                value={qrImageUrl}
                onChange={e => setQrImageUrl(e.target.value)}
                placeholder="https://.../storage/v1/object/public/qr-codes/..."
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Min Deposit (₹)</label>
                <input
                  type="number"
                  min={10}
                  value={minDeposit}
                  onChange={e => setMinDeposit(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Max Deposit (₹)</label>
                <input
                  type="number"
                  min={100}
                  value={maxDeposit}
                  onChange={e => setMaxDeposit(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Preset Amounts (₹)</label>
                <input
                  type="text"
                  value={presetInput}
                  onChange={e => setPresetInput(e.target.value)}
                  placeholder="500, 1000, 2000, 5000"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-800 mb-1.5">Supported UPI Methods</label>
              <div className="flex flex-wrap gap-2">
                {ALL_PAYMENT_METHODS.map(m => (
                  <label
                    key={m}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer ${
                      supportedMethods.includes(m)
                        ? 'bg-blue-50 border-blue-200 text-blue-900 font-bold'
                        : 'bg-slate-50 border-slate-200 text-slate-500'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={supportedMethods.includes(m)}
                      onChange={() => toggleMethod(m)}
                      className="rounded text-blue-600"
                    />
                    <span>{m}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-800 mb-1">Payment Instructions (Shown in APK)</label>
              <textarea
                rows={3}
                value={instructions}
                onChange={e => setInstructions(e.target.value)}
                placeholder="Instructions shown to users before submitting UTR..."
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
              />
            </div>

            <button
              type="submit"
              disabled={isSaving || !dbMeta.isLiveDb}
              className="mt-2 w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-sm transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Synchronizing with APK...</span>
                </>
              ) : !dbMeta.isLiveDb ? (
                <>
                  <AlertTriangle className="w-4 h-4" />
                  <span>Save Unavailable (public.payment_settings Pending SQL)</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>Save &amp; Push to Android APK</span>
                </>
              )}
            </button>
          </form>
        </div>

        {/* Live APK Preview Card */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-4 text-xs font-bold text-slate-700">
            <span className="flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-blue-600" />
              <span>Live Android APK Deposit Preview</span>
            </span>
            <span
              className={`text-[10px] px-2 py-0.5 rounded font-bold ${
                isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
              }`}
            >
              {isActive ? 'ACTIVE' : 'PAUSED'}
            </span>
          </div>

          <div className="max-w-[290px] mx-auto bg-slate-900 rounded-3xl p-4 text-white shadow-xl border-4 border-slate-800 text-center">
            <div className="w-16 h-1 bg-slate-700 rounded-full mx-auto mb-3" />
            <h4 className="text-xs font-bold text-blue-400">FINVOYAGE Add Funds</h4>
            <p className="text-[10px] text-slate-400 mb-2">
              Min ₹{minDeposit} · Max ₹{maxDeposit.toLocaleString()}
            </p>

            <div className="p-3 bg-white rounded-xl inline-block shadow-inner mb-3">
              <img
                src={qrImageUrl || finvoyageLogo}
                alt="Payment QR"
                className="w-36 h-36 object-contain mx-auto"
              />
            </div>

            {previewPresets.length > 0 && (
              <div className="flex flex-wrap justify-center gap-1 mb-3">
                {previewPresets.slice(0, 4).map(amt => (
                  <span
                    key={amt}
                    className="px-2 py-0.5 bg-slate-800 border border-slate-700 rounded text-[10px] font-mono text-blue-300"
                  >
                    ₹{amt}
                  </span>
                ))}
              </div>
            )}

            <div className="bg-slate-800/90 p-2.5 rounded-xl text-left text-[11px] mb-2">
              <span className="text-[9px] text-slate-400 block">Verified Merchant UPI:</span>
              <span className="font-mono font-bold text-emerald-400 select-all block truncate">
                {upiId || VERIFIED_MERCHANT_UPI_ID}
              </span>
              <span className="text-[9px] text-slate-400 block mt-1">Merchant:</span>
              <span className="font-semibold text-slate-200 block truncate">
                {payeeName || 'FINVOYAGE'}
              </span>
            </div>

            <p className="text-[9px] text-slate-400 leading-relaxed">
              {instructions || 'Scan QR or pay via UPI, then enter your 12-digit UTR reference.'}
            </p>
          </div>
        </div>
      </div>

      {/* UPI Change Safeguard Modal */}
      {confirmUpiChange && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl text-xs space-y-4">
            <div className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-base font-bold text-slate-900">Verify Merchant UPI Change</h3>
            </div>
            <p className="text-slate-600 leading-relaxed">
              Your verified production merchant UPI ID is <code className="font-mono font-bold text-slate-900">{VERIFIED_MERCHANT_UPI_ID}</code>. You entered{' '}
              <code className="font-mono font-bold text-rose-700">{upiId}</code>. Confirm only if you intentionally rotated your live merchant UPI ID.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setUpiId(VERIFIED_MERCHANT_UPI_ID);
                  setConfirmUpiChange(false);
                }}
                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg font-semibold text-slate-700 cursor-pointer"
              >
                Restore {VERIFIED_MERCHANT_UPI_ID}
              </button>
              <button
                type="button"
                onClick={executeSave}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold cursor-pointer"
              >
                Save New UPI ID
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
