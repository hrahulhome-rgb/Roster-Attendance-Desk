import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  CalendarCheck2,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  ExternalLink,
  Headphones,
  Info,
  Layers,
  List,
  Loader2,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import {
  apiRequest,
  downloadTextFile,
  formatTimestamp,
  getShiftStyleClasses,
  roleLabel,
} from '../api';
import type {
  AttendanceCodeCategory,
  AttendanceCodeRecord,
  AttendanceDayResponse,
  AttendanceDayRow,
  AttendanceStatus,
  PublicUser,
  ShiftCategory,
  ShiftShrinkageRow,
  ShrinkageMetrics,
  StaffCategory,
  StaffCategoryFilter,
} from '../types';
import { ShrinkagePanel } from './ShrinkagePanel';

interface AttendanceViewProps {
  user: PublicUser;
  onNotify: (msg: string, isError?: boolean) => void;
  onManageCodes?: (subTab: 'shifts' | 'attendance_codes') => void;
}

type AttendanceViewMode = 'SHIFT_WISE' | 'ALL_STAFF' | 'SHRINKAGE';

interface StatusOption {
  id: AttendanceStatus;
  short: string;
  label: string;
  category: AttendanceCodeCategory;
  showQuick: boolean;
  activeClass: string;
  textClass: string;
}

const LOGIN_EXCEPTIONS_TRACKER_URL = 'https://vxexceptionstracker.netlify.app/';

const DEFAULT_ATTENDANCE_CODES: AttendanceCodeRecord[] = [
  { code: 'PRESENT', short: 'P', label: 'Present', category: 'PRESENT', colour: '#2D7D6E', showQuick: true },
  { code: 'WFH', short: 'WFH', label: 'WFH', category: 'PRESENT', colour: '#2F6F6D', showQuick: true },
  { code: 'LATE', short: 'LATE', label: 'Late', category: 'LATE', colour: '#B07D2B', showQuick: true },
  { code: 'HALF_DAY', short: 'HD', label: 'Half Day', category: 'HALF_DAY', colour: '#C06E3A', showQuick: true },
  { code: 'ABSENT', short: 'A', label: 'Absent', category: 'ABSENT', colour: '#B95462', showQuick: true },
  { code: 'LEAVE', short: 'L', label: 'Leave', category: 'LEAVE', colour: '#A84B59', showQuick: true },
  { code: 'WO', short: 'WO', label: 'Week Off', category: 'OFF', colour: '#5A706C', showQuick: true },
  { code: 'COMP_OFF', short: 'CO', label: 'Comp Off', category: 'OFF', colour: '#65568A', showQuick: false },
];

function getStatusClassesForRecord(rec: AttendanceCodeRecord): { activeClass: string; textClass: string } {
  const upper = rec.code.toUpperCase();
  if (upper === 'WFH') {
    return {
      activeClass: 'bg-gradient-to-b from-indigo-600 to-blue-700 text-white border-indigo-800 shadow-sm',
      textClass: 'text-indigo-700',
    };
  }
  if (upper === 'COMP_OFF' || upper === 'CO') {
    return {
      activeClass: 'bg-gradient-to-b from-violet-500 to-violet-700 text-white border-violet-700 shadow-sm',
      textClass: 'text-violet-700',
    };
  }
  switch (rec.category) {
    case 'PRESENT':
      return {
        activeClass: 'bg-gradient-to-b from-teal-600 to-emerald-700 text-white border-teal-800 shadow-sm',
        textClass: 'text-teal-700',
      };
    case 'LATE':
      return {
        activeClass: 'bg-gradient-to-b from-amber-500 to-amber-600 text-white border-amber-700 shadow-sm',
        textClass: 'text-amber-700',
      };
    case 'HALF_DAY':
      return {
        activeClass: 'bg-gradient-to-b from-orange-500 to-orange-600 text-white border-orange-700 shadow-sm',
        textClass: 'text-orange-700',
      };
    case 'ABSENT':
      return {
        activeClass: 'bg-gradient-to-b from-rose-600 to-rose-700 text-white border-rose-800 shadow-sm',
        textClass: 'text-rose-700',
      };
    case 'LEAVE':
      return {
        activeClass: 'bg-gradient-to-b from-rose-500 to-rose-600 text-white border-rose-700 shadow-sm',
        textClass: 'text-rose-600',
      };
    case 'OFF':
    default:
      return {
        activeClass: 'bg-gradient-to-b from-slate-600 to-slate-700 text-white border-slate-800 shadow-sm',
        textClass: 'text-slate-600',
      };
  }
}

