import {
  AUTO_PULL_INTERVAL_SEC,
  getEffectiveSheetDbConfig,
  loadStoredSheetConfig,
  saveStoredSheetConfig,
  toPublicSheetDbStatus,
  type EffectiveSheetDbConfig,
  type PublicSheetDbStatus,
} from './sheetConfig.ts';
import {
  clearTableCache,
  loadDb,
  registerDbSaveHook,
  replaceLoadedDb,
  saveDb,
  withLock,
} from './db.ts';
import { destroySessionsForUser } from './auth.ts';
import type { DatabaseSchema } from './types.ts';

interface BridgeResponse {
  ok: boolean;
  error?: string;
  empty?: boolean;
  createdNew?: boolean;
  updatedAt?: string;
  syncedAt?: string;
  spreadsheetId?: string;
  spreadsheetName?: string;
  spreadsheetUrl?: string;
  hasSnapshot?: boolean;
  tabCounts?: Record<string, number>;
  db?: DatabaseSchema;
  usersSheetRows?: string[][];
}

const IS_SERVERLESS_RUNTIME = Boolean(
  process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL,
);
const REQUEST_TIMEOUT_MS = IS_SERVERLESS_RUNTIME ? 20000 : 55000;
const DEFAULT_BRIDGE_RETRIES = IS_SERVERLESS_RUNTIME ? 2 : 3;
const AUTO_SYNC_DEBOUNCE_MS = 1800;
const AUTO_PULL_INTERVAL_MS = AUTO_PULL_INTERVAL_SEC * 1000;
const PRE_MUTATION_REFRESH_MS = 4000;
const FAILED_PUSH_RETRY_MS = 10000;

let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let retryPushTimer: ReturnType<typeof setTimeout> | null = null;
let syncInFlight = false;
let pendingResync = false;
let pushInFlightPromise: Promise<void> | null = null;
let localMutationSeq = 0;
let lastSyncedMutationSeq = 0;
let lastCloudTouchMs = 0;

let pullInFlight = false;
let autoPullTimer: ReturnType<typeof setInterval> | null = null;
let lastKnownSheetUpdatedAt = '';
let initialHydrationSucceeded = false;
let initialHydrationPromise: Promise<boolean> | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPermanentBridgeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    msg.includes('Unauthorized:') ||
    msg.includes('invalid bridge secret') ||
    msg.includes('sign-in page') ||
    msg.includes('not configured yet')
  );
}

function isRemoteStrictlyNewer(remoteIso: string, localIso: string): boolean {
  const r = String(remoteIso || '').trim();
  const l = String(localIso || '').trim();
  if (!r) return false;
  if (!l) return true;
  if (r === l) return false;
  const rMs = Date.parse(r);
  const lMs = Date.parse(l);
  if (!Number.isNaN(rMs) && !Number.isNaN(lMs)) {
    return rMs > lMs;
  }
  return r > l;
}

export function getLocalMutationSeq(): number {
  return localMutationSeq;
}

export function isCloudHydrated(): boolean {
  return initialHydrationSucceeded;
}

export function hasUnsyncedLocalChanges(): boolean {
  return (
    localMutationSeq > lastSyncedMutationSeq ||
    syncInFlight ||
    pendingResync ||
    autoSyncTimer !== null
  );
}

function hasPendingLocalPush(): boolean {
  return hasUnsyncedLocalChanges();
}

export function markCloudHydrated(): void {
  initialHydrationSucceeded = true;
  lastSyncedMutationSeq = localMutationSeq;
  lastCloudTouchMs = Date.now();
}

export function resetCloudSyncState(): void {
  stopAutoPullLoop();
  initialHydrationSucceeded = false;
  initialHydrationPromise = null;
  lastSyncedMutationSeq = localMutationSeq;
  lastCloudTouchMs = 0;
}

function dbHasMeaningfulProductionData(db: DatabaseSchema): boolean {
  return (
    (Array.isArray(db.users) && db.users.length > 1) ||
    (Array.isArray(db.rosters) && db.rosters.length > 0) ||
    (Array.isArray(db.rosterShifts) && db.rosterShifts.length > 0) ||
    (Array.isArray(db.requests) && db.requests.length > 0) ||
    (Array.isArray(db.leavePlans) && db.leavePlans.length > 0) ||
    (Array.isArray(db.attendance) && db.attendance.length > 0)
  );
}

function scheduleRetryPush(delayMs = FAILED_PUSH_RETRY_MS): void {
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured || !initialHydrationSucceeded) return;
  if (retryPushTimer) return;
  retryPushTimer = setTimeout(() => {
    retryPushTimer = null;
    if (localMutationSeq > lastSyncedMutationSeq) {
      void flushPendingSheetSyncNow().catch((err) => {
        console.error(
          '[GoogleSheetDB] Scheduled retry push failed:',
          err instanceof Error ? err.message : err,
        );
      });
    }
  }, delayMs);
  if (typeof retryPushTimer.unref === 'function') {
    retryPushTimer.unref();
  }
}

function str(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v);
}

/**
 * Converts the in-memory DatabaseSchema into 12 clean 2D matrices for Google Sheets tabs.
 * Stores salted scrypt PasswordHash + PasswordSalt directly inside the Users tab
 * (never plaintext passwords) alongside _SystemSnapshot so user login credentials
 * persist reliably across republishes and sync cycles.
 */
