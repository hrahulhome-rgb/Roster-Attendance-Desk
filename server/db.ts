import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'fs';
import path from 'path';
import type {
  AttendanceCodeRecord,
  AttendanceRecord,
  AuditLogRecord,
  ChangeRequestRecord,
  DatabaseSchema,
  NotificationRecord,
  PublicUser,
  Role,
  RosterRecord,
  RosterShiftRecord,
  ShiftCodeRecord,
  UserAlertEvent,
  UserAlertRecord,
  UserRecord,
} from './types.ts';

export const REVIEW_WINDOW_MS = 48 * 60 * 60 * 1000; // Strict 48 hours from tentative roster upload

export function getDefaultDesignationForRole(role: Role): string {
  switch (role) {
    case 'SUPER_ADMIN':
      return 'Head of Operations & Admin';
    case 'MANAGER':
      return 'Operations Manager';
    case 'WFM':
      return 'Workforce Planner';
    case 'TL':
      return 'Team Lead';
    case 'SUPPORT_STAFF':
      return 'Support Staff';
    case 'OTHERS':
      return 'View-Only Viewer';
    case 'AGENT':
    default:
      return 'Customer Support Executive';
  }
}

export function getDefaultAttendanceCodes(): AttendanceCodeRecord[] {
  return [
    { code: 'PRESENT', short: 'P', label: 'Present', category: 'PRESENT', colour: '#29725F', showQuick: true },
    { code: 'WFH', short: 'WFH', label: 'WFH', category: 'PRESENT', colour: '#35677B', showQuick: true },
    { code: 'LATE', short: 'LATE', label: 'Late', category: 'LATE', colour: '#B5822A', showQuick: true },
    { code: 'HALF_DAY', short: 'HD', label: 'Half Day', category: 'HALF_DAY', colour: '#A35D34', showQuick: true },
    { code: 'ABSENT', short: 'A', label: 'Absent', category: 'ABSENT', colour: '#9D4459', showQuick: true },
    { code: 'LEAVE', short: 'L', label: 'Leave', category: 'LEAVE', colour: '#B4566C', showQuick: true },
    { code: 'WO', short: 'WO', label: 'Week Off', category: 'OFF', colour: '#445751', showQuick: true },
    { code: 'COMP_OFF', short: 'CO', label: 'Comp Off', category: 'OFF', colour: '#65568A', showQuick: false },
  ];
}

export function getDefaultShiftCodes(): ShiftCodeRecord[] {
  return [
    { code: 'WO', label: 'Week Off', type: 'WO', start: '', end: '', colour: '#E2E8F0' },
    { code: 'L', label: 'Leave', type: 'LEAVE', start: '', end: '', colour: '#FEE2E2' },
    { code: 'PL', label: 'Planned Leave', type: 'LEAVE', start: '', end: '', colour: '#FFE4E6' },
    { code: 'CO', label: 'Comp Off', type: 'COMP_OFF', start: '', end: '', colour: '#FEF3C7' },
    { code: '06:00-15:00', label: 'Early Morning Shift', type: 'WORK', start: '06:00', end: '15:00', colour: '#DBEAFE' },
    { code: '07:00-16:00', label: 'Morning Shift', type: 'WORK', start: '07:00', end: '16:00', colour: '#DBEAFE' },
    { code: '09:00-18:00', label: 'General Day', type: 'WORK', start: '09:00', end: '18:00', colour: '#E0F2FE' },
    { code: '11:00-20:00', label: 'Mid-Day Shift', type: 'WORK', start: '11:00', end: '20:00', colour: '#CCFBF1' },
    { code: '14:00-23:00', label: 'Evening Shift', type: 'WORK', start: '14:00', end: '23:00', colour: '#EDE9FE' },
    { code: '17:00-02:00', label: 'Late Evening Shift', type: 'WORK', start: '17:00', end: '02:00', colour: '#E0E7FF' },
    { code: '18:30-03:30', label: 'Night Shift N', type: 'WORK', start: '18:30', end: '03:30', colour: '#334155' },
    { code: '21:00-06:00', label: 'Night Shift K', type: 'WORK', start: '21:00', end: '06:00', colour: '#1E293B' },
    { code: '22:00-07:00', label: 'Night Shift', type: 'WORK', start: '22:00', end: '07:00', colour: '#1E293B' },
  ];
}

