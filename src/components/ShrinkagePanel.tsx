import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  Download,
  Headphones,
  Layers,
  ShieldCheck,
  TrendingDown,
} from 'lucide-react';
import { apiRequest, downloadTextFile, getShiftStyleClasses } from '../api';
import type {
  DayShrinkageRow,
  ShrinkageMetrics,
  ShrinkageReportResponse,
  StaffCategory,
} from '../types';

interface ShrinkagePanelProps {
  anchorDate: string;
  initialTeam?: string;
  initialCategory?: StaffCategory;
  onJumpToDate: (date: string, shiftCode?: string, staffCategory?: StaffCategory) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function formatShortDay(ymd: string): { weekday: string; dayMonth: string } {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' }).format(dt);
  const dayMonth = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(dt);
  return { weekday, dayMonth };
}

function getShrinkageTone(pct: number): { text: string; bar: string; label: string } {
  if (pct >= 20) {
    return { text: 'text-rose-700', bar: 'bg-gradient-to-r from-rose-500 to-rose-600', label: 'High' };
  }
  if (pct >= 10) {
    return { text: 'text-amber-700', bar: 'bg-gradient-to-r from-amber-500 to-orange-500', label: 'Watch' };
  }
  return { text: 'text-teal-700', bar: 'bg-gradient-to-r from-teal-500 to-emerald-500', label: 'Healthy' };
}

export const ShrinkagePanel: React.FC<ShrinkagePanelProps> = ({
  anchorDate,
  initialTeam = '',
  initialCategory = 'CDO',
  onJumpToDate,
  onNotify,
}) => {
  const [staffCategory, setStaffCategory] = useState<StaffCategory>(initialCategory);
  const [endDate, setEndDate] = useState(anchorDate || '');
  const [startDate, setStartDate] = useState(anchorDate ? shiftDateYmd(anchorDate, -6) : '');
  const [preset, setPreset] = useState<'DAY' | '7D' | '14D' | '30D' | 'CUSTOM'>('7D');
  const [teamFilter, setTeamFilter] = useState(initialTeam);
  const [shiftFilter, setShiftFilter] = useState('');
  const [report, setReport] = useState<ShrinkageReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (anchorDate && !endDate) {
      setEndDate(anchorDate);
      setStartDate(shiftDateYmd(anchorDate, -6));
    }
  }, [anchorDate, endDate]);

  useEffect(() => {
    setTeamFilter(initialTeam);
  }, [initialTeam]);

  useEffect(() => {
    setStaffCategory(initialCategory);
  }, [initialCategory]);

  const loadShrinkage = useCallback(async () => {
    if (!startDate || !endDate) return;
    if (startDate > endDate) {
      onNotify('Start date cannot be after end date.', true);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams({ startDate, endDate, category: staffCategory });
      if (teamFilter) qs.set('team', teamFilter);
      if (shiftFilter) qs.set('shift', shiftFilter);
      const res = await apiRequest<ShrinkageReportResponse>(`/api/attendance/shrinkage?${qs.toString()}`);
      setReport(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load shrinkage analytics.', true);
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, teamFilter, shiftFilter, staffCategory, onNotify]);

  useEffect(() => {
    loadShrinkage();
  }, [loadShrinkage]);

  const applyPreset = (nextPreset: 'DAY' | '7D' | '14D' | '30D') => {
    const baseEnd = anchorDate || report?.today || endDate;
    if (!baseEnd) return;
    setPreset(nextPreset);
    setEndDate(baseEnd);
    if (nextPreset === 'DAY') setStartDate(baseEnd);
    else if (nextPreset === '7D') setStartDate(shiftDateYmd(baseEnd, -6));
    else if (nextPreset === '14D') setStartDate(shiftDateYmd(baseEnd, -13));
    else setStartDate(shiftDateYmd(baseEnd, -29));
  };

  const handleExportShrinkage = async () => {
    if (!startDate || !endDate) return;
    try {
      const qs = new URLSearchParams({ startDate, endDate, category: staffCategory });
      if (teamFilter) qs.set('team', teamFilter);
      if (shiftFilter) qs.set('shift', shiftFilter);
      const res = await apiRequest<{ filename: string; csv: string }>(
        `/api/attendance/shrinkage/export?${qs.toString()}`,
      );
      downloadTextFile(res.filename, res.csv);
      onNotify(`Exported ${res.filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to export shrinkage CSV.', true);
    }
  };

  const toggleDayExpand = (date: string) => {
    setExpandedDays((prev) => ({ ...prev, [date]: !prev[date] }));
  };

  const overall: ShrinkageMetrics | undefined = report?.overall;
  const overallTone = getShrinkageTone(overall?.shrinkagePct || 0);
  const categoryLabel =
    staffCategory === 'CDO' ? 'Customer Delight Officers' : 'Ops Support';

  return (
    <div className="space-y-5">
      {/* Separate Shrinkage View Switcher: Customer Delight Officers vs Ops Support */}
      <section className="surface-3d rounded-2xl p-3 sm:p-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 flex-1">
            <button
              type="button"
              onClick={() => {
                if (staffCategory !== 'CDO') {
                  setShiftFilter('');
                  setStaffCategory('CDO');
                }
              }}
              className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-all ${
                staffCategory === 'CDO'
                  ? 'bg-gradient-to-b from-slate-700 to-slate-800 text-white border-slate-800 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-300/80 hover:bg-slate-50'
              }`}
            >
              <Headphones
                className={`w-4 h-4 shrink-0 ${staffCategory === 'CDO' ? 'text-teal-300' : 'text-teal-700'}`}
              />
              <div className="min-w-0">
                <div className="text-xs font-bold leading-tight">Customer Delight Officers</div>
                <div
                  className={`text-[11px] mt-0.5 ${
                    staffCategory === 'CDO' ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  All Agents shrinkage &amp; attainment
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                if (staffCategory !== 'OPS_SUPPORT') {
                  setShiftFilter('');
                  setStaffCategory('OPS_SUPPORT');
                }
              }}
              className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-all ${
                staffCategory === 'OPS_SUPPORT'
                  ? 'bg-gradient-to-b from-slate-700 to-slate-800 text-white border-slate-800 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-300/80 hover:bg-slate-50'
              }`}
            >
              <ShieldCheck
                className={`w-4 h-4 shrink-0 ${
                  staffCategory === 'OPS_SUPPORT' ? 'text-indigo-300' : 'text-indigo-700'
                }`}
              />
              <div className="min-w-0">
                <div className="text-xs font-bold leading-tight">Ops Support</div>
                <div
                  className={`text-[11px] mt-0.5 ${
                    staffCategory === 'OPS_SUPPORT' ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  TLs, Support Staff, WFM &amp; Managers shrinkage
                </div>
              </div>
            </button>
          </div>
        </div>
      </section>

      {/* Range & Filter Controls */}
      <section className="surface-3d rounded-2xl p-4 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              { id: 'DAY', label: 'Selected Day' },
              { id: '7D', label: '7 Days' },
              { id: '14D', label: '14 Days' },
              { id: '30D', label: '30 Days' },
            ] as const).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p.id)}
                className={`px-3 py-2 text-xs font-semibold rounded-xl min-h-[38px] transition-all whitespace-nowrap ${
                  preset === p.id
                    ? 'btn-3d-primary'
                    : 'btn-3d-secondary text-slate-700'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap items-center gap-1.5 bg-slate-50 border border-slate-300/80 rounded-xl px-2.5 py-1.5 min-h-[40px] max-w-full">
              <CalendarRange className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <input
                type="date"
                aria-label="Shrinkage start date"
                value={startDate}
                onChange={(e) => {
                  setPreset('CUSTOM');
                  setStartDate(e.target.value);
                }}
                className="bg-transparent font-mono text-xs font-semibold text-slate-800 focus:outline-none min-w-0"
              />
              <span className="text-slate-400 text-xs">to</span>
              <input
                type="date"
                aria-label="Shrinkage end date"
                value={endDate}
                onChange={(e) => {
                  setPreset('CUSTOM');
                  setEndDate(e.target.value);
                }}
                className="bg-transparent font-mono text-xs font-semibold text-slate-800 focus:outline-none min-w-0"
              />
            </div>

            <select
              aria-label="Filter shrinkage by team"
              value={teamFilter}
              onChange={(e) => setTeamFilter(e.target.value)}
              className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white min-h-[40px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="">All Teams</option>
              {(report?.teams || []).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter shrinkage by shift"
              value={shiftFilter}
              onChange={(e) => setShiftFilter(e.target.value)}
              className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white min-h-[40px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="">All Work Shifts</option>
              {(report?.shifts || []).map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} · {s.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleExportShrinkage}
              className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px] whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-indigo-600" />
              Export Shrinkage CSV
            </button>
          </div>
        </div>
      </section>

      {/* Overall Shrinkage KPI Strip */}
      {overall && (
        <section className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 sm:gap-4">
          <div className="kpi-3d rounded-2xl p-4 relative overflow-hidden min-w-0">
            <div className={`absolute top-0 left-0 right-0 h-1 ${overallTone.bar}`} />
            <div className="text-[11px] font-semibold text-slate-500">
              {categoryLabel} Shrinkage
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className={`text-2xl font-bold font-mono tabular-nums ${overallTone.text}`}>
                {overall.shrinkagePct.toFixed(1)}%
              </span>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                {overall.totalShrinkageFte} FTE
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              {overall.scheduled} scheduled work shifts
            </div>
          </div>

          <div className="kpi-3d rounded-2xl p-4 relative overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-rose-500 to-orange-500" />
            <div className="text-[11px] font-semibold text-slate-500">Unplanned Shrinkage</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold font-mono tabular-nums text-rose-700">
                {overall.unplannedShrinkagePct.toFixed(1)}%
              </span>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                {overall.unplannedShrinkageFte} FTE
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
              {overall.absent} Absent · {overall.halfDay} Half Day
            </div>
          </div>

          <div className="kpi-3d rounded-2xl p-4 relative overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-violet-500 to-rose-400" />
            <div className="text-[11px] font-semibold text-slate-500">Leave / Planned Off</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold font-mono tabular-nums text-violet-700">
                {overall.plannedShrinkagePct.toFixed(1)}%
              </span>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                {overall.plannedShrinkageFte} FTE
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
              {overall.leave} Leave · {overall.adHocOff} Ad-hoc Off
            </div>
          </div>

          <div className="kpi-3d rounded-2xl p-4 relative overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-teal-500 to-emerald-500" />
            <div className="text-[11px] font-semibold text-slate-500">Floor Attainment</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold font-mono tabular-nums text-teal-700">
                {overall.attainmentPct.toFixed(1)}%
              </span>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                {overall.effectivePresent} FTE
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
              {overall.present + overall.wfh} P/WFH · {overall.late} Late
            </div>
          </div>

          <div className="kpi-3d rounded-2xl p-4 relative overflow-hidden sm:col-span-2 md:col-span-1 min-w-0">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-slate-500 to-indigo-500" />
            <div className="text-[11px] font-semibold text-slate-500">Pending Marking</div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-800">
              {overall.unmarked}
            </div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums truncate">
              {overall.marked}/{overall.scheduled} marked ({report?.daysCount || 0}d)
            </div>
          </div>
        </section>
      )}

      {loading ? (
        <div className="surface-3d rounded-2xl p-10 text-center text-xs text-slate-500">
          Calculating shift-wise and day-wise shrinkage...
        </div>
      ) : !report ? null : (
        <>
          {/* 1. SHIFT-WISE SHRINKAGE */}
          <section className="surface-3d rounded-2xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-100/95 border-b border-slate-200/90 text-slate-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <Layers className="w-4 h-4 text-teal-700 shrink-0" />
                <div>
                  <h3 className="text-sm font-bold tracking-tight">
                    Shift-Wise Shrinkage · {categoryLabel}
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {report.startDate === report.endDate
                      ? report.startDate
                      : `${report.startDate} → ${report.endDate} (${report.daysCount} days)`}
                    {teamFilter ? ` · ${teamFilter}` : ' · All Teams'}
                  </p>
                </div>
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                Shrinkage = (Absent + Leave + 0.5×Half Day + Ad-hoc Off) ÷ Scheduled
              </div>
            </div>

            {report.byShift.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No scheduled work shifts found for the selected filters.
              </div>
            ) : (
              <>
                {/* Mobile Cards */}
                <div className="lg:hidden divide-y divide-slate-200/80">
                  {report.byShift.map((sh) => {
                    const tone = getShrinkageTone(sh.shrinkagePct);
                    return (
                      <div key={sh.shiftCode} className="p-4 space-y-2.5 bg-white">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`shift-tile-3d inline-block px-2.5 py-1 rounded-lg border font-mono text-[11px] font-bold shrink-0 ${
                                sh.shiftCode === 'UNROSTERED'
                                  ? 'bg-slate-100 text-slate-700 border-slate-300'
                                  : getShiftStyleClasses(sh.shiftCode)
                              }`}
                            >
                              {sh.shiftCode}
                            </span>
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-slate-900 truncate">{sh.shiftLabel}</div>
                              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                                {sh.scheduled} scheduled · {sh.unmarked} unmarked
                              </div>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className={`text-base font-bold font-mono tabular-nums ${tone.text}`}>
                              {sh.shrinkagePct.toFixed(1)}%
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 tabular-nums">
                              {sh.attainmentPct.toFixed(1)}% attain.
                            </div>
                          </div>
                        </div>

                        <div className="h-2 rounded-full bg-slate-100 overflow-hidden flex">
                          <div
                            className="bg-rose-500 h-full"
                            style={{ width: `${Math.min(100, sh.unplannedShrinkagePct)}%` }}
                            title={`Unplanned ${sh.unplannedShrinkagePct}%`}
                          />
                          <div
                            className="bg-violet-500 h-full"
                            style={{ width: `${Math.min(100 - sh.unplannedShrinkagePct, sh.plannedShrinkagePct)}%` }}
                            title={`Leave / Planned ${sh.plannedShrinkagePct}%`}
                          />
                        </div>

                        <div className="grid grid-cols-4 gap-1.5 text-[11px] font-mono tabular-nums bg-slate-50 rounded-xl p-2 border border-slate-200/70">
                          <div>
                            <div className="text-slate-400 text-[10px]">Present</div>
                            <div className="font-bold text-teal-700">{sh.present + sh.wfh + sh.late}</div>
                          </div>
                          <div>
                            <div className="text-slate-400 text-[10px]">Half Day</div>
                            <div className="font-bold text-orange-700">{sh.halfDay}</div>
                          </div>
                          <div>
                            <div className="text-slate-400 text-[10px]">Absent</div>
                            <div className="font-bold text-rose-700">{sh.absent}</div>
                          </div>
                          <div>
                            <div className="text-slate-400 text-[10px]">Leave/Off</div>
                            <div className="font-bold text-violet-700">{sh.leave + sh.adHocOff}</div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Table */}
                <div className="hidden lg:block overflow-x-auto roster-scroll">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-100/90 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Shift</th>
                        <th className="px-3 py-3 font-semibold text-right">Scheduled</th>
                        <th className="px-3 py-3 font-semibold text-right">Present+WFH</th>
                        <th className="px-3 py-3 font-semibold text-right">Late</th>
                        <th className="px-3 py-3 font-semibold text-right">Half Day</th>
                        <th className="px-3 py-3 font-semibold text-right">Absent</th>
                        <th className="px-3 py-3 font-semibold text-right">Leave/Off</th>
                        <th className="px-3 py-3 font-semibold text-right">Unmarked</th>
                        <th className="px-3 py-3 font-semibold text-right">Unplanned %</th>
                        <th className="px-4 py-3 font-semibold w-52">Total Shrinkage %</th>
                        <th className="px-3 py-3 font-semibold text-right">Attainment</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                      {report.byShift.map((sh) => {
                        const tone = getShrinkageTone(sh.shrinkagePct);
                        return (
                          <tr key={sh.shiftCode} className="hover:bg-slate-50/80 transition-colors">
                            <td className="px-4 py-3 font-sans">
                              <div className="flex items-center gap-2.5">
                                <span
                                  className={`shift-tile-3d inline-block px-2.5 py-1 rounded-lg border font-mono text-[11px] font-bold ${
                                    sh.shiftCode === 'UNROSTERED'
                                      ? 'bg-slate-100 text-slate-700 border-slate-300'
                                      : getShiftStyleClasses(sh.shiftCode)
                                  }`}
                                >
                                  {sh.shiftCode}
                                </span>
                                <span className="font-semibold text-slate-800">{sh.shiftLabel}</span>
                              </div>
                            </td>
                            <td className="px-3 py-3 text-right font-bold text-slate-900">{sh.scheduled}</td>
                            <td className="px-3 py-3 text-right text-teal-700 font-semibold">
                              {sh.present + sh.wfh}
                            </td>
                            <td className="px-3 py-3 text-right text-amber-700">{sh.late}</td>
                            <td className="px-3 py-3 text-right text-orange-700">{sh.halfDay}</td>
                            <td className="px-3 py-3 text-right text-rose-700 font-semibold">{sh.absent}</td>
                            <td className="px-3 py-3 text-right text-violet-700">
                              {sh.leave + sh.adHocOff}
                            </td>
                            <td className="px-3 py-3 text-right text-slate-500">{sh.unmarked}</td>
                            <td className="px-3 py-3 text-right text-rose-700">
                              {sh.unplannedShrinkagePct.toFixed(1)}%
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2.5">
                                <div className="flex-1 h-2.5 rounded-full bg-slate-100 overflow-hidden flex">
                                  <div
                                    className="bg-rose-500 h-full"
                                    style={{ width: `${Math.min(100, sh.unplannedShrinkagePct)}%` }}
                                    title={`Unplanned ${sh.unplannedShrinkagePct}%`}
                                  />
                                  <div
                                    className="bg-violet-500 h-full"
                                    style={{
                                      width: `${Math.min(100 - sh.unplannedShrinkagePct, sh.plannedShrinkagePct)}%`,
                                    }}
                                    title={`Leave/Off ${sh.plannedShrinkagePct}%`}
                                  />
                                </div>
                                <span className={`font-bold w-12 text-right ${tone.text}`}>
                                  {sh.shrinkagePct.toFixed(1)}%
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-3 text-right font-semibold text-teal-700">
                              {sh.attainmentPct.toFixed(1)}%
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

          {/* 2. DAY-WISE SHRINKAGE (with expandable per-shift breakdown for each day) */}
          <section className="surface-3d rounded-2xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-100/95 border-b border-slate-200/90 text-slate-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <TrendingDown className="w-4 h-4 text-slate-600 shrink-0" />
                <div>
                  <h3 className="text-sm font-bold tracking-tight">
                    Day-Wise Shrinkage · {categoryLabel}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Click any day to inspect its shift-wise breakdown, or open that day to mark attendance.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" /> Unplanned
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-violet-500 inline-block" /> Leave / Off
                </span>
              </div>
            </div>

            {report.byDay.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No days in the selected range.
              </div>
            ) : (
              <div className="divide-y divide-slate-200/80">
                {report.byDay.map((day: DayShrinkageRow) => {
                  const tone = getShrinkageTone(day.shrinkagePct);
                  const { weekday, dayMonth } = formatShortDay(day.date);
                  const isExpanded = Boolean(expandedDays[day.date]);
                  const isToday = day.date === report.today;

                  return (
                    <div key={day.date} className="bg-white">
                      {/* Day Summary Row */}
                      <div className="px-4 sm:px-5 py-3.5 flex flex-col xl:flex-row xl:items-center gap-3 hover:bg-slate-50/70 transition-colors">
                        <div className="flex items-center justify-between xl:w-52 shrink-0 gap-2">
                          <button
                            type="button"
                            onClick={() => toggleDayExpand(day.date)}
                            className="inline-flex items-center gap-2 text-left min-w-0"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-indigo-600 shrink-0" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                                <span>{weekday}, {dayMonth}</span>
                                {isToday && (
                                  <span className="text-[10px] font-mono font-bold text-indigo-600">TODAY</span>
                                )}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500">
                                {day.date} · {day.shifts.length} shift(s)
                              </div>
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={() => onJumpToDate(day.date, undefined, staffCategory)}
                            className="xl:hidden btn-3d-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg shrink-0"
                          >
                            Mark
                            <ArrowUpRight className="w-3 h-3 text-indigo-600" />
                          </button>
                        </div>

                        {/* Day Metrics Grid */}
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 flex-1 font-mono text-xs tabular-nums min-w-0">
                          <div>
                            <div className="text-[10px] font-sans text-slate-400">Scheduled</div>
                            <div className="font-bold text-slate-900">{day.scheduled}</div>
                          </div>
                          <div>
                            <div className="text-[10px] font-sans text-slate-400">Present</div>
                            <div className="font-bold text-teal-700">
                              {day.present + day.wfh + day.late}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] font-sans text-slate-400">Absent</div>
                            <div className="font-bold text-rose-700">{day.absent}</div>
                          </div>
                          <div>
                            <div className="text-[10px] font-sans text-slate-400">Half / L</div>
                            <div className="font-bold text-amber-700">
                              {day.halfDay} / {day.leave + day.adHocOff}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] font-sans text-slate-400">Unmarked</div>
                            <div className="font-semibold text-slate-500">{day.unmarked}</div>
                          </div>
                          <div>
                            <div className="text-[10px] font-sans text-slate-400">WO / Plan L</div>
                            <div className="font-semibold text-slate-500">
                              {day.rosteredWo + day.rosteredCompOff} / {day.rosteredLeave}
                            </div>
                          </div>
                        </div>

                        {/* Shrinkage Bar & Open Day Action */}
                        <div className="flex items-center gap-3 xl:w-60 shrink-0">
                          <div className="flex-1 space-y-1 min-w-0">
                            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                              <span className="text-slate-500">Shrinkage</span>
                              <span className={`font-bold ${tone.text}`}>
                                {day.shrinkagePct.toFixed(1)}%
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-slate-100 overflow-hidden flex">
                              <div
                                className="bg-rose-500 h-full"
                                style={{ width: `${Math.min(100, day.unplannedShrinkagePct)}%` }}
                              />
                              <div
                                className="bg-violet-500 h-full"
                                style={{
                                  width: `${Math.min(100 - day.unplannedShrinkagePct, day.plannedShrinkagePct)}%`,
                                }}
                              />
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => onJumpToDate(day.date, undefined, staffCategory)}
                            className="hidden xl:inline-flex btn-3d-secondary items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg whitespace-nowrap shrink-0"
                          >
                            Mark Day
                            <ArrowUpRight className="w-3 h-3 text-indigo-600" />
                          </button>
                        </div>
                      </div>

                      {/* Expanded Per-Shift Breakdown for this Day */}
                      {isExpanded && (
                        <div className="px-4 sm:px-6 pb-4 pt-2 bg-slate-50/90 border-t border-slate-200/70">
                          {day.shifts.length === 0 ? (
                            <div className="text-xs text-slate-500 py-2">
                              No scheduled work shifts for {day.date}.
                            </div>
                          ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                              {day.shifts.map((sh) => {
                                const shTone = getShrinkageTone(sh.shrinkagePct);
                                return (
                                  <div
                                    key={`${day.date}-${sh.shiftCode}`}
                                    className="bg-white rounded-xl border border-slate-200/90 p-3 shadow-xs flex flex-col justify-between gap-2"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span
                                          className={`shift-tile-3d inline-block px-2 py-0.5 rounded-md border font-mono text-[10px] font-bold ${
                                            sh.shiftCode === 'UNROSTERED'
                                              ? 'bg-slate-100 text-slate-700 border-slate-300'
                                              : getShiftStyleClasses(sh.shiftCode)
                                          }`}
                                        >
                                          {sh.shiftCode}
                                        </span>
                                        <span className="text-xs font-semibold text-slate-800 truncate">
                                          {sh.shiftLabel}
                                        </span>
                                      </div>
                                      <span className={`font-mono text-xs font-bold tabular-nums ${shTone.text}`}>
                                        {sh.shrinkagePct.toFixed(1)}%
                                      </span>
                                    </div>

                                    <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600">
                                      <span>Sch: <strong className="text-slate-900">{sh.scheduled}</strong></span>
                                      <span>Pres: <strong className="text-teal-700">{sh.present + sh.wfh + sh.late}</strong></span>
                                      <span>Abs: <strong className="text-rose-700">{sh.absent}</strong></span>
                                      <span>HD/L: <strong className="text-amber-700">{sh.halfDay}/{sh.leave + sh.adHocOff}</strong></span>
                                      <span>Unm: <strong>{sh.unmarked}</strong></span>
                                    </div>

                                    <div className="flex items-center justify-between pt-1 border-t border-slate-100">
                                      <span className="text-[10px] font-mono text-slate-400">
                                        Attainment {sh.attainmentPct.toFixed(1)}%
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => onJumpToDate(day.date, sh.shiftCode, staffCategory)}
                                        className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-900 inline-flex items-center gap-0.5"
                                      >
                                        Mark Shift
                                        <ArrowUpRight className="w-3 h-3" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
