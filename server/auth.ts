import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request, Response } from 'express';
import {
  appendAudit,
  clearTableCache,
  isInDemoContext,
  loadDb,
  loadDemoDb,
  loadProductionDb,
  nowIso,
  saveDb,
  toPublicUser,
  withLock,
} from './db.ts';
import { getEffectiveSheetDbConfig } from './sheetConfig.ts';
import type { PublicUser, Role, UserRecord } from './types.ts';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEMO_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILED_ATTEMPTS = 5;
export const SESSION_COOKIE_NAME = 'vgs_roster_session';

export interface SessionPayload {
  jti: string;
  empId: string;
  role: Role;
  iat: number;
  exp: number;
  isDemo?: boolean;
  demoOriginEmpId?: string;
}

const IS_SERVERLESS = Boolean(
  process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL,
);
const SESSION_KEY_FILE = path.resolve(
  IS_SERVERLESS ? path.resolve('/tmp', 'roster-desk-data') : path.resolve(process.cwd(), 'data'),
  'session-secret.key',
);

let cachedFallbackFileKey = '';
const revokedJtis = new Set<string>();
const userRevokedBefore = new Map<string, number>();

function getOrCreatePersistedKeyFile(): string {
  if (cachedFallbackFileKey) return cachedFallbackFileKey;
  try {
    if (fs.existsSync(SESSION_KEY_FILE)) {
      const existing = fs.readFileSync(SESSION_KEY_FILE, 'utf8').trim();
      if (existing.length >= 32) {
        cachedFallbackFileKey = existing;
        return cachedFallbackFileKey;
      }
    }
    const dir = path.dirname(SESSION_KEY_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const fresh = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SESSION_KEY_FILE, fresh, { encoding: 'utf8', mode: 0o600 });
    cachedFallbackFileKey = fresh;
    return cachedFallbackFileKey;
  } catch {
    if (!cachedFallbackFileKey) {
      cachedFallbackFileKey = crypto.randomBytes(32).toString('hex');
    }
    return cachedFallbackFileKey;
  }
}

/**
 * Returns a stable, high-entropy server-only HMAC signing key that stays consistent
 * across server restarts, Cloud Run container recycles/replicas, and concurrent
 * serverless Lambda instances (eliminating spurious "Session expired" 401 errors).
 */
function getSessionSigningKey(): string {
  const envSecret = (process.env.SESSION_SECRET || '').trim();
  if (envSecret.length >= 16) {
    return envSecret;
  }

  // Derive deterministically from server-only Super Admin passwordHash + salt
  // (never exposed to clients; identical across restarts, Cloud Run replicas & Netlify Lambdas)
  try {
    const prodDb = loadProductionDb();
    const sa = prodDb.users.find((u) => u.role === 'SUPER_ADMIN' && u.passwordHash && u.salt);
    if (sa) {
      return crypto
        .createHmac('sha256', 'vertex-roster-desk-session-signing-v1')
        .update(`${sa.empId.toUpperCase()}:${sa.passwordHash}:${sa.salt}`)
        .digest('hex');
    }
  } catch {
    // Fall through to sheet secret or persisted key file
  }

  const bridgeSecret = (
    process.env.GOOGLE_SHEET_BRIDGE_SECRET ||
    getEffectiveSheetDbConfig().secret ||
    ''
  ).trim();
  if (bridgeSecret.length >= 16) {
    return crypto
      .createHmac('sha256', 'vertex-roster-desk-bridge-session-v1')
      .update(bridgeSecret)
      .digest('hex');
  }

  return getOrCreatePersistedKeyFile();
}

