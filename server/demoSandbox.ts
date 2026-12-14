import {
  addDaysYmd,
  formatDateInTz,
  getDatesRange,
  getDefaultAttendanceCodes,
  getDefaultShiftCodes,
  loadDemoDb,
  nowIso,
  toPublicUser,
} from './db.ts';
import { isBlackoutDate } from './rosterLogic.ts';
import type {
  AttendanceRecord,
  AuditLogRecord,
  CellEffect,
  ChangeRequestRecord,
  DatabaseSchema,
  LeavePlanRecord,
  NotificationRecord,
  PublicUser,
  Role,
  RosterRecord,
  RosterShiftRecord,
  UserAlertRecord,
  UserRecord,
} from './types.ts';

export interface DemoPersonaInfo {
  empId: string;
  name: string;
  email: string;
  role: Role;
  designation: string;
  team: string;
  tlId: string;
  canFinalApprove: boolean;
  canUploadSupportRoster: boolean;
  canApproveLeavePlan: boolean;
  canModifyApprovedLeave: boolean;
  canEditApprovedRoster: boolean;
  badgeText: string;
  highlightSummary: string;
  recommendedStartTab: string;
  capabilities: string[];
  featured: boolean;
}

export interface DemoAccountsOverviewResponse {
  isolated: true;
  zeroProductionWrites: true;
  zeroGoogleSheetSync: true;
  orgName: string;
  today: string;
  currentWeekStart: string;
  targetLeaveWeekStart: string;
  targetLeaveWeekEnd: string;
  stats: {
    totalUsers: number;
    activeRosters: number;
    pendingRequests: number;
    pendingLeavePlans: number;
    markedToday: number;
    totalAgents: number;
  };
  accounts: DemoPersonaInfo[];
}

const DEMO_PERSONA_META: Record<
  string,
  {
    badgeText: string;
    highlightSummary: string;
    recommendedStartTab: string;
    capabilities: string[];
    featured: boolean;
  }
> = {
  DEMO_SA01: {
    badgeText: 'Full Admin Control',
    highlightSummary:
      'Demonstrate user registration, bulk upload CSV template, role permission toggles, shift/attendance codes, and audit logs safely.',
    recommendedStartTab: 'users',
    capabilities: [
      'Register & bulk upload users with template',
      'Toggle Final Approval, Support Roster & Leave Approval access',
      'Configure shift codes, attendance codes & settings',
      'Inspect complete audit log & notification history',
    ],
    featured: true,
  },
  MGR001: {
    badgeText: 'Final Approver',
    highlightSummary:
      'Approve or reject live TL change requests, directly edit roster cells, approve Week+2 leave plans, and lock the final roster.',
    recommendedStartTab: 'requests',
    capabilities: [
      'Approve / Reject pending Shift Swap, Leave & WO Change requests',
      'Final-approve rosters & direct-edit shifts with audit trail',
      'Approve Week + 2 planned leave requests',
      'Upload both Agent & Support Staff rosters with custom review hours',
    ],
    featured: true,
  },
  MGR002: {
    badgeText: 'Ops Manager',
    highlightSummary:
      'View organization-wide dashboards, attendance shrinkage, upload Support Staff rosters, and review Week+2 leave plans.',
    recommendedStartTab: 'dashboard',
    capabilities: [
      'Monitor multi-team roster coverage & daily attendance KPIs',
      'Upload Agent & Support Staff rosters with custom TL review hours',
      'Review & approve Week + 2 leave plans',
      'Demonstrate non-Final-Approver Manager scope vs MGR001',
    ],
    featured: false,
  },
  WFM001: {
    badgeText: 'Roster Planner',
    highlightSummary:
      'Upload tentative Agent rosters with strict format validation, set custom TL review window hours, close review, and monitor shrinkage.',
    recommendedStartTab: 'upload',
    capabilities: [
      'Upload tentative Agent rosters (strict 2-row Vertex format)',
      'Set custom TL review window hours & automatic disclaimer',
      'Monitor pending requests & close review for Manager final sign-off',
      'Track daily attendance & real-time shrinkage across all teams',
    ],
    featured: true,
  },
  TL001: {
    badgeText: 'Alpha Voice TL',
    highlightSummary:
      'See the live 24-hour tentative roster popup, raise Shift Swap / Leave / WO requests on Roster Grid, endorse Week+2 leave, and mark attendance.',
    recommendedStartTab: 'grid',
    capabilities: [
      'Receive mandatory 24-Hour tentative roster disclaimer popup',
      'Raise Shift Swap, Leave, Comp Off & WO Change requests on Grid',
      'Endorse AG001 pending Week + 2 leave plan to Manager',
      'Mark daily attendance for Alpha Voice (AG001–AG004)',
    ],
    featured: true,
  },
  TL002: {
    badgeText: 'Bravo Priority TL',
    highlightSummary:
      'Manage Bravo Priority team (AG005–AG008), track pending requests raised for your agents, confirm final team roster, and mark attendance.',
    recommendedStartTab: 'attendance',
    capabilities: [
      'Mark daily attendance for Bravo Priority agents (AG005–AG008)',
      'View & track pending Leave and WO Change requests for your team',
      'Confirm final team roster once all change requests are resolved',
      'Review Week + 2 leave plans submitted by your agents',
    ],
    featured: false,
  },
  SUP001: {
    badgeText: 'Support Staff (Alpha)',
    highlightSummary:
      'Rostered strictly inside the Support Staff roster. Views own shifts, all Support Staff shifts, reporting manager (TL001) agents shifts, and has Plan Your Leave access.',
    recommendedStartTab: 'myroster',
    capabilities: [
      'Rostered inside Support Staff roster only (never in Agent-only uploads)',
      'View own schedule, Support Staff shifts & reporting manager agents shifts',
      'Submit and withdraw Week + 2 planned leave in Plan Your Leave',
      'Cannot see other managers/TLs agents or access admin/change request actions',
    ],
    featured: true,
  },
  AG001: {
    badgeText: 'Alpha Voice Agent',
    highlightSummary:
      'Experience the agent self-service view: My Roster shifts, leadership schedule, 24-hour review alert, personal attendance, and Plan Your Leave (Week+2).',
    recommendedStartTab: 'myroster',
    capabilities: [
      'View weekly & historical shifts plus leadership schedule in My Roster',
      'Submit and track Week + 2 planned leave in Plan Your Leave',
      'View personal Daily Attendance log (read-only)',
      'Receive tentative roster review notifications',
    ],
    featured: true,
  },
  OTH001: {
    badgeText: 'View-Only (Agents & TLs)',
    highlightSummary:
      'Strict view-only stakeholder login: view only Agents & Team Leaders rosters and marked attendance status with search by Name, Shift, and Reporting TL.',
    recommendedStartTab: 'grid',
    capabilities: [
      'View Agent & Team Leader rosters only (read-only, no exports or edits)',
      'View marked Daily Attendance status for Agents & Team Leaders only',
      'Search & filter by Employee Name, Shift timing, and Reporting TL',
      'Blocked from change requests, leave plans, shrinkage, settings & leadership rosters',
    ],
    featured: true,
  },
};

