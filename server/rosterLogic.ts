import { addDaysYmd, getDatesRange } from './db.ts';
import type {
  CellEffect,
  ChangeRequestRecord,
  RequestType,
  Role,
  RosterRecord,
  RosterShiftRecord,
  ShiftCodeRecord,
  UserRecord,
} from './types.ts';

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const SHIFT_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
const YMD_STRICT_RE = /^\d{4}-\d{2}-\d{2}$/;

// Mandatory org-wide blackout window: no requests or leave planning allowed for ANY role
export const REQUEST_BLACKOUT_START = '2026-12-24';
export const REQUEST_BLACKOUT_END = '2027-01-01';
export const REQUEST_BLACKOUT_LABEL = "24th Dec'2026 to 1st Jan'2027";

export function isBlackoutDate(ymd: string): boolean {
  const clean = String(ymd || '').trim();
  if (!YMD_STRICT_RE.test(clean)) return false;
  return clean >= REQUEST_BLACKOUT_START && clean <= REQUEST_BLACKOUT_END;
}

export function findBlackoutDatesInList(dates: string[]): string[] {
  const matched = new Set<string>();
  for (const d of dates) {
    const clean = String(d || '').trim();
    if (isBlackoutDate(clean)) matched.add(clean);
  }
  return Array.from(matched).sort();
}

export function findBlackoutDatesInRange(startYmd: string, endYmd?: string): string[] {
  const s = String(startYmd || '').trim();
  const e = String(endYmd || '').trim();
  if (!YMD_STRICT_RE.test(s)) {
    return YMD_STRICT_RE.test(e) && isBlackoutDate(e) ? [e] : [];
  }
  if (!YMD_STRICT_RE.test(e) || e === s) {
    return isBlackoutDate(s) ? [s] : [];
  }
  const from = s <= e ? s : e;
  const to = s <= e ? e : s;
  const out: string[] = [];
  let cur = from;
  for (let i = 0; i < 62 && cur <= to; i++) {
    if (isBlackoutDate(cur)) out.push(cur);
    cur = addDaysYmd(cur, 1);
  }
  return out;
}

export function buildRequestBlackoutError(blockedDates: string[]): string {
  const list = blockedDates.length > 0 ? ` (${blockedDates.join(', ')})` : '';
  return `All requests are blocked for everyone from ${REQUEST_BLACKOUT_LABEL}${list}. No change requests are permitted during this blackout period.`;
}

export function buildLeavePlanBlackoutError(blockedDates: string[]): string {
  const list = blockedDates.length > 0 ? ` (${blockedDates.join(', ')})` : '';
  return `No one can plan leaves from ${REQUEST_BLACKOUT_LABEL}${list}. Leave planning is restricted for all users during this blackout period.`;
}

/**
 * Parses flexible roster header dates:
 * - 2026-12-07
 * - 07-Dec-2026 / 7-Dec-26 / 07 Dec 2026
 * - 07/12/2026 (dd/MM/yyyy)
 * - Excel serial number (e.g., 46363)
 */
export function parseHeaderDate(raw: string): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;

  // yyyy-MM-dd
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (isValidYmd(y, mo, d)) return fmtYmd(y, mo, d);
  }

  // dd-MMM-yyyy or dd MMM yyyy
  m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,4})[-\s/](\d{2,4})$/);
  if (m) {
    const d = Number(m[1]);
    const mo = MONTHS[m[2].toLowerCase()];
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    if (mo && isValidYmd(y, mo, d)) return fmtYmd(y, mo, d);
  }

  // dd/MM/yyyy or dd-MM-yyyy
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    const y = Number(m[3]);
    if (isValidYmd(y, mo, d)) return fmtYmd(y, mo, d);
  }

  // Excel serial number (days since 1899-12-30), supporting optional fractional time
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial > 30000 && serial < 70000) {
      const epoch = Date.UTC(1899, 11, 30);
      const dt = new Date(epoch + serial * 86400000);
      return fmtYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
  }

  return null;
}

function isValidYmd(y: number, mo: number, d: number): boolean {
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === mo && dt.getUTCDate() === d;
}

