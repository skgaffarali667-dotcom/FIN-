import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  ShieldCheck,
  Smartphone,
  KeyRound,
  X,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Copy,
  Check,
  Download,
  RefreshCw,
  Trash2,
  Lock,
} from 'lucide-react';
import {
  cancelUnverifiedTotpEnrollment,
  changeAdminPassword,
  generateAdminRecoveryCodes,
  getMfaAssuranceStatus,
  isRecentAuthenticationValid,
  startTotpMfaEnrollment,
  stepUpVerifyCurrentTotp,
  unenrollOldTotpFactor,
  verifyTotpAndCompleteAdminLogin,
} from '../../lib/authService';
import { logAdminActivity } from '../../lib/finvoyageService';
import { MfaAssuranceStatus } from '../../types/finvoyage';

interface AdminSecurityModalProps {
  isOpen: boolean;
  adminEmail: string;
  onClose: () => void;
}

export const AdminSecurityModal: React.FC<AdminSecurityModalProps> = ({
  isOpen,
  adminEmail,
  onClose,
}) => {
  const [status, setStatus] = useState<MfaAssuranceStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  // Recent auth step-up
  const [recentVerified, setRecentVerified] = useState(false);
  const [stepUpCode, setStepUpCode] = useState('');

  // Add / Replace Authenticator setup state (ephemeral, memory-only)
  const [showEnrollPanel, setShowEnrollPanel] = useState(false);
  const [deviceLabel, setDeviceLabel] = useState('FINVOYAGE Backup Authenticator');
  const [enrollFactorId, setEnrollFactorId] = useState('');
  const [enrollQrUrl, setEnrollQrUrl] = useState('');
  const [enrollSecret, setEnrollSecret] = useState('');
  const [enrollOtp, setEnrollOtp] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);

  // One-time recovery codes display
  const [newRecoveryCodes, setNewRecoveryCodes] = useState<string[]>([]);
  const [copiedCodes, setCopiedCodes] = useState(false);

  // Password change
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const loadMfaStatus = async () => {
    setIsLoading(true);
    try {
      const s = await getMfaAssuranceStatus();
      setStatus(s);
      setRecentVerified(isRecentAuthenticationValid(s));
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);
    setNewRecoveryCodes([]);
    setShowEnrollPanel(false);
    setEnrollFactorId('');
    setEnrollQrUrl('');
    setEnrollSecret('');
    setEnrollOtp('');
    setStepUpCode('');
    void loadMfaStatus();
  }, [isOpen]);

  if (!isOpen) return null;

  const handleStepUpVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    const factorId = status?.verifiedTotpFactors[0]?.id;
    if (!factorId) return;
    setBusyAction('stepup');
    setFeedback(null);
    const res = await stepUpVerifyCurrentTotp(factorId, stepUpCode);
    if (!res.success) {
      setFeedback({ type: 'error', message: res.error || 'OTP verification failed.' });
    } else {
      setStepUpCode('');
      setRecentVerified(true);
      setFeedback({
        type: 'success',
        message: 'Recent authentication confirmed for 10 minutes. Sensitive security changes unlocked.',
      });
      await loadMfaStatus();
    }
    setBusyAction(null);
  };

  const handleStartAddAuthenticator = async () => {
    if (!recentVerified) {
      setFeedback({
        type: 'error',
        message: 'Verify your current 6-digit Authenticator code first before adding or replacing a device.',
      });
      return;
    }
    setBusyAction('enroll_start');
    setFeedback(null);
    const res = await startTotpMfaEnrollment(deviceLabel.trim() || 'FINVOYAGE Authenticator');
    if (!res.success || !res.factorId || !res.uri) {
      setFeedback({ type: 'error', message: res.error || 'Could not start TOTP setup.' });
      setBusyAction(null);
      return;
    }

    let safeQr = '';
    try {
      safeQr = await QRCode.toDataURL(res.uri, { width: 196, margin: 2 });
    } catch {
      if (res.qrCodeSvgDataUrl && /^data:image\/(svg\+xml|png|jpeg);/i.test(res.qrCodeSvgDataUrl)) {
        safeQr = res.qrCodeSvgDataUrl;
      }
    }

    setEnrollFactorId(res.factorId);
    setEnrollQrUrl(safeQr);
    setEnrollSecret(res.secret || '');
    setEnrollOtp('');
    setShowEnrollPanel(true);
    setBusyAction(null);
  };

  const handleVerifyNewAuthenticator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollFactorId) return;
    setBusyAction('enroll_verify');
    setFeedback(null);
    const res = await verifyTotpAndCompleteAdminLogin(enrollFactorId, enrollOtp);
    if (!res.success) {
      setFeedback({ type: 'error', message: res.error || 'Failed verifying new Authenticator code.' });
      setBusyAction(null);
      return;
    }

    await logAdminActivity({
      action: 'admin_mfa_enrolled_additional',
      module: 'auth',
      details: `${adminEmail} enrolled and verified a new Authenticator factor (${deviceLabel})`,
    });

    setShowEnrollPanel(false);
    setEnrollFactorId('');
    setEnrollQrUrl('');
    setEnrollSecret('');
    setEnrollOtp('');
    setFeedback({
      type: 'success',
      message: 'New Authenticator app verified and active. You can now safely remove an old device if needed.',
    });
    await loadMfaStatus();
    setBusyAction(null);
  };

  const handleCancelNewEnroll = async () => {
    if (enrollFactorId) {
      await cancelUnverifiedTotpEnrollment(enrollFactorId);
    }
    setShowEnrollPanel(false);
    setEnrollFactorId('');
    setEnrollQrUrl('');
    setEnrollSecret('');
    setEnrollOtp('');
  };

  const handleRemoveOldFactor = async (factorId: string, friendlyName: string) => {
    setBusyAction(`remove-${factorId}`);
    setFeedback(null);
    const res = await unenrollOldTotpFactor(factorId);
    if (!res.success) {
      setFeedback({ type: 'error', message: res.error || 'Unable to remove TOTP factor.' });
    } else {
      await logAdminActivity({
        action: 'admin_mfa_factor_removed',
        module: 'auth',
        targetId: factorId,
        details: `${adminEmail} removed old Authenticator factor "${friendlyName}"`,
      });
      setFeedback({ type: 'success', message: `Removed Authenticator factor "${friendlyName}".` });
      await loadMfaStatus();
    }
    setBusyAction(null);
  };

  const handleGenerateRecoveryCodes = async (regenerate: boolean) => {
    if (!recentVerified) {
      setFeedback({
        type: 'error',
        message: 'Verify your current 6-digit Authenticator code first before generating new recovery codes.',
      });
      return;
    }
    setBusyAction('recovery');
    setFeedback(null);
    const res = await generateAdminRecoveryCodes(regenerate);
    if (!res.success || !res.codes) {
      setFeedback({ type: 'error', message: res.error || 'Unable to generate recovery codes.' });
    } else {
      setNewRecoveryCodes(res.codes);
      await logAdminActivity({
        action: regenerate ? 'admin_mfa_recovery_regenerated' : 'admin_mfa_recovery_generated',
        module: 'auth',
        details: `${adminEmail} ${regenerate ? 'regenerated' : 'generated'} ${res.codes.length} MFA backup recovery codes`,
      });
      setFeedback({
        type: 'success',
        message: 'Backup recovery codes generated. Copy or download them now — they are shown only once.',
      });
      await loadMfaStatus();
    }
    setBusyAction(null);
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recentVerified) {
      setFeedback({
        type: 'error',
        message: 'Verify your current 6-digit Authenticator code first before changing password.',
      });
      return;
    }
    if (newPassword.trim() !== confirmPassword.trim()) {
      setFeedback({ type: 'error', message: 'Passwords do not match.' });
      return;
    }
    setBusyAction('password');
    setFeedback(null);
    const res = await changeAdminPassword(newPassword);
    if (!res.success) {
      setFeedback({ type: 'error', message: res.error || 'Password update failed.' });
    } else {
      await logAdminActivity({
        action: 'admin_password_updated',
        module: 'auth',
        details: `${adminEmail} updated their Admin Auth password while AAL2 verified`,
      });
      setNewPassword('');
      setConfirmPassword('');
      setFeedback({ type: 'success', message: 'Admin password updated securely.' });
    }
    setBusyAction(null);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
      <div className="bg-white rounded-2xl max-w-2xl w-full border border-slate-200 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-white border-b border-slate-100 px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">
                Admin 2FA &amp; Account Security
              </h3>
              <p className="text-[11px] font-mono text-slate-500">{adminEmail}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6 text-xs">
          {feedback && (
            <div
              className={`p-3.5 rounded-xl border flex items-start gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              )}
              <span className="font-medium leading-relaxed">{feedback.message}</span>
            </div>
          )}

          {isLoading ? (
            <div className="py-10 text-center text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
              <span>Loading Supabase Auth MFA status...</span>
            </div>
          ) : (
            <>
              {/* Assurance Level Banner + Step-Up Auth */}
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-900">Authenticator Assurance Level:</span>
                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-mono font-bold text-[11px]">
                      {status?.currentLevel?.toUpperCase() || 'AAL2'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {recentVerified
                      ? 'Recent authentication verified (security modifications unlocked).'
                      : 'Enter a fresh 6-digit OTP below to unlock device replacement, recovery code regeneration, or password changes.'}
                  </p>
                </div>

                {!recentVerified && status && status.verifiedTotpFactors.length > 0 && (
                  <form onSubmit={handleStepUpVerify} className="flex items-center gap-2 shrink-0">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={stepUpCode}
                      onChange={e => setStepUpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="6-digit OTP"
                      className="w-28 px-2.5 py-1.5 text-center font-mono font-bold bg-white border border-slate-300 rounded-lg"
                    />
                    <button
                      type="submit"
                      disabled={busyAction === 'stepup' || stepUpCode.length !== 6}
                      className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      {busyAction === 'stepup' ? 'Verifying...' : 'Unlock'}
                    </button>
                  </form>
                )}
              </div>

              {/* Enrolled TOTP Factors */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-blue-600" />
                    <h4 className="font-bold text-slate-900">
                      Authenticator App Factors ({status?.verifiedTotpFactors.length || 0} Verified)
                    </h4>
                  </div>
                  {!showEnrollPanel && (
                    <button
                      type="button"
                      onClick={() => void handleStartAddAuthenticator()}
                      disabled={!recentVerified || busyAction === 'enroll_start'}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Add / Switch Authenticator App</span>
                    </button>
                  )}
                </div>

                <div className="space-y-2">
                  {status?.verifiedTotpFactors.map(factor => (
                    <div
                      key={factor.id}
                      className="flex items-center justify-between p-3 bg-white border border-slate-200 rounded-xl"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900">{factor.friendlyName}</span>
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                            Verified TOTP
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                          Added {new Date(factor.createdAt).toLocaleDateString()} · ID {factor.id.slice(0, 8)}...
                        </p>
                      </div>
                      {(status?.verifiedTotpFactors.length || 0) > 1 && (
                        <button
                          type="button"
                          disabled={!recentVerified || busyAction === `remove-${factor.id}`}
                          onClick={() => void handleRemoveOldFactor(factor.id, factor.friendlyName)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-rose-700 bg-rose-50 hover:bg-rose-100 rounded-lg font-bold cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {/* New Authenticator Enrollment Panel */}
                {showEnrollPanel && (
                  <div className="p-4 bg-blue-50/50 border border-blue-200 rounded-xl space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">
                        Enroll New Authenticator Device (Current device stays active until verified)
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCancelNewEnroll()}
                        className="text-slate-500 hover:text-slate-800 font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                      <div className="text-center bg-white p-3 rounded-xl border border-slate-200">
                        {enrollQrUrl && (
                          <img
                            src={enrollQrUrl}
                            alt="New Authenticator QR Code"
                            className="w-40 h-40 mx-auto"
                          />
                        )}
                        {enrollSecret && (
                          <div className="mt-2 flex items-center justify-center gap-1.5">
                            <code className="text-[10px] font-mono bg-slate-100 px-2 py-1 rounded break-all">
                              {enrollSecret}
                            </code>
                            <button
                              type="button"
                              onClick={async () => {
                                await navigator.clipboard.writeText(enrollSecret);
                                setCopiedSecret(true);
                                window.setTimeout(() => setCopiedSecret(false), 1500);
                              }}
                              className="p-1 text-slate-500 hover:text-blue-600 cursor-pointer"
                            >
                              {copiedSecret ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        )}
                      </div>
                      <form onSubmit={handleVerifyNewAuthenticator} className="space-y-3">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Device Label</label>
                          <input
                            type="text"
                            value={deviceLabel}
                            onChange={e => setDeviceLabel(e.target.value)}
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">
                            Enter 6-digit code from NEW app
                          </label>
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            required
                            value={enrollOtp}
                            onChange={e => setEnrollOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="000000"
                            className="w-full py-2 px-3 text-center text-lg font-mono font-bold tracking-[0.35em] bg-white border border-slate-200 rounded-lg"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={busyAction === 'enroll_verify' || enrollOtp.length !== 6}
                          className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg cursor-pointer disabled:opacity-50"
                        >
                          {busyAction === 'enroll_verify' ? 'Verifying...' : 'Verify New Device'}
                        </button>
                      </form>
                    </div>
                  </div>
                )}
              </div>

              {/* Backup Recovery Codes */}
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-amber-600" />
                    <div>
                      <h4 className="font-bold text-slate-900">MFA Backup Recovery Codes</h4>
                      <p className="text-[11px] text-slate-500">
                        {status?.recoveryCodes.supported
                          ? status.recoveryCodes.configured
                            ? `${status.recoveryCodes.remaining} of ${status.recoveryCodes.total} single-use recovery codes remaining`
                            : 'No recovery codes generated yet'
                          : status?.recoveryCodes.disabledReason || 'Recovery codes unavailable'}
                      </p>
                    </div>
                  </div>
                  {status?.recoveryCodes.supported && (
                    <button
                      type="button"
                      disabled={!recentVerified || busyAction === 'recovery'}
                      onClick={() => void handleGenerateRecoveryCodes(Boolean(status.recoveryCodes.configured))}
                      className="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold rounded-lg cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {busyAction === 'recovery'
                        ? 'Generating...'
                        : status.recoveryCodes.configured
                        ? 'Regenerate Backup Codes'
                        : 'Generate Backup Codes'}
                    </button>
                  )}
                </div>

                {newRecoveryCodes.length > 0 && (
                  <div className="p-4 bg-amber-50/70 border border-amber-200 rounded-xl space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-xs">
                      {newRecoveryCodes.map(c => (
                        <div key={c} className="bg-white border border-amber-200 rounded px-2 py-1 text-center font-bold text-slate-800">
                          {c}
                        </div>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(newRecoveryCodes.join('\n'));
                          setCopiedCodes(true);
                          window.setTimeout(() => setCopiedCodes(false), 1800);
                        }}
                        className="px-3 py-1.5 bg-white border border-amber-300 rounded-lg font-bold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedCodes ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedCodes ? 'Copied' : 'Copy All'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const blob = new Blob([newRecoveryCodes.join('\n')], { type: 'text/plain;charset=utf-8' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = 'finvoyage-admin-recovery-codes.txt';
                          document.body.appendChild(a);
                          a.click();
                          document.body.removeChild(a);
                          URL.revokeObjectURL(url);
                        }}
                        className="px-3 py-1.5 bg-white border border-amber-300 rounded-lg font-bold text-blue-700 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download .txt</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Password Update */}
              <form onSubmit={handlePasswordChange} className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-slate-600" />
                  <h4 className="font-bold text-slate-900">Change Admin Password</h4>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="password"
                    minLength={8}
                    required
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    placeholder="New password (min 8)"
                    className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-mono"
                  />
                  <input
                    type="password"
                    minLength={8}
                    required
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    placeholder="Confirm new password"
                    className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-mono"
                  />
                  <button
                    type="submit"
                    disabled={!recentVerified || busyAction === 'password'}
                    className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    {busyAction === 'password' ? 'Updating...' : 'Update Password'}
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
