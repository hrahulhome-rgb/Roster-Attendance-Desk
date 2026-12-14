export type Role = 'SUPER_ADMIN' | 'MANAGER' | 'WFM' | 'TL' | 'SUPPORT_STAFF' | 'AGENT' | 'OTHERS';

export type UserStatus = 'ACTIVE' | 'INACTIVE';

export type RosterStatus =
  | 'DRAFT'
  | 'REVIEW'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'ARCHIVED';

export type RequestType =
  | 'SWAP'
  | 'LEAVE'
  | 'COMP_OFF'
  | 'WO_CHANGE'
  | 'SHIFT_CHANGE';

export type RequestStatus =
  | 'PENDING_MANAGER'
  | 'APPROVED'
  | 'REJECTED'
  | 'WITHDRAWN'
  | 'CLOSED';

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

export type AuthMode = 'GOOGLE' | 'PASSWORD' | 'BOTH';

export interface UserRecord {
  empId: string;
  name: string;
  email: string;
  role: Role;
  designation: string;
  team: string;
  tlId: string;
  status: UserStatus;
  canFinalApprove?: boolean;
  canUploadSupportRoster?: boolean;
  canApproveLeavePlan?: boolean;
  canModifyApprovedLeave?: boolean;
  canEditApprovedRoster?: boolean;
  passwordHash: string;
  salt: string;
  passwordUpdatedAt?: string;
  mustChangePwd: boolean;
  failedAttempts: number;
  lockedUntil: string;
  createdAt: string;
  updatedAt: string;
}

export type PublicUser = Omit<
  UserRecord,
  | 'passwordHash'
  | 'salt'
  | 'canFinalApprove'
  | 'canUploadSupportRoster'
  | 'canApproveLeavePlan'
  | 'canModifyApprovedLeave'
  | 'canEditApprovedRoster'
> & {
  canFinalApprove: boolean;
  canUploadSupportRoster: boolean;
  canApproveLeavePlan: boolean;
  canModifyApprovedLeave: boolean;
  canEditApprovedRoster: boolean;
};

export interface TlConfirmationRecord {
  tlEmpId: string;
  tlName: string;
  team: string;
  confirmedAt: string;
  mode: 'MANUAL' | 'AUTO_EXPIRED' | 'AUTO_48H';
}

export interface RosterRecord {
  rosterId: string;
  title: string;
  startDate: string; // yyyy-MM-dd
  days: number;
  status: RosterStatus;
  createdBy: string;
  createdAt: string;
  reviewWindowHours?: number; // hours set by WFM, Ops Manager, or Super Admin during tentative upload
  reviewWindowSetBy?: string;
  reviewWindowSetByRole?: Role;
  reviewDeadlineAt: string; // computed from upload time + reviewWindowHours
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

export interface RosterShiftRecord {
  rosterId: string;
  empId: string;
  date: string; // yyyy-MM-dd
  shift: string;
  originalShift: string;
  updatedBy: string;
  updatedAt: string;
}

export interface CellEffect {
  empId: string;
  empName?: string;
  date: string;
  before: string;
  after: string;
}

export interface ChangeRequestRecord {
  reqId: string;
  rosterId: string;
  type: RequestType;
  empId: string;
  peerEmpId: string;
  date: string;
  date2: string;
  newShift: string;
  leaveType: string;
  reason: string;
  status: RequestStatus;
  raisedBy: string;
  raisedAt: string;
  actionBy: string;
  actionAt: string;
  actionNote: string;
  effectJson: string; // JSON.stringify(CellEffect[])
}

export interface AuditLogRecord {
  timestamp: string;
  empId: string;
  role: Role | 'SYSTEM';
  action: string;
  entityType: string;
  entityId: string;
  details: string;
}

export interface ShiftCodeRecord {
  code: string;
  label: string;
  type: ShiftCategory;
  start: string;
  end: string;
  colour: string;
}

export interface SettingsMap {
  SUPER_ADMIN_EMAIL: string;
  SUPER_ADMIN_EMPID: string;
  AUTH_MODE: AuthMode;
  ORG_NAME: string;
  SEND_EMAILS: 'TRUE' | 'FALSE';
  MAX_ROSTER_DAYS: string;
  MIN_ON_FLOOR: string;
  TIMEZONE: string;
  [key: string]: string;
}

export interface NotificationRecord {
  id: string;
  timestamp: string;
  event: string;
  recipients: string[];
  subject: string;
  bodyPreview: string;
  status: 'SENT' | 'SKIPPED' | 'FAILED';
  note?: string;
}

export type UserAlertEvent =
  | 'ROSTER_UPLOADED'
  | 'ROSTER_UPDATED'
  | 'ROSTER_REVIEW_CLOSED'
  | 'ROSTER_FINALIZED'
  | 'MANAGER_SHIFT_CHANGED'
  | 'APPROVAL_ACCESS_CHANGED'
  | 'SUPPORT_ROSTER_ACCESS_CHANGED'
  | 'LEAVE_APPROVAL_ACCESS_CHANGED'
  | 'APPROVED_LEAVE_ACCESS_CHANGED'
  | 'APPROVED_ROSTER_ACCESS_CHANGED'
  | 'LEAVE_PLAN_SUBMITTED'
  | 'LEAVE_PLAN_TL_APPROVED'
  | 'LEAVE_PLAN_DECIDED'
  | 'LEAVE_PLAN_CANCELLED'
  | 'LEAVE_PLAN_MODIFIED';

export interface UserAlertRecord {
  id: string;
  rosterId: string;
  rosterTitle: string;
  event: UserAlertEvent;
  targetRoles: Role[];
  targetEmpIds: string[];
  title: string;
  message: string;
  deadlineAt?: string;
  reviewWindowHours?: number;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  requiresPopup: boolean;
  acknowledgedBy: string[];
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

export interface LeavePlanRecord {
  planId: string;
  empId: string;
  empName: string;
  empRole: Role;
  team: string;
  tlId: string;
  tlName: string;
  targetWeekStart: string; // yyyy-MM-dd (Monday of Week + 2)
  targetWeekEnd: string;   // yyyy-MM-dd (Sunday of Week + 2)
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
}

export interface AttendanceRecord {
  date: string; // yyyy-MM-dd
  empId: string;
  status: AttendanceStatus;
  checkIn: string; // HH:mm
  checkOut: string; // HH:mm
  rosterShift: string;
  note: string;
  markedBy: string;
  markedByRole: Role;
  markedAt: string;
}

export interface DatabaseSchema {
  initialized: boolean;
  users: UserRecord[];
  rosters: RosterRecord[];
  rosterShifts: RosterShiftRecord[];
  requests: ChangeRequestRecord[];
  leavePlans: LeavePlanRecord[];
  attendance: AttendanceRecord[];
  auditLog: AuditLogRecord[];
  shiftCodes: ShiftCodeRecord[];
  attendanceCodes: AttendanceCodeRecord[];
  settings: SettingsMap;
  notifications: NotificationRecord[];
  userAlerts: UserAlertRecord[];
}
