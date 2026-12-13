export interface GasFileEntry {
  filename: string;
  category: 'manifest' | 'server' | 'client';
  description: string;
  content: string;
}

export const GAS_CORE_FILES: GasFileEntry[] = [
  {
    filename: 'appsscript.json',
    category: 'manifest',
    description: 'Apps Script project manifest with V8 runtime, Asia/Kolkata timezone, and least-privilege OAuth scopes.',
    content: `{
  "timeZone": "Asia/Kolkata",
  "dependencies": {},
  "exceptionLogging": "STACKDRIVER",
  "runtimeVersion": "V8",
  "webapp": {
    "executeAs": "USER_DEPLOYING",
    "access": "ANYONE_ANONYMOUS"
  },
  "oauthScopes": [
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/script.send_mail",
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/script.container.ui"
  ]
}
`,
  },
  {
    filename: 'Code.gs',
    category: 'server',
    description: 'Web app entry point (doGet), HTML include helper, Sheet onOpen menu, and automated database setup().',
    content: `/**
 * @fileoverview Roster & Attendance Desk entry points: doGet, include, onOpen menu, and setup().
 */

/** Default Super Admin details used if setup() runs outside the Spreadsheet UI. */
var DEFAULT_SUPER_ADMIN_EMPID = 'rahul.hajong@vertexgroupofcompanies.com';
var DEFAULT_SUPER_ADMIN_NAME = 'Rahul Hajong';
var DEFAULT_SUPER_ADMIN_EMAIL = 'rahul.hajong@vertexgroupofcompanies.com';

/**
 * Serves the single-page Roster & Attendance Desk web application.
 * @param {GoogleAppsScript.Events.DoGet} e
 * @return {GoogleAppsScript.HTML.HtmlOutput}
 */
function doGet(e) {
  var template = HtmlService.createTemplateFromFile('Index');
  template.orgName = getSettingValue('ORG_NAME', 'Vertex Global Services');
  return template
    .evaluate()
    .setTitle('Roster & Attendance Desk — Vertex Global Services')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/**
 * Pulls in Styles.html or JavaScript.html inside Index.html.
 * @param {string} filename
 * @return {string}
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Adds the Roster & Attendance Desk menu to the bound Google Sheet.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Roster & Attendance Desk')
    .addItem('Run Initial Setup', 'setup')
    .addItem('Open Web App URL', 'showWebAppUrlDialog')
    .addToUi();
}

/**
 * Displays the deployed Web App URL inside the Sheet UI.
 */
function showWebAppUrlDialog() {
  var url = ScriptApp.getService().getUrl() || 'Not deployed yet. Go to Deploy > New deployment > Web app.';
  var ui = SpreadsheetApp.getUi();
  ui.alert('Roster & Attendance Desk Web App URL', url, ui.ButtonSet.OK);
}

/**
 * Creates all required sheets, headers, default ShiftCodes, Settings, and seeds the
 * Super Admin account with a random temporary password printed to the execution log.
 */
function setup() {
  return withScriptLock_(function () {
    var ss = getSpreadsheet_();
    if (!ss) {
      throw new Error('Set HARDCODED_SPREADSHEET_ID in Db.gs or run setup() from a bound Google Sheet.');
    }

    var schemas = getSheetSchemas_();
    Object.keys(schemas).forEach(function (name) {
      var sheet = ss.getSheetByName(name);
      if (!sheet) {
        sheet = ss.insertSheet(name);
      }
      if (sheet.getLastRow() === 0) {
        var headers = schemas[name];
        sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
        sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#E2E8F0');
        sheet.setFrozenRows(1);
      }
    });

    // Determine Super Admin identity (prompt if running interactively in Sheets UI)
    var saEmail = Session.getActiveUser().getEmail() || DEFAULT_SUPER_ADMIN_EMAIL;
    var saName = DEFAULT_SUPER_ADMIN_NAME;
    var saEmpId = DEFAULT_SUPER_ADMIN_EMPID;

    try {
      var ui = SpreadsheetApp.getUi();
      var res = ui.prompt(
        'Roster Desk Setup — Super Admin',
        'Enter Super Admin email (blank keeps ' + saEmail + '):',
        ui.ButtonSet.OK_CANCEL
      );
      if (res.getSelectedButton() === ui.Button.OK && res.getResponseText().trim()) {
        saEmail = res.getResponseText().trim().toLowerCase();
      }
    } catch (ignore) {
      // Running from Apps Script editor without active Sheets UI
    }

    // Seed ShiftCodes if empty
    var shiftSheet = ss.getSheetByName('ShiftCodes');
    if (shiftSheet.getLastRow() <= 1) {
      var defaultShifts = [
        ['WO', 'Week Off', 'WO', '', '', '#E2E8F0'],
        ['L', 'Leave', 'LEAVE', '', '', '#FEE2E2'],
        ['CO', 'Comp Off', 'COMP_OFF', '', '', '#FEF3C7'],
        ['07:00-16:00', 'Morning Shift', 'WORK', '07:00', '16:00', '#DBEAFE'],
        ['09:00-18:00', 'General Day', 'WORK', '09:00', '18:00', '#E0F2FE'],
        ['11:00-20:00', 'Mid-Day Shift', 'WORK', '11:00', '20:00', '#CCFBF1'],
        ['14:00-23:00', 'Evening Shift', 'WORK', '14:00', '23:00', '#EDE9FE'],
        ['22:00-07:00', 'Night Shift', 'WORK', '22:00', '07:00', '#1E293B']
      ];
      shiftSheet.getRange(2, 1, defaultShifts.length, 6).setValues(defaultShifts);
    }

    // Seed Settings if empty
    var settingsSheet = ss.getSheetByName('Settings');
    if (settingsSheet.getLastRow() <= 1) {
      var defaultSettings = [
        ['SUPER_ADMIN_EMAIL', saEmail],
        ['SUPER_ADMIN_EMPID', saEmpId],
        ['AUTH_MODE', 'BOTH'],
        ['ORG_NAME', 'Vertex Global Services'],
        ['SEND_EMAILS', 'TRUE'],
        ['MAX_ROSTER_DAYS', '31'],
        ['MIN_ON_FLOOR', '6'],
        ['TIMEZONE', 'Asia/Kolkata']
      ];
      settingsSheet.getRange(2, 1, defaultSettings.length, 2).setValues(defaultSettings);
    }

    // Seed Super Admin user if Users has no SUPER_ADMIN
    var existingUsers = getRows('Users');
    var hasSuperAdmin = existingUsers.some(function (u) {
      return String(u.Role).toUpperCase() === 'SUPER_ADMIN';
    });

    var tempPassword = null;
    if (!hasSuperAdmin) {
      tempPassword = generateRandomPassword_(12);
      var salt = generateSalt_();
      var hash = hashPasswordSha256_(tempPassword, salt);
      var now = formatTimestamp_();
      insertRow('Users', {
        EmpID: saEmpId,
        Name: saName,
        Email: saEmail,
        Role: 'SUPER_ADMIN',
        Team: 'Operations HQ',
        TL_ID: '',
        Status: 'ACTIVE',
        PasswordHash: hash,
        Salt: salt,
        MustChangePwd: 'TRUE',
        FailedAttempts: 0,
        LockedUntil: '',
        CreatedAt: now,
        UpdatedAt: now
      });
      writeAudit_(saEmpId, 'SUPER_ADMIN', 'SETUP', 'System', 'INIT', 'Initialized sheets and seeded Super Admin ' + saEmpId);
      Logger.log('=======================================================');
      Logger.log('ROSTER DESK INITIAL SUPER ADMIN CREDENTIALS');
      Logger.log('Employee ID : ' + saEmpId);
      Logger.log('Email       : ' + saEmail);
      Logger.log('Temp Pwd    : ' + tempPassword);
      Logger.log('You will be forced to change this password on first login.');
      Logger.log('=======================================================');
    }

    clearCaches_();
    return {
      ok: true,
      data: {
        message: 'Setup complete.',
        superAdminEmpId: saEmpId,
        superAdminEmail: saEmail,
        tempPasswordPrintedToLogs: Boolean(tempPassword)
      }
    };
  });
}

/**
 * Returns initial client bootstrap metadata (no auth required).
 * @return {Object}
 */
function getPublicConfig() {
  try {
    var settings = getSettingsMap_();
    return {
      ok: true,
      data: {
        orgName: settings.ORG_NAME || 'Vertex Global Services',
        authMode: settings.AUTH_MODE || 'BOTH',
        timezone: settings.TIMEZONE || 'Asia/Kolkata'
      }
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Returns dashboard KPIs and workflow timeline for the authenticated user.
 * @param {string} token
 * @return {Object}
 */
function getDashboardData(token) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT']);
    var rosters = getRows('Rosters');
    var visibleRosters = rosters.filter(function (r) {
      if (user.Role === 'AGENT') {
        return r.Status !== 'DRAFT' && r.Status !== 'ARCHIVED';
      }
      return r.Status !== 'ARCHIVED';
    });

    visibleRosters.sort(function (a, b) {
      return String(b.StartDate).localeCompare(String(a.StartDate));
    });

    var activeRoster = visibleRosters[0] || null;
    var shifts = activeRoster
      ? getRows('RosterShifts').filter(function (s) { return s.RosterID === activeRoster.RosterID; })
      : [];
    var requests = getRows('Requests');

    var rosteredEmpSet = {};
    var changedCount = 0;
    shifts.forEach(function (s) {
      rosteredEmpSet[s.EmpID] = true;
      if (String(s.Shift) !== String(s.OriginalShift)) changedCount++;
    });

    var activeRequests = activeRoster
      ? requests.filter(function (r) { return r.RosterID === activeRoster.RosterID; })
      : [];
    var openRequests = activeRequests.filter(function (r) { return r.Status === 'PENDING_MANAGER'; });
    var pendingApprovalRosters = rosters.filter(function (r) { return r.Status === 'PENDING_APPROVAL'; });

    return {
      ok: true,
      data: {
        activeRoster: activeRoster,
        rosteredCount: Object.keys(rosteredEmpSet).length,
        openRequestsCount: openRequests.length,
        changesAppliedCount: changedCount,
        waitingForManager: {
          pendingRequestsCount: requests.filter(function (r) { return r.Status === 'PENDING_MANAGER'; }).length,
          pendingRostersCount: pendingApprovalRosters.length,
          pendingRosters: pendingApprovalRosters
        },
        recentRosters: visibleRosters.slice(0, 6)
      }
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
`,
  },
  {
    filename: 'Db.gs',
    category: 'server',
    description: 'Header-by-name Google Sheet data-access layer with bulk getValues/setValues, LockService wrapper, and 5-minute CacheService.',
    content: `/**
 * @fileoverview Generic Google Sheets data-access module with bulk reads/writes,
 * LockService concurrency control, and 5-minute CacheService caching.
 */

/**
 * Hardcode your centralized Google Sheet ID below so all users share the exact
 * same spreadsheet database without ever linking or re-binding a sheet.
 * Example: var HARDCODED_SPREADSHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
 */
var HARDCODED_SPREADSHEET_ID = '19PrZcv6HqpPBY6B3hH7jgLryVJ1NXBVb48hublRU-UM';
var CACHE_TTL_SEC_ = 300; // 5 minutes
var LOCK_WAIT_MS_ = 20000;

/**
 * Opens the hardcoded centralized Google Sheet directly by ID (falls back to
 * the container-bound sheet if HARDCODED_SPREADSHEET_ID is blank).
 * @return {GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getSpreadsheet_() {
  if (HARDCODED_SPREADSHEET_ID && String(HARDCODED_SPREADSHEET_ID).trim()) {
    return SpreadsheetApp.openById(String(HARDCODED_SPREADSHEET_ID).trim());
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

/**
 * Defines exact header columns for every tab.
 * @return {Object<string, string[]>}
 */
function getSheetSchemas_() {
  return {
    Users: [
      'EmpID', 'Name', 'Email', 'Role', 'Team', 'TL_ID', 'Status',
      'PasswordHash', 'Salt', 'MustChangePwd', 'FailedAttempts',
      'LockedUntil', 'CreatedAt', 'UpdatedAt'
    ],
    Rosters: [
      'RosterID', 'Title', 'StartDate', 'Days', 'Status',
      'CreatedBy', 'CreatedAt', 'PublishedBy', 'PublishedAt',
      'SubmittedBy', 'SubmittedAt', 'ApprovedBy', 'ApprovedAt', 'ManagerNote'
    ],
    RosterShifts: [
      'RosterID', 'EmpID', 'Date', 'Shift', 'OriginalShift', 'UpdatedBy', 'UpdatedAt'
    ],
    Requests: [
      'ReqID', 'RosterID', 'Type', 'EmpID', 'PeerEmpID', 'Date', 'Date2',
      'NewShift', 'LeaveType', 'Reason', 'Status', 'RaisedBy', 'RaisedAt',
      'ActionBy', 'ActionAt', 'ActionNote', 'EffectJSON'
    ],
    AuditLog: [
      'Timestamp', 'EmpID', 'Role', 'Action', 'EntityType', 'EntityID', 'Details'
    ],
    ShiftCodes: [
      'Code', 'Label', 'Type', 'Start', 'End', 'Colour'
    ],
    Settings: [
      'Key', 'Value'
    ]
  };
}

/**
 * Executes a callback inside a script-level mutex lock.
 * @param {Function} fn
 * @return {*}
 */
function withScriptLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS_)) {
    throw new Error('The system is busy saving another change. Please try again in a moment.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/**
 * Returns a sheet by name, throwing if setup() has not been run.
 * @param {string} sheetName
 * @return {GoogleAppsScript.Spreadsheet.Sheet}
 */
function getSheet_(sheetName) {
  var ss = getSpreadsheet_();
  if (!ss) {
    throw new Error('Centralized Google Sheet not found. Set HARDCODED_SPREADSHEET_ID in Db.gs.');
  }
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    throw new Error('Missing sheet "' + sheetName + '". Run setup() first.');
  }
  return sheet;
}

/**
 * Reads all rows from a sheet as plain objects keyed by header name.
 * Uses a single bulk getValues() call and caches Users & ShiftCodes for 5 minutes.
 * @param {string} sheetName
 * @param {boolean=} bypassCache
 * @return {Array<Object>}
 */
function getRows(sheetName, bypassCache) {
  var cacheable = (sheetName === 'Users' || sheetName === 'ShiftCodes');
  var cacheKey = 'RD_TBL_' + sheetName;
  if (cacheable && !bypassCache) {
    var cached = CacheService.getScriptCache().get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }
  }

  var sheet = getSheet_(sheetName);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 1 || lastCol === 0) return [];

  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var tz = sheetName === 'Settings' ? 'Asia/Kolkata' : getTimezone_();
  var rows = [];

  for (var r = 1; r < values.length; r++) {
    var raw = values[r];
    var isEmpty = raw.every(function (v) { return v === '' || v === null; });
    if (isEmpty) continue;
    var obj = { _rowNumber: r + 1 };
    for (var c = 0; c < headers.length; c++) {
      var cellVal = raw[c];
      if (cellVal instanceof Date) {
        cellVal = Utilities.formatDate(cellVal, tz, 'yyyy-MM-dd');
      }
      obj[headers[c]] = cellVal;
    }
    rows.push(obj);
  }

  if (cacheable) {
    try {
      var serialized = JSON.stringify(rows);
      if (serialized.length < 95000) {
        CacheService.getScriptCache().put(cacheKey, serialized, CACHE_TTL_SEC_);
      }
    } catch (ignore) {}
  }

  return rows;
}

/**
 * Finds the first row matching a predicate.
 * @param {string} sheetName
 * @param {Function} predicate
 * @return {Object|null}
 */
function findRow(sheetName, predicate) {
  var rows = getRows(sheetName);
  for (var i = 0; i < rows.length; i++) {
    if (predicate(rows[i])) return rows[i];
  }
  return null;
}

/**
 * Inserts a single object row mapped by header names in one setValues() call.
 * @param {string} sheetName
 * @param {Object} rowObj
 */
function insertRow(sheetName, rowObj) {
  insertRowsBulk(sheetName, [rowObj]);
}

/**
 * Inserts multiple rows in a single bulk setValues() call.
 * @param {string} sheetName
 * @param {Array<Object>} rowObjs
 */
function insertRowsBulk(sheetName, rowObjs) {
  if (!rowObjs || rowObjs.length === 0) return;
  var sheet = getSheet_(sheetName);
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });

  var matrix = rowObjs.map(function (obj) {
    return headers.map(function (h) {
      return obj.hasOwnProperty(h) && obj[h] !== undefined && obj[h] !== null ? obj[h] : '';
    });
  });

  var startRow = sheet.getLastRow() + 1;
  var range = sheet.getRange(startRow, 1, matrix.length, headers.length);
  // Store as plain text where needed to prevent Google Sheets date re-parsing
  range.setNumberFormat('@');
  range.setValues(matrix);
  invalidateCacheForSheet_(sheetName);
}

/**
 * Updates a single row matched by keyColumn === keyValue.
 * @param {string} sheetName
 * @param {string} keyColumn
 * @param {string} keyValue
 * @param {Object} patchObj
 * @return {boolean}
 */
function updateRow(sheetName, keyColumn, keyValue, patchObj) {
  var updated = batchUpdate(sheetName, function (row) {
    return String(row[keyColumn]).toUpperCase() === String(keyValue).toUpperCase() ? patchObj : null;
  });
  return updated > 0;
}

/**
 * Reads the sheet once, applies transformFn(row) -> patchObj|null across all rows,
 * and writes back the modified matrix in ONE bulk setValues() call.
 * @param {string} sheetName
 * @param {Function} transformFn
 * @return {number} Count of updated rows.
 */
function batchUpdate(sheetName, transformFn) {
  var sheet = getSheet_(sheetName);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 1 || lastCol === 0) return 0;

  var range = sheet.getRange(1, 1, lastRow, lastCol);
  var values = range.getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var tz = sheetName === 'Settings' ? 'Asia/Kolkata' : getTimezone_();
  var count = 0;

  for (var r = 1; r < values.length; r++) {
    var rowObj = {};
    for (var c = 0; c < headers.length; c++) {
      var v = values[r][c];
      if (v instanceof Date) {
        v = Utilities.formatDate(v, tz, 'yyyy-MM-dd');
        values[r][c] = v;
      }
      rowObj[headers[c]] = v;
    }
    var patch = transformFn(rowObj, r + 1);
    if (patch) {
      count++;
      for (var c2 = 0; c2 < headers.length; c2++) {
        var colName = headers[c2];
        if (patch.hasOwnProperty(colName)) {
          values[r][c2] = patch[colName] === undefined || patch[colName] === null ? '' : patch[colName];
        }
      }
    }
  }

  if (count > 0) {
    range.setNumberFormat('@');
    range.setValues(values);
    invalidateCacheForSheet_(sheetName);
  }
  return count;
}

/**
 * Deletes rows matching predicate by rewriting the remaining rows in bulk.
 * @param {string} sheetName
 * @param {Function} predicate
 * @return {number}
 */
function deleteRowsWhere_(sheetName, predicate) {
  var sheet = getSheet_(sheetName);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 1 || lastCol === 0) return 0;

  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var tz = getTimezone_();
  var kept = [values[0]];
  var removed = 0;

  for (var r = 1; r < values.length; r++) {
    var obj = {};
    for (var c = 0; c < headers.length; c++) {
      var v = values[r][c];
      if (v instanceof Date) {
        v = Utilities.formatDate(v, tz, 'yyyy-MM-dd');
        values[r][c] = v;
      }
      obj[headers[c]] = v;
    }
    if (predicate(obj)) {
      removed++;
    } else {
      kept.push(values[r]);
    }
  }

  if (removed > 0) {
    sheet.clearContents();
    var target = sheet.getRange(1, 1, kept.length, lastCol);
    target.setNumberFormat('@');
    target.setValues(kept);
    invalidateCacheForSheet_(sheetName);
  }
  return removed;
}

function invalidateCacheForSheet_(sheetName) {
  if (sheetName === 'Users' || sheetName === 'ShiftCodes') {
    CacheService.getScriptCache().remove('RD_TBL_' + sheetName);
  }
}

function clearCaches_() {
  CacheService.getScriptCache().removeAll(['RD_TBL_Users', 'RD_TBL_ShiftCodes']);
}

function getTimezone_() {
  try {
    return getSettingValue('TIMEZONE', 'Asia/Kolkata');
  } catch (e) {
    return 'Asia/Kolkata';
  }
}

function formatTimestamp_(date) {
  var tz = getTimezone_();
  return Utilities.formatDate(date || new Date(), tz, "yyyy-MM-dd'T'HH:mm:ss");
}

function formatYmd_(date) {
  var tz = getTimezone_();
  return Utilities.formatDate(date || new Date(), tz, 'yyyy-MM-dd');
}
`,
  },
  {
    filename: 'Auth.gs',
    category: 'server',
    description: 'Server-side RBAC enforcement (requireAuth), Google SSO + EmpID/Password login, salted SHA-256 hashing, 5-attempt lockout, forced password change, and 8-hour CacheService sessions.',
    content: `/**
 * @fileoverview Authentication, session management, password hashing, lockout, and RBAC.
 */

var SESSION_TTL_SECONDS_ = 8 * 60 * 60; // 8 hours
var MAX_LOGIN_FAILURES_ = 5;
var LOCKOUT_MINUTES_ = 15;

/**
 * Generates a cryptographically random salt string.
 * @return {string}
 */
function generateSalt_() {
  return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
}

/**
 * Computes salted SHA-256 hex digest using Utilities.computeDigest.
 * @param {string} password
 * @param {string} salt
 * @return {string}
 */
function hashPasswordSha256_(password, salt) {
  var rawBytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(salt) + ':' + String(password),
    Utilities.Charset.UTF_8
  );
  return rawBytes
    .map(function (b) {
      var v = (b < 0 ? b + 256 : b).toString(16);
      return v.length === 1 ? '0' + v : v;
    })
    .join('');
}

/**
 * Constant-time string comparison to reduce timing leaks.
 * @param {string} a
 * @param {string} b
 * @return {boolean}
 */
function constantTimeEqual_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Generates a temporary random password of length len.
 * @param {number=} len
 * @return {string}
 */
function generateRandomPassword_(len) {
  var length = len || 12;
  var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  var out = '';
  for (var i = 0; i < length; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

/**
 * Creates an 8-hour session token in CacheService.
 * @param {Object} user
 * @return {string}
 */
function createSessionToken_(user) {
  var token = Utilities.getUuid();
  var payload = {
    empId: String(user.EmpID),
    role: String(user.Role),
    expiry: Date.now() + SESSION_TTL_SECONDS_ * 1000
  };
  CacheService.getScriptCache().put('RD_SESS_' + token, JSON.stringify(payload), SESSION_TTL_SECONDS_);
  return token;
}

/**
 * Strips sensitive fields before returning user profile to the client.
 * @param {Object} u
 * @return {Object}
 */
function sanitizeUser_(u) {
  return {
    EmpID: String(u.EmpID || ''),
    Name: String(u.Name || ''),
    Email: String(u.Email || ''),
    Role: String(u.Role || ''),
    Team: String(u.Team || ''),
    TL_ID: String(u.TL_ID || ''),
    Status: String(u.Status || ''),
    MustChangePwd: String(u.MustChangePwd).toUpperCase() === 'TRUE',
    CreatedAt: String(u.CreatedAt || ''),
    UpdatedAt: String(u.UpdatedAt || '')
  };
}

/**
 * Verifies session token, checks active user status, and enforces allowedRoles on the SERVER.
 * Every public server function MUST call requireAuth(token, [...]) first.
 * @param {string} token
 * @param {string[]=} allowedRoles
 * @param {boolean=} allowMustChangePwd
 * @return {Object} Full user record from Users sheet.
 */
function requireAuth(token, allowedRoles, allowMustChangePwd) {
  if (!token || typeof token !== 'string') {
    throw new Error('Not signed in. Please log in to continue.');
  }
  var raw = CacheService.getScriptCache().get('RD_SESS_' + token);
  if (!raw) {
    throw new Error('Your session has expired. Please log in again.');
  }
  var sess = JSON.parse(raw);
  if (!sess || !sess.empId || Date.now() > Number(sess.expiry)) {
    CacheService.getScriptCache().remove('RD_SESS_' + token);
    throw new Error('Your session has expired. Please log in again.');
  }

  var user = findRow('Users', function (u) {
    return String(u.EmpID).toUpperCase() === String(sess.empId).toUpperCase();
  });

  if (!user || String(user.Status).toUpperCase() !== 'ACTIVE') {
    CacheService.getScriptCache().remove('RD_SESS_' + token);
    throw new Error('Account is inactive or not found.');
  }

  if (String(user.MustChangePwd).toUpperCase() === 'TRUE' && !allowMustChangePwd) {
    throw new Error('MUST_CHANGE_PWD: You must change your temporary password before continuing.');
  }

  if (allowedRoles && allowedRoles.length > 0) {
    var role = String(user.Role).toUpperCase();
    if (allowedRoles.indexOf(role) === -1) {
      throw new Error('Permission denied: role ' + role + ' is not authorized for this action.');
    }
  }

  return user;
}

/**
 * Google Workspace account login using Session.getActiveUser().getEmail().
 * @return {Object}
 */
function loginWithGoogle() {
  try {
    var mode = getSettingValue('AUTH_MODE', 'BOTH').toUpperCase();
    if (mode === 'PASSWORD') {
      return { ok: false, error: 'Google login is disabled by Settings (AUTH_MODE=PASSWORD).' };
    }
    var email = '';
    try {
      email = Session.getActiveUser().getEmail() || '';
    } catch (e) {
      email = '';
    }
    if (!email) {
      return {
        ok: false,
        error: 'Google did not provide your email address (consumer Gmail or anonymous access). Please sign in with Employee ID and password.'
      };
    }

    var user = findRow('Users', function (u) {
      return String(u.Email).trim().toLowerCase() === email.trim().toLowerCase();
    });
    if (!user) {
      return { ok: false, error: 'No Roster Desk account matches Google email ' + email + '.' };
    }
    if (String(user.Status).toUpperCase() !== 'ACTIVE') {
      return { ok: false, error: 'Your account is deactivated. Contact your Super Admin.' };
    }

    var token = createSessionToken_(user);
    withScriptLock_(function () {
      writeAudit_(user.EmpID, user.Role, 'LOGIN_GOOGLE', 'User', user.EmpID, 'Signed in via Google SSO (' + email + ')');
    });

    return {
      ok: true,
      data: {
        token: token,
        user: sanitizeUser_(user),
        mustChangePwd: false
      }
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Employee ID + password login with salted SHA-256 check and 5-attempt lockout.
 * @param {string} empId
 * @param {string} password
 * @return {Object}
 */
function loginWithPassword(empId, password) {
  try {
    return withScriptLock_(function () {
      var mode = getSettingValue('AUTH_MODE', 'BOTH').toUpperCase();
      if (mode === 'GOOGLE') {
        return { ok: false, error: 'Password login is disabled by Settings (AUTH_MODE=GOOGLE).' };
      }

      var cleanId = String(empId || '').trim().toUpperCase();
      var pwd = String(password || '');
      if (!cleanId || !pwd) {
        return { ok: false, error: 'Employee ID and password are required.' };
      }

      var users = getRows('Users', true);
      var user = null;
      for (var i = 0; i < users.length; i++) {
        if (String(users[i].EmpID).toUpperCase() === cleanId) {
          user = users[i];
          break;
        }
      }
      if (!user) {
        return { ok: false, error: 'Invalid Employee ID or password.' };
      }
      if (String(user.Status).toUpperCase() !== 'ACTIVE') {
        return { ok: false, error: 'Account is deactivated. Contact your Super Admin.' };
      }

      // Check lockout window
      if (user.LockedUntil) {
        var lockTs = new Date(user.LockedUntil).getTime();
        if (!isNaN(lockTs) && lockTs > Date.now()) {
          var mins = Math.ceil((lockTs - Date.now()) / 60000);
          return { ok: false, error: 'Account locked due to failed logins. Try again in ' + mins + ' minute(s).' };
        }
      }

      var computed = hashPasswordSha256_(pwd, user.Salt);
      if (!user.PasswordHash || !constantTimeEqual_(computed, user.PasswordHash)) {
        var attempts = Number(user.FailedAttempts || 0) + 1;
        var patch = { FailedAttempts: attempts, UpdatedAt: formatTimestamp_() };
        if (attempts >= MAX_LOGIN_FAILURES_) {
          patch.LockedUntil = new Date(Date.now() + LOCKOUT_MINUTES_ * 60000).toISOString();
          writeAudit_(user.EmpID, user.Role, 'ACCOUNT_LOCKED', 'User', user.EmpID, 'Locked for 15 minutes after 5 failed attempts');
        } else {
          writeAudit_(user.EmpID, user.Role, 'LOGIN_FAILED', 'User', user.EmpID, 'Failed login attempt ' + attempts + '/5');
        }
        updateRow('Users', 'EmpID', user.EmpID, patch);
        return {
          ok: false,
          error: attempts >= MAX_LOGIN_FAILURES_
            ? 'Account locked for 15 minutes after 5 failed login attempts.'
            : 'Invalid Employee ID or password.'
        };
      }

      updateRow('Users', 'EmpID', user.EmpID, {
        FailedAttempts: 0,
        LockedUntil: '',
        UpdatedAt: formatTimestamp_()
      });
      writeAudit_(user.EmpID, user.Role, 'LOGIN_PASSWORD', 'User', user.EmpID, 'Signed in with Employee ID and password');

      var token = createSessionToken_(user);
      return {
        ok: true,
        data: {
          token: token,
          user: sanitizeUser_(user),
          mustChangePwd: String(user.MustChangePwd).toUpperCase() === 'TRUE'
        }
      };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Forces or voluntarily updates the authenticated user's password (min 8 chars).
 * @param {string} token
 * @param {string} currentPassword
 * @param {string} newPassword
 * @return {Object}
 */
function changePassword(token, currentPassword, newPassword) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT'], true);
    if (!newPassword || String(newPassword).length < 8) {
      return { ok: false, error: 'New password must be at least 8 characters.' };
    }
    var curHash = hashPasswordSha256_(String(currentPassword || ''), user.Salt);
    if (!constantTimeEqual_(curHash, user.PasswordHash)) {
      return { ok: false, error: 'Current password is incorrect.' };
    }

    return withScriptLock_(function () {
      var salt = generateSalt_();
      var hash = hashPasswordSha256_(String(newPassword), salt);
      updateRow('Users', 'EmpID', user.EmpID, {
        PasswordHash: hash,
        Salt: salt,
        MustChangePwd: 'FALSE',
        FailedAttempts: 0,
        LockedUntil: '',
        UpdatedAt: formatTimestamp_()
      });
      writeAudit_(user.EmpID, user.Role, 'CHANGE_PASSWORD', 'User', user.EmpID, 'Password changed');
      return { ok: true, data: { updated: true } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Validates an existing session token and returns the fresh user record.
 * @param {string} token
 * @return {Object}
 */
function getCurrentSession(token) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT'], true);
    return {
      ok: true,
      data: {
        user: sanitizeUser_(user),
        mustChangePwd: String(user.MustChangePwd).toUpperCase() === 'TRUE'
      }
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Logs out by deleting the session token from CacheService.
 * @param {string} token
 * @return {Object}
 */
function logout(token) {
  try {
    if (token) {
      CacheService.getScriptCache().remove('RD_SESS_' + token);
    }
    return { ok: true, data: { loggedOut: true } };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
`,
  },
  {
    filename: 'Settings.gs',
    category: 'server',
    description: 'Settings & ShiftCodes read/update endpoints restricted to SUPER_ADMIN for writes.',
    content: `/**
 * @fileoverview Settings and ShiftCodes management.
 */

function getSettingsMap_() {
  var rows = getRows('Settings');
  var map = {};
  rows.forEach(function (r) {
    if (r.Key) map[String(r.Key).trim()] = String(r.Value === undefined ? '' : r.Value).trim();
  });
  return map;
}

function getSettingValue(key, defaultValue) {
  var map = getSettingsMap_();
  return map.hasOwnProperty(key) && map[key] !== '' ? map[key] : defaultValue;
}

/**
 * Returns all settings and shift codes.
 * @param {string} token
 * @return {Object}
 */
function getSettingsAndShiftCodes(token) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT']);
    var shiftCodes = getRows('ShiftCodes');
    var settings = user.Role === 'SUPER_ADMIN' ? getSettingsMap_() : {
      ORG_NAME: getSettingValue('ORG_NAME', 'Roster Desk'),
      MAX_ROSTER_DAYS: getSettingValue('MAX_ROSTER_DAYS', '31'),
      MIN_ON_FLOOR: getSettingValue('MIN_ON_FLOOR', '6'),
      TIMEZONE: getSettingValue('TIMEZONE', 'Asia/Kolkata')
    };
    return { ok: true, data: { settings: settings, shiftCodes: shiftCodes } };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Updates Settings key-value pairs (SUPER_ADMIN only).
 * @param {string} token
 * @param {Object} updates
 * @return {Object}
 */
function updateSettings(token, updates) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN']);
    if (!updates || typeof updates !== 'object') {
      return { ok: false, error: 'Invalid settings payload.' };
    }
    return withScriptLock_(function () {
      var allowedKeys = ['AUTH_MODE', 'ORG_NAME', 'SEND_EMAILS', 'MAX_ROSTER_DAYS', 'MIN_ON_FLOOR', 'TIMEZONE'];
      var existing = getSettingsMap_();

      allowedKeys.forEach(function (k) {
        if (!updates.hasOwnProperty(k)) return;
        var val = String(updates[k]).trim();
        if (k === 'AUTH_MODE' && ['GOOGLE', 'PASSWORD', 'BOTH'].indexOf(val) === -1) {
          throw new Error('AUTH_MODE must be GOOGLE, PASSWORD, or BOTH.');
        }
        if (k === 'SEND_EMAILS' && ['TRUE', 'FALSE'].indexOf(val.toUpperCase()) === -1) {
          throw new Error('SEND_EMAILS must be TRUE or FALSE.');
        }
        if (existing.hasOwnProperty(k)) {
          updateRow('Settings', 'Key', k, { Value: val });
        } else {
          insertRow('Settings', { Key: k, Value: val });
        }
      });

      writeAudit_(user.EmpID, user.Role, 'UPDATE_SETTINGS', 'Settings', 'GLOBAL', JSON.stringify(updates));
      return { ok: true, data: getSettingsMap_() };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Replaces the ShiftCodes table in bulk (SUPER_ADMIN only).
 * @param {string} token
 * @param {Array<Object>} codes
 * @return {Object}
 */
function saveShiftCodes(token, codes) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN']);
    if (!Array.isArray(codes) || codes.length === 0) {
      return { ok: false, error: 'At least one shift code is required.' };
    }

    return withScriptLock_(function () {
      var validTypes = ['WORK', 'WO', 'LEAVE', 'COMP_OFF'];
      var rows = codes.map(function (c) {
        var type = String(c.Type || 'WORK').toUpperCase();
        if (validTypes.indexOf(type) === -1) throw new Error('Invalid shift type: ' + type);
        if (!String(c.Code || '').trim()) throw new Error('Shift code cannot be blank.');
        return {
          Code: String(c.Code).trim(),
          Label: String(c.Label || c.Code).trim(),
          Type: type,
          Start: String(c.Start || '').trim(),
          End: String(c.End || '').trim(),
          Colour: String(c.Colour || '#E2E8F0').trim()
        };
      });

      deleteRowsWhere_('ShiftCodes', function () { return true; });
      insertRowsBulk('ShiftCodes', rows);
      writeAudit_(user.EmpID, user.Role, 'UPDATE_SHIFT_CODES', 'ShiftCodes', 'ALL', 'Saved ' + rows.length + ' shift codes');
      return { ok: true, data: getRows('ShiftCodes', true) };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
`,
  },
  {
    filename: 'Audit.gs',
    category: 'server',
    description: 'Audit log writer and filtered viewer/CSV export restricted to SUPER_ADMIN.',
    content: `/**
 * @fileoverview Audit trail logging and viewer for SUPER_ADMIN.
 */

/**
 * Appends an audit entry to AuditLog. Caller must hold script lock.
 * @param {string} empId
 * @param {string} role
 * @param {string} action
 * @param {string} entityType
 * @param {string} entityId
 * @param {string} details
 */
function writeAudit_(empId, role, action, entityType, entityId, details) {
  insertRow('AuditLog', {
    Timestamp: formatTimestamp_(),
    EmpID: String(empId || 'SYSTEM'),
    Role: String(role || 'SYSTEM'),
    Action: String(action || ''),
    EntityType: String(entityType || ''),
    EntityID: String(entityId || ''),
    Details: String(details || '').slice(0, 1000)
  });
}

/**
 * Returns filtered audit log entries (SUPER_ADMIN only).
 * @param {string} token
 * @param {Object=} filters {fromDate, toDate, empId, action}
 * @return {Object}
 */
function getAuditLog(token, filters) {
  try {
    requireAuth(token, ['SUPER_ADMIN']);
    var f = filters || {};
    var rows = getRows('AuditLog').reverse();

    var filtered = rows.filter(function (r) {
      var tsDate = String(r.Timestamp || '').slice(0, 10);
      if (f.fromDate && tsDate < f.fromDate) return false;
      if (f.toDate && tsDate > f.toDate) return false;
      if (f.empId && String(r.EmpID).toUpperCase().indexOf(String(f.empId).toUpperCase()) === -1) return false;
      if (f.action && String(r.Action).toUpperCase().indexOf(String(f.action).toUpperCase()) === -1) return false;
      return true;
    });

    return { ok: true, data: filtered.slice(0, 500) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
`,
  },
];