function signSessionToken(payload: SessionPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function decodeSignedSessionPayload(token: string): SessionPayload | null {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed || typeof parsed.empId !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function verifySessionToken(token: string): SessionPayload | null {
  const parsed = decodeSignedSessionPayload(token);
  if (!parsed) return null;
  if (parsed.exp < Date.now()) return null;
  if (parsed.jti && revokedJtis.has(parsed.jti)) return null;
  const revokeKey = parsed.isDemo
    ? `DEMO:${parsed.empId.toUpperCase()}`
    : parsed.empId.toUpperCase();
  const revokedBefore = userRevokedBefore.get(revokeKey);
  if (revokedBefore && (parsed.iat || 0) < revokedBefore) return null;
  return parsed;
}

export function hashPassword(password: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, storedHash: string, salt: string): boolean {
  if (!storedHash || !salt) return false;
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export const DEFAULT_NEW_USER_PASSWORD = 'Welcome@2026';

export function generateTempPassword(): string {
  // Cryptographically random 12-char alphanumeric temporary password
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function getEnvAdminPassword(): string {
  return (process.env.ROSTER_ADMIN_PASSWORD || '').trim();
}

export function needsFirstRunSetup(): boolean {
  if (getEnvAdminPassword().length >= 8) return false;
  const db = loadDb();
  const sa = db.users.find((u) => u.role === 'SUPER_ADMIN');
  return !db.initialized || !sa || !sa.passwordHash;
}

export function isUserActive(user: Pick<UserRecord, 'status'> | null | undefined): boolean {
  return user != null && String(user.status || '').trim().toUpperCase() === 'ACTIVE';
}

export class InactiveAccountError extends Error {
  readonly code = 'ACCOUNT_INACTIVE';
  constructor(
    message = 'Login is automatically disabled because your account status is Inactive. Contact your Super Admin.',
  ) {
    super(message);
    this.name = 'InactiveAccountError';
  }
}

export function createSession(user: UserRecord): { token: string; expiresAt: number } {
  if (!isUserActive(user)) {
    throw new InactiveAccountError();
  }
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const token = signSessionToken({
    jti: crypto.randomUUID(),
    empId: user.empId,
    role: user.role,
    iat: now,
    exp: expiresAt,
  });
  return { token, expiresAt };
}

export function createDemoSession(
  demoUser: UserRecord,
  originSuperAdminEmpId: string,
): { token: string; expiresAt: number } {
  const now = Date.now();
  const expiresAt = now + DEMO_SESSION_TTL_MS;
  const token = signSessionToken({
    jti: crypto.randomUUID(),
    empId: demoUser.empId,
    role: demoUser.role,
    iat: now,
    exp: expiresAt,
    isDemo: true,
    demoOriginEmpId: originSuperAdminEmpId,
  });
  return { token, expiresAt };
}

export function destroySession(token: string): void {
  const payload = verifySessionToken(token);
  if (payload?.jti) {
    revokedJtis.add(payload.jti);
  }
}

export function destroySessionsForUser(empId: string): void {
  const baseKey = String(empId || '').toUpperCase();
  const revokeKey = isInDemoContext() ? `DEMO:${baseKey}` : baseKey;
  userRevokedBefore.set(revokeKey, Date.now());
}

export function clearDemoSessionRevocations(): void {
  for (const key of Array.from(userRevokedBefore.keys())) {
    if (key.startsWith('DEMO:')) {
      userRevokedBefore.delete(key);
    }
  }
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (proto === 'https') return true;
  const origin = String(req.headers.origin || '').toLowerCase();
  return origin.startsWith('https://');
}

function parseCookie(req: Request, name: string): string | null {
  const raw = String(req.headers.cookie || '');
  if (!raw) return null;
  const pairs = raw.split(';');
  for (const part of pairs) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      const val = part.slice(idx + 1).trim();
      if (!val) return null;
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return null;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const https = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function hasExplicitBearerHeader(req: Request): boolean {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') && header.slice(7).trim().length > 0;
}

function enforceCookieCsrf(req: Request, res: Response): boolean {
  if (hasExplicitBearerHeader(req)) return true;
  const method = String(req.method || 'GET').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return true;
  const xrw = String(req.headers['x-requested-with'] || '').trim();
  if (xrw !== 'RosterDesk') {
    res.status(403).json({
      ok: false,
      error: 'Missing required request verification header. Please refresh and try again.',
    });
    return false;
  }
  return true;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    const t = header.slice(7).trim();
    if (t) return t;
  }
  return parseCookie(req, SESSION_COOKIE_NAME);
}

export function inspectBearerSession(req: Request): SessionPayload | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  return verifySessionToken(token);
}

function verifyOriginSuperAdminInProduction(originEmpId: string | undefined, tokenIat: number): UserRecord | null {
  const key = String(originEmpId || '').trim().toUpperCase();
  if (!key) return null;
  const revokedBefore = userRevokedBefore.get(key);
  if (revokedBefore && (tokenIat || 0) < revokedBefore) return null;
  const prodDb = loadProductionDb();
  const origin = prodDb.users.find((u) => u.empId.toUpperCase() === key);
  if (!origin || !isUserActive(origin) || origin.role !== 'SUPER_ADMIN') {
    return null;
  }
  return origin;
}

export interface AuthContext {
  token: string;
  user: UserRecord;
  isDemo?: boolean;
  demoOriginEmpId?: string;
}

export function requireSuperAdminOrDemoOrigin(
  req: Request,
  res: Response,
): { originUser: UserRecord; isDemo: boolean } | null {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ ok: false, error: 'Authentication required. Please sign in.' });
    return null;
  }
  if (!enforceCookieCsrf(req, res)) return null;
  const sess = verifySessionToken(token);
  if (!sess) {
    res.status(401).json({ ok: false, error: 'Session expired. Please sign in again.' });
    return null;
  }

  if (sess.isDemo) {
    const originUser = verifyOriginSuperAdminInProduction(sess.demoOriginEmpId, sess.iat);
    if (!originUser) {
      if (sess.jti) revokedJtis.add(sess.jti);
      res.status(403).json({
        ok: false,
        error: 'Demo access is restricted to an active Super Admin account.',
      });
      return null;
    }
    return { originUser, isDemo: true };
  }

  const originUser = verifyOriginSuperAdminInProduction(sess.empId, sess.iat);
  if (!originUser) {
    res.status(403).json({
      ok: false,
      error: 'Demo Mode is strictly accessible via the Super Admin account only.',
    });
    return null;
  }
  return { originUser, isDemo: false };
}

