export type Role = 'SUPER_ADMIN' | 'MANAGER' | 'WFM' | 'TL' | 'SUPPORT_STAFF' | 'AGENT' | 'OTHERS';
export type UserStatus = 'ACTIVE' | 'INACTIVE';
export type RosterStatus = 'DRAFT' | 'REVIEW' | 'PENDING_APPROVAL' | 'APPROVED' | 'ARCHIVED';
export type RequestType = 'SWAP' | 'LEAVE' | 'COMP_OFF' | 'WO_CHANGE' | 'SHIFT_CHANGE';
export type RequestStatus = 'PENDING_MANAGER' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'CLOSED';
export type ShiftCategory = 'WORK' | 'WO' | 'LEAVE' | 'COMP_OFF';
export type AttendanceCodeCategory =
  | 'PRESENT'
  | 'LATE'
  | 'HALF_DAY'
  | 'ABSENT'
  | 'LEAVE'
  | 'OFF';

export type AttendanceStatus = string;

export interface AttendanceCodeRecord {
  code: string;
  short: string;
  label: string;
  category: AttendanceCodeCategory;
  colour: string;
  showQuick: boolean;
}

export interface PublicUser {
  empId: string;
  name: string;
  email: string;
  role: Role;
  designation: string;
  team: string;
  tlId: string;
  status: UserStatus;
  canFinalApprove: boolean;
  canUploadSupportRoster: boolean;
  canApproveLeavePlan: boolean;
  canModifyApprovedLeave: boolean;
  canEditApprovedRoster: boolean;
  mustChangePwd: boolean;
  failedAttempts: number;
  lockedUntil: string;
  createdAt: string;
  updatedAt: string;
}

export interface TlConfirmationRecord {
  tlEmpId: string;
  tlName: string;
  team: string;
  confirmedAt: string;
  mode: 'MANUAL' | 'AUTO_EXPIRED' | 'AUTO_48H';
}

export interface RosteredTlStatus {
  empId: string;
  name: string;
  team: string;
  confirmed: boolean;
  mode?: 'MANUAL' | 'AUTO_EXPIRED' | 'AUTO_48H';
  confirmedAt?: string;
  pendingCount: number;
  rejectedCount: number;
  approvedCount: number;
}

export interface RosterWindowState {
  reviewWindowHours: number;
  reviewWindowSetBy?: string;
  reviewWindowSetByRole?: Role;
  reviewDeadlineAt: string;
  remainingMs: number;
  windowExpired: boolean;
  autoFinalized: boolean;
  canRaiseRequests: boolean;
  raiseBlockReason: string;
  rosteredTls: RosteredTlStatus[];
  confirmedTlCount: number;
  totalTlCount: number;
  myTlConfirmed: boolean;
  myTlCanConfirmFinal: boolean;
  myTlConfirmBlockReason: string;
}

export interface RosterRecord {
  rosterId: string;
  title: string;
  startDate: string;
  days: number;
  status: RosterStatus;
  createdBy: string;
  createdAt: string;
  reviewWindowHours?: number;
  reviewWindowSetBy?: string;
  reviewWindowSetByRole?: Role;
  reviewDeadlineAt: string;
  autoFinalized?: boolean;
  tlConfirmations?: Record<string, TlConfirmationRecord>;
  publishedBy: string;
  publishedAt: string;
  submittedBy: string;
  submittedAt: string;
  approvedBy: string;
  approvedAt: string;
  managerNote: string;
}

export interface ShiftCodeRecord {
  code: string;
  label: string;
  type: ShiftCategory;
  start: string;
  end: string;
  colour: string;
}

export interface GridCell {
  shift: string;
  originalShift: string;
  changed: boolean;
  pendingReqId: string;
}

export interface RosterGridData {
  roster: RosterRecord;
  dates: string[];
  employees: PublicUser[];
  cells: Record<string, GridCell>;
  onFloorCounts: Record<string, number>;
  shiftCodes: ShiftCodeRecord[];
  minOnFloor: number;
  windowState: RosterWindowState;
  reportingTls?: Array<{ empId: string; name: string; team: string }>;
  tlNameMap?: Record<string, string>;
}

export interface CellEffect {
  empId: string;
  empName?: string;
  date: string;
  before: string;
  after: string;
}

export interface EnrichedRequest {
  reqId: string;
  rosterId: string;
  rosterTitle: string;
  type: RequestType;
  empId: string;
  empName: string;
  empTeam: string;
  peerEmpId: string;
  peerName: string;
  date: string;
  date2: string;
  newShift: string;
  leaveType: string;
  reason: string;
  status: RequestStatus;
  raisedBy: string;
  raisedByName: string;
  raisedAt: string;
  actionBy: string;
  actionByName: string;
  actionAt: string;
  actionNote: string;
  effects: CellEffect[];
}

export interface ConflictDetail {
  empId: string;
  date: string;
  expectedBefore: string;
  currentShift: string;
  plannedAfter: string;
}