const IS_SERVERLESS = Boolean(
  process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL,
);
const DATA_DIR = IS_SERVERLESS
  ? path.resolve('/tmp', 'roster-desk-data')
  : path.resolve(process.cwd(), 'data');
const DB_PATH = path.resolve(DATA_DIR, 'roster-desk-db.json');
const DEMO_DB_PATH = path.resolve(DATA_DIR, 'demo-sandbox-db.json');

// Isolated AsyncLocalStorage context so Live Demo Mode executes real API routes
// against demo-sandbox-db.json with ZERO reads/writes to production DB or Google Sheet.
const demoContextStorage = new AsyncLocalStorage<{ demo: boolean }>();

export function isInDemoContext(): boolean {
  return Boolean(demoContextStorage.getStore()?.demo);
}

export function runInDemoContext<T>(fn: () => T): T {
  return demoContextStorage.run({ demo: true }, fn);
}

// 5-minute TTL cache mirroring Apps Script CacheService for Users and ShiftCodes
const CACHE_TTL_MS = 5 * 60 * 1000;
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}
const memoryCache: {
  users?: CacheEntry<UserRecord[]>;
  shiftCodes?: CacheEntry<ShiftCodeRecord[]>;
  attendanceCodes?: CacheEntry<AttendanceCodeRecord[]>;
} = {};

// Async mutex lock mirroring LockService.getScriptLock() with 20s timeout
let lockChain: Promise<void> = Promise.resolve();
export async function withLock<T>(fn: () => Promise<T> | T, timeoutMs = 20000): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prev = lockChain;
  lockChain = prev.then(() => next);

  const timeoutPromise = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('Could not obtain write lock within timeout. Please retry.')), timeoutMs),
  );
  await Promise.race([prev, timeoutPromise]);
  try {
    return await fn();
  } finally {
    release();
  }
}

export function clearTableCache(table?: 'users' | 'shiftCodes' | 'attendanceCodes'): void {
  if (!table || table === 'users') delete memoryCache.users;
  if (!table || table === 'shiftCodes') delete memoryCache.shiftCodes;
  if (!table || table === 'attendanceCodes') delete memoryCache.attendanceCodes;
}

export function formatDateInTz(date: Date, timeZone = 'Asia/Kolkata'): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function getDatesRange(startDate: string, days: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < days; i++) {
    out.push(addDaysYmd(startDate, i));
  }
  return out;
}

function buildDefaultSeed(): DatabaseSchema {
  const now = nowIso();

  const shiftCodes: ShiftCodeRecord[] = getDefaultShiftCodes();

  // Production seed contains ONLY the Super Admin user.
  // All other staff are registered by Super Admin; demo accounts live in server/demoSandbox.ts.
  const saCreds = {
    salt: 'f7721be487901fdd6fc1fe682f31cc8c',
    hash: 'a73da0080799f92dc741714358295d0108807abce5f137dacff651bfe96e73c3f42c4aa33b03d9070772cb3c7d8cbcc98a41293c22fc63e2d67af167dd1d132a',
  };

  const users: UserRecord[] = [
    {
      empId: 'rahul.hajong@vertexgroupofcompanies.com',
      name: 'Rahul Hajong',
      email: 'rahul.hajong@vertexgroupofcompanies.com',
      role: 'SUPER_ADMIN',
      designation: 'Head of Operations & Admin',
      team: 'Operations HQ',
      tlId: '',
      status: 'ACTIVE',
      canFinalApprove: true,
      canUploadSupportRoster: true,
      canApproveLeavePlan: true,
      canModifyApprovedLeave: true,
      canEditApprovedRoster: true,
      passwordHash: saCreds.hash,
      salt: saCreds.salt,
      mustChangePwd: false,
      failedAttempts: 0,
      lockedUntil: '',
      createdAt: now,
      updatedAt: now,
    },
  ];

  return {
    initialized: true,
    users,
    rosters: [],
    rosterShifts: [],
    requests: [],
    leavePlans: [],
    attendance: [],
    auditLog: [],
    shiftCodes,
    attendanceCodes: getDefaultAttendanceCodes(),
    settings: {
      SUPER_ADMIN_EMAIL: 'rahul.hajong@vertexgroupofcompanies.com',
      SUPER_ADMIN_EMPID: 'rahul.hajong@vertexgroupofcompanies.com',
      AUTH_MODE: 'BOTH',
      ORG_NAME: 'Vertex Global Services',
      SEND_EMAILS: 'TRUE',
      MAX_ROSTER_DAYS: '31',
      MIN_ON_FLOOR: '6',
      TIMEZONE: 'Asia/Kolkata',
    },
    notifications: [],
    userAlerts: [],
  };
}

