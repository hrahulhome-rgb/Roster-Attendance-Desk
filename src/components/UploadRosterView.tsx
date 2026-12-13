import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  Clock,
  Download,
  Lock,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  apiRequest,
  downloadTextFile,
  formatShortDate,
  formatTimestamp,
  parseXlsxFileToMatrix,
  type ApiError,
} from '../api';
import type { ApprovedLeaveMismatch, PublicUser, RosterRecord } from '../types';

type RosterUploadScope = 'AGENTS_ONLY' | 'SUPPORT_STAFF';

interface PreviewResponse {
  dates: string[];
  usedFallbackStartDate: boolean;
  rows: Array<{
    empId: string;
    name: string;
    email: string;
    team: string;
    batch?: string;
    teamLead?: string;
    tlEmail?: string;
    am?: string;
    vendor?: string;
    shiftCode?: string;
    defaultShift?: string;
    shifts: Record<string, string>;
  }>;
  unknownEmpIds: Array<{ empId: string; name: string; email: string; team: string }>;
  invalidCells: Array<{ empId: string; date: string; value: string }>;
  uploadScope?: RosterUploadScope;
  restrictedRoleRows?: Array<{ empId: string; name: string; role: string }>;
  approvedLeaveMismatches?: ApprovedLeaveMismatch[];
  canUploadLeadershipRosters?: boolean;
  canUploadSupportRosters?: boolean;
  canUploadAgentRosters?: boolean;
  errors: string[];
  canAutoCreateUsers: boolean;
}

interface UploadRosterViewProps {
  user: PublicUser;
  onNotify: (msg: string, isError?: boolean) => void;
  onUploaded: (rosterId: string) => void;
}

const DEFAULT_AGENT_TITLE = 'Week of 2026-12-14 (Agent Roster)';
const DEFAULT_SUPPORT_TITLE = 'Week of 2026-12-14 (Support Staff Roster — TL, WFM & Managers)';