export interface AuditLogEntry {
  timestamp: string;
  empId: string;
  role: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
}

export interface NotificationEntry {
  id: string;
  timestamp: string;
  event: string;
  recipients: string[];
  subject: string;
  bodyPreview: string;
  status: 'SENT' | 'SKIPPED' | 'FAILED';
  note?: string;
}

export interface UserAlertItem {
  id: string;
  rosterId: string;
  rosterTitle: string;
  event:
    | 'ROSTER_UPLOADED'
    | 'ROSTER_UPDATED'
    | 'ROSTER_REVIEW_CLOSED'
    | 'ROSTER_FINALIZED'
    | 'MANAGER_SHIFT_CHANGED'
    | 'APPROVAL_ACCESS_CHANGED'
    | 'SUPPORT_ROSTER_ACCESS_CHANGED'
    | 'LEAVE_APPROVAL_ACCESS_CHANGED'
    | 'APPROVED_LEAVE_ACCESS_CHANGED'
    | 'APPROVED_ROSTER_ACCESS_CHANGED';
  title: string;
  message: string;
  deadlineAt?: string;
  reviewWindowHours?: number;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  requiresPopup: boolean;
  acknowledged: boolean;
}

export interface MyAlertsResponse {
  pendingPopups: UserAlertItem[];
  notifications: UserAlertItem[];
  unreadCount: number;
}

export interface AuthStatusData {
  needsSetup: boolean;
  envOverrideActive: boolean;
  authMode: 'GOOGLE' | 'PASSWORD' | 'BOTH';
  orgName: string;
  timezone: string;
  superAdminEmpId: string;
  superAdminEmail: string;
  sampleAccounts: Array<{ empId: string; role: Role; name: string }>;
}

export interface DashboardData {
  orgName: string;
  currentUser?: PublicUser;
  activeRoster: RosterRecord | null;
  activeRosterWindow: RosterWindowState | null;
  rosteredCount: number;
  openRequestsCount: number;
  changesAppliedCount: number;
  totalPendingRequests: number;
  tlOwnPendingCount: number;
  pendingApprovalRosters: RosterRecord[];
  waitingForManager: {
    pendingRequests: Array<{
      reqId: string;
      type: RequestType;
      empId: string;
      date: string;
      raisedBy: string;
      reason: string;
    }>;
    pendingRequestsCount: number;
    pendingRosters: RosterRecord[];
    pendingRostersCount: number;
  };
  recentRosters: RosterRecord[];
  userNameMap: Record<string, string>;
}

export interface GasKitData {
  files: Array<{
    filename: string;
    category: 'manifest' | 'server' | 'client';
    description: string;
    content: string;
  }>;
  sampleUsersCsv: string;
  sampleRosterCsv: string;
  deploymentSteps: Array<{ step: string; title: string; details: string }>;
  testChecklist: Array<{ role: string; allowedCheck: string; blockedCheck: string }>;
  limitsGuide: Array<{ limit: string; threshold: string; mitigation: string }>;
}

export type StaffCategory = 'CDO' | 'OPS_SUPPORT';
export type StaffCategoryFilter = 'ALL' | StaffCategory;

export interface AttendanceDayRow {
  empId: string;
  name: string;
  email: string;
  role: Role;
  staffCategory: StaffCategory;
  staffCategoryLabel: string;
  designation?: string;
  team: string;
  tlId: string;
  tlName?: string;
  isOwnTeam: boolean;
  canMark: boolean;
  rosterShift: string;
  rosterShiftLabel: string;
  rosterShiftCategory: ShiftCategory | '';
  status: AttendanceStatus | 'UNMARKED';
  checkIn: string;
  checkOut: string;
  note: string;
  markedBy: string;
  markedByName: string;
  markedByRole: string;
  markedAt: string;
}

export interface ShrinkageMetrics {
  scheduled: number;
  marked: number;
  unmarked: number;
  present: number;
  wfh: number;
  late: number;
  halfDay: number;
  absent: number;
  leave: number;
  adHocOff: number;
  effectivePresent: number;
  unplannedShrinkageFte: number;
  plannedShrinkageFte: number;
  totalShrinkageFte: number;
  unplannedShrinkagePct: number;
  plannedShrinkagePct: number;
  shrinkagePct: number;
  attainmentPct: number;
}

export interface ShiftShrinkageRow extends ShrinkageMetrics {
  shiftCode: string;
  shiftLabel: string;
  shiftCategory: ShiftCategory | 'UNROSTERED';
  start: string;
  end: string;
}

export interface DayShrinkageRow extends ShrinkageMetrics {
  date: string;
  rosterTitle: string;
  rosteredWo: number;
  rosteredCompOff: number;
  rosteredLeave: number;
  shifts: ShiftShrinkageRow[];
}

