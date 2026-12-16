import JSZip from 'jszip';

// Keep the Bearer session token strictly in JavaScript memory (never localStorage or sessionStorage)
let authToken: string | null = null;
type SessionRevokedHandler = (reason: string, code?: string) => void;
let sessionRevokedHandler: SessionRevokedHandler | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setSessionRevokedHandler(handler: SessionRevokedHandler | null): void {
  sessionRevokedHandler = handler;
}

export interface ApiError extends Error {
  status?: number;
  conflict?: boolean;
  conflicts?: unknown[];
  code?: string;
  approvedLeaveMismatches?: unknown[];
}

const PUBLIC_AUTH_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/bootstrap',
  '/api/auth/status',
  '/api/auth/logout',
]);

export function getAppBasePath(): string {
  if (typeof window !== 'undefined') {
    const pathname = window.location.pathname || '/';
    if (pathname === '/rosterdesk' || pathname.startsWith('/rosterdesk/')) {
      return '/rosterdesk';
    }
  }
  const viteBase = String(import.meta.env.BASE_URL || '/').trim();
  if (viteBase && viteBase !== '/' && viteBase !== '.' && viteBase !== './') {
    const normalized = `/${viteBase.replace(/^\/+|\/+$/g, '')}`;
    return normalized === '/' ? '' : normalized;
  }
  return '';
}

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const clean = path.startsWith('/') ? path : `/${path}`;
  const base = getAppBasePath();
  return base ? `${base}${clean}` : clean;
}

