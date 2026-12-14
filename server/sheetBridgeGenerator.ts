/**
 * Generates the standalone Google Apps Script bridge (`CentralizedSheetDB.gs`).
 *
 * Zero Firebase / Zero Google OAuth / Zero manual Google Sheet creation needed:
 *   1. Super Admin opens https://script.new, pastes this script, and deploys as Web App
 *      (Execute as: Me, Who has access: Anyone).
 *   2. Super Admin pastes ONLY the deployed /exec Web App URL into Roster & Attendance Desk
 *      and clicks "Create Sheet & Initiate Hardcode".
 *   3. This script automatically creates the centralized Google Sheet with all 12 database tabs,
 *      permanently locks its Spreadsheet ID in ScriptProperties, and syncs live data for all users.
 */

function escapeJsSingleQuoted(val: string): string {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, '');
}

export function generateCentralizedSheetBridgeScript(input: {
  spreadsheetId?: string;
  bridgeSecret: string;
  defaultSheetTitle?: string;
}): string {
  const safeSheetId = escapeJsSingleQuoted(input.spreadsheetId || '');
  const safeSecret = escapeJsSingleQuoted(input.bridgeSecret);
  const safeTitle = escapeJsSingleQuoted(
    input.defaultSheetTitle || 'Vertex Global Services — Roster & Attendance Master DB',
  );

  return `/**
 * ============================================================================
 * Vertex Global Services — Roster & Attendance Desk
 * AUTO-CREATING CENTRALIZED GOOGLE SHEET DATABASE BRIDGE
 * (Zero Firebase · Zero User Google Login · Auto-Creates Master Google Sheet)
 * ============================================================================
 * SUPER SIMPLE 2-STEP SETUP:
 *   1. Open https://script.new -> replace Code.gs with this script -> click Save.
 *   2. Click Deploy -> New deployment -> Select type: Web app
 *        - Description    : Centralized Roster Database
 *        - Execute as     : Me (your Google account)
 *        - Who has access : Anyone
 *      Click Deploy, approve the one-time prompt, and copy the Web app URL (/exec).
 *   3. Paste that Web app URL into Roster Desk -> Google Sheet DB and click
 *      "Create Sheet & Initiate Hardcode".
 *
 * The script will AUTOMATICALLY create your Master Google Sheet with all 12
 * database tabs, lock its ID permanently, and centralize it for ALL users.
 */

var HARDCODED_SPREADSHEET_ID = '${safeSheetId}';
var DEFAULT_SHEET_TITLE = '${safeTitle}';
var BRIDGE_SECRET = '${safeSecret}';
var SNAPSHOT_SHEET_NAME = '_SystemSnapshot';
var CHUNK_SIZE = 40000;
var LOCK_TIMEOUT_MS = 25000;

var DATABASE_TABS = [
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
  'Notifications'
];

/**
 * Resolves the locked Master Google Sheet, or automatically creates a brand-new
 * centralized Google Sheet on first run and permanently locks its ID in ScriptProperties.
 */
function getOrCreateMasterSpreadsheet_(requestedTitle, requestedSheetId) {
  var props = PropertiesService.getScriptProperties();

  // 1. Explicit hardcoded ID in script takes highest priority
  if (HARDCODED_SPREADSHEET_ID && String(HARDCODED_SPREADSHEET_ID).trim()) {
    return {
      ss: SpreadsheetApp.openById(String(HARDCODED_SPREADSHEET_ID).trim()),
      createdNew: false
    };
  }

  // 2. If caller passed a specific existing Sheet ID during bootstrap, lock it
  if (requestedSheetId && String(requestedSheetId).trim()) {
    var cleanReqId = String(requestedSheetId).trim();
    var existingByReq = SpreadsheetApp.openById(cleanReqId);
    props.setProperty('MASTER_SPREADSHEET_ID', existingByReq.getId());
    return { ss: existingByReq, createdNew: false };
  }

  // 3. Previously auto-created & locked Sheet ID in ScriptProperties
  var savedId = props.getProperty('MASTER_SPREADSHEET_ID');
  if (savedId && String(savedId).trim()) {
    try {
      return {
        ss: SpreadsheetApp.openById(String(savedId).trim()),
        createdNew: false
      };
    } catch (ignore) {
      // If previously saved sheet was deleted, fall through to create a fresh one
    }
  }

  // 4. Auto-create a brand-new centralized Master Google Sheet
  var title = (requestedTitle && String(requestedTitle).trim()) || DEFAULT_SHEET_TITLE;
  var created = SpreadsheetApp.create(title);
  props.setProperty('MASTER_SPREADSHEET_ID', created.getId());
  return { ss: created, createdNew: true };
}

/**
 * Constant-time string comparison for the bridge secret.
 */
function verifySecret_(incoming) {
  var a = String(incoming || '');
  var b = String(BRIDGE_SECRET || '');
  if (!b || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < b.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Optional manual helper: run directly from Apps Script editor to create the Sheet immediately.
 */
function createMasterSheetNow() {
  var result = getOrCreateMasterSpreadsheet_(DEFAULT_SHEET_TITLE, '');
  ensureTabsExist_(result.ss);
  Logger.log('Master Google Sheet Ready: ' + result.ss.getName());
  Logger.log('Spreadsheet ID : ' + result.ss.getId());
  Logger.log('Spreadsheet URL: ' + result.ss.getUrl());
}

function ensureTabsExist_(ss) {
  for (var i = 0; i < DATABASE_TABS.length; i++) {
    var name = DATABASE_TABS[i];
    if (!ss.getSheetByName(name)) {
      ss.insertSheet(name);
    }
  }
  var snap = ss.getSheetByName(SNAPSHOT_SHEET_NAME);
  if (!snap) {
    snap = ss.insertSheet(SNAPSHOT_SHEET_NAME);
    snap.getRange(1, 1, 1, 3).setValues([['UpdatedAt', 'ChunkIndex', 'PayloadChunk']]);
    try { snap.hideSheet(); } catch (ignore) {}
  }
  // Remove blank default "Sheet1" if it is still empty
  var defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1 && defaultSheet.getLastRow() === 0) {
    try { ss.deleteSheet(defaultSheet); } catch (ignore) {}
  }
}

function getTabCounts_(ss) {
  var counts = {};
  for (var i = 0; i < DATABASE_TABS.length; i++) {
    var sh = ss.getSheetByName(DATABASE_TABS[i]);
    counts[DATABASE_TABS[i]] = sh ? Math.max(0, sh.getLastRow() - 1) : 0;
  }
  return counts;
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Health check endpoint (does not expose any database records).
 */
function doGet() {
  var props = PropertiesService.getScriptProperties();
  var lockedId = HARDCODED_SPREADSHEET_ID || props.getProperty('MASTER_SPREADSHEET_ID') || '';
  return jsonOut_({
    ok: true,
    service: 'RosterDeskCentralizedSheetBridge',
    masterSheetReady: Boolean(lockedId)
  });
}

/**
 * Main POST bridge called exclusively by the Roster & Attendance Desk server.
 */
function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var body = JSON.parse(raw);

    if (!verifySecret_(body.secret)) {
      return jsonOut_({ ok: false, error: 'Unauthorized: invalid bridge secret.' });
    }

    var action = String(body.action || '').toLowerCase();

    if (action === 'bootstrap' || action === 'ping') {
      var lock = LockService.getScriptLock();
      if (!lock.tryLock(LOCK_TIMEOUT_MS)) {
        return jsonOut_({ ok: false, error: 'Sheet is busy initializing. Please retry in a moment.' });
      }
      try {
        var resolved = getOrCreateMasterSpreadsheet_(body.sheetTitle || '', body.spreadsheetId || '');
        var ss = resolved.ss;
        ensureTabsExist_(ss);
        var snapSheet = ss.getSheetByName(SNAPSHOT_SHEET_NAME);
        var hasSnapshot = snapSheet && snapSheet.getLastRow() >= 2;
        return jsonOut_({
          ok: true,
          createdNew: resolved.createdNew,
          spreadsheetId: ss.getId(),
          spreadsheetName: ss.getName(),
          spreadsheetUrl: ss.getUrl(),
          hasSnapshot: Boolean(hasSnapshot),
          tabCounts: getTabCounts_(ss)
        });
      } finally {
        lock.releaseLock();
      }
    }

    if (action === 'pull') {
      var pullResolved = getOrCreateMasterSpreadsheet_('', body.spreadsheetId || '');
      var pullSs = pullResolved.ss;
      ensureTabsExist_(pullSs);
      var snap = pullSs.getSheetByName(SNAPSHOT_SHEET_NAME);
      var lastRow = snap.getLastRow();
      if (lastRow < 2) {
        return jsonOut_({
          ok: true,
          empty: true,
          spreadsheetId: pullSs.getId(),
          spreadsheetName: pullSs.getName(),
          spreadsheetUrl: pullSs.getUrl()
        });
      }
      var rows = snap.getRange(2, 1, lastRow - 1, 3).getValues();
      rows.sort(function (a, b) {
        return Number(a[1]) - Number(b[1]);
      });
      var joined = '';
      var updatedAt = String(rows[0][0] || '');
      for (var r = 0; r < rows.length; r++) {
        joined += String(rows[r][2] || '');
      }
      var db = JSON.parse(joined);
      var usersSheet = pullSs.getSheetByName('Users');
      var usersSheetRows = [];
      if (usersSheet && usersSheet.getLastRow() >= 2 && usersSheet.getLastColumn() >= 1) {
        usersSheetRows = usersSheet
          .getRange(1, 1, usersSheet.getLastRow(), usersSheet.getLastColumn())
          .getDisplayValues();
      }
      return jsonOut_({
        ok: true,
        empty: false,
        updatedAt: updatedAt,
        spreadsheetId: pullSs.getId(),
        spreadsheetName: pullSs.getName(),
        spreadsheetUrl: pullSs.getUrl(),
        db: db,
        usersSheetRows: usersSheetRows
      });
    }

    if (action === 'push') {
      var pushLock = LockService.getScriptLock();
      if (!pushLock.tryLock(LOCK_TIMEOUT_MS)) {
        return jsonOut_({ ok: false, error: 'Sheet is busy syncing another write. Please retry.' });
      }
      try {
        var pushResolved = getOrCreateMasterSpreadsheet_(body.sheetTitle || '', body.spreadsheetId || '');
        var pushSs = pushResolved.ss;
        ensureTabsExist_(pushSs);

        // 1. Write full-fidelity chunked snapshot into hidden _SystemSnapshot tab
        var snapshotJson = String(body.snapshotJson || '');
        if (!snapshotJson) {
          return jsonOut_({ ok: false, error: 'Missing snapshotJson payload.' });
        }
        var nowIso = new Date().toISOString();
        var chunkRows = [];
        for (var offset = 0, idx = 0; offset < snapshotJson.length; offset += CHUNK_SIZE, idx++) {
          chunkRows.push([nowIso, idx, snapshotJson.slice(offset, offset + CHUNK_SIZE)]);
        }
        var snapTab = pushSs.getSheetByName(SNAPSHOT_SHEET_NAME);
        snapTab.clearContents();
        snapTab.getRange(1, 1, 1, 3).setValues([['UpdatedAt', 'ChunkIndex', 'PayloadChunk']]);
        if (chunkRows.length > 0) {
          var snapRange = snapTab.getRange(2, 1, chunkRows.length, 3);
          snapRange.setNumberFormat('@');
          snapRange.setValues(chunkRows);
        }
        try { snapTab.hideSheet(); } catch (ignore) {}

        // 2. Write all 12 human-readable database tabs cleanly
        var tables = body.tables || {};
        var tabCounts = {};
        for (var t = 0; t < DATABASE_TABS.length; t++) {
          var tabName = DATABASE_TABS[t];
          var matrix = tables[tabName];
          if (!Array.isArray(matrix) || matrix.length === 0) continue;

          var sheet = pushSs.getSheetByName(tabName) || pushSs.insertSheet(tabName);
          var numRows = matrix.length;
          var numCols = matrix[0].length;
          sheet.clearContents();
          var writeRange = sheet.getRange(1, 1, numRows, numCols);
          writeRange.setNumberFormat('@');
          writeRange.setValues(matrix);

          // Style header row cleanly
          var headerRange = sheet.getRange(1, 1, 1, numCols);
          headerRange.setFontWeight('bold').setBackground('#E2E8F0').setFontColor('#0F172A');
          sheet.setFrozenRows(1);
          tabCounts[tabName] = Math.max(0, numRows - 1);
        }

        SpreadsheetApp.flush();
        return jsonOut_({
          ok: true,
          syncedAt: nowIso,
          spreadsheetId: pushSs.getId(),
          spreadsheetName: pushSs.getName(),
          spreadsheetUrl: pushSs.getUrl(),
          tabCounts: tabCounts
        });
      } finally {
        pushLock.releaseLock();
      }
    }

    return jsonOut_({ ok: false, error: 'Unsupported action: ' + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}
`;
}
