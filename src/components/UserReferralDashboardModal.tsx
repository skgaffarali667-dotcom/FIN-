import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Gift,
  IndianRupee,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  UserPlus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { UserReferralDashboardData } from '../types/finvoyage';
import {
  authenticateMemberPortal,
  fetchMemberReferralDashboardWithSession,
  MemberPortalSessionBundle,
} from '../lib/finvoyageService';

interface UserReferralDashboardModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type PortalAuthMode = 'login' | 'signup';
type HistoryFilter = 'all' | 'credited' | 'pending';

export const UserReferralDashboardModal: React.FC<UserReferralDashboardModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [authMode, setAuthMode] = useState<PortalAuthMode>('login');
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [referralCode, setReferralCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Isolated strictly to React memory; never written to shared browser storage.
  const [sessionBundle, setSessionBundle] = useState<MemberPortalSessionBundle | null>(null);
  const [dashboard, setDashboard] = useState<UserReferralDashboardData | null>(null);

  const [copiedId, setCopiedId] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!isOpen) {
      setErrorMessage(null);
      setCopiedId(false);
    }
  }, [isOpen]);

  const filteredHistory = useMemo(() => {
    const items = dashboard?.history || [];
    const q = searchQuery.trim().toLowerCase();
    return items.filter(item => {
      if (historyFilter === 'credited' && item.commission_status !== 'credited') return false;
      if (
        historyFilter === 'pending' &&
        item.commission_status !== 'pending' &&
        item.commission_status !== 'disabled'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.referred_user_name.toLowerCase().includes(q) ||
        item.referred_user_referral_id.toLowerCase().includes(q)
      );
    });
  }, [dashboard, historyFilter, searchQuery]);

  if (!isOpen) return null;

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const res = await authenticateMemberPortal({
        mode: authMode,
        mobile,
        password,
        fullName: authMode === 'signup' ? fullName : undefined,
        email: authMode === 'signup' && email.trim() ? email.trim() : undefined,
        referralCode: authMode === 'signup' && referralCode.trim() ? referralCode.trim() : undefined,
      });
      setSessionBundle(res.session);
      setDashboard(res.dashboard);
      setPassword('');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to load your Referral Portal.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRefreshDashboard = async () => {
    if (!sessionBundle) return;
    setErrorMessage(null);
    setIsRefreshing(true);
    try {
      const updated = await fetchMemberReferralDashboardWithSession(sessionBundle);
      setDashboard(updated);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to refresh referral commission data.'
      );
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleSignOutMember = () => {
    setSessionBundle(null);
    setDashboard(null);
    setPassword('');
    setErrorMessage(null);
    setSearchQuery('');
    setHistoryFilter('all');
  };

  const handleCopyReferralId = () => {
    const code = dashboard?.my_referral_id;
    if (!code || typeof navigator === 'undefined' || !navigator.clipboard) return;
    navigator.clipboard.writeText(code).then(() => {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="member-referral-portal-title"
    >
      <div className="bg-white w-full max-w-4xl rounded-2xl border border-slate-200 shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
              <Gift className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="member-referral-portal-title"
                className="text-base font-extrabold text-slate-900 truncate"
              >
                FINVOYAGE Member Referral Dashboard
              </h2>
              <p className="text-xs text-slate-500 truncate">
                Track your Referral ID, invited members, and verified first-deposit commissions
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {sessionBundle && (
              <>
                <button
                  type="button"
                  onClick={handleRefreshDashboard}
                  disabled={isRefreshing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={handleSignOutMember}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Referral Portal"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          {errorMessage && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span className="font-medium leading-relaxed">{errorMessage}</span>
            </div>
          )}

          {!dashboard ? (
            <div className="grid grid-cols-1 lg:grid-cols-5 gap-6 items-start">
              {/* Auth Card */}
              <div className="lg:col-span-3 bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('login');
                      setErrorMessage(null);
                    }}
                    className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                      authMode === 'login'
                        ? 'bg-white text-blue-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Member Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('signup');
                      setErrorMessage(null);
                    }}
                    className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                      authMode === 'signup'
                        ? 'bg-white text-blue-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Create Account
                  </button>
                </div>

                <form onSubmit={handleAuthSubmit} className="space-y-4">
                  {authMode === 'signup' && (
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1.5">
                        Full Name
                      </label>
                      <input
                        type="text"
                        required
                        minLength={2}
                        value={fullName}
                        onChange={e => setFullName(e.target.value)}
                        placeholder="Enter your full name"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      Registered Mobile Number (10 digits)
                    </label>
                    <input
                      type="tel"
                      required
                      inputMode="numeric"
                      value={mobile}
                      onChange={e => setMobile(e.target.value)}
                      placeholder="e.g. 9876543210"
                      className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      Account Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder="Minimum 6 characters"
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                    />
                  </div>

                  {authMode === 'signup' && (
                    <>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">
                          Email Address <span className="text-slate-400 font-medium">(Optional)</span>
                        </label>
                        <input
                          type="email"
                          value={email}
                          onChange={e => setEmail(e.target.value)}
                          placeholder="e.g. you@example.com (optional)"
                          className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">
                          Sponsor Referral Number{' '}
                          <span className="text-slate-400 font-medium">(Optional)</span>
                        </label>
                        <input
                          type="text"
                          value={referralCode}
                          onChange={e => setReferralCode(e.target.value.toUpperCase())}
                          placeholder="e.g. FV100001 (leave blank if none)"
                          className="w-full px-3.5 py-2.5 text-sm font-mono uppercase border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                        />
                        <p className="text-[11px] text-slate-500 mt-1">
                          Optional: leave blank to register normally, or enter an active member&apos;s Referral ID to link your sponsor.
                        </p>
                      </div>
                    </>
                  )}

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold rounded-xl shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>
                          {authMode === 'signup' ? 'Creating Account...' : 'Verifying Session...'}
                        </span>
                      </>
                    ) : (
                      <>
                        {authMode === 'signup' ? (
                          <UserPlus className="w-4 h-4" />
                        ) : (
                          <ShieldCheck className="w-4 h-4" />
                        )}
                        <span>
                          {authMode === 'signup'
                            ? 'Create Account & View Referral ID'
                            : 'Sign In to Referral Dashboard'}
                        </span>
                      </>
                    )}
                  </button>
                </form>
              </div>

              {/* How Referral Commission Works */}
              <div className="lg:col-span-2 bg-slate-50 border border-slate-200 rounded-2xl p-5 space-y-4">
                <div className="flex items-center gap-2 text-slate-900 font-bold text-sm">
                  <IndianRupee className="w-4 h-4 text-blue-600" />
                  <span>How Referral Commission Works</span>
                </div>
                <ol className="space-y-3 text-xs text-slate-600 leading-relaxed">
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0 tabular-nums">
                      1
                    </span>
                    <span>
                      Share your unique FINVOYAGE Referral ID with friends during sign up. Unlimited referrals can join with one code.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0 tabular-nums">
                      2
                    </span>
                    <span>
                      Registration alone stays in <strong className="text-slate-800">Pending</strong> status until your referred member makes a deposit.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-700 font-bold flex items-center justify-center shrink-0 tabular-nums">
                      3
                    </span>
                    <span>
                      Once Admin verifies and approves their <strong className="text-slate-800">first deposit</strong>, your wallet is automatically credited once.
                    </span>
                  </li>
                </ol>
              </div>
            </div>
          ) : (
            <>
              {/* Member Identity & Referral ID Banner */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-500">Signed in as</span>
                    <span className="text-sm font-extrabold text-slate-900">
                      {dashboard.full_name}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded border ${
                        dashboard.referral_status === 'active'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {dashboard.referral_status === 'active' ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : (
                        <XCircle className="w-3 h-3" />
                      )}
                      <span>
                        {dashboard.referral_status === 'active'
                          ? 'Referral Active'
                          : 'Referral Paused'}
                      </span>
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1.5">
                    {dashboard.commission_enabled ? (
                      <>
                        Active commission rate:{' '}
                        <strong className="text-slate-900 tabular-nums">
                          ₹{dashboard.active_commission_amount.toLocaleString('en-IN')}
                        </strong>{' '}
                        credited automatically on each referred user&apos;s first approved deposit.
                      </>
                    ) : (
                      'Referral commission payouts are currently paused by the Super Admin.'
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-2 bg-white border border-blue-200 rounded-xl px-4 py-2.5 shrink-0">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      My Referral ID
                    </div>
                    <div className="text-base font-extrabold font-mono text-blue-700 tracking-wide">
                      {dashboard.my_referral_id}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyReferralId}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedId ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* 4-Card KPI Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                    <span>My Referral ID</span>
                    <Gift className="w-4 h-4 text-blue-600" />
                  </div>
                  <div className="mt-2 text-lg font-extrabold font-mono text-slate-900">
                    {dashboard.my_referral_id}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    Unlimited signups supported
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                    <span>Total Referred Users</span>
                    <Users className="w-4 h-4 text-indigo-600" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
                    {dashboard.total_referred_users}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                    {dashboard.successful_referral_rewards} completed first deposit
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                    <span>Pending Referral Rewards</span>
                    <Clock className="w-4 h-4 text-amber-600" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold text-amber-700 tabular-nums">
                    ₹{dashboard.pending_referral_rewards.toLocaleString('en-IN')}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                    {dashboard.pending_referred_users} awaiting first approved deposit
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                    <span>Total Earned Commission</span>
                    <IndianRupee className="w-4 h-4 text-emerald-600" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold text-emerald-700 tabular-nums">
                    ₹{dashboard.total_earned_commission.toLocaleString('en-IN')}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                    Across {dashboard.successful_referral_rewards} approved referral(s)
                  </div>
                </div>
              </div>

              {/* Referral Commission History */}
              <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900">
                      Referral Commission History
                    </h3>
                    <p className="text-xs text-slate-500">
                      Commission credits only on your referred member&apos;s first Admin-approved deposit.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                      {(['all', 'credited', 'pending'] as HistoryFilter[]).map(filterKey => (
                        <button
                          key={filterKey}
                          type="button"
                          onClick={() => setHistoryFilter(filterKey)}
                          className={`px-2.5 py-1 rounded-md text-xs font-bold capitalize transition-colors cursor-pointer ${
                            historyFilter === filterKey
                              ? 'bg-white text-blue-700 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {filterKey}
                        </button>
                      ))}
                    </div>

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                        placeholder="Search member or ID..."
                        className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                      />
                    </div>
                  </div>
                </div>

                {filteredHistory.length === 0 ? (
                  <div className="p-10 text-center text-xs text-slate-500">
                    No referred member records match your current filter.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          <th className="py-3 px-4">Referred Member</th>
                          <th className="py-3 px-4">Referral ID</th>
                          <th className="py-3 px-4">Joined</th>
                          <th className="py-3 px-4">First Deposit Status</th>
                          <th className="py-3 px-4 text-right">Commission</th>
                          <th className="py-3 px-4">Commission Status</th>
                          <th className="py-3 px-4">Commission Date</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {filteredHistory.map((item, idx) => (
                          <tr
                            key={`${item.referred_user_referral_id}-${idx}`}
                            className="hover:bg-slate-50/70 transition-colors"
                          >
                            <td className="py-3 px-4 font-semibold text-slate-900">
                              {item.referred_user_name}
                            </td>
                            <td className="py-3 px-4 font-mono text-slate-700">
                              {item.referred_user_referral_id || '—'}
                            </td>
                            <td className="py-3 px-4 text-slate-600 tabular-nums whitespace-nowrap">
                              {new Date(item.joined_at).toLocaleDateString('en-IN', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              {item.first_deposit_status === 'approved' ? (
                                <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Approved</span>
                                </span>
                              ) : item.first_deposit_status === 'pending_review' ? (
                                <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                                  <Clock className="w-3.5 h-3.5" />
                                  <span>Pending Admin Review</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-slate-500 font-medium">
                                  <AlertCircle className="w-3.5 h-3.5" />
                                  <span>Awaiting First Deposit</span>
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right font-bold text-slate-900 tabular-nums whitespace-nowrap">
                              ₹{Number(item.commission_amount || 0).toLocaleString('en-IN')}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              {item.commission_status === 'credited' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold">
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>Credited</span>
                                </span>
                              ) : item.commission_status === 'reversed' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 font-bold">
                                  <XCircle className="w-3 h-3" />
                                  <span>Reversed</span>
                                </span>
                              ) : item.commission_status === 'disabled' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 font-semibold">
                                  <AlertCircle className="w-3 h-3" />
                                  <span>Paused</span>
                                </span>
                              ) : item.commission_status === 'not_eligible' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 font-semibold">
                                  <AlertCircle className="w-3 h-3" />
                                  <span>Not Eligible</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-bold">
                                  <Clock className="w-3 h-3" />
                                  <span>Pending</span>
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-slate-600 tabular-nums whitespace-nowrap">
                              {item.commission_date
                                ? new Date(item.commission_date).toLocaleDateString('en-IN', {
                                    day: '2-digit',
                                    month: 'short',
                                    year: 'numeric',
                                  })
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-500">
                  Privacy notice: only your own referral metrics and referred member deposit milestones are displayed here. Phone numbers, wallet balances, and private account details of other users remain strictly hidden.
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
