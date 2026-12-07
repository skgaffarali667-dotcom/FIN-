import React, { useEffect, useState, useMemo } from 'react';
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
import { AdminAuthView, PendingMfaSessionState } from './components/admin/AdminAuthView';
import { AdminDashboard } from './components/admin/AdminDashboard';
import { getSupabase, isNetworkOnline } from './lib/supabase';
import { validateCurrentAdminSession, signOutAdmin, AdminAuthResult } from './lib/authService';
import { AuthenticatedAdminContext } from './types/finvoyage';
import { Loader2, WifiOff } from 'lucide-react';

export default function App() {
  const [isAdminView, setIsAdminView] = useState(false);
  const [adminUser, setAdminUser] = useState<string | null>(null);
  const [adminContext, setAdminContext] = useState<AuthenticatedAdminContext | null>(null);
  const [pendingMfaSession, setPendingMfaSession] = useState<PendingMfaSessionState | null>(null);
  const [releases, setReleases] = useState<AppRelease[]>([]);
  const [releasesError, setReleasesError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isOnline, setIsOnline] = useState<boolean>(isNetworkOnline());

  const applySessionCheckResult = (result: AdminAuthResult) => {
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
      validateCurrentAdminSession().then(applySessionCheckResult);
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
      }
    };
    handleHash();
    window.addEventListener('hashchange', handleHash);

    // Verify current active session with strict Admin Role + AAL2 MFA + Permission check on load
    validateCurrentAdminSession().then(applySessionCheckResult);

    const supabase = getSupabase();
    let authSubscription: { unsubscribe: () => void } | null = null;
    if (supabase) {
      const { data: listener } = supabase.auth.onAuthStateChange(async (event, session) => {
        if (event === 'SIGNED_OUT') {
          setAdminUser(null);
          setAdminContext(null);
          setPendingMfaSession(null);
          return;
        }
        // Let AdminAuthView control completion of MFA_CHALLENGE_VERIFIED during interactive login/enrollment
        if (event === 'MFA_CHALLENGE_VERIFIED') {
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

  // Periodic & window-focus session/permission/AAL2 validation while Admin Dashboard is open
  useEffect(() => {
    if (!isAdminView || !adminUser) return;

    const revalidate = async () => {
      const res = await validateCurrentAdminSession();
      applySessionCheckResult(res);
    };

    const intervalId = window.setInterval(revalidate, 60000);
    window.addEventListener('focus', revalidate);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', revalidate);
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

  // Find latest published release
  const latestPublishedRelease = useMemo(() => {
    const published = releases.filter(r => r.is_published);
    if (published.length === 0) return null;
    const markedLatest = published.find(r => r.is_latest);
    if (markedLatest) return markedLatest;
    // Otherwise sort by version code descending
    return [...published].sort((a, b) => b.version_code - a.version_code)[0];
  }, [releases]);

  const handleDownloadClick = () => {
    if (latestPublishedRelease) {
      recordApkDownload(latestPublishedRelease.id).catch(console.warn);
      triggerAndroidFriendlyDownload(
        latestPublishedRelease.apk_download_url,
        latestPublishedRelease.apk_file_name || `finvoyage-v${latestPublishedRelease.version_name}.apk`
      );
    }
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

  if (isLoading && releases.length === 0) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500 gap-3 text-sm">
        <Loader2 className="w-5 h-5 text-blue-600 animate-spin" />
        <span>Loading FINVOYAGE APK Portal...</span>
      </div>
    );
  }

  // Admin Area — Strict AAL2 MFA Gate (never mount AdminDashboard without verified AAL2 adminContext)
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
            onAuthenticated={(email, ctx) => {
              if (ctx?.aal === 'aal2') {
                setPendingMfaSession(null);
                setAdminUser(email);
                setAdminContext(ctx);
                loadReleases();
              }
            }}
            onCancel={() => {
              setIsAdminView(false);
              window.location.hash = '';
            }}
          />
        </>
      );
    }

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
      />

      <main className="flex-1">
        {/* 1. Hero Download Section */}
        <HeroDownload
          release={latestPublishedRelease}
          errorMessage={releasesError}
          onScrollToInstall={() => scrollToSection('installation')}
          onScrollToVerify={() => scrollToSection('verify')}
        />

        {/* 2. What's New / Changelog */}
        <WhatsNewSection
          release={latestPublishedRelease}
          onScrollToInstall={() => scrollToSection('installation')}
        />

        {/* 3. Android Installation Guide */}
        <AndroidInstallGuide />

        {/* 4. Release History (Published only) */}
        <VersionHistory releases={releases} />

        {/* 5. Cryptographic SHA-256 Verifier */}
        <Sha256Verifier
          latestRelease={latestPublishedRelease}
          allReleases={releases}
        />
      </main>

      <Footer
        isAdminView={false}
        onToggleAdmin={() => {
          setIsAdminView(true);
          window.location.hash = 'admin';
        }}
      />
    </div>
  );
}
