import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/**
 * =============================================================================
 * CENTRALIZED GOOGLE SHEET DATABASE — HARDCODED CONFIGURATION
 * =============================================================================
 * Values can be hardcoded permanently via:
 *   1. One-click "Create Sheet & Initiate Hardcode" inside Settings -> Google Sheet DB
 *      (writes securely to server-side .env and data/sheet-db-config.json), OR
 *   2. Server environment variables: GOOGLE_SHEET_ID, GOOGLE_SHEET_BRIDGE_URL,
 *      GOOGLE_SHEET_BRIDGE_SECRET, OR
 *   3. Direct string fallback below if desired.
 */
const FALLBACK_HARDCODED_SHEET_ID = '19PrZcv6HqpPBY6B3hH7jgLryVJ1NXBVb48hublRU-UM';
const FALLBACK_HARDCODED_BRIDGE_URL =
  'https://script.google.com/macros/s/AKfycbzOM5rUYogCCRYXzEncb8JxsqFqlUMUKjJZfZV-M99lVztxs02Ojrn2k2IBWLRQYRw9/exec';
const FALLBACK_HARDCODED_BRIDGE_SECRET = '';

const IS_SERVERLESS = Boolean(
  process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL,
);
const DATA_DIR = IS_SERVERLESS
  ? path.resolve('/tmp', 'roster-desk-data')
  : path.resolve(process.cwd(), 'data');
const CONFIG_PATH = path.resolve(DATA_DIR, 'sheet-db-config.json');
const BUNDLED_CONFIG_CANDIDATES = Array.from(
  new Set(
    [
      CONFIG_PATH,
      path.resolve(process.cwd(), 'data', 'sheet-db-config.json'),
      process.env.LAMBDA_TASK_ROOT
        ? path.resolve(process.env.LAMBDA_TASK_ROOT, 'data', 'sheet-db-config.json')
        : '',
      typeof __dirname === 'string'
        ? path.resolve(__dirname, '..', 'data', 'sheet-db-config.json')
        : '',
      typeof __dirname === 'string'
        ? path.resolve(__dirname, '..', '..', 'data', 'sheet-db-config.json')
        : '',
    ].filter(Boolean),
  ),
);
const ENV_PATH = path.resolve(process.cwd(), '.env');

export const AUTO_PULL_INTERVAL_SEC = 15;

export interface SheetDbStoredConfig {
  spreadsheetId: string;
  bridgeUrl: string;
  secret: string;
  pendingSecret?: string;
  autoSync: boolean;
  spreadsheetName?: string;
  lockedBy?: string;
  lockedAt?: string;
  lastPushAt?: string;
  lastPullAt?: string;
  lastKnownSheetUpdatedAt?: string;
  lastStatus?: 'IDLE' | 'SYNCED' | 'ERROR';
  lastError?: string;
  tabCounts?: Record<string, number>;
}

export interface EffectiveSheetDbConfig extends SheetDbStoredConfig {
  isHardcodedInCode: boolean;
  configured: boolean;
  spreadsheetUrl: string;
}

export interface PublicSheetDbStatus {
  configured: boolean;
  isHardcodedInCode: boolean;
  spreadsheetId: string;
  spreadsheetUrl: string;
  spreadsheetName: string;
  bridgeUrl: string;
  hasSecret: boolean;
  secretMasked: string;
  autoSync: boolean;
  autoPullIntervalSec: number;
  lockedBy: string;
  lockedAt: string;
  lastPushAt: string;
  lastPullAt: string;
  lastStatus: 'IDLE' | 'SYNCED' | 'ERROR';
  lastError: string;
  tabCounts: Record<string, number>;
}

const SPREADSHEET_ID_REGEX = /^[a-zA-Z0-9_-]{15,120}$/;

/**
 * Extracts a clean Google Spreadsheet ID from either a full Google Sheets URL
 * (e.g. https://docs.google.com/spreadsheets/d/1AbC.../edit#gid=0) or a raw ID.
 */
export function extractSpreadsheetId(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const urlMatch = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{15,120})/);
  const candidate = urlMatch ? urlMatch[1] : raw;
  if (!SPREADSHEET_ID_REGEX.test(candidate)) {
    throw new Error(
      'Invalid Google Sheet URL or ID. Paste the full Google Sheets link (docs.google.com/spreadsheets/d/...) or leave blank to auto-create a new sheet.',
    );
  }
  return candidate;
}

/**
 * Strictly validates a Google Apps Script Web App deployment URL to prevent SSRF.
 */
