import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  EyeOff,
  GitBranch,
  IndianRupee,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Unlock,
  UserCheck,
  UserPlus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  FeatureQueryResult,
  ReferralCommissionRecord,
  ReferralCommissionSummary,
  ReferralRecord,
  ReferralTreeNode,
  UserProfile,
} from '../../../types/finvoyage';
import {
  assignUserSponsorAudited,
  createRootUserAccount,
  fetchReferralCommissionOverview,
  fetchReferralCommissionsWithDiagnostics,
  fetchReferralsWithDiagnostics,
  saveReferralCommissionSettings,
  toggleUserDeactivation,
  toggleUserReferralStatus,
  updateReferralStatus,
} from '../../../lib/finvoyageService';
import {
  buildReferralHierarchy,
  DEFAULT_REFERRAL_COMMISSION_SETTINGS,
  isUserAccountActive,
  normalizeUserIdKey,
} from '../../../lib/finvoyageDomainHelpers';

interface ReferralManagementSectionProps {
  users?: UserProfile[];
  isSuperAdmin?: boolean;
  usersDiagnostic?: FeatureQueryResult<UserProfile[]> | null;
  initialSubTab?: 'commissions' | 'directory' | 'tree' | 'rewards';
  onRefresh?: () => void;
}

type DirectoryFilter = 'all' | 'root' | 'referred' | 'legacy' | 'active' | 'inactive';
type SubTab = 'commissions' | 'directory' | 'tree' | 'rewards';
const COMMISSION_PAGE_SIZE = 10;

function generateRandomClientPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#';
  const buf = new Uint8Array(10);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => chars[b % chars.length]).join('');
}

function matchesUserQuery(user: UserProfile, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    (user.full_name || '').toLowerCase().includes(q) ||
    (user.phone || '').toLowerCase().includes(q) ||
    (user.referral_code || '').toLowerCase().includes(q) ||
    (user.referred_by || '').toLowerCase().includes(q) ||
    user.id.toLowerCase().includes(q) ||
    (user.customer_id || '').toLowerCase().includes(q)
  );
}

function treeNodeMatchesQuery(node: ReferralTreeNode, query: string): boolean {
  if (matchesUserQuery(node.user, query)) return true;
  return node.children.some((child) => treeNodeMatchesQuery(child, query));
}

