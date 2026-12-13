import React, { useEffect, useState } from 'react';
import { Download, Plus, Save, Trash2 } from 'lucide-react';
import { apiRequest, downloadTextFile, formatTimestamp } from '../api';
import { GoogleSheetDbPanel } from './GoogleSheetDbPanel';
import type {
  AttendanceCodeCategory,
  AttendanceCodeRecord,
  AuditLogEntry,
  NotificationEntry,
  ShiftCategory,
  ShiftCodeRecord,
} from '../types';

interface SettingsAuditViewProps {
  onNotify: (msg: string, isError?: boolean) => void;
  initialSubTab?: 'settings' | 'sheet_db' | 'shifts' | 'attendance_codes' | 'audit' | 'notifications';
  onDatabasePulled?: () => void;
}

const ATTENDANCE_CATEGORY_OPTIONS: Array<{ value: AttendanceCodeCategory; label: string; hint: string }> = [
  { value: 'PRESENT', label: 'Present / Working', hint: '1.0 FTE present · 0% shrinkage' },
  { value: 'LATE', label: 'Late Arrival', hint: '1.0 FTE present · tracked in Late' },
  { value: 'HALF_DAY', label: 'Half Day', hint: '0.5 FTE present · 50% unplanned shrinkage' },
  { value: 'ABSENT', label: 'Absent / Unplanned', hint: '0 FTE · 100% unplanned shrinkage' },
  { value: 'LEAVE', label: 'Leave / Planned', hint: '0 FTE · 100% leave shrinkage' },
  { value: 'OFF', label: 'Week Off / Comp Off', hint: 'Off day · ad-hoc off if on work shift' },
];

