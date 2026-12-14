import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Briefcase,
  CalendarCheck2,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  FileSpreadsheet,
  KeyRound,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import {
  apiRequest,
  downloadTextFile,
  downloadXlsxWorkbook,
  parseXlsxFileToMatrix,
  roleLabel,
  statusTextColor,
} from '../api';
import type { PublicUser, Role } from '../types';

interface UsersViewProps {
  currentUser: PublicUser;
  onNotify: (msg: string, isError?: boolean) => void;
  onSuperAdminTransferred: () => void;
  onCurrentUserUpdated?: (user: PublicUser) => void;
}

interface AddedUserSummary {
  empId: string;
  name: string;
  email?: string;
  role: Role;
  designation: string;
  team?: string;
  tlId?: string;
  defaultPassword: string;
}

interface BulkResultPopup {
  title: string;
  updatedCount: number;
  unchangedCount: number;
  updatedUsers: Array<{ empId: string; name: string; changes: string[] }>;
  addedUsers: AddedUserSummary[];
  warnings: string[];
  defaultPassword: string;
}

function defaultDesignationForRole(role: Role): string {
  switch (role) {
    case 'SUPER_ADMIN':
      return 'Head of Operations & Admin';
    case 'MANAGER':
      return 'Operations Manager';
    case 'WFM':
      return 'Workforce Planner';
    case 'TL':
      return 'Team Lead';
    case 'SUPPORT_STAFF':
      return 'Support Staff';
    case 'OTHERS':
      return 'View-Only Viewer';
    case 'AGENT':
    default:
      return 'Customer Support Executive';
  }
}