export function validateBridgeUrl(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) {
    throw new Error('Google Apps Script Web App URL is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Invalid Web App URL format.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Web App URL must use HTTPS.');
  }
  if (parsed.hostname !== 'script.google.com') {
    throw new Error(
      'Web App URL must be an official Google Apps Script deployment URL (https://script.google.com/macros/s/.../exec).',
    );
  }
  const pathOk =
    /^\/macros\/s\/[a-zA-Z0-9_-]{20,160}\/exec$/.test(parsed.pathname) ||
    /^\/a\/macros\/[^/]+\/s\/[a-zA-Z0-9_-]{20,160}\/exec$/.test(parsed.pathname);
  if (!pathOk) {
    throw new Error(
      'Web App URL must end with /exec (e.g. https://script.google.com/macros/s/.../exec). Make sure you copied the deployed Web App URL, not the editor URL.',
    );
  }
  return `${parsed.origin}${parsed.pathname}`;
}

export function generateBridgeSecret(): string {
  return `VGS_${crypto.randomBytes(24).toString('hex')}`;
}

export function maskSecret(secret: string): string {
  const s = String(secret || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '••••••';
  return `${s.slice(0, 4)}••••••••••••${s.slice(-4)}`;
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readSheetConfigFile(filePath: string): Partial<SheetDbStoredConfig> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<SheetDbStoredConfig>;
  } catch {
    return null;
  }
}

export function loadStoredSheetConfig(): SheetDbStoredConfig {
  ensureDataDir();
  const primary = readSheetConfigFile(CONFIG_PATH) || {};
  let fallback: Partial<SheetDbStoredConfig> = {};
  if (!primary.secret || !primary.bridgeUrl || !primary.spreadsheetId) {
    for (const candidate of BUNDLED_CONFIG_CANDIDATES) {
      if (candidate === CONFIG_PATH) continue;
      const parsed = readSheetConfigFile(candidate);
      if (parsed && (parsed.secret || parsed.bridgeUrl || parsed.spreadsheetId)) {
        fallback = parsed;
        break;
      }
    }
  }

  const merged: Partial<SheetDbStoredConfig> = {
    ...fallback,
    ...primary,
    spreadsheetId: String(primary.spreadsheetId || fallback.spreadsheetId || '').trim(),
    bridgeUrl: String(primary.bridgeUrl || fallback.bridgeUrl || '').trim(),
    secret: String(primary.secret || fallback.secret || '').trim(),
    pendingSecret: String(primary.pendingSecret || fallback.pendingSecret || '').trim(),
  };

  return {
    spreadsheetId: String(merged.spreadsheetId || '').trim(),
    bridgeUrl: String(merged.bridgeUrl || '').trim(),
    secret: String(merged.secret || '').trim(),
    pendingSecret: String(merged.pendingSecret || '').trim(),
    autoSync: true,
    spreadsheetName: String(merged.spreadsheetName || ''),
    lockedBy: String(merged.lockedBy || ''),
    lockedAt: String(merged.lockedAt || ''),
    lastPushAt: String(merged.lastPushAt || ''),
    lastPullAt: String(merged.lastPullAt || ''),
    lastKnownSheetUpdatedAt: String(merged.lastKnownSheetUpdatedAt || ''),
    lastStatus: merged.lastStatus || 'IDLE',
    lastError: String(merged.lastError || ''),
    tabCounts: merged.tabCounts || {},
  };
}

export function saveStoredSheetConfig(cfg: SheetDbStoredConfig): void {
  ensureDataDir();
  const tmpPath = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmpPath, CONFIG_PATH);
}

/**
 * Returns the active secret or creates & persists a pending secret on the server
 * so Super Admin does not need to copy-paste secrets manually between steps.
 */
export function getOrCreatePendingBridgeSecret(rotate = false): string {
  const effective = getEffectiveSheetDbConfig();
  if (!rotate) {
    if (effective.secret) return effective.secret;
    if (effective.pendingSecret) return effective.pendingSecret;
  }
  const fresh = generateBridgeSecret();
  const stored = loadStoredSheetConfig();
  saveStoredSheetConfig({
    ...stored,
    pendingSecret: fresh,
  });
  return fresh;
}

/**
 * Writes the centralized Google Sheet binding into server-side .env (gitignored)
 * and updates process.env so the hardcode survives restarts automatically.
 */