export const SettingsAuditView: React.FC<SettingsAuditViewProps> = ({
  onNotify,
  initialSubTab = 'settings',
  onDatabasePulled,
}) => {
  const [subTab, setSubTab] = useState<
    'settings' | 'sheet_db' | 'shifts' | 'attendance_codes' | 'audit' | 'notifications'
  >(initialSubTab);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [shiftCodes, setShiftCodes] = useState<ShiftCodeRecord[]>([]);
  const [attendanceCodes, setAttendanceCodes] = useState<AttendanceCodeRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [notifications, setNotifications] = useState<NotificationEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Quick-add Shift form
  const [newShiftCode, setNewShiftCode] = useState('');
  const [newShiftLabel, setNewShiftLabel] = useState('');
  const [newShiftType, setNewShiftType] = useState<ShiftCategory>('WORK');
  const [newShiftStart, setNewShiftStart] = useState('16:00');
  const [newShiftEnd, setNewShiftEnd] = useState('01:00');
  const [newShiftColour, setNewShiftColour] = useState('#DCE9EE');

  // Quick-add Attendance Code form
  const [newAttCode, setNewAttCode] = useState('');
  const [newAttShort, setNewAttShort] = useState('');
  const [newAttLabel, setNewAttLabel] = useState('');
  const [newAttCategory, setNewAttCategory] = useState<AttendanceCodeCategory>('LEAVE');
  const [newAttColour, setNewAttColour] = useState('#65568A');
  const [newAttQuick, setNewAttQuick] = useState(true);

  // Audit filters
  const [auditFrom, setAuditFrom] = useState('');
  const [auditTo, setAuditTo] = useState('');
  const [auditEmp, setAuditEmp] = useState('');
  const [auditAction, setAuditAction] = useState('');

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [cfg, logs, ntfs] = await Promise.all([
        apiRequest<{
          settings: Record<string, string>;
          shiftCodes: ShiftCodeRecord[];
          attendanceCodes: AttendanceCodeRecord[];
        }>('/api/settings'),
        apiRequest<AuditLogEntry[]>('/api/audit'),
        apiRequest<NotificationEntry[]>('/api/notifications'),
      ]);
      setSettings(cfg.settings);
      setShiftCodes(cfg.shiftCodes);
      setAttendanceCodes(cfg.attendanceCodes || []);
      setAuditLogs(logs);
      setNotifications(ntfs);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load settings.', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const loadFilteredAudit = async () => {
    try {
      const qs = new URLSearchParams();
      if (auditFrom) qs.set('fromDate', auditFrom);
      if (auditTo) qs.set('toDate', auditTo);
      if (auditEmp) qs.set('empId', auditEmp);
      if (auditAction) qs.set('action', auditAction);
      const logs = await apiRequest<AuditLogEntry[]>(`/api/audit?${qs.toString()}`);
      setAuditLogs(logs);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to filter audit log.', true);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await apiRequest<Record<string, string>>('/api/settings', {
        method: 'PATCH',
        body: {
          ORG_NAME: settings.ORG_NAME,
          AUTH_MODE: settings.AUTH_MODE,
          SEND_EMAILS: settings.SEND_EMAILS,
          MAX_ROSTER_DAYS: settings.MAX_ROSTER_DAYS,
          MIN_ON_FLOOR: settings.MIN_ON_FLOOR,
          TIMEZONE: settings.TIMEZONE,
        },
      });
      setSettings(updated);
      onNotify('System settings saved.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save settings.', true);
    } finally {
      setSaving(false);
    }
  };

  const handleAddShiftCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = newShiftCode.trim();
    if (!code) {
      onNotify('Enter a shift code (e.g. 16:00-01:00 or TRG).', true);
      return;
    }
    setSaving(true);
    try {
      const updated = await apiRequest<ShiftCodeRecord[]>('/api/shift-codes', {
        method: 'POST',
        body: {
          code,
          label: newShiftLabel.trim() || code,
          type: newShiftType,
          start: newShiftType === 'WORK' ? newShiftStart.trim() : '',
          end: newShiftType === 'WORK' ? newShiftEnd.trim() : '',
          colour: newShiftColour,
        },
      });
      setShiftCodes(updated);
      setNewShiftCode('');
      setNewShiftLabel('');
      onNotify(`Added shift "${code}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to add shift code.', true);
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveShiftCode = async (code: string) => {
    setSaving(true);
    try {
      const updated = await apiRequest<ShiftCodeRecord[]>(
        `/api/shift-codes/${encodeURIComponent(code)}`,
        { method: 'DELETE' },
      );
      setShiftCodes(updated);
      onNotify(`Removed shift "${code}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to remove shift code.', true);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveShiftCodes = async () => {
    setSaving(true);
    try {
      const updated = await apiRequest<ShiftCodeRecord[]>('/api/shift-codes', {
        method: 'PUT',
        body: { shiftCodes },
      });
      setShiftCodes(updated);
      onNotify(`Saved ${updated.length} shift codes.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save shift codes.', true);
    } finally {
      setSaving(false);
    }
  };

  const handleAddAttendanceCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = newAttCode.trim().toUpperCase().replace(/\s+/g, '_');
    if (!code) {
      onNotify('Enter an attendance code (e.g. SL, NCNS, TRG).', true);
      return;
    }
    setSaving(true);
    try {
      const updated = await apiRequest<AttendanceCodeRecord[]>('/api/attendance-codes', {
        method: 'POST',
        body: {
          code,
          short: (newAttShort.trim() || code.slice(0, 4)).toUpperCase(),
          label: newAttLabel.trim() || code,
          category: newAttCategory,
          colour: newAttColour,
          showQuick: newAttQuick,
        },
      });
      setAttendanceCodes(updated);
      setNewAttCode('');
      setNewAttShort('');
      setNewAttLabel('');
      onNotify(`Added attendance code "${code}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to add attendance code.', true);
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveAttendanceCode = async (code: string) => {
    setSaving(true);
    try {
      const updated = await apiRequest<AttendanceCodeRecord[]>(
        `/api/attendance-codes/${encodeURIComponent(code)}`,
        { method: 'DELETE' },
      );
      setAttendanceCodes(updated);
      onNotify(`Removed attendance code "${code}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to remove attendance code.', true);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAttendanceCodes = async () => {
    setSaving(true);
    try {
      const updated = await apiRequest<AttendanceCodeRecord[]>('/api/attendance-codes', {
        method: 'PUT',
        body: { attendanceCodes },
      });
      setAttendanceCodes(updated);
      onNotify(`Saved ${updated.length} attendance codes.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save attendance codes.', true);
    } finally {
      setSaving(false);
    }
  };

  const handleExportAuditCsv = () => {
    const esc = (v: string) => `"${String(v || '').replace(/"/g, '""')}"`;
    const lines = [
      'Timestamp,EmpID,Role,Action,EntityType,EntityID,Details',
      ...auditLogs.map((l) =>
        [l.timestamp, l.empId, l.role, l.action, l.entityType, l.entityId, l.details].map(esc).join(','),
      ),
    ];
    downloadTextFile('roster-desk-audit-log.csv', lines.join('\n'));
    onNotify('Exported audit log CSV.');
  };

  if (loading) {
    return (
      <div className="surface-3d rounded-2xl p-10 text-center text-xs text-slate-500">
        Loading workspace configuration and audit logs...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto pb-1">
        <div className="inline-flex items-center p-1 bg-[#f7f8fa] border border-slate-200/95 rounded-2xl shadow-sm">
          {[
            { id: 'settings', label: 'General Settings' },
            { id: 'sheet_db', label: 'Google Sheet DB' },
            { id: 'shifts', label: `Shift Codes (${shiftCodes.length})` },
            { id: 'attendance_codes', label: `Attendance Codes (${attendanceCodes.length})` },
            { id: 'audit', label: `Audit Log (${auditLogs.length})` },
            { id: 'notifications', label: `Email Dispatch (${notifications.length})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as typeof subTab)}
              className={`px-3.5 py-2 text-xs font-semibold rounded-xl transition-all whitespace-nowrap shrink-0 min-h-[38px] ${
                subTab === t.id
                  ? 'bg-gradient-to-b from-slate-600 to-slate-700 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* GENERAL SETTINGS */}
      {subTab === 'settings' && (
        <form onSubmit={handleSaveSettings} className="surface-3d rounded-2xl p-5 sm:p-6 space-y-5 max-w-2xl">
          <div>
            <h3 className="text-base font-bold text-slate-900">Workspace Settings</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Super Admin: <span className="font-mono font-semibold text-indigo-700">{settings.SUPER_ADMIN_EMPID}</span>{' '}
              ({settings.SUPER_ADMIN_EMAIL})
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="sOrg" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Organisation Name (ORG_NAME)
              </label>
              <input
                id="sOrg"
                type="text"
                value={settings.ORG_NAME || ''}
                onChange={(e) => setSettings({ ...settings, ORG_NAME: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="sAuth" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Login Mode (AUTH_MODE)
              </label>
              <select
                id="sAuth"
                value={settings.AUTH_MODE || 'BOTH'}
                onChange={(e) => setSettings({ ...settings, AUTH_MODE: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="BOTH">BOTH (Google SSO + Password)</option>
                <option value="PASSWORD">PASSWORD Only</option>
                <option value="GOOGLE">GOOGLE SSO Only</option>
              </select>
            </div>

            <div>
              <label htmlFor="sEmails" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Email Notifications (SEND_EMAILS)
              </label>
              <select
                id="sEmails"
                value={settings.SEND_EMAILS || 'TRUE'}
                onChange={(e) => setSettings({ ...settings, SEND_EMAILS: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="TRUE">TRUE (Enabled)</option>
                <option value="FALSE">FALSE (Paused)</option>
              </select>
            </div>

            <div>
              <label htmlFor="sTz" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Timezone (TIMEZONE)
              </label>
              <input
                id="sTz"
                type="text"
                value={settings.TIMEZONE || 'Asia/Kolkata'}
                onChange={(e) => setSettings({ ...settings, TIMEZONE: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="sMaxDays" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Max Roster Days (MAX_ROSTER_DAYS)
              </label>
              <input
                id="sMaxDays"
                type="number"
                min={1}
                max={62}
                value={settings.MAX_ROSTER_DAYS || '31'}
                onChange={(e) => setSettings({ ...settings, MAX_ROSTER_DAYS: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="sMinFloor" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Min On-Floor Warning (MIN_ON_FLOOR)
              </label>
              <input
                id="sMinFloor"
                type="number"
                min={0}
                value={settings.MIN_ON_FLOOR || '6'}
                onChange={(e) => setSettings({ ...settings, MIN_ON_FLOOR: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving}
              className="btn-3d-primary inline-flex items-center justify-center gap-1.5 px-5 py-2.5 text-xs font-semibold rounded-xl min-h-[44px] w-full sm:w-auto"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>
      )}

      {/* CENTRALIZED GOOGLE SHEET DATABASE (SUPER ADMIN) */}
      {subTab === 'sheet_db' && (
        <GoogleSheetDbPanel
          onNotify={onNotify}
          onDatabasePulled={() => {
            loadAll();
            if (onDatabasePulled) onDatabasePulled();
          }}
        />
      )}

      {/* SHIFT CODES MANAGEMENT (SUPER ADMIN) */}
      {subTab === 'shifts' && (
        <div className="space-y-4">
          {/* Quick-Add New Shift Form */}
          <form onSubmit={handleAddShiftCode} className="surface-3d rounded-2xl p-5 space-y-4">
            <div>
              <h3 className="text-sm sm:text-base font-bold text-slate-900">Add New Shift</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Super Admin right: add new shift timings or roster codes immediately across roster uploads, grid edits, and shift-wise attendance.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
              <div>
                <label htmlFor="newShCode" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Shift Code
                </label>
                <input
                  id="newShCode"
                  type="text"
                  value={newShiftCode}
                  onChange={(e) => setNewShiftCode(e.target.value)}
                  placeholder="16:00-01:00"
                  required
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[42px]"
                />
              </div>
              <div>
                <label htmlFor="newShLabel" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Shift Name
                </label>
                <input
                  id="newShLabel"
                  type="text"
                  value={newShiftLabel}
                  onChange={(e) => setNewShiftLabel(e.target.value)}
                  placeholder="Late Evening"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white min-h-[42px]"
                />
              </div>
              <div>
                <label htmlFor="newShType" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Category
                </label>
                <select
                  id="newShType"
                  value={newShiftType}
                  onChange={(e) => setNewShiftType(e.target.value as ShiftCategory)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white min-h-[42px]"
                >
                  <option value="WORK">WORK (Scheduled)</option>
                  <option value="WO">WO (Week Off)</option>
                  <option value="LEAVE">LEAVE (Planned)</option>
                  <option value="COMP_OFF">COMP_OFF</option>
                </select>
              </div>
              <div>
                <label htmlFor="newShStart" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Start (HH:MM)
                </label>
                <input
                  id="newShStart"
                  type="text"
                  value={newShiftStart}
                  disabled={newShiftType !== 'WORK'}
                  onChange={(e) => setNewShiftStart(e.target.value)}
                  placeholder="16:00"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[42px] disabled:opacity-50"
                />
              </div>
              <div>
                <label htmlFor="newShEnd" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  End (HH:MM)
                </label>
                <input
                  id="newShEnd"
                  type="text"
                  value={newShiftEnd}
                  disabled={newShiftType !== 'WORK'}
                  onChange={(e) => setNewShiftEnd(e.target.value)}
                  placeholder="01:00"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[42px] disabled:opacity-50"
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Shift colour"
                  value={newShiftColour}
                  onChange={(e) => setNewShiftColour(e.target.value)}
                  className="w-10 h-[42px] border border-slate-300 rounded-xl cursor-pointer shrink-0 bg-white p-1"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="btn-3d-primary flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[42px] whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  Add Shift
                </button>
              </div>
            </div>
          </form>

          {/* Existing Shifts List & Bulk Edit */}
          <div className="surface-3d rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Configured Shifts ({shiftCodes.length})</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Edit labels, timings, or categories inline and click Save Changes, or remove a shift directly.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={handleSaveShiftCodes}
                className="btn-3d-emerald inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
              >
                <Save className="w-3.5 h-3.5" />
                Save Changes
              </button>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 roster-scroll">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">Code</th>
                    <th className="px-3 py-2.5 font-semibold">Label</th>
                    <th className="px-3 py-2.5 font-semibold">Type</th>
                    <th className="px-3 py-2.5 font-semibold">Start</th>
                    <th className="px-3 py-2.5 font-semibold">End</th>
                    <th className="px-3 py-2.5 font-semibold">Colour</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shiftCodes.map((sc, idx) => (
                    <tr key={`${sc.code}-${idx}`} className="hover:bg-indigo-50/30">
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={sc.code}
                          onChange={(e) => {
                            const next = [...shiftCodes];
                            next[idx] = { ...next[idx], code: e.target.value };
                            setShiftCodes(next);
                          }}
                          className="w-32 px-2.5 py-1.5 font-mono border border-slate-300 rounded-lg bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={sc.label}
                          onChange={(e) => {
                            const next = [...shiftCodes];
                            next[idx] = { ...next[idx], label: e.target.value };
                            setShiftCodes(next);
                          }}
                          className="w-36 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <select
                          value={sc.type}
                          onChange={(e) => {
                            const next = [...shiftCodes];
                            next[idx] = { ...next[idx], type: e.target.value as ShiftCodeRecord['type'] };
                            setShiftCodes(next);
                          }}
                          className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="WORK">WORK</option>
                          <option value="WO">WO</option>
                          <option value="LEAVE">LEAVE</option>
                          <option value="COMP_OFF">COMP_OFF</option>
                        </select>
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={sc.start}
                          placeholder="09:00"
                          onChange={(e) => {
                            const next = [...shiftCodes];
                            next[idx] = { ...next[idx], start: e.target.value };
                            setShiftCodes(next);
                          }}
                          className="w-20 px-2.5 py-1.5 font-mono border border-slate-300 rounded-lg bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={sc.end}
                          placeholder="18:00"
                          onChange={(e) => {
                            const next = [...shiftCodes];
                            next[idx] = { ...next[idx], end: e.target.value };
                            setShiftCodes(next);
                          }}
                          className="w-20 px-2.5 py-1.5 font-mono border border-slate-300 rounded-lg bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            value={sc.colour || '#E2E8F0'}
                            onChange={(e) => {
                              const next = [...shiftCodes];
                              next[idx] = { ...next[idx], colour: e.target.value };
                              setShiftCodes(next);
                            }}
                            className="w-7 h-7 border border-slate-300 rounded-lg cursor-pointer"
                          />
                          <span className="font-mono text-[11px] text-slate-500">{sc.colour}</span>
                        </div>
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <button
                          type="button"
                          disabled={saving || shiftCodes.length <= 1}
                          aria-label={`Remove shift ${sc.code}`}
                          onClick={() => handleRemoveShiftCode(sc.code)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 rounded-lg disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ATTENDANCE CODES MANAGEMENT (SUPER ADMIN) */}
      {subTab === 'attendance_codes' && (
        <div className="space-y-4">
          {/* Quick-Add New Attendance Code Form */}
          <form onSubmit={handleAddAttendanceCode} className="surface-3d rounded-2xl p-5 space-y-4">
            <div>
              <h3 className="text-sm sm:text-base font-bold text-slate-900">Add New Attendance Code</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Super Admin right: add custom attendance codes (such as Sick Leave, NCNS, Training, or On Duty). Each code&apos;s category automatically drives Daily Attendance and Shift/Day Shrinkage math.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
              <div>
                <label htmlFor="newAttCode" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Code ID
                </label>
                <input
                  id="newAttCode"
                  type="text"
                  value={newAttCode}
                  onChange={(e) => setNewAttCode(e.target.value.toUpperCase())}
                  placeholder="e.g. SL or NCNS"
                  required
                  maxLength={24}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[42px]"
                />
              </div>
              <div>
                <label htmlFor="newAttShort" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Short Button
                </label>
                <input
                  id="newAttShort"
                  type="text"
                  value={newAttShort}
                  onChange={(e) => setNewAttShort(e.target.value.toUpperCase())}
                  placeholder="e.g. SL"
                  maxLength={8}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[42px]"
                />
              </div>
              <div>
                <label htmlFor="newAttLabel" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Display Label
                </label>
                <input
                  id="newAttLabel"
                  type="text"
                  value={newAttLabel}
                  onChange={(e) => setNewAttLabel(e.target.value)}
                  placeholder="e.g. Sick Leave"
                  maxLength={40}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white min-h-[42px]"
                />
              </div>
              <div className="sm:col-span-2 lg:col-span-2">
                <label htmlFor="newAttCat" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Shrinkage &amp; FTE Category
                </label>
                <select
                  id="newAttCat"
                  value={newAttCategory}
                  onChange={(e) => setNewAttCategory(e.target.value as AttendanceCodeCategory)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white min-h-[42px]"
                >
                  {ATTENDANCE_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label} — {opt.hint}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Attendance code colour"
                  value={newAttColour}
                  onChange={(e) => setNewAttColour(e.target.value)}
                  className="w-10 h-[42px] border border-slate-300 rounded-xl cursor-pointer shrink-0 bg-white p-1"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="btn-3d-primary flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[42px] whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  Add Code
                </button>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={newAttQuick}
                onChange={(e) => setNewAttQuick(e.target.checked)}
                className="w-4 h-4 rounded accent-indigo-600"
              />
              Show in one-tap Quick Mark row in Daily Attendance
            </label>
          </form>

          {/* Existing Attendance Codes Table */}
          <div className="surface-3d rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Configured Attendance Codes ({attendanceCodes.length})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Edit labels, shrinkage categories, colours, or Quick Mark visibility and click Save Changes, or remove unused codes.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={handleSaveAttendanceCodes}
                className="btn-3d-emerald inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
              >
                <Save className="w-3.5 h-3.5" />
                Save Changes
              </button>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 roster-scroll">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">Code ID</th>
                    <th className="px-3 py-2.5 font-semibold">Short</th>
                    <th className="px-3 py-2.5 font-semibold">Label</th>
                    <th className="px-3 py-2.5 font-semibold">Shrinkage Category</th>
                    <th className="px-3 py-2.5 font-semibold">Colour</th>
                    <th className="px-3 py-2.5 font-semibold text-center">Quick Bar</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {attendanceCodes.map((ac, idx) => (
                    <tr key={`${ac.code}-${idx}`} className="hover:bg-indigo-50/30">
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={ac.code}
                          maxLength={24}
                          onChange={(e) => {
                            const next = [...attendanceCodes];
                            next[idx] = { ...next[idx], code: e.target.value.toUpperCase() };
                            setAttendanceCodes(next);
                          }}
                          className="w-28 px-2.5 py-1.5 font-mono border border-slate-300 rounded-lg bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={ac.short}
                          maxLength={8}
                          onChange={(e) => {
                            const next = [...attendanceCodes];
                            next[idx] = { ...next[idx], short: e.target.value.toUpperCase() };
                            setAttendanceCodes(next);
                          }}
                          className="w-16 px-2 py-1.5 font-mono border border-slate-300 rounded-lg bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={ac.label}
                          maxLength={40}
                          onChange={(e) => {
                            const next = [...attendanceCodes];
                            next[idx] = { ...next[idx], label: e.target.value };
                            setAttendanceCodes(next);
                          }}
                          className="w-32 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <select
                          value={ac.category}
                          onChange={(e) => {
                            const next = [...attendanceCodes];
                            next[idx] = {
                              ...next[idx],
                              category: e.target.value as AttendanceCodeCategory,
                            };
                            setAttendanceCodes(next);
                          }}
                          className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                        >
                          {ATTENDANCE_CATEGORY_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2.5 py-2">
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            value={ac.colour || '#29725F'}
                            onChange={(e) => {
                              const next = [...attendanceCodes];
                              next[idx] = { ...next[idx], colour: e.target.value };
                              setAttendanceCodes(next);
                            }}
                            className="w-7 h-7 border border-slate-300 rounded-lg cursor-pointer"
                          />
                          <span className="font-mono text-[11px] text-slate-500">{ac.colour}</span>
                        </div>
                      </td>
                      <td className="px-2.5 py-2 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Show ${ac.code} in quick mark row`}
                          checked={ac.showQuick}
                          onChange={(e) => {
                            const next = [...attendanceCodes];
                            next[idx] = { ...next[idx], showQuick: e.target.checked };
                            setAttendanceCodes(next);
                          }}
                          className="w-4 h-4 rounded accent-indigo-600"
                        />
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <button
                          type="button"
                          disabled={saving || attendanceCodes.length <= 1}
                          aria-label={`Remove attendance code ${ac.code}`}
                          onClick={() => handleRemoveAttendanceCode(ac.code)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 rounded-lg disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* AUDIT LOG */}
      {subTab === 'audit' && (
        <div className="surface-3d rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-200/80 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 bg-slate-50/70">
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-end gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">From</label>
                <input
                  type="date"
                  value={auditFrom}
                  onChange={(e) => setAuditFrom(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[40px]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">To</label>
                <input
                  type="date"
                  value={auditTo}
                  onChange={(e) => setAuditTo(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[40px]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">User EmpID</label>
                <input
                  type="text"
                  value={auditEmp}
                  onChange={(e) => setAuditEmp(e.target.value)}
                  placeholder="e.g. MGR001"
                  className="w-full sm:w-32 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[40px]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Action</label>
                <input
                  type="text"
                  value={auditAction}
                  onChange={(e) => setAuditAction(e.target.value)}
                  placeholder="e.g. APPROVE"
                  className="w-full sm:w-36 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[40px]"
                />
              </div>
              <button
                type="button"
                onClick={loadFilteredAudit}
                className="btn-3d-dark col-span-2 sm:col-span-1 px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
              >
                Apply Filters
              </button>
            </div>
            <button
              type="button"
              onClick={handleExportAuditCsv}
              className="btn-3d-secondary inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
            >
              <Download className="w-3.5 h-3.5 text-indigo-600" />
              Export CSV
            </button>
          </div>

          {/* Mobile Stacked Audit Cards */}
          <div className="md:hidden divide-y divide-slate-100 max-h-[65vh] overflow-y-auto">
            {auditLogs.map((l, idx) => (
              <div key={idx} className="p-4 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-indigo-700">{l.action}</span>
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    {formatTimestamp(l.timestamp)}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-700">
                  <strong>{l.empId}</strong> ({l.role}) · {l.entityType} / {l.entityId}
                </div>
                <div className="text-slate-600 leading-relaxed">{l.details}</div>
              </div>
            ))}
          </div>

          {/* Desktop Audit Table */}
          <div className="hidden md:block overflow-x-auto max-h-[60vh] roster-scroll">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-100 text-slate-700 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="px-4 py-3 font-semibold">Timestamp</th>
                  <th className="px-4 py-3 font-semibold">Actor</th>
                  <th className="px-4 py-3 font-semibold">Action</th>
                  <th className="px-4 py-3 font-semibold">Entity</th>
                  <th className="px-4 py-3 font-semibold">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((l, idx) => (
                  <tr key={idx} className="hover:bg-indigo-50/30 transition-colors">
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatTimestamp(l.timestamp)}
                    </td>
                    <td className="px-4 py-2.5 font-mono whitespace-nowrap">
                      <span className="font-bold text-slate-900">{l.empId}</span>{' '}
                      <span className="text-slate-500">({l.role})</span>
                    </td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-indigo-700 whitespace-nowrap">{l.action}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                      {l.entityType} / {l.entityId}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{l.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* EMAIL DISPATCH */}
      {subTab === 'notifications' && (
        <div className="surface-3d rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200/80 bg-slate-50/70">
            <h3 className="text-sm font-bold text-slate-900">Email Notification Dispatch Log</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Tracks every event triggered for MailApp notifications (respecting SEND_EMAILS={settings.SEND_EMAILS}).
            </p>
          </div>
          <div className="divide-y divide-slate-100">
            {notifications.length === 0 ? (
              <div className="p-8 text-xs text-slate-500">No notifications triggered yet.</div>
            ) : (
              notifications.map((n) => (
                <div key={n.id} className="p-4 sm:p-5 text-xs space-y-1.5 hover:bg-indigo-50/25 transition-colors">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-slate-900">{n.subject}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {n.event} ·{' '}
                      <span className={n.status === 'SENT' ? 'text-teal-700 font-bold' : 'text-amber-700 font-bold'}>
                        {n.status}
                      </span>{' '}
                      · {formatTimestamp(n.timestamp)}
                    </div>
                  </div>
                  <div className="text-slate-600 leading-relaxed">{n.bodyPreview}</div>
                  <div className="text-[11px] font-mono text-slate-500 break-all">
                    Recipients ({n.recipients.length}): {n.recipients.join(', ')}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