export function buildSheetTables(db: DatabaseSchema): Record<string, string[][]> {
  const usersRows: string[][] = [
    [
      'EmpID',
      'Name',
      'Email',
      'Role',
      'Designation',
      'Team',
      'TL_ID',
      'Status',
      'CanFinalApprove',
      'CanUploadSupportRoster',
      'CanApproveLeavePlan',
      'CanModifyApprovedLeave',
      'CanEditApprovedRoster',
      'PasswordHash',
      'PasswordSalt',
      'PasswordUpdatedAt',
      'MustChangePwd',
      'CreatedAt',
      'UpdatedAt',
    ],
    ...(db.users || []).map((u) => [
      str(u.empId),
      str(u.name),
      str(u.email),
      str(u.role),
      str(u.designation),
      str(u.team),
      str(u.tlId),
      str(u.status),
      u.canFinalApprove ? 'TRUE' : 'FALSE',
      u.canUploadSupportRoster ? 'TRUE' : 'FALSE',
      u.canApproveLeavePlan ? 'TRUE' : 'FALSE',
      u.canModifyApprovedLeave || u.role === 'SUPER_ADMIN' ? 'TRUE' : 'FALSE',
      u.canEditApprovedRoster || u.role === 'SUPER_ADMIN' ? 'TRUE' : 'FALSE',
      str(u.passwordHash),
      str(u.salt),
      str(u.passwordUpdatedAt),
      u.mustChangePwd ? 'TRUE' : 'FALSE',
      str(u.createdAt),
      str(u.updatedAt),
    ]),
  ];

  const rostersRows: string[][] = [
    [
      'RosterID',
      'Title',
      'StartDate',
      'Days',
      'Status',
      'CreatedBy',
      'CreatedAt',
      'ReviewWindowHours',
      'ReviewWindowSetBy',
      'ReviewDeadlineAt',
      'AutoFinalized',
      'PublishedBy',
      'PublishedAt',
      'SubmittedBy',
      'SubmittedAt',
      'ApprovedBy',
      'ApprovedAt',
      'ManagerNote',
    ],
    ...(db.rosters || []).map((r) => [
      str(r.rosterId),
      str(r.title),
      str(r.startDate),
      str(r.days),
      str(r.status),
      str(r.createdBy),
      str(r.createdAt),
      r.reviewWindowHours !== undefined ? str(r.reviewWindowHours) : '',
      str(r.reviewWindowSetBy),
      str(r.reviewDeadlineAt),
      r.autoFinalized ? 'TRUE' : 'FALSE',
      str(r.publishedBy),
      str(r.publishedAt),
      str(r.submittedBy),
      str(r.submittedAt),
      str(r.approvedBy),
      str(r.approvedAt),
      str(r.managerNote),
    ]),
  ];

  const rosterShiftsRows: string[][] = [
    ['RosterID', 'EmpID', 'Date', 'Shift', 'OriginalShift', 'UpdatedBy', 'UpdatedAt'],
    ...(db.rosterShifts || []).map((s) => [
      str(s.rosterId),
      str(s.empId),
      str(s.date),
      str(s.shift),
      str(s.originalShift),
      str(s.updatedBy),
      str(s.updatedAt),
    ]),
  ];

  const requestsRows: string[][] = [
    [
      'ReqID',
      'RosterID',
      'Type',
      'EmpID',
      'PeerEmpID',
      'Date',
      'Date2',
      'NewShift',
      'LeaveType',
      'Reason',
      'Status',
      'RaisedBy',
      'RaisedAt',
      'ActionBy',
      'ActionAt',
      'ActionNote',
    ],
    ...(db.requests || []).map((req) => [
      str(req.reqId),
      str(req.rosterId),
      str(req.type),
      str(req.empId),
      str(req.peerEmpId),
      str(req.date),
      str(req.date2),
      str(req.newShift),
      str(req.leaveType),
      str(req.reason),
      str(req.status),
      str(req.raisedBy),
      str(req.raisedAt),
      str(req.actionBy),
      str(req.actionAt),
      str(req.actionNote),
    ]),
  ];

  const leavePlansRows: string[][] = [
    [
      'PlanID',
      'EmpID',
      'EmpName',
      'Team',
      'DesignatedTL',
      'TargetWeekStart',
      'TargetWeekEnd',
      'Dates',
      'LeaveType',
      'Reason',
      'Status',
      'SubmittedAt',
      'TLActionBy',
      'TLActionAt',
      'TLNote',
      'ManagerActionBy',
      'ManagerActionAt',
      'ManagerNote',
      'RosterMarked',
      'RosterMarkedRosterID',
      'CancelledBy',
      'CancelledAt',
      'CancelReason',
      'ModifiedBy',
      'ModifiedAt',
      'ModifyNote',
    ],
    ...(db.leavePlans || []).map((lp) => [
      str(lp.planId),
      str(lp.empId),
      str(lp.empName),
      str(lp.team),
      str(lp.tlId),
      str(lp.targetWeekStart),
      str(lp.targetWeekEnd),
      Array.isArray(lp.dates) ? lp.dates.join(', ') : '',
      str(lp.leaveType),
      str(lp.reason),
      str(lp.status),
      str(lp.createdAt),
      str(lp.tlReviewedBy),
      str(lp.tlReviewedAt),
      str(lp.tlComment),
      str(lp.finalDecidedBy),
      str(lp.finalDecidedAt),
      str(lp.finalComment),
      lp.rosterMarked ? 'TRUE' : 'FALSE',
      str(lp.rosterMarkedRosterId),
      str(lp.cancelledBy),
      str(lp.cancelledAt),
      str(lp.cancelReason),
      str(lp.modifiedBy),
      str(lp.modifiedAt),
      str(lp.modifyNote),
    ]),
  ];

  const attendanceRows: string[][] = [
    ['Date', 'EmpID', 'Status', 'CheckIn', 'CheckOut', 'RosterShift', 'Note', 'MarkedBy', 'MarkedByRole', 'MarkedAt'],
    ...(db.attendance || []).map((a) => [
      str(a.date),
      str(a.empId),
      str(a.status),
      str(a.checkIn),
      str(a.checkOut),
      str(a.rosterShift),
      str(a.note),
      str(a.markedBy),
      str(a.markedByRole),
      str(a.markedAt),
    ]),
  ];

  const shiftCodesRows: string[][] = [
    ['Code', 'Label', 'Type', 'Start', 'End', 'Colour'],
    ...(db.shiftCodes || []).map((sc) => [
      str(sc.code),
      str(sc.label),
      str(sc.type),
      str(sc.start),
      str(sc.end),
      str(sc.colour),
    ]),
  ];

  const attendanceCodesRows: string[][] = [
    ['Code', 'Short', 'Label', 'Category', 'Colour', 'ShowQuick'],
    ...(db.attendanceCodes || []).map((ac) => [
      str(ac.code),
      str(ac.short),
      str(ac.label),
      str(ac.category),
      str(ac.colour),
      ac.showQuick ? 'TRUE' : 'FALSE',
    ]),
  ];

  const settingsRows: string[][] = [
    ['Key', 'Value'],
    ...Object.entries(db.settings || {}).map(([k, v]) => [str(k), str(v)]),
  ];

  const auditLogRows: string[][] = [
    ['Timestamp', 'EmpID', 'Role', 'Action', 'EntityType', 'EntityID', 'Details'],
    ...(db.auditLog || []).slice(0, 2000).map((l) => [
      str(l.timestamp),
      str(l.empId),
      str(l.role),
      str(l.action),
      str(l.entityType),
      str(l.entityId),
      str(l.details),
    ]),
  ];

  const userAlertsRows: string[][] = [
    ['ID', 'Event', 'RosterID', 'Title', 'Message', 'TargetRoles', 'TargetEmpIDs', 'CreatedBy', 'CreatedAt'],
    ...(db.userAlerts || []).slice(0, 300).map((al) => [
      str(al.id),
      str(al.event),
      str(al.rosterId),
      str(al.title),
      str(al.message),
      (al.targetRoles || []).join(', '),
      (al.targetEmpIds || []).join(', '),
      str(al.createdBy),
      str(al.createdAt),
    ]),
  ];

  const notificationsRows: string[][] = [
    ['ID', 'Timestamp', 'Event', 'Recipients', 'Subject', 'Status'],
    ...(db.notifications || []).slice(0, 250).map((n) => [
      str(n.id),
      str(n.timestamp),
      str(n.event),
      (n.recipients || []).join(', '),
      str(n.subject),
      str(n.status),
    ]),
  ];

  return {
    Users: usersRows,
    Rosters: rostersRows,
    RosterShifts: rosterShiftsRows,
    Requests: requestsRows,
    LeavePlans: leavePlansRows,
    Attendance: attendanceRows,
    ShiftCodes: shiftCodesRows,
    AttendanceCodes: attendanceCodesRows,
    Settings: settingsRows,
    AuditLog: auditLogRows,
    UserAlerts: userAlertsRows,
    Notifications: notificationsRows,
  };
}