export interface ShrinkageReportResponse {
  startDate: string;
  endDate: string;
  today: string;
  timezone: string;
  staffCategory: StaffCategory;
  staffCategoryLabel: string;
  daysCount: number;
  teams: string[];
  shifts: Array<{ code: string; label: string; category: ShiftCategory | 'UNROSTERED' }>;
  overall: ShrinkageMetrics;
  byShift: ShiftShrinkageRow[];
  byDay: DayShrinkageRow[];
}

export interface AttendanceDayResponse {
  date: string;
  today: string;
  timezone: string;
  rosterTitle: string;
  rosterStatus: RosterStatus | '';
  canMarkAny: boolean;
  canExport: boolean;
  staffCategoryFilter: StaffCategoryFilter;
  categoryCounts: {
    all: number;
    cdo: number;
    opsSupport: number;
  };
  teams: string[];
  tls?: Array<{ empId: string; name: string; team: string }>;
  shifts: Array<{ code: string; label: string; category: ShiftCategory | 'UNROSTERED'; count: number }>;
  attendanceCodes: AttendanceCodeRecord[];
  summary: {
    total: number;
    marked: number;
    unmarked: number;
    present: number;
    wfh: number;
    late: number;
    halfDay: number;
    absent: number;
    leave: number;
    wo: number;
    compOff: number;
  };
  dayShrinkage: ShrinkageMetrics;
  shiftShrinkage: ShiftShrinkageRow[];
  rows: AttendanceDayRow[];
}

export type LeavePlanStatus =
  | 'PENDING_TL'
  | 'PENDING_FINAL'
  | 'APPROVED'
  | 'REJECTED_BY_TL'
  | 'REJECTED'
  | 'WITHDRAWN'
  | 'CANCELLED';

export type LeavePlanType = 'PLANNED_LEAVE' | 'CASUAL_LEAVE' | 'SICK_LEAVE' | 'COMP_OFF' | 'HALF_DAY';

export interface LeavePlanWindowInfo {
  today: string;
  currentWeekStart: string;
  currentWeekEnd: string;
  targetWeekStart: string;
  targetWeekEnd: string;
  targetDates: string[];
}

export interface ApprovedLeaveMismatch {
  planId: string;
  empId: string;
  empName: string;
  team: string;
  tlId: string;
  tlName: string;
  date: string;
  leaveType: LeavePlanType;
  expectedCode: string;
  uploadedCode: string;
  message: string;
}

export interface LeavePlanItem {
  planId: string;
  empId: string;
  empName: string;
  empRole: Role;
  team: string;
  tlId: string;
  tlName: string;
  targetWeekStart: string;
  targetWeekEnd: string;
  dates: string[];
  leaveType: LeavePlanType;
  reason: string;
  status: LeavePlanStatus;
  createdAt: string;
  tlReviewedBy: string;
  tlReviewedByName: string;
  tlReviewedAt: string;
  tlComment: string;
  finalDecidedBy: string;
  finalDecidedByName: string;
  finalDecidedAt: string;
  finalComment: string;
  rosterMarked: boolean;
  rosterMarkedRosterId: string;
  rosterMarkedAt: string;
  rosterMarkedBy: string;
  cancelledBy?: string;
  cancelledByName?: string;
  cancelledAt?: string;
  cancelReason?: string;
  modifiedBy?: string;
  modifiedByName?: string;
  modifiedAt?: string;
  modifyNote?: string;
  canTlReview: boolean;
  canFinalApprove: boolean;
  canWithdraw: boolean;
  canMarkInRosterNow: boolean;
  canModifyApproved: boolean;
  matchingRosterId: string;
  matchingRosterTitle: string;
}

export interface LeavePlanListResponse {
  window: LeavePlanWindowInfo;
  canApplyLeavePlan: boolean;
  canViewPlanningSummary: boolean;
  totalActiveAgents: number;
  canApproveFinal: boolean;
  canModifyApprovedLeave: boolean;
  canMarkInRoster: boolean;
  designatedTl: { empId: string; name: string } | null;
  activeApprovers: Array<{ empId: string; name: string; role: Role }>;
  plans: LeavePlanItem[];
}

export interface SheetDbStatus {
  configured: boolean;
  isHardcodedInCode: boolean;
  spreadsheetId: string;
  spreadsheetUrl: string;
  spreadsheetName: string;
  bridgeUrl: string;
  hasSecret: boolean;
  secretMasked: string;
  autoSync: boolean;
  autoPullIntervalSec?: number;
  lockedBy: string;
  lockedAt: string;
  lastPushAt: string;
  lastPullAt: string;
  lastStatus: 'IDLE' | 'SYNCED' | 'ERROR';
  lastError: string;
  tabCounts: Record<string, number>;
}

export interface GeneratedSheetBridgeResponse {
  spreadsheetId: string;
  spreadsheetUrl: string;
  bridgeSecret: string;
  script: string;
  envSnippet: string;
}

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

export interface DemoImpersonateResponse {
  token: string;
  expiresAt: number;
  isDemo: true;
  user: PublicUser;
  overview: DemoAccountsOverviewResponse;
}
