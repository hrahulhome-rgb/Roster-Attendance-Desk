import { GAS_CORE_FILES, type GasFileEntry } from './gasCore.ts';
import { GAS_WORKFLOW_FILES } from './gasWorkflow.ts';
import { GAS_UI_FILES } from './gasUi.ts';

export interface GasKitPayload {
  files: GasFileEntry[];
  sampleUsersCsv: string;
  sampleRosterCsv: string;
  deploymentSteps: Array<{ step: string; title: string; details: string }>;
  testChecklist: Array<{ role: string; allowedCheck: string; blockedCheck: string }>;
  limitsGuide: Array<{ limit: string; threshold: string; mitigation: string }>;
}

export const SAMPLE_USERS_CSV = `EmpID,Name,Email,Role,Team,TL_ID
MGR001,Rajesh Kulkarni,rajesh.kulkarni@example.com,Operations Manager,Operations HQ,
WFM001,Arjun Deshmukh,arjun.deshmukh@example.com,Workforce Planner,Workforce Planning,
TL001,Ananya Verma,ananya.verma@example.com,Team Lead,Alpha Voice,MGR001
TL002,Karthik Rao,karthik.rao@example.com,Team Lead,Bravo Priority,MGR001
AG001,Neha Sharma,neha.sharma@example.com,Agent,Alpha Voice,TL001
AG002,Rohan Iyer,rohan.iyer@example.com,Agent,Alpha Voice,TL001
AG003,Divya Krishnan,divya.krishnan@example.com,Agent,Alpha Voice,TL001
AG004,Siddharth Joshi,siddharth.joshi@example.com,Agent,Alpha Voice,TL001
AG005,Pooja Banerjee,pooja.banerjee@example.com,Agent,Bravo Priority,TL002
AG006,Vikram Patel,vikram.patel@example.com,Agent,Bravo Priority,TL002`;

export const SAMPLE_ROSTER_CSV = `Employee ID,Name,Email,Team,07-Dec-2026,08-Dec-2026,09-Dec-2026,10-Dec-2026,11-Dec-2026,12-Dec-2026,13-Dec-2026
TL001,Ananya Verma,ananya.verma@example.com,Alpha Voice,09:00-18:00,09:00-18:00,09:00-18:00,09:00-18:00,09:00-18:00,WO,WO
TL002,Karthik Rao,karthik.rao@example.com,Bravo Priority,11:00-20:00,11:00-20:00,11:00-20:00,11:00-20:00,11:00-20:00,WO,WO
AG001,Neha Sharma,neha.sharma@example.com,Alpha Voice,07:00-16:00,07:00-16:00,07:00-16:00,07:00-16:00,07:00-16:00,WO,WO
AG002,Rohan Iyer,rohan.iyer@example.com,Alpha Voice,09:00-18:00,09:00-18:00,WO,WO,09:00-18:00,09:00-18:00,09:00-18:00
AG003,Divya Krishnan,divya.krishnan@example.com,Alpha Voice,14:00-23:00,14:00-23:00,14:00-23:00,WO,WO,14:00-23:00,14:00-23:00
AG004,Siddharth Joshi,siddharth.joshi@example.com,Alpha Voice,22:00-07:00,22:00-07:00,22:00-07:00,22:00-07:00,22:00-07:00,WO,WO
AG005,Pooja Banerjee,pooja.banerjee@example.com,Bravo Priority,07:00-16:00,WO,WO,07:00-16:00,07:00-16:00,07:00-16:00,07:00-16:00
AG006,Vikram Patel,vikram.patel@example.com,Bravo Priority,11:00-20:00,11:00-20:00,11:00-20:00,11:00-20:00,WO,WO,11:00-20:00`;