async function callSheetBridgeOnce(
  cfg: Pick<EffectiveSheetDbConfig, 'bridgeUrl' | 'secret'>,
  payload: Record<string, unknown>,
): Promise<BridgeResponse> {
  if (!cfg.bridgeUrl || !cfg.secret) {
    throw new Error('Centralized Google Sheet Bridge URL and secret are not configured yet.');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(cfg.bridgeUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        // Apps Script web apps accept text/plain cleanly across Google's 302 redirect
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({ ...payload, secret: cfg.secret }),
      signal: controller.signal,
    });

    const text = await res.text();
    let parsed: BridgeResponse;
    try {
      parsed = JSON.parse(text) as BridgeResponse;
    } catch {
      if (text.includes('accounts.google.com') || text.includes('Sign in')) {
        throw new Error(
          'Google Apps Script returned a sign-in page instead of JSON. In Apps Script Deploy settings, set "Execute as: Me" and "Who has access: Anyone".',
        );
      }
      throw new Error(
        `Unexpected response from Google Sheet bridge (HTTP ${res.status}). Check that you pasted the deployed Web App /exec URL.`,
      );
    }

    if (!parsed.ok) {
      throw new Error(parsed.error || 'Google Sheet bridge returned an error.');
    }
    return parsed;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Timed out while contacting the Google Sheet bridge. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

async function callSheetBridge(
  cfg: Pick<EffectiveSheetDbConfig, 'bridgeUrl' | 'secret'>,
  payload: Record<string, unknown>,
  maxAttempts = DEFAULT_BRIDGE_RETRIES,
): Promise<BridgeResponse> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await callSheetBridgeOnce(cfg, payload);
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts || isPermanentBridgeError(err)) {
        throw err;
      }
      await sleep(1200 * attempt);
    }
  }
  throw lastError;
}

function updateSyncTelemetry(patch: {
  spreadsheetName?: string;
  lastPushAt?: string;
  lastPullAt?: string;
  lastKnownSheetUpdatedAt?: string;
  lastStatus?: 'IDLE' | 'SYNCED' | 'ERROR';
  lastError?: string;
  tabCounts?: Record<string, number>;
}): void {
  const stored = loadStoredSheetConfig();
  saveStoredSheetConfig({
    ...stored,
    ...patch,
  });
}