function fmtYmd(y: number, mo: number, d: number): string {
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function isValidShiftCode(shift: string, shiftCodes: ShiftCodeRecord[]): boolean {
  const trimmed = String(shift || '').trim();
  if (!trimmed) return false;
  if (shiftCodes.some((sc) => sc.code.toUpperCase() === trimmed.toUpperCase())) return true;
  return SHIFT_TIME_RE.test(trimmed);
}

export function normalizeShiftCode(shift: string, shiftCodes: ShiftCodeRecord[]): string {
  const trimmed = String(shift || '').trim();
  const match = shiftCodes.find((sc) => sc.code.toUpperCase() === trimmed.toUpperCase());
  return match ? match.code : trimmed;
}

export function isWorkingShift(shift: string, shiftCodes: ShiftCodeRecord[]): boolean {
  const trimmed = String(shift || '').trim();
  if (!trimmed) return false;
  const match = shiftCodes.find((sc) => sc.code.toUpperCase() === trimmed.toUpperCase());
  if (match) return match.type === 'WORK';
  return SHIFT_TIME_RE.test(trimmed);
}

export function normalizeRoleText(raw: string): Role {
  const s = String(raw || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (s === 'SUPER_ADMIN' || s === 'SUPERADMIN' || s === 'ADMIN') return 'SUPER_ADMIN';
  if (
    s === 'MANAGER' ||
    s === 'OPS_MANAGER' ||
    s === 'OPS_MGR' ||
    s === 'OPERATIONS_MANAGER' ||
    s === 'OPERATION_MANAGER' ||
    s === 'OPERATIONA_MANAGER' ||
    s === 'MGR'
  ) {
    return 'MANAGER';
  }
  if (
    s === 'WFM' ||
    s === 'WORKFORCE' ||
    s === 'WORKFORCE_PLANNER' ||
    s === 'WFM_PLANNER' ||
    s === 'WORKFORCE_MANAGER' ||
    s === 'PLANNER'
  ) {
    return 'WFM';
  }
  if (
    s === 'TL' ||
    s === 'TEAM_LEAD' ||
    s === 'TEAMLEAD' ||
    s === 'TEAM_LEADER' ||
    s === 'SUPERVISOR'
  ) {
    return 'TL';
  }
  if (
    s === 'SUPPORT_STAFF' ||
    s === 'SUPPORTSTAFF' ||
    s === 'SUPPORT' ||
    s === 'FLOOR_SUPPORT' ||
    s === 'SUPPORT_TEAM'
  ) {
    return 'SUPPORT_STAFF';
  }
  if (
    s === 'OTHERS' ||
    s === 'OTHER' ||
    s === 'VIEW_ONLY' ||
    s === 'VIEWONLY' ||
    s === 'VIEWER' ||
    s === 'READ_ONLY' ||
    s === 'READONLY'
  ) {
    return 'OTHERS';
  }
  return 'AGENT';
}

export function parseDelimitedText(text: string): string[][] {
  // Strip UTF-8 BOM and leading/trailing blank lines ONLY — preserve leading tabs/commas on Row 1!
  const normalized = String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/^\n+|\n+$/g, '');
  if (!normalized) return [];

  // Detect tab-separated paste from Excel vs comma-separated CSV across first two lines
  const sampleLines = normalized.split('\n').slice(0, 2).join('\n');
  const tabCount = (sampleLines.match(/\t/g) || []).length;
  const commaCount = (sampleLines.match(/,/g) || []).length;
  const delimiter = tabCount > commaCount ? '\t' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

export const REQUIRED_AGENT_ROSTER_HEADERS = [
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
] as const;

const WEEKDAY_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function colIndexToExcelLetter(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function getYmdWeekdayIndex(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export interface ParsedRosterPreview {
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
  unknownEmpIds: Array<{
    empId: string;
    name: string;
    email: string;
    team: string;
    tlEmail?: string;
    teamLead?: string;
  }>;
  invalidCells: Array<{ empId: string; date: string; value: string }>;
  errors: string[];
}

function parseStrictAgentRosterMatrix(
  grid: string[][],
  users: UserRecord[],
  shiftCodes: ShiftCodeRecord[],
  maxDays: number,
): ParsedRosterPreview {
  const errors: string[] = [];
  const expectedHeaderList = REQUIRED_AGENT_ROSTER_HEADERS.join(', ');

  if (grid.length < 3) {
    return {
      dates: [],
      usedFallbackStartDate: false,
      rows: [],
      unknownEmpIds: [],
      invalidCells: [],
      errors: [
        `Invalid Agent Roster format: The file must contain Row 1 (weekday row: Mon, Tue, ... starting in Column K), Row 2 (exact headers: ${expectedHeaderList}, followed by date columns), and at least one agent row.`,
      ],
    };
  }

  const weekdayRow = grid[0].map((c) => String(c || '').replace(/^\uFEFF/, '').trim());
  const headerRow = grid[1].map((c) => String(c || '').replace(/^\uFEFF/, '').trim());
  const fixedColCount = REQUIRED_AGENT_ROSTER_HEADERS.length; // 10 (A..J)

  // 1. Validate Row 1 columns A..J must be empty (weekday banner sits above date columns starting at Column K)
  const nonEmptyLeadingRow1: string[] = [];
  for (let c = 0; c < fixedColCount; c++) {
    if (weekdayRow[c]) {
      nonEmptyLeadingRow1.push(`Column ${colIndexToExcelLetter(c)} ("${weekdayRow[c]}")`);
    }
  }
  if (nonEmptyLeadingRow1.length > 0) {
    errors.push(
      `Invalid Agent Roster format: Row 1 must have blank cells in columns A–J (above ${expectedHeaderList}) and weekday names (Mon, Tue, Wed, ...) starting in Column K. Found unexpected value(s) in Row 1: ${nonEmptyLeadingRow1.slice(0, 4).join(', ')}.`,
    );
  }

  // 2. Validate Row 2 columns A..J match REQUIRED_AGENT_ROSTER_HEADERS in exact order and exact names
  if (headerRow.length < fixedColCount + 1) {
    errors.push(
      `Invalid Agent Roster format: Row 2 must contain all 10 required columns (${expectedHeaderList}) in columns A–J followed by at least one date column starting in Column K.`,
    );
  } else {
    const headerMismatches: string[] = [];
    for (let c = 0; c < fixedColCount; c++) {
      const expected = REQUIRED_AGENT_ROSTER_HEADERS[c];
      const actual = headerRow[c] || '';
      if (actual.toLowerCase() !== expected.toLowerCase()) {
        headerMismatches.push(
          `Col ${colIndexToExcelLetter(c)}: expected "${expected}", found "${actual || '(blank)'}"`,
        );
      }
    }
    if (headerMismatches.length > 0) {
      errors.push(
        `Invalid Agent Roster format: Columns A–J in Row 2 do not match the required format (${expectedHeaderList}). Mismatch(es): ${headerMismatches.join('; ')}.`,
      );
    }
  }

  // 3. Validate date columns starting at Column K (index 10)
  // Collect all contiguous non-empty header cells starting at index 10.
  // Trailing completely empty header column(s) after the date block (e.g. Excel count helper column) are permitted,
  // but any non-empty header after a gap or any non-date header is strictly rejected.
  const dayColIndices: number[] = [];
  const dates: string[] = [];
  const seenDates = new Set<string>();
  let sawEmptyAfterDates = false;

  for (let c = fixedColCount; c < headerRow.length; c++) {
    const cell = headerRow[c] || '';
    if (!cell) {
      if (dayColIndices.length > 0) {
        sawEmptyAfterDates = true;
      } else {
        // Column K itself is blank — check if there are non-empty cells further right
        const hasLaterHeader = headerRow.slice(c + 1).some((v) => v !== '');
        if (hasLaterHeader) {
          errors.push(
            `Invalid Agent Roster format: Column ${colIndexToExcelLetter(c)} in Row 2 is blank. Date columns must begin immediately in Column K after "Shift".`,
          );
        }
        break;
      }
      continue;
    }

    if (sawEmptyAfterDates) {
      errors.push(
        `Invalid Agent Roster format: Unexpected column header "${cell}" in Column ${colIndexToExcelLetter(c)} after the date columns. Do not add extra named columns or blank gaps.`,
      );
      continue;
    }

    const parsedDate = parseHeaderDate(cell);
    if (!parsedDate) {
      errors.push(
        `Invalid Agent Roster format: Column ${colIndexToExcelLetter(c)} header "${cell}" in Row 2 is not a valid date (expected format like 07-Dec-26).`,
      );
      continue;
    }

    if (seenDates.has(parsedDate)) {
      errors.push(
        `Invalid Agent Roster format: Duplicate date column "${cell}" (${parsedDate}) in Column ${colIndexToExcelLetter(c)}.`,
      );
      continue;
    }
    seenDates.add(parsedDate);
    dayColIndices.push(c);
    dates.push(parsedDate);
  }

  if (dayColIndices.length === 0) {
    errors.push(
      'Invalid Agent Roster format: No valid date columns found starting at Column K in Row 2 (expected dates like 07-Dec-26, 08-Dec-26, ...).',
    );
  } else if (dayColIndices.length > maxDays) {
    errors.push(`Roster has ${dayColIndices.length} day columns, exceeding MAX_ROSTER_DAYS (${maxDays}).`);
  }

  // 4. Validate Row 1 weekday labels align with each date column (and no stray text after the date block)
  if (dayColIndices.length > 0) {
    const weekdayMismatches: string[] = [];
    dayColIndices.forEach((colIdx, i) => {
      const rawDay = weekdayRow[colIdx] || '';
      const expectedDow = getYmdWeekdayIndex(dates[i]);
      const expectedName = WEEKDAY_NAMES[expectedDow];
      const parsedDow = WEEKDAY_MAP[rawDay.toLowerCase()];
      if (parsedDow === undefined) {
        weekdayMismatches.push(
          `Col ${colIndexToExcelLetter(colIdx)}: expected "${expectedName}", found "${rawDay || '(blank)'}"`,
        );
      } else if (parsedDow !== expectedDow) {
        weekdayMismatches.push(
          `Col ${colIndexToExcelLetter(colIdx)} (${headerRow[colIdx]}): expected "${expectedName}", found "${rawDay}"`,
        );
      }
    });
    if (weekdayMismatches.length > 0) {
      errors.push(
        `Invalid Agent Roster format: Row 1 weekday headers must match each date column in Row 2. Mismatch(es): ${weekdayMismatches.slice(0, 5).join('; ')}.`,
      );
    }

    const lastDateCol = dayColIndices[dayColIndices.length - 1];
    for (let c = lastDateCol + 1; c < weekdayRow.length; c++) {
      if (weekdayRow[c]) {
        errors.push(
          `Invalid Agent Roster format: Unexpected value "${weekdayRow[c]}" in Row 1 Column ${colIndexToExcelLetter(c)} after the date columns.`,
        );
      }
    }
  }

  // If the structural format itself is invalid, stop immediately and do not parse rows
  if (errors.length > 0) {
    return {
      dates: [],
      usedFallbackStartDate: false,
      rows: [],
      unknownEmpIds: [],
      invalidCells: [],
      errors,
    };
  }

  // 5. Parse agent rows starting at Row 3 (index 2).
  // Rows with empty EMP ID (blank separator rows or bottom summary rows like Roster / wo / PL / Roster %) are skipped.
  const knownMap = new Map(users.map((u) => [u.empId.toUpperCase(), u]));
  const tlByEmail = new Map(
    users
      .filter((u) => u.role === 'TL' && u.email)
      .map((u) => [u.email.toLowerCase(), u]),
  );
  const unknownMap = new Map<
    string,
    { empId: string; name: string; email: string; team: string; tlEmail?: string; teamLead?: string }
  >();
  const seenEmpIds = new Set<string>();
  const rows: ParsedRosterPreview['rows'] = [];
  const invalidCells: ParsedRosterPreview['invalidCells'] = [];

  for (let r = 2; r < grid.length; r++) {
    const line = grid[r];
    const empId = String(line[0] || '').trim().toUpperCase();
    if (!empId) continue;

    if (seenEmpIds.has(empId)) {
      errors.push(`Duplicate EMP ID "${empId}" found on row ${r + 1}. Each agent must appear only once.`);
      continue;
    }
    seenEmpIds.add(empId);

    const existing = knownMap.get(empId);
    const name = String(line[1] || '').trim() || existing?.name || empId;
    const email = String(line[2] || '').trim() || existing?.email || '';
    const batch = String(line[3] || '').trim();
    const teamLead = String(line[4] || '').trim();
    const tlEmail = String(line[5] || '').trim().toLowerCase();
    const am = String(line[6] || '').trim();
    const vendor = String(line[7] || '').trim();
    const shiftCode = String(line[8] || '').trim();
    const defaultShift = String(line[9] || '').trim();

    const matchedTl = tlEmail ? tlByEmail.get(tlEmail) : undefined;
    const team = existing?.team || matchedTl?.team || (batch && batch !== '#N/A' ? batch : '') || teamLead || 'Unassigned';

    if (!existing) {
      unknownMap.set(empId, { empId, name, email, team, tlEmail, teamLead });
    }

    const shifts: Record<string, string> = {};
    dayColIndices.forEach((colIdx, idx) => {
      const dateKey = dates[idx];
      const rawVal = String(line[colIdx] || '').trim();
      const norm = normalizeShiftCode(rawVal, shiftCodes);
      shifts[dateKey] = norm;
      if (!isValidShiftCode(norm, shiftCodes)) {
        invalidCells.push({ empId, date: dateKey, value: rawVal || '(blank)' });
      }
    });

    rows.push({
      empId,
      name,
      email,
      team,
      batch,
      teamLead,
      tlEmail,
      am,
      vendor,
      shiftCode,
      defaultShift,
      shifts,
    });
  }

  if (rows.length === 0) {
    errors.push('No agent rows found in the uploaded roster.');
  }

  return {
    dates,
    usedFallbackStartDate: false,
    rows,
    unknownEmpIds: Array.from(unknownMap.values()),
    invalidCells,
    errors,
  };
}

export function parseRosterMatrix(
  grid: string[][],
  fallbackStartDate: string | undefined,
  users: UserRecord[],
  shiftCodes: ShiftCodeRecord[],
  maxDays: number,
  uploadScope: 'AGENTS_ONLY' | 'SUPPORT_STAFF' = 'AGENTS_ONLY',
): ParsedRosterPreview {
  if (uploadScope === 'AGENTS_ONLY') {
    return parseStrictAgentRosterMatrix(grid, users, shiftCodes, maxDays);
  }

  const errors: string[] = [];
  if (grid.length < 2) {
    return {
      dates: [],
      usedFallbackStartDate: false,
      rows: [],
      unknownEmpIds: [],
      invalidCells: [],
      errors: ['Provide a header row and at least one employee row.'],
    };
  }

  const headers = grid[0].map((h) => String(h || '').replace(/^\uFEFF/, '').trim());
  const lower = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));

  const empIdIdx = lower.findIndex((h) => ['empid', 'employeeid', 'id', 'agentid'].includes(h));
  if (empIdIdx === -1) {
    return {
      dates: [],
      usedFallbackStartDate: false,
      rows: [],
      unknownEmpIds: [],
      invalidCells: [],
      errors: ['Missing required "Employee ID" (or "EmpID") column header.'],
    };
  }

  const nameIdx = lower.findIndex((h) => ['name', 'employeename', 'agentname', 'fullname'].includes(h));
  const emailIdx = lower.findIndex((h) => ['email', 'emailaddress', 'mail'].includes(h));
  const teamIdx = lower.findIndex((h) => ['team', 'queue', 'department', 'desk'].includes(h));
  const metaSet = new Set([empIdIdx, nameIdx, emailIdx, teamIdx].filter((i) => i >= 0));

  const dayColIndices: number[] = [];
  for (let c = 0; c < headers.length; c++) {
    if (!metaSet.has(c)) dayColIndices.push(c);
  }

  if (dayColIndices.length === 0) {
    return {
      dates: [],
      usedFallbackStartDate: false,
      rows: [],
      unknownEmpIds: [],
      invalidCells: [],
      errors: ['No day columns found after the employee metadata columns.'],
    };
  }

  if (dayColIndices.length > maxDays) {
    errors.push(`Roster has ${dayColIndices.length} day columns, exceeding MAX_ROSTER_DAYS (${maxDays}).`);
  }

  const parsedHeaderDates = dayColIndices.map((idx) => parseHeaderDate(headers[idx]));
  let dates: string[] = [];
  let usedFallbackStartDate = false;

  if (parsedHeaderDates.every((d) => d !== null)) {
    dates = parsedHeaderDates as string[];
  } else {
    if (!fallbackStartDate || !parseHeaderDate(fallbackStartDate)) {
      errors.push(
        'One or more day column headers could not be parsed as dates. Provide a valid "Start Date" to assign consecutive dates.',
      );
      dates = dayColIndices.map((_, i) => `Day ${i + 1}`);
    } else {
      const startYmd = parseHeaderDate(fallbackStartDate)!;
      dates = getDatesRange(startYmd, dayColIndices.length);
      usedFallbackStartDate = true;
    }
  }

  const knownMap = new Map(users.map((u) => [u.empId.toUpperCase(), u]));
  const unknownMap = new Map<string, { empId: string; name: string; email: string; team: string }>();
  const seenEmpIds = new Set<string>();
  const rows: ParsedRosterPreview['rows'] = [];
  const invalidCells: ParsedRosterPreview['invalidCells'] = [];

  for (let r = 1; r < grid.length; r++) {
    const line = grid[r];
    const empId = String(line[empIdIdx] || '').trim().toUpperCase();
    if (!empId) continue;
    if (seenEmpIds.has(empId)) {
      errors.push(`Duplicate Employee ID "${empId}" on row ${r + 1}.`);
      continue;
    }
    seenEmpIds.add(empId);

    const existing = knownMap.get(empId);
    const name = (nameIdx >= 0 ? line[nameIdx] : '') || existing?.name || empId;
    const email = (emailIdx >= 0 ? line[emailIdx] : '') || existing?.email || '';
    const team = (teamIdx >= 0 ? line[teamIdx] : '') || existing?.team || 'Unassigned';

    if (!existing) {
      unknownMap.set(empId, { empId, name, email, team });
    }

    const shifts: Record<string, string> = {};
    dayColIndices.forEach((colIdx, idx) => {
      const dateKey = dates[idx];
      const rawVal = String(line[colIdx] || '').trim();
      const norm = normalizeShiftCode(rawVal, shiftCodes);
      shifts[dateKey] = norm;
      if (!isValidShiftCode(norm, shiftCodes)) {
        invalidCells.push({ empId, date: dateKey, value: rawVal || '(blank)' });
      }
    });

    rows.push({ empId, name, email, team, shifts });
  }

  if (rows.length === 0) {
    errors.push('No employee rows found in the uploaded data.');
  }

  return {
    dates,
    usedFallbackStartDate,
    rows,
    unknownEmpIds: Array.from(unknownMap.values()),
    invalidCells,
    errors,
  };
}

export interface RequestInput {
  rosterId: string;
  type: RequestType;
  empId: string;
  peerEmpId?: string;
  date: string;
  date2?: string;
  newShift?: string;
  leaveType?: string;
  reason: string;
}

export interface ComputedRequestPlan {
  effects: CellEffect[];
  warnings: string[];
  onFloorImpact: Array<{ date: string; beforeCount: number; afterCount: number; belowMin: boolean }>;
}

export function computeRequestEffects(
  input: RequestInput,
  roster: RosterRecord,
  allShifts: RosterShiftRecord[],
  users: UserRecord[],
  shiftCodes: ShiftCodeRecord[],
  minOnFloor: number,
): ComputedRequestPlan {
  const validDates = new Set(getDatesRange(roster.startDate, roster.days));
  const empId = String(input.empId || '').trim().toUpperCase();
  const peerEmpId = String(input.peerEmpId || '').trim().toUpperCase();
  const userMap = new Map(users.map((u) => [u.empId.toUpperCase(), u]));
  const rosterShifts = allShifts.filter((s) => s.rosterId === roster.rosterId);

  const shiftIndex = new Map<string, RosterShiftRecord>();
  for (const s of rosterShifts) {
    shiftIndex.set(`${s.empId.toUpperCase()}|${s.date}`, s);
  }

  const getCell = (eId: string, dt: string): RosterShiftRecord => {
    const found = shiftIndex.get(`${eId.toUpperCase()}|${dt}`);
    if (!found) {
      throw new Error(`Employee ${eId} is not rostered on ${dt}.`);
    }
    return found;
  };

  if (!validDates.has(input.date)) {
    throw new Error(`Date ${input.date} is outside this roster (${roster.startDate}, ${roster.days} days).`);
  }

  const effects: CellEffect[] = [];
  const empName = userMap.get(empId)?.name || empId;

  switch (input.type) {
    case 'SWAP': {
      if (!peerEmpId) throw new Error('Swap partner is required for a SWAP request.');
      if (peerEmpId === empId) throw new Error('Swap partner must be a different employee.');
      const c1 = getCell(empId, input.date);
      const c2 = getCell(peerEmpId, input.date);
      if (c1.shift === c2.shift) {
        throw new Error(`Both employees already have the same shift (${c1.shift}) on ${input.date}.`);
      }
      const peerName = userMap.get(peerEmpId)?.name || peerEmpId;
      effects.push(
        { empId, empName, date: input.date, before: c1.shift, after: c2.shift },
        { empId: peerEmpId, empName: peerName, date: input.date, before: c2.shift, after: c1.shift },
      );
      break;
    }

    case 'LEAVE': {
      const fromDate = input.date;
      const toDate = input.date2 || input.date;
      if (!validDates.has(toDate)) {
        throw new Error(`End date ${toDate} is outside this roster.`);
      }
      if (toDate < fromDate) {
        throw new Error('Leave "To" date cannot be earlier than "From" date.');
      }
      if (!input.leaveType) {
        throw new Error('Leave type (Planned, Sick, Casual, or Emergency) is required.');
      }

      let cur = fromDate;
      while (cur <= toDate) {
        const cell = getCell(empId, cur);
        // Leave automatically skips existing WO days
        if (cell.shift.toUpperCase() !== 'WO' && cell.shift.toUpperCase() !== 'L') {
          effects.push({ empId, empName, date: cur, before: cell.shift, after: 'L' });
        }
        cur = addDaysYmd(cur, 1);
      }
      if (effects.length === 0) {
        throw new Error('No working days fall in the selected leave range (existing Week Offs and Leaves are skipped).');
      }
      break;
    }

    case 'COMP_OFF': {
      const cell = getCell(empId, input.date);
      if (cell.shift.toUpperCase() === 'CO') {
        throw new Error(`${empName} already has Comp Off (CO) on ${input.date}.`);
      }
      if (cell.shift.toUpperCase() === 'WO') {
        throw new Error(`Cannot apply Comp Off on an existing Week Off (${input.date}).`);
      }
      effects.push({ empId, empName, date: input.date, before: cell.shift, after: 'CO' });
      break;
    }

    case 'WO_CHANGE': {
      const currentWoDate = input.date;
      const newWoDate = String(input.date2 || '').trim();
      if (!newWoDate || !validDates.has(newWoDate)) {
        throw new Error('A valid New Week Off date inside the roster is required.');
      }
      if (newWoDate === currentWoDate) {
        throw new Error('New Week Off date must be different from the current Week Off date.');
      }
      const cOld = getCell(empId, currentWoDate);
      const cNew = getCell(empId, newWoDate);
      if (cOld.shift.toUpperCase() !== 'WO') {
        throw new Error(`Selected current WO date (${currentWoDate}) is "${cOld.shift}", not WO.`);
      }
      if (cNew.shift.toUpperCase() === 'WO') {
        throw new Error(`Target date (${newWoDate}) is already a Week Off.`);
      }
      effects.push(
        { empId, empName, date: currentWoDate, before: cOld.shift, after: cNew.shift },
        { empId, empName, date: newWoDate, before: cNew.shift, after: 'WO' },
      );
      break;
    }

    case 'SHIFT_CHANGE': {
      const targetShift = normalizeShiftCode(String(input.newShift || ''), shiftCodes);
      if (!isValidShiftCode(targetShift, shiftCodes)) {
        throw new Error('Please choose a valid shift code.');
      }
      const cell = getCell(empId, input.date);
      if (cell.shift === targetShift) {
        throw new Error(`${empName} already has shift ${targetShift} on ${input.date}.`);
      }
      effects.push({ empId, empName, date: input.date, before: cell.shift, after: targetShift });
      break;
    }

    default:
      throw new Error(`Unsupported request type: ${String(input.type)}`);
  }

  // Calculate "On floor" impact per affected date
  const affectedDates = Array.from(new Set(effects.map((e) => e.date))).sort();
  const warnings: string[] = [];
  const onFloorImpact: ComputedRequestPlan['onFloorImpact'] = [];

  for (const dt of affectedDates) {
    const dayShifts = rosterShifts.filter((s) => s.date === dt);
    const beforeCount = dayShifts.filter((s) => isWorkingShift(s.shift, shiftCodes)).length;
    let delta = 0;
    for (const eff of effects.filter((e) => e.date === dt)) {
      const wasWork = isWorkingShift(eff.before, shiftCodes) ? 1 : 0;
      const willWork = isWorkingShift(eff.after, shiftCodes) ? 1 : 0;
      delta += willWork - wasWork;
    }
    const afterCount = beforeCount + delta;
    const belowMin = afterCount < minOnFloor;
    onFloorImpact.push({ date: dt, beforeCount, afterCount, belowMin });
    if (belowMin) {
      warnings.push(
        `On-floor headcount on ${dt} will drop to ${afterCount} (below MIN_ON_FLOOR=${minOnFloor}).`,
      );
    }
  }

  return { effects, warnings, onFloorImpact };
}

export interface ConflictDetail {
  empId: string;
  date: string;
  expectedBefore: string;
  currentShift: string;
  plannedAfter: string;
}

export function checkRequestConflicts(
  req: ChangeRequestRecord,
  roster: RosterRecord,
  allShifts: RosterShiftRecord[],
  users: UserRecord[],
  shiftCodes: ShiftCodeRecord[],
  minOnFloor: number,
): { conflicts: ConflictDetail[]; recomputedEffects: CellEffect[]; warnings: string[] } {
  let savedEffects: CellEffect[] = [];
  try {
    savedEffects = JSON.parse(req.effectJson || '[]') as CellEffect[];
  } catch {
    savedEffects = [];
  }

  const shiftIndex = new Map<string, RosterShiftRecord>();
  for (const s of allShifts) {
    if (s.rosterId === roster.rosterId) {
      shiftIndex.set(`${s.empId.toUpperCase()}|${s.date}`, s);
    }
  }

  const conflicts: ConflictDetail[] = [];
  for (const eff of savedEffects) {
    const current = shiftIndex.get(`${eff.empId.toUpperCase()}|${eff.date}`);
    const curVal = current ? current.shift : '(missing)';
    if (curVal !== eff.before) {
      conflicts.push({
        empId: eff.empId,
        date: eff.date,
        expectedBefore: eff.before,
        currentShift: curVal,
        plannedAfter: eff.after,
      });
    }
  }

  // Try recomputing from live roster state
  let recomputedEffects = savedEffects;
  let warnings: string[] = [];
  try {
    const plan = computeRequestEffects(
      {
        rosterId: req.rosterId,
        type: req.type,
        empId: req.empId,
        peerEmpId: req.peerEmpId,
        date: req.date,
        date2: req.date2,
        newShift: req.newShift,
        leaveType: req.leaveType,
        reason: req.reason,
      },
      roster,
      allShifts,
      users,
      shiftCodes,
      minOnFloor,
    );
    recomputedEffects = plan.effects;
    warnings = plan.warnings;
  } catch (err) {
    warnings.push(err instanceof Error ? err.message : 'Live roster changed since request was raised.');
  }

  return { conflicts, recomputedEffects, warnings };
}