export const ReferralManagementSection: React.FC<ReferralManagementSectionProps> = ({
  users = [],
  isSuperAdmin = false,
  usersDiagnostic,
  initialSubTab = 'directory',
  onRefresh,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<SubTab>(initialSubTab);
  const [referralsResult, setReferralsResult] =
    useState<FeatureQueryResult<ReferralRecord[]> | null>(null);
  const [isLoadingReferrals, setIsLoadingReferrals] = useState(true);

  // Referral Commission Settings & History State
  const [commissionSummary, setCommissionSummary] = useState<ReferralCommissionSummary>({
    is_enabled: DEFAULT_REFERRAL_COMMISSION_SETTINGS.is_enabled,
    commission_amount: DEFAULT_REFERRAL_COMMISSION_SETTINGS.commission_amount,
    updated_by: null,
    updated_at: null,
    total_commission_paid: 0,
    total_successful_rewards: 0,
    pending_referred_users: 0,
    pending_deposit_reviews: 0,
    total_pending_rewards: 0,
  });
  const [commissionSettingsLiveDb, setCommissionSettingsLiveDb] = useState<boolean>(true);
  const [commissionOverviewError, setCommissionOverviewError] = useState<string | null>(null);
  const [draftCommissionEnabled, setDraftCommissionEnabled] = useState<boolean>(true);
  const [draftCommissionAmount, setDraftCommissionAmount] = useState<string>('100');
  const [isSavingCommissionSettings, setIsSavingCommissionSettings] = useState(false);

  const [commissionHistoryResult, setCommissionHistoryResult] =
    useState<FeatureQueryResult<ReferralCommissionRecord[]> | null>(null);
  const [isLoadingCommissionHistory, setIsLoadingCommissionHistory] = useState(true);
  const [commissionSearch, setCommissionSearch] = useState('');
  const [commissionStatusFilter, setCommissionStatusFilter] = useState<
    'all' | 'credited' | 'reversed'
  >('all');
  const [commissionPage, setCommissionPage] = useState(1);

  // Filters & search
  const [directoryFilter, setDirectoryFilter] = useState<DirectoryFilter>('all');
  const [directorySearch, setDirectorySearch] = useState('');
  const [treeSearch, setTreeSearch] = useState('');
  const [rewardStatusFilter, setRewardStatusFilter] = useState<
    'all' | 'pending' | 'paid' | 'cancelled'
  >('all');
  const [rewardSearch, setRewardSearch] = useState('');

  // Tree expansion state
  const [expandedNodeKeys, setExpandedNodeKeys] = useState<Set<string>>(() => new Set());
  const [hasInitializedExpansion, setHasInitializedExpansion] = useState(false);

  // Copy feedback
  const [copiedCodeKey, setCopiedCodeKey] = useState<string | null>(null);

  // Action feedback & modal states
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [pendingRewardAction, setPendingRewardAction] = useState<{
    record: ReferralRecord;
    nextStatus: 'paid' | 'cancelled';
  } | null>(null);

  // Create Root User modal state (Super Admin only)
  const [showCreateRootModal, setShowCreateRootModal] = useState(false);
  const [rootFullName, setRootFullName] = useState('');
  const [rootMobile, setRootMobile] = useState('');
  const [rootPassword, setRootPassword] = useState('');
  const [showRootPassword, setShowRootPassword] = useState(false);
  const [rootReferralStatus, setRootReferralStatus] = useState<'active' | 'disabled'>('active');
  const [isCreatingRoot, setIsCreatingRoot] = useState(false);
  const [createRootError, setCreateRootError] = useState<string | null>(null);
  const [createdRootResult, setCreatedRootResult] = useState<{
    user: UserProfile;
    referralCode: string;
    generatedTemporaryPassword?: string;
  } | null>(null);

  // Selected user inspection drawer / modal
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [sponsorInputCode, setSponsorInputCode] = useState('');
  const [sponsorAuditReason, setSponsorAuditReason] = useState('');
  const [isUpdatingSelectedUser, setIsUpdatingSelectedUser] = useState(false);
  const [selectedUserError, setSelectedUserError] = useState<string | null>(null);

  useEffect(() => {
    setActiveSubTab(initialSubTab);
  }, [initialSubTab]);

  const loadCommissionData = async () => {
    setIsLoadingCommissionHistory(true);
    const [overviewRes, historyRes] = await Promise.all([
      fetchReferralCommissionOverview(),
      fetchReferralCommissionsWithDiagnostics(),
    ]);
    setCommissionSummary(overviewRes.summary);
    setCommissionSettingsLiveDb(overviewRes.isLiveDb);
    setCommissionOverviewError(overviewRes.error || null);
    setDraftCommissionEnabled(overviewRes.summary.is_enabled);
    setDraftCommissionAmount(String(overviewRes.summary.commission_amount));
    setCommissionHistoryResult(historyRes);
    setIsLoadingCommissionHistory(false);
  };

  const loadReferrals = async () => {
    setIsLoadingReferrals(true);
    const res = await fetchReferralsWithDiagnostics();
    setReferralsResult(res);
    setIsLoadingReferrals(false);
  };

  const handleRefreshAll = async () => {
    setActionError(null);
    await Promise.all([loadReferrals(), loadCommissionData()]);
    onRefresh?.();
  };

  useEffect(() => {
    loadReferrals();
    loadCommissionData();
    const handleRealtime = (event: Event) => {
      const table = (event as CustomEvent<{ table?: string }>).detail?.table;
      if (
        table === 'referrals' ||
        table === 'users' ||
        table === 'fundora_users' ||
        table === 'payment_requests' ||
        table === 'referral_commissions' ||
        table === 'referral_commission_settings'
      ) {
        loadReferrals();
        loadCommissionData();
      }
    };
    window.addEventListener('finvoyage:realtime', handleRealtime);
    return () => window.removeEventListener('finvoyage:realtime', handleRealtime);
  }, []);

  const hierarchy = useMemo(() => buildReferralHierarchy(users), [users]);

  // Expand root nodes by default on initial load
  useEffect(() => {
    if (!hasInitializedExpansion && hierarchy.rootTreeNodes.length > 0) {
      const initialKeys = new Set<string>();
      for (const node of hierarchy.rootTreeNodes.slice(0, 12)) {
        initialKeys.add(normalizeUserIdKey(node.user.id));
      }
      setExpandedNodeKeys(initialKeys);
      setHasInitializedExpansion(true);
    }
  }, [hierarchy.rootTreeNodes, hasInitializedExpansion]);

  const handleCopyText = async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCodeKey(key);
      window.setTimeout(() => {
        setCopiedCodeKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  const referrals = referralsResult?.data || [];
  const commissionRecords = commissionHistoryResult?.data || [];

  const filteredCommissionHistory = useMemo(() => {
    const q = commissionSearch.trim().toLowerCase();
    return commissionRecords.filter((rec) => {
      if (commissionStatusFilter !== 'all' && rec.commission_status !== commissionStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        rec.referrer_name.toLowerCase().includes(q) ||
        rec.referrer_referral_id.toLowerCase().includes(q) ||
        rec.referred_user_name.toLowerCase().includes(q) ||
        rec.referred_user_code.toLowerCase().includes(q) ||
        rec.referred_user_id.toLowerCase().includes(q) ||
        rec.deposit_id.toLowerCase().includes(q)
      );
    });
  }, [commissionRecords, commissionSearch, commissionStatusFilter]);

  const totalCommissionPages = Math.max(
    1,
    Math.ceil(filteredCommissionHistory.length / COMMISSION_PAGE_SIZE)
  );
  const safeCommissionPage = Math.min(commissionPage, totalCommissionPages);
  const paginatedCommissionHistory = useMemo(() => {
    const start = (safeCommissionPage - 1) * COMMISSION_PAGE_SIZE;
    return filteredCommissionHistory.slice(start, start + COMMISSION_PAGE_SIZE);
  }, [filteredCommissionHistory, safeCommissionPage]);

  useEffect(() => {
    setCommissionPage(1);
  }, [commissionSearch, commissionStatusFilter]);

  const handleSaveCommissionSettingsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    setActionError(null);
    setActionSuccess(null);
    setIsSavingCommissionSettings(true);
    try {
      const parsedAmount = Number(draftCommissionAmount);
      const saved = await saveReferralCommissionSettings({
        is_enabled: draftCommissionEnabled,
        commission_amount: parsedAmount,
      });
      await loadCommissionData();
      setActionSuccess(
        `Referral Commission settings saved (${
          saved.is_enabled ? 'Enabled' : 'Disabled'
        } · Fixed ₹${saved.commission_amount.toLocaleString('en-IN')} per qualifying first deposit).`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSavingCommissionSettings(false);
    }
  };

  const totalRewardsPaid = useMemo(
    () =>
      referrals
        .filter((r) => r.status === 'paid')
        .reduce((sum, item) => sum + item.reward_amount, 0),
    [referrals]
  );

  const totalPendingRewards = useMemo(
    () =>
      referrals
        .filter((r) => r.status === 'pending')
        .reduce((sum, item) => sum + item.reward_amount, 0),
    [referrals]
  );

  const filteredDirectoryUsers = useMemo(() => {
    return users
      .filter((u) => {
        const key = normalizeUserIdKey(u.id);
        const sponsor = hierarchy.sponsorByUserId.get(key);
        const isActive = isUserAccountActive(u);

        if (directoryFilter === 'root' && !u.is_root_user) return false;
        if (directoryFilter === 'referred' && (u.is_root_user || !sponsor)) return false;
        if (directoryFilter === 'legacy' && (u.is_root_user || Boolean(sponsor))) return false;
        if (directoryFilter === 'active' && !isActive) return false;
        if (directoryFilter === 'inactive' && isActive) return false;

        return matchesUserQuery(u, directorySearch);
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }, [users, hierarchy.sponsorByUserId, directoryFilter, directorySearch]);

  const filteredTreeRoots = useMemo(() => {
    if (!treeSearch.trim()) return hierarchy.rootTreeNodes;
    return hierarchy.rootTreeNodes.filter((node) => treeNodeMatchesQuery(node, treeSearch));
  }, [hierarchy.rootTreeNodes, treeSearch]);

  const filteredStandaloneLegacy = useMemo(() => {
    if (!treeSearch.trim()) return hierarchy.legacyStandaloneUsers;
    return hierarchy.legacyStandaloneUsers.filter((u) => matchesUserQuery(u, treeSearch));
  }, [hierarchy.legacyStandaloneUsers, treeSearch]);

  const filteredRewards = useMemo(() => {
    return referrals.filter((ref) => {
      if (rewardStatusFilter !== 'all' && ref.status !== rewardStatusFilter) return false;
      if (rewardSearch.trim()) {
        const q = rewardSearch.toLowerCase();
        return (
          (ref.referrer_name || '').toLowerCase().includes(q) ||
          (ref.referrer_phone || '').toLowerCase().includes(q) ||
          ref.referrer_id.toLowerCase().includes(q) ||
          (ref.referred_user_name || '').toLowerCase().includes(q) ||
          (ref.referred_user_phone || '').toLowerCase().includes(q) ||
          ref.referred_user_id.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [referrals, rewardStatusFilter, rewardSearch]);

  const selectedUser = useMemo(() => {
    if (!selectedUserId) return null;
    const targetKey = normalizeUserIdKey(selectedUserId);
    return users.find((u) => normalizeUserIdKey(u.id) === targetKey) || null;
  }, [selectedUserId, users]);

  const selectedUserContext = useMemo(() => {
    if (!selectedUser) return null;
    const key = normalizeUserIdKey(selectedUser.id);
    return {
      sponsor: hierarchy.sponsorByUserId.get(key) || null,
      directChildren: hierarchy.directChildrenByUserId.get(key) || [],
      directCount: hierarchy.directCountByUserId.get(key) || 0,
      indirectCount: hierarchy.indirectCountByUserId.get(key) || 0,
    };
  }, [selectedUser, hierarchy]);

  const toggleNodeExpanded = (userKey: string) => {
    setExpandedNodeKeys((prev) => {
      const next = new Set(prev);
      if (next.has(userKey)) {
        next.delete(userKey);
      } else {
        next.add(userKey);
      }
      return next;
    });
  };

  const expandAllTreeNodes = () => {
    const allKeys = new Set<string>();
    const walk = (node: ReferralTreeNode) => {
      if (node.children.length > 0) {
        allKeys.add(normalizeUserIdKey(node.user.id));
        node.children.forEach(walk);
      }
    };
    hierarchy.rootTreeNodes.forEach(walk);
    setExpandedNodeKeys(allKeys);
  };

  const collapseAllTreeNodes = () => {
    setExpandedNodeKeys(new Set());
  };

  const handleConfirmRewardAction = async () => {
    if (!pendingRewardAction) return;
    const { record, nextStatus } = pendingRewardAction;
    setPendingRewardAction(null);
    setBusyKey(`reward:${record.id}`);
    setActionError(null);
    setActionSuccess(null);
    try {
      await updateReferralStatus(record.id, nextStatus);
      await loadReferrals();
      setActionSuccess(`Referral conversion ${record.id.slice(0, 8)} updated to ${nextStatus}.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleUserActivation = async (user: UserProfile) => {
    if (!isSuperAdmin) return;
    const currentlyDeactivated = Boolean(user.is_deactivated);
    setBusyKey(`active:${user.id}`);
    setActionError(null);
    setActionSuccess(null);
    setSelectedUserError(null);
    try {
      await toggleUserDeactivation(user.id, !currentlyDeactivated);
      setActionSuccess(
        `${user.full_name || user.phone || user.id} marked ${
          currentlyDeactivated ? 'Active' : 'Deactivated'
        }.`
      );
      onRefresh?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setActionError(msg);
      setSelectedUserError(msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleReferralCodeState = async (user: UserProfile) => {
    if (!isSuperAdmin) return;
    const nextStatus = user.referral_status === 'disabled' ? 'active' : 'disabled';
    setBusyKey(`ref_status:${user.id}`);
    setActionError(null);
    setActionSuccess(null);
    setSelectedUserError(null);
    try {
      await toggleUserReferralStatus(user.id, nextStatus);
      setActionSuccess(
        `Referral Number ${user.referral_code || `FV-${user.id}`} is now ${nextStatus}.`
      );
      onRefresh?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setActionError(msg);
      setSelectedUserError(msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateRootSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    setCreateRootError(null);
    setIsCreatingRoot(true);
    try {
      const result = await createRootUserAccount({
        fullName: rootFullName,
        mobile: rootMobile,
        initialPassword: rootPassword.trim() || undefined,
        referralStatus: rootReferralStatus,
      });
      setCreatedRootResult(result);
      setActionSuccess(
        `Root User created: ${result.user.full_name} (${result.referralCode}).`
      );
      onRefresh?.();
    } catch (err) {
      setCreateRootError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCreatingRoot(false);
    }
  };

  const handleResetRootModal = () => {
    setRootFullName('');
    setRootMobile('');
    setRootPassword('');
    setShowRootPassword(false);
    setRootReferralStatus('active');
    setCreateRootError(null);
    setCreatedRootResult(null);
    setShowCreateRootModal(false);
  };

  const handleAssignSponsorSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || !selectedUser) return;
    setSelectedUserError(null);
    setIsUpdatingSelectedUser(true);
    try {
      await assignUserSponsorAudited({
        targetUserId: selectedUser.id,
        sponsorReferralCode: sponsorInputCode,
        reason: sponsorAuditReason || 'Manual sponsor assignment by Super Admin',
      });
      setActionSuccess(
        `Sponsor updated for ${selectedUser.full_name || selectedUser.id} to ${sponsorInputCode
          .trim()
          .toUpperCase()}.`
      );
      setSponsorInputCode('');
      setSponsorAuditReason('');
      onRefresh?.();
    } catch (err) {
      setSelectedUserError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsUpdatingSelectedUser(false);
    }
  };

  const renderTreeNode = (node: ReferralTreeNode): React.ReactNode => {
    const key = normalizeUserIdKey(node.user.id);
    const hasChildren = node.children.length > 0;
    const isExpanded = Boolean(treeSearch.trim()) || expandedNodeKeys.has(key);
    const isActive = isUserAccountActive(node.user);
    const isRefDisabled = node.user.referral_status === 'disabled';
    const refCode = node.user.referral_code || `FV-${node.user.id}`;
    const isCopied = copiedCodeKey === `tree:${key}`;

    return (
      <div key={key} className="select-none">
        <div
          className={`flex flex-wrap items-center justify-between gap-3 py-2.5 px-3 rounded-xl border transition-colors ${
            node.depth === 0
              ? 'bg-blue-50/50 border-blue-200/80'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
          style={{ marginLeft: `${Math.min(node.depth, 6) * 20}px` }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {hasChildren ? (
              <button
                type="button"
                onClick={() => toggleNodeExpanded(key)}
                className="p-1 rounded-lg hover:bg-slate-200/70 text-slate-600 cursor-pointer shrink-0"
                title={isExpanded ? 'Collapse downline' : 'Expand downline'}
              >
                {isExpanded ? (
                  <ChevronDown className="w-4 h-4" />
                ) : (
                  <ChevronRight className="w-4 h-4" />
                )}
              </button>
            ) : (
              <span className="w-6 h-6 inline-flex items-center justify-center text-slate-300 shrink-0">
                <GitBranch className="w-3.5 h-3.5" />
              </span>
            )}

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedUserId(node.user.id)}
                  className="font-semibold text-sm text-slate-900 hover:text-blue-600 truncate cursor-pointer text-left"
                >
                  {node.user.full_name || 'Registered User'}
                </button>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {node.user.phone || 'No Phone'}
                </span>
                <span
                  className={`text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded ${
                    node.user.is_root_user
                      ? 'bg-blue-100 text-blue-700'
                      : node.user.is_legacy_user
                      ? 'bg-slate-100 text-slate-700'
                      : 'bg-sky-50 text-sky-700'
                  }`}
                >
                  {node.user.is_root_user
                    ? 'Root User'
                    : node.user.is_legacy_user
                    ? 'Legacy'
                    : `Level ${node.depth}`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-3 mt-1 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1 font-mono text-slate-800 font-semibold">
                  {refCode}
                  <button
                    type="button"
                    onClick={() => handleCopyText(refCode, `tree:${key}`)}
                    className="p-0.5 rounded hover:bg-slate-200 text-slate-500 cursor-pointer"
                    title="Copy Referral Number"
                  >
                    {isCopied ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                </span>
                <span className="tabular-nums">
                  Direct: <strong className="text-slate-800">{node.directCount}</strong>
                </span>
                <span className="tabular-nums">
                  Indirect: <strong className="text-slate-800">{node.indirectCount}</strong>
                </span>
                <span>Joined {new Date(node.user.created_at).toLocaleDateString()}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isRefDisabled && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-700">
                Ref Disabled
              </span>
            )}
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
              }`}
            >
              {isActive ? 'Active' : node.user.is_blocked ? 'Suspended' : 'Inactive'}
            </span>
            <button
              type="button"
              onClick={() => setSelectedUserId(node.user.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Details</span>
            </button>
          </div>
        </div>

        {hasChildren && isExpanded && (
          <div className="mt-2 space-y-2 border-l border-slate-200 ml-3 pl-2">
            {node.children
              .filter((child) => !treeSearch.trim() || treeNodeMatchesQuery(child, treeSearch))
              .map((child) => renderTreeNode(child))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Share2 className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-bold text-slate-900">
              Mandatory Referral Registration &amp; Hierarchy
            </h2>
          </div>
          <p className="text-xs text-slate-500">
            Manage Root Users, inspect unlimited multi-level sponsor trees, enforce unique Referral
            Numbers, and review conversion rewards.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isSuperAdmin ? (
            <button
              type="button"
              onClick={() => setShowCreateRootModal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap shadow-xs"
            >
              <UserPlus className="w-4 h-4" />
              <span>Create Root User</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-50 border border-slate-200 text-slate-500 rounded-xl text-xs font-medium whitespace-nowrap">
              <ShieldCheck className="w-3.5 h-3.5 text-slate-400" />
              <span>Root User creation requires Super Admin</span>
            </span>
          )}

          <button
            type="button"
            onClick={handleRefreshAll}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-4 h-4 ${isLoadingReferrals ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
            Registered Users
          </span>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">
            {hierarchy.metrics.totalUsers}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
            Root Users
          </span>
          <div className="text-2xl font-bold text-blue-600 tabular-nums mt-1">
            {hierarchy.metrics.rootUsers}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
            Direct Referrals
          </span>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">
            {hierarchy.metrics.directReferrals}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
            Indirect Referrals
          </span>
          <div className="text-2xl font-bold text-sky-700 tabular-nums mt-1">
            {hierarchy.metrics.indirectReferrals}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
            Active Accounts
          </span>
          <div className="text-2xl font-bold text-emerald-600 tabular-nums mt-1">
            {hierarchy.metrics.activeUsers}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
            Inactive / Suspended
          </span>
          <div className="text-2xl font-bold text-rose-600 tabular-nums mt-1">
            {hierarchy.metrics.inactiveUsers}
          </div>
        </div>
      </div>

      {/* Diagnostic & Action Banners */}
      {usersDiagnostic?.status === 'error' && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold block">
              Unable to load user directory from public.{usersDiagnostic?.tableProbed || 'users'}
            </span>
            <span className="font-mono text-[11px] text-rose-700">{usersDiagnostic.error}</span>
          </div>
        </div>
      )}

      {actionError && (
        <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-rose-600 hover:text-rose-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {actionSuccess && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveSubTab('commissions')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap ${
            activeSubTab === 'commissions'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <IndianRupee className="w-4 h-4" />
          <span>Referral Commission Settings ({commissionRecords.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('directory')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap ${
            activeSubTab === 'directory'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Users className="w-4 h-4" />
          <span>Users &amp; Referral Numbers</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('tree')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap ${
            activeSubTab === 'tree'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <GitBranch className="w-4 h-4" />
          <span>Referral Hierarchy Tree</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('rewards')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap ${
            activeSubTab === 'rewards'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Share2 className="w-4 h-4" />
          <span>Conversion &amp; Bonus Ledger ({referrals.length})</span>
        </button>
      </div>

      {/* ================================================================= */}
      {/* TAB 0: REFERRAL COMMISSION SETTINGS & FIRST-DEPOSIT LEDGER        */}
      {/* ================================================================= */}
      {activeSubTab === 'commissions' && (
        <div className="space-y-6">
          {!commissionSettingsLiveDb && commissionOverviewError && (
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold block">Migration 14 Not Deployed Yet</span>
                <span>{commissionOverviewError}</span>
              </div>
            </div>
          )}

          {/* Commission Metrics Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                Active Commission Rate
              </span>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">
                ₹{commissionSummary.commission_amount.toLocaleString('en-IN')}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {commissionSummary.is_enabled
                  ? 'Active · Credited on 1st approved deposit'
                  : 'Paused · Commissions currently disabled'}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                Total Commission Paid
              </span>
              <div className="text-2xl font-bold text-emerald-600 tabular-nums mt-1">
                ₹{commissionSummary.total_commission_paid.toLocaleString('en-IN')}
              </div>
              <div className="text-xs text-slate-500 mt-1 tabular-nums">
                Credited atomically to referrer wallets
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                Total Pending Referral Rewards
              </span>
              <div className="text-2xl font-bold text-amber-600 tabular-nums mt-1">
                ₹{commissionSummary.total_pending_rewards.toLocaleString('en-IN')}
              </div>
              <div className="text-xs text-slate-500 mt-1 tabular-nums">
                {commissionSummary.pending_referred_users} awaiting first deposit (
                {commissionSummary.pending_deposit_reviews} in review)
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                Total Successful Referral Rewards
              </span>
              <div className="text-2xl font-bold text-blue-600 tabular-nums mt-1">
                {commissionSummary.total_successful_rewards.toLocaleString('en-IN')}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Unique referred users settled (max 1 per user)
              </div>
            </div>
          </div>

          {/* Referral Commission Settings Editor (Super Admin Only) */}
          <form
            onSubmit={handleSaveCommissionSettingsSubmit}
            className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
              <div>
                <h3 className="text-base font-bold text-slate-900">Referral Commission Settings</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Configure the fixed INR bonus awarded automatically to a referring user when
                  their referred user completes their first Admin-approved deposit.
                </p>
              </div>
              <div className="text-xs font-medium text-slate-600 shrink-0">
                {isSuperAdmin ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-blue-700 rounded-lg font-semibold">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Super Admin Editable</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 text-slate-600 rounded-lg font-semibold">
                    <Lock className="w-3.5 h-3.5" />
                    <span>Read-Only (Super Admin Only)</span>
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-end">
              <div>
                <span className="block text-xs font-semibold text-slate-700 mb-2">
                  Referral Commission Status
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draftCommissionEnabled}
                  disabled={!isSuperAdmin || isSavingCommissionSettings}
                  onClick={() => setDraftCommissionEnabled((prev) => !prev)}
                  className={`w-full flex items-center justify-between px-4 py-2.5 rounded-xl border text-xs font-semibold transition-colors ${
                    draftCommissionEnabled
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  } ${!isSuperAdmin ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  <span>
                    {draftCommissionEnabled
                      ? 'Commission Program Enabled'
                      : 'Commission Program Disabled'}
                  </span>
                  <span
                    className={`w-10 h-5 rounded-full relative transition-colors ${
                      draftCommissionEnabled ? 'bg-emerald-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                        draftCommissionEnabled ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
              </div>

              <div>
                <label
                  htmlFor="fixed-commission-inr"
                  className="block text-xs font-semibold text-slate-700 mb-2"
                >
                  Fixed Commission Amount (INR ₹)
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500">
                    ₹
                  </span>
                  <input
                    id="fixed-commission-inr"
                    type="number"
                    min={0}
                    max={1000000}
                    step="1"
                    required
                    disabled={!isSuperAdmin || isSavingCommissionSettings}
                    value={draftCommissionAmount}
                    onChange={(e) => setDraftCommissionAmount(e.target.value)}
                    className="w-full pl-8 pr-4 py-2.5 text-sm font-mono font-bold tabular-nums bg-slate-50 border border-slate-200 rounded-xl text-slate-900 disabled:opacity-60"
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                {isSuperAdmin ? (
                  <button
                    type="submit"
                    disabled={isSavingCommissionSettings}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold whitespace-nowrap cursor-pointer disabled:opacity-60 shadow-xs"
                  >
                    {isSavingCommissionSettings ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    <span>
                      {isSavingCommissionSettings ? 'Saving Settings...' : 'Save Commission Settings'}
                    </span>
                  </button>
                ) : (
                  <span className="text-xs text-slate-500">
                    Ask Super Admin to update payout amount or program status.
                  </span>
                )}
              </div>
            </div>

            {commissionSummary.updated_at && (
              <div className="text-[11px] text-slate-500 pt-1">
                Last updated {new Date(commissionSummary.updated_at).toLocaleString()}
                {commissionSummary.updated_by ? ` by ${commissionSummary.updated_by}` : ''}
              </div>
            )}
          </form>

          {/* Referral Commission History Table */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
            <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Referral Commission History
                </h3>
                <p className="text-xs text-slate-500">
                  Permanent audit trail of automatically credited first-deposit referral payouts.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium">
                  {(
                    [
                      { id: 'all', label: `All (${commissionRecords.length})` },
                      {
                        id: 'credited',
                        label: `Credited (${
                          commissionRecords.filter((r) => r.commission_status === 'credited').length
                        })`,
                      },
                      {
                        id: 'reversed',
                        label: `Reversed (${
                          commissionRecords.filter((r) => r.commission_status === 'reversed').length
                        })`,
                      },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setCommissionStatusFilter(st.id)}
                      className={`px-2.5 py-1.5 rounded-md cursor-pointer whitespace-nowrap ${
                        commissionStatusFilter === st.id
                          ? 'bg-white text-slate-900 shadow-xs font-semibold'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Search referrer, user, code..."
                    value={commissionSearch}
                    onChange={(e) => setCommissionSearch(e.target.value)}
                    className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
              </div>
            </div>

            {commissionHistoryResult?.status === 'error' && (
              <div className="p-4 bg-rose-50 border-b border-rose-200 text-xs text-rose-900 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold block">
                    Commission history unavailable in database
                  </span>
                  <span className="font-mono text-[11px] text-rose-700">
                    {commissionHistoryResult.error}
                  </span>
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-500 font-semibold uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4">Referrer Name</th>
                    <th className="py-3 px-4">Referrer Referral ID</th>
                    <th className="py-3 px-4">Referred User Name</th>
                    <th className="py-3 px-4">Referred User ID</th>
                    <th className="py-3 px-4 text-right">1st Approved Deposit</th>
                    <th className="py-3 px-4 text-right">Commission</th>
                    <th className="py-3 px-4">Deposit Status</th>
                    <th className="py-3 px-4">Commission Status</th>
                    <th className="py-3 px-4">Commission Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {isLoadingCommissionHistory ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-400">
                        <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-blue-600" />
                        Loading referral commission ledger...
                      </td>
                    </tr>
                  ) : paginatedCommissionHistory.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-500">
                        {commissionHistoryResult?.status === 'error'
                          ? 'Deploy Migration 14 in Supabase SQL Editor to track automatic first-deposit commissions.'
                          : 'No referral commissions recorded yet. Commissions credit automatically when a referred user completes their first approved deposit.'}
                      </td>
                    </tr>
                  ) : (
                    paginatedCommissionHistory.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-4 font-semibold text-slate-900">
                          {item.referrer_name}
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-blue-700">
                            {item.referrer_referral_id}
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyText(item.referrer_referral_id, `comm-ref:${item.id}`)
                              }
                              className="p-0.5 rounded hover:bg-slate-200 text-slate-400 hover:text-slate-700 cursor-pointer"
                              title="Copy Referrer Referral ID"
                            >
                              {copiedCodeKey === `comm-ref:${item.id}` ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </span>
                        </td>
                        <td className="py-3.5 px-4 font-medium text-slate-900">
                          {item.referred_user_name}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-slate-600 tabular-nums">
                          FV-{item.referred_user_id}
                          {item.referred_user_code &&
                          item.referred_user_code !== `FV-${item.referred_user_id}`
                            ? ` (${item.referred_user_code})`
                            : ''}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                          ₹{item.first_approved_deposit_amount.toLocaleString('en-IN')}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono font-bold text-emerald-600 tabular-nums">
                          +₹{item.commission_amount.toLocaleString('en-IN')}
                        </td>
                        <td className="py-3.5 px-4">
                          {item.deposit_verification_status === 'approved' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-[11px] font-semibold">
                              <CheckCircle2 className="w-3 h-3" />
                              Approved
                            </span>
                          ) : item.deposit_verification_status === 'rejected' ? (
                            <span className="inline-flex items-center gap-1 text-rose-700 bg-rose-50 px-2 py-0.5 rounded text-[11px] font-semibold">
                              <XCircle className="w-3 h-3" />
                              Rejected
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 px-2 py-0.5 rounded text-[11px] font-semibold">
                              <Clock className="w-3 h-3" />
                              Pending
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          {item.commission_status === 'credited' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-[11px] font-semibold">
                              <CheckCircle2 className="w-3 h-3" />
                              Credited
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-rose-700 bg-rose-50 px-2 py-0.5 rounded text-[11px] font-semibold">
                              <XCircle className="w-3 h-3" />
                              Reversed
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-[11px] text-slate-500 font-mono tabular-nums whitespace-nowrap">
                          {new Date(item.created_at).toLocaleString([], {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {filteredCommissionHistory.length > COMMISSION_PAGE_SIZE && (
              <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/60 flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">
                  Page {safeCommissionPage} of {totalCommissionPages} ·{' '}
                  {filteredCommissionHistory.length} total records
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safeCommissionPage <= 1}
                    onClick={() => setCommissionPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-50 cursor-pointer font-semibold"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={safeCommissionPage >= totalCommissionPages}
                    onClick={() => setCommissionPage((p) => Math.min(totalCommissionPages, p + 1))}
                    className="px-3 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-50 cursor-pointer font-semibold"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: USERS & REFERRAL NUMBERS DIRECTORY                         */}
      {/* ================================================================= */}
      {activeSubTab === 'directory' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'all', label: 'All Users' },
                  { id: 'root', label: `Root (${hierarchy.metrics.rootUsers})` },
                  { id: 'referred', label: `Referred (${hierarchy.metrics.referredUsers})` },
                  { id: 'legacy', label: `Legacy (${hierarchy.metrics.legacyUsers})` },
                  { id: 'active', label: `Active (${hierarchy.metrics.activeUsers})` },
                  { id: 'inactive', label: `Inactive (${hierarchy.metrics.inactiveUsers})` },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setDirectoryFilter(item.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap ${
                    directoryFilter === item.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="relative w-full lg:w-72">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search mobile, name, Referral #..."
                value={directorySearch}
                onChange={(e) => setDirectorySearch(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              />
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-500 font-semibold uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4">User &amp; Mobile</th>
                    <th className="py-3 px-4">Referral Number</th>
                    <th className="py-3 px-4">Sponsor / Origin</th>
                    <th className="py-3 px-4 text-center">Direct</th>
                    <th className="py-3 px-4 text-center">Indirect</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Joined</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredDirectoryUsers.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400">
                        No users match the current referral filter.
                      </td>
                    </tr>
                  ) : (
                    filteredDirectoryUsers.map((user) => {
                      const key = normalizeUserIdKey(user.id);
                      const sponsor = hierarchy.sponsorByUserId.get(key);
                      const directCount = hierarchy.directCountByUserId.get(key) || 0;
                      const indirectCount = hierarchy.indirectCountByUserId.get(key) || 0;
                      const isActive = isUserAccountActive(user);
                      const refCode = user.referral_code || `FV-${user.id}`;
                      const isCopied = copiedCodeKey === `dir:${key}`;

                      return (
                        <tr key={user.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <button
                              type="button"
                              onClick={() => setSelectedUserId(user.id)}
                              className="font-semibold text-slate-900 hover:text-blue-600 block text-left cursor-pointer"
                            >
                              {user.full_name || 'Registered User'}
                            </button>
                            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {user.phone || '—'} · FV-{user.id}
                            </span>
                          </td>

                          <td className="py-3 px-4">
                            <div className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-900">
                              <span>{refCode}</span>
                              <button
                                type="button"
                                onClick={() => handleCopyText(refCode, `dir:${key}`)}
                                className="p-1 rounded hover:bg-slate-200 text-slate-500 cursor-pointer"
                                title="Copy Referral Number"
                              >
                                {isCopied ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                            {user.referral_status === 'disabled' && (
                              <span className="block text-[10px] font-semibold text-amber-700 mt-0.5">
                                Referral code disabled
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4">
                            {user.is_root_user ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-semibold text-[11px]">
                                Root User (Super Admin)
                              </span>
                            ) : sponsor ? (
                              <div>
                                <span className="font-medium text-slate-800 block">
                                  {sponsor.full_name || sponsor.phone || `FV-${sponsor.id}`}
                                </span>
                                <span className="text-[11px] font-mono text-slate-500">
                                  {sponsor.referral_code || `FV-${sponsor.id}`}
                                </span>
                              </div>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-medium text-[11px]">
                                Legacy Account (No Sponsor)
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 text-center font-mono font-semibold text-slate-900 tabular-nums">
                            {directCount}
                          </td>

                          <td className="py-3 px-4 text-center font-mono font-semibold text-sky-700 tabular-nums">
                            {indirectCount}
                          </td>

                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold ${
                                isActive
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-rose-50 text-rose-700'
                              }`}
                            >
                              {isActive
                                ? 'Active'
                                : user.is_blocked
                                ? 'Suspended'
                                : 'Deactivated'}
                            </span>
                          </td>

                          <td className="py-3 px-4 text-[11px] text-slate-500 tabular-nums">
                            {new Date(user.created_at).toLocaleDateString()}
                          </td>

                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setSelectedUserId(user.id)}
                                className="px-2.5 py-1 text-[11px] font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100 rounded-lg cursor-pointer whitespace-nowrap"
                              >
                                Inspect
                              </button>
                              {isSuperAdmin && (
                                <button
                                  type="button"
                                  disabled={busyKey === `active:${user.id}`}
                                  onClick={() => handleToggleUserActivation(user)}
                                  className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg cursor-pointer whitespace-nowrap ${
                                    user.is_deactivated
                                      ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                                  }`}
                                >
                                  {busyKey === `active:${user.id}`
                                    ? '...'
                                    : user.is_deactivated
                                    ? 'Activate'
                                    : 'Deactivate'}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: REFERRAL HIERARCHY TREE                                    */}
      {/* ================================================================= */}
      {activeSubTab === 'tree' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={expandAllTreeNodes}
                className="px-3 py-1.5 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
              >
                Expand All
              </button>
              <button
                type="button"
                onClick={collapseAllTreeNodes}
                className="px-3 py-1.5 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
              >
                Collapse All
              </button>
            </div>

            <div className="relative w-full sm:w-72">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search tree by user or Referral #..."
                value={treeSearch}
                onChange={(e) => setTreeSearch(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              />
            </div>
          </div>

          {/* Root Trees */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  Super Admin Root Hierarchy ({filteredTreeRoots.length} top-level nodes)
                </h3>
              </div>
              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => setShowCreateRootModal(true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100 rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Root User</span>
                </button>
              )}
            </div>

            {filteredTreeRoots.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                No Root Users or referred chains match your search yet.
                {isSuperAdmin && ' Use "Create Root User" to seed the first Root User.'}
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredTreeRoots.map((node) => renderTreeNode(node))}
              </div>
            )}
          </div>

          {/* Legacy Standalone Accounts */}
          {filteredStandaloneLegacy.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Preserved Legacy Accounts Without Sponsor ({filteredStandaloneLegacy.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Existing pre-migration members preserved intact with unique Referral Numbers.
                    They can refer new users immediately without needing a sponsor.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {filteredStandaloneLegacy.map((user) => {
                  const refCode = user.referral_code || `FV-${user.id}`;
                  return (
                    <div
                      key={user.id}
                      className="flex items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 bg-slate-50/60"
                    >
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() => setSelectedUserId(user.id)}
                          className="text-xs font-semibold text-slate-900 hover:text-blue-600 truncate block cursor-pointer text-left"
                        >
                          {user.full_name || 'Registered User'}
                        </button>
                        <div className="text-[11px] font-mono text-slate-500 flex items-center gap-2">
                          <span>{user.phone || '—'}</span>
                          <span className="text-slate-700 font-semibold">{refCode}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedUserId(user.id)}
                        className="px-2.5 py-1 text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer shrink-0"
                      >
                        Details
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: CONVERSION & BONUS LEDGER (public.referrals)               */}
      {/* ================================================================= */}
      {activeSubTab === 'rewards' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase">
                Total Conversion Records
              </span>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">
                {referrals.length}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase">
                Pending Rewards
              </span>
              <div className="text-2xl font-bold text-amber-600 tabular-nums mt-1">
                {referralsResult?.status === 'error'
                  ? 'N/A'
                  : `₹${totalPendingRewards.toLocaleString()}`}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase">
                Paid Rewards
              </span>
              <div className="text-2xl font-bold text-emerald-600 tabular-nums mt-1">
                {referralsResult?.status === 'error'
                  ? 'N/A'
                  : `₹${totalRewardsPaid.toLocaleString()}`}
              </div>
            </div>
          </div>

          {referralsResult?.status === 'error' && (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-900 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold block">Data unavailable – Database query failed</span>
                <span className="font-mono text-[11px] text-rose-700">{referralsResult.error}</span>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'pending', 'paid', 'cancelled'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setRewardStatusFilter(st)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg capitalize cursor-pointer ${
                    rewardStatusFilter === st
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search referrer, phone, ID..."
                value={rewardSearch}
                onChange={(e) => setRewardSearch(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              />
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-500 font-semibold uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4">Referrer (Sponsor)</th>
                    <th className="py-3 px-4">Referred New User</th>
                    <th className="py-3 px-4">Bonus Reward</th>
                    <th className="py-3 px-4">Date Joined</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {isLoadingReferrals ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-400">
                        <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-blue-600" />
                        Loading referrals...
                      </td>
                    </tr>
                  ) : filteredRewards.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-400">
                        {referralsResult?.status === 'error'
                          ? 'Data unavailable – Database query failed'
                          : 'No referral records match this filter.'}
                      </td>
                    </tr>
                  ) : (
                    filteredRewards.map((ref) => (
                      <tr key={ref.id} className="hover:bg-slate-50/60">
                        <td className="py-3.5 px-4">
                          <span className="font-semibold text-slate-900 block">
                            {ref.referrer_name || ref.referrer_id}
                          </span>
                          <span className="text-[11px] text-slate-500 font-mono">
                            {ref.referrer_phone ? `${ref.referrer_phone} · ` : ''}ID: {ref.referrer_id}
                          </span>
                        </td>

                        <td className="py-3.5 px-4">
                          <span className="font-semibold text-slate-900 block">
                            {ref.referred_user_name || ref.referred_user_id}
                          </span>
                          <span className="text-[11px] text-slate-500 font-mono">
                            {ref.referred_user_phone ? `${ref.referred_user_phone} · ` : ''}ID:{' '}
                            {ref.referred_user_id}
                          </span>
                        </td>

                        <td className="py-3.5 px-4 font-mono font-bold text-emerald-600 tabular-nums">
                          ₹{ref.reward_amount}
                        </td>

                        <td className="py-3.5 px-4 text-slate-500 text-[11px] tabular-nums">
                          {new Date(ref.created_at).toLocaleDateString()}
                          {ref.paid_at && (
                            <span className="block text-[10px] text-emerald-700 font-mono">
                              Settled {new Date(ref.paid_at).toLocaleDateString()}
                            </span>
                          )}
                        </td>

                        <td className="py-3.5 px-4">
                          {ref.status === 'paid' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-xs font-semibold">
                              <CheckCircle2 className="w-3 h-3" />
                              Settled
                            </span>
                          ) : ref.status === 'cancelled' ? (
                            <span className="inline-flex items-center gap-1 text-rose-700 bg-rose-50 px-2 py-0.5 rounded text-xs font-semibold">
                              <XCircle className="w-3 h-3" />
                              Cancelled
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 px-2 py-0.5 rounded text-xs font-semibold">
                              <Clock className="w-3 h-3" />
                              Pending
                            </span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-right">
                          {ref.status === 'pending' ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyKey === `reward:${ref.id}`}
                                onClick={() =>
                                  setPendingRewardAction({ record: ref, nextStatus: 'paid' })
                                }
                                className="px-2.5 py-1 text-[11px] font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg cursor-pointer whitespace-nowrap"
                              >
                                Mark Settled
                              </button>
                              <button
                                type="button"
                                disabled={busyKey === `reward:${ref.id}`}
                                onClick={() =>
                                  setPendingRewardAction({ record: ref, nextStatus: 'cancelled' })
                                }
                                className="px-2.5 py-1 text-[11px] font-semibold bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-lg cursor-pointer whitespace-nowrap"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400 font-mono">Settled</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: CREATE ROOT USER (SUPER ADMIN ONLY)                        */}
      {/* ================================================================= */}
      {showCreateRootModal && isSuperAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-blue-600" />
                <h3 className="text-base font-bold text-slate-900">Create Root User</h3>
              </div>
              <button
                type="button"
                onClick={handleResetRootModal}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {createdRootResult ? (
              <div className="space-y-4">
                <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2">
                  <div className="flex items-center gap-2 text-emerald-800 font-semibold text-xs">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>Root User Provisioned Successfully</span>
                  </div>
                  <div className="text-xs text-slate-700 space-y-1">
                    <div>
                      Name: <strong>{createdRootResult.user.full_name}</strong>
                    </div>
                    <div>
                      Mobile: <strong className="font-mono">{createdRootResult.user.phone}</strong>
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <span>Unique Referral Number:</span>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyText(createdRootResult.referralCode, 'created_root_code')
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white border border-emerald-300 rounded-lg font-mono font-bold text-emerald-900 cursor-pointer"
                      >
                        <span>{createdRootResult.referralCode}</span>
                        {copiedCodeKey === 'created_root_code' ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                    {createdRootResult.generatedTemporaryPassword && (
                      <div className="flex items-center justify-between pt-1">
                        <span>Generated Temporary Password:</span>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyText(
                              createdRootResult.generatedTemporaryPassword!,
                              'created_root_pw'
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white border border-slate-300 rounded-lg font-mono font-semibold text-slate-800 cursor-pointer"
                        >
                          <span>{createdRootResult.generatedTemporaryPassword}</span>
                          {copiedCodeKey === 'created_root_pw' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatedRootResult(null);
                      setRootFullName('');
                      setRootMobile('');
                      setRootPassword('');
                    }}
                    className="px-4 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-xl cursor-pointer"
                  >
                    Create Another
                  </button>
                  <button
                    type="button"
                    onClick={handleResetRootModal}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateRootSubmit} className="space-y-3.5">
                <p className="text-xs text-slate-600">
                  Root Users are seeded directly under Super Admin governance without requiring a
                  sponsor code and receive a permanent unique <code className="font-mono">FV100001+</code>{' '}
                  Referral Number to onboard new members.
                </p>

                {createRootError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800">
                    {createRootError}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    value={rootFullName}
                    onChange={(e) => setRootFullName(e.target.value)}
                    placeholder="e.g. Aarav Sharma"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    10-Digit Mobile Number
                  </label>
                  <input
                    type="tel"
                    required
                    value={rootMobile}
                    onChange={(e) => setRootMobile(e.target.value)}
                    placeholder="e.g. 9876543210"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl text-slate-900 font-mono"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-slate-700">
                      Initial Password (Optional)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setRootPassword(generateRandomClientPassword());
                        setShowRootPassword(true);
                      }}
                      className="text-[11px] font-semibold text-blue-600 hover:underline cursor-pointer"
                    >
                      Generate Secure Password
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showRootPassword ? 'text' : 'password'}
                      value={rootPassword}
                      onChange={(e) => setRootPassword(e.target.value)}
                      placeholder="Leave blank to auto-generate on server"
                      className="w-full px-3 py-2 pr-9 text-xs border border-slate-200 rounded-xl text-slate-900 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowRootPassword((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showRootPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Initial Referral Code Status
                  </label>
                  <select
                    value={rootReferralStatus}
                    onChange={(e) =>
                      setRootReferralStatus(
                        e.target.value === 'disabled' ? 'disabled' : 'active'
                      )
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl text-slate-900 bg-white"
                  >
                    <option value="active">Active (Can immediately refer new users)</option>
                    <option value="disabled">Disabled (Account active, referral paused)</option>
                  </select>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={handleResetRootModal}
                    className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isCreatingRoot}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl cursor-pointer disabled:opacity-60"
                  >
                    {isCreatingRoot && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{isCreatingRoot ? 'Creating...' : 'Create Root User'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: USER DETAILS & SPONSOR GOVERNANCE                          */}
      {/* ================================================================= */}
      {selectedUser && selectedUserContext && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto border border-slate-200 shadow-xl space-y-5">
            <div className="flex items-start justify-between gap-4 pb-3 border-b border-slate-200">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {selectedUser.full_name || 'Registered User'}
                </h3>
                <p className="text-xs text-slate-500 font-mono">
                  {selectedUser.phone || 'No mobile'} · FV-{selectedUser.id} · Joined{' '}
                  {new Date(selectedUser.created_at).toLocaleDateString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedUserId(null);
                  setSelectedUserError(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {selectedUserError && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800">
                {selectedUserError}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <span className="text-[11px] font-semibold text-slate-500 block">
                  Referral Number
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopyText(
                      selectedUser.referral_code || `FV-${selectedUser.id}`,
                      'modal_ref_code'
                    )
                  }
                  className="inline-flex items-center gap-1.5 font-mono font-bold text-sm text-blue-700 mt-1 cursor-pointer"
                >
                  <span>{selectedUser.referral_code || `FV-${selectedUser.id}`}</span>
                  {copiedCodeKey === 'modal_ref_code' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <span className="text-[11px] font-semibold text-slate-500 block">
                  Direct Referrals
                </span>
                <span className="text-lg font-bold text-slate-900 tabular-nums mt-1 block">
                  {selectedUserContext.directCount}
                </span>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <span className="text-[11px] font-semibold text-slate-500 block">
                  Indirect Referrals
                </span>
                <span className="text-lg font-bold text-sky-700 tabular-nums mt-1 block">
                  {selectedUserContext.indirectCount}
                </span>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <span className="text-[11px] font-semibold text-slate-500 block">
                  Account Status
                </span>
                <span
                  className={`inline-block mt-1 px-2 py-0.5 rounded text-xs font-semibold ${
                    isUserAccountActive(selectedUser)
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {isUserAccountActive(selectedUser)
                    ? 'Active'
                    : selectedUser.is_blocked
                    ? 'Suspended'
                    : 'Deactivated'}
                </span>
              </div>
            </div>

            {/* Sponsor Summary */}
            <div className="p-4 border border-slate-200 rounded-xl space-y-1">
              <span className="text-xs font-bold text-slate-800 block">Sponsor Relationship</span>
              {selectedUser.is_root_user ? (
                <p className="text-xs text-blue-700 font-medium">
                  Root User — Created directly by Super Admin (no upstream sponsor).
                </p>
              ) : selectedUserContext.sponsor ? (
                <p className="text-xs text-slate-700">
                  Sponsored by{' '}
                  <strong>
                    {selectedUserContext.sponsor.full_name ||
                      selectedUserContext.sponsor.phone}
                  </strong>{' '}
                  (
                  <code className="font-mono font-semibold">
                    {selectedUserContext.sponsor.referral_code ||
                      `FV-${selectedUserContext.sponsor.id}`}
                  </code>
                  , Mobile: <span className="font-mono">{selectedUserContext.sponsor.phone}</span>)
                </p>
              ) : (
                <p className="text-xs text-slate-600">
                  Legacy User — Registered prior to Mandatory Referral enforcement with no recorded
                  sponsor.
                </p>
              )}
            </div>

            {/* Super Admin Controls */}
            {isSuperAdmin && (
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <KeyRound className="w-4 h-4 text-blue-600" />
                    <span>Super Admin Controls</span>
                  </span>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyKey === `active:${selectedUser.id}`}
                      onClick={() => handleToggleUserActivation(selectedUser)}
                      className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer ${
                        selectedUser.is_deactivated
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>
                        {selectedUser.is_deactivated ? 'Activate Account' : 'Deactivate Account'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={busyKey === `ref_status:${selectedUser.id}`}
                      onClick={() => handleToggleReferralCodeState(selectedUser)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      {selectedUser.referral_status === 'disabled' ? (
                        <>
                          <Unlock className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Enable Referral Code</span>
                        </>
                      ) : (
                        <>
                          <Lock className="w-3.5 h-3.5 text-amber-600" />
                          <span>Disable Referral Code</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {!selectedUser.is_root_user && (
                  <form
                    onSubmit={handleAssignSponsorSubmit}
                    className="pt-3 border-t border-slate-200 space-y-2.5"
                  >
                    <span className="text-xs font-semibold text-slate-700 block">
                      Audited Sponsor Assignment / Correction (Cycle-Protected)
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        required
                        value={sponsorInputCode}
                        onChange={(e) => setSponsorInputCode(e.target.value.toUpperCase())}
                        placeholder="Sponsor Code (e.g. FV100001)"
                        className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white font-mono text-slate-900"
                      />
                      <input
                        type="text"
                        value={sponsorAuditReason}
                        onChange={(e) => setSponsorAuditReason(e.target.value)}
                        placeholder="Audit reason (optional)"
                        className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-900"
                      />
                      <button
                        type="submit"
                        disabled={isUpdatingSelectedUser}
                        className="px-3 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded-lg cursor-pointer disabled:opacity-60"
                      >
                        {isUpdatingSelectedUser ? 'Updating...' : 'Assign Sponsor'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* Direct Referrals List */}
            <div className="space-y-2">
              <span className="text-xs font-bold text-slate-800 block">
                Direct Referrals ({selectedUserContext.directChildren.length})
              </span>
              {selectedUserContext.directChildren.length === 0 ? (
                <p className="text-xs text-slate-400">No direct referrals yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-56 overflow-y-auto">
                  {selectedUserContext.directChildren.map((child) => (
                    <div
                      key={child.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                    >
                      <div>
                        <button
                          type="button"
                          onClick={() => setSelectedUserId(child.id)}
                          className="font-semibold text-slate-900 hover:text-blue-600 cursor-pointer text-left"
                        >
                          {child.full_name || 'Registered User'}
                        </button>
                        <div className="text-[11px] font-mono text-slate-500">
                          {child.phone || '—'} · {child.referral_code || `FV-${child.id}`}
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                          isUserAccountActive(child)
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {isUserAccountActive(child) ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: REWARD LEDGER CONFIRMATION                                 */}
      {/* ================================================================= */}
      {pendingRewardAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full border border-slate-200 shadow-xl space-y-4">
            <h3 className="text-sm font-bold text-slate-900">
              {pendingRewardAction.nextStatus === 'paid'
                ? 'Confirm Referral Status Update'
                : 'Cancel Referral Record'}
            </h3>
            <p className="text-xs text-slate-600">
              Update referral for{' '}
              <strong className="text-slate-900">
                {pendingRewardAction.record.referrer_name ||
                  pendingRewardAction.record.referrer_id}
              </strong>{' '}
              (₹{pendingRewardAction.record.reward_amount}) to{' '}
              <strong className="uppercase">{pendingRewardAction.nextStatus}</strong>?
            </p>
            <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
              This updates referral tracking status in <code className="font-mono">public.referrals</code>{' '}
              only and does NOT automatically credit <code className="font-mono">wallet_balance</code>.
              Use Wallets &amp; Ledger to credit a user wallet directly.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingRewardAction(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={handleConfirmRewardAction}
                className={`px-4 py-2 text-xs font-bold text-white rounded-lg cursor-pointer ${
                  pendingRewardAction.nextStatus === 'paid'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                Confirm Update
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