function getMondayOfWeek(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0=Sun..6=Sat
  const offset = day === 0 ? -6 : 1 - day;
  return addDaysYmd(ymd, offset);
}

function buildDemoUsers(now: string): UserRecord[] {
  // Demo users NEVER accept public login passwords (empty passwordHash & salt).
  // They can ONLY be impersonated via Super-Admin-authorized signed Demo Tokens.
  const base = (
    empId: string,
    name: string,
    email: string,
    role: Role,
    designation: string,
    team: string,
    tlId: string,
    perms: {
      canFinalApprove?: boolean;
      canUploadSupportRoster?: boolean;
      canApproveLeavePlan?: boolean;
      canModifyApprovedLeave?: boolean;
      canEditApprovedRoster?: boolean;
    } = {},
  ): UserRecord => ({
    empId,
    name,
    email,
    role,
    designation,
    team,
    tlId,
    status: 'ACTIVE',
    canFinalApprove: Boolean(perms.canFinalApprove),
    canUploadSupportRoster: Boolean(perms.canUploadSupportRoster),
    canApproveLeavePlan: Boolean(perms.canApproveLeavePlan),
    canModifyApprovedLeave: Boolean(perms.canModifyApprovedLeave),
    canEditApprovedRoster: Boolean(perms.canEditApprovedRoster),
    passwordHash: '',
    salt: '',
    mustChangePwd: false,
    failedAttempts: 0,
    lockedUntil: '',
    createdAt: now,
    updatedAt: now,
  });

  return [
    base(
      'DEMO_SA01',
      'Vikram Malhotra (Demo)',
      'vikram.malhotra@demo.vertex.local',
      'SUPER_ADMIN',
      'Head of Operations & Admin',
      'Operations HQ',
      '',
      {
        canFinalApprove: true,
        canUploadSupportRoster: true,
        canApproveLeavePlan: true,
        canModifyApprovedLeave: true,
        canEditApprovedRoster: true,
      },
    ),
    base(
      'MGR001',
      'Rajesh Kulkarni',
      'rajesh.kulkarni@demo.vertex.local',
      'MANAGER',
      'Senior Operations Manager',
      'Operations HQ',
      '',
      {
        canFinalApprove: true,
        canUploadSupportRoster: true,
        canApproveLeavePlan: true,
        canModifyApprovedLeave: true,
        canEditApprovedRoster: true,
      },
    ),
    base(
      'MGR002',
      'Meera Nair',
      'meera.nair@demo.vertex.local',
      'MANAGER',
      'Operations Manager',
      'Operations HQ',
      '',
      {
        canFinalApprove: false,
        canUploadSupportRoster: true,
        canApproveLeavePlan: true,
        canModifyApprovedLeave: false,
        canEditApprovedRoster: true,
      },
    ),
    base(
      'WFM001',
      'Arjun Deshmukh',
      'arjun.deshmukh@demo.vertex.local',
      'WFM',
      'Assistant Manager - WFM',
      'Workforce Planning',
      '',
      {
        canFinalApprove: false,
        canUploadSupportRoster: true,
        canApproveLeavePlan: false,
        canModifyApprovedLeave: false,
        canEditApprovedRoster: false,
      },
    ),
    base('TL001', 'Ananya Verma', 'ananya.verma@demo.vertex.local', 'TL', 'Team Leader', 'Alpha Voice', 'MGR001'),
    base('TL002', 'Karthik Rao', 'karthik.rao@demo.vertex.local', 'TL', 'Team Leader', 'Bravo Priority', 'MGR001'),
    base('SUP001', 'Deepak Kulkarni', 'deepak.kulkarni@demo.vertex.local', 'SUPPORT_STAFF', 'Support Staff', 'Alpha Voice', 'TL001'),
    base('AG001', 'Riya Sharma', 'riya.sharma@demo.vertex.local', 'AGENT', 'Customer Support Executive', 'Alpha Voice', 'TL001'),
    base('AG002', 'Kabir Mehta', 'kabir.mehta@demo.vertex.local', 'AGENT', 'Customer Support Executive', 'Alpha Voice', 'TL001'),
    base('AG003', 'Neha Joshi', 'neha.joshi@demo.vertex.local', 'AGENT', 'Senior Support Executive', 'Alpha Voice', 'TL001'),
    base('AG004', 'Siddharth Patel', 'siddharth.patel@demo.vertex.local', 'AGENT', 'Customer Support Executive', 'Alpha Voice', 'TL001'),
    base('AG005', 'Pooja Iyer', 'pooja.iyer@demo.vertex.local', 'AGENT', 'Customer Support Executive', 'Bravo Priority', 'TL002'),
    base('AG006', 'Devendra Singh', 'devendra.singh@demo.vertex.local', 'AGENT', 'Customer Support Executive', 'Bravo Priority', 'TL002'),
    base('AG007', 'Ishita Bose', 'ishita.bose@demo.vertex.local', 'AGENT', 'Senior Support Executive', 'Bravo Priority', 'TL002'),
    base('AG008', 'Pranav Gupta', 'pranav.gupta@demo.vertex.local', 'AGENT', 'Customer Support Executive', 'Bravo Priority', 'TL002'),
    base('OTH001', 'Sonia Kapoor', 'sonia.kapoor@demo.vertex.local', 'OTHERS', 'View-Only Stakeholder', 'Quality & Audit', ''),
  ];
}