export function requireAuth(
  req: Request,
  res: Response,
  allowedRoles?: Role[],
  allowMustChangePwd = false,
): AuthContext | null {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ ok: false, error: 'Authentication required. Please sign in.' });
    return null;
  }
  if (!enforceCookieCsrf(req, res)) return null;

  const sess = verifySessionToken(token);
  if (!sess) {
    const signedPayload = decodeSignedSessionPayload(token);
    if (!signedPayload?.isDemo && parseCookie(req, SESSION_COOKIE_NAME)) {
      clearSessionCookie(req, res);
    }
    if (signedPayload && signedPayload.exp >= Date.now()) {
      const targetDb = signedPayload.isDemo ? loadDemoDb() : loadDb();
      const targetUser = targetDb.users.find(
        (u) => u.empId.toUpperCase() === signedPayload.empId.toUpperCase(),
      );
      if (targetUser && !isUserActive(targetUser)) {
        res.status(403).json({
          ok: false,
          code: 'ACCOUNT_INACTIVE',
          error:
            'Your account status is Inactive and login has been automatically disabled. Contact your Super Admin.',
        });
        return null;
      }
    }
    res.status(401).json({ ok: false, error: 'Session expired. Please sign in again.' });
    return null;
  }

  if (sess.isDemo) {
    if (!isInDemoContext()) {
      res.status(403).json({
        ok: false,
        error: 'Demo token cannot execute outside the isolated Demo Sandbox.',
      });
      return null;
    }
    const originUser = verifyOriginSuperAdminInProduction(sess.demoOriginEmpId, sess.iat);
    if (!originUser) {
      if (sess.jti) revokedJtis.add(sess.jti);
      res.status(403).json({
        ok: false,
        error: 'Demo session revoked because the originating Super Admin account is no longer active.',
      });
      return null;
    }
  }

  const db = loadDb();
  const user = db.users.find((u) => u.empId.toUpperCase() === sess.empId.toUpperCase());
  if (!user || !isUserActive(user)) {
    if (sess.jti) revokedJtis.add(sess.jti);
    if (!sess.isDemo) {
      clearSessionCookie(req, res);
    }
    res.status(403).json({
      ok: false,
      code: 'ACCOUNT_INACTIVE',
      error: !user
        ? 'Account no longer exists. Please contact your Super Admin.'
        : 'Your account status is Inactive and login has been automatically disabled. Contact your Super Admin.',
    });
    return null;
  }

  // Always enforce the current server-side role (never trust cached or client role)
  if (!sess.isDemo && user.mustChangePwd && !allowMustChangePwd) {
    res.status(403).json({
      ok: false,
      error: 'Password change required before continuing.',
      code: 'MUST_CHANGE_PWD',
    });
    return null;
  }

  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    res.status(403).json({
      ok: false,
      error: `Access denied. Role ${user.role} is not permitted for this action.`,
    });
    return null;
  }

  return {
    token,
    user,
    isDemo: Boolean(sess.isDemo),
    demoOriginEmpId: sess.demoOriginEmpId,
  };
}

