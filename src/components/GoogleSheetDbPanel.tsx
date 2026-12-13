import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  Download,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  Rocket,
  Trash2,
} from 'lucide-react';
import { apiRequest, downloadTextFile, formatTimestamp } from '../api';
import type { GeneratedSheetBridgeResponse, SheetDbStatus } from '../types';

interface GoogleSheetDbPanelProps {
  onNotify: (msg: string, isError?: boolean) => void;
  onDatabasePulled?: () => void;
}

const SHEET_TABS_ORDER = [
  'Users',
  'Rosters',
  'RosterShifts',
  'Requests',
  'LeavePlans',
  'Attendance',
  'ShiftCodes',
  'AttendanceCodes',
  'Settings',
  'AuditLog',
  'UserAlerts',
  'Notifications',
];

export const GoogleSheetDbPanel: React.FC<GoogleSheetDbPanelProps> = ({
  onNotify,
  onDatabasePulled,
}) => {
  const [status, setStatus] = useState<SheetDbStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string>('');

  // Streamlined 2-step state
  const [bridgeUrl, setBridgeUrl] = useState('');
  const [sheetTitle, setSheetTitle] = useState('Vertex Global Services — Roster & Attendance Master DB');
  const [existingSheetInput, setExistingSheetInput] = useState('');
  const [showSetupWizard, setShowSetupWizard] = useState(true);
  const [showCodePreview, setShowCodePreview] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Ready-to-copy auto-creating Apps Script
  const [generated, setGenerated] = useState<GeneratedSheetBridgeResponse | null>(null);
  const [lastHardcodeEnv, setLastHardcodeEnv] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  // Explicit confirmation dialog for resetting hardcoded sheet
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const loadScript = async (opts?: { rotateSecret?: boolean; spreadsheetInput?: string; title?: string }) => {
    const res = await apiRequest<GeneratedSheetBridgeResponse>('/api/sheet-db/generate-script', {
      method: 'POST',
      body: {
        spreadsheetInput: opts?.spreadsheetInput ?? '',
        sheetTitle: opts?.title ?? sheetTitle,
        rotateSecret: Boolean(opts?.rotateSecret),
      },
    });
    setGenerated(res);
    return res;
  };

  const loadInitial = async () => {
    setLoading(true);
    try {
      const st = await apiRequest<SheetDbStatus>('/api/sheet-db/status');
      setStatus(st);
      if (st.bridgeUrl) setBridgeUrl(st.bridgeUrl);
      if (st.spreadsheetName) setSheetTitle(st.spreadsheetName);
      if (st.configured) {
        setShowSetupWizard(false);
      }
      // Pre-generate the ready-to-paste auto-creating Apps Script immediately (zero clicks needed)
      await loadScript({
        spreadsheetInput: st.spreadsheetId || '',
        title: st.spreadsheetName || 'Vertex Global Services — Roster & Attendance Master DB',
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load Google Sheet database settings.', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInitial();
  }, []);

  const copyText = (key: string, text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    onNotify(`Copied ${label} to clipboard.`);
    setTimeout(() => setCopiedKey(''), 1800);
  };

  const handleRegenerateScript = async (rotateSecret = false) => {
    setBusyAction('generate');
    try {
      await loadScript({
        rotateSecret,
        spreadsheetInput: existingSheetInput.trim(),
        title: sheetTitle.trim(),
      });
      onNotify(
        rotateSecret
          ? 'Generated a fresh bridge secret. Re-paste and re-deploy the script in Apps Script.'
          : 'Updated CentralizedSheetDB.gs with your sheet settings.',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update script.', true);
    } finally {
      setBusyAction('');
    }
  };

  const handleInitiateHardcodeFromUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bridgeUrl.trim()) {
      onNotify('Paste your deployed Apps Script Web App URL (ending in /exec).', true);
      return;
    }
    setBusyAction('init');
    try {
      const res = await apiRequest<{
        createdNew: boolean;
        pulledExisting?: boolean;
        spreadsheetId: string;
        spreadsheetName: string;
        spreadsheetUrl: string;
        status: SheetDbStatus;
        message: string;
        envSnippet?: string;
      }>('/api/sheet-db/init-from-url', {
        method: 'POST',
        body: {
          bridgeUrl: bridgeUrl.trim(),
          sheetTitle: sheetTitle.trim(),
          spreadsheetInput: existingSheetInput.trim(),
        },
      });
      setStatus(res.status);
      if (res.envSnippet) setLastHardcodeEnv(res.envSnippet);
      setShowSetupWizard(false);
      onNotify(res.message);
      if (res.pulledExisting && onDatabasePulled) {
        onDatabasePulled();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create Google Sheet & initiate hardcode.', true);
    } finally {
      setBusyAction('');
    }
  };

  const handleTestConnection = async () => {
    setBusyAction('test');
    try {
      const res = await apiRequest<{
        spreadsheetName: string;
        status: SheetDbStatus;
      }>('/api/sheet-db/test', { method: 'POST' });
      setStatus(res.status);
      onNotify(`Connected successfully to "${res.spreadsheetName}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Connection test failed.', true);
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmDisconnect = async () => {
    setConfirmDisconnect(false);
    setBusyAction('disconnect');
    try {
      const nextStatus = await apiRequest<SheetDbStatus>('/api/sheet-db/config', { method: 'DELETE' });
      setStatus(nextStatus);
      setBridgeUrl('');
      setExistingSheetInput('');
      setLastHardcodeEnv('');
      setShowSetupWizard(true);
      await loadScript({ rotateSecret: true });
      onNotify('Disconnected centralized Google Sheet hardcode. You can link or create a new sheet anytime.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Operation failed.', true);
    } finally {
      setBusyAction('');
    }
  };

  if (loading) {
    return (
      <div className="surface-3d rounded-2xl p-10 text-center text-xs text-slate-500">
        Preparing centralized Google Sheet database setup...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="surface-3d-light-panel rounded-2xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1.5 max-w-3xl">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
            <Database className="w-4 h-4 text-emerald-700" />
            <span>Centralized Google Sheet Database · Auto-Created via Apps Script · Zero Firebase / Zero Google Login</span>
          </div>
          <h3 className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900">
            {status?.configured
              ? `Hardcoded Master Sheet: ${status.spreadsheetName || status.spreadsheetId}`
              : '2-Step Setup: Auto-Create Master Google Sheet & Hardcode via Web App URL'}
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            {status?.configured
              ? `This single Google Sheet is permanently hardcoded on the server for all users (Super Admin, Managers, WFM, TLs, and Agents). Two-way sync is fully automated—changes auto-push to the sheet and sheet updates auto-pull every ${status.autoPullIntervalSec || 15}s and on startup with zero manual steps.`
              : 'You do not need to create a Google Sheet or copy any Sheet ID manually. Deploy our ready-made script once at script.new, paste the Web App URL below, and the app automatically creates your 12-tab Master Google Sheet with continuous two-way automatic push and pull sync.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {status?.configured && status.spreadsheetUrl && (
            <a
              href={status.spreadsheetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-3d-emerald inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-xl min-h-[42px] whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open Master Google Sheet
            </a>
          )}
          {status?.configured && (
            <button
              type="button"
              onClick={() => setShowSetupWizard((v) => !v)}
              className="btn-3d-secondary inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-xl min-h-[42px] whitespace-nowrap"
            >
              {showSetupWizard ? 'Hide Setup / Script' : 'Update URL / View Script'}
            </button>
          )}
        </div>
      </div>

      {/* Connected / Hardcoded Status Dashboard */}
      {status?.configured && (
        <div className="surface-3d rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
            <div className="rounded-xl border border-slate-200/90 bg-slate-50/80 p-3.5">
              <div className="text-[11px] font-semibold text-slate-500">Hardcoded Google Sheet ID</div>
              <div className="font-mono text-xs font-bold text-slate-900 mt-1 break-all">
                {status.spreadsheetId}
              </div>
              <div className="text-[11px] text-emerald-700 font-semibold mt-1 inline-flex items-center gap-1">
                <Lock className="w-3 h-3" />
                Hardcoded Permanently for All Users
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/90 bg-slate-50/80 p-3.5">
              <div className="text-[11px] font-semibold text-slate-500">Two-Way Sync Mode</div>
              <div className="text-sm font-extrabold text-emerald-700 mt-1">
                Automatic Push &amp; Pull Active
              </div>
              <div className="text-[11px] text-slate-600 mt-1">
                Auto-push on every change · Auto-pull every {status.autoPullIntervalSec || 15}s &amp; on startup
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/90 bg-slate-50/80 p-3.5">
              <div className="text-[11px] font-semibold text-slate-500">Automatic Sync Activity</div>
              <div className="font-mono text-xs font-bold text-slate-900 mt-1 tabular-nums">
                Push: {status.lastPushAt ? formatTimestamp(status.lastPushAt) : 'Automatic'}
              </div>
              <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
                Pull: {status.lastPullAt ? formatTimestamp(status.lastPullAt) : 'Automatic'}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/90 bg-slate-50/80 p-3.5">
              <div className="text-[11px] font-semibold text-slate-500">Bridge Security</div>
              <div className="font-mono text-xs font-bold text-slate-900 mt-1">
                {status.secretMasked || 'Protected'}
              </div>
              <div
                className={`text-[11px] font-semibold mt-1 ${
                  status.lastStatus === 'ERROR' ? 'text-rose-700' : 'text-emerald-700'
                }`}
              >
                {status.lastStatus === 'ERROR'
                  ? 'Last sync reported an issue'
                  : 'Verified Apps Script HTTPS bridge'}
              </div>
            </div>
          </div>

          {status.lastError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/80 px-4 py-3 text-xs text-rose-800">
              <strong>Last sync message:</strong> {status.lastError}
            </div>
          )}

          {/* 12 Tabs Row Counts */}
          <div>
            <div className="text-xs font-bold text-slate-800 mb-2">
              Centralized Google Sheet Database Tabs (12 Readable Tables + Hidden Full Snapshot)
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
              {SHEET_TABS_ORDER.map((tab) => (
                <div
                  key={tab}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 flex items-center justify-between gap-2"
                >
                  <span className="font-mono text-[11px] font-semibold text-slate-700 truncate">{tab}</span>
                  <span className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                    {status.tabCounts?.[tab] ?? 0}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {lastHardcodeEnv && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800">
                  Saved Hardcode Configuration (Active on Server)
                </span>
                <button
                  type="button"
                  onClick={() => copyText('env', lastHardcodeEnv, 'Hardcode configuration block')}
                  className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-xl"
                >
                  {copiedKey === 'env' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  Copy Backup Config
                </button>
              </div>
              <pre className="p-3 text-[11px] font-mono text-slate-100 bg-slate-950 rounded-xl overflow-x-auto">
                {lastHardcodeEnv}
              </pre>
            </div>
          )}

          {/* Action Buttons — No manual push/pull; sync runs automatically both ways */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1 border-t border-slate-200/80">
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={handleTestConnection}
              className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'test' ? 'animate-spin' : ''}`} />
              {busyAction === 'test' ? 'Testing...' : 'Test Connection'}
            </button>
            <span className="text-[11px] text-slate-500 font-medium">
              Both push and pull run automatically in the background—no manual sync needed.
            </span>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => setConfirmDisconnect(true)}
              className="btn-3d-danger ml-auto inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Reset / Change Sheet
            </button>
          </div>
        </div>
      )}

      {/* ULTRA-SIMPLE 2-STEP WIZARD */}
      {showSetupWizard && (
        <div className="space-y-4">
          {/* STEP 1: Copy Ready Script & Deploy at script.new */}
          <div className="surface-3d rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-xl bg-slate-800 text-white font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                1
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <h4 className="text-sm sm:text-base font-bold text-slate-900">
                  Copy the Auto-Creating Script &amp; Deploy Once in Google Apps Script
                </h4>
                <p className="text-xs text-slate-600 leading-relaxed">
                  No need to create a Google Sheet beforehand—this script creates the Master Google Sheet and all 12
                  database tabs automatically as soon as you paste the Web App URL in Step 2.
                </p>
              </div>
            </div>

            {/* Primary 1-click action row */}
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={!generated || Boolean(busyAction)}
                onClick={() => generated && copyText('script', generated.script, 'CentralizedSheetDB.gs')}
                className="btn-3d-primary inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-xl min-h-[44px]"
              >
                {copiedKey === 'script' ? (
                  <Check className="w-4 h-4 text-emerald-300" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
                {copiedKey === 'script' ? 'Script Copied!' : '1. Copy Ready Script'}
              </button>

              <a
                href="https://script.new"
                target="_blank"
                rel="noopener noreferrer"
                className="btn-3d-emerald inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-xl min-h-[44px]"
              >
                <ExternalLink className="w-4 h-4" />
                2. Open script.new (Apps Script)
              </a>

              <button
                type="button"
                disabled={!generated}
                onClick={() =>
                  generated &&
                  downloadTextFile('CentralizedSheetDB.gs', generated.script, 'text/plain;charset=utf-8')
                }
                className="btn-3d-secondary inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold rounded-xl min-h-[44px]"
              >
                <Download className="w-3.5 h-3.5" />
                Download .gs
              </button>

              <button
                type="button"
                onClick={() => setShowCodePreview((v) => !v)}
                className="btn-3d-secondary inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold rounded-xl min-h-[44px]"
              >
                {showCodePreview ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                {showCodePreview ? 'Hide Script Code' : 'Preview Script'}
              </button>
            </div>

            {/* 3 quick bullets inside Step 1 */}
            <div className="rounded-xl border border-slate-200/90 bg-slate-50/80 p-4">
              <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-700 leading-relaxed">
                <li>
                  In the new <strong>script.new</strong> tab, select all code in <span className="font-mono">Code.gs</span>,
                  paste the copied script, and press <strong>Ctrl+S</strong> (Save).
                </li>
                <li>
                  Click <strong>Deploy → New deployment</strong> → gear icon → select <strong>Web app</strong>.
                </li>
                <li>
                  Set <strong>Execute as: Me</strong> and <strong>Who has access: Anyone</strong> → click{' '}
                  <strong>Deploy</strong> (approve the one-time Google prompt) → copy the{' '}
                  <strong>Web app URL</strong> (ends with <span className="font-mono">/exec</span>).
                </li>
              </ol>
            </div>

            {showCodePreview && generated && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>
                    Shared secret embedded automatically:{' '}
                    <span className="font-mono font-semibold text-slate-700">
                      {generated.bridgeSecret.slice(0, 6)}••••••••{generated.bridgeSecret.slice(-4)}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => handleRegenerateScript(true)}
                    className="inline-flex items-center gap-1 text-indigo-700 font-semibold hover:underline"
                  >
                    <KeyRound className="w-3 h-3" />
                    Rotate Secret
                  </button>
                </div>
                <pre className="p-4 text-[11px] leading-relaxed font-mono text-slate-100 bg-slate-950 rounded-xl overflow-auto max-h-64 roster-scroll">
                  <code>{generated.script}</code>
                </pre>
              </div>
            )}
          </div>

          {/* STEP 2: Paste Web App URL -> Auto-Create Google Sheet & Initiate Hardcode */}
          <form onSubmit={handleInitiateHardcodeFromUrl} className="surface-3d rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-xl bg-emerald-700 text-white font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                2
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <h4 className="text-sm sm:text-base font-bold text-slate-900">
                  Paste Web App URL to Auto-Create Google Sheet &amp; Initiate Permanent Hardcode
                </h4>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Paste the deployed <span className="font-mono font-semibold">/exec</span> URL below and click one
                  button. The app will automatically create your Master Google Sheet in your Google Drive, build all 12
                  tabs, sync your live data, and permanently hardcode it centrally for every user.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
              <div className="lg:col-span-7">
                <label htmlFor="webAppUrlInput" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Apps Script Web App URL (required)
                </label>
                <input
                  id="webAppUrlInput"
                  type="url"
                  required
                  value={bridgeUrl}
                  onChange={(e) => setBridgeUrl(e.target.value)}
                  placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                  className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div className="lg:col-span-5">
                <label htmlFor="newSheetTitleInput" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Master Google Sheet Name (auto-created)
                </label>
                <input
                  id="newSheetTitleInput"
                  type="text"
                  value={sheetTitle}
                  onChange={(e) => setSheetTitle(e.target.value)}
                  placeholder="Vertex Global Services — Roster & Attendance Master DB"
                  className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs font-medium text-emerald-800">
                Two-way automatic sync is always enabled: app updates auto-push and sheet updates auto-pull every 15s &amp; on startup.
              </div>

              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
              >
                {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                Use an existing Google Sheet instead (Optional)
              </button>
            </div>

            {showAdvanced && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4">
                <label htmlFor="existingSheetOpt" className="block text-xs font-semibold text-slate-700 mb-1">
                  Existing Google Sheet URL or ID (leave blank to auto-create new sheet)
                </label>
                <input
                  id="existingSheetOpt"
                  type="text"
                  value={existingSheetInput}
                  onChange={(e) => setExistingSheetInput(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/.../edit"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[40px]"
                />
              </div>
            )}

            <div className="pt-1">
              <button
                type="submit"
                disabled={Boolean(busyAction)}
                className="btn-3d-emerald inline-flex items-center justify-center gap-2 px-5 py-3 text-xs font-bold rounded-xl min-h-[46px] w-full sm:w-auto"
              >
                <Rocket className="w-4 h-4" />
                {busyAction === 'init'
                  ? 'Creating Master Sheet & Hardcoding...'
                  : 'Create Google Sheet & Initiate Hardcode'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirmation Modal for Disconnect / Reset */}
      {confirmDisconnect && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="surface-3d rounded-2xl max-w-md w-full p-5 sm:p-6 space-y-4">
            <h4 className="text-base font-extrabold text-slate-900">
              Reset &amp; Disconnect Hardcoded Google Sheet?
            </h4>
            <p className="text-xs text-slate-600 leading-relaxed">
              This clears the hardcoded Google Sheet binding on the server so you can create or connect a different
              sheet. Your existing Google Sheet remains safe in Google Drive.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDisconnect(false)}
                className="btn-3d-secondary px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDisconnect}
                className="btn-3d-danger px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
              >
                Reset Hardcode
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