export function appAssetUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  const base = getAppBasePath();
  return base ? `${base}/${clean}` : `/${clean}`;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    silent?: boolean;
  } = {},
): Promise<T> {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'RosterDesk',
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  const res = await fetch(apiUrl(path), {
    method,
    headers,
    credentials: 'same-origin',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const payload = await res.json().catch(() => ({ ok: false, error: 'Unexpected server response.' }));
  if (!res.ok || payload.ok === false) {
    const err: ApiError = new Error(payload.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.conflict = Boolean(payload.conflict);
    err.conflicts = payload.conflicts;
    err.code = payload.code;
    err.approvedLeaveMismatches = payload.approvedLeaveMismatches;

    const cleanPath = path.split('?')[0];
    if (
      sessionRevokedHandler &&
      !PUBLIC_AUTH_PATHS.has(cleanPath) &&
      (payload.code === 'ACCOUNT_INACTIVE' || (res.status === 401 && cleanPath !== '/api/auth/me'))
    ) {
      sessionRevokedHandler(err.message, payload.code || 'SESSION_EXPIRED');
    }

    throw err;
  }

  return payload.data as T;
}

export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function xmlEscape(val: string): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetters(idx: number): string {
  let n = idx + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(rows: string[][], colWidths?: number[]): string {
  const colsXml =
    colWidths && colWidths.length > 0
      ? `<cols>${colWidths
          .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
          .join('')}</cols>`
      : '';

  const rowsXml = rows
    .map((row, rIdx) => {
      const rowNum = rIdx + 1;
      const cellsXml = row
        .map((cell, cIdx) => {
          const ref = `${colIndexToLetters(cIdx)}${rowNum}`;
          const styleAttr = rIdx === 0 ? ' s="1"' : '';
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${xmlEscape(cell)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('');

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    colsXml +
    `<sheetData>${rowsXml}</sheetData>` +
    '</worksheet>'
  );
}

/**
 * Generates and downloads a real OpenXML .xlsx workbook with styled headers
 * (supports multiple tabs and round-trips cleanly with parseXlsxFileToMatrix).
 */
export async function downloadXlsxWorkbook(
  filename: string,
  sheets: Array<{ name: string; rows: string[][]; colWidths?: number[] }>,
): Promise<void> {
  const zip = new JSZip();

  const sheetOverrides = sheets
    .map(
      (_s, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');

  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheetOverrides +
      '</Types>',
  );

  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
  );

  const sheetsXml = sheets
    .map(
      (s, idx) =>
        `<sheet name="${xmlEscape(s.name.slice(0, 31))}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
    )
    .join('');

  zip.file(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${sheetsXml}</sheets>` +
      '</workbook>',
  );

  const relsXml = [
    ...sheets.map(
      (_s, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    ),
    `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  ].join('');

  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      relsXml +
      '</Relationships>',
  );

  zip.file(
    'xl/styles.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2">' +
      '<font><sz val="11"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>' +
      '</fonts>' +
      '<fills count="3">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '</cellXfs>' +
      '</styleSheet>',
  );

  sheets.forEach((s, idx) => {
    zip.file(`xl/worksheets/sheet${idx + 1}.xml`, buildWorksheetXml(s.rows, s.colWidths));
  });

  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Lightweight, zero-eval browser XLSX first-worksheet parser built on JSZip + DOMParser.
 */
export async function parseXlsxFileToMatrix(file: File): Promise<string[][]> {
  const zip = await JSZip.loadAsync(file);
  const sharedStringsFile = zip.file('xl/sharedStrings.xml');
  const sharedStrings: string[] = [];

  if (sharedStringsFile) {
    const xml = await sharedStringsFile.async('text');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const siNodes = Array.from(doc.getElementsByTagName('si'));
    for (const si of siNodes) {
      const tNodes = Array.from(si.getElementsByTagName('t'));
      sharedStrings.push(tNodes.map((n) => n.textContent || '').join(''));
    }
  }

  const sheetFile =
    zip.file('xl/worksheets/sheet1.xml') ||
    Object.values(zip.files).find((f) => f.name.startsWith('xl/worksheets/sheet') && f.name.endsWith('.xml'));
  if (!sheetFile) {
    throw new Error('Could not find a worksheet inside this .xlsx file.');
  }

  const sheetXml = await sheetFile.async('text');
  const doc = new DOMParser().parseFromString(sheetXml, 'application/xml');
  const rowNodes = Array.from(doc.getElementsByTagName('row'));
  const matrix: string[][] = [];

  const colRefToIndex = (ref: string): number => {
    const letters = ref.replace(/\d+/g, '').toUpperCase();
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
      idx = idx * 26 + (letters.charCodeAt(i) - 64);
    }
    return Math.max(0, idx - 1);
  };

  for (const rowNode of rowNodes) {
    const cells = Array.from(rowNode.getElementsByTagName('c'));
    const rowValues: string[] = [];
    for (const cell of cells) {
      const ref = cell.getAttribute('r') || '';
      const colIdx = ref ? colRefToIndex(ref) : rowValues.length;
      const cellType = cell.getAttribute('t') || '';
      let val = '';
      if (cellType === 's') {
        const vNode = cell.getElementsByTagName('v')[0];
        const idx = Number(vNode?.textContent || -1);
        val = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
      } else if (cellType === 'inlineStr') {
        const tNodes = Array.from(cell.getElementsByTagName('t'));
        val = tNodes.map((n) => n.textContent || '').join('');
      } else {
        const vNode = cell.getElementsByTagName('v')[0];
        val = vNode?.textContent || '';
      }
      rowValues[colIdx] = val.trim();
    }
    if (rowValues.some((v) => v && v.trim() !== '')) {
      for (let i = 0; i < rowValues.length; i++) {
        if (rowValues[i] === undefined) rowValues[i] = '';
      }
      matrix.push(rowValues);
    }
  }

  return matrix;
}

export function formatShortDate(ymd: string): { dayLabel: string; weekday: string } {
  const parts = ymd.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return { dayLabel: ymd, weekday: '' };
  }
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    dayLabel: `${String(parts[2]).padStart(2, '0')} ${months[parts[1] - 1]}`,
    weekday: weekdays[dt.getUTCDay()],
  };
}

export function formatTimestamp(iso: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatRemainingWindow(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'Window closed';
  const totalMinutes = Math.floor(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${Math.max(1, minutes)}m remaining`;
  return `${hours}h ${String(minutes).padStart(2, '0')}m remaining`;
}

export function getShiftStyleClasses(code: string): string {
  const c = String(code || '').trim().toUpperCase();
  if (c === 'WO') return 'shift-wo-hatch text-slate-600 font-medium border-slate-300/75';
  if (c === 'L') return 'bg-gradient-to-b from-rose-50 to-rose-100/80 text-rose-800 font-semibold border-rose-200/90';
  if (c === 'CO') return 'bg-gradient-to-b from-amber-50 to-amber-100/75 text-amber-900 font-semibold ring-1 ring-inset ring-amber-300/90';
  if (c.startsWith('06:') || c.startsWith('07:') || c.startsWith('08:')) {
    return 'bg-gradient-to-b from-blue-50 to-blue-100/75 text-blue-900 font-semibold border-blue-200/85';
  }
  if (c.startsWith('09:') || c.startsWith('10:')) {
    return 'bg-gradient-to-b from-indigo-50 to-indigo-100/80 text-indigo-900 font-semibold border-indigo-200/85';
  }
  if (c.startsWith('11:') || c.startsWith('12:')) {
    return 'bg-gradient-to-b from-emerald-50 to-emerald-100/75 text-teal-900 font-semibold border-emerald-200/85';
  }
  if (c.startsWith('13:') || c.startsWith('14:') || c.startsWith('15:') || c.startsWith('16:')) {
    return 'bg-gradient-to-b from-violet-50 to-violet-100/80 text-violet-950 font-semibold border-violet-200/85';
  }
  if (c.startsWith('20:') || c.startsWith('21:') || c.startsWith('22:') || c.startsWith('23:')) {
    return 'bg-gradient-to-b from-slate-200 to-slate-300/80 text-slate-800 font-semibold border-slate-300';
  }
  return 'bg-slate-50 text-slate-800 border-slate-200';
}

export function roleLabel(role: string): string {
  switch (role) {
    case 'SUPER_ADMIN':
      return 'Super Admin';
    case 'MANAGER':
      return 'Operations Manager';
    case 'WFM':
      return 'Workforce Planner';
    case 'TL':
      return 'Team Lead';
    case 'SUPPORT_STAFF':
      return 'Support Staff';
    case 'AGENT':
      return 'Agent';
    case 'OTHERS':
      return 'Others';
    default:
      return role;
  }
}

export function statusTextColor(status: string): string {
  switch (status) {
    case 'APPROVED':
    case 'ACTIVE':
      return 'text-teal-700';
    case 'REVIEW':
    case 'PENDING_APPROVAL':
    case 'PENDING_MANAGER':
      return 'text-amber-700';
    case 'REJECTED':
    case 'INACTIVE':
      return 'text-rose-700';
    default:
      return 'text-slate-600';
  }
}

export const REQUEST_BLACKOUT_START = '2026-12-24';
export const REQUEST_BLACKOUT_END = '2027-01-01';
export const REQUEST_BLACKOUT_LABEL = "24th Dec'2026 to 1st Jan'2027";

export function isBlackoutDate(ymd: string): boolean {
  const clean = String(ymd || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  return clean >= REQUEST_BLACKOUT_START && clean <= REQUEST_BLACKOUT_END;
}

export function rangeHasBlackoutDate(startYmd: string, endYmd?: string): boolean {
  const s = String(startYmd || '').trim();
  const e = String(endYmd || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return isBlackoutDate(e);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e) || e === s) {
    return isBlackoutDate(s);
  }
  const from = s <= e ? s : e;
  const to = s <= e ? e : s;
  return from <= REQUEST_BLACKOUT_END && to >= REQUEST_BLACKOUT_START;
}