export function getSheetDbStatus(): PublicSheetDbStatus {
  return toPublicSheetDbStatus(getEffectiveSheetDbConfig());
}

/**
 * Calls action='bootstrap' on the deployed Apps Script Web App URL.
 * If no spreadsheet ID is hardcoded yet, Apps Script automatically creates
 * a brand-new centralized Google Sheet with all 12 database tabs, locks its ID
 * inside ScriptProperties, and returns the created Sheet ID & URL.
 */
export async function bootstrapGoogleSheetFromUrl(input: {
  bridgeUrl: string;
  secret: string;
  sheetTitle?: string;
  spreadsheetId?: string;
}): Promise<{
  createdNew: boolean;
  spreadsheetId: string;
  spreadsheetName: string;
  spreadsheetUrl: string;
  hasSnapshot: boolean;
  tabCounts: Record<string, number>;
}> {
  const res = await callSheetBridge(
    { bridgeUrl: input.bridgeUrl, secret: input.secret },
    {
      action: 'bootstrap',
      sheetTitle: (input.sheetTitle || '').trim(),
      spreadsheetId: (input.spreadsheetId || '').trim(),
    },
  );
  if (!res.spreadsheetId) {
    throw new Error('Apps Script bridge did not return a Spreadsheet ID. Make sure you pasted the latest CentralizedSheetDB.gs script.');
  }
  return {
    createdNew: Boolean(res.createdNew),
    spreadsheetId: res.spreadsheetId,
    spreadsheetName: res.spreadsheetName || input.sheetTitle || 'Vertex Global Services — Roster & Attendance Master DB',
    spreadsheetUrl:
      res.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${res.spreadsheetId}/edit`,
    hasSnapshot: Boolean(res.hasSnapshot),
    tabCounts: res.tabCounts || {},
  };
}

export async function testGoogleSheetConnection(override?: {
  spreadsheetId?: string;
  bridgeUrl: string;
  secret: string;
}): Promise<{
  spreadsheetId: string;
  spreadsheetName: string;
  spreadsheetUrl: string;
  hasSnapshot: boolean;
  tabCounts: Record<string, number>;
}> {
  const effective = getEffectiveSheetDbConfig();
  const cfg = override
    ? { bridgeUrl: override.bridgeUrl, secret: override.secret }
    : { bridgeUrl: effective.bridgeUrl, secret: effective.secret };

  const res = await callSheetBridge(cfg, { action: 'ping' }, 2);

  if (
    override?.spreadsheetId &&
    res.spreadsheetId &&
    override.spreadsheetId !== res.spreadsheetId
  ) {
    throw new Error(
      `Spreadsheet ID mismatch: the deployed Apps Script points to "${res.spreadsheetId}" instead of "${override.spreadsheetId}". Make sure HARDCODED_SPREADSHEET_ID matches your Google Sheet.`,
    );
  }

  if (!override) {
    updateSyncTelemetry({
      spreadsheetName: res.spreadsheetName || effective.spreadsheetName,
      lastStatus: 'SYNCED',
      lastError: '',
      tabCounts: res.tabCounts || effective.tabCounts,
    });
  }

  return {
    spreadsheetId: res.spreadsheetId || override?.spreadsheetId || effective.spreadsheetId,
    spreadsheetName: res.spreadsheetName || 'Centralized Roster Database',
    spreadsheetUrl:
      res.spreadsheetUrl ||
      `https://docs.google.com/spreadsheets/d/${res.spreadsheetId || effective.spreadsheetId}/edit`,
    hasSnapshot: Boolean(res.hasSnapshot),
    tabCounts: res.tabCounts || {},
  };
}

export async function pushDbToGoogleSheet(
  dbOverride?: DatabaseSchema,
  options?: { allowBeforeHydration?: boolean },
): Promise<{
  syncedAt: string;
  spreadsheetName: string;
  tabCounts: Record<string, number>;
}> {
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) {
    throw new Error('Centralized Google Sheet database is not configured yet.');
  }

  // HARD SAFETY GUARD: Never allow a freshly started / republished container with
  // an unhydrated local file (or 1-user seed) to overwrite the Master Google Sheet.
  if (!initialHydrationSucceeded && !options?.allowBeforeHydration) {
    const hydrated = await ensureCloudHydrated({ maxAttempts: 2 });
    if (!hydrated) {
      throw new Error(
        'Blocked automatic push because initial sync from the Master Google Sheet has not completed yet. Stored records remain protected.',
      );
    }
  }

  const db = dbOverride || loadDb();
  const tables = buildSheetTables(db);
  const snapshotJson = JSON.stringify(db);

  try {
    const res = await callSheetBridge(cfg, {
      action: 'push',
      snapshotJson,
      tables,
    });
    const syncedAt = res.syncedAt || new Date().toISOString();
    lastKnownSheetUpdatedAt = syncedAt;
    lastCloudTouchMs = Date.now();
    initialHydrationSucceeded = true;
    updateSyncTelemetry({
      spreadsheetName: res.spreadsheetName || cfg.spreadsheetName,
      lastPushAt: syncedAt,
      lastKnownSheetUpdatedAt: syncedAt,
      lastStatus: 'SYNCED',
      lastError: '',
      tabCounts: res.tabCounts || cfg.tabCounts,
    });
    return {
      syncedAt,
      spreadsheetName: res.spreadsheetName || cfg.spreadsheetName || 'Centralized Roster Database',
      tabCounts: res.tabCounts || {},
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to push to Google Sheet.';
    updateSyncTelemetry({
      lastStatus: 'ERROR',
      lastError: msg,
    });
    throw err;
  }
}

