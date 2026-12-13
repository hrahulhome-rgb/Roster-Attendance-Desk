import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, CheckCircle2, Clock, LayoutGrid, List, Search, Users } from 'lucide-react';
import {
  apiRequest,
  formatShortDate,
  formatTimestamp,
  getShiftStyleClasses,
  roleLabel,
  statusTextColor,
} from '../api';
import type { PublicUser, Role, RosterRecord } from '../types';

interface MyRosterDay {
  date: string;
  shift: string;
  originalShift: string;
  changed: boolean;
  label: string;
  type: string;
  sourceRosterTitle?: string;
}

interface LeadershipSchedule {
  relation: 'TEAM_LEADER' | 'WORKFORCE_PLANNER' | 'OPERATIONS_MANAGER' | 'SUPPORT_STAFF';
  empId: string;
  name: string;
  email: string;
  role: Role;
  designation: string;
  team: string;
  isDirectLead?: boolean;
  days: MyRosterDay[];
}

interface ReportingAgentSchedule {
  empId: string;
  name: string;
  email: string;
  role: Role;
  designation: string;
  team: string;
  tlId: string;
  tlName: string;
  days: MyRosterDay[];
}

interface MyRosterRequest {
  reqId: string;
  type: string;
  date: string;
  date2: string;
  reason: string;
  status: string;
  actionNote: string;
  raisedAt: string;
}

interface MyRosterResponse {
  rosters: RosterRecord[];
  roster: RosterRecord | null;
  approverName: string;
  dates?: string[];
  days: MyRosterDay[];
  requests: MyRosterRequest[];
  leadershipSchedules?: LeadershipSchedule[];
  reportingAgentsSchedules?: ReportingAgentSchedule[];
  reportingManagerInfo?: { empId: string; name: string; role: Role; team: string } | null;
}

interface MyRosterViewProps {
  user: PublicUser;
  initialRosterId?: string;
  onNotify: (msg: string, isError?: boolean) => void;
}

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function parseYmdUtc(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fmtYmdUtc(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysUtc(dt: Date, delta: number): Date {
  return new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + delta));
}

interface CalendarSlot {
  date: string;
  dayNum: number;
  weekday: string;
  shortMonth: string;
  isWeekend: boolean;
  inRoster: boolean;
  day?: MyRosterDay;
  dayRequests: MyRosterRequest[];
}

