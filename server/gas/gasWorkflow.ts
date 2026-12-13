import type { GasFileEntry } from './gasCore.ts';

export const GAS_WORKFLOW_FILES: GasFileEntry[] = [
  {
    filename: 'Users.gs',
    category: 'server',
    description: 'User directory, CRUD, CSV bulk import with role normalization, password reset, and single-Super-Admin transfer protection.',
    content: `/**
 * @fileoverview User management, CSV bulk import, password reset, and Super Admin transfer.
 */

var VALID_ROLES_ = ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT'];

function normalizeRole_(raw) {
  var s = String(raw || '').trim().toUpperCase().replace(/[\\s-]+/g, '_');
  if (s === 'SUPER_ADMIN' || s === 'SUPERADMIN') return 'SUPER_ADMIN';
  if (s === 'MANAGER' || s === 'OPS_MANAGER' || s === 'OPERATIONS_MANAGER' || s === 'MGR') return 'MANAGER';
  if (s === 'WFM' || s === 'WORKFORCE_PLANNER' || s === 'PLANNER') return 'WFM';
  if (s === 'TL' || s === 'TEAM_LEAD' || s === 'TEAM_LEADER' || s === 'SUPERVISOR') return 'TL';
  return 'AGENT';
}

/**
 * Lists users. SUPER_ADMIN, MANAGER, WFM see full directory; TLs see active directory for swap/team pickers.
 * @param {string} token
 * @return {Object}
 */
function listUsers(token) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL']);
    var users = getRows('Users').map(sanitizeUser_);
    if (user.Role === 'TL') {
      users = users.filter(function (u) { return u.Status === 'ACTIVE'; });
    }
    return { ok: true, data: users };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Creates a new user (SUPER_ADMIN only). Blocks creating a second SUPER_ADMIN.
 * @param {string} token
 * @param {Object} payload
 * @return {Object}
 */
function createUser(token, payload) {
  try {
    var actor = requireAuth(token, ['SUPER_ADMIN']);
    var empId = String(payload.EmpID || '').trim().toUpperCase();
    var name = String(payload.Name || '').trim();
    var email = String(payload.Email || '').trim().toLowerCase();
    var role = normalizeRole_(payload.Role);
    var team = String(payload.Team || '').trim();
    var tlId = String(payload.TL_ID || '').trim().toUpperCase();

    if (!empId || !name) return { ok: false, error: 'EmpID and Name are required.' };
    if (role === 'SUPER_ADMIN') {
      return { ok: false, error: 'There can be only one SUPER_ADMIN. Use Transfer Super Admin instead.' };
    }

    return withScriptLock_(function () {
      var dup = findRow('Users', function (u) { return String(u.EmpID).toUpperCase() === empId; });
      if (dup) return { ok: false, error: 'Employee ID ' + empId + ' already exists.' };

      var tempPwd = generateRandomPassword_(12);
      var salt = generateSalt_();
      var hash = hashPasswordSha256_(tempPwd, salt);
      var now = formatTimestamp_();

      insertRow('Users', {
        EmpID: empId,
        Name: name,
        Email: email,
        Role: role,
        Team: team,
        TL_ID: tlId,
        Status: 'ACTIVE',
        PasswordHash: hash,
        Salt: salt,
        MustChangePwd: 'TRUE',
        FailedAttempts: 0,
        LockedUntil: '',
        CreatedAt: now,
        UpdatedAt: now
      });

      writeAudit_(actor.EmpID, actor.Role, 'CREATE_USER', 'User', empId, 'Created ' + name + ' (' + role + ')');
      return { ok: true, data: { empId: empId, tempPassword: tempPwd } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Updates an existing user (SUPER_ADMIN only). Enforces single SUPER_ADMIN protection.
 * @param {string} token
 * @param {string} empId
 * @param {Object} patch
 * @return {Object}
 */
function updateUser(token, empId, patch) {
  try {
    var actor = requireAuth(token, ['SUPER_ADMIN']);
    var targetId = String(empId || '').trim().toUpperCase();

    return withScriptLock_(function () {
      var target = findRow('Users', function (u) { return String(u.EmpID).toUpperCase() === targetId; });
      if (!target) return { ok: false, error: 'User ' + targetId + ' not found.' };

      var isTargetSA = String(target.Role).toUpperCase() === 'SUPER_ADMIN';
      var nextRole = patch.Role ? normalizeRole_(patch.Role) : String(target.Role);
      var nextStatus = patch.Status ? String(patch.Status).toUpperCase() : String(target.Status);

      if (isTargetSA && (nextRole !== 'SUPER_ADMIN' || nextStatus !== 'ACTIVE')) {
        return { ok: false, error: 'Cannot demote or deactivate SUPER_ADMIN. Transfer the Super Admin role first.' };
      }
      if (!isTargetSA && nextRole === 'SUPER_ADMIN') {
        return { ok: false, error: 'Cannot assign SUPER_ADMIN directly. Use Transfer Super Admin.' };
      }

      var updates = {
        Name: patch.Name !== undefined ? String(patch.Name).trim() : target.Name,
        Email: patch.Email !== undefined ? String(patch.Email).trim().toLowerCase() : target.Email,
        Role: nextRole,
        Team: patch.Team !== undefined ? String(patch.Team).trim() : target.Team,
        TL_ID: patch.TL_ID !== undefined ? String(patch.TL_ID).trim().toUpperCase() : target.TL_ID,
        Status: nextStatus === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
        UpdatedAt: formatTimestamp_()
      };

      updateRow('Users', 'EmpID', targetId, updates);
      writeAudit_(actor.EmpID, actor.Role, 'UPDATE_USER', 'User', targetId, JSON.stringify(updates));
      return { ok: true, data: { empId: targetId } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Resets a user's password to a temporary password and sets MustChangePwd=TRUE (SUPER_ADMIN only).
 * @param {string} token
 * @param {string} empId
 * @param {boolean=} sendEmail
 * @return {Object}
 */
function resetUserPassword(token, empId, sendEmail) {
  try {
    var actor = requireAuth(token, ['SUPER_ADMIN']);
    var targetId = String(empId || '').trim().toUpperCase();

    return withScriptLock_(function () {
      var target = findRow('Users', function (u) { return String(u.EmpID).toUpperCase() === targetId; });
      if (!target) return { ok: false, error: 'User not found.' };

      var tempPwd = generateRandomPassword_(12);
      var salt = generateSalt_();
      var hash = hashPasswordSha256_(tempPwd, salt);

      updateRow('Users', 'EmpID', targetId, {
        PasswordHash: hash,
        Salt: salt,
        MustChangePwd: 'TRUE',
        FailedAttempts: 0,
        LockedUntil: '',
        UpdatedAt: formatTimestamp_()
      });

      writeAudit_(actor.EmpID, actor.Role, 'RESET_PASSWORD', 'User', targetId, 'Password reset by Super Admin');

      if (sendEmail && target.Email) {
        sendNotificationEmails_([target.Email], '[Roster Desk] Your temporary password',
          'Hello ' + target.Name + ',\\n\\nYour Roster Desk password was reset.\\nEmployee ID: ' + targetId +
          '\\nTemporary Password: ' + tempPwd + '\\n\\nYou will be asked to choose a new password when you sign in.');
      }

      return { ok: true, data: { empId: targetId, tempPassword: tempPwd } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Transfers the single SUPER_ADMIN role to another active user (SUPER_ADMIN only).
 * @param {string} token
 * @param {string} newSuperAdminEmpId
 * @return {Object}
 */
function transferSuperAdmin(token, newSuperAdminEmpId) {
  try {
    var actor = requireAuth(token, ['SUPER_ADMIN']);
    var targetId = String(newSuperAdminEmpId || '').trim().toUpperCase();
    if (!targetId || targetId === String(actor.EmpID).toUpperCase()) {
      return { ok: false, error: 'Select a different active user to receive the Super Admin role.' };
    }

    return withScriptLock_(function () {
      var target = findRow('Users', function (u) { return String(u.EmpID).toUpperCase() === targetId; });
      if (!target || String(target.Status).toUpperCase() !== 'ACTIVE') {
        return { ok: false, error: 'Target user must be an ACTIVE account.' };
      }

      var now = formatTimestamp_();
      batchUpdate('Users', function (row) {
        var id = String(row.EmpID).toUpperCase();
        if (id === String(actor.EmpID).toUpperCase()) {
          return { Role: 'MANAGER', UpdatedAt: now };
        }
        if (id === targetId) {
          return { Role: 'SUPER_ADMIN', UpdatedAt: now };
        }
        return null;
      });

      updateRow('Settings', 'Key', 'SUPER_ADMIN_EMPID', { Value: targetId });
      updateRow('Settings', 'Key', 'SUPER_ADMIN_EMAIL', { Value: String(target.Email || '') });

      writeAudit_(actor.EmpID, 'SUPER_ADMIN', 'TRANSFER_SUPER_ADMIN', 'User', targetId,
        'Transferred SUPER_ADMIN from ' + actor.EmpID + ' to ' + targetId);

      return { ok: true, data: { newSuperAdminEmpId: targetId } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Bulk imports users from CSV text (EmpID, Name, Email, Role, Team, TL_ID). SUPER_ADMIN only.
 * @param {string} token
 * @param {string} csvText
 * @return {Object}
 */
function bulkImportUsers(token, csvText) {
  try {
    var actor = requireAuth(token, ['SUPER_ADMIN']);
    var grid = Utilities.parseCsv(String(csvText || '').trim());
    if (grid.length < 2) return { ok: false, error: 'CSV must include a header row and at least one user.' };

    var headers = grid[0].map(function (h) { return String(h).trim().toLowerCase().replace(/[^a-z0-9]/g, ''); });
    var iId = headers.indexOf('empid');
    var iName = headers.indexOf('name');
    var iEmail = headers.indexOf('email');
    var iRole = headers.indexOf('role');
    var iTeam = headers.indexOf('team');
    var iTl = headers.indexOf('tlid');
    if (iId === -1 || iName === -1) {
      return { ok: false, error: 'CSV must contain EmpID and Name columns.' };
    }

    return withScriptLock_(function () {
      var existing = {};
      getRows('Users', true).forEach(function (u) { existing[String(u.EmpID).toUpperCase()] = true; });
      var toInsert = [];
      var skipped = [];
      var now = formatTimestamp_();

      for (var r = 1; r < grid.length; r++) {
        var row = grid[r];
        var empId = String(row[iId] || '').trim().toUpperCase();
        var name = String(row[iName] || '').trim();
        if (!empId || !name) continue;
        if (existing[empId]) {
          skipped.push(empId);
          continue;
        }
        var role = normalizeRole_(iRole >= 0 ? row[iRole] : 'AGENT');
        if (role === 'SUPER_ADMIN') role = 'MANAGER'; // Never create second SUPER_ADMIN
        var tempPwd = generateRandomPassword_(12);
        var salt = generateSalt_();
        toInsert.push({
          EmpID: empId,
          Name: name,
          Email: iEmail >= 0 ? String(row[iEmail] || '').trim().toLowerCase() : '',
          Role: role,
          Team: iTeam >= 0 ? String(row[iTeam] || '').trim() : '',
          TL_ID: iTl >= 0 ? String(row[iTl] || '').trim().toUpperCase() : '',
          Status: 'ACTIVE',
          PasswordHash: hashPasswordSha256_(tempPwd, salt),
          Salt: salt,
          MustChangePwd: 'TRUE',
          FailedAttempts: 0,
          LockedUntil: '',
          CreatedAt: now,
          UpdatedAt: now
        });
        existing[empId] = true;
      }

      if (toInsert.length > 0) {
        insertRowsBulk('Users', toInsert);
      }
      writeAudit_(actor.EmpID, actor.Role, 'BULK_IMPORT_USERS', 'User', 'BATCH',
        'Imported ' + toInsert.length + ' users, skipped ' + skipped.length);
      return { ok: true, data: { imported: toInsert.length, skipped: skipped } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
`,
  },
  {
    filename: 'Rosters.gs',
    category: 'server',
    description: 'Roster upload, preview, grid loading, DRAFT cell edit, workflow state machine transitions, and My Roster.',
    content: `/**
 * @fileoverview Roster upload, grid retrieval, draft editing, lifecycle transitions, and My Roster.
 */

var SHIFT_TIME_REGEX_ = /^([01]\\d|2[0-3]):[0-5]\\d-([01]\\d|2[0-3]):[0-5]\\d$/;

function parseFlexibleDate_(raw) {
  var s = String(raw || '').trim();
  if (!s) return null;
  var m = s.match(/^(\\d{4})-(\\d{1,2})-(\\d{1,2})$/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);

  var months = { jan:'01', feb:'02', mar:'03', apr:'04', may:'05', jun:'06', jul:'07', aug:'08', sep:'09', oct:'10', nov:'11', dec:'12' };
  m = s.match(/^(\\d{1,2})[-\\s/]([A-Za-z]{3})[-\\s/](\\d{2,4})$/);
  if (m && months[m[2].toLowerCase()]) {
    var yr = m[3].length === 2 ? '20' + m[3] : m[3];
    return yr + '-' + months[m[2].toLowerCase()] + '-' + ('0' + m[1]).slice(-2);
  }

  m = s.match(/^(\\d{1,2})[/-](\\d{1,2})[/-](\\d{4})$/);
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  return null;
}

function addDaysYmd_(ymd, delta) {
  var p = ymd.split('-').map(Number);
  var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + delta));
  return dt.getUTCFullYear() + '-' + ('0' + (dt.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + dt.getUTCDate()).slice(-2);
}

function getDateRange_(startDate, days) {
  var out = [];
  for (var i = 0; i < Number(days); i++) out.push(addDaysYmd_(startDate, i));
  return out;
}

function isValidShift_(val, shiftCodes) {
  var v = String(val || '').trim();
  if (!v) return false;
  for (var i = 0; i < shiftCodes.length; i++) {
    if (String(shiftCodes[i].Code).toUpperCase() === v.toUpperCase()) return true;
  }
  return SHIFT_TIME_REGEX_.test(v);
}

/**
 * Lists rosters visible to the caller's role (AGENT never sees DRAFT).
 * @param {string} token
 * @return {Object}
 */
function listRosters(token) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT']);
    var rosters = getRows('Rosters').filter(function (r) {
      if (user.Role === 'AGENT' && String(r.Status) === 'DRAFT') return false;
      return true;
    });
    rosters.sort(function (a, b) { return String(b.StartDate).localeCompare(String(a.StartDate)); });
    return { ok: true, data: rosters };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Returns full grid data (roster, dates, employees, shift map, pending cell markers, shift codes).
 * @param {string} token
 * @param {string} rosterId
 * @return {Object}
 */
function getRosterGrid(token, rosterId) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT']);
    var roster = findRow('Rosters', function (r) { return String(r.RosterID) === String(rosterId); });
    if (!roster) return { ok: false, error: 'Roster not found.' };
    if (user.Role === 'AGENT' && String(roster.Status) === 'DRAFT') {
      return { ok: false, error: 'Draft rosters are not visible to agents.' };
    }

    var dates = getDateRange_(String(roster.StartDate), Number(roster.Days));
    var shifts = getRows('RosterShifts').filter(function (s) { return String(s.RosterID) === String(rosterId); });
    var users = getRows('Users');
    var userMap = {};
    users.forEach(function (u) { userMap[String(u.EmpID).toUpperCase()] = sanitizeUser_(u); });

    var pendingReqs = getRows('Requests').filter(function (r) {
      return String(r.RosterID) === String(rosterId) && String(r.Status) === 'PENDING_MANAGER';
    });
    var pendingCells = {};
    pendingReqs.forEach(function (req) {
      try {
        var effs = JSON.parse(req.EffectJSON || '[]');
        effs.forEach(function (e) { pendingCells[String(e.empId).toUpperCase() + '|' + e.date] = req.ReqID; });
      } catch (ignore) {}
    });

    var empMap = {};
    var cellMap = {};
    shifts.forEach(function (s) {
      var id = String(s.EmpID).toUpperCase();
      if (user.Role === 'AGENT' && id !== String(user.EmpID).toUpperCase()) return;
      if (!empMap[id]) {
        empMap[id] = userMap[id] || { EmpID: id, Name: id, Team: 'Unassigned', TL_ID: '', Role: 'AGENT' };
      }
      cellMap[id + '|' + s.Date] = {
        shift: String(s.Shift),
        originalShift: String(s.OriginalShift),
        changed: String(s.Shift) !== String(s.OriginalShift),
        pendingReqId: pendingCells[id + '|' + s.Date] || ''
      };
    });

    var employees = Object.keys(empMap).map(function (k) { return empMap[k]; });
    employees.sort(function (a, b) {
      return String(a.Team).localeCompare(String(b.Team)) || String(a.Name).localeCompare(String(b.Name));
    });

    return {
      ok: true,
      data: {
        roster: roster,
        dates: dates,
        employees: employees,
        cells: cellMap,
        shiftCodes: getRows('ShiftCodes'),
        minOnFloor: Number(getSettingValue('MIN_ON_FLOOR', '6'))
      }
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Uploads a parsed tentative roster as DRAFT (WFM, MANAGER, SUPER_ADMIN).
 * @param {string} token
 * @param {Object} payload {title, startDate, dates, rows, addUnknownUsers}
 * @return {Object}
 */
function uploadTentativeRoster(token, payload) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM']);
    var maxDays = Number(getSettingValue('MAX_ROSTER_DAYS', '31'));
    var dates = payload.dates || [];
    var rows = payload.rows || [];

    if (!payload.title || !dates.length || !rows.length) {
      return { ok: false, error: 'Title, dates, and employee rows are required.' };
    }
    if (dates.length > maxDays) {
      return { ok: false, error: 'Roster exceeds MAX_ROSTER_DAYS (' + maxDays + ').' };
    }

    var shiftCodes = getRows('ShiftCodes');

    return withScriptLock_(function () {
      var existingUsers = {};
      getRows('Users', true).forEach(function (u) { existingUsers[String(u.EmpID).toUpperCase()] = u; });

      var newUsersToInsert = [];
      var shiftsToInsert = [];
      var now = formatTimestamp_();
      var rosterId = 'RST-' + Utilities.formatDate(new Date(), getTimezone_(), 'yyyyMMdd-HHmmss');

      rows.forEach(function (row) {
        var empId = String(row.empId || '').trim().toUpperCase();
        if (!empId) return;

        if (!existingUsers[empId]) {
          if (payload.addUnknownUsers) {
            if (user.Role !== 'SUPER_ADMIN') {
              throw new Error('Only SUPER_ADMIN may auto-create unknown users during upload.');
            }
            var salt = generateSalt_();
            var tempPwd = generateRandomPassword_(12);
            newUsersToInsert.push({
              EmpID: empId,
              Name: String(row.name || empId),
              Email: String(row.email || '').toLowerCase(),
              Role: 'AGENT',
              Team: String(row.team || 'Unassigned'),
              TL_ID: '',
              Status: 'ACTIVE',
              PasswordHash: hashPasswordSha256_(tempPwd, salt),
              Salt: salt,
              MustChangePwd: 'TRUE',
              FailedAttempts: 0,
              LockedUntil: '',
              CreatedAt: now,
              UpdatedAt: now
            });
            existingUsers[empId] = true;
          } else {
            return; // Skip unknown user
          }
        }

        dates.forEach(function (dt) {
          var sh = String((row.shifts && row.shifts[dt]) || '').trim();
          if (!isValidShift_(sh, shiftCodes)) {
            throw new Error('Invalid shift code "' + sh + '" for ' + empId + ' on ' + dt);
          }
          shiftsToInsert.push({
            RosterID: rosterId,
            EmpID: empId,
            Date: dt,
            Shift: sh,
            OriginalShift: sh,
            UpdatedBy: user.EmpID,
            UpdatedAt: now
          });
        });
      });

      if (shiftsToInsert.length === 0) {
        return { ok: false, error: 'No valid shift rows remained after skipping unknown Employee IDs.' };
      }

      if (newUsersToInsert.length > 0) insertRowsBulk('Users', newUsersToInsert);

      insertRow('Rosters', {
        RosterID: rosterId,
        Title: String(payload.title).trim(),
        StartDate: dates[0],
        Days: dates.length,
        Status: 'DRAFT',
        CreatedBy: user.EmpID,
        CreatedAt: now,
        PublishedBy: '',
        PublishedAt: '',
        SubmittedBy: '',
        SubmittedAt: '',
        ApprovedBy: '',
        ApprovedAt: '',
        ManagerNote: ''
      });
      insertRowsBulk('RosterShifts', shiftsToInsert);

      writeAudit_(user.EmpID, user.Role, 'UPLOAD_ROSTER', 'Roster', rosterId,
        'Uploaded ' + payload.title + ' (' + dates.length + ' days, ' + shiftsToInsert.length + ' cells)');
      return { ok: true, data: { rosterId: rosterId } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Edits a single cell while roster is DRAFT (WFM, MANAGER, SUPER_ADMIN).
 * @param {string} token
 * @param {string} rosterId
 * @param {string} empId
 * @param {string} date
 * @param {string} newShift
 * @param {string} reason
 * @return {Object}
 */
function editDraftCell(token, rosterId, empId, date, newShift, reason) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM']);
    if (!String(reason || '').trim()) return { ok: false, error: 'A reason is required for audit logging.' };
    var shiftCodes = getRows('ShiftCodes');
    if (!isValidShift_(newShift, shiftCodes)) return { ok: false, error: 'Invalid shift code.' };

    return withScriptLock_(function () {
      var roster = findRow('Rosters', function (r) { return String(r.RosterID) === String(rosterId); });
      if (!roster) return { ok: false, error: 'Roster not found.' };
      if (String(roster.Status) !== 'DRAFT') {
        return { ok: false, error: 'Cells can only be edited directly while the roster is in DRAFT.' };
      }

      var oldShift = '';
      var updated = batchUpdate('RosterShifts', function (row) {
        if (String(row.RosterID) === String(rosterId) &&
            String(row.EmpID).toUpperCase() === String(empId).toUpperCase() &&
            String(row.Date) === String(date)) {
          oldShift = String(row.Shift);
          return { Shift: String(newShift).trim(), UpdatedBy: user.EmpID, UpdatedAt: formatTimestamp_() };
        }
        return null;
      });
      if (!updated) return { ok: false, error: 'Cell not found.' };

      writeAudit_(user.EmpID, user.Role, 'EDIT_DRAFT_CELL', 'RosterShift', rosterId + ':' + empId + ':' + date,
        oldShift + ' -> ' + newShift + ' | Reason: ' + reason);
      return { ok: true, data: { oldShift: oldShift, newShift: newShift } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Performs workflow status transitions on a roster with strict role enforcement.
 * Actions: PUBLISH_REVIEW, CLOSE_REVIEW, APPROVE_FINAL, SEND_BACK, REOPEN, ARCHIVE, DELETE_DRAFT
 * @param {string} token
 * @param {string} rosterId
 * @param {string} action
 * @param {string=} note
 * @return {Object}
 */
function transitionRosterStatus(token, rosterId, action, note) {
  try {
    var act = String(action || '').toUpperCase();
    var allowed = {
      PUBLISH_REVIEW: ['SUPER_ADMIN', 'MANAGER', 'WFM'],
      DELETE_DRAFT: ['SUPER_ADMIN', 'MANAGER', 'WFM'],
      CLOSE_REVIEW: ['SUPER_ADMIN', 'MANAGER', 'WFM'],
      APPROVE_FINAL: ['SUPER_ADMIN', 'MANAGER'],
      SEND_BACK: ['SUPER_ADMIN', 'MANAGER'],
      REOPEN: ['SUPER_ADMIN'],
      ARCHIVE: ['SUPER_ADMIN']
    };
    if (!allowed[act]) return { ok: false, error: 'Unknown workflow action: ' + act };
    var user = requireAuth(token, allowed[act]);

    return withScriptLock_(function () {
      var roster = findRow('Rosters', function (r) { return String(r.RosterID) === String(rosterId); });
      if (!roster) return { ok: false, error: 'Roster not found.' };
      var now = formatTimestamp_();

      if (act === 'DELETE_DRAFT') {
        if (roster.Status !== 'DRAFT') return { ok: false, error: 'Only DRAFT rosters can be deleted.' };
        deleteRowsWhere_('Rosters', function (r) { return r.RosterID === rosterId; });
        deleteRowsWhere_('RosterShifts', function (s) { return s.RosterID === rosterId; });
        writeAudit_(user.EmpID, user.Role, 'DELETE_DRAFT', 'Roster', rosterId, 'Deleted draft ' + roster.Title);
        return { ok: true, data: { deleted: true } };
      }

      if (act === 'PUBLISH_REVIEW') {
        if (roster.Status !== 'DRAFT') return { ok: false, error: 'Only DRAFT rosters can be published for review.' };
        updateRow('Rosters', 'RosterID', rosterId, { Status: 'REVIEW', PublishedBy: user.EmpID, PublishedAt: now });
        writeAudit_(user.EmpID, user.Role, 'PUBLISH_REVIEW', 'Roster', rosterId, 'Published for TL review');
        notifyRosterPublished_(roster);
      } else if (act === 'CLOSE_REVIEW') {
        if (roster.Status !== 'REVIEW') return { ok: false, error: 'Roster must be in REVIEW to send for approval.' };
        updateRow('Rosters', 'RosterID', rosterId, { Status: 'PENDING_APPROVAL', SubmittedBy: user.EmpID, SubmittedAt: now });
        writeAudit_(user.EmpID, user.Role, 'CLOSE_REVIEW', 'Roster', rosterId, 'Closed review and sent for manager approval');
        notifyRosterSubmitted_(roster);
      } else if (act === 'APPROVE_FINAL') {
        if (roster.Status !== 'PENDING_APPROVAL') return { ok: false, error: 'Roster must be PENDING_APPROVAL.' };
        updateRow('Rosters', 'RosterID', rosterId, {
          Status: 'APPROVED',
          ApprovedBy: user.EmpID,
          ApprovedAt: now,
          ManagerNote: String(note || '')
        });
        // Automatically close any still-pending change requests for this roster
        var closedCount = batchUpdate('Requests', function (r) {
          if (String(r.RosterID) === String(rosterId) && String(r.Status) === 'PENDING_MANAGER') {
            return {
              Status: 'CLOSED',
              ActionBy: user.EmpID,
              ActionAt: now,
              ActionNote: 'Roster approved before decision'
            };
          }
          return null;
        });
        writeAudit_(user.EmpID, user.Role, 'APPROVE_FINAL', 'Roster', rosterId,
          'Approved final roster; auto-closed ' + closedCount + ' pending request(s)');
        notifyFinalRosterApproved_(roster, user);
      } else if (act === 'SEND_BACK') {
        if (roster.Status !== 'PENDING_APPROVAL') return { ok: false, error: 'Only PENDING_APPROVAL rosters can be sent back.' };
        if (!String(note || '').trim()) return { ok: false, error: 'Please include a manager note when sending back.' };
        updateRow('Rosters', 'RosterID', rosterId, { Status: 'REVIEW', ManagerNote: String(note).trim() });
        writeAudit_(user.EmpID, user.Role, 'SEND_BACK', 'Roster', rosterId, 'Sent back: ' + note);
        notifyRosterSentBack_(roster, String(note).trim());
      } else if (act === 'REOPEN') {
        if (!String(note || '').trim()) return { ok: false, error: 'A reason is required to reopen an approved roster.' };
        updateRow('Rosters', 'RosterID', rosterId, { Status: 'REVIEW', ManagerNote: 'Reopened: ' + String(note).trim() });
        writeAudit_(user.EmpID, user.Role, 'REOPEN_ROSTER', 'Roster', rosterId, 'Reopened: ' + note);
      } else if (act === 'ARCHIVE') {
        updateRow('Rosters', 'RosterID', rosterId, { Status: 'ARCHIVED' });
        writeAudit_(user.EmpID, user.Role, 'ARCHIVE_ROSTER', 'Roster', rosterId, 'Archived roster');
      }

      return { ok: true, data: { rosterId: rosterId, action: act } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Returns the authenticated user's own roster schedule and requests raised for them.
 * @param {string} token
 * @param {string=} rosterId
 * @return {Object}
 */
function getMyRoster(token, rosterId) {
  try {
    var user = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT']);
    var rosters = getRows('Rosters').filter(function (r) {
      if (user.Role === 'AGENT') return r.Status !== 'DRAFT' && r.Status !== 'ARCHIVED';
      return r.Status !== 'ARCHIVED';
    });
    rosters.sort(function (a, b) { return String(b.StartDate).localeCompare(String(a.StartDate)); });

    var chosen = rosterId
      ? rosters.filter(function (r) { return r.RosterID === rosterId; })[0]
      : rosters[0];

    if (!chosen) return { ok: true, data: { rosters: [], roster: null, days: [], requests: [] } };

    var shifts = getRows('RosterShifts').filter(function (s) {
      return String(s.RosterID) === String(chosen.RosterID) &&
             String(s.EmpID).toUpperCase() === String(user.EmpID).toUpperCase();
    });
    shifts.sort(function (a, b) { return String(a.Date).localeCompare(String(b.Date)); });

    var codeMap = {};
    getRows('ShiftCodes').forEach(function (c) { codeMap[String(c.Code).toUpperCase()] = c; });

    var days = shifts.map(function (s) {
      var meta = codeMap[String(s.Shift).toUpperCase()];
      return {
        date: s.Date,
        shift: s.Shift,
        originalShift: s.OriginalShift,
        changed: String(s.Shift) !== String(s.OriginalShift),
        label: meta ? meta.Label : 'Custom Shift'
      };
    });

    var myReqs = getRows('Requests').filter(function (r) {
      return String(r.RosterID) === String(chosen.RosterID) &&
        (String(r.EmpID).toUpperCase() === String(user.EmpID).toUpperCase() ||
         String(r.PeerEmpID).toUpperCase() === String(user.EmpID).toUpperCase());
    });

    return { ok: true, data: { rosters: rosters, roster: chosen, days: days, requests: myReqs } };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
`,
  },
  {
    filename: 'Requests.gs',
    category: 'server',
    description: 'Change request engine (SWAP, LEAVE, COMP_OFF, WO_CHANGE, SHIFT_CHANGE), TL team-scope validation, conflict detection, and bulk manager approvals.',
    content: `/**
 * @fileoverview Change Requests: raise (TL), withdraw (TL), conflict check & approve/reject (MANAGER/SUPER_ADMIN).
 */

function isWorkingShift_(shift, shiftCodes) {
  var s = String(shift || '').trim().toUpperCase();
  for (var i = 0; i < shiftCodes.length; i++) {
    if (String(shiftCodes[i].Code).toUpperCase() === s) {
      return String(shiftCodes[i].Type).toUpperCase() === 'WORK';
    }
  }
  return SHIFT_TIME_REGEX_.test(String(shift || '').trim());
}

/**
 * Pure effect calculator for all 5 change request types.
 * @param {Object} input
 * @param {Object} roster
 * @param {Array<Object>} rosterShifts
 * @param {Array<Object>} shiftCodes
 * @return {{effects: Array<Object>, warnings: Array<string>}}
 */
function computeRequestPlan_(input, roster, rosterShifts, shiftCodes) {
  var dates = getDateRange_(String(roster.StartDate), Number(roster.Days));
  var validDates = {};
  dates.forEach(function (d) { validDates[d] = true; });

  var cellMap = {};
  rosterShifts.forEach(function (s) {
    cellMap[String(s.EmpID).toUpperCase() + '|' + s.Date] = s;
  });

  function mustCell(empId, dt) {
    var c = cellMap[String(empId).toUpperCase() + '|' + dt];
    if (!c) throw new Error('Employee ' + empId + ' is not rostered on ' + dt);
    return c;
  }

  var empId = String(input.empId || '').trim().toUpperCase();
  var peerEmpId = String(input.peerEmpId || '').trim().toUpperCase();
  var type = String(input.type || '').toUpperCase();
  var date = String(input.date || '').trim();
  var date2 = String(input.date2 || '').trim();

  if (!validDates[date]) throw new Error('Date ' + date + ' is outside the roster range.');

  var effects = [];
  if (type === 'SWAP') {
    if (!peerEmpId || peerEmpId === empId) throw new Error('Select a different swap partner.');
    var c1 = mustCell(empId, date);
    var c2 = mustCell(peerEmpId, date);
    if (c1.Shift === c2.Shift) throw new Error('Both employees already have the same shift.');
    effects.push({ empId: empId, date: date, before: c1.Shift, after: c2.Shift });
    effects.push({ empId: peerEmpId, date: date, before: c2.Shift, after: c1.Shift });
  } else if (type === 'LEAVE') {
    var endDate = date2 || date;
    if (!validDates[endDate] || endDate < date) throw new Error('Invalid leave end date.');
    if (!input.leaveType) throw new Error('Leave type is required.');
    var cur = date;
    while (cur <= endDate) {
      var lc = mustCell(empId, cur);
      if (String(lc.Shift).toUpperCase() !== 'WO' && String(lc.Shift).toUpperCase() !== 'L') {
        effects.push({ empId: empId, date: cur, before: lc.Shift, after: 'L' });
      }
      cur = addDaysYmd_(cur, 1);
    }
    if (effects.length === 0) throw new Error('Selected range contains no working shifts (WO days are skipped).');
  } else if (type === 'COMP_OFF') {
    var cc = mustCell(empId, date);
    if (String(cc.Shift).toUpperCase() === 'WO' || String(cc.Shift).toUpperCase() === 'CO') {
      throw new Error('Comp Off cannot be applied on ' + cc.Shift);
    }
    effects.push({ empId: empId, date: date, before: cc.Shift, after: 'CO' });
  } else if (type === 'WO_CHANGE') {
    if (!date2 || !validDates[date2] || date2 === date) throw new Error('Select a different valid New WO date.');
    var wOld = mustCell(empId, date);
    var wNew = mustCell(empId, date2);
    if (String(wOld.Shift).toUpperCase() !== 'WO') throw new Error('Current WO date must be WO (found ' + wOld.Shift + ').');
    if (String(wNew.Shift).toUpperCase() === 'WO') throw new Error('Target New WO date is already WO.');
    effects.push({ empId: empId, date: date, before: wOld.Shift, after: wNew.Shift });
    effects.push({ empId: empId, date: date2, before: wNew.Shift, after: 'WO' });
  } else if (type === 'SHIFT_CHANGE') {
    var ns = String(input.newShift || '').trim();
    if (!isValidShift_(ns, shiftCodes)) throw new Error('Select a valid new shift code.');
    var sc = mustCell(empId, date);
    if (sc.Shift === ns) throw new Error('Employee already has shift ' + ns + ' on ' + date);
    effects.push({ empId: empId, date: date, before: sc.Shift, after: ns });
  } else {
    throw new Error('Invalid request type: ' + type);
  }

  // Warn if On-Floor drops below MIN_ON_FLOOR
  var minFloor = Number(getSettingValue('MIN_ON_FLOOR', '6'));
  var warnings = [];
  var affectedDates = {};
  effects.forEach(function (e) { affectedDates[e.date] = true; });
  Object.keys(affectedDates).forEach(function (dt) {
    var beforeCnt = rosterShifts.filter(function (s) { return s.Date === dt && isWorkingShift_(s.Shift, shiftCodes); }).length;
    var delta = 0;
    effects.forEach(function (e) {
      if (e.date === dt) {
        delta += (isWorkingShift_(e.after, shiftCodes) ? 1 : 0) - (isWorkingShift_(e.before, shiftCodes) ? 1 : 0);
      }
    });
    if (beforeCnt + delta < minFloor) {
      warnings.push('On-floor count on ' + dt + ' drops to ' + (beforeCnt + delta) + ' (MIN_ON_FLOOR=' + minFloor + ').');
    }
  });

  return { effects: effects, warnings: warnings };
}

/**
 * Raises a new change request (TL and SUPER_ADMIN only; roster must be REVIEW).
 * @param {string} token
 * @param {Object} input
 * @return {Object}
 */
function raiseRequest(token, input) {
  try {
    var actor = requireAuth(token, ['TL', 'SUPER_ADMIN']);
    if (!String(input.reason || '').trim()) return { ok: false, error: 'Reason is required.' };

    return withScriptLock_(function () {
      var roster = findRow('Rosters', function (r) { return String(r.RosterID) === String(input.rosterId); });
      if (!roster) return { ok: false, error: 'Roster not found.' };
      if (String(roster.Status) !== 'REVIEW') {
        return { ok: false, error: 'Change requests can only be raised while the roster is in REVIEW.' };
      }

      var targetEmpId = String(input.empId || '').trim().toUpperCase();
      var emp = findRow('Users', function (u) { return String(u.EmpID).toUpperCase() === targetEmpId; });
      if (!emp) return { ok: false, error: 'Employee ' + targetEmpId + ' not found.' };

      // Strict TL boundary check enforced on the server
      if (actor.Role === 'TL' && String(emp.TL_ID).toUpperCase() !== String(actor.EmpID).toUpperCase()) {
        return { ok: false, error: 'Permission denied: Team Leads may only raise requests for agents in their own team.' };
      }

      // Duplicate open request check
      var openDup = findRow('Requests', function (r) {
        return String(r.RosterID) === String(roster.RosterID) &&
          String(r.EmpID).toUpperCase() === targetEmpId &&
          String(r.Date) === String(input.date) &&
          String(r.Type) === String(input.type).toUpperCase() &&
          String(r.Status) === 'PENDING_MANAGER';
      });
      if (openDup) {
        return { ok: false, error: 'An open ' + input.type + ' request already exists for ' + targetEmpId + ' on ' + input.date + '.' };
      }

      var rosterShifts = getRows('RosterShifts').filter(function (s) { return s.RosterID === roster.RosterID; });
      var plan = computeRequestPlan_(input, roster, rosterShifts, getRows('ShiftCodes'));

      var reqId = 'REQ-' + Utilities.formatDate(new Date(), getTimezone_(), 'MMdd-HHmmss');
      var now = formatTimestamp_();
      var rec = {
        ReqID: reqId,
        RosterID: roster.RosterID,
        Type: String(input.type).toUpperCase(),
        EmpID: targetEmpId,
        PeerEmpID: String(input.peerEmpId || '').trim().toUpperCase(),
        Date: String(input.date || ''),
        Date2: String(input.date2 || ''),
        NewShift: String(input.newShift || ''),
        LeaveType: String(input.leaveType || ''),
        Reason: String(input.reason).trim(),
        Status: 'PENDING_MANAGER',
        RaisedBy: actor.EmpID,
        RaisedAt: now,
        ActionBy: '',
        ActionAt: '',
        ActionNote: '',
        EffectJSON: JSON.stringify(plan.effects)
      };

      insertRow('Requests', rec);
      writeAudit_(actor.EmpID, actor.Role, 'RAISE_REQUEST', 'Request', reqId,
        rec.Type + ' for ' + targetEmpId + ' on ' + rec.Date);
      notifyRequestRaised_(rec, actor);

      return { ok: true, data: { reqId: reqId, effects: plan.effects, warnings: plan.warnings } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Lists change requests filtered by caller role and optional criteria.
 * @param {string} token
 * @param {Object=} filters
 * @return {Object}
 */
function listRequests(token, filters) {
  try {
    var actor = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL']);
    var f = filters || {};
    var rows = getRows('Requests').reverse();

    var filtered = rows.filter(function (r) {
      if (actor.Role === 'TL' && String(r.RaisedBy).toUpperCase() !== String(actor.EmpID).toUpperCase()) {
        return false;
      }
      if (f.status && f.status !== 'ALL' && String(r.Status) !== String(f.status)) return false;
      if (f.rosterId && String(r.RosterID) !== String(f.rosterId)) return false;
      return true;
    });

    return { ok: true, data: filtered };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Withdraws a TL's own pending request.
 * @param {string} token
 * @param {string} reqId
 * @return {Object}
 */
function withdrawRequest(token, reqId) {
  try {
    var actor = requireAuth(token, ['TL', 'SUPER_ADMIN']);
    return withScriptLock_(function () {
      var req = findRow('Requests', function (r) { return String(r.ReqID) === String(reqId); });
      if (!req) return { ok: false, error: 'Request not found.' };
      if (req.Status !== 'PENDING_MANAGER') return { ok: false, error: 'Only pending requests can be withdrawn.' };
      if (actor.Role === 'TL' && String(req.RaisedBy).toUpperCase() !== String(actor.EmpID).toUpperCase()) {
        return { ok: false, error: 'You may only withdraw your own requests.' };
      }

      updateRow('Requests', 'ReqID', reqId, {
        Status: 'WITHDRAWN',
        ActionBy: actor.EmpID,
        ActionAt: formatTimestamp_(),
        ActionNote: 'Withdrawn by requester'
      });
      writeAudit_(actor.EmpID, actor.Role, 'WITHDRAW_REQUEST', 'Request', reqId, 'Withdrew request');
      return { ok: true, data: { reqId: reqId } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Approves or rejects a change request (MANAGER and SUPER_ADMIN only).
 * Recomputes live effects on approval and returns conflict details if confirmConflict is not set.
 * @param {string} token
 * @param {string} reqId
 * @param {string} decision 'APPROVE' | 'REJECT'
 * @param {string=} note
 * @param {boolean=} confirmConflict
 * @return {Object}
 */
function actionRequest(token, reqId, decision, note, confirmConflict) {
  try {
    var actor = requireAuth(token, ['SUPER_ADMIN', 'MANAGER']);
    var dec = String(decision || '').toUpperCase();
    if (dec !== 'APPROVE' && dec !== 'REJECT') return { ok: false, error: 'Decision must be APPROVE or REJECT.' };
    if (dec === 'REJECT' && !String(note || '').trim()) {
      return { ok: false, error: 'A rejection note is required.' };
    }

    return withScriptLock_(function () {
      var req = findRow('Requests', function (r) { return String(r.ReqID) === String(reqId); });
      if (!req) return { ok: false, error: 'Request not found.' };
      if (req.Status !== 'PENDING_MANAGER') {
        return { ok: false, error: 'Request is already ' + req.Status + '.' };
      }

      var now = formatTimestamp_();
      if (dec === 'REJECT') {
        updateRow('Requests', 'ReqID', reqId, {
          Status: 'REJECTED',
          ActionBy: actor.EmpID,
          ActionAt: now,
          ActionNote: String(note).trim()
        });
        writeAudit_(actor.EmpID, actor.Role, 'REJECT_REQUEST', 'Request', reqId, 'Rejected: ' + note);
        notifyRequestDecision_(req, 'REJECTED', String(note).trim());
        return { ok: true, data: { reqId: reqId, status: 'REJECTED' } };
      }

      // APPROVE: recompute live effects and verify against saved EffectJSON
      var roster = findRow('Rosters', function (r) { return String(r.RosterID) === String(req.RosterID); });
      if (!roster) return { ok: false, error: 'Associated roster not found.' };
      var rosterShifts = getRows('RosterShifts').filter(function (s) { return s.RosterID === roster.RosterID; });

      var savedEffects = JSON.parse(req.EffectJSON || '[]');
      var cellIndex = {};
      rosterShifts.forEach(function (s) { cellIndex[String(s.EmpID).toUpperCase() + '|' + s.Date] = s.Shift; });

      var conflicts = [];
      savedEffects.forEach(function (e) {
        var cur = cellIndex[String(e.empId).toUpperCase() + '|' + e.date];
        if (String(cur) !== String(e.before)) {
          conflicts.push({ empId: e.empId, date: e.date, expectedBefore: e.before, currentShift: cur, plannedAfter: e.after });
        }
      });

      if (conflicts.length > 0 && !confirmConflict) {
        return { ok: false, conflict: true, conflicts: conflicts, error: 'Underlying shift(s) changed since this request was raised. Confirm to force apply.' };
      }

      var plan = computeRequestPlan_({
        rosterId: req.RosterID,
        type: req.Type,
        empId: req.EmpID,
        peerEmpId: req.PeerEmpID,
        date: req.Date,
        date2: req.Date2,
        newShift: req.NewShift,
        leaveType: req.LeaveType,
        reason: req.Reason
      }, roster, rosterShifts, getRows('ShiftCodes'));

      var applyMap = {};
      plan.effects.forEach(function (e) { applyMap[String(e.empId).toUpperCase() + '|' + e.date] = e.after; });

      // Apply all cell changes in ONE bulk write
      batchUpdate('RosterShifts', function (row) {
        if (String(row.RosterID) !== String(roster.RosterID)) return null;
        var k = String(row.EmpID).toUpperCase() + '|' + row.Date;
        if (applyMap.hasOwnProperty(k)) {
          return { Shift: applyMap[k], UpdatedBy: actor.EmpID, UpdatedAt: now };
        }
        return null;
      });

      updateRow('Requests', 'ReqID', reqId, {
        Status: 'APPROVED',
        ActionBy: actor.EmpID,
        ActionAt: now,
        ActionNote: String(note || '').trim(),
        EffectJSON: JSON.stringify(plan.effects)
      });

      writeAudit_(actor.EmpID, actor.Role, 'APPROVE_REQUEST', 'Request', reqId,
        'Applied ' + plan.effects.length + ' shift change(s)');
      notifyRequestDecision_(req, 'APPROVED', String(note || '').trim());

      return { ok: true, data: { reqId: reqId, status: 'APPROVED', appliedEffects: plan.effects } };
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
`,
  },
  {
    filename: 'Notify.gs',
    category: 'server',
    description: 'Quota-safe MailApp notification batcher that respects SEND_EMAILS and logs failures without crashing.',
    content: `/**
 * @fileoverview MailApp email notifications with quota checking and non-fatal error logging.
 */

function sendNotificationEmails_(recipients, subject, body) {
  try {
    if (getSettingValue('SEND_EMAILS', 'TRUE').toUpperCase() !== 'TRUE') return;
    var unique = {};
    recipients.forEach(function (e) {
      var clean = String(e || '').trim().toLowerCase();
      if (clean && clean.indexOf('@') > 0) unique[clean] = true;
    });
    var list = Object.keys(unique);
    if (list.length === 0) return;

    var remaining = MailApp.getRemainingDailyQuota();
    if (remaining < 1) {
      Logger.log('MailApp quota exhausted; skipped email: ' + subject);
      return;
    }

    // Batch non-personalized recipients via BCC in chunks of 45 to conserve quota
    var chunkSize = 45;
    for (var i = 0; i < list.length; i += chunkSize) {
      if (MailApp.getRemainingDailyQuota() < 1) break;
      var chunk = list.slice(i, i + chunkSize);
      MailApp.sendEmail({
        to: chunk[0],
        bcc: chunk.slice(1).join(','),
        subject: subject,
        body: body
      });
    }
  } catch (err) {
    Logger.log('Notification error (' + subject + '): ' + err.message);
  }
}

function notifyRosterPublished_(roster) {
  var tls = getRows('Users').filter(function (u) {
    return String(u.Role) === 'TL' && String(u.Status) === 'ACTIVE';
  }).map(function (u) { return u.Email; });

  sendNotificationEmails_(
    tls,
    '[Roster Desk] Roster ready for TL review: ' + roster.Title,
    'The tentative roster "' + roster.Title + '" (' + roster.StartDate + ', ' + roster.Days +
    ' days) is now open for review. Please submit any change requests for your team.'
  );
}

function notifyRequestRaised_(req, actor) {
  var mgrs = getRows('Users').filter(function (u) {
    return String(u.Role) === 'MANAGER' && String(u.Status) === 'ACTIVE';
  }).map(function (u) { return u.Email; });

  sendNotificationEmails_(
    mgrs,
    '[Roster Desk] Change request ' + req.ReqID + ' awaiting approval',
    actor.Name + ' (' + actor.EmpID + ') raised a ' + req.Type + ' request for ' + req.EmpID +
    ' on ' + req.Date + '.\\nReason: ' + req.Reason
  );
}

function notifyRequestDecision_(req, status, note) {
  var tl = findRow('Users', function (u) { return String(u.EmpID).toUpperCase() === String(req.RaisedBy).toUpperCase(); });
  if (!tl || !tl.Email) return;
  sendNotificationEmails_(
    [tl.Email],
    '[Roster Desk] Request ' + req.ReqID + ' ' + status,
    'Your ' + req.Type + ' request (' + req.ReqID + ') for ' + req.EmpID + ' on ' + req.Date +
    ' was ' + status + '.\\nManager note: ' + (note || '(none)')
  );
}

function notifyRosterSubmitted_(roster) {
  var mgrs = getRows('Users').filter(function (u) {
    return String(u.Role) === 'MANAGER' && String(u.Status) === 'ACTIVE';
  }).map(function (u) { return u.Email; });

  sendNotificationEmails_(
    mgrs,
    '[Roster Desk] Roster pending final approval: ' + roster.Title,
    'Review has closed for "' + roster.Title + '". Please review and approve or send back with a note.'
  );
}

function notifyRosterSentBack_(roster, note) {
  var users = getRows('Users');
  var recipients = users.filter(function (u) {
    return String(u.Status) === 'ACTIVE' &&
      (String(u.Role) === 'WFM' || String(u.EmpID).toUpperCase() === String(roster.CreatedBy).toUpperCase());
  }).map(function (u) { return u.Email; });

  sendNotificationEmails_(
    recipients,
    '[Roster Desk] Roster sent back for revision: ' + roster.Title,
    'The manager sent back "' + roster.Title + '" to REVIEW.\\nNote: ' + note
  );
}

function notifyFinalRosterApproved_(roster, approver) {
  if (getSettingValue('SEND_EMAILS', 'TRUE').toUpperCase() !== 'TRUE') return;
  var shifts = getRows('RosterShifts').filter(function (s) { return s.RosterID === roster.RosterID; });
  var userMap = {};
  getRows('Users').forEach(function (u) { userMap[String(u.EmpID).toUpperCase()] = u; });

  var byEmp = {};
  shifts.forEach(function (s) {
    var id = String(s.EmpID).toUpperCase();
    if (!byEmp[id]) byEmp[id] = [];
    byEmp[id].push(s);
  });

  Object.keys(byEmp).forEach(function (empId) {
    try {
      if (MailApp.getRemainingDailyQuota() < 1) return;
      var u = userMap[empId];
      if (!u || !u.Email || String(u.Status).toUpperCase() !== 'ACTIVE') return;
      var lines = byEmp[empId]
        .sort(function (a, b) { return String(a.Date).localeCompare(String(b.Date)); })
        .map(function (s) { return s.Date + ' : ' + s.Shift; })
        .join('\\n');

      MailApp.sendEmail({
        to: u.Email,
        subject: '[Roster Desk] Final Approved Roster: ' + roster.Title,
        body: 'Hello ' + u.Name + ',\\n\\nYour roster "' + roster.Title + '" was approved by ' +
          approver.Name + '.\\n\\nYour schedule:\\n' + lines
      });
    } catch (err) {
      Logger.log('Failed agent approval email for ' + empId + ': ' + err.message);
    }
  });
}
`,
  },
  {
    filename: 'Export.gs',
    category: 'server',
    description: 'Exports formatted colour-coded Google Sheet in Drive and CSV string downloads for rosters and templates.',
    content: `/**
 * @fileoverview Export rosters to a colour-coded Google Sheet in Drive or CSV, plus template generator.
 */

/**
 * Exports a roster to a new colour-coded Google Sheet in Drive (WFM, MANAGER, SUPER_ADMIN).
 * @param {string} token
 * @param {string} rosterId
 * @return {Object}
 */
function exportRosterToSheet(token, rosterId) {
  try {
    var actor = requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM']);
    var gridRes = getRosterGrid(token, rosterId);
    if (!gridRes.ok) return gridRes;

    var g = gridRes.data;
    var ss = SpreadsheetApp.create('Roster Desk - ' + g.roster.Title);
    var sheet = ss.getActiveSheet();
    sheet.setName('Roster');

    var headers = ['EmpID', 'Name', 'Team'].concat(g.dates);
    var values = [headers];
    var bgRows = [headers.map(function () { return '#0F172A'; })];
    var fgRows = [headers.map(function () { return '#FFFFFF'; })];

    var codeColors = {};
    g.shiftCodes.forEach(function (c) { codeColors[String(c.Code).toUpperCase()] = c.Colour || '#FFFFFF'; });

    g.employees.forEach(function (emp) {
      var row = [emp.EmpID, emp.Name, emp.Team];
      var bg = ['#FFFFFF', '#FFFFFF', '#FFFFFF'];
      var fg = ['#0F172A', '#0F172A', '#475569'];

      g.dates.forEach(function (dt) {
        var cell = g.cells[String(emp.EmpID).toUpperCase() + '|' + dt];
        var sh = cell ? cell.shift : '';
        row.push(sh);
        var cHex = codeColors[String(sh).toUpperCase()] || '#FFFFFF';
        bg.push(cHex);
        fg.push(cHex === '#1E293B' ? '#FFFFFF' : '#0F172A');
      });

      values.push(row);
      bgRows.push(bg);
      fgRows.push(fg);
    });

    var range = sheet.getRange(1, 1, values.length, headers.length);
    range.setNumberFormat('@');
    range.setValues(values);
    range.setBackgrounds(bgRows);
    range.setFontColors(fgRows);
    sheet.setFrozenRows(1);
    sheet.setFrozenColumns(3);
    sheet.autoResizeColumns(1, headers.length);

    withScriptLock_(function () {
      writeAudit_(actor.EmpID, actor.Role, 'EXPORT_SHEET', 'Roster', rosterId, 'Created Drive Sheet ' + ss.getId());
    });

    return { ok: true, data: { url: ss.getUrl(), name: ss.getName() } };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Generates a pre-filled CSV template with all active rostered staff and requested dates.
 * @param {string} token
 * @param {string} startDate yyyy-MM-dd
 * @param {number} days
 * @return {Object}
 */
function generateRosterTemplateCsv(token, startDate, days) {
  try {
    requireAuth(token, ['SUPER_ADMIN', 'MANAGER', 'WFM']);
    var dates = getDateRange_(startDate || formatYmd_(new Date()), Math.min(Number(days || 7), 31));
    var active = getRows('Users').filter(function (u) {
      return String(u.Status).toUpperCase() === 'ACTIVE' &&
        (String(u.Role) === 'AGENT' || String(u.Role) === 'TL');
    });

    var lines = [['Employee ID', 'Name', 'Email', 'Team'].concat(dates).join(',')];
    active.forEach(function (u) {
      var cols = [u.EmpID, u.Name, u.Email, u.Team].concat(dates.map(function () { return '09:00-18:00'; }));
      lines.push(cols.map(csvEscape_).join(','));
    });

    return { ok: true, data: { csv: lines.join('\\n'), filename: 'roster-template-' + dates[0] + '.csv' } };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function csvEscape_(v) {
  var s = String(v === undefined || v === null ? '' : v);
  if (s.indexOf(',') >= 0 || s.indexOf('"') >= 0 || s.indexOf('\\n') >= 0) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}
`,
  },
];