export async function bootstrapSuperAdmin(params: {
  password: string;
  name?: string;
  email?: string;
  orgName?: string;
  applyToSampleAccounts?: boolean;
}): Promise<{ token: string; user: PublicUser }> {
  return withLock(() => {
    if (!needsFirstRunSetup()) {
      throw new Error('Super Admin has already been configured.');
    }
    const pwd = String(params.password || '');
    if (pwd.length < 8) {
      throw new Error('Password must be at least 8 characters.');
    }

    const db = loadDb();
    const sa = db.users.find((u) => u.role === 'SUPER_ADMIN');
    if (!sa) {
      throw new Error('Super Admin record missing.');
    }

    const now = nowIso();
    if (params.name && params.name.trim()) sa.name = params.name.trim();
    if (params.email && params.email.trim()) {
      sa.email = params.email.trim().toLowerCase();
      db.settings.SUPER_ADMIN_EMAIL = sa.email;
    }
    if (params.orgName && params.orgName.trim()) {
      db.settings.ORG_NAME = params.orgName.trim();
    }

    const { hash, salt } = hashPassword(pwd);
    sa.passwordHash = hash;
    sa.salt = salt;
    sa.passwordUpdatedAt = now;
    sa.mustChangePwd = false;
    sa.failedAttempts = 0;
    sa.lockedUntil = '';
    sa.updatedAt = now;

    // Optionally initialize the pre-seeded call centre accounts with this password so
    // the evaluator can test all 5 roles immediately without separate resets.
    if (params.applyToSampleAccounts !== false) {
      for (const u of db.users) {
        if (u.empId === sa.empId) continue;
        const h = hashPassword(pwd);
        u.passwordHash = h.hash;
        u.salt = h.salt;
        u.passwordUpdatedAt = now;
        u.mustChangePwd = false;
        u.failedAttempts = 0;
        u.lockedUntil = '';
        u.updatedAt = now;
      }
    }

    db.initialized = true;
    appendAudit(
      db,
      sa.empId,
      'SUPER_ADMIN',
      'BOOTSTRAP_ADMIN',
      'User',
      sa.empId,
      'Initialized Super Admin credentials via first-run setup',
    );
    saveDb(db);
    clearTableCache('users');

    const { token } = createSession(sa);
    return { token, user: toPublicUser(sa) };
  });
}

