import React, { useState, useEffect, useMemo } from 'react';
import {
  Headphones,
  Send,
  User,
  Phone,
  Loader2,
  Search,
  Paperclip,
  UserCheck,
  RefreshCw,
  X,
  AlertTriangle,
  MessageCircle,
  ExternalLink,
} from 'lucide-react';
import { SupportTicket } from '../../../types/finvoyage';
import { useSupportContacts } from '../../../hooks/useSupportContacts';
import {
  fetchTicketsWithDiagnostics,
  replyToSupportTicket,
  assignSupportTicket,
  resolveSignedStorageUrl,
} from '../../../lib/finvoyageService';

interface HelpDeskSectionProps {
  currentAdminEmail?: string;
}

export const HelpDeskSection: React.FC<HelpDeskSectionProps> = ({ currentAdminEmail }) => {
  const { contacts: supportContacts } = useSupportContacts();
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedTicket, setSelectedTicket] = useState<SupportTicket | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'in_progress' | 'resolved'>('all');
  const [search, setSearch] = useState('');

  const [assigneeInput, setAssigneeInput] = useState('');
  const [isAssigning, setIsAssigning] = useState(false);

  const [replyText, setReplyText] = useState('');
  const [replyStatus, setReplyStatus] = useState<'in_progress' | 'resolved'>('resolved');
  const [isReplying, setIsReplying] = useState(false);

  const [attachmentPreviewUrl, setAttachmentPreviewUrl] = useState<string | null>(null);
  const [loadingAttachment, setLoadingAttachment] = useState(false);
  const [ticketError, setTicketError] = useState<string | null>(null);

  useEffect(() => {
    loadTickets();
    const handleRealtime = (event: Event) => {
      const table = (event as CustomEvent<{ table?: string }>).detail?.table;
      if (table === 'support_tickets') {
        loadTickets();
      }
    };
    window.addEventListener('finvoyage:realtime', handleRealtime);
    return () => window.removeEventListener('finvoyage:realtime', handleRealtime);
  }, []);

  const loadTickets = async () => {
    setIsLoading(true);
    const res = await fetchTicketsWithDiagnostics();
    setTickets(res.data);
    if (res.error) setTicketError(res.error);
    else setTicketError(null);

    if (res.data.length > 0) {
      setSelectedTicket(prev => {
        const refreshed = prev ? res.data.find(t => t.id === prev.id) : null;
        const target = refreshed || res.data[0];
        setAssigneeInput(target.assigned_admin || currentAdminEmail || '');
        return target;
      });
    } else {
      setSelectedTicket(null);
      setAssigneeInput(currentAdminEmail || '');
    }
    setIsLoading(false);
  };

  const filteredTickets = useMemo(() => {
    return tickets.filter(t => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          t.subject.toLowerCase().includes(q) ||
          t.message.toLowerCase().includes(q) ||
          (t.user_name || '').toLowerCase().includes(q) ||
          (t.user_phone || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [tickets, statusFilter, search]);

  const handleSelectTicket = (ticket: SupportTicket) => {
    setSelectedTicket(ticket);
    setReplyText('');
    setReplyStatus(ticket.status === 'in_progress' ? 'in_progress' : 'resolved');
    setAssigneeInput(ticket.assigned_admin || currentAdminEmail || '');
    setAttachmentPreviewUrl(null);
  };

  const handleSaveAssignee = async () => {
    if (!selectedTicket || !assigneeInput.trim()) return;
    setIsAssigning(true);
    setTicketError(null);
    try {
      const nextStatus = selectedTicket.status === 'open' ? 'in_progress' : selectedTicket.status;
      await assignSupportTicket(selectedTicket.id, assigneeInput.trim(), nextStatus);
      await loadTickets();
    } catch (err) {
      setTicketError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsAssigning(false);
    }
  };

  const handleOpenAttachment = async () => {
    if (!selectedTicket?.attachment_url) return;
    setLoadingAttachment(true);
    try {
      const resolved = await resolveSignedStorageUrl(selectedTicket.attachment_url, 'support-attachments');
      if (!resolved) {
        setTicketError('Attachment uses an unreachable local device path and cannot be loaded.');
      } else {
        setAttachmentPreviewUrl(resolved);
      }
    } catch (err) {
      setTicketError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingAttachment(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket || !replyText.trim()) return;

    setIsReplying(true);
    setTicketError(null);
    try {
      await replyToSupportTicket(
        selectedTicket.id,
        replyText.trim(),
        replyStatus,
        assigneeInput.trim() || currentAdminEmail
      );
      setReplyText('');
      await loadTickets();
    } catch (err) {
      setTicketError(`Error sending reply: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsReplying(false);
    }
  };

  const priorityBadge = (priority: SupportTicket['priority']) => {
    if (priority === 'high') {
      return <span className="text-[10px] px-2 py-0.5 rounded font-bold uppercase bg-rose-100 text-rose-800">High</span>;
    }
    if (priority === 'low') {
      return <span className="text-[10px] px-2 py-0.5 rounded font-bold uppercase bg-slate-100 text-slate-600">Low</span>;
    }
    return <span className="text-[10px] px-2 py-0.5 rounded font-bold uppercase bg-blue-100 text-blue-800">Medium</span>;
  };

  const statusBadge = (status: SupportTicket['status']) => {
    if (status === 'resolved') {
      return <span className="text-[10px] px-2 py-0.5 rounded font-bold uppercase bg-emerald-100 text-emerald-800">Resolved</span>;
    }
    if (status === 'in_progress') {
      return <span className="text-[10px] px-2 py-0.5 rounded font-bold uppercase bg-blue-100 text-blue-800">In Progress</span>;
    }
    return <span className="text-[10px] px-2 py-0.5 rounded font-bold uppercase bg-amber-100 text-amber-800">Open</span>;
  };

  return (
    <div className="space-y-6">
      {ticketError && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-mono flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{ticketError}</span>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Headphones className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-bold text-slate-900">User Help Desk &amp; Support Inquiries</h2>
          </div>
          <p className="text-xs text-slate-500">
            Filter tickets, assign staff, inspect private user attachments, and send official APK replies.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {supportContacts.hasWhatsapp && (
            <a
              href={supportContacts.whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold"
            >
              <MessageCircle className="w-4 h-4 text-emerald-600" />
              <span>WhatsApp ({supportContacts.whatsappDisplay})</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
          {supportContacts.hasHelpline && (
            <a
              href={supportContacts.helplineTelUrl}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 rounded-xl text-xs font-semibold"
            >
              <Phone className="w-4 h-4 text-blue-600" />
              <span>Helpline ({supportContacts.helplineDisplay})</span>
            </a>
          )}

          <button
            onClick={loadTickets}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh Tickets</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(['all', 'open', 'in_progress', 'resolved'] as const).map(st => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg capitalize cursor-pointer ${
                statusFilter === st
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {st.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search subject, name, phone..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Tickets List */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
          <div className="p-4 border-b border-slate-100 bg-slate-50 font-bold text-xs text-slate-700 uppercase tracking-wider">
            Matching Inquiries ({filteredTickets.length})
          </div>

          <div className="divide-y divide-slate-100 max-h-[600px] overflow-y-auto">
            {isLoading ? (
              <div className="py-12 text-center text-xs text-slate-400">
                <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-blue-600" />
                Loading tickets...
              </div>
            ) : filteredTickets.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">
                No support tickets match the selected filter.
              </div>
            ) : (
              filteredTickets.map(ticket => {
                const isSelected = selectedTicket?.id === ticket.id;

                return (
                  <div
                    key={ticket.id}
                    onClick={() => handleSelectTicket(ticket)}
                    className={`p-4 cursor-pointer transition-colors ${
                      isSelected ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="font-bold text-slate-900 text-xs truncate">
                        {ticket.subject}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {priorityBadge(ticket.priority)}
                        {statusBadge(ticket.status)}
                      </div>
                    </div>

                    <p className="text-[11px] text-slate-500 line-clamp-2 mb-2 leading-relaxed">
                      {ticket.message}
                    </p>

                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span>{ticket.user_name || 'User'}</span>
                      <span>{new Date(ticket.created_at).toLocaleDateString()}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Selected Ticket Detail & Actions */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
          {selectedTicket ? (
            <div className="space-y-4">
              <div className="border-b border-slate-100 pb-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-base font-bold text-slate-900">{selectedTicket.subject}</h3>
                  <div className="flex items-center gap-1.5">
                    {priorityBadge(selectedTicket.priority)}
                    {statusBadge(selectedTicket.status)}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500 mt-2">
                  <span className="flex items-center gap-1 font-semibold text-slate-700">
                    <User className="w-3.5 h-3.5 text-blue-600" />
                    {selectedTicket.user_name || 'User'}
                  </span>
                  {selectedTicket.user_phone && (
                    <span className="flex items-center gap-1 font-mono">
                      <Phone className="w-3.5 h-3.5 text-slate-400" />
                      {selectedTicket.user_phone}
                    </span>
                  )}
                  <span className="text-[11px]">
                    {new Date(selectedTicket.created_at).toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Assign Admin Control */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center gap-2">
                <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5 shrink-0">
                  <UserCheck className="w-3.5 h-3.5 text-blue-600" />
                  Assigned Admin:
                </label>
                <input
                  type="text"
                  value={assigneeInput}
                  onChange={e => setAssigneeInput(e.target.value)}
                  placeholder="assigned-admin@domain.com"
                  className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg font-mono text-slate-900"
                />
                <button
                  type="button"
                  disabled={isAssigning || !assigneeInput.trim()}
                  onClick={handleSaveAssignee}
                  className="px-3 py-1.5 text-xs font-bold text-white bg-slate-800 hover:bg-slate-900 rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {isAssigning ? 'Saving...' : 'Assign'}
                </button>
              </div>

              {/* User Message */}
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-800 leading-relaxed space-y-2">
                <span className="font-bold text-slate-400 block uppercase text-[10px]">
                  User Query:
                </span>
                <p>{selectedTicket.message}</p>

                {selectedTicket.attachment_url && (
                  <div className="pt-2 border-t border-slate-200/70">
                    <button
                      type="button"
                      disabled={loadingAttachment}
                      onClick={handleOpenAttachment}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer"
                    >
                      {loadingAttachment ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Paperclip className="w-3.5 h-3.5" />
                      )}
                      <span>View User Attachment</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Admin Reply Thread */}
              {selectedTicket.reply_history && selectedTicket.reply_history.length > 0 ? (
                <div className="space-y-2">
                  <span className="font-bold text-blue-700 uppercase text-[10px] block">
                    Admin Reply History ({selectedTicket.reply_history.length})
                  </span>
                  {selectedTicket.reply_history.map((entry, idx) => (
                    <div
                      key={`${entry.created_at}:${idx}`}
                      className="p-3.5 bg-blue-50/80 rounded-xl border border-blue-200 text-xs text-blue-950 leading-relaxed"
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="font-bold text-blue-700 text-[10px] uppercase">
                          {entry.sender_email || 'Admin'}
                          {entry.status ? ` · ${entry.status}` : ''}
                        </span>
                        {entry.created_at && (
                          <span className="text-[10px] text-blue-600 font-mono">
                            {new Date(entry.created_at).toLocaleString()}
                          </span>
                        )}
                      </div>
                      <p className="whitespace-pre-wrap">{entry.message}</p>
                    </div>
                  ))}
                </div>
              ) : (
                selectedTicket.admin_reply && (
                  <div className="p-4 bg-blue-50/80 rounded-xl border border-blue-200 text-xs text-blue-950 leading-relaxed">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-bold text-blue-600 uppercase text-[10px]">
                        Official Admin Reply
                      </span>
                      {selectedTicket.replied_at && (
                        <span className="text-[10px] text-blue-600 font-mono">
                          {new Date(selectedTicket.replied_at).toLocaleString()}
                        </span>
                      )}
                    </div>
                    <p className="whitespace-pre-wrap">{selectedTicket.admin_reply}</p>
                  </div>
                )
              )}

              {/* Reply Form */}
              <form onSubmit={handleSendReply} className="space-y-3 pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="block text-xs font-bold text-slate-800">
                    Compose Official Reply:
                  </label>
                  <select
                    value={replyStatus}
                    onChange={e => setReplyStatus(e.target.value as 'in_progress' | 'resolved')}
                    className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-800"
                  >
                    <option value="in_progress">Mark In Progress</option>
                    <option value="resolved">Mark Resolved</option>
                  </select>
                </div>

                <textarea
                  rows={3}
                  required
                  value={replyText}
                  onChange={e => setReplyText(e.target.value)}
                  placeholder="Type official reply synced to user’s APK help screen..."
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
                />

                <button
                  type="submit"
                  disabled={isReplying}
                  className="px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-all cursor-pointer flex items-center gap-2 disabled:opacity-60"
                >
                  {isReplying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>Send Reply &amp; Update Status</span>
                </button>
              </form>
            </div>
          ) : (
            <div className="py-20 text-center text-slate-400 text-xs">
              Select an inquiry from the list to view the thread.
            </div>
          )}
        </div>
      </div>

      {/* Attachment Preview Modal */}
      {attachmentPreviewUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/75 backdrop-blur-sm">
          <div className="bg-white rounded-2xl p-4 max-w-2xl w-full border border-slate-200 shadow-2xl space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="text-xs font-bold text-slate-800">Support Ticket Attachment</span>
              <button
                type="button"
                onClick={() => setAttachmentPreviewUrl(null)}
                className="p-1 text-slate-500 hover:text-slate-800 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-slate-50 rounded-xl p-2 flex items-center justify-center max-h-[70vh] overflow-auto">
              <img
                src={attachmentPreviewUrl}
                alt="User support attachment"
                className="max-h-[65vh] object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
