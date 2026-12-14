import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  apiRequest,
  downloadTextFile,
  formatRemainingWindow,
  formatShortDate,
  formatTimestamp,
  getShiftStyleClasses,
  roleLabel,
  statusTextColor,
} from '../api';
import type { PublicUser, RosterGridData, RosterRecord } from '../types';
import { RaiseRequestModal } from './RaiseRequestModal';

interface RosterGridViewProps {
  user: PublicUser;
  selectedRosterId: string;
  onSelectRosterId: (id: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onDataChanged: () => void;
}

export const RosterGridView: React.FC<RosterGridViewProps> = ({
  user,
  selectedRosterId,
  onSelectRosterId,
  onNotify,
  onDataChanged,
}) => {
  const [rosters, setRosters] = useState<RosterRecord[]>([]);
  const [grid, setGrid] = useState<RosterGridData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(false);

  const [search, setSearch] = useState('');
  const [teamFilter, setTeamFilter] = useState('ALL');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [shiftFilter, setShiftFilter] = useState('ALL');
  const [tlFilter, setTlFilter] = useState('ALL');
  const [myTeamOnly, setMyTeamOnly] = useState(false);

  const [editModal, setEditModal] = useState<{
    empId: string;
    empName: string;
    date: string;
    currentShift: string;
  } | null>(null);
  const [editShift, setEditShift] = useState('');
  const [editReason, setEditReason] = useState('');

  const [workflowModal, setWorkflowModal] = useState<{
    action: 'DELETE_DRAFT' | 'DELETE_ROSTER' | 'SEND_BACK' | 'REOPEN' | 'APPROVE_FINAL' | 'ARCHIVE';
    title: string;
    description: string;
    requireNote: boolean;
    confirmLabel: string;
    danger?: boolean;
  } | null>(null);
  const [workflowNote, setWorkflowNote] = useState('');

  const [raiseModal, setRaiseModal] = useState<{ empId?: string; date?: string } | null>(null);

  // Team Lead Confirm Roster as Final modal
  const [tlConfirmModal, setTlConfirmModal] = useState(false);

  // Real-Time Direct Shift Update / Swap modal
  const [managerShiftModal, setManagerShiftModal] = useState<{
    mode: 'UPDATE' | 'SWAP';
    empId: string;
    peerEmpId: string;
    date: string;
    newShift: string;
    customShift: string;
    reason: string;
  } | null>(null);

  const loadListAndGrid = async (targetId?: string) => {
    setLoading(true);
    try {
      const list = await apiRequest<RosterRecord[]>('/api/rosters');
      setRosters(list);

      const activeId = targetId || selectedRosterId || list[0]?.rosterId || '';
      if (activeId && list.some((r) => r.rosterId === activeId)) {
        if (activeId !== selectedRosterId) onSelectRosterId(activeId);
        const gridRes = await apiRequest<RosterGridData>(`/api/rosters/${encodeURIComponent(activeId)}`);
        setGrid(gridRes);
      } else {
        setGrid(null);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load roster grid.', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadListAndGrid(selectedRosterId);
  }, [selectedRosterId]);

  const teams = useMemo(() => {
    if (!grid) return [];
    return Array.from(new Set(grid.employees.map((e) => e.team).filter(Boolean))).sort();
  }, [grid]);

  const availableShifts = useMemo(() => {
    if (!grid) return [];
    const set = new Set<string>();
    for (const cell of Object.values(grid.cells)) {
      const sh = String(cell?.shift || '').trim();
      if (sh) set.add(sh);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [grid]);

  const editableShiftOptions = useMemo(() => {
    if (!grid) return [] as Array<{ code: string; label: string }>;
    const seen = new Set<string>();
    const options: Array<{ code: string; label: string }> = [];
    for (const sc of grid.shiftCodes) {
      const key = sc.code.trim().toUpperCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      options.push({ code: sc.code, label: sc.label });
    }
    for (const sh of availableShifts) {
      const key = sh.trim().toUpperCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      options.push({ code: sh, label: 'Roster Shift' });
    }
    return options;
  }, [grid, availableShifts]);

  const pickDifferentShift = (currentShift?: string): string => {
    const curNorm = String(currentShift || '').trim().toUpperCase();
    const diff = editableShiftOptions.find((o) => o.code.trim().toUpperCase() !== curNorm);
    return diff?.code || editableShiftOptions[0]?.code || 'WO';
  };

  const reportingTls = useMemo(() => {
    if (!grid) return [];
    if (grid.reportingTls && grid.reportingTls.length > 0) return grid.reportingTls;
    const map = new Map<string, { empId: string; name: string; team: string }>();
    for (const emp of grid.employees) {
      if (emp.role === 'TL') {
        map.set(emp.empId.toUpperCase(), { empId: emp.empId, name: emp.name, team: emp.team });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [grid]);

  const tlNameMap = useMemo(() => {
    const map: Record<string, string> = { ...(grid?.tlNameMap || {}) };
    for (const tl of reportingTls) {
      map[tl.empId.toUpperCase()] = tl.name;
    }
    return map;
  }, [grid?.tlNameMap, reportingTls]);

  const filteredEmployees = useMemo(() => {
    if (!grid) return [];
    const q = search.trim().toLowerCase();
    const normTlFilter = tlFilter !== 'ALL' ? tlFilter.toUpperCase() : '';
    const normShiftFilter = shiftFilter !== 'ALL' ? shiftFilter.toUpperCase() : '';
    return grid.employees.filter((emp) => {
      if (teamFilter !== 'ALL' && emp.team !== teamFilter) return false;
      if (roleFilter !== 'ALL' && emp.role !== roleFilter) return false;
      if (myTeamOnly && user.role === 'TL' && emp.tlId.toUpperCase() !== user.empId.toUpperCase()) {
        return false;
      }
      if (normTlFilter) {
        const matchesTl =
          emp.tlId.toUpperCase() === normTlFilter ||
          (emp.role === 'TL' && emp.empId.toUpperCase() === normTlFilter);
        if (!matchesTl) return false;
      }
      if (normShiftFilter) {
        const empKey = emp.empId.toUpperCase();
        const hasShift = grid.dates.some((dt) => {
          const cell = grid.cells[`${empKey}|${dt}`];
          return String(cell?.shift || '').trim().toUpperCase() === normShiftFilter;
        });
        if (!hasShift) return false;
      }
      if (q) {
        const tlName = emp.tlId ? tlNameMap[emp.tlId.toUpperCase()] || '' : '';
        const haystack = `${emp.name} ${emp.empId} ${emp.team} ${emp.designation || ''} ${roleLabel(emp.role)} ${emp.tlId} ${tlName}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [grid, search, teamFilter, roleFilter, shiftFilter, tlFilter, myTeamOnly, user, tlNameMap]);

  const isViewOnlyOthers = user.role === 'OTHERS';
  const isManager = user.role === 'MANAGER';
  const hasRealTimeRosterEdit =
    !isViewOnlyOthers && (user.role === 'SUPER_ADMIN' || Boolean(user.canEditApprovedRoster));
  const windowState = grid?.windowState;
  const windowExpired = Boolean(windowState?.windowExpired);
  const canRaiseNow = !isViewOnlyOthers && Boolean(windowState?.canRaiseRequests);
  const canEditTentativeCells =
    Boolean(grid) &&
    !windowExpired &&
    (grid?.roster.status === 'DRAFT' || grid?.roster.status === 'REVIEW') &&
    ['SUPER_ADMIN', 'WFM'].includes(user.role);
  const canManagerDirectEdit =
    Boolean(grid) && hasRealTimeRosterEdit && grid?.roster.status !== 'ARCHIVED';

  const openManagerShiftModal = (mode: 'UPDATE' | 'SWAP', preEmpId?: string, preDate?: string) => {
    if (!grid || !hasRealTimeRosterEdit) return;
    const defaultEmp = preEmpId || grid.employees[0]?.empId || '';
    const defaultPeer =
      grid.employees.find((e) => e.empId.toUpperCase() !== defaultEmp.toUpperCase())?.empId || '';
    const defaultDate = preDate || grid.dates[0] || '';
    const curCell = grid.cells[`${defaultEmp.toUpperCase()}|${defaultDate}`];
    setManagerShiftModal({
      mode,
      empId: defaultEmp,
      peerEmpId: defaultPeer,
      date: defaultDate,
      newShift: pickDifferentShift(curCell?.shift),
      customShift: '',
      reason: '',
    });
  };

  const handleCellClick = (emp: PublicUser, date: string, currentShift: string) => {
    if (!grid) return;

    // Operations Manager with real-time edit rights: directly update or swap shifts on any non-archived roster
    if (isManager && canManagerDirectEdit) {
      openManagerShiftModal('UPDATE', emp.empId, date);
      return;
    }

    // WFM / Super Admin on tentative DRAFT/REVIEW rosters within review window: tentative cell edit
    if (canEditTentativeCells) {
      setEditModal({ empId: emp.empId, empName: emp.name, date, currentShift });
      setEditShift(pickDifferentShift(currentShift));
      setEditReason('');
      return;
    }

    // Super Admin or any user granted Real-Time Approved Roster Edit access: directly edit/swap approved & non-archived rosters
    if (canManagerDirectEdit) {
      openManagerShiftModal('UPDATE', emp.empId, date);
      return;
    }

    // Team Lead: raise request ONLY within the strict review window and before confirming as final
    if (grid.roster.status === 'REVIEW' && user.role === 'TL') {
      if (!canRaiseNow) {
        onNotify(windowState?.raiseBlockReason || 'Change requests are closed for this roster.', true);
        return;
      }
      if (emp.tlId.toUpperCase() !== user.empId.toUpperCase()) {
        onNotify('Team Leads can only raise change requests for agents in their own team.', true);
        return;
      }
      setRaiseModal({ empId: emp.empId, date });
    }
  };

  const handleSaveDraftCell = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grid || !editModal) return;
    setBusyAction(true);
    try {
      await apiRequest(`/api/rosters/${encodeURIComponent(grid.roster.rosterId)}/cell`, {
        method: 'PATCH',
        body: {
          empId: editModal.empId,
          date: editModal.date,
          newShift: editShift,
          reason: editReason,
        },
      });
      onNotify(
        `Updated ${editModal.empId} on ${editModal.date} to ${editShift}. Notifications & popups dispatched to staff.`,
      );
      setEditModal(null);
      await loadListAndGrid(grid.roster.rosterId);
      onDataChanged();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update shift cell.', true);
    } finally {
      setBusyAction(false);
    }
  };

  const handleTlConfirmFinal = async () => {
    if (!grid) return;
    setBusyAction(true);
    try {
      const res = await apiRequest<{ allConfirmed: boolean }>(
        `/api/rosters/${encodeURIComponent(grid.roster.rosterId)}/tl-confirm-final`,
        { method: 'POST' },
      );
      setTlConfirmModal(false);
      onNotify(
        res.allConfirmed
          ? 'Your team roster is confirmed as final. All Team Leads have now confirmed — roster is finalized!'
          : 'Your team roster has been confirmed as final.',
      );
      await loadListAndGrid(grid.roster.rosterId);
      onDataChanged();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to confirm roster as final.', true);
    } finally {
      setBusyAction(false);
    }
  };

  const handleManagerShiftSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grid || !managerShiftModal) return;
    const resolvedNewShift =
      managerShiftModal.newShift === '__CUSTOM__'
        ? managerShiftModal.customShift.trim()
        : managerShiftModal.newShift.trim();

    if (managerShiftModal.mode === 'UPDATE' && !resolvedNewShift) {
      onNotify('Enter or select a new shift code.', true);
      return;
    }

    setBusyAction(true);
    try {
      if (managerShiftModal.mode === 'UPDATE') {
        await apiRequest(`/api/rosters/${encodeURIComponent(grid.roster.rosterId)}/manager-shift-update`, {
          method: 'POST',
          body: {
            empId: managerShiftModal.empId,
            date: managerShiftModal.date,
            newShift: resolvedNewShift,
            reason: managerShiftModal.reason,
          },
        });
        onNotify(
          `Updated ${managerShiftModal.empId} on ${managerShiftModal.date} to ${resolvedNewShift} in real time.`,
        );
      } else {
        await apiRequest(`/api/rosters/${encodeURIComponent(grid.roster.rosterId)}/manager-shift-swap`, {
          method: 'POST',
          body: {
            empId: managerShiftModal.empId,
            peerEmpId: managerShiftModal.peerEmpId,
            date: managerShiftModal.date,
            reason: managerShiftModal.reason,
          },
        });
        onNotify(
          `Swapped shifts on ${managerShiftModal.date} between ${managerShiftModal.empId} and ${managerShiftModal.peerEmpId} in real time.`,
        );
      }
      setManagerShiftModal(null);
      await loadListAndGrid(grid.roster.rosterId);
      onDataChanged();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Shift adjustment failed.', true);
    } finally {
      setBusyAction(false);
    }
  };

  const runTransition = async (action: string, note = '') => {
    if (!grid) return;
    setBusyAction(true);
    try {
      await apiRequest(`/api/rosters/${encodeURIComponent(grid.roster.rosterId)}/transition`, {
        method: 'POST',
        body: { action, note },
      });
      setWorkflowModal(null);
      setWorkflowNote('');
      onNotify(
        action === 'DELETE_ROSTER'
          ? `Roster "${grid.roster.title}" permanently removed.`
          : `Roster action "${action.replace(/_/g, ' ')}" completed.`,
      );
      if (action === 'DELETE_DRAFT' || action === 'DELETE_ROSTER') {
        onSelectRosterId('');
        await loadListAndGrid('');
      } else {
        await loadListAndGrid(grid.roster.rosterId);
      }
      onDataChanged();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Workflow transition failed.', true);
    } finally {
      setBusyAction(false);
    }
  };

  const handleExportCsv = async () => {
    if (!grid) return;
    try {
      const res = await apiRequest<{ filename: string; csv: string }>(
        `/api/rosters/${encodeURIComponent(grid.roster.rosterId)}/export`,
      );
      downloadTextFile(res.filename, res.csv, 'text/csv;charset=utf-8');
      onNotify(`Downloaded ${res.filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'CSV export failed.', true);
    }
  };

  const handleExportFormattedSheet = () => {
    if (!grid) return;
    const escapeHtml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const codeColorMap = new Map(grid.shiftCodes.map((c) => [c.code.toUpperCase(), c.colour || '#FFFFFF']));
    const headerRow = ['EmpID', 'Name', 'Team', ...grid.dates]
      .map((h) => `<th style="background:#0f172a;color:#ffffff;padding:6px 10px;border:1px solid #cbd5e1;">${escapeHtml(h)}</th>`)
      .join('');
    const bodyRows = grid.employees
      .map((emp) => {
        const cols = grid.dates
          .map((dt) => {
            const cell = grid.cells[`${emp.empId.toUpperCase()}|${dt}`];
            const sh = cell?.shift || '';
            const rawBg = codeColorMap.get(sh.toUpperCase()) || '#ffffff';
            const bg = /^#[0-9a-fA-F]{6}$/.test(rawBg) ? rawBg : '#ffffff';
            const fg = bg.toUpperCase() === '#1E293B' ? '#ffffff' : '#0f172a';
            return `<td style="background:${bg};color:${fg};padding:5px 8px;border:1px solid #cbd5e1;text-align:center;">${escapeHtml(sh)}</td>`;
          })
          .join('');
        return `<tr><td style="padding:5px 8px;border:1px solid #cbd5e1;">${escapeHtml(emp.empId)}</td><td style="padding:5px 8px;border:1px solid #cbd5e1;">${escapeHtml(emp.name)}</td><td style="padding:5px 8px;border:1px solid #cbd5e1;">${escapeHtml(emp.team)}</td>${cols}</tr>`;
      })
      .join('');
    const html = `<html><head><meta charset="utf-8" /></head><body><table><thead><tr>${headerRow}</tr></thead><tbody>${bodyRows}</tbody></table></body></html>`;
    downloadTextFile(`${grid.roster.rosterId}-formatted.xls`, html, 'application/vnd.ms-excel');
    onNotify(`Downloaded colour-coded spreadsheet ${grid.roster.rosterId}-formatted.xls`);
  };

  const canManageDraft = ['SUPER_ADMIN', 'MANAGER', 'WFM'].includes(user.role);
  const canApproveFinal = Boolean(user.canFinalApprove);
  const canRaise = ['TL', 'SUPER_ADMIN'].includes(user.role);

  return (
    <div className="space-y-4">
      {/* 3D Toolbar */}
      <div className="surface-3d rounded-2xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 min-w-0">
            <select
              aria-label="Select roster"
              value={grid?.roster.rosterId || ''}
              onChange={(e) => onSelectRosterId(e.target.value)}
              className="w-full sm:w-auto sm:min-w-[240px] max-w-full min-h-[42px] px-3 py-2 text-xs font-semibold border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
            >
              {rosters.map((r) => (
                <option key={r.rosterId} value={r.rosterId}>
                  {r.title} · [{r.status.replace('_', ' ')}]
                </option>
              ))}
            </select>

            {grid && (
              <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2 shrink-0">
                <span className={`font-mono font-bold ${statusTextColor(grid.roster.status)}`}>
                  {grid.roster.status.replace('_', ' ')}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {grid.employees.length} staff × {grid.dates.length}d
                </span>
              </div>
            )}
          </div>

          {grid && (
            <div className="flex flex-wrap items-center gap-2">
              {grid.roster.status === 'DRAFT' && canManageDraft && (
                <>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => runTransition('PUBLISH_REVIEW')}
                    className="btn-3d-primary min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0"
                  >
                    Publish for Review
                  </button>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() =>
                      setWorkflowModal({
                        action: 'DELETE_DRAFT',
                        title: 'Delete Draft Roster',
                        description: `Permanently delete "${grid.roster.title}" and all draft shift cells?`,
                        requireNote: false,
                        confirmLabel: 'Delete Draft',
                        danger: true,
                      })
                    }
                    className="min-h-[40px] px-3 py-2 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-xl whitespace-nowrap shrink-0"
                  >
                    Delete Draft
                  </button>
                </>
              )}

              {grid.roster.status === 'REVIEW' && canRaise && canRaiseNow && (
                <button
                  type="button"
                  onClick={() => setRaiseModal({})}
                  className="btn-3d-primary min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Raise Request
                </button>
              )}

              {user.role === 'TL' && grid.roster.status === 'REVIEW' && !windowExpired && (
                <button
                  type="button"
                  disabled={busyAction || !windowState?.myTlCanConfirmFinal}
                  onClick={() => setTlConfirmModal(true)}
                  title={
                    windowState?.myTlCanConfirmFinal
                      ? 'Confirm your team roster as final'
                      : windowState?.myTlConfirmBlockReason || 'Pending or unapproved requests exist'
                  }
                  className="btn-3d-emerald min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold disabled:opacity-50 rounded-xl whitespace-nowrap shrink-0"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {windowState?.myTlConfirmed ? 'Team Confirmed Final' : 'Confirm Roster as Final'}
                </button>
              )}

              {canManagerDirectEdit && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => openManagerShiftModal('UPDATE')}
                  className="btn-3d-primary min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  Real-Time Shift Edit / Swap
                </button>
              )}

              {grid.roster.status === 'REVIEW' && canManageDraft && !windowExpired && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => runTransition('CLOSE_REVIEW')}
                  className="btn-3d-dark min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0"
                >
                  Close Review & Submit
                </button>
              )}

              {grid.roster.status === 'PENDING_APPROVAL' && canApproveFinal && (
                <>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() =>
                      setWorkflowModal({
                        action: 'APPROVE_FINAL',
                        title: 'Approve Final Roster',
                        description:
                          'Approving finalizes this roster, automatically closes any remaining open change requests ("Roster approved before decision"), and queues individual schedules for all rostered agents.',
                        requireNote: false,
                        confirmLabel: 'Approve Final Roster',
                      })
                    }
                    className="btn-3d-emerald min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0"
                  >
                    Approve Final Roster
                  </button>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() =>
                      setWorkflowModal({
                        action: 'SEND_BACK',
                        title: 'Send Back to Review',
                        description: 'Return this roster to REVIEW status and notify WFM with your revision note.',
                        requireNote: true,
                        confirmLabel: 'Send Back',
                        danger: true,
                      })
                    }
                    className="min-h-[40px] px-3 py-2 text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-xl whitespace-nowrap shrink-0"
                  >
                    Send Back
                  </button>
                </>
              )}

              {grid.roster.status === 'APPROVED' && user.role === 'SUPER_ADMIN' && (
                <>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() =>
                      setWorkflowModal({
                        action: 'REOPEN',
                        title: 'Reopen Approved Roster',
                        description: 'Super Admin override: reopen this approved roster back to REVIEW status.',
                        requireNote: true,
                        confirmLabel: 'Reopen Roster',
                        danger: true,
                      })
                    }
                    className="min-h-[40px] px-3 py-2 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-xl whitespace-nowrap shrink-0"
                  >
                    Reopen
                  </button>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() =>
                      setWorkflowModal({
                        action: 'ARCHIVE',
                        title: 'Archive Roster',
                        description: 'Move this roster to ARCHIVED status.',
                        requireNote: false,
                        confirmLabel: 'Archive',
                      })
                    }
                    className="btn-3d-secondary min-h-[40px] px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0"
                  >
                    Archive
                  </button>
                </>
              )}

              {user.role === 'SUPER_ADMIN' && grid.roster.status !== 'DRAFT' && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() =>
                    setWorkflowModal({
                      action: 'DELETE_ROSTER',
                      title: 'Remove Duplicate / Uploaded Roster',
                      description: `Permanently delete "${grid.roster.title}" (${grid.roster.status}, ${grid.employees.length} staff across ${grid.dates.length} days) along with its shift cells and linked requests. Use this to clean up duplicate uploaded rosters. This action cannot be undone.`,
                      requireNote: false,
                      confirmLabel: 'Remove Roster',
                      danger: true,
                    })
                  }
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-300 hover:bg-rose-100 rounded-xl whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove Roster
                </button>
              )}

              {canManageDraft && (
                <>
                  <button
                    type="button"
                    onClick={handleExportFormattedSheet}
                    className="btn-3d-secondary min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-teal-600" />
                    Sheet
                  </button>
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="btn-3d-secondary min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5 text-indigo-600" />
                    CSV
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {user.role === 'SUPPORT_STAFF' && !user.canFinalApprove && !user.canEditApprovedRoster && (
          <div className="rounded-xl border border-teal-200 bg-teal-50/70 px-3.5 py-2 text-xs text-teal-900">
            <strong className="font-semibold">Support Staff View:</strong> Showing your own roster,
            Support Staff shifts, and your reporting manager&apos;s agents&apos; shifts.
          </div>
        )}

        {/* Search by Name, Shift, Reporting TL, Team, Role, and Legend */}
        <div className="pt-3 border-t border-slate-200/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, ID, or TL..."
                className="w-full sm:w-56 min-h-[40px] pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
              />
            </div>

            <select
              aria-label="Filter by shift"
              value={shiftFilter}
              onChange={(e) => setShiftFilter(e.target.value)}
              className="min-h-[40px] px-3 py-1.5 text-xs font-medium border border-indigo-300/80 rounded-xl bg-indigo-50/35 text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-600"
            >
              <option value="ALL">All Shifts</option>
              {availableShifts.map((sh) => (
                <option key={sh} value={sh}>
                  Shift: {sh}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by reporting TL"
              value={tlFilter}
              onChange={(e) => setTlFilter(e.target.value)}
              className="min-h-[40px] px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
            >
              <option value="ALL">All Reporting TLs</option>
              {reportingTls.map((tl) => (
                <option key={tl.empId} value={tl.empId}>
                  TL: {tl.name} ({tl.empId})
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by team"
              value={teamFilter}
              onChange={(e) => setTeamFilter(e.target.value)}
              className="min-h-[40px] px-3 py-1.5 text-xs border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
            >
              <option value="ALL">All Teams</option>
              {teams.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by login role"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="min-h-[40px] px-3 py-1.5 text-xs border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
            >
              <option value="ALL">{isViewOnlyOthers ? 'All (Agents & TLs)' : 'All Roles'}</option>
              {!isViewOnlyOthers && <option value="MANAGER">Operations Manager</option>}
              {!isViewOnlyOthers && <option value="WFM">Workforce Planner (WFM)</option>}
              <option value="TL">Team Lead</option>
              {!isViewOnlyOthers && <option value="SUPPORT_STAFF">Support Staff</option>}
              <option value="AGENT">Agent</option>
            </select>

            {(search || shiftFilter !== 'ALL' || tlFilter !== 'ALL' || teamFilter !== 'ALL' || roleFilter !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setShiftFilter('ALL');
                  setTlFilter('ALL');
                  setTeamFilter('ALL');
                  setRoleFilter('ALL');
                }}
                className="min-h-[38px] px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/80 rounded-xl transition-colors"
              >
                Clear Filters
              </button>
            )}

            {user.role === 'TL' && (
              <label className="min-h-[40px] inline-flex items-center gap-2 text-xs font-medium text-slate-700 select-none px-2">
                <input
                  type="checkbox"
                  checked={myTeamOnly}
                  onChange={(e) => setMyTeamOnly(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-700"
                />
                My team only
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1">
              <span className="w-3 h-3 rounded-sm inline-block border border-slate-300 shift-wo-hatch" /> WO
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-3 h-3 rounded-sm inline-block bg-rose-100 border border-rose-300" /> Leave
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-3 h-3 rounded-sm inline-block bg-amber-50 border border-amber-500" /> Comp Off
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 inline-block bg-rose-600" style={{ clipPath: 'polygon(100% 0, 0 0, 100% 100%)' }} />
              Changed
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full inline-block bg-amber-500" /> Pending
            </span>
          </div>
        </div>

        {grid && isViewOnlyOthers && (
          <div className="pt-3 border-t border-slate-200/80">
            <div className="rounded-xl px-3.5 py-2.5 border bg-slate-100/90 border-slate-300/80 text-slate-700 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-slate-600 shrink-0" />
                <span>
                  <strong className="text-slate-900">View-Only Access (Others)</strong> · Displaying schedules for{' '}
                  <strong>Agents and Team Leads only</strong>. Use the filters above to search by Name, Shift, or
                  Reporting TL.
                </span>
              </div>
              <span className="font-mono text-[11px] font-semibold text-slate-600 tabular-nums">
                Showing {filteredEmployees.length} of {grid.employees.length}
              </span>
            </div>
          </div>
        )}

        {grid && windowState && !isViewOnlyOthers && (
          <div className="pt-3 border-t border-slate-200/80 space-y-2">
            <div
              className={`rounded-xl px-3.5 py-2.5 border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                grid.roster.status === 'PENDING_APPROVAL'
                  ? 'bg-indigo-50/75 border-indigo-200/90 text-slate-800'
                  : windowState.windowExpired || grid.roster.status === 'APPROVED'
                    ? 'bg-slate-100/90 border-slate-300/80 text-slate-700'
                    : 'bg-amber-50/75 border-amber-200/90 text-amber-950'
              }`}
            >
              <div className="flex items-start sm:items-center gap-2">
                {grid.roster.status === 'PENDING_APPROVAL' ? (
                  <Lock className="w-4 h-4 text-indigo-700 shrink-0 mt-0.5 sm:mt-0" />
                ) : windowState.windowExpired || grid.roster.status === 'APPROVED' ? (
                  <Lock className="w-4 h-4 text-slate-600 shrink-0 mt-0.5 sm:mt-0" />
                ) : (
                  <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" />
                )}
                <div>
                  {grid.roster.status === 'PENDING_APPROVAL' ? (
                    <span>
                      <strong className="text-slate-900">
                        Roster Closed by WFM — In Review for Final Closure
                      </strong>{' '}
                      · This roster has been closed by WFM and is in review with the Manager for final closure. Change
                      requests are locked.
                      {canApproveFinal && (
                        <>
                          {' '}
                          <strong className="text-indigo-800">
                            You have Final Approval access — use Approve Final Roster or Send Back above.
                          </strong>
                        </>
                      )}
                    </span>
                  ) : grid.roster.status === 'APPROVED' ? (
                    <span>
                      <strong className="text-slate-900">
                        {windowState.autoFinalized
                          ? `Auto-Finalized after ${windowState.reviewWindowHours}h Window`
                          : 'Roster Finalized'}
                      </strong>{' '}
                      · Change requests are locked.{' '}
                      {hasRealTimeRosterEdit
                        ? 'You have Real-Time Roster Edit access — click any shift cell or use Real-Time Shift Edit / Swap above to make immediate updates or swaps.'
                        : 'The locked roster is considered as the Final roster.'}
                    </span>
                  ) : (
                    <span>
                      <strong>{windowState.reviewWindowHours}-Hour TL Change Request Window:</strong>{' '}
                      <span className="font-mono font-bold">
                        {formatRemainingWindow(windowState.remainingMs)}
                      </span>{' '}
                      (closes <span className="font-mono">{formatTimestamp(windowState.reviewDeadlineAt)}</span>
                      {windowState.reviewWindowSetBy ? ` · Set by ${windowState.reviewWindowSetBy}` : ''}) ·
                      Auto-finalizes automatically at deadline.
                    </span>
                  )}
                </div>
              </div>
              {windowState.totalTlCount > 0 && (
                <div className="text-[11px] font-mono font-semibold text-slate-700 whitespace-nowrap shrink-0">
                  TL Finalized: {windowState.confirmedTlCount}/{windowState.totalTlCount}
                </div>
              )}
            </div>

            {/* Finalization Disclaimer */}
            <div className="text-[11px] text-amber-950 bg-white/80 border border-amber-300/70 rounded-lg px-3 py-1.5 leading-relaxed">
              <strong className="font-bold">Disclaimer:</strong> Please review and validate the roster within{' '}
              <strong className="font-bold">
                {windowState.reviewWindowHours} Hour{windowState.reviewWindowHours === 1 ? '' : 's'}
              </strong>
              , and if you have any change request, kindly raise the same and ensure to get it approved from your
              dedicated manager within{' '}
              <strong className="font-bold">
                {windowState.reviewWindowHours} Hour{windowState.reviewWindowHours === 1 ? '' : 's'}
              </strong>
              . Post{' '}
              <strong className="font-bold">
                {windowState.reviewWindowHours} Hour{windowState.reviewWindowHours === 1 ? '' : 's'}
              </strong>
              , no further changes will be picked or entertained and the locked roster will be considered as the{' '}
              <strong className="font-bold">Final roster</strong>.
            </div>

            {/* Per-TL confirmation breakdown */}
            {windowState.rosteredTls.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
                {windowState.rosteredTls.map((tl) => (
                  <span key={tl.empId} className="inline-flex items-center gap-1.5">
                    {tl.confirmed ? (
                      <ShieldCheck className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                    ) : (
                      <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    )}
                    <span className="font-semibold text-slate-800">{tl.team}</span>
                    <span>({tl.name}):</span>
                    <span className={tl.confirmed ? 'text-teal-700 font-semibold' : 'text-amber-800 font-medium'}>
                      {tl.confirmed
                        ? tl.mode === 'AUTO_EXPIRED' || tl.mode === 'AUTO_48H'
                          ? 'Auto-Finalized'
                          : 'Confirmed Final'
                        : tl.pendingCount > 0
                          ? `${tl.pendingCount} pending req`
                          : tl.rejectedCount > 0
                            ? `${tl.rejectedCount} rejected req`
                            : 'Ready to confirm'}
                    </span>
                  </span>
                ))}
              </div>
            )}

            {/* Helpful role-specific guidance line */}
            <div className="text-[11px] text-slate-600">
              {user.role === 'TL' && grid.roster.status === 'REVIEW' && !windowExpired && !windowState.myTlCanConfirmFinal && !windowState.myTlConfirmed && (
                <span className="text-amber-800 font-medium">
                  Confirm Roster as Final locked: {windowState.myTlConfirmBlockReason}
                </span>
              )}
              {user.role === 'TL' && windowState.myTlConfirmed && (
                <span className="text-teal-700 font-semibold">
                  You confirmed your team&apos;s roster as final. No further change requests can be raised for your team.
                </span>
              )}
              {canManagerDirectEdit && (
                <span>
                  Operations Manager rights active: click any agent cell to update or swap shifts directly (with audit reason).
                </span>
              )}
              {canEditTentativeCells && (
                <span>
                  WFM tentative edit active (within {windowState.reviewWindowHours}h): tap any cell to update the tentative shift — saving notifies all staff and pops up alerts for Agents &amp; Team Leads.
                </span>
              )}
              {grid.roster.status === 'PENDING_APPROVAL' && !canApproveFinal && user.role === 'MANAGER' && (
                <span className="text-slate-600">
                  Final roster closure approval is granted per specific user by the Super Admin.
                </span>
              )}
              {user.role === 'TL' && canRaiseNow && windowState.myTlCanConfirmFinal && (
                <span>
                  No pending requests under your team — click any cell in your team to raise a request, or click{' '}
                  <strong>Confirm Roster as Final</strong>.
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Elevated 3D Matrix Table */}
      {loading ? (
        <div className="h-96 surface-3d rounded-2xl animate-pulse" />
      ) : !grid ? (
        <div className="surface-3d rounded-2xl p-10 text-center text-sm text-slate-500">
          No rosters available. Upload a tentative roster to begin.
        </div>
      ) : (
        <div className="surface-3d rounded-2xl overflow-hidden">
          <div className="overflow-auto max-h-[68vh] roster-scroll">
            <table className="border-separate border-spacing-0 w-max min-w-full text-xs">
              <thead>
                <tr>
                  <th className="sticky top-0 left-0 z-30 bg-slate-100 text-slate-800 border-b border-r border-slate-200 px-3 sm:px-4 py-3 text-left font-semibold min-w-[144px] sm:min-w-[210px]">
                    Employee
                  </th>
                  {grid.dates.map((dt) => {
                    const { dayLabel, weekday } = formatShortDate(dt);
                    const isWeekend = weekday === 'Sat' || weekday === 'Sun';
                    return (
                      <th
                        key={dt}
                        className={`sticky top-0 z-20 border-b border-r border-slate-200 px-2.5 py-2.5 text-center min-w-[96px] sm:min-w-[106px] ${
                          isWeekend ? 'bg-slate-200/85 text-slate-800' : 'bg-slate-100 text-slate-800'
                        }`}
                      >
                        <div className="font-mono font-bold tabular-nums">{dayLabel}</div>
                        <div className="text-[11px] font-normal text-slate-500">{weekday}</div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {filteredEmployees.map((emp) => {
                  const isOwnTeam =
                    user.role === 'TL' && emp.tlId.toUpperCase() === user.empId.toUpperCase();
                  return (
                    <tr key={emp.empId} className="group">
                      <td
                        className={`sticky left-0 z-10 border-b border-r border-slate-200 px-3 sm:px-4 py-2.5 shadow-[2px_0_6px_-4px_rgba(15,23,42,0.16)] max-w-[164px] sm:max-w-[235px] ${
                          isOwnTeam ? 'bg-indigo-50/90' : 'bg-white group-hover:bg-slate-50'
                        }`}
                      >
                        <div className="font-bold text-slate-900 truncate" title={emp.name}>
                          {emp.name}
                        </div>
                        <div
                          className="text-[11px] text-slate-600 font-medium truncate"
                          title={emp.designation || roleLabel(emp.role)}
                        >
                          {emp.designation || roleLabel(emp.role)}
                        </div>
                        <div className="text-[10px] text-slate-500 flex items-center gap-1 min-w-0">
                          <span className="font-mono truncate max-w-[92px] sm:max-w-[115px]" title={emp.empId}>
                            {emp.empId}
                          </span>
                          <span aria-hidden="true" className="shrink-0">·</span>
                          <span className="text-indigo-700 font-semibold whitespace-nowrap shrink-0">
                            {roleLabel(emp.role)}
                          </span>
                        </div>
                        {emp.role === 'AGENT' && emp.tlId && (
                          <div
                            className="text-[10px] text-slate-500 truncate mt-0.5"
                            title={`Reporting TL: ${tlNameMap[emp.tlId.toUpperCase()] || emp.tlId}`}
                          >
                            TL: <span className="font-semibold text-slate-700">{tlNameMap[emp.tlId.toUpperCase()] || emp.tlId}</span>
                          </div>
                        )}
                      </td>

                      {grid.dates.map((dt) => {
                        const cell = grid.cells[`${emp.empId.toUpperCase()}|${dt}`] || {
                          shift: '',
                          originalShift: '',
                          changed: false,
                          pendingReqId: '',
                        };
                        const interactive =
                          canManagerDirectEdit ||
                          canEditTentativeCells ||
                          (canRaiseNow && user.role === 'TL' && isOwnTeam);

                        const tooltip = [
                          cell.changed ? `Was ${cell.originalShift}` : `Shift: ${cell.shift}`,
                          cell.pendingReqId ? `Pending request: ${cell.pendingReqId}` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ');

                        return (
                          <td
                            key={dt}
                            className={`relative border-b border-r border-slate-200/90 p-0 ${getShiftStyleClasses(cell.shift)}`}
                          >
                            <button
                              type="button"
                              onClick={() => handleCellClick(emp, dt, cell.shift)}
                              title={tooltip}
                              aria-label={`${emp.name} ${dt} ${cell.shift}${cell.changed ? `, was ${cell.originalShift}` : ''}`}
                              className={`w-full min-h-[46px] px-2 text-center font-mono text-[11px] tabular-nums relative focus-visible:outline-2 focus-visible:outline-indigo-600 focus-visible:-outline-offset-2 transition-all ${
                                interactive ? 'hover:brightness-95 active:scale-[0.98]' : 'cursor-default'
                              }`}
                            >
                              {cell.shift || '—'}

                              {cell.changed && (
                                <span
                                  aria-hidden="true"
                                  className="absolute top-0 right-0 w-2.5 h-2.5 bg-rose-600"
                                  style={{ clipPath: 'polygon(100% 0, 0 0, 100% 100%)' }}
                                />
                              )}

                              {cell.pendingReqId && (
                                <span
                                  aria-hidden="true"
                                  className="absolute bottom-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-500 ring-1 ring-white"
                                />
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td className="sticky bottom-0 left-0 z-30 bg-slate-100 border-t-2 border-r border-slate-300 px-3 sm:px-4 py-3 font-bold text-slate-900">
                    On Floor (Min {grid.minOnFloor})
                  </td>
                  {grid.dates.map((dt) => {
                    const count = grid.onFloorCounts[dt] ?? 0;
                    const low = count < grid.minOnFloor;
                    return (
                      <td
                        key={dt}
                        className={`sticky bottom-0 z-20 border-t-2 border-r border-slate-300 px-2 py-3 text-center font-mono font-bold tabular-nums ${
                          low ? 'bg-amber-100 text-amber-950' : 'bg-slate-100 text-slate-900'
                        }`}
                        title={low ? `Below MIN_ON_FLOOR (${grid.minOnFloor})` : 'Working headcount'}
                      >
                        <span className="inline-flex items-center justify-center gap-1">
                          {low && <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />}
                          {count}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* Inline Draft Cell Edit Modal */}
      {editModal && grid && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-100/80">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Update Tentative Shift Cell</h3>
                <p className="text-[11px] text-slate-500">
                  Saving notifies all staff and displays popups to Agents &amp; Team Leads.
                </p>
              </div>
              <button type="button" onClick={() => setEditModal(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveDraftCell} className="p-5 space-y-4">
              <div className="text-xs text-slate-600">
                <span className="font-bold text-slate-900">{editModal.empName}</span> ({editModal.empId}) ·{' '}
                <span className="font-mono">{editModal.date}</span> · Current:{' '}
                <span className="font-mono font-semibold">{editModal.currentShift}</span>
              </div>
              <div>
                <label htmlFor="draftShiftSelect" className="block text-xs font-semibold text-slate-700 mb-1">
                  New Shift Code
                </label>
                <select
                  id="draftShiftSelect"
                  value={editShift}
                  onChange={(e) => setEditShift(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white"
                >
                  {editableShiftOptions.map((sc) => (
                    <option key={sc.code} value={sc.code}>
                      {sc.code} — {sc.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="draftEditReason" className="block text-xs font-semibold text-slate-700 mb-1">
                  Audit Reason (required)
                </label>
                <input
                  id="draftEditReason"
                  type="text"
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="e.g. Balancing morning queue SLA"
                  required
                  className="w-full min-h-[44px] px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setEditModal(null)}
                  className="btn-3d-secondary min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="btn-3d-primary min-h-[40px] px-4 py-2 text-xs font-semibold rounded-xl"
                >
                  {busyAction ? 'Saving...' : 'Save Cell'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Workflow Confirmation Modal */}
      {workflowModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">{workflowModal.title}</h3>
              <button type="button" onClick={() => setWorkflowModal(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">{workflowModal.description}</p>
              {(workflowModal.requireNote ||
                workflowModal.action === 'APPROVE_FINAL' ||
                workflowModal.action === 'DELETE_ROSTER') && (
                <div>
                  <label htmlFor="wfNoteInput" className="block text-xs font-semibold text-slate-700 mb-1">
                    {workflowModal.requireNote
                      ? 'Note / Reason (required)'
                      : workflowModal.action === 'DELETE_ROSTER'
                        ? 'Removal Reason (optional, e.g. Duplicate Support Staff roster)'
                        : 'Manager Note (optional)'}
                  </label>
                  <textarea
                    id="wfNoteInput"
                    rows={3}
                    value={workflowNote}
                    onChange={(e) => setWorkflowNote(e.target.value)}
                    required={workflowModal.requireNote}
                    placeholder={
                      workflowModal.action === 'DELETE_ROSTER'
                        ? 'e.g. Removing duplicate approved Support Staff roster'
                        : undefined
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                  />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setWorkflowModal(null)}
                  className="btn-3d-secondary min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyAction || (workflowModal.requireNote && !workflowNote.trim())}
                  onClick={() => runTransition(workflowModal.action, workflowNote)}
                  className={`min-h-[40px] px-4 py-2 text-xs font-semibold text-white rounded-xl disabled:opacity-50 ${
                    workflowModal.danger ? 'bg-rose-700 hover:bg-rose-800 shadow-md' : 'btn-3d-primary'
                  }`}
                >
                  {busyAction ? 'Processing...' : workflowModal.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {raiseModal && grid && (
        <RaiseRequestModal
          roster={grid.roster}
          dates={grid.dates}
          employees={grid.employees}
          allUsers={grid.employees}
          shiftCodes={grid.shiftCodes}
          currentUser={user}
          initialEmpId={raiseModal.empId}
          initialDate={raiseModal.date}
          onClose={() => setRaiseModal(null)}
          onSuccess={(msg) => {
            onNotify(msg);
            loadListAndGrid(grid.roster.rosterId);
            onDataChanged();
          }}
        />
      )}

      {/* Team Lead Confirm Roster as Final Modal */}
      {tlConfirmModal && grid && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden border border-slate-300">
            <div className="px-5 py-4 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Confirm Roster as Final</h3>
              <button
                type="button"
                onClick={() => setTlConfirmModal(false)}
                className="text-slate-400 hover:text-slate-700"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 bg-white">
              <p className="text-xs text-slate-700 leading-relaxed">
                Confirming locks your team&apos;s schedule (<strong>{user.team}</strong>) for{' '}
                <strong>{grid.roster.title}</strong> as final. You will not be able to raise further change requests for
                this roster. Once all Team Leads confirm (or after the{' '}
                <strong>{windowState?.reviewWindowHours ?? 48}-hour</strong> window closes), no changes will be
                entertained and the locked roster will be considered as the Final roster.
              </p>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setTlConfirmModal(false)}
                  className="btn-3d-secondary min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={handleTlConfirmFinal}
                  className="btn-3d-emerald min-h-[40px] px-4 py-2 text-xs font-semibold rounded-xl"
                >
                  {busyAction ? 'Confirming...' : 'Confirm Roster as Final'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Real-Time Direct Shift Update / Swap Modal */}
      {managerShiftModal && grid && (() => {
        const cellA = grid.cells[`${managerShiftModal.empId.toUpperCase()}|${managerShiftModal.date}`];
        const cellB = grid.cells[`${managerShiftModal.peerEmpId.toUpperCase()}|${managerShiftModal.date}`];
        const empAObj = grid.employees.find((e) => e.empId.toUpperCase() === managerShiftModal.empId.toUpperCase());
        const empBObj = grid.employees.find((e) => e.empId.toUpperCase() === managerShiftModal.peerEmpId.toUpperCase());

        return (
          <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="surface-3d rounded-2xl w-full max-w-lg overflow-hidden border border-slate-300">
              <div className="px-5 py-4 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Real-Time Roster Shift Adjustment</h3>
                  <p className="text-[11px] text-slate-500">
                    {grid.roster.title} · {grid.roster.status}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setManagerShiftModal(null)}
                  className="text-slate-400 hover:text-slate-700"
                  aria-label="Close modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleManagerShiftSubmit} className="p-5 space-y-4 bg-white">
                {/* Mode Toggle */}
                <div className="grid grid-cols-2 p-1 bg-slate-100 border border-slate-200 rounded-xl gap-1">
                  <button
                    type="button"
                    onClick={() => setManagerShiftModal({ ...managerShiftModal, mode: 'UPDATE' })}
                    className={`py-2 text-xs font-semibold rounded-lg transition-all ${
                      managerShiftModal.mode === 'UPDATE'
                        ? 'bg-slate-700 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Update Shift
                  </button>
                  <button
                    type="button"
                    onClick={() => setManagerShiftModal({ ...managerShiftModal, mode: 'SWAP' })}
                    className={`py-2 text-xs font-semibold rounded-lg transition-all ${
                      managerShiftModal.mode === 'SWAP'
                        ? 'bg-slate-700 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Swap Two Shifts
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="mgrAdjDate" className="block text-xs font-semibold text-slate-700 mb-1">
                      Date
                    </label>
                    <select
                      id="mgrAdjDate"
                      value={managerShiftModal.date}
                      onChange={(e) => {
                        const dt = e.target.value;
                        const nextCell = grid.cells[`${managerShiftModal.empId.toUpperCase()}|${dt}`];
                        const keepOrPick =
                          managerShiftModal.newShift === '__CUSTOM__'
                            ? '__CUSTOM__'
                            : String(nextCell?.shift || '').trim().toUpperCase() ===
                                managerShiftModal.newShift.trim().toUpperCase()
                              ? pickDifferentShift(nextCell?.shift)
                              : managerShiftModal.newShift;
                        setManagerShiftModal({
                          ...managerShiftModal,
                          date: dt,
                          newShift: keepOrPick,
                        });
                      }}
                      className="w-full min-h-[42px] px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white"
                    >
                      {grid.dates.map((d) => (
                        <option key={d} value={d}>
                          {d} ({formatShortDate(d).weekday})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="mgrAdjEmp1" className="block text-xs font-semibold text-slate-700 mb-1">
                      {managerShiftModal.mode === 'SWAP' ? 'First Employee' : 'Employee'}
                    </label>
                    <select
                      id="mgrAdjEmp1"
                      value={managerShiftModal.empId}
                      onChange={(e) => {
                        const eid = e.target.value;
                        const nextCell = grid.cells[`${eid.toUpperCase()}|${managerShiftModal.date}`];
                        const nextPeer =
                          managerShiftModal.peerEmpId.toUpperCase() === eid.toUpperCase()
                            ? grid.employees.find((emp) => emp.empId.toUpperCase() !== eid.toUpperCase())?.empId || ''
                            : managerShiftModal.peerEmpId;
                        const keepOrPick =
                          managerShiftModal.newShift === '__CUSTOM__'
                            ? '__CUSTOM__'
                            : String(nextCell?.shift || '').trim().toUpperCase() ===
                                managerShiftModal.newShift.trim().toUpperCase()
                              ? pickDifferentShift(nextCell?.shift)
                              : managerShiftModal.newShift;
                        setManagerShiftModal({
                          ...managerShiftModal,
                          empId: eid,
                          peerEmpId: nextPeer,
                          newShift: keepOrPick,
                        });
                      }}
                      className="w-full min-h-[42px] px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                    >
                      {grid.employees.map((emp) => (
                        <option key={emp.empId} value={emp.empId}>
                          {emp.name} ({emp.empId})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {managerShiftModal.mode === 'UPDATE' ? (
                  <div className="space-y-2">
                    <div>
                      <label htmlFor="mgrAdjNewShift" className="block text-xs font-semibold text-slate-700 mb-1">
                        New Shift Code (Current: <span className="font-mono">{cellA?.shift || '—'}</span>)
                      </label>
                      <select
                        id="mgrAdjNewShift"
                        value={managerShiftModal.newShift}
                        onChange={(e) =>
                          setManagerShiftModal({ ...managerShiftModal, newShift: e.target.value })
                        }
                        className="w-full min-h-[42px] px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white"
                      >
                        {editableShiftOptions.map((sc) => (
                          <option key={sc.code} value={sc.code}>
                            {sc.code} — {sc.label}
                            {cellA?.shift && cellA.shift.trim().toUpperCase() === sc.code.trim().toUpperCase()
                              ? ' (Current)'
                              : ''}
                          </option>
                        ))}
                        <option value="__CUSTOM__">Custom Shift Timing (HH:mm-HH:mm)...</option>
                      </select>
                    </div>
                    {managerShiftModal.newShift === '__CUSTOM__' && (
                      <div>
                        <label htmlFor="mgrAdjCustomShift" className="block text-xs font-semibold text-slate-700 mb-1">
                          Enter Custom Shift Timing (24-hour HH:mm-HH:mm)
                        </label>
                        <input
                          id="mgrAdjCustomShift"
                          type="text"
                          required
                          value={managerShiftModal.customShift}
                          onChange={(e) =>
                            setManagerShiftModal({ ...managerShiftModal, customShift: e.target.value })
                          }
                          placeholder="e.g. 21:00-06:00 or 10:30-19:30"
                          className="w-full min-h-[42px] px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white"
                        />
                      </div>
                    )}
                    {(() => {
                      const effectiveNew =
                        managerShiftModal.newShift === '__CUSTOM__'
                          ? managerShiftModal.customShift.trim()
                          : managerShiftModal.newShift.trim();
                      const isSameAsCurrent =
                        Boolean(effectiveNew) &&
                        Boolean(cellA?.shift) &&
                        effectiveNew.toUpperCase() === String(cellA?.shift || '').trim().toUpperCase();
                      return isSameAsCurrent ? (
                        <p className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                          {empAObj?.name || managerShiftModal.empId} already has{' '}
                          <span className="font-mono font-bold">{cellA?.shift}</span> on {managerShiftModal.date}. Choose
                          a different shift to apply an update.
                        </p>
                      ) : null;
                    })()}
                  </div>
                ) : (
                  <>
                    <div>
                      <label htmlFor="mgrAdjEmp2" className="block text-xs font-semibold text-slate-700 mb-1">
                        Second Employee (Swap Partner)
                      </label>
                      <select
                        id="mgrAdjEmp2"
                        value={managerShiftModal.peerEmpId}
                        onChange={(e) => setManagerShiftModal({ ...managerShiftModal, peerEmpId: e.target.value })}
                        className="w-full min-h-[42px] px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                      >
                        {grid.employees
                          .filter((e) => e.empId.toUpperCase() !== managerShiftModal.empId.toUpperCase())
                          .map((emp) => (
                            <option key={emp.empId} value={emp.empId}>
                              {emp.name} ({emp.empId})
                            </option>
                          ))}
                      </select>
                    </div>

                    <div className="rounded-xl bg-slate-100/90 border border-slate-200 p-3 text-xs space-y-1">
                      <div className="font-semibold text-slate-800">Swap Preview ({managerShiftModal.date})</div>
                      <div className="font-mono text-[11px] text-slate-700">
                        {empAObj?.name || managerShiftModal.empId}:{' '}
                        <span className="line-through text-slate-400">{cellA?.shift || '—'}</span> →{' '}
                        <strong className="text-indigo-700">{cellB?.shift || '—'}</strong>
                      </div>
                      <div className="font-mono text-[11px] text-slate-700">
                        {empBObj?.name || managerShiftModal.peerEmpId}:{' '}
                        <span className="line-through text-slate-400">{cellB?.shift || '—'}</span> →{' '}
                        <strong className="text-indigo-700">{cellA?.shift || '—'}</strong>
                      </div>
                    </div>
                  </>
                )}

                <div>
                  <label htmlFor="mgrAdjReason" className="block text-xs font-semibold text-slate-700 mb-1">
                    Audit Reason (required — logged in audit trail)
                  </label>
                  <input
                    id="mgrAdjReason"
                    type="text"
                    required
                    value={managerShiftModal.reason}
                    onChange={(e) => setManagerShiftModal({ ...managerShiftModal, reason: e.target.value })}
                    placeholder="e.g. Real-time queue coverage adjustment"
                    className="w-full min-h-[42px] px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setManagerShiftModal(null)}
                    className="btn-3d-secondary min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-xl"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={
                      busyAction ||
                      !managerShiftModal.reason.trim() ||
                      (managerShiftModal.mode === 'UPDATE' &&
                        (() => {
                          const eff =
                            managerShiftModal.newShift === '__CUSTOM__'
                              ? managerShiftModal.customShift.trim()
                              : managerShiftModal.newShift.trim();
                          return (
                            !eff ||
                            eff.toUpperCase() === String(cellA?.shift || '').trim().toUpperCase()
                          );
                        })())
                    }
                    className="btn-3d-primary min-h-[40px] px-4 py-2 text-xs font-semibold disabled:opacity-50 rounded-xl"
                  >
                    {busyAction
                      ? 'Applying...'
                      : managerShiftModal.mode === 'SWAP'
                        ? 'Apply Shift Swap'
                        : 'Apply Shift Update'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
