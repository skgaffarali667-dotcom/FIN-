import React, { useEffect, useState, useMemo, useRef } from 'react';
import { AppRelease } from './types/release';
import { fetchPublishedReleases, fetchAllReleasesAdmin, recordApkDownload } from './lib/releasesService';
import { triggerAndroidFriendlyDownload } from './lib/apkUtils';
import { Navbar } from './components/Navbar';
import { HeroDownload } from './components/HeroDownload';
import { WhatsNewSection } from './components/WhatsNewSection';
import { AndroidInstallGuide } from './components/AndroidInstallGuide';
import { VersionHistory } from './components/VersionHistory';
import { Sha256Verifier } from './components/Sha256Verifier';
import { Footer } from './components/Footer';
import { useSupportContacts } from './hooks/useSupportContacts';
import { PublicLiveMarketSection } from './components/PublicLiveMarketSection';
import { UserReferralDashboardModal } from './components/UserReferralDashboardModal';
import { AdminAuthView, PendingMfaSessionState } from './components/admin/AdminAuthView';
import { AdminDashboard } from './components/admin/AdminDashboard';
import {
  clearPasswordRecoveryObserved,
  getSupabase,
  isNetworkOnline,
  markPasswordRecoveryObserved,
  wasPasswordRecoveryEventObserved,
} from './lib/supabase';
import {
  validateCurrentAdminSession,
  signOutAdmin,
  extractRecoveryCallbackState,
  isRecoveryJwtSession,
  AdminAuthResult,
} from './lib/authService';
import { AuthenticatedAdminContext } from './types/finvoyage';
import { Loader2, WifiOff } from 'lucide-react';

const INITIAL_RECOVERY_STATE =
  typeof window !== 'undefined'
    ? extractRecoveryCallbackState(window.location.search, window.location.hash)
    : { isRecoveryCallback: false, hasRecoveryError: false };
const INITIAL_HAS_ADMIN_RECOVERY_QUERY =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search.replace(/^\?/, '')).get('admin_recovery') === '1';
const INITIAL_RECOVERY_ACTIVE =
  INITIAL_RECOVERY_STATE.isRecoveryCallback ||
  INITIAL_HAS_ADMIN_RECOVERY_QUERY ||
  wasPasswordRecoveryEventObserved();

