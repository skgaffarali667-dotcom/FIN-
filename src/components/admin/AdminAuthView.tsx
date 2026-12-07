import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Lock,
  Mail,
  Key,
  ShieldCheck,
  AlertCircle,
  ArrowLeft,
  Loader2,
  ShieldAlert,
  Eye,
  EyeOff,
  Smartphone,
  Copy,
  Check,
  KeyRound,
  LogOut,
  Download,
  RefreshCw,
} from 'lucide-react';
import {
  cancelUnverifiedTotpEnrollment,
  generateAdminRecoveryCodes,
  getOtpRateLimitState,
  signInAdmin,
  signOutAdmin,
  startTotpMfaEnrollment,
  verifyRecoveryCodeAndCompleteAdminLogin,
  verifyTotpAndCompleteAdminLogin,
} from '../../lib/authService';
import { logAdminActivity } from '../../lib/finvoyageService';
import { AuthenticatedAdminContext, MfaAssuranceStatus } from '../../types/finvoyage';

type AuthStep = 'credentials' | 'challenge' | 'enroll' | 'recovery_codes_once';

export interface PendingMfaSessionState {
  mode: 'challenge' | 'enroll';
  email: string;
  userId: string;
  mfaStatus: MfaAssuranceStatus;
}

interface AdminAuthViewProps {
  onAuthenticated: (email: string, context?: AuthenticatedAdminContext) => void;
  onCancel: () => void;
  pendingMfaSession?: PendingMfaSessionState | null;
  onPendingMfaCleared?: () => void;
}