export const UploadRosterView: React.FC<UploadRosterViewProps> = ({ user, onNotify, onUploaded }) => {
  const canUploadAgents = ['SUPER_ADMIN', 'MANAGER', 'WFM'].includes(user.role);
  const canUploadSupport = Boolean(user.canUploadSupportRoster);

  const initialScope: RosterUploadScope =
    !canUploadAgents && canUploadSupport ? 'SUPPORT_STAFF' : 'AGENTS_ONLY';

  const [uploadScope, setUploadScope] = useState<RosterUploadScope>(initialScope);
  const [title, setTitle] = useState(
    initialScope === 'SUPPORT_STAFF' ? DEFAULT_SUPPORT_TITLE : DEFAULT_AGENT_TITLE,
  );
  const [fallbackStartDate, setFallbackStartDate] = useState('2026-12-14');
  const [reviewWindowHoursInput, setReviewWindowHoursInput] = useState('');
  const [rawText, setRawText] = useState('');
  const [matrix, setMatrix] = useState<string[][] | null>(null);
  const [sourceName, setSourceName] = useState('');
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [leaveMismatchModal, setLeaveMismatchModal] = useState<ApprovedLeaveMismatch[] | null>(null);
  const [addUnknownUsers, setAddUnknownUsers] = useState(false);
  const [busy, setBusy] = useState(false);

  const parsedWindowHours = Number(reviewWindowHoursInput);
  const hasValidWindowHours =
    reviewWindowHoursInput.trim() !== '' &&
    Number.isFinite(parsedWindowHours) &&
    parsedWindowHours >= 1 &&
    parsedWindowHours <= 720;
  const normalizedWindowHours = hasValidWindowHours
    ? Math.round(parsedWindowHours * 10) / 10
    : null;
  const formattedHoursText =
    normalizedWindowHours !== null
      ? `${Number.isInteger(normalizedWindowHours) ? normalizedWindowHours : normalizedWindowHours.toFixed(1)} Hour${normalizedWindowHours === 1 ? '' : 's'}`
      : '[X] Hours';
  const estimatedDeadlineIso =
    normalizedWindowHours !== null
      ? new Date(Date.now() + normalizedWindowHours * 60 * 60 * 1000).toISOString()
      : null;
  const uploaderRoleLabel =
    user.role === 'WFM'
      ? 'WFM'
      : user.role === 'MANAGER'
        ? 'Ops Manager'
        : user.role === 'SUPER_ADMIN'
          ? 'Super Admin'
          : user.role;

  useEffect(() => {
    if (uploadScope === 'SUPPORT_STAFF' && !canUploadSupport && canUploadAgents) {
      setUploadScope('AGENTS_ONLY');
      setPreview(null);
      setTitle((prev) => (prev === DEFAULT_SUPPORT_TITLE ? DEFAULT_AGENT_TITLE : prev));
    } else if (uploadScope === 'AGENTS_ONLY' && !canUploadAgents && canUploadSupport) {
      setUploadScope('SUPPORT_STAFF');
      setPreview(null);
      setTitle((prev) => (prev === DEFAULT_AGENT_TITLE ? DEFAULT_SUPPORT_TITLE : prev));
    }
  }, [uploadScope, canUploadAgents, canUploadSupport]);

  const isSupportMode = uploadScope === 'SUPPORT_STAFF';

  const handleSelectScope = (nextScope: RosterUploadScope) => {
    if (nextScope === 'SUPPORT_STAFF' && !canUploadSupport) {
      onNotify(
        'You do not have Support Staff (Team Leaders, WFM & Managers) roster upload access. Only Super Admin can grant or modify this permission.',
        true,
      );
      return;
    }
    if (nextScope === 'AGENTS_ONLY' && !canUploadAgents) {
      onNotify('Your login role does not have Agent Roster upload access.', true);
      return;
    }
    if (nextScope === uploadScope) return;
    setUploadScope(nextScope);
    setPreview(null);
    setAddUnknownUsers(false);
    setRawText('');
    setMatrix(null);
    setSourceName('');
    setTitle((prev) => {
      const trimmed = prev.trim();
      if (!trimmed || trimmed === DEFAULT_AGENT_TITLE || trimmed === DEFAULT_SUPPORT_TITLE) {
        return nextScope === 'SUPPORT_STAFF' ? DEFAULT_SUPPORT_TITLE : DEFAULT_AGENT_TITLE;
      }
      return prev;
    });
  };

  const runPreview = async (opts: {
    text?: string;
    grid?: string[][] | null;
    start?: string;
    scope?: RosterUploadScope;
  }) => {
    const activeScope = opts.scope ?? uploadScope;
    setBusy(true);
    try {
      const res = await apiRequest<PreviewResponse>('/api/rosters/preview', {
        method: 'POST',
        body: {
          rawText: opts.grid ? undefined : opts.text ?? rawText,
          matrix: opts.grid ?? matrix ?? undefined,
          fallbackStartDate: opts.start ?? fallbackStartDate,
          uploadScope: activeScope,
        },
      });
      setPreview(res);
      if (res.approvedLeaveMismatches && res.approvedLeaveMismatches.length > 0) {
        setLeaveMismatchModal(res.approvedLeaveMismatches);
      } else {
        setLeaveMismatchModal(null);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Preview failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSourceName(file.name);
    try {
      if (file.name.toLowerCase().endsWith('.xlsx')) {
        const parsed = await parseXlsxFileToMatrix(file);
        setMatrix(parsed);
        setRawText(parsed.map((r) => r.join('\t')).join('\n'));
        await runPreview({ grid: parsed });
      } else {
        const text = await file.text();
        setMatrix(null);
        setRawText(text);
        await runPreview({ text, grid: null });
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not read uploaded file.', true);
    }
  };

  const handleDownloadTemplate = async () => {
    try {
      const qs = new URLSearchParams({
        startDate: fallbackStartDate,
        days: '7',
        scope: uploadScope,
      });
      const res = await apiRequest<{ filename: string; csv: string }>(
        `/api/rosters/template?${qs.toString()}`,
      );
      downloadTextFile(res.filename, res.csv);
      onNotify(`Downloaded template ${res.filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Template download failed.', true);
    }
  };

  const handleLoadSample = async () => {
    const sample = isSupportMode
      ? `Employee ID,Name,Email,Team,14-Dec-2026,15-Dec-2026,16-Dec-2026,17-Dec-2026,18-Dec-2026,19-Dec-2026,20-Dec-2026
MGR001,Rajesh Kulkarni,rajesh.kulkarni@rosterdesk.example,Operations HQ,09:00-18:00,09:00-18:00,09:00-18:00,09:00-18:00,09:00-18:00,WO,WO
MGR002,Meera Nair,meera.nair@rosterdesk.example,Operations HQ,14:00-23:00,14:00-23:00,14:00-23:00,14:00-23:00,14:00-23:00,WO,WO
WFM001,Arjun Deshmukh,arjun.deshmukh@rosterdesk.example,Workforce Planning,09:00-18:00,09:00-18:00,09:00-18:00,09:00-18:00,09:00-18:00,WO,WO
TL001,Ananya Verma,ananya.verma@rosterdesk.example,Alpha Voice,09:00-18:00,09:00-18:00,09:00-18:00,09:00-18:00,09:00-18:00,WO,WO
TL002,Karthik Rao,karthik.rao@rosterdesk.example,Bravo Priority,11:00-20:00,11:00-20:00,11:00-20:00,11:00-20:00,11:00-20:00,WO,WO`
      : `,,,,,,,,,,Mon,Tue,Wed,Thu,Fri,Sat,Sun
EMP ID,Name,Email Id,Batch,Team Lead,TL email ID,AM,Vendor,Shift code,Shift,14-Dec-26,15-Dec-26,16-Dec-26,17-Dec-26,18-Dec-26,19-Dec-26,20-Dec-26
AG001,Neha Sharma,neha.sharma@rosterdesk.example,Batch 1,Ananya Verma,ananya.verma@rosterdesk.example,Rajesh Kulkarni,Vertex,A,06:00-15:00,06:00-15:00,06:00-15:00,06:00-15:00,WO,06:00-15:00,06:00-15:00,06:00-15:00
AG002,Rohan Iyer,rohan.iyer@rosterdesk.example,Batch 2,Ananya Verma,ananya.verma@rosterdesk.example,Rajesh Kulkarni,Vertex,C,09:00-18:00,09:00-18:00,09:00-18:00,WO,09:00-18:00,09:00-18:00,09:00-18:00,09:00-18:00
AG003,Divya Krishnan,divya.krishnan@rosterdesk.example,Batch 3,Ananya Verma,ananya.verma@rosterdesk.example,Rajesh Kulkarni,Vertex,E,11:00-20:00,11:00-20:00,11:00-20:00,11:00-20:00,WO,11:00-20:00,PL,11:00-20:00
AG004,Siddharth Joshi,siddharth.joshi@rosterdesk.example,Batch 4,Karthik Rao,karthik.rao@rosterdesk.example,Meera Nair,Vertex,G,17:00-02:00,17:00-02:00,17:00-02:00,17:00-02:00,17:00-02:00,WO,17:00-02:00,17:00-02:00
AG005,Pooja Banerjee,pooja.banerjee@rosterdesk.example,Batch 5,Karthik Rao,karthik.rao@rosterdesk.example,Meera Nair,Vertex,N,18:30-03:30,WO,18:30-03:30,18:30-03:30,18:30-03:30,18:30-03:30,18:30-03:30,18:30-03:30
AG006,Vikram Patel,vikram.patel@rosterdesk.example,Batch 6,Karthik Rao,karthik.rao@rosterdesk.example,Meera Nair,Vertex,K,21:00-06:00,21:00-06:00,WO,21:00-06:00,21:00-06:00,21:00-06:00,21:00-06:00,21:00-06:00`;
    setMatrix(null);
    setSourceName(
      isSupportMode ? 'Sample Support Staff (TL, WFM & Managers) CSV' : 'Sample Agent 7-Day CSV',
    );
    setRawText(sample);
    await runPreview({ text: sample, grid: null, scope: uploadScope });
  };

  const handleSaveDraft = async () => {
    if (!preview) return;
    if (normalizedWindowHours === null) {
      onNotify(
        'Please set the TL change request window in hours (1 to 720 hours) before uploading the tentative roster.',
        true,
      );
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{
        roster: RosterRecord;
        includedEmployees: number;
        createdUsersCount: number;
        uploadScope: RosterUploadScope;
      }>('/api/rosters', {
        method: 'POST',
        body: {
          title,
          rawText: matrix ? undefined : rawText,
          matrix: matrix ?? undefined,
          fallbackStartDate,
          uploadScope,
          reviewWindowHours: normalizedWindowHours,
          addUnknownUsers: user.role === 'SUPER_ADMIN' && !isSupportMode ? addUnknownUsers : false,
        },
      });
      const scopeLabel = isSupportMode ? 'Support Staff roster' : 'Agent roster';
      onNotify(
        `Uploaded ${scopeLabel} "${res.roster.title}" (${res.includedEmployees} staff${res.createdUsersCount ? `, ${res.createdUsersCount} new AGENT user(s) added` : ''}). ${formattedHoursText} TL change request window started and notifications sent.`,
      );
      onUploaded(res.roster.rosterId);
    } catch (err) {
      const apiErr = err as ApiError;
      if (
        apiErr?.code === 'APPROVED_LEAVE_UNMARKED' &&
        Array.isArray(apiErr.approvedLeaveMismatches) &&
        apiErr.approvedLeaveMismatches.length > 0
      ) {
        setLeaveMismatchModal(apiErr.approvedLeaveMismatches as ApprovedLeaveMismatch[]);
      }
      onNotify(err instanceof Error ? err.message : 'Save failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadLeaveMismatchesCsv = (items: ApprovedLeaveMismatch[]) => {
    const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const header = [
      'Date',
      'EmpID',
      'Agent_Name',
      'Team',
      'Designated_TL',
      'Leave_Plan_ID',
      'Leave_Type',
      'Uploaded_Roster_Shift',
      'Required_Code',
      'Status',
    ];
    const rows = items.map((m) => [
      m.date,
      m.empId,
      m.empName,
      m.team,
      m.tlName ? `${m.tlName} (${m.tlId})` : m.tlId || '',
      m.planId,
      m.leaveType,
      m.uploadedCode,
      m.expectedCode,
      'Leave Approved - Not Marked in Roster',
    ]);
    const csv = [header, ...rows].map((r) => r.map((c) => esc(String(c))).join(',')).join('\n');
    downloadTextFile(`unmarked-approved-leaves-${fallbackStartDate || 'tentative'}.csv`, csv);
  };

  const approvedLeaveMismatches = preview?.approvedLeaveMismatches || [];
  const canSave =
    preview &&
    preview.errors.length === 0 &&
    preview.invalidCells.length === 0 &&
    approvedLeaveMismatches.length === 0 &&
    preview.rows.length > 0 &&
    title.trim().length > 0 &&
    hasValidWindowHours;

  return (
    <div className="space-y-5">
      <section className="surface-3d rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900">Upload Tentative Roster</h2>
            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
              Choose whether to upload an <strong className="text-slate-700">Agent Roster Only</strong> or a{' '}
              <strong className="text-slate-700">Support Staff Roster (Team Leaders, WFM &amp; Managers)</strong>, and
              set the hours within which Team Leads can request changes before the roster auto-finalizes.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleLoadSample}
              className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
            >
              {isSupportMode ? 'Load Sample Support Staff' : 'Load Sample Agents'}
            </button>
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Download className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              {isSupportMode ? 'Support Staff Template CSV' : 'Agent Template CSV'}
            </button>
          </div>
        </div>

        {/* Separate Upload Mode Selector */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-700">Select Roster Upload Type</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={!canUploadAgents}
              onClick={() => handleSelectScope('AGENTS_ONLY')}
              aria-pressed={!isSupportMode}
              className={`text-left rounded-2xl p-4 border-2 transition-all ${
                !canUploadAgents
                  ? 'border-slate-200 bg-slate-100/80 opacity-75 cursor-not-allowed'
                  : !isSupportMode
                    ? 'border-indigo-500 bg-indigo-50/70 shadow-sm cursor-pointer'
                    : 'border-slate-200 bg-white/80 hover:border-slate-300 cursor-pointer'
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    !canUploadAgents
                      ? 'bg-slate-300/80 text-slate-500'
                      : !isSupportMode
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'bg-slate-200/80 text-slate-600'
                  }`}
                >
                  {canUploadAgents ? <Users className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900">Upload Agent Roster Only</span>
                    {!isSupportMode && canUploadAgents && (
                      <span className="text-[11px] font-bold text-indigo-700 shrink-0">Active</span>
                    )}
                    {!canUploadAgents && (
                      <span className="text-[11px] font-semibold text-amber-800 shrink-0">
                        WFM / Mgr / Admin
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    {canUploadAgents ? (
                      <>
                        Accepts <strong className="text-slate-800">Agents</strong> only. Rows belonging to Support Staff,
                        Team Leaders, WFM, or Managers are blocked in this mode.
                      </>
                    ) : (
                      <>
                        Your login role does not have Agent Roster upload access. Use Support Staff Roster upload
                        instead.
                      </>
                    )}
                  </p>
                </div>
              </div>
            </button>

            <button
              type="button"
              disabled={!canUploadSupport}
              onClick={() => handleSelectScope('SUPPORT_STAFF')}
              aria-pressed={isSupportMode}
              className={`text-left rounded-2xl p-4 border-2 transition-all ${
                !canUploadSupport
                  ? 'border-slate-200 bg-slate-100/80 opacity-75 cursor-not-allowed'
                  : isSupportMode
                    ? 'border-teal-600 bg-teal-50/70 shadow-sm cursor-pointer'
                    : 'border-slate-200 bg-white/80 hover:border-slate-300 cursor-pointer'
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    !canUploadSupport
                      ? 'bg-slate-300/80 text-slate-500'
                      : isSupportMode
                        ? 'bg-teal-600 text-white shadow-sm'
                        : 'bg-slate-200/80 text-slate-600'
                  }`}
                >
                  {canUploadSupport ? <Briefcase className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900">
                      Upload Roster for Support Staff
                    </span>
                    {isSupportMode && canUploadSupport && (
                      <span className="text-[11px] font-bold text-teal-700 shrink-0">Active</span>
                    )}
                    {!canUploadSupport && (
                      <span className="text-[11px] font-semibold text-amber-800 shrink-0">
                        Super Admin Managed
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-semibold text-slate-500 mt-0.5">
                    Support Staff, Team Leaders, WFM &amp; Managers
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    {canUploadSupport ? (
                      <>
                        Accepts{' '}
                        <strong className="text-slate-800">
                          Support Staff, Team Leaders, WFM, and Operations Managers
                        </strong>{' '}
                        only. Agent rows are blocked in this mode.
                      </>
                    ) : (
                      <>
                        Access is controlled per user by Super Admin (enabled by default for Super Admin &amp;
                        Managers). Request access from Super Admin if needed.
                      </>
                    )}
                  </p>
                </div>
              </div>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2">
            <label htmlFor="uploadTitle" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Roster Title
            </label>
            <input
              id="uploadTitle"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                isSupportMode
                  ? 'e.g. Week of 14-Dec-2026 (Support Staff Roster)'
                  : 'e.g. Week of 14-Dec-2026 (Agent Roster)'
              }
              className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl bg-white shadow-xs min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          <div>
            <label htmlFor="uploadStart" className="block text-xs font-semibold text-slate-700 mb-1.5">
              {isSupportMode ? 'Fallback Start Date' : 'Template Start Date'}
            </label>
            <input
              id="uploadStart"
              type="date"
              value={fallbackStartDate}
              onChange={(e) => setFallbackStartDate(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white shadow-xs min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        </div>

        {/* Configurable TL Change Request Window + Finalization Disclaimer */}
        <div className="rounded-2xl border border-amber-200/90 bg-amber-50/60 p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
            <div className="flex-1 min-w-0">
              <label
                htmlFor="reviewWindowHours"
                className="flex items-center gap-1.5 text-xs font-bold text-slate-900 mb-1.5"
              >
                <Clock className="w-4 h-4 text-amber-700 shrink-0" />
                TL Change Request Window (Hours) <span className="text-rose-600">*</span>
              </label>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                <div className="relative w-full sm:w-56">
                  <input
                    id="reviewWindowHours"
                    type="number"
                    min={1}
                    max={720}
                    step="0.5"
                    required
                    value={reviewWindowHoursInput}
                    onChange={(e) => setReviewWindowHoursInput(e.target.value)}
                    placeholder="Enter hours (e.g. 12, 24)"
                    className="w-full pl-3.5 pr-14 py-2.5 text-xs font-mono font-semibold border border-amber-300 rounded-xl bg-white shadow-xs min-h-[42px] focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-slate-500 pointer-events-none">
                    hours
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[6, 12, 24, 36, 48, 72].map((preset) => {
                    const active = normalizedWindowHours === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setReviewWindowHoursInput(String(preset))}
                        className={`px-2.5 py-1.5 text-[11px] font-mono font-semibold rounded-lg border transition-colors min-h-[34px] ${
                          active
                            ? 'bg-amber-600 text-white border-amber-700 shadow-xs'
                            : 'bg-white text-slate-700 border-slate-300 hover:border-amber-400 hover:bg-amber-50'
                        }`}
                      >
                        {preset}h
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="text-[11px] mt-1.5">
                {hasValidWindowHours && estimatedDeadlineIso ? (
                  <span className="text-teal-800 font-semibold">
                    Auto-finalizes after {formattedHoursText} (approx.{' '}
                    <span className="font-mono">{formatTimestamp(estimatedDeadlineIso)}</span>) · Set by{' '}
                    {user.name} ({uploaderRoleLabel})
                  </span>
                ) : reviewWindowHoursInput.trim() !== '' ? (
                  <span className="text-rose-700 font-semibold">
                    Enter a valid number of hours between 1 and 720.
                  </span>
                ) : (
                  <span className="text-amber-900">
                    No default timeline applied — enter or pick the exact hours within which Team Leads can request
                    changes before auto-finalization.
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-xl bg-white/90 border border-amber-300/80 px-3.5 py-2.5 text-xs text-amber-950 leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <strong className="font-bold">Disclaimer (shown to concerned users):</strong> Please review and validate
              the roster within <strong className="font-bold">{formattedHoursText}</strong>, and if you have any change
              request, kindly raise the same and ensure to get it approved from your dedicated manager within{' '}
              <strong className="font-bold">{formattedHoursText}</strong>. Post{' '}
              <strong className="font-bold">{formattedHoursText}</strong>, no further changes will be picked or
              entertained and the locked roster will be considered as the{' '}
              <strong className="font-bold">Final roster</strong>.
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          <div
            className={`lg:col-span-4 border-2 border-dashed rounded-2xl p-6 flex flex-col items-center justify-center text-center ${
              isSupportMode
                ? 'border-teal-300 bg-gradient-to-b from-teal-50/50 to-slate-50/60'
                : 'border-indigo-200 bg-gradient-to-b from-indigo-50/50 to-slate-50/60'
            }`}
          >
            <div
              className={`w-11 h-11 rounded-xl text-white flex items-center justify-center shadow-md mb-3 ${
                isSupportMode
                  ? 'bg-gradient-to-br from-teal-600 to-emerald-600'
                  : 'bg-gradient-to-br from-indigo-600 to-blue-600'
              }`}
            >
              <Upload className="w-5 h-5" />
            </div>
            <div className="text-xs font-bold text-slate-900">
              {isSupportMode ? 'Upload Support Staff CSV / XLSX' : 'Upload Agent CSV / XLSX (Strict Format)'}
            </div>
            <p className="text-[11px] text-slate-500 mt-1 mb-4 leading-relaxed">
              {isSupportMode ? (
                <>
                  Columns: Employee ID, Name, Email, Team (last 3 optional), then one column per day (07-Dec-2026,
                  2026-12-07, or 07/12/2026).
                </>
              ) : (
                <>
                  <strong className="text-slate-700">Row 1:</strong> Blank cols A–J, then weekdays (Mon, Tue, …) in
                  Col K+. <strong className="text-slate-700">Row 2:</strong> EMP ID, Name, Email Id, Batch, Team Lead,
                  TL email ID, AM, Vendor, Shift code, Shift, then dates (e.g. 07-Dec-26).{' '}
                  <span className="text-rose-700 font-semibold">Any format change blocks upload.</span>
                </>
              )}
            </p>
            <label className="btn-3d-primary px-4 py-2.5 text-xs font-semibold rounded-xl cursor-pointer inline-flex items-center justify-center min-h-[42px]">
              Choose File
              <input type="file" accept=".csv,.tsv,.txt,.xlsx" onChange={handleFileUpload} className="sr-only" />
            </label>
            {sourceName && (
              <div className="text-[11px] font-mono font-semibold text-indigo-700 mt-3 truncate max-w-full">
                {sourceName}
              </div>
            )}
          </div>

          <div className="lg:col-span-8 flex flex-col">
            <label htmlFor="pasteArea" className="block text-xs font-semibold text-slate-700 mb-1.5">
              {isSupportMode
                ? 'Or Paste Support Staff Roster (TL, WFM & Managers) from Excel / CSV'
                : 'Or Paste Agent Roster from Excel / CSV (Exact Required Format)'}
            </label>
            <textarea
              id="pasteArea"
              rows={8}
              value={rawText}
              onChange={(e) => {
                setMatrix(null);
                setRawText(e.target.value);
              }}
              placeholder={
                isSupportMode
                  ? 'Employee ID,Name,Email,Team,2026-12-14,2026-12-15,... (TL, WFM & Managers only)'
                  : ',,,,,,,,,,Mon,Tue,Wed,Thu,Fri,Sat,Sun\nEMP ID,Name,Email Id,Batch,Team Lead,TL email ID,AM,Vendor,Shift code,Shift,07-Dec-26,08-Dec-26,...'
              }
              className="w-full flex-1 px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white shadow-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy || !rawText.trim()}
            onClick={() => runPreview({})}
            className="btn-3d-dark px-5 py-2.5 text-xs font-semibold disabled:opacity-50 rounded-xl min-h-[44px] w-full sm:w-auto"
          >
            {busy ? 'Validating...' : 'Validate & Preview'}
          </button>
        </div>
      </section>

      {/* Validation & Preview Section */}
      {preview && (
        <section className="surface-3d rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900">
                Validation Preview ·{' '}
                <span className={isSupportMode ? 'text-teal-700' : 'text-indigo-700'}>
                  {isSupportMode ? 'Support Staff (TL, WFM & Managers)' : 'Agent Roster Only'}
                </span>
              </h3>
              <p className="text-xs text-slate-600 mt-0.5 font-mono tabular-nums">
                {preview.rows.length} people × {preview.dates.length} days · Range:{' '}
                {preview.dates[0] || '—'} to {preview.dates[preview.dates.length - 1] || '—'}
                {preview.usedFallbackStartDate ? ' (assigned from Fallback Start Date)' : ''}
              </p>
            </div>
            <button
              type="button"
              disabled={!canSave || busy}
              onClick={handleSaveDraft}
              className="btn-3d-primary px-5 py-2.5 text-xs font-semibold disabled:opacity-50 rounded-xl whitespace-nowrap shrink-0 min-h-[44px] w-full sm:w-auto"
            >
              {busy
                ? 'Uploading & Notifying...'
                : normalizedWindowHours === null
                  ? 'Set Change Window Hours to Upload'
                  : isSupportMode
                    ? `Upload Support Staff Roster (${normalizedWindowHours}h Window)`
                    : `Upload Agent Roster (${normalizedWindowHours}h Window)`}
            </button>
          </div>

          {approvedLeaveMismatches.length > 0 && (
            <div className="p-4 bg-rose-50 border-2 border-rose-300 rounded-xl space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-start gap-2 text-xs text-rose-900">
                  <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">
                      {approvedLeaveMismatches.length} Approved Leave(s) Not Marked in Tentative Roster
                    </div>
                    <p className="text-[11px] text-rose-800 mt-0.5">
                      System-approved leave must be marked in the roster before upload can proceed.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setLeaveMismatchModal(approvedLeaveMismatches)}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl whitespace-nowrap shrink-0 min-h-[38px]"
                >
                  View Missing Leaves Popup ({approvedLeaveMismatches.length})
                </button>
              </div>
            </div>
          )}

          {preview.errors.length > 0 && (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl space-y-1.5">
              {preview.errors.map((err, i) => (
                <div key={i} className="flex items-start gap-2 text-xs text-rose-700">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{err}</span>
                </div>
              ))}
            </div>
          )}

          {preview.invalidCells.length > 0 && (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 space-y-1">
              <div className="font-semibold">
                {preview.invalidCells.length} invalid shift code(s) found (must exist in ShiftCodes or match HH:MM-HH:MM):
              </div>
              <div className="font-mono text-[11px]">
                {preview.invalidCells
                  .slice(0, 8)
                  .map((c) => `${c.empId} @ ${c.date}: "${c.value}"`)
                  .join(' · ')}
              </div>
            </div>
          )}

          {preview.unknownEmpIds.length > 0 && (
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-2">
              <div className="font-semibold">
                {preview.unknownEmpIds.length} unknown Employee ID(s) not found in Users:{' '}
                <span className="font-mono">{preview.unknownEmpIds.map((u) => u.empId).join(', ')}</span>
              </div>
              {preview.canAutoCreateUsers && !isSupportMode ? (
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={addUnknownUsers}
                    onChange={(e) => setAddUnknownUsers(e.target.checked)}
                    className="w-4 h-4 rounded border-amber-400 text-indigo-600"
                  />
                  <span>
                    Add unknown Employee IDs as active AGENT accounts (unchecked = skip unknown rows during save)
                  </span>
                </label>
              ) : (
                <p className="text-[11px] text-amber-800">
                  {isSupportMode
                    ? 'Support Staff accounts must be registered by Super Admin before uploading. Unknown rows will be skipped.'
                    : 'Only SUPER_ADMIN can create users. These unknown rows will be skipped when you save.'}
                </p>
              )}
            </div>
          )}

          {preview.errors.length === 0 && preview.invalidCells.length === 0 && (
            <div className="flex items-center gap-2 text-xs font-semibold text-teal-700 bg-teal-50/70 border border-teal-200/80 rounded-xl px-4 py-3">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                {normalizedWindowHours === null
                  ? 'All rows, dates, and shift codes validated cleanly. Set the TL Change Request Window (Hours) above to publish.'
                  : isSupportMode
                    ? `All Support Staff rows, dates, and shift codes validated cleanly. Ready to upload with a ${formattedHoursText} change request window.`
                    : `All Agent rows, dates, and shift codes validated cleanly. Ready to upload and start the ${formattedHoursText} TL change request window.`}
              </span>
            </div>
          )}

          {/* Matrix Sample Table */}
          {preview.rows.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-72 roster-scroll">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold whitespace-nowrap">EMP ID</th>
                    <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Name</th>
                    {!isSupportMode ? (
                      <>
                        <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Batch</th>
                        <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Team Lead</th>
                        <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Shift code</th>
                        <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Shift</th>
                      </>
                    ) : (
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Team</th>
                    )}
                    {preview.dates.map((d) => (
                      <th key={d} className="px-2.5 py-2.5 font-mono font-semibold text-center whitespace-nowrap">
                        {d}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {preview.rows.slice(0, 20).map((row) => {
                    const mismatch = (preview.restrictedRoleRows || []).find(
                      (r) => r.empId.toUpperCase() === row.empId.toUpperCase(),
                    );
                    return (
                      <tr key={row.empId} className={mismatch ? 'bg-rose-50/80' : 'hover:bg-indigo-50/30'}>
                        <td className="px-3 py-2 font-mono font-bold text-slate-900 whitespace-nowrap">
                          {row.empId}
                          {mismatch && (
                            <span className="ml-1.5 text-[10px] font-sans font-semibold text-rose-700">
                              ({isSupportMode ? `Not Support Staff · ${mismatch.role}` : `Not Agent · ${mismatch.role}`})
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-900 whitespace-nowrap">{row.name}</td>
                        {!isSupportMode ? (
                          <>
                            <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{row.batch || '—'}</td>
                            <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{row.teamLead || '—'}</td>
                            <td className="px-3 py-2 font-mono font-semibold text-slate-700 whitespace-nowrap">
                              {row.shiftCode || '—'}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap">
                              {row.defaultShift || '—'}
                            </td>
                          </>
                        ) : (
                          <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{row.team}</td>
                        )}
                        {preview.dates.map((d) => {
                          const bad = preview.invalidCells.some((c) => c.empId === row.empId && c.date === d);
                          const leaveMiss = approvedLeaveMismatches.find(
                            (m) => m.empId.toUpperCase() === row.empId.toUpperCase() && m.date === d,
                          );
                          return (
                            <td
                              key={d}
                              title={leaveMiss ? leaveMiss.message : undefined}
                              className={`px-2.5 py-2 font-mono text-center whitespace-nowrap ${
                                bad || leaveMiss ? 'bg-rose-100 text-rose-800 font-bold' : 'text-slate-700'
                              }`}
                            >
                              <div>{row.shifts[d] || '—'}</div>
                              {leaveMiss && (
                                <div className="text-[10px] font-sans font-semibold text-rose-700">
                                  Needs {leaveMiss.expectedCode}
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* WFM Error Popup Modal: Approved Leaves Not Marked in Tentative Roster */}
      {leaveMismatchModal && leaveMismatchModal.length > 0 && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="leaveMismatchModalTitle"
          className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="surface-3d rounded-2xl w-full max-w-3xl overflow-hidden max-h-[90vh] flex flex-col border-2 border-rose-300">
            <div className="px-5 py-4 border-b border-rose-200 bg-rose-50 flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-rose-100 border border-rose-300 text-rose-700 flex items-center justify-center shrink-0 mt-0.5">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 id="leaveMismatchModalTitle" className="text-sm font-bold text-rose-950">
                    Tentative Roster Upload Error — Approved Leave Not Marked in Roster
                  </h3>
                  <p className="text-xs text-rose-800 mt-0.5 leading-relaxed">
                    {leaveMismatchModal.length} approved leave{leaveMismatchModal.length === 1 ? ' is' : 's are'}{' '}
                    active in the system for the uploaded dates but not marked in this tentative roster. Please update
                    the roster sheet with the required leave code and re-validate before uploading.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLeaveMismatchModal(null)}
                aria-label="Close error popup"
                className="p-1.5 text-rose-500 hover:text-rose-800 rounded-lg shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto bg-white space-y-3">
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full min-w-[680px] text-left text-xs border-collapse">
                  <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                    <tr>
                      <th className="px-3.5 py-2.5 font-semibold">Date</th>
                      <th className="px-3.5 py-2.5 font-semibold">Agent Details</th>
                      <th className="px-3.5 py-2.5 font-semibold">Team &amp; TL</th>
                      <th className="px-3.5 py-2.5 font-semibold">Uploaded Shift</th>
                      <th className="px-3.5 py-2.5 font-semibold">Required</th>
                      <th className="px-3.5 py-2.5 font-semibold">Issue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {leaveMismatchModal.map((m, idx) => {
                      const dInfo = formatShortDate(m.date);
                      return (
                        <tr key={`${m.planId}-${m.date}-${idx}`} className="hover:bg-rose-50/40 align-top">
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            <div className="font-bold text-slate-900">
                              {dInfo.weekday}, {dInfo.dayLabel}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500">{m.date}</div>
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            <div className="font-semibold text-slate-900">{m.empName}</div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {m.empId} · {m.planId}
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            <div className="text-slate-800">{m.team}</div>
                            <div className="text-[11px] text-slate-500">
                              TL: {m.tlName ? `${m.tlName} (${m.tlId})` : m.tlId || '—'}
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 font-mono font-semibold text-rose-700 whitespace-nowrap">
                            {m.uploadedCode}
                          </td>
                          <td className="px-3.5 py-2.5 font-mono font-bold text-teal-800 whitespace-nowrap">
                            {m.expectedCode}
                          </td>
                          <td className="px-3.5 py-2.5 text-rose-800 font-medium">
                            Leave approved ({m.leaveType.replace(/_/g, ' ')}) — not marked in roster
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => handleDownloadLeaveMismatchesCsv(leaveMismatchModal)}
                className="btn-3d-secondary inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
              >
                <Download className="w-3.5 h-3.5 text-indigo-700" />
                Download Missing Leaves CSV
              </button>
              <button
                type="button"
                onClick={() => setLeaveMismatchModal(null)}
                className="btn-3d-primary px-5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
              >
                Close &amp; Update Roster Sheet
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