export default function App() {
  const [isAdminView, setIsAdminView] = useState(INITIAL_RECOVERY_ACTIVE);
  const [adminUser, setAdminUser] = useState<string | null>(null);
  const [adminContext, setAdminContext] = useState<AuthenticatedAdminContext | null>(null);
  const [pendingMfaSession, setPendingMfaSession] = useState<PendingMfaSessionState | null>(null);
  const [isPasswordRecoveryMode, setIsPasswordRecoveryMode] = useState(
    INITIAL_RECOVERY_ACTIVE
  );
  const [passwordRecoveryError, setPasswordRecoveryError] = useState<string | null>(
    INITIAL_RECOVERY_STATE.hasRecoveryError
      ? INITIAL_RECOVERY_STATE.errorMessage || 'Invalid or expired password recovery link.'
      : null
  );
  const isPasswordRecoveryRef = useRef(INITIAL_RECOVERY_ACTIVE);
  const { contacts: supportContacts } = useSupportContacts();
  const [releases, setReleases] = useState<AppRelease[]>([]);
  const [releasesError, setReleasesError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isOnline, setIsOnline] = useState<boolean>(isNetworkOnline());
  const [showMemberPortal, setShowMemberPortal] = useState(false);

  const clearPasswordRecoveryState = () => {
    clearPasswordRecoveryObserved();
    isPasswordRecoveryRef.current = false;
    setIsPasswordRecoveryMode(false);
    setPasswordRecoveryError(null);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', `${window.location.pathname}#admin`);
    }
  };

  const applySessionCheckResult = (result: AdminAuthResult) => {
    if (isPasswordRecoveryRef.current) {
      return;
    }
    if (result.success && result.user && result.adminContext?.aal === 'aal2') {
      setAdminUser(result.user.email || result.adminContext.email || '');
      setAdminContext(result.adminContext);
      setPendingMfaSession(null);
      return;
    }

    setAdminUser(null);
    setAdminContext(null);
    if (result.mfaRequired && result.user && result.mfaStatus) {
      setPendingMfaSession({
        mode: result.mfaMode || 'challenge',
        email: result.user.email || '',
        userId: result.user.id,
        mfaStatus: result.mfaStatus,
      });
    } else {
      setPendingMfaSession(null);
    }
  };

  // Online-only enforcement listener
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      loadReleases();
      if (!isPasswordRecoveryRef.current) {
        validateCurrentAdminSession().then(applySessionCheckResult);
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Initial session check on mount and URL hash listening
  useEffect(() => {
    const handleHash = () => {
      if (window.location.hash === '#admin') {
        setIsAdminView(true);
      } else if (window.location.hash === '#member-portal' && !isPasswordRecoveryRef.current) {
        setShowMemberPortal(true);
      }
    };
    handleHash();
    window.addEventListener('hashchange', handleHash);

    const supabase = getSupabase();

    if (INITIAL_RECOVERY_ACTIVE) {
      markPasswordRecoveryObserved();
      isPasswordRecoveryRef.current = true;
      setIsPasswordRecoveryMode(true);
      setIsAdminView(true);
      if (
        INITIAL_RECOVERY_STATE.hasRecoveryError &&
        typeof window !== 'undefined' &&
        window.history?.replaceState
      ) {
        window.history.replaceState(null, '', `${window.location.pathname}#admin`);
      }
    } else if (supabase) {
      void supabase.auth.getSession().then(({ data }) => {
        if (
          wasPasswordRecoveryEventObserved() ||
          isRecoveryJwtSession(data?.session?.access_token)
        ) {
          markPasswordRecoveryObserved();
          isPasswordRecoveryRef.current = true;
          setIsPasswordRecoveryMode(true);
          setPasswordRecoveryError(null);
          setPendingMfaSession(null);
          setAdminUser(null);
          setAdminContext(null);
          setIsAdminView(true);
          return;
        }
        validateCurrentAdminSession().then(applySessionCheckResult);
      });
    } else {
      // Verify current active session with strict Admin Role + AAL2 MFA + Permission check on load
      validateCurrentAdminSession().then(applySessionCheckResult);
    }
    let authSubscription: { unsubscribe: () => void } | null = null;
    if (supabase) {
      const { data: listener } = supabase.auth.onAuthStateChange(async (event, session) => {
        if (event === 'PASSWORD_RECOVERY') {
          markPasswordRecoveryObserved();
          isPasswordRecoveryRef.current = true;
          setIsPasswordRecoveryMode(true);
          setPasswordRecoveryError(null);
          setPendingMfaSession(null);
          setAdminUser(null);
          setAdminContext(null);
          setIsAdminView(true);
          return;
        }
        if (event === 'SIGNED_OUT') {
          setAdminUser(null);
          setAdminContext(null);
          setPendingMfaSession(null);
          return;
        }
        // Let AdminAuthView control completion of MFA_CHALLENGE_VERIFIED or active PASSWORD_RECOVERY
        if (event === 'MFA_CHALLENGE_VERIFIED' || isPasswordRecoveryRef.current) {
          return;
        }
        if (session?.user) {
          const authCheck = await validateCurrentAdminSession();
          applySessionCheckResult(authCheck);
        }
      });
      authSubscription = listener.subscription;
    }

    return () => {
      window.removeEventListener('hashchange', handleHash);
      if (authSubscription) {
        authSubscription.unsubscribe();
      }
    };
  }, []);

  // Periodic, window-focus, and realtime admin_users session/permission/AAL2 validation while Admin Dashboard is open
  useEffect(() => {
    if (!isAdminView || !adminUser) return;

    const revalidate = async () => {
      const res = await validateCurrentAdminSession();
      applySessionCheckResult(res);
    };

    const handleRealtimeAdminChange = (event: Event) => {
      const detail = (event as CustomEvent<{ table?: string }>).detail;
      if (detail?.table === 'admin_users') {
        void revalidate();
      }
    };

    const intervalId = window.setInterval(revalidate, 60000);
    window.addEventListener('focus', revalidate);
    window.addEventListener('finvoyage:realtime', handleRealtimeAdminChange);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', revalidate);
      window.removeEventListener('finvoyage:realtime', handleRealtimeAdminChange);
    };
  }, [isAdminView, adminUser]);

  // Fetch releases whenever adminUser changes
  useEffect(() => {
    loadReleases();
  }, [adminUser]);

  const loadReleases = async () => {
    setIsLoading(true);
    setReleasesError(null);
    try {
      if (adminUser) {
        // Authenticated admin gets all releases (published + drafts)
        const res = await fetchAllReleasesAdmin();
        setReleases(res.releases);
        setReleasesError(res.error || null);
      } else {
        // Public users get ONLY published releases
        const res = await fetchPublishedReleases();
        setReleases(res.releases);
        setReleasesError(res.error || null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Failed to load releases:', err);
      setReleasesError(msg);
    } finally {
      setIsLoading(false);
    }
  };

  // Strictly published official releases for public portal components (defense-in-depth)
  const publishedReleases = useMemo(
    () =>
      releases.filter(
        r => r.is_published && r.package_name === 'com.aistudio.finvoyage.bktix'
      ),
    [releases]
  );

  // Find latest published release
  const latestPublishedRelease = useMemo(() => {
    if (publishedReleases.length === 0) return null;
    const markedLatest = publishedReleases.find(r => r.is_latest);
    if (markedLatest) return markedLatest;
    // Otherwise sort by version code descending
    return [...publishedReleases].sort((a, b) => b.version_code - a.version_code)[0];
  }, [publishedReleases]);

  const handleDownloadClick = () => {
    if (latestPublishedRelease) {
      recordApkDownload(latestPublishedRelease.id).catch(console.warn);
      triggerAndroidFriendlyDownload(
        latestPublishedRelease.apk_download_url,
        latestPublishedRelease.apk_file_name || `finvoyage-v${latestPublishedRelease.version_name}.apk`
      );
      return;
    }
    scrollToSection('overview');
  };

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleAdminLogout = async () => {
    await signOutAdmin();
    setAdminUser(null);
    setAdminContext(null);
    setPendingMfaSession(null);
    setIsAdminView(false);
    window.location.hash = '';
  };

  // Mount AdminAuthView immediately (do not wait on public releases fetch during password recovery or sign-in)
  if (isAdminView) {
    if (!adminUser || !adminContext || adminContext.aal !== 'aal2') {
      return (
        <>
          {!isOnline && (
            <div className="bg-rose-600 text-white px-4 py-2.5 text-xs font-bold flex items-center justify-center gap-2">
              <WifiOff className="w-4 h-4 shrink-0" />
              <span>Offline: Active online connection to Supabase is required for FINVOYAGE Admin login.</span>
            </div>
          )}
          <AdminAuthView
            pendingMfaSession={pendingMfaSession}
            onPendingMfaCleared={() => setPendingMfaSession(null)}
            passwordRecoveryMode={isPasswordRecoveryMode}
            passwordRecoveryError={passwordRecoveryError}
            onClearPasswordRecovery={clearPasswordRecoveryState}
            onAuthenticated={(email, ctx) => {
              if (ctx?.aal === 'aal2') {
                clearPasswordRecoveryState();
                setPendingMfaSession(null);
                setAdminUser(email);
                setAdminContext(ctx);
                loadReleases();
              }
            }}
            onCancel={() => {
              clearPasswordRecoveryObserved();
              isPasswordRecoveryRef.current = false;
              setIsPasswordRecoveryMode(false);
              setPasswordRecoveryError(null);
              setIsAdminView(false);
              if (typeof window !== 'undefined' && window.history?.replaceState) {
                window.history.replaceState(null, '', window.location.pathname);
              }
            }}
          />
        </>
      );
    }
  }

  // Admin Area — Strict AAL2 MFA Gate (render before public loading screen so release refreshes never unmount AdminDashboard)
  if (isAdminView && adminUser && adminContext && adminContext.aal === 'aal2') {
    return (
      <>
        {!isOnline && (
          <div className="bg-rose-600 text-white px-4 py-2.5 text-xs font-bold flex items-center justify-center gap-2 sticky top-0 z-50">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>
              No internet connection detected. All admin mutations (wallet updates, payouts, seats, settings, APK releases) are blocked until reconnected.
            </span>
          </div>
        )}
        <AdminDashboard
          adminEmail={adminUser}
          adminContext={adminContext}
          releases={releases}
          releasesError={releasesError}
          onRefreshReleases={loadReleases}
          onLogout={handleAdminLogout}
          onReturnToPublic={() => {
            setIsAdminView(false);
            window.location.hash = '';
          }}
        />
      </>
    );
  }

  if (isLoading && releases.length === 0) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500 gap-3 text-sm">
        <Loader2 className="w-5 h-5 text-blue-600 animate-spin" />
        <span>Loading FINVOYAGE APK Portal...</span>
      </div>
    );
  }

  // Public Download Portal
  return (
    <div className="min-h-screen flex flex-col bg-slate-50 selection:bg-blue-600 selection:text-white">
      {!isOnline && (
        <div className="bg-rose-600 text-white px-4 py-2 text-xs font-bold flex items-center justify-center gap-2">
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>Offline: Connect to the internet to check live FINVOYAGE APK versions and download binaries.</span>
        </div>
      )}

      <Navbar
        latestRelease={latestPublishedRelease}
        onDownloadClick={handleDownloadClick}
        isAdminView={false}
        onToggleAdmin={() => {
          setIsAdminView(true);
          window.location.hash = 'admin';
        }}
        onOpenMemberPortal={() => setShowMemberPortal(true)}
        supportContacts={supportContacts}
      />

      <main className="flex-1">
        {/* 1. Hero Download Section */}
        <HeroDownload
          release={latestPublishedRelease}
          errorMessage={releasesError}
          onScrollToInstall={() => scrollToSection('installation')}
          onScrollToVerify={() => scrollToSection('verify')}
        />

        {/* 1B. Live Trading Market (Strictly Read-Only Public Feed) */}
        <PublicLiveMarketSection />

        {/* 2. What's New / Changelog */}
        <WhatsNewSection
          release={latestPublishedRelease}
          onScrollToInstall={() => scrollToSection('installation')}
        />

        {/* 3. Android Installation Guide */}
        <AndroidInstallGuide supportContacts={supportContacts} />

        {/* 4. Release History (Published only) */}
        <VersionHistory releases={publishedReleases} />

        {/* 5. Cryptographic SHA-256 Verifier (Published only) */}
        <Sha256Verifier
          latestRelease={latestPublishedRelease}
          allReleases={publishedReleases}
        />
      </main>

      <Footer
        isAdminView={false}
        onToggleAdmin={() => {
          setIsAdminView(true);
          window.location.hash = 'admin';
        }}
        supportContacts={supportContacts}
      />

      <UserReferralDashboardModal
        isOpen={showMemberPortal}
        onClose={() => {
          setShowMemberPortal(false);
          if (typeof window !== 'undefined' && window.location.hash === '#member-portal') {
            window.history.replaceState(null, '', window.location.pathname);
          }
        }}
      />
    </div>
  );
}
