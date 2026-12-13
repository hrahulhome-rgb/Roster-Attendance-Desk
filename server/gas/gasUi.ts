import type { GasFileEntry } from './gasCore.ts';

export const GAS_UI_FILES: GasFileEntry[] = [
  {
    filename: 'Index.html',
    category: 'client',
    description: 'Single-page HtmlService shell pulling in Styles.html and JavaScript.html via include(), with login screen, forced password change, role-filtered navigation, and modals.',
    content: `<!DOCTYPE html>
<html lang="en">
<head>
  <base target="_top">
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Roster &amp; Attendance Desk — Vertex Global Services</title>
  <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet">
  <?!= include('Styles'); ?>
</head>
<body>
  <div id="loadingOverlay" class="rd-loader d-none" aria-live="polite" role="status">
    <div class="spinner-border text-primary" role="status"></div>
    <div class="mt-2 small fw-medium text-secondary">Working...</div>
  </div>

  <div id="toastContainer" class="toast-container position-fixed top-0 end-0 p-3"></div>

  <!-- LOGIN VIEW -->
  <main id="loginView" class="container py-5">
    <div class="row justify-content-center">
      <div class="col-md-5">
        <div class="card border shadow-sm">
          <div class="card-body p-4">
            <h1 class="h4 fw-bold mb-1">Roster &amp; Attendance Desk</h1>
            <p id="loginOrgSubtitle" class="text-secondary small mb-4">Vertex Global Services</p>

            <div id="googleLoginBlock" class="mb-3">
              <button id="btnGoogleLogin" type="button" class="btn btn-outline-dark w-100">
                Sign in with Google Workspace Account
              </button>
              <div class="text-center text-muted small my-3">or sign in with Employee ID</div>
            </div>

            <form id="passwordLoginForm">
              <div class="mb-3">
                <label for="loginEmpId" class="form-label small fw-semibold">Employee ID</label>
                <input id="loginEmpId" type="text" class="form-control" placeholder="e.g. SA001" required autocomplete="username">
              </div>
              <div class="mb-3">
                <label for="loginPassword" class="form-label small fw-semibold">Password</label>
                <input id="loginPassword" type="password" class="form-control" required autocomplete="current-password">
              </div>
              <button type="submit" class="btn btn-primary w-100">Sign In</button>
            </form>
          </div>
        </div>
      </div>
    </div>
  </main>

  <!-- FORCED PASSWORD CHANGE VIEW -->
  <main id="forcePwdView" class="container py-5 d-none">
    <div class="row justify-content-center">
      <div class="col-md-5">
        <div class="card border shadow-sm">
          <div class="card-body p-4">
            <h2 class="h5 fw-bold mb-2">Change Temporary Password</h2>
            <p class="small text-secondary mb-3">Choose a new password with at least 8 characters to continue.</p>
            <form id="forcePwdForm">
              <div class="mb-3">
                <label for="curPwd" class="form-label small fw-semibold">Current Password</label>
                <input id="curPwd" type="password" class="form-control" required>
              </div>
              <div class="mb-3">
                <label for="newPwd" class="form-label small fw-semibold">New Password (min 8 chars)</label>
                <input id="newPwd" type="password" class="form-control" minlength="8" required>
              </div>
              <button type="submit" class="btn btn-primary w-100">Update Password</button>
            </form>
          </div>
        </div>
      </div>
    </div>
  </main>

  <!-- MAIN APP SHELL -->
  <div id="appShell" class="rd-shell d-none">
    <aside class="rd-sidebar border-end bg-white d-flex flex-column">
      <div class="p-3 border-bottom">
        <div class="fw-bold fs-6">Roster &amp; Attendance Desk</div>
        <div id="sidebarOrgName" class="small text-secondary text-truncate"></div>
      </div>
      <nav id="sideNav" class="nav flex-column p-2 flex-grow-1" aria-label="Primary navigation"></nav>
      <div class="p-3 border-top bg-light">
        <div id="userDisplayName" class="fw-semibold small text-truncate"></div>
        <div id="userDisplayMeta" class="text-secondary small font-monospace"></div>
        <div class="mt-2 d-flex gap-2">
          <button id="btnLogout" type="button" class="btn btn-sm btn-outline-secondary w-100">Sign Out</button>
        </div>
      </div>
    </aside>

    <div class="rd-main flex-grow-1 d-flex flex-column">
      <header class="bg-white border-bottom px-4 py-3 d-flex align-items-center justify-content-between">
        <h2 id="pageTitle" class="h5 mb-0 fw-bold">Dashboard</h2>
        <div id="headerActions" class="d-flex gap-2"></div>
      </header>
      <section id="mainContent" class="p-4 flex-grow-1 overflow-auto"></section>
    </div>
  </div>

  <!-- GENERIC CONFIRM / INPUT MODAL (replaces window.alert / confirm) -->
  <div class="modal fade" id="rdModal" tabindex="-1" aria-hidden="true">
    <div class="modal-dialog modal-dialog-centered">
      <div class="modal-content">
        <div class="modal-header">
          <h5 id="rdModalTitle" class="modal-title fs-6 fw-bold">Confirm</h5>
          <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
        </div>
        <div id="rdModalBody" class="modal-body"></div>
        <div id="rdModalFooter" class="modal-footer"></div>
      </div>
    </div>
  </div>

  <script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>
  <?!= include('JavaScript'); ?>
</body>
</html>
`,
  },
  {
    filename: 'Styles.html',
    category: 'client',
    description: 'Clean enterprise styling, sticky roster table headers/first column, shift colour coding, hatched WO pattern, red changed-cell corner marker, and pending dot.',
    content: `<style>
  :root {
    --rd-bg: #f8fafc;
    --rd-border: #e2e8f0;
    --rd-ink: #0f172a;
    --rd-accent: #1d4ed8;
  }
  body {
    background: var(--rd-bg);
    color: var(--rd-ink);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .rd-shell { display: flex; min-height: 100vh; }
  .rd-sidebar { width: 248px; flex-shrink: 0; }
  .rd-main { min-width: 0; }
  @media (max-width: 768px) {
    .rd-shell { flex-direction: column; }
    .rd-sidebar { width: 100%; }
  }
  .rd-loader {
    position: fixed; inset: 0; z-index: 2000;
    background: rgba(255, 255, 255, 0.78);
    display: flex; flex-direction: column; align-items: center; justify-content: center;
  }
  .rd-nav-btn {
    text-align: left; border: 0; background: transparent; padding: 8px 12px;
    border-radius: 6px; font-size: 0.9rem; color: #334155; display: flex; justify-content: space-between;
  }
  .rd-nav-btn:hover { background: #f1f5f9; color: #0f172a; }
  .rd-nav-btn.active { background: #eff6ff; color: var(--rd-accent); font-weight: 600; }

  /* Sticky Roster Grid */
  .rd-grid-wrap { max-height: 68vh; overflow: auto; border: 1px solid var(--rd-border); background: #fff; border-radius: 8px; }
  .rd-grid { border-collapse: separate; border-spacing: 0; width: max-content; min-width: 100%; font-size: 12px; }
  .rd-grid th, .rd-grid td { border-right: 1px solid var(--rd-border); border-bottom: 1px solid var(--rd-border); padding: 6px 8px; white-space: nowrap; }
  .rd-grid thead th { position: sticky; top: 0; z-index: 3; background: #f8fafc; font-weight: 600; }
  .rd-grid .rd-sticky-col { position: sticky; left: 0; z-index: 2; background: #fff; min-width: 185px; }
  .rd-grid thead .rd-sticky-col { z-index: 4; background: #f8fafc; }
  .rd-grid tfoot td { position: sticky; bottom: 0; z-index: 3; background: #f8fafc; font-weight: 700; font-variant-numeric: tabular-nums; }
  .rd-grid .rd-own-team td.rd-sticky-col { background: #eff6ff; }

  .rd-cell {
    position: relative; text-align: center; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-variant-numeric: tabular-nums; cursor: pointer; min-width: 92px;
  }
  .rd-cell:focus-visible { outline: 2px solid var(--rd-accent); outline-offset: -2px; }
  .rd-shift-wo {
    background-color: #f1f5f9;
    background-image: repeating-linear-gradient(-45deg, transparent, transparent 5px, rgba(100,116,139,0.16) 5px, rgba(100,116,139,0.16) 7px);
    color: #475569;
  }
  .rd-shift-leave { background: #fee2e2; color: #991b1b; font-weight: 600; }
  .rd-shift-co { background: #fffbeb; color: #92400e; box-shadow: inset 0 0 0 1.5px #d97706; font-weight: 600; }
  .rd-shift-morning { background: #dbeafe; color: #1e3a8a; }
  .rd-shift-day { background: #e0f2fe; color: #0c4a6e; }
  .rd-shift-evening { background: #ede9fe; color: #4c1d95; }
  .rd-shift-night { background: #1e293b; color: #f8fafc; }

  /* Red top-right triangle for Shift != OriginalShift */
  .rd-changed::after {
    content: ""; position: absolute; top: 0; right: 0; width: 0; height: 0;
    border-style: solid; border-width: 0 9px 9px 0; border-color: transparent #dc2626 transparent transparent;
  }
  /* Pending change request dot */
  .rd-pending-dot {
    position: absolute; bottom: 3px; right: 4px; width: 6px; height: 6px;
    border-radius: 50%; background: #d97706;
  }
  /* Agent My Roster Calendar Grid */
  .rd-cal-grid {
    display: grid; grid-template-columns: repeat(7, minmax(115px, 1fr));
    border-top: 1px solid var(--rd-border); border-left: 1px solid var(--rd-border);
    background: #fff;
  }
  .rd-cal-head {
    background: #f8fafc; font-size: 12px; font-weight: 600; text-align: center;
    padding: 8px; border-right: 1px solid var(--rd-border); border-bottom: 1px solid var(--rd-border);
  }
  .rd-cal-day {
    position: relative; min-height: 112px; padding: 8px;
    border-right: 1px solid var(--rd-border); border-bottom: 1px solid var(--rd-border);
    display: flex; flex-direction: column; justify-content: space-between;
  }
  .rd-cal-out { background: #f8fafc; color: #94a3b8; }
  .rd-cal-shift {
    border-radius: 6px; padding: 6px 8px; border: 1px solid rgba(15,23,42,0.08);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px;
  }
</style>
`,
  },
  {
    filename: 'JavaScript.html',
    category: 'client',
    description: 'Vanilla JS SPA controller calling google.script.run with token management, XSS escaping, toasts, and full handlers for all 7 screens.',
    content: `<script>
(function () {
  var state = {
    token: sessionStorage.getItem('rd_token') || '',
    user: null,
    config: { orgName: 'Roster Desk', authMode: 'BOTH' },
    activeTab: 'dashboard',
    rosters: [],
    selectedRosterId: '',
    gridData: null
  };

  function escapeHtml(str) {
    return String(str === undefined || str === null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function setLoading(on) {
    document.getElementById('loadingOverlay').classList.toggle('d-none', !on);
  }

  function showToast(msg, isError) {
    var box = document.getElementById('toastContainer');
    var el = document.createElement('div');
    el.className = 'toast align-items-center text-white border-0 show mb-2 ' + (isError ? 'bg-danger' : 'bg-dark');
    el.innerHTML = '<div class="d-flex"><div class="toast-body small">' + escapeHtml(msg) +
      '</div><button type="button" class="btn-close btn-close-white me-2 m-auto" aria-label="Close"></button></div>';
    el.querySelector('button').onclick = function () { el.remove(); };
    box.appendChild(el);
    setTimeout(function () { el.remove(); }, 4500);
  }

  function runServer(fnName) {
    var args = Array.prototype.slice.call(arguments, 1);
    setLoading(true);
    return new Promise(function (resolve, reject) {
      var runner = google.script.run
        .withSuccessHandler(function (res) {
          setLoading(false);
          if (res && res.ok === false) {
            if (res.conflict) return resolve(res);
            showToast(res.error || 'Operation failed', true);
            return reject(new Error(res.error || 'Operation failed'));
          }
          resolve(res);
        })
        .withFailureHandler(function (err) {
          setLoading(false);
          showToast(err.message || 'Server error', true);
          reject(err);
        });
      runner[fnName].apply(runner, args);
    });
  }

  function openModal(title, bodyHtml, footerButtons) {
    document.getElementById('rdModalTitle').textContent = title;
    document.getElementById('rdModalBody').innerHTML = bodyHtml;
    var footer = document.getElementById('rdModalFooter');
    footer.innerHTML = '';
    var modalEl = document.getElementById('rdModal');
    var bsModal = bootstrap.Modal.getOrCreateInstance(modalEl);
    footerButtons.forEach(function (b) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm ' + (b.className || 'btn-secondary');
      btn.textContent = b.label;
      btn.onclick = function () {
        if (b.onClick) b.onClick(bsModal, modalEl);
        else bsModal.hide();
      };
      footer.appendChild(btn);
    });
    bsModal.show();
  }

  function shiftCssClass(code) {
    var c = String(code || '').toUpperCase();
    if (c === 'WO') return 'rd-shift-wo';
    if (c === 'L') return 'rd-shift-leave';
    if (c === 'CO') return 'rd-shift-co';
    if (c.indexOf('07:') === 0 || c.indexOf('06:') === 0) return 'rd-shift-morning';
    if (c.indexOf('14:') === 0 || c.indexOf('15:') === 0) return 'rd-shift-evening';
    if (c.indexOf('22:') === 0 || c.indexOf('21:') === 0 || c.indexOf('23:') === 0) return 'rd-shift-night';
    return 'rd-shift-day';
  }

  function renderNavigation() {
    var role = state.user.Role;
    var items = [
      { id: 'dashboard', label: 'Dashboard', roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT'] },
      { id: 'grid', label: 'Roster Grid', roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL'] },
      { id: 'upload', label: 'Upload Roster', roles: ['SUPER_ADMIN', 'MANAGER', 'WFM'] },
      { id: 'requests', label: 'Change Requests', roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL'] },
      { id: 'myroster', label: 'My Roster', roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'AGENT'] },
      { id: 'users', label: 'Users', roles: ['SUPER_ADMIN', 'MANAGER', 'WFM'] },
      { id: 'settings', label: 'Settings & Audit', roles: ['SUPER_ADMIN'] }
    ];
    var nav = document.getElementById('sideNav');
    nav.innerHTML = '';
    items.forEach(function (it) {
      if (it.roles.indexOf(role) === -1) return;
      var btn = document.createElement('button');
      btn.className = 'rd-nav-btn mb-1' + (state.activeTab === it.id ? ' active' : '');
      btn.textContent = it.label;
      btn.onclick = function () { switchTab(it.id); };
      nav.appendChild(btn);
    });
  }

  function switchTab(tab) {
    state.activeTab = tab;
    renderNavigation();
    document.getElementById('headerActions').innerHTML = '';
    if (tab === 'dashboard') loadDashboard();
    else if (tab === 'grid') loadGridView();
    else if (tab === 'upload') renderUploadView();
    else if (tab === 'requests') loadRequestsView();
    else if (tab === 'myroster') loadMyRosterView();
    else if (tab === 'users') loadUsersView();
    else if (tab === 'settings') loadSettingsView();
  }

  function loadDashboard() {
    document.getElementById('pageTitle').textContent = 'Dashboard';
    runServer('getDashboardData', state.token).then(function (res) {
      var d = res.data;
      var r = d.activeRoster;
      var html = '<div class="row g-3 mb-4">' +
        kpiCard('Active Roster', r ? r.Status : 'None', r ? r.Title : 'No active roster') +
        kpiCard('Rostered Staff', String(d.rosteredCount), 'Employees on schedule') +
        kpiCard('Open Requests', String(d.openRequestsCount), 'Awaiting manager decision') +
        kpiCard('Changes Applied', String(d.changesAppliedCount), 'Modified shift cells') +
        '</div>';

      if (r) {
        html += '<div class="card border mb-4"><div class="card-body">' +
          '<h3 class="h6 fw-bold mb-3">Roster Workflow Timeline — ' + escapeHtml(r.Title) + '</h3>' +
          '<div class="row g-2 small">' +
          stepBox('1. Draft', r.CreatedBy, r.CreatedAt, true) +
          stepBox('2. Review', r.PublishedBy, r.PublishedAt, Boolean(r.PublishedAt)) +
          stepBox('3. Manager Approval', r.SubmittedBy, r.SubmittedAt, Boolean(r.SubmittedAt)) +
          stepBox('4. Approved', r.ApprovedBy, r.ApprovedAt, r.Status === 'APPROVED') +
          '</div></div></div>';
      }

      if (state.user.Role === 'MANAGER' || state.user.Role === 'SUPER_ADMIN') {
        html += '<div class="card border"><div class="card-body">' +
          '<h3 class="h6 fw-bold mb-2">Waiting for Your Approval</h3>' +
          '<p class="small mb-0">Pending Change Requests: <strong>' + d.waitingForManager.pendingRequestsCount +
          '</strong> · Rosters Pending Final Approval: <strong>' + d.waitingForManager.pendingRostersCount + '</strong></p>' +
          '</div></div>';
      }

      document.getElementById('mainContent').innerHTML = html;
    });
  }

  function kpiCard(label, val, sub) {
    return '<div class="col-md-3"><div class="card border h-100"><div class="card-body">' +
      '<div class="small text-secondary">' + escapeHtml(label) + '</div>' +
      '<div class="h4 fw-bold my-1 font-monospace">' + escapeHtml(val) + '</div>' +
      '<div class="small text-muted text-truncate">' + escapeHtml(sub) + '</div></div></div></div>';
  }

  function stepBox(title, by, at, done) {
    return '<div class="col-md-3"><div class="p-2 border rounded ' + (done ? 'bg-light' : 'opacity-50') + '">' +
      '<div class="fw-semibold">' + escapeHtml(title) + '</div>' +
      '<div class="text-secondary">' + escapeHtml(by || 'Pending') + '</div>' +
      '<div class="text-muted font-monospace" style="font-size:11px">' + escapeHtml(at || '—') + '</div></div></div>';
  }

  function loadGridView() {
    document.getElementById('pageTitle').textContent = 'Roster Grid';
    runServer('listRosters', state.token).then(function (res) {
      state.rosters = res.data || [];
      if (!state.selectedRosterId && state.rosters.length) state.selectedRosterId = state.rosters[0].RosterID;
      if (!state.selectedRosterId) {
        document.getElementById('mainContent').innerHTML = '<div class="alert alert-light border">No rosters found yet.</div>';
        return;
      }
      return runServer('getRosterGrid', state.token, state.selectedRosterId).then(renderGrid);
    });
  }

  function renderGrid(res) {
    var g = res.data;
    state.gridData = g;
    var r = g.roster;
    var role = state.user.Role;

    // Status action buttons
    var actions = document.getElementById('headerActions');
    actions.innerHTML = '';
    function addBtn(label, cls, fn) {
      var b = document.createElement('button');
      b.className = 'btn btn-sm ' + cls;
      b.textContent = label;
      b.onclick = fn;
      actions.appendChild(b);
    }

    if (r.Status === 'DRAFT' && ['WFM', 'MANAGER', 'SUPER_ADMIN'].indexOf(role) >= 0) {
      addBtn('Publish for Review', 'btn-primary', function () {
        runServer('transitionRosterStatus', state.token, r.RosterID, 'PUBLISH_REVIEW', '').then(function () {
          showToast('Published for TL review'); loadGridView();
        });
      });
      addBtn('Delete Draft', 'btn-outline-danger', function () {
        openModal('Delete Draft', '<p class="small mb-0">Delete draft roster ' + escapeHtml(r.Title) + '?</p>', [
          { label: 'Cancel', className: 'btn-outline-secondary' },
          { label: 'Delete', className: 'btn-danger', onClick: function (m) {
            m.hide();
            runServer('transitionRosterStatus', state.token, r.RosterID, 'DELETE_DRAFT', '').then(function () {
              state.selectedRosterId = ''; showToast('Draft deleted'); loadGridView();
            });
          }}
        ]);
      });
    } else if (r.Status === 'REVIEW' && ['WFM', 'MANAGER', 'SUPER_ADMIN'].indexOf(role) >= 0) {
      addBtn('Close Review & Submit', 'btn-primary', function () {
        runServer('transitionRosterStatus', state.token, r.RosterID, 'CLOSE_REVIEW', '').then(function () {
          showToast('Submitted for Manager approval'); loadGridView();
        });
      });
    } else if (r.Status === 'PENDING_APPROVAL' && ['MANAGER', 'SUPER_ADMIN'].indexOf(role) >= 0) {
      addBtn('Approve Final Roster', 'btn-success', function () {
        runServer('transitionRosterStatus', state.token, r.RosterID, 'APPROVE_FINAL', 'Approved').then(function () {
          showToast('Roster approved and notifications queued'); loadGridView();
        });
      });
      addBtn('Send Back', 'btn-outline-warning', function () {
        openModal('Send Back to Review', '<label class="form-label small">Manager Note</label><textarea id="sbNote" class="form-control" rows="3"></textarea>', [
          { label: 'Cancel', className: 'btn-outline-secondary' },
          { label: 'Send Back', className: 'btn-warning', onClick: function (m) {
            var note = document.getElementById('sbNote').value;
            m.hide();
            runServer('transitionRosterStatus', state.token, r.RosterID, 'SEND_BACK', note).then(function () {
              showToast('Roster sent back to REVIEW'); loadGridView();
            });
          }}
        ]);
      });
    } else if (r.Status === 'APPROVED' && role === 'SUPER_ADMIN') {
      addBtn('Reopen Roster', 'btn-outline-danger', function () {
        openModal('Reopen Approved Roster', '<label class="form-label small">Reason</label><input id="reopenReason" class="form-control">', [
          { label: 'Cancel', className: 'btn-outline-secondary' },
          { label: 'Reopen', className: 'btn-danger', onClick: function (m) {
            var reason = document.getElementById('reopenReason').value;
            m.hide();
            runServer('transitionRosterStatus', state.token, r.RosterID, 'REOPEN', reason).then(function () {
              showToast('Roster reopened'); loadGridView();
            });
          }}
        ]);
      });
    }

    if (['WFM', 'MANAGER', 'SUPER_ADMIN'].indexOf(role) >= 0) {
      addBtn('Export Google Sheet', 'btn-outline-secondary', function () {
        runServer('exportRosterToSheet', state.token, r.RosterID).then(function (eRes) {
          showToast('Exported sheet: ' + eRes.data.name);
        });
      });
    }

    var opts = state.rosters.map(function (ro) {
      return '<option value="' + escapeHtml(ro.RosterID) + '"' + (ro.RosterID === r.RosterID ? ' selected' : '') + '>' +
        escapeHtml(ro.Title + ' [' + ro.Status + ']') + '</option>';
    }).join('');

    var html = '<div class="d-flex flex-wrap gap-2 mb-3 align-items-center">' +
      '<select id="rosterPicker" class="form-select form-select-sm" style="max-width:300px">' + opts + '</select>' +
      '<input id="gridSearch" type="search" class="form-control form-control-sm" style="max-width:220px" placeholder="Search name or ID...">' +
      '<span class="small text-secondary ms-auto">Status: <strong>' + escapeHtml(r.Status) + '</strong></span>' +
      '</div><div class="rd-grid-wrap"><table class="rd-grid" id="rosterTable"><thead><tr>' +
      '<th class="rd-sticky-col">Employee</th>';

    g.dates.forEach(function (dt) { html += '<th class="text-center font-monospace">' + escapeHtml(dt) + '</th>'; });
    html += '</tr></thead><tbody>';

    var onFloor = g.dates.map(function () { return 0; });
    g.employees.forEach(function (emp) {
      var isOwn = role === 'TL' && String(emp.TL_ID).toUpperCase() === String(state.user.EmpID).toUpperCase();
      html += '<tr class="' + (isOwn ? 'rd-own-team' : '') + '" data-search="' + escapeHtml((emp.Name + ' ' + emp.EmpID + ' ' + emp.Team).toLowerCase()) + '">';
      html += '<td class="rd-sticky-col"><div class="fw-semibold">' + escapeHtml(emp.Name) + '</div>' +
        '<div class="text-secondary" style="font-size:11px">' + escapeHtml(emp.EmpID + ' · ' + emp.Team) + '</div></td>';

      g.dates.forEach(function (dt, idx) {
        var cell = g.cells[String(emp.EmpID).toUpperCase() + '|' + dt] || { shift: '', originalShift: '', changed: false, pendingReqId: '' };
        var up = String(cell.shift).toUpperCase();
        if (up && up !== 'WO' && up !== 'L' && up !== 'CO') onFloor[idx]++;
        var title = cell.changed ? 'Was ' + cell.originalShift : cell.shift;
        html += '<td tabindex="0" class="rd-cell ' + shiftCssClass(cell.shift) + (cell.changed ? ' rd-changed' : '') +
          '" title="' + escapeHtml(title) + '" data-emp="' + escapeHtml(emp.EmpID) + '" data-date="' + escapeHtml(dt) + '" data-shift="' + escapeHtml(cell.shift) + '">' +
          escapeHtml(cell.shift) + (cell.pendingReqId ? '<span class="rd-pending-dot" title="Pending request"></span>' : '') + '</td>';
      });
      html += '</tr>';
    });

    html += '</tbody><tfoot><tr><td class="rd-sticky-col">On Floor</td>';
    onFloor.forEach(function (cnt) {
      var low = cnt < g.minOnFloor;
      html += '<td class="text-center ' + (low ? 'text-danger' : '') + '">' + cnt + '</td>';
    });
    html += '</tr></tfoot></table></div>';

    document.getElementById('mainContent').innerHTML = html;
    document.getElementById('rosterPicker').onchange = function (e) {
      state.selectedRosterId = e.target.value;
      loadGridView();
    };
    document.getElementById('gridSearch').oninput = function (e) {
      var q = e.target.value.toLowerCase();
      document.querySelectorAll('#rosterTable tbody tr').forEach(function (tr) {
        tr.style.display = tr.getAttribute('data-search').indexOf(q) >= 0 ? '' : 'none';
      });
    };

    document.querySelectorAll('#rosterTable td.rd-cell').forEach(function (td) {
      td.onclick = function () {
        var empId = td.getAttribute('data-emp');
        var dt = td.getAttribute('data-date');
        var cur = td.getAttribute('data-shift');
        if (r.Status === 'DRAFT' && ['WFM', 'MANAGER', 'SUPER_ADMIN'].indexOf(role) >= 0) {
          var codeOpts = g.shiftCodes.map(function (c) {
            return '<option value="' + escapeHtml(c.Code) + '"' + (c.Code === cur ? ' selected' : '') + '>' + escapeHtml(c.Code + ' — ' + c.Label) + '</option>';
          }).join('');
          openModal('Edit Draft Cell (' + empId + ' · ' + dt + ')',
            '<div class="mb-2"><label class="form-label small">New Shift</label><select id="edShift" class="form-select form-select-sm">' + codeOpts + '</select></div>' +
            '<div><label class="form-label small">Audit Reason</label><input id="edReason" class="form-control form-control-sm" required></div>', [
              { label: 'Cancel', className: 'btn-outline-secondary' },
              { label: 'Save', className: 'btn-primary', onClick: function (m) {
                var ns = document.getElementById('edShift').value;
                var rs = document.getElementById('edReason').value;
                m.hide();
                runServer('editDraftCell', state.token, r.RosterID, empId, dt, ns, rs).then(function () {
                  showToast('Cell updated'); loadGridView();
                });
              }}
            ]);
        } else if (r.Status === 'REVIEW' && (role === 'TL' || role === 'SUPER_ADMIN')) {
          openRaiseRequestModal(r.RosterID, empId, dt);
        }
      };
    });
  }

  function openRaiseRequestModal(rosterId, empId, dt) {
    var body = '<div class="mb-2"><label class="form-label small">Type</label><select id="rqType" class="form-select form-select-sm">' +
      '<option value="SHIFT_CHANGE">Shift Change</option><option value="SWAP">Swap</option>' +
      '<option value="LEAVE">Leave</option><option value="COMP_OFF">Comp Off</option><option value="WO_CHANGE">WO Change</option></select></div>' +
      '<div class="mb-2"><label class="form-label small">Employee ID</label><input id="rqEmp" class="form-control form-control-sm" value="' + escapeHtml(empId) + '"></div>' +
      '<div class="mb-2"><label class="form-label small">Date</label><input id="rqDate" type="date" class="form-control form-control-sm" value="' + escapeHtml(dt) + '"></div>' +
      '<div class="mb-2"><label class="form-label small">Date 2 / End Date (Leave or New WO)</label><input id="rqDate2" type="date" class="form-control form-control-sm"></div>' +
      '<div class="mb-2"><label class="form-label small">Swap Partner EmpID (for Swap)</label><input id="rqPeer" class="form-control form-control-sm"></div>' +
      '<div class="mb-2"><label class="form-label small">New Shift (for Shift Change)</label><input id="rqShift" class="form-control form-control-sm" placeholder="09:00-18:00"></div>' +
      '<div class="mb-2"><label class="form-label small">Leave Type (for Leave)</label><select id="rqLeave" class="form-select form-select-sm"><option>Planned</option><option>Sick</option><option>Casual</option><option>Emergency</option></select></div>' +
      '<div><label class="form-label small">Reason</label><textarea id="rqReason" class="form-control form-control-sm" rows="2" required></textarea></div>';

    openModal('Raise Change Request', body, [
      { label: 'Cancel', className: 'btn-outline-secondary' },
      { label: 'Submit Request', className: 'btn-primary', onClick: function (m) {
        var payload = {
          rosterId: rosterId,
          type: document.getElementById('rqType').value,
          empId: document.getElementById('rqEmp').value,
          date: document.getElementById('rqDate').value,
          date2: document.getElementById('rqDate2').value,
          peerEmpId: document.getElementById('rqPeer').value,
          newShift: document.getElementById('rqShift').value,
          leaveType: document.getElementById('rqLeave').value,
          reason: document.getElementById('rqReason').value
        };
        m.hide();
        runServer('raiseRequest', state.token, payload).then(function (rRes) {
          showToast('Request ' + rRes.data.reqId + ' submitted');
          loadGridView();
        });
      }}
    ]);
  }

  function renderUploadView() {
    document.getElementById('pageTitle').textContent = 'Upload Tentative Roster';
    document.getElementById('mainContent').innerHTML =
      '<div class="card border"><div class="card-body">' +
      '<div class="row g-3 mb-3">' +
      '<div class="col-md-5"><label class="form-label small fw-semibold">Roster Title</label><input id="upTitle" class="form-control form-control-sm" placeholder="Week of 2026-12-07"></div>' +
      '<div class="col-md-3"><label class="form-label small fw-semibold">Fallback Start Date</label><input id="upStart" type="date" class="form-control form-control-sm"></div>' +
      '<div class="col-md-4 d-flex align-items-end"><button id="btnDlTpl" class="btn btn-sm btn-outline-secondary">Download Template CSV</button></div>' +
      '</div>' +
      '<label class="form-label small fw-semibold">Paste CSV or Tab-Separated Excel Data</label>' +
      '<textarea id="upRaw" class="form-control font-monospace small mb-3" rows="9" placeholder="Employee ID,Name,Email,Team,2026-12-07,2026-12-08,..."></textarea>' +
      '<button id="btnUploadSave" class="btn btn-primary btn-sm">Upload as DRAFT</button>' +
      '</div></div>';

    document.getElementById('btnDlTpl').onclick = function () {
      runServer('generateRosterTemplateCsv', state.token, document.getElementById('upStart').value, 7).then(function (res) {
        var blob = new Blob([res.data.csv], { type: 'text/csv' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = res.data.filename;
        a.click();
      });
    };

    document.getElementById('btnUploadSave').onclick = function () {
      var raw = document.getElementById('upRaw').value.trim();
      var title = document.getElementById('upTitle').value.trim();
      if (!raw || !title) { showToast('Enter title and roster CSV/TSV rows', true); return; }
      var lines = raw.split(/\\r?\\n/).map(function (l) { return l.indexOf('\\t') >= 0 ? l.split('\\t') : l.split(','); });
      var headers = lines[0].map(function (h) { return h.trim(); });
      var dates = headers.slice(4);
      var rows = lines.slice(1).map(function (cols) {
        var shifts = {};
        dates.forEach(function (d, i) { shifts[d] = (cols[4 + i] || '').trim(); });
        return { empId: cols[0], name: cols[1], email: cols[2], team: cols[3], shifts: shifts };
      });
      runServer('uploadTentativeRoster', state.token, { title: title, dates: dates, rows: rows, addUnknownUsers: false }).then(function (res) {
        showToast('Uploaded draft ' + res.data.rosterId);
        state.selectedRosterId = res.data.rosterId;
        switchTab('grid');
      });
    };
  }

  function loadRequestsView() {
    document.getElementById('pageTitle').textContent = 'Change Requests';
    runServer('listRequests', state.token, {}).then(function (res) {
      var rows = res.data || [];
      var canApprove = ['MANAGER', 'SUPER_ADMIN'].indexOf(state.user.Role) >= 0;
      var html = '<div class="table-responsive bg-white border rounded"><table class="table table-sm mb-0 align-middle small">' +
        '<thead class="table-light"><tr><th>Req ID</th><th>Type</th><th>Emp</th><th>Date</th><th>Reason</th><th>Status</th><th>Action</th></tr></thead><tbody>';
      rows.forEach(function (r) {
        html += '<tr><td class="font-monospace">' + escapeHtml(r.ReqID) + '</td><td>' + escapeHtml(r.Type) +
          '</td><td class="font-monospace">' + escapeHtml(r.EmpID) + '</td><td class="font-monospace">' + escapeHtml(r.Date) +
          '</td><td>' + escapeHtml(r.Reason) + '</td><td>' + escapeHtml(r.Status) + '</td><td>';
        if (r.Status === 'PENDING_MANAGER' && canApprove) {
          html += '<button class="btn btn-xs btn-success me-1 py-0 px-2" data-act="APPROVE" data-id="' + escapeHtml(r.ReqID) + '">Approve</button>' +
            '<button class="btn btn-xs btn-outline-danger py-0 px-2" data-act="REJECT" data-id="' + escapeHtml(r.ReqID) + '">Reject</button>';
        } else if (r.Status === 'PENDING_MANAGER' && state.user.Role === 'TL') {
          html += '<button class="btn btn-xs btn-outline-secondary py-0 px-2" data-act="WITHDRAW" data-id="' + escapeHtml(r.ReqID) + '">Withdraw</button>';
        } else {
          html += '<span class="text-muted">' + escapeHtml(r.ActionNote || '—') + '</span>';
        }
        html += '</td></tr>';
      });
      html += '</tbody></table></div>';
      document.getElementById('mainContent').innerHTML = html;

      document.querySelectorAll('[data-act]').forEach(function (btn) {
        btn.onclick = function () {
          var act = btn.getAttribute('data-act');
          var id = btn.getAttribute('data-id');
          if (act === 'WITHDRAW') {
            runServer('withdrawRequest', state.token, id).then(function () { showToast('Withdrawn'); loadRequestsView(); });
          } else if (act === 'APPROVE') {
            runServer('actionRequest', state.token, id, 'APPROVE', '', false).then(function (r) {
              if (r.conflict) {
                openModal('Conflict Detected', '<p class="small">Cell(s) changed since request was raised. Apply anyway?</p>', [
                  { label: 'Cancel', className: 'btn-outline-secondary' },
                  { label: 'Force Apply', className: 'btn-danger', onClick: function (m) {
                    m.hide();
                    runServer('actionRequest', state.token, id, 'APPROVE', 'Conflict confirmed', true).then(function () {
                      showToast('Approved'); loadRequestsView();
                    });
                  }}
                ]);
              } else { showToast('Request approved'); loadRequestsView(); }
            });
          } else if (act === 'REJECT') {
            openModal('Reject Request ' + id, '<label class="form-label small">Rejection Note (required)</label><textarea id="rejNote" class="form-control" rows="2"></textarea>', [
              { label: 'Cancel', className: 'btn-outline-secondary' },
              { label: 'Reject', className: 'btn-danger', onClick: function (m) {
                var n = document.getElementById('rejNote').value;
                m.hide();
                runServer('actionRequest', state.token, id, 'REJECT', n, false).then(function () { showToast('Rejected'); loadRequestsView(); });
              }}
            ]);
          }
        };
      });
    });
  }

  function loadMyRosterView(rosterId) {
    document.getElementById('pageTitle').textContent = 'My Roster';
    runServer('getMyRoster', state.token, rosterId || '').then(function (res) {
      var d = res.data;
      if (!d.roster) {
        document.getElementById('mainContent').innerHTML = '<div class="alert alert-light border">No published roster available yet.</div>';
        return;
      }
      var statusLabel = d.roster.Status === 'APPROVED'
        ? 'Final (Approved by ' + d.roster.ApprovedBy + ' at ' + d.roster.ApprovedAt + ')'
        : 'Tentative (' + d.roster.Status + ')';

      var opts = (d.rosters || []).map(function (ro) {
        return '<option value="' + escapeHtml(ro.RosterID) + '"' + (ro.RosterID === d.roster.RosterID ? ' selected' : '') + '>' +
          escapeHtml(ro.Title + ' (' + (ro.Status === 'APPROVED' ? 'Final' : 'Tentative') + ')') + '</option>';
      }).join('');

      var dayMap = {};
      (d.days || []).forEach(function (day) { dayMap[day.date] = day; });

      var p = String(d.roster.StartDate).split('-').map(Number);
      var startDt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
      var endDt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + Number(d.roster.Days || 7) - 1));
      var lead = (startDt.getUTCDay() + 6) % 7;
      var trail = 6 - ((endDt.getUTCDay() + 6) % 7);
      var gridStart = new Date(Date.UTC(startDt.getUTCFullYear(), startDt.getUTCMonth(), startDt.getUTCDate() - lead));
      var gridEnd = new Date(Date.UTC(endDt.getUTCFullYear(), endDt.getUTCMonth(), endDt.getUTCDate() + trail));
      var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      var wk = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];

      var html = '<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">' +
        '<div><h3 class="h6 fw-bold mb-1">' + escapeHtml(d.roster.Title) + '</h3>' +
        '<div class="small text-secondary">' + escapeHtml(statusLabel) + '</div></div>' +
        '<select id="myRosterSelect" class="form-select form-select-sm" style="max-width:260px">' + opts + '</select></div>' +
        '<div class="overflow-auto border rounded mb-4"><div class="rd-cal-grid">' +
        wk.map(function (w) { return '<div class="rd-cal-head">' + w + '</div>'; }).join('');

      var cur = new Date(gridStart.getTime());
      while (cur <= gridEnd) {
        var ymd = cur.getUTCFullYear() + '-' + ('0' + (cur.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + cur.getUTCDate()).slice(-2);
        var inRange = cur >= startDt && cur <= endDt;
        var day = dayMap[ymd];
        var labelDate = ('0' + cur.getUTCDate()).slice(-2) + ' ' + months[cur.getUTCMonth()];
        html += '<div class="rd-cal-day ' + (inRange ? '' : 'rd-cal-out') + (day && day.changed ? ' rd-changed' : '') + '">';
        html += '<div class="small font-monospace fw-semibold mb-1">' + escapeHtml(labelDate) + '</div>';
        if (day) {
          html += '<div class="rd-cal-shift ' + shiftCssClass(day.shift) + '">' +
            '<div class="fw-semibold">' + escapeHtml(day.shift) + '</div>' +
            '<div style="font-size:11px;font-family:sans-serif">' + escapeHtml(day.label) + '</div></div>';
          if (day.changed) {
            html += '<div class="text-danger mt-1" style="font-size:11px">Was ' + escapeHtml(day.originalShift) + '</div>';
          }
        } else {
          html += '<div class="text-muted" style="font-size:11px">' + (inRange ? 'Not scheduled' : '') + '</div>';
        }
        html += '</div>';
        cur = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth(), cur.getUTCDate() + 1));
      }

      html += '</div></div>';
      document.getElementById('mainContent').innerHTML = html;
      document.getElementById('myRosterSelect').onchange = function (e) { loadMyRosterView(e.target.value); };
    });
  }

  function loadUsersView() {
    document.getElementById('pageTitle').textContent = 'User Management';
    runServer('listUsers', state.token).then(function (res) {
      var users = res.data || [];
      var isSA = state.user.Role === 'SUPER_ADMIN';
      var html = '<div class="table-responsive bg-white border rounded"><table class="table table-sm mb-0 small">' +
        '<thead class="table-light"><tr><th>EmpID</th><th>Name</th><th>Email</th><th>Role</th><th>Team</th><th>TL</th><th>Status</th></tr></thead><tbody>';
      users.forEach(function (u) {
        html += '<tr><td class="font-monospace">' + escapeHtml(u.EmpID) + '</td><td>' + escapeHtml(u.Name) +
          '</td><td>' + escapeHtml(u.Email) + '</td><td>' + escapeHtml(u.Role) + '</td><td>' + escapeHtml(u.Team) +
          '</td><td class="font-monospace">' + escapeHtml(u.TL_ID || '—') + '</td><td>' + escapeHtml(u.Status) + '</td></tr>';
      });
      html += '</tbody></table></div>' + (isSA ? '<p class="small text-secondary mt-2">Use Users.gs endpoints to add, import, reset password, or transfer Super Admin.</p>' : '');
      document.getElementById('mainContent').innerHTML = html;
    });
  }

  function loadSettingsView() {
    document.getElementById('pageTitle').textContent = 'Settings & Audit';
    Promise.all([
      runServer('getSettingsAndShiftCodes', state.token),
      runServer('getAuditLog', state.token, {})
    ]).then(function (results) {
      var s = results[0].data.settings;
      var logs = results[1].data || [];
      var html = '<div class="card border mb-3"><div class="card-body"><h3 class="h6 fw-bold mb-2">System Settings</h3>' +
        '<div class="small font-monospace">' + Object.keys(s).map(function (k) {
          return '<div>' + escapeHtml(k) + ' = ' + escapeHtml(s[k]) + '</div>';
        }).join('') + '</div></div></div>' +
        '<div class="card border"><div class="card-body"><h3 class="h6 fw-bold mb-2">Recent Audit Log</h3>' +
        '<div class="table-responsive"><table class="table table-sm small mb-0"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Details</th></tr></thead><tbody>' +
        logs.slice(0, 50).map(function (l) {
          return '<tr><td class="font-monospace">' + escapeHtml(l.Timestamp) + '</td><td>' + escapeHtml(l.EmpID + ' (' + l.Role + ')') +
            '</td><td>' + escapeHtml(l.Action) + '</td><td>' + escapeHtml(l.Details) + '</td></tr>';
        }).join('') + '</tbody></table></div></div></div>';
      document.getElementById('mainContent').innerHTML = html;
    });
  }

  function enterApp(user, mustChangePwd) {
    state.user = user;
    document.getElementById('loginView').classList.add('d-none');
    if (mustChangePwd) {
      document.getElementById('forcePwdView').classList.remove('d-none');
      document.getElementById('appShell').classList.add('d-none');
      return;
    }
    document.getElementById('forcePwdView').classList.add('d-none');
    document.getElementById('appShell').classList.remove('d-none');
    document.getElementById('sidebarOrgName').textContent = state.config.orgName;
    document.getElementById('userDisplayName').textContent = user.Name;
    document.getElementById('userDisplayMeta').textContent = user.EmpID + ' · ' + user.Role;
    switchTab(user.Role === 'AGENT' ? 'myroster' : 'dashboard');
  }

  // Event bindings
  document.getElementById('btnGoogleLogin').onclick = function () {
    runServer('loginWithGoogle').then(function (res) {
      state.token = res.data.token;
      sessionStorage.setItem('rd_token', state.token);
      enterApp(res.data.user, res.data.mustChangePwd);
    });
  };

  document.getElementById('passwordLoginForm').onsubmit = function (e) {
    e.preventDefault();
    runServer('loginWithPassword', document.getElementById('loginEmpId').value, document.getElementById('loginPassword').value)
      .then(function (res) {
        state.token = res.data.token;
        sessionStorage.setItem('rd_token', state.token);
        enterApp(res.data.user, res.data.mustChangePwd);
      });
  };

  document.getElementById('forcePwdForm').onsubmit = function (e) {
    e.preventDefault();
    runServer('changePassword', state.token, document.getElementById('curPwd').value, document.getElementById('newPwd').value)
      .then(function () {
        showToast('Password updated');
        state.user.MustChangePwd = false;
        enterApp(state.user, false);
      });
  };

  document.getElementById('btnLogout').onclick = function () {
    runServer('logout', state.token).finally(function () {
      state.token = '';
      sessionStorage.removeItem('rd_token');
      location.reload();
    });
  };

  // Bootstrap on page load
  runServer('getPublicConfig').then(function (res) {
    state.config = res.data;
    document.getElementById('loginOrgSubtitle').textContent = state.config.orgName;
    if (state.config.authMode === 'PASSWORD') document.getElementById('googleLoginBlock').classList.add('d-none');
    if (state.token) {
      runServer('getCurrentSession', state.token).then(function (sRes) {
        enterApp(sRes.data.user, sRes.data.mustChangePwd);
      }).catch(function () {
        sessionStorage.removeItem('rd_token');
      });
    }
  });
})();
</script>
`,
  },
];