export function persistHardcodedSheetToEnv(input: {
  spreadsheetId: string;
  bridgeUrl: string;
  secret: string;
}): void {
  const cleanId = input.spreadsheetId.replace(/[\r\n"]/g, '');
  const cleanUrl = input.bridgeUrl.replace(/[\r\n"]/g, '');
  const cleanSecret = input.secret.replace(/[\r\n"]/g, '');

  process.env.GOOGLE_SHEET_ID = cleanId;
  process.env.GOOGLE_SHEET_BRIDGE_URL = cleanUrl;
  process.env.GOOGLE_SHEET_BRIDGE_SECRET = cleanSecret;

  if (IS_SERVERLESS) return;

  try {
    const existing = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
    const lines = existing ? existing.split(/\r?\n/) : [];
    const targetKeys = new Set([
      'GOOGLE_SHEET_ID',
      'GOOGLE_SHEET_BRIDGE_URL',
      'GOOGLE_SHEET_BRIDGE_SECRET',
    ]);
    const filtered = lines.filter((line) => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
      return !m || !targetKeys.has(m[1]);
    });
    while (filtered.length > 0 && filtered[filtered.length - 1].trim() === '') {
      filtered.pop();
    }
    filtered.push(
      `GOOGLE_SHEET_ID="${cleanId}"`,
      `GOOGLE_SHEET_BRIDGE_URL="${cleanUrl}"`,
      `GOOGLE_SHEET_BRIDGE_SECRET="${cleanSecret}"`,
      '',
    );
    const tmp = `${ENV_PATH}.tmp`;
    fs.writeFileSync(tmp, filtered.join('\n'), 'utf8');
    fs.renameSync(tmp, ENV_PATH);
  } catch (err) {
    console.warn('[GoogleSheetDB] Could not write .env hardcode file (using data/sheet-db-config.json):', err);
  }
}

export function clearHardcodedSheetFromEnv(): void {
  delete process.env.GOOGLE_SHEET_ID;
  delete process.env.GOOGLE_SHEET_BRIDGE_URL;
  delete process.env.GOOGLE_SHEET_BRIDGE_SECRET;

  if (IS_SERVERLESS) return;

  try {
    if (!fs.existsSync(ENV_PATH)) return;
    const lines = fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/);
    const targetKeys = new Set([
      'GOOGLE_SHEET_ID',
      'GOOGLE_SHEET_BRIDGE_URL',
      'GOOGLE_SHEET_BRIDGE_SECRET',
    ]);
    const filtered = lines.filter((line) => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
      return !m || !targetKeys.has(m[1]);
    });
    const tmp = `${ENV_PATH}.tmp`;
    fs.writeFileSync(tmp, filtered.join('\n'), 'utf8');
    fs.renameSync(tmp, ENV_PATH);
  } catch {
    // Non-fatal
  }
}

export function getEffectiveSheetDbConfig(): EffectiveSheetDbConfig {
  const stored = loadStoredSheetConfig();
  const envId = (process.env.GOOGLE_SHEET_ID || FALLBACK_HARDCODED_SHEET_ID || '').trim();
  const envUrl = (process.env.GOOGLE_SHEET_BRIDGE_URL || FALLBACK_HARDCODED_BRIDGE_URL || '').trim();
  const envSecret = (process.env.GOOGLE_SHEET_BRIDGE_SECRET || FALLBACK_HARDCODED_BRIDGE_SECRET || '').trim();

  const isHardcodedInCode = Boolean(envId && envUrl);
  const spreadsheetId = envId || stored.spreadsheetId;
  const bridgeUrl = envUrl || stored.bridgeUrl;
  const secret = envSecret || stored.secret;
  const configured = Boolean(spreadsheetId && bridgeUrl && secret);

  return {
    ...stored,
    autoSync: true,
    spreadsheetId,
    bridgeUrl,
    secret,
    isHardcodedInCode,
    configured,
    spreadsheetUrl: spreadsheetId
      ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`
      : '',
  };
}

export function toPublicSheetDbStatus(cfg: EffectiveSheetDbConfig): PublicSheetDbStatus {
  return {
    configured: cfg.configured,
    isHardcodedInCode: cfg.isHardcodedInCode,
    spreadsheetId: cfg.spreadsheetId,
    spreadsheetUrl: cfg.spreadsheetUrl,
    spreadsheetName: cfg.spreadsheetName || '',
    bridgeUrl: cfg.bridgeUrl,
    hasSecret: Boolean(cfg.secret),
    secretMasked: maskSecret(cfg.secret),
    autoSync: true,
    autoPullIntervalSec: AUTO_PULL_INTERVAL_SEC,
    lockedBy: cfg.lockedBy || (cfg.isHardcodedInCode ? 'Hardcoded Server Config' : ''),
    lockedAt: cfg.lockedAt || '',
    lastPushAt: cfg.lastPushAt || '',
    lastPullAt: cfg.lastPullAt || '',
    lastStatus: cfg.lastStatus || 'IDLE',
    lastError: cfg.lastError || '',
    tabCounts: cfg.tabCounts || {},
  };
}
