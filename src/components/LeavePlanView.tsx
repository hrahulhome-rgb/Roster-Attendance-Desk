import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CalendarCheck2,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  apiRequest,
  downloadTextFile,
  formatShortDate,
  isBlackoutDate,
  REQUEST_BLACKOUT_LABEL,
  roleLabel,
} from '../api';
import type {
  LeavePlanItem,
  LeavePlanListResponse,
  LeavePlanStatus,
  LeavePlanType,
  PublicUser,
} from '../types';

function formatDateShort(ymd: string): string {
  return formatShortDate(ymd).dayLabel;
}

interface LeavePlanViewProps {
  user: PublicUser;
  onNotify: (msg: string, isError?: boolean) => void;
  onDataChanged?: () => void;
}

const LEAVE_TYPE_LABELS: Record<LeavePlanType, string> = {
  PLANNED_LEAVE: 'Planned Leave',
  CASUAL_LEAVE: 'Casual Leave',
  SICK_LEAVE: 'Sick Leave',
  COMP_OFF: 'Comp Off',
  HALF_DAY: 'Half Day',
};

function leaveStatusLabel(status: LeavePlanStatus): string {
  switch (status) {
    case 'PENDING_TL':
      return 'Pending TL Review';
    case 'PENDING_FINAL':
      return 'Pending Final Approval';
    case 'APPROVED':
      return 'Approved';
    case 'REJECTED_BY_TL':
      return 'Rejected by TL';
    case 'REJECTED':
      return 'Rejected';
    case 'WITHDRAWN':
      return 'Withdrawn';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return status;
  }
}

function leaveStatusColor(status: LeavePlanStatus): string {
  switch (status) {
    case 'APPROVED':
      return 'text-teal-700';
    case 'PENDING_TL':
      return 'text-amber-700';
    case 'PENDING_FINAL':
      return 'text-indigo-700';
    case 'REJECTED_BY_TL':
    case 'REJECTED':
    case 'CANCELLED':
      return 'text-rose-700';
    case 'WITHDRAWN':
    default:
      return 'text-slate-500';
  }
}

function weekdayShort(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(Date.UTC(y, m - 1, d));
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getUTCDay()] || '';
}

function formatDateDayNum(ymd: string): string {
  const parts = ymd.split('-');
  return parts[2] || ymd;
}

function formatMonthShort(ymd: string): string {
  const [, m] = ymd.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return months[(m || 1) - 1] || '';
}

function buildWeekDatesFromMonday(weekStart: string): string[] {
  const parts = weekStart.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return [];
  const base = Date.UTC(parts[0], parts[1] - 1, parts[2]);
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    const dt = new Date(base + i * 86400000);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    out.push(`${y}-${m}-${d}`);
  }
  return out;
}

