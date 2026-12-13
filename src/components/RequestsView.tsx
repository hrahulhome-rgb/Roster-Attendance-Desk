import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Plus, X } from 'lucide-react';
import { apiRequest, formatTimestamp, statusTextColor } from '../api';
import type {
  ConflictDetail,
  EnrichedRequest,
  PublicUser,
  RosterGridData,
  RosterRecord,
} from '../types';
import { RaiseRequestModal } from './RaiseRequestModal';

interface RequestsViewProps {
  user: PublicUser;
  onNotify: (msg: string, isError?: boolean) => void;
  onDataChanged: () => void;
}

export const RequestsView: React.FC<RequestsViewProps> = ({ user, onNotify, onDataChanged }) => {
  const [requests, setRequests] = useState<EnrichedRequest[]>([]);
  const [rosters, setRosters] = useState<RosterRecord[]>([]);
  const [knownTeams, setKnownTeams] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>(
    user.canFinalApprove ? 'PENDING_MANAGER' : 'ALL',
  );
  const [rosterFilter, setRosterFilter] = useState('');
  const [teamFilter, setTeamFilter] = useState('');

  // Bulk selection (Designated Final Approvers only)
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Modals
  const [rejectModal, setRejectModal] = useState<{ ids: string[]; label: string } | null>(null);
  const [rejectNote, setRejectNote] = useState('');

  const [conflictModal, setConflictModal] = useState<{
    reqId: string;
    conflicts: ConflictDetail[];
  } | null>(null);

  const [raiseGrid, setRaiseGrid] = useState<RosterGridData | null>(null);

  const canApprove = Boolean(user.canFinalApprove);
  const canRaise = ['TL', 'SUPER_ADMIN'].includes(user.role);

  const loadData = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (rosterFilter) qs.set('rosterId', rosterFilter);
      if (teamFilter) qs.set('team', teamFilter);

      const [reqs, rList] = await Promise.all([
        apiRequest<EnrichedRequest[]>(`/api/requests?${qs.toString()}`),
        apiRequest<RosterRecord[]>('/api/rosters'),
      ]);
      setRequests(reqs);
      setRosters(rList);
      setKnownTeams((prev) => {
        const merged = new Set(prev);
        for (const r of reqs) {
          if (r.empTeam) merged.add(r.empTeam);
        }
        return Array.from(merged).sort();
      });
      setSelectedIds([]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load change requests.', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [statusFilter, rosterFilter, teamFilter]);

  const teams = knownTeams;

  const pendingInView = useMemo(
    () => requests.filter((r) => r.status === 'PENDING_MANAGER'),
    [requests],
  );

  const reviewRoster = useMemo(() => {
    const nowMs = Date.now();
    return (
      rosters.find((r) => {
        if (r.status !== 'REVIEW') return false;
        const deadlineMs = Date.parse(r.reviewDeadlineAt || '');
        if (Number.isFinite(deadlineMs) && nowMs >= deadlineMs) return false;
        if (user.role === 'TL' && r.tlConfirmations?.[user.empId.toUpperCase()]) return false;
        return true;
      }) || null
    );
  }, [rosters, user]);

  const anyPendingApprovalRoster = useMemo(
    () => rosters.some((r) => r.status === 'PENDING_APPROVAL'),
    [rosters],
  );

  const anyLockedReviewRoster = useMemo(() => {
    const nowMs = Date.now();
    return rosters.some((r) => {
      if (r.status === 'APPROVED' && r.autoFinalized) return true;
      if (r.status === 'REVIEW') {
        const deadlineMs = Date.parse(r.reviewDeadlineAt || '');
        if (Number.isFinite(deadlineMs) && nowMs >= deadlineMs) return true;
      }
      return false;
    });
  }, [rosters]);

  const openRaiseForReviewRoster = async () => {
    if (!reviewRoster) {
      onNotify(
        'No roster is currently open within its configured change request window (or you have already confirmed your team roster as final).',
        true,
      );
      return;
    }
    try {
      const gridData = await apiRequest<RosterGridData>(`/api/rosters/${encodeURIComponent(reviewRoster.rosterId)}`);
      if (!gridData.windowState?.canRaiseRequests) {
        onNotify(
          gridData.windowState?.raiseBlockReason || 'Change requests are closed for this roster.',
          true,
        );
        return;
      }
      setRaiseGrid(gridData);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load roster for request form.', true);
    }
  };

  const handleApproveSingle = async (reqId: string, confirmConflict = false) => {
    setBusy(true);
    try {
      await apiRequest(`/api/requests/${encodeURIComponent(reqId)}/action`, {
        method: 'POST',
        body: { decision: 'APPROVE', confirmConflict },
      });
      setConflictModal(null);
      onNotify(`Approved ${reqId} and updated roster shifts.`);
      await loadData();
      onDataChanged();
    } catch (err) {
      const apiErr = err as { conflict?: boolean; conflicts?: ConflictDetail[]; message?: string };
      if (apiErr.conflict && Array.isArray(apiErr.conflicts)) {
        setConflictModal({ reqId, conflicts: apiErr.conflicts });
      } else {
        onNotify(apiErr.message || 'Approval failed.', true);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectModal || !rejectNote.trim()) return;
    setBusy(true);
    try {
      if (rejectModal.ids.length === 1) {
        await apiRequest(`/api/requests/${encodeURIComponent(rejectModal.ids[0])}/action`, {
          method: 'POST',
          body: { decision: 'REJECT', note: rejectNote.trim() },
        });
        onNotify(`Rejected ${rejectModal.ids[0]}.`);
      } else {
        const res = await apiRequest<{ processed: number }>('/api/requests/bulk-action', {
          method: 'POST',
          body: { reqIds: rejectModal.ids, decision: 'REJECT', note: rejectNote.trim() },
        });
        onNotify(`Rejected ${res.processed} request(s).`);
      }
      setRejectModal(null);
      setRejectNote('');
      await loadData();
      onDataChanged();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Rejection failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleBulkApprove = async () => {
    if (selectedIds.length === 0) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ processed: number; skippedConflicts: string[] }>('/api/requests/bulk-action', {
        method: 'POST',
        body: { reqIds: selectedIds, decision: 'APPROVE' },
      });
      if (res.skippedConflicts.length > 0) {
        onNotify(
          `Approved ${res.processed} request(s). Skipped ${res.skippedConflicts.length} with cell conflicts (${res.skippedConflicts.join(', ')}) — approve individually to confirm.`,
          true,
        );
      } else {
        onNotify(`Bulk approved ${res.processed} request(s).`);
      }
      await loadData();
      onDataChanged();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bulk approve failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async (reqId: string) => {
    setBusy(true);
    try {
      await apiRequest(`/api/requests/${encodeURIComponent(reqId)}/withdraw`, { method: 'POST' });
      onNotify(`Withdrew request ${reqId}.`);
      await loadData();
      onDataChanged();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Withdraw failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAllPending = () => {
    if (selectedIds.length === pendingInView.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(pendingInView.map((r) => r.reqId));
    }
  };

  return (
    <div className="space-y-4">
      {/* Filters & Action Bar */}
      <div className="surface-3d rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
          {/* Interactive status segmented filter */}
          <div className="inline-flex items-center p-1 bg-slate-100/90 border border-slate-200/80 rounded-xl overflow-x-auto max-w-full">
            {[
              { id: 'PENDING_MANAGER', label: 'Pending' },
              { id: 'APPROVED', label: 'Approved' },
              { id: 'REJECTED', label: 'Rejected' },
              { id: 'ALL', label: 'All' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-all whitespace-nowrap shrink-0 min-h-[36px] ${
                  statusFilter === tab.id
                    ? 'bg-gradient-to-b from-indigo-600 to-blue-700 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:flex sm:items-center gap-2">
            <select
              aria-label="Filter by roster"
              value={rosterFilter}
              onChange={(e) => setRosterFilter(e.target.value)}
              className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white shadow-xs min-h-[44px] sm:min-h-[38px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="">All Rosters</option>
              {rosters.map((r) => (
                <option key={r.rosterId} value={r.rosterId}>
                  {r.title}
                </option>
              ))}
            </select>

            {canApprove && (
              <select
                aria-label="Filter by team"
                value={teamFilter}
                onChange={(e) => setTeamFilter(e.target.value)}
                className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white shadow-xs min-h-[44px] sm:min-h-[38px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="">All Teams</option>
                {teams.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canApprove && selectedIds.length > 0 && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={handleBulkApprove}
                className="btn-3d-emerald px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
              >
                Approve Selected ({selectedIds.length})
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  setRejectModal({
                    ids: selectedIds,
                    label: `${selectedIds.length} selected request(s)`,
                  })
                }
                className="px-3.5 py-2 text-xs font-semibold text-rose-700 bg-rose-50/80 border border-rose-200 hover:bg-rose-100 rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
              >
                Reject Selected
              </button>
            </>
          )}

          {canRaise && reviewRoster && (
            <button
              type="button"
              onClick={openRaiseForReviewRoster}
              title={`Raise request for ${reviewRoster.title}`}
              className="btn-3d-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[42px] w-full sm:w-auto"
            >
              <Plus className="w-4 h-4" />
              Raise Request
            </button>
          )}
        </div>
      </div>

      {canRaise && !reviewRoster && (
        <div
          className={`surface-3d rounded-xl px-4 py-3 text-xs border ${
            anyPendingApprovalRoster
              ? 'bg-indigo-50/75 border-indigo-200/90 text-slate-800'
              : 'text-slate-700 border-slate-300/80'
          }`}
        >
          {anyPendingApprovalRoster
            ? 'Roster has been closed by WFM and is in review with the Manager for final closure. Change requests are locked.'
            : anyLockedReviewRoster
              ? 'The roster review window has closed. No further changes will be picked or entertained, and the locked roster is considered as the Final roster.'
              : 'No tentative roster is currently open for change requests (either finalized or already confirmed by your team).'}
        </div>
      )}

      {!canApprove && user.role === 'MANAGER' && pendingInView.length > 0 && (
        <div className="surface-3d rounded-xl px-4 py-3 text-xs text-slate-700 border border-slate-300/80 bg-slate-50/90">
          Final approval on roster change requests is assigned per user by the Super Admin. Ask the Super Admin to grant
          you Final Approval access if you need to approve or reject requests.
        </div>
      )}

      {/* Requests List / Table */}
      <div className="surface-3d rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500">Loading change requests...</div>
        ) : requests.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate-500">
            No change requests match the current filters.
          </div>
        ) : (
          <>
            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {canApprove && pendingInView.length > 0 && (
                <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200/80 flex items-center justify-between text-xs">
                  <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={selectedIds.length === pendingInView.length}
                      onChange={toggleAllPending}
                      className="w-4 h-4 rounded border-slate-300 text-indigo-600"
                    />
                    Select all pending ({pendingInView.length})
                  </label>
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    {selectedIds.length} selected
                  </span>
                </div>
              )}

              {requests.map((req) => (
                <div key={req.reqId} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      {canApprove && req.status === 'PENDING_MANAGER' && (
                        <input
                          type="checkbox"
                          aria-label={`Select ${req.reqId}`}
                          checked={selectedIds.includes(req.reqId)}
                          onChange={() => toggleSelect(req.reqId)}
                          className="mt-1 w-4 h-4 rounded border-slate-300 text-indigo-600 shrink-0"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-bold text-slate-900">
                          {req.reqId} · <span className="text-indigo-700">{req.type}</span>
                        </div>
                        <div className="text-sm font-semibold text-slate-900 mt-0.5 truncate">
                          {req.empName}{' '}
                          <span className="font-mono text-xs font-normal text-slate-500">({req.empId})</span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {req.empTeam || '—'}
                          {req.leaveType ? ` · ${req.leaveType} Leave` : ''}
                        </div>
                      </div>
                    </div>
                    <div className={`font-mono text-[11px] font-bold shrink-0 ${statusTextColor(req.status)}`}>
                      {req.status.replace('_', ' ')}
                    </div>
                  </div>

                  {req.peerEmpId && (
                    <div className="text-xs text-slate-600">
                      Swap partner: <span className="font-semibold text-slate-800">{req.peerName}</span> ({req.peerEmpId})
                    </div>
                  )}

                  <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3 space-y-1.5">
                    {req.effects.map((eff, idx) => (
                      <div key={idx} className="font-mono text-[11px] tabular-nums flex flex-wrap items-center justify-between gap-1">
                        <span className="text-slate-600">
                          {eff.empId} · {eff.date}
                        </span>
                        <span>
                          <span className="text-slate-400 line-through">{eff.before}</span> →{' '}
                          <span className="text-indigo-700 font-bold">{eff.after}</span>
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="text-xs text-slate-700 leading-relaxed">{req.reason}</div>
                  <div className="text-[11px] text-slate-500">
                    Raised by {req.raisedByName} ({req.raisedBy}) · {formatTimestamp(req.raisedAt)}
                  </div>

                  {req.actionNote && (
                    <div className="text-xs text-slate-700 bg-amber-50/70 border border-amber-200/70 rounded-xl px-3 py-2">
                      <span className="font-semibold">Decision note:</span> {req.actionNote}
                    </div>
                  )}

                  {req.actionBy && (
                    <div className="text-[11px] text-slate-500">
                      Actioned by {req.actionByName} · {formatTimestamp(req.actionAt)}
                    </div>
                  )}

                  {req.status === 'PENDING_MANAGER' && canApprove && (
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleApproveSingle(req.reqId, false)}
                        className="btn-3d-emerald inline-flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold rounded-xl min-h-[44px]"
                      >
                        <Check className="w-4 h-4" />
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setRejectModal({ ids: [req.reqId], label: req.reqId })}
                        className="py-2.5 text-xs font-semibold text-rose-700 bg-rose-50/80 border border-rose-200 hover:bg-rose-100 rounded-xl min-h-[44px]"
                      >
                        Reject
                      </button>
                    </div>
                  )}

                  {req.status === 'PENDING_MANAGER' &&
                    user.role === 'TL' &&
                    req.raisedBy.toUpperCase() === user.empId.toUpperCase() && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleWithdraw(req.reqId)}
                        className="btn-3d-secondary w-full py-2.5 text-xs font-semibold rounded-xl min-h-[44px]"
                      >
                        Withdraw Request
                      </button>
                    )}
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto roster-scroll">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    {canApprove && (
                      <th className="px-4 py-3 w-10">
                        <input
                          type="checkbox"
                          aria-label="Select all pending requests"
                          checked={pendingInView.length > 0 && selectedIds.length === pendingInView.length}
                          onChange={toggleAllPending}
                          disabled={pendingInView.length === 0}
                          className="rounded border-slate-500 text-indigo-500"
                        />
                      </th>
                    )}
                    <th className="px-4 py-3 font-semibold">Request</th>
                    <th className="px-4 py-3 font-semibold">Agent & Team</th>
                    <th className="px-4 py-3 font-semibold">Cell Impact</th>
                    <th className="px-4 py-3 font-semibold">Reason & Raised By</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {requests.map((req) => (
                    <tr key={req.reqId} className="hover:bg-indigo-50/35 align-top transition-colors">
                      {canApprove && (
                        <td className="px-4 py-3.5">
                          {req.status === 'PENDING_MANAGER' && (
                            <input
                              type="checkbox"
                              aria-label={`Select ${req.reqId}`}
                              checked={selectedIds.includes(req.reqId)}
                              onChange={() => toggleSelect(req.reqId)}
                              className="rounded border-slate-300 text-indigo-600"
                            />
                          )}
                        </td>
                      )}
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="font-mono font-bold text-slate-900">{req.reqId}</div>
                        <div className="font-mono text-[11px] font-semibold text-indigo-700 mt-0.5">{req.type}</div>
                        {req.leaveType && <div className="text-[11px] text-slate-500">{req.leaveType} Leave</div>}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-semibold text-slate-900">
                          {req.empName} <span className="font-mono font-normal text-slate-500">({req.empId})</span>
                        </div>
                        <div className="text-[11px] text-slate-500">{req.empTeam || '—'}</div>
                        {req.peerEmpId && (
                          <div className="text-[11px] text-slate-600 mt-0.5">
                            Swap partner: {req.peerName} ({req.peerEmpId})
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="space-y-1">
                          {req.effects.map((eff, idx) => (
                            <div key={idx} className="font-mono text-[11px] tabular-nums whitespace-nowrap">
                              <span className="text-slate-500">{eff.empId}</span> · {eff.date}:{' '}
                              <span className="text-slate-400 line-through">{eff.before}</span> →{' '}
                              <span className="text-indigo-700 font-bold">{eff.after}</span>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 max-w-xs">
                        <div className="text-slate-800 leading-relaxed">{req.reason}</div>
                        <div className="text-[11px] text-slate-500 mt-1">
                          By {req.raisedByName} ({req.raisedBy}) · {formatTimestamp(req.raisedAt)}
                        </div>
                        {req.actionNote && (
                          <div className="text-[11px] text-slate-700 mt-1">
                            <span className="font-semibold">Decision note:</span> {req.actionNote}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className={`font-mono font-bold ${statusTextColor(req.status)}`}>
                          {req.status.replace('_', ' ')}
                        </div>
                        {req.actionBy && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {req.actionByName} · {formatTimestamp(req.actionAt)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        {req.status === 'PENDING_MANAGER' && canApprove && (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleApproveSingle(req.reqId, false)}
                              className="btn-3d-emerald inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setRejectModal({ ids: [req.reqId], label: req.reqId })}
                              className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-lg"
                            >
                              Reject
                            </button>
                          </div>
                        )}

                        {req.status === 'PENDING_MANAGER' &&
                          user.role === 'TL' &&
                          req.raisedBy.toUpperCase() === user.empId.toUpperCase() && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleWithdraw(req.reqId)}
                              className="btn-3d-secondary px-3 py-1.5 text-xs font-semibold rounded-lg"
                            >
                              Withdraw
                            </button>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Reject Note Modal */}
      {rejectModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between bg-slate-50/70">
              <h3 className="text-sm font-bold text-slate-900">Reject {rejectModal.label}</h3>
              <button
                type="button"
                onClick={() => setRejectModal(null)}
                aria-label="Close modal"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleRejectSubmit} className="p-5 space-y-4">
              <div>
                <label htmlFor="rejReasonInput" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Rejection Note (required — sent to TL)
                </label>
                <textarea
                  id="rejReasonInput"
                  rows={3}
                  value={rejectNote}
                  onChange={(e) => setRejectNote(e.target.value)}
                  required
                  className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setRejectModal(null)}
                  className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !rejectNote.trim()}
                  className="px-4 py-2 text-xs font-semibold text-white bg-gradient-to-b from-rose-600 to-rose-700 hover:brightness-105 disabled:opacity-50 rounded-xl shadow-md min-h-[40px]"
                >
                  Confirm Rejection
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Conflict Detection Confirmation Modal */}
      {conflictModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between bg-amber-50/70">
              <div className="flex items-center gap-2 text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <h3 className="text-sm font-bold">Roster Conflict Detected ({conflictModal.reqId})</h3>
              </div>
              <button
                type="button"
                onClick={() => setConflictModal(null)}
                aria-label="Close modal"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                One or more cells have changed since this request was filed. Review the live shifts below before
                confirming approval.
              </p>
              <div className="border border-amber-200 bg-amber-50/60 rounded-xl divide-y divide-amber-200/60 text-xs">
                {conflictModal.conflicts.map((c, idx) => (
                  <div key={idx} className="p-3 font-mono flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                    <span className="font-semibold text-slate-800">
                      {c.empId} · {c.date}
                    </span>
                    <span className="text-[11px]">
                      Expected {c.expectedBefore}, now <strong>{c.currentShift}</strong> → {c.plannedAfter}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setConflictModal(null)}
                  className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleApproveSingle(conflictModal.reqId, true)}
                  className="px-4 py-2 text-xs font-semibold text-white bg-gradient-to-b from-amber-600 to-amber-700 hover:brightness-105 rounded-xl shadow-md min-h-[40px]"
                >
                  Confirm & Apply Anyway
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Raise Request Modal */}
      {raiseGrid && (
        <RaiseRequestModal
          roster={raiseGrid.roster}
          dates={raiseGrid.dates}
          employees={raiseGrid.employees}
          allUsers={raiseGrid.employees}
          shiftCodes={raiseGrid.shiftCodes}
          currentUser={user}
          onClose={() => setRaiseGrid(null)}
          onSuccess={(msg) => {
            onNotify(msg);
            loadData();
            onDataChanged();
          }}
        />
      )}
    </div>
  );
};
