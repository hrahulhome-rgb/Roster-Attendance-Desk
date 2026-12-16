import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {
  bootstrapSuperAdmin,
  changeOwnPassword,
  clearDemoSessionRevocations,
  clearSessionCookie,
  createDemoSession,
  createSession,
  DEFAULT_NEW_USER_PASSWORD,
  destroySession,
  destroySessionsForUser,
  extractBearerToken,
  generateTempPassword,
  getEnvAdminPassword,
  hashPassword,
  InactiveAccountError,
  inspectBearerSession,
  isUserActive,
  loginWithPassword,
  needsFirstRunSetup,
  requireAuth,
  requireSuperAdminOrDemoOrigin,
  setSessionCookie,
} from './server/auth.ts';
import {
  addDaysYmd,
  appendAudit,
  clearTableCache,
  createUserAlert,
  formatDateInTz,
  getAttendanceCodesCached,
  getDatesRange,
  getDefaultDesignationForRole,
  getShiftCodesCached,
  getUsersCached,
  isInDemoContext,
  loadDb,
  loadDemoDb,
  logNotification,
  nowIso,
  registerDemoDbBuilder,
  resetDemoDb,
  REVIEW_WINDOW_MS,
  runInDemoContext,
  saveDb,
  toPublicUser,
  withLock,
} from './server/db.ts';
import { getGasKit } from './server/gas/gasDocs.ts';
import {
  clearHardcodedSheetFromEnv,
  extractSpreadsheetId,
  getEffectiveSheetDbConfig,
  getOrCreatePendingBridgeSecret,
  loadStoredSheetConfig,
  persistHardcodedSheetToEnv,
  saveStoredSheetConfig,
  validateBridgeUrl,
} from './server/sheetConfig.ts';
import { generateCentralizedSheetBridgeScript } from './server/sheetBridgeGenerator.ts';
import {
  bootstrapGoogleSheetFromUrl,
  ensureServerlessSheetReady,
  flushPendingSheetSyncNow,
  getLocalMutationSeq,
  getSheetDbStatus,
  initCentralizedGoogleSheetDb,
  isCloudHydrated,
  markCloudHydrated,
  pullDbFromGoogleSheet,
  pushDbToGoogleSheet,
  refreshCloudBeforeMutation,
  refreshCloudBeforeRead,
  resetCloudSyncState,
  startAutoPullLoop,
  stopAutoPullLoop,
  testGoogleSheetConnection,
} from './server/sheetDb.ts';
import {
  buildFullDemoDatabase,
  getDemoAccountsOverview,
} from './server/demoSandbox.ts';
import {
  buildLeavePlanBlackoutError,
  buildRequestBlackoutError,
  checkRequestConflicts,
  computeRequestEffects,
  findBlackoutDatesInList,
  findBlackoutDatesInRange,
  isValidShiftCode,
  isWorkingShift,
  normalizeRoleText,
  normalizeShiftCode,
  parseDelimitedText,
  parseRosterMatrix,
  REQUEST_BLACKOUT_END,
  REQUEST_BLACKOUT_LABEL,
  REQUEST_BLACKOUT_START,
} from './server/rosterLogic.ts';
import type {
  AttendanceCodeCategory,
  AttendanceCodeRecord,
  AttendanceRecord,
  AttendanceStatus,
  ChangeRequestRecord,
  DatabaseSchema,
  LeavePlanRecord,
  LeavePlanType,
  RequestType,
  Role,
  RosterRecord,
  RosterShiftRecord,
  ShiftCodeRecord,
  UserRecord,
} from './server/types.ts';

const PORT = Number(process.env.PORT || 3000) || 3000;
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '6mb' }));

const RAW_APP_BASE_PATH = String(process.env.APP_BASE_PATH || '/rosterdesk').trim();
const APP_SUBPATH_PREFIX =
  RAW_APP_BASE_PATH && RAW_APP_BASE_PATH !== '/'
    ? `/${RAW_APP_BASE_PATH.replace(/^\/+|\/+$/g, '')}`
    : '';

// Support hosting under a subpath (e.g. vxone.in/rosterdesk) as well as root (/)
app.use((req, res, next) => {
  if (APP_SUBPATH_PREFIX) {
    const qIdx = req.url.indexOf('?');
    const pathname = qIdx >= 0 ? req.url.slice(0, qIdx) : req.url;
    const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
    if (pathname === APP_SUBPATH_PREFIX) {
      res.redirect(301, `${APP_SUBPATH_PREFIX}/${query}`);
      return;
    }
    if (pathname.startsWith(`${APP_SUBPATH_PREFIX}/`)) {
      const stripped = pathname.slice(APP_SUBPATH_PREFIX.length) || '/';
      req.url = `${stripped}${query}`;
    }
  }
  next();
});

// Register the rich isolated Demo DB builder (never touches production DB or Google Sheet)
registerDemoDbBuilder(buildFullDemoDatabase);

// Route signed Demo Mode requests into an isolated AsyncLocalStorage demo DB context
app.use('/api', (req, res, next) => {
  const sess = inspectBearerSession(req);
  if (sess?.isDemo) {
    if (req.path.startsWith('/sheet-db') || req.path === '/gas-kit') {
      res.status(403).json({
        ok: false,
        error:
          'Google Sheet DB and Apps Script tools are disabled while in Demo Mode to protect your production data.',
      });
      return;
    }
    runInDemoContext(() => next());
    return;
  }
  next();
});

const READ_ONLY_POST_PATHS = new Set([
  '/rosters/preview',
  '/requests/preview',
  '/auth/logout',
]);

function isStrictCredentialSyncPath(reqPath: string): boolean {
  return (
    reqPath === '/auth/change-password' ||
    reqPath === '/auth/bootstrap' ||
    reqPath === '/users' ||
    reqPath === '/users/import' ||
    reqPath === '/users/bulk-modify' ||
    /^\/users\/[^/]+\/reset-password$/.test(reqPath) ||
    /^\/users\/[^/]+$/.test(reqPath)
  );
}

// Durable cloud persistence guard for production API traffic (critical on Cloud Run / republish):
// 1. Hydrates from Master Google Sheet before reads/writes on freshly booted or idle instances.
// 2. Refuses mutations if a configured Master Sheet has never hydrated (preventing stale overwrites).
// 3. Synchronously flushes every mutation to Master Google Sheet BEFORE the HTTP response completes
//    so Cloud Run CPU throttling or container republish can never drop saved entries or password changes.
app.use('/api', async (req, res, next) => {
  if (isInDemoContext()) {
    next();
    return;
  }

  const reqPath = req.path || '';
  if (
    reqPath.startsWith('/sheet-db') ||
    reqPath.startsWith('/demo') ||
    reqPath === '/gas-kit' ||
    reqPath === '/health'
  ) {
    next();
    return;
  }

  const cfg = getEffectiveSheetDbConfig();
  if (!cfg.configured) {
    next();
    return;
  }

  const method = String(req.method || 'GET').toUpperCase();
  const isReadOnlyPost =
    method === 'POST' &&
    (READ_ONLY_POST_PATHS.has(reqPath) || reqPath.endsWith('/check-conflicts'));
  const isMutating =
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !isReadOnlyPost;
  const isCredentialSync = isMutating && isStrictCredentialSyncPath(reqPath);
  const forceCloudRefresh = isCredentialSync || reqPath === '/auth/login';

  try {
    if (isMutating) {
      await refreshCloudBeforeMutation({ force: forceCloudRefresh });
    } else {
      await refreshCloudBeforeRead();
    }
  } catch (err) {
    if (isMutating) {
      res.status(503).json({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Unable to reach the centralized Master Google Sheet right now. Please retry.',
      });
      return;
    }
  }

  if (isMutating) {
    const seqBefore = getLocalMutationSeq();
    const origJson = res.json.bind(res);
    let jsonIntercepted = false;

    res.json = ((body?: unknown) => {
      if (jsonIntercepted) return origJson(body);
      jsonIntercepted = true;

      const seqAfter = getLocalMutationSeq();
      if (res.statusCode < 400 && seqAfter > seqBefore && !isInDemoContext()) {
        void flushPendingSheetSyncNow({
          targetSeq: seqAfter,
          throwOnError: isCredentialSync,
        })
          .then(() => {
            if (!res.headersSent) {
              origJson(body);
            }
          })
          .catch((err) => {
            console.error(
              '[GoogleSheetDB] Durable request-end sync failed (retry scheduled):',
              err instanceof Error ? err.message : err,
            );
            if (!res.headersSent) {
              if (isCredentialSync) {
                res.status(503);
                origJson({
                  ok: false,
                  error:
                    'Could not persist the updated credentials to the Master Google Sheet right now. Please retry in a moment.',
                });
              } else {
                origJson(body);
              }
            }
          });
        return res;
      }
      return origJson(body);
    }) as typeof res.json;
  }

  next();
});