let cachedDb: DatabaseSchema | null = null;
let cachedDemoDb: DatabaseSchema | null = null;
let demoDbBuilder: (() => DatabaseSchema) | null = null;

export function registerDemoDbBuilder(builder: () => DatabaseSchema): void {
  demoDbBuilder = builder;
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadDemoDb(): DatabaseSchema {
  if (cachedDemoDb) return cachedDemoDb;
  ensureDataDir();
  if (fs.existsSync(DEMO_DB_PATH)) {
    try {
      const raw = fs.readFileSync(DEMO_DB_PATH, 'utf8');
      const parsed = JSON.parse(raw) as DatabaseSchema;
      if (
        parsed &&
        Array.isArray(parsed.users) &&
        parsed.users.length >= 6 &&
        parsed.users.some((u) => u.role === 'OTHERS') &&
        parsed.users.some((u) => u.role === 'SUPPORT_STAFF')
      ) {
        cachedDemoDb = parsed;
        return cachedDemoDb;
      }
    } catch {
      // Rebuild clean demo DB if file is corrupted
    }
  }
  const built = demoDbBuilder ? demoDbBuilder() : buildDefaultSeed();
  saveDemoDb(built);
  return built;
}

export function saveDemoDb(db: DatabaseSchema): void {
  ensureDataDir();
  cachedDemoDb = db;
  const tmpPath = `${DEMO_DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, DEMO_DB_PATH);
  // NEVER call dbSaveHook here — Demo DB is strictly isolated from Google Sheet sync.
}

export function resetDemoDb(): DatabaseSchema {
  const fresh = demoDbBuilder ? demoDbBuilder() : buildDefaultSeed();
  saveDemoDb(fresh);
  return fresh;
}

export function loadProductionDb(options?: { skipSheetSync?: boolean }): DatabaseSchema {
  if (cachedDb) return cachedDb;
  ensureDataDir();
  const skipSheetSync = options?.skipSheetSync ?? true;
  if (fs.existsSync(DB_PATH)) {
    try {
      const raw = fs.readFileSync(DB_PATH, 'utf8');
      const parsed = JSON.parse(raw) as DatabaseSchema;
      let migrated = false;
      if (!parsed.notifications) {
        parsed.notifications = [];
        migrated = true;
      }
      if (!parsed.userAlerts) {
        parsed.userAlerts = [];
        migrated = true;
      }
      if (!parsed.attendance) {
        parsed.attendance = [];
        migrated = true;
      }
      if (!Array.isArray(parsed.leavePlans)) {
        parsed.leavePlans = [];
        migrated = true;
      }
      if (!Array.isArray(parsed.attendanceCodes) || parsed.attendanceCodes.length === 0) {
        parsed.attendanceCodes = getDefaultAttendanceCodes();
        migrated = true;
      }
      if (!Array.isArray(parsed.shiftCodes)) {
        parsed.shiftCodes = [];
        migrated = true;
      }
      if (!parsed.shiftCodes.some((sc) => sc.code.toUpperCase() === 'PL')) {
        parsed.shiftCodes.push({
          code: 'PL',
          label: 'Planned Leave',
          type: 'LEAVE',
          start: '',
          end: '',
          colour: '#FFE4E6',
        });
        migrated = true;
      }
      if (!parsed.settings.MIN_ON_FLOOR) {
        parsed.settings.MIN_ON_FLOOR = '6';
        migrated = true;
      }

      // Backfill separate designation, normalized status & permission flags on any existing user records
      for (const u of parsed.users) {
        const normalizedStatus: 'ACTIVE' | 'INACTIVE' =
          u.role === 'SUPER_ADMIN'
            ? 'ACTIVE'
            : String(u.status || '').trim().toUpperCase() === 'INACTIVE'
              ? 'INACTIVE'
              : 'ACTIVE';
        if (u.status !== normalizedStatus) {
          u.status = normalizedStatus;
          migrated = true;
        }
        if (!u.designation || !String(u.designation).trim()) {
          u.designation = getDefaultDesignationForRole(u.role);
          migrated = true;
        }
        if (u.status === 'INACTIVE') {
          if (
            u.canFinalApprove ||
            u.canUploadSupportRoster ||
            u.canApproveLeavePlan ||
            u.canModifyApprovedLeave ||
            u.canEditApprovedRoster
          ) {
            u.canFinalApprove = false;
            u.canUploadSupportRoster = false;
            u.canApproveLeavePlan = false;
            u.canModifyApprovedLeave = false;
            u.canEditApprovedRoster = false;
            migrated = true;
          }
          continue;
        }
        if (typeof u.canFinalApprove !== 'boolean') {
          u.canFinalApprove = u.role === 'SUPER_ADMIN';
          migrated = true;
        }
        if (typeof u.canUploadSupportRoster !== 'boolean') {
          u.canUploadSupportRoster = u.role === 'SUPER_ADMIN' || u.role === 'MANAGER';
          migrated = true;
        }
        if (typeof u.canApproveLeavePlan !== 'boolean') {
          u.canApproveLeavePlan = u.role === 'SUPER_ADMIN' || u.role === 'MANAGER';
          migrated = true;
        }
        if (typeof u.canModifyApprovedLeave !== 'boolean') {
          u.canModifyApprovedLeave = u.role === 'SUPER_ADMIN';
          migrated = true;
        }
        if (typeof u.canEditApprovedRoster !== 'boolean') {
          u.canEditApprovedRoster = u.role === 'SUPER_ADMIN' || u.role === 'MANAGER';
          migrated = true;
        }
      }

      // Backfill 48-hour reviewDeadlineAt & tlConfirmations on existing rosters
      for (const r of parsed.rosters) {
        if (!r.tlConfirmations) {
          r.tlConfirmations = {};
          migrated = true;
        }
        if (!r.reviewDeadlineAt) {
          if (r.status === 'REVIEW' || r.status === 'DRAFT' || r.status === 'PENDING_APPROVAL') {
            const freshStart = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
            r.createdAt = freshStart;
            if (r.status === 'REVIEW') r.publishedAt = freshStart;
            r.reviewDeadlineAt = new Date(Date.parse(freshStart) + REVIEW_WINDOW_MS).toISOString();
          } else {
            const baseMs = Date.parse(r.createdAt) || Date.now();
            r.reviewDeadlineAt = new Date(baseMs + REVIEW_WINDOW_MS).toISOString();
          }
          migrated = true;
        }
      }

      // Migrate any legacy uninitialized or SA001 placeholder DB to the configured Super Admin
      const sa = parsed.users.find((u) => u.role === 'SUPER_ADMIN');
      const needsSuperAdminMigration =
        !parsed.initialized ||
        !sa ||
        !sa.passwordHash ||
        sa.empId.toUpperCase() === 'SA001' ||
        sa.email.toLowerCase() === 'priya.menon@rosterdesk.example';

      if (needsSuperAdminMigration) {
        const freshSeed = buildDefaultSeed();
        const freshSa = freshSeed.users.find((u) => u.role === 'SUPER_ADMIN')!;
        if (sa) {
          sa.empId = freshSa.empId;
          sa.name = freshSa.name;
          sa.email = freshSa.email;
          sa.passwordHash = freshSa.passwordHash;
          sa.salt = freshSa.salt;
          sa.mustChangePwd = false;
          sa.failedAttempts = 0;
          sa.lockedUntil = '';
          sa.updatedAt = nowIso();
        } else {
          parsed.users.unshift(freshSa);
        }

        const freshCredMap = new Map(freshSeed.users.map((u) => [u.empId.toUpperCase(), u]));
        for (const u of parsed.users) {
          if (!u.passwordHash || !u.salt) {
            const match = freshCredMap.get(u.empId.toUpperCase());
            if (match) {
              u.passwordHash = match.passwordHash;
              u.salt = match.salt;
              u.mustChangePwd = false;
            }
          }
        }

        parsed.settings.SUPER_ADMIN_EMPID = freshSa.empId;
        parsed.settings.SUPER_ADMIN_EMAIL = freshSa.email;
        parsed.settings.ORG_NAME = 'Vertex Global Services';
        parsed.initialized = true;
        saveDb(parsed, { skipSheetSync: true });
        return parsed;
      }

      // Migrate legacy default ORG_NAME to Vertex Global Services
      if (
        !parsed.settings.ORG_NAME ||
        parsed.settings.ORG_NAME === 'Apex Support Operations' ||
        parsed.settings.ORG_NAME === 'Vertex Group Operations' ||
        parsed.settings.ORG_NAME === 'Roster Desk'
      ) {
        parsed.settings.ORG_NAME = 'Vertex Global Services';
        migrated = true;
      }

      if (migrated) {
        saveDb(parsed, { skipSheetSync });
      }

      cachedDb = parsed;
      return cachedDb;
    } catch {
      // Fallback to fresh seed if corrupted
    }
  }
  cachedDb = buildDefaultSeed();
  // Never trigger cloud push when creating a local fallback seed on an empty/republished container
  saveDb(cachedDb, { skipSheetSync: true });
  return cachedDb;
}

export function loadDb(): DatabaseSchema {
  if (isInDemoContext()) {
    return loadDemoDb();
  }
  return loadProductionDb();
}

type DbSaveHook = (db: DatabaseSchema) => void;
let dbSaveHook: DbSaveHook | null = null;

export function registerDbSaveHook(hook: DbSaveHook): void {
  dbSaveHook = hook;
}

export function saveDb(db: DatabaseSchema, options?: { skipSheetSync?: boolean }): void {
  if (isInDemoContext()) {
    saveDemoDb(db);
    return;
  }
  ensureDataDir();
  cachedDb = db;
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_PATH);
  if (!options?.skipSheetSync && dbSaveHook) {
    dbSaveHook(db);
  }
}

export function replaceLoadedDb(nextDb: DatabaseSchema): DatabaseSchema {
  clearTableCache();
  ensureDataDir();
  cachedDb = nextDb;
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextDb, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_PATH);
  cachedDb = null;
  return loadProductionDb({ skipSheetSync: true });
}

// Generic Sheet-like data access helpers (mirroring Db.gs)
export function getUsersCached(): UserRecord[] {
  if (isInDemoContext()) {
    return loadDemoDb().users;
  }
  const now = Date.now();
  if (memoryCache.users && memoryCache.users.expiresAt > now) {
    return memoryCache.users.value;
  }
  const users = loadProductionDb().users;
  memoryCache.users = { value: users, expiresAt: now + CACHE_TTL_MS };
  return users;
}

export function getShiftCodesCached(): ShiftCodeRecord[] {
  if (isInDemoContext()) {
    return loadDemoDb().shiftCodes;
  }
  const now = Date.now();
  if (memoryCache.shiftCodes && memoryCache.shiftCodes.expiresAt > now) {
    return memoryCache.shiftCodes.value;
  }
  const codes = loadProductionDb().shiftCodes;
  memoryCache.shiftCodes = { value: codes, expiresAt: now + CACHE_TTL_MS };
  return codes;
}

export function getAttendanceCodesCached(): AttendanceCodeRecord[] {
  if (isInDemoContext()) {
    return loadDemoDb().attendanceCodes;
  }
  const now = Date.now();
  if (memoryCache.attendanceCodes && memoryCache.attendanceCodes.expiresAt > now) {
    return memoryCache.attendanceCodes.value;
  }
  const codes = loadProductionDb().attendanceCodes;
  memoryCache.attendanceCodes = { value: codes, expiresAt: now + CACHE_TTL_MS };
  return codes;
}

export function toPublicUser(u: UserRecord): PublicUser {
  const { passwordHash: _ph, salt: _s, ...pub } = u;
  const normalizedStatus: 'ACTIVE' | 'INACTIVE' =
    pub.role === 'SUPER_ADMIN'
      ? 'ACTIVE'
      : String(pub.status || '').trim().toUpperCase() === 'INACTIVE'
        ? 'INACTIVE'
        : 'ACTIVE';
  const disablePrivileges = pub.role === 'OTHERS' || normalizedStatus !== 'ACTIVE';
  return {
    ...pub,
    status: normalizedStatus,
    designation: pub.designation || getDefaultDesignationForRole(pub.role),
    canFinalApprove: disablePrivileges ? false : Boolean(pub.canFinalApprove),
    canUploadSupportRoster: disablePrivileges ? false : Boolean(pub.canUploadSupportRoster),
    canApproveLeavePlan: disablePrivileges ? false : Boolean(pub.canApproveLeavePlan),
    canModifyApprovedLeave: disablePrivileges
      ? false
      : Boolean(pub.canModifyApprovedLeave) || pub.role === 'SUPER_ADMIN',
    canEditApprovedRoster: disablePrivileges
      ? false
      : Boolean(pub.canEditApprovedRoster) || pub.role === 'SUPER_ADMIN',
  };
}

export function appendAudit(
  db: DatabaseSchema,
  empId: string,
  role: Role | 'SYSTEM',
  action: string,
  entityType: string,
  entityId: string,
  details: string,
): void {
  db.auditLog.unshift({
    timestamp: nowIso(),
    empId,
    role,
    action,
    entityType,
    entityId,
    details,
  });
  // Keep audit log bounded cleanly in memory
  if (db.auditLog.length > 5000) {
    db.auditLog.length = 5000;
  }
}

export function logNotification(
  db: DatabaseSchema,
  event: string,
  recipients: string[],
  subject: string,
  bodyPreview: string,
): void {
  const sendEnabled = String(db.settings.SEND_EMAILS || 'TRUE').toUpperCase() === 'TRUE';
  const cleanRecipients = Array.from(new Set(recipients.map((r) => r.trim().toLowerCase()).filter(Boolean)));
  if (cleanRecipients.length === 0) return;

  db.notifications.unshift({
    id: `NTF-${Date.now().toString(36).toUpperCase()}`,
    timestamp: nowIso(),
    event,
    recipients: cleanRecipients,
    subject,
    bodyPreview,
    status: sendEnabled ? 'SENT' : 'SKIPPED',
    note: sendEnabled
      ? 'Dispatched to MailApp notification queue (in Google Apps Script, sent via MailApp.sendEmail respecting daily quota).'
      : 'Skipped because SEND_EMAILS=FALSE in Settings.',
  });
  if (db.notifications.length > 250) {
    db.notifications.length = 250;
  }
}

export function createUserAlert(
  db: DatabaseSchema,
  input: {
    rosterId: string;
    rosterTitle: string;
    event: UserAlertEvent;
    targetRoles?: Role[];
    targetEmpIds?: string[];
    title: string;
    message: string;
    deadlineAt?: string;
    reviewWindowHours?: number;
    createdBy: string;
    createdByName: string;
    requiresPopup: boolean;
  },
): UserAlertRecord {
  if (!Array.isArray(db.userAlerts)) db.userAlerts = [];
  const rec: UserAlertRecord = {
    id: `ALR-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`,
    rosterId: input.rosterId,
    rosterTitle: input.rosterTitle,
    event: input.event,
    targetRoles: input.targetRoles || [],
    targetEmpIds: (input.targetEmpIds || []).map((id) => id.toUpperCase()),
    title: input.title,
    message: input.message,
    deadlineAt: input.deadlineAt,
    reviewWindowHours: input.reviewWindowHours,
    createdBy: input.createdBy,
    createdByName: input.createdByName,
    createdAt: nowIso(),
    requiresPopup: input.requiresPopup,
    acknowledgedBy: [],
  };
  db.userAlerts.unshift(rec);
  if (db.userAlerts.length > 300) {
    db.userAlerts.length = 300;
  }
  return rec;
}