export const MyRosterView: React.FC<MyRosterViewProps> = ({ user, initialRosterId, onNotify }) => {
  const [selectedId, setSelectedId] = useState(initialRosterId || '');
  const [viewMode, setViewMode] = useState<'calendar' | 'list'>('calendar');
  const [data, setData] = useState<MyRosterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [leaderRoleFilter, setLeaderRoleFilter] = useState<'ALL' | 'MANAGER' | 'WFM' | 'TL' | 'SUPPORT_STAFF'>('ALL');
  const [leaderSearch, setLeaderSearch] = useState('');

  const load = async (rosterId?: string) => {
    setLoading(true);
    try {
      const qs = rosterId ? `?rosterId=${encodeURIComponent(rosterId)}` : '';
      const res = await apiRequest<MyRosterResponse>(`/api/my-roster${qs}`);
      setData(res);
      if (res.roster && res.roster.rosterId !== selectedId) {
        setSelectedId(res.roster.rosterId);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load your schedule.', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(initialRosterId);
  }, [initialRosterId]);

  const todayYmd = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }, []);

  const calendarMeta = useMemo(() => {
    if (!data || !data.roster) {
      return {
        slots: [] as CalendarSlot[],
        inRosterSlots: [] as CalendarSlot[],
        monthHeading: '',
        summary: { work: 0, wo: 0, off: 0, changed: 0 },
      };
    }

    const dayMap = new Map(data.days.map((d) => [d.date, d]));
    const startDt = parseYmdUtc(data.roster.startDate);
    const endDt = addDaysUtc(startDt, Math.max(0, data.roster.days - 1));

    const startDowMon = (startDt.getUTCDay() + 6) % 7;
    const endDowMon = (endDt.getUTCDay() + 6) % 7;
    const gridStart = addDaysUtc(startDt, -startDowMon);
    const gridEnd = addDaysUtc(endDt, 6 - endDowMon);

    const startYmd = fmtYmdUtc(startDt);
    const endYmd = fmtYmdUtc(endDt);

    const slots: CalendarSlot[] = [];
    let cur = gridStart;
    while (cur <= gridEnd) {
      const ymd = fmtYmdUtc(cur);
      const dow = cur.getUTCDay();
      const weekday = WEEKDAY_HEADERS[(dow + 6) % 7];
      const shortMonth = MONTH_NAMES[cur.getUTCMonth()].slice(0, 3);
      const dayRequests = data.requests.filter((r) => {
        if (r.date === ymd || r.date2 === ymd) return true;
        if (r.type === 'LEAVE' && r.date && r.date2 && ymd >= r.date && ymd <= r.date2) return true;
        return false;
      });
      slots.push({
        date: ymd,
        dayNum: cur.getUTCDate(),
        weekday,
        shortMonth,
        isWeekend: dow === 0 || dow === 6,
        inRoster: ymd >= startYmd && ymd <= endYmd,
        day: dayMap.get(ymd),
        dayRequests,
      });
      cur = addDaysUtc(cur, 1);
    }

    const startMonthLabel = `${MONTH_NAMES[startDt.getUTCMonth()]} ${startDt.getUTCFullYear()}`;
    const endMonthLabel = `${MONTH_NAMES[endDt.getUTCMonth()]} ${endDt.getUTCFullYear()}`;
    const monthHeading =
      startMonthLabel === endMonthLabel ? startMonthLabel : `${startMonthLabel} – ${endMonthLabel}`;

    const summary = data.days.reduce(
      (acc, d) => {
        const up = d.shift.toUpperCase();
        if (d.changed) acc.changed++;
        if (up === 'WO' || d.type === 'WO') acc.wo++;
        else if (up === 'L' || up === 'CO' || d.type === 'LEAVE' || d.type === 'COMP_OFF') acc.off++;
        else acc.work++;
        return acc;
      },
      { work: 0, wo: 0, off: 0, changed: 0 },
    );

    return {
      slots,
      inRosterSlots: slots.filter((s) => s.inRoster),
      monthHeading,
      summary,
    };
  }, [data]);

  if (loading) {
    return <div className="h-96 surface-3d rounded-2xl animate-pulse" />;
  }

  if (!data || !data.roster) {
    return (
      <div className="surface-3d rounded-2xl p-10 text-center">
        <Calendar className="w-7 h-7 text-indigo-500 mx-auto mb-2" />
        <h3 className="text-sm font-bold text-slate-900">No published rosters yet</h3>
        <p className="text-xs text-slate-500 mt-1">
          Published tentative and approved rosters for {user.name} ({user.empId}) will appear here.
        </p>
      </div>
    );
  }

  const isFinal = data.roster.status === 'APPROVED';

  const renderCalendarTile = (slot: CalendarSlot, showWeekdayInline: boolean) => {
    const isToday = slot.date === todayYmd;
    const day = slot.day;
    const cellBaseBg = !slot.inRoster
      ? 'bg-slate-50/75 text-slate-400'
      : slot.isWeekend
        ? 'bg-indigo-50/20'
        : 'bg-white';

    return (
      <div
        key={slot.date}
        className={`relative min-h-[124px] p-3 border border-slate-200/80 md:border-0 md:border-r md:border-b rounded-2xl md:rounded-none flex flex-col justify-between transition-all ${cellBaseBg} ${
          showWeekdayInline ? 'shadow-sm shadow-slate-900/5' : ''
        }`}
      >
        {day?.changed && (
          <span
            title={`Changed from ${day.originalShift}`}
            aria-hidden="true"
            className="absolute top-0 right-0 w-3.5 h-3.5 bg-rose-600 rounded-tr-2xl md:rounded-none"
            style={{ clipPath: 'polygon(100% 0, 0 0, 100% 100%)' }}
          />
        )}

        <div className="flex items-baseline justify-between gap-1 mb-2">
          <div className="flex items-baseline gap-1.5">
            {showWeekdayInline && (
              <span className="text-[11px] font-bold text-indigo-700">{slot.weekday}</span>
            )}
            <span
              className={`font-mono text-xs tabular-nums ${
                isToday
                  ? 'font-bold text-indigo-700'
                  : slot.inRoster
                    ? 'font-bold text-slate-900'
                    : 'text-slate-400'
              }`}
            >
              {String(slot.dayNum).padStart(2, '0')} {slot.shortMonth}
            </span>
          </div>
          {isToday && <span className="text-[10px] font-bold text-indigo-700">Today</span>}
        </div>

        {day ? (
          <div className="flex-1 flex flex-col justify-between gap-2">
            <div className={`shift-tile-3d rounded-xl px-2.5 py-2 border ${getShiftStyleClasses(day.shift)}`}>
              <div className="font-mono text-xs font-bold tabular-nums leading-tight">{day.shift}</div>
              <div className="text-[11px] opacity-85 mt-0.5 truncate">{day.label}</div>
            </div>

            <div className="space-y-0.5 text-[11px] leading-snug">
              {day.changed && (
                <div className="text-rose-700 font-semibold">
                  Was <span className="font-mono">{day.originalShift}</span>
                </div>
              )}
              {slot.dayRequests.map((req) => (
                <div
                  key={req.reqId}
                  className={`truncate font-mono text-[10px] font-semibold ${statusTextColor(req.status)}`}
                  title={`${req.reqId}: ${req.type} (${req.status}) — ${req.reason}`}
                >
                  {req.type} · {req.status.replace('_', ' ')}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center text-[11px] text-slate-400">
            {slot.inRoster ? 'Not scheduled' : ''}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Soft Light-Gray 3D Hero Status Banner */}
      <div className="surface-3d-light-panel rounded-2xl p-4 sm:p-6 text-slate-900 flex flex-col lg:flex-row lg:items-center justify-between gap-4 relative overflow-hidden">
        <div className="relative z-10 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            {isFinal ? (
              <span className="inline-flex items-center gap-1.5 text-teal-700">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Final Approved Roster
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-amber-700">
                <Clock className="w-4 h-4 shrink-0" />
                Tentative ({data.roster.status.replace('_', ' ')})
              </span>
            )}
            {isFinal && data.approverName && (
              <>
                <span className="text-slate-400" aria-hidden="true">·</span>
                <span className="font-normal text-slate-600">
                  Approved by {data.approverName} on {formatTimestamp(data.roster.approvedAt)}
                </span>
              </>
            )}
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-slate-900 mt-1.5 truncate">{data.roster.title}</h2>
          <p className="text-xs text-slate-600 mt-0.5 break-words">
            {user.name} · <span className="font-semibold text-slate-800">{user.designation || roleLabel(user.role)}</span> ·{' '}
            <span className="font-mono text-slate-700 font-semibold break-all">{user.empId}</span> · {user.team}
          </p>
        </div>

        <div className="relative z-10 w-full lg:w-auto shrink-0">
          <label htmlFor="myRosterPicker" className="block text-[11px] font-medium text-slate-600 mb-1">
            Select Roster Period
          </label>
          <select
            id="myRosterPicker"
            value={data.roster.rosterId}
            onChange={(e) => {
              setSelectedId(e.target.value);
              load(e.target.value);
            }}
            className="w-full lg:min-w-[260px] max-w-full min-h-[44px] px-3.5 py-2 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-xl shadow-xs focus:outline-none focus:ring-2 focus:ring-indigo-400"
          >
            {data.rosters.map((r) => (
              <option key={r.rosterId} value={r.rosterId}>
                {r.title} ({r.status === 'APPROVED' ? 'Final' : 'Tentative'})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Calendar Grid / List Card */}
      <section className="surface-3d rounded-2xl overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-bold text-slate-900">
              {calendarMeta.monthHeading || 'Your Schedule'}
            </h3>
            <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2 font-mono tabular-nums">
              <span className="text-indigo-700 font-semibold">{calendarMeta.summary.work} work</span>
              <span aria-hidden="true">·</span>
              <span>{calendarMeta.summary.wo} week off</span>
              <span aria-hidden="true">·</span>
              <span>{calendarMeta.summary.off} leave/CO</span>
              {calendarMeta.summary.changed > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-rose-700 font-semibold">{calendarMeta.summary.changed} changed</span>
                </>
              )}
            </div>
          </div>

          <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl border border-slate-200/70">
            <button
              type="button"
              onClick={() => setViewMode('calendar')}
              className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap shrink-0 ${
                viewMode === 'calendar'
                  ? 'bg-white text-indigo-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Calendar Grid
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap shrink-0 ${
                viewMode === 'list'
                  ? 'bg-white text-indigo-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              List
            </button>
          </div>
        </div>

        {data.days.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            You do not have assigned shifts on this roster period.
          </div>
        ) : viewMode === 'calendar' ? (
          <>
            {/* Mobile & Small Tablet: Crisp 2-col / 3-col Calendar Tile Grid (zero awkward overflow) */}
            <div className="md:hidden p-3.5 grid grid-cols-2 sm:grid-cols-3 gap-2.5 bg-slate-50/50">
              {calendarMeta.inRosterSlots.map((slot) => renderCalendarTile(slot, true))}
            </div>

            {/* Desktop & Tablet (md+): Classic 7-column Mon–Sun Calendar Grid with safe horizontal scroll on tight widths */}
            <div className="hidden md:block overflow-x-auto roster-scroll">
              <div className="min-w-[760px]">
                <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50/90">
                  {WEEKDAY_HEADERS.map((wd, idx) => (
                    <div
                      key={wd}
                      className={`px-3 py-2.5 text-xs font-bold text-center border-r border-slate-200 last:border-r-0 ${
                        idx >= 5 ? 'text-indigo-800/75 bg-indigo-50/40' : 'text-slate-800'
                      }`}
                    >
                      {wd}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-7">
                  {calendarMeta.slots.map((slot) => renderCalendarTile(slot, false))}
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="divide-y divide-slate-100">
            {data.days.map((day) => {
              const { dayLabel, weekday } = formatShortDate(day.date);
              return (
                <div
                  key={day.date}
                  className={`px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs ${
                    day.changed ? 'bg-amber-50/40' : ''
                  }`}
                >
                  <div className="flex items-center gap-3 sm:gap-4 min-w-[165px]">
                    <span className="font-mono font-bold text-slate-900 tabular-nums">{day.date}</span>
                    <span className="text-slate-600">
                      {weekday}, {dayLabel}
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    <span
                      className={`shift-tile-3d px-3 py-1.5 rounded-lg font-mono text-xs tabular-nums border ${getShiftStyleClasses(day.shift)}`}
                    >
                      {day.shift}
                    </span>
                    <span className="text-slate-700 font-medium">{day.label}</span>
                  </div>

                  <div className="text-right">
                    {day.changed ? (
                      <span className="text-rose-700 font-semibold">
                        Changed from <span className="font-mono">{day.originalShift}</span>
                      </span>
                    ) : (
                      <span className="text-slate-400">Unchanged</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Leadership & WFM Roster (All TLs, Workforce Planners & Ops Managers for Agents; WFM & Leadership for TLs/Managers) */}
      {data.leadershipSchedules && data.leadershipSchedules.length > 0 && (() => {
        const allLeaders = data.leadershipSchedules;
        const availableRoles = Array.from(new Set(allLeaders.map((l) => l.role)));
        const q = leaderSearch.trim().toLowerCase();
        const filteredLeaders = allLeaders.filter((l) => {
          if (leaderRoleFilter !== 'ALL' && l.role !== leaderRoleFilter) return false;
          if (
            q &&
            !`${l.name} ${l.empId} ${l.designation} ${l.team} ${roleLabel(l.role)}`
              .toLowerCase()
              .includes(q)
          ) {
            return false;
          }
          return true;
        });

        const sectionTitle =
          user.role === 'SUPPORT_STAFF'
            ? 'Support Staff, Team Leads, WFM & Managers Roster'
            : user.role === 'AGENT'
              ? 'Operations Managers, Workforce Planners (WFM), Team Leads & Support Staff Roster'
              : user.role === 'TL'
                ? 'Workforce Planners (WFM), Operations Managers & Support Staff Roster'
                : user.role === 'MANAGER'
                  ? 'Workforce Planners (WFM), Team Leads & Support Staff Roster'
                  : 'Support Staff, Leadership & WFM Roster';

        const sectionSubtitle =
          user.role === 'SUPPORT_STAFF'
            ? 'Live Support Staff and leadership shifts across the selected roster period'
            : user.role === 'AGENT'
              ? 'Live schedules for all Team Leads, Support Staff, Workforce Planners, and Operations Managers'
              : 'Live Support Staff, WFM, and leadership schedules across the selected roster period';

        const roleAccent = (r: Role) => {
          if (r === 'MANAGER') return 'text-blue-800';
          if (r === 'WFM') return 'text-teal-800';
          if (r === 'SUPPORT_STAFF') return 'text-emerald-700';
          return 'text-indigo-700';
        };

        return (
          <section className="surface-3d rounded-2xl overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-100/70">
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                <Users className="w-4 h-4 text-slate-600 shrink-0 mt-0.5 sm:mt-0" />
                <div className="min-w-0">
                  <h3 className="text-sm sm:text-base font-bold text-slate-900">{sectionTitle}</h3>
                  <p className="text-[11px] text-slate-500">{sectionSubtitle}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 min-w-0">
                {availableRoles.length > 1 && (
                  <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-xl border border-slate-300/60 overflow-x-auto max-w-full">
                    <button
                      type="button"
                      onClick={() => setLeaderRoleFilter('ALL')}
                      className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap ${
                        leaderRoleFilter === 'ALL'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      All ({allLeaders.length})
                    </button>
                    {(['MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF'] as const)
                      .filter((r) => availableRoles.includes(r))
                      .map((r) => {
                        const cnt = allLeaders.filter((l) => l.role === r).length;
                        const label =
                          r === 'MANAGER'
                            ? 'Ops Mgr'
                            : r === 'WFM'
                              ? 'WFM'
                              : r === 'SUPPORT_STAFF'
                                ? 'Support Staff'
                                : 'Team Lead';
                        return (
                          <button
                            key={r}
                            type="button"
                            onClick={() => setLeaderRoleFilter(r)}
                            className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap ${
                              leaderRoleFilter === r
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {label} ({cnt})
                          </button>
                        );
                      })}
                  </div>
                )}

                <div className="relative w-full sm:w-52">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={leaderSearch}
                    onChange={(e) => setLeaderSearch(e.target.value)}
                    placeholder="Filter name, designation..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-xl bg-white min-h-[36px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>
            </div>

            {filteredLeaders.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 bg-white">
                No matching Support Staff, Team Leads, Workforce Planners, or Operations Managers found.
              </div>
            ) : (
              <>
                {/* Mobile Stacked Cards */}
                <div className="md:hidden divide-y divide-slate-200/80 bg-white">
                  {filteredLeaders.map((leader) => (
                    <div key={`${leader.relation}-${leader.empId}`} className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className={`text-[11px] font-bold ${roleAccent(leader.role)}`}>
                            {roleLabel(leader.role)}
                            {leader.isDirectLead && (
                              <span className="text-teal-700 font-semibold">
                                {' '}· {leader.role === 'TL' ? 'Your Team Lead' : 'Your Ops Manager'}
                              </span>
                            )}
                          </div>
                          <div className="text-sm font-bold text-slate-900 truncate">
                            {leader.name}{' '}
                            <span className="font-mono text-xs font-normal text-slate-500">({leader.empId})</span>
                          </div>
                          <div className="text-xs font-medium text-slate-700 truncate">
                            {leader.designation || roleLabel(leader.role)}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {leader.team}
                            {leader.email ? ` · ${leader.email}` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {leader.days.map((d) => {
                          const { dayLabel, weekday } = formatShortDate(d.date);
                          return (
                            <div
                              key={d.date}
                              className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-2.5 space-y-1"
                            >
                              <div className="text-[10px] font-mono font-semibold text-slate-600">
                                {weekday} · {dayLabel}
                              </div>
                              {d.shift ? (
                                <div
                                  className={`rounded-lg px-2 py-1 border font-mono text-[11px] text-center tabular-nums ${getShiftStyleClasses(d.shift)}`}
                                >
                                  {d.shift}
                                </div>
                              ) : (
                                <div className="text-[11px] text-slate-400 text-center py-1">Not scheduled</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Matrix */}
                <div className="hidden md:block overflow-x-auto roster-scroll bg-white">
                  <table className="border-separate border-spacing-0 w-max min-w-full text-xs">
                    <thead>
                      <tr>
                        <th className="sticky left-0 z-20 bg-slate-100 text-slate-800 border-b border-r border-slate-200 px-5 py-3 text-left font-semibold min-w-[260px]">
                          Name, Designation &amp; Role
                        </th>
                        {(data.dates || allLeaders[0]?.days.map((d) => d.date) || []).map((dt) => {
                          const { dayLabel, weekday } = formatShortDate(dt);
                          const isWeekend = weekday === 'Sat' || weekday === 'Sun';
                          return (
                            <th
                              key={dt}
                              className={`border-b border-r border-slate-200 px-3 py-2.5 text-center min-w-[104px] ${
                                isWeekend ? 'bg-slate-200/75 text-slate-800' : 'bg-slate-100 text-slate-800'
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
                      {filteredLeaders.map((leader) => (
                        <tr key={`${leader.relation}-${leader.empId}`} className="group">
                          <td className="sticky left-0 z-10 bg-white group-hover:bg-slate-50 border-b border-r border-slate-200 px-4 py-3 max-w-[260px]">
                            <div className={`text-[10px] font-bold truncate ${roleAccent(leader.role)}`}>
                              {roleLabel(leader.role)}
                              {leader.isDirectLead && (
                                <span className="text-teal-700 font-semibold">
                                  {' '}· {leader.role === 'TL' ? 'Your Team Lead' : 'Your Ops Manager'}
                                </span>
                              )}
                            </div>
                            <div className="font-bold text-slate-900 mt-0.5 truncate" title={`${leader.name} (${leader.empId})`}>
                              {leader.name}{' '}
                              <span className="font-mono text-[11px] font-normal text-slate-500">({leader.empId})</span>
                            </div>
                            <div className="text-[11px] font-medium text-slate-700 truncate">
                              {leader.designation || roleLabel(leader.role)}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate">
                              {leader.team}
                              {leader.email ? ` · ${leader.email}` : ''}
                            </div>
                          </td>
                          {leader.days.map((d) => (
                            <td
                              key={d.date}
                              title={
                                d.shift
                                  ? `${d.shift} (${d.label})${d.sourceRosterTitle ? ` · ${d.sourceRosterTitle}` : ''}`
                                  : 'Not scheduled for this date'
                              }
                              className={`border-b border-r border-slate-200/90 px-2.5 py-2.5 text-center font-mono text-[11px] tabular-nums ${
                                d.shift ? getShiftStyleClasses(d.shift) : 'bg-slate-50/70 text-slate-400'
                              }`}
                            >
                              <div>{d.shift || '—'}</div>
                              {d.shift && <div className="text-[10px] font-sans opacity-80 truncate">{d.label}</div>}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        );
      })()}

      {/* Reporting Manager's Agents Schedule (Support Staff role only) */}
      {user.role === 'SUPPORT_STAFF' && (() => {
        const agents = data.reportingAgentsSchedules || [];
        const mgr = data.reportingManagerInfo;
        const datesList = data.dates || agents[0]?.days.map((d) => d.date) || [];

        return (
          <section className="surface-3d rounded-2xl overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-teal-50/55">
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                <Users className="w-4 h-4 text-teal-700 shrink-0 mt-0.5 sm:mt-0" />
                <div className="min-w-0">
                  <h3 className="text-sm sm:text-base font-bold text-slate-900">
                    Reporting Manager&apos;s Agents Shift Schedule ({agents.length})
                  </h3>
                  <p className="text-[11px] text-slate-600">
                    {mgr
                      ? `Agents mapped under ${mgr.name} (${mgr.empId} · ${roleLabel(mgr.role)}) across the selected roster period`
                      : 'No reporting manager is currently assigned to your account. Ask Super Admin to set your Reporting Manager ID.'}
                  </p>
                </div>
              </div>
            </div>

            {agents.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 bg-white">
                No active agents found under your reporting manager for this period.
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-200/80 bg-white">
                  {agents.map((ag) => (
                    <div key={ag.empId} className="p-4 space-y-3">
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-slate-900 truncate">
                          {ag.name}{' '}
                          <span className="font-mono text-xs font-normal text-slate-500">({ag.empId})</span>
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {ag.team}
                          {ag.tlName ? ` · TL: ${ag.tlName}` : ''}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {ag.days.map((d) => {
                          const { dayLabel, weekday } = formatShortDate(d.date);
                          return (
                            <div
                              key={d.date}
                              className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-2.5 space-y-1"
                            >
                              <div className="text-[10px] font-mono font-semibold text-slate-600">
                                {weekday} · {dayLabel}
                              </div>
                              {d.shift ? (
                                <div
                                  className={`rounded-lg px-2 py-1 border font-mono text-[11px] text-center tabular-nums ${getShiftStyleClasses(d.shift)}`}
                                >
                                  {d.shift}
                                </div>
                              ) : (
                                <div className="text-[11px] text-slate-400 text-center py-1">Not scheduled</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto roster-scroll bg-white">
                  <table className="border-separate border-spacing-0 w-max min-w-full text-xs">
                    <thead>
                      <tr>
                        <th className="sticky left-0 z-20 bg-slate-100 text-slate-800 border-b border-r border-slate-200 px-5 py-3 text-left font-semibold min-w-[240px]">
                          Agent &amp; Reporting TL
                        </th>
                        {datesList.map((dt) => {
                          const { dayLabel, weekday } = formatShortDate(dt);
                          const isWeekend = weekday === 'Sat' || weekday === 'Sun';
                          return (
                            <th
                              key={dt}
                              className={`border-b border-r border-slate-200 px-3 py-2.5 text-center min-w-[104px] ${
                                isWeekend ? 'bg-slate-200/75 text-slate-800' : 'bg-slate-100 text-slate-800'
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
                      {agents.map((ag) => (
                        <tr key={ag.empId} className="group">
                          <td className="sticky left-0 z-10 bg-white group-hover:bg-slate-50 border-b border-r border-slate-200 px-4 py-3 max-w-[240px]">
                            <div className="font-bold text-slate-900 truncate" title={`${ag.name} (${ag.empId})`}>
                              {ag.name}{' '}
                              <span className="font-mono text-[11px] font-normal text-slate-500">({ag.empId})</span>
                            </div>
                            <div className="text-[11px] text-slate-600 truncate">{ag.team}</div>
                            {ag.tlName && (
                              <div className="text-[10px] text-slate-500 truncate">
                                TL: {ag.tlName} ({ag.tlId})
                              </div>
                            )}
                          </td>
                          {ag.days.map((d) => (
                            <td
                              key={d.date}
                              title={
                                d.shift
                                  ? `${d.shift} (${d.label})${d.sourceRosterTitle ? ` · ${d.sourceRosterTitle}` : ''}`
                                  : 'Not scheduled for this date'
                              }
                              className={`border-b border-r border-slate-200/90 px-2.5 py-2.5 text-center font-mono text-[11px] tabular-nums ${
                                d.shift ? getShiftStyleClasses(d.shift) : 'bg-slate-50/70 text-slate-400'
                              }`}
                            >
                              <div>{d.shift || '—'}</div>
                              {d.shift && <div className="text-[10px] font-sans opacity-80 truncate">{d.label}</div>}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        );
      })()}

      {/* Read-only Change Requests */}
      <section className="surface-3d rounded-2xl overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200/80">
          <h3 className="text-sm sm:text-base font-bold text-slate-900">Change Requests for You (Read-Only)</h3>
        </div>
        {data.requests.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No change requests have been raised for you on this roster.</div>
        ) : (
          <>
            {/* Mobile stacked cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {data.requests.map((r) => (
                <div key={r.reqId} className="p-4 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-slate-900">{r.reqId}</span>
                    <span className={`font-mono font-bold ${statusTextColor(r.status)}`}>
                      {r.status.replace('_', ' ')}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-indigo-700 font-semibold">
                    {r.type} · {r.date}
                    {r.date2 ? ` → ${r.date2}` : ''}
                  </div>
                  <div className="text-slate-700">{r.reason}</div>
                  {r.actionNote && <div className="text-[11px] text-slate-500">Note: {r.actionNote}</div>}
                </div>
              ))}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Request ID</th>
                    <th className="px-4 py-3 font-semibold">Type</th>
                    <th className="px-4 py-3 font-semibold">Date(s)</th>
                    <th className="px-4 py-3 font-semibold">Reason</th>
                    <th className="px-5 py-3 font-semibold">Status & Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.requests.map((r) => (
                    <tr key={r.reqId} className="hover:bg-indigo-50/25">
                      <td className="px-5 py-3 font-mono font-semibold text-slate-900">{r.reqId}</td>
                      <td className="px-4 py-3 font-mono text-indigo-800 font-medium">{r.type}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-700">
                        {r.date}
                        {r.date2 ? ` → ${r.date2}` : ''}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{r.reason}</td>
                      <td className="px-5 py-3">
                        <span className={`font-mono font-bold ${statusTextColor(r.status)}`}>
                          {r.status.replace('_', ' ')}
                        </span>
                        {r.actionNote && <div className="text-[11px] text-slate-500 mt-0.5">{r.actionNote}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
};