function buildStatusOption(rec: AttendanceCodeRecord): StatusOption {
  const styles = getStatusClassesForRecord(rec);
  return {
    id: rec.code,
    short: rec.short || rec.code.slice(0, 4),
    label: rec.label || rec.code,
    category: rec.category,
    showQuick: Boolean(rec.showQuick),
    activeClass: styles.activeClass,
    textClass: styles.textClass,
  };
}

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function formatReadableDate(ymd: string): string {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

function getCurrentTimeHm(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function getShrinkageTextClass(pct: number): string {
  if (pct >= 20) return 'text-rose-700';
  if (pct >= 10) return 'text-amber-700';
  return 'text-teal-700';
}

interface ShiftGroup {
  code: string;
  label: string;
  category: ShiftCategory | 'UNROSTERED';
  rows: AttendanceDayRow[];
  shrinkage?: ShiftShrinkageRow;
}

interface PendingMarkEntry {
  empId: string;
  status: AttendanceStatus;
  checkIn: string;
  checkOut: string;
  note: string;
}

function resolveClientCategory(
  status: AttendanceStatus | 'UNMARKED',
  codeMap: Map<string, AttendanceCodeRecord>,
): AttendanceCodeCategory | 'UNMARKED' {
  if (status === 'UNMARKED') return 'UNMARKED';
  const upper = String(status).toUpperCase();
  const found = codeMap.get(upper);
  if (found) return found.category;
  if (upper === 'PRESENT' || upper === 'WFH') return 'PRESENT';
  if (upper === 'LATE') return 'LATE';
  if (upper === 'HALF_DAY') return 'HALF_DAY';
  if (upper === 'ABSENT') return 'ABSENT';
  if (upper === 'LEAVE') return 'LEAVE';
  return 'OFF';
}

function isClientShrinkageEligible(
  row: AttendanceDayRow,
  codeMap: Map<string, AttendanceCodeRecord>,
): boolean {
  if (
    row.rosterShiftCategory === 'WO' ||
    row.rosterShiftCategory === 'COMP_OFF' ||
    row.rosterShiftCategory === 'LEAVE'
  ) {
    return false;
  }
  if (row.rosterShiftCategory === 'WORK') return true;
  if (row.status === 'UNMARKED') return false;
  return resolveClientCategory(row.status, codeMap) !== 'OFF';
}

function computeClientShrinkageMetrics(
  rows: AttendanceDayRow[],
  codeMap: Map<string, AttendanceCodeRecord>,
): ShrinkageMetrics {
  const scheduled = rows.length;
  let present = 0;
  let wfh = 0;
  let late = 0;
  let halfDay = 0;
  let absent = 0;
  let leave = 0;
  let adHocOff = 0;
  let unmarked = 0;

  for (const r of rows) {
    const upper = String(r.status).toUpperCase();
    const cat = resolveClientCategory(r.status, codeMap);
    if (cat === 'UNMARKED') unmarked++;
    else if (upper === 'WFH') wfh++;
    else if (cat === 'PRESENT') present++;
    else if (cat === 'LATE') late++;
    else if (cat === 'HALF_DAY') halfDay++;
    else if (cat === 'ABSENT') absent++;
    else if (cat === 'LEAVE') leave++;
    else adHocOff++;
  }

  const marked = scheduled - unmarked;
  const effectivePresent = Number((present + wfh + late + halfDay * 0.5).toFixed(2));
  const unplannedShrinkageFte = Number((absent + halfDay * 0.5).toFixed(2));
  const plannedShrinkageFte = Number((leave + adHocOff).toFixed(2));
  const totalShrinkageFte = Number((unplannedShrinkageFte + plannedShrinkageFte).toFixed(2));

  const pct = (num: number) => (scheduled > 0 ? Number(((num / scheduled) * 100).toFixed(1)) : 0);

  return {
    scheduled,
    marked,
    unmarked,
    present,
    wfh,
    late,
    halfDay,
    absent,
    leave,
    adHocOff,
    effectivePresent,
    unplannedShrinkageFte,
    plannedShrinkageFte,
    totalShrinkageFte,
    unplannedShrinkagePct: pct(unplannedShrinkageFte),
    plannedShrinkagePct: pct(plannedShrinkageFte),
    shrinkagePct: pct(totalShrinkageFte),
    attainmentPct: pct(effectivePresent),
  };
}

function recomputeAttendanceSnapshot(
  prev: AttendanceDayResponse,
  nextRows: AttendanceDayRow[],
): AttendanceDayResponse {
  const codeSource =
    prev.attendanceCodes && prev.attendanceCodes.length > 0
      ? prev.attendanceCodes
      : DEFAULT_ATTENDANCE_CODES;
  const attCodeMap = new Map(codeSource.map((c) => [c.code.toUpperCase(), c]));

  const summary = {
    total: nextRows.length,
    marked: nextRows.filter((r) => r.status !== 'UNMARKED').length,
    unmarked: nextRows.filter((r) => r.status === 'UNMARKED').length,
    present: nextRows.filter(
      (r) =>
        resolveClientCategory(r.status, attCodeMap) === 'PRESENT' &&
        r.status.toUpperCase() !== 'WFH',
    ).length,
    wfh: nextRows.filter((r) => r.status.toUpperCase() === 'WFH').length,
    late: nextRows.filter((r) => resolveClientCategory(r.status, attCodeMap) === 'LATE').length,
    halfDay: nextRows.filter((r) => resolveClientCategory(r.status, attCodeMap) === 'HALF_DAY')
      .length,
    absent: nextRows.filter((r) => resolveClientCategory(r.status, attCodeMap) === 'ABSENT')
      .length,
    leave: nextRows.filter((r) => resolveClientCategory(r.status, attCodeMap) === 'LEAVE').length,
    wo: nextRows.filter(
      (r) =>
        resolveClientCategory(r.status, attCodeMap) === 'OFF' &&
        r.status.toUpperCase() !== 'COMP_OFF',
    ).length,
    compOff: nextRows.filter((r) => r.status.toUpperCase() === 'COMP_OFF').length,
  };

  const workRows = nextRows.filter((r) => isClientShrinkageEligible(r, attCodeMap));
  const dayShrinkage = computeClientShrinkageMetrics(workRows, attCodeMap);

  const existingMetaMap = new Map(
    (prev.shiftShrinkage || []).map((s) => [s.shiftCode.toUpperCase(), s]),
  );
  const byShiftMap = new Map<string, AttendanceDayRow[]>();
  for (const r of workRows) {
    const key = r.rosterShift ? r.rosterShift.toUpperCase() : 'UNROSTERED';
    const list = byShiftMap.get(key);
    if (list) list.push(r);
    else byShiftMap.set(key, [r]);
  }
  const shiftShrinkage: ShiftShrinkageRow[] = Array.from(byShiftMap.entries())
    .map(([key, grpRows]) => {
      const prevMeta = existingMetaMap.get(key);
      return {
        shiftCode: prevMeta?.shiftCode || (key === 'UNROSTERED' ? 'UNROSTERED' : grpRows[0].rosterShift),
        shiftLabel:
          prevMeta?.shiftLabel || (key === 'UNROSTERED' ? 'Unrostered' : grpRows[0].rosterShiftLabel),
        shiftCategory:
          prevMeta?.shiftCategory || (key === 'UNROSTERED' ? 'UNROSTERED' : 'WORK'),
        start: prevMeta?.start || '',
        end: prevMeta?.end || '',
        ...computeClientShrinkageMetrics(grpRows, attCodeMap),
      };
    })
    .sort((a, b) => {
      if (a.shiftCode === 'UNROSTERED') return 1;
      if (b.shiftCode === 'UNROSTERED') return -1;
      return (a.start || a.shiftCode).localeCompare(b.start || b.shiftCode);
    });

  return {
    ...prev,
    rows: nextRows,
    summary,
    dayShrinkage,
    shiftShrinkage,
  };
}

export const AttendanceView: React.FC<AttendanceViewProps> = ({
  user,
  onNotify,
  onManageCodes,
}) => {
  const isSelfOnly = user.role === 'AGENT' || user.role === 'SUPPORT_STAFF';
  const isViewOnlyOthers = user.role === 'OTHERS';
  const [viewMode, setViewMode] = useState<AttendanceViewMode>(
    isSelfOnly || isViewOnlyOthers ? 'ALL_STAFF' : 'SHIFT_WISE',
  );
  const [staffCategoryFilter, setStaffCategoryFilter] = useState<StaffCategoryFilter>(
    isSelfOnly ? 'ALL' : 'CDO',
  );
  const [data, setData] = useState<AttendanceDayResponse | null>(null);
  const [selectedDate, setSelectedDate] = useState('');
  const [teamFilter, setTeamFilter] = useState('');
  const [shiftFilter, setShiftFilter] = useState('');
  const [tlFilter, setTlFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState('');

  // Fast optimistic auto-batching queue for instant quick-marking
  const pendingMarksRef = useRef<Map<string, PendingMarkEntry>>(new Map());
  const pendingDateRef = useRef<string>('');
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightFlushRef = useRef<Promise<boolean> | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [flushingMarks, setFlushingMarks] = useState(false);

  // Shift-wise panel controls
  const [collapsedShifts, setCollapsedShifts] = useState<Record<string, boolean>>({});
  const [shiftBulkStatus, setShiftBulkStatus] = useState<Record<string, AttendanceStatus>>({});

  // Flat-view bulk selection
  const [selectedEmpIds, setSelectedEmpIds] = useState<string[]>([]);
  const [bulkStatus, setBulkStatus] = useState<AttendanceStatus>('PRESENT');

  // Detailed Check-in/Check-out/Note Modal
  const [editRow, setEditRow] = useState<AttendanceDayRow | null>(null);
  const [editStatus, setEditStatus] = useState<AttendanceStatus>('PRESENT');
  const [editCheckIn, setEditCheckIn] = useState('');
  const [editCheckOut, setEditCheckOut] = useState('');
  const [editNote, setEditNote] = useState('');

  const statusOptions = useMemo<StatusOption[]>(() => {
    const source =
      data?.attendanceCodes && data.attendanceCodes.length > 0
        ? data.attendanceCodes
        : DEFAULT_ATTENDANCE_CODES;
    return source.map(buildStatusOption);
  }, [data?.attendanceCodes]);

  const quickOptions = useMemo<StatusOption[]>(() => {
    const quick = statusOptions.filter((o) => o.showQuick);
    return quick.length > 0 ? quick : statusOptions.slice(0, 7);
  }, [statusOptions]);

  const statusOptionMap = useMemo(() => {
    const map = new Map<string, StatusOption>();
    for (const opt of statusOptions) {
      map.set(opt.id.toUpperCase(), opt);
    }
    return map;
  }, [statusOptions]);

  const getStatusMeta = useCallback(
    (status: AttendanceStatus | 'UNMARKED'): { label: string; textClass: string } => {
      if (status === 'UNMARKED') {
        return { label: 'Unmarked', textClass: 'text-slate-400' };
      }
      const found = statusOptionMap.get(String(status).toUpperCase());
      return found
        ? { label: found.label, textClass: found.textClass }
        : { label: String(status), textClass: 'text-slate-700' };
    },
    [statusOptionMap],
  );

  const isCheckInEligible = useCallback(
    (status: AttendanceStatus): boolean => {
      const opt = statusOptionMap.get(String(status).toUpperCase());
      if (opt) {
        return opt.category === 'PRESENT' || opt.category === 'LATE' || opt.category === 'HALF_DAY';
      }
      const upper = String(status).toUpperCase();
      return upper === 'PRESENT' || upper === 'WFH' || upper === 'LATE' || upper === 'HALF_DAY';
    },
    [statusOptionMap],
  );

  const findCodeByPreference = useCallback(
    (preferredCode: string, fallbackCategory: AttendanceCodeCategory): AttendanceStatus | null => {
      const exact = statusOptionMap.get(preferredCode.toUpperCase());
      if (exact) return exact.id;
      const byCategory = statusOptions.find((o) => o.category === fallbackCategory);
      return byCategory ? byCategory.id : null;
    },
    [statusOptionMap, statusOptions],
  );

  useEffect(() => {
    if (statusOptions.length > 0 && !statusOptionMap.has(bulkStatus.toUpperCase())) {
      setBulkStatus(statusOptions[0].id);
    }
  }, [statusOptions, statusOptionMap, bulkStatus]);

  const loadAttendance = useCallback(
    async (
      dateOverride?: string,
      teamOverride?: string,
      shiftOverride?: string,
      tlOverride?: string,
      categoryOverride?: StaffCategoryFilter,
    ) => {
      setLoading(true);
      try {
        const qs = new URLSearchParams();
        const targetDate = dateOverride !== undefined ? dateOverride : selectedDate;
        const targetTeam = teamOverride !== undefined ? teamOverride : teamFilter;
        const targetShift = shiftOverride !== undefined ? shiftOverride : shiftFilter;
        const targetTl = tlOverride !== undefined ? tlOverride : tlFilter;
        const targetCategory = categoryOverride !== undefined ? categoryOverride : staffCategoryFilter;
        if (targetDate) qs.set('date', targetDate);
        if (targetTeam) qs.set('team', targetTeam);
        if (targetShift) qs.set('shift', targetShift);
        if (targetTl) qs.set('tl', targetTl);
        if (!isSelfOnly && targetCategory) qs.set('category', targetCategory);

        const res = await apiRequest<AttendanceDayResponse>(`/api/attendance?${qs.toString()}`);
        setData(res);
        if (!selectedDate) {
          setSelectedDate(res.date);
        }
        setSelectedEmpIds([]);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to load daily attendance.', true);
      } finally {
        setLoading(false);
      }
    },
    [selectedDate, teamFilter, shiftFilter, tlFilter, staffCategoryFilter, isSelfOnly, onNotify],
  );

  useEffect(() => {
    loadAttendance();
  }, [selectedDate, teamFilter, shiftFilter, tlFilter, staffCategoryFilter]);

  const flushPendingMarks = useCallback(async (): Promise<boolean> => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }

    if (inFlightFlushRef.current) {
      await inFlightFlushRef.current;
    }

    if (pendingMarksRef.current.size === 0) {
      setPendingCount(0);
      return true;
    }

    const batchDate = pendingDateRef.current || selectedDate;
    const entries = Array.from(pendingMarksRef.current.values());
    pendingMarksRef.current.clear();
    setPendingCount(0);
    setFlushingMarks(true);

    const task = (async () => {
      try {
        await apiRequest<{ updatedCount: number; markedAt?: string }>('/api/attendance/bulk-mark', {
          method: 'POST',
          body: {
            date: batchDate,
            entries,
          },
        });
        return true;
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to save attendance updates.', true);
        await loadAttendance(batchDate);
        return false;
      } finally {
        setFlushingMarks(false);
        inFlightFlushRef.current = null;
        if (pendingMarksRef.current.size > 0) {
          flushTimerRef.current = setTimeout(() => {
            void flushPendingMarks();
          }, 250);
        }
      }
    })();

    inFlightFlushRef.current = task;
    return task;
  }, [selectedDate, onNotify, loadAttendance]);

  // Flush any queued marks if component unmounts or warn on browser refresh
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (pendingMarksRef.current.size > 0 || inFlightFlushRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      if (pendingMarksRef.current.size > 0) {
        void flushPendingMarks();
      }
    };
  }, [flushPendingMarks]);

  const runAfterFlush = useCallback(
    async (action: () => void | Promise<void>) => {
      if (pendingMarksRef.current.size > 0 || inFlightFlushRef.current) {
        await flushPendingMarks();
      }
      await action();
    },
    [flushPendingMarks],
  );

  const filteredRows = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.rows.filter((row) => {
      if (statusFilter !== 'ALL' && row.status !== statusFilter) return false;
      if (
        q &&
        !`${row.empId} ${row.name} ${row.team} ${row.rosterShift} ${row.rosterShiftLabel} ${row.tlId || ''} ${row.tlName || ''}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [data, statusFilter, search]);

  const shiftGroups = useMemo<ShiftGroup[]>(() => {
    if (!data) return [];
    const shrinkageMap = new Map(
      (data.shiftShrinkage || []).map((s) => [s.shiftCode.toUpperCase(), s]),
    );
    const metaMap = new Map(
      (data.shifts || []).map((s) => [s.code.toUpperCase(), s]),
    );

    const grouped = new Map<string, ShiftGroup>();
    for (const row of filteredRows) {
      const codeKey = row.rosterShift ? row.rosterShift.toUpperCase() : 'UNROSTERED';
      const existing = grouped.get(codeKey);
      if (existing) {
        existing.rows.push(row);
      } else {
        const meta = metaMap.get(codeKey);
        grouped.set(codeKey, {
          code: meta?.code || (codeKey === 'UNROSTERED' ? 'UNROSTERED' : row.rosterShift),
          label: meta?.label || (codeKey === 'UNROSTERED' ? 'Unrostered' : row.rosterShiftLabel),
          category: (meta?.category || (row.rosterShiftCategory || 'UNROSTERED')) as ShiftCategory | 'UNROSTERED',
          rows: [row],
          shrinkage: shrinkageMap.get(codeKey),
        });
      }
    }

    const catRank: Record<string, number> = { WORK: 0, LEAVE: 1, COMP_OFF: 2, WO: 3, UNROSTERED: 4 };
    return Array.from(grouped.values()).sort((a, b) => {
      const diff = (catRank[a.category] ?? 9) - (catRank[b.category] ?? 9);
      if (diff !== 0) return diff;
      return a.code.localeCompare(b.code);
    });
  }, [data, filteredRows]);

  const markableInView = useMemo(
    () => filteredRows.filter((r) => r.canMark),
    [filteredRows],
  );

  const handleQuickMark = (row: AttendanceDayRow, status: AttendanceStatus) => {
    if (!data || !row.canMark) return;
    const autoCheckIn = !row.checkIn && isCheckInEligible(status) ? getCurrentTimeHm() : row.checkIn;
    const nowIsoStr = new Date().toISOString();

    // 1. Instant optimistic UI update (zero blocking wait!)
    setData((prev) => {
      if (!prev) return prev;
      const nextRows = prev.rows.map((r) =>
        r.empId.toUpperCase() === row.empId.toUpperCase()
          ? {
              ...r,
              status,
              checkIn: autoCheckIn,
              markedBy: user.empId,
              markedByName: user.name,
              markedByRole: user.role,
              markedAt: nowIsoStr,
            }
          : r,
      );
      return recomputeAttendanceSnapshot(prev, nextRows);
    });

    // 2. Coalesce rapid clicks into ONE single bulk-mark sync request after 650ms idle
    if (pendingDateRef.current && pendingDateRef.current !== data.date && pendingMarksRef.current.size > 0) {
      void flushPendingMarks();
    }
    pendingDateRef.current = data.date;
    pendingMarksRef.current.set(row.empId.toUpperCase(), {
      empId: row.empId,
      status,
      checkIn: autoCheckIn,
      checkOut: row.checkOut,
      note: row.note,
    });
    setPendingCount(pendingMarksRef.current.size);

    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
    }
    flushTimerRef.current = setTimeout(() => {
      void flushPendingMarks();
    }, 650);
  };

  const handleMarkShift = async (
    shiftCode: string,
    status: AttendanceStatus,
    onlyUnmarked: boolean,
  ) => {
    if (!data) return;
    await flushPendingMarks();
    setBusyKey(`SHIFT:${shiftCode}`);
    try {
      const defaultIn = isCheckInEligible(status) ? getCurrentTimeHm() : '';
      const res = await apiRequest<{ updatedCount: number; skippedCount: number }>('/api/attendance/mark-shift', {
        method: 'POST',
        body: {
          date: data.date,
          shiftCode,
          status,
          team: teamFilter,
          tl: tlFilter,
          category: staffCategoryFilter,
          onlyUnmarked,
          checkIn: defaultIn,
        },
      });
      if (res.updatedCount === 0) {
        onNotify(`No eligible ${onlyUnmarked ? 'unmarked ' : ''}staff to update in shift ${shiftCode}.`);
      } else {
        onNotify(
          `Marked ${res.updatedCount} employee(s) in shift ${shiftCode} as ${getStatusMeta(status).label}.`,
        );
        await loadAttendance(data.date, teamFilter, shiftFilter, tlFilter, staffCategoryFilter);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Shift-wise marking failed.', true);
    } finally {
      setBusyKey('');
    }
  };

  const openDetailModal = async (row: AttendanceDayRow) => {
    await flushPendingMarks();
    setEditRow(row);
    const defaultStatus =
      row.status === 'UNMARKED'
        ? findCodeByPreference('PRESENT', 'PRESENT') || statusOptions[0]?.id || 'PRESENT'
        : row.status;
    setEditStatus(defaultStatus);
    setEditCheckIn(row.checkIn || '');
    setEditCheckOut(row.checkOut || '');
    setEditNote(row.note || '');
  };

  const handleSaveDetail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !editRow) return;
    setBusyKey(editRow.empId);
    try {
      const nowIsoStr = new Date().toISOString();
      await apiRequest('/api/attendance/mark', {
        method: 'POST',
        body: {
          date: data.date,
          empId: editRow.empId,
          status: editStatus,
          checkIn: editCheckIn,
          checkOut: editCheckOut,
          note: editNote,
        },
      });
      setData((prev) => {
        if (!prev) return prev;
        const nextRows = prev.rows.map((r) =>
          r.empId.toUpperCase() === editRow.empId.toUpperCase()
            ? {
                ...r,
                status: editStatus,
                checkIn: editCheckIn,
                checkOut: editCheckOut,
                note: editNote,
                markedBy: user.empId,
                markedByName: user.name,
                markedByRole: user.role,
                markedAt: nowIsoStr,
              }
            : r,
        );
        return recomputeAttendanceSnapshot(prev, nextRows);
      });
      onNotify(`Updated attendance details for ${editRow.name}.`);
      setEditRow(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update attendance.', true);
    } finally {
      setBusyKey('');
    }
  };

  const handleBulkApplySelected = async () => {
    if (!data || selectedEmpIds.length === 0) return;
    await flushPendingMarks();
    setBusyKey('BULK');
    try {
      const defaultIn = isCheckInEligible(bulkStatus) ? getCurrentTimeHm() : '';
      const res = await apiRequest<{ updatedCount: number }>('/api/attendance/bulk-mark', {
        method: 'POST',
        body: {
          date: data.date,
          entries: selectedEmpIds.map((empId) => ({
            empId,
            status: bulkStatus,
            checkIn: defaultIn,
          })),
        },
      });
      onNotify(`Marked ${res.updatedCount} employee(s) as ${getStatusMeta(bulkStatus).label}.`);
      await loadAttendance(data.date, teamFilter, shiftFilter, tlFilter, staffCategoryFilter);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bulk mark failed.', true);
    } finally {
      setBusyKey('');
    }
  };

  const handleAutoSyncFromRoster = async (mode: 'OFFS' | 'WORKING_PRESENT') => {
    if (!data) return;
    await flushPendingMarks();
    const targets = data.rows.filter((r) => r.canMark && r.status === 'UNMARKED');
    const entries: Array<{ empId: string; status: AttendanceStatus; checkIn?: string; note?: string }> = [];

    if (mode === 'OFFS') {
      const woCode = findCodeByPreference('WO', 'OFF');
      const leaveCode = findCodeByPreference('LEAVE', 'LEAVE');
      const coCode = findCodeByPreference('COMP_OFF', 'OFF');
      for (const r of targets) {
        if (r.rosterShiftCategory === 'WO' && woCode) {
          entries.push({ empId: r.empId, status: woCode, note: 'Synced from roster WO' });
        } else if (r.rosterShiftCategory === 'LEAVE' && leaveCode) {
          entries.push({ empId: r.empId, status: leaveCode, note: 'Synced from roster Leave' });
        } else if (r.rosterShiftCategory === 'COMP_OFF' && coCode) {
          entries.push({ empId: r.empId, status: coCode, note: 'Synced from roster Comp Off' });
        }
      }
    } else {
      const presentCode = findCodeByPreference('PRESENT', 'PRESENT');
      if (!presentCode) {
        onNotify('No Present attendance code is configured. Add one in Settings → Attendance Codes.', true);
        return;
      }
      const hm = getCurrentTimeHm();
      for (const r of targets) {
        if (r.rosterShiftCategory === 'WORK' || !r.rosterShiftCategory) {
          entries.push({ empId: r.empId, status: presentCode, checkIn: hm });
        }
      }
    }

    if (entries.length === 0) {
      onNotify(
        mode === 'OFFS'
          ? 'No unmarked WO / Leave / Comp Off staff found to sync.'
          : 'All eligible working staff are already marked.',
      );
      return;
    }

    setBusyKey('BULK');
    try {
      const res = await apiRequest<{ updatedCount: number }>('/api/attendance/bulk-mark', {
        method: 'POST',
        body: { date: data.date, entries },
      });
      onNotify(`Updated ${res.updatedCount} unmarked staff record(s).`);
      await loadAttendance(data.date, teamFilter, shiftFilter, tlFilter, staffCategoryFilter);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Auto-mark failed.', true);
    } finally {
      setBusyKey('');
    }
  };

  const handleExportCsv = async () => {
    if (!data) return;
    await flushPendingMarks();
    try {
      const qs = new URLSearchParams({ date: data.date });
      if (teamFilter) qs.set('team', teamFilter);
      if (shiftFilter) qs.set('shift', shiftFilter);
      if (tlFilter) qs.set('tl', tlFilter);
      if (!isSelfOnly && staffCategoryFilter) qs.set('category', staffCategoryFilter);
      const res = await apiRequest<{ filename: string; csv: string }>(`/api/attendance/export?${qs.toString()}`);
      downloadTextFile(res.filename, res.csv);
      onNotify(`Exported ${res.filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed.', true);
    }
  };

  const toggleSelect = (empId: string) => {
    setSelectedEmpIds((prev) =>
      prev.includes(empId) ? prev.filter((id) => id !== empId) : [...prev, empId],
    );
  };

  const toggleSelectAll = () => {
    if (selectedEmpIds.length === markableInView.length && markableInView.length > 0) {
      setSelectedEmpIds([]);
    } else {
      setSelectedEmpIds(markableInView.map((r) => r.empId));
    }
  };

  const toggleShiftCollapse = (code: string) => {
    setCollapsedShifts((prev) => ({ ...prev, [code]: !prev[code] }));
  };

  const handleJumpFromShrinkage = (
    date: string,
    shiftCode?: string,
    category?: StaffCategory,
  ) => {
    setSelectedDate(date);
    setShiftFilter(shiftCode || '');
    if (category && !isSelfOnly) {
      setStaffCategoryFilter(category);
    }
    setViewMode('SHIFT_WISE');
  };

  const activeDate = selectedDate || data?.date || '';
  const summary = data?.summary;
  const dayShrinkage = data?.dayShrinkage;
  const completionPct =
    summary && summary.total > 0 ? Math.round((summary.marked / summary.total) * 100) : 0;

  return (
    <div className="space-y-5">
      {/* Soft Light-Gray 3D Hero Date & Role Scope Banner */}
      <section className="surface-3d-light-panel rounded-3xl p-4 sm:p-6 text-slate-900 relative overflow-hidden">
        <div className="relative z-10 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 font-semibold">
              <CalendarCheck2 className="w-4 h-4 text-teal-700 shrink-0" />
              <span>Daily Attendance &amp; Shrinkage Desk</span>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <span className="font-mono text-slate-500">{data?.timezone || 'Asia/Kolkata'}</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
              {viewMode === 'SHRINKAGE'
                ? 'Shift-Wise & Day-Wise Shrinkage'
                : activeDate
                  ? formatReadableDate(activeDate)
                  : 'Loading date...'}
            </h2>
            <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-1">
              {viewMode !== 'SHRINKAGE' && (
                <>
                  <span>
                    Linked Roster:{' '}
                    <strong className="text-slate-900">{data?.rosterTitle || 'No active roster covering this date'}</strong>
                  </span>
                  {data?.rosterStatus && (
                    <>
                      <span aria-hidden="true" className="text-slate-400">·</span>
                      <span className="font-mono text-teal-700 font-semibold">{data.rosterStatus}</span>
                    </>
                  )}
                  <span aria-hidden="true" className="text-slate-400">·</span>
                </>
              )}
              <span>
                {isViewOnlyOthers
                  ? 'View-Only Access (Others): Marked attendance status for Agents & Team Leads only'
                  : user.role === 'TL'
                    ? `TL Rights: Mark shift-wise attendance for ${user.team || 'your team'}`
                    : data?.canMarkAny
                      ? `${roleLabel(user.role)} Rights: Mark shift-wise attendance & track shrinkage across all teams`
                      : 'Agent View: Personal attendance record (read-only)'}
              </span>
            </div>
          </div>

          {/* Date Switcher & Login Exception / Actual Attendance Action */}
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {viewMode !== 'SHRINKAGE' && (
              <>
                <div className="inline-flex items-center bg-white/95 border border-slate-300/90 rounded-xl p-1 shadow-xs max-w-full">
                  <button
                    type="button"
                    aria-label="Previous day"
                    onClick={() =>
                      activeDate && void runAfterFlush(() => setSelectedDate(shiftDateYmd(activeDate, -1)))
                    }
                    className="min-h-[38px] min-w-[36px] flex items-center justify-center text-slate-600 hover:bg-slate-100 rounded-lg transition-colors shrink-0"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <input
                    type="date"
                    aria-label="Attendance date"
                    value={activeDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val) void runAfterFlush(() => setSelectedDate(val));
                    }}
                    className="bg-transparent text-slate-800 font-mono text-xs font-semibold px-2 py-1.5 focus:outline-none min-w-0"
                  />
                  <button
                    type="button"
                    aria-label="Next day"
                    onClick={() =>
                      activeDate && void runAfterFlush(() => setSelectedDate(shiftDateYmd(activeDate, 1)))
                    }
                    className="min-h-[38px] min-w-[36px] flex items-center justify-center text-slate-600 hover:bg-slate-100 rounded-lg transition-colors shrink-0"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                {data && activeDate !== data.today && (
                  <button
                    type="button"
                    onClick={() => void runAfterFlush(() => setSelectedDate(data.today))}
                    className="btn-3d-secondary px-3.5 py-2 min-h-[42px] text-xs font-semibold rounded-xl whitespace-nowrap"
                  >
                    Today
                  </button>
                )}

                {data?.canExport && (
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[42px] text-xs font-semibold rounded-xl whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5 text-slate-600" />
                    Export CSV
                  </button>
                )}
              </>
            )}

            {!isViewOnlyOthers && (
              <a
                href={LOGIN_EXCEPTIONS_TRACKER_URL}
                target="_blank"
                rel="noopener noreferrer"
                title="Raise a login exception or view actual attendance based on login hours"
                className="btn-3d-primary inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[42px] text-xs font-semibold rounded-xl whitespace-normal sm:whitespace-nowrap text-center"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                <span>Raise Login Exception / Actual Attendance</span>
              </a>
            )}
          </div>
        </div>

        {/* Mode Switcher Bar inside Hero (for operational roles & view-only staff register) */}
        {!isSelfOnly && (
          <div className="relative z-10 mt-5 pt-4 border-t border-slate-300/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setViewMode('SHIFT_WISE')}
                className={`inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-xl text-xs font-bold transition-all ${
                  viewMode === 'SHIFT_WISE'
                    ? 'bg-gradient-to-b from-slate-600 to-slate-700 text-white shadow-sm'
                    : 'bg-white/85 text-slate-700 hover:bg-white border border-slate-300/80'
                }`}
              >
                <Layers className="w-4 h-4" />
                {isViewOnlyOthers ? 'Shift-Wise View' : 'Shift-Wise Marking'}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('ALL_STAFF')}
                className={`inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-xl text-xs font-bold transition-all ${
                  viewMode === 'ALL_STAFF'
                    ? 'bg-gradient-to-b from-slate-600 to-slate-700 text-white shadow-sm'
                    : 'bg-white/85 text-slate-700 hover:bg-white border border-slate-300/80'
                }`}
              >
                <List className="w-4 h-4" />
                {isViewOnlyOthers ? 'Agents & TLs List' : 'All Staff Register'}
              </button>
              {!isViewOnlyOthers && (
                <button
                  type="button"
                  onClick={() => void runAfterFlush(() => setViewMode('SHRINKAGE'))}
                  className={`inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-xl text-xs font-bold transition-all ${
                    viewMode === 'SHRINKAGE'
                      ? 'bg-gradient-to-b from-slate-600 to-slate-700 text-white shadow-sm'
                      : 'bg-white/85 text-slate-700 hover:bg-white border border-slate-300/80'
                  }`}
                >
                  <BarChart3 className="w-4 h-4" />
                  Shrinkage View (Shift &amp; Day)
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(pendingCount > 0 || flushingMarks) && (
                <button
                  type="button"
                  onClick={() => void flushPendingMarks()}
                  disabled={flushingMarks}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-xl text-xs font-semibold bg-teal-50 text-teal-800 border border-teal-300 hover:bg-teal-100 whitespace-nowrap"
                >
                  <Loader2 className={`w-3.5 h-3.5 ${flushingMarks ? 'animate-spin' : ''}`} />
                  {flushingMarks ? 'Saving changes...' : `Save ${pendingCount} change(s) now`}
                </button>
              )}

              {user.role === 'SUPER_ADMIN' && onManageCodes && (
                <>
                  <button
                    type="button"
                    onClick={() => void runAfterFlush(() => onManageCodes('shifts'))}
                    className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-xl text-xs font-semibold whitespace-nowrap"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-slate-600" />
                    Manage Shifts
                  </button>
                  <button
                    type="button"
                    onClick={() => void runAfterFlush(() => onManageCodes('attendance_codes'))}
                    className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-xl text-xs font-semibold whitespace-nowrap"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-slate-600" />
                    Attendance Codes
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Personal Attendance Disclaimer */}
      {isSelfOnly && (
        <section
          role="note"
          aria-label="Attendance disclaimer"
          className="surface-3d rounded-2xl p-4 sm:px-5 border border-amber-200/90 bg-amber-50/70"
        >
          <div className="flex items-start gap-3">
            <div className="w-8 h-8 rounded-xl bg-white border border-amber-200/90 flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
              <Info className="w-4 h-4 text-amber-700" />
            </div>
            <div className="space-y-1 min-w-0">
              <h3 className="text-xs font-bold text-slate-900">Attendance Disclaimer</h3>
              <p className="text-xs text-slate-700 leading-relaxed">
                The attendance shown here is based on the follow-up done and attendance marked by the WFM / TL on the
                mentioned day. Actual attendance will be calculated based on the login hours delivered. For actual
                attendance based on login hour delivery, please connect with your designated Team Leaders or Managers.
              </p>
            </div>
          </div>
        </section>
      )}

      {/* SHRINKAGE MODE */}
      {viewMode === 'SHRINKAGE' && !isSelfOnly && !isViewOnlyOthers ? (
        <ShrinkagePanel
          anchorDate={activeDate || data?.today || ''}
          initialTeam={teamFilter}
          initialCategory={staffCategoryFilter === 'OPS_SUPPORT' ? 'OPS_SUPPORT' : 'CDO'}
          onJumpToDate={handleJumpFromShrinkage}
          onNotify={onNotify}
        />
      ) : (
        <>
          {/* Staff Category Bifurcation Bar: Customer Delight Officers vs Ops Support */}
          {!isSelfOnly && (
            <section className="surface-3d rounded-2xl p-3 sm:p-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    void runAfterFlush(() => {
                      setShiftFilter('');
                      setStaffCategoryFilter('CDO');
                    })
                  }
                  className={`flex items-center justify-between gap-2.5 px-4 py-3 rounded-xl border text-left transition-all ${
                    staffCategoryFilter === 'CDO'
                      ? 'bg-gradient-to-b from-teal-700 to-teal-800 text-white border-teal-800 shadow-sm'
                      : 'bg-white text-slate-700 border-slate-300/80 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Headphones
                      className={`w-4 h-4 shrink-0 ${
                        staffCategoryFilter === 'CDO' ? 'text-teal-200' : 'text-teal-700'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-bold truncate">Customer Delight Officers</div>
                      <div
                        className={`text-[11px] truncate ${
                          staffCategoryFilter === 'CDO' ? 'text-teal-100/90' : 'text-slate-500'
                        }`}
                      >
                        All Agents
                      </div>
                    </div>
                  </div>
                  <span
                    className={`font-mono text-sm font-bold tabular-nums shrink-0 ${
                      staffCategoryFilter === 'CDO' ? 'text-white' : 'text-slate-800'
                    }`}
                  >
                    {data?.categoryCounts?.cdo ?? '—'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void runAfterFlush(() => {
                      setShiftFilter('');
                      setStaffCategoryFilter('OPS_SUPPORT');
                    })
                  }
                  className={`flex items-center justify-between gap-2.5 px-4 py-3 rounded-xl border text-left transition-all ${
                    staffCategoryFilter === 'OPS_SUPPORT'
                      ? 'bg-gradient-to-b from-indigo-700 to-indigo-800 text-white border-indigo-800 shadow-sm'
                      : 'bg-white text-slate-700 border-slate-300/80 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <ShieldCheck
                      className={`w-4 h-4 shrink-0 ${
                        staffCategoryFilter === 'OPS_SUPPORT' ? 'text-indigo-200' : 'text-indigo-700'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-bold truncate">Ops Support</div>
                      <div
                        className={`text-[11px] truncate ${
                          staffCategoryFilter === 'OPS_SUPPORT' ? 'text-indigo-100/90' : 'text-slate-500'
                        }`}
                      >
                        TLs, Support Staff, WFM &amp; Managers
                      </div>
                    </div>
                  </div>
                  <span
                    className={`font-mono text-sm font-bold tabular-nums shrink-0 ${
                      staffCategoryFilter === 'OPS_SUPPORT' ? 'text-white' : 'text-slate-800'
                    }`}
                  >
                    {data?.categoryCounts?.opsSupport ?? '—'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void runAfterFlush(() => {
                      setShiftFilter('');
                      setStaffCategoryFilter('ALL');
                    })
                  }
                  className={`flex items-center justify-between gap-2.5 px-4 py-3 rounded-xl border text-left transition-all ${
                    staffCategoryFilter === 'ALL'
                      ? 'bg-gradient-to-b from-slate-700 to-slate-800 text-white border-slate-800 shadow-sm'
                      : 'bg-white text-slate-700 border-slate-300/80 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Users
                      className={`w-4 h-4 shrink-0 ${
                        staffCategoryFilter === 'ALL' ? 'text-slate-200' : 'text-slate-600'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-bold truncate">All Staff Combined</div>
                      <div
                        className={`text-[11px] truncate ${
                          staffCategoryFilter === 'ALL' ? 'text-slate-300' : 'text-slate-500'
                        }`}
                      >
                        CDO + Ops Support
                      </div>
                    </div>
                  </div>
                  <span
                    className={`font-mono text-sm font-bold tabular-nums shrink-0 ${
                      staffCategoryFilter === 'ALL' ? 'text-white' : 'text-slate-800'
                    }`}
                  >
                    {data?.categoryCounts?.all ?? '—'}
                  </span>
                </button>
              </div>
            </section>
          )}

          {/* KPI Summary Strip (includes live Day Shrinkage % for operational roles) */}
          {summary && !isSelfOnly && (
            <section
              className={`grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 ${
                isViewOnlyOthers ? 'xl:grid-cols-4' : 'xl:grid-cols-5'
              } gap-3 sm:gap-4`}
            >
              <div className="kpi-3d rounded-2xl p-4 relative overflow-hidden min-w-0">
                <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-indigo-500 to-blue-500" />
                <div className="text-[11px] font-semibold text-slate-500">Marked Progress</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                    {summary.marked}/{summary.total}
                  </span>
                  <span className="text-xs font-mono font-semibold text-indigo-600 tabular-nums">
                    {completionPct}%
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 mt-1 truncate">{summary.unmarked} unmarked remaining</div>
              </div>

              <div className="kpi-3d rounded-2xl p-4 relative overflow-hidden min-w-0">
                <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-teal-500 to-emerald-500" />
                <div className="text-[11px] font-semibold text-slate-500">Present + WFH</div>
                <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-teal-700">
                  {summary.present + summary.wfh}
                </div>
                <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums truncate">
                  {summary.present} In-Office · {summary.wfh} WFH
                </div>
              </div>

              <div className="kpi-3d rounded-2xl p-4 relative overflow-hidden min-w-0">
                <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-amber-500 to-orange-500" />
                <div className="text-[11px] font-semibold text-slate-500">Late / Half Day</div>
                <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
                  {summary.late + summary.halfDay}
                </div>
                <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums truncate">
                  {summary.late} Late · {summary.halfDay} Half Day
                </div>
              </div>

              <div className="kpi-3d rounded-2xl p-4 relative overflow-hidden min-w-0">
                <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-rose-500 to-rose-400" />
                <div className="text-[11px] font-semibold text-slate-500">Absent / Leave</div>
                <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-rose-700">
                  {summary.absent + summary.leave}
                </div>
                <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums truncate">
                  {summary.absent} Absent · {summary.leave} Leave
                </div>
              </div>

              {!isViewOnlyOthers && (
                <button
                  type="button"
                  onClick={() => void runAfterFlush(() => setViewMode('SHRINKAGE'))}
                  className="kpi-3d rounded-2xl p-4 relative overflow-hidden sm:col-span-2 md:col-span-1 text-left hover:ring-2 hover:ring-indigo-400 transition-all min-w-0"
                >
                  <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-rose-500 via-amber-500 to-violet-500" />
                  <div className="text-[11px] font-semibold text-slate-500 flex items-center justify-between gap-2">
                    <span className="truncate">
                      {staffCategoryFilter === 'CDO'
                        ? 'CDO Shrinkage'
                        : staffCategoryFilter === 'OPS_SUPPORT'
                          ? 'Ops Support Shrinkage'
                          : 'Day Shrinkage'}
                    </span>
                    <span className="text-[10px] font-bold text-indigo-600 shrink-0">Details →</span>
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span
                      className={`text-2xl font-bold font-mono tabular-nums ${getShrinkageTextClass(
                        dayShrinkage?.shrinkagePct || 0,
                      )}`}
                    >
                      {(dayShrinkage?.shrinkagePct || 0).toFixed(1)}%
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                      {dayShrinkage?.totalShrinkageFte || 0}/{dayShrinkage?.scheduled || 0}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums truncate">
                    Unpl {(dayShrinkage?.unplannedShrinkagePct || 0).toFixed(1)}% · Att{' '}
                    {(dayShrinkage?.attainmentPct || 0).toFixed(1)}%
                  </div>
                </button>
              )}
            </section>
          )}

          {/* Filter & Quick-Action Toolbar (WFM, TL, Manager, Super Admin & Others View-Only) */}
          {!isSelfOnly && (
            <section className="surface-3d rounded-2xl p-4 space-y-3">
              <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
                  <div className="relative w-full sm:w-56">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search by name, ID, shift, TL..."
                      className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300/80 rounded-xl bg-white min-h-[42px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-center gap-2">
                    <select
                      aria-label="Filter by shift"
                      value={shiftFilter}
                      onChange={(e) => {
                        const val = e.target.value;
                        void runAfterFlush(() => setShiftFilter(val));
                      }}
                      className="px-3 py-2 text-xs font-semibold border border-indigo-300/80 rounded-xl bg-indigo-50/40 text-slate-800 min-h-[42px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="">All Shifts ({data?.shifts?.length || 0})</option>
                      {(data?.shifts || []).map((sh) => (
                        <option key={sh.code} value={sh.code}>
                          {sh.code} · {sh.label} ({sh.count})
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label="Filter by reporting TL"
                      value={tlFilter}
                      onChange={(e) => {
                        const val = e.target.value;
                        void runAfterFlush(() => setTlFilter(val));
                      }}
                      className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white min-h-[42px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="">All Reporting TLs</option>
                      {(data?.tls || []).map((tl) => (
                        <option key={tl.empId} value={tl.empId}>
                          TL: {tl.name} ({tl.empId})
                        </option>
                      ))}
                    </select>

                    <div className="grid grid-cols-2 sm:flex sm:items-center gap-2">
                      <select
                        aria-label="Filter by team"
                        value={teamFilter}
                        onChange={(e) => {
                          const val = e.target.value;
                          void runAfterFlush(() => setTeamFilter(val));
                        }}
                        className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white min-h-[42px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        <option value="">All Teams</option>
                        {(data?.teams || []).map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label="Filter by attendance status"
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white min-h-[42px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        <option value="ALL">All Statuses</option>
                        <option value="UNMARKED">Unmarked Only</option>
                        {statusOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label} ({opt.short})
                          </option>
                        ))}
                      </select>
                    </div>

                    {(search || shiftFilter || tlFilter || teamFilter || statusFilter !== 'ALL') && (
                      <button
                        type="button"
                        onClick={() =>
                          void runAfterFlush(() => {
                            setSearch('');
                            setShiftFilter('');
                            setTlFilter('');
                            setTeamFilter('');
                            setStatusFilter('ALL');
                          })
                        }
                        className="px-2.5 py-2 text-[11px] font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/80 rounded-xl min-h-[38px]"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {data?.canMarkAny && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyKey !== ''}
                      onClick={() => handleAutoSyncFromRoster('OFFS')}
                      className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px] whitespace-nowrap"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                      Sync WO / Leave
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== ''}
                      onClick={() => handleAutoSyncFromRoster('WORKING_PRESENT')}
                      className="btn-3d-emerald inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px] whitespace-nowrap"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      Mark Unmarked Working Present
                    </button>
                  </div>
                )}
              </div>

              {/* Bulk Selection Action Bar (All Staff Mode) */}
              {viewMode === 'ALL_STAFF' && data?.canMarkAny && selectedEmpIds.length > 0 && (
                <div className="pt-3 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2.5">
                  <span className="text-xs font-semibold text-indigo-800 font-mono tabular-nums">
                    {selectedEmpIds.length} employee(s) selected
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Bulk attendance status"
                      value={bulkStatus}
                      onChange={(e) => setBulkStatus(e.target.value as AttendanceStatus)}
                      className="px-3 py-2 text-xs font-semibold border border-indigo-300 rounded-xl bg-white min-h-[40px]"
                    >
                      {statusOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          Mark as {opt.label} ({opt.short})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busyKey !== ''}
                      onClick={handleBulkApplySelected}
                      className="btn-3d-primary px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px] whitespace-nowrap"
                    >
                      Apply to Selected
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* SHIFT-WISE ATTENDANCE MARKING VIEW */}
          {viewMode === 'SHIFT_WISE' && !isSelfOnly ? (
            loading ? (
              <div className="surface-3d rounded-2xl p-10 text-center text-xs text-slate-500">
                Loading shift-wise attendance groups...
              </div>
            ) : shiftGroups.length === 0 ? (
              <div className="surface-3d rounded-2xl p-12 text-center text-xs text-slate-500">
                No employees match the current filters for {activeDate}.
              </div>
            ) : (
              <div className="space-y-4">
                {shiftGroups.map((group) => {
                  const isCollapsed = Boolean(collapsedShifts[group.code]);
                  const markedInShift = group.rows.filter((r) => r.status !== 'UNMARKED').length;
                  const markableRows = group.rows.filter((r) => r.canMark);
                  const unmarkedMarkable = markableRows.filter((r) => r.status === 'UNMARKED').length;
                  const isShiftBusy = busyKey === `SHIFT:${group.code}`;
                  const defaultQuickStatus: AttendanceStatus =
                    (group.category === 'WO'
                      ? findCodeByPreference('WO', 'OFF')
                      : group.category === 'LEAVE'
                        ? findCodeByPreference('LEAVE', 'LEAVE')
                        : group.category === 'COMP_OFF'
                          ? findCodeByPreference('COMP_OFF', 'OFF')
                          : findCodeByPreference('PRESENT', 'PRESENT')) ||
                    statusOptions[0]?.id ||
                    'PRESENT';
                  const savedChoice = shiftBulkStatus[group.code];
                  const chosenStatus =
                    savedChoice && statusOptionMap.has(savedChoice.toUpperCase())
                      ? savedChoice
                      : defaultQuickStatus;

                  return (
                    <section key={group.code} className="surface-3d rounded-2xl overflow-hidden">
                      {/* Shift Header Bar with Live Shift Shrinkage & One-Click Shift Marking */}
                      <div className="px-4 sm:px-5 py-3.5 bg-slate-100/95 border-b border-slate-200/90 text-slate-900 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <button
                            type="button"
                            onClick={() => toggleShiftCollapse(group.code)}
                            aria-label={`Toggle ${group.code} shift`}
                            className="p-1.5 rounded-lg bg-white border border-slate-300/80 hover:bg-slate-50 text-slate-600 transition-colors shrink-0"
                          >
                            {isCollapsed ? (
                              <ChevronRight className="w-4 h-4" />
                            ) : (
                              <ChevronDown className="w-4 h-4" />
                            )}
                          </button>

                          <span
                            className={`shift-tile-3d inline-block px-2.5 py-1 rounded-lg border font-mono text-xs font-bold shrink-0 ${
                              group.code === 'UNROSTERED'
                                ? 'bg-slate-200 text-slate-800 border-slate-300'
                                : getShiftStyleClasses(group.code)
                            }`}
                          >
                            {group.code}
                          </span>

                          <div className="min-w-0">
                            <div className="text-sm font-bold text-slate-900 truncate flex items-center gap-2">
                              <span>{group.label}</span>
                              <span className="text-[11px] font-mono text-slate-500 font-normal">
                                ({markedInShift}/{group.rows.length} marked)
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-600 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums">
                              {group.shrinkage ? (
                                <>
                                  <span>
                                    Present:{' '}
                                    <strong className="text-teal-700">
                                      {group.shrinkage.present + group.shrinkage.wfh + group.shrinkage.late}
                                    </strong>
                                  </span>
                                  <span>
                                    Absent:{' '}
                                    <strong className="text-rose-700">{group.shrinkage.absent}</strong>
                                  </span>
                                  <span>
                                    Shift Shrinkage:{' '}
                                    <strong
                                      className={
                                        group.shrinkage.shrinkagePct >= 20
                                          ? 'text-rose-700'
                                          : group.shrinkage.shrinkagePct >= 10
                                            ? 'text-amber-700'
                                            : 'text-teal-700'
                                      }
                                    >
                                      {group.shrinkage.shrinkagePct.toFixed(1)}%
                                    </strong>
                                  </span>
                                  <span>
                                    Attainment:{' '}
                                    <strong className="text-slate-800">
                                      {group.shrinkage.attainmentPct.toFixed(1)}%
                                    </strong>
                                  </span>
                                </>
                              ) : (
                                <span>
                                  {group.category === 'WO'
                                    ? 'Scheduled Week Off group'
                                    : group.category === 'LEAVE'
                                      ? 'Rostered Leave group'
                                      : group.category === 'COMP_OFF'
                                        ? 'Comp Off group'
                                        : `${group.rows.length} staff assigned`}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Shift-Wide Quick Action Controls */}
                        {data?.canMarkAny && markableRows.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              aria-label={`Select bulk status for shift ${group.code}`}
                              value={chosenStatus}
                              onChange={(e) =>
                                setShiftBulkStatus((prev) => ({
                                  ...prev,
                                  [group.code]: e.target.value as AttendanceStatus,
                                }))
                              }
                              className="px-2.5 py-1.5 text-xs font-semibold bg-white text-slate-800 border border-slate-300 rounded-xl min-h-[36px] focus:outline-none focus:ring-2 focus:ring-indigo-400"
                            >
                              {statusOptions.map((opt) => (
                                <option key={opt.id} value={opt.id} className="text-slate-900">
                                  {opt.label} ({opt.short})
                                </option>
                              ))}
                            </select>

                            {unmarkedMarkable > 0 && (
                              <button
                                type="button"
                                disabled={isShiftBusy || busyKey !== ''}
                                onClick={() => handleMarkShift(group.code, chosenStatus, true)}
                                className="btn-3d-emerald px-3 py-1.5 text-xs font-semibold rounded-xl min-h-[36px] whitespace-nowrap disabled:opacity-50"
                              >
                                {isShiftBusy
                                  ? 'Applying...'
                                  : `Mark ${unmarkedMarkable} Unmarked`}
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={isShiftBusy || busyKey !== ''}
                              onClick={() => handleMarkShift(group.code, chosenStatus, false)}
                              className="btn-3d-secondary px-3 py-1.5 text-xs font-semibold rounded-xl min-h-[36px] whitespace-nowrap disabled:opacity-50"
                            >
                              Apply All ({markableRows.length})
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Shift Staff Rows */}
                      {!isCollapsed && (
                        <>
                          {/* Mobile Cards inside Shift Group */}
                          <div className="lg:hidden divide-y divide-slate-200/80">
                            {group.rows.map((row) => {
                              const statusMeta = getStatusMeta(row.status);
                              const isRowBusy = busyKey === row.empId;
                              return (
                                <div
                                  key={row.empId}
                                  className={`p-4 space-y-2.5 ${row.isOwnTeam ? 'bg-indigo-50/35' : 'bg-white'}`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <div className="text-sm font-bold text-slate-900 truncate">{row.name}</div>
                                      <div className="text-[11px] font-mono text-slate-500">
                                        {row.empId} · {row.team || 'Unassigned'} ·{' '}
                                        <span
                                          className={`font-sans font-semibold ${
                                            row.staffCategory === 'CDO' ? 'text-teal-700' : 'text-indigo-700'
                                          }`}
                                        >
                                          {row.staffCategoryLabel ||
                                            (row.role === 'AGENT' ? 'Customer Delight Officers' : 'Ops Support')}
                                        </span>{' '}
                                        · {roleLabel(row.role)}
                                        {row.isOwnTeam ? ' · Your Team' : ''}
                                      </div>
                                      {row.role === 'AGENT' && (row.tlName || row.tlId) && (
                                        <div className="text-[11px] text-slate-500">
                                          Reporting TL:{' '}
                                          <span className="font-semibold text-slate-700">
                                            {row.tlName || row.tlId}
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                    <div className="text-right shrink-0">
                                      <div className={`font-mono text-xs font-bold ${statusMeta.textClass}`}>
                                        {statusMeta.label}
                                      </div>
                                      {(row.checkIn || row.checkOut) && (
                                        <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                                          {row.checkIn || '—'} → {row.checkOut || '—'}
                                        </div>
                                      )}
                                    </div>
                                  </div>

                                  {row.note && (
                                    <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-xl px-3 py-1.5">
                                      {row.note}
                                    </div>
                                  )}

                                  {row.canMark ? (
                                    <>
                                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                                        {quickOptions.map((opt) => {
                                          const isActive = row.status.toUpperCase() === opt.id.toUpperCase();
                                          return (
                                            <button
                                              key={opt.id}
                                              type="button"
                                              disabled={isRowBusy}
                                              onClick={() => handleQuickMark(row, opt.id)}
                                              className={`min-h-[36px] px-2 py-1 text-[11px] font-bold rounded-xl border transition-all truncate ${
                                                isActive
                                                  ? opt.activeClass
                                                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                                              }`}
                                              title={opt.label}
                                            >
                                              {opt.label}
                                            </button>
                                          );
                                        })}
                                      </div>
                                      <div className="flex items-center justify-between pt-1">
                                        <span className="text-[11px] text-slate-400">
                                          {row.markedByName
                                            ? `${row.markedByName} · ${formatTimestamp(row.markedAt)}`
                                            : 'Not marked yet'}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => openDetailModal(row)}
                                          className="btn-3d-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg"
                                        >
                                          <Clock className="w-3 h-3 text-indigo-600" />
                                          Time &amp; Note
                                        </button>
                                      </div>
                                    </>
                                  ) : (
                                    <div className="text-[11px] text-slate-400">
                                      {isViewOnlyOthers
                                        ? row.markedAt
                                          ? `Marked · ${formatTimestamp(row.markedAt)}`
                                          : 'Not marked yet'
                                        : 'Other team (view-only)'}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          {/* Desktop Table inside Shift Group */}
                          <div className="hidden lg:block overflow-x-auto roster-scroll">
                            <table className="w-full text-left text-xs border-collapse">
                              <thead className="bg-slate-100/90 text-slate-600 border-b border-slate-200">
                                <tr>
                                  <th className="px-4 py-2.5 font-semibold">Employee &amp; Team</th>
                                  <th className="px-3.5 py-2.5 font-semibold">Status &amp; Time</th>
                                  {data?.canMarkAny && <th className="px-3.5 py-2.5 font-semibold">Quick Mark</th>}
                                  <th className="px-3.5 py-2.5 font-semibold">Remarks &amp; Audit</th>
                                  {data?.canMarkAny && (
                                    <th className="px-4 py-2.5 font-semibold text-right">Details</th>
                                  )}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {group.rows.map((row) => {
                                  const statusMeta = getStatusMeta(row.status);
                                  const isRowBusy = busyKey === row.empId;
                                  return (
                                    <tr
                                      key={row.empId}
                                      className={`transition-colors ${
                                        row.isOwnTeam ? 'bg-indigo-50/35 hover:bg-indigo-50/60' : 'hover:bg-slate-50/80'
                                      }`}
                                    >
                                      <td className="px-4 py-3">
                                        <div className="font-semibold text-slate-900">
                                          {row.name}{' '}
                                          <span className="font-mono font-normal text-slate-500">({row.empId})</span>
                                        </div>
                                        {row.designation && (
                                          <div className="text-[11px] font-medium text-slate-700">{row.designation}</div>
                                        )}
                                        <div className="text-[11px] text-slate-500">
                                          {row.team || 'Unassigned'} ·{' '}
                                          <span
                                            className={`font-semibold ${
                                              row.staffCategory === 'CDO' ? 'text-teal-700' : 'text-indigo-700'
                                            }`}
                                          >
                                            {row.staffCategoryLabel ||
                                              (row.role === 'AGENT' ? 'Customer Delight Officers' : 'Ops Support')}
                                          </span>{' '}
                                          · {roleLabel(row.role)}
                                          {row.isOwnTeam && (
                                            <span className="text-indigo-700 font-semibold"> · Your Team</span>
                                          )}
                                          {row.role === 'AGENT' && (row.tlName || row.tlId) && (
                                            <span>
                                              {' '}
                                              · TL:{' '}
                                              <strong className="text-slate-700 font-semibold">
                                                {row.tlName || row.tlId}
                                              </strong>
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                      <td className="px-3.5 py-3 whitespace-nowrap">
                                        <div className={`font-mono font-bold ${statusMeta.textClass}`}>
                                          {statusMeta.label}
                                        </div>
                                        {(row.checkIn || row.checkOut) && (
                                          <div className="font-mono text-[11px] text-slate-500 tabular-nums mt-0.5">
                                            In {row.checkIn || '—'} · Out {row.checkOut || '—'}
                                          </div>
                                        )}
                                      </td>
                                      {data?.canMarkAny && (
                                        <td className="px-3.5 py-3">
                                          {row.canMark ? (
                                            <div className="inline-flex items-center gap-1 flex-wrap">
                                              {quickOptions.map((opt) => {
                                                const isActive = row.status.toUpperCase() === opt.id.toUpperCase();
                                                return (
                                                  <button
                                                    key={opt.id}
                                                    type="button"
                                                    disabled={isRowBusy}
                                                    title={`Mark ${opt.label}`}
                                                    onClick={() => handleQuickMark(row, opt.id)}
                                                    className={`px-2 py-1 text-[11px] font-bold rounded-lg border transition-all whitespace-nowrap ${
                                                      isActive
                                                        ? opt.activeClass
                                                        : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
                                                    }`}
                                                  >
                                                    {opt.short}
                                                  </button>
                                                );
                                              })}
                                            </div>
                                          ) : (
                                            <span className="text-[11px] text-slate-400">Other team (view-only)</span>
                                          )}
                                        </td>
                                      )}
                                      <td className="px-3.5 py-3 max-w-xs">
                                        {row.note ? (
                                          <div className="text-slate-700 truncate" title={row.note}>
                                            {row.note}
                                          </div>
                                        ) : (
                                          <div className="text-slate-400">—</div>
                                        )}
                                        {row.markedByName && (
                                          <div className="text-[11px] text-slate-400 mt-0.5">
                                            {row.markedByName} ({row.markedByRole}) · {formatTimestamp(row.markedAt)}
                                          </div>
                                        )}
                                      </td>
                                      {data?.canMarkAny && (
                                        <td className="px-4 py-3 text-right whitespace-nowrap">
                                          {row.canMark && (
                                            <button
                                              type="button"
                                              onClick={() => openDetailModal(row)}
                                              className="btn-3d-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg"
                                            >
                                              <Edit3 className="w-3.5 h-3.5 text-indigo-600" />
                                              Edit
                                            </button>
                                          )}
                                        </td>
                                      )}
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </>
                      )}
                    </section>
                  );
                })}
              </div>
            )
          ) : (
            /* ALL STAFF REGISTER VIEW (also Agent personal view) */
            <section className="surface-3d rounded-2xl overflow-hidden">
              {loading ? (
                <div className="p-10 text-center text-xs text-slate-500">Loading daily attendance register...</div>
              ) : filteredRows.length === 0 ? (
                <div className="p-12 text-center text-xs text-slate-500">
                  No employees match the current filters for {activeDate}.
                </div>
              ) : (
                <>
                  {/* Mobile Stacked Cards */}
                  <div className="lg:hidden divide-y divide-slate-200/80">
                    {data?.canMarkAny && markableInView.length > 0 && (
                      <div className="px-4 py-3 bg-slate-100 border-b border-slate-200 text-slate-700 flex items-center justify-between text-xs">
                        <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selectedEmpIds.length === markableInView.length}
                            onChange={toggleSelectAll}
                            className="w-4 h-4 rounded accent-indigo-600"
                          />
                          Select markable ({markableInView.length})
                        </label>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {selectedEmpIds.length} selected
                        </span>
                      </div>
                    )}

                    {filteredRows.map((row) => {
                      const statusMeta = getStatusMeta(row.status);
                      const isRowBusy = busyKey === row.empId;
                      return (
                        <div
                          key={row.empId}
                          className={`p-4 space-y-3 ${row.isOwnTeam ? 'bg-indigo-50/35' : 'bg-white'}`}
                        >
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="flex items-start gap-2.5 min-w-0">
                              {row.canMark && (
                                <input
                                  type="checkbox"
                                  aria-label={`Select ${row.name}`}
                                  checked={selectedEmpIds.includes(row.empId)}
                                  onChange={() => toggleSelect(row.empId)}
                                  className="mt-1 w-4 h-4 rounded accent-indigo-600 shrink-0"
                                />
                              )}
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-slate-900 truncate">{row.name}</div>
                                <div className="text-[11px] text-slate-500 font-mono">
                                  {row.empId} · {row.team || 'Unassigned'} ·{' '}
                                  <span
                                    className={`font-sans font-semibold ${
                                      row.staffCategory === 'CDO' ? 'text-teal-700' : 'text-indigo-700'
                                    }`}
                                  >
                                    {row.staffCategoryLabel ||
                                      (row.role === 'AGENT' ? 'Customer Delight Officers' : 'Ops Support')}
                                  </span>{' '}
                                  · {roleLabel(row.role)}
                                  {row.isOwnTeam ? ' · Your Team' : ''}
                                </div>
                                {row.role === 'AGENT' && (row.tlName || row.tlId) && (
                                  <div className="text-[11px] text-slate-500">
                                    Reporting TL:{' '}
                                    <span className="font-semibold text-slate-700">
                                      {row.tlName || row.tlId}
                                    </span>
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className={`font-mono text-xs font-bold ${statusMeta.textClass}`}>
                                {statusMeta.label}
                              </div>
                              {(row.checkIn || row.checkOut) && (
                                <div className="font-mono text-[11px] text-slate-500 tabular-nums mt-0.5">
                                  {row.checkIn || '—'} → {row.checkOut || '—'}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] font-medium text-slate-500">Scheduled:</span>
                              {row.rosterShift ? (
                                <span
                                  className={`shift-tile-3d inline-block px-2.5 py-1 rounded-lg border font-mono text-[11px] font-bold ${getShiftStyleClasses(row.rosterShift)}`}
                                >
                                  {row.rosterShift}
                                </span>
                              ) : (
                                <span className="text-[11px] font-mono text-slate-400">Not rostered</span>
                              )}
                            </div>
                            {row.canMark && (
                              <button
                                type="button"
                                onClick={() => openDetailModal(row)}
                                className="btn-3d-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg min-h-[34px]"
                              >
                                <Clock className="w-3 h-3 text-indigo-600" />
                                Time &amp; Note
                              </button>
                            )}
                          </div>

                          {row.note && (
                            <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-xl px-3 py-2">
                              {row.note}
                            </div>
                          )}

                          {row.canMark ? (
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-1">
                              {quickOptions.map((opt) => {
                                const isActive = row.status.toUpperCase() === opt.id.toUpperCase();
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    disabled={isRowBusy}
                                    onClick={() => handleQuickMark(row, opt.id)}
                                    className={`min-h-[38px] px-2 py-1.5 text-[11px] font-bold rounded-xl border transition-all truncate ${
                                      isActive
                                        ? opt.activeClass
                                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                                    }`}
                                    title={opt.label}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          ) : (
                            <div className="text-[11px] text-slate-400">
                              {user.role === 'TL'
                                ? 'View-only (other team)'
                                : isViewOnlyOthers
                                  ? row.markedAt
                                    ? `Marked · ${formatTimestamp(row.markedAt)}`
                                    : 'Not marked yet'
                                  : row.markedByName
                                    ? `Marked by ${row.markedByName} · ${formatTimestamp(row.markedAt)}`
                                    : 'Not marked yet'}
                            </div>
                          )}

                          {row.canMark && row.markedByName && (
                            <div className="text-[11px] text-slate-400">
                              Marked by {row.markedByName} ({row.markedByRole}) · {formatTimestamp(row.markedAt)}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Table */}
                  <div className="hidden lg:block overflow-x-auto roster-scroll">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                        <tr>
                          {data?.canMarkAny && (
                            <th className="px-3.5 py-3 w-10">
                              <input
                                type="checkbox"
                                aria-label="Select all markable staff"
                                checked={markableInView.length > 0 && selectedEmpIds.length === markableInView.length}
                                onChange={toggleSelectAll}
                                disabled={markableInView.length === 0}
                                className="rounded accent-indigo-500"
                              />
                            </th>
                          )}
                          <th className="px-3.5 py-3 font-semibold">Employee &amp; Team</th>
                          <th className="px-3.5 py-3 font-semibold">Scheduled Shift</th>
                          <th className="px-3.5 py-3 font-semibold">Status &amp; Time</th>
                          {data?.canMarkAny && <th className="px-3.5 py-3 font-semibold">Quick Mark</th>}
                          <th className="px-3.5 py-3 font-semibold">Remarks &amp; Audit</th>
                          {data?.canMarkAny && <th className="px-3.5 py-3 font-semibold text-right">Details</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredRows.map((row) => {
                          const statusMeta = getStatusMeta(row.status);
                          const isRowBusy = busyKey === row.empId;
                          return (
                            <tr
                              key={row.empId}
                              className={`transition-colors ${
                                row.isOwnTeam ? 'bg-indigo-50/35 hover:bg-indigo-50/60' : 'hover:bg-slate-50/80'
                              }`}
                            >
                              {data?.canMarkAny && (
                                <td className="px-3.5 py-3.5">
                                  {row.canMark && (
                                    <input
                                      type="checkbox"
                                      aria-label={`Select ${row.name}`}
                                      checked={selectedEmpIds.includes(row.empId)}
                                      onChange={() => toggleSelect(row.empId)}
                                      className="rounded accent-indigo-600"
                                    />
                                  )}
                                </td>
                              )}
                              <td className="px-3.5 py-3.5">
                                <div className="font-semibold text-slate-900">
                                  {row.name}{' '}
                                  <span className="font-mono font-normal text-slate-500">({row.empId})</span>
                                </div>
                                {row.designation && (
                                  <div className="text-[11px] font-medium text-slate-700">{row.designation}</div>
                                )}
                                <div className="text-[11px] text-slate-500">
                                  {row.team || 'Unassigned'} ·{' '}
                                  <span
                                    className={`font-semibold ${
                                      row.staffCategory === 'CDO' ? 'text-teal-700' : 'text-indigo-700'
                                    }`}
                                  >
                                    {row.staffCategoryLabel ||
                                      (row.role === 'AGENT' ? 'Customer Delight Officers' : 'Ops Support')}
                                  </span>{' '}
                                  · {roleLabel(row.role)}
                                  {row.isOwnTeam && (
                                    <span className="text-indigo-700 font-semibold"> · Your Team</span>
                                  )}
                                  {row.role === 'AGENT' && (row.tlName || row.tlId) && (
                                    <span>
                                      {' '}
                                      · TL:{' '}
                                      <strong className="text-slate-700 font-semibold">
                                        {row.tlName || row.tlId}
                                      </strong>
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3.5 py-3.5 whitespace-nowrap">
                                {row.rosterShift ? (
                                  <span
                                    className={`shift-tile-3d inline-block px-2.5 py-1 rounded-lg border font-mono text-[11px] font-bold ${getShiftStyleClasses(row.rosterShift)}`}
                                  >
                                    {row.rosterShift}
                                  </span>
                                ) : (
                                  <span className="font-mono text-[11px] text-slate-400">Unrostered</span>
                                )}
                              </td>
                              <td className="px-3.5 py-3.5 whitespace-nowrap">
                                <div className={`font-mono font-bold ${statusMeta.textClass}`}>
                                  {statusMeta.label}
                                </div>
                                {(row.checkIn || row.checkOut) && (
                                  <div className="font-mono text-[11px] text-slate-500 tabular-nums mt-0.5">
                                    In {row.checkIn || '—'} · Out {row.checkOut || '—'}
                                  </div>
                                )}
                              </td>
                              {data?.canMarkAny && (
                                <td className="px-3.5 py-3.5">
                                  {row.canMark ? (
                                    <div className="inline-flex items-center gap-1 flex-wrap">
                                      {quickOptions.map((opt) => {
                                        const isActive = row.status.toUpperCase() === opt.id.toUpperCase();
                                        return (
                                          <button
                                            key={opt.id}
                                            type="button"
                                            disabled={isRowBusy}
                                            title={`Mark ${opt.label}`}
                                            onClick={() => handleQuickMark(row, opt.id)}
                                            className={`px-2 py-1 text-[11px] font-bold rounded-lg border transition-all whitespace-nowrap ${
                                              isActive
                                                ? opt.activeClass
                                                : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
                                            }`}
                                          >
                                            {opt.short}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  ) : (
                                    <span className="text-[11px] text-slate-400">Other team (view-only)</span>
                                  )}
                                </td>
                              )}
                              <td className="px-3.5 py-3.5 max-w-xs">
                                {row.note ? (
                                  <div className="text-slate-700 truncate" title={row.note}>
                                    {row.note}
                                  </div>
                                ) : (
                                  <div className="text-slate-400">—</div>
                                )}
                                {row.markedByName && (
                                  <div className="text-[11px] text-slate-400 mt-0.5">
                                    {row.markedByName} ({row.markedByRole}) · {formatTimestamp(row.markedAt)}
                                  </div>
                                )}
                              </td>
                              {data?.canMarkAny && (
                                <td className="px-3.5 py-3.5 text-right whitespace-nowrap">
                                  {row.canMark && (
                                    <button
                                      type="button"
                                      onClick={() => openDetailModal(row)}
                                      className="btn-3d-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg"
                                    >
                                      <Edit3 className="w-3.5 h-3.5 text-indigo-600" />
                                      Edit
                                    </button>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          )}
        </>
      )}

      {/* Detailed Check-in / Check-out / Remarks Modal */}
      {editRow && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="surface-3d rounded-t-3xl sm:rounded-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 bg-slate-100 border-b border-slate-200 text-slate-900 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold">Mark Attendance · {editRow.name}</h3>
                <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                  {editRow.empId} · {activeDate} · Shift: {editRow.rosterShift || 'Unrostered'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditRow(null)}
                aria-label="Close modal"
                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveDetail} className="p-5 space-y-4 pb-safe">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-2">Attendance Status</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {statusOptions.map((opt) => {
                    const active = editStatus.toUpperCase() === opt.id.toUpperCase();
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setEditStatus(opt.id)}
                        className={`min-h-[40px] px-2.5 py-2 text-xs font-semibold rounded-xl border transition-all truncate ${
                          active
                            ? opt.activeClass
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                        title={`${opt.label} (${opt.short})`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="attCheckIn" className="block text-xs font-semibold text-slate-700 mb-1">
                    Check-In (HH:MM)
                  </label>
                  <input
                    id="attCheckIn"
                    type="time"
                    value={editCheckIn}
                    onChange={(e) => setEditCheckIn(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  />
                </div>
                <div>
                  <label htmlFor="attCheckOut" className="block text-xs font-semibold text-slate-700 mb-1">
                    Check-Out (HH:MM)
                  </label>
                  <input
                    id="attCheckOut"
                    type="time"
                    value={editCheckOut}
                    onChange={(e) => setEditCheckOut(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="attNote" className="block text-xs font-semibold text-slate-700 mb-1">
                  Remarks (optional)
                </label>
                <textarea
                  id="attNote"
                  rows={2}
                  maxLength={300}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="e.g. Approved WFH, late login due to power outage, half-day medical..."
                  className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setEditRow(null)}
                  className="btn-3d-secondary px-4 py-2 text-xs font-semibold rounded-xl min-h-[42px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyKey !== ''}
                  className="btn-3d-primary px-5 py-2 text-xs font-semibold rounded-xl min-h-[42px]"
                >
                  {busyKey ? 'Saving...' : 'Save Attendance'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