function csvEscape(v: unknown): string {
  const s = String(v ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

const MANAGER_ONLY_ROSTER_ROLES: Role[] = ['TL', 'MANAGER', 'WFM', 'SUPPORT_STAFF'];
type RosterUploadScope = 'AGENTS_ONLY' | 'SUPPORT_STAFF';

function normalizeUploadScope(raw: unknown): RosterUploadScope {
  const val = String(raw || '').trim().toUpperCase();
  if (val === 'SUPPORT_STAFF' || val === 'LEADERSHIP') {
    return 'SUPPORT_STAFF';
  }
  return 'AGENTS_ONLY';
}

function hasFinalApprovalAccess(user: UserRecord): boolean {
  if (user.role === 'OTHERS') return false;
  return Boolean(user.canFinalApprove);
}

function hasSupportRosterUploadAccess(user: UserRecord): boolean {
  if (user.role === 'OTHERS') return false;
  return Boolean(user.canUploadSupportRoster);
}

function hasLeavePlanApprovalAccess(user: UserRecord): boolean {
  if (user.role === 'OTHERS') return false;
  return Boolean(user.canApproveLeavePlan);
}

function hasApprovedLeaveModifyAccess(user: UserRecord): boolean {
  if (user.role === 'OTHERS') return false;
  return user.role === 'SUPER_ADMIN' || Boolean(user.canModifyApprovedLeave);
}

function hasApprovedRosterEditAccess(user: UserRecord): boolean {
  if (user.role === 'OTHERS') return false;
  return user.role === 'SUPER_ADMIN' || Boolean(user.canEditApprovedRoster);
}

function hasAgentRosterUploadAccess(user: UserRecord): boolean {
  return ['SUPER_ADMIN', 'MANAGER', 'WFM'].includes(user.role);
}

const VALID_LEAVE_PLAN_TYPES: LeavePlanType[] = [
  'PLANNED_LEAVE',
  'CASUAL_LEAVE',
  'SICK_LEAVE',
  'COMP_OFF',
  'HALF_DAY',
];

function computeLeavePlanWindow(tz: string): {
  today: string;
  currentWeekStart: string;
  currentWeekEnd: string;
  targetWeekStart: string;
  targetWeekEnd: string;
  targetDates: string[];
} {
  const today = formatDateInTz(new Date(), tz);
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = dt.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const offsetFromMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const currentWeekStart = addDaysYmd(today, offsetFromMonday);
  const currentWeekEnd = addDaysYmd(currentWeekStart, 6);
  const targetWeekStart = addDaysYmd(currentWeekStart, 14); // Week + 2 Monday
  const targetWeekEnd = addDaysYmd(targetWeekStart, 6); // Week + 2 Sunday
  const targetDates = getDatesRange(targetWeekStart, 7);
  return { today, currentWeekStart, currentWeekEnd, targetWeekStart, targetWeekEnd, targetDates };
}

function getLeaveShiftCodeForPlan(db: DatabaseSchema, leaveType: LeavePlanType): string {
  if (leaveType === 'COMP_OFF') {
    const co = db.shiftCodes.find((c) => c.type === 'COMP_OFF');
    if (co) return co.code;
  }
  const lv = db.shiftCodes.find((c) => c.type === 'LEAVE');
  return lv ? lv.code : 'L';
}

function findMatchingRosterForLeavePlan(
  db: DatabaseSchema,
  plan: LeavePlanRecord,
): RosterRecord | null {
  const planDates = new Set(plan.dates);
  for (const r of db.rosters) {
    if (r.status === 'ARCHIVED') continue;
    const rDates = getDatesRange(r.startDate, r.days);
    if (rDates.some((d) => planDates.has(d))) {
      const hasEmpInRoster = db.rosterShifts.some(
        (s) => s.rosterId === r.rosterId && s.empId.toUpperCase() === plan.empId.toUpperCase(),
      );
      if (hasEmpInRoster) return r;
    }
  }
  return null;
}

function applyApprovedLeavePlanToRoster(
  db: DatabaseSchema,
  plan: LeavePlanRecord,
  actorEmpId: string,
  targetRoster?: RosterRecord | null,
): { marked: boolean; rosterId: string; updatedCells: number } {
  const roster = targetRoster ?? findMatchingRosterForLeavePlan(db, plan);
  if (!roster) return { marked: false, rosterId: '', updatedCells: 0 };

  const leaveCode = getLeaveShiftCodeForPlan(db, plan.leaveType);
  const rosterDateSet = new Set(getDatesRange(roster.startDate, roster.days));
  const now = nowIso();
  let updatedCells = 0;

  for (const dt of plan.dates) {
    if (!rosterDateSet.has(dt)) continue;
    const existing = db.rosterShifts.find(
      (s) =>
        s.rosterId === roster.rosterId &&
        s.empId.toUpperCase() === plan.empId.toUpperCase() &&
        s.date === dt,
    );
    if (existing) {
      existing.shift = leaveCode;
      existing.updatedBy = actorEmpId;
      existing.updatedAt = now;
      updatedCells++;
    } else {
      db.rosterShifts.push({
        rosterId: roster.rosterId,
        empId: plan.empId,
        date: dt,
        shift: leaveCode,
        originalShift: leaveCode,
        updatedBy: actorEmpId,
        updatedAt: now,
      });
      updatedCells++;
    }
  }

  if (updatedCells > 0) {
    plan.rosterMarked = true;
    plan.rosterMarkedRosterId = roster.rosterId;
    plan.rosterMarkedAt = now;
    plan.rosterMarkedBy = actorEmpId;
    return { marked: true, rosterId: roster.rosterId, updatedCells };
  }
  return { marked: false, rosterId: '', updatedCells: 0 };
}

interface ApprovedLeaveMismatchServer {
  planId: string;
  empId: string;
  empName: string;
  team: string;
  tlId: string;
  tlName: string;
  date: string;
  leaveType: LeavePlanType;
  expectedCode: string;
  uploadedCode: string;
  message: string;
}

function isShiftCodeLeaveMarked(
  rawShift: string,
  leaveType: LeavePlanType,
  shiftCodes: ShiftCodeRecord[],
): boolean {
  const norm = normalizeShiftCode(rawShift, shiftCodes).trim().toUpperCase();
  if (!norm) return false;
  const matchedCode = shiftCodes.find((c) => c.code.toUpperCase() === norm);
  if (matchedCode) {
    if (leaveType === 'COMP_OFF') {
      return matchedCode.type === 'COMP_OFF' || matchedCode.type === 'LEAVE';
    }
    return matchedCode.type === 'LEAVE' || matchedCode.type === 'COMP_OFF';
  }
  return norm === 'L' || norm === 'PL' || norm === 'CO' || norm === 'LEAVE';
}

function findUnmarkedApprovedLeaves(
  db: DatabaseSchema,
  rows: Array<{ empId: string; name: string; shifts: Record<string, string> }>,
  dates: string[],
  uploadScope: RosterUploadScope,
): ApprovedLeaveMismatchServer[] {
  const uploadedDateSet = new Set(dates);
  if (uploadedDateSet.size === 0) return [];

  const rowByEmpId = new Map(rows.map((r) => [r.empId.toUpperCase(), r]));
  const userById = new Map(db.users.map((u) => [u.empId.toUpperCase(), u]));
  const mismatches: ApprovedLeaveMismatchServer[] = [];

  for (const plan of db.leavePlans || []) {
    if (plan.status !== 'APPROVED') continue;
    const overlappingDates = plan.dates.filter((d) => uploadedDateSet.has(d));
    if (overlappingDates.length === 0) continue;

    const empKey = plan.empId.toUpperCase();
    const empRow = rowByEmpId.get(empKey);
    const userRec = userById.get(empKey);

    // For SUPPORT_STAFF uploads, only check Support Staff / Leadership employees who are actually in the uploaded sheet.
    // For AGENTS_ONLY uploads, check every active Agent with an approved leave on the uploaded dates
    // (skipping non-Agent roles such as SUPPORT_STAFF whose rosters live strictly in Support Staff uploads).
    if (uploadScope === 'SUPPORT_STAFF' && (!empRow || (userRec && !MANAGER_ONLY_ROSTER_ROLES.includes(userRec.role)))) continue;
    if (uploadScope === 'AGENTS_ONLY' && userRec && userRec.role !== 'AGENT') continue;
    if (userRec && userRec.status !== 'ACTIVE') continue;

    const expectedCode = getLeaveShiftCodeForPlan(db, plan.leaveType);

    for (const dt of overlappingDates) {
      if (!empRow) {
        mismatches.push({
          planId: plan.planId,
          empId: plan.empId,
          empName: plan.empName,
          team: plan.team || userRec?.team || 'Unassigned',
          tlId: plan.tlId,
          tlName: plan.tlName,
          date: dt,
          leaveType: plan.leaveType,
          expectedCode,
          uploadedCode: 'Not in uploaded sheet',
          message: `Leave approved (${plan.planId}) on ${dt}, but ${plan.empName} (${plan.empId}) is missing from the uploaded tentative roster.`,
        });
        continue;
      }

      const rawVal = String(empRow.shifts[dt] || '').trim();
      if (!isShiftCodeLeaveMarked(rawVal, plan.leaveType, db.shiftCodes)) {
        const displayVal = rawVal ? normalizeShiftCode(rawVal, db.shiftCodes) : 'Blank';
        mismatches.push({
          planId: plan.planId,
          empId: plan.empId,
          empName: plan.empName,
          team: plan.team || userRec?.team || 'Unassigned',
          tlId: plan.tlId,
          tlName: plan.tlName,
          date: dt,
          leaveType: plan.leaveType,
          expectedCode,
          uploadedCode: displayVal,
          message: `Leave approved (${plan.planId}) on ${dt}, but roster shows "${displayVal}" instead of "${expectedCode}".`,
        });
      }
    }
  }

  return mismatches.sort(
    (a, b) => a.date.localeCompare(b.date) || a.empName.localeCompare(b.empName),
  );
}

function findScopeMismatchRows(
  rows: Array<{ empId: string; name?: string }>,
  users: UserRecord[],
  scope: RosterUploadScope,
): Array<{ empId: string; name: string; role: Role }> {
  const userMap = new Map(users.map((u) => [u.empId.toUpperCase(), u]));
  const mismatched: Array<{ empId: string; name: string; role: Role }> = [];
  for (const row of rows) {
    const u = userMap.get(String(row.empId || '').trim().toUpperCase());
    if (!u) continue;
    const isAllowed =
      scope === 'SUPPORT_STAFF'
        ? MANAGER_ONLY_ROSTER_ROLES.includes(u.role)
        : u.role === 'AGENT';
    if (!isAllowed) {
      mismatched.push({ empId: u.empId, name: u.name, role: u.role });
    }
  }
  return mismatched;
}

function resolveUserLeadership(
  db: DatabaseSchema,
  user: UserRecord,
): { teamLeader: UserRecord | null; opsManager: UserRecord | null } {
  const activeUsers = db.users.filter((u) => u.status === 'ACTIVE');
  const byId = new Map(activeUsers.map((u) => [u.empId.toUpperCase(), u]));

  let teamLeader: UserRecord | null = null;
  let opsManager: UserRecord | null = null;

  if (user.role === 'AGENT' || user.role === 'SUPPORT_STAFF') {
    const directLead = user.tlId ? byId.get(user.tlId.toUpperCase()) || null : null;
    if (directLead?.role === 'TL') {
      teamLeader = directLead;
    } else if (directLead?.role === 'MANAGER') {
      opsManager = directLead;
    }
    if (!teamLeader) {
      teamLeader =
        activeUsers.find(
          (u) => u.role === 'TL' && u.team.toLowerCase() === user.team.toLowerCase(),
        ) || null;
    }
    if (!opsManager && teamLeader?.tlId) {
      const tlBoss = byId.get(teamLeader.tlId.toUpperCase()) || null;
      if (tlBoss?.role === 'MANAGER') {
        opsManager = tlBoss;
      }
    }
    if (!opsManager) {
      opsManager =
        activeUsers.find(
          (u) => u.role === 'MANAGER' && u.team.toLowerCase() === user.team.toLowerCase(),
        ) ||
        activeUsers.find((u) => u.role === 'MANAGER') ||
        null;
    }
  } else if (user.role === 'TL') {
    const directMgr = user.tlId ? byId.get(user.tlId.toUpperCase()) || null : null;
    if (directMgr?.role === 'MANAGER') {
      opsManager = directMgr;
    } else {
      opsManager = activeUsers.find((u) => u.role === 'MANAGER') || null;
    }
  }

  return { teamLeader, opsManager };
}

/**
 * Resolves the active Agents who report under a Support Staff user's reporting manager (`actor.tlId`):
 * - If reporting manager is a TL: all active Agents reporting directly to that TL.
 * - If reporting manager is a Manager/WFM/Super Admin: all active Agents reporting directly to that
 *   manager OR reporting to any active TL who reports to that manager.
 */
function getReportingManagerAgentUsers(
  db: DatabaseSchema,
  actor: UserRecord,
): { reportingManager: UserRecord | null; agents: UserRecord[] } {
  const activeUsers = db.users.filter((u) => u.status === 'ACTIVE');
  const mgrIdUpper = String(actor.tlId || '').trim().toUpperCase();
  if (!mgrIdUpper) {
    return { reportingManager: null, agents: [] };
  }
  const reportingManager =
    activeUsers.find((u) => u.empId.toUpperCase() === mgrIdUpper) || null;
  const allowedTlIds = new Set<string>([mgrIdUpper]);
  if (reportingManager && reportingManager.role !== 'TL') {
    for (const u of activeUsers) {
      if (u.role === 'TL' && String(u.tlId || '').trim().toUpperCase() === mgrIdUpper) {
        allowedTlIds.add(u.empId.toUpperCase());
      }
    }
  }
  const agents = activeUsers
    .filter(
      (u) =>
        u.role === 'AGENT' &&
        allowedTlIds.has(String(u.tlId || '').trim().toUpperCase()),
    )
    .sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
  return { reportingManager, agents };
}

/**
 * Returns the uppercase empId set visible to a Support Staff user on Roster Grid / Roster list:
 * 1. Their own shifts
 * 2. All Support Staff & Leadership shifts (TL, MANAGER, WFM, SUPPORT_STAFF)
 * 3. Their reporting manager's Agents' shifts (strictly scoped; never other managers' Agents)
 */
function getSupportStaffAllowedEmpIds(db: DatabaseSchema, actor: UserRecord): Set<string> {
  const allowed = new Set<string>([actor.empId.toUpperCase()]);
  for (const u of db.users) {
    if (u.status === 'ACTIVE' && MANAGER_ONLY_ROSTER_ROLES.includes(u.role)) {
      allowed.add(u.empId.toUpperCase());
    }
  }
  const { agents } = getReportingManagerAgentUsers(db, actor);
  for (const ag of agents) {
    allowed.add(ag.empId.toUpperCase());
  }
  return allowed;
}

function getRosterWindowHours(roster: RosterRecord): number {
  if (
    typeof roster.reviewWindowHours === 'number' &&
    Number.isFinite(roster.reviewWindowHours) &&
    roster.reviewWindowHours > 0
  ) {
    return Math.round(roster.reviewWindowHours * 10) / 10;
  }
  const createdMs = Date.parse(roster.createdAt || '');
  const deadlineMs = Date.parse(roster.reviewDeadlineAt || '');
  if (Number.isFinite(createdMs) && Number.isFinite(deadlineMs) && deadlineMs > createdMs) {
    const derived = Math.round(((deadlineMs - createdMs) / (60 * 60 * 1000)) * 10) / 10;
    if (derived > 0) return derived;
  }
  return 48;
}

function formatWindowHoursNumber(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatWindowHoursLabel(hours: number): string {
  return `${formatWindowHoursNumber(hours)}-hour`;
}

function formatWindowHoursText(hours: number): string {
  const num = formatWindowHoursNumber(hours);
  return `${num} Hour${num === '1' ? '' : 's'}`;
}

function formatWindowRoleLabel(role?: Role): string {
  if (role === 'WFM') return 'WFM';
  if (role === 'MANAGER') return 'Ops Manager';
  if (role === 'SUPER_ADMIN') return 'Super Admin';
  return 'WFM / Ops Manager / Super Admin';
}

function buildRosterWindowDisclaimer(hours: number): string {
  const hoursText = formatWindowHoursText(hours);
  return `Please review and validate the roster within ${hoursText} and if you have any change request, kindly raise the same and ensure to get it approved from your dedicated manager within ${hoursText}. Post ${hoursText}, no further changes will be picked or entertained and the locked roster will be considered as the Final roster.`;
}

function buildRosterWindowClosedMessage(hours: number): string {
  const hoursText = formatWindowHoursText(hours);
  return `The ${hoursText} roster review window has closed. Post ${hoursText}, no further changes will be picked or entertained and the locked roster is considered as the Final roster.`;
}

function getRosterDeadlineIso(roster: RosterRecord): string {
  if (roster.reviewDeadlineAt && Number.isFinite(Date.parse(roster.reviewDeadlineAt))) {
    return roster.reviewDeadlineAt;
  }
  const baseMs = Date.parse(roster.createdAt) || Date.now();
  const windowMs =
    typeof roster.reviewWindowHours === 'number' &&
    Number.isFinite(roster.reviewWindowHours) &&
    roster.reviewWindowHours > 0
      ? roster.reviewWindowHours * 60 * 60 * 1000
      : REVIEW_WINDOW_MS;
  return new Date(baseMs + windowMs).toISOString();
}

function formatDeadlineDisplay(iso: string, timeZone = 'Asia/Kolkata'): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function getRosteredTls(db: DatabaseSchema, rosterId: string): UserRecord[] {
  const rosteredEmpIds = new Set(
    db.rosterShifts.filter((s) => s.rosterId === rosterId).map((s) => s.empId.toUpperCase()),
  );
  const tlIdsFromAgents = new Set<string>();
  for (const u of db.users) {
    if (rosteredEmpIds.has(u.empId.toUpperCase()) && u.tlId) {
      tlIdsFromAgents.add(u.tlId.toUpperCase());
    }
  }
  return db.users
    .filter(
      (u) =>
        u.status === 'ACTIVE' &&
        u.role === 'TL' &&
        (rosteredEmpIds.has(u.empId.toUpperCase()) || tlIdsFromAgents.has(u.empId.toUpperCase())),
    )
    .sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
}

function getTlRequestsForRoster(
  db: DatabaseSchema,
  rosterId: string,
  tlEmpId: string,
): ChangeRequestRecord[] {
  const tlUpper = tlEmpId.toUpperCase();
  const teamAgentIds = new Set(
    db.users.filter((u) => u.tlId.toUpperCase() === tlUpper).map((u) => u.empId.toUpperCase()),
  );
  return db.requests.filter(
    (r) =>
      r.rosterId === rosterId &&
      (r.raisedBy.toUpperCase() === tlUpper || teamAgentIds.has(r.empId.toUpperCase())),
  );
}

function enforceRosterDeadlines(db: DatabaseSchema): boolean {
  let changed = false;
  const nowMs = Date.now();
  const now = nowIso();

  for (const roster of db.rosters) {
    if (!roster.tlConfirmations) {
      roster.tlConfirmations = {};
    }
    if (!roster.reviewDeadlineAt) {
      roster.reviewDeadlineAt = getRosterDeadlineIso(roster);
      changed = true;
    }

    if (roster.status === 'DRAFT' || roster.status === 'REVIEW') {
      const deadlineMs = Date.parse(roster.reviewDeadlineAt);
      if (Number.isFinite(deadlineMs) && nowMs >= deadlineMs) {
        const hours = getRosterWindowHours(roster);
        const hoursLabel = formatWindowHoursLabel(hours);
        const closedMsg = buildRosterWindowClosedMessage(hours);

        roster.status = 'APPROVED';
        roster.autoFinalized = true;
        roster.approvedBy = 'SYSTEM_AUTO_FINALIZE';
        roster.approvedAt = now;
        if (!roster.managerNote) {
          roster.managerNote = `Auto-finalized automatically. ${closedMsg}`;
        }

        const rosteredTls = getRosteredTls(db, roster.rosterId);
        for (const tl of rosteredTls) {
          const key = tl.empId.toUpperCase();
          if (!roster.tlConfirmations[key]) {
            roster.tlConfirmations[key] = {
              tlEmpId: tl.empId,
              tlName: tl.name,
              team: tl.team,
              confirmedAt: now,
              mode: 'AUTO_EXPIRED',
            };
          }
        }

        let closedCount = 0;
        for (const reqItem of db.requests) {
          if (reqItem.rosterId === roster.rosterId && reqItem.status === 'PENDING_MANAGER') {
            reqItem.status = 'CLOSED';
            reqItem.actionBy = 'SYSTEM_AUTO_FINALIZE';
            reqItem.actionAt = now;
            reqItem.actionNote = `Auto-closed: ${hoursLabel} tentative roster review window expired.`;
            closedCount++;
          }
        }

        appendAudit(
          db,
          'SYSTEM',
          'SYSTEM',
          'AUTO_FINALIZE_WINDOW',
          'Roster',
          roster.rosterId,
          `Auto-finalized "${roster.title}" after ${hoursLabel} window expired; closed ${closedCount} open request(s).`,
        );

        const allActiveEmails = db.users
          .filter((u) => u.status === 'ACTIVE' && u.email)
          .map((u) => u.email);
        logNotification(
          db,
          'ROSTER_AUTO_FINALIZED',
          allActiveEmails,
          `[Roster & Attendance Desk] Roster Auto-Finalized: ${roster.title}`,
          `${closedMsg} Roster "${roster.title}" has been auto-finalized.`,
        );

        suppressAllPopupsForRoster(db, roster.rosterId);
        createUserAlert(db, {
          rosterId: roster.rosterId,
          rosterTitle: roster.title,
          event: 'ROSTER_FINALIZED',
          targetRoles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT'],
          title: `Roster Finalized (${hoursLabel} Window Closed)`,
          message: `"${roster.title}" has been auto-finalized. ${closedMsg}`,
          deadlineAt: roster.reviewDeadlineAt,
          reviewWindowHours: hours,
          createdBy: 'SYSTEM',
          createdByName: 'Automated Roster Governance',
          requiresPopup: false,
        });

        changed = true;
      }
    }
  }

  if (changed) {
    saveDb(db);
  }
  return changed;
}

function computeRosterWindowState(db: DatabaseSchema, roster: RosterRecord, user: UserRecord) {
  const reviewWindowHours = getRosterWindowHours(roster);
  const hoursLabel = formatWindowHoursLabel(reviewWindowHours);
  const reviewDeadlineAt = getRosterDeadlineIso(roster);
  const deadlineMs = Date.parse(reviewDeadlineAt);
  const remainingMs = Math.max(0, deadlineMs - Date.now());
  const windowExpired = remainingMs <= 0;
  const confirmations = roster.tlConfirmations || {};

  const rosteredTls = getRosteredTls(db, roster.rosterId).map((tl) => {
    const key = tl.empId.toUpperCase();
    const conf = confirmations[key] || confirmations[tl.empId];
    const tlReqs = getTlRequestsForRoster(db, roster.rosterId, tl.empId);
    const pendingCount = tlReqs.filter((r) => r.status === 'PENDING_MANAGER').length;
    const rejectedCount = tlReqs.filter((r) => r.status === 'REJECTED').length;
    const approvedCount = tlReqs.filter((r) => r.status === 'APPROVED').length;
    return {
      empId: tl.empId,
      name: tl.name,
      team: tl.team,
      confirmed: Boolean(conf),
      mode: conf?.mode,
      confirmedAt: conf?.confirmedAt,
      pendingCount,
      rejectedCount,
      approvedCount,
    };
  });

  const confirmedTlCount = rosteredTls.filter((t) => t.confirmed).length;
  const totalTlCount = rosteredTls.length;

  const userKey = user.empId.toUpperCase();
  const myConf = confirmations[userKey] || confirmations[user.empId];
  const myTlConfirmed = user.role === 'TL' ? Boolean(myConf) : false;

  let myTlCanConfirmFinal = false;
  let myTlConfirmBlockReason = '';

  if (user.role === 'TL') {
    if (roster.status === 'PENDING_APPROVAL') {
      myTlConfirmBlockReason =
        'Roster has been closed by WFM and is in review with the Manager for final closure.';
    } else if (roster.status !== 'REVIEW') {
      myTlConfirmBlockReason = 'Roster is already finalized.';
    } else if (windowExpired) {
      myTlConfirmBlockReason = `The ${hoursLabel} review window has expired and the locked roster is considered Final.`;
    } else if (myTlConfirmed) {
      myTlConfirmBlockReason = 'You have already confirmed your team roster as final.';
    } else {
      const myReqs = getTlRequestsForRoster(db, roster.rosterId, user.empId);
      const activeReqs = myReqs.filter((r) => r.status !== 'WITHDRAWN');
      const pendingCount = activeReqs.filter((r) => r.status === 'PENDING_MANAGER').length;
      const unapprovedCount = activeReqs.filter((r) => r.status !== 'APPROVED').length;
      if (pendingCount > 0) {
        myTlConfirmBlockReason = `${pendingCount} pending change request(s) under your team must be approved before confirming as final.`;
      } else if (unapprovedCount > 0) {
        myTlConfirmBlockReason = `${unapprovedCount} raised request(s) under your team are not approved. All raised requests must be approved before confirming as final.`;
      } else {
        myTlCanConfirmFinal = true;
      }
    }
  }

  let canRaiseRequests = false;
  let raiseBlockReason = '';
  if (roster.status === 'PENDING_APPROVAL') {
    raiseBlockReason =
      'Roster has been closed by WFM and is in review with the Manager for final closure. Change requests are locked.';
  } else if (windowExpired) {
    raiseBlockReason = `The ${hoursLabel} change request window has expired. No changes will be entertained in the roster and the locked roster is considered as the Final roster.`;
  } else if (roster.status !== 'REVIEW') {
    raiseBlockReason = `Change requests are only open while the roster is in REVIEW within the ${hoursLabel} window.`;
  } else if (!['TL', 'SUPER_ADMIN'].includes(user.role)) {
    raiseBlockReason = `Only Team Leads can raise change requests within the ${hoursLabel} window.`;
  } else if (user.role === 'TL' && myTlConfirmed) {
    raiseBlockReason = 'You have already confirmed your team roster as final.';
  } else {
    canRaiseRequests = true;
  }

  return {
    reviewWindowHours,
    reviewWindowSetBy: roster.reviewWindowSetBy,
    reviewWindowSetByRole: roster.reviewWindowSetByRole,
    reviewDeadlineAt,
    remainingMs,
    windowExpired,
    autoFinalized: Boolean(roster.autoFinalized),
    canRaiseRequests,
    raiseBlockReason,
    rosteredTls,
    confirmedTlCount,
    totalTlCount,
    myTlConfirmed,
    myTlCanConfirmFinal,
    myTlConfirmBlockReason,
  };
}

function dispatchTentativeRosterNotifications(
  db: DatabaseSchema,
  roster: RosterRecord,
  actor: UserRecord,
  isUpdate: boolean,
): void {
  const tz = db.settings.TIMEZONE || 'Asia/Kolkata';
  const deadlineIso = getRosterDeadlineIso(roster);
  const deadlineLabel = formatDeadlineDisplay(deadlineIso, tz);
  const hours = getRosterWindowHours(roster);
  const hoursLabel = formatWindowHoursLabel(hours);
  const hoursText = formatWindowHoursText(hours);
  const disclaimer = buildRosterWindowDisclaimer(hours);
  const allActiveEmails = db.users
    .filter((u) => u.status === 'ACTIVE' && u.email)
    .map((u) => u.email);

  logNotification(
    db,
    isUpdate ? 'TENTATIVE_ROSTER_UPDATED' : 'TENTATIVE_ROSTER_UPLOADED',
    allActiveEmails,
    `[Roster & Attendance Desk] Tentative Roster ${isUpdate ? 'Updated' : 'Uploaded'}: ${roster.title}`,
    `${actor.name} (${formatWindowRoleLabel(actor.role)}) ${isUpdate ? 'updated' : 'uploaded'} the tentative roster "${roster.title}" (deadline: ${deadlineLabel}). ${disclaimer}`,
  );

  // Role-specific popup for Agents
  createUserAlert(db, {
    rosterId: roster.rosterId,
    rosterTitle: roster.title,
    event: isUpdate ? 'ROSTER_UPDATED' : 'ROSTER_UPLOADED',
    targetRoles: ['AGENT', 'SUPPORT_STAFF'],
    title: 'Tentative Roster Updated',
    message: `The tentative roster "${roster.title}" has been ${isUpdate ? 'updated' : 'uploaded'}. Please review your schedule within ${hoursText} (by ${deadlineLabel}), and if you have any concern, kindly reach out to your designated Team Leader or Operations Manager within ${hoursText}. Post ${hoursText}, no further changes will be picked or entertained.`,
    deadlineAt: deadlineIso,
    reviewWindowHours: hours,
    createdBy: actor.empId,
    createdByName: actor.name,
    requiresPopup: true,
  });

  // Role-specific popup for Team Leaders
  createUserAlert(db, {
    rosterId: roster.rosterId,
    rosterTitle: roster.title,
    event: isUpdate ? 'ROSTER_UPDATED' : 'ROSTER_UPLOADED',
    targetRoles: ['TL'],
    title: `Tentative Roster ${isUpdate ? 'Updated' : 'Uploaded'} — ${hoursText} Review Window`,
    message: `The tentative roster "${roster.title}" has been ${isUpdate ? 'updated' : 'uploaded'} by ${actor.name} (${formatWindowRoleLabel(actor.role)}). ${disclaimer}`,
    deadlineAt: deadlineIso,
    reviewWindowHours: hours,
    createdBy: actor.empId,
    createdByName: actor.name,
    requiresPopup: true,
  });

  // In-app notification for Manager, WFM, and Super Admin
  createUserAlert(db, {
    rosterId: roster.rosterId,
    rosterTitle: roster.title,
    event: isUpdate ? 'ROSTER_UPDATED' : 'ROSTER_UPLOADED',
    targetRoles: ['MANAGER', 'WFM', 'SUPER_ADMIN'],
    title: isUpdate ? 'Tentative Roster Updated' : 'Tentative Roster Uploaded',
    message: `${actor.name} (${formatWindowRoleLabel(actor.role)}) ${isUpdate ? 'updated' : 'uploaded'} tentative roster "${roster.title}" (${hoursLabel} review window, closes on ${deadlineLabel}). ${disclaimer}`,
    deadlineAt: deadlineIso,
    reviewWindowHours: hours,
    createdBy: actor.empId,
    createdByName: actor.name,
    requiresPopup: false,
  });
}

// ---------------------------------------------------------------------------
// 1. Auth & Bootstrap Endpoints
// ---------------------------------------------------------------------------

app.get('/api/auth/status', (_req, res) => {
  const db = loadDb();
  const sa = db.users.find((u) => u.role === 'SUPER_ADMIN');
  const needsSetup = needsFirstRunSetup();
  res.json({
    ok: true,
    data: {
      needsSetup,
      envOverrideActive: getEnvAdminPassword().length >= 8,
      authMode: db.settings.AUTH_MODE || 'BOTH',
      orgName: db.settings.ORG_NAME || 'Vertex Global Services',
      timezone: db.settings.TIMEZONE || 'Asia/Kolkata',
      superAdminEmpId: sa?.empId || 'rahul.hajong@vertexgroupofcompanies.com',
      superAdminEmail: sa?.email || db.settings.SUPER_ADMIN_EMAIL,
      sampleAccounts: [],
    },
  });
});

app.post('/api/auth/bootstrap', async (req, res) => {
  try {
    if (!needsFirstRunSetup()) {
      res.status(409).json({ ok: false, error: 'Super Admin setup has already been completed.' });
      return;
    }
    const { password, name, email, orgName, applyToSampleAccounts } = req.body || {};
    const result = await bootstrapSuperAdmin({
      password,
      name,
      email,
      orgName,
      applyToSampleAccounts: applyToSampleAccounts !== false,
    });
    setSessionCookie(req, res, result.token);
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Bootstrap failed.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    if (needsFirstRunSetup()) {
      res.status(400).json({ ok: false, error: 'Complete initial Super Admin setup first.' });
      return;
    }
    const { empId, password } = req.body || {};
    const result = await loginWithPassword(empId, password);
    setSessionCookie(req, res, result.token);
    res.json({ ok: true, data: result });
  } catch (err) {
    clearSessionCookie(req, res);
    if (err instanceof InactiveAccountError) {
      res.status(403).json({ ok: false, code: 'ACCOUNT_INACTIVE', error: err.message });
      return;
    }
    res.status(401).json({ ok: false, error: err instanceof Error ? err.message : 'Login failed.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const token = extractBearerToken(req);
  const sess = inspectBearerSession(req);
  if (token) {
    destroySession(token);
  }
  if (!sess?.isDemo) {
    clearSessionCookie(req, res);
  }
  res.json({ ok: true, data: { loggedOut: true } });
});

app.get('/api/auth/me', (req, res) => {
  const auth = requireAuth(req, res, undefined, true);
  if (!auth) return;
  res.json({
    ok: true,
    data: {
      user: toPublicUser(auth.user),
      mustChangePwd: auth.isDemo ? false : auth.user.mustChangePwd,
      isDemo: Boolean(auth.isDemo),
    },
  });
});

app.post('/api/auth/change-password', async (req, res) => {
  const auth = requireAuth(req, res, undefined, true);
  if (!auth) return;
  try {
    const { currentPassword, newPassword } = req.body || {};
    const updated = await changeOwnPassword(auth.user.empId, currentPassword, newPassword);
    // Issue a fresh signed token so Super Admin stays signed in if derived signing key rotates
    const refreshedRecord = loadDb().users.find(
      (u) => u.empId.toUpperCase() === auth.user.empId.toUpperCase(),
    );
    const freshToken =
      refreshedRecord && !auth.isDemo
        ? createSession(refreshedRecord).token
        : refreshedRecord && auth.isDemo && auth.demoOriginEmpId
          ? createDemoSession(refreshedRecord, auth.demoOriginEmpId).token
          : undefined;
    if (freshToken && !auth.isDemo) {
      setSessionCookie(req, res, freshToken);
    }
    res.json({ ok: true, data: { user: updated, token: freshToken } });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Password change failed.' });
  }
});

app.patch('/api/auth/profile', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;
  try {
    const rawDesignation = String(req.body?.designation || '').trim();
    if (!rawDesignation) {
      res.status(400).json({ ok: false, error: 'Designation cannot be empty.' });
      return;
    }
    if (rawDesignation.length > 80) {
      res.status(400).json({ ok: false, error: 'Designation must be 80 characters or fewer.' });
      return;
    }
    const updated = await withLock(() => {
      const db = loadDb();
      const target = db.users.find((u) => u.empId.toUpperCase() === auth.user.empId.toUpperCase());
      if (!target) throw new Error('User not found.');
      const prev = target.designation || getDefaultDesignationForRole(target.role);
      target.designation = rawDesignation;
      target.updatedAt = nowIso();
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'UPDATE_PROFILE_DESIGNATION',
        'User',
        target.empId,
        `Updated own designation: "${prev}" -> "${rawDesignation}"`,
      );
      saveDb(db);
      clearTableCache('users');
      return toPublicUser(target);
    });
    res.json({ ok: true, data: { user: updated } });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Profile update failed.' });
  }
});

// ---------------------------------------------------------------------------
// 1b. In-App Notifications & Role-Specific Popups
// ---------------------------------------------------------------------------

function suppressAllPopupsForRoster(db: DatabaseSchema, rosterId: string): void {
  if (!rosterId) return;
  for (const alert of db.userAlerts || []) {
    if (alert.rosterId === rosterId && alert.requiresPopup) {
      alert.requiresPopup = false;
    }
  }
}

app.get('/api/alerts/my', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  const db = loadDb();
  enforceRosterDeadlines(db);

  const rosterStatusById = new Map(
    (db.rosters || []).map((r) => [r.rosterId, r.status]),
  );

  const empUpper = auth.user.empId.toUpperCase();
  const matching = (db.userAlerts || [])
    .filter((a) => {
      const roleMatch = a.targetRoles.length > 0 && a.targetRoles.includes(auth.user.role);
      const empMatch = a.targetEmpIds.length > 0 && a.targetEmpIds.includes(empUpper);
      return roleMatch || empMatch;
    })
    .slice(0, 40)
    .map((a) => {
      const acknowledged = a.acknowledgedBy.some((id) => id.toUpperCase() === empUpper);
      const linkedRosterStatus = a.rosterId ? rosterStatusById.get(a.rosterId) : undefined;
      const isApprovedOrArchivedRoster = Boolean(
        a.rosterId &&
          (!linkedRosterStatus ||
            linkedRosterStatus === 'APPROVED' ||
            linkedRosterStatus === 'ARCHIVED'),
      );
      const effectiveRequiresPopup =
        Boolean(a.requiresPopup) &&
        a.event !== 'ROSTER_FINALIZED' &&
        !isApprovedOrArchivedRoster;
      return {
        id: a.id,
        rosterId: a.rosterId,
        rosterTitle: a.rosterTitle,
        event: a.event,
        title: a.title,
        message: a.message,
        deadlineAt: a.deadlineAt,
        reviewWindowHours: a.reviewWindowHours,
        createdBy: a.createdBy,
        createdByName: a.createdByName,
        createdAt: a.createdAt,
        requiresPopup: effectiveRequiresPopup,
        acknowledged,
      };
    });

  const pendingPopups = matching.filter((a) => a.requiresPopup && !a.acknowledged);
  const unreadCount = matching.filter((a) => !a.acknowledged).length;

  res.json({
    ok: true,
    data: {
      pendingPopups,
      notifications: matching,
      unreadCount,
    },
  });
});

app.post('/api/alerts/:id/acknowledge', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT', 'OTHERS']);
  if (!auth) return;

  try {
    const result = await withLock(() => {
      const db = loadDb();
      const target = (db.userAlerts || []).find((a) => a.id === req.params.id);
      if (!target) throw new Error('Notification not found.');
      const empUpper = auth.user.empId.toUpperCase();
      if (!target.acknowledgedBy.some((id) => id.toUpperCase() === empUpper)) {
        target.acknowledgedBy.push(auth.user.empId);
        saveDb(db);
      }
      return { acknowledged: true, id: target.id };
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(404).json({ ok: false, error: err instanceof Error ? err.message : 'Unable to acknowledge alert.' });
  }
});

app.post('/api/alerts/acknowledge-all', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT', 'OTHERS']);
  if (!auth) return;

  await withLock(() => {
    const db = loadDb();
    const empUpper = auth.user.empId.toUpperCase();
    let updated = false;
    for (const a of db.userAlerts || []) {
      const roleMatch = a.targetRoles.length > 0 && a.targetRoles.includes(auth.user.role);
      const empMatch = a.targetEmpIds.length > 0 && a.targetEmpIds.includes(empUpper);
      if ((roleMatch || empMatch) && !a.acknowledgedBy.some((id) => id.toUpperCase() === empUpper)) {
        a.acknowledgedBy.push(auth.user.empId);
        updated = true;
      }
    }
    if (updated) saveDb(db);
  });

  res.json({ ok: true, data: { acknowledgedAll: true } });
});

// ---------------------------------------------------------------------------
// 2. Dashboard
// ---------------------------------------------------------------------------

app.get('/api/dashboard', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT']);
  if (!auth) return;

  const db = loadDb();
  enforceRosterDeadlines(db);

  const visibleRosters = db.rosters
    .filter((r) => {
      if (auth.user.role === 'AGENT' || auth.user.role === 'SUPPORT_STAFF') {
        return r.status !== 'DRAFT' && r.status !== 'ARCHIVED';
      }
      return r.status !== 'ARCHIVED';
    })
    .sort((a, b) => b.startDate.localeCompare(a.startDate));

  const activeRoster = visibleRosters[0] || null;
  const activeRosterWindow = activeRoster ? computeRosterWindowState(db, activeRoster, auth.user) : null;
  const activeShifts = activeRoster
    ? db.rosterShifts.filter((s) => s.rosterId === activeRoster.rosterId)
    : [];

  const rosteredSet = new Set(activeShifts.map((s) => s.empId));
  const changesApplied = activeShifts.filter((s) => s.shift !== s.originalShift).length;
  const openRequestsForActive = activeRoster
    ? db.requests.filter((r) => r.rosterId === activeRoster.rosterId && r.status === 'PENDING_MANAGER').length
    : 0;

  const allPendingRequests = db.requests.filter((r) => r.status === 'PENDING_MANAGER');
  const pendingApprovalRosters = db.rosters.filter((r) => r.status === 'PENDING_APPROVAL');
  const tlOwnPending =
    auth.user.role === 'TL'
      ? allPendingRequests.filter((r) => r.raisedBy.toUpperCase() === auth.user.empId.toUpperCase()).length
      : 0;

  const userNameMap = Object.fromEntries(db.users.map((u) => [u.empId, u.name]));

  res.json({
    ok: true,
    data: {
      orgName: db.settings.ORG_NAME,
      currentUser: toPublicUser(auth.user),
      activeRoster,
      activeRosterWindow,
      rosteredCount: rosteredSet.size,
      openRequestsCount: openRequestsForActive,
      changesAppliedCount: changesApplied,
      totalPendingRequests: allPendingRequests.length,
      tlOwnPendingCount: tlOwnPending,
      pendingApprovalRosters,
      waitingForManager: {
        pendingRequests: allPendingRequests.slice(0, 8),
        pendingRequestsCount: allPendingRequests.length,
        pendingRosters: pendingApprovalRosters,
        pendingRostersCount: pendingApprovalRosters.length,
      },
      recentRosters: visibleRosters.slice(0, 6),
      userNameMap,
    },
  });
});

// ---------------------------------------------------------------------------
// 3. Rosters, Upload, Grid, Transitions, Export & My Roster
// ---------------------------------------------------------------------------

app.get('/api/rosters', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  const db = loadDb();
  enforceRosterDeadlines(db);

  const isViewOnlyOthers = auth.user.role === 'OTHERS';
  const isSupportStaffScoped =
    auth.user.role === 'SUPPORT_STAFF' &&
    !hasFinalApprovalAccess(auth.user) &&
    !hasApprovedRosterEditAccess(auth.user);
  let visibleRosterIds: Set<string> | null = null;
  if (isViewOnlyOthers) {
    const roleByEmp = new Map(db.users.map((u) => [u.empId.toUpperCase(), u.role]));
    visibleRosterIds = new Set<string>();
    for (const s of db.rosterShifts) {
      const empRole = roleByEmp.get(s.empId.toUpperCase()) || 'AGENT';
      if (empRole === 'AGENT' || empRole === 'TL') {
        visibleRosterIds.add(s.rosterId);
      }
    }
  } else if (isSupportStaffScoped) {
    const allowedEmpIds = getSupportStaffAllowedEmpIds(db, auth.user);
    visibleRosterIds = new Set<string>();
    for (const s of db.rosterShifts) {
      if (allowedEmpIds.has(s.empId.toUpperCase())) {
        visibleRosterIds.add(s.rosterId);
      }
    }
  }

  const list = db.rosters
    .filter((r) => {
      if (
        (auth.user.role === 'AGENT' || isViewOnlyOthers || isSupportStaffScoped) &&
        r.status === 'DRAFT'
      ) {
        return false;
      }
      if (visibleRosterIds && !visibleRosterIds.has(r.rosterId)) return false;
      return true;
    })
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
  res.json({ ok: true, data: list });
});

app.get('/api/rosters/template', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  const canUploadAgents = hasAgentRosterUploadAccess(auth.user);
  const canUploadSupport = hasSupportRosterUploadAccess(auth.user);
  if (!canUploadAgents && !canUploadSupport) {
    res.status(403).json({
      ok: false,
      error: 'Permission denied: You do not have roster upload access.',
    });
    return;
  }

  const db = loadDb();
  const uploadScope = normalizeUploadScope(req.query.scope);

  if (uploadScope === 'SUPPORT_STAFF' && !canUploadSupport) {
    res.status(403).json({
      ok: false,
      error:
        'Permission denied: You do not have Support Staff (Team Leaders, WFM & Managers) roster upload access. Only Super Admin can grant or modify this permission.',
    });
    return;
  }
  if (uploadScope === 'AGENTS_ONLY' && !canUploadAgents) {
    res.status(403).json({
      ok: false,
      error: 'Permission denied: Your login role does not have Agent Roster upload access.',
    });
    return;
  }

  const startDate = String(req.query.startDate || formatDateInTz(new Date(), db.settings.TIMEZONE));
  const days = Math.min(Math.max(Number(req.query.days || 7), 1), Number(db.settings.MAX_ROSTER_DAYS || 31));
  const dates = getDatesRange(startDate, days);

  const roleOrder: Record<Role, number> = {
    MANAGER: 1,
    WFM: 2,
    TL: 3,
    SUPPORT_STAFF: 4,
    AGENT: 5,
    OTHERS: 6,
    SUPER_ADMIN: 7,
  };

  const allowedRoles: Role[] =
    uploadScope === 'SUPPORT_STAFF'
      ? ['MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF']
      : ['AGENT'];

  const activeStaff = db.users
    .filter((u) => u.status === 'ACTIVE' && allowedRoles.includes(u.role))
    .sort((a, b) => roleOrder[a.role] - roleOrder[b.role] || a.team.localeCompare(b.team) || a.name.localeCompare(b.name));

  const lines: string[] = [];

  if (uploadScope === 'AGENTS_ONLY') {
    const monthAbbr = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const weekdayAbbr = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const formatDdMonYy = (ymd: string) => {
      const [y, m, d] = ymd.split('-').map(Number);
      return `${String(d).padStart(2, '0')}-${monthAbbr[m - 1]}-${String(y).slice(-2)}`;
    };
    const getDow = (ymd: string) => {
      const [y, m, d] = ymd.split('-').map(Number);
      return weekdayAbbr[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    };

    const userById = new Map(db.users.map((u) => [u.empId.toUpperCase(), u]));
    const firstManager = db.users.find((u) => u.status === 'ACTIVE' && u.role === 'MANAGER');

    const row1 = ['', '', '', '', '', '', '', '', '', '', ...dates.map(getDow)];
    const row2 = [
      'EMP ID',
      'Name',
      'Email Id',
      'Batch',
      'Team Lead',
      'TL email ID',
      'AM',
      'Vendor',
      'Shift code',
      'Shift',
      ...dates.map(formatDdMonYy),
    ];
    lines.push(row1.map(csvEscape).join(','));
    lines.push(row2.map(csvEscape).join(','));

    for (const u of activeStaff) {
      const tl = u.tlId ? userById.get(u.tlId.toUpperCase()) : undefined;
      const mgr =
        (tl?.tlId ? userById.get(tl.tlId.toUpperCase()) : undefined) || firstManager;
      const row = [
        u.empId,
        u.name,
        u.email,
        u.team || '',
        tl?.name || '',
        tl?.email || '',
        mgr?.name || '',
        'Vertex',
        'C',
        '09:00-18:00',
        ...dates.map((_, i) => (i === 5 || i === 6 ? 'WO' : '09:00-18:00')),
      ];
      lines.push(row.map(csvEscape).join(','));
    }
  } else {
    const header = ['Employee ID', 'Name', 'Email', 'Team', ...dates].map(csvEscape).join(',');
    lines.push(header);
    for (const u of activeStaff) {
      const row = [
        u.empId,
        u.name,
        u.email,
        u.team,
        ...dates.map((_, i) => (i >= 5 ? 'WO' : '09:00-18:00')),
      ];
      lines.push(row.map(csvEscape).join(','));
    }
  }

  const suffix = uploadScope === 'SUPPORT_STAFF' ? '-support-staff' : '-agents';
  res.json({
    ok: true,
    data: {
      filename: `roster-template${suffix}-${startDate}.csv`,
      csv: lines.join('\n'),
    },
  });
});

app.post('/api/rosters/preview', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  const canUploadAgents = hasAgentRosterUploadAccess(auth.user);
  const canUploadSupport = hasSupportRosterUploadAccess(auth.user);
  if (!canUploadAgents && !canUploadSupport) {
    res.status(403).json({
      ok: false,
      error: 'Permission denied: You do not have roster upload access.',
    });
    return;
  }

  const { rawText, matrix, fallbackStartDate, uploadScope: rawScope } = req.body || {};
  const uploadScope = normalizeUploadScope(rawScope);

  if (uploadScope === 'SUPPORT_STAFF' && !canUploadSupport) {
    res.status(403).json({
      ok: false,
      error:
        'Permission denied: You do not have Support Staff (Team Leaders, WFM & Managers) roster upload access. Only Super Admin can grant or modify this permission.',
    });
    return;
  }
  if (uploadScope === 'AGENTS_ONLY' && !canUploadAgents) {
    res.status(403).json({
      ok: false,
      error: 'Permission denied: Your login role does not have Agent Roster upload access.',
    });
    return;
  }

  const grid: string[][] = Array.isArray(matrix) ? matrix : parseDelimitedText(String(rawText || ''));
  const db = loadDb();
  const users = getUsersCached();
  const maxDays = Number(db.settings.MAX_ROSTER_DAYS || 31);
  const preview = parseRosterMatrix(
    grid,
    fallbackStartDate,
    users,
    getShiftCodesCached(),
    maxDays,
    uploadScope,
  );

  const restrictedRoleRows = findScopeMismatchRows(preview.rows, users, uploadScope);
  const errors = [...preview.errors];
  if (restrictedRoleRows.length > 0) {
    const listText = restrictedRoleRows
      .slice(0, 6)
      .map((r) => `${r.name} (${r.empId} - ${r.role})`)
      .join(', ');
    if (uploadScope === 'SUPPORT_STAFF') {
      errors.push(
        `Support Staff Roster upload accepts Support Staff, Team Leaders, WFM, and Operations Managers only. Remove ${restrictedRoleRows.length} out-of-scope row(s) (${listText}${restrictedRoleRows.length > 6 ? '...' : ''})${canUploadAgents ? ' or switch to "Upload Agent Roster Only"' : ''}.`,
      );
    } else if (canUploadSupport) {
      errors.push(
        `Agent Roster Only upload accepts Agents only. Remove ${restrictedRoleRows.length} non-agent row(s) (${listText}${restrictedRoleRows.length > 6 ? '...' : ''}) or switch to "Upload Roster for Support Staff (Support Staff, Team Leaders, WFM & Managers)".`,
      );
    } else {
      errors.push(
        `Agent Roster Only upload accepts Agents only. Support Staff (Support Staff, Team Leaders, WFM & Managers) roster upload requires permission granted by Super Admin. Remove ${restrictedRoleRows.length} restricted row(s): ${listText}${restrictedRoleRows.length > 6 ? '...' : ''}.`,
      );
    }
  }

  const approvedLeaveMismatches = findUnmarkedApprovedLeaves(
    db,
    preview.rows,
    preview.dates,
    uploadScope,
  );
  if (approvedLeaveMismatches.length > 0) {
    errors.push(
      `${approvedLeaveMismatches.length} approved leave(s) are NOT marked in this tentative roster. Update the sheet to mark leave (${approvedLeaveMismatches[0].expectedCode}) for the listed agent(s) and date(s) before uploading.`,
    );
  }

  res.json({
    ok: true,
    data: {
      ...preview,
      errors,
      uploadScope,
      restrictedRoleRows,
      approvedLeaveMismatches,
      canUploadLeadershipRosters: canUploadSupport,
      canUploadSupportRosters: canUploadSupport,
      canUploadAgentRosters: canUploadAgents,
      canAutoCreateUsers: auth.user.role === 'SUPER_ADMIN' && uploadScope === 'AGENTS_ONLY',
    },
  });
});

app.post('/api/rosters', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  try {
    const canUploadAgents = hasAgentRosterUploadAccess(auth.user);
    const canUploadSupport = hasSupportRosterUploadAccess(auth.user);
    if (!canUploadAgents && !canUploadSupport) {
      res.status(403).json({
        ok: false,
        error: 'Permission denied: You do not have roster upload access.',
      });
      return;
    }

    const {
      title,
      rawText,
      matrix,
      fallbackStartDate,
      addUnknownUsers,
      uploadScope: rawScope,
      reviewWindowHours: rawReviewWindowHours,
    } = req.body || {};
    const uploadScope = normalizeUploadScope(rawScope);

    if (uploadScope === 'SUPPORT_STAFF' && !canUploadSupport) {
      res.status(403).json({
        ok: false,
        error:
          'Permission denied: You do not have Support Staff (Team Leaders, WFM & Managers) roster upload access. Only Super Admin can grant or modify this permission.',
      });
      return;
    }
    if (uploadScope === 'AGENTS_ONLY' && !canUploadAgents) {
      res.status(403).json({
        ok: false,
        error: 'Permission denied: Your login role does not have Agent Roster upload access.',
      });
      return;
    }

    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) {
      res.status(400).json({ ok: false, error: 'Roster title is required.' });
      return;
    }

    const parsedWindowHours = Number(rawReviewWindowHours);
    if (
      rawReviewWindowHours === undefined ||
      rawReviewWindowHours === null ||
      String(rawReviewWindowHours).trim() === '' ||
      !Number.isFinite(parsedWindowHours) ||
      parsedWindowHours < 1 ||
      parsedWindowHours > 720
    ) {
      res.status(400).json({
        ok: false,
        error:
          'Please set the TL change request window in hours (between 1 and 720 hours) before uploading the tentative roster.',
      });
      return;
    }
    const reviewWindowHours = Math.round(parsedWindowHours * 10) / 10;

    const result = await withLock(() => {
      const db = loadDb();
      const maxDays = Number(db.settings.MAX_ROSTER_DAYS || 31);
      const grid: string[][] = Array.isArray(matrix) ? matrix : parseDelimitedText(String(rawText || ''));
      const preview = parseRosterMatrix(
        grid,
        fallbackStartDate,
        db.users,
        db.shiftCodes,
        maxDays,
        uploadScope,
      );

      if (preview.errors.length > 0) {
        throw new Error(preview.errors[0]);
      }
      if (preview.invalidCells.length > 0) {
        const first = preview.invalidCells[0];
        throw new Error(
          `Found ${preview.invalidCells.length} invalid shift code(s), e.g. "${first.value}" for ${first.empId} on ${first.date}.`,
        );
      }

      // Strictly enforce upload scope (AGENTS_ONLY vs SUPPORT_STAFF) and per-user Support Staff upload access
      const mismatched = findScopeMismatchRows(preview.rows, db.users, uploadScope);
      if (mismatched.length > 0) {
        const sample = mismatched
          .slice(0, 5)
          .map((r) => `${r.name} (${r.empId} · ${r.role})`)
          .join(', ');
        const msg =
          uploadScope === 'SUPPORT_STAFF'
            ? `Support Staff Roster upload accepts Support Staff, Team Leaders, WFM, and Operations Managers only. Found out-of-scope staff: ${sample}.`
            : canUploadSupport
              ? `Agent Roster Only upload accepts Agents only. Remove non-agent staff (${sample}) or switch to Support Staff Roster upload.`
              : `Permission denied: Agent Roster Only upload accepts Agents only. Support Staff (Support Staff, Team Leaders, WFM & Managers) roster upload requires permission granted by Super Admin. Found restricted staff: ${sample}.`;
        const err = new Error(msg);
        (err as Error & { statusCode?: number }).statusCode = !canUploadSupport && uploadScope === 'AGENTS_ONLY' ? 403 : 400;
        throw err;
      }

      // Enforce that all system-approved leaves overlapping this tentative roster are marked in the uploaded sheet
      const approvedLeaveMismatches = findUnmarkedApprovedLeaves(
        db,
        preview.rows,
        preview.dates,
        uploadScope,
      );
      if (approvedLeaveMismatches.length > 0) {
        const err = new Error(
          `Upload blocked: ${approvedLeaveMismatches.length} approved leave(s) are not marked in the tentative roster. Review the details and mark leave before uploading.`,
        ) as Error & {
          statusCode?: number;
          code?: string;
          approvedLeaveMismatches?: ApprovedLeaveMismatchServer[];
        };
        err.statusCode = 409;
        err.code = 'APPROVED_LEAVE_UNMARKED';
        err.approvedLeaveMismatches = approvedLeaveMismatches;
        throw err;
      }

      if (addUnknownUsers && preview.unknownEmpIds.length > 0) {
        if (uploadScope !== 'AGENTS_ONLY') {
          throw new Error('Unknown staff cannot be auto-created during Support Staff Roster upload. Register them in Users first.');
        }
        if (auth.user.role !== 'SUPER_ADMIN') {
          throw new Error('Only SUPER_ADMIN can auto-create unknown users during upload.');
        }
      }

      const now = nowIso();
      const knownSet = new Set(db.users.map((u) => u.empId.toUpperCase()));
      let createdUsersCount = 0;

      if (addUnknownUsers && uploadScope === 'AGENTS_ONLY' && preview.unknownEmpIds.length > 0) {
        for (const unk of preview.unknownEmpIds) {
          const { hash, salt } = hashPassword(DEFAULT_NEW_USER_PASSWORD);
          db.users.push({
            empId: unk.empId,
            name: unk.name || unk.empId,
            email: (unk.email || '').toLowerCase(),
            role: 'AGENT',
            designation: getDefaultDesignationForRole('AGENT'),
            team: unk.team || 'Unassigned',
            tlId: '',
            status: 'ACTIVE',
            canFinalApprove: false,
            canUploadSupportRoster: false,
            canApproveLeavePlan: false,
            canModifyApprovedLeave: false,
            canEditApprovedRoster: false,
            passwordHash: hash,
            salt,
            mustChangePwd: true,
            failedAttempts: 0,
            lockedUntil: '',
            createdAt: now,
            updatedAt: now,
          });
          knownSet.add(unk.empId.toUpperCase());
          createdUsersCount++;
        }
        clearTableCache('users');
      }

      const rosterId = `RST-${formatDateInTz(new Date(), db.settings.TIMEZONE).replace(/-/g, '')}-${Date.now()
        .toString(36)
        .slice(-4)
        .toUpperCase()}`;

      const shiftsToAdd: RosterShiftRecord[] = [];
      let includedEmployees = 0;

      for (const row of preview.rows) {
        if (!knownSet.has(row.empId.toUpperCase())) {
          continue; // Skip unknown Employee IDs
        }
        includedEmployees++;
        for (const dt of preview.dates) {
          const sh = normalizeShiftCode(row.shifts[dt], db.shiftCodes);
          shiftsToAdd.push({
            rosterId,
            empId: row.empId,
            date: dt,
            shift: sh,
            originalShift: sh,
            updatedBy: auth.user.empId,
            updatedAt: now,
          });
        }
      }

      if (shiftsToAdd.length === 0) {
        throw new Error('No known employees remained to save. Add unknown users first or verify Employee IDs.');
      }

      const reviewDeadlineAt = new Date(
        Date.parse(now) + reviewWindowHours * 60 * 60 * 1000,
      ).toISOString();
      const newRoster: RosterRecord = {
        rosterId,
        title: cleanTitle,
        startDate: preview.dates[0],
        days: preview.dates.length,
        status: 'REVIEW',
        createdBy: auth.user.empId,
        createdAt: now,
        reviewWindowHours,
        reviewWindowSetBy: auth.user.name,
        reviewWindowSetByRole: auth.user.role,
        reviewDeadlineAt,
        autoFinalized: false,
        tlConfirmations: {},
        publishedBy: auth.user.empId,
        publishedAt: now,
        submittedBy: '',
        submittedAt: '',
        approvedBy: '',
        approvedAt: '',
        managerNote: '',
      };

      db.rosters.unshift(newRoster);
      db.rosterShifts.push(...shiftsToAdd);

      // Record roster marking on any already-approved leave plans verified in this uploaded roster
      const uploadedEmpSet = new Set(shiftsToAdd.map((s) => s.empId.toUpperCase()));
      const uploadedDateSet = new Set(preview.dates);
      let verifiedApprovedLeaves = 0;
      for (const lp of db.leavePlans || []) {
        if (
          lp.status === 'APPROVED' &&
          uploadedEmpSet.has(lp.empId.toUpperCase()) &&
          lp.dates.some((d) => uploadedDateSet.has(d))
        ) {
          lp.rosterMarked = true;
          lp.rosterMarkedRosterId = rosterId;
          lp.rosterMarkedAt = now;
          lp.rosterMarkedBy = auth.user.empId;
          verifiedApprovedLeaves++;
        }
      }

      const scopeLabel =
        uploadScope === 'SUPPORT_STAFF'
          ? 'Support Staff (TL, WFM & Managers)'
          : 'Agent Roster Only';
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'UPLOAD_ROSTER',
        'Roster',
        rosterId,
        `Uploaded ${scopeLabel} tentative roster "${cleanTitle}" (${includedEmployees} staff × ${preview.dates.length} days, ${createdUsersCount} new user(s) created${verifiedApprovedLeaves ? `, ${verifiedApprovedLeaves} approved leave plan(s) verified in roster` : ''}). Configured ${formatWindowHoursLabel(reviewWindowHours)} TL change request window (deadline: ${reviewDeadlineAt}).`,
      );
      dispatchTentativeRosterNotifications(db, newRoster, auth.user, false);
      saveDb(db);
      return { roster: newRoster, includedEmployees, createdUsersCount, uploadScope };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const typedErr = err as Error & {
      statusCode?: number;
      code?: string;
      approvedLeaveMismatches?: ApprovedLeaveMismatchServer[];
    };
    const statusCode = typedErr?.statusCode || 400;
    res.status(statusCode).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Upload failed.',
      ...(typedErr?.code ? { code: typedErr.code } : {}),
      ...(typedErr?.approvedLeaveMismatches
        ? { approvedLeaveMismatches: typedErr.approvedLeaveMismatches }
        : {}),
    });
  }
});