export async function pullDbFromGoogleSheet(options?: { onlyIfNewer?: boolean }): Promise<{
  empty: boolean;
  applied: boolean;
  updatedAt: string;
  spreadsheetName: string;
  usersCount: number;
  rostersCount: number;
}> {
  const onlyIfNewer = Boolean(options?.onlyIfNewer);
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) {
    if (onlyIfNewer) {
      return {
        empty: true,
        applied: false,
        updatedAt: '',
        spreadsheetName: '',
        usersCount: 0,
        rostersCount: 0,
      };
    }
    throw new Error('Centralized Google Sheet database is not configured yet.');
  }

  // Never race an active/queued/unsynced local push during automatic polling
  if (onlyIfNewer && (hasPendingLocalPush() || pullInFlight)) {
    if (localMutationSeq > lastSyncedMutationSeq && !syncInFlight && !autoSyncTimer) {
      scheduleRetryPush(1000);
    }
    return {
      empty: false,
      applied: false,
      updatedAt: lastKnownSheetUpdatedAt || cfg.lastKnownSheetUpdatedAt || cfg.lastPushAt || '',
      spreadsheetName: cfg.spreadsheetName || 'Centralized Roster Database',
      usersCount: 0,
      rostersCount: 0,
    };
  }

  pullInFlight = true;
  const seqBeforePull = localMutationSeq;

  try {
    const res = await callSheetBridge(cfg, { action: 'pull' });
    const nowIso = new Date().toISOString();
    lastCloudTouchMs = Date.now();
    if (res.empty || !res.db) {
      initialHydrationSucceeded = true;
      updateSyncTelemetry({
        spreadsheetName: res.spreadsheetName || cfg.spreadsheetName,
        lastPullAt: nowIso,
        lastStatus: 'SYNCED',
        lastError: '',
      });
      if (onlyIfNewer && !hasPendingLocalPush() && dbHasMeaningfulProductionData(loadDb())) {
        scheduleAutoSyncToGoogleSheet();
      }
      return {
        empty: true,
        applied: false,
        updatedAt: '',
        spreadsheetName: res.spreadsheetName || cfg.spreadsheetName || 'Centralized Roster Database',
        usersCount: 0,
        rostersCount: 0,
      };
    }

    if (!Array.isArray(res.db.users) || !Array.isArray(res.db.rosters) || !res.db.settings) {
      throw new Error('Google Sheet snapshot is malformed or missing required tables.');
    }

    const remoteUpdatedAt = String(res.updatedAt || '').trim();
    const knownUpdatedAt =
      lastKnownSheetUpdatedAt || cfg.lastKnownSheetUpdatedAt || cfg.lastPushAt || '';

    if (onlyIfNewer) {
      // Abort applying if any local mutation happened while pull was in flight
      if (localMutationSeq !== seqBeforePull || hasPendingLocalPush()) {
        return {
          empty: false,
          applied: false,
          updatedAt: remoteUpdatedAt,
          spreadsheetName: res.spreadsheetName || cfg.spreadsheetName || 'Centralized Roster Database',
          usersCount: res.db.users.length,
          rostersCount: res.db.rosters.length,
        };
      }

      if (!isRemoteStrictlyNewer(remoteUpdatedAt, knownUpdatedAt)) {
        // Even if the Snapshot timestamp did not advance, check whether an admin directly
        // changed any employee's Status (ACTIVE/INACTIVE) in the Google Sheet Users tab.
        if (Array.isArray(res.usersSheetRows) && res.usersSheetRows.length >= 2) {
          const hdr = res.usersSheetRows[0].map((h) => String(h || '').trim().toLowerCase());
          const iEmp = hdr.indexOf('empid');
          const iStatus = hdr.indexOf('status');
          if (iEmp >= 0 && iStatus >= 0) {
            const sheetStatusMap = new Map<string, 'ACTIVE' | 'INACTIVE'>();
            for (let r = 1; r < res.usersSheetRows.length; r++) {
              const row = res.usersSheetRows[r] || [];
              const empKey = String(row[iEmp] || '').trim().toUpperCase();
              const rawStatus = String(row[iStatus] || '').trim().toUpperCase();
              if (!empKey || (rawStatus !== 'ACTIVE' && rawStatus !== 'INACTIVE')) continue;
              sheetStatusMap.set(empKey, rawStatus);
            }
            if (sheetStatusMap.size > 0) {
              await withLock(() => {
                if (localMutationSeq !== seqBeforePull || hasPendingLocalPush()) return;
                const localDb = loadDb();
                let statusChanged = false;
                for (const u of localDb.users) {
                  if (u.role === 'SUPER_ADMIN') continue;
                  const sheetStatus = sheetStatusMap.get(u.empId.toUpperCase());
                  if (!sheetStatus || sheetStatus === u.status) continue;
                  u.status = sheetStatus;
                  u.updatedAt = nowIso;
                  if (sheetStatus === 'INACTIVE') {
                    u.canFinalApprove = false;
                    u.canUploadSupportRoster = false;
                    u.canApproveLeavePlan = false;
                    u.canModifyApprovedLeave = false;
                    u.canEditApprovedRoster = false;
                    destroySessionsForUser(u.empId);
                  }
                  statusChanged = true;
                }
                if (statusChanged) {
                  saveDb(localDb, { skipSheetSync: true });
                  clearTableCache('users');
                }
              });
            }
          }
        }

        initialHydrationSucceeded = true;
        updateSyncTelemetry({
          spreadsheetName: res.spreadsheetName || cfg.spreadsheetName,
          lastPullAt: nowIso,
          lastStatus: 'SYNCED',
          lastError: '',
        });
        return {
          empty: false,
          applied: false,
          updatedAt: remoteUpdatedAt || knownUpdatedAt,
          spreadsheetName: res.spreadsheetName || cfg.spreadsheetName || 'Centralized Roster Database',
          usersCount: res.db.users.length,
          rostersCount: res.db.rosters.length,
        };
      }
    }

    // Reconcile salted credential hashes and employee Status (ACTIVE/INACTIVE) from the Users tab
    // if returned by the bridge, ensuring credentials persist and inactive users are disabled automatically.
    const incomingDb = res.db as DatabaseSchema;
    if (Array.isArray(res.usersSheetRows) && res.usersSheetRows.length >= 2) {
      const hdr = res.usersSheetRows[0].map((h) => String(h || '').trim().toLowerCase());
      const iEmp = hdr.indexOf('empid');
      const iHash = hdr.indexOf('passwordhash');
      const iSalt = hdr.indexOf('passwordsalt');
      const iPwdAt = hdr.indexOf('passwordupdatedat');
      const iMust = hdr.indexOf('mustchangepwd');
      const iStatus = hdr.indexOf('status');
      if (iEmp >= 0) {
        const sheetCredMap = new Map<
          string,
          { hash: string; salt: string; pwdAt: string; mustChange: boolean | null }
        >();
        const sheetStatusMap = new Map<string, 'ACTIVE' | 'INACTIVE'>();
        for (let r = 1; r < res.usersSheetRows.length; r++) {
          const row = res.usersSheetRows[r] || [];
          const empKey = String(row[iEmp] || '').trim().toUpperCase();
          if (!empKey) continue;
          if (iStatus >= 0) {
            const rawStatus = String(row[iStatus] || '').trim().toUpperCase();
            if (rawStatus === 'ACTIVE' || rawStatus === 'INACTIVE') {
              sheetStatusMap.set(empKey, rawStatus);
            }
          }
          if (iHash >= 0 && iSalt >= 0) {
            const hash = String(row[iHash] || '').trim();
            const salt = String(row[iSalt] || '').trim();
            if (hash && salt) {
              const pwdAt = iPwdAt >= 0 ? String(row[iPwdAt] || '').trim() : '';
              const mustRaw = iMust >= 0 ? String(row[iMust] || '').trim().toUpperCase() : '';
              const mustChange = mustRaw === 'TRUE' ? true : mustRaw === 'FALSE' ? false : null;
              sheetCredMap.set(empKey, { hash, salt, pwdAt, mustChange });
            }
          }
        }
        for (const u of incomingDb.users) {
          const empKey = u.empId.toUpperCase();
          const sc = sheetCredMap.get(empKey);
          if (sc) {
            const missingLocal = !u.passwordHash || !u.salt;
            const sheetIsNewer =
              Boolean(sc.pwdAt) && isRemoteStrictlyNewer(sc.pwdAt, u.passwordUpdatedAt || '');
            if (missingLocal || sheetIsNewer) {
              u.passwordHash = sc.hash;
              u.salt = sc.salt;
              if (sc.pwdAt) u.passwordUpdatedAt = sc.pwdAt;
              if (sc.mustChange !== null) u.mustChangePwd = sc.mustChange;
            }
          }
          if (u.role !== 'SUPER_ADMIN') {
            const sheetStatus = sheetStatusMap.get(empKey);
            if (sheetStatus) {
              u.status = sheetStatus;
            }
          }
        }
      }
    }

    // Normalize all incoming statuses and ensure INACTIVE users never carry elevated privileges
    for (const u of incomingDb.users) {
      u.status =
        u.role === 'SUPER_ADMIN'
          ? 'ACTIVE'
          : String(u.status || '').trim().toUpperCase() === 'INACTIVE'
            ? 'INACTIVE'
            : 'ACTIVE';
      if (u.status === 'INACTIVE') {
        u.canFinalApprove = false;
        u.canUploadSupportRoster = false;
        u.canApproveLeavePlan = false;
        u.canModifyApprovedLeave = false;
        u.canEditApprovedRoster = false;
      }
    }

    let applied = false;
    await withLock(() => {
      if (onlyIfNewer && (localMutationSeq !== seqBeforePull || hasPendingLocalPush())) {
        return;
      }
      replaceLoadedDb(incomingDb);
      for (const u of incomingDb.users) {
        if (u.status === 'INACTIVE') {
          destroySessionsForUser(u.empId);
        }
      }
      lastKnownSheetUpdatedAt = remoteUpdatedAt || nowIso;
      initialHydrationSucceeded = true;
      lastSyncedMutationSeq = localMutationSeq;
      applied = true;
    });

    if (applied) {
      updateSyncTelemetry({
        spreadsheetName: res.spreadsheetName || cfg.spreadsheetName,
        lastPullAt: nowIso,
        lastKnownSheetUpdatedAt: lastKnownSheetUpdatedAt,
        lastStatus: 'SYNCED',
        lastError: '',
        tabCounts: {
          Users: res.db.users.length,
          Rosters: res.db.rosters.length,
          RosterShifts: Array.isArray(res.db.rosterShifts) ? res.db.rosterShifts.length : 0,
          Requests: Array.isArray(res.db.requests) ? res.db.requests.length : 0,
          LeavePlans: Array.isArray(res.db.leavePlans) ? res.db.leavePlans.length : 0,
          Attendance: Array.isArray(res.db.attendance) ? res.db.attendance.length : 0,
          ShiftCodes: Array.isArray(res.db.shiftCodes) ? res.db.shiftCodes.length : 0,
          AttendanceCodes: Array.isArray(res.db.attendanceCodes) ? res.db.attendanceCodes.length : 0,
          Settings: Object.keys(res.db.settings || {}).length,
          AuditLog: Array.isArray(res.db.auditLog) ? res.db.auditLog.length : 0,
          UserAlerts: Array.isArray(res.db.userAlerts) ? res.db.userAlerts.length : 0,
          Notifications: Array.isArray(res.db.notifications) ? res.db.notifications.length : 0,
        },
      });
    }

    return {
      empty: false,
      applied,
      updatedAt: remoteUpdatedAt || nowIso,
      spreadsheetName: res.spreadsheetName || cfg.spreadsheetName || 'Centralized Roster Database',
      usersCount: res.db.users.length,
      rostersCount: res.db.rosters.length,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to pull from Google Sheet.';
    updateSyncTelemetry({
      lastStatus: 'ERROR',
      lastError: msg,
    });
    throw err;
  } finally {
    pullInFlight = false;
  }
}