function csvEscape(v: string | number): string {
  const s = String(v ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

interface DateEntryItem {
  planId: string;
  empId: string;
  empName: string;
  team: string;
  tlId: string;
  tlName: string;
  leaveType: LeavePlanType;
  status: LeavePlanStatus;
  rosterMarked: boolean;
}

interface DateVisibilityRow {
  date: string;
  approved: DateEntryItem[];
  pendingFinal: DateEntryItem[];
  pendingTl: DateEntryItem[];
  totalOut: number;
}

interface AgentLeaveSummaryRow {
  empId: string;
  empName: string;
  team: string;
  tlId: string;
  tlName: string;
  requestCount: number;
  approvedDates: string[];
  pendingTlDates: string[];
  pendingFinalDates: string[];
  rejectedOrWithdrawnDates: string[];
  activeTotalDays: number;
  allAppliedDays: number;
}

export const LeavePlanView: React.FC<LeavePlanViewProps> = ({ user, onNotify, onDataChanged }) => {
  const [data, setData] = useState<LeavePlanListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Agent plan submission form
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [leaveType, setLeaveType] = useState<LeavePlanType>('PLANNED_LEAVE');
  const [reason, setReason] = useState('');

  // Planning visibility filters (TL / WFM / Ops Manager / Super Admin)
  const [selectedWeekStart, setSelectedWeekStart] = useState<string>('');
  const [teamFilter, setTeamFilter] = useState<string>('ALL');
  const [tlFilter, setTlFilter] = useState<string>('ALL');
  const [onlyMyTeam, setOnlyMyTeam] = useState(false);
  const [dateFilter, setDateFilter] = useState<string>('');
  const [agentSummaryScope, setAgentSummaryScope] = useState<'WEEK' | 'ALL'>('WEEK');

  // Queue filters
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | 'ACTION_NEEDED' | 'PENDING_TL' | 'PENDING_FINAL' | 'APPROVED' | 'CLOSED'
  >('ALL');
  const [search, setSearch] = useState('');

  // Review / decision modal
  const [decisionModal, setDecisionModal] = useState<{
    plan: LeavePlanItem;
    stage: 'TL' | 'FINAL';
    decision: 'APPROVE' | 'REJECT';
  } | null>(null);
  const [decisionComment, setDecisionComment] = useState('');

  // Cancel approved leave modal (Super Admin / authorized users)
  const [cancelModal, setCancelModal] = useState<LeavePlanItem | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Modify approved leave modal (Super Admin / authorized users)
  const [modifyModal, setModifyModal] = useState<LeavePlanItem | null>(null);
  const [modifyDates, setModifyDates] = useState<string[]>([]);
  const [modifyLeaveType, setModifyLeaveType] = useState<LeavePlanType>('PLANNED_LEAVE');
  const [modifyNote, setModifyNote] = useState('');

  const loadPlans = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<LeavePlanListResponse>('/api/leave-plans');
      setData(res);
      setSelectedWeekStart((prev) => prev || res.window.targetWeekStart);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load leave plans.', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPlans();
  }, []);

  const canApplyLeavePlan = data
    ? data.canApplyLeavePlan
    : user.role === 'AGENT' || user.role === 'SUPPORT_STAFF';
  const canViewPlanningSummary = data
    ? data.canViewPlanningSummary
    : ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL'].includes(user.role) || Boolean(user.canApproveLeavePlan);

  const plans = data?.plans || [];

  const activeWeekStart = selectedWeekStart || data?.window.targetWeekStart || '';

  // Available planning weeks (always includes active Week + 2 plus any weeks present in existing plans)
  const availableWeeks = useMemo(() => {
    const map = new Map<string, { start: string; end: string; isActiveWindow: boolean }>();
    if (data?.window) {
      map.set(data.window.targetWeekStart, {
        start: data.window.targetWeekStart,
        end: data.window.targetWeekEnd,
        isActiveWindow: true,
      });
    }
    for (const p of plans) {
      if (p.targetWeekStart && !map.has(p.targetWeekStart)) {
        map.set(p.targetWeekStart, {
          start: p.targetWeekStart,
          end: p.targetWeekEnd,
          isActiveWindow: p.targetWeekStart === data?.window.targetWeekStart,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.start.localeCompare(a.start));
  }, [data?.window, plans]);

  const teamOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of plans) {
      if (p.team) set.add(p.team);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [plans]);

  const tlOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of plans) {
      if (p.tlId) {
        map.set(p.tlId.toUpperCase(), p.tlName ? `${p.tlName} (${p.tlId})` : p.tlId);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [plans]);

  // Scope plans by Team / TL / My Team filter (used by planning tables & queue)
  const scopedPlans = useMemo(() => {
    return plans.filter((p) => {
      if (onlyMyTeam && user.role === 'TL') {
        if (p.tlId.toUpperCase() !== user.empId.toUpperCase()) return false;
      }
      if (teamFilter !== 'ALL' && (p.team || 'Unassigned') !== teamFilter) return false;
      if (tlFilter !== 'ALL' && p.tlId.toUpperCase() !== tlFilter.toUpperCase()) return false;
      return true;
    });
  }, [plans, onlyMyTeam, teamFilter, tlFilter, user.role, user.empId]);

  const selectedWeekDates = useMemo(() => {
    if (!activeWeekStart) return [];
    if (data?.window && activeWeekStart === data.window.targetWeekStart) {
      return data.window.targetDates;
    }
    return buildWeekDatesFromMonday(activeWeekStart);
  }, [activeWeekStart, data?.window]);

  // Date-wise visibility rows for the selected planning week (Approved vs Pending Final vs Pending TL)
  const dateVisibilityRows = useMemo<DateVisibilityRow[]>(() => {
    const weekPlans = scopedPlans.filter((p) => p.targetWeekStart === activeWeekStart);
    return selectedWeekDates.map((date) => {
      const approved: DateEntryItem[] = [];
      const pendingFinal: DateEntryItem[] = [];
      const pendingTl: DateEntryItem[] = [];

      for (const p of weekPlans) {
        if (!p.dates.includes(date)) continue;
        const entry: DateEntryItem = {
          planId: p.planId,
          empId: p.empId,
          empName: p.empName,
          team: p.team || 'Unassigned',
          tlId: p.tlId,
          tlName: p.tlName,
          leaveType: p.leaveType,
          status: p.status,
          rosterMarked: p.rosterMarked,
        };
        if (p.status === 'APPROVED') {
          approved.push(entry);
        } else if (p.status === 'PENDING_FINAL') {
          pendingFinal.push(entry);
        } else if (p.status === 'PENDING_TL') {
          pendingTl.push(entry);
        }
      }

      const sortByName = (a: DateEntryItem, b: DateEntryItem) => a.empName.localeCompare(b.empName);
      approved.sort(sortByName);
      pendingFinal.sort(sortByName);
      pendingTl.sort(sortByName);

      return {
        date,
        approved,
        pendingFinal,
        pendingTl,
        totalOut: approved.length + pendingFinal.length + pendingTl.length,
      };
    });
  }, [scopedPlans, activeWeekStart, selectedWeekDates]);

  // Per-agent leave count summary ("how many leaves are applied by whom")
  const agentSummaryRows = useMemo<AgentLeaveSummaryRow[]>(() => {
    const source =
      agentSummaryScope === 'WEEK' && activeWeekStart
        ? scopedPlans.filter((p) => p.targetWeekStart === activeWeekStart)
        : scopedPlans;

    const map = new Map<
      string,
      {
        empId: string;
        empName: string;
        team: string;
        tlId: string;
        tlName: string;
        requestCount: number;
        approvedSet: Set<string>;
        pendingTlSet: Set<string>;
        pendingFinalSet: Set<string>;
        closedSet: Set<string>;
      }
    >();

    for (const p of source) {
      const key = p.empId.toUpperCase();
      let rec = map.get(key);
      if (!rec) {
        rec = {
          empId: p.empId,
          empName: p.empName,
          team: p.team || 'Unassigned',
          tlId: p.tlId,
          tlName: p.tlName,
          requestCount: 0,
          approvedSet: new Set<string>(),
          pendingTlSet: new Set<string>(),
          pendingFinalSet: new Set<string>(),
          closedSet: new Set<string>(),
        };
        map.set(key, rec);
      }
      rec.requestCount += 1;
      for (const dt of p.dates) {
        if (p.status === 'APPROVED') rec.approvedSet.add(dt);
        else if (p.status === 'PENDING_TL') rec.pendingTlSet.add(dt);
        else if (p.status === 'PENDING_FINAL') rec.pendingFinalSet.add(dt);
        else rec.closedSet.add(dt);
      }
    }

    return Array.from(map.values())
      .map((rec) => {
        const approvedDates = Array.from(rec.approvedSet).sort();
        const pendingTlDates = Array.from(rec.pendingTlSet).sort();
        const pendingFinalDates = Array.from(rec.pendingFinalSet).sort();
        const rejectedOrWithdrawnDates = Array.from(rec.closedSet).sort();
        const activeTotalDays =
          approvedDates.length + pendingTlDates.length + pendingFinalDates.length;
        const allAppliedDays = activeTotalDays + rejectedOrWithdrawnDates.length;
        return {
          empId: rec.empId,
          empName: rec.empName,
          team: rec.team,
          tlId: rec.tlId,
          tlName: rec.tlName,
          requestCount: rec.requestCount,
          approvedDates,
          pendingTlDates,
          pendingFinalDates,
          rejectedOrWithdrawnDates,
          activeTotalDays,
          allAppliedDays,
        };
      })
      .sort((a, b) => b.activeTotalDays - a.activeTotalDays || a.empName.localeCompare(b.empName));
  }, [scopedPlans, agentSummaryScope, activeWeekStart]);

  // High-level KPI metrics for selected week (Planning Overview)
  const weekOverviewMetrics = useMemo(() => {
    const approvedDays = dateVisibilityRows.reduce((acc, r) => acc + r.approved.length, 0);
    const pendingFinalDays = dateVisibilityRows.reduce((acc, r) => acc + r.pendingFinal.length, 0);
    const pendingTlDays = dateVisibilityRows.reduce((acc, r) => acc + r.pendingTl.length, 0);
    const uniqueAgents = new Set<string>();
    for (const p of scopedPlans) {
      if (p.targetWeekStart === activeWeekStart && ['APPROVED', 'PENDING_TL', 'PENDING_FINAL'].includes(p.status)) {
        uniqueAgents.add(p.empId.toUpperCase());
      }
    }
    const peakRow = dateVisibilityRows.reduce<DateVisibilityRow | null>(
      (best, row) => (!best || row.totalOut > best.totalOut ? row : best),
      null,
    );
    return {
      uniqueAgentsCount: uniqueAgents.size,
      approvedDays,
      pendingFinalDays,
      pendingTlDays,
      totalPendingDays: pendingFinalDays + pendingTlDays,
      peakRow: peakRow && peakRow.totalOut > 0 ? peakRow : null,
    };
  }, [dateVisibilityRows, scopedPlans, activeWeekStart]);

  const myBookedDates = useMemo(() => {
    const set = new Set<string>();
    const activeStatuses = new Set<LeavePlanStatus>(['PENDING_TL', 'PENDING_FINAL', 'APPROVED']);
    for (const p of plans) {
      if (
        p.empId.toUpperCase() === user.empId.toUpperCase() &&
        activeStatuses.has(p.status)
      ) {
        for (const d of p.dates) set.add(d);
      }
    }
    return set;
  }, [plans, user.empId]);

  const toggleDate = (ymd: string) => {
    if (myBookedDates.has(ymd) || isBlackoutDate(ymd)) return;
    setSelectedDates((prev) =>
      prev.includes(ymd) ? prev.filter((d) => d !== ymd) : [...prev, ymd].sort(),
    );
  };

  const handleSubmitPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canApplyLeavePlan) return;
    if (selectedDates.length === 0) {
      onNotify('Select at least one date in the Week + 2 window.', true);
      return;
    }
    if (reason.trim().length < 3) {
      onNotify('Enter a brief reason for your planned leave.', true);
      return;
    }
    setBusy(true);
    try {
      const created = await apiRequest<LeavePlanItem>('/api/leave-plans', {
        method: 'POST',
        body: {
          dates: selectedDates,
          leaveType,
          reason: reason.trim(),
        },
      });
      setSelectedDates([]);
      setReason('');
      onNotify(
        created.status === 'PENDING_TL'
          ? `Leave plan ${created.planId} submitted for Week + 2 and sent to your designated TL (${created.tlName || created.tlId}) for Stage 1 review.`
          : `Leave plan ${created.planId} submitted for Week + 2 and sent for Final Approval.`,
      );
      await loadPlans();
      onDataChanged?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not submit leave plan.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!decisionModal) return;
    if (decisionModal.decision === 'REJECT' && !decisionComment.trim()) {
      onNotify('Please enter a reason for rejecting this leave plan.', true);
      return;
    }
    setBusy(true);
    try {
      const endpoint =
        decisionModal.stage === 'TL'
          ? `/api/leave-plans/${encodeURIComponent(decisionModal.plan.planId)}/tl-decision`
          : `/api/leave-plans/${encodeURIComponent(decisionModal.plan.planId)}/final-decision`;
      await apiRequest(endpoint, {
        method: 'POST',
        body: {
          decision: decisionModal.decision,
          comment: decisionComment.trim(),
        },
      });
      onNotify(
        decisionModal.stage === 'TL'
          ? decisionModal.decision === 'APPROVE'
            ? `Stage 1 approved for ${decisionModal.plan.empName}. Forwarded for Final Approval.`
            : `Leave plan rejected by TL for ${decisionModal.plan.empName}.`
          : decisionModal.decision === 'APPROVE'
            ? `Final approval granted for ${decisionModal.plan.empName}'s Week + 2 leave plan.`
            : `Leave plan rejected for ${decisionModal.plan.empName}.`,
      );
      setDecisionModal(null);
      setDecisionComment('');
      await loadPlans();
      onDataChanged?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Action failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async (plan: LeavePlanItem) => {
    setBusy(true);
    try {
      await apiRequest(`/api/leave-plans/${encodeURIComponent(plan.planId)}/withdraw`, {
        method: 'POST',
      });
      onNotify(`Withdrew leave plan ${plan.planId}.`);
      await loadPlans();
      onDataChanged?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not withdraw leave plan.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleMarkInRoster = async (plan: LeavePlanItem) => {
    setBusy(true);
    try {
      const res = await apiRequest<{ rosterId: string; updatedCells: number }>(
        `/api/leave-plans/${encodeURIComponent(plan.planId)}/mark-roster`,
        { method: 'POST' },
      );
      onNotify(
        `Marked ${plan.empName}'s approved leave in roster ${res.rosterId} (${res.updatedCells} day(s) updated).`,
      );
      await loadPlans();
      onDataChanged?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not mark leave in roster.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCancelApproved = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelModal) return;
    if (cancelReason.trim().length < 3) {
      onNotify('Please provide a cancellation reason (at least 3 characters).', true);
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/leave-plans/${encodeURIComponent(cancelModal.planId)}/cancel-approved`, {
        method: 'POST',
        body: { reason: cancelReason.trim() },
      });
      onNotify(
        `Withdrew approved leave ${cancelModal.planId} for ${cancelModal.empName} and marked it as CANCELLED.`,
      );
      setCancelModal(null);
      setCancelReason('');
      await loadPlans();
      onDataChanged?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not cancel approved leave.', true);
    } finally {
      setBusy(false);
    }
  };

  const openModifyApprovedModal = (plan: LeavePlanItem) => {
    setModifyModal(plan);
    setModifyDates([...plan.dates]);
    setModifyLeaveType(plan.leaveType);
    setModifyNote('');
  };

  const toggleModifyDate = (ymd: string) => {
    if (isBlackoutDate(ymd)) return;
    setModifyDates((prev) =>
      prev.includes(ymd) ? prev.filter((d) => d !== ymd) : [...prev, ymd].sort(),
    );
  };

  const handleConfirmModifyApproved = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modifyModal) return;
    if (modifyDates.length === 0) {
      onNotify('Select at least one date, or use Cancel Approved Leave to withdraw it completely.', true);
      return;
    }
    if (modifyNote.trim().length < 3) {
      onNotify('Please provide a reason/note for modifying this approved leave.', true);
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/leave-plans/${encodeURIComponent(modifyModal.planId)}/modify-approved`, {
        method: 'PATCH',
        body: {
          dates: modifyDates,
          leaveType: modifyLeaveType,
          note: modifyNote.trim(),
        },
      });
      onNotify(`Updated approved leave ${modifyModal.planId} for ${modifyModal.empName}.`);
      setModifyModal(null);
      setModifyNote('');
      await loadPlans();
      onDataChanged?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not modify approved leave.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleExportDateWiseCsv = () => {
    const header = [
      'Date',
      'Weekday',
      'Total_Leave_Headcount',
      'Approved_Count',
      'Pending_Final_Count',
      'Pending_TL_Count',
      'Approved_Agents',
      'Pending_Final_Agents',
      'Pending_TL_Agents',
    ];
    const rows = dateVisibilityRows.map((row) => [
      row.date,
      weekdayShort(row.date),
      row.totalOut,
      row.approved.length,
      row.pendingFinal.length,
      row.pendingTl.length,
      row.approved
        .map(
          (e) =>
            `${e.empName} (${e.empId} | ${e.team} | ${LEAVE_TYPE_LABELS[e.leaveType]}${e.rosterMarked ? ' | Marked' : ''})`,
        )
        .join('; '),
      row.pendingFinal
        .map((e) => `${e.empName} (${e.empId} | ${e.team} | ${LEAVE_TYPE_LABELS[e.leaveType]})`)
        .join('; '),
      row.pendingTl
        .map((e) => `${e.empName} (${e.empId} | ${e.team} | ${LEAVE_TYPE_LABELS[e.leaveType]})`)
        .join('; '),
    ]);

    const csv = [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\n');
    const filename = `leave-plan-datewise-${activeWeekStart || 'week-plus-2'}.csv`;
    downloadTextFile(filename, csv);
    onNotify(`Downloaded ${filename} for tentative roster planning.`);
  };

  const queueSourcePlans = canViewPlanningSummary ? scopedPlans : plans;
  const actionNeededCount = useMemo(
    () => queueSourcePlans.filter((p) => p.canTlReview || p.canFinalApprove).length,
    [queueSourcePlans],
  );
  const pendingTlCount = useMemo(
    () => queueSourcePlans.filter((p) => p.status === 'PENDING_TL').length,
    [queueSourcePlans],
  );
  const pendingFinalCount = useMemo(
    () => queueSourcePlans.filter((p) => p.status === 'PENDING_FINAL').length,
    [queueSourcePlans],
  );
  const approvedCount = useMemo(
    () => queueSourcePlans.filter((p) => p.status === 'APPROVED').length,
    [queueSourcePlans],
  );

  const filteredPlans = useMemo(() => {
    const q = search.trim().toLowerCase();
    return queueSourcePlans.filter((p) => {
      if (dateFilter && !p.dates.includes(dateFilter)) return false;
      if (statusFilter === 'ACTION_NEEDED' && !p.canTlReview && !p.canFinalApprove) return false;
      if (statusFilter === 'PENDING_TL' && p.status !== 'PENDING_TL') return false;
      if (statusFilter === 'PENDING_FINAL' && p.status !== 'PENDING_FINAL') return false;
      if (statusFilter === 'APPROVED' && p.status !== 'APPROVED') return false;
      if (
        statusFilter === 'CLOSED' &&
        !['REJECTED_BY_TL', 'REJECTED', 'WITHDRAWN', 'CANCELLED'].includes(p.status)
      ) {
        return false;
      }
      if (
        q &&
        !`${p.planId} ${p.empId} ${p.empName} ${p.team} ${p.tlName} ${p.reason} ${p.dates.join(' ')}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [queueSourcePlans, dateFilter, statusFilter, search]);

  return (
    <div className="space-y-5">
      {/* Mandatory Policy Disclaimer */}
      <section
        role="note"
        aria-label="Leave planning disclaimer"
        className="surface-3d rounded-2xl p-4 sm:p-5 border border-amber-300/90 bg-amber-50/85"
      >
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-100 border border-amber-300/90 text-amber-800 flex items-center justify-center shrink-0 mt-0.5">
            <AlertTriangle className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="text-xs font-bold text-amber-950 uppercase tracking-wide">
              Important Disclaimer — Plan Your Leave
            </div>
              <p className="text-xs sm:text-[13px] text-amber-950/90 leading-relaxed">
                This is the portal to <strong>plan your leave</strong>, and applying for leave is{' '}
                <strong>not</strong> confirmation that your leave is approved. Check the status of your leave
                with your designated Team Leader (TL) and ensure that if your leaves are approved, they are{' '}
                <strong>marked in the roster</strong>.
              </p>
              <p className="text-xs sm:text-[13px] text-rose-900 font-semibold leading-relaxed pt-1.5 border-t border-amber-300/70">
                Blackout Restriction ({REQUEST_BLACKOUT_LABEL}): All requests and leave planning are strictly
                blocked for everyone from <strong>{REQUEST_BLACKOUT_LABEL}</strong>. No one will be able to
                plan leaves during this period.
              </p>
            </div>
          </div>
        </section>

      {/* AGENT-ONLY: Week + 2 Leave Planning Form */}
      {canApplyLeavePlan && (
        <section className="surface-3d rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900">Plan Your Leave (Week + 2 Window)</h2>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                During the current week, Agents can plan leave strictly for{' '}
                <strong className="text-slate-700">next-to-next week (Week + 2)</strong>. Requests are first
                reviewed by your designated TL and then sent for final approval.
              </p>
            </div>
            <button
              type="button"
              disabled={loading || busy}
              onClick={loadPlans}
              className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {/* Window & Approval Chain Strip */}
          {data?.window && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="rounded-xl p-3.5 bg-slate-100/80 border border-slate-200/90">
                <div className="text-[11px] font-semibold text-slate-500">Current Week</div>
                <div className="text-xs font-mono font-bold text-slate-800 mt-1">
                  {formatDateShort(data.window.currentWeekStart)} – {formatDateShort(data.window.currentWeekEnd)}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">Today: {formatDateShort(data.window.today)}</div>
              </div>

              <div className="rounded-xl p-3.5 bg-indigo-50/75 border border-indigo-200/90">
                <div className="text-[11px] font-semibold text-indigo-700">Active Planning Window (Week + 2)</div>
                <div className="text-xs font-mono font-bold text-indigo-950 mt-1">
                  {formatDateShort(data.window.targetWeekStart)} – {formatDateShort(data.window.targetWeekEnd)}
                </div>
                <div className="text-[11px] text-indigo-700/80 mt-0.5">Only dates in this week can be planned</div>
              </div>

              <div className="rounded-xl p-3.5 bg-slate-100/80 border border-slate-200/90">
                <div className="text-[11px] font-semibold text-slate-500">Your Approval Flow</div>
                <div className="text-xs font-semibold text-slate-800 mt-1 truncate">
                  1. TL:{' '}
                  <span className="text-indigo-700">
                    {data.designatedTl ? `${data.designatedTl.name} (${data.designatedTl.empId})` : 'Direct to Final'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 mt-0.5 truncate">
                  2. Final Approver:{' '}
                  {data.activeApprovers.length > 0
                    ? data.activeApprovers.map((a) => a.name).join(', ')
                    : 'Assigned by Super Admin'}
                </div>
              </div>
            </div>
          )}

          <form onSubmit={handleSubmitPlan} className="space-y-4">
            {/* Interactive Week + 2 7-Day Date Selector */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-semibold text-slate-700">
                  Select Leave Date(s) in Week + 2
                </label>
                <span className="text-[11px] font-mono text-slate-500">
                  {selectedDates.length} day(s) selected
                </span>
              </div>

              {data?.window ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                  {data.window.targetDates.map((dt) => {
                    const isSelected = selectedDates.includes(dt);
                    const alreadyBooked = myBookedDates.has(dt);
                    const isBlocked = isBlackoutDate(dt);
                    return (
                      <button
                        key={dt}
                        type="button"
                        disabled={alreadyBooked || isBlocked || busy}
                        onClick={() => toggleDate(dt)}
                        aria-pressed={isSelected}
                        title={
                          isBlocked
                            ? `Blocked: No one can plan leaves from ${REQUEST_BLACKOUT_LABEL}`
                            : undefined
                        }
                        className={`rounded-xl p-3 border text-left transition-all min-h-[76px] flex flex-col justify-between ${
                          isBlocked
                            ? 'bg-rose-50/90 border-rose-200 text-rose-400 cursor-not-allowed'
                            : alreadyBooked
                              ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                              : isSelected
                                ? 'bg-indigo-600 border-indigo-700 text-white shadow-sm cursor-pointer'
                                : 'bg-white border-slate-300/90 text-slate-800 hover:border-indigo-400 hover:bg-indigo-50/40 cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className={`text-[11px] font-semibold ${
                              isBlocked
                                ? 'text-rose-500'
                                : isSelected
                                  ? 'text-indigo-100'
                                  : 'text-slate-500'
                            }`}
                          >
                            {weekdayShort(dt)}
                          </span>
                          <span
                            className={`text-[10px] font-mono ${
                              isBlocked
                                ? 'text-rose-400'
                                : isSelected
                                  ? 'text-indigo-100'
                                  : 'text-slate-400'
                            }`}
                          >
                            {formatMonthShort(dt)}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-1 mt-1">
                          <span className="text-lg font-mono font-bold leading-none">
                            {formatDateDayNum(dt)}
                          </span>
                          {isBlocked ? (
                            <span className="text-[10px] font-bold text-rose-600">Blocked</span>
                          ) : alreadyBooked ? (
                            <span className="text-[10px] font-semibold text-slate-500">Planned</span>
                          ) : isSelected ? (
                            <span className="text-[10px] font-semibold text-indigo-100">Selected</span>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="text-xs text-slate-500 py-4">Loading Week + 2 calendar window...</div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label htmlFor="leavePlanType" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Leave Type
                </label>
                <select
                  id="leavePlanType"
                  value={leaveType}
                  onChange={(e) => setLeaveType(e.target.value as LeavePlanType)}
                  className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl bg-white shadow-xs min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {(Object.keys(LEAVE_TYPE_LABELS) as LeavePlanType[]).map((k) => (
                    <option key={k} value={k}>
                      {LEAVE_TYPE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <label htmlFor="leavePlanReason" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Reason / Planning Notes
                </label>
                <input
                  id="leavePlanReason"
                  type="text"
                  maxLength={400}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Family function, personal travel, medical appointment..."
                  required
                  className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl bg-white shadow-xs min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <p className="text-[11px] text-slate-500">
                Submitting sends your plan for Stage 1 TL review, followed by Final Approval. Always verify
                approved leave is marked in the published roster.
              </p>
              <button
                type="submit"
                disabled={busy || selectedDates.length === 0 || reason.trim().length < 3}
                className="btn-3d-primary inline-flex items-center justify-center gap-1.5 px-5 py-2.5 text-xs font-semibold rounded-xl disabled:opacity-50 whitespace-nowrap shrink-0 min-h-[44px]"
              >
                <CalendarPlus className="w-4 h-4" />
                {busy ? 'Submitting...' : 'Submit Week + 2 Leave Plan'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* PLANNING VISIBILITY FOR TL / WFM / OPS MANAGER / SUPER ADMIN */}
      {canViewPlanningSummary && (
        <>
          {/* Overview Header + Week/Team/TL Filter Bar */}
          <section className="surface-3d rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-900">
                  Agent Leave Planning Visibility (Week + 2 — Roster Planning)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                  Plan Your Leave submissions are open to <strong className="text-slate-700">Agents &amp; Support Staff</strong>.
                  TLs, WFMs, Operations Managers, and Super Admin have full date-wise and per-employee visibility of
                  approved and pending leaves to build the tentative Week + 2 roster.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={loading || dateVisibilityRows.length === 0}
                  onClick={handleExportDateWiseCsv}
                  className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap min-h-[40px]"
                >
                  <Download className="w-3.5 h-3.5 text-indigo-700" />
                  Export Date-Wise CSV
                </button>
                <button
                  type="button"
                  disabled={loading || busy}
                  onClick={loadPlans}
                  className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap min-h-[40px]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
            </div>

            {/* KPI Summary Cards */}
            {data?.window && (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                <div className="rounded-xl p-3.5 bg-indigo-50/75 border border-indigo-200/90">
                  <div className="text-[11px] font-semibold text-indigo-700">Active Planning Window (Week + 2)</div>
                  <div className="text-xs font-mono font-bold text-indigo-950 mt-1">
                    {formatDateShort(data.window.targetWeekStart)} – {formatDateShort(data.window.targetWeekEnd)}
                  </div>
                  <div className="text-[11px] text-indigo-700/80 mt-0.5">
                    Current week: {formatDateShort(data.window.currentWeekStart)} –{' '}
                    {formatDateShort(data.window.currentWeekEnd)}
                  </div>
                </div>

                <div className="rounded-xl p-3.5 bg-slate-100/80 border border-slate-200/90">
                  <div className="text-[11px] font-semibold text-slate-500">Agents Applied (Selected Week)</div>
                  <div className="text-lg font-mono font-bold text-slate-900 mt-0.5">
                    {weekOverviewMetrics.uniqueAgentsCount}
                    {data.totalActiveAgents > 0 && (
                      <span className="text-xs font-normal text-slate-500 ml-1">
                        / {data.totalActiveAgents} active agents
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {weekOverviewMetrics.peakRow
                      ? `Peak day: ${weekdayShort(weekOverviewMetrics.peakRow.date)} ${formatDateShort(weekOverviewMetrics.peakRow.date)} (${weekOverviewMetrics.peakRow.totalOut} out)`
                      : 'No leaves planned yet for this week'}
                  </div>
                </div>

                <div className="rounded-xl p-3.5 bg-teal-50/75 border border-teal-200/90">
                  <div className="text-[11px] font-semibold text-teal-800">Approved Leave Days</div>
                  <div className="text-lg font-mono font-bold text-teal-900 mt-0.5">
                    {weekOverviewMetrics.approvedDays}
                  </div>
                  <div className="text-[11px] text-teal-800/80 mt-0.5">Confirmed — mark in tentative roster</div>
                </div>

                <div className="rounded-xl p-3.5 bg-amber-50/75 border border-amber-200/90">
                  <div className="text-[11px] font-semibold text-amber-800">Pending Approval Days</div>
                  <div className="text-lg font-mono font-bold text-amber-950 mt-0.5">
                    {weekOverviewMetrics.totalPendingDays}
                  </div>
                  <div className="text-[11px] text-amber-900/80 mt-0.5">
                    {weekOverviewMetrics.pendingTlDays} Pending TL · {weekOverviewMetrics.pendingFinalDays} Pending Final
                  </div>
                </div>
              </div>
            )}

            {/* Filter Bar */}
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 pt-1 border-t border-slate-200/80">
              <select
                aria-label="Filter by planning week"
                value={activeWeekStart}
                onChange={(e) => {
                  setSelectedWeekStart(e.target.value);
                  setDateFilter('');
                }}
                className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white shadow-xs min-h-[40px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {availableWeeks.map((w) => (
                  <option key={w.start} value={w.start}>
                    {w.isActiveWindow ? 'Active Week + 2: ' : 'Week: '}
                    {formatDateShort(w.start)} – {formatDateShort(w.end)}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by team"
                value={teamFilter}
                onChange={(e) => setTeamFilter(e.target.value)}
                className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white shadow-xs min-h-[40px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="ALL">All Teams</option>
                {teamOptions.map((t) => (
                  <option key={t} value={t}>
                    Team: {t}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by designated TL"
                value={tlFilter}
                onChange={(e) => setTlFilter(e.target.value)}
                className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white shadow-xs min-h-[40px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="ALL">All Designated TLs</option>
                {tlOptions.map(([id, label]) => (
                  <option key={id} value={id}>
                    TL: {label}
                  </option>
                ))}
              </select>

              {user.role === 'TL' && (
                <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300/80 rounded-xl cursor-pointer min-h-[40px] whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={onlyMyTeam}
                    onChange={(e) => setOnlyMyTeam(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                  />
                  My Designated Team Only
                </label>
              )}

              {(teamFilter !== 'ALL' || tlFilter !== 'ALL' || onlyMyTeam || dateFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setTeamFilter('ALL');
                    setTlFilter('ALL');
                    setOnlyMyTeam(false);
                    setDateFilter('');
                  }}
                  className="text-xs font-semibold text-indigo-700 hover:underline px-2 py-1"
                >
                  Reset Filters
                </button>
              )}
            </div>
          </section>

          {/* SECTION 1: Date-Wise Leave Visibility (Tentative Roster Creation) */}
          <section className="surface-3d rounded-2xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200/80 bg-slate-50/75 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-start gap-2.5 min-w-0">
                <CalendarDays className="w-4.5 h-4.5 text-indigo-700 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Date-Wise Leave Visibility ({activeWeekStart ? `${formatDateShort(activeWeekStart)} Week` : 'Week + 2'})
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Day-by-day breakdown of approved vs. pending leaves so WFM, TLs, and Ops Managers can plan
                    headcount and build the tentative roster. Click any date to filter the requests list below.
                  </p>
                </div>
              </div>
              {dateFilter && (
                <button
                  type="button"
                  onClick={() => setDateFilter('')}
                  className="btn-3d-secondary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-indigo-700 rounded-xl whitespace-nowrap shrink-0 min-h-[36px]"
                >
                  <X className="w-3.5 h-3.5" />
                  Clear Date: {formatDateShort(dateFilter)}
                </button>
              )}
            </div>

            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading date-wise leave schedule...</div>
            ) : (
              <>
                {/* Mobile & Tablet Date Cards */}
                <div className="lg:hidden divide-y divide-slate-200/80 bg-white">
                  {dateVisibilityRows.map((row) => {
                    const isSelectedDate = dateFilter === row.date;
                    const pendingCombined = [...row.pendingFinal, ...row.pendingTl];
                    return (
                      <div
                        key={row.date}
                        className={`p-4 space-y-2.5 ${isSelectedDate ? 'bg-indigo-50/50' : 'bg-white'}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setDateFilter((prev) => (prev === row.date ? '' : row.date))}
                            className="text-left group"
                          >
                            <div className="text-sm font-bold text-slate-900 group-hover:text-indigo-700">
                              {weekdayShort(row.date)}, {formatDateShort(row.date)}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500">{row.date}</div>
                          </button>
                          <div className="text-right font-mono text-xs">
                            <div className="font-bold text-slate-900">{row.totalOut} Out</div>
                            <div className="text-[11px] text-slate-500">
                              <span className="text-teal-700 font-semibold">{row.approved.length} Appr</span> ·{' '}
                              <span className="text-amber-700 font-semibold">{pendingCombined.length} Pend</span>
                            </div>
                          </div>
                        </div>

                        {row.totalOut === 0 ? (
                          <div className="text-xs text-slate-400">No approved or pending leaves on this date.</div>
                        ) : (
                          <div className="space-y-2 text-xs">
                            {row.approved.length > 0 && (
                              <div className="rounded-xl p-2.5 bg-teal-50/70 border border-teal-200/80 space-y-1">
                                <div className="text-[11px] font-bold text-teal-800">
                                  Approved ({row.approved.length})
                                </div>
                                {row.approved.map((e) => (
                                  <div key={`${row.date}-${e.planId}`} className="text-slate-800">
                                    <span className="font-semibold">{e.empName}</span>{' '}
                                    <span className="font-mono text-[11px] text-slate-500">({e.empId})</span> ·{' '}
                                    <span className="text-slate-600">{e.team}</span> ·{' '}
                                    <span className="text-teal-700 font-medium">
                                      {e.rosterMarked ? 'Marked in Roster' : 'To Mark'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {pendingCombined.length > 0 && (
                              <div className="rounded-xl p-2.5 bg-amber-50/70 border border-amber-200/80 space-y-1">
                                <div className="text-[11px] font-bold text-amber-900">
                                  Pending Approval ({pendingCombined.length})
                                </div>
                                {pendingCombined.map((e) => (
                                  <div key={`${row.date}-${e.planId}`} className="text-slate-800">
                                    <span className="font-semibold">{e.empName}</span>{' '}
                                    <span className="font-mono text-[11px] text-slate-500">({e.empId})</span> ·{' '}
                                    <span className="text-slate-600">{e.team}</span> ·{' '}
                                    <span
                                      className={
                                        e.status === 'PENDING_FINAL'
                                          ? 'text-indigo-700 font-semibold'
                                          : 'text-amber-800 font-semibold'
                                      }
                                    >
                                      {e.status === 'PENDING_FINAL' ? 'Pending Final' : 'Pending TL'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Date-Wise Roster Planning Table */}
                <div className="hidden lg:block overflow-x-auto roster-scroll bg-white">
                  <table className="w-full min-w-[980px] text-left text-xs border-collapse">
                    <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 font-semibold w-40">Date</th>
                        <th className="px-4 py-3 font-semibold w-28 text-center">Total Out</th>
                        <th className="px-4 py-3 font-semibold w-44">Status Count</th>
                        <th className="px-4 py-3 font-semibold">Approved Leaves (Confirmed)</th>
                        <th className="px-4 py-3 font-semibold">Pending Approval (TL / Final)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {dateVisibilityRows.map((row) => {
                        const isSelectedDate = dateFilter === row.date;
                        const pendingCombined = [...row.pendingFinal, ...row.pendingTl];
                        return (
                          <tr
                            key={row.date}
                            onClick={() => setDateFilter((prev) => (prev === row.date ? '' : row.date))}
                            className={`cursor-pointer transition-colors align-top ${
                              isSelectedDate ? 'bg-indigo-50/60' : 'hover:bg-slate-50/75'
                            }`}
                          >
                            <td className="px-4 py-3 whitespace-nowrap">
                              <div className="font-bold text-slate-900">
                                {weekdayShort(row.date)}, {formatDateShort(row.date)}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500">{row.date}</div>
                            </td>
                            <td className="px-4 py-3 text-center whitespace-nowrap">
                              <span
                                className={`font-mono text-sm font-bold ${
                                  row.totalOut > 0 ? 'text-slate-900' : 'text-slate-400'
                                }`}
                              >
                                {row.totalOut}
                              </span>
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap space-y-0.5">
                              <div className="text-teal-700 font-semibold">
                                Approved: <span className="font-mono">{row.approved.length}</span>
                              </div>
                              <div className="text-indigo-700 font-medium">
                                Pending Final: <span className="font-mono">{row.pendingFinal.length}</span>
                              </div>
                              <div className="text-amber-700 font-medium">
                                Pending TL: <span className="font-mono">{row.pendingTl.length}</span>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              {row.approved.length === 0 ? (
                                <span className="text-slate-400">—</span>
                              ) : (
                                <div className="space-y-1">
                                  {row.approved.map((e) => (
                                    <div key={`${row.date}-${e.planId}`} className="text-slate-800 leading-snug">
                                      <span className="font-semibold text-slate-900">{e.empName}</span>{' '}
                                      <span className="font-mono text-[11px] text-slate-500">({e.empId})</span>
                                      <span className="text-slate-400"> · </span>
                                      <span className="text-slate-600">{e.team}</span>
                                      <span className="text-slate-400"> · </span>
                                      <span className="text-slate-700">{LEAVE_TYPE_LABELS[e.leaveType]}</span>
                                      <span className="text-slate-400"> · </span>
                                      <span
                                        className={
                                          e.rosterMarked
                                            ? 'text-teal-700 font-semibold'
                                            : 'text-amber-800 font-semibold'
                                        }
                                      >
                                        {e.rosterMarked ? 'Marked in Roster' : 'To Mark'}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              {pendingCombined.length === 0 ? (
                                <span className="text-slate-400">—</span>
                              ) : (
                                <div className="space-y-1">
                                  {pendingCombined.map((e) => (
                                    <div key={`${row.date}-${e.planId}`} className="text-slate-800 leading-snug">
                                      <span className="font-semibold text-slate-900">{e.empName}</span>{' '}
                                      <span className="font-mono text-[11px] text-slate-500">({e.empId})</span>
                                      <span className="text-slate-400"> · </span>
                                      <span className="text-slate-600">{e.team}</span>
                                      <span className="text-slate-400"> · </span>
                                      <span
                                        className={
                                          e.status === 'PENDING_FINAL'
                                            ? 'text-indigo-700 font-semibold'
                                            : 'text-amber-800 font-semibold'
                                        }
                                      >
                                        {e.status === 'PENDING_FINAL' ? 'Pending Final' : 'Pending TL'}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* SECTION 2: Applied Leaves by Agent (How Many Applied by Whom) */}
          <section className="surface-3d rounded-2xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200/80 bg-slate-50/75 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Users className="w-4.5 h-4.5 text-indigo-700 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Applied Leaves by Agent ({agentSummaryRows.length} Agent{agentSummaryRows.length === 1 ? '' : 's'})
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Summary of how many leave days have been applied by each agent, separated by Approved,
                    Pending TL, Pending Final, and Rejected/Withdrawn.
                  </p>
                </div>
              </div>
              <div className="inline-flex rounded-xl border border-slate-300/80 bg-white p-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setAgentSummaryScope('WEEK')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                    agentSummaryScope === 'WEEK'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Selected Week
                </button>
                <button
                  type="button"
                  onClick={() => setAgentSummaryScope('ALL')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                    agentSummaryScope === 'ALL'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  All Weeks
                </button>
              </div>
            </div>

            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading agent leave counts...</div>
            ) : agentSummaryRows.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No agent leave applications recorded for the selected filters yet.
              </div>
            ) : (
              <>
                {/* Mobile Cards */}
                <div className="lg:hidden divide-y divide-slate-200/80 bg-white">
                  {agentSummaryRows.map((a) => (
                    <div key={a.empId} className="p-4 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-slate-900 truncate">{a.empName}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {a.empId} · {a.team} · TL: {a.tlName || a.tlId || '—'}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-mono text-sm font-bold text-indigo-800">
                            {a.activeTotalDays} day{a.activeTotalDays === 1 ? '' : 's'}
                          </div>
                          <div className="text-[11px] text-slate-500">{a.requestCount} req</div>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs bg-slate-50 rounded-xl px-3 py-2 border border-slate-200/70">
                        <span>
                          Approved: <strong className="font-mono text-teal-700">{a.approvedDates.length}</strong>
                        </span>
                        <span>
                          Pending Final:{' '}
                          <strong className="font-mono text-indigo-700">{a.pendingFinalDates.length}</strong>
                        </span>
                        <span>
                          Pending TL:{' '}
                          <strong className="font-mono text-amber-700">{a.pendingTlDates.length}</strong>
                        </span>
                        {a.rejectedOrWithdrawnDates.length > 0 && (
                          <span>
                            Rej/Withdrawn:{' '}
                            <strong className="font-mono text-slate-600">
                              {a.rejectedOrWithdrawnDates.length}
                            </strong>
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-600 space-y-0.5">
                        {a.approvedDates.length > 0 && (
                          <div>
                            <span className="font-semibold text-teal-700">Approved:</span>{' '}
                            {a.approvedDates.map(formatDateShort).join(', ')}
                          </div>
                        )}
                        {a.pendingFinalDates.length > 0 && (
                          <div>
                            <span className="font-semibold text-indigo-700">Pending Final:</span>{' '}
                            {a.pendingFinalDates.map(formatDateShort).join(', ')}
                          </div>
                        )}
                        {a.pendingTlDates.length > 0 && (
                          <div>
                            <span className="font-semibold text-amber-700">Pending TL:</span>{' '}
                            {a.pendingTlDates.map(formatDateShort).join(', ')}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Table */}
                <div className="hidden lg:block overflow-x-auto roster-scroll bg-white">
                  <table className="w-full min-w-[980px] text-left text-xs border-collapse">
                    <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Agent</th>
                        <th className="px-4 py-3 font-semibold">Team &amp; Designated TL</th>
                        <th className="px-4 py-3 font-semibold text-center">Active Days Applied</th>
                        <th className="px-4 py-3 font-semibold text-center">Approved</th>
                        <th className="px-4 py-3 font-semibold text-center">Pending Final</th>
                        <th className="px-4 py-3 font-semibold text-center">Pending TL</th>
                        <th className="px-4 py-3 font-semibold text-center">Rej / Withdrawn</th>
                        <th className="px-4 py-3 font-semibold">Dates Breakdown</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {agentSummaryRows.map((a) => (
                        <tr key={a.empId} className="hover:bg-indigo-50/30 transition-colors align-top">
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="font-semibold text-slate-900">{a.empName}</div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {a.empId} · {a.requestCount} request{a.requestCount === 1 ? '' : 's'}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="font-medium text-slate-800">{a.team}</div>
                            <div className="text-[11px] text-slate-500">
                              TL: {a.tlName ? `${a.tlName} (${a.tlId})` : a.tlId || '—'}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-center font-mono text-sm font-bold text-indigo-800 whitespace-nowrap">
                            {a.activeTotalDays}
                          </td>
                          <td className="px-4 py-3 text-center font-mono font-bold text-teal-700 whitespace-nowrap">
                            {a.approvedDates.length}
                          </td>
                          <td className="px-4 py-3 text-center font-mono font-bold text-indigo-700 whitespace-nowrap">
                            {a.pendingFinalDates.length}
                          </td>
                          <td className="px-4 py-3 text-center font-mono font-bold text-amber-700 whitespace-nowrap">
                            {a.pendingTlDates.length}
                          </td>
                          <td className="px-4 py-3 text-center font-mono text-slate-500 whitespace-nowrap">
                            {a.rejectedOrWithdrawnDates.length}
                          </td>
                          <td className="px-4 py-3 space-y-0.5">
                            {a.approvedDates.length > 0 && (
                              <div>
                                <span className="font-semibold text-teal-700">Approved:</span>{' '}
                                <span className="font-mono text-slate-800">
                                  {a.approvedDates.map(formatDateShort).join(', ')}
                                </span>
                              </div>
                            )}
                            {a.pendingFinalDates.length > 0 && (
                              <div>
                                <span className="font-semibold text-indigo-700">Pending Final:</span>{' '}
                                <span className="font-mono text-slate-800">
                                  {a.pendingFinalDates.map(formatDateShort).join(', ')}
                                </span>
                              </div>
                            )}
                            {a.pendingTlDates.length > 0 && (
                              <div>
                                <span className="font-semibold text-amber-700">Pending TL:</span>{' '}
                                <span className="font-mono text-slate-800">
                                  {a.pendingTlDates.map(formatDateShort).join(', ')}
                                </span>
                              </div>
                            )}
                            {a.rejectedOrWithdrawnDates.length > 0 && (
                              <div>
                                <span className="font-semibold text-slate-500">Closed:</span>{' '}
                                <span className="font-mono text-slate-500">
                                  {a.rejectedOrWithdrawnDates.map(formatDateShort).join(', ')}
                                </span>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </>
      )}

      {/* SECTION 3: Leave Plan Requests & Approval Queue */}
      <section className="surface-3d rounded-2xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-200/80 bg-slate-50/70 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {canApplyLeavePlan ? 'My Leave Plan Requests' : 'Agent Leave Requests & Approvals'} (
                {filteredPlans.length})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Track Stage 1 (Designated TL), Stage 2 (Final Leave Approver), and Roster marking status.
                {dateFilter && (
                  <span className="font-semibold text-indigo-700 ml-1">
                    · Filtered to {weekdayShort(dateFilter)} {formatDateShort(dateFilter)}
                  </span>
                )}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="relative w-full sm:w-64">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search agent, date, team, ID..."
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300/80 rounded-xl bg-white min-h-[40px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              {dateFilter && (
                <button
                  type="button"
                  onClick={() => setDateFilter('')}
                  className="btn-3d-secondary inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-indigo-700 rounded-xl whitespace-nowrap min-h-[40px]"
                >
                  <X className="w-3.5 h-3.5" />
                  {formatDateShort(dateFilter)}
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: `All (${queueSourcePlans.length})` },
                ...(actionNeededCount > 0
                  ? [{ id: 'ACTION_NEEDED', label: `Action Required (${actionNeededCount})` }]
                  : []),
                { id: 'PENDING_TL', label: `Pending TL (${pendingTlCount})` },
                { id: 'PENDING_FINAL', label: `Pending Final (${pendingFinalCount})` },
                { id: 'APPROVED', label: `Approved (${approvedCount})` },
                { id: 'CLOSED', label: 'Rejected / Cancelled / Withdrawn' },
              ] as Array<{
                id: 'ALL' | 'ACTION_NEEDED' | 'PENDING_TL' | 'PENDING_FINAL' | 'APPROVED' | 'CLOSED';
                label: string;
              }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-xl border transition-colors min-h-[36px] ${
                  statusFilter === tab.id
                    ? 'bg-indigo-600 text-white border-indigo-700 shadow-xs'
                    : 'bg-white text-slate-700 border-slate-300/80 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500">Loading leave plans...</div>
        ) : filteredPlans.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            {canApplyLeavePlan
              ? 'No leave plans found for the selected filter. Use the Week + 2 planner above to submit a leave plan.'
              : 'No agent leave plans match the current filters.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-200/80 bg-white">
            {filteredPlans.map((plan) => (
              <div key={plan.planId} className="p-4 sm:p-5 space-y-3 hover:bg-slate-50/50 transition-colors">
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="text-sm font-bold text-slate-900">{plan.empName}</span>
                      <span className="font-mono text-[11px] font-semibold text-slate-500">
                        {plan.empId}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="text-xs font-medium text-indigo-700">{roleLabel(plan.empRole)}</span>
                      <span className="text-slate-300">·</span>
                      <span className="text-xs text-slate-600">{plan.team || 'Unassigned'}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      <span className="font-mono text-[11px] text-slate-500">{plan.planId}</span>
                      <span className="font-semibold text-slate-800">
                        {LEAVE_TYPE_LABELS[plan.leaveType] || plan.leaveType}
                      </span>
                      <span className="font-mono font-bold text-indigo-800">
                        {plan.dates.map((d) => `${weekdayShort(d)} ${formatDateShort(d)}`).join(', ')}
                      </span>
                      <span className="text-[11px] font-mono text-slate-500">
                        ({plan.dates.length} day{plan.dates.length === 1 ? '' : 's'} · Week + 2:{' '}
                        {formatDateShort(plan.targetWeekStart)} – {formatDateShort(plan.targetWeekEnd)})
                      </span>
                    </div>

                    <p className="text-xs text-slate-700 leading-relaxed pt-0.5">
                      <span className="font-semibold text-slate-600">Reason:</span> {plan.reason}
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row lg:flex-col items-start sm:items-center lg:items-end justify-between gap-2 shrink-0">
                    <div className={`text-xs font-bold uppercase tracking-wide ${leaveStatusColor(plan.status)}`}>
                      {leaveStatusLabel(plan.status)}
                    </div>

                    {/* Action Buttons */}
                    <div className="flex flex-wrap items-center gap-2">
                      {plan.canTlReview && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setDecisionComment('');
                              setDecisionModal({ plan, stage: 'TL', decision: 'APPROVE' });
                            }}
                            className="btn-3d-emerald inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-xl min-h-[36px]"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            TL Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setDecisionComment('');
                              setDecisionModal({ plan, stage: 'TL', decision: 'REJECT' });
                            }}
                            className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-xl min-h-[36px] inline-flex items-center gap-1"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            TL Reject
                          </button>
                        </>
                      )}

                      {plan.canFinalApprove && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setDecisionComment('');
                              setDecisionModal({ plan, stage: 'FINAL', decision: 'APPROVE' });
                            }}
                            className="btn-3d-primary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-xl min-h-[36px]"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Final Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setDecisionComment('');
                              setDecisionModal({ plan, stage: 'FINAL', decision: 'REJECT' });
                            }}
                            className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-xl min-h-[36px] inline-flex items-center gap-1"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                        </>
                      )}

                      {plan.canMarkInRosterNow && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleMarkInRoster(plan)}
                          className="btn-3d-secondary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-teal-800 rounded-xl min-h-[36px]"
                        >
                          <CalendarCheck2 className="w-3.5 h-3.5 text-teal-700" />
                          Mark in Roster
                        </button>
                      )}

                      {plan.canModifyApproved && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openModifyApprovedModal(plan)}
                            className="btn-3d-secondary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-indigo-800 rounded-xl min-h-[36px]"
                          >
                            <Edit3 className="w-3.5 h-3.5 text-indigo-700" />
                            Modify Approved
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setCancelReason('');
                              setCancelModal(plan);
                            }}
                            className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-xl min-h-[36px] inline-flex items-center gap-1"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            Cancel Approved Leave
                          </button>
                        </>
                      )}

                      {plan.canWithdraw && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleWithdraw(plan)}
                          className="btn-3d-secondary px-3 py-1.5 text-xs font-semibold text-slate-700 rounded-xl min-h-[36px]"
                        >
                          Withdraw
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Two-Stage Approval + Roster Sync Track */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1 text-xs">
                  {/* Stage 1: Designated TL */}
                  <div className="rounded-xl px-3 py-2 bg-slate-50 border border-slate-200/80">
                    <div className="text-[11px] font-semibold text-slate-500">
                      Stage 1 · Designated TL Review
                    </div>
                    {plan.tlReviewedAt ? (
                      <div className="mt-0.5 text-slate-800">
                        <span
                          className={`font-semibold ${
                            plan.status === 'REJECTED_BY_TL' ? 'text-rose-700' : 'text-teal-700'
                          }`}
                        >
                          {plan.status === 'REJECTED_BY_TL' ? 'Rejected' : 'Approved'} by{' '}
                          {plan.tlReviewedByName || plan.tlReviewedBy}
                        </span>
                        {plan.tlComment && (
                          <div className="text-[11px] text-slate-600 mt-0.5">Note: {plan.tlComment}</div>
                        )}
                      </div>
                    ) : plan.status === 'PENDING_TL' ? (
                      <div className="mt-0.5 text-amber-800 font-medium inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                        Awaiting {plan.tlName || plan.tlId || 'Designated TL'}
                      </div>
                    ) : (
                      <div className="mt-0.5 text-slate-500">
                        {plan.tlName ? `Direct / ${plan.tlName}` : 'Direct to Final Approval'}
                      </div>
                    )}
                  </div>

                  {/* Stage 2: Final Approver */}
                  <div className="rounded-xl px-3 py-2 bg-slate-50 border border-slate-200/80">
                    <div className="text-[11px] font-semibold text-slate-500">
                      Stage 2 · Final Approval (Manager / Approver)
                    </div>
                    {plan.finalDecidedAt ? (
                      <div className="mt-0.5 text-slate-800">
                        <span
                          className={`font-semibold ${
                            plan.status === 'APPROVED' ? 'text-teal-700' : 'text-rose-700'
                          }`}
                        >
                          {plan.status === 'APPROVED' ? 'Approved' : 'Rejected'} by{' '}
                          {plan.finalDecidedByName || plan.finalDecidedBy}
                        </span>
                        {plan.finalComment && (
                          <div className="text-[11px] text-slate-600 mt-0.5">Note: {plan.finalComment}</div>
                        )}
                      </div>
                    ) : plan.status === 'PENDING_FINAL' ? (
                      <div className="mt-0.5 text-indigo-700 font-medium inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                        Awaiting Final Leave Approver
                      </div>
                    ) : plan.status === 'PENDING_TL' ? (
                      <div className="mt-0.5 text-slate-500">Starts after Stage 1 TL review</div>
                    ) : (
                      <div className="mt-0.5 text-slate-400">—</div>
                    )}
                  </div>

                  {/* Roster Verification */}
                  <div className="rounded-xl px-3 py-2 bg-slate-50 border border-slate-200/80">
                    <div className="text-[11px] font-semibold text-slate-500">Roster Marking Status</div>
                    {plan.status === 'APPROVED' ? (
                      plan.rosterMarked ? (
                        <div className="mt-0.5 text-teal-700 font-semibold inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          Marked in Roster ({plan.rosterMarkedRosterId})
                        </div>
                      ) : (
                        <div className="mt-0.5 text-amber-800 font-medium">
                          Approved · Not yet marked in Week + 2 roster
                          {plan.matchingRosterTitle
                            ? ` (Roster "${plan.matchingRosterTitle}" available)`
                            : ' (WFM upload will validate leave is marked — verify with TL)'}
                        </div>
                      )
                    ) : plan.status === 'CANCELLED' ? (
                      <div className="mt-0.5 text-rose-700 font-semibold">
                        Cancelled by {plan.cancelledByName || plan.cancelledBy || 'Admin'}
                        {plan.cancelReason && (
                          <div className="text-[11px] font-normal text-slate-600 mt-0.5">
                            Reason: {plan.cancelReason}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="mt-0.5 text-slate-500">
                        Not confirmed — check status with designated TL
                      </div>
                    )}
                  </div>
                </div>

                {plan.modifiedAt && (
                  <div className="text-[11px] text-indigo-800 bg-indigo-50/70 border border-indigo-200/80 rounded-xl px-3 py-2">
                    <span className="font-semibold">
                      Approved Leave Modified by {plan.modifiedByName || plan.modifiedBy}:
                    </span>{' '}
                    {plan.modifyNote || 'Updated dates/leave type'}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* TL / Final Decision Modal */}
      {decisionModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between bg-slate-100/80">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {decisionModal.stage === 'TL' ? 'Stage 1 · TL Review' : 'Stage 2 · Final Approval'} —{' '}
                  {decisionModal.decision === 'APPROVE' ? 'Approve' : 'Reject'}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {decisionModal.plan.empName} ({decisionModal.plan.empId}) ·{' '}
                  {decisionModal.plan.dates.map(formatDateShort).join(', ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDecisionModal(null)}
                aria-label="Close modal"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmDecision} className="p-5 space-y-4 bg-white">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
                <div>
                  <span className="font-semibold">Leave Type:</span>{' '}
                  {LEAVE_TYPE_LABELS[decisionModal.plan.leaveType]}
                </div>
                <div>
                  <span className="font-semibold">Dates:</span>{' '}
                  <span className="font-mono font-semibold text-indigo-800">
                    {decisionModal.plan.dates.join(', ')}
                  </span>
                </div>
                <div>
                  <span className="font-semibold">Reason:</span> {decisionModal.plan.reason}
                </div>
              </div>

              <div>
                <label htmlFor="leaveDecisionNote" className="block text-xs font-semibold text-slate-700 mb-1">
                  {decisionModal.decision === 'REJECT' ? 'Rejection Reason (Required)' : 'Comment (Optional)'}
                </label>
                <textarea
                  id="leaveDecisionNote"
                  rows={3}
                  value={decisionComment}
                  onChange={(e) => setDecisionComment(e.target.value)}
                  required={decisionModal.decision === 'REJECT'}
                  placeholder={
                    decisionModal.decision === 'REJECT'
                      ? 'Explain why this planned leave cannot be accommodated...'
                      : 'Optional note for employee / next approver...'
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setDecisionModal(null)}
                  className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className={`px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px] ${
                    decisionModal.decision === 'APPROVE'
                      ? 'btn-3d-primary'
                      : 'bg-rose-600 hover:bg-rose-700 text-white'
                  }`}
                >
                  {busy
                    ? 'Saving...'
                    : decisionModal.stage === 'TL'
                      ? decisionModal.decision === 'APPROVE'
                        ? 'Approve & Send for Final Approval'
                        : 'Reject Leave Plan'
                      : decisionModal.decision === 'APPROVE'
                        ? 'Confirm Final Approval'
                        : 'Reject Leave Plan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Cancel Approved Leave Modal (Super Admin / Delegated Approved-Leave Editors) */}
      {cancelModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden border border-rose-200">
            <div className="px-5 py-4 border-b border-rose-200 flex items-center justify-between bg-rose-50">
              <div>
                <h3 className="text-sm font-bold text-rose-950">Withdraw &amp; Cancel Approved Leave</h3>
                <p className="text-[11px] text-rose-800">
                  {cancelModal.empName} ({cancelModal.empId}) · {cancelModal.dates.map(formatDateShort).join(', ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCancelModal(null)}
                aria-label="Close modal"
                className="p-1.5 text-rose-500 hover:text-rose-800 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmCancelApproved} className="p-5 space-y-4 bg-white">
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 leading-relaxed">
                This will withdraw the approved leave plan (<span className="font-mono font-bold">{cancelModal.planId}</span>)
                and mark it as <strong>CANCELLED</strong>. The Agent, Designated TL, and WFM team will be notified so
                the roster can be updated accordingly.
              </div>

              <div>
                <label htmlFor="cancelApprovedReason" className="block text-xs font-semibold text-slate-700 mb-1">
                  Cancellation Reason (Required)
                </label>
                <textarea
                  id="cancelApprovedReason"
                  rows={3}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  required
                  minLength={3}
                  maxLength={400}
                  placeholder="e.g. Requested cancellation by agent / operational coverage update..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setCancelModal(null)}
                  className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Keep Approved
                </button>
                <button
                  type="submit"
                  disabled={busy || cancelReason.trim().length < 3}
                  className="px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px] bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-50"
                >
                  {busy ? 'Cancelling...' : 'Confirm Mark as Cancelled'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modify Approved Leave Modal (Super Admin / Delegated Approved-Leave Editors) */}
      {modifyModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between bg-slate-100/80">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Modify Approved Leave</h3>
                <p className="text-[11px] text-slate-500">
                  {modifyModal.empName} ({modifyModal.empId}) · {modifyModal.planId} · Week + 2:{' '}
                  {formatDateShort(modifyModal.targetWeekStart)} – {formatDateShort(modifyModal.targetWeekEnd)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModifyModal(null)}
                aria-label="Close modal"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmModifyApproved} className="p-5 space-y-4 bg-white">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700">Select Updated Leave Date(s)</span>
                  <span className="font-mono text-[11px] text-slate-500">{modifyDates.length} day(s)</span>
                </div>
                <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
                  {buildWeekDatesFromMonday(modifyModal.targetWeekStart).map((dt) => {
                    const active = modifyDates.includes(dt);
                    const isBlocked = isBlackoutDate(dt);
                    return (
                      <button
                        key={dt}
                        type="button"
                        disabled={isBlocked}
                        onClick={() => toggleModifyDate(dt)}
                        title={
                          isBlocked
                            ? `Blocked: No one can plan leaves from ${REQUEST_BLACKOUT_LABEL}`
                            : undefined
                        }
                        className={`rounded-xl p-2 border text-center transition-colors ${
                          isBlocked
                            ? 'bg-rose-50 border-rose-200 text-rose-400 cursor-not-allowed'
                            : active
                              ? 'bg-indigo-600 border-indigo-700 text-white'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-indigo-50/40'
                        }`}
                      >
                        <div
                          className={`text-[10px] font-semibold ${
                            isBlocked ? 'text-rose-500' : active ? 'text-indigo-100' : 'text-slate-500'
                          }`}
                        >
                          {weekdayShort(dt)}
                        </div>
                        <div className="text-sm font-mono font-bold mt-0.5">{formatDateDayNum(dt)}</div>
                        {isBlocked && <div className="text-[9px] font-bold text-rose-600">Blocked</div>}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label htmlFor="modifyLeaveType" className="block text-xs font-semibold text-slate-700 mb-1">
                  Leave Type
                </label>
                <select
                  id="modifyLeaveType"
                  value={modifyLeaveType}
                  onChange={(e) => setModifyLeaveType(e.target.value as LeavePlanType)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white min-h-[40px]"
                >
                  {(Object.keys(LEAVE_TYPE_LABELS) as LeavePlanType[]).map((k) => (
                    <option key={k} value={k}>
                      {LEAVE_TYPE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="modifyApprovedNote" className="block text-xs font-semibold text-slate-700 mb-1">
                  Reason for Change (Required)
                </label>
                <textarea
                  id="modifyApprovedNote"
                  rows={2}
                  value={modifyNote}
                  onChange={(e) => setModifyNote(e.target.value)}
                  required
                  minLength={3}
                  maxLength={400}
                  placeholder="Explain the approved leave update (notifies Agent, TL & WFM)..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setModifyModal(null)}
                  className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || modifyDates.length === 0 || modifyNote.trim().length < 3}
                  className="btn-3d-primary px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px] disabled:opacity-50"
                >
                  {busy ? 'Updating...' : 'Save Approved Leave Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