app.get('/api/rosters/:id', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  const db = loadDb();
  enforceRosterDeadlines(db);

  const roster = db.rosters.find((r) => r.rosterId === req.params.id);
  if (!roster) {
    res.status(404).json({ ok: false, error: 'Roster not found.' });
    return;
  }
  if (
    (auth.user.role === 'AGENT' ||
      auth.user.role === 'OTHERS' ||
      (auth.user.role === 'SUPPORT_STAFF' && !hasFinalApprovalAccess(auth.user))) &&
    roster.status === 'DRAFT'
  ) {
    res.status(403).json({ ok: false, error: 'Draft rosters are not visible to your account.' });
    return;
  }

  const isViewOnlyOthers = auth.user.role === 'OTHERS';
  const dates = getDatesRange(roster.startDate, roster.days);
  const shifts = db.rosterShifts.filter((s) => s.rosterId === roster.rosterId);
  const userMap = new Map(db.users.map((u) => [u.empId.toUpperCase(), toPublicUser(u)]));
  const tlUsersById = new Map(
    db.users.filter((u) => u.role === 'TL').map((u) => [u.empId.toUpperCase(), toPublicUser(u)]),
  );

  const pendingReqs = isViewOnlyOthers
    ? []
    : db.requests.filter((r) => r.rosterId === roster.rosterId && r.status === 'PENDING_MANAGER');
  const pendingCellMap: Record<string, string> = {};
  for (const pr of pendingReqs) {
    try {
      const effs = JSON.parse(pr.effectJson || '[]') as Array<{ empId: string; date: string }>;
      for (const e of effs) {
        pendingCellMap[`${e.empId.toUpperCase()}|${e.date}`] = pr.reqId;
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  const empMap = new Map<string, ReturnType<typeof toPublicUser>>();
  const cells: Record<
    string,
    { shift: string; originalShift: string; changed: boolean; pendingReqId: string }
  > = {};

  // Agents (unless granted Final Approval or Real-Time Roster Edit access by Super Admin) view their own schedule plus ALL TLs,
  // Workforce Planners (WFM), Operations Managers, and Support Staff (never other Agents).
  const applyAgentFilter =
    auth.user.role === 'AGENT' &&
    !hasFinalApprovalAccess(auth.user) &&
    !hasApprovedRosterEditAccess(auth.user);
  const agentAllowedIds = new Set<string>([auth.user.empId.toUpperCase()]);
  if (applyAgentFilter) {
    for (const u of db.users) {
      if (u.status === 'ACTIVE' && MANAGER_ONLY_ROSTER_ROLES.includes(u.role)) {
        agentAllowedIds.add(u.empId.toUpperCase());
      }
    }
  }

  // Support Staff (unless granted Final Approval or Real-Time Roster Edit access by Super Admin) view strictly:
  // their own schedule + all Support Staff / Leadership shifts + their reporting manager's Agents' shifts.
  const applySupportStaffFilter =
    auth.user.role === 'SUPPORT_STAFF' &&
    !hasFinalApprovalAccess(auth.user) &&
    !hasApprovedRosterEditAccess(auth.user);
  const supportStaffAllowedIds = applySupportStaffFilter
    ? getSupportStaffAllowedEmpIds(db, auth.user)
    : null;

  for (const s of shifts) {
    const id = s.empId.toUpperCase();
    if (applyAgentFilter && !agentAllowedIds.has(id)) continue;
    if (supportStaffAllowedIds && !supportStaffAllowedIds.has(id)) continue;
    const matchedUser = userMap.get(id);
    const resolvedRole = matchedUser?.role || 'AGENT';
    // View-Only "Others" accounts strictly see Agents and Team Leads ONLY
    if (isViewOnlyOthers && resolvedRole !== 'AGENT' && resolvedRole !== 'TL') continue;

    if (!empMap.has(id)) {
      const baseEmp = matchedUser || {
        empId: id,
        name: id,
        email: '',
        role: 'AGENT' as Role,
        designation: getDefaultDesignationForRole('AGENT'),
        team: 'Unassigned',
        tlId: '',
        status: 'ACTIVE' as const,
        canFinalApprove: false,
        canUploadSupportRoster: false,
        canApproveLeavePlan: false,
        canModifyApprovedLeave: false,
        canEditApprovedRoster: false,
        mustChangePwd: false,
        failedAttempts: 0,
        lockedUntil: '',
        createdAt: '',
        updatedAt: '',
      };
      // For OTHERS, strip non-TL reporting links (e.g., TL -> Manager) so leadership IDs never leak
      const sanitizedEmp =
        isViewOnlyOthers && baseEmp.tlId && !tlUsersById.has(baseEmp.tlId.toUpperCase())
          ? { ...baseEmp, tlId: '' }
          : baseEmp;
      empMap.set(id, sanitizedEmp);
    }
    cells[`${id}|${s.date}`] = {
      shift: s.shift,
      originalShift: s.originalShift,
      changed: s.shift !== s.originalShift,
      pendingReqId: isViewOnlyOthers ? '' : pendingCellMap[`${id}|${s.date}`] || '',
    };
  }

  const employees = Array.from(empMap.values()).sort(
    (a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name),
  );

  // Build Reporting TL directory strictly from Team Leads relevant to the visible roster rows
  const reportingTlMap = new Map<string, { empId: string; name: string; team: string }>();
  for (const emp of employees) {
    if (emp.role === 'TL') {
      reportingTlMap.set(emp.empId.toUpperCase(), {
        empId: emp.empId,
        name: emp.name,
        team: emp.team,
      });
    }
    if (emp.tlId) {
      const tlRec = tlUsersById.get(emp.tlId.toUpperCase());
      if (tlRec) {
        reportingTlMap.set(tlRec.empId.toUpperCase(), {
          empId: tlRec.empId,
          name: tlRec.name,
          team: tlRec.team,
        });
      }
    }
  }
  const reportingTls = Array.from(reportingTlMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  const tlNameMap: Record<string, string> = {};
  for (const tl of reportingTls) {
    tlNameMap[tl.empId.toUpperCase()] = tl.name;
  }

  // Calculate "On floor" counts per day
  const shiftCodes = getShiftCodesCached();
  const onFloorCounts: Record<string, number> = {};
  for (const dt of dates) {
    let cnt = 0;
    for (const emp of employees) {
      const cell = cells[`${emp.empId.toUpperCase()}|${dt}`];
      if (cell && isWorkingShift(cell.shift, shiftCodes)) cnt++;
    }
    onFloorCounts[dt] = cnt;
  }

  const rawWindowState = computeRosterWindowState(db, roster, auth.user);
  const windowState = isViewOnlyOthers
    ? {
        ...rawWindowState,
        reviewWindowSetBy: undefined,
        reviewWindowSetByRole: undefined,
        canRaiseRequests: false,
        raiseBlockReason: 'View-only access.',
        rosteredTls: [],
        myTlConfirmed: false,
        myTlCanConfirmFinal: false,
        myTlConfirmBlockReason: 'View-only access.',
      }
    : rawWindowState;

  res.json({
    ok: true,
    data: {
      roster,
      dates,
      employees,
      cells,
      onFloorCounts,
      shiftCodes,
      minOnFloor: Number(db.settings.MIN_ON_FLOOR || 6),
      windowState,
      reportingTls,
      tlNameMap,
    },
  });
});

app.patch('/api/rosters/:id/cell', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM']);
  if (!auth) return;

  try {
    const { empId, date, newShift, reason } = req.body || {};
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      res.status(400).json({ ok: false, error: 'A reason is required when updating a tentative roster cell.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      enforceRosterDeadlines(db);
      const roster = db.rosters.find((r) => r.rosterId === req.params.id);
      if (!roster) throw new Error('Roster not found.');

      const hoursLabel = formatWindowHoursLabel(getRosterWindowHours(roster));
      const deadlineMs = Date.parse(getRosterDeadlineIso(roster));
      const windowExpired = Date.now() >= deadlineMs;

      if (windowExpired || roster.status === 'APPROVED' || roster.status === 'ARCHIVED') {
        throw new Error(
          `The ${hoursLabel} tentative roster window has closed. No changes will be entertained in the roster and the locked roster is considered as the Final roster.`,
        );
      }
      if (roster.status !== 'DRAFT' && roster.status !== 'REVIEW') {
        throw new Error(
          `Tentative cells can only be edited while the roster is in DRAFT or REVIEW within the configured ${hoursLabel} window.`,
        );
      }

      const normShift = normalizeShiftCode(String(newShift || ''), db.shiftCodes);
      if (!isValidShiftCode(normShift, db.shiftCodes)) {
        throw new Error(`Invalid shift code "${newShift}".`);
      }

      const targetUser = db.users.find(
        (u) => u.empId.toUpperCase() === String(empId || '').toUpperCase(),
      );
      if (
        auth.user.role !== 'MANAGER' &&
        targetUser &&
        MANAGER_ONLY_ROSTER_ROLES.includes(targetUser.role)
      ) {
        const err = new Error(
          `Permission denied: Only Operations Managers can upload or modify rosters for Team Leaders, Operations Managers, and WFM staff (${targetUser.name} is ${targetUser.role}).`,
        );
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }

      const cell = db.rosterShifts.find(
        (s) =>
          s.rosterId === roster.rosterId &&
          s.empId.toUpperCase() === String(empId || '').toUpperCase() &&
          s.date === date,
      );
      if (!cell) throw new Error('Shift cell not found.');

      const oldShift = cell.shift;
      cell.shift = normShift;
      cell.updatedBy = auth.user.empId;
      cell.updatedAt = nowIso();

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        roster.status === 'DRAFT' ? 'EDIT_DRAFT_CELL' : 'UPDATE_TENTATIVE_CELL',
        'RosterShift',
        `${roster.rosterId}:${cell.empId}:${cell.date}`,
        `${oldShift} -> ${normShift} | Reason: ${cleanReason}`,
      );

      // Notify all users & trigger Agent + TL popups whenever the tentative roster is updated by WFM / Ops
      if (roster.status === 'REVIEW') {
        dispatchTentativeRosterNotifications(db, roster, auth.user, true);
      }

      saveDb(db);
      return { oldShift, newShift: normShift };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const statusCode = (err as Error & { statusCode?: number })?.statusCode || 400;
    res.status(statusCode).json({ ok: false, error: err instanceof Error ? err.message : 'Cell update failed.' });
  }
});

// Team Lead: Confirm Roster as Final (strictly within 48h window, zero pending, all raised requests approved)
app.post('/api/rosters/:id/tl-confirm-final', async (req, res) => {
  const auth = requireAuth(req, res, ['TL']);
  if (!auth) return;

  try {
    const result = await withLock(() => {
      const db = loadDb();
      enforceRosterDeadlines(db);

      const roster = db.rosters.find((r) => r.rosterId === req.params.id);
      if (!roster) throw new Error('Roster not found.');
      if (roster.status !== 'REVIEW') {
        throw new Error('Roster is no longer in REVIEW status.');
      }

      const hoursLabel = formatWindowHoursLabel(getRosterWindowHours(roster));
      const state = computeRosterWindowState(db, roster, auth.user);
      if (state.windowExpired) {
        throw new Error(
          `The ${hoursLabel} review window has expired and this locked roster is already finalized.`,
        );
      }
      if (state.myTlConfirmed) {
        throw new Error('You have already confirmed your team roster as final.');
      }
      if (!state.myTlCanConfirmFinal) {
        throw new Error(
          state.myTlConfirmBlockReason ||
            'Cannot confirm roster as final while pending or unapproved requests exist under your team.',
        );
      }

      const now = nowIso();
      if (!roster.tlConfirmations) roster.tlConfirmations = {};
      roster.tlConfirmations[auth.user.empId.toUpperCase()] = {
        tlEmpId: auth.user.empId,
        tlName: auth.user.name,
        team: auth.user.team,
        confirmedAt: now,
        mode: 'MANUAL',
      };

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'TL_CONFIRM_FINAL',
        'Roster',
        roster.rosterId,
        `Team Lead ${auth.user.name} (${auth.user.team}) confirmed roster as final within the ${hoursLabel} window.`,
      );

      // Check if ALL rostered TLs have now confirmed -> finalize the entire roster
      const rosteredTls = getRosteredTls(db, roster.rosterId);
      const allConfirmed =
        rosteredTls.length > 0 &&
        rosteredTls.every((tl) => Boolean(roster.tlConfirmations?.[tl.empId.toUpperCase()]));

      if (allConfirmed) {
        roster.status = 'APPROVED';
        roster.autoFinalized = false;
        roster.approvedBy = 'ALL_TLS_CONFIRMED';
        roster.approvedAt = now;
        roster.managerNote =
          roster.managerNote ||
          `Finalized after all Team Leads confirmed their team rosters within the ${hoursLabel} window.`;

        appendAudit(
          db,
          'SYSTEM',
          'SYSTEM',
          'ROSTER_FINALIZED_ALL_TLS',
          'Roster',
          roster.rosterId,
          `All ${rosteredTls.length} Team Lead(s) confirmed "${roster.title}" as final.`,
        );

        const allActiveEmails = db.users
          .filter((u) => u.status === 'ACTIVE' && u.email)
          .map((u) => u.email);
        logNotification(
          db,
          'ROSTER_FINALIZED',
          allActiveEmails,
          `[Roster & Attendance Desk] Final Roster Confirmed: ${roster.title}`,
          `All Team Leads have confirmed "${roster.title}" as final. Only Operations Managers can now update or swap agent shifts.`,
        );
        suppressAllPopupsForRoster(db, roster.rosterId);
        createUserAlert(db, {
          rosterId: roster.rosterId,
          rosterTitle: roster.title,
          event: 'ROSTER_FINALIZED',
          targetRoles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT'],
          title: 'Roster Confirmed as Final',
          message: `All Team Leads have confirmed "${roster.title}" as final.`,
          deadlineAt: roster.reviewDeadlineAt,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });
      } else {
        const opsEmails = db.users
          .filter((u) => u.status === 'ACTIVE' && (u.role === 'MANAGER' || u.role === 'WFM') && u.email)
          .map((u) => u.email);
        logNotification(
          db,
          'TL_ROSTER_CONFIRMED',
          opsEmails,
          `[Roster & Attendance Desk] TL ${auth.user.name} confirmed ${auth.user.team} roster as final`,
          `${auth.user.name} (${auth.user.empId}) confirmed team "${auth.user.team}" as final for "${roster.title}".`,
        );
      }

      saveDb(db);
      return {
        roster,
        allConfirmed,
        windowState: computeRosterWindowState(db, roster, auth.user),
      };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Unable to confirm roster as final.' });
  }
});

// Super Admin or authorized user (canEditApprovedRoster): Directly update a shift in real time (including on APPROVED rosters)
app.post('/api/rosters/:id/manager-shift-update', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT']);
  if (!auth) return;
  if (!hasApprovedRosterEditAccess(auth.user)) {
    res.status(403).json({
      ok: false,
      error: 'You do not have Real-Time Approved Roster Edit access. Contact Super Admin.',
    });
    return;
  }

  try {
    const empId = String(req.body?.empId || '').trim().toUpperCase();
    const date = String(req.body?.date || '').trim();
    const newShiftRaw = String(req.body?.newShift || '').trim();
    const reason = String(req.body?.reason || '').trim();

    if (!empId || !date || !newShiftRaw) {
      res.status(400).json({ ok: false, error: 'Employee, date, and new shift are required.' });
      return;
    }
    if (!reason) {
      res.status(400).json({ ok: false, error: 'An audit reason is required to update a shift.' });
      return;
    }

    const actorRoleLabel =
      auth.user.role === 'SUPER_ADMIN'
        ? 'Super Admin'
        : auth.user.role === 'MANAGER'
          ? 'Operations Manager'
          : 'Authorized Roster Editor';

    const result = await withLock(() => {
      const db = loadDb();
      enforceRosterDeadlines(db);

      const roster = db.rosters.find((r) => r.rosterId === req.params.id);
      if (!roster) throw new Error('Roster not found.');
      if (roster.status === 'ARCHIVED') throw new Error('Archived rosters cannot be modified.');

      const normShift = normalizeShiftCode(newShiftRaw, db.shiftCodes);
      if (!isValidShiftCode(normShift, db.shiftCodes)) {
        throw new Error(`Invalid shift code "${newShiftRaw}".`);
      }

      const cell = db.rosterShifts.find(
        (s) => s.rosterId === roster.rosterId && s.empId.toUpperCase() === empId && s.date === date,
      );
      if (!cell) throw new Error(`No rostered cell found for ${empId} on ${date}.`);
      if (cell.shift.toUpperCase() === normShift.toUpperCase()) {
        throw new Error(`${empId} is already assigned to ${normShift} on ${date}.`);
      }

      const emp = db.users.find((u) => u.empId.toUpperCase() === empId);
      const oldShift = cell.shift;
      const now = nowIso();
      cell.shift = normShift;
      cell.updatedBy = auth.user.empId;
      cell.updatedAt = now;

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'REALTIME_ROSTER_SHIFT_UPDATE',
        'RosterShift',
        `${roster.rosterId}:${cell.empId}:${cell.date}`,
        `${actorRoleLabel} (${auth.user.name}) updated ${emp?.name || empId} on ${date} (${roster.status} roster): ${oldShift} -> ${normShift} | Reason: ${reason}`,
      );

      const targetEmpIds = [empId];
      const notifyEmails: string[] = [];
      if (emp?.email) notifyEmails.push(emp.email);
      if (emp?.tlId) {
        targetEmpIds.push(emp.tlId.toUpperCase());
        const tl = db.users.find((u) => u.empId.toUpperCase() === emp.tlId.toUpperCase());
        if (tl?.email) notifyEmails.push(tl.email);
      }

      logNotification(
        db,
        'MANAGER_SHIFT_UPDATED',
        notifyEmails,
        `[Roster & Attendance Desk] Shift Updated by ${actorRoleLabel} (${date})`,
        `${actorRoleLabel} ${auth.user.name} updated ${emp?.name || empId}'s shift on ${date} from ${oldShift} to ${normShift}. Reason: ${reason}`,
      );

      createUserAlert(db, {
        rosterId: roster.rosterId,
        rosterTitle: roster.title,
        event: 'MANAGER_SHIFT_CHANGED',
        targetEmpIds,
        title: `Shift Updated for ${date}`,
        message: `${actorRoleLabel} ${auth.user.name} updated ${emp?.name || empId} (${empId}) on ${date} from ${oldShift} to ${normShift}. Reason: ${reason}`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      return { empId, date, oldShift, newShift: normShift };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Real-time shift update failed.' });
  }
});

// Super Admin or authorized user (canEditApprovedRoster): Directly swap shifts between two rostered staff on a date
app.post('/api/rosters/:id/manager-shift-swap', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT']);
  if (!auth) return;
  if (!hasApprovedRosterEditAccess(auth.user)) {
    res.status(403).json({
      ok: false,
      error: 'You do not have Real-Time Approved Roster Edit access. Contact Super Admin.',
    });
    return;
  }

  try {
    const empId = String(req.body?.empId || '').trim().toUpperCase();
    const peerEmpId = String(req.body?.peerEmpId || '').trim().toUpperCase();
    const date = String(req.body?.date || '').trim();
    const reason = String(req.body?.reason || '').trim();

    if (!empId || !peerEmpId || !date) {
      res.status(400).json({ ok: false, error: 'Both employees and a date are required for a shift swap.' });
      return;
    }
    if (empId === peerEmpId) {
      res.status(400).json({ ok: false, error: 'Select two different employees to swap shifts.' });
      return;
    }
    if (!reason) {
      res.status(400).json({ ok: false, error: 'An audit reason is required to swap shifts.' });
      return;
    }

    const actorRoleLabel =
      auth.user.role === 'SUPER_ADMIN'
        ? 'Super Admin'
        : auth.user.role === 'MANAGER'
          ? 'Operations Manager'
          : 'Authorized Roster Editor';

    const result = await withLock(() => {
      const db = loadDb();
      enforceRosterDeadlines(db);

      const roster = db.rosters.find((r) => r.rosterId === req.params.id);
      if (!roster) throw new Error('Roster not found.');
      if (roster.status === 'ARCHIVED') throw new Error('Archived rosters cannot be modified.');

      const cellA = db.rosterShifts.find(
        (s) => s.rosterId === roster.rosterId && s.empId.toUpperCase() === empId && s.date === date,
      );
      const cellB = db.rosterShifts.find(
        (s) => s.rosterId === roster.rosterId && s.empId.toUpperCase() === peerEmpId && s.date === date,
      );
      if (!cellA || !cellB) {
        throw new Error(`Both ${empId} and ${peerEmpId} must be rostered on ${date} to swap shifts.`);
      }
      if (cellA.shift.toUpperCase() === cellB.shift.toUpperCase()) {
        throw new Error(`Both employees already have the same shift (${cellA.shift}) on ${date}.`);
      }

      const oldA = cellA.shift;
      const oldB = cellB.shift;
      const now = nowIso();
      cellA.shift = oldB;
      cellA.updatedBy = auth.user.empId;
      cellA.updatedAt = now;
      cellB.shift = oldA;
      cellB.updatedBy = auth.user.empId;
      cellB.updatedAt = now;

      const empA = db.users.find((u) => u.empId.toUpperCase() === empId);
      const empB = db.users.find((u) => u.empId.toUpperCase() === peerEmpId);

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'REALTIME_ROSTER_SHIFT_SWAP',
        'RosterShift',
        `${roster.rosterId}:${empId}<->${peerEmpId}:${date}`,
        `${actorRoleLabel} (${auth.user.name}) swapped ${empA?.name || empId} (${oldA} -> ${oldB}) with ${empB?.name || peerEmpId} (${oldB} -> ${oldA}) on ${date} (${roster.status} roster) | Reason: ${reason}`,
      );

      const targetEmpIds = new Set<string>([empId, peerEmpId]);
      const notifyEmails: string[] = [];
      for (const emp of [empA, empB]) {
        if (emp?.email) notifyEmails.push(emp.email);
        if (emp?.tlId) {
          targetEmpIds.add(emp.tlId.toUpperCase());
          const tl = db.users.find((u) => u.empId.toUpperCase() === emp.tlId.toUpperCase());
          if (tl?.email) notifyEmails.push(tl.email);
        }
      }

      logNotification(
        db,
        'MANAGER_SHIFT_SWAPPED',
        notifyEmails,
        `[Roster & Attendance Desk] Shift Swapped by ${actorRoleLabel} (${date})`,
        `${actorRoleLabel} ${auth.user.name} swapped shifts on ${date} between ${empA?.name || empId} (now ${oldB}) and ${empB?.name || peerEmpId} (now ${oldA}). Reason: ${reason}`,
      );

      createUserAlert(db, {
        rosterId: roster.rosterId,
        rosterTitle: roster.title,
        event: 'MANAGER_SHIFT_CHANGED',
        targetEmpIds: Array.from(targetEmpIds),
        title: `Shift Swapped for ${date}`,
        message: `${actorRoleLabel} ${auth.user.name} swapped shifts on ${date}: ${empA?.name || empId} is now ${oldB}, and ${empB?.name || peerEmpId} is now ${oldA}. Reason: ${reason}`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      return {
        date,
        empA: { empId, before: oldA, after: oldB },
        empB: { empId: peerEmpId, before: oldB, after: oldA },
      };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Real-time shift swap failed.' });
  }
});

function deleteRosterRecord(
  db: ReturnType<typeof loadDb>,
  rosterId: string,
  actor: UserRecord,
  auditAction: string,
  reason = '',
) {
  const idx = db.rosters.findIndex((r) => r.rosterId === rosterId);
  if (idx === -1) throw new Error('Roster not found.');
  const roster = db.rosters[idx];
  const removedShifts = db.rosterShifts.filter((s) => s.rosterId === roster.rosterId).length;
  const removedRequests = db.requests.filter((r) => r.rosterId === roster.rosterId).length;

  db.rosters.splice(idx, 1);
  db.rosterShifts = db.rosterShifts.filter((s) => s.rosterId !== roster.rosterId);
  db.requests = db.requests.filter((r) => r.rosterId !== roster.rosterId);
  db.userAlerts = (db.userAlerts || []).filter((a) => a.rosterId !== roster.rosterId);
  for (const plan of db.leavePlans || []) {
    if (plan.rosterMarkedRosterId === roster.rosterId) {
      plan.rosterMarked = false;
      plan.rosterMarkedAt = '';
      plan.rosterMarkedBy = '';
      plan.rosterMarkedRosterId = '';
    }
  }

  appendAudit(
    db,
    actor.empId,
    actor.role,
    auditAction,
    'Roster',
    roster.rosterId,
    `Removed ${roster.status} roster "${roster.title}" (${removedShifts} shifts, ${removedRequests} requests)${reason ? ` — Reason: ${reason}` : ''}`,
  );
  saveDb(db);
  return { deleted: true, rosterId: roster.rosterId, title: roster.title, removedShifts, removedRequests };
}

app.post('/api/rosters/:id/transition', async (req, res) => {
  const action = String(req.body?.action || '').toUpperCase();
  const roleRules: Record<string, Role[] | 'FINAL_APPROVER'> = {
    PUBLISH_REVIEW: ['SUPER_ADMIN', 'MANAGER', 'WFM'],
    DELETE_DRAFT: ['SUPER_ADMIN', 'MANAGER', 'WFM'],
    DELETE_ROSTER: ['SUPER_ADMIN'],
    CLOSE_REVIEW: ['SUPER_ADMIN', 'MANAGER', 'WFM'],
    APPROVE_FINAL: 'FINAL_APPROVER',
    SEND_BACK: 'FINAL_APPROVER',
    REOPEN: ['SUPER_ADMIN'],
    ARCHIVE: ['SUPER_ADMIN'],
  };

  const rule = roleRules[action];
  if (!rule) {
    res.status(400).json({ ok: false, error: `Unknown workflow action "${action}".` });
    return;
  }

  const auth = requireAuth(req, res, Array.isArray(rule) ? rule : undefined);
  if (!auth) return;

  if (rule === 'FINAL_APPROVER' && !hasFinalApprovalAccess(auth.user)) {
    res.status(403).json({
      ok: false,
      error:
        'Final approval access is required. Only specific users granted Final Approval access by the Super Admin can approve or send back a roster.',
    });
    return;
  }

  try {
    const note = String(req.body?.note || '').trim();
    const result = await withLock(() => {
      const db = loadDb();
      const idx = db.rosters.findIndex((r) => r.rosterId === req.params.id);
      if (idx === -1) throw new Error('Roster not found.');
      const roster = db.rosters[idx];
      const now = nowIso();

      if (action === 'DELETE_DRAFT') {
        if (roster.status !== 'DRAFT') throw new Error('Only DRAFT rosters can be deleted with this action.');
        return deleteRosterRecord(db, roster.rosterId, auth.user, 'DELETE_DRAFT', note);
      }

      if (action === 'DELETE_ROSTER') {
        if (auth.user.role !== 'SUPER_ADMIN') {
          throw new Error('Only Super Admin can permanently remove an uploaded or approved roster.');
        }
        return deleteRosterRecord(db, roster.rosterId, auth.user, 'DELETE_ROSTER', note);
      }

      if (action === 'PUBLISH_REVIEW') {
        if (roster.status !== 'DRAFT') throw new Error('Only DRAFT rosters can be published for review.');
        const requestedHours = Number(req.body?.reviewWindowHours);
        if (Number.isFinite(requestedHours) && requestedHours >= 1 && requestedHours <= 720) {
          const roundedHours = Math.round(requestedHours * 10) / 10;
          roster.reviewWindowHours = roundedHours;
          roster.reviewWindowSetBy = auth.user.name;
          roster.reviewWindowSetByRole = auth.user.role;
          roster.reviewDeadlineAt = new Date(
            Date.parse(now) + roundedHours * 60 * 60 * 1000,
          ).toISOString();
        } else if (!roster.reviewDeadlineAt) {
          const hours = getRosterWindowHours(roster);
          roster.reviewDeadlineAt = new Date(
            Date.parse(roster.createdAt || now) + hours * 60 * 60 * 1000,
          ).toISOString();
        }
        roster.status = 'REVIEW';
        roster.publishedBy = auth.user.empId;
        roster.publishedAt = now;
        appendAudit(db, auth.user.empId, auth.user.role, 'PUBLISH_REVIEW', 'Roster', roster.rosterId, 'Published roster for Team Lead review');
        dispatchTentativeRosterNotifications(db, roster, auth.user, false);
      } else if (action === 'CLOSE_REVIEW') {
        if (roster.status !== 'REVIEW') throw new Error('Roster must be in REVIEW to send for approval.');
        roster.status = 'PENDING_APPROVAL';
        roster.submittedBy = auth.user.empId;
        roster.submittedAt = now;
        appendAudit(
          db,
          auth.user.empId,
          auth.user.role,
          'CLOSE_REVIEW',
          'Roster',
          roster.rosterId,
          'Closed review and submitted for final approval',
        );

        // Supersede older tentative roster popups for all users on this roster
        for (const alert of db.userAlerts || []) {
          if (
            alert.rosterId === roster.rosterId &&
            (alert.event === 'ROSTER_UPLOADED' || alert.event === 'ROSTER_UPDATED')
          ) {
            alert.requiresPopup = false;
          }
        }

        // Broadcast popup to ALL active users that the tentative roster has been closed by WFM
        // and is now in the final approval stage
        createUserAlert(db, {
          rosterId: roster.rosterId,
          rosterTitle: roster.title,
          event: 'ROSTER_REVIEW_CLOSED',
          targetRoles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT', 'OTHERS'],
          title: 'Tentative Roster Closed — Final Approval Stage',
          message: `The tentative roster "${roster.title}" has been closed by WFM (${auth.user.name}) and is now in the final approval stage. Change requests are locked.`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: true,
        });

        const approverUsers = db.users.filter((u) => u.status === 'ACTIVE' && hasFinalApprovalAccess(u));
        const activeTls = db.users.filter((u) => u.status === 'ACTIVE' && u.role === 'TL');

        const recipientEmails = Array.from(
          new Set(
            [
              ...approverUsers.map((u) => u.email),
              ...activeTls.map((u) => u.email),
            ].filter(Boolean),
          ),
        );
        logNotification(
          db,
          'ROSTER_SUBMITTED',
          recipientEmails,
          `[Roster & Attendance Desk] Tentative roster closed by WFM & in final approval stage: ${roster.title}`,
          `The tentative roster "${roster.title}" was closed by ${auth.user.name} and is now in the final approval stage.`,
        );
      } else if (action === 'APPROVE_FINAL') {
        if (roster.status !== 'PENDING_APPROVAL') throw new Error('Roster must be PENDING_APPROVAL to approve.');
        roster.status = 'APPROVED';
        roster.approvedBy = auth.user.empId;
        roster.approvedAt = now;
        roster.managerNote = note || roster.managerNote;

        // Automatically close still-pending change requests for this roster
        let closedCount = 0;
        for (const r of db.requests) {
          if (r.rosterId === roster.rosterId && r.status === 'PENDING_MANAGER') {
            r.status = 'CLOSED';
            r.actionBy = auth.user.empId;
            r.actionAt = now;
            r.actionNote = 'Roster approved before decision';
            closedCount++;
          }
        }

        appendAudit(
          db,
          auth.user.empId,
          auth.user.role,
          'APPROVE_FINAL',
          'Roster',
          roster.rosterId,
          `Approved final roster; auto-closed ${closedCount} open request(s)`,
        );

        // Once approved, suppress all pending acknowledgement popups for this roster
        suppressAllPopupsForRoster(db, roster.rosterId);

        createUserAlert(db, {
          rosterId: roster.rosterId,
          rosterTitle: roster.title,
          event: 'ROSTER_FINALIZED',
          targetRoles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT'],
          title: 'Final Roster Approved & Closed',
          message: `The roster "${roster.title}" has been finally approved and closed by ${auth.user.name}.`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });

        const rosteredIds = new Set(
          db.rosterShifts.filter((s) => s.rosterId === roster.rosterId).map((s) => s.empId.toUpperCase()),
        );
        const agentEmails = db.users
          .filter((u) => u.status === 'ACTIVE' && rosteredIds.has(u.empId.toUpperCase()))
          .map((u) => u.email);
        logNotification(
          db,
          'ROSTER_APPROVED',
          agentEmails,
          `[Roster & Attendance Desk] Final Approved Roster: ${roster.title}`,
          `Approved by ${auth.user.name}. Individual weekly schedules dispatched to ${agentEmails.length} rostered staff.`,
        );
      } else if (action === 'SEND_BACK') {
        if (roster.status !== 'PENDING_APPROVAL') throw new Error('Only PENDING_APPROVAL rosters can be sent back.');
        if (!note) throw new Error('A manager note is required when sending a roster back.');
        roster.status = 'REVIEW';
        roster.managerNote = note;
        appendAudit(db, auth.user.empId, auth.user.role, 'SEND_BACK', 'Roster', roster.rosterId, `Sent back to REVIEW: ${note}`);
        const wfmAndCreator = db.users
          .filter(
            (u) =>
              u.status === 'ACTIVE' &&
              (u.role === 'WFM' || u.empId.toUpperCase() === roster.createdBy.toUpperCase()),
          )
          .map((u) => u.email);
        logNotification(
          db,
          'ROSTER_SENT_BACK',
          wfmAndCreator,
          `[Roster & Attendance Desk] Roster sent back for revision: ${roster.title}`,
          `Manager ${auth.user.name} sent back the roster with note: "${note}"`,
        );
      } else if (action === 'REOPEN') {
        if (!note) throw new Error('A reason is required to reopen an approved roster.');
        roster.status = 'REVIEW';
        roster.managerNote = `Reopened by ${auth.user.empId}: ${note}`;
        appendAudit(db, auth.user.empId, auth.user.role, 'REOPEN_ROSTER', 'Roster', roster.rosterId, `Reopened roster: ${note}`);
      } else if (action === 'ARCHIVE') {
        roster.status = 'ARCHIVED';
        suppressAllPopupsForRoster(db, roster.rosterId);
        appendAudit(db, auth.user.empId, auth.user.role, 'ARCHIVE_ROSTER', 'Roster', roster.rosterId, 'Archived roster');
      }

      saveDb(db);
      return { roster };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Transition failed.' });
  }
});

app.delete('/api/rosters/:id', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const reason = String(req.body?.reason || req.body?.note || req.query.reason || '').trim();
    const result = await withLock(() => {
      const db = loadDb();
      return deleteRosterRecord(db, req.params.id, auth.user, 'DELETE_ROSTER', reason);
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to remove roster.';
    res.status(msg === 'Roster not found.' ? 404 : 400).json({ ok: false, error: msg });
  }
});

app.get('/api/rosters/:id/export', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM']);
  if (!auth) return;

  const db = loadDb();
  const roster = db.rosters.find((r) => r.rosterId === req.params.id);
  if (!roster) {
    res.status(404).json({ ok: false, error: 'Roster not found.' });
    return;
  }

  const dates = getDatesRange(roster.startDate, roster.days);
  const shifts = db.rosterShifts.filter((s) => s.rosterId === roster.rosterId);
  const userMap = new Map(db.users.map((u) => [u.empId.toUpperCase(), u]));
  const cellMap = new Map<string, string>();
  const empIds = new Set<string>();
  for (const s of shifts) {
    empIds.add(s.empId.toUpperCase());
    cellMap.set(`${s.empId.toUpperCase()}|${s.date}`, s.shift);
  }

  const rows: string[] = [['EmpID', 'Name', 'Team', ...dates].map(csvEscape).join(',')];
  Array.from(empIds)
    .sort()
    .forEach((id) => {
      const u = userMap.get(id);
      const line = [
        id,
        u?.name || id,
        u?.team || '',
        ...dates.map((dt) => cellMap.get(`${id}|${dt}`) || ''),
      ];
      rows.push(line.map(csvEscape).join(','));
    });

  res.json({
    ok: true,
    data: {
      filename: `${roster.rosterId}-${roster.startDate}.csv`,
      csv: rows.join('\n'),
    },
  });
});

app.get('/api/my-roster', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT']);
  if (!auth) return;

  const db = loadDb();
  enforceRosterDeadlines(db);
  const isSupportStaffScoped =
    auth.user.role === 'SUPPORT_STAFF' && !hasFinalApprovalAccess(auth.user);
  const supportStaffAllowedIds = isSupportStaffScoped
    ? getSupportStaffAllowedEmpIds(db, auth.user)
    : null;
  const supportStaffVisibleRosterIds = supportStaffAllowedIds
    ? new Set(
        db.rosterShifts
          .filter((s) => supportStaffAllowedIds.has(s.empId.toUpperCase()))
          .map((s) => s.rosterId),
      )
    : null;

  const visible = db.rosters
    .filter((r) => {
      if (auth.user.role === 'AGENT' || auth.user.role === 'SUPPORT_STAFF') {
        if (r.status === 'DRAFT' || r.status === 'ARCHIVED') return false;
      } else if (r.status === 'ARCHIVED') {
        return false;
      }
      if (supportStaffVisibleRosterIds && !supportStaffVisibleRosterIds.has(r.rosterId)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b.startDate.localeCompare(a.startDate));

  const requestedId = String(req.query.rosterId || '');
  const selfIdUpper = auth.user.empId.toUpperCase();
  const rosterWithSelf = visible.find((r) =>
    db.rosterShifts.some(
      (s) => s.rosterId === r.rosterId && s.empId.toUpperCase() === selfIdUpper,
    ),
  );
  const chosen =
    (requestedId ? visible.find((r) => r.rosterId === requestedId) : rosterWithSelf || visible[0]) ||
    null;

  if (!chosen) {
    res.json({
      ok: true,
      data: {
        rosters: [],
        roster: null,
        dates: [],
        days: [],
        requests: [],
        leadershipSchedules: [],
        reportingAgentsSchedules: [],
        reportingManagerInfo: null,
      },
    });
    return;
  }

  const dates = getDatesRange(chosen.startDate, chosen.days);
  const codeMap = new Map(db.shiftCodes.map((c) => [c.code.toUpperCase(), c]));
  const myShifts = db.rosterShifts
    .filter(
      (s) =>
        s.rosterId === chosen.rosterId &&
        s.empId.toUpperCase() === selfIdUpper,
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  const days = myShifts.map((s) => {
    const meta = codeMap.get(s.shift.toUpperCase());
    return {
      date: s.date,
      shift: s.shift,
      originalShift: s.originalShift,
      changed: s.shift !== s.originalShift,
      label: meta?.label || 'Custom Shift',
      type: meta?.type || 'WORK',
    };
  });

  // Build Support Staff & Leadership schedules visible to this viewer across combined or separate rosters:
  // - AGENT / SUPPORT_STAFF: ALL active Operations Managers, Workforce Planners (WFM), Team Leads, and Support Staff
  // - TL: ALL active Operations Managers, Workforce Planners (WFM), and Support Staff
  // - MANAGER (Ops Manager): ALL active Workforce Planners (WFM), Team Leads, and Support Staff
  // - WFM / SUPER_ADMIN: ALL active Operations Managers, Workforce Planners, Team Leads, and Support Staff (excluding self)
  const { teamLeader: directTl, opsManager: directMgr } = resolveUserLeadership(db, auth.user);
  const directTlId = directTl?.empId.toUpperCase() || '';
  const directMgrId = directMgr?.empId.toUpperCase() || '';

  const candidateRosters = [
    chosen,
    ...visible
      .filter((r) => r.rosterId !== chosen.rosterId)
      .sort((a, b) => {
        if (a.status === 'APPROVED' && b.status !== 'APPROVED') return -1;
        if (b.status === 'APPROVED' && a.status !== 'APPROVED') return 1;
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      }),
  ];
  const rosterTitleMap = new Map(db.rosters.map((r) => [r.rosterId, r.title]));

  const visibleLeaderRoles: Role[] =
    auth.user.role === 'AGENT' || auth.user.role === 'SUPPORT_STAFF'
      ? ['MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF']
      : auth.user.role === 'TL'
        ? ['MANAGER', 'WFM', 'SUPPORT_STAFF']
        : auth.user.role === 'MANAGER'
          ? ['WFM', 'TL', 'SUPPORT_STAFF']
          : ['MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF'];

  const roleSortOrder: Record<Role, number> = {
    MANAGER: 1,
    WFM: 2,
    TL: 3,
    SUPPORT_STAFF: 4,
    AGENT: 5,
    OTHERS: 6,
    SUPER_ADMIN: 7,
  };

  const targetLeaders = db.users
    .filter(
      (u) =>
        u.status === 'ACTIVE' &&
        visibleLeaderRoles.includes(u.role) &&
        u.empId.toUpperCase() !== selfIdUpper,
    )
    .sort((a, b) => {
      const aDirect =
        a.empId.toUpperCase() === directTlId || a.empId.toUpperCase() === directMgrId ? 0 : 1;
      const bDirect =
        b.empId.toUpperCase() === directTlId || b.empId.toUpperCase() === directMgrId ? 0 : 1;
      return (
        roleSortOrder[a.role] - roleSortOrder[b.role] ||
        aDirect - bDirect ||
        a.name.localeCompare(b.name)
      );
    });

  // Index all shifts once for fast O(1) lookup per user & date
  const shiftIndex = new Map<string, RosterShiftRecord>();
  for (const s of db.rosterShifts) {
    shiftIndex.set(`${s.empId.toUpperCase()}|${s.rosterId}|${s.date}`, s);
  }

  const buildDaysForUser = (empIdUpper: string) =>
    dates.map((dt) => {
      let found: RosterShiftRecord | undefined;
      for (const cand of candidateRosters) {
        const hit = shiftIndex.get(`${empIdUpper}|${cand.rosterId}|${dt}`);
        if (hit) {
          found = hit;
          break;
        }
      }
      if (!found) {
        return {
          date: dt,
          shift: '',
          originalShift: '',
          changed: false,
          label: 'Not scheduled',
          type: 'NONE',
          sourceRosterTitle: '',
        };
      }
      const meta = codeMap.get(found.shift.toUpperCase());
      return {
        date: dt,
        shift: found.shift,
        originalShift: found.originalShift,
        changed: found.shift !== found.originalShift,
        label: meta?.label || 'Custom Shift',
        type: meta?.type || 'WORK',
        sourceRosterTitle: rosterTitleMap.get(found.rosterId) || '',
      };
    });

  const leadershipSchedules = targetLeaders.map((leader) => {
    const leaderIdUpper = leader.empId.toUpperCase();
    const relation:
      | 'OPERATIONS_MANAGER'
      | 'WORKFORCE_PLANNER'
      | 'TEAM_LEADER'
      | 'SUPPORT_STAFF' =
      leader.role === 'MANAGER'
        ? 'OPERATIONS_MANAGER'
        : leader.role === 'WFM'
          ? 'WORKFORCE_PLANNER'
          : leader.role === 'SUPPORT_STAFF'
            ? 'SUPPORT_STAFF'
            : 'TEAM_LEADER';

    return {
      relation,
      empId: leader.empId,
      name: leader.name,
      email: leader.email,
      role: leader.role,
      designation: leader.designation || getDefaultDesignationForRole(leader.role),
      team: leader.team,
      isDirectLead: leaderIdUpper === directTlId || leaderIdUpper === directMgrId,
      days: buildDaysForUser(leaderIdUpper),
    };
  });

  // For SUPPORT_STAFF users, also return their reporting manager's Agents' schedules across matching rosters
  let reportingManagerInfo: { empId: string; name: string; role: Role; team: string } | null = null;
  let reportingAgentsSchedules: Array<{
    empId: string;
    name: string;
    email: string;
    role: Role;
    designation: string;
    team: string;
    tlId: string;
    tlName: string;
    days: ReturnType<typeof buildDaysForUser>;
  }> = [];

  if (auth.user.role === 'SUPPORT_STAFF') {
    const { reportingManager, agents } = getReportingManagerAgentUsers(db, auth.user);
    if (reportingManager) {
      reportingManagerInfo = {
        empId: reportingManager.empId,
        name: reportingManager.name,
        role: reportingManager.role,
        team: reportingManager.team,
      };
    }
    const nameById = new Map(db.users.map((u) => [u.empId.toUpperCase(), u.name]));
    reportingAgentsSchedules = agents.map((ag) => ({
      empId: ag.empId,
      name: ag.name,
      email: ag.email,
      role: ag.role,
      designation: ag.designation || getDefaultDesignationForRole(ag.role),
      team: ag.team,
      tlId: ag.tlId,
      tlName: ag.tlId ? nameById.get(ag.tlId.toUpperCase()) || ag.tlId : '',
      days: buildDaysForUser(ag.empId.toUpperCase()),
    }));
  }

  const requests = db.requests.filter(
    (r) =>
      r.rosterId === chosen.rosterId &&
      (r.empId.toUpperCase() === selfIdUpper ||
        r.peerEmpId.toUpperCase() === selfIdUpper),
  );

  const approverName = chosen.approvedBy
    ? db.users.find((u) => u.empId === chosen.approvedBy)?.name || chosen.approvedBy
    : '';

  res.json({
    ok: true,
    data: {
      rosters: visible,
      roster: chosen,
      approverName,
      dates,
      days,
      requests,
      leadershipSchedules,
      reportingAgentsSchedules,
      reportingManagerInfo,
    },
  });
});

// ---------------------------------------------------------------------------
// 4. Change Requests
// ---------------------------------------------------------------------------

app.get('/api/requests', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  const isApprover = hasFinalApprovalAccess(auth.user);
  if (!['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL'].includes(auth.user.role) && !isApprover) {
    res.status(403).json({ ok: false, error: 'Access denied to change requests.' });
    return;
  }

  const db = loadDb();
  enforceRosterDeadlines(db);
  const statusFilter = String(req.query.status || 'ALL');
  const rosterFilter = String(req.query.rosterId || '');
  const teamFilter = String(req.query.team || '');

  const userMap = new Map(db.users.map((u) => [u.empId.toUpperCase(), u]));
  const rosterMap = new Map(db.rosters.map((r) => [r.rosterId, r]));

  const filtered = db.requests
    .filter((r) => {
      if (auth.user.role === 'TL' && !isApprover && r.raisedBy.toUpperCase() !== auth.user.empId.toUpperCase()) {
        return false;
      }
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (rosterFilter && r.rosterId !== rosterFilter) return false;
      if (teamFilter) {
        const empTeam = userMap.get(r.empId.toUpperCase())?.team || '';
        if (empTeam !== teamFilter) return false;
      }
      return true;
    })
    .map((r) => {
      const emp = userMap.get(r.empId.toUpperCase());
      const peer = r.peerEmpId ? userMap.get(r.peerEmpId.toUpperCase()) : undefined;
      const raisedByUser = userMap.get(r.raisedBy.toUpperCase());
      const actionByUser = r.actionBy ? userMap.get(r.actionBy.toUpperCase()) : undefined;
      let effects = [];
      try {
        effects = JSON.parse(r.effectJson || '[]');
      } catch {
        effects = [];
      }
      return {
        ...r,
        empName: emp?.name || r.empId,
        empTeam: emp?.team || '',
        peerName: peer?.name || r.peerEmpId,
        raisedByName: raisedByUser?.name || r.raisedBy,
        actionByName: actionByUser?.name || r.actionBy,
        rosterTitle: rosterMap.get(r.rosterId)?.title || r.rosterId,
        effects,
      };
    });

  res.json({ ok: true, data: filtered });
});

app.post('/api/requests/preview', (req, res) => {
  const auth = requireAuth(req, res, ['TL', 'SUPER_ADMIN']);
  if (!auth) return;

  try {
    const db = loadDb();
    enforceRosterDeadlines(db);

    const input = req.body || {};
    const roster = db.rosters.find((r) => r.rosterId === input.rosterId);
    if (!roster) throw new Error('Roster not found.');

    const windowState = computeRosterWindowState(db, roster, auth.user);
    if (windowState.windowExpired) {
      const hoursLabel = formatWindowHoursLabel(windowState.reviewWindowHours);
      res.status(403).json({
        ok: false,
        error: `The ${hoursLabel} change request window has closed. No changes will be entertained in the roster and the locked roster is considered as the Final roster.`,
      });
      return;
    }
    if (roster.status === 'PENDING_APPROVAL') {
      throw new Error(
        'Roster has been closed by WFM and is in review with the Manager for final closure. Change requests are locked.',
      );
    }
    if (roster.status !== 'REVIEW') throw new Error('Change requests require the roster to be in REVIEW.');
    if (auth.user.role === 'TL' && windowState.myTlConfirmed) {
      throw new Error('You have already confirmed your team roster as final and cannot raise further requests.');
    }

    const emp = db.users.find((u) => u.empId.toUpperCase() === String(input.empId || '').toUpperCase());
    if (!emp) throw new Error('Employee not found.');
    if (auth.user.role === 'TL' && emp.tlId.toUpperCase() !== auth.user.empId.toUpperCase()) {
      throw new Error('Team Leads may only raise requests for agents in their own team.');
    }

    const reqTypeUpper = String(input.type || '').toUpperCase();
    const inputBlackout =
      reqTypeUpper === 'LEAVE'
        ? findBlackoutDatesInRange(String(input.date || ''), String(input.date2 || ''))
        : findBlackoutDatesInList([String(input.date || ''), String(input.date2 || '')]);
    if (inputBlackout.length > 0) {
      res.status(403).json({ ok: false, error: buildRequestBlackoutError(inputBlackout) });
      return;
    }

    const plan = computeRequestEffects(
      input,
      roster,
      db.rosterShifts,
      db.users,
      db.shiftCodes,
      Number(db.settings.MIN_ON_FLOOR || 6),
    );
    const effectBlackout = findBlackoutDatesInList(plan.effects.map((e) => e.date));
    if (effectBlackout.length > 0) {
      res.status(403).json({ ok: false, error: buildRequestBlackoutError(effectBlackout) });
      return;
    }
    res.json({ ok: true, data: plan });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Preview failed.' });
  }
});

app.post('/api/requests', async (req, res) => {
  const auth = requireAuth(req, res, ['TL', 'SUPER_ADMIN']);
  if (!auth) return;

  try {
    const input = req.body || {};
    const reason = String(input.reason || '').trim();
    if (!reason) {
      res.status(400).json({ ok: false, error: 'Reason is required for every change request.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      enforceRosterDeadlines(db);

      const roster = db.rosters.find((r) => r.rosterId === input.rosterId);
      if (!roster) throw new Error('Roster not found.');

      const windowState = computeRosterWindowState(db, roster, auth.user);
      if (roster.status === 'PENDING_APPROVAL') {
        throw new Error(
          'Roster has been closed by WFM and is in review with the Manager for final closure. Change requests are locked.',
        );
      }
      if (windowState.windowExpired) {
        const hoursLabel = formatWindowHoursLabel(windowState.reviewWindowHours);
        const err = new Error(
          `The ${hoursLabel} change request window has closed. No changes will be entertained in the roster and the locked roster is considered as the Final roster.`,
        );
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }
      if (roster.status !== 'REVIEW') {
        throw new Error('Change requests can only be raised while the roster is in REVIEW.');
      }
      if (auth.user.role === 'TL' && windowState.myTlConfirmed) {
        throw new Error('You have already confirmed your team roster as final and cannot raise further requests.');
      }

      const empId = String(input.empId || '').trim().toUpperCase();
      const emp = db.users.find((u) => u.empId.toUpperCase() === empId);
      if (!emp) throw new Error(`Employee ${empId} not found.`);

      // Server-side TL team boundary enforcement
      if (auth.user.role === 'TL' && emp.tlId.toUpperCase() !== auth.user.empId.toUpperCase()) {
        throw new Error('Permission denied: Team Leads can only raise requests for agents in their own team.');
      }

      const type = String(input.type || '').toUpperCase() as RequestType;
      const blockedInputDates =
        type === 'LEAVE'
          ? findBlackoutDatesInRange(String(input.date || ''), String(input.date2 || ''))
          : findBlackoutDatesInList([String(input.date || ''), String(input.date2 || '')]);
      if (blockedInputDates.length > 0) {
        const err = new Error(buildRequestBlackoutError(blockedInputDates));
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }

      const dup = db.requests.find(
        (r) =>
          r.rosterId === roster.rosterId &&
          r.empId.toUpperCase() === empId &&
          r.date === input.date &&
          r.type === type &&
          r.status === 'PENDING_MANAGER',
      );
      if (dup) {
        throw new Error(`A pending ${type} request (${dup.reqId}) already exists for ${empId} on ${input.date}.`);
      }

      const plan = computeRequestEffects(
        { ...input, empId, type, reason },
        roster,
        db.rosterShifts,
        db.users,
        db.shiftCodes,
        Number(db.settings.MIN_ON_FLOOR || 6),
      );
      const blockedEffectDates = findBlackoutDatesInList(plan.effects.map((e) => e.date));
      if (blockedEffectDates.length > 0) {
        const err = new Error(buildRequestBlackoutError(blockedEffectDates));
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }

      const reqId = `REQ-${Math.floor(1000 + Math.random() * 9000)}-${Date.now().toString(36).slice(-2).toUpperCase()}`;
      const record: ChangeRequestRecord = {
        reqId,
        rosterId: roster.rosterId,
        type,
        empId,
        peerEmpId: String(input.peerEmpId || '').trim().toUpperCase(),
        date: String(input.date || ''),
        date2: String(input.date2 || ''),
        newShift: String(input.newShift || ''),
        leaveType: String(input.leaveType || ''),
        reason,
        status: 'PENDING_MANAGER',
        raisedBy: auth.user.empId,
        raisedAt: nowIso(),
        actionBy: '',
        actionAt: '',
        actionNote: '',
        effectJson: JSON.stringify(plan.effects),
      };

      db.requests.unshift(record);
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'RAISE_REQUEST',
        'Request',
        reqId,
        `Raised ${type} for ${empId} on ${record.date}`,
      );

      const mgrEmails = db.users.filter((u) => u.role === 'MANAGER' && u.status === 'ACTIVE').map((u) => u.email);
      logNotification(
        db,
        'REQUEST_RAISED',
        mgrEmails,
        `[Roster & Attendance Desk] New ${type} request ${reqId} awaiting approval`,
        `${auth.user.name} (${auth.user.empId}) raised ${type} for ${emp.name} (${empId}) on ${record.date}. Reason: ${reason}`,
      );

      saveDb(db);
      return { request: record, effects: plan.effects, warnings: plan.warnings };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const statusCode = (err as Error & { statusCode?: number })?.statusCode || 400;
    res.status(statusCode).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to raise request.' });
  }
});

app.post('/api/requests/:id/withdraw', async (req, res) => {
  const auth = requireAuth(req, res, ['TL', 'SUPER_ADMIN']);
  if (!auth) return;

  try {
    const result = await withLock(() => {
      const db = loadDb();
      enforceRosterDeadlines(db);
      const target = db.requests.find((r) => r.reqId === req.params.id);
      if (!target) throw new Error('Request not found.');
      if (target.status !== 'PENDING_MANAGER') {
        throw new Error('Only pending requests can be withdrawn.');
      }
      const roster = db.rosters.find((r) => r.rosterId === target.rosterId);
      if (roster && Date.now() >= Date.parse(getRosterDeadlineIso(roster))) {
        const hoursLabel = formatWindowHoursLabel(getRosterWindowHours(roster));
        throw new Error(
          `The ${hoursLabel} change request window has closed and this locked roster has been finalized.`,
        );
      }
      if (auth.user.role === 'TL' && target.raisedBy.toUpperCase() !== auth.user.empId.toUpperCase()) {
        throw new Error('You can only withdraw requests that you raised.');
      }
      target.status = 'WITHDRAWN';
      target.actionBy = auth.user.empId;
      target.actionAt = nowIso();
      target.actionNote = 'Withdrawn by requester';
      appendAudit(db, auth.user.empId, auth.user.role, 'WITHDRAW_REQUEST', 'Request', target.reqId, 'Withdrew pending request');
      saveDb(db);
      return target;
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Withdraw failed.' });
  }
});

app.post('/api/requests/:id/check-conflicts', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!hasFinalApprovalAccess(auth.user)) {
    res.status(403).json({
      ok: false,
      error:
        'Final approval access is required. Only specific users granted Final Approval access by the Super Admin can review request conflicts.',
    });
    return;
  }

  const db = loadDb();
  const target = db.requests.find((r) => r.reqId === req.params.id);
  if (!target) {
    res.status(404).json({ ok: false, error: 'Request not found.' });
    return;
  }
  const roster = db.rosters.find((r) => r.rosterId === target.rosterId);
  if (!roster) {
    res.status(404).json({ ok: false, error: 'Roster not found.' });
    return;
  }

  const check = checkRequestConflicts(
    target,
    roster,
    db.rosterShifts,
    db.users,
    db.shiftCodes,
    Number(db.settings.MIN_ON_FLOOR || 6),
  );
  res.json({ ok: true, data: check });
});

app.post('/api/requests/:id/action', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!hasFinalApprovalAccess(auth.user)) {
    res.status(403).json({
      ok: false,
      error:
        'Final approval access is required. Only specific users granted Final Approval access by the Super Admin can approve or reject roster change requests.',
    });
    return;
  }

  try {
    const decision = String(req.body?.decision || '').toUpperCase();
    const note = String(req.body?.note || '').trim();
    const confirmConflict = Boolean(req.body?.confirmConflict);

    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400).json({ ok: false, error: 'Decision must be APPROVE or REJECT.' });
      return;
    }
    if (decision === 'REJECT' && !note) {
      res.status(400).json({ ok: false, error: 'A rejection note is required.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      enforceRosterDeadlines(db);
      const target = db.requests.find((r) => r.reqId === req.params.id);
      if (!target) throw new Error('Request not found.');
      if (target.status !== 'PENDING_MANAGER') {
        throw new Error(`Request is already ${target.status}.`);
      }

      const now = nowIso();
      const tlUser = db.users.find((u) => u.empId.toUpperCase() === target.raisedBy.toUpperCase());

      if (decision === 'REJECT') {
        target.status = 'REJECTED';
        target.actionBy = auth.user.empId;
        target.actionAt = now;
        target.actionNote = note;
        appendAudit(db, auth.user.empId, auth.user.role, 'REJECT_REQUEST', 'Request', target.reqId, `Rejected: ${note}`);
        if (tlUser?.email) {
          logNotification(
            db,
            'REQUEST_REJECTED',
            [tlUser.email],
            `[Roster & Attendance Desk] Request ${target.reqId} REJECTED`,
            `Rejected by ${auth.user.name}. Note: ${note}`,
          );
        }
        saveDb(db);
        return { request: target };
      }

      // APPROVE path
      const reqBlocked =
        target.type === 'LEAVE'
          ? findBlackoutDatesInRange(target.date, target.date2)
          : findBlackoutDatesInList([target.date, target.date2]);
      if (reqBlocked.length > 0) {
        const err = new Error(buildRequestBlackoutError(reqBlocked));
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }

      const roster = db.rosters.find((r) => r.rosterId === target.rosterId);
      if (!roster) throw new Error('Roster not found.');

      const check = checkRequestConflicts(
        target,
        roster,
        db.rosterShifts,
        db.users,
        db.shiftCodes,
        Number(db.settings.MIN_ON_FLOOR || 6),
      );
      const effBlocked = findBlackoutDatesInList(check.recomputedEffects.map((e) => e.date));
      if (effBlocked.length > 0) {
        const err = new Error(buildRequestBlackoutError(effBlocked));
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }

      if (check.conflicts.length > 0 && !confirmConflict) {
        return { conflict: true, conflicts: check.conflicts, recomputedEffects: check.recomputedEffects };
      }

      // Apply recomputed effects in one batch pass
      const effectsToApply = check.recomputedEffects;
      for (const eff of effectsToApply) {
        const cell = db.rosterShifts.find(
          (s) =>
            s.rosterId === roster.rosterId &&
            s.empId.toUpperCase() === eff.empId.toUpperCase() &&
            s.date === eff.date,
        );
        if (cell) {
          cell.shift = eff.after;
          cell.updatedBy = auth.user.empId;
          cell.updatedAt = now;
        }
      }

      target.status = 'APPROVED';
      target.actionBy = auth.user.empId;
      target.actionAt = now;
      target.actionNote = note || (confirmConflict ? 'Approved (conflict confirmed)' : 'Approved');
      target.effectJson = JSON.stringify(effectsToApply);

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'APPROVE_REQUEST',
        'Request',
        target.reqId,
        `Approved ${target.type} — applied ${effectsToApply.length} cell change(s)`,
      );

      if (tlUser?.email) {
        logNotification(
          db,
          'REQUEST_APPROVED',
          [tlUser.email],
          `[Roster & Attendance Desk] Request ${target.reqId} APPROVED`,
          `Approved by ${auth.user.name}. Applied ${effectsToApply.length} shift change(s).`,
        );
      }

      saveDb(db);
      return { request: target, appliedEffects: effectsToApply };
    });

    if ('conflict' in result && result.conflict) {
      res.status(409).json({
        ok: false,
        conflict: true,
        conflicts: result.conflicts,
        recomputedEffects: result.recomputedEffects,
        error: 'One or more roster cells changed since this request was filed. Review conflicts and confirm.',
      });
      return;
    }

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Action failed.' });
  }
});

app.post('/api/requests/bulk-action', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!hasFinalApprovalAccess(auth.user)) {
    res.status(403).json({
      ok: false,
      error:
        'Final approval access is required. Only specific users granted Final Approval access by the Super Admin can bulk approve or reject change requests.',
    });
    return;
  }

  try {
    const reqIds: string[] = Array.isArray(req.body?.reqIds) ? req.body.reqIds : [];
    const decision = String(req.body?.decision || '').toUpperCase();
    const note = String(req.body?.note || '').trim();

    if (reqIds.length === 0) {
      res.status(400).json({ ok: false, error: 'Select at least one request.' });
      return;
    }
    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400).json({ ok: false, error: 'Invalid bulk decision.' });
      return;
    }
    if (decision === 'REJECT' && !note) {
      res.status(400).json({ ok: false, error: 'A rejection note is required for bulk rejection.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      enforceRosterDeadlines(db);
      const now = nowIso();
      let processed = 0;
      const skippedConflicts: string[] = [];

      for (const id of reqIds) {
        const target = db.requests.find((r) => r.reqId === id && r.status === 'PENDING_MANAGER');
        if (!target) continue;

        if (decision === 'REJECT') {
          target.status = 'REJECTED';
          target.actionBy = auth.user.empId;
          target.actionAt = now;
          target.actionNote = note;
          processed++;
        } else {
          const reqBlocked =
            target.type === 'LEAVE'
              ? findBlackoutDatesInRange(target.date, target.date2)
              : findBlackoutDatesInList([target.date, target.date2]);
          if (reqBlocked.length > 0) {
            skippedConflicts.push(id);
            continue;
          }
          const roster = db.rosters.find((r) => r.rosterId === target.rosterId);
          if (!roster) continue;
          const check = checkRequestConflicts(
            target,
            roster,
            db.rosterShifts,
            db.users,
            db.shiftCodes,
            Number(db.settings.MIN_ON_FLOOR || 6),
          );
          if (
            check.conflicts.length > 0 ||
            findBlackoutDatesInList(check.recomputedEffects.map((e) => e.date)).length > 0
          ) {
            skippedConflicts.push(id);
            continue;
          }
          for (const eff of check.recomputedEffects) {
            const cell = db.rosterShifts.find(
              (s) =>
                s.rosterId === roster.rosterId &&
                s.empId.toUpperCase() === eff.empId.toUpperCase() &&
                s.date === eff.date,
            );
            if (cell) {
              cell.shift = eff.after;
              cell.updatedBy = auth.user.empId;
              cell.updatedAt = now;
            }
          }
          target.status = 'APPROVED';
          target.actionBy = auth.user.empId;
          target.actionAt = now;
          target.actionNote = note || 'Bulk approved';
          target.effectJson = JSON.stringify(check.recomputedEffects);
          processed++;
        }
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        decision === 'APPROVE' ? 'BULK_APPROVE_REQUESTS' : 'BULK_REJECT_REQUESTS',
        'Request',
        'BATCH',
        `${decision} ${processed} request(s); skipped ${skippedConflicts.length} with conflicts`,
      );
      saveDb(db);
      return { processed, skippedConflicts };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Bulk action failed.' });
  }
});

// ---------------------------------------------------------------------------
// 5. User Management
// ---------------------------------------------------------------------------

app.get('/api/users', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  const users = getUsersCached().map(toPublicUser);
  res.json({ ok: true, data: users });
});

app.get('/api/users/export', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  const users = getUsersCached();
  const roleDisplay: Record<Role, string> = {
    SUPER_ADMIN: 'Super Admin',
    MANAGER: 'Operations Manager',
    WFM: 'Workforce Planner',
    TL: 'Team Lead',
    SUPPORT_STAFF: 'Support Staff',
    AGENT: 'Agent',
    OTHERS: 'Others',
  };
  const header = [
    'EmpID',
    'Name',
    'Email',
    'Role',
    'Designation',
    'Team',
    'Reporting_Manager_ID',
    'Status',
  ]
    .map(csvEscape)
    .join(',');
  const lines = [header];
  for (const u of users) {
    lines.push(
      [
        u.empId,
        u.name,
        u.email,
        roleDisplay[u.role] || u.role,
        u.designation || getDefaultDesignationForRole(u.role),
        u.team,
        u.tlId,
        u.status,
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  const today = formatDateInTz(new Date(), loadDb().settings.TIMEZONE);
  res.json({
    ok: true,
    data: {
      filename: `vertex-users-directory-${today}.csv`,
      csv: lines.join('\n'),
    },
  });
});

app.post('/api/users', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const {
      empId,
      name,
      email,
      role,
      designation,
      team,
      tlId,
      canFinalApprove,
      canUploadSupportRoster,
      canApproveLeavePlan,
      canModifyApprovedLeave,
      canEditApprovedRoster,
    } = req.body || {};
    const cleanId = String(empId || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    const normRole = normalizeRoleText(role);
    const cleanDesignation =
      String(designation || '').trim() || getDefaultDesignationForRole(normRole);
    const isOthersRole = normRole === 'OTHERS';
    const grantFinalApprove = isOthersRole ? false : Boolean(canFinalApprove);
    const grantSupportRosterUpload = isOthersRole
      ? false
      : typeof canUploadSupportRoster === 'boolean'
        ? canUploadSupportRoster
        : normRole === 'MANAGER' || normRole === 'SUPER_ADMIN';
    const grantLeavePlanApprove = isOthersRole
      ? false
      : typeof canApproveLeavePlan === 'boolean'
        ? canApproveLeavePlan
        : normRole === 'MANAGER' || normRole === 'SUPER_ADMIN';
    const grantModifyApprovedLeave = isOthersRole
      ? false
      : typeof canModifyApprovedLeave === 'boolean'
        ? canModifyApprovedLeave
        : normRole === 'SUPER_ADMIN';
    const grantEditApprovedRoster = isOthersRole
      ? false
      : typeof canEditApprovedRoster === 'boolean'
        ? canEditApprovedRoster
        : normRole === 'MANAGER' || normRole === 'SUPER_ADMIN';

    if (!cleanId || !cleanName) {
      res.status(400).json({ ok: false, error: 'Employee ID and Name are required.' });
      return;
    }
    if (normRole === 'SUPER_ADMIN') {
      res.status(400).json({
        ok: false,
        error: 'There must always be exactly one SUPER_ADMIN. Use Transfer Super Admin to reassign.',
      });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      if (db.users.some((u) => u.empId.toUpperCase() === cleanId)) {
        throw new Error(`Employee ID ${cleanId} already exists.`);
      }
      const tempPassword = DEFAULT_NEW_USER_PASSWORD;
      const { hash, salt } = hashPassword(tempPassword);
      const now = nowIso();
      const record: UserRecord = {
        empId: cleanId,
        name: cleanName,
        email: String(email || '').trim().toLowerCase(),
        role: normRole,
        designation: cleanDesignation,
        team: String(team || '').trim(),
        tlId: String(tlId || '').trim().toUpperCase(),
        status: 'ACTIVE',
        canFinalApprove: grantFinalApprove,
        canUploadSupportRoster: grantSupportRosterUpload,
        canApproveLeavePlan: grantLeavePlanApprove,
        canModifyApprovedLeave: grantModifyApprovedLeave,
        canEditApprovedRoster: grantEditApprovedRoster,
        passwordHash: hash,
        salt,
        mustChangePwd: true,
        failedAttempts: 0,
        lockedUntil: '',
        createdAt: now,
        updatedAt: now,
      };
      db.users.push(record);
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'CREATE_USER',
        'User',
        cleanId,
        `Created ${cleanName} (${normRole} · ${cleanDesignation}${grantFinalApprove ? ' · Final Approver' : ''}${grantSupportRosterUpload ? ' · Support Roster Upload' : ''}${grantLeavePlanApprove ? ' · Leave Plan Approver' : ''}${grantModifyApprovedLeave ? ' · Approved Leave Editor' : ''}${grantEditApprovedRoster ? ' · Real-Time Roster Editor' : ''})`,
      );
      saveDb(db);
      clearTableCache('users');
      return { user: toPublicUser(record), tempPassword };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Create user failed.' });
  }
});

app.patch('/api/users/:empId', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const targetId = String(req.params.empId || '').toUpperCase();
    const {
      name,
      email,
      role,
      designation,
      team,
      tlId,
      status,
      canFinalApprove,
      canUploadSupportRoster,
      canApproveLeavePlan,
      canModifyApprovedLeave,
      canEditApprovedRoster,
    } = req.body || {};

    const result = await withLock(() => {
      const db = loadDb();
      const target = db.users.find((u) => u.empId.toUpperCase() === targetId);
      if (!target) throw new Error(`User ${targetId} not found.`);

      const nextRole = role ? normalizeRoleText(role) : target.role;
      const nextStatus = status
        ? String(status).trim().toUpperCase() === 'INACTIVE'
          ? 'INACTIVE'
          : 'ACTIVE'
        : target.status;

      if (target.role === 'SUPER_ADMIN' && (nextRole !== 'SUPER_ADMIN' || nextStatus !== 'ACTIVE')) {
        throw new Error('Cannot deactivate or demote the sole SUPER_ADMIN. Transfer the Super Admin role first.');
      }
      if (target.role !== 'SUPER_ADMIN' && nextRole === 'SUPER_ADMIN') {
        throw new Error('Cannot promote directly to SUPER_ADMIN. Use Transfer Super Admin.');
      }

      const prevRole = target.role;
      const prevApprove = Boolean(target.canFinalApprove);
      const prevSupportUpload = Boolean(target.canUploadSupportRoster);
      const prevLeaveApprove = Boolean(target.canApproveLeavePlan);
      const prevModifyApproved = Boolean(target.canModifyApprovedLeave);
      const prevEditApprovedRoster = Boolean(target.canEditApprovedRoster);
      if (name !== undefined) target.name = String(name).trim() || target.name;
      if (email !== undefined) target.email = String(email).trim().toLowerCase();
      target.role = nextRole;
      if (designation !== undefined) {
        const cleanDesig = String(designation).trim();
        target.designation = cleanDesig || getDefaultDesignationForRole(nextRole);
      }
      if (team !== undefined) target.team = String(team).trim();
      if (tlId !== undefined) target.tlId = String(tlId).trim().toUpperCase();
      target.status = nextStatus;

      if (target.status === 'INACTIVE' || target.role === 'OTHERS') {
        target.canFinalApprove = false;
        target.canUploadSupportRoster = false;
        target.canApproveLeavePlan = false;
        target.canModifyApprovedLeave = false;
        target.canEditApprovedRoster = false;
        if (target.status === 'INACTIVE') {
          destroySessionsForUser(target.empId);
        }
      } else {
        if (typeof canFinalApprove === 'boolean') {
          target.canFinalApprove = canFinalApprove;
        }
        if (typeof canUploadSupportRoster === 'boolean') {
          target.canUploadSupportRoster = canUploadSupportRoster;
        }
        if (typeof canApproveLeavePlan === 'boolean') {
          target.canApproveLeavePlan = canApproveLeavePlan;
        }
        if (typeof canModifyApprovedLeave === 'boolean') {
          target.canModifyApprovedLeave =
            target.role === 'SUPER_ADMIN' ? true : canModifyApprovedLeave;
        }
        if (typeof canEditApprovedRoster === 'boolean') {
          target.canEditApprovedRoster =
            target.role === 'SUPER_ADMIN' ? true : canEditApprovedRoster;
        }
      }
      target.updatedAt = nowIso();

      const nextApprove = Boolean(target.canFinalApprove);
      if (prevApprove !== nextApprove) {
        createUserAlert(db, {
          rosterId: '',
          rosterTitle: 'Approval Permissions',
          event: 'APPROVAL_ACCESS_CHANGED',
          targetEmpIds: [target.empId],
          title: nextApprove ? 'Final Approval Access Granted' : 'Final Approval Access Revoked',
          message: nextApprove
            ? `Super Admin (${auth.user.name}) has granted you Final Approval access for roster change requests and final roster closure.`
            : `Super Admin (${auth.user.name}) has revoked your Final Approval access for roster change requests and final roster closure.`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });
      }

      const nextSupportUpload = Boolean(target.canUploadSupportRoster);
      if (prevSupportUpload !== nextSupportUpload) {
        createUserAlert(db, {
          rosterId: '',
          rosterTitle: 'Support Staff Roster Access',
          event: 'SUPPORT_ROSTER_ACCESS_CHANGED',
          targetEmpIds: [target.empId],
          title: nextSupportUpload
            ? 'Support Staff Roster Upload Access Granted'
            : 'Support Staff Roster Upload Access Revoked',
          message: nextSupportUpload
            ? `Super Admin (${auth.user.name}) has granted you access to upload Support Staff (Team Leaders, WFM & Managers) rosters.`
            : `Super Admin (${auth.user.name}) has revoked your access to upload Support Staff (Team Leaders, WFM & Managers) rosters.`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });
      }

      const nextLeaveApprove = Boolean(target.canApproveLeavePlan);
      if (prevLeaveApprove !== nextLeaveApprove) {
        createUserAlert(db, {
          rosterId: '',
          rosterTitle: 'Plan Your Leave Access',
          event: 'LEAVE_APPROVAL_ACCESS_CHANGED',
          targetEmpIds: [target.empId],
          title: nextLeaveApprove
            ? 'Leave Plan Approval Access Granted'
            : 'Leave Plan Approval Access Revoked',
          message: nextLeaveApprove
            ? `Super Admin (${auth.user.name}) has granted you final approval access for Plan Your Leave (Week + 2) requests.`
            : `Super Admin (${auth.user.name}) has revoked your final approval access for Plan Your Leave (Week + 2) requests.`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });
      }

      const nextModifyApproved = Boolean(target.canModifyApprovedLeave);
      if (prevModifyApproved !== nextModifyApproved) {
        createUserAlert(db, {
          rosterId: '',
          rosterTitle: 'Approved Leave Changes Access',
          event: 'APPROVED_LEAVE_ACCESS_CHANGED',
          targetEmpIds: [target.empId],
          title: nextModifyApproved
            ? 'Approved Leave Modification Access Granted'
            : 'Approved Leave Modification Access Revoked',
          message: nextModifyApproved
            ? `Super Admin (${auth.user.name}) has granted you access to modify or cancel approved leaves in Plan Your Leave.`
            : `Super Admin (${auth.user.name}) has revoked your access to modify or cancel approved leaves in Plan Your Leave.`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });
      }

      const nextEditApprovedRoster = Boolean(target.canEditApprovedRoster);
      if (prevEditApprovedRoster !== nextEditApprovedRoster) {
        createUserAlert(db, {
          rosterId: '',
          rosterTitle: 'Real-Time Roster Edit Access',
          event: 'APPROVED_ROSTER_ACCESS_CHANGED',
          targetEmpIds: [target.empId],
          title: nextEditApprovedRoster
            ? 'Real-Time Approved Roster Edit Access Granted'
            : 'Real-Time Approved Roster Edit Access Revoked',
          message: nextEditApprovedRoster
            ? `Super Admin (${auth.user.name}) has granted you access to make real-time shift updates and swaps on approved rosters.`
            : `Super Admin (${auth.user.name}) has revoked your access to make real-time shift updates and swaps on approved rosters.`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        prevRole !== target.role ? 'CHANGE_USER_ROLE' : 'UPDATE_USER',
        'User',
        target.empId,
        `${prevRole !== target.role ? `Changed role ${prevRole} -> ${target.role}; ` : ''}Updated user (role=${target.role}, designation=${target.designation}, status=${target.status}, team=${target.team}, tlId=${target.tlId}, canFinalApprove=${nextApprove}, canUploadSupportRoster=${nextSupportUpload}, canApproveLeavePlan=${nextLeaveApprove}, canModifyApprovedLeave=${nextModifyApproved}, canEditApprovedRoster=${nextEditApprovedRoster})`,
      );
      saveDb(db);
      clearTableCache('users');
      return toPublicUser(target);
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Update user failed.' });
  }
});

app.patch('/api/users/:empId/final-approval', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  if (typeof req.body?.canFinalApprove !== 'boolean') {
    res.status(400).json({ ok: false, error: 'canFinalApprove boolean is required.' });
    return;
  }

  try {
    const targetId = String(req.params.empId || '').toUpperCase();
    const grant = Boolean(req.body.canFinalApprove);

    const result = await withLock(() => {
      const db = loadDb();
      const target = db.users.find((u) => u.empId.toUpperCase() === targetId);
      if (!target) throw new Error(`User ${targetId} not found.`);
      if (grant && target.status !== 'ACTIVE') {
        throw new Error('Cannot grant Final Approval access to an INACTIVE user.');
      }
      if (grant && target.role === 'OTHERS') {
        throw new Error('View-only "Others" accounts cannot be granted elevated permissions.');
      }

      target.canFinalApprove = grant;
      target.updatedAt = nowIso();

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        grant ? 'GRANT_FINAL_APPROVAL' : 'REVOKE_FINAL_APPROVAL',
        'User',
        target.empId,
        `${grant ? 'Granted' : 'Revoked'} final approval access (roster change & roster close) for ${target.name} (${target.empId})`,
      );

      createUserAlert(db, {
        rosterId: '',
        rosterTitle: 'Approval Permissions',
        event: 'APPROVAL_ACCESS_CHANGED',
        targetEmpIds: [target.empId],
        title: grant ? 'Final Approval Access Granted' : 'Final Approval Access Revoked',
        message: grant
          ? `Super Admin (${auth.user.name}) has granted you Final Approval access for roster change requests and final roster closure.`
          : `Super Admin (${auth.user.name}) has revoked your Final Approval access for roster change requests and final roster closure.`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      clearTableCache('users');
      return toPublicUser(target);
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to update final approval access.',
    });
  }
});

app.patch('/api/users/:empId/support-roster-access', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  if (typeof req.body?.canUploadSupportRoster !== 'boolean') {
    res.status(400).json({ ok: false, error: 'canUploadSupportRoster boolean is required.' });
    return;
  }

  try {
    const targetId = String(req.params.empId || '').toUpperCase();
    const grant = Boolean(req.body.canUploadSupportRoster);

    const result = await withLock(() => {
      const db = loadDb();
      const target = db.users.find((u) => u.empId.toUpperCase() === targetId);
      if (!target) throw new Error(`User ${targetId} not found.`);
      if (grant && target.status !== 'ACTIVE') {
        throw new Error('Cannot grant Support Staff Roster upload access to an INACTIVE user.');
      }
      if (grant && target.role === 'OTHERS') {
        throw new Error('View-only "Others" accounts cannot be granted elevated permissions.');
      }

      target.canUploadSupportRoster = grant;
      target.updatedAt = nowIso();

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        grant ? 'GRANT_SUPPORT_ROSTER_UPLOAD' : 'REVOKE_SUPPORT_ROSTER_UPLOAD',
        'User',
        target.empId,
        `${grant ? 'Granted' : 'Revoked'} Support Staff Roster upload access (TL, WFM & Managers) for ${target.name} (${target.empId})`,
      );

      createUserAlert(db, {
        rosterId: '',
        rosterTitle: 'Support Staff Roster Access',
        event: 'SUPPORT_ROSTER_ACCESS_CHANGED',
        targetEmpIds: [target.empId],
        title: grant
          ? 'Support Staff Roster Upload Access Granted'
          : 'Support Staff Roster Upload Access Revoked',
        message: grant
          ? `Super Admin (${auth.user.name}) has granted you access to upload Support Staff (Team Leaders, WFM & Managers) rosters.`
          : `Super Admin (${auth.user.name}) has revoked your access to upload Support Staff (Team Leaders, WFM & Managers) rosters.`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      clearTableCache('users');
      return toPublicUser(target);
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to update Support Staff Roster upload access.',
    });
  }
});

app.patch('/api/users/:empId/leave-approval', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  if (typeof req.body?.canApproveLeavePlan !== 'boolean') {
    res.status(400).json({ ok: false, error: 'canApproveLeavePlan boolean is required.' });
    return;
  }

  try {
    const targetId = String(req.params.empId || '').toUpperCase();
    const grant = Boolean(req.body.canApproveLeavePlan);

    const result = await withLock(() => {
      const db = loadDb();
      const target = db.users.find((u) => u.empId.toUpperCase() === targetId);
      if (!target) throw new Error(`User ${targetId} not found.`);
      if (grant && target.status !== 'ACTIVE') {
        throw new Error('Cannot grant Leave Plan approval access to an INACTIVE user.');
      }
      if (grant && target.role === 'OTHERS') {
        throw new Error('View-only "Others" accounts cannot be granted elevated permissions.');
      }

      target.canApproveLeavePlan = grant;
      target.updatedAt = nowIso();

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        grant ? 'GRANT_LEAVE_PLAN_APPROVAL' : 'REVOKE_LEAVE_PLAN_APPROVAL',
        'User',
        target.empId,
        `${grant ? 'Granted' : 'Revoked'} Plan Your Leave final approval access for ${target.name} (${target.empId})`,
      );

      createUserAlert(db, {
        rosterId: '',
        rosterTitle: 'Plan Your Leave Access',
        event: 'LEAVE_APPROVAL_ACCESS_CHANGED',
        targetEmpIds: [target.empId],
        title: grant ? 'Leave Plan Approval Access Granted' : 'Leave Plan Approval Access Revoked',
        message: grant
          ? `Super Admin (${auth.user.name}) has granted you final approval access for Plan Your Leave (Week + 2) requests.`
          : `Super Admin (${auth.user.name}) has revoked your final approval access for Plan Your Leave (Week + 2) requests.`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      clearTableCache('users');
      return toPublicUser(target);
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to update Leave Plan approval access.',
    });
  }
});

app.patch('/api/users/:empId/approved-leave-access', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  if (typeof req.body?.canModifyApprovedLeave !== 'boolean') {
    res.status(400).json({ ok: false, error: 'canModifyApprovedLeave boolean is required.' });
    return;
  }

  try {
    const targetId = String(req.params.empId || '').toUpperCase();
    const grant = Boolean(req.body.canModifyApprovedLeave);

    const result = await withLock(() => {
      const db = loadDb();
      const target = db.users.find((u) => u.empId.toUpperCase() === targetId);
      if (!target) throw new Error(`User ${targetId} not found.`);
      if (grant && target.status !== 'ACTIVE') {
        throw new Error('Cannot grant Approved Leave modification access to an INACTIVE user.');
      }
      if (grant && target.role === 'OTHERS') {
        throw new Error('View-only "Others" accounts cannot be granted elevated permissions.');
      }
      if (!grant && target.role === 'SUPER_ADMIN') {
        throw new Error('Super Admin always retains Approved Leave modification and cancellation access.');
      }

      target.canModifyApprovedLeave = grant;
      target.updatedAt = nowIso();

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        grant ? 'GRANT_APPROVED_LEAVE_MODIFY' : 'REVOKE_APPROVED_LEAVE_MODIFY',
        'User',
        target.empId,
        `${grant ? 'Granted' : 'Revoked'} Approved Leave modification/cancellation access for ${target.name} (${target.empId})`,
      );

      createUserAlert(db, {
        rosterId: '',
        rosterTitle: 'Approved Leave Changes Access',
        event: 'APPROVED_LEAVE_ACCESS_CHANGED',
        targetEmpIds: [target.empId],
        title: grant
          ? 'Approved Leave Modification Access Granted'
          : 'Approved Leave Modification Access Revoked',
        message: grant
          ? `Super Admin (${auth.user.name}) has granted you access to cancel or modify approved leaves in Plan Your Leave.`
          : `Super Admin (${auth.user.name}) has revoked your access to cancel or modify approved leaves in Plan Your Leave.`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      clearTableCache('users');
      return toPublicUser(target);
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to update Approved Leave modification access.',
    });
  }
});

app.patch('/api/users/:empId/approved-roster-access', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  if (typeof req.body?.canEditApprovedRoster !== 'boolean') {
    res.status(400).json({ ok: false, error: 'canEditApprovedRoster boolean is required.' });
    return;
  }

  try {
    const targetId = String(req.params.empId || '').toUpperCase();
    const grant = Boolean(req.body.canEditApprovedRoster);

    const result = await withLock(() => {
      const db = loadDb();
      const target = db.users.find((u) => u.empId.toUpperCase() === targetId);
      if (!target) throw new Error(`User ${targetId} not found.`);
      if (grant && target.status !== 'ACTIVE') {
        throw new Error('Cannot grant Real-Time Approved Roster Edit access to an INACTIVE user.');
      }
      if (grant && target.role === 'OTHERS') {
        throw new Error('View-only "Others" accounts cannot be granted elevated permissions.');
      }
      if (!grant && target.role === 'SUPER_ADMIN') {
        throw new Error('Super Admin always retains Real-Time Approved Roster Edit access.');
      }

      target.canEditApprovedRoster = grant;
      target.updatedAt = nowIso();

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        grant ? 'GRANT_APPROVED_ROSTER_EDIT' : 'REVOKE_APPROVED_ROSTER_EDIT',
        'User',
        target.empId,
        `${grant ? 'Granted' : 'Revoked'} Real-Time Approved Roster Edit access for ${target.name} (${target.empId})`,
      );

      createUserAlert(db, {
        rosterId: '',
        rosterTitle: 'Real-Time Roster Edit Access',
        event: 'APPROVED_ROSTER_ACCESS_CHANGED',
        targetEmpIds: [target.empId],
        title: grant
          ? 'Real-Time Approved Roster Edit Access Granted'
          : 'Real-Time Approved Roster Edit Access Revoked',
        message: grant
          ? `Super Admin (${auth.user.name}) has granted you access to make real-time shift updates and swaps on approved rosters.`
          : `Super Admin (${auth.user.name}) has revoked your access to make real-time shift updates and swaps on approved rosters.`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      clearTableCache('users');
      return toPublicUser(target);
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to update Real-Time Approved Roster Edit access.',
    });
  }
});

// ==================== PLAN YOUR LEAVE (WEEK + 2) ====================

app.get('/api/leave-plans', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT']);
  if (!auth) return;

  const db = loadDb();
  const tz = db.settings.TIMEZONE || 'Asia/Kolkata';
  const window = computeLeavePlanWindow(tz);
  const canApproveFinal = hasLeavePlanApprovalAccess(auth.user);
  const canModifyApprovedLeave = hasApprovedLeaveModifyAccess(auth.user);
  const canMarkInRoster =
    ['SUPER_ADMIN', 'MANAGER', 'WFM'].includes(auth.user.role) || canApproveFinal;
  const userById = new Map(db.users.map((u) => [u.empId.toUpperCase(), u]));
  const actorIdUpper = auth.user.empId.toUpperCase();

  const tlRecord = auth.user.tlId ? userById.get(auth.user.tlId.toUpperCase()) : undefined;
  const designatedTl =
    tlRecord && tlRecord.status === 'ACTIVE'
      ? { empId: tlRecord.empId, name: tlRecord.name }
      : null;

  const activeApprovers = db.users
    .filter((u) => u.status === 'ACTIVE' && hasLeavePlanApprovalAccess(u))
    .map((u) => ({ empId: u.empId, name: u.name, role: u.role }));

  const canApplyLeavePlan = auth.user.role === 'AGENT' || auth.user.role === 'SUPPORT_STAFF';
  const canViewPlanningSummary =
    ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL'].includes(auth.user.role) ||
    canApproveFinal ||
    canModifyApprovedLeave;
  const canSeeAll = canViewPlanningSummary;
  const totalActiveAgents = db.users.filter(
    (u) => u.status === 'ACTIVE' && u.role === 'AGENT',
  ).length;

  const plans = (db.leavePlans || [])
    .filter((p) => {
      if (canSeeAll) return true;
      if (p.empId.toUpperCase() === actorIdUpper) return true;
      return false;
    })
    .map((p) => {
      const assignedTl = p.tlId ? userById.get(p.tlId.toUpperCase()) : undefined;
      const isDesignatedTl =
        Boolean(p.tlId) && p.tlId.toUpperCase() === actorIdUpper;
      const tlInactiveOrMissing = !assignedTl || assignedTl.status !== 'ACTIVE';
      const canTlReview =
        p.status === 'PENDING_TL' &&
        (isDesignatedTl || (tlInactiveOrMissing && canApproveFinal));
      const canFinalApproveThis = p.status === 'PENDING_FINAL' && canApproveFinal;
      const canWithdraw =
        p.empId.toUpperCase() === actorIdUpper &&
        (p.status === 'PENDING_TL' || p.status === 'PENDING_FINAL');
      const matchingRoster = findMatchingRosterForLeavePlan(db, p);
      const canMarkInRosterNow =
        p.status === 'APPROVED' &&
        !p.rosterMarked &&
        Boolean(matchingRoster) &&
        (canMarkInRoster || isDesignatedTl);
      const canModifyApproved = p.status === 'APPROVED' && canModifyApprovedLeave;

      return {
        ...p,
        canTlReview,
        canFinalApprove: canFinalApproveThis,
        canWithdraw,
        canMarkInRosterNow,
        canModifyApproved,
        matchingRosterId: matchingRoster?.rosterId || p.rosterMarkedRosterId || '',
        matchingRosterTitle: matchingRoster?.title || '',
      };
    });

  res.json({
    ok: true,
    data: {
      window,
      blackout: {
        startDate: REQUEST_BLACKOUT_START,
        endDate: REQUEST_BLACKOUT_END,
        label: REQUEST_BLACKOUT_LABEL,
      },
      canApplyLeavePlan,
      canViewPlanningSummary,
      totalActiveAgents,
      canApproveFinal,
      canModifyApprovedLeave,
      canMarkInRoster,
      designatedTl,
      activeApprovers,
      plans,
    },
  });
});

app.post('/api/leave-plans', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  if (auth.user.role !== 'AGENT' && auth.user.role !== 'SUPPORT_STAFF') {
    res.status(403).json({
      ok: false,
      error: 'Plan Your Leave submissions are only available to Agents and Support Staff.',
    });
    return;
  }

  try {
    const rawDates = Array.isArray(req.body?.dates) ? req.body.dates : [];
    const leaveTypeRaw = String(req.body?.leaveType || 'PLANNED_LEAVE')
      .trim()
      .toUpperCase() as LeavePlanType;
    const reason = String(req.body?.reason || '').trim();

    if (!VALID_LEAVE_PLAN_TYPES.includes(leaveTypeRaw)) {
      res.status(400).json({ ok: false, error: 'Invalid leave type selected.' });
      return;
    }
    if (!reason || reason.length < 3) {
      res.status(400).json({ ok: false, error: 'Please provide a brief reason for your planned leave.' });
      return;
    }
    if (reason.length > 400) {
      res.status(400).json({ ok: false, error: 'Reason must be 400 characters or fewer.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      if (!Array.isArray(db.leavePlans)) db.leavePlans = [];
      const tz = db.settings.TIMEZONE || 'Asia/Kolkata';
      const window = computeLeavePlanWindow(tz);
      const allowedDateSet = new Set(window.targetDates);

      const cleanDates: string[] = Array.from(
        new Set<string>(rawDates.map((d: unknown) => String(d || '').trim()).filter(Boolean)),
      ).sort();

      if (cleanDates.length === 0) {
        throw new Error('Select at least one date in the Week + 2 planning window.');
      }

      const outOfWindow = cleanDates.filter((d) => !allowedDateSet.has(d));
      if (outOfWindow.length > 0) {
        throw new Error(
          `Plan Your Leave is strictly open for Week + 2 (${window.targetWeekStart} to ${window.targetWeekEnd}). Invalid date(s): ${outOfWindow.join(', ')}.`,
        );
      }

      const blackoutDates = findBlackoutDatesInList(cleanDates);
      if (blackoutDates.length > 0) {
        const err = new Error(buildLeavePlanBlackoutError(blackoutDates));
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }

      // Check overlapping active leave plans for the same user
      const activeStatuses = new Set(['PENDING_TL', 'PENDING_FINAL', 'APPROVED']);
      const overlap = db.leavePlans.find(
        (p) =>
          p.empId.toUpperCase() === auth.user.empId.toUpperCase() &&
          activeStatuses.has(p.status) &&
          p.dates.some((d) => cleanDates.includes(d)),
      );
      if (overlap) {
        const overlappingDates = overlap.dates.filter((d) => cleanDates.includes(d));
        throw new Error(
          `You already have an active leave plan (${overlap.planId}) covering ${overlappingDates.join(', ')}.`,
        );
      }

      const tlUser = auth.user.tlId
        ? db.users.find(
            (u) => u.empId.toUpperCase() === auth.user.tlId.toUpperCase() && u.status === 'ACTIVE',
          )
        : undefined;

      // Stage 1 requires designated TL review when reporting to an active TL; otherwise proceeds directly to Final Leave Approval
      const needsTlStage = Boolean(tlUser && tlUser.role === 'TL');
      const now = nowIso();
      const planId = `LVP-${window.targetWeekStart.replace(/-/g, '')}-${Date.now()
        .toString(36)
        .slice(-4)
        .toUpperCase()}`;

      const plan: LeavePlanRecord = {
        planId,
        empId: auth.user.empId,
        empName: auth.user.name,
        empRole: auth.user.role,
        team: auth.user.team || 'Unassigned',
        tlId: tlUser ? tlUser.empId : auth.user.tlId || '',
        tlName: tlUser ? tlUser.name : '',
        targetWeekStart: window.targetWeekStart,
        targetWeekEnd: window.targetWeekEnd,
        dates: cleanDates,
        leaveType: leaveTypeRaw,
        reason,
        status: needsTlStage ? 'PENDING_TL' : 'PENDING_FINAL',
        createdAt: now,
        tlReviewedBy: '',
        tlReviewedByName: '',
        tlReviewedAt: '',
        tlComment: '',
        finalDecidedBy: '',
        finalDecidedByName: '',
        finalDecidedAt: '',
        finalComment: '',
        rosterMarked: false,
        rosterMarkedRosterId: '',
        rosterMarkedAt: '',
        rosterMarkedBy: '',
      };

      db.leavePlans.unshift(plan);

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'SUBMIT_LEAVE_PLAN',
        'LeavePlan',
        planId,
        `Submitted Week + 2 leave plan (${cleanDates.join(', ')}, ${leaveTypeRaw}). Stage: ${plan.status}`,
      );

      if (needsTlStage && tlUser) {
        createUserAlert(db, {
          rosterId: '',
          rosterTitle: `Week + 2 Leave Plan (${window.targetWeekStart})`,
          event: 'LEAVE_PLAN_SUBMITTED',
          targetEmpIds: [tlUser.empId],
          title: `Leave Plan Pending Your TL Review · ${auth.user.name}`,
          message: `${auth.user.name} (${auth.user.empId}) planned ${leaveTypeRaw.replace(/_/g, ' ')} on ${cleanDates.join(', ')} for Week + 2. Please review and approve/reject in Plan Your Leave so it can move for final approval.`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });
      } else {
        const approverIds = db.users
          .filter((u) => u.status === 'ACTIVE' && hasLeavePlanApprovalAccess(u))
          .map((u) => u.empId);
        if (approverIds.length > 0) {
          createUserAlert(db, {
            rosterId: '',
            rosterTitle: `Week + 2 Leave Plan (${window.targetWeekStart})`,
            event: 'LEAVE_PLAN_SUBMITTED',
            targetEmpIds: approverIds,
            title: `Leave Plan Pending Final Approval · ${auth.user.name}`,
            message: `${auth.user.name} (${auth.user.empId}) planned ${leaveTypeRaw.replace(/_/g, ' ')} on ${cleanDates.join(', ')} for Week + 2. Review in Plan Your Leave.`,
            createdBy: auth.user.empId,
            createdByName: auth.user.name,
            requiresPopup: false,
          });
        }
      }

      saveDb(db);
      return plan;
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const statusCode = (err as Error & { statusCode?: number })?.statusCode || 400;
    res.status(statusCode).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not submit leave plan.',
    });
  }
});

app.post('/api/leave-plans/:planId/tl-decision', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT']);
  if (!auth) return;

  try {
    const planId = String(req.params.planId || '').trim();
    const decision = String(req.body?.decision || '').trim().toUpperCase();
    const comment = String(req.body?.comment || '').trim();

    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400).json({ ok: false, error: 'Decision must be APPROVE or REJECT.' });
      return;
    }
    if (decision === 'REJECT' && !comment) {
      res.status(400).json({ ok: false, error: 'Please enter a reason when rejecting a leave plan.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const plan = (db.leavePlans || []).find((p) => p.planId === planId);
      if (!plan) throw new Error(`Leave plan ${planId} not found.`);
      if (plan.status !== 'PENDING_TL') {
        throw new Error(`Leave plan ${planId} is not awaiting TL review (current status: ${plan.status}).`);
      }

      const assignedTl = plan.tlId
        ? db.users.find((u) => u.empId.toUpperCase() === plan.tlId.toUpperCase())
        : undefined;
      const isDesignatedTl =
        Boolean(plan.tlId) && plan.tlId.toUpperCase() === auth.user.empId.toUpperCase();
      const tlInactiveOrMissing = !assignedTl || assignedTl.status !== 'ACTIVE';

      if (!isDesignatedTl && !(tlInactiveOrMissing && hasLeavePlanApprovalAccess(auth.user))) {
        const err = new Error(
          `Permission denied: Stage 1 review can only be completed by the designated Team Leader (${plan.tlName || plan.tlId || 'assigned TL'}).`,
        );
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }

      if (decision === 'APPROVE') {
        const blocked = findBlackoutDatesInList(plan.dates);
        if (blocked.length > 0) {
          const err = new Error(buildLeavePlanBlackoutError(blocked));
          (err as Error & { statusCode?: number }).statusCode = 403;
          throw err;
        }
      }

      const now = nowIso();
      plan.tlReviewedBy = auth.user.empId;
      plan.tlReviewedByName = auth.user.name;
      plan.tlReviewedAt = now;
      plan.tlComment = comment;
      plan.status = decision === 'APPROVE' ? 'PENDING_FINAL' : 'REJECTED_BY_TL';

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        decision === 'APPROVE' ? 'TL_APPROVE_LEAVE_PLAN' : 'TL_REJECT_LEAVE_PLAN',
        'LeavePlan',
        plan.planId,
        `Stage 1 TL ${decision} for ${plan.empName} (${plan.empId}) on ${plan.dates.join(', ')}${comment ? ` — ${comment}` : ''}`,
      );

      if (decision === 'APPROVE') {
        createUserAlert(db, {
          rosterId: '',
          rosterTitle: `Week + 2 Leave Plan (${plan.targetWeekStart})`,
          event: 'LEAVE_PLAN_TL_APPROVED',
          targetEmpIds: [plan.empId],
          title: `TL Approved Leave Plan · Forwarded for Final Approval`,
          message: `Your designated TL (${auth.user.name}) approved your Week + 2 leave plan for ${plan.dates.join(', ')}. It is now pending final approval. Remember: leave is confirmed only after final approval and roster marking.`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });

        const approverIds = db.users
          .filter((u) => u.status === 'ACTIVE' && hasLeavePlanApprovalAccess(u))
          .map((u) => u.empId);
        if (approverIds.length > 0) {
          createUserAlert(db, {
            rosterId: '',
            rosterTitle: `Week + 2 Leave Plan (${plan.targetWeekStart})`,
            event: 'LEAVE_PLAN_TL_APPROVED',
            targetEmpIds: approverIds,
            title: `Leave Plan Ready for Final Approval · ${plan.empName}`,
            message: `${auth.user.name} (TL) reviewed and approved ${plan.empName}'s Week + 2 leave plan (${plan.dates.join(', ')}). Review and give final approval in Plan Your Leave.`,
            createdBy: auth.user.empId,
            createdByName: auth.user.name,
            requiresPopup: false,
          });
        }
      } else {
        createUserAlert(db, {
          rosterId: '',
          rosterTitle: `Week + 2 Leave Plan (${plan.targetWeekStart})`,
          event: 'LEAVE_PLAN_DECIDED',
          targetEmpIds: [plan.empId],
          title: `Leave Plan Rejected by TL · ${plan.dates.join(', ')}`,
          message: `${auth.user.name} (TL) rejected your Week + 2 leave plan for ${plan.dates.join(', ')}. Reason: ${comment}`,
          createdBy: auth.user.empId,
          createdByName: auth.user.name,
          requiresPopup: false,
        });
      }

      saveDb(db);
      return plan;
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const statusCode = (err as Error & { statusCode?: number })?.statusCode || 400;
    res.status(statusCode).json({
      ok: false,
      error: err instanceof Error ? err.message : 'TL review failed.',
    });
  }
});

app.post('/api/leave-plans/:planId/final-decision', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  if (!hasLeavePlanApprovalAccess(auth.user)) {
    res.status(403).json({
      ok: false,
      error:
        'Permission denied: You do not have final approval access for Plan Your Leave requests. Only Super Admin can grant or revoke this access.',
    });
    return;
  }

  try {
    const planId = String(req.params.planId || '').trim();
    const decision = String(req.body?.decision || '').trim().toUpperCase();
    const comment = String(req.body?.comment || '').trim();

    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400).json({ ok: false, error: 'Decision must be APPROVE or REJECT.' });
      return;
    }
    if (decision === 'REJECT' && !comment) {
      res.status(400).json({ ok: false, error: 'Please enter a reason when rejecting a leave plan.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const plan = (db.leavePlans || []).find((p) => p.planId === planId);
      if (!plan) throw new Error(`Leave plan ${planId} not found.`);
      if (plan.status === 'PENDING_TL') {
        throw new Error(
          `Stage 1 review by designated TL (${plan.tlName || plan.tlId}) must be completed before final approval.`,
        );
      }
      if (plan.status !== 'PENDING_FINAL') {
        throw new Error(`Leave plan ${planId} is not pending final approval (current status: ${plan.status}).`);
      }

      if (decision === 'APPROVE') {
        const blocked = findBlackoutDatesInList(plan.dates);
        if (blocked.length > 0) {
          const err = new Error(buildLeavePlanBlackoutError(blocked));
          (err as Error & { statusCode?: number }).statusCode = 403;
          throw err;
        }
      }

      const now = nowIso();
      plan.finalDecidedBy = auth.user.empId;
      plan.finalDecidedByName = auth.user.name;
      plan.finalDecidedAt = now;
      plan.finalComment = comment;
      plan.status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';

      let rosterSyncNote = '';
      if (decision === 'APPROVE') {
        const applied = applyApprovedLeavePlanToRoster(db, plan, auth.user.empId);
        if (applied.marked) {
          rosterSyncNote = ` Leave automatically marked in roster (${applied.rosterId}).`;
        } else {
          rosterSyncNote = ' Week + 2 roster is not uploaded yet — ensure leave is marked once the roster is published.';
        }
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        decision === 'APPROVE' ? 'FINAL_APPROVE_LEAVE_PLAN' : 'FINAL_REJECT_LEAVE_PLAN',
        'LeavePlan',
        plan.planId,
        `Final ${decision} for ${plan.empName} (${plan.empId}) on ${plan.dates.join(', ')}${comment ? ` — ${comment}` : ''}${rosterSyncNote}`,
      );

      const recipients = Array.from(
        new Set([plan.empId, ...(plan.tlId ? [plan.tlId] : [])]),
      );
      createUserAlert(db, {
        rosterId: plan.rosterMarkedRosterId || '',
        rosterTitle: `Week + 2 Leave Plan (${plan.targetWeekStart})`,
        event: 'LEAVE_PLAN_DECIDED',
        targetEmpIds: recipients,
        title:
          decision === 'APPROVE'
            ? `Leave Plan Approved · ${plan.empName} (${plan.dates.join(', ')})`
            : `Leave Plan Rejected · ${plan.empName} (${plan.dates.join(', ')})`,
        message:
          decision === 'APPROVE'
            ? `${auth.user.name} gave final approval for ${plan.empName}'s Week + 2 leave on ${plan.dates.join(', ')}.${rosterSyncNote}`
            : `${auth.user.name} rejected ${plan.empName}'s Week + 2 leave on ${plan.dates.join(', ')}. Reason: ${comment}`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      return plan;
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Final approval action failed.',
    });
  }
});

app.post('/api/leave-plans/:planId/mark-roster', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT']);
  if (!auth) return;

  try {
    const planId = String(req.params.planId || '').trim();

    const result = await withLock(() => {
      const db = loadDb();
      const plan = (db.leavePlans || []).find((p) => p.planId === planId);
      if (!plan) throw new Error(`Leave plan ${planId} not found.`);
      if (plan.status !== 'APPROVED') {
        throw new Error('Only final-approved leave plans can be marked in the roster.');
      }

      const isAuthorized =
        ['SUPER_ADMIN', 'MANAGER', 'WFM'].includes(auth.user.role) ||
        hasLeavePlanApprovalAccess(auth.user) ||
        (Boolean(plan.tlId) && plan.tlId.toUpperCase() === auth.user.empId.toUpperCase());

      if (!isAuthorized) {
        const err = new Error('Permission denied: Only WFM, Managers, Super Admin, designated TL, or Leave Approvers can mark leave in the roster.');
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }

      const applied = applyApprovedLeavePlanToRoster(db, plan, auth.user.empId);
      if (!applied.marked) {
        throw new Error(
          `No uploaded roster currently includes ${plan.empName} (${plan.empId}) for ${plan.dates.join(', ')}. Upload the Week + 2 roster first.`,
        );
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'MARK_LEAVE_IN_ROSTER',
        'LeavePlan',
        plan.planId,
        `Marked approved leave (${plan.dates.join(', ')}) for ${plan.empName} (${plan.empId}) in roster ${applied.rosterId}`,
      );

      saveDb(db);
      return { plan, rosterId: applied.rosterId, updatedCells: applied.updatedCells };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const statusCode = (err as Error & { statusCode?: number })?.statusCode || 400;
    res.status(statusCode).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not mark leave in roster.',
    });
  }
});

app.post('/api/leave-plans/:planId/withdraw', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT']);
  if (!auth) return;

  try {
    const planId = String(req.params.planId || '').trim();

    const result = await withLock(() => {
      const db = loadDb();
      const plan = (db.leavePlans || []).find((p) => p.planId === planId);
      if (!plan) throw new Error(`Leave plan ${planId} not found.`);
      if (plan.empId.toUpperCase() !== auth.user.empId.toUpperCase()) {
        const err = new Error('Permission denied: You can only withdraw your own leave plan.');
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }
      if (plan.status !== 'PENDING_TL' && plan.status !== 'PENDING_FINAL') {
        throw new Error(`Cannot withdraw a leave plan with status ${plan.status}.`);
      }

      plan.status = 'WITHDRAWN';
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'WITHDRAW_LEAVE_PLAN',
        'LeavePlan',
        plan.planId,
        `Withdrew Week + 2 leave plan (${plan.dates.join(', ')})`,
      );
      saveDb(db);
      return plan;
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const statusCode = (err as Error & { statusCode?: number })?.statusCode || 400;
    res.status(statusCode).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not withdraw leave plan.',
    });
  }
});

// Withdraw / Cancel an already-approved leave (Super Admin or users granted canModifyApprovedLeave by Super Admin)
app.post('/api/leave-plans/:planId/cancel-approved', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  if (!hasApprovedLeaveModifyAccess(auth.user)) {
    res.status(403).json({
      ok: false,
      error:
        'Permission denied: Only Super Admin or users specifically authorized by Super Admin can cancel an approved leave.',
    });
    return;
  }

  try {
    const planId = String(req.params.planId || '').trim();
    const cancelReason = String(req.body?.reason || '').trim();
    if (!cancelReason || cancelReason.length < 3) {
      res.status(400).json({ ok: false, error: 'Please provide a cancellation reason (at least 3 characters).' });
      return;
    }
    if (cancelReason.length > 400) {
      res.status(400).json({ ok: false, error: 'Cancellation reason must be 400 characters or fewer.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const plan = (db.leavePlans || []).find((p) => p.planId === planId);
      if (!plan) throw new Error(`Leave plan ${planId} not found.`);
      if (plan.status !== 'APPROVED') {
        throw new Error(`Only APPROVED leave plans can be cancelled (current status: ${plan.status}).`);
      }

      const now = nowIso();
      const prevRosterId = plan.rosterMarked ? plan.rosterMarkedRosterId : '';
      plan.status = 'CANCELLED';
      plan.cancelledBy = auth.user.empId;
      plan.cancelledByName = auth.user.name;
      plan.cancelledAt = now;
      plan.cancelReason = cancelReason;
      plan.rosterMarked = false;
      plan.rosterMarkedRosterId = '';

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'CANCEL_APPROVED_LEAVE',
        'LeavePlan',
        plan.planId,
        `Withdrew & marked approved leave as CANCELLED for ${plan.empName} (${plan.empId}) on ${plan.dates.join(', ')}. Reason: ${cancelReason}${prevRosterId ? ` (Previously marked in roster ${prevRosterId})` : ''}`,
      );

      const wfmIds = db.users
        .filter((u) => u.status === 'ACTIVE' && u.role === 'WFM')
        .map((u) => u.empId);
      const recipients = Array.from(
        new Set([plan.empId, ...(plan.tlId ? [plan.tlId] : []), ...wfmIds]),
      );

      createUserAlert(db, {
        rosterId: prevRosterId,
        rosterTitle: `Week + 2 Leave Plan (${plan.targetWeekStart})`,
        event: 'LEAVE_PLAN_CANCELLED',
        targetEmpIds: recipients,
        title: `Approved Leave Cancelled · ${plan.empName} (${plan.dates.join(', ')})`,
        message: `${auth.user.name} (${auth.user.empId}) withdrew and marked ${plan.empName}'s approved leave on ${plan.dates.join(', ')} as CANCELLED. Reason: ${cancelReason}.${prevRosterId ? ` Note: Please update shift in roster ${prevRosterId} if leave was already marked.` : ''}`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      return plan;
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not cancel approved leave.',
    });
  }
});

// Modify an already-approved leave (dates within same Week + 2 window and/or leave type)
// Restricted to Super Admin or users granted canModifyApprovedLeave by Super Admin
app.patch('/api/leave-plans/:planId/modify-approved', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  if (!hasApprovedLeaveModifyAccess(auth.user)) {
    res.status(403).json({
      ok: false,
      error:
        'Permission denied: Only Super Admin or users specifically authorized by Super Admin can modify an approved leave.',
    });
    return;
  }

  try {
    const planId = String(req.params.planId || '').trim();
    const rawDates = Array.isArray(req.body?.dates) ? req.body.dates : [];
    const nextLeaveTypeRaw = String(req.body?.leaveType || '')
      .trim()
      .toUpperCase() as LeavePlanType;
    const note = String(req.body?.note || '').trim();

    if (!note || note.length < 3) {
      res.status(400).json({ ok: false, error: 'Please provide a reason/note for modifying this approved leave.' });
      return;
    }
    if (note.length > 400) {
      res.status(400).json({ ok: false, error: 'Modification note must be 400 characters or fewer.' });
      return;
    }
    if (nextLeaveTypeRaw && !VALID_LEAVE_PLAN_TYPES.includes(nextLeaveTypeRaw)) {
      res.status(400).json({ ok: false, error: 'Invalid leave type selected.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const plan = (db.leavePlans || []).find((p) => p.planId === planId);
      if (!plan) throw new Error(`Leave plan ${planId} not found.`);
      if (plan.status !== 'APPROVED') {
        throw new Error(`Only APPROVED leave plans can be modified (current status: ${plan.status}).`);
      }

      const cleanDates: string[] = Array.from(
        new Set<string>(rawDates.map((d: unknown) => String(d || '').trim()).filter(Boolean)),
      ).sort();

      if (cleanDates.length === 0) {
        throw new Error('Select at least one date, or use Cancel Approved Leave to withdraw it completely.');
      }

      const allowedDates = new Set(getDatesRange(plan.targetWeekStart, 7));
      const invalidDates = cleanDates.filter((d) => !allowedDates.has(d));
      if (invalidDates.length > 0) {
        throw new Error(
          `Dates must remain inside the plan's Week + 2 window (${plan.targetWeekStart} to ${plan.targetWeekEnd}). Invalid: ${invalidDates.join(', ')}.`,
        );
      }

      const blackoutDates = findBlackoutDatesInList(cleanDates);
      if (blackoutDates.length > 0) {
        const err = new Error(buildLeavePlanBlackoutError(blackoutDates));
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }

      const activeStatuses = new Set(['PENDING_TL', 'PENDING_FINAL', 'APPROVED']);
      const overlap = (db.leavePlans || []).find(
        (other) =>
          other.planId !== plan.planId &&
          other.empId.toUpperCase() === plan.empId.toUpperCase() &&
          activeStatuses.has(other.status) &&
          other.dates.some((d) => cleanDates.includes(d)),
      );
      if (overlap) {
        throw new Error(
          `Updated dates overlap with another active leave plan (${overlap.planId}) for ${plan.empName}.`,
        );
      }

      const prevDates = [...plan.dates];
      const prevType = plan.leaveType;
      const nextType = nextLeaveTypeRaw || plan.leaveType;
      const datesChanged = prevDates.join(',') !== cleanDates.join(',');
      const typeChanged = prevType !== nextType;

      if (!datesChanged && !typeChanged) {
        throw new Error('No changes detected to dates or leave type.');
      }

      const now = nowIso();
      plan.dates = cleanDates;
      plan.leaveType = nextType;
      plan.modifiedBy = auth.user.empId;
      plan.modifiedByName = auth.user.name;
      plan.modifiedAt = now;
      plan.modifyNote = note;
      if (datesChanged || typeChanged) {
        // Require re-verification in roster since dates/type changed
        plan.rosterMarked = false;
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'MODIFY_APPROVED_LEAVE',
        'LeavePlan',
        plan.planId,
        `Modified approved leave for ${plan.empName} (${plan.empId}): dates [${prevDates.join(', ')}] -> [${cleanDates.join(', ')}], type ${prevType} -> ${nextType}. Note: ${note}`,
      );

      const wfmIds = db.users
        .filter((u) => u.status === 'ACTIVE' && u.role === 'WFM')
        .map((u) => u.empId);
      const recipients = Array.from(
        new Set([plan.empId, ...(plan.tlId ? [plan.tlId] : []), ...wfmIds]),
      );

      createUserAlert(db, {
        rosterId: plan.rosterMarkedRosterId || '',
        rosterTitle: `Week + 2 Leave Plan (${plan.targetWeekStart})`,
        event: 'LEAVE_PLAN_MODIFIED',
        targetEmpIds: recipients,
        title: `Approved Leave Modified · ${plan.empName}`,
        message: `${auth.user.name} (${auth.user.empId}) updated ${plan.empName}'s approved leave from [${prevDates.join(', ')}] (${prevType.replace(/_/g, ' ')}) to [${cleanDates.join(', ')}] (${nextType.replace(/_/g, ' ')}). Note: ${note}. Please verify roster marking.`,
        createdBy: auth.user.empId,
        createdByName: auth.user.name,
        requiresPopup: false,
      });

      saveDb(db);
      return plan;
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const statusCode = (err as Error & { statusCode?: number })?.statusCode || 400;
    res.status(statusCode).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not modify approved leave.',
    });
  }
});

app.post('/api/users/:empId/reset-password', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const targetId = String(req.params.empId || '').toUpperCase();
    const sendEmail = Boolean(req.body?.sendEmail);

    const result = await withLock(() => {
      const db = loadDb();
      const target = db.users.find((u) => u.empId.toUpperCase() === targetId);
      if (!target) throw new Error('User not found.');
      if (!isUserActive(target)) {
        throw new Error(
          'Cannot reset password for an INACTIVE employee because login is automatically disabled. Reactivate the user first.',
        );
      }

      const tempPassword = generateTempPassword();
      const { hash, salt } = hashPassword(tempPassword);
      const now = nowIso();
      target.passwordHash = hash;
      target.salt = salt;
      target.passwordUpdatedAt = now;
      target.mustChangePwd = true;
      target.failedAttempts = 0;
      target.lockedUntil = '';
      target.updatedAt = now;

      destroySessionsForUser(target.empId);
      appendAudit(db, auth.user.empId, auth.user.role, 'RESET_PASSWORD', 'User', target.empId, 'Generated temporary password and forced change');

      if (sendEmail && target.email) {
        logNotification(
          db,
          'PASSWORD_RESET',
          [target.email],
          '[Roster & Attendance Desk] Your password has been reset',
          `A temporary password was generated for ${target.empId}. Password change will be required on next login.`,
        );
      }

      saveDb(db);
      clearTableCache('users');
      return { empId: target.empId, tempPassword };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Reset password failed.' });
  }
});

app.post('/api/users/import', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const matrix = Array.isArray(req.body?.matrix) ? (req.body.matrix as string[][]) : null;
    const csvText = String(req.body?.csvText || '');
    const grid = matrix || parseDelimitedText(csvText);
    if (grid.length < 2) {
      res.status(400).json({ ok: false, error: 'Upload must include headers and at least one user row.' });
      return;
    }

    const headers = grid[0].map((h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
    const iId = headers.findIndex((h) => ['empid', 'employeeid', 'id'].includes(h));
    const iName = headers.findIndex((h) => ['name', 'fullname', 'employeename'].includes(h));
    const iEmail = headers.findIndex((h) => h.includes('email'));
    const iRole = headers.findIndex((h) => ['role', 'loginrole', 'accessrole'].includes(h));
    const iDesig = headers.findIndex((h) =>
      ['designation', 'title', 'jobtitle', 'position', 'profiledesignation'].includes(h),
    );
    const iTeam = headers.findIndex((h) => ['team', 'department', 'process'].includes(h));
    const iTl = headers.findIndex((h) =>
      ['tlid', 'tl', 'teamlead', 'reportingmanager', 'reportingmanagerid', 'managerid', 'reportsto'].includes(h),
    );
    const iStatus = headers.findIndex((h) => h === 'status');

    if (iId === -1 || iName === -1) {
      res.status(400).json({ ok: false, error: 'Upload requires EmpID and Name columns.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const existing = new Set(db.users.map((u) => u.empId.toUpperCase()));
      const now = nowIso();
      const imported: Array<{
        empId: string;
        name: string;
        role: Role;
        designation: string;
        tempPassword: string;
      }> = [];
      const skipped: string[] = [];

      for (let r = 1; r < grid.length; r++) {
        const line = grid[r] || [];
        const empId = String(line[iId] || '').trim().toUpperCase();
        const name = String(line[iName] || '').trim();
        if (!empId || !name) continue;
        if (existing.has(empId)) {
          skipped.push(empId);
          continue;
        }
        let role = normalizeRoleText(iRole >= 0 ? line[iRole] : 'AGENT');
        if (role === 'SUPER_ADMIN') role = 'MANAGER'; // Guard single SUPER_ADMIN rule

        const designation =
          (iDesig >= 0 ? String(line[iDesig] || '').trim() : '') || getDefaultDesignationForRole(role);
        const rawStatus = iStatus >= 0 ? String(line[iStatus] || '').trim().toUpperCase() : '';
        const status: 'ACTIVE' | 'INACTIVE' = rawStatus === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
        const isActiveStatus = status === 'ACTIVE';
        const tempPassword = DEFAULT_NEW_USER_PASSWORD;
        const { hash, salt } = hashPassword(tempPassword);
        db.users.push({
          empId,
          name,
          email: iEmail >= 0 ? String(line[iEmail] || '').trim().toLowerCase() : '',
          role,
          designation,
          team: iTeam >= 0 ? String(line[iTeam] || '').trim() : '',
          tlId: iTl >= 0 ? String(line[iTl] || '').trim().toUpperCase() : '',
          status,
          canFinalApprove: false,
          canUploadSupportRoster: isActiveStatus && role === 'MANAGER',
          canApproveLeavePlan: isActiveStatus && role === 'MANAGER',
          canModifyApprovedLeave: false,
          canEditApprovedRoster: isActiveStatus && role === 'MANAGER',
          passwordHash: hash,
          salt,
          mustChangePwd: true,
          failedAttempts: 0,
          lockedUntil: '',
          createdAt: now,
          updatedAt: now,
        });
        existing.add(empId);
        imported.push({ empId, name, role, designation, tempPassword });
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'BULK_IMPORT_USERS',
        'User',
        'BATCH',
        `Imported ${imported.length} user(s) with default password, skipped ${skipped.length} duplicate(s)`,
      );
      saveDb(db);
      clearTableCache('users');
      return { imported, skipped, defaultPassword: DEFAULT_NEW_USER_PASSWORD };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Import failed.' });
  }
});

// Bulk Modify Users: updates existing users (preserving their current password untouched)
// and creates any newly discovered users with default password Welcome@2026 + forced first-login change.
app.post('/api/users/bulk-modify', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const matrix = Array.isArray(req.body?.matrix) ? (req.body.matrix as string[][]) : null;
    const csvText = String(req.body?.csvText || '');
    const grid = matrix || parseDelimitedText(csvText);
    if (grid.length < 2) {
      res.status(400).json({ ok: false, error: 'Upload must include headers and at least one user row.' });
      return;
    }

    const headers = grid[0].map((h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
    const iId = headers.findIndex((h) => ['empid', 'employeeid', 'id'].includes(h));
    const iName = headers.findIndex((h) => ['name', 'fullname', 'employeename'].includes(h));
    const iEmail = headers.findIndex((h) => h.includes('email'));
    const iRole = headers.findIndex((h) => ['role', 'loginrole', 'accessrole'].includes(h));
    const iDesig = headers.findIndex((h) =>
      ['designation', 'title', 'jobtitle', 'position', 'profiledesignation'].includes(h),
    );
    const iTeam = headers.findIndex((h) => ['team', 'department', 'process'].includes(h));
    const iTl = headers.findIndex((h) =>
      ['tlid', 'tl', 'teamlead', 'reportingmanager', 'reportingmanagerid', 'managerid', 'reportsto'].includes(h),
    );
    const iStatus = headers.findIndex((h) => h === 'status');

    if (iId === -1) {
      res.status(400).json({ ok: false, error: 'Bulk modify requires an EmpID / Employee ID column.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const userMap = new Map(db.users.map((u) => [u.empId.toUpperCase(), u]));
      const now = nowIso();

      const updatedUsers: Array<{ empId: string; name: string; changes: string[] }> = [];
      const addedUsers: Array<{
        empId: string;
        name: string;
        email: string;
        role: Role;
        designation: string;
        team: string;
        tlId: string;
        defaultPassword: string;
      }> = [];
      let unchangedCount = 0;
      const warnings: string[] = [];

      for (let r = 1; r < grid.length; r++) {
        const line = grid[r] || [];
        const rawEmpId = String(line[iId] || '').trim();
        if (!rawEmpId) continue;
        const empIdKey = rawEmpId.toUpperCase();
        const existingUser = userMap.get(empIdKey);

        const rawName = iName >= 0 ? String(line[iName] || '').trim() : '';
        const rawEmail = iEmail >= 0 ? String(line[iEmail] || '').trim().toLowerCase() : '';
        const rawRole = iRole >= 0 ? String(line[iRole] || '').trim() : '';
        const rawDesig = iDesig >= 0 ? String(line[iDesig] || '').trim() : '';
        const rawTeam = iTeam >= 0 ? String(line[iTeam] || '').trim() : '';
        const rawTl = iTl >= 0 ? String(line[iTl] || '').trim() : '';
        const rawStatus = iStatus >= 0 ? String(line[iStatus] || '').trim().toUpperCase() : '';

        if (existingUser) {
          // Existing user: update uploaded changes ONLY; keep passwordHash, salt, mustChangePwd untouched!
          const changes: string[] = [];

          if (rawName && rawName !== existingUser.name) {
            existingUser.name = rawName;
            changes.push(`Name → ${rawName}`);
          }
          if (iEmail >= 0 && rawEmail && rawEmail !== existingUser.email) {
            existingUser.email = rawEmail;
            changes.push(`Email → ${rawEmail}`);
          }
          if (rawRole) {
            const nextRole = normalizeRoleText(rawRole);
            if (existingUser.role === 'SUPER_ADMIN' && nextRole !== 'SUPER_ADMIN') {
              warnings.push(`Row ${r + 1} (${existingUser.empId}): Cannot demote sole SUPER_ADMIN via bulk modify.`);
            } else if (existingUser.role !== 'SUPER_ADMIN' && nextRole === 'SUPER_ADMIN') {
              warnings.push(`Row ${r + 1} (${existingUser.empId}): Cannot promote to SUPER_ADMIN via bulk modify; kept role ${existingUser.role}.`);
            } else if (nextRole !== existingUser.role) {
              changes.push(`Role: ${existingUser.role} → ${nextRole}`);
              existingUser.role = nextRole;
              if (nextRole === 'OTHERS') {
                existingUser.canFinalApprove = false;
                existingUser.canUploadSupportRoster = false;
                existingUser.canApproveLeavePlan = false;
                existingUser.canModifyApprovedLeave = false;
                existingUser.canEditApprovedRoster = false;
              }
            }
          }
          if (rawDesig && rawDesig !== existingUser.designation) {
            changes.push(`Designation → ${rawDesig}`);
            existingUser.designation = rawDesig;
          }
          if (rawTeam && rawTeam !== existingUser.team) {
            changes.push(`Team → ${rawTeam}`);
            existingUser.team = rawTeam;
          }
          if (iTl >= 0 && rawTl !== '') {
            const normalizedTl = ['NONE', '-', 'N/A', 'NA'].includes(rawTl.toUpperCase())
              ? ''
              : rawTl.toUpperCase();
            if (normalizedTl !== existingUser.tlId) {
              changes.push(`Reports To: ${existingUser.tlId || 'None'} → ${normalizedTl || 'None'}`);
              existingUser.tlId = normalizedTl;
            }
          }
          if (rawStatus === 'ACTIVE' || rawStatus === 'INACTIVE') {
            if (existingUser.role === 'SUPER_ADMIN' && rawStatus === 'INACTIVE') {
              warnings.push(`Row ${r + 1} (${existingUser.empId}): Cannot deactivate sole SUPER_ADMIN.`);
            } else if (rawStatus !== existingUser.status) {
              changes.push(`Status: ${existingUser.status} → ${rawStatus}`);
              existingUser.status = rawStatus;
              if (rawStatus === 'INACTIVE') {
                existingUser.canFinalApprove = false;
                existingUser.canUploadSupportRoster = false;
                existingUser.canApproveLeavePlan = false;
                existingUser.canModifyApprovedLeave = false;
                existingUser.canEditApprovedRoster = false;
                destroySessionsForUser(existingUser.empId);
              }
            }
          }

          if (changes.length > 0) {
            existingUser.updatedAt = now;
            updatedUsers.push({ empId: existingUser.empId, name: existingUser.name, changes });
          } else {
            unchangedCount++;
          }
        } else {
          // New user identified in the modify upload!
          const cleanEmpId = rawEmpId.includes('@') ? rawEmpId.toLowerCase() : empIdKey;
          const cleanName = rawName || cleanEmpId;
          let role = normalizeRoleText(rawRole || 'AGENT');
          if (role === 'SUPER_ADMIN') {
            role = 'MANAGER';
            warnings.push(`Row ${r + 1} (${cleanEmpId}): SUPER_ADMIN cannot be created via bulk upload; assigned Operations Manager.`);
          }
          const designation = rawDesig || getDefaultDesignationForRole(role);
          const normalizedTl =
            rawTl && !['NONE', '-', 'N/A', 'NA'].includes(rawTl.toUpperCase())
              ? rawTl.toUpperCase()
              : '';
          const status: 'ACTIVE' | 'INACTIVE' = rawStatus === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
          const isActiveStatus = status === 'ACTIVE';

          const { hash, salt } = hashPassword(DEFAULT_NEW_USER_PASSWORD);
          const newRec: UserRecord = {
            empId: cleanEmpId,
            name: cleanName,
            email: rawEmail,
            role,
            designation,
            team: rawTeam,
            tlId: normalizedTl,
            status,
            canFinalApprove: false,
            canUploadSupportRoster: isActiveStatus && role === 'MANAGER',
            canApproveLeavePlan: isActiveStatus && role === 'MANAGER',
            canModifyApprovedLeave: false,
            canEditApprovedRoster: isActiveStatus && role === 'MANAGER',
            passwordHash: hash,
            salt,
            mustChangePwd: true,
            failedAttempts: 0,
            lockedUntil: '',
            createdAt: now,
            updatedAt: now,
          };
          db.users.push(newRec);
          userMap.set(empIdKey, newRec);
          addedUsers.push({
            empId: newRec.empId,
            name: newRec.name,
            email: newRec.email,
            role: newRec.role,
            designation: newRec.designation,
            team: newRec.team,
            tlId: newRec.tlId,
            defaultPassword: DEFAULT_NEW_USER_PASSWORD,
          });
        }
      }

      if (updatedUsers.length === 0 && addedUsers.length === 0 && unchangedCount === 0) {
        throw new Error('No valid user rows were found in the uploaded file.');
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'BULK_MODIFY_USERS',
        'User',
        'BATCH',
        `Bulk modified ${updatedUsers.length} user(s) (passwords preserved), added ${addedUsers.length} new user(s) with default password, ${unchangedCount} unchanged`,
      );
      saveDb(db);
      clearTableCache('users');

      return {
        updatedCount: updatedUsers.length,
        updatedUsers,
        addedUsers,
        unchangedCount,
        warnings,
        defaultPasswordForNewUsers: DEFAULT_NEW_USER_PASSWORD,
      };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Bulk modify failed.' });
  }
});

app.post('/api/users/transfer-super-admin', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const targetEmpId = String(req.body?.targetEmpId || '').trim().toUpperCase();
    if (!targetEmpId || targetEmpId === auth.user.empId.toUpperCase()) {
      res.status(400).json({ ok: false, error: 'Choose a different active user to become Super Admin.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const target = db.users.find((u) => u.empId.toUpperCase() === targetEmpId);
      if (!target || target.status !== 'ACTIVE') {
        throw new Error('Target user must be an ACTIVE account.');
      }
      const current = db.users.find((u) => u.empId.toUpperCase() === auth.user.empId.toUpperCase());
      if (!current) throw new Error('Current Super Admin record not found.');

      const now = nowIso();
      current.role = 'MANAGER';
      current.updatedAt = now;
      target.role = 'SUPER_ADMIN';
      target.canFinalApprove = true;
      target.canUploadSupportRoster = true;
      target.canApproveLeavePlan = true;
      target.canModifyApprovedLeave = true;
      target.canEditApprovedRoster = true;
      target.updatedAt = now;
      db.settings.SUPER_ADMIN_EMPID = target.empId;
      db.settings.SUPER_ADMIN_EMAIL = target.email;

      appendAudit(
        db,
        current.empId,
        'SUPER_ADMIN',
        'TRANSFER_SUPER_ADMIN',
        'User',
        target.empId,
        `Transferred SUPER_ADMIN role from ${current.empId} to ${target.empId}`,
      );
      saveDb(db);
      clearTableCache('users');
      return { newSuperAdmin: toPublicUser(target), previousSuperAdmin: toPublicUser(current) };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Transfer failed.' });
  }
});

// ---------------------------------------------------------------------------
// 6. Settings, ShiftCodes, Audit Log, Notifications & Apps Script Kit
// ---------------------------------------------------------------------------

const VALID_ATTENDANCE_CODE_CATEGORIES: AttendanceCodeCategory[] = [
  'PRESENT',
  'LATE',
  'HALF_DAY',
  'ABSENT',
  'LEAVE',
  'OFF',
];

function isValidHexColor(value: string): boolean {
  return /^#[0-9A-Fa-f]{6}$/.test(value);
}

function normalizeAndValidateShiftCodeItem(c: Partial<ShiftCodeRecord>): ShiftCodeRecord {
  const code = String(c.code || '').trim().slice(0, 32);
  if (!code) throw new Error('Shift code cannot be blank.');
  const type = String(c.type || 'WORK').trim().toUpperCase();
  if (!['WORK', 'WO', 'LEAVE', 'COMP_OFF'].includes(type)) {
    throw new Error(`Invalid shift type "${type}".`);
  }
  const start = String(c.start || '').trim();
  const end = String(c.end || '').trim();
  if (start && !/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) {
    throw new Error(`Invalid start time "${start}" for shift "${code}". Use HH:MM.`);
  }
  if (end && !/^([01]\d|2[0-3]):[0-5]\d$/.test(end)) {
    throw new Error(`Invalid end time "${end}" for shift "${code}". Use HH:MM.`);
  }
  const rawColour = String(c.colour || '#E2E8F0').trim();
  const colour = isValidHexColor(rawColour) ? rawColour.toUpperCase() : '#E2E8F0';
  return {
    code,
    label: String(c.label || code).trim().slice(0, 60) || code,
    type: type as ShiftCodeRecord['type'],
    start,
    end,
    colour,
  };
}

function normalizeAndValidateAttendanceCodeItem(c: Partial<AttendanceCodeRecord>): AttendanceCodeRecord {
  const code = String(c.code || '').trim().toUpperCase();
  if (!code || !/^[A-Z0-9_-]{1,24}$/.test(code)) {
    throw new Error(
      `Attendance code "${code || '(blank)'}" must be 1–24 characters using letters, numbers, underscores, or hyphens.`,
    );
  }
  if (code === 'UNMARKED') {
    throw new Error('Attendance code "UNMARKED" is reserved by the system.');
  }
  const short = String(c.short || code.slice(0, 4)).trim().toUpperCase().slice(0, 8);
  if (!short) {
    throw new Error(`Short label cannot be blank for attendance code "${code}".`);
  }
  const label = String(c.label || code).trim().slice(0, 40);
  if (!label) {
    throw new Error(`Display label cannot be blank for attendance code "${code}".`);
  }
  const category = String(c.category || 'PRESENT').trim().toUpperCase() as AttendanceCodeCategory;
  if (!VALID_ATTENDANCE_CODE_CATEGORIES.includes(category)) {
    throw new Error(`Invalid attendance category "${category}" for code "${code}".`);
  }
  const rawColour = String(c.colour || '#29725F').trim();
  const colour = isValidHexColor(rawColour) ? rawColour.toUpperCase() : '#29725F';
  return {
    code,
    short,
    label,
    category,
    colour,
    showQuick: c.showQuick !== false,
  };
}

app.get('/api/settings', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;
  const db = loadDb();
  const shiftCodes = getShiftCodesCached();
  const attendanceCodes = getAttendanceCodesCached();
  res.json({ ok: true, data: { settings: db.settings, shiftCodes, attendanceCodes } });
});

app.patch('/api/settings', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const updates = req.body || {};
    const result = await withLock(() => {
      const db = loadDb();
      const allowed = ['ORG_NAME', 'AUTH_MODE', 'SEND_EMAILS', 'MAX_ROSTER_DAYS', 'MIN_ON_FLOOR', 'TIMEZONE'];
      for (const k of allowed) {
        if (updates[k] === undefined) continue;
        const val = String(updates[k]).trim();
        if (k === 'AUTH_MODE' && !['GOOGLE', 'PASSWORD', 'BOTH'].includes(val)) {
          throw new Error('AUTH_MODE must be GOOGLE, PASSWORD, or BOTH.');
        }
        if (k === 'SEND_EMAILS' && !['TRUE', 'FALSE'].includes(val.toUpperCase())) {
          throw new Error('SEND_EMAILS must be TRUE or FALSE.');
        }
        db.settings[k] = k === 'SEND_EMAILS' ? val.toUpperCase() : val;
      }
      appendAudit(db, auth.user.empId, auth.user.role, 'UPDATE_SETTINGS', 'Settings', 'GLOBAL', JSON.stringify(updates));
      saveDb(db);
      return db.settings;
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Settings update failed.' });
  }
});

app.get('/api/shift-codes', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  res.json({ ok: true, data: getShiftCodesCached() });
});

app.post('/api/shift-codes', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const item = normalizeAndValidateShiftCodeItem(req.body || {});
    const result = await withLock(() => {
      const db = loadDb();
      const dup = db.shiftCodes.find((s) => s.code.toUpperCase() === item.code.toUpperCase());
      if (dup) {
        throw new Error(`Shift code "${item.code}" already exists.`);
      }
      db.shiftCodes.push(item);
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'ADD_SHIFT_CODE',
        'ShiftCodes',
        item.code,
        `Added shift "${item.code}" (${item.label}, ${item.type})`,
      );
      saveDb(db);
      clearTableCache('shiftCodes');
      return db.shiftCodes;
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to add shift code.' });
  }
});

app.delete('/api/shift-codes/:code', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const targetCode = decodeURIComponent(String(req.params.code || '')).trim();
    if (!targetCode) {
      res.status(400).json({ ok: false, error: 'Shift code is required.' });
      return;
    }
    const result = await withLock(() => {
      const db = loadDb();
      if (db.shiftCodes.length <= 1) {
        throw new Error('At least one shift code must remain configured.');
      }
      const idx = db.shiftCodes.findIndex((s) => s.code.toUpperCase() === targetCode.toUpperCase());
      if (idx === -1) {
        throw new Error(`Shift code "${targetCode}" not found.`);
      }
      const [removed] = db.shiftCodes.splice(idx, 1);
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'REMOVE_SHIFT_CODE',
        'ShiftCodes',
        removed.code,
        `Removed shift "${removed.code}" (${removed.label})`,
      );
      saveDb(db);
      clearTableCache('shiftCodes');
      return db.shiftCodes;
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to remove shift code.' });
  }
});

app.put('/api/shift-codes', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const list: ShiftCodeRecord[] = Array.isArray(req.body?.shiftCodes) ? req.body.shiftCodes : [];
    if (list.length === 0) {
      res.status(400).json({ ok: false, error: 'At least one shift code is required.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const seen = new Set<string>();
      const cleaned: ShiftCodeRecord[] = list.map((c) => {
        const normalized = normalizeAndValidateShiftCodeItem(c);
        const key = normalized.code.toUpperCase();
        if (seen.has(key)) {
          throw new Error(`Duplicate shift code "${normalized.code}" is not allowed.`);
        }
        seen.add(key);
        return normalized;
      });
      db.shiftCodes = cleaned;
      appendAudit(db, auth.user.empId, auth.user.role, 'UPDATE_SHIFT_CODES', 'ShiftCodes', 'ALL', `Updated ${cleaned.length} shift codes`);
      saveDb(db);
      clearTableCache('shiftCodes');
      return db.shiftCodes;
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Shift codes update failed.' });
  }
});

app.get('/api/attendance-codes', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  res.json({ ok: true, data: getAttendanceCodesCached() });
});

app.post('/api/attendance-codes', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const item = normalizeAndValidateAttendanceCodeItem(req.body || {});
    const result = await withLock(() => {
      const db = loadDb();
      const dup = db.attendanceCodes.find((a) => a.code.toUpperCase() === item.code.toUpperCase());
      if (dup) {
        throw new Error(`Attendance code "${item.code}" already exists.`);
      }
      db.attendanceCodes.push(item);
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'ADD_ATTENDANCE_CODE',
        'AttendanceCodes',
        item.code,
        `Added attendance code "${item.code}" (${item.label}, category: ${item.category})`,
      );
      saveDb(db);
      clearTableCache('attendanceCodes');
      return db.attendanceCodes;
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to add attendance code.' });
  }
});

app.delete('/api/attendance-codes/:code', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const targetCode = decodeURIComponent(String(req.params.code || '')).trim().toUpperCase();
    if (!targetCode) {
      res.status(400).json({ ok: false, error: 'Attendance code is required.' });
      return;
    }
    const result = await withLock(() => {
      const db = loadDb();
      if (db.attendanceCodes.length <= 1) {
        throw new Error('At least one attendance code must remain configured.');
      }
      const idx = db.attendanceCodes.findIndex((a) => a.code.toUpperCase() === targetCode);
      if (idx === -1) {
        throw new Error(`Attendance code "${targetCode}" not found.`);
      }
      const [removed] = db.attendanceCodes.splice(idx, 1);
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'REMOVE_ATTENDANCE_CODE',
        'AttendanceCodes',
        removed.code,
        `Removed attendance code "${removed.code}" (${removed.label})`,
      );
      saveDb(db);
      clearTableCache('attendanceCodes');
      return db.attendanceCodes;
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to remove attendance code.' });
  }
});

app.put('/api/attendance-codes', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const list: AttendanceCodeRecord[] = Array.isArray(req.body?.attendanceCodes) ? req.body.attendanceCodes : [];
    if (list.length === 0) {
      res.status(400).json({ ok: false, error: 'At least one attendance code is required.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const seen = new Set<string>();
      const cleaned: AttendanceCodeRecord[] = list.map((c) => {
        const normalized = normalizeAndValidateAttendanceCodeItem(c);
        if (seen.has(normalized.code)) {
          throw new Error(`Duplicate attendance code "${normalized.code}" is not allowed.`);
        }
        seen.add(normalized.code);
        return normalized;
      });
      db.attendanceCodes = cleaned;
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'UPDATE_ATTENDANCE_CODES',
        'AttendanceCodes',
        'ALL',
        `Updated ${cleaned.length} attendance codes`,
      );
      saveDb(db);
      clearTableCache('attendanceCodes');
      return db.attendanceCodes;
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Attendance codes update failed.' });
  }
});

app.get('/api/audit', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  const db = loadDb();
  const fromDate = String(req.query.fromDate || '');
  const toDate = String(req.query.toDate || '');
  const empId = String(req.query.empId || '').toUpperCase();
  const action = String(req.query.action || '').toUpperCase();

  const filtered = db.auditLog.filter((row) => {
    const d = row.timestamp.slice(0, 10);
    if (fromDate && d < fromDate) return false;
    if (toDate && d > toDate) return false;
    if (empId && !row.empId.toUpperCase().includes(empId)) return false;
    if (action && !row.action.toUpperCase().includes(action)) return false;
    return true;
  });

  res.json({ ok: true, data: filtered.slice(0, 500) });
});

app.get('/api/notifications', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;
  const db = loadDb();
  res.json({ ok: true, data: db.notifications.slice(0, 100) });
});

app.get('/api/gas-kit', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;
  const kit = getGasKit();
  const sheetCfg = getEffectiveSheetDbConfig();
  if (sheetCfg.spreadsheetId) {
    const safeId = sheetCfg.spreadsheetId.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const files = kit.files.map((f) =>
      f.filename === 'Db.gs'
        ? {
            ...f,
            content: f.content.replace(
              "var HARDCODED_SPREADSHEET_ID = '';",
              `var HARDCODED_SPREADSHEET_ID = '${safeId}';`,
            ),
          }
        : f,
    );
    return res.json({ ok: true, data: { ...kit, files } });
  }
  return res.json({ ok: true, data: kit });
});

// ---------------------------------------------------------------------------
// 6a. Centralized Google Sheet Database (Super Admin Only — Zero OAuth/Firebase)
// ---------------------------------------------------------------------------

app.get('/api/sheet-db/status', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;
  res.json({ ok: true, data: getSheetDbStatus() });
});

app.post('/api/sheet-db/generate-script', (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const rawSheetInput = String(req.body?.spreadsheetInput || '').trim();
    const rawSheetTitle = String(req.body?.sheetTitle || '').trim();
    const effective = getEffectiveSheetDbConfig();
    const spreadsheetId = rawSheetInput
      ? extractSpreadsheetId(rawSheetInput)
      : effective.spreadsheetId || '';

    const rotateSecret = Boolean(req.body?.rotateSecret);
    const customSecret = String(req.body?.secret || '').trim();
    const bridgeSecret = customSecret
      ? customSecret
      : getOrCreatePendingBridgeSecret(rotateSecret);

    if (bridgeSecret.length < 12) {
      return res.status(400).json({
        ok: false,
        error: 'Bridge secret must be at least 12 characters long.',
      });
    }

    const db = loadDb();
    const defaultSheetTitle =
      rawSheetTitle ||
      `${db.settings.ORG_NAME || 'Vertex Global Services'} — Roster & Attendance Master DB`;

    const script = generateCentralizedSheetBridgeScript({
      spreadsheetId,
      bridgeSecret,
      defaultSheetTitle,
    });

    const envSnippet = [
      `GOOGLE_SHEET_ID="${spreadsheetId || 'AUTO_CREATED_ON_FIRST_CONNECT'}"`,
      `GOOGLE_SHEET_BRIDGE_URL="${effective.bridgeUrl || 'https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec'}"`,
      `GOOGLE_SHEET_BRIDGE_SECRET="${bridgeSecret}"`,
    ].join('\n');

    return res.json({
      ok: true,
      data: {
        spreadsheetId,
        spreadsheetUrl: spreadsheetId
          ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`
          : '',
        bridgeSecret,
        script,
        envSnippet,
      },
    });
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to generate Apps Script bridge.',
    });
  }
});

async function handleInitOrConnectSheetDb(req: express.Request, res: express.Response) {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const existing = getEffectiveSheetDbConfig();
    const rawSheetInput = String(req.body?.spreadsheetInput || '').trim();
    const rawSheetTitle = String(req.body?.sheetTitle || '').trim();
    const rawBridgeUrl = String(req.body?.bridgeUrl || existing.bridgeUrl || '').trim();
    const rawSecret =
      String(req.body?.secret || '').trim() || existing.secret || existing.pendingSecret || '';

    const optionalSheetId = rawSheetInput ? extractSpreadsheetId(rawSheetInput) : '';
    const bridgeUrl = validateBridgeUrl(rawBridgeUrl);
    if (!rawSecret || rawSecret.length < 12) {
      return res.status(400).json({
        ok: false,
        error:
          'Bridge secret not found. Click "Copy Script" in Step 1 first so the script and server share the same secret.',
      });
    }

    const dbSnapshot = loadDb();
    const sheetTitle =
      rawSheetTitle ||
      `${dbSnapshot.settings.ORG_NAME || 'Vertex Global Services'} — Roster & Attendance Master DB`;

    // Ask the Apps Script Web App URL to auto-create (or open) the Master Google Sheet & 12 tabs
    const boot = await bootstrapGoogleSheetFromUrl({
      bridgeUrl,
      secret: rawSecret,
      sheetTitle,
      spreadsheetId: optionalSheetId,
    });

    const now = nowIso();
    const stored = loadStoredSheetConfig();
    saveStoredSheetConfig({
      ...stored,
      spreadsheetId: boot.spreadsheetId,
      bridgeUrl,
      secret: rawSecret,
      pendingSecret: '',
      autoSync: true,
      spreadsheetName: boot.spreadsheetName,
      lockedBy: `${auth.user.name} (${auth.user.empId})`,
      lockedAt: now,
      lastStatus: 'SYNCED',
      lastError: '',
      tabCounts: boot.tabCounts,
    });

    // Permanently hardcode into server-side .env & runtime process.env
    persistHardcodedSheetToEnv({
      spreadsheetId: boot.spreadsheetId,
      bridgeUrl,
      secret: rawSecret,
    });

    let syncSummary = boot.createdNew
      ? `Created new Master Google Sheet "${boot.spreadsheetName}" with automatic two-way sync enabled.`
      : `Connected & permanently hardcoded Master Google Sheet "${boot.spreadsheetName}" with automatic two-way sync enabled.`;

    let pulledExisting = false;
    if (boot.hasSnapshot && !boot.createdNew) {
      const pulled = await pullDbFromGoogleSheet();
      pulledExisting = !pulled.empty;
      markCloudHydrated();
      syncSummary = `Hardcoded "${boot.spreadsheetName}" and auto-pulled centralized data (${pulled.usersCount} users, ${pulled.rostersCount} rosters). Automatic two-way sync is active.`;
    } else {
      const pushed = await pushDbToGoogleSheet(loadDb(), { allowBeforeHydration: true });
      markCloudHydrated();
      syncSummary = boot.createdNew
        ? `Created Master Google Sheet "${pushed.spreadsheetName}", built all 12 database tabs, and enabled automatic two-way sync for all users.`
        : `Connected "${pushed.spreadsheetName}", seeded all 12 database tabs, and enabled automatic two-way sync for all users.`;
    }

    startAutoPullLoop();

    await withLock(() => {
      const db = loadDb();
      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'CONFIGURE_GOOGLE_SHEET_DB',
        'System',
        boot.spreadsheetId,
        `${boot.createdNew ? 'Auto-created and permanently hardcoded' : 'Connected and permanently hardcoded'} centralized Google Sheet "${boot.spreadsheetName}" (${boot.spreadsheetId}), automatic two-way sync active.`,
      );
      saveDb(db);
    });
    await flushPendingSheetSyncNow();

    const envSnippet = [
      `GOOGLE_SHEET_ID="${boot.spreadsheetId}"`,
      `GOOGLE_SHEET_BRIDGE_URL="${bridgeUrl}"`,
      `GOOGLE_SHEET_BRIDGE_SECRET="${rawSecret}"`,
    ].join('\n');

    return res.json({
      ok: true,
      data: {
        createdNew: boot.createdNew,
        pulledExisting,
        spreadsheetId: boot.spreadsheetId,
        spreadsheetName: boot.spreadsheetName,
        spreadsheetUrl: boot.spreadsheetUrl,
        status: getSheetDbStatus(),
        message: syncSummary,
        hasExistingSnapshot: boot.hasSnapshot,
        envSnippet,
      },
    });
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to initialize centralized Google Sheet.',
    });
  }
}

app.post('/api/sheet-db/init-from-url', handleInitOrConnectSheetDb);
app.post('/api/sheet-db/config', handleInitOrConnectSheetDb);

app.post('/api/sheet-db/test', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  try {
    const result = await testGoogleSheetConnection();
    return res.json({
      ok: true,
      data: {
        ...result,
        status: getSheetDbStatus(),
      },
    });
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Google Sheet connection test failed.',
    });
  }
});

app.delete('/api/sheet-db/config', async (req, res) => {
  const auth = requireAuth(req, res, ['SUPER_ADMIN']);
  if (!auth) return;

  const effective = getEffectiveSheetDbConfig();
  resetCloudSyncState();
  clearHardcodedSheetFromEnv();

  saveStoredSheetConfig({
    spreadsheetId: '',
    bridgeUrl: '',
    secret: '',
    pendingSecret: '',
    autoSync: true,
    spreadsheetName: '',
    lockedBy: '',
    lockedAt: '',
    lastPushAt: '',
    lastPullAt: '',
    lastKnownSheetUpdatedAt: '',
    lastStatus: 'IDLE',
    lastError: '',
    tabCounts: {},
  });

  await withLock(() => {
    const db = loadDb();
    appendAudit(
      db,
      auth.user.empId,
      auth.user.role,
      'DISCONNECT_GOOGLE_SHEET_DB',
      'System',
      effective.spreadsheetId || 'SHEET',
      'Cleared centralized Google Sheet database hardcode binding.',
    );
    saveDb(db, { skipSheetSync: true });
  });

  return res.json({ ok: true, data: getSheetDbStatus() });
});

// ---------------------------------------------------------------------------
// 6a-2. Super Admin–Only Full-Fledged Live Demo Mode (100% Isolated from Production & Google Sheet)
// ---------------------------------------------------------------------------

app.get('/api/demo/accounts', (req, res) => {
  const gate = requireSuperAdminOrDemoOrigin(req, res);
  if (!gate) return;
  return res.json({ ok: true, data: getDemoAccountsOverview() });
});

app.post('/api/demo/impersonate', (req, res) => {
  const gate = requireSuperAdminOrDemoOrigin(req, res);
  if (!gate) return;

  const targetEmpId = String(req.body?.empId || '').trim().toUpperCase();
  if (!targetEmpId) {
    return res.status(400).json({ ok: false, error: 'Please select a demo account to launch.' });
  }

  const demoDb = loadDemoDb();
  const demoUser = demoDb.users.find(
    (u) => u.empId.toUpperCase() === targetEmpId && u.status === 'ACTIVE',
  );
  if (!demoUser) {
    return res.status(404).json({ ok: false, error: `Demo account "${targetEmpId}" was not found.` });
  }

  const { token, expiresAt } = createDemoSession(demoUser, gate.originUser.empId);
  return res.json({
    ok: true,
    data: {
      token,
      expiresAt,
      isDemo: true,
      user: toPublicUser(demoUser),
      overview: getDemoAccountsOverview(),
    },
  });
});

app.post('/api/demo/reset', async (req, res) => {
  const gate = requireSuperAdminOrDemoOrigin(req, res);
  if (!gate) return;

  await withLock(() => {
    resetDemoDb();
    clearDemoSessionRevocations();
  });

  // If currently inside a demo session, ensure the active user still exists cleanly in the freshly reset demo DB
  const overview = getDemoAccountsOverview();
  return res.json({
    ok: true,
    data: {
      reset: true,
      inDemoContext: isInDemoContext(),
      overview,
    },
  });
});

// ---------------------------------------------------------------------------
// 6b. Daily Attendance Marking (Server-Enforced for WFM, TL, MANAGER, SUPER_ADMIN)
// ---------------------------------------------------------------------------

const ATTENDANCE_MARK_ROLES: Role[] = ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL'];

function resolveAttendanceCategory(
  status: string,
  attCodeMap: Map<string, AttendanceCodeRecord>,
): AttendanceCodeCategory | 'UNMARKED' {
  const key = String(status || '').trim().toUpperCase();
  if (!key || key === 'UNMARKED') return 'UNMARKED';
  const configured = attCodeMap.get(key);
  if (configured) return configured.category;
  // Safe fallback for historical records whose code may have been deleted
  if (key === 'PRESENT' || key === 'WFH') return 'PRESENT';
  if (key === 'LATE') return 'LATE';
  if (key === 'HALF_DAY') return 'HALF_DAY';
  if (key === 'ABSENT') return 'ABSENT';
  if (key === 'LEAVE') return 'LEAVE';
  if (key === 'WO' || key === 'COMP_OFF') return 'OFF';
  return 'PRESENT';
}

function isValidYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isValidHm(value: string): boolean {
  return value === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function canUserMarkEmployee(actor: UserRecord, target: UserRecord): boolean {
  if (actor.role === 'SUPER_ADMIN' || actor.role === 'MANAGER' || actor.role === 'WFM') {
    return true;
  }
  if (actor.role === 'TL') {
    const isDirectReport = target.tlId.toUpperCase() === actor.empId.toUpperCase();
    const isSameTeamAgent =
      Boolean(actor.team) &&
      target.team.toLowerCase() === actor.team.toLowerCase() &&
      target.role === 'AGENT';
    return isDirectReport || isSameTeamAgent;
  }
  return false;
}

function findBestRosterForDate(rosters: RosterRecord[], date: string): RosterRecord | null {
  const rank: Record<string, number> = {
    APPROVED: 4,
    PENDING_APPROVAL: 3,
    REVIEW: 2,
    DRAFT: 1,
    ARCHIVED: 0,
  };
  const covering = rosters.filter((r) => {
    if (r.status === 'ARCHIVED') return false;
    const dates = getDatesRange(r.startDate, r.days);
    return dates.includes(date);
  });
  if (covering.length === 0) return null;
  covering.sort((a, b) => (rank[b.status] || 0) - (rank[a.status] || 0) || b.startDate.localeCompare(a.startDate));
  return covering[0];
}

interface ShrinkageMetricsServer {
  scheduled: number;
  marked: number;
  unmarked: number;
  present: number;
  wfh: number;
  late: number;
  halfDay: number;
  absent: number;
  leave: number;
  adHocOff: number;
  effectivePresent: number;
  unplannedShrinkageFte: number;
  plannedShrinkageFte: number;
  totalShrinkageFte: number;
  unplannedShrinkagePct: number;
  plannedShrinkagePct: number;
  shrinkagePct: number;
  attainmentPct: number;
}

interface ShiftShrinkageRowServer extends ShrinkageMetricsServer {
  shiftCode: string;
  shiftLabel: string;
  shiftCategory: 'WORK' | 'WO' | 'LEAVE' | 'COMP_OFF' | 'UNROSTERED';
  start: string;
  end: string;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function daysBetweenInclusive(startDate: string, endDate: string): string[] {
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  const startUtc = Date.UTC(sy, sm - 1, sd);
  const endUtc = Date.UTC(ey, em - 1, ed);
  if (Number.isNaN(startUtc) || Number.isNaN(endUtc) || endUtc < startUtc) {
    return [];
  }
  const diffDays = Math.floor((endUtc - startUtc) / (24 * 60 * 60 * 1000)) + 1;
  if (diffDays > 60) {
    throw new Error('Date range cannot exceed 60 days.');
  }
  return getDatesRange(startDate, diffDays);
}

function computeShrinkageMetrics(
  workRows: Array<{ status: AttendanceStatus | 'UNMARKED' }>,
  attCodeMap: Map<string, AttendanceCodeRecord>,
): ShrinkageMetricsServer {
  const scheduled = workRows.length;
  let marked = 0;
  let present = 0;
  let wfh = 0;
  let late = 0;
  let halfDay = 0;
  let absent = 0;
  let leave = 0;
  let adHocOff = 0;

  for (const r of workRows) {
    const key = String(r.status || '').toUpperCase();
    const cat = resolveAttendanceCategory(key, attCodeMap);
    if (cat === 'UNMARKED') continue;
    marked++;
    if (cat === 'PRESENT') {
      if (key === 'WFH') wfh++;
      else present++;
    } else if (cat === 'LATE') late++;
    else if (cat === 'HALF_DAY') halfDay++;
    else if (cat === 'ABSENT') absent++;
    else if (cat === 'LEAVE') leave++;
    else if (cat === 'OFF') adHocOff++;
  }

  const unmarked = scheduled - marked;
  const effectivePresent = round1(present + wfh + late + halfDay * 0.5);
  const unplannedShrinkageFte = round1(absent + halfDay * 0.5);
  const plannedShrinkageFte = round1(leave + adHocOff);
  const totalShrinkageFte = round1(unplannedShrinkageFte + plannedShrinkageFte);

  const unplannedShrinkagePct = scheduled > 0 ? round1((unplannedShrinkageFte / scheduled) * 100) : 0;
  const plannedShrinkagePct = scheduled > 0 ? round1((plannedShrinkageFte / scheduled) * 100) : 0;
  const shrinkagePct = scheduled > 0 ? round1((totalShrinkageFte / scheduled) * 100) : 0;
  const attainmentPct = scheduled > 0 ? round1((effectivePresent / scheduled) * 100) : 0;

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
    unplannedShrinkagePct,
    plannedShrinkagePct,
    shrinkagePct,
    attainmentPct,
  };
}

function isShrinkageEligibleRow(
  row: {
    rosterShiftCategory: 'WORK' | 'WO' | 'LEAVE' | 'COMP_OFF' | '';
    status: AttendanceStatus | 'UNMARKED';
  },
  attCodeMap: Map<string, AttendanceCodeRecord>,
): boolean {
  if (row.rosterShiftCategory === 'WORK') return true;
  if (row.rosterShiftCategory === '') {
    return resolveAttendanceCategory(row.status, attCodeMap) !== 'OFF';
  }
  return false;
}

function buildShiftShrinkageRows(
  rows: Array<{
    rosterShift: string;
    rosterShiftLabel: string;
    rosterShiftCategory: 'WORK' | 'WO' | 'LEAVE' | 'COMP_OFF' | '';
    status: AttendanceStatus | 'UNMARKED';
  }>,
  codeMap: Map<string, { code: string; label: string; type: 'WORK' | 'WO' | 'LEAVE' | 'COMP_OFF'; start: string; end: string }>,
  attCodeMap: Map<string, AttendanceCodeRecord>,
): ShiftShrinkageRowServer[] {
  const workRows = rows.filter((r) => isShrinkageEligibleRow(r, attCodeMap));
  const grouped = new Map<string, typeof workRows>();

  for (const r of workRows) {
    const key = r.rosterShift ? r.rosterShift.toUpperCase() : 'UNROSTERED';
    const list = grouped.get(key);
    if (list) list.push(r);
    else grouped.set(key, [r]);
  }

  const out: ShiftShrinkageRowServer[] = [];
  for (const [key, list] of grouped.entries()) {
    const meta = key === 'UNROSTERED' ? undefined : codeMap.get(key);
    const metrics = computeShrinkageMetrics(list, attCodeMap);
    out.push({
      shiftCode: key === 'UNROSTERED' ? 'UNROSTERED' : meta?.code || list[0].rosterShift,
      shiftLabel: key === 'UNROSTERED' ? 'Unrostered' : meta?.label || list[0].rosterShiftLabel || 'Custom Shift',
      shiftCategory: key === 'UNROSTERED' ? 'UNROSTERED' : meta?.type || 'WORK',
      start: meta?.start || '',
      end: meta?.end || '',
      ...metrics,
    });
  }

  out.sort((a, b) => {
    if (a.shiftCode === 'UNROSTERED') return 1;
    if (b.shiftCode === 'UNROSTERED') return -1;
    return (a.start || a.shiftCode).localeCompare(b.start || b.shiftCode);
  });

  return out;
}

type StaffCategory = 'CDO' | 'OPS_SUPPORT';
type StaffCategoryFilter = 'ALL' | StaffCategory;

function getStaffCategory(role: Role): StaffCategory {
  return role === 'AGENT' ? 'CDO' : 'OPS_SUPPORT';
}

function getStaffCategoryLabel(cat: StaffCategory): string {
  return cat === 'CDO' ? 'Customer Delight Officers' : 'Ops Support';
}

function normalizeStaffCategoryFilter(raw: unknown): StaffCategoryFilter {
  const val = String(raw || '')
    .trim()
    .toUpperCase();
  if (val === 'CDO') return 'CDO';
  if (val === 'OPS_SUPPORT' || val === 'OPS') return 'OPS_SUPPORT';
  return 'ALL';
}

function normalizeShrinkageCategory(raw: unknown): StaffCategory {
  const val = String(raw || '')
    .trim()
    .toUpperCase();
  return val === 'OPS_SUPPORT' || val === 'OPS' ? 'OPS_SUPPORT' : 'CDO';
}

function buildShiftMapForDate(
  db: ReturnType<typeof loadDb>,
  date: string,
  includeDrafts = true,
): Map<string, string> {
  const shiftMap = new Map<string, string>();
  const statusRank: Record<string, number> = {
    DRAFT: 1,
    REVIEW: 2,
    PENDING_APPROVAL: 3,
    APPROVED: 4,
  };
  const coveringRosters = db.rosters
    .filter((r) => {
      if (r.status === 'ARCHIVED') return false;
      if (!includeDrafts && r.status === 'DRAFT') return false;
      return getDatesRange(r.startDate, r.days).includes(date);
    })
    .sort(
      (a, b) =>
        (statusRank[a.status] || 0) - (statusRank[b.status] || 0) ||
        a.startDate.localeCompare(b.startDate),
    );
  for (const r of coveringRosters) {
    for (const s of db.rosterShifts) {
      if (s.rosterId === r.rosterId && s.date === date) {
        shiftMap.set(s.empId.toUpperCase(), s.shift);
      }
    }
  }
  return shiftMap;
}

function buildAttendanceRows(
  db: ReturnType<typeof loadDb>,
  actor: UserRecord,
  date: string,
  teamFilter: string,
  shiftFilter = '',
  tlFilter = '',
  categoryFilter: StaffCategoryFilter = 'ALL',
) {
  const isViewOnlyOthers = actor.role === 'OTHERS';
  const activeRoster = findBestRosterForDate(db.rosters, date);
  const includeDrafts = !(actor.role === 'AGENT' || actor.role === 'SUPPORT_STAFF' || isViewOnlyOthers);
  const shiftMap = buildShiftMapForDate(db, date, includeDrafts);

  const codeMap = new Map(db.shiftCodes.map((c) => [c.code.toUpperCase(), c]));
  const userNameMap = new Map(db.users.map((u) => [u.empId.toUpperCase(), u.name]));
  const tlUsersById = new Map(
    db.users.filter((u) => u.role === 'TL').map((u) => [u.empId.toUpperCase(), u]),
  );
  const attMap = new Map<string, AttendanceRecord>();
  for (const a of db.attendance) {
    if (a.date === date) {
      attMap.set(a.empId.toUpperCase(), a);
    }
  }

  const allActiveStaff = db.users.filter((u) => {
    if (u.status !== 'ACTIVE') return false;
    if (actor.role === 'AGENT' || actor.role === 'SUPPORT_STAFF') {
      return u.empId.toUpperCase() === actor.empId.toUpperCase();
    }
    if (isViewOnlyOthers) {
      // Strictly Agents and Team Leads ONLY
      return u.role === 'AGENT' || u.role === 'TL';
    }
    return (
      u.role === 'AGENT' ||
      u.role === 'TL' ||
      u.role === 'SUPPORT_STAFF' ||
      u.role === 'WFM' ||
      u.role === 'MANAGER' ||
      shiftMap.has(u.empId.toUpperCase())
    );
  });

  const teams = Array.from(new Set(allActiveStaff.map((u) => u.team).filter(Boolean))).sort();

  // Reporting TLs available for filtering (strictly actual Team Leads)
  const tlDirectoryMap = new Map<string, { empId: string; name: string; team: string }>();
  for (const u of allActiveStaff) {
    if (u.role === 'TL') {
      tlDirectoryMap.set(u.empId.toUpperCase(), { empId: u.empId, name: u.name, team: u.team });
    }
    if (u.tlId) {
      const tlRec = tlUsersById.get(u.tlId.toUpperCase());
      if (tlRec) {
        tlDirectoryMap.set(tlRec.empId.toUpperCase(), {
          empId: tlRec.empId,
          name: tlRec.name,
          team: tlRec.team,
        });
      }
    }
  }
  const tls = Array.from(tlDirectoryMap.values()).sort((a, b) => a.name.localeCompare(b.name));

  const normTlFilter = tlFilter.trim().toUpperCase();

  const allCategoryRows = allActiveStaff
    .filter((u) => !teamFilter || u.team === teamFilter)
    .filter((u) => {
      if (!normTlFilter) return true;
      return (
        u.tlId.toUpperCase() === normTlFilter ||
        (u.role === 'TL' && u.empId.toUpperCase() === normTlFilter)
      );
    })
    .map((u) => {
      const idKey = u.empId.toUpperCase();
      const rec = attMap.get(idKey);
      const schedShift = shiftMap.get(idKey) || rec?.rosterShift || '';
      const shiftMeta = schedShift ? codeMap.get(schedShift.toUpperCase()) : undefined;
      const isOwnTeam =
        actor.role === 'TL' &&
        (u.tlId.toUpperCase() === actor.empId.toUpperCase() ||
          (Boolean(actor.team) && u.team.toLowerCase() === actor.team.toLowerCase()));
      const reportingTlRec = u.tlId ? tlUsersById.get(u.tlId.toUpperCase()) : undefined;
      const safeTlId = isViewOnlyOthers ? (reportingTlRec ? reportingTlRec.empId : '') : u.tlId;
      const safeTlName = reportingTlRec
        ? reportingTlRec.name
        : !isViewOnlyOthers && u.tlId
          ? userNameMap.get(u.tlId.toUpperCase()) || ''
          : '';
      const staffCategory = getStaffCategory(u.role);
      const staffCategoryLabel = getStaffCategoryLabel(staffCategory);

      return {
        empId: u.empId,
        name: u.name,
        email: u.email,
        role: u.role,
        staffCategory,
        staffCategoryLabel,
        designation: u.designation || getDefaultDesignationForRole(u.role),
        team: u.team,
        tlId: safeTlId,
        tlName: safeTlName,
        isOwnTeam,
        canMark: canUserMarkEmployee(actor, u),
        rosterShift: schedShift,
        rosterShiftLabel: shiftMeta?.label || (schedShift ? 'Custom Shift' : 'Not Rostered'),
        rosterShiftCategory: (shiftMeta?.type || (schedShift ? 'WORK' : '')) as
          | 'WORK'
          | 'WO'
          | 'LEAVE'
          | 'COMP_OFF'
          | '',
        status: (rec?.status || 'UNMARKED') as AttendanceStatus | 'UNMARKED',
        checkIn: rec?.checkIn || '',
        checkOut: rec?.checkOut || '',
        note: rec?.note || '',
        markedBy: isViewOnlyOthers ? '' : rec?.markedBy || '',
        markedByName: isViewOnlyOthers
          ? ''
          : rec?.markedBy
            ? userNameMap.get(rec.markedBy.toUpperCase()) || rec.markedBy
            : '',
        markedByRole: isViewOnlyOthers ? '' : rec?.markedByRole || '',
        markedAt: rec?.markedAt || '',
      };
    })
    .sort((a, b) => {
      if (actor.role === 'TL' && a.isOwnTeam !== b.isOwnTeam) {
        return a.isOwnTeam ? -1 : 1;
      }
      return a.team.localeCompare(b.team) || a.name.localeCompare(b.name);
    });

  const categoryCounts = {
    all: allCategoryRows.length,
    cdo: allCategoryRows.filter((r) => r.staffCategory === 'CDO').length,
    opsSupport: allCategoryRows.filter((r) => r.staffCategory === 'OPS_SUPPORT').length,
  };

  const teamRows =
    categoryFilter === 'ALL'
      ? allCategoryRows
      : allCategoryRows.filter((r) => r.staffCategory === categoryFilter);

  // Distinct scheduled shifts present for the selected date/team/TL/category
  const shiftCountMap = new Map<
    string,
    { code: string; label: string; category: 'WORK' | 'WO' | 'LEAVE' | 'COMP_OFF' | 'UNROSTERED'; count: number; start: string }
  >();
  for (const r of teamRows) {
    const codeKey = r.rosterShift ? r.rosterShift.toUpperCase() : 'UNROSTERED';
    const existing = shiftCountMap.get(codeKey);
    if (existing) {
      existing.count++;
    } else {
      const meta = codeKey === 'UNROSTERED' ? undefined : codeMap.get(codeKey);
      shiftCountMap.set(codeKey, {
        code: codeKey === 'UNROSTERED' ? 'UNROSTERED' : meta?.code || r.rosterShift,
        label: codeKey === 'UNROSTERED' ? 'Unrostered' : meta?.label || r.rosterShiftLabel,
        category: codeKey === 'UNROSTERED' ? 'UNROSTERED' : meta?.type || 'WORK',
        count: 1,
        start: meta?.start || '',
      });
    }
  }
  const catRank: Record<string, number> = { WORK: 0, LEAVE: 1, COMP_OFF: 2, WO: 3, UNROSTERED: 4 };
  const shifts = Array.from(shiftCountMap.values())
    .sort((a, b) => {
      const diff = (catRank[a.category] ?? 9) - (catRank[b.category] ?? 9);
      if (diff !== 0) return diff;
      return (a.start || a.code).localeCompare(b.start || b.code);
    })
    .map(({ code, label, category, count }) => ({ code, label, category, count }));

  const normShiftFilter = shiftFilter.trim().toUpperCase();
  const rows = normShiftFilter
    ? teamRows.filter((r) => {
        const key = r.rosterShift ? r.rosterShift.toUpperCase() : 'UNROSTERED';
        return key === normShiftFilter;
      })
    : teamRows;

  const attCodeMap = new Map(db.attendanceCodes.map((c) => [c.code.toUpperCase(), c]));
  const summary = {
    total: rows.length,
    marked: rows.filter((r) => r.status !== 'UNMARKED').length,
    unmarked: rows.filter((r) => r.status === 'UNMARKED').length,
    present: rows.filter(
      (r) => resolveAttendanceCategory(r.status, attCodeMap) === 'PRESENT' && r.status.toUpperCase() !== 'WFH',
    ).length,
    wfh: rows.filter((r) => r.status.toUpperCase() === 'WFH').length,
    late: rows.filter((r) => resolveAttendanceCategory(r.status, attCodeMap) === 'LATE').length,
    halfDay: rows.filter((r) => resolveAttendanceCategory(r.status, attCodeMap) === 'HALF_DAY').length,
    absent: rows.filter((r) => resolveAttendanceCategory(r.status, attCodeMap) === 'ABSENT').length,
    leave: rows.filter((r) => resolveAttendanceCategory(r.status, attCodeMap) === 'LEAVE').length,
    wo: rows.filter(
      (r) => resolveAttendanceCategory(r.status, attCodeMap) === 'OFF' && r.status.toUpperCase() !== 'COMP_OFF',
    ).length,
    compOff: rows.filter((r) => r.status.toUpperCase() === 'COMP_OFF').length,
  };

  const workRows = rows.filter((r) => isShrinkageEligibleRow(r, attCodeMap));
  const dayShrinkage = computeShrinkageMetrics(workRows, attCodeMap);
  const shiftShrinkage = buildShiftShrinkageRows(rows, codeMap, attCodeMap);

  return {
    activeRoster,
    teams,
    tls,
    shifts,
    rows,
    summary,
    dayShrinkage,
    shiftShrinkage,
    categoryCounts,
  };
}

app.get('/api/attendance', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  const db = loadDb();
  const tz = db.settings.TIMEZONE || 'Asia/Kolkata';
  const today = formatDateInTz(new Date(), tz);
  const rawDate = String(req.query.date || today).trim();
  if (!isValidYmd(rawDate)) {
    res.status(400).json({ ok: false, error: 'Invalid date format. Expected YYYY-MM-DD.' });
    return;
  }

  const isSelfOnly = auth.user.role === 'AGENT' || auth.user.role === 'SUPPORT_STAFF';
  const teamFilter = isSelfOnly ? '' : String(req.query.team || '').trim();
  const shiftFilter = isSelfOnly ? '' : String(req.query.shift || '').trim();
  const tlFilter = isSelfOnly ? '' : String(req.query.tl || '').trim();
  const staffCategoryFilter: StaffCategoryFilter = isSelfOnly
    ? 'ALL'
    : normalizeStaffCategoryFilter(req.query.category);

  const {
    activeRoster,
    teams,
    tls,
    shifts,
    rows,
    summary,
    dayShrinkage,
    shiftShrinkage,
    categoryCounts,
  } = buildAttendanceRows(
    db,
    auth.user,
    rawDate,
    teamFilter,
    shiftFilter,
    tlFilter,
    staffCategoryFilter,
  );

  res.json({
    ok: true,
    data: {
      date: rawDate,
      today,
      timezone: tz,
      rosterTitle: activeRoster?.title || '',
      rosterStatus: activeRoster?.status || '',
      canMarkAny: ATTENDANCE_MARK_ROLES.includes(auth.user.role),
      canExport: ATTENDANCE_MARK_ROLES.includes(auth.user.role),
      staffCategoryFilter,
      categoryCounts,
      teams,
      tls,
      shifts,
      attendanceCodes: getAttendanceCodesCached(),
      summary,
      dayShrinkage,
      shiftShrinkage,
      rows,
    },
  });
});

app.post('/api/attendance/mark', async (req, res) => {
  const auth = requireAuth(req, res, ATTENDANCE_MARK_ROLES);
  if (!auth) return;

  try {
    const body = req.body || {};
    const date = String(body.date || '').trim();
    const empId = String(body.empId || '').trim();
    const status = String(body.status || '').trim().toUpperCase() as AttendanceStatus;
    const checkIn = String(body.checkIn || '').trim();
    const checkOut = String(body.checkOut || '').trim();
    const note = String(body.note || '').trim().slice(0, 300);

    if (!isValidYmd(date)) {
      res.status(400).json({ ok: false, error: 'Valid date (YYYY-MM-DD) is required.' });
      return;
    }
    if (!empId) {
      res.status(400).json({ ok: false, error: 'Employee ID is required.' });
      return;
    }
    if (!status) {
      res.status(400).json({ ok: false, error: 'Attendance status code is required.' });
      return;
    }
    if (!isValidHm(checkIn) || !isValidHm(checkOut)) {
      res.status(400).json({ ok: false, error: 'Check-in and Check-out must use HH:MM 24-hour format.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const validCodes = new Set(db.attendanceCodes.map((c) => c.code.toUpperCase()));
      if (!validCodes.has(status)) {
        throw new Error(`Invalid attendance code "${status}".`);
      }
      const target = db.users.find((u) => u.empId.toUpperCase() === empId.toUpperCase());
      if (!target || target.status !== 'ACTIVE') {
        throw new Error(`Active employee ${empId} not found.`);
      }
      if (!canUserMarkEmployee(auth.user, target)) {
        throw new Error('Permission denied: Team Leads can only mark attendance for agents in their own team.');
      }

      const shiftMap = buildShiftMapForDate(db, date, true);
      const rosterShift = shiftMap.get(target.empId.toUpperCase()) || '';

      const now = nowIso();
      const existing = db.attendance.find(
        (a) => a.date === date && a.empId.toUpperCase() === target.empId.toUpperCase(),
      );

      const previousStatus = existing?.status || 'UNMARKED';
      const record: AttendanceRecord = {
        date,
        empId: target.empId,
        status,
        checkIn,
        checkOut,
        rosterShift: rosterShift || existing?.rosterShift || '',
        note,
        markedBy: auth.user.empId,
        markedByRole: auth.user.role,
        markedAt: now,
      };

      if (existing) {
        Object.assign(existing, record);
      } else {
        db.attendance.unshift(record);
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'MARK_ATTENDANCE',
        'Attendance',
        `${date}:${target.empId}`,
        `${previousStatus} -> ${status}${checkIn ? ` (In ${checkIn}${checkOut ? `, Out ${checkOut}` : ''})` : ''}${note ? ` | ${note}` : ''}`,
      );
      saveDb(db);
      return record;
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to mark attendance.';
    res.status(msg.startsWith('Permission denied') ? 403 : 400).json({ ok: false, error: msg });
  }
});

app.post('/api/attendance/bulk-mark', async (req, res) => {
  const auth = requireAuth(req, res, ATTENDANCE_MARK_ROLES);
  if (!auth) return;

  try {
    const body = req.body || {};
    const date = String(body.date || '').trim();
    const entries = Array.isArray(body.entries) ? body.entries : [];

    if (!isValidYmd(date)) {
      res.status(400).json({ ok: false, error: 'Valid date (YYYY-MM-DD) is required.' });
      return;
    }
    if (entries.length === 0 || entries.length > 500) {
      res.status(400).json({ ok: false, error: 'Provide between 1 and 500 attendance entries.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const shiftMap = buildShiftMapForDate(db, date, true);

      const validCodes = new Set(db.attendanceCodes.map((c) => c.code.toUpperCase()));
      const now = nowIso();
      let updatedCount = 0;

      for (const raw of entries) {
        const empId = String(raw?.empId || '').trim();
        const status = String(raw?.status || '').trim().toUpperCase() as AttendanceStatus;
        const hasCheckIn = raw && Object.prototype.hasOwnProperty.call(raw, 'checkIn');
        const hasCheckOut = raw && Object.prototype.hasOwnProperty.call(raw, 'checkOut');
        const hasNote = raw && Object.prototype.hasOwnProperty.call(raw, 'note');
        const checkIn = String(raw?.checkIn || '').trim();
        const checkOut = String(raw?.checkOut || '').trim();
        const note = String(raw?.note || '').trim().slice(0, 300);

        if (!empId || !validCodes.has(status)) {
          throw new Error(`Invalid entry for "${empId || 'unknown'}" with attendance code "${status}".`);
        }
        if (!isValidHm(checkIn) || !isValidHm(checkOut)) {
          throw new Error(`Invalid check-in/out time format for ${empId}.`);
        }

        const target = db.users.find((u) => u.empId.toUpperCase() === empId.toUpperCase());
        if (!target || target.status !== 'ACTIVE') {
          throw new Error(`Active employee ${empId} not found.`);
        }
        if (!canUserMarkEmployee(auth.user, target)) {
          throw new Error(`Permission denied: you cannot mark attendance for ${target.empId} (${target.team}).`);
        }

        const existing = db.attendance.find(
          (a) => a.date === date && a.empId.toUpperCase() === target.empId.toUpperCase(),
        );
        const record: AttendanceRecord = {
          date,
          empId: target.empId,
          status,
          checkIn: hasCheckIn ? checkIn : existing?.checkIn || '',
          checkOut: hasCheckOut ? checkOut : existing?.checkOut || '',
          rosterShift: shiftMap.get(target.empId.toUpperCase()) || existing?.rosterShift || '',
          note: hasNote ? note : existing?.note || '',
          markedBy: auth.user.empId,
          markedByRole: auth.user.role,
          markedAt: now,
        };

        if (existing) {
          Object.assign(existing, record);
        } else {
          db.attendance.unshift(record);
        }
        updatedCount++;
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'BULK_MARK_ATTENDANCE',
        'Attendance',
        date,
        `Marked attendance for ${updatedCount} employee(s) on ${date}`,
      );
      saveDb(db);
      return { date, updatedCount, markedAt: now };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Bulk attendance update failed.';
    res.status(msg.startsWith('Permission denied') ? 403 : 400).json({ ok: false, error: msg });
  }
});

app.post('/api/attendance/mark-shift', async (req, res) => {
  const auth = requireAuth(req, res, ATTENDANCE_MARK_ROLES);
  if (!auth) return;

  try {
    const body = req.body || {};
    const date = String(body.date || '').trim();
    const shiftCode = String(body.shiftCode || '').trim().toUpperCase();
    const status = String(body.status || '').trim().toUpperCase() as AttendanceStatus;
    const teamFilter = String(body.team || '').trim();
    const tlFilter = String(body.tl || '').trim();
    const categoryFilter = normalizeStaffCategoryFilter(body.category);
    const onlyUnmarked = body.onlyUnmarked !== false;
    const checkIn = String(body.checkIn || '').trim();
    const note = String(body.note || '').trim().slice(0, 300);

    if (!isValidYmd(date)) {
      res.status(400).json({ ok: false, error: 'Valid date (YYYY-MM-DD) is required.' });
      return;
    }
    if (!shiftCode) {
      res.status(400).json({ ok: false, error: 'Shift code is required.' });
      return;
    }
    if (!status) {
      res.status(400).json({ ok: false, error: 'Attendance status code is required.' });
      return;
    }
    if (!isValidHm(checkIn)) {
      res.status(400).json({ ok: false, error: 'Check-in must use HH:MM 24-hour format.' });
      return;
    }

    const result = await withLock(() => {
      const db = loadDb();
      const validCodes = new Set(db.attendanceCodes.map((c) => c.code.toUpperCase()));
      if (!validCodes.has(status)) {
        throw new Error(`Invalid attendance code "${status}".`);
      }
      const { rows } = buildAttendanceRows(
        db,
        auth.user,
        date,
        teamFilter,
        shiftCode,
        tlFilter,
        categoryFilter,
      );
      const targets = rows.filter((r) => r.canMark && (!onlyUnmarked || r.status === 'UNMARKED'));

      if (targets.length === 0) {
        return { date, shiftCode, updatedCount: 0, skippedCount: rows.length };
      }

      const now = nowIso();
      let updatedCount = 0;

      for (const row of targets) {
        const existing = db.attendance.find(
          (a) => a.date === date && a.empId.toUpperCase() === row.empId.toUpperCase(),
        );
        const record: AttendanceRecord = {
          date,
          empId: row.empId,
          status,
          checkIn: checkIn || existing?.checkIn || '',
          checkOut: existing?.checkOut || '',
          rosterShift: row.rosterShift || existing?.rosterShift || '',
          note: note !== '' ? note : existing?.note || '',
          markedBy: auth.user.empId,
          markedByRole: auth.user.role,
          markedAt: now,
        };

        if (existing) {
          Object.assign(existing, record);
        } else {
          db.attendance.unshift(record);
        }
        updatedCount++;
      }

      appendAudit(
        db,
        auth.user.empId,
        auth.user.role,
        'MARK_SHIFT_ATTENDANCE',
        'Attendance',
        `${date}:${shiftCode}`,
        `Marked ${updatedCount} employee(s) in shift ${shiftCode} as ${status}${onlyUnmarked ? ' (unmarked only)' : ' (all in shift)'}${categoryFilter !== 'ALL' ? ` [${getStaffCategoryLabel(categoryFilter)}]` : ''}${teamFilter ? ` [Team: ${teamFilter}]` : ''}`,
      );
      saveDb(db);
      return { date, shiftCode, updatedCount, skippedCount: rows.length - updatedCount };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Shift-wise attendance update failed.';
    res.status(msg.startsWith('Permission denied') ? 403 : 400).json({ ok: false, error: msg });
  }
});

function buildShrinkageReport(
  db: ReturnType<typeof loadDb>,
  actor: UserRecord,
  startDate: string,
  endDate: string,
  teamFilter: string,
  shiftFilter: string,
  staffCategory: StaffCategory = 'CDO',
) {
  const dates = daysBetweenInclusive(startDate, endDate);
  const codeMap = new Map(db.shiftCodes.map((c) => [c.code.toUpperCase(), c]));
  const attCodeMap = new Map(db.attendanceCodes.map((c) => [c.code.toUpperCase(), c]));

  const allTeamsSet = new Set<string>();
  const allShiftsMap = new Map<string, { code: string; label: string; category: 'WORK' | 'WO' | 'LEAVE' | 'COMP_OFF' | 'UNROSTERED'; start: string }>();
  const allWorkRowsAcrossDays: Array<{
    rosterShift: string;
    rosterShiftLabel: string;
    rosterShiftCategory: 'WORK' | 'WO' | 'LEAVE' | 'COMP_OFF' | '';
    status: AttendanceStatus | 'UNMARKED';
  }> = [];

  const byDay = dates.map((date) => {
    const { activeRoster, teams, shifts, rows } = buildAttendanceRows(
      db,
      actor,
      date,
      teamFilter,
      shiftFilter,
      '',
      staffCategory,
    );
    for (const t of teams) allTeamsSet.add(t);
    for (const sh of shifts) {
      if (sh.category === 'WORK' || sh.category === 'UNROSTERED') {
        const key = sh.code.toUpperCase();
        if (!allShiftsMap.has(key)) {
          const meta = codeMap.get(key);
          allShiftsMap.set(key, {
            code: sh.code,
            label: sh.label,
            category: sh.category,
            start: meta?.start || '',
          });
        }
      }
    }

    const workRows = rows.filter((r) => isShrinkageEligibleRow(r, attCodeMap));
    for (const wr of workRows) {
      allWorkRowsAcrossDays.push(wr);
    }

    const metrics = computeShrinkageMetrics(workRows, attCodeMap);
    const dayShiftBreakdown = buildShiftShrinkageRows(rows, codeMap, attCodeMap);
    const rosteredWo = rows.filter((r) => r.rosterShiftCategory === 'WO').length;
    const rosteredCompOff = rows.filter((r) => r.rosterShiftCategory === 'COMP_OFF').length;
    const rosteredLeave = rows.filter((r) => r.rosterShiftCategory === 'LEAVE').length;

    return {
      date,
      rosterTitle: activeRoster?.title || '',
      rosteredWo,
      rosteredCompOff,
      rosteredLeave,
      shifts: dayShiftBreakdown,
      ...metrics,
    };
  });

  const overall = computeShrinkageMetrics(allWorkRowsAcrossDays, attCodeMap);
  const byShift = buildShiftShrinkageRows(allWorkRowsAcrossDays, codeMap, attCodeMap);

  const shiftsList = Array.from(allShiftsMap.values())
    .sort((a, b) => {
      if (a.code === 'UNROSTERED') return 1;
      if (b.code === 'UNROSTERED') return -1;
      return (a.start || a.code).localeCompare(b.start || b.code);
    })
    .map(({ code, label, category }) => ({ code, label, category }));

  return {
    staffCategory,
    staffCategoryLabel: getStaffCategoryLabel(staffCategory),
    daysCount: dates.length,
    teams: Array.from(allTeamsSet).sort(),
    shifts: shiftsList,
    overall,
    byShift,
    byDay,
  };
}

app.get('/api/attendance/shrinkage', (req, res) => {
  const auth = requireAuth(req, res, ATTENDANCE_MARK_ROLES);
  if (!auth) return;

  try {
    const db = loadDb();
    const tz = db.settings.TIMEZONE || 'Asia/Kolkata';
    const today = formatDateInTz(new Date(), tz);
    const rawEnd = String(req.query.endDate || today).trim();
    const rawStart = String(req.query.startDate || addDaysYmd(rawEnd, -6)).trim();

    if (!isValidYmd(rawStart) || !isValidYmd(rawEnd)) {
      res.status(400).json({ ok: false, error: 'startDate and endDate must use YYYY-MM-DD format.' });
      return;
    }
    if (rawStart > rawEnd) {
      res.status(400).json({ ok: false, error: 'Start date cannot be after end date.' });
      return;
    }

    const teamFilter = String(req.query.team || '').trim();
    const shiftFilter = String(req.query.shift || '').trim();
    const staffCategory = normalizeShrinkageCategory(req.query.category);
    const report = buildShrinkageReport(
      db,
      auth.user,
      rawStart,
      rawEnd,
      teamFilter,
      shiftFilter,
      staffCategory,
    );

    res.json({
      ok: true,
      data: {
        startDate: rawStart,
        endDate: rawEnd,
        today,
        timezone: tz,
        ...report,
      },
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to load shrinkage report.' });
  }
});

app.get('/api/attendance/shrinkage/export', (req, res) => {
  const auth = requireAuth(req, res, ATTENDANCE_MARK_ROLES);
  if (!auth) return;

  try {
    const db = loadDb();
    const tz = db.settings.TIMEZONE || 'Asia/Kolkata';
    const today = formatDateInTz(new Date(), tz);
    const rawEnd = String(req.query.endDate || today).trim();
    const rawStart = String(req.query.startDate || addDaysYmd(rawEnd, -6)).trim();

    if (!isValidYmd(rawStart) || !isValidYmd(rawEnd)) {
      res.status(400).json({ ok: false, error: 'startDate and endDate must use YYYY-MM-DD format.' });
      return;
    }
    if (rawStart > rawEnd) {
      res.status(400).json({ ok: false, error: 'Start date cannot be after end date.' });
      return;
    }

    const teamFilter = String(req.query.team || '').trim();
    const shiftFilter = String(req.query.shift || '').trim();
    const staffCategory = normalizeShrinkageCategory(req.query.category);
    const report = buildShrinkageReport(
      db,
      auth.user,
      rawStart,
      rawEnd,
      teamFilter,
      shiftFilter,
      staffCategory,
    );

    const lines: string[] = [];
    lines.push(['CATEGORY', 'SECTION', 'DATE_OR_SHIFT', 'LABEL', 'SCHEDULED', 'MARKED', 'UNMARKED', 'PRESENT', 'WFH', 'LATE', 'HALF_DAY', 'ABSENT', 'LEAVE', 'ADHOC_OFF', 'EFFECTIVE_PRESENT', 'UNPLANNED_SHRINKAGE_PCT', 'PLANNED_SHRINKAGE_PCT', 'TOTAL_SHRINKAGE_PCT', 'ATTAINMENT_PCT'].map(csvEscape).join(','));

    for (const s of report.byShift) {
      lines.push(
        [
          report.staffCategoryLabel,
          'SHIFT_WISE',
          s.shiftCode,
          s.shiftLabel,
          s.scheduled,
          s.marked,
          s.unmarked,
          s.present,
          s.wfh,
          s.late,
          s.halfDay,
          s.absent,
          s.leave,
          s.adHocOff,
          s.effectivePresent,
          `${s.unplannedShrinkagePct}%`,
          `${s.plannedShrinkagePct}%`,
          `${s.shrinkagePct}%`,
          `${s.attainmentPct}%`,
        ]
          .map(csvEscape)
          .join(','),
      );
    }

    for (const d of report.byDay) {
      lines.push(
        [
          report.staffCategoryLabel,
          'DAY_WISE',
          d.date,
          d.rosterTitle || 'All Shifts',
          d.scheduled,
          d.marked,
          d.unmarked,
          d.present,
          d.wfh,
          d.late,
          d.halfDay,
          d.absent,
          d.leave,
          d.adHocOff,
          d.effectivePresent,
          `${d.unplannedShrinkagePct}%`,
          `${d.plannedShrinkagePct}%`,
          `${d.shrinkagePct}%`,
          `${d.attainmentPct}%`,
        ]
          .map(csvEscape)
          .join(','),
      );
      for (const sh of d.shifts) {
        lines.push(
          [
            report.staffCategoryLabel,
            'DAY_SHIFT_DETAIL',
            `${d.date} | ${sh.shiftCode}`,
            sh.shiftLabel,
            sh.scheduled,
            sh.marked,
            sh.unmarked,
            sh.present,
            sh.wfh,
            sh.late,
            sh.halfDay,
            sh.absent,
            sh.leave,
            sh.adHocOff,
            sh.effectivePresent,
            `${sh.unplannedShrinkagePct}%`,
            `${sh.plannedShrinkagePct}%`,
            `${sh.shrinkagePct}%`,
            `${sh.attainmentPct}%`,
          ]
            .map(csvEscape)
            .join(','),
        );
      }
    }

    const catSlug = staffCategory === 'CDO' ? 'cdo' : 'ops-support';
    res.json({
      ok: true,
      data: {
        filename: `shrinkage-${catSlug}-${rawStart}-to-${rawEnd}${teamFilter ? `-${teamFilter.toLowerCase().replace(/\s+/g, '-')}` : ''}.csv`,
        csv: lines.join('\n'),
      },
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Shrinkage export failed.' });
  }
});

app.get('/api/attendance/export', (req, res) => {
  const auth = requireAuth(req, res, ATTENDANCE_MARK_ROLES);
  if (!auth) return;

  const db = loadDb();
  const tz = db.settings.TIMEZONE || 'Asia/Kolkata';
  const today = formatDateInTz(new Date(), tz);
  const rawDate = String(req.query.date || today).trim();
  if (!isValidYmd(rawDate)) {
    res.status(400).json({ ok: false, error: 'Invalid date format. Expected YYYY-MM-DD.' });
    return;
  }

  const teamFilter = String(req.query.team || '').trim();
  const shiftFilter = String(req.query.shift || '').trim();
  const tlFilter = String(req.query.tl || '').trim();
  const categoryFilter = normalizeStaffCategoryFilter(req.query.category);
  const { rows } = buildAttendanceRows(
    db,
    auth.user,
    rawDate,
    teamFilter,
    shiftFilter,
    tlFilter,
    categoryFilter,
  );

  const lines = [
    ['Date', 'Category', 'EmpID', 'Name', 'Team', 'Role', 'ScheduledShift', 'AttendanceStatus', 'CheckIn', 'CheckOut', 'Note', 'MarkedBy', 'MarkedAt']
      .map(csvEscape)
      .join(','),
    ...rows.map((r) =>
      [
        rawDate,
        r.staffCategoryLabel,
        r.empId,
        r.name,
        r.team,
        r.role,
        r.rosterShift || 'Unrostered',
        r.status,
        r.checkIn,
        r.checkOut,
        r.note,
        r.markedByName ? `${r.markedByName} (${r.markedBy})` : '',
        r.markedAt,
      ]
        .map(csvEscape)
        .join(','),
    ),
  ];

  const catSuffix =
    categoryFilter === 'CDO' ? '-cdo' : categoryFilter === 'OPS_SUPPORT' ? '-ops-support' : '';
  res.json({
    ok: true,
    data: {
      filename: `attendance-${rawDate}${catSuffix}${teamFilter ? `-${teamFilter.toLowerCase().replace(/\s+/g, '-')}` : ''}${shiftFilter ? `-${shiftFilter.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : ''}.csv`,
      csv: lines.join('\n'),
    },
  });
});

// ---------------------------------------------------------------------------
// 7. Serverless Hooks (Netlify Functions) & Local/Node Server Startup
// ---------------------------------------------------------------------------

const IS_SERVERLESS = Boolean(
  process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL,
);

let lastServerlessDeadlineCheckMs = 0;

export async function prepareServerlessRequest(): Promise<void> {
  await ensureServerlessSheetReady();
  const now = Date.now();
  if (now - lastServerlessDeadlineCheckMs >= 60 * 1000) {
    lastServerlessDeadlineCheckMs = now;
    try {
      enforceRosterDeadlines(loadDb());
    } catch {
      // Non-fatal
    }
  }
}

export async function finalizeServerlessRequest(method: string): Promise<void> {
  const m = String(method || '').toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) {
    try {
      await flushPendingSheetSyncNow();
    } catch {
      // Non-fatal
    }
  }
}

export { app };

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const idxPath = path.join(distDir, 'index.html');
      if (fs.existsSync(idxPath)) {
        res.sendFile(idxPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  // Run 48-hour roster auto-finalization check ONLY when hydrated (never on stale unhydrated data)
  const runSafeDeadlineSweep = () => {
    try {
      const cfg = getEffectiveSheetDbConfig();
      if (cfg.configured && !isCloudHydrated()) return;
      if (enforceRosterDeadlines(loadDb())) {
        void flushPendingSheetSyncNow();
      }
    } catch {
      // Non-fatal periodic sweep
    }
  };

  // Bind port immediately so Cloud Run / load balancer health checks never receive 502,
  // while hydrating Master Google Sheet concurrently (API middleware awaits hydration before serving traffic).
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Roster & Attendance Desk (Vertex Global Services) server listening on http://localhost:${PORT}`);
  });

  void initCentralizedGoogleSheetDb()
    .then(() => {
      runSafeDeadlineSweep();
    })
    .catch(() => {
      // Middleware enforces hydration before any API read/write
    });
  setInterval(runSafeDeadlineSweep, 60 * 1000);

  // Flush any pending cloud writes cleanly before container shutdown / republish
  const handleShutdown = async (signal: string) => {
    console.log(`[Server] Received ${signal}, flushing pending Google Sheet writes before exit...`);
    try {
      await flushPendingSheetSyncNow();
    } catch {
      // Best-effort flush on exit
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.once('SIGTERM', () => {
    void handleShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void handleShutdown('SIGINT');
  });
}

if (!IS_SERVERLESS) {
  startServer();
}