/**
 * Deduplicated initial hydration from the Master Google Sheet.
 * Retries automatically so transient cold-start glitches on Cloud Run / republish
 * never leave the container serving or pushing a stale local snapshot.
 */
export async function ensureCloudHydrated(options?: { maxAttempts?: number }): Promise<boolean> {
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) return true;
  if (initialHydrationSucceeded) return true;
  if (initialHydrationPromise) return initialHydrationPromise;

  const maxAttempts = Math.max(1, options?.maxAttempts ?? 3);
  initialHydrationPromise = (async () => {
    lastKnownSheetUpdatedAt = cfg.lastKnownSheetUpdatedAt || cfg.lastPushAt || '';
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const pulled = await pullDbFromGoogleSheet();
        if (pulled.empty) {
          const currentLocal = loadDb();
          if (dbHasMeaningfulProductionData(currentLocal)) {
            await pushDbToGoogleSheet(currentLocal, { allowBeforeHydration: true });
            console.log(
              `[GoogleSheetDB] Seeded empty Master Google Sheet "${pulled.spreadsheetName}" with current database (${currentLocal.users.length} users, ${currentLocal.rosters.length} rosters).`,
            );
          } else {
            console.log(
              `[GoogleSheetDB] Master Google Sheet "${pulled.spreadsheetName}" is connected and ready (empty initial snapshot).`,
            );
          }
        } else {
          console.log(
            `[GoogleSheetDB] Hydrated centralized database from Master Google Sheet "${pulled.spreadsheetName}" (${pulled.usersCount} users, ${pulled.rostersCount} rosters).`,
          );
        }
        initialHydrationSucceeded = true;
        lastSyncedMutationSeq = localMutationSeq;
        lastCloudTouchMs = Date.now();
        return true;
      } catch (err) {
        console.warn(
          `[GoogleSheetDB] Hydration attempt ${attempt}/${maxAttempts} failed:`,
          err instanceof Error ? err.message : err,
        );
        if (attempt < maxAttempts && !isPermanentBridgeError(err)) {
          await sleep(1500 * attempt);
        } else {
          break;
        }
      }
    }
    return false;
  })().finally(() => {
    initialHydrationPromise = null;
  });

  return initialHydrationPromise;
}