export const UsersView: React.FC<UsersViewProps> = ({
  currentUser,
  onNotify,
  onSuperAdminTransferred,
  onCurrentUserUpdated,
}) => {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [approvalFilter, setApprovalFilter] = useState<
    | 'ALL'
    | 'APPROVERS'
    | 'SUPPORT_UPLOADERS'
    | 'LEAVE_APPROVERS'
    | 'APPROVED_LEAVE_EDITORS'
    | 'APPROVED_ROSTER_EDITORS'
  >('ALL');

  // Add / Edit modal
  const [editModal, setEditModal] = useState<{ mode: 'CREATE' | 'EDIT'; user?: PublicUser } | null>(null);
  const [formEmpId, setFormEmpId] = useState('');
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formRole, setFormRole] = useState<Role>('AGENT');
  const [formDesignation, setFormDesignation] = useState('');
  const [formTeam, setFormTeam] = useState('');
  const [formTlId, setFormTlId] = useState('');
  const [formCanFinalApprove, setFormCanFinalApprove] = useState(false);
  const [formCanUploadSupportRoster, setFormCanUploadSupportRoster] = useState(false);
  const [formSupportRosterTouched, setFormSupportRosterTouched] = useState(false);
  const [formCanApproveLeavePlan, setFormCanApproveLeavePlan] = useState(false);
  const [formLeaveApproveTouched, setFormLeaveApproveTouched] = useState(false);
  const [formCanModifyApprovedLeave, setFormCanModifyApprovedLeave] = useState(false);
  const [formCanEditApprovedRoster, setFormCanEditApprovedRoster] = useState(false);
  const [formEditApprovedRosterTouched, setFormEditApprovedRosterTouched] = useState(false);

  // Bulk Register (New Users) modal
  const [importModal, setImportModal] = useState(false);
  const [importCsv, setImportCsv] = useState(
    'EmpID,Name,Email,Role,Designation,Team,Reporting_Manager_ID\n',
  );
  const [importMatrix, setImportMatrix] = useState<string[][] | null>(null);
  const [importFileName, setImportFileName] = useState('');

  // Bulk Modify Users modal (updates existing keeping passwords intact, creates new with Welcome@2026)
  const [modifyModal, setModifyModal] = useState(false);
  const [modifyCsv, setModifyCsv] = useState('');
  const [modifyMatrix, setModifyMatrix] = useState<string[][] | null>(null);
  const [modifyFileName, setModifyFileName] = useState('');

  // Popup after Bulk Modify or Bulk Import showing newly added users + default password Welcome@2026
  const [bulkResultPopup, setBulkResultPopup] = useState<BulkResultPopup | null>(null);

  // Single user temp password / default password result modal
  const [tempPwdResult, setTempPwdResult] = useState<{
    empId: string;
    name?: string;
    tempPassword: string;
    isNewUser?: boolean;
  } | null>(null);
  const [transferModal, setTransferModal] = useState(false);
  const [transferTargetId, setTransferTargetId] = useState('');

  const isSuperAdmin = currentUser.role === 'SUPER_ADMIN';

  const loadUsers = async () => {
    setLoading(true);
    try {
      const list = await apiRequest<PublicUser[]>('/api/users');
      setUsers(list);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load users.', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isSuperAdmin) {
      loadUsers();
    } else {
      setLoading(false);
    }
  }, [isSuperAdmin]);

  const reportingManagers = useMemo(
    () =>
      users.filter(
        (u) => ['TL', 'MANAGER', 'WFM', 'SUPER_ADMIN'].includes(u.role) && u.status === 'ACTIVE',
      ),
    [users],
  );

  const userNameById = useMemo(
    () => new Map(users.map((u) => [u.empId.toUpperCase(), u.name])),
    [users],
  );

  const designatedApprovers = useMemo(
    () => users.filter((u) => u.status === 'ACTIVE' && u.canFinalApprove),
    [users],
  );

  const supportRosterUploaders = useMemo(
    () => users.filter((u) => u.status === 'ACTIVE' && u.canUploadSupportRoster),
    [users],
  );

  const leavePlanApprovers = useMemo(
    () => users.filter((u) => u.status === 'ACTIVE' && u.canApproveLeavePlan),
    [users],
  );

  const approvedLeaveEditors = useMemo(
    () => users.filter((u) => u.status === 'ACTIVE' && u.canModifyApprovedLeave),
    [users],
  );

  const approvedRosterEditors = useMemo(
    () => users.filter((u) => u.status === 'ACTIVE' && u.canEditApprovedRoster),
    [users],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'ALL' && u.role !== roleFilter) return false;
      if (statusFilter !== 'ALL' && u.status !== statusFilter) return false;
      if (approvalFilter === 'APPROVERS' && !u.canFinalApprove) return false;
      if (approvalFilter === 'SUPPORT_UPLOADERS' && !u.canUploadSupportRoster) return false;
      if (approvalFilter === 'LEAVE_APPROVERS' && !u.canApproveLeavePlan) return false;
      if (approvalFilter === 'APPROVED_LEAVE_EDITORS' && !u.canModifyApprovedLeave) return false;
      if (approvalFilter === 'APPROVED_ROSTER_EDITORS' && !u.canEditApprovedRoster) return false;
      if (
        q &&
        !`${u.empId} ${u.name} ${u.email} ${u.team} ${u.designation || ''} ${roleLabel(u.role)}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [users, search, roleFilter, statusFilter, approvalFilter]);

  const openCreate = () => {
    setFormEmpId('');
    setFormName('');
    setFormEmail('');
    setFormRole('AGENT');
    setFormDesignation(defaultDesignationForRole('AGENT'));
    setFormTeam('Alpha Voice');
    setFormTlId('');
    setFormCanFinalApprove(false);
    setFormCanUploadSupportRoster(false);
    setFormSupportRosterTouched(false);
    setFormCanApproveLeavePlan(false);
    setFormLeaveApproveTouched(false);
    setFormCanModifyApprovedLeave(false);
    setFormCanEditApprovedRoster(false);
    setFormEditApprovedRosterTouched(false);
    setEditModal({ mode: 'CREATE' });
  };

  const openEdit = (u: PublicUser) => {
    setFormEmpId(u.empId);
    setFormName(u.name);
    setFormEmail(u.email);
    setFormRole(u.role);
    setFormDesignation(u.designation || defaultDesignationForRole(u.role));
    setFormTeam(u.team);
    setFormTlId(u.tlId);
    setFormCanFinalApprove(Boolean(u.canFinalApprove));
    setFormCanUploadSupportRoster(Boolean(u.canUploadSupportRoster));
    setFormSupportRosterTouched(true);
    setFormCanApproveLeavePlan(Boolean(u.canApproveLeavePlan));
    setFormLeaveApproveTouched(true);
    setFormCanModifyApprovedLeave(Boolean(u.canModifyApprovedLeave));
    setFormCanEditApprovedRoster(Boolean(u.canEditApprovedRoster));
    setFormEditApprovedRosterTouched(true);
    setEditModal({ mode: 'EDIT', user: u });
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editModal) return;
    setBusy(true);
    try {
      if (editModal.mode === 'CREATE') {
        const res = await apiRequest<{ user: PublicUser; tempPassword: string }>('/api/users', {
          method: 'POST',
          body: {
            empId: formEmpId,
            name: formName,
            email: formEmail,
            role: formRole,
            designation: formDesignation.trim() || defaultDesignationForRole(formRole),
            team: formTeam,
            tlId: formTlId,
            canFinalApprove: formCanFinalApprove,
            canUploadSupportRoster: formCanUploadSupportRoster,
            canApproveLeavePlan: formCanApproveLeavePlan,
            canModifyApprovedLeave: formCanModifyApprovedLeave,
            canEditApprovedRoster: formCanEditApprovedRoster,
          },
        });
        setEditModal(null);
        setTempPwdResult({
          empId: res.user.empId,
          name: res.user.name,
          tempPassword: res.tempPassword,
          isNewUser: true,
        });
        onNotify(`Registered ${res.user.name} (${res.user.empId}) with default password.`);
      } else {
        const updated = await apiRequest<PublicUser>(`/api/users/${encodeURIComponent(formEmpId)}`, {
          method: 'PATCH',
          body: {
            name: formName,
            email: formEmail,
            role: formRole,
            designation: formDesignation.trim() || defaultDesignationForRole(formRole),
            team: formTeam,
            tlId: formTlId,
            canFinalApprove: formCanFinalApprove,
            canUploadSupportRoster: formCanUploadSupportRoster,
            canApproveLeavePlan: formCanApproveLeavePlan,
            canModifyApprovedLeave: formCanModifyApprovedLeave,
            canEditApprovedRoster: formCanEditApprovedRoster,
          },
        });
        if (updated.empId.toUpperCase() === currentUser.empId.toUpperCase()) {
          onCurrentUserUpdated?.(updated);
        }
        setEditModal(null);
        onNotify(`Updated user ${formEmpId}.`);
      }
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Save user failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleFinalApproval = async (u: PublicUser) => {
    const nextGrant = !u.canFinalApprove;
    setBusy(true);
    try {
      const updated = await apiRequest<PublicUser>(
        `/api/users/${encodeURIComponent(u.empId)}/final-approval`,
        {
          method: 'PATCH',
          body: { canFinalApprove: nextGrant },
        },
      );
      if (updated.empId.toUpperCase() === currentUser.empId.toUpperCase()) {
        onCurrentUserUpdated?.(updated);
      }
      onNotify(
        nextGrant
          ? `Granted Final Approval access (roster changes & closure) to ${u.name} (${u.empId}).`
          : `Revoked Final Approval access from ${u.name} (${u.empId}).`,
      );
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update Final Approval access.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleSupportRosterAccess = async (u: PublicUser) => {
    const nextGrant = !u.canUploadSupportRoster;
    setBusy(true);
    try {
      const updated = await apiRequest<PublicUser>(
        `/api/users/${encodeURIComponent(u.empId)}/support-roster-access`,
        {
          method: 'PATCH',
          body: { canUploadSupportRoster: nextGrant },
        },
      );
      if (updated.empId.toUpperCase() === currentUser.empId.toUpperCase()) {
        onCurrentUserUpdated?.(updated);
      }
      onNotify(
        nextGrant
          ? `Granted Support Staff Roster upload access (TL, WFM & Managers) to ${u.name} (${u.empId}).`
          : `Revoked Support Staff Roster upload access from ${u.name} (${u.empId}).`,
      );
      await loadUsers();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Failed to update Support Staff Roster upload access.',
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleToggleLeavePlanApproval = async (u: PublicUser) => {
    const nextGrant = !u.canApproveLeavePlan;
    setBusy(true);
    try {
      const updated = await apiRequest<PublicUser>(
        `/api/users/${encodeURIComponent(u.empId)}/leave-approval`,
        {
          method: 'PATCH',
          body: { canApproveLeavePlan: nextGrant },
        },
      );
      if (updated.empId.toUpperCase() === currentUser.empId.toUpperCase()) {
        onCurrentUserUpdated?.(updated);
      }
      onNotify(
        nextGrant
          ? `Granted Plan Your Leave final approval access to ${u.name} (${u.empId}).`
          : `Revoked Plan Your Leave final approval access from ${u.name} (${u.empId}).`,
      );
      await loadUsers();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Failed to update Plan Your Leave approval access.',
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleToggleApprovedLeaveModify = async (u: PublicUser) => {
    const nextGrant = !u.canModifyApprovedLeave;
    setBusy(true);
    try {
      const updated = await apiRequest<PublicUser>(
        `/api/users/${encodeURIComponent(u.empId)}/approved-leave-access`,
        {
          method: 'PATCH',
          body: { canModifyApprovedLeave: nextGrant },
        },
      );
      if (updated.empId.toUpperCase() === currentUser.empId.toUpperCase()) {
        onCurrentUserUpdated?.(updated);
      }
      onNotify(
        nextGrant
          ? `Granted Approved Leave modification & cancellation access to ${u.name} (${u.empId}).`
          : `Revoked Approved Leave modification & cancellation access from ${u.name} (${u.empId}).`,
      );
      await loadUsers();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Failed to update Approved Leave modification access.',
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleToggleApprovedRosterEdit = async (u: PublicUser) => {
    const nextGrant = !u.canEditApprovedRoster;
    setBusy(true);
    try {
      const updated = await apiRequest<PublicUser>(
        `/api/users/${encodeURIComponent(u.empId)}/approved-roster-access`,
        {
          method: 'PATCH',
          body: { canEditApprovedRoster: nextGrant },
        },
      );
      if (updated.empId.toUpperCase() === currentUser.empId.toUpperCase()) {
        onCurrentUserUpdated?.(updated);
      }
      onNotify(
        nextGrant
          ? `Granted Real-Time Approved Roster Edit access to ${u.name} (${u.empId}).`
          : `Revoked Real-Time Approved Roster Edit access from ${u.name} (${u.empId}).`,
      );
      await loadUsers();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Failed to update Real-Time Approved Roster Edit access.',
        true,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleQuickRoleChange = async (u: PublicUser, nextRole: Role) => {
    if (!isSuperAdmin || u.role === 'SUPER_ADMIN' || nextRole === u.role || nextRole === 'SUPER_ADMIN') {
      return;
    }
    setBusy(true);
    try {
      const prevDefault = defaultDesignationForRole(u.role);
      const nextDesignation =
        !u.designation || u.designation === prevDefault
          ? defaultDesignationForRole(nextRole)
          : u.designation;
      await apiRequest<PublicUser>(`/api/users/${encodeURIComponent(u.empId)}`, {
        method: 'PATCH',
        body: {
          role: nextRole,
          designation: nextDesignation,
        },
      });
      onNotify(`Changed ${u.name} (${u.empId}) role from ${roleLabel(u.role)} to ${roleLabel(nextRole)}.`);
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Role change failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleStatus = async (u: PublicUser) => {
    const nextStatus = u.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    setBusy(true);
    try {
      await apiRequest(`/api/users/${encodeURIComponent(u.empId)}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      onNotify(
        nextStatus === 'INACTIVE'
          ? `${u.name} (${u.empId}) marked INACTIVE — login disabled automatically and active sessions signed out.`
          : `${u.name} (${u.empId}) marked ACTIVE — login re-enabled.`,
      );
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Status update failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (u: PublicUser) => {
    setBusy(true);
    try {
      const res = await apiRequest<{ empId: string; tempPassword: string }>(
        `/api/users/${encodeURIComponent(u.empId)}/reset-password`,
        {
          method: 'POST',
          body: { sendEmail: true },
        },
      );
      setTempPwdResult({ empId: res.empId, name: u.name, tempPassword: res.tempPassword, isNewUser: false });
      onNotify(`Password reset for ${u.empId}. Forced password change enabled.`);
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Password reset failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = async (
    file: File | undefined,
    target: 'IMPORT' | 'MODIFY',
  ) => {
    if (!file) return;
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.xlsx')) {
        const mat = await parseXlsxFileToMatrix(file);
        const csvPreview = mat.map((row) => row.join(',')).join('\n');
        if (target === 'IMPORT') {
          setImportMatrix(mat);
          setImportCsv(csvPreview);
          setImportFileName(file.name);
        } else {
          setModifyMatrix(mat);
          setModifyCsv(csvPreview);
          setModifyFileName(file.name);
        }
        onNotify(`Loaded ${Math.max(0, mat.length - 1)} row(s) from ${file.name}.`);
      } else {
        const text = await file.text();
        if (target === 'IMPORT') {
          setImportMatrix(null);
          setImportCsv(text);
          setImportFileName(file.name);
        } else {
          setModifyMatrix(null);
          setModifyCsv(text);
          setModifyFileName(file.name);
        }
        onNotify(`Loaded ${file.name}.`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not read uploaded file.', true);
    }
  };

  const buildBulkRegisterTemplateRows = (): string[][] => [
    ['EmpID', 'Name', 'Email', 'Role', 'Designation', 'Team', 'Reporting_Manager_ID'],
    ['MGR001', 'Priya Sharma', 'priya.sharma@company.com', 'Operations Manager', 'Operations Manager', 'Operations', currentUser.empId],
    ['WFM001', 'Rohan Verma', 'rohan.verma@company.com', 'Workforce Planner', 'WFM Analyst', 'Workforce Management', 'MGR001'],
    ['TL001', 'Ananya Patel', 'ananya.patel@company.com', 'Team Lead', 'Team Leader - Voice', 'Alpha Voice', 'MGR001'],
    ['SUP001', 'Deepak Kulkarni', 'deepak.kulkarni@company.com', 'Support Staff', 'Support Staff', 'Alpha Voice', 'TL001'],
    ['AG001', 'Vikram Rao', 'vikram.rao@company.com', 'Agent', 'Customer Support Executive', 'Alpha Voice', 'TL001'],
    ['OTH001', 'Sonia Kapoor', 'sonia.kapoor@company.com', 'Others', 'View-Only Viewer', 'Quality & Audit', ''],
  ];

  const handleDownloadBulkRegisterCsvTemplate = () => {
    const rows = buildBulkRegisterTemplateRows();
    const csvCell = (v: string) =>
      /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    const csvContent = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\n');
    downloadTextFile('bulk-register-users-template.csv', csvContent);
    onNotify('Downloaded bulk-register-users-template.csv. Replace the sample rows with your staff and upload it back.');
  };

  const handleDownloadBulkRegisterXlsxTemplate = async () => {
    try {
      const userRows = buildBulkRegisterTemplateRows();
      const instructionRows: string[][] = [
        ['Column', 'Required', 'Allowed Values / Format', 'Notes'],
        ['EmpID', 'Yes', 'Unique Employee ID (e.g. EMP101, AG001)', 'Used as sign-in username; must be unique'],
        ['Name', 'Yes', 'Full Name', 'Displayed across rosters, attendance, and leave plans'],
        ['Email', 'Recommended', 'Work email address', 'Also works as sign-in username'],
        ['Role', 'Yes', 'Operations Manager | Workforce Planner | Team Lead | Support Staff | Agent | Others', 'Controls workspace permissions (Support Staff = own + Support Staff + reporting manager agents + Plan Leave; Others = View-Only Agents & TLs)'],
        ['Designation', 'Optional', 'Job title (e.g. Senior Support Executive)', 'Auto-filled from Role if left blank'],
        ['Team', 'Optional', 'Team or Process name (e.g. Alpha Voice)', 'Used for team filters and attendance views'],
        ['Reporting_Manager_ID', 'Optional', 'EmpID of Team Lead or Manager (e.g. TL001)', 'Links agents & support staff to their reporting manager'],
        ['Default Password', 'Auto', 'Welcome@2026', 'Assigned automatically to all newly registered users; opens mandatory password change window on first login'],
      ];
      await downloadXlsxWorkbook('bulk-register-users-template.xlsx', [
        { name: 'Users', rows: userRows, colWidths: [16, 22, 30, 20, 26, 22, 24] },
        { name: 'Instructions', rows: instructionRows, colWidths: [24, 14, 46, 52] },
      ]);
      onNotify('Downloaded bulk-register-users-template.xlsx. Fill the Users tab and upload it back here.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not generate Excel template.', true);
    }
  };

  const handleDownloadCurrentUsersCsv = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ filename: string; csv: string }>('/api/users/export');
      downloadTextFile(res.filename, res.csv);
      onNotify(`Downloaded ${res.filename}. Edit roles, designations, or reporting managers and re-upload.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not export users CSV.', true);
    } finally {
      setBusy(false);
    }
  };

  const openBulkModify = () => {
    const sampleRows = users.slice(0, 3).map((u) =>
      [
        u.empId,
        u.name,
        u.email,
        roleLabel(u.role),
        u.designation || defaultDesignationForRole(u.role),
        u.team,
        u.tlId,
        u.status,
      ].join(','),
    );
    setModifyMatrix(null);
    setModifyFileName('');
    setModifyCsv(
      `EmpID,Name,Email,Role,Designation,Team,Reporting_Manager_ID,Status\n${sampleRows.join('\n')}`,
    );
    setModifyModal(true);
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{
        imported: Array<{
          empId: string;
          name: string;
          role: Role;
          designation: string;
          tempPassword: string;
        }>;
        skipped: string[];
        defaultPassword: string;
      }>('/api/users/import', {
        method: 'POST',
        body: importMatrix ? { matrix: importMatrix } : { csvText: importCsv },
      });
      setImportModal(false);
      setImportMatrix(null);
      setImportFileName('');
      if (res.imported.length > 0) {
        setBulkResultPopup({
          title: 'New Users Added',
          updatedCount: 0,
          unchangedCount: res.skipped.length,
          updatedUsers: [],
          addedUsers: res.imported.map((u) => ({
            empId: u.empId,
            name: u.name,
            role: u.role,
            designation: u.designation,
            defaultPassword: u.tempPassword || res.defaultPassword || 'Welcome@2026',
          })),
          warnings:
            res.skipped.length > 0
              ? [`Skipped ${res.skipped.length} existing EmpID(s): ${res.skipped.join(', ')}`]
              : [],
          defaultPassword: res.defaultPassword || 'Welcome@2026',
        });
      } else {
        onNotify(
          `No new users added${res.skipped.length ? ` (${res.skipped.length} duplicate EmpID skipped)` : ''}.`,
        );
      }
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bulk import failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleBulkModify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{
        updatedCount: number;
        updatedUsers: Array<{ empId: string; name: string; changes: string[] }>;
        addedUsers: AddedUserSummary[];
        unchangedCount: number;
        warnings: string[];
        defaultPasswordForNewUsers: string;
      }>('/api/users/bulk-modify', {
        method: 'POST',
        body: modifyMatrix ? { matrix: modifyMatrix } : { csvText: modifyCsv },
      });

      setModifyModal(false);
      setModifyMatrix(null);
      setModifyFileName('');

      if (res.addedUsers.length > 0 || res.warnings.length > 0 || res.updatedCount > 0) {
        setBulkResultPopup({
          title: res.addedUsers.length > 0 ? 'New Users Added & Records Updated' : 'Bulk User Modification Complete',
          updatedCount: res.updatedCount,
          unchangedCount: res.unchangedCount,
          updatedUsers: res.updatedUsers,
          addedUsers: res.addedUsers,
          warnings: res.warnings,
          defaultPassword: res.defaultPasswordForNewUsers || 'Welcome@2026',
        });
      } else {
        onNotify('Bulk modify completed: no changes detected in uploaded rows.');
      }

      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bulk modify failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const handleTransferSuperAdmin = async () => {
    if (!transferTargetId) return;
    setBusy(true);
    try {
      await apiRequest('/api/users/transfer-super-admin', {
        method: 'POST',
        body: { targetEmpId: transferTargetId },
      });
      setTransferModal(false);
      onNotify(`Transferred Super Admin role to ${transferTargetId}. Your role is now Operations Manager.`);
      onSuperAdminTransferred();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Transfer failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const activeNonSa = users.filter((u) => u.status === 'ACTIVE' && u.role !== 'SUPER_ADMIN');

  if (!isSuperAdmin) {
    return (
      <div className="surface-3d rounded-2xl p-8 text-center space-y-1.5">
        <h2 className="text-sm font-bold text-slate-900">Super Admin Access Required</h2>
        <p className="text-xs text-slate-500">
          User registration and the user directory are restricted to Super Admin accounts only.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="surface-3d rounded-2xl p-4 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, EmpID, designation, team..."
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300/80 rounded-xl bg-white shadow-xs min-h-[44px] sm:min-h-[38px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2">
            <select
              aria-label="Filter by login role"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white shadow-xs min-h-[44px] sm:min-h-[38px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="ALL">All Login Roles</option>
              <option value="SUPER_ADMIN">Super Admin</option>
              <option value="MANAGER">Operations Manager</option>
              <option value="WFM">Workforce Planner</option>
              <option value="TL">Team Lead</option>
              <option value="SUPPORT_STAFF">Support Staff</option>
              <option value="AGENT">Agent</option>
              <option value="OTHERS">Others (View-Only)</option>
            </select>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white shadow-xs min-h-[44px] sm:min-h-[38px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>

            <select
              aria-label="Filter by special access"
              value={approvalFilter}
              onChange={(e) =>
                setApprovalFilter(
                  e.target.value as
                    | 'ALL'
                    | 'APPROVERS'
                    | 'SUPPORT_UPLOADERS'
                    | 'LEAVE_APPROVERS'
                    | 'APPROVED_LEAVE_EDITORS'
                    | 'APPROVED_ROSTER_EDITORS',
                )
              }
              className="col-span-2 sm:col-span-1 px-3 py-2 text-xs font-medium border border-slate-300/80 rounded-xl bg-white shadow-xs min-h-[44px] sm:min-h-[38px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="ALL">All Access Levels</option>
              <option value="APPROVERS">Final Approvers ({designatedApprovers.length})</option>
              <option value="SUPPORT_UPLOADERS">
                Support Roster Upload ({supportRosterUploaders.length})
              </option>
              <option value="LEAVE_APPROVERS">
                Leave Plan Approvers ({leavePlanApprovers.length})
              </option>
              <option value="APPROVED_LEAVE_EDITORS">
                Approved Leave Editors ({approvedLeaveEditors.length})
              </option>
              <option value="APPROVED_ROSTER_EDITORS">
                Real-Time Roster Editors ({approvedRosterEditors.length})
              </option>
            </select>
          </div>
        </div>

        {isSuperAdmin ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setTransferTargetId(activeNonSa[0]?.empId || '');
                setTransferModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              Transfer Super Admin
            </button>
            <button
              type="button"
              onClick={openBulkModify}
              className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-700" />
              Bulk Modify Users
            </button>
            <button
              type="button"
              onClick={() => setImportModal(true)}
              className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Upload className="w-3.5 h-3.5 text-slate-500" />
              Bulk Register
            </button>
            <button
              type="button"
              onClick={openCreate}
              className="btn-3d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Plus className="w-3.5 h-3.5" />
              Register User
            </button>
          </div>
        ) : (
          <span className="text-xs font-medium text-slate-500">
            View-only directory · {roleLabel(currentUser.role)}
          </span>
        )}
      </div>

      {/* Super Admin Delegated Permissions Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        <section className="surface-3d rounded-2xl p-4 sm:px-5 border border-slate-200/90 bg-slate-50/85">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-white border border-slate-300/80 flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                <ShieldCheck className="w-4 h-4 text-teal-700" />
              </div>
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-bold text-slate-900">
                  Designated Final Approvers ({designatedApprovers.length})
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Assigned per user by Super Admin for roster change approvals and final roster closure.
                </p>
                <div className="text-xs text-slate-700 pt-0.5 break-words">
                  {designatedApprovers.length > 0 ? (
                    <span>
                      <span className="font-semibold text-slate-800">Active: </span>
                      {designatedApprovers.map((a) => `${a.name} (${a.empId})`).join(', ')}
                    </span>
                  ) : (
                    <span className="text-amber-800 font-medium">
                      No active user currently holds Final Approval access.
                    </span>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setApprovalFilter((prev) => (prev === 'APPROVERS' ? 'ALL' : 'APPROVERS'))}
              className="btn-3d-secondary px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[38px]"
            >
              {approvalFilter === 'APPROVERS' ? 'Show All' : `Filter (${designatedApprovers.length})`}
            </button>
          </div>
        </section>

        <section className="surface-3d rounded-2xl p-4 sm:px-5 border border-slate-200/90 bg-slate-50/85">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-white border border-slate-300/80 flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                <Briefcase className="w-4 h-4 text-indigo-700" />
              </div>
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-bold text-slate-900">
                  Support Staff Roster Uploaders ({supportRosterUploaders.length})
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Default for Super Admin &amp; Managers; Super Admin can grant or revoke per user login for Team
                  Leaders, WFM &amp; Managers rosters.
                </p>
                <div className="text-xs text-slate-700 pt-0.5 break-words">
                  {supportRosterUploaders.length > 0 ? (
                    <span>
                      <span className="font-semibold text-slate-800">Active: </span>
                      {supportRosterUploaders.map((u) => `${u.name} (${u.empId})`).join(', ')}
                    </span>
                  ) : (
                    <span className="text-amber-800 font-medium">
                      No active user currently holds Support Staff Roster upload access.
                    </span>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                setApprovalFilter((prev) => (prev === 'SUPPORT_UPLOADERS' ? 'ALL' : 'SUPPORT_UPLOADERS'))
              }
              className="btn-3d-secondary px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[38px]"
            >
              {approvalFilter === 'SUPPORT_UPLOADERS'
                ? 'Show All'
                : `Filter (${supportRosterUploaders.length})`}
            </button>
          </div>
        </section>

        <section className="surface-3d rounded-2xl p-4 sm:px-5 border border-slate-200/90 bg-slate-50/85">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-white border border-slate-300/80 flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                <CalendarCheck2 className="w-4 h-4 text-emerald-700" />
              </div>
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-bold text-slate-900">
                  Plan Your Leave Approvers ({leavePlanApprovers.length})
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Default for Super Admin &amp; Managers; Super Admin decides per user login who gives final approval
                  on Week + 2 planned leave requests.
                </p>
                <div className="text-xs text-slate-700 pt-0.5 break-words">
                  {leavePlanApprovers.length > 0 ? (
                    <span>
                      <span className="font-semibold text-slate-800">Active: </span>
                      {leavePlanApprovers.map((u) => `${u.name} (${u.empId})`).join(', ')}
                    </span>
                  ) : (
                    <span className="text-amber-800 font-medium">
                      No active user currently holds Plan Your Leave final approval access.
                    </span>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                setApprovalFilter((prev) => (prev === 'LEAVE_APPROVERS' ? 'ALL' : 'LEAVE_APPROVERS'))
              }
              className="btn-3d-secondary px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[38px]"
            >
              {approvalFilter === 'LEAVE_APPROVERS'
                ? 'Show All'
                : `Filter (${leavePlanApprovers.length})`}
            </button>
          </div>
        </section>

        <section className="surface-3d rounded-2xl p-4 sm:px-5 border border-slate-200/90 bg-slate-50/85">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-white border border-slate-300/80 flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                <Edit3 className="w-4 h-4 text-rose-700" />
              </div>
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-bold text-slate-900">
                  Approved Leave Editors ({approvedLeaveEditors.length})
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Super Admin decides which user logins can modify or withdraw/cancel leaves once already approved.
                </p>
                <div className="text-xs text-slate-700 pt-0.5 break-words">
                  {approvedLeaveEditors.length > 0 ? (
                    <span>
                      <span className="font-semibold text-slate-800">Active: </span>
                      {approvedLeaveEditors.map((u) => `${u.name} (${u.empId})`).join(', ')}
                    </span>
                  ) : (
                    <span className="text-amber-800 font-medium">
                      Only Super Admin currently holds Approved Leave change access.
                    </span>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                setApprovalFilter((prev) =>
                  prev === 'APPROVED_LEAVE_EDITORS' ? 'ALL' : 'APPROVED_LEAVE_EDITORS',
                )
              }
              className="btn-3d-secondary px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[38px]"
            >
              {approvalFilter === 'APPROVED_LEAVE_EDITORS'
                ? 'Show All'
                : `Filter (${approvedLeaveEditors.length})`}
            </button>
          </div>
        </section>

        <section className="surface-3d rounded-2xl p-4 sm:px-5 border border-slate-200/90 bg-slate-50/85 lg:col-span-2">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-white border border-slate-300/80 flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                <ArrowLeftRight className="w-4 h-4 text-sky-700" />
              </div>
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-bold text-slate-900">
                  Real-Time Approved Roster Editors ({approvedRosterEditors.length})
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Super Admin always has real-time shift update &amp; swap access on approved rosters and can grant or
                  revoke this right for any other active user login.
                </p>
                <div className="text-xs text-slate-700 pt-0.5 break-words">
                  {approvedRosterEditors.length > 0 ? (
                    <span>
                      <span className="font-semibold text-slate-800">Active: </span>
                      {approvedRosterEditors.map((u) => `${u.name} (${u.empId})`).join(', ')}
                    </span>
                  ) : (
                    <span className="text-amber-800 font-medium">
                      Only Super Admin currently holds Real-Time Approved Roster Edit access.
                    </span>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                setApprovalFilter((prev) =>
                  prev === 'APPROVED_ROSTER_EDITORS' ? 'ALL' : 'APPROVED_ROSTER_EDITORS',
                )
              }
              className="btn-3d-secondary px-3 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[38px]"
            >
              {approvalFilter === 'APPROVED_ROSTER_EDITORS'
                ? 'Show All'
                : `Filter (${approvedRosterEditors.length})`}
            </button>
          </div>
        </section>
      </div>

      {/* Directory List / Table */}
      <div className="surface-3d rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500">Loading staff directory...</div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">No users match the current search or filters.</div>
        ) : (
          <>
            {/* Mobile & Tablet Stacked Cards */}
            <div className="lg:hidden divide-y divide-slate-100">
              {filtered.map((u) => {
                const mgrName = u.tlId ? userNameById.get(u.tlId.toUpperCase()) : '';
                return (
                  <div key={u.empId} className="p-4 space-y-2.5 bg-white">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-bold text-slate-900 truncate">{u.name}</div>
                        <div className="text-xs font-medium text-slate-700 truncate">
                          {u.designation || defaultDesignationForRole(u.role)}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 mt-0.5 break-all">
                          {u.empId} · <span className="font-sans text-indigo-700 font-semibold">{roleLabel(u.role)}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 truncate mt-0.5">{u.email || '—'}</div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className={`font-mono text-[11px] font-bold ${statusTextColor(u.status)}`}>{u.status}</div>
                        {u.status !== 'ACTIVE' ? (
                          <div className="text-[10px] font-medium text-rose-700 mt-0.5">Login disabled</div>
                        ) : (
                          u.mustChangePwd && (
                            <div className="text-[10px] font-semibold text-amber-700 mt-0.5">Pwd change pending</div>
                          )
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 bg-slate-50 rounded-xl px-3 py-2 border border-slate-200/70">
                      <span>
                        Team: <strong className="text-slate-800">{u.team || '—'}</strong>
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>
                        Reports To:{' '}
                        <strong className="text-slate-800">
                          {u.tlId ? `${mgrName ? `${mgrName} (${u.tlId})` : u.tlId}` : '—'}
                        </strong>
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>
                        Final Approval:{' '}
                        <strong className={u.canFinalApprove ? 'text-teal-700' : 'text-slate-500'}>
                          {u.canFinalApprove ? 'Granted' : 'No'}
                        </strong>
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>
                        Support Roster Upload:{' '}
                        <strong className={u.canUploadSupportRoster ? 'text-indigo-700' : 'text-slate-500'}>
                          {u.canUploadSupportRoster ? 'Granted' : 'No'}
                        </strong>
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>
                        Leave Plan Approval:{' '}
                        <strong className={u.canApproveLeavePlan ? 'text-emerald-700' : 'text-slate-500'}>
                          {u.canApproveLeavePlan ? 'Granted' : 'No'}
                        </strong>
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>
                        Approved Leave Changes:{' '}
                        <strong className={u.canModifyApprovedLeave ? 'text-rose-700' : 'text-slate-500'}>
                          {u.canModifyApprovedLeave ? 'Granted' : 'No'}
                        </strong>
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>
                        Real-Time Roster Edit:{' '}
                        <strong className={u.canEditApprovedRoster ? 'text-sky-700' : 'text-slate-500'}>
                          {u.canEditApprovedRoster ? 'Granted' : 'No'}
                        </strong>
                      </span>
                    </div>

                    {isSuperAdmin && (
                      <div className="space-y-2 pt-1">
                        {u.role !== 'SUPER_ADMIN' && (
                          <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-xl px-3 py-2">
                            <span className="text-[11px] font-semibold text-slate-600">Change Role</span>
                            <select
                              aria-label={`Change role for ${u.name}`}
                              value={u.role}
                              disabled={busy}
                              onChange={(e) => handleQuickRoleChange(u, e.target.value as Role)}
                              className="px-2.5 py-1.5 text-xs font-semibold text-indigo-800 border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                              <option value="MANAGER">Operations Manager</option>
                              <option value="WFM">Workforce Planner</option>
                              <option value="TL">Team Lead</option>
                              <option value="SUPPORT_STAFF">Support Staff</option>
                              <option value="AGENT">Agent</option>
                              <option value="OTHERS">Others (View-Only)</option>
                            </select>
                          </div>
                        )}
                        {u.role === 'OTHERS' ? (
                          <div className="w-full py-2 px-3 text-xs font-medium rounded-xl border border-sky-200 bg-sky-50/70 text-sky-900">
                            View-Only Account — Agents &amp; TLs Roster and Marked Attendance only (no write rights).
                          </div>
                        ) : u.status === 'ACTIVE' && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleFinalApproval(u)}
                              className={`w-full py-2 px-3 text-xs font-semibold rounded-xl border min-h-[40px] ${
                                u.canFinalApprove
                                  ? 'text-teal-800 bg-teal-50 border-teal-300 hover:bg-teal-100'
                                  : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {u.canFinalApprove ? 'Revoke Final Approval' : 'Grant Final Approval'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleSupportRosterAccess(u)}
                              className={`w-full py-2 px-3 text-xs font-semibold rounded-xl border min-h-[40px] ${
                                u.canUploadSupportRoster
                                  ? 'text-indigo-800 bg-indigo-50 border-indigo-300 hover:bg-indigo-100'
                                  : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {u.canUploadSupportRoster
                                ? 'Revoke Support Roster'
                                : 'Grant Support Roster'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleLeavePlanApproval(u)}
                              className={`w-full py-2 px-3 text-xs font-semibold rounded-xl border min-h-[40px] ${
                                u.canApproveLeavePlan
                                  ? 'text-emerald-800 bg-emerald-50 border-emerald-300 hover:bg-emerald-100'
                                  : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {u.canApproveLeavePlan
                                ? 'Revoke Leave Approval'
                                : 'Grant Leave Approval'}
                            </button>
                            {u.role === 'SUPER_ADMIN' ? (
                              <div className="w-full py-2 px-3 text-xs font-semibold rounded-xl border border-rose-200 bg-rose-50/70 text-rose-800 flex items-center justify-center min-h-[40px]">
                                Approved Leave Edit · Always On
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleToggleApprovedLeaveModify(u)}
                                className={`w-full py-2 px-3 text-xs font-semibold rounded-xl border min-h-[40px] ${
                                  u.canModifyApprovedLeave
                                    ? 'text-rose-800 bg-rose-50 border-rose-300 hover:bg-rose-100'
                                    : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
                                }`}
                              >
                                {u.canModifyApprovedLeave
                                  ? 'Revoke Approved Leave Edit'
                                  : 'Grant Approved Leave Edit'}
                              </button>
                            )}
                            {u.role === 'SUPER_ADMIN' ? (
                              <div className="w-full sm:col-span-2 py-2 px-3 text-xs font-semibold rounded-xl border border-sky-200 bg-sky-50/70 text-sky-800 flex items-center justify-center min-h-[40px]">
                                Real-Time Roster Edit · Always On
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleToggleApprovedRosterEdit(u)}
                                className={`w-full sm:col-span-2 py-2 px-3 text-xs font-semibold rounded-xl border min-h-[40px] ${
                                  u.canEditApprovedRoster
                                    ? 'text-sky-800 bg-sky-50 border-sky-300 hover:bg-sky-100'
                                    : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
                                }`}
                              >
                                {u.canEditApprovedRoster
                                  ? 'Revoke Real-Time Roster Edit'
                                  : 'Grant Real-Time Roster Edit'}
                              </button>
                            )}
                          </div>
                        )}
                        <div className="grid grid-cols-3 gap-2">
                          <button
                            type="button"
                            onClick={() => openEdit(u)}
                            className="btn-3d-secondary py-2 text-xs font-semibold text-indigo-700 rounded-xl min-h-[40px]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={busy || u.status !== 'ACTIVE'}
                            title={
                              u.status !== 'ACTIVE'
                                ? 'Login is automatically disabled for inactive employees. Reactivate first to reset password.'
                                : 'Generate a temporary password'
                            }
                            onClick={() => handleResetPassword(u)}
                            className="btn-3d-secondary py-2 text-xs font-semibold text-slate-700 rounded-xl min-h-[40px] disabled:opacity-45 disabled:cursor-not-allowed"
                          >
                            Reset Pwd
                          </button>
                          {u.role !== 'SUPER_ADMIN' ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleStatus(u)}
                              className={`py-2 text-xs font-semibold rounded-xl border min-h-[40px] ${
                                u.status === 'ACTIVE'
                                  ? 'text-rose-700 bg-rose-50 border-rose-200 hover:bg-rose-100'
                                  : 'text-teal-700 bg-teal-50 border-teal-200 hover:bg-teal-100'
                              }`}
                            >
                              {u.status === 'ACTIVE' ? 'Deactivate' : 'Reactivate'}
                            </button>
                          ) : (
                            <div className="flex items-center justify-center text-[11px] font-mono text-slate-400">
                              Protected
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden lg:block overflow-x-auto roster-scroll bg-white">
              <table className="w-full min-w-[1620px] text-left text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-semibold">EmpID</th>
                    <th className="px-4 py-3 font-semibold">Name &amp; Email</th>
                    <th className="px-4 py-3 font-semibold">Login Role</th>
                    <th className="px-4 py-3 font-semibold">Designation</th>
                    <th className="px-4 py-3 font-semibold">Team</th>
                    <th className="px-4 py-3 font-semibold">Reporting Manager</th>
                    <th className="px-4 py-3 font-semibold">Final Approval</th>
                    <th className="px-4 py-3 font-semibold">Support Roster Upload</th>
                    <th className="px-4 py-3 font-semibold">Leave Plan Approval</th>
                    <th className="px-4 py-3 font-semibold">Approved Leave Changes</th>
                    <th className="px-4 py-3 font-semibold">Real-Time Roster Edit</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    {isSuperAdmin && <th className="px-4 py-3 font-semibold text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((u) => {
                    const mgrName = u.tlId ? userNameById.get(u.tlId.toUpperCase()) : '';
                    return (
                      <tr key={u.empId} className="hover:bg-indigo-50/35 transition-colors">
                        <td className="px-4 py-3.5 font-mono font-bold text-slate-900 max-w-[180px] truncate" title={u.empId}>
                          {u.empId}
                        </td>
                        <td className="px-4 py-3.5 max-w-[220px]">
                          <div className="font-semibold text-slate-900 truncate">{u.name}</div>
                          <div className="text-[11px] text-slate-500 truncate" title={u.email || ''}>
                            {u.email || '—'}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 font-semibold text-indigo-800 whitespace-nowrap">
                          {isSuperAdmin && u.role !== 'SUPER_ADMIN' ? (
                            <select
                              aria-label={`Change role for ${u.name}`}
                              value={u.role}
                              disabled={busy}
                              onChange={(e) => handleQuickRoleChange(u, e.target.value as Role)}
                              className="px-2.5 py-1 text-xs font-semibold text-indigo-800 border border-slate-300/90 rounded-lg bg-white hover:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                              <option value="MANAGER">Operations Manager</option>
                              <option value="WFM">Workforce Planner</option>
                              <option value="TL">Team Lead</option>
                              <option value="SUPPORT_STAFF">Support Staff</option>
                              <option value="AGENT">Agent</option>
                              <option value="OTHERS">Others (View-Only)</option>
                            </select>
                          ) : (
                            roleLabel(u.role)
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-slate-800 font-medium">
                          {u.designation || defaultDesignationForRole(u.role)}
                        </td>
                        <td className="px-4 py-3.5 text-slate-700">{u.team || '—'}</td>
                        <td className="px-4 py-3.5 text-slate-600">
                          {u.tlId ? (
                            <div>
                              <span className="font-mono font-semibold text-slate-800">{u.tlId}</span>
                              {mgrName && <div className="text-[11px] text-slate-500">{mgrName}</div>}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          {u.role === 'OTHERS' ? (
                            <span className="text-[11px] font-medium text-slate-400">View-Only</span>
                          ) : isSuperAdmin ? (
                            u.status === 'ACTIVE' ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleToggleFinalApproval(u)}
                                title={
                                  u.canFinalApprove
                                    ? 'Click to revoke Final Approval access'
                                    : 'Click to grant Final Approval access for roster changes and closure'
                                }
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                                  u.canFinalApprove
                                    ? 'bg-teal-50 border-teal-300 text-teal-800 hover:bg-teal-100'
                                    : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                <ShieldCheck
                                  className={`w-3.5 h-3.5 ${u.canFinalApprove ? 'text-teal-700' : 'text-slate-400'}`}
                                />
                                {u.canFinalApprove ? 'Granted · Revoke' : 'Grant Access'}
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">Inactive</span>
                            )
                          ) : (
                            <span
                              className={`text-xs font-semibold ${
                                u.canFinalApprove ? 'text-teal-700' : 'text-slate-400'
                              }`}
                            >
                              {u.canFinalApprove ? 'Final Approver' : '—'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          {u.role === 'OTHERS' ? (
                            <span className="text-[11px] font-medium text-slate-400">View-Only</span>
                          ) : isSuperAdmin ? (
                            u.status === 'ACTIVE' ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleToggleSupportRosterAccess(u)}
                                title={
                                  u.canUploadSupportRoster
                                    ? 'Click to revoke Support Staff (TL, WFM & Managers) roster upload access'
                                    : 'Click to grant Support Staff (TL, WFM & Managers) roster upload access'
                                }
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                                  u.canUploadSupportRoster
                                    ? 'bg-indigo-50 border-indigo-300 text-indigo-800 hover:bg-indigo-100'
                                    : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                <Briefcase
                                  className={`w-3.5 h-3.5 ${
                                    u.canUploadSupportRoster ? 'text-indigo-700' : 'text-slate-400'
                                  }`}
                                />
                                {u.canUploadSupportRoster ? 'Granted · Revoke' : 'Grant Access'}
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">Inactive</span>
                            )
                          ) : (
                            <span
                              className={`text-xs font-semibold ${
                                u.canUploadSupportRoster ? 'text-indigo-700' : 'text-slate-400'
                              }`}
                            >
                              {u.canUploadSupportRoster ? 'Allowed' : '—'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          {u.role === 'OTHERS' ? (
                            <span className="text-[11px] font-medium text-slate-400">View-Only</span>
                          ) : isSuperAdmin ? (
                            u.status === 'ACTIVE' ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleToggleLeavePlanApproval(u)}
                                title={
                                  u.canApproveLeavePlan
                                    ? 'Click to revoke Plan Your Leave final approval access'
                                    : 'Click to grant Plan Your Leave final approval access'
                                }
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                                  u.canApproveLeavePlan
                                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                                    : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                <CalendarCheck2
                                  className={`w-3.5 h-3.5 ${
                                    u.canApproveLeavePlan ? 'text-emerald-700' : 'text-slate-400'
                                  }`}
                                />
                                {u.canApproveLeavePlan ? 'Granted · Revoke' : 'Grant Access'}
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">Inactive</span>
                            )
                          ) : (
                            <span
                              className={`text-xs font-semibold ${
                                u.canApproveLeavePlan ? 'text-emerald-700' : 'text-slate-400'
                              }`}
                            >
                              {u.canApproveLeavePlan ? 'Approver' : '—'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          {u.role === 'OTHERS' ? (
                            <span className="text-[11px] font-medium text-slate-400">View-Only</span>
                          ) : isSuperAdmin ? (
                            u.role === 'SUPER_ADMIN' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border bg-rose-50/70 border-rose-200 text-rose-800 text-[11px] font-semibold">
                                <Edit3 className="w-3.5 h-3.5 text-rose-700" />
                                Always Enabled
                              </span>
                            ) : u.status === 'ACTIVE' ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleToggleApprovedLeaveModify(u)}
                                title={
                                  u.canModifyApprovedLeave
                                    ? 'Click to revoke access to modify/cancel approved leaves'
                                    : 'Click to grant access to modify/cancel approved leaves'
                                }
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                                  u.canModifyApprovedLeave
                                    ? 'bg-rose-50 border-rose-300 text-rose-800 hover:bg-rose-100'
                                    : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                <Edit3
                                  className={`w-3.5 h-3.5 ${
                                    u.canModifyApprovedLeave ? 'text-rose-700' : 'text-slate-400'
                                  }`}
                                />
                                {u.canModifyApprovedLeave ? 'Granted · Revoke' : 'Grant Access'}
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">Inactive</span>
                            )
                          ) : (
                            <span
                              className={`text-xs font-semibold ${
                                u.canModifyApprovedLeave ? 'text-rose-700' : 'text-slate-400'
                              }`}
                            >
                              {u.canModifyApprovedLeave ? 'Allowed' : '—'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          {u.role === 'OTHERS' ? (
                            <span className="text-[11px] font-medium text-slate-400">View-Only</span>
                          ) : isSuperAdmin ? (
                            u.role === 'SUPER_ADMIN' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border bg-sky-50/70 border-sky-200 text-sky-800 text-[11px] font-semibold">
                                <ArrowLeftRight className="w-3.5 h-3.5 text-sky-700" />
                                Always Enabled
                              </span>
                            ) : u.status === 'ACTIVE' ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleToggleApprovedRosterEdit(u)}
                                title={
                                  u.canEditApprovedRoster
                                    ? 'Click to revoke real-time approved roster shift update & swap access'
                                    : 'Click to grant real-time approved roster shift update & swap access'
                                }
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                                  u.canEditApprovedRoster
                                    ? 'bg-sky-50 border-sky-300 text-sky-800 hover:bg-sky-100'
                                    : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                <ArrowLeftRight
                                  className={`w-3.5 h-3.5 ${
                                    u.canEditApprovedRoster ? 'text-sky-700' : 'text-slate-400'
                                  }`}
                                />
                                {u.canEditApprovedRoster ? 'Granted · Revoke' : 'Grant Access'}
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">Inactive</span>
                            )
                          ) : (
                            <span
                              className={`text-xs font-semibold ${
                                u.canEditApprovedRoster ? 'text-sky-700' : 'text-slate-400'
                              }`}
                            >
                              {u.canEditApprovedRoster ? 'Allowed' : '—'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5">
                          <span className={`font-mono font-bold ${statusTextColor(u.status)}`}>{u.status}</span>
                          {u.status !== 'ACTIVE' ? (
                            <div className="text-[11px] text-rose-700 font-medium">Login disabled</div>
                          ) : (
                            u.mustChangePwd && (
                              <div className="text-[11px] text-amber-700 font-medium">Must change pwd</div>
                            )
                          )}
                        </td>
                        {isSuperAdmin && (
                          <td className="px-4 py-3.5 text-right whitespace-nowrap space-x-3">
                            <button
                              type="button"
                              onClick={() => openEdit(u)}
                              className="text-indigo-700 hover:underline font-semibold"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={busy || u.status !== 'ACTIVE'}
                              title={
                                u.status !== 'ACTIVE'
                                  ? 'Login is automatically disabled for inactive employees. Reactivate first to reset password.'
                                  : 'Generate a temporary password'
                              }
                              onClick={() => handleResetPassword(u)}
                              className="text-slate-700 hover:underline font-medium disabled:opacity-40 disabled:cursor-not-allowed disabled:no-underline"
                            >
                              Reset Pwd
                            </button>
                            {u.role !== 'SUPER_ADMIN' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleToggleStatus(u)}
                                className={
                                  u.status === 'ACTIVE'
                                    ? 'text-rose-700 hover:underline font-semibold'
                                    : 'text-teal-700 hover:underline font-semibold'
                                }
                              >
                                {u.status === 'ACTIVE' ? 'Deactivate' : 'Reactivate'}
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Register / Edit User Modal */}
      {editModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between bg-slate-100/80">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {editModal.mode === 'CREATE' ? 'Register New User' : `Edit ${formEmpId}`}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Capture Login Role (access level) and separate Designation
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditModal(null)}
                aria-label="Close modal"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveUser} className="p-5 space-y-3.5 overflow-y-auto bg-white">
              {editModal.mode === 'CREATE' && (
                <div className="p-3 rounded-xl bg-slate-100/90 border border-slate-200 text-xs text-slate-700">
                  Default password for new users is set to{' '}
                  <span className="font-mono font-bold text-slate-900">Welcome@2026</span>. On first login, the user
                  will be required to change it before using the desk.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="uEmpId" className="block text-xs font-semibold text-slate-700 mb-1">
                    Employee ID
                  </label>
                  <input
                    id="uEmpId"
                    type="text"
                    value={formEmpId}
                    disabled={editModal.mode === 'EDIT'}
                    onChange={(e) => setFormEmpId(e.target.value)}
                    required
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl disabled:bg-slate-100 min-h-[42px]"
                  />
                </div>
                <div>
                  <label htmlFor="uRole" className="block text-xs font-semibold text-slate-700 mb-1">
                    Login Role (Access Level)
                  </label>
                  <select
                    id="uRole"
                    value={formRole}
                    disabled={editModal.user?.role === 'SUPER_ADMIN'}
                    onChange={(e) => {
                      const nextRole = e.target.value as Role;
                      const prevDefault = defaultDesignationForRole(formRole);
                      setFormRole(nextRole);
                      if (!formDesignation.trim() || formDesignation === prevDefault) {
                        setFormDesignation(defaultDesignationForRole(nextRole));
                      }
                      if (nextRole === 'OTHERS') {
                        setFormCanFinalApprove(false);
                        setFormCanUploadSupportRoster(false);
                        setFormCanApproveLeavePlan(false);
                        setFormCanModifyApprovedLeave(false);
                        setFormCanEditApprovedRoster(false);
                        return;
                      }
                      if (editModal.mode === 'CREATE' && !formSupportRosterTouched) {
                        setFormCanUploadSupportRoster(nextRole === 'MANAGER' || nextRole === 'SUPER_ADMIN');
                      }
                      if (editModal.mode === 'CREATE' && !formLeaveApproveTouched) {
                        setFormCanApproveLeavePlan(nextRole === 'MANAGER' || nextRole === 'SUPER_ADMIN');
                      }
                      if (editModal.mode === 'CREATE' && !formEditApprovedRosterTouched) {
                        setFormCanEditApprovedRoster(nextRole === 'MANAGER' || nextRole === 'SUPER_ADMIN');
                      }
                    }}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white disabled:bg-slate-100 min-h-[42px]"
                  >
                    {editModal.user?.role === 'SUPER_ADMIN' && (
                      <option value="SUPER_ADMIN">Super Admin</option>
                    )}
                    <option value="MANAGER">Operations Manager</option>
                    <option value="WFM">Workforce Planner</option>
                    <option value="TL">Team Lead</option>
                    <option value="SUPPORT_STAFF">Support Staff</option>
                    <option value="AGENT">Agent</option>
                    <option value="OTHERS">Others (View-Only)</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="uDesignation" className="block text-xs font-semibold text-slate-700 mb-1">
                  Designation (Profile Title)
                </label>
                <input
                  id="uDesignation"
                  type="text"
                  maxLength={80}
                  value={formDesignation}
                  onChange={(e) => setFormDesignation(e.target.value)}
                  placeholder="e.g. Senior Operations Manager, Assistant Manager - WFM, Senior Team Lead"
                  required
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl min-h-[42px]"
                />
              </div>

              <div>
                <label htmlFor="uName" className="block text-xs font-semibold text-slate-700 mb-1">
                  Full Name
                </label>
                <input
                  id="uName"
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl min-h-[42px]"
                />
              </div>

              <div>
                <label htmlFor="uEmail" className="block text-xs font-semibold text-slate-700 mb-1">
                  Email
                </label>
                <input
                  id="uEmail"
                  type="email"
                  value={formEmail}
                  onChange={(e) => setFormEmail(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl min-h-[42px]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="uTeam" className="block text-xs font-semibold text-slate-700 mb-1">
                    Team / Department
                  </label>
                  <input
                    id="uTeam"
                    type="text"
                    value={formTeam}
                    onChange={(e) => setFormTeam(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl min-h-[42px]"
                  />
                </div>
                <div>
                  <label htmlFor="uTl" className="block text-xs font-semibold text-slate-700 mb-1">
                    Reporting Manager
                  </label>
                  <select
                    id="uTl"
                    value={formTlId}
                    onChange={(e) => setFormTlId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white min-h-[42px]"
                  >
                    <option value="">None</option>
                    {reportingManagers.map((mgr) => (
                      <option key={mgr.empId} value={mgr.empId}>
                        {mgr.name} ({mgr.empId} · {roleLabel(mgr.role)})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {formRole === 'OTHERS' ? (
                <div className="p-3.5 rounded-xl bg-sky-50/80 border border-sky-200 text-xs text-sky-900 leading-relaxed">
                  <strong className="font-semibold">View-Only Role (Others):</strong> Can only view the roster and
                  marked attendance status for Agents and Team Leads, with search by Name, Shift, and Reporting TL. No
                  editing, approval, or export permissions can be granted to this role.
                </div>
              ) : (
                <>
                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200/90 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formCanFinalApprove}
                      onChange={(e) => setFormCanFinalApprove(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700 shrink-0"
                    />
                    <div className="text-xs">
                      <div className="font-semibold text-slate-900">
                        Grant Final Approval Access (Roster Changes &amp; Closure)
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Allows this specific user to approve/reject roster change requests and give final approval to close
                        rosters, independent of login role.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200/90 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formCanUploadSupportRoster}
                      onChange={(e) => {
                        setFormSupportRosterTouched(true);
                        setFormCanUploadSupportRoster(e.target.checked);
                      }}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-700 shrink-0"
                    />
                    <div className="text-xs">
                      <div className="font-semibold text-slate-900">
                        Grant Support Staff Roster Upload Access (Team Leaders, WFM &amp; Managers)
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Enabled by default for Super Admin and Managers. Super Admin can grant or revoke this access for any
                        user login at any time.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200/90 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formCanApproveLeavePlan}
                      onChange={(e) => {
                        setFormLeaveApproveTouched(true);
                        setFormCanApproveLeavePlan(e.target.checked);
                      }}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-700 shrink-0"
                    />
                    <div className="text-xs">
                      <div className="font-semibold text-slate-900">
                        Grant Plan Your Leave Approval Access (Week + 2 Final Approval)
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Enabled by default for Super Admin and Managers. Super Admin decides per user login who can grant
                        final approval on planned leave requests after TL review.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200/90 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editModal.user?.role === 'SUPER_ADMIN' ? true : formCanModifyApprovedLeave}
                      disabled={editModal.user?.role === 'SUPER_ADMIN'}
                      onChange={(e) => setFormCanModifyApprovedLeave(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-700 shrink-0"
                    />
                    <div className="text-xs">
                      <div className="font-semibold text-slate-900">
                        Grant Approved Leave Changes Access (Modify / Cancel Approved Leaves)
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Allows this specific user to withdraw/cancel or modify leaves after they have already been
                        approved. Controlled exclusively by Super Admin.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200/90 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editModal.user?.role === 'SUPER_ADMIN' ? true : formCanEditApprovedRoster}
                      disabled={editModal.user?.role === 'SUPER_ADMIN'}
                      onChange={(e) => {
                        setFormEditApprovedRosterTouched(true);
                        setFormCanEditApprovedRoster(e.target.checked);
                      }}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-sky-700 shrink-0"
                    />
                    <div className="text-xs">
                      <div className="font-semibold text-slate-900">
                        Grant Real-Time Approved Roster Edit Access (Direct Shift Updates &amp; Swaps)
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Allows this specific user to update or swap shifts directly on approved rosters for real-time
                        changes with full audit logging. Controlled exclusively by Super Admin.
                      </div>
                    </div>
                  </label>
                </>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setEditModal(null)}
                  className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="btn-3d-primary px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  {busy ? 'Saving...' : editModal.mode === 'CREATE' ? 'Register User' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Register New Users Modal */}
      {importModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-2xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between bg-slate-100/80">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Bulk Register New Users (Excel / CSV)</h3>
                <p className="text-[11px] text-slate-500">
                  Download the template, fill in staff details, and upload to register users with default password Welcome@2026
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportModal(false)}
                aria-label="Close modal"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleBulkImport} className="p-5 space-y-4 overflow-y-auto bg-white">
              <div className="p-3.5 rounded-xl bg-amber-50/85 border border-amber-200 text-xs text-amber-950 leading-relaxed">
                <strong>Default Password &amp; First-Login Window:</strong> Every bulk-registered user is automatically
                assigned default password{' '}
                <span className="font-mono font-bold bg-white px-1.5 py-0.5 rounded border border-amber-300">
                  Welcome@2026
                </span>
                . Immediately after their first login with this default password, they will be prompted with a dedicated
                password change window to set their own personal password before accessing the workspace.
              </div>

              {/* Step 1: Download Template */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/90 space-y-2.5">
                <div className="text-xs font-bold text-slate-900">
                  Step 1 — Download Registration Template
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Fill the template with columns{' '}
                  <span className="font-mono font-semibold text-slate-800">
                    EmpID, Name, Email, Role, Designation, Team, Reporting_Manager_ID
                  </span>
                  . Accepted roles:{' '}
                  <span className="font-semibold text-slate-800">Operations Manager</span>,{' '}
                  <span className="font-semibold text-slate-800">Workforce Planner</span>,{' '}
                  <span className="font-semibold text-slate-800">Team Lead</span>,{' '}
                  <span className="font-semibold text-slate-800">Agent</span>,{' '}
                  <span className="font-semibold text-slate-800">Others</span>.
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={handleDownloadBulkRegisterXlsxTemplate}
                    className="btn-3d-emerald inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[38px]"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Download Excel Template (.xlsx)
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadBulkRegisterCsvTemplate}
                    className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[38px]"
                  >
                    <Download className="w-3.5 h-3.5 text-indigo-700" />
                    Download CSV Template (.csv)
                  </button>
                </div>
              </div>

              {/* Step 2: Upload Filled Template */}
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-900">
                  Step 2 — Upload Completed Template (or Paste Rows Below)
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="btn-3d-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl cursor-pointer min-h-[38px]">
                    <Upload className="w-3.5 h-3.5 text-slate-600" />
                    Upload Filled .xlsx or .csv
                    <input
                      type="file"
                      accept=".xlsx,.csv,.txt"
                      className="sr-only"
                      onChange={(e) => {
                        handleFileUpload(e.target.files?.[0], 'IMPORT');
                        e.target.value = '';
                      }}
                    />
                  </label>
                  {importFileName ? (
                    <span className="text-xs text-teal-700 font-semibold">
                      Loaded: {importFileName}
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-500">
                      Replace the sample rows in the template with your actual staff before uploading.
                    </span>
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="bulkImportCsvBox" className="block text-xs font-semibold text-slate-700 mb-1">
                  Uploaded Data Preview / Direct CSV Paste
                </label>
                <textarea
                  id="bulkImportCsvBox"
                  rows={7}
                  value={importCsv}
                  onChange={(e) => {
                    setImportMatrix(null);
                    setImportFileName('');
                    setImportCsv(e.target.value);
                  }}
                  placeholder={'EmpID,Name,Email,Role,Designation,Team,Reporting_Manager_ID\nAG001,Vikram Rao,vikram.rao@company.com,Agent,Customer Support Executive,Alpha Voice,TL001'}
                  className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setImportModal(false)}
                  className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="btn-3d-primary px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  {busy ? 'Registering...' : 'Register Users'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Modify Users Modal */}
      {modifyModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-2xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between bg-slate-100/80">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Bulk Modify Users (CSV / Excel)</h3>
                <p className="text-[11px] text-slate-500">
                  Update Reporting Managers, Roles, Designations, Teams, or Status in bulk — existing passwords stay untouched
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModifyModal(false)}
                aria-label="Close modal"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleBulkModify} className="p-5 space-y-3.5 overflow-y-auto bg-white">
              <div className="p-3.5 rounded-xl bg-slate-100/90 border border-slate-200 text-xs text-slate-700 space-y-1 leading-relaxed">
                <div>
                  <strong className="text-slate-900">Existing users:</strong> Only the uploaded changes (Role,
                  Designation, Reporting Manager, Team, Email, Name, Status) are updated — their current passwords stay
                  as-is.
                </div>
                <div>
                  <strong className="text-slate-900">New users detected in the file:</strong> Automatically added with
                  default password <span className="font-mono font-bold text-slate-900">Welcome@2026</span> (forced
                  change on first login) and highlighted in a summary popup.
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDownloadCurrentUsersCsv}
                  className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl min-h-[38px]"
                >
                  <Download className="w-3.5 h-3.5 text-indigo-700" />
                  Download Current Users CSV
                </button>
                <label className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl cursor-pointer min-h-[38px]">
                  <Upload className="w-3.5 h-3.5 text-slate-600" />
                  Upload Modified .csv / .xlsx
                  <input
                    type="file"
                    accept=".csv,.txt,.xlsx"
                    className="sr-only"
                    onChange={(e) => handleFileUpload(e.target.files?.[0], 'MODIFY')}
                  />
                </label>
                {modifyFileName && (
                  <span className="text-xs text-teal-700 font-medium">Loaded: {modifyFileName}</span>
                )}
              </div>

              <div>
                <label htmlFor="modifyCsvBox" className="block text-xs font-semibold text-slate-700 mb-1">
                  Paste or review CSV rows (Columns: EmpID, Name, Email, Role, Designation, Team, Reporting_Manager_ID, Status)
                </label>
                <textarea
                  id="modifyCsvBox"
                  rows={8}
                  value={modifyCsv}
                  onChange={(e) => {
                    setModifyMatrix(null);
                    setModifyCsv(e.target.value);
                  }}
                  required
                  className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setModifyModal(false)}
                  className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="btn-3d-primary px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  {busy ? 'Applying Changes...' : 'Apply Bulk Modify'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Modify / New Users Added Result Popup */}
      {bulkResultPopup && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-100/90">
              <div className="flex items-center gap-2 text-slate-900 font-bold text-sm">
                {bulkResultPopup.addedUsers.length > 0 ? (
                  <UserPlus className="w-4 h-4 text-teal-700" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-teal-700" />
                )}
                <span>{bulkResultPopup.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setBulkResultPopup(null)}
                aria-label="Close summary popup"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto bg-white">
              {/* Summary line */}
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="p-3 rounded-xl bg-teal-50/70 border border-teal-200/80">
                  <div className="font-mono text-lg font-bold text-teal-800 tabular-nums">
                    {bulkResultPopup.addedUsers.length}
                  </div>
                  <div className="text-[11px] font-medium text-teal-900">New Users Added</div>
                </div>
                <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200/80">
                  <div className="font-mono text-lg font-bold text-indigo-800 tabular-nums">
                    {bulkResultPopup.updatedCount}
                  </div>
                  <div className="text-[11px] font-medium text-indigo-900">Existing Updated</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-100/80 border border-slate-200">
                  <div className="font-mono text-lg font-bold text-slate-700 tabular-nums">
                    {bulkResultPopup.unchangedCount}
                  </div>
                  <div className="text-[11px] font-medium text-slate-600">Unchanged</div>
                </div>
              </div>

              {bulkResultPopup.updatedCount > 0 && (
                <p className="text-xs text-slate-600">
                  For all <strong className="text-slate-900">{bulkResultPopup.updatedCount}</strong> updated existing
                  user(s), their existing passwords remain unchanged and only the uploaded profile changes were applied.
                </p>
              )}

              {/* Showcase Default Password for Newly Added Users */}
              {bulkResultPopup.addedUsers.length > 0 && (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-xl bg-amber-50/85 border border-amber-200 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-bold text-amber-950">
                        New Users Added — Default First-Login Password
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(bulkResultPopup.defaultPassword);
                          onNotify('Default password copied.');
                        }}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:underline"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        Copy
                      </button>
                    </div>
                    <div className="px-3.5 py-2 bg-white border border-amber-300/80 rounded-lg font-mono text-sm font-bold text-slate-900">
                      {bulkResultPopup.defaultPassword}
                    </div>
                    <p className="text-[11px] text-amber-900">
                      Every new user listed below must change this default password immediately after their first login.
                    </p>
                  </div>

                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2 font-semibold">EmpID</th>
                          <th className="px-3 py-2 font-semibold">Name</th>
                          <th className="px-3 py-2 font-semibold">Login Role</th>
                          <th className="px-3 py-2 font-semibold">Designation</th>
                          <th className="px-3 py-2 font-semibold">Default Pwd</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {bulkResultPopup.addedUsers.map((nu) => (
                          <tr key={nu.empId}>
                            <td className="px-3 py-2 font-mono font-bold text-slate-900">{nu.empId}</td>
                            <td className="px-3 py-2 font-medium text-slate-800">{nu.name}</td>
                            <td className="px-3 py-2 text-indigo-800 font-semibold">{roleLabel(nu.role)}</td>
                            <td className="px-3 py-2 text-slate-700">{nu.designation}</td>
                            <td className="px-3 py-2 font-mono font-bold text-amber-900">{nu.defaultPassword}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {bulkResultPopup.updatedUsers.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-slate-800">Updated Records</div>
                  <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                    {bulkResultPopup.updatedUsers.map((uu) => (
                      <div key={uu.empId} className="px-3 py-2 text-xs flex flex-col gap-0.5">
                        <div className="font-semibold text-slate-900">
                          {uu.name} <span className="font-mono text-slate-500">({uu.empId})</span>
                        </div>
                        <div className="text-[11px] text-slate-600">{uu.changes.join(' · ')}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {bulkResultPopup.warnings.length > 0 && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1">
                  <div className="font-bold">Notes / Warnings</div>
                  {bulkResultPopup.warnings.map((w, idx) => (
                    <div key={idx}>{w}</div>
                  ))}
                </div>
              )}

              <div className="flex justify-end pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setBulkResultPopup(null)}
                  className="btn-3d-primary px-5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Single User Default / Reset Password Result Modal */}
      {tempPwdResult && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-sm">
              <KeyRound className="w-4 h-4 text-indigo-600" />
              <span>
                {tempPwdResult.isNewUser ? 'New User Registered — Default Password' : 'Temporary Password Generated'}
              </span>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Share this password with{' '}
              <span className="font-semibold text-slate-900">
                {tempPwdResult.name ? `${tempPwdResult.name} ` : ''}
              </span>
              <span className="font-mono font-bold text-slate-900">({tempPwdResult.empId})</span>. Post first login,
              they will be required to change their password to a personal 8+ character password before continuing.
            </p>
            <div className="flex items-center justify-between px-4 py-3 bg-indigo-50/70 border border-indigo-200 rounded-xl font-mono text-sm font-bold text-slate-900">
              <span>{tempPwdResult.tempPassword}</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(tempPwdResult.tempPassword);
                  onNotify('Password copied.');
                }}
                className="inline-flex items-center gap-1 text-xs font-sans font-semibold text-indigo-700 hover:underline"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy
              </button>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setTempPwdResult(null)}
                className="btn-3d-dark px-5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transfer Super Admin Modal */}
      {transferModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between bg-amber-50/70">
              <h3 className="text-sm font-bold text-amber-950">Transfer Super Admin Role</h3>
              <button
                type="button"
                onClick={() => setTransferModal(false)}
                aria-label="Close modal"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 bg-white">
              <p className="text-xs text-slate-600 leading-relaxed">
                Roster &amp; Attendance Desk enforces exactly one Super Admin. Transferring immediately promotes the
                selected active user to Super Admin, updates Settings, and changes your own Login Role to Operations
                Manager.
              </p>
              <div>
                <label htmlFor="transferSel" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  New Super Admin
                </label>
                <select
                  id="transferSel"
                  value={transferTargetId}
                  onChange={(e) => setTransferTargetId(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white min-h-[44px]"
                >
                  {activeNonSa.map((u) => (
                    <option key={u.empId} value={u.empId}>
                      {u.name} ({u.empId}) · {roleLabel(u.role)} · {u.designation || roleLabel(u.role)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setTransferModal(false)}
                  className="btn-3d-secondary px-3.5 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy || !transferTargetId}
                  onClick={handleTransferSuperAdmin}
                  className="px-4 py-2 text-xs font-semibold text-white bg-gradient-to-b from-amber-600 to-amber-700 hover:brightness-105 rounded-xl shadow-md min-h-[40px]"
                >
                  Confirm Transfer
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