export const AdminAuthView: React.FC<AdminAuthViewProps> = ({
  onAuthenticated,
  onCancel,
  pendingMfaSession,
  onPendingMfaCleared,
}) => {
  const [step, setStep] = useState<AuthStep>(
    pendingMfaSession ? pendingMfaSession.mode : 'credentials'
  );
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [pendingEmail, setPendingEmail] = useState(pendingMfaSession?.email || '');
  const [pendingUserId, setPendingUserId] = useState(pendingMfaSession?.userId || '');
  const [mfaStatus, setMfaStatus] = useState<MfaAssuranceStatus | null>(
    pendingMfaSession?.mfaStatus || null
  );
  const [selectedFactorId, setSelectedFactorId] = useState<string>(
    pendingMfaSession?.mfaStatus?.verifiedTotpFactors[0]?.id || ''
  );

  // Ephemeral enrollment state (never stored in localStorage)
  const [enrollFactorId, setEnrollFactorId] = useState('');
  const [enrollQrDataUrl, setEnrollQrDataUrl] = useState('');
  const [enrollSecret, setEnrollSecret] = useState('');
  const [enrollFriendlyName, setEnrollFriendlyName] = useState('FINVOYAGE Authenticator');
  const [showManualKey, setShowManualKey] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Verification / Recovery inputs
  const [otpCode, setOtpCode] = useState('');
  const [useRecoveryMode, setUseRecoveryMode] = useState(false);
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');

  // Post-enrollment one-time recovery codes
  const [generatedBackupCodes, setGeneratedBackupCodes] = useState<string[]>([]);
  const [savedBackupAcknowledged, setSavedBackupAcknowledged] = useState(false);
  const [copiedBackupCodes, setCopiedBackupCodes] = useState(false);
  const [completedAuth, setCompletedAuth] = useState<{
    email: string;
    context?: AuthenticatedAdminContext;
  } | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const isSubmittingCredentialsRef = useRef(false);
  const enrollInFlightRef = useRef(false);

  // Sync if App.tsx detects an existing AAL1 Supabase session on mount/reload
  useEffect(() => {
    if (!pendingMfaSession || step !== 'credentials' || isSubmittingCredentialsRef.current) return;
    setPendingEmail(pendingMfaSession.email);
    setPendingUserId(pendingMfaSession.userId);
    setMfaStatus(pendingMfaSession.mfaStatus);
    if (pendingMfaSession.mode === 'challenge') {
      setSelectedFactorId(pendingMfaSession.mfaStatus.verifiedTotpFactors[0]?.id || '');
      setStep('challenge');
    } else if (pendingMfaSession.mode === 'enroll' && !enrollFactorId) {
      setStep('enroll');
      void beginTotpEnrollment();
    }
  }, [pendingMfaSession, step, enrollFactorId]);

  // Cooldown countdown ticker
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const clearEphemeralEnrollmentState = () => {
    setEnrollFactorId('');
    setEnrollQrDataUrl('');
    setEnrollSecret('');
    setShowManualKey(false);
    setOtpCode('');
  };

  const beginTotpEnrollment = async () => {
    if (enrollInFlightRef.current) return;
    enrollInFlightRef.current = true;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await startTotpMfaEnrollment('FINVOYAGE Authenticator');
      if (!res.success || !res.factorId || !res.uri) {
        setErrorMessage(res.error || 'Unable to generate Authenticator QR code.');
        return;
      }

      // Render QR locally as safe PNG data URL from the otpauth:// URI returned by Supabase Auth
      let safeQrUrl = '';
      try {
        safeQrUrl = await QRCode.toDataURL(res.uri, {
          width: 220,
          margin: 2,
          color: { dark: '#0f172a', light: '#ffffff' },
        });
      } catch {
        if (
          res.qrCodeSvgDataUrl &&
          /^data:image\/(svg\+xml|png|jpeg);/i.test(res.qrCodeSvgDataUrl)
        ) {
          safeQrUrl = res.qrCodeSvgDataUrl;
        }
      }

      setEnrollFactorId(res.factorId);
      setEnrollQrDataUrl(safeQrUrl);
      setEnrollSecret(res.secret || '');
      setEnrollFriendlyName(res.friendlyName || 'FINVOYAGE Authenticator');
      setOtpCode('');
      setStep('enroll');
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      enrollInFlightRef.current = false;
      setIsLoading(false);
    }
  };

  const finalizeAdminEntry = async (
    email: string,
    context?: AuthenticatedAdminContext,
    isFirstEnrollment = false
  ) => {
    clearEphemeralEnrollmentState();
    setRecoveryCodeInput('');
    setIdentifier('');
    setPassword('');
    setShowPassword(false);
    await logAdminActivity({
      action: isFirstEnrollment ? 'admin_mfa_enrolled_login' : 'admin_login_mfa_verified',
      module: 'auth',
      targetId: context?.userId,
      details: `Admin AAL2 MFA-verified login (${context?.role || 'admin'}) by ${email}`,
    });
    onPendingMfaCleared?.();
    onAuthenticated(email, context);
  };

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    isSubmittingCredentialsRef.current = true;
    setIsLoading(true);
    setErrorMessage(null);

    const cleanEmail = identifier.trim();

    if (!cleanEmail || !password || password.length === 0) {
      setErrorMessage('Please enter both your authorized Admin email address and password.');
      isSubmittingCredentialsRef.current = false;
      setIsLoading(false);
      return;
    }

    try {
      const result = await signInAdmin(cleanEmail, password);

      if (result.mfaRequired && result.user) {
        setPendingEmail(result.user.email || cleanEmail);
        setPendingUserId(result.user.id);
        setMfaStatus(result.mfaStatus || null);
        setPassword('');
        setShowPassword(false);
        setUseRecoveryMode(false);
        setOtpCode('');

        if (result.mfaMode === 'challenge') {
          setSelectedFactorId(result.mfaStatus?.verifiedTotpFactors[0]?.id || '');
          setStep('challenge');
          const rate = getOtpRateLimitState(result.user.id);
          setCooldownSeconds(rate.remainingSeconds);
        } else {
          setStep('enroll');
          await beginTotpEnrollment();
        }
        return;
      }

      if (!result.success) {
        setErrorMessage(
          result.error || 'Authentication failed. Check your Admin email and password.'
        );
        return;
      }

      if (result.user && result.adminContext?.aal === 'aal2') {
        await finalizeAdminEntry(result.user.email || cleanEmail, result.adminContext, false);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(`Sign-in error: ${msg}`);
    } finally {
      isSubmittingCredentialsRef.current = false;
      setIsLoading(false);
    }
  };

  const handleChallengeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownSeconds > 0) return;

    setIsLoading(true);
    setErrorMessage(null);

    try {
      if (useRecoveryMode) {
        const res = await verifyRecoveryCodeAndCompleteAdminLogin(recoveryCodeInput);
        if (!res.success) {
          if (res.remainingCooldownSec) setCooldownSeconds(res.remainingCooldownSec);
          if (res.mustReauthenticate) {
            setPassword('');
            setShowPassword(false);
            setOtpCode('');
            setRecoveryCodeInput('');
            setPendingEmail('');
            setPendingUserId('');
            setStep('credentials');
            onPendingMfaCleared?.();
          }
          setErrorMessage(res.error || 'Invalid recovery code.');
          setIsLoading(false);
          return;
        }
        if (res.user && res.adminContext) {
          await finalizeAdminEntry(res.user.email || pendingEmail, res.adminContext, false);
        }
        return;
      }

      const factorId =
        selectedFactorId || mfaStatus?.verifiedTotpFactors[0]?.id || '';
      if (!factorId) {
        setErrorMessage('No verified TOTP factor found. Starting enrollment...');
        await beginTotpEnrollment();
        setIsLoading(false);
        return;
      }

      const res = await verifyTotpAndCompleteAdminLogin(factorId, otpCode);
      if (!res.success) {
        if (res.remainingCooldownSec) setCooldownSeconds(res.remainingCooldownSec);
        if (res.mustReauthenticate) {
          setPassword('');
          setShowPassword(false);
          setOtpCode('');
          setPendingEmail('');
          setPendingUserId('');
          setStep('credentials');
          onPendingMfaCleared?.();
        }
        setErrorMessage(res.error || 'OTP verification failed.');
        setIsLoading(false);
        return;
      }

      if (res.user && res.adminContext) {
        await finalizeAdminEntry(res.user.email || pendingEmail, res.adminContext, false);
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleEnrollmentVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollFactorId || cooldownSeconds > 0) return;

    setIsLoading(true);
    setErrorMessage(null);

    try {
      const res = await verifyTotpAndCompleteAdminLogin(enrollFactorId, otpCode);
      if (!res.success) {
        if (res.remainingCooldownSec) setCooldownSeconds(res.remainingCooldownSec);
        if (res.mustReauthenticate) {
          await cancelUnverifiedTotpEnrollment(enrollFactorId);
          clearEphemeralEnrollmentState();
          setPassword('');
          setShowPassword(false);
          setPendingEmail('');
          setPendingUserId('');
          setStep('credentials');
          onPendingMfaCleared?.();
        }
        setErrorMessage(res.error || 'OTP verification failed. Please check device time sync and code.');
        setIsLoading(false);
        return;
      }

      const verifiedEmail = res.user?.email || pendingEmail;

      // Attempt native Supabase recovery codes generation once promoted to AAL2
      const backupRes = await generateAdminRecoveryCodes(false);
      if (backupRes.success && backupRes.codes && backupRes.codes.length > 0) {
        clearEphemeralEnrollmentState();
        setGeneratedBackupCodes(backupRes.codes);
        setSavedBackupAcknowledged(false);
        setCompletedAuth({ email: verifiedEmail, context: res.adminContext });
        setStep('recovery_codes_once');
        setIsLoading(false);
        return;
      }

      // If recovery codes aren't enabled on Supabase Auth server, finish AAL2 sign-in immediately
      await finalizeAdminEntry(verifiedEmail, res.adminContext, true);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleCancelMfaAndSignOut = async () => {
    setIsLoading(true);
    if (enrollFactorId) {
      await cancelUnverifiedTotpEnrollment(enrollFactorId);
    }
    clearEphemeralEnrollmentState();
    setGeneratedBackupCodes([]);
    setCompletedAuth(null);
    setIdentifier('');
    setPassword('');
    setShowPassword(false);
    setPendingEmail('');
    setPendingUserId('');
    setMfaStatus(null);
    setSelectedFactorId('');
    setUseRecoveryMode(false);
    setRecoveryCodeInput('');
    await signOutAdmin();
    onPendingMfaCleared?.();
    setStep('credentials');
    setErrorMessage(null);
    setIsLoading(false);
  };

  const handleCopySecret = async () => {
    if (!enrollSecret) return;
    try {
      await navigator.clipboard.writeText(enrollSecret);
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleCopyBackupCodes = async () => {
    if (generatedBackupCodes.length === 0) return;
    try {
      await navigator.clipboard.writeText(generatedBackupCodes.join('\n'));
      setCopiedBackupCodes(true);
      window.setTimeout(() => setCopiedBackupCodes(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleDownloadBackupCodes = () => {
    if (generatedBackupCodes.length === 0) return;
    const content = [
      'FINVOYAGE Central Admin — MFA Recovery Codes',
      `Account: ${completedAuth?.email || pendingEmail}`,
      `Generated: ${new Date().toISOString()}`,
      'Each code can be used ONCE if you lose access to your Authenticator app.',
      '------------------------------------------------------------',
      ...generatedBackupCodes,
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `finvoyage-admin-recovery-codes.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setSavedBackupAcknowledged(true);
  };

  return (
    <div className="min-h-[85vh] flex items-center justify-center py-12 px-4 sm:px-6 lg:px-8 bg-slate-50">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-xl border border-slate-200 p-8">
        <div className="flex items-center justify-between mb-6">
          <button
            type="button"
            onClick={step === 'credentials' ? onCancel : handleCancelMfaAndSignOut}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
          >
            {step === 'credentials' ? (
              <>
                <ArrowLeft className="w-4 h-4" />
                <span>ডাউনলোড পেজে ফিরে যান</span>
              </>
            ) : (
              <>
                <LogOut className="w-4 h-4" />
                <span>Sign Out &amp; Use Another Account</span>
              </>
            )}
          </button>

          {step !== 'credentials' && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold">
              <Smartphone className="w-3 h-3" />
              AAL2 2FA Required
            </span>
          )}
        </div>

        {/* Header */}
        <div className="text-center mb-6">
          <div className="w-12 h-12 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-inner">
            {step === 'credentials' ? (
              <Lock className="w-6 h-6" />
            ) : step === 'enroll' ? (
              <Smartphone className="w-6 h-6" />
            ) : step === 'recovery_codes_once' ? (
              <KeyRound className="w-6 h-6 text-emerald-600" />
            ) : (
              <ShieldCheck className="w-6 h-6" />
            )}
          </div>
          <h2 className="text-xl font-extrabold text-slate-900 tracking-tight">
            {step === 'credentials' && 'এডমিন লগইন (Admin Sign In)'}
            {step === 'challenge' && 'Authenticator 2FA Verification'}
            {step === 'enroll' && 'Set Up Authenticator 2FA'}
            {step === 'recovery_codes_once' && 'Save Your MFA Recovery Codes'}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            {step === 'credentials' &&
              'FINVOYAGE সেন্ট্রাল সুপার এডমিন ও পারমিশন-ভিত্তিক এডমিন কন্ট্রোল প্যানেল।'}
            {step === 'challenge' &&
              `Enter the 6-digit code from Google or Microsoft Authenticator for ${pendingEmail}.`}
            {step === 'enroll' &&
              `First-time 2FA setup required for ${pendingEmail} before entering the Admin Panel.`}
            {step === 'recovery_codes_once' &&
              'Store these single-use backup codes safely. They will not be shown again.'}
          </p>
        </div>

        {errorMessage && (
          <div className="mb-5 p-3.5 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2.5 text-xs text-red-800">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div className="leading-relaxed font-medium">{errorMessage}</div>
          </div>
        )}

        {/* STEP 1: EMAIL + PASSWORD */}
        {step === 'credentials' && (
          <form onSubmit={handleCredentialsSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="admin-login-email"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Authorized Admin Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="admin-login-email"
                  name="email"
                  type="email"
                  required
                  autoComplete="username"
                  value={identifier}
                  onChange={e => setIdentifier(e.target.value)}
                  placeholder="authorized-admin@domain.com"
                  className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="admin-login-password"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="text-[11px] text-blue-600 hover:text-blue-800 flex items-center gap-1 cursor-pointer"
                >
                  {showPassword ? (
                    <>
                      <EyeOff className="w-3 h-3" />
                      <span>Hide</span>
                    </>
                  ) : (
                    <>
                      <Eye className="w-3 h-3" />
                      <span>Show</span>
                    </>
                  )}
                </button>
              </div>
              <div className="relative">
                <Key className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="admin-login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-9 pr-10 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white font-mono"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full mt-2 py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm rounded-lg shadow-sm hover:shadow transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>যাচাই করা হচ্ছে (Verifying credentials)...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Continue to 2FA Verification</span>
                </>
              )}
            </button>
          </form>
        )}

        {/* STEP 2A: TOTP CHALLENGE (OR RECOVERY CODE) */}
        {step === 'challenge' && (
          <form onSubmit={handleChallengeSubmit} className="space-y-4">
            {mfaStatus && mfaStatus.verifiedTotpFactors.length > 1 && !useRecoveryMode && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Authenticator Device
                </label>
                <select
                  value={selectedFactorId}
                  onChange={e => setSelectedFactorId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
                >
                  {mfaStatus.verifiedTotpFactors.map(f => (
                    <option key={f.id} value={f.id}>
                      {f.friendlyName}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {!useRecoveryMode ? (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  6-Digit Authenticator Code
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  autoFocus
                  value={otpCode}
                  onChange={e => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="w-full py-3 px-4 text-center text-2xl font-mono font-bold tracking-[0.45em] bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
                />
                <p className="text-[11px] text-slate-500 mt-1.5 text-center">
                  Open Google Authenticator or Microsoft Authenticator and enter the 6-digit code.
                </p>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Backup Recovery Code
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={recoveryCodeInput}
                  onChange={e => setRecoveryCodeInput(e.target.value.toUpperCase())}
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  className="w-full py-2.5 px-3 text-center text-sm font-mono font-bold tracking-wider bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
                />
                <p className="text-[11px] text-slate-500 mt-1.5">
                  Sub-Admins without recovery codes can ask a Super Admin to reset their MFA factor.
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={
                isLoading ||
                cooldownSeconds > 0 ||
                (!useRecoveryMode && otpCode.length !== 6) ||
                (useRecoveryMode && recoveryCodeInput.trim().length < 8)
              }
              className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm rounded-lg shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Verifying Code (AAL2)...</span>
                </>
              ) : cooldownSeconds > 0 ? (
                <span>Try again in {cooldownSeconds}s</span>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>{useRecoveryMode ? 'Verify Recovery Code' : 'Verify & Open Admin Panel'}</span>
                </>
              )}
            </button>

            <div className="flex items-center justify-between pt-2 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setUseRecoveryMode(!useRecoveryMode);
                  setErrorMessage(null);
                }}
                className="text-blue-600 hover:underline font-medium cursor-pointer"
              >
                {useRecoveryMode
                  ? 'Use 6-digit Authenticator app code instead'
                  : 'Lost Authenticator? Use a recovery code'}
              </button>
            </div>
          </form>
        )}

        {/* STEP 2B: FIRST-TIME TOTP QR ENROLLMENT */}
        {step === 'enroll' && (
          <div className="space-y-4">
            {!enrollQrDataUrl && isLoading ? (
              <div className="py-10 text-center text-xs text-slate-500 space-y-2">
                <Loader2 className="w-6 h-6 animate-spin text-blue-600 mx-auto" />
                <p>Generating Authenticator QR setup from Supabase Auth...</p>
              </div>
            ) : (
              <>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-center space-y-3">
                  <div className="text-[11px] font-semibold text-slate-700">
                    1. Scan QR code with Google Authenticator or Microsoft Authenticator
                  </div>
                  {enrollQrDataUrl ? (
                    <div className="inline-block p-2.5 bg-white border border-slate-200 rounded-xl shadow-xs">
                      <img
                        src={enrollQrDataUrl}
                        alt="FINVOYAGE Admin TOTP QR Code"
                        className="w-44 h-44 mx-auto"
                      />
                    </div>
                  ) : (
                    <div className="p-4 text-xs text-amber-700 bg-amber-50 rounded-lg border border-amber-200">
                      QR preview unavailable. Use the manual setup key below or regenerate setup.
                    </div>
                  )}

                  {enrollSecret && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => setShowManualKey(!showManualKey)}
                        className="text-[11px] font-semibold text-blue-600 hover:underline cursor-pointer"
                      >
                        {showManualKey ? 'Hide manual setup key' : "Can't scan? Enter setup key manually"}
                      </button>
                      {showManualKey && (
                        <div className="mt-2 p-2 bg-white border border-slate-200 rounded-lg flex items-center justify-between gap-2">
                          <code className="text-[11px] font-mono text-slate-800 break-all select-all">
                            {enrollSecret}
                          </code>
                          <button
                            type="button"
                            onClick={handleCopySecret}
                            className="p-1.5 text-slate-500 hover:text-blue-600 rounded cursor-pointer shrink-0"
                            title="Copy setup key"
                          >
                            {copiedSecret ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="text-[10px] text-slate-400 font-mono">
                    Issuer: FINVOYAGE Admin · {enrollFriendlyName}
                  </div>
                </div>

                <form onSubmit={handleEnrollmentVerifySubmit} className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      2. Enter the 6-digit code to activate 2FA
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      required
                      value={otpCode}
                      onChange={e => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="000000"
                      className="w-full py-2.5 px-4 text-center text-xl font-mono font-bold tracking-[0.45em] bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
                    />
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void beginTotpEnrollment()}
                      disabled={isLoading}
                      className="px-3 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                      title="Regenerate QR code"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>New QR</span>
                    </button>
                    <button
                      type="submit"
                      disabled={isLoading || cooldownSeconds > 0 || otpCode.length !== 6}
                      className="flex-1 py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs rounded-lg shadow-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                      {isLoading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Activating 2FA...</span>
                        </>
                      ) : cooldownSeconds > 0 ? (
                        <span>Wait {cooldownSeconds}s</span>
                      ) : (
                        <>
                          <ShieldCheck className="w-4 h-4" />
                          <span>Verify &amp; Activate Authenticator</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        )}

        {/* STEP 2C: ONE-TIME RECOVERY CODES AFTER FIRST ENROLLMENT */}
        {step === 'recovery_codes_once' && completedAuth && (
          <div className="space-y-4">
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 leading-relaxed">
              Save these backup codes in a secure password manager. Each code works once if you lose your phone.
            </div>

            <div className="grid grid-cols-2 gap-2 p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono text-xs text-slate-800">
              {generatedBackupCodes.map(code => (
                <div key={code} className="bg-white border border-slate-200 rounded px-2.5 py-1.5 text-center font-bold">
                  {code}
                </div>
              ))}
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCopyBackupCodes}
                className="flex-1 py-2 px-3 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copiedBackupCodes ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedBackupCodes ? 'Copied' : 'Copy All'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadBackupCodes}
                className="flex-1 py-2 px-3 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download .txt</span>
              </button>
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={savedBackupAcknowledged}
                onChange={e => setSavedBackupAcknowledged(e.target.checked)}
                className="mt-0.5 rounded text-blue-600"
              />
              <span>I have safely stored these single-use MFA recovery codes.</span>
            </label>

            <button
              type="button"
              disabled={!savedBackupAcknowledged}
              onClick={() => void finalizeAdminEntry(completedAuth.email, completedAuth.context, true)}
              className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm rounded-lg shadow-sm cursor-pointer disabled:opacity-50"
            >
              Continue to Admin Dashboard
            </button>
          </div>
        )}

        <div className="mt-5 pt-3 border-t border-slate-100 text-center">
          <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
            <ShieldAlert className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>Supabase Auth TOTP (AAL2) &amp; Granular RBAC Protected</span>
          </div>
        </div>
      </div>
    </div>
  );
};