/**
 * Ensures read requests always observe hydrated cloud data after cold start / republish,
 * and refreshes periodically if Cloud Run paused background timers while idle.
 */
export async function refreshCloudBeforeRead(): Promise<void> {
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) return;

  if (!initialHydrationSucceeded) {
    await ensureCloudHydrated({ maxAttempts: 3 });
    return;
  }

  const now = Date.now();
  if (
    now - lastCloudTouchMs >= AUTO_PULL_INTERVAL_MS &&
    !hasUnsyncedLocalChanges() &&
    !pullInFlight
  ) {
    lastCloudTouchMs = now;
    try {
      await pullDbFromGoogleSheet({ onlyIfNewer: true });
    } catch (err) {
      console.warn(
        '[GoogleSheetDB] On-demand read refresh skipped:',
        err instanceof Error ? err.message : err,
      );
    }
  }
}

/**
 * Ensures any mutating request operates on hydrated, up-to-date cloud state.
 * Refuses mutations if configured cloud DB has never hydrated (preventing stale container overwrites).
 */
export async function refreshCloudBeforeMutation(options?: { force?: boolean }): Promise<void> {
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) return;

  if (!initialHydrationSucceeded) {
    const ok = await ensureCloudHydrated({ maxAttempts: 3 });
    if (!ok) {
      throw new Error(
        'Unable to reach the centralized Master Google Sheet right now. Your change was paused to protect existing stored records—please retry in a moment.',
      );
    }
    return;
  }

  const now = Date.now();
  const shouldRefresh = Boolean(options?.force) || now - lastCloudTouchMs >= PRE_MUTATION_REFRESH_MS;
  if (shouldRefresh && !hasUnsyncedLocalChanges() && !pullInFlight) {
    try {
      await pullDbFromGoogleSheet({ onlyIfNewer: true });
    } catch (err) {
      console.warn(
        '[GoogleSheetDB] Pre-mutation cloud freshness check skipped:',
        err instanceof Error ? err.message : err,
      );
    }
  }
}

async function runSinglePushAttempt(): Promise<void> {
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) return;

  const seqAtStart = localMutationSeq;
  if (seqAtStart <= lastSyncedMutationSeq && !pendingResync) {
    return;
  }

  syncInFlight = true;
  pendingResync = false;
  try {
    await pushDbToGoogleSheet(loadDb());
    lastSyncedMutationSeq = Math.max(lastSyncedMutationSeq, seqAtStart);
    if (retryPushTimer) {
      clearTimeout(retryPushTimer);
      retryPushTimer = null;
    }
  } catch (err) {
    scheduleRetryPush(FAILED_PUSH_RETRY_MS);
    throw err;
  } finally {
    syncInFlight = false;
  }
}