export function getGasKit(): GasKitPayload {
  return {
    files: [...GAS_CORE_FILES, ...GAS_WORKFLOW_FILES, ...GAS_UI_FILES],
    sampleUsersCsv: SAMPLE_USERS_CSV,
    sampleRosterCsv: SAMPLE_ROSTER_CSV,
    deploymentSteps: [
      {
        step: '01',
        title: 'Create the Google Sheet & Open Apps Script',
        details:
          'Create a new Google Sheet named "Roster & Attendance Desk Database". Click Extensions -> Apps Script. In Project Settings, enable "Show appsscript.json manifest file in editor".',
      },
      {
        step: '02',
        title: 'Add All 14 Source Files',
        details:
          'Replace appsscript.json and Code.gs, then create Script files (.gs) for Db, Auth, Users, Rosters, Requests, Settings, Audit, Notify, Export, and HTML files (.html) for Index, Styles, and JavaScript. Paste each complete file from the viewer below or download the ZIP bundle.',
      },
      {
        step: '03',
        title: 'Run setup() & Authorize OAuth Scopes',
        details:
          'Select setup in the Apps Script toolbar and click Run. Grant the requested Spreadsheet, Drive, MailApp, and email permissions. Reload the Google Sheet — all 7 tabs (Users, Rosters, RosterShifts, Requests, AuditLog, ShiftCodes, Settings) will be created and seeded.',
      },
      {
        step: '04',
        title: 'Retrieve Initial Super Admin Credentials',
        details:
          'Open Executions / Execution Log in Apps Script to copy the generated temporary password for SA001 (and verify SUPER_ADMIN_EMAIL in the Settings tab). On your first login, you will be forced to set a new 8+ character password.',
      },
      {
        step: '05',
        title: 'Deploy as Web App (Workspace vs Consumer Gmail)',
        details:
          'Click Deploy -> New deployment -> Web app. For Google Workspace SSO: choose Execute as "Me" and Who has access "Anyone within [your domain]" (or Execute as "User accessing the web app" if all users have Sheet edit access). For Consumer Gmail (@gmail.com): choose Execute as "Me", Who has access "Anyone", and keep AUTH_MODE=PASSWORD or BOTH so staff log in with Employee ID + password.',
      },
      {
        step: '06',
        title: 'Import Users & Share the Web App URL',
        details:
          'Sign in as SA001, import your team using the sample Users CSV, reset/distribute initial passwords, and share the /exec URL with WFM, Managers, Team Leads, and Agents.',
      },
    ],
    testChecklist: [
      {
        role: 'SUPER_ADMIN',
        allowedCheck: 'Create/edit users, import CSV, reset passwords, edit Settings & ShiftCodes, reopen APPROVED roster, transfer Super Admin.',
        blockedCheck: 'Attempting to deactivate or demote the sole SUPER_ADMIN before transferring role -> Server rejects with error.',
      },
      {
        role: 'MANAGER',
        allowedCheck: 'Upload draft, edit draft cells, publish for review, approve/reject change requests (with conflict detection), approve final roster or send back with note.',
        blockedCheck: 'Calling createUser, updateSettings, or reopenRoster -> Server rejects via requireAuth.',
      },
      {
        role: 'WFM',
        allowedCheck: 'Upload tentative CSV/TSV roster, edit DRAFT cells with audit reason, publish for review, close review for approval, export Sheet/CSV.',
        blockedCheck: 'Calling actionRequest (approve/reject) or transitionRosterStatus("APPROVE_FINAL") -> Server rejects with Permission denied.',
      },
      {
        role: 'TL',
        allowedCheck: 'View all teams (own team highlighted), raise SWAP/LEAVE/COMP_OFF/WO_CHANGE/SHIFT_CHANGE for own team (TL_ID === caller) during REVIEW, withdraw own pending request.',
        blockedCheck: 'Calling raiseRequest for an agent in another TL team, or while roster is DRAFT/APPROVED -> Server rejects.',
      },
      {
        role: 'AGENT',
        allowedCheck: 'View My Roster for REVIEW/PENDING_APPROVAL (Tentative) and APPROVED (Final) rosters, view read-only status of requests raised for them.',
        blockedCheck: 'Calling getRosterGrid on a DRAFT roster or calling raiseRequest / listUsers -> Server rejects.',
      },
    ],
    limitsGuide: [
      {
        limit: '6-Minute Execution Ceiling',
        threshold: '360 seconds per google.script.run call',
        mitigation: 'All reads/writes use single bulk getValues()/setValues() matrix operations — never cell-by-cell loops. A 500-agent x 31-day upload (15,500 rows) completes in ~4-8 seconds.',
      },
      {
        limit: 'MailApp Daily Quota',
        threshold: '100 emails/day (consumer Gmail) or 1,500/day (Workspace)',
        mitigation: 'Notify.gs checks MailApp.getRemainingDailyQuota() before sending, batches broadcast notices via BCC chunks of 45, catches errors without failing writes, and supports SEND_EMAILS=FALSE.',
      },
      {
        limit: 'Concurrent Edits & Race Conditions',
        threshold: 'Simultaneous Manager approvals & TL submissions',
        mitigation: 'Every mutating server function wraps reads+writes inside LockService.getScriptLock().tryLock(20000). Approvals also compare live cells against EffectJSON and flag conflicts.',
      },
      {
        limit: 'Large Rosters (500 agents x 31 days)',
        threshold: '15,500 rows/roster in RosterShifts; 100 KB CacheService value cap',
        mitigation: 'Users and ShiftCodes are cached for 5 minutes (guarding the 100 KB cap); archived rosters can be pruned to a separate annual archive Sheet once RosterShifts exceeds ~150,000 rows.',
      },
    ],
  };
}