export function buildFullDemoDatabase(): DatabaseSchema {
  const tz = 'Asia/Kolkata';
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const twoHoursAgo = new Date(nowDate.getTime() - 2 * 60 * 60 * 1000).toISOString();
  const oneHourAgo = new Date(nowDate.getTime() - 1 * 60 * 60 * 1000).toISOString();
  const reviewDeadlineAt = new Date(nowDate.getTime() + 22 * 60 * 60 * 1000).toISOString();
  const sevenDaysAgo = new Date(nowDate.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const today = formatDateInTz(nowDate, tz);
  const currentWeekStart = getMondayOfWeek(today);
  const currentWeekDates = getDatesRange(currentWeekStart, 7);
  const prevWeekStart = addDaysYmd(currentWeekStart, -7);
  const prevWeekDates = getDatesRange(prevWeekStart, 7);
  const targetLeaveWeekStart = addDaysYmd(currentWeekStart, 14); // Week + 2 Monday
  const targetLeaveWeekEnd = addDaysYmd(targetLeaveWeekStart, 6); // Week + 2 Sunday
  const targetLeaveWeekDates = getDatesRange(targetLeaveWeekStart, 7);

  const users = buildDemoUsers(now);

  // 1. Rosters: Current Tentative Agent Roster (REVIEW), Support Staff Roster (APPROVED), Previous Week Finalized Roster (APPROVED)
  const currentRosterId = 'DEMO-RST-CURRENT';
  const supportRosterId = 'DEMO-RST-SUPPORT';
  const prevRosterId = 'DEMO-RST-PREV';

  const rosters: RosterRecord[] = [
    {
      rosterId: currentRosterId,
      title: `Current Week Agent Roster (${currentWeekStart})`,
      startDate: currentWeekStart,
      days: 7,
      status: 'REVIEW',
      createdBy: 'WFM001',
      createdAt: twoHoursAgo,
      reviewWindowHours: 24,
      reviewWindowSetBy: 'Arjun Deshmukh',
      reviewWindowSetByRole: 'WFM',
      reviewDeadlineAt,
      autoFinalized: false,
      tlConfirmations: {},
      publishedBy: 'WFM001',
      publishedAt: twoHoursAgo,
      submittedBy: '',
      submittedAt: '',
      approvedBy: '',
      approvedAt: '',
      managerNote: '',
    },
    {
      rosterId: supportRosterId,
      title: `Current Week Support & Leadership Roster (${currentWeekStart})`,
      startDate: currentWeekStart,
      days: 7,
      status: 'APPROVED',
      createdBy: 'MGR001',
      createdAt: twoHoursAgo,
      reviewWindowHours: 24,
      reviewWindowSetBy: 'Rajesh Kulkarni',
      reviewWindowSetByRole: 'MANAGER',
      reviewDeadlineAt,
      autoFinalized: false,
      tlConfirmations: {},
      publishedBy: 'MGR001',
      publishedAt: twoHoursAgo,
      submittedBy: 'MGR001',
      submittedAt: twoHoursAgo,
      approvedBy: 'MGR001',
      approvedAt: twoHoursAgo,
      managerNote: 'Approved Support & Leadership schedule for current week.',
    },
    {
      rosterId: prevRosterId,
      title: `Previous Week Agent Roster (${prevWeekStart})`,
      startDate: prevWeekStart,
      days: 7,
      status: 'APPROVED',
      createdBy: 'WFM001',
      createdAt: sevenDaysAgo,
      reviewWindowHours: 24,
      reviewWindowSetBy: 'Arjun Deshmukh',
      reviewWindowSetByRole: 'WFM',
      reviewDeadlineAt: new Date(Date.parse(sevenDaysAgo) + 24 * 60 * 60 * 1000).toISOString(),
      autoFinalized: false,
      tlConfirmations: {
        TL001: {
          tlEmpId: 'TL001',
          tlName: 'Ananya Verma',
          team: 'Alpha Voice',
          confirmedAt: sevenDaysAgo,
          mode: 'MANUAL',
        },
        TL002: {
          tlEmpId: 'TL002',
          tlName: 'Karthik Rao',
          team: 'Bravo Priority',
          confirmedAt: sevenDaysAgo,
          mode: 'MANUAL',
        },
      },
      publishedBy: 'WFM001',
      publishedAt: sevenDaysAgo,
      submittedBy: 'WFM001',
      submittedAt: sevenDaysAgo,
      approvedBy: 'MGR001',
      approvedAt: sevenDaysAgo,
      managerNote: 'Finalized and locked after all TL sign-offs.',
    },
  ];

  // 2. Roster Shifts Matrix
  const rosterShifts: RosterShiftRecord[] = [];
  const agentPatterns: Record<string, string[]> = {
    AG001: ['09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', 'WO', 'WO'],
    AG002: ['14:00-23:00', '14:00-23:00', '14:00-23:00', '14:00-23:00', '14:00-23:00', 'WO', 'WO'],
    AG003: ['06:00-15:00', '06:00-15:00', '09:00-18:00', '06:00-15:00', '06:00-15:00', 'WO', 'WO'],
    AG004: ['11:00-20:00', '11:00-20:00', 'WO', '11:00-20:00', '11:00-20:00', '11:00-20:00', 'WO'],
    AG005: ['09:00-18:00', '09:00-18:00', '09:00-18:00', 'WO', '09:00-18:00', '09:00-18:00', 'WO'],
    AG006: ['17:00-02:00', '17:00-02:00', '17:00-02:00', '17:00-02:00', '17:00-02:00', 'WO', 'WO'],
    AG007: ['11:00-20:00', 'WO', '11:00-20:00', '11:00-20:00', '11:00-20:00', '11:00-20:00', 'WO'],
    AG008: ['18:30-03:30', '18:30-03:30', '18:30-03:30', '18:30-03:30', 'WO', '18:30-03:30', 'WO'],
  };

  for (const [empId, pattern] of Object.entries(agentPatterns)) {
    currentWeekDates.forEach((dt, idx) => {
      const shift = pattern[idx] || '09:00-18:00';
      // AG003 day 2 was originally 06:00-15:00 and changed to 09:00-18:00 via DEMO-REQ-100
      const originalShift = empId === 'AG003' && idx === 2 ? '06:00-15:00' : shift;
      rosterShifts.push({
        rosterId: currentRosterId,
        empId,
        date: dt,
        shift,
        originalShift,
        updatedBy: empId === 'AG003' && idx === 2 ? 'MGR001' : 'WFM001',
        updatedAt: empId === 'AG003' && idx === 2 ? oneHourAgo : twoHoursAgo,
      });
    });

    prevWeekDates.forEach((dt, idx) => {
      const shift = pattern[idx] || '09:00-18:00';
      rosterShifts.push({
        rosterId: prevRosterId,
        empId,
        date: dt,
        shift,
        originalShift: shift,
        updatedBy: 'WFM001',
        updatedAt: sevenDaysAgo,
      });
    });
  }

  const supportPatterns: Record<string, string[]> = {
    MGR001: ['09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', 'WO', 'WO'],
    MGR002: ['11:00-20:00', '11:00-20:00', '11:00-20:00', '11:00-20:00', '11:00-20:00', 'WO', 'WO'],
    WFM001: ['09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', 'WO', 'WO'],
    TL001: ['09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', 'WO', 'WO'],
    TL002: ['14:00-23:00', '14:00-23:00', '14:00-23:00', '14:00-23:00', '14:00-23:00', 'WO', 'WO'],
    SUP001: ['09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', '09:00-18:00', 'WO', 'WO'],
  };

  for (const [empId, pattern] of Object.entries(supportPatterns)) {
    currentWeekDates.forEach((dt, idx) => {
      const shift = pattern[idx] || '09:00-18:00';
      rosterShifts.push({
        rosterId: supportRosterId,
        empId,
        date: dt,
        shift,
        originalShift: shift,
        updatedBy: 'MGR001',
        updatedAt: twoHoursAgo,
      });
    });
  }

  // 3. Realistic Change Requests with accurate CellEffect JSON
  const swapDate = currentWeekDates[3]; // Thursday
  const leaveDate = currentWeekDates[4]; // Friday
  const woFromDate = currentWeekDates[3]; // Thursday (AG005 has WO)
  const woToDate = currentWeekDates[4]; // Friday (AG005 has 09:00-18:00)
  const approvedShiftDate = currentWeekDates[2]; // Wednesday

  const swapEffects: CellEffect[] = [
    { empId: 'AG001', empName: 'Riya Sharma', date: swapDate, before: '09:00-18:00', after: '14:00-23:00' },
    { empId: 'AG002', empName: 'Kabir Mehta', date: swapDate, before: '14:00-23:00', after: '09:00-18:00' },
  ];
  const leaveEffects: CellEffect[] = [
    { empId: 'AG006', empName: 'Devendra Singh', date: leaveDate, before: '17:00-02:00', after: 'PL' },
  ];
  const woChangeEffects: CellEffect[] = [
    { empId: 'AG005', empName: 'Pooja Iyer', date: woFromDate, before: 'WO', after: '09:00-18:00' },
    { empId: 'AG005', empName: 'Pooja Iyer', date: woToDate, before: '09:00-18:00', after: 'WO' },
  ];
  const approvedEffects: CellEffect[] = [
    { empId: 'AG003', empName: 'Neha Joshi', date: approvedShiftDate, before: '06:00-15:00', after: '09:00-18:00' },
  ];

  const requests: ChangeRequestRecord[] = [
    {
      reqId: 'DEMO-REQ-101',
      rosterId: currentRosterId,
      type: 'SWAP',
      empId: 'AG001',
      peerEmpId: 'AG002',
      date: swapDate,
      date2: '',
      newShift: '',
      leaveType: '',
      reason: 'Mutual shift swap between Riya and Kabir for Thursday afternoon coverage.',
      status: 'PENDING_MANAGER',
      raisedBy: 'TL001',
      raisedAt: oneHourAgo,
      actionBy: '',
      actionAt: '',
      actionNote: '',
      effectJson: JSON.stringify(swapEffects),
    },
    {
      reqId: 'DEMO-REQ-102',
      rosterId: currentRosterId,
      type: 'LEAVE',
      empId: 'AG006',
      peerEmpId: '',
      date: leaveDate,
      date2: '',
      newShift: 'PL',
      leaveType: 'PLANNED_LEAVE',
      reason: 'Family medical appointment — planned leave request for Friday.',
      status: 'PENDING_MANAGER',
      raisedBy: 'TL002',
      raisedAt: oneHourAgo,
      actionBy: '',
      actionAt: '',
      actionNote: '',
      effectJson: JSON.stringify(leaveEffects),
    },
    {
      reqId: 'DEMO-REQ-103',
      rosterId: currentRosterId,
      type: 'WO_CHANGE',
      empId: 'AG005',
      peerEmpId: '',
      date: woFromDate,
      date2: woToDate,
      newShift: '',
      leaveType: '',
      reason: 'Move Week Off from Thursday to Friday to balance Bravo Priority peak queue.',
      status: 'PENDING_MANAGER',
      raisedBy: 'TL002',
      raisedAt: oneHourAgo,
      actionBy: '',
      actionAt: '',
      actionNote: '',
      effectJson: JSON.stringify(woChangeEffects),
    },
    {
      reqId: 'DEMO-REQ-100',
      rosterId: currentRosterId,
      type: 'SHIFT_CHANGE',
      empId: 'AG003',
      peerEmpId: '',
      date: approvedShiftDate,
      date2: '',
      newShift: '09:00-18:00',
      leaveType: '',
      reason: 'Aligned shift for Wednesday quality calibration session.',
      status: 'APPROVED',
      raisedBy: 'TL001',
      raisedAt: twoHoursAgo,
      actionBy: 'MGR001',
      actionAt: oneHourAgo,
      actionNote: 'Approved — calibration coverage verified.',
      effectJson: JSON.stringify(approvedEffects),
    },
  ];

  // 4. Week + 2 Leave Plans (skipping any dates inside the 24 Dec 2026 - 1 Jan 2027 blackout)
  const allowedDemoLeaveDates = targetLeaveWeekDates.filter((d) => !isBlackoutDate(d));
  const leavePlans: LeavePlanRecord[] = [];
  if (allowedDemoLeaveDates.length >= 1) {
    leavePlans.push({
      planId: 'DEMO-LP-01',
      empId: 'AG001',
      empName: 'Riya Sharma',
      empRole: 'AGENT',
      team: 'Alpha Voice',
      tlId: 'TL001',
      tlName: 'Ananya Verma',
      targetWeekStart: targetLeaveWeekStart,
      targetWeekEnd: targetLeaveWeekEnd,
      dates:
        allowedDemoLeaveDates.length >= 4
          ? [allowedDemoLeaveDates[2], allowedDemoLeaveDates[3]]
          : [allowedDemoLeaveDates[0]],
      leaveType: 'PLANNED_LEAVE',
      reason: 'Planned outstation family function (Week + 2).',
      status: 'PENDING_TL',
      createdAt: oneHourAgo,
      tlReviewedBy: '',
      tlReviewedByName: '',
      tlReviewedAt: '',
      tlComment: '',
      finalDecidedBy: '',
      finalDecidedByName: '',
      finalDecidedAt: '',
      finalComment: '',
      rosterMarked: false,
      rosterMarkedRosterId: '',
      rosterMarkedAt: '',
      rosterMarkedBy: '',
    });
  }
  if (allowedDemoLeaveDates.length >= 2) {
    leavePlans.push({
      planId: 'DEMO-LP-02',
      empId: 'AG005',
      empName: 'Pooja Iyer',
      empRole: 'AGENT',
      team: 'Bravo Priority',
      tlId: 'TL002',
      tlName: 'Karthik Rao',
      targetWeekStart: targetLeaveWeekStart,
      targetWeekEnd: targetLeaveWeekEnd,
      dates: [allowedDemoLeaveDates[Math.min(4, allowedDemoLeaveDates.length - 1)]],
      leaveType: 'CASUAL_LEAVE',
      reason: 'Personal errand — endorsed by TL002, awaiting Ops Manager final approval.',
      status: 'PENDING_FINAL',
      createdAt: twoHoursAgo,
      tlReviewedBy: 'TL002',
      tlReviewedByName: 'Karthik Rao',
      tlReviewedAt: oneHourAgo,
      tlComment: 'Bravo Priority coverage confirmed; recommending approval.',
      finalDecidedBy: '',
      finalDecidedByName: '',
      finalDecidedAt: '',
      finalComment: '',
      rosterMarked: false,
      rosterMarkedRosterId: '',
      rosterMarkedAt: '',
      rosterMarkedBy: '',
    });
  }
  if (allowedDemoLeaveDates.length >= 2) {
    leavePlans.push({
      planId: 'DEMO-LP-03',
      empId: 'AG003',
      empName: 'Neha Joshi',
      empRole: 'AGENT',
      team: 'Alpha Voice',
      tlId: 'TL001',
      tlName: 'Ananya Verma',
      targetWeekStart: targetLeaveWeekStart,
      targetWeekEnd: targetLeaveWeekEnd,
      dates: [allowedDemoLeaveDates[1]],
      leaveType: 'COMP_OFF',
      reason: 'Comp-off for holiday support shift.',
      status: 'APPROVED',
      createdAt: twoHoursAgo,
      tlReviewedBy: 'TL001',
      tlReviewedByName: 'Ananya Verma',
      tlReviewedAt: twoHoursAgo,
      tlComment: 'Verified comp-off eligibility.',
      finalDecidedBy: 'MGR001',
      finalDecidedByName: 'Rajesh Kulkarni',
      finalDecidedAt: oneHourAgo,
      finalComment: 'Approved — WFM will mark CO during Week + 2 upload.',
      rosterMarked: false,
      rosterMarkedRosterId: '',
      rosterMarkedAt: '',
      rosterMarkedBy: '',
    });
  }

  // 5. Today's Daily Attendance (mix of marked + unmarked so TL/WFM/Manager can demonstrate live marking)
  const todayIdx = Math.max(0, currentWeekDates.indexOf(today));
  const shiftForToday = (empId: string) => {
    const p = agentPatterns[empId] || supportPatterns[empId];
    return (p && p[todayIdx]) || '09:00-18:00';
  };

  const attendance: AttendanceRecord[] = [
    {
      date: today,
      empId: 'AG001',
      status: 'PRESENT',
      checkIn: '08:56',
      checkOut: '',
      rosterShift: shiftForToday('AG001'),
      note: 'Logged in on time',
      markedBy: 'TL001',
      markedByRole: 'TL',
      markedAt: oneHourAgo,
    },
    {
      date: today,
      empId: 'AG002',
      status: 'LATE',
      checkIn: '14:18',
      checkOut: '',
      rosterShift: shiftForToday('AG002'),
      note: 'Informed TL of transit delay',
      markedBy: 'TL001',
      markedByRole: 'TL',
      markedAt: oneHourAgo,
    },
    {
      date: today,
      empId: 'AG003',
      status: 'WFH',
      checkIn: '06:02',
      checkOut: '',
      rosterShift: shiftForToday('AG003'),
      note: 'Approved WFH login',
      markedBy: 'TL001',
      markedByRole: 'TL',
      markedAt: oneHourAgo,
    },
    {
      date: today,
      empId: 'AG005',
      status: 'PRESENT',
      checkIn: '08:58',
      checkOut: '',
      rosterShift: shiftForToday('AG005'),
      note: 'On floor',
      markedBy: 'TL002',
      markedByRole: 'TL',
      markedAt: oneHourAgo,
    },
    {
      date: today,
      empId: 'AG006',
      status: 'ABSENT',
      checkIn: '',
      checkOut: '',
      rosterShift: shiftForToday('AG006'),
      note: 'Unplanned absence — follow-up initiated',
      markedBy: 'TL002',
      markedByRole: 'TL',
      markedAt: oneHourAgo,
    },
    {
      date: today,
      empId: 'TL001',
      status: 'PRESENT',
      checkIn: '08:52',
      checkOut: '',
      rosterShift: shiftForToday('TL001'),
      note: 'On floor leading Alpha Voice',
      markedBy: 'MGR001',
      markedByRole: 'MANAGER',
      markedAt: oneHourAgo,
    },
    // AG004, AG007, AG008, TL002 intentionally left UNMARKED so presenter can mark attendance live!
  ];

  // 6. Alerts (including mandatory 24-hour review popup for TL & Agent!)
  const userAlerts: UserAlertRecord[] = [
    {
      id: 'DEMO-ALERT-TL-24H',
      rosterId: currentRosterId,
      rosterTitle: rosters[0].title,
      event: 'ROSTER_UPLOADED',
      targetRoles: ['TL'],
      targetEmpIds: [],
      title: 'Tentative Roster Uploaded — 24 Hours Review Window',
      message:
        `The tentative roster "${rosters[0].title}" has been uploaded by Arjun Deshmukh (WFM). Please review and validate the roster within 24 Hours and if you have any change request kindly raise the same and ensure to get it approved from your dedicated manager within 24 Hours. Post 24 Hours there will be no further change picked or entertained.`,
      deadlineAt: reviewDeadlineAt,
      reviewWindowHours: 24,
      createdBy: 'WFM001',
      createdByName: 'Arjun Deshmukh',
      createdAt: twoHoursAgo,
      requiresPopup: true,
      acknowledgedBy: [],
    },
    {
      id: 'DEMO-ALERT-AGENT-24H',
      rosterId: currentRosterId,
      rosterTitle: rosters[0].title,
      event: 'ROSTER_UPLOADED',
      targetRoles: ['AGENT'],
      targetEmpIds: [],
      title: 'Tentative Roster Updated',
      message:
        `The tentative roster "${rosters[0].title}" has been uploaded. Please review your schedule within 24 Hours, and if you have any concern, kindly reach out to your designated Team Leader or Operations Manager within 24 Hours. Post 24 Hours, no further changes will be picked or entertained.`,
      deadlineAt: reviewDeadlineAt,
      reviewWindowHours: 24,
      createdBy: 'WFM001',
      createdByName: 'Arjun Deshmukh',
      createdAt: twoHoursAgo,
      requiresPopup: true,
      acknowledgedBy: [],
    },
    {
      id: 'DEMO-ALERT-LEAD-INFO',
      rosterId: currentRosterId,
      rosterTitle: rosters[0].title,
      event: 'ROSTER_UPLOADED',
      targetRoles: ['MANAGER', 'WFM', 'SUPER_ADMIN'],
      targetEmpIds: [],
      title: 'Tentative Roster Uploaded — 24 Hours Review Window',
      message:
        `Arjun Deshmukh (WFM) uploaded "${rosters[0].title}" with a 24-hour TL change request window. 3 change requests are currently awaiting Manager review.`,
      deadlineAt: reviewDeadlineAt,
      reviewWindowHours: 24,
      createdBy: 'WFM001',
      createdByName: 'Arjun Deshmukh',
      createdAt: twoHoursAgo,
      requiresPopup: false,
      acknowledgedBy: [],
    },
  ];

  const auditLog: AuditLogRecord[] = [
    {
      timestamp: oneHourAgo,
      empId: 'TL002',
      role: 'TL',
      action: 'RAISE_REQUEST',
      entityType: 'ChangeRequest',
      entityId: 'DEMO-REQ-103',
      details: 'Raised WO_CHANGE request for AG005 (Pooja Iyer).',
    },
    {
      timestamp: oneHourAgo,
      empId: 'TL001',
      role: 'TL',
      action: 'RAISE_REQUEST',
      entityType: 'ChangeRequest',
      entityId: 'DEMO-REQ-101',
      details: 'Raised SWAP request between AG001 (Riya Sharma) and AG002 (Kabir Mehta).',
    },
    {
      timestamp: oneHourAgo,
      empId: 'MGR001',
      role: 'MANAGER',
      action: 'APPROVE_REQUEST',
      entityType: 'ChangeRequest',
      entityId: 'DEMO-REQ-100',
      details: 'Approved SHIFT_CHANGE for AG003 (Neha Joshi) to 09:00-18:00.',
    },
    {
      timestamp: twoHoursAgo,
      empId: 'WFM001',
      role: 'WFM',
      action: 'UPLOAD_ROSTER',
      entityType: 'Roster',
      entityId: currentRosterId,
      details: `Uploaded tentative roster "${rosters[0].title}" with 24-hour TL review window.`,
    },
  ];

  const notifications: NotificationRecord[] = [
    {
      id: 'DEMO-NOTIF-1',
      timestamp: twoHoursAgo,
      event: 'TENTATIVE_ROSTER_UPLOADED',
      recipients: users.map((u) => u.email),
      subject: `[Demo] Tentative Roster Uploaded: ${rosters[0].title}`,
      bodyPreview:
        'Please review and validate the roster within 24 Hours and raise any change requests before auto-finalization.',
      status: 'SENT',
      note: 'Isolated Demo Environment',
    },
  ];

  return {
    initialized: true,
    users,
    rosters,
    rosterShifts,
    requests,
    leavePlans,
    attendance,
    auditLog,
    shiftCodes: getDefaultShiftCodes(),
    attendanceCodes: getDefaultAttendanceCodes(),
    settings: {
      SUPER_ADMIN_EMAIL: 'vikram.malhotra@demo.vertex.local',
      SUPER_ADMIN_EMPID: 'DEMO_SA01',
      AUTH_MODE: 'BOTH',
      ORG_NAME: 'Vertex Global Services (Demo Workspace)',
      SEND_EMAILS: 'FALSE',
      MAX_ROSTER_DAYS: '31',
      MIN_ON_FLOOR: '5',
      TIMEZONE: tz,
    },
    notifications,
    userAlerts,
  };
}

function buildPersonaInfo(u: PublicUser): DemoPersonaInfo {
  const meta = DEMO_PERSONA_META[u.empId.toUpperCase()];
  if (meta) {
    return {
      empId: u.empId,
      name: u.name,
      email: u.email,
      role: u.role,
      designation: u.designation,
      team: u.team,
      tlId: u.tlId,
      canFinalApprove: u.canFinalApprove,
      canUploadSupportRoster: u.canUploadSupportRoster,
      canApproveLeavePlan: u.canApproveLeavePlan,
      canModifyApprovedLeave: u.canModifyApprovedLeave,
      canEditApprovedRoster: u.canEditApprovedRoster,
      ...meta,
    };
  }
  return {
    empId: u.empId,
    name: u.name,
    email: u.email,
    role: u.role,
    designation: u.designation,
    team: u.team,
    tlId: u.tlId,
    canFinalApprove: u.canFinalApprove,
    canUploadSupportRoster: u.canUploadSupportRoster,
    canApproveLeavePlan: u.canApproveLeavePlan,
    canModifyApprovedLeave: u.canModifyApprovedLeave,
    canEditApprovedRoster: u.canEditApprovedRoster,
    badgeText: u.team || u.role,
    highlightSummary:
      u.role === 'AGENT'
        ? `View personal shifts in My Roster, check attendance, and submit Week + 2 leave plans as ${u.name}.`
        : u.role === 'SUPPORT_STAFF'
          ? `View personal roster, Support Staff shifts, reporting manager's agents' shifts, and Plan Your Leave as ${u.name}.`
          : u.role === 'OTHERS'
            ? `View-only access to Agents & Team Leaders rosters and marked attendance status as ${u.name}.`
            : `Explore full ${u.role} workflows in the isolated demo workspace.`,
    recommendedStartTab:
      u.role === 'AGENT' || u.role === 'SUPPORT_STAFF'
        ? 'myroster'
        : u.role === 'OTHERS'
          ? 'grid'
          : 'dashboard',
    capabilities:
      u.role === 'AGENT'
        ? [
            'View personal schedule & team leadership shifts in My Roster',
            'Submit & track Week + 2 planned leave requests',
            'Review own daily attendance records',
          ]
        : u.role === 'SUPPORT_STAFF'
          ? [
              'View own roster, Support Staff shifts & reporting manager agents shifts',
              'Submit & track Week + 2 planned leave requests',
              'Review own daily attendance records',
            ]
          : u.role === 'OTHERS'
            ? [
                'View Agents & Team Leaders rosters only (read-only)',
                'View marked Daily Attendance status for Agents & Team Leaders',
                'Search & filter by Name, Shift, and Reporting TL',
              ]
            : ['Access full role-specific workflows in the isolated demo workspace'],
    featured: false,
  };
}

export function getDemoAccountsOverview(): DemoAccountsOverviewResponse {
  const db = loadDemoDb();
  const tz = db.settings.TIMEZONE || 'Asia/Kolkata';
  const today = formatDateInTz(new Date(), tz);
  const currentWeekStart = getMondayOfWeek(today);
  const targetLeaveWeekStart = addDaysYmd(currentWeekStart, 14);
  const targetLeaveWeekEnd = addDaysYmd(targetLeaveWeekStart, 6);

  const activeUsers = db.users.filter((u) => u.status === 'ACTIVE');
  const agents = activeUsers.filter((u) => u.role === 'AGENT');
  const markedToday = db.attendance.filter((a) => a.date === today && a.status && a.status !== 'UNMARKED').length;

  return {
    isolated: true,
    zeroProductionWrites: true,
    zeroGoogleSheetSync: true,
    orgName: db.settings.ORG_NAME || 'Vertex Global Services (Demo Workspace)',
    today,
    currentWeekStart,
    targetLeaveWeekStart,
    targetLeaveWeekEnd,
    stats: {
      totalUsers: activeUsers.length,
      activeRosters: db.rosters.filter((r) => r.status !== 'ARCHIVED').length,
      pendingRequests: db.requests.filter((r) => r.status === 'PENDING_MANAGER').length,
      pendingLeavePlans: db.leavePlans.filter(
        (lp) => lp.status === 'PENDING_TL' || lp.status === 'PENDING_FINAL',
      ).length,
      markedToday,
      totalAgents: agents.length,
    },
    accounts: activeUsers.map((u) => buildPersonaInfo(toPublicUser(u))),
  };
}