async function flushAutoSync(options?: { targetSeq?: number; throwOnError?: boolean }): Promise<void> {
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) return;

  const desiredSeq = options?.targetSeq ?? localMutationSeq;

  while (true) {
    if (pushInFlightPromise) {
      pendingResync = localMutationSeq > lastSyncedMutationSeq;
      try {
        await pushInFlightPromise;
      } catch (err) {
        if (options?.throwOnError && desiredSeq > lastSyncedMutationSeq) {
          throw err;
        }
        return;
      }
      if (lastSyncedMutationSeq >= desiredSeq && localMutationSeq <= lastSyncedMutationSeq) {
        return;
      }
      continue;
    }

    if (localMutationSeq <= lastSyncedMutationSeq && !pendingResync) {
      return;
    }

    const activePromise = runSinglePushAttempt();
    pushInFlightPromise = activePromise;
    try {
      await activePromise;
    } catch (err) {
      console.error('[GoogleSheetDB] Cloud push failed:', err instanceof Error ? err.message : err);
      if (options?.throwOnError) {
        throw err;
      }
      return;
    } finally {
      if (pushInFlightPromise === activePromise) {
        pushInFlightPromise = null;
      }
    }

    if (localMutationSeq <= lastSyncedMutationSeq) {
      return;
    }
  }
}

export function scheduleAutoSyncToGoogleSheet(): void {
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) return;
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
  }
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    void flushAutoSync();
  }, AUTO_SYNC_DEBOUNCE_MS);
  if (typeof autoSyncTimer.unref === 'function') {
    autoSyncTimer.unref();
  }
}

/**
 * Starts the quiet background server loop that automatically pulls newer
 * centralized snapshots from the Master Google Sheet every 15 seconds.
 */
export function startAutoPullLoop(): void {
  if (autoPullTimer) return;
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) return;

  autoPullTimer = setInterval(() => {
    const latestCfg = getEffectiveSheetDbConfig();
    if (!latestCfg.configured) {
      stopAutoPullLoop();
      return;
    }
    if (!initialHydrationSucceeded) {
      void ensureCloudHydrated({ maxAttempts: 1 });
      return;
    }
    if (hasPendingLocalPush() || pullInFlight) {
      if (localMutationSeq > lastSyncedMutationSeq && !syncInFlight && !autoSyncTimer) {
        void flushAutoSync();
      }
      return;
    }

    void pullDbFromGoogleSheet({ onlyIfNewer: true })
      .then((res) => {
        if (res.applied) {
          console.log(
            `[GoogleSheetDB] Auto-pulled newer centralized snapshot from "${res.spreadsheetName}" (${res.usersCount} users, ${res.rostersCount} rosters).`,
          );
        }
      })
      .catch((err) => {
        console.warn(
          '[GoogleSheetDB] Background auto-pull check skipped:',
          err instanceof Error ? err.message : err,
        );
      });
  }, AUTO_PULL_INTERVAL_MS);

  if (typeof autoPullTimer.unref === 'function') {
    autoPullTimer.unref();
  }
}

export function stopAutoPullLoop(): void {
  if (autoPullTimer) {
    clearInterval(autoPullTimer);
    autoPullTimer = null;
  }
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
  if (retryPushTimer) {
    clearTimeout(retryPushTimer);
    retryPushTimer = null;
  }
  lastKnownSheetUpdatedAt = '';
}

let serverlessInitialized = false;
let serverlessInitPromise: Promise<void> | null = null;

/**
 * Ensures the DB save hook is registered and the serverless instance has
 * hydrated from (or refreshed against) the centralized Master Google Sheet.
 */
export async function ensureServerlessSheetReady(): Promise<void> {
  if (!serverlessInitialized) {
    if (!serverlessInitPromise) {
      serverlessInitPromise = (async () => {
        registerDbSaveHook(() => {
          localMutationSeq += 1;
          scheduleAutoSyncToGoogleSheet();
        });
        await ensureCloudHydrated({ maxAttempts: 3 });
        serverlessInitialized = true;
      })().finally(() => {
        serverlessInitPromise = null;
      });
    }
    await serverlessInitPromise;
    return;
  }

  await refreshCloudBeforeRead();
}

/**
 * Immediately flushes any queued or unsynced Google Sheet push BEFORE an HTTP
 * response returns (essential on Cloud Run & serverless where CPU is throttled
 * immediately after the response completes).
 */
export async function flushPendingSheetSyncNow(options?: {
  targetSeq?: number;
  throwOnError?: boolean;
}): Promise<void> {
  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) return;
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
  if (
    localMutationSeq <= lastSyncedMutationSeq &&
    !pendingResync &&
    !syncInFlight &&
    !pushInFlightPromise
  ) {
    return;
  }
  await flushAutoSync(options);
}

/**
 * Registers the DB save hook for automatic push, hydrates from the centralized
 * Google Sheet on startup, and starts the background automatic pull loop.
 */
export async function initCentralizedGoogleSheetDb(): Promise<void> {
  registerDbSaveHook(() => {
    localMutationSeq += 1;
    scheduleAutoSyncToGoogleSheet();
  });

  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) return;

  try {
    await ensureCloudHydrated({ maxAttempts: 3 });
  } finally {
    startAutoPullLoop();
  }
}
