import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  UserPlus,
  Search,
  Lock,
  Unlock,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  X,
  Sliders,
  RotateCcw,
  Smartphone,
  ShieldOff,
  Calendar,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  ADMIN_PERMISSION_META,
  AdminAccount,
  AdminMfaOverview,
  AdminPermissionKey,
  AdminPermissions,
  AdminRole,
  DEFAULT_SUBADMIN_PERMISSIONS,
  FeatureQueryResult,
  MAX_SUB_ADMINS,
  PROTECTED_SUPER_ADMIN_ID,
} from '../../../types/finvoyage';
import {
  deleteAdminAccount,
  fetchAdminAccounts,
  fetchAdminMfaStatuses,
  resetSubAdminAccess,
  resetSubAdminMfa,
  toggleSubAdminStatusInCloud,
  updateAdminAccountPermissions,
  upsertSubAdminToCloud,
} from '../../../lib/finvoyageService';

interface AdminManagementSectionProps {
  currentAdminEmail: string;
  onNavigateTab: (tab: string) => void;
}

function formatCreatedDate(value?: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export const AdminManagementSection: React.FC<AdminManagementSectionProps> = ({
  currentAdminEmail,
  onNavigateTab,
}) => {
  const [accountsResult, setAccountsResult] = useState<FeatureQueryResult<AdminAccount[]> | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Create Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newSecretInput, setNewSecretInput] = useState('');
  const [showCreateSecret, setShowCreateSecret] = useState(false);
  const [newIsActive, setNewIsActive] = useState(true);
  const [newRole, setNewRole] = useState<AdminRole>('sub_admin');
  const [newPerms, setNewPerms] = useState<AdminPermissions>({ ...DEFAULT_SUBADMIN_PERMISSIONS });
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Edit Sub Admin Modal
  const [editingAdmin, setEditingAdmin] = useState<AdminAccount | null>(null);
  const [editPerms, setEditPerms] = useState<AdminPermissions>({ ...DEFAULT_SUBADMIN_PERMISSIONS });
  const [editRole, setEditRole] = useState<AdminRole>('sub_admin');
  const [editName, setEditName] = useState('');
  const [editSecretInput, setEditSecretInput] = useState('');
  const [showEditSecret, setShowEditSecret] = useState(false);
  const [editIsActive, setEditIsActive] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Styled Confirmation Modal for Disable / Delete / Reset Access / Reset MFA
  const [confirmTarget, setConfirmTarget] = useState<{
    mode: 'disable' | 'delete' | 'reset' | 'reset_mfa';
    admin: AdminAccount;
  } | null>(null);
  const [sendResetEmailOnReset, setSendResetEmailOnReset] = useState(false);
  const [mfaStatuses, setMfaStatuses] = useState<Record<string, AdminMfaOverview>>({});
  const [mfaStatusSupported, setMfaStatusSupported] = useState<boolean>(true);
  const [mfaStatusNote, setMfaStatusNote] = useState<string | null>(null);

  const totalPermissionCount = ADMIN_PERMISSION_META.length;

  const loadAdmins = async () => {
    setIsLoading(true);
    const res = await fetchAdminAccounts();
    setAccountsResult(res);
    if (res.data.length > 0) {
      const mfaRes = await fetchAdminMfaStatuses(res.data.map(a => a.id));
      setMfaStatusSupported(mfaRes.supported);
      setMfaStatuses(mfaRes.statuses);
      setMfaStatusNote(mfaRes.error || null);
    } else {
      setMfaStatuses({});
    }
    setIsLoading(false);
  };

  useEffect(() => {
    loadAdmins();
  }, []);

  const admins = accountsResult?.data || [];
  const superAdminCount = admins.filter(a => a.role === 'super_admin').length;
  const activeSubAdminCount = admins.filter(a => a.role !== 'super_admin' && a.is_active).length;
  const inactiveSubAdminCount = admins.filter(a => a.role !== 'super_admin' && !a.is_active).length;
  const subAdminCount = activeSubAdminCount;
  const remainingSlots = Math.max(0, MAX_SUB_ADMINS - subAdminCount);
  const subAdminLimitReached = subAdminCount >= MAX_SUB_ADMINS;

  const filtered = admins.filter(a => {
    const q = searchTerm.toLowerCase();
    return (
      a.email.toLowerCase().includes(q) ||
      a.full_name.toLowerCase().includes(q) ||
      a.role.toLowerCase().includes(q)
    );
  });

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newIsActive && subAdminLimitReached) {
      setFeedback({
        type: 'error',
        message: `Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts reached. Deactivate or delete an active Sub Admin before creating a new active one.`,
      });
      return;
    }
    if (newSecretInput && newSecretInput.length < 8) {
      setFeedback({
        type: 'error',
        message: 'Initial password must be at least 8 characters long.',
      });
      return;
    }
    setIsSubmitting(true);
    setFeedback(null);
    try {
      await upsertSubAdminToCloud({
        email: newEmail,
        full_name: newName,
        role: 'sub_admin',
        permissions: { ...newPerms, apk_management: false },
        password: newSecretInput || undefined,
        is_active: newIsActive,
      });
      setShowCreateModal(false);
      setNewName('');
      setNewEmail('');
      setNewSecretInput('');
      setShowCreateSecret(false);
      setNewIsActive(true);
      setNewRole('sub_admin');
      setNewPerms({ ...DEFAULT_SUBADMIN_PERMISSIONS });
      setFeedback({
        type: 'success',
        message: `Sub Admin account created successfully for ${newEmail.trim().toLowerCase()}.`,
      });
      await loadAdmins();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || String(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleTogglePermSwitch = async (admin: AdminAccount, key: AdminPermissionKey) => {
    if (admin.role === 'super_admin') return;
    setBusyId(`${admin.id}-${key}`);
    setFeedback(null);
    try {
      const updatedPerms = {
        ...admin.permissions,
        [key]: !admin.permissions[key],
      };
      await updateAdminAccountPermissions(admin.id, { permissions: updatedPerms });
      await loadAdmins();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const executeToggleActive = async (admin: AdminAccount) => {
    if (admin.email.toLowerCase() === currentAdminEmail.toLowerCase()) {
      setFeedback({ type: 'error', message: 'You cannot disable your own active Super Admin session.' });
      return;
    }
    if (!admin.is_active && subAdminLimitReached) {
      setFeedback({
        type: 'error',
        message: `Cannot activate ${admin.email}: Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts reached. Deactivate or delete another Sub Admin first.`,
      });
      return;
    }
    setBusyId(admin.id);
    setFeedback(null);
    try {
      const targetActive = !admin.is_active;
      await toggleSubAdminStatusInCloud(admin.id, targetActive);
      setFeedback({
        type: 'success',
        message: `${admin.email} has been ${targetActive ? 'activated' : 'deactivated'}.`,
      });
      await loadAdmins();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleActiveClick = (admin: AdminAccount) => {
    if (admin.email.toLowerCase() === currentAdminEmail.toLowerCase()) {
      setFeedback({ type: 'error', message: 'You cannot disable your own active Super Admin session.' });
      return;
    }
    if (admin.is_active) {
      setConfirmTarget({ mode: 'disable', admin });
    } else {
      executeToggleActive(admin);
    }
  };

  const handleSaveEditModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAdmin) return;
    if (editingAdmin.role === 'super_admin' || editingAdmin.id === PROTECTED_SUPER_ADMIN_ID) {
      setFeedback({
        type: 'error',
        message: 'Security Guard: The single protected Super Admin account cannot be modified.',
      });
      setEditingAdmin(null);
      return;
    }
    if (editSecretInput && editSecretInput.length < 8) {
      setFeedback({
        type: 'error',
        message: 'New password must be at least 8 characters long.',
      });
      return;
    }
    if (!editingAdmin.is_active && editIsActive && subAdminLimitReached) {
      setFeedback({
        type: 'error',
        message: `Cannot activate ${editingAdmin.email}: Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts reached.`,
      });
      return;
    }
    setIsSubmitting(true);
    setFeedback(null);
    try {
      await upsertSubAdminToCloud({
        id: editingAdmin.id,
        email: editingAdmin.email,
        full_name: editName.trim(),
        role: editRole === 'admin' ? 'admin' : 'sub_admin',
        permissions: { ...editPerms, apk_management: false },
        password: editSecretInput || undefined,
        is_active: editIsActive,
      });
      setEditingAdmin(null);
      setEditSecretInput('');
      setShowEditSecret(false);
      setFeedback({
        type: 'success',
        message: `Updated Sub Admin ${editingAdmin.email}${editSecretInput ? ' (including new password)' : ''}.`,
      });
      await loadAdmins();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || String(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const executeDelete = async (admin: AdminAccount) => {
    setBusyId(admin.id);
    setFeedback(null);
    try {
      await deleteAdminAccount(admin.id, admin.email);
      setFeedback({
        type: 'success',
        message: `Removed Sub Admin ${admin.email} (historical audit logs preserved).`,
      });
      await loadAdmins();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const executeResetAccess = async (admin: AdminAccount, sendEmail: boolean) => {
    setBusyId(admin.id);
    setFeedback(null);
    try {
      const res = await resetSubAdminAccess(admin.id, { sendPasswordResetEmail: sendEmail });
      setFeedback({ type: 'success', message: res.note });
      await loadAdmins();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const executeResetMfa = async (admin: AdminAccount) => {
    setBusyId(admin.id);
    setFeedback(null);
    try {
      const res = await resetSubAdminMfa(admin.id, admin.email);
      setFeedback({ type: 'success', message: res.message });
      await loadAdmins();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmCriticalAction = async () => {
    if (!confirmTarget) return;
    const { mode, admin } = confirmTarget;
    const sendEmail = sendResetEmailOnReset;
    setConfirmTarget(null);
    setSendResetEmailOnReset(false);
    if (mode === 'disable') {
      await executeToggleActive(admin);
    } else if (mode === 'reset') {
      await executeResetAccess(admin, sendEmail);
    } else if (mode === 'reset_mfa') {
      await executeResetMfa(admin);
    } else {
      await executeDelete(admin);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <ShieldCheck className="w-5 h-5 text-indigo-600" />
            <h2 className="text-lg font-bold text-slate-900">Super Admin &amp; Sub-Admin Permissions Control</h2>
          </div>
          <p className="text-xs text-slate-500">
            Strictly 1 Super Admin (Protected) &bull; Up to {MAX_SUB_ADMINS} Active Sub Admins ({subAdminCount}/{MAX_SUB_ADMINS} active, {remainingSlots} slots available) &bull; Individual module switches ({totalPermissionCount} modules).
          </p>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200">
              Super Admin: {superAdminCount}/1 (Locked &amp; Protected)
            </span>
            <span
              className={`text-[11px] font-bold px-2.5 py-0.5 rounded border ${
                subAdminLimitReached
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : 'bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              Active Sub Admins: {subAdminCount}/{MAX_SUB_ADMINS}
              {subAdminLimitReached ? ' (Limit Reached)' : ` (${remainingSlots} slots available)`}
            </span>
            {inactiveSubAdminCount > 0 && (
              <span className="text-[11px] font-bold px-2.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                Inactive Sub Admins: {inactiveSubAdminCount}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative w-56">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search admin email or name..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <button
            onClick={() => {
              setNewRole('sub_admin');
              setNewPerms({ ...DEFAULT_SUBADMIN_PERMISSIONS });
              setNewSecretInput('');
              setShowCreateSecret(false);
              setNewIsActive(true);
              setShowCreateModal(true);
            }}
            disabled={subAdminLimitReached}
            title={
              subAdminLimitReached
                ? `Maximum ${MAX_SUB_ADMINS} active Sub Admin accounts reached`
                : 'Create a delegated Sub Admin account'
            }
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-xs transition-colors cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <UserPlus className="w-4 h-4" />
            <span>{subAdminLimitReached ? 'Active Limit (10/10)' : 'Create Sub Admin'}</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-4 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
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
          <button onClick={() => setFeedback(null)} className="p-1 hover:opacity-70 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {!mfaStatusSupported && mfaStatusNote && (
        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-600 flex items-center gap-2">
          <Smartphone className="w-4 h-4 text-slate-400 shrink-0" />
          <span>{mfaStatusNote}</span>
        </div>
      )}

      {/* Database Missing Table Notice */}
      {accountsResult?.status === 'error' && (
        <div className="p-5 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 space-y-2">
          <div className="flex items-center gap-2 font-bold text-amber-800">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            <span>public.admin_users Table Setup Required for Persistent Multi-Admin Accounts</span>
          </div>
          <p className="text-amber-800 leading-relaxed font-mono text-[11px]">{accountsResult.error}</p>
          <p className="text-amber-800">
            Your Super Admin session (<strong className="font-mono">{currentAdminEmail}</strong>) remains active. Review and apply the hardened RBAC SQL script in the <strong>Supabase SQL</strong> tab to persist sub-admin accounts across sessions.
          </p>
          <button
            onClick={() => onNavigateTab('supabase')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-200/80 hover:bg-amber-300 text-amber-950 font-bold rounded-lg cursor-pointer"
          >
            Open Supabase SQL Tab &rarr;
          </button>
        </div>
      )}

      {/* Admin Accounts Cards & Inline Granular Permission Matrix */}
      {isLoading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-400 text-xs">
          <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
          <span>Loading Admin accounts from public.admin_users...</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-slate-500 text-xs space-y-2">
          <ShieldCheck className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="font-bold text-slate-700 text-sm">No Sub-Admin Records Found in public.admin_users</p>
          <p className="max-w-md mx-auto text-slate-400">
            Click <strong>Create Sub Admin</strong> above to add delegated administrators and assign individual feature switches.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map(admin => {
            const isSuper = admin.role === 'super_admin' || admin.id === PROTECTED_SUPER_ADMIN_ID;
            const enabledCount = ADMIN_PERMISSION_META.filter(m => admin.permissions[m.key]).length;
            const createdLabel = formatCreatedDate(admin.created_at);

            return (
              <div
                key={admin.id}
                className={`bg-white border rounded-2xl p-5 shadow-xs transition-all ${
                  admin.is_active ? 'border-slate-200' : 'border-rose-200 bg-rose-50/20 opacity-85'
                }`}
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-sm ${
                        isSuper
                          ? 'bg-indigo-100 text-indigo-700'
                          : 'bg-blue-50 text-blue-700'
                      }`}
                    >
                      {admin.full_name.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-bold text-slate-900">{admin.full_name}</h3>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded font-bold uppercase ${
                            isSuper
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {isSuper ? 'Super Admin' : 'Sub Admin'}
                        </span>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded font-bold ${
                            admin.is_active
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {admin.is_active ? 'Active' : 'Inactive'}
                        </span>
                        {mfaStatuses[admin.id] && (
                          <span
                            className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded font-bold ${
                              mfaStatuses[admin.id].hasVerifiedTotp
                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                : 'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}
                          >
                            <Smartphone className="w-2.5 h-2.5" />
                            {mfaStatuses[admin.id].hasVerifiedTotp
                              ? `2FA Enrolled (${mfaStatuses[admin.id].verifiedTotpCount})`
                              : '2FA Not Enrolled'}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500 font-mono mt-0.5">
                        <span>{admin.email}</span>
                        <span>&middot;</span>
                        <span>{enabledCount}/{totalPermissionCount} modules enabled</span>
                        <span>&middot;</span>
                        <span className="inline-flex items-center gap-1 text-slate-400">
                          <Calendar className="w-3 h-3" />
                          Created {createdLabel}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    {isSuper ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-bold text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-lg">
                        <Lock className="w-3.5 h-3.5" />
                        <span>Protected Single Super Admin</span>
                      </span>
                    ) : (
                      <button
                        onClick={() => {
                          setEditingAdmin(admin);
                          setEditName(admin.full_name);
                          setEditRole(admin.role === 'admin' ? 'admin' : 'sub_admin');
                          setEditPerms({ ...admin.permissions, apk_management: false });
                          setEditSecretInput('');
                          setShowEditSecret(false);
                          setEditIsActive(admin.is_active);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                      >
                        <Sliders className="w-3.5 h-3.5" />
                        <span>Edit Sub Admin</span>
                      </button>
                    )}

                    {!isSuper && (
                      <button
                        onClick={() => {
                          setSendResetEmailOnReset(false);
                          setConfirmTarget({ mode: 'reset', admin });
                        }}
                        disabled={busyId === admin.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer"
                        title="Reset Sub-Admin Permissions & Re-enable Access"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reset Access</span>
                      </button>
                    )}

                    {!isSuper && (
                      <button
                        onClick={() => setConfirmTarget({ mode: 'reset_mfa', admin })}
                        disabled={busyId === admin.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-purple-700 bg-purple-50 hover:bg-purple-100 rounded-lg cursor-pointer"
                        title="Remove Sub-Admin's TOTP Authenticator factor so they can re-enroll"
                      >
                        <ShieldOff className="w-3.5 h-3.5" />
                        <span>Reset 2FA</span>
                      </button>
                    )}

                    {!isSuper && admin.email.toLowerCase() !== currentAdminEmail.toLowerCase() && (
                      <button
                        onClick={() => handleToggleActiveClick(admin)}
                        disabled={busyId === admin.id}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer ${
                          admin.is_active
                            ? 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                            : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                        }`}
                      >
                        {admin.is_active ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                        <span>{admin.is_active ? 'Deactivate' : 'Activate'}</span>
                      </button>
                    )}

                    {!isSuper && admin.email.toLowerCase() !== currentAdminEmail.toLowerCase() && (
                      <button
                        onClick={() => setConfirmTarget({ mode: 'delete', admin })}
                        disabled={busyId === admin.id}
                        className="p-1.5 text-rose-600 bg-rose-50 hover:bg-rose-100 rounded-lg cursor-pointer"
                        title="Delete Sub Admin"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Granular Permission Switches */}
                <div className="pt-4">
                  <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-2.5">
                    Module Permission Switches ({totalPermissionCount}) {isSuper ? '(Super Admin retains full access)' : '(Click to toggle live)'}
                  </span>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {ADMIN_PERMISSION_META.map(perm => {
                      const isLockedSuperOnly = perm.key === 'apk_management' && !isSuper;
                      const active = isSuper || (!isLockedSuperOnly && Boolean(admin.permissions[perm.key]));
                      const isToggling = busyId === `${admin.id}-${perm.key}`;

                      return (
                        <button
                          key={perm.key}
                          type="button"
                          disabled={isSuper || isToggling || isLockedSuperOnly}
                          onClick={() => handleTogglePermSwitch(admin, perm.key)}
                          title={perm.description}
                          className={`flex items-center justify-between px-3 py-2 rounded-xl border text-left text-xs transition-all ${
                            active
                              ? 'bg-blue-50/70 border-blue-200 text-blue-900'
                              : 'bg-slate-50 border-slate-200 text-slate-500'
                          } ${isSuper || isLockedSuperOnly ? 'cursor-default opacity-75' : 'hover:border-blue-400 cursor-pointer'}`}
                        >
                          <span className="font-semibold truncate pr-2">
                            {perm.label}
                            {isLockedSuperOnly ? ' (Super Only)' : ''}
                          </span>
                          <span
                            className={`w-7 h-4 rounded-full relative transition-colors shrink-0 ${
                              active ? 'bg-blue-600' : 'bg-slate-300'
                            }`}
                          >
                            <span
                              className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                                active ? 'left-3.5' : 'left-0.5'
                              }`}
                            />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Sub Admin Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-xl w-full border border-slate-200 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-base font-bold text-slate-900">Create New Sub Admin</h3>
                <p className="text-[11px] text-slate-500">
                  Active slots: {subAdminCount}/{MAX_SUB_ADMINS} ({remainingSlots} slots remaining)
                </p>
              </div>
              <button
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={e => setNewName(e.target.value)}
                    placeholder="e.g. Operations Manager"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Login Identifier (Email) *</label>
                  <input
                    type="email"
                    required
                    value={newEmail}
                    onChange={e => setNewEmail(e.target.value)}
                    placeholder="authorized-admin@domain.com"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-800 mb-1">
                    Password * (min 8 chars, hashed server-side)
                  </label>
                  <div className="relative">
                    <input
                      type={showCreateSecret ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={newSecretInput}
                      onChange={e => setNewSecretInput(e.target.value)}
                      placeholder="Min 8 characters"
                      className="w-full pl-3 pr-9 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCreateSecret(v => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                      aria-label={showCreateSecret ? 'Hide password' : 'Show password'}
                    >
                      {showCreateSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Role Level</label>
                  <select
                    value={newRole}
                    disabled
                    onChange={e => setNewRole(e.target.value as AdminRole)}
                    className="w-full px-3 py-2 bg-slate-100 border border-slate-200 rounded-lg text-slate-700 cursor-not-allowed"
                  >
                    <option value="sub_admin">Sub-Admin (Granular Permissions · Max 10 Active)</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <span className="font-bold text-slate-800 block">Initial Account Status</span>
                  <span className="text-[10px] text-slate-500">
                    Active Sub Admins count toward the 10-slot limit. Inactive accounts can be activated later when a slot is free.
                  </span>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer font-bold">
                  <input
                    type="checkbox"
                    checked={newIsActive}
                    onChange={e => setNewIsActive(e.target.checked)}
                    className="w-4 h-4 text-emerald-600 rounded"
                  />
                  <span className={newIsActive ? 'text-emerald-700' : 'text-slate-500'}>
                    {newIsActive ? 'Active' : 'Inactive'}
                  </span>
                </label>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="font-bold text-slate-800">
                    Assign Module Permissions ({totalPermissionCount} Switches)
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const next = { ...DEFAULT_SUBADMIN_PERMISSIONS };
                        for (const m of ADMIN_PERMISSION_META) {
                          next[m.key] = m.key !== 'apk_management';
                        }
                        setNewPerms(next);
                      }}
                      className="text-blue-600 hover:underline font-semibold cursor-pointer"
                    >
                      Enable All Sub-Admin Modules
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setNewPerms({ ...DEFAULT_SUBADMIN_PERMISSIONS, dashboard: false })
                      }
                      className="text-slate-500 hover:underline font-semibold cursor-pointer"
                    >
                      Clear All
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {ADMIN_PERMISSION_META.map(perm => {
                    const isLocked = perm.key === 'apk_management';
                    return (
                      <label
                        key={perm.key}
                        className={`flex items-start gap-2.5 p-2.5 rounded-xl border border-slate-200 bg-slate-50 ${
                          isLocked ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer hover:bg-blue-50/40'
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={isLocked}
                          checked={isLocked ? false : newPerms[perm.key]}
                          onChange={e =>
                            setNewPerms(prev => ({ ...prev, [perm.key]: e.target.checked }))
                          }
                          className="mt-0.5 w-4 h-4 text-blue-600 rounded"
                        />
                        <div>
                          <span className="font-bold text-slate-900 block">
                            {perm.label}
                            {isLocked ? ' (Super Admin Only)' : ''}
                          </span>
                          <span className="text-[10px] text-slate-500">{perm.description}</span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || (newIsActive && subAdminLimitReached)}
                  className="px-5 py-2 text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  <span>Create Sub Admin</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Existing Sub Admin Modal */}
      {editingAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-xl w-full border border-slate-200 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-base font-bold text-slate-900">Edit Sub Admin</h3>
                <p className="text-xs text-slate-500 font-mono">{editingAdmin.email}</p>
              </div>
              <button
                onClick={() => setEditingAdmin(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditModal} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={e => setEditName(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Role Level</label>
                  <select
                    value={editRole}
                    disabled
                    onChange={e => setEditRole(e.target.value as AdminRole)}
                    className="w-full px-3 py-2 bg-slate-100 border border-slate-200 rounded-lg text-slate-700 cursor-not-allowed"
                  >
                    <option value="sub_admin">Sub-Admin (Granular Permissions)</option>
                    <option value="admin">Sub-Admin (Legacy Alias)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-800 mb-1">
                    Set New Password (Optional, min 8 chars)
                  </label>
                  <div className="relative">
                    <input
                      type={showEditSecret ? 'text' : 'password'}
                      minLength={8}
                      value={editSecretInput}
                      onChange={e => setEditSecretInput(e.target.value)}
                      placeholder="Leave blank to keep current password"
                      className="w-full pl-3 pr-9 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEditSecret(v => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                      aria-label={showEditSecret ? 'Hide password' : 'Show password'}
                    >
                      {showEditSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div>
                    <span className="font-bold text-slate-800 block">Account Status</span>
                    <span className="text-[10px] text-slate-500">Deactivating revokes active access immediately</span>
                  </div>
                  <label className="inline-flex items-center gap-2 cursor-pointer font-bold">
                    <input
                      type="checkbox"
                      checked={editIsActive}
                      onChange={e => setEditIsActive(e.target.checked)}
                      className="w-4 h-4 text-emerald-600 rounded"
                    />
                    <span className={editIsActive ? 'text-emerald-700' : 'text-rose-600'}>
                      {editIsActive ? 'Active' : 'Inactive'}
                    </span>
                  </label>
                </div>
              </div>

              {editRole !== 'super_admin' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {ADMIN_PERMISSION_META.map(perm => {
                    const isLocked = perm.key === 'apk_management';
                    return (
                      <label
                        key={perm.key}
                        className={`flex items-start gap-2.5 p-2.5 rounded-xl border border-slate-200 bg-slate-50 ${
                          isLocked ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={isLocked}
                          checked={isLocked ? false : editPerms[perm.key]}
                          onChange={e =>
                            setEditPerms(prev => ({ ...prev, [perm.key]: e.target.checked }))
                          }
                          className="mt-0.5 w-4 h-4 text-blue-600 rounded"
                        />
                        <div>
                          <span className="font-bold text-slate-900 block">
                            {perm.label}
                            {isLocked ? ' (Super Admin Only)' : ''}
                          </span>
                          <span className="text-[10px] text-slate-500">{perm.description}</span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingAdmin(null)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 text-white bg-blue-600 hover:bg-blue-700 rounded-lg font-bold cursor-pointer disabled:opacity-60 flex items-center gap-1.5"
                >
                  {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  <span>Save Changes</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Disable / Delete / Reset Access / Reset MFA Confirmation Modal */}
      {confirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full border border-slate-200 shadow-xl space-y-4">
            <h3 className="text-sm font-bold text-slate-900">
              {confirmTarget.mode === 'disable'
                ? 'Deactivate Sub Admin Account?'
                : confirmTarget.mode === 'reset'
                ? 'Reset Sub-Admin Access?'
                : confirmTarget.mode === 'reset_mfa'
                ? 'Reset Sub-Admin 2FA Factor?'
                : 'Delete Sub Admin Account?'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {confirmTarget.mode === 'disable'
                ? `Immediately revoke login access for ${confirmTarget.admin.email} and free an active Sub Admin slot? You can reactivate them later if a slot is available.`
                : confirmTarget.mode === 'reset'
                ? `Reset ${confirmTarget.admin.email} back to baseline permissions and re-enable account access?`
                : confirmTarget.mode === 'reset_mfa'
                ? `Remove enrolled Authenticator 2FA factors for ${confirmTarget.admin.email}? They will be required to scan a new QR code on their next sign-in.`
                : `Permanently delete ${confirmTarget.admin.email} from admin access? Historical activity logs will remain preserved.`}
            </p>
            {confirmTarget.mode === 'reset' && (
              <label className="flex items-start gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={sendResetEmailOnReset}
                  onChange={e => setSendResetEmailOnReset(e.target.checked)}
                  className="mt-0.5 rounded text-blue-600"
                />
                <span className="text-slate-700">
                  Also send Supabase Auth password reset email to <strong>{confirmTarget.admin.email}</strong>
                </span>
              </label>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmTarget(null);
                  setSendResetEmailOnReset(false);
                }}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmCriticalAction}
                className={`px-4 py-2 text-xs font-bold text-white rounded-lg cursor-pointer ${
                  confirmTarget.mode === 'disable'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : confirmTarget.mode === 'reset'
                    ? 'bg-blue-600 hover:bg-blue-700'
                    : confirmTarget.mode === 'reset_mfa'
                    ? 'bg-purple-600 hover:bg-purple-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {confirmTarget.mode === 'disable'
                  ? 'Confirm Deactivate'
                  : confirmTarget.mode === 'reset'
                  ? 'Confirm Reset Access'
                  : confirmTarget.mode === 'reset_mfa'
                  ? 'Confirm Reset 2FA'
                  : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