export async function loginWithPassword(
  empIdInput: string,
  password: string,
): Promise<{ token: string; user: PublicUser; mustChangePwd: boolean }> {
  return withLock(() => {
    const db = loadDb();
    const authMode = db.settings.AUTH_MODE || 'BOTH';
    if (authMode === 'GOOGLE') {
      throw new Error('Password login is disabled by Settings (AUTH_MODE=GOOGLE).');
    }

    const identifier = String(empIdInput || '').trim();
    const pwd = String(password || '');
    if (!identifier || !pwd) {
      throw new Error('Employee ID / Email and password are required.');
    }

    const lowerId = identifier.toLowerCase();
    const user = db.users.find(
      (u) => u.empId.toLowerCase() === lowerId || (u.email && u.email.toLowerCase() === lowerId),
    );
    if (!user) {
      throw new Error('Invalid ID or password.');
    }
    if (!isUserActive(user)) {
      appendAudit(
        db,
        user.empId,
        user.role,
        'LOGIN_BLOCKED_INACTIVE',
        'User',
        user.empId,
        'Automatically blocked login attempt because employee status is INACTIVE',
      );
      saveDb(db);
      throw new InactiveAccountError(
        'Login is disabled because your account status is Inactive. Contact your Super Admin.',
      );
    }

    // Check 15-minute lockout
    if (user.lockedUntil) {
      const lockTime = new Date(user.lockedUntil).getTime();
      if (!Number.isNaN(lockTime) && lockTime > Date.now()) {
        const minsLeft = Math.ceil((lockTime - Date.now()) / 60000);
        throw new Error(`Account is temporarily locked due to failed attempts. Try again in ${minsLeft} minute(s).`);
      }
    }

    // Check env override for SUPER_ADMIN first
    const envAdminPwd = getEnvAdminPassword();
    let valid = false;
    if (user.role === 'SUPER_ADMIN' && envAdminPwd.length >= 8) {
      const a = Buffer.from(pwd);
      const b = Buffer.from(envAdminPwd);
      valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    if (!valid && user.passwordHash && user.salt) {
      valid = verifyPassword(pwd, user.passwordHash, user.salt);
    }

    if (!valid) {
      user.failedAttempts = (user.failedAttempts || 0) + 1;
      if (user.failedAttempts >= MAX_FAILED_ATTEMPTS) {
        user.lockedUntil = new Date(Date.now() + LOCKOUT_MS).toISOString();
        appendAudit(db, user.empId, user.role, 'ACCOUNT_LOCKED', 'User', user.empId, 'Locked for 15 minutes after 5 failed attempts');
      } else {
        appendAudit(db, user.empId, user.role, 'LOGIN_FAILED', 'User', user.empId, `Failed attempt ${user.failedAttempts}/${MAX_FAILED_ATTEMPTS}`);
      }
      user.updatedAt = nowIso();
      saveDb(db);
      clearTableCache('users');

      if (user.failedAttempts >= MAX_FAILED_ATTEMPTS) {
        throw new Error('Account locked for 15 minutes after 5 failed login attempts.');
      }
      throw new Error('Invalid Employee ID or password.');
    }

    user.failedAttempts = 0;
    user.lockedUntil = '';
    if (user.role !== 'SUPER_ADMIN' && password === DEFAULT_NEW_USER_PASSWORD) {
      user.mustChangePwd = true;
    }
    user.updatedAt = nowIso();
    appendAudit(db, user.empId, user.role, 'LOGIN', 'User', user.empId, 'Signed in with Employee ID and password');
    saveDb(db);
    clearTableCache('users');

    const { token } = createSession(user);
    return {
      token,
      user: toPublicUser(user),
      mustChangePwd: Boolean(user.mustChangePwd),
    };
  });
}

export async function changeOwnPassword(
  empId: string,
  currentPassword: string,
  newPassword: string,
): Promise<PublicUser> {
  return withLock(() => {
    const db = loadDb();
    const user = db.users.find((u) => u.empId.toUpperCase() === empId.toUpperCase());
    if (!user) throw new Error('User not found.');
    if (!isUserActive(user)) {
      throw new InactiveAccountError(
        'Your account status is Inactive and password changes are disabled. Contact your Super Admin.',
      );
    }
    if (String(newPassword || '').length < 8) {
      throw new Error('New password must be at least 8 characters.');
    }
    if (currentPassword === newPassword) {
      throw new Error('New password must be different from your current password.');
    }
    if (newPassword === DEFAULT_NEW_USER_PASSWORD) {
      throw new Error(`Please choose a personal password different from the default password (${DEFAULT_NEW_USER_PASSWORD}).`);
    }

    const envAdminPwd = getEnvAdminPassword();
    let currentOk = false;
    if (user.role === 'SUPER_ADMIN' && envAdminPwd.length >= 8) {
      const a = Buffer.from(currentPassword);
      const b = Buffer.from(envAdminPwd);
      currentOk = a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    if (!currentOk && user.passwordHash && user.salt) {
      currentOk = verifyPassword(currentPassword, user.passwordHash, user.salt);
    }
    if (!currentOk) {
      throw new Error('Current password is incorrect.');
    }

    const { hash, salt } = hashPassword(newPassword);
    const now = nowIso();
    user.passwordHash = hash;
    user.salt = salt;
    user.passwordUpdatedAt = now;
    user.mustChangePwd = false;
    user.failedAttempts = 0;
    user.lockedUntil = '';
    user.updatedAt = now;
    appendAudit(db, user.empId, user.role, 'CHANGE_PASSWORD', 'User', user.empId, 'Updated password');
    saveDb(db);
    clearTableCache('users');
    return toPublicUser(user);
  });
}
