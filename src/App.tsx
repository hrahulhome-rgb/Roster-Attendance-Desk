import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  CalendarDays,
  CalendarPlus,
  CheckCheck,
  ClipboardCheck,
  Clock,
  Code2,
  Database,
  FlaskConical,
  GitPullRequest,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  MoreHorizontal,
  RotateCcw,
  Settings,
  Table2,
  Upload,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import {
  apiRequest,
  appAssetUrl,
  formatRemainingWindow,
  formatTimestamp,
  getAuthToken,
  roleLabel,
  setAuthToken,
  setSessionRevokedHandler,
} from './api';
import { AppsScriptKitView } from './components/AppsScriptKitView';
import { AttendanceView } from './components/AttendanceView';
import { DashboardView } from './components/DashboardView';
import { DemoAccountsView } from './components/DemoAccountsView';
import { GoogleSheetDbPanel } from './components/GoogleSheetDbPanel';
import { LeavePlanView } from './components/LeavePlanView';
import { LoginView } from './components/LoginView';
import { MyRosterView } from './components/MyRosterView';
import { RequestsView } from './components/RequestsView';
import { RosterGridView } from './components/RosterGridView';
import { SettingsAuditView } from './components/SettingsAuditView';
import { UploadRosterView } from './components/UploadRosterView';
import { UsersView } from './components/UsersView';
import type {
  AuthStatusData,
  DashboardData,
  DemoAccountsOverviewResponse,
  DemoImpersonateResponse,
  DemoPersonaInfo,
  MyAlertsResponse,
  PublicUser,
  Role,
  UserAlertItem,
} from './types';

interface ToastMessage {
  id: number;
  text: string;
  isError: boolean;
}

type NavTab =
  | 'dashboard'
  | 'attendance'
  | 'grid'
  | 'upload'
  | 'requests'
  | 'leaveplan'
  | 'myroster'
  | 'users'
  | 'demo'
  | 'sheetdb'
  | 'settings'
  | 'gaskit';

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusData | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [authLoadError, setAuthLoadError] = useState('');
  const [user, setUser] = useState<PublicUser | null>(null);
  const [mustChangePwd, setMustChangePwd] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [settingsSubTab, setSettingsSubTab] = useState<
    'settings' | 'sheet_db' | 'shifts' | 'attendance_codes' | 'audit' | 'notifications'
  >('settings');
  const [selectedRosterId, setSelectedRosterId] = useState('');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Change password modal (voluntary or forced)
  const [showPwdModal, setShowPwdModal] = useState(false);
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);

  // Notifications & Role-Specific Popups
  const [alerts, setAlerts] = useState<MyAlertsResponse>({
    pendingPopups: [],
    notifications: [],
    unreadCount: 0,
  });
  const [notifOpen, setNotifOpen] = useState(false);
  const [ackBusy, setAckBusy] = useState(false);

  // Profile Settings modal (separate Login Role vs Designation)
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [profileDesignation, setProfileDesignation] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);

  // Super Admin Live Interactive Demo Mode (strictly in-memory restoration; never stored in Web Storage)
  const [demoMode, setDemoMode] = useState(false);
  const [demoAccounts, setDemoAccounts] = useState<DemoPersonaInfo[]>([]);
  const [demoLaunchingEmpId, setDemoLaunchingEmpId] = useState('');
  const [demoResetting, setDemoResetting] = useState(false);
  const [demoSessionKey, setDemoSessionKey] = useState(0);
  const realSuperAdminTokenRef = useRef<string | null>(null);
  const realSuperAdminUserRef = useRef<PublicUser | null>(null);

  // Toasts
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const notify = useCallback((text: string, isError = false) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text, isError }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const loadAuthStatus = useCallback(async (restoreSession = false) => {
    setAuthLoadError('');
    if (restoreSession) {
      setAuthChecking(true);
    }
    try {
      const st = await apiRequest<AuthStatusData>('/api/auth/status');
      setAuthStatus(st);

      if (restoreSession && !st.needsSetup) {
        try {
          const me = await apiRequest<{ user: PublicUser; mustChangePwd: boolean; isDemo?: boolean }>(
            '/api/auth/me',
            { silent: true },
          );
          if (me?.user) {
            setUser(me.user);
            setMustChangePwd(Boolean(me.mustChangePwd));
            let savedTab = '';
            try {
              savedTab = window.sessionStorage.getItem('vgs_active_tab') || '';
            } catch {
              // Ignore storage access restrictions
            }
            const defaultTab: NavTab =
              me.user.role === 'OTHERS'
                ? 'grid'
                : me.user.role === 'AGENT' || me.user.role === 'SUPPORT_STAFF'
                  ? 'myroster'
                  : 'dashboard';
            const allowedTabs: NavTab[] = [
              'dashboard',
              'attendance',
              'grid',
              'upload',
              'requests',
              'leaveplan',
              'myroster',
              'users',
              'demo',
              'sheetdb',
              'settings',
              'gaskit',
            ];
            const restoredTab = allowedTabs.includes(savedTab as NavTab)
              ? (savedTab as NavTab)
              : defaultTab;
            if (me.user.role === 'OTHERS' && restoredTab !== 'grid' && restoredTab !== 'attendance') {
              setActiveTab('grid');
            } else if (
              ['users', 'demo', 'sheetdb', 'settings', 'gaskit'].includes(restoredTab) &&
              me.user.role !== 'SUPER_ADMIN'
            ) {
              setActiveTab(defaultTab);
            } else {
              setActiveTab(restoredTab);
            }
            if (me.mustChangePwd) {
              setShowPwdModal(true);
            }
          }
        } catch {
          // No active session cookie — show login screen cleanly
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach server.';
      setAuthLoadError(msg);
      notify(msg, true);
    } finally {
      if (restoreSession) {
        setAuthChecking(false);
      }
    }
  }, [notify]);

  const loadAlerts = useCallback(async (silent = false) => {
    try {
      const res = await apiRequest<MyAlertsResponse>('/api/alerts/my', { silent });
      setAlerts(res);
    } catch {
      // Ignore silent poll errors
    }
  }, []);

  const loadDashboard = useCallback(async (showInitialLoader = false) => {
    if (showInitialLoader) {
      setDashboardLoading(true);
    }
    try {
      const d = await apiRequest<DashboardData>('/api/dashboard');
      setDashboard(d);
      if (d.currentUser) {
        const nextU = d.currentUser;
        setUser((prev) => {
          if (
            prev &&
            prev.empId === nextU.empId &&
            prev.name === nextU.name &&
            prev.role === nextU.role &&
            prev.designation === nextU.designation &&
            prev.team === nextU.team &&
            prev.tlId === nextU.tlId &&
            prev.status === nextU.status &&
            prev.canFinalApprove === nextU.canFinalApprove &&
            prev.canUploadSupportRoster === nextU.canUploadSupportRoster &&
            prev.canApproveLeavePlan === nextU.canApproveLeavePlan &&
            prev.canModifyApprovedLeave === nextU.canModifyApprovedLeave &&
            prev.canEditApprovedRoster === nextU.canEditApprovedRoster
          ) {
            return prev;
          }
          return prev ? { ...prev, ...nextU } : nextU;
        });
      }
    } catch {
      // Handled by individual views if session expired
    } finally {
      if (showInitialLoader) {
        setDashboardLoading(false);
      }
    }
    loadAlerts(true);
  }, [loadAlerts]);

  useEffect(() => {
    loadAuthStatus(true);
  }, [loadAuthStatus]);

  useEffect(() => {
    if (!user || demoMode) return;
    try {
      window.sessionStorage.setItem('vgs_active_tab', activeTab);
    } catch {
      // Ignore storage restrictions
    }
  }, [activeTab, user, demoMode]);

  const signedInEmpId = user?.empId || '';
  const signedInRole = user?.role || '';
  const signedInEmpIdRef = useRef<string>('');
  signedInEmpIdRef.current = signedInEmpId;

  useEffect(() => {
    setSessionRevokedHandler((reason) => {
      if (!signedInEmpIdRef.current) return;
      signedInEmpIdRef.current = '';
      try {
        window.sessionStorage.removeItem('vgs_active_tab');
      } catch {
        // Ignore storage restrictions
      }
      realSuperAdminTokenRef.current = null;
      realSuperAdminUserRef.current = null;
      setDemoMode(false);
      setDemoAccounts([]);
      setAuthToken(null);
      setUser(null);
      setMustChangePwd(false);
      setDashboard(null);
      setAlerts({ pendingPopups: [], notifications: [], unreadCount: 0 });
      setNotifOpen(false);
      setShowPwdModal(false);
      setShowProfileModal(false);
      setMobileMenuOpen(false);
      notify(reason || 'Your session has ended. Please sign in again.', true);
      loadAuthStatus(false);
    });
    return () => setSessionRevokedHandler(null);
  }, [loadAuthStatus, notify]);

  useEffect(() => {
    if (signedInEmpId && !mustChangePwd) {
      if (signedInRole !== 'OTHERS') {
        loadDashboard(true);
      } else {
        loadAlerts(true);
      }
      const timer = setInterval(() => {
        loadAlerts(true);
      }, 25000);
      return () => clearInterval(timer);
    }
    return undefined;
  }, [signedInEmpId, signedInRole, mustChangePwd, demoSessionKey, loadDashboard, loadAlerts]);

  const handleAcknowledgePopup = async (alert: UserAlertItem, navigateToRoster = false) => {
    setAckBusy(true);
    try {
      await apiRequest(`/api/alerts/${encodeURIComponent(alert.id)}/acknowledge`, { method: 'POST' });
      await loadAlerts();
      if (navigateToRoster && alert.rosterId) {
        setSelectedRosterId(alert.rosterId);
        setActiveTab(
          user?.role === 'AGENT' && !user?.canFinalApprove && !user?.canEditApprovedRoster
            ? 'myroster'
            : 'grid',
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not acknowledge notification.', true);
    } finally {
      setAckBusy(false);
    }
  };

  const handleAcknowledgeAll = async () => {
    try {
      await apiRequest('/api/alerts/acknowledge-all', { method: 'POST' });
      await loadAlerts();
    } catch {
      // Ignore
    }
  };

  const handleAuthenticated = (u: PublicUser, forceChange: boolean) => {
    setUser(u);
    setMustChangePwd(forceChange);
    setActiveTab(
      u.role === 'OTHERS'
        ? 'grid'
        : u.role === 'AGENT' || u.role === 'SUPPORT_STAFF'
          ? 'myroster'
          : 'dashboard',
    );
    if (forceChange) {
      setShowPwdModal(true);
    } else {
      notify(`Signed in as ${u.name} (${roleLabel(u.role)}).`);
    }
  };

  const canAccessTabForUser = useCallback((tab: NavTab, u: PublicUser, isDemo: boolean): boolean => {
    if (isDemo && (tab === 'sheetdb' || tab === 'gaskit')) return false;
    if (u.role === 'OTHERS') {
      return tab === 'grid' || tab === 'attendance';
    }
    switch (tab) {
      case 'dashboard':
      case 'attendance':
      case 'leaveplan':
      case 'myroster':
        return true;
      case 'grid':
        return (
          ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF'].includes(u.role) ||
          Boolean(u.canFinalApprove) ||
          Boolean(u.canEditApprovedRoster)
        );
      case 'requests':
        return ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL'].includes(u.role) || Boolean(u.canFinalApprove);
      case 'upload':
        return ['SUPER_ADMIN', 'MANAGER', 'WFM'].includes(u.role) || Boolean(u.canUploadSupportRoster);
      case 'users':
      case 'demo':
      case 'sheetdb':
      case 'settings':
      case 'gaskit':
        return u.role === 'SUPER_ADMIN';
      default:
        return false;
    }
  }, []);

  const handleLaunchDemo = useCallback(
    async (empId: string, preferredTab?: string) => {
      if (!user) return;
      if (!demoMode && user.role !== 'SUPER_ADMIN') {
        notify('Demo Mode is accessible via the Super Admin account only.', true);
        return;
      }

      setDemoLaunchingEmpId(empId);
      try {
        // Save real Super Admin session in JS memory before entering Demo Mode
        if (!demoMode) {
          realSuperAdminTokenRef.current = getAuthToken();
          realSuperAdminUserRef.current = user;
        }

        let res: DemoImpersonateResponse;
        try {
          res = await apiRequest<DemoImpersonateResponse>('/api/demo/impersonate', {
            method: 'POST',
            body: { empId },
          });
        } catch (firstErr) {
          const status = (firstErr as { status?: number })?.status;
          if (status === 401 && demoMode) {
            // Retry once with the real Super Admin session (in-memory token or HttpOnly cookie)
            setAuthToken(realSuperAdminTokenRef.current || null);
            res = await apiRequest<DemoImpersonateResponse>('/api/demo/impersonate', {
              method: 'POST',
              body: { empId },
            });
          } else {
            throw firstErr;
          }
        }

        setAuthToken(res.token);
        setDemoMode(true);
        setDemoAccounts(res.overview.accounts);
        setUser(res.user);
        setMustChangePwd(false);
        setSelectedRosterId('');
        setNotifOpen(false);
        setMobileMenuOpen(false);

        const requested = preferredTab as NavTab | undefined;
        let nextTab: NavTab =
          res.user.role === 'OTHERS'
            ? 'grid'
            : res.user.role === 'AGENT' || res.user.role === 'SUPPORT_STAFF'
              ? 'myroster'
              : 'dashboard';
        if (requested && canAccessTabForUser(requested, res.user, true)) {
          nextTab = requested;
        } else if (demoMode && activeTab !== 'demo' && canAccessTabForUser(activeTab, res.user, true)) {
          // Stay on the same workflow screen when switching roles mid-demo (e.g., TL -> Manager on Requests/Grid)
          nextTab = activeTab;
        }

        setActiveTab(nextTab);
        setDemoSessionKey((k) => k + 1);
        notify(`Live Demo active as ${res.user.name} (${roleLabel(res.user.role)}). Production data untouched.`);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Could not launch Demo Mode.', true);
      } finally {
        setDemoLaunchingEmpId('');
      }
    },
    [activeTab, canAccessTabForUser, demoMode, notify, user],
  );

  const handleResetDemo = useCallback(async () => {
    setDemoResetting(true);
    try {
      const res = await apiRequest<{ reset: boolean; overview: DemoAccountsOverviewResponse }>(
        '/api/demo/reset',
        { method: 'POST' },
      );
      setDemoAccounts(res.overview.accounts);
      setSelectedRosterId('');
      setDemoSessionKey((k) => k + 1);
      notify('Demo workspace reset to fresh sample rosters, requests, leave plans & attendance.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not reset demo data.', true);
    } finally {
      setDemoResetting(false);
    }
  }, [notify]);

  const handleExitDemo = useCallback(async () => {
    if (!demoMode) return;
    try {
      await apiRequest('/api/auth/logout', { method: 'POST', silent: true });
    } catch {
      // Ignore cleanup errors on demo token revocation
    }

    const savedToken = realSuperAdminTokenRef.current;
    const savedUser = realSuperAdminUserRef.current;
    realSuperAdminTokenRef.current = null;
    realSuperAdminUserRef.current = null;

    setDemoMode(false);
    setSelectedRosterId('');
    setNotifOpen(false);
    setMobileMenuOpen(false);

    if (savedUser) {
      setAuthToken(savedToken || null);
      setUser(savedUser);
      setMustChangePwd(false);
      setActiveTab('demo');
      setDemoSessionKey((k) => k + 1);
      notify(`Returned to your live Super Admin workspace (${savedUser.name}).`);
    } else {
      setAuthToken(null);
      setUser(null);
      notify('Exited Demo Mode. Please sign in again.');
    }
  }, [demoMode, notify]);

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    try {
      window.sessionStorage.removeItem('vgs_active_tab');
    } catch {
      // Ignore storage restrictions
    }
    realSuperAdminTokenRef.current = null;
    realSuperAdminUserRef.current = null;
    setDemoMode(false);
    setDemoAccounts([]);
    setAuthToken(null);
    setUser(null);
    setMustChangePwd(false);
    setDashboard(null);
    setAlerts({ pendingPopups: [], notifications: [], unreadCount: 0 });
    setNotifOpen(false);
    setShowPwdModal(false);
    setMobileMenuOpen(false);
    notify('Signed out.');
    loadAuthStatus(false);
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPwd.length < 8) {
      notify('New password must be at least 8 characters.', true);
      return;
    }
    if (newPwd !== confirmPwd) {
      notify('New passwords do not match.', true);
      return;
    }
    setPwdBusy(true);
    try {
      const res = await apiRequest<{ user: PublicUser; token?: string }>('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword: curPwd, newPassword: newPwd },
      });
      if (res.token) {
        setAuthToken(res.token);
      }
      setUser(res.user);
      setMustChangePwd(false);
      setShowPwdModal(false);
      setCurPwd('');
      setNewPwd('');
      setConfirmPwd('');
      notify('Password updated successfully.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Password change failed.', true);
    } finally {
      setPwdBusy(false);
    }
  };

  const openProfileSettings = () => {
    if (!user) return;
    setProfileDesignation(user.designation || '');
    setShowProfileModal(true);
    setMobileMenuOpen(false);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || user.role !== 'SUPER_ADMIN') {
      return;
    }
    if (!profileDesignation.trim()) {
      notify('Please enter your designation.', true);
      return;
    }
    setProfileBusy(true);
    try {
      const res = await apiRequest<{ user: PublicUser }>('/api/auth/profile', {
        method: 'PATCH',
        body: { designation: profileDesignation.trim() },
      });
      setUser(res.user);
      setShowProfileModal(false);
      notify('Profile designation updated.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Profile update failed.', true);
    } finally {
      setProfileBusy(false);
    }
  };

  const handleRefreshMe = async () => {
    try {
      const res = await apiRequest<{ user: PublicUser; mustChangePwd: boolean }>('/api/auth/me');
      setUser(res.user);
      setMustChangePwd(res.mustChangePwd);
      setActiveTab('dashboard');
      loadDashboard();
    } catch {
      handleLogout();
    }
  };

  const handleNavigate = (tab: string, rosterId?: string) => {
    if (user?.role === 'OTHERS' && tab !== 'grid' && tab !== 'attendance') {
      return;
    }
    if (
      ['users', 'demo', 'sheetdb', 'settings', 'gaskit'].includes(tab) &&
      user?.role !== 'SUPER_ADMIN'
    ) {
      return;
    }
    if (rosterId) setSelectedRosterId(rosterId);
    if (tab === 'settings') {
      setSettingsSubTab('settings');
    }
    setActiveTab(tab as NavTab);
    setMobileMenuOpen(false);
  };

  const handleOpenSettingsSubTab = (subTab: 'shifts' | 'attendance_codes') => {
    if (user?.role !== 'SUPER_ADMIN') return;
    setSettingsSubTab(subTab);
    setActiveTab('settings');
    setMobileMenuOpen(false);
  };

  if (!authStatus || authChecking) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="surface-3d px-6 py-5 rounded-2xl max-w-md w-full text-center space-y-3">
          <div className="text-sm font-bold text-slate-800">
            {authLoadError ? 'Unable to Connect to Server API' : 'Loading Roster & Attendance Desk...'}
          </div>
          {authLoadError && (
            <>
              <p className="text-xs text-slate-600 leading-relaxed">
                {authLoadError} Make sure the backend API function is deployed and running.
              </p>
              <button
                type="button"
                onClick={() => loadAuthStatus(true)}
                className="btn-3d-primary px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px]"
              >
                Retry Connection
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <ToastStack toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
        <LoginView
          status={authStatus}
          onAuthenticated={handleAuthenticated}
          onRefreshStatus={loadAuthStatus}
        />
      </>
    );
  }

  if (mustChangePwd) {
    return (
      <div className="min-h-screen flex flex-col">
        <ToastStack toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
        <header className="bg-[#f4f6f8]/95 backdrop-blur-md border-b border-slate-200/95 px-4 sm:px-6 py-3 flex items-center justify-between gap-3 shadow-sm shadow-slate-900/5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white border border-slate-300/80 p-1 flex items-center justify-center shadow-xs shrink-0 overflow-hidden">
              <img
                src={appAssetUrl('assets/aistudio/vertex_logo_00d085fc.jpg')}
                alt="Vertex Global Services logo"
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0">
              <div className="text-sm sm:text-base font-bold tracking-tight text-slate-900 truncate">
                Roster &amp; Attendance Desk
              </div>
              <div className="text-[11px] font-semibold text-slate-500 truncate">{authStatus.orgName}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-rose-700 rounded-xl"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
          <div className="surface-3d rounded-3xl w-full max-w-md overflow-hidden border border-slate-300/80">
            <div className="px-6 py-5 bg-slate-100/80 border-b border-slate-200 space-y-1">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-lg">
                <KeyRound className="w-3.5 h-3.5" />
                First-Login Password Setup
              </div>
              <h2 className="text-lg font-bold text-slate-900 pt-1">Set Your New Password</h2>
              <p className="text-xs text-slate-600">
                Signed in as <strong className="text-slate-900">{user.name}</strong>{' '}
                <span className="font-mono text-slate-500">({user.empId} · {roleLabel(user.role)})</span>
              </p>
            </div>
            <form onSubmit={handleChangePassword} className="p-6 space-y-4 bg-white">
              <p className="text-xs text-amber-950 bg-amber-50/90 border border-amber-200 rounded-xl p-3.5 leading-relaxed">
                Your account was provisioned with the default password{' '}
                <span className="font-mono font-bold text-slate-900">Welcome@2026</span>. Please enter your
                current default password and choose a new personal password (minimum 8 characters) to unlock your
                workspace.
              </p>
              <div>
                <label htmlFor="flCurPwd" className="block text-xs font-semibold text-slate-700 mb-1">
                  Current / Default Password
                </label>
                <input
                  id="flCurPwd"
                  type="password"
                  value={curPwd}
                  onChange={(e) => setCurPwd(e.target.value)}
                  placeholder="Enter default password (Welcome@2026)"
                  autoComplete="current-password"
                  required
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
                />
              </div>
              <div>
                <label htmlFor="flNewPwd" className="block text-xs font-semibold text-slate-700 mb-1">
                  New Password (min 8 characters)
                </label>
                <input
                  id="flNewPwd"
                  type="password"
                  minLength={8}
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  placeholder="Choose a strong personal password"
                  autoComplete="new-password"
                  required
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
                />
              </div>
              <div>
                <label htmlFor="flConfPwd" className="block text-xs font-semibold text-slate-700 mb-1">
                  Confirm New Password
                </label>
                <input
                  id="flConfPwd"
                  type="password"
                  minLength={8}
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  placeholder="Re-enter your new password"
                  autoComplete="new-password"
                  required
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="btn-3d-secondary min-h-[42px] px-4 py-2 text-xs font-semibold rounded-xl"
                >
                  Sign Out
                </button>
                <button
                  type="submit"
                  disabled={pwdBusy}
                  className="btn-3d-primary min-h-[42px] px-5 py-2 text-xs font-semibold rounded-xl disabled:opacity-60"
                >
                  {pwdBusy ? 'Updating...' : 'Set New Password & Continue'}
                </button>
              </div>
            </form>
          </div>
        </main>
      </div>
    );
  }

  const isViewOnlyOthers = user.role === 'OTHERS';

  const pendingBadgeCount = user.canFinalApprove
    ? dashboard?.waitingForManager.pendingRequestsCount || 0
    : user.role === 'TL'
      ? dashboard?.tlOwnPendingCount || 0
      : 0;

  const navItems: Array<{
    id: NavTab;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
    roles: Role[];
    allowFinalApprover?: boolean;
    allowSupportRosterUploader?: boolean;
    allowApprovedRosterEditor?: boolean;
    count?: number;
  }> = [
    { id: 'dashboard', label: 'Dashboard', shortLabel: 'Home', icon: LayoutDashboard, roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT'] },
    { id: 'grid', label: 'Roster Grid', shortLabel: 'Grid', icon: Table2, roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'OTHERS'], allowFinalApprover: true, allowApprovedRosterEditor: true },
    { id: 'attendance', label: 'Daily Attendance', shortLabel: 'Attend', icon: ClipboardCheck, roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT', 'OTHERS'] },
    { id: 'upload', label: 'Upload Roster', shortLabel: 'Upload', icon: Upload, roles: ['SUPER_ADMIN', 'MANAGER', 'WFM'], allowSupportRosterUploader: true },
    {
      id: 'requests',
      label: 'Change Requests',
      shortLabel: 'Requests',
      icon: GitPullRequest,
      roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL'],
      allowFinalApprover: true,
      count: pendingBadgeCount,
    },
    {
      id: 'leaveplan',
      label: 'Plan Your Leave',
      shortLabel: 'Leave Plan',
      icon: CalendarPlus,
      roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT'],
    },
    { id: 'myroster', label: 'My Roster', shortLabel: 'Schedule', icon: CalendarDays, roles: ['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL', 'SUPPORT_STAFF', 'AGENT'] },
    { id: 'users', label: 'Users', shortLabel: 'Users', icon: Users, roles: ['SUPER_ADMIN'] },
    { id: 'demo', label: 'Demo Accounts', shortLabel: 'Demo', icon: FlaskConical, roles: ['SUPER_ADMIN'] },
    { id: 'sheetdb', label: 'Google Sheet DB', shortLabel: 'Sheet DB', icon: Database, roles: ['SUPER_ADMIN'] },
    { id: 'settings', label: 'Settings & Audit', shortLabel: 'Settings', icon: Settings, roles: ['SUPER_ADMIN'] },
    { id: 'gaskit', label: 'Apps Script Kit', shortLabel: 'GAS Kit', icon: Code2, roles: ['SUPER_ADMIN'] },
  ];

  const visibleNav = navItems.filter((item) => {
    if (demoMode && (item.id === 'sheetdb' || item.id === 'gaskit')) {
      return false;
    }
    return (
      item.roles.includes(user.role) ||
      (item.allowFinalApprover && user.canFinalApprove) ||
      (item.allowSupportRosterUploader && user.canUploadSupportRoster) ||
      (item.allowApprovedRosterEditor && user.canEditApprovedRoster)
    );
  });
  const currentNav = visibleNav.find((i) => i.id === activeTab) || visibleNav[0];

  // Mobile bottom dock: up to 4 primary items + "More" sheet trigger when role has >4 destinations
  const hasOverflowMobileNav = visibleNav.length > 4;
  const mobilePrimaryTabs = hasOverflowMobileNav ? visibleNav.slice(0, 4) : visibleNav;
  const mobileOverflowActive =
    hasOverflowMobileNav && !mobilePrimaryTabs.some((t) => t.id === activeTab);

  const initials = user.name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="min-h-screen flex">
      <ToastStack toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />

      {/* Desktop Soft Light-Gray 3D Sidebar */}
      <aside className="hidden lg:flex w-60 xl:w-64 surface-3d-light-panel text-slate-800 flex-col shrink-0 sticky top-0 h-screen z-20 border-r border-slate-300/60">
        <div className="px-5 py-5 border-b border-slate-300/60">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white border border-slate-300/80 p-1 flex items-center justify-center shadow-xs shrink-0 overflow-hidden">
              <img
                src={appAssetUrl('assets/aistudio/vertex_logo_00d085fc.jpg')}
                alt="Vertex Global Services logo"
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold tracking-tight text-slate-900 leading-tight">
                Roster &amp; Attendance Desk
              </div>
              <div className="text-[11px] text-slate-500 font-medium truncate mt-0.5">
                {dashboard?.orgName || authStatus.orgName}
              </div>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1.5 overflow-y-auto" aria-label="Workspace navigation">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-medium transition-all whitespace-nowrap ${
                  active
                    ? 'bg-gradient-to-b from-slate-600 to-slate-700 text-white font-semibold shadow-sm'
                    : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon className={`w-4 h-4 ${active ? 'text-white' : 'text-slate-500'}`} />
                  {item.label}
                </span>
                {item.count !== undefined && item.count > 0 && (
                  <span
                    className={`font-mono text-[11px] font-bold tabular-nums ${
                      active ? 'text-amber-200' : 'text-amber-700'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-300/60 bg-slate-200/45 space-y-3">
          {isViewOnlyOthers ? (
            <div className="w-full text-left flex items-center gap-2.5 p-1.5 -m-1.5">
              <div className="w-8 h-8 rounded-lg bg-white border border-slate-300/80 flex items-center justify-center text-[11px] font-bold text-slate-700 shadow-xs shrink-0">
                {initials}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-900 truncate">{user.name}</div>
                <div className="text-[11px] text-slate-700 font-medium truncate">
                  {user.designation || 'View-Only Viewer'}
                </div>
                <div className="text-[10px] text-slate-500 truncate">
                  <span className="font-mono">{user.empId}</span> · Others (View-Only)
                </div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={openProfileSettings}
              className="w-full text-left flex items-center gap-2.5 p-1.5 -m-1.5 rounded-xl hover:bg-white/70 transition-colors"
              title="Open Profile Settings"
            >
              <div className="w-8 h-8 rounded-lg bg-white border border-slate-300/80 flex items-center justify-center text-[11px] font-bold text-slate-700 shadow-xs shrink-0">
                {initials}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-900 truncate">{user.name}</div>
                <div className="text-[11px] text-slate-700 font-medium truncate" title={user.designation}>
                  {user.designation || roleLabel(user.role)}
                </div>
                <div className="text-[10px] text-slate-500 truncate">
                  <span className="font-mono">{user.empId}</span> · {roleLabel(user.role)}
                </div>
              </div>
            </button>
          )}
          <div className="flex items-center gap-2">
            {isViewOnlyOthers ? (
              <button
                type="button"
                onClick={() => setShowPwdModal(true)}
                className="btn-3d-secondary flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-[11px] font-semibold rounded-lg whitespace-nowrap"
              >
                <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                Password
              </button>
            ) : (
              <button
                type="button"
                onClick={openProfileSettings}
                className="btn-3d-secondary flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-[11px] font-semibold rounded-lg whitespace-nowrap"
              >
                <UserCog className="w-3.5 h-3.5 text-slate-500" />
                Profile
              </button>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="btn-3d-secondary flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-[11px] font-semibold text-rose-700 hover:text-rose-800 rounded-lg whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Bottom Sheet Navigation Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-slate-950/55 backdrop-blur-sm flex items-end"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-full bg-white rounded-t-3xl shadow-2xl border-t border-slate-200 p-5 pb-safe max-h-[82vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto mb-4" aria-hidden="true" />
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-600 to-blue-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                  {initials}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">{user.name}</div>
                  <div className="text-xs text-slate-700 font-medium truncate">
                    {user.designation || roleLabel(user.role)}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    <span className="font-mono">{user.empId}</span> · {roleLabel(user.role)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="py-3 space-y-1.5 overflow-y-auto flex-1">
              {visibleNav.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavigate(item.id)}
                    className={`w-full min-h-[44px] flex items-center justify-between px-4 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                      active
                        ? 'bg-indigo-50 text-indigo-800 font-semibold border border-indigo-200/70'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="inline-flex items-center gap-3">
                      <Icon className={`w-4 h-4 ${active ? 'text-indigo-700' : 'text-slate-400'}`} />
                      {item.label}
                    </span>
                    {item.count !== undefined && item.count > 0 && (
                      <span className="font-mono text-xs font-bold text-amber-700">{item.count}</span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="pt-3 border-t border-slate-200 grid grid-cols-2 gap-2.5">
              {isViewOnlyOthers ? (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setShowPwdModal(true);
                  }}
                  className="btn-3d-secondary min-h-[44px] rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <KeyRound className="w-4 h-4" />
                  Change Password
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openProfileSettings}
                  className="btn-3d-secondary min-h-[44px] rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <UserCog className="w-4 h-4" />
                  Profile Settings
                </button>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="min-h-[44px] rounded-xl text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 inline-flex items-center justify-center gap-1.5"
              >
                <LogOut className="w-4 h-4" />
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 min-w-0 flex flex-col pb-20 lg:pb-0">
        {/* Persistent Live Demo Mode Control Bar (Super Admin Only — 1-Click Role Switcher) */}
        {demoMode && (
          <div className="sticky top-0 z-40 bg-slate-900 text-white border-b-2 border-amber-400 px-3 sm:px-5 py-2 shadow-md">
            <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider bg-amber-400 text-slate-950 px-2 py-0.5 rounded shrink-0">
                  <FlaskConical className="w-3.5 h-3.5" />
                  Live Demo Mode
                </span>
                <span className="text-xs text-slate-200 truncate">
                  Viewing as <strong className="text-white">{user.name}</strong>{' '}
                  <span className="text-amber-300 font-mono text-[11px]">
                    ({user.empId} · {roleLabel(user.role)})
                  </span>
                </span>
                <span className="hidden 2xl:inline text-[11px] text-emerald-300 border-l border-slate-700 pl-2">
                  Isolated Sandbox · Production &amp; Google Sheet Untouched
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                {/* 1-Click Quick Role Buttons */}
                <div className="hidden md:flex items-center gap-1 bg-slate-800/90 p-0.5 rounded-lg border border-slate-700">
                  {[
                    { empId: 'WFM001', label: 'WFM' },
                    { empId: 'TL001', label: 'Team Lead' },
                    { empId: 'MGR001', label: 'Ops Manager' },
                    { empId: 'SUP001', label: 'Support Staff' },
                    { empId: 'AG001', label: 'Agent' },
                    { empId: 'OTH001', label: 'Others' },
                    { empId: 'DEMO_SA01', label: 'Demo Admin' },
                  ].map((q) => {
                    const active = user.empId.toUpperCase() === q.empId;
                    return (
                      <button
                        key={q.empId}
                        type="button"
                        disabled={Boolean(demoLaunchingEmpId) || demoResetting}
                        onClick={() => handleLaunchDemo(q.empId)}
                        className={`px-2 py-1 rounded text-[11px] font-semibold transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-amber-400 text-slate-950'
                            : 'text-slate-300 hover:bg-slate-700 hover:text-white'
                        }`}
                      >
                        {demoLaunchingEmpId === q.empId ? '...' : q.label}
                      </button>
                    );
                  })}
                </div>

                {/* Full 14-Account Switcher Dropdown */}
                {demoAccounts.length > 0 && (
                  <select
                    aria-label="Switch demo account"
                    value={user.empId}
                    disabled={Boolean(demoLaunchingEmpId) || demoResetting}
                    onChange={(e) => {
                      if (e.target.value && e.target.value !== user.empId) {
                        handleLaunchDemo(e.target.value);
                      }
                    }}
                    className="bg-slate-800 text-white border border-slate-600 rounded-lg px-2 py-1 text-[11px] font-medium focus:outline-none focus:border-amber-400 max-w-[180px]"
                  >
                    {demoAccounts.map((acc) => (
                      <option key={acc.empId} value={acc.empId}>
                        {acc.empId} · {acc.name} ({roleLabel(acc.role)})
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={handleResetDemo}
                  disabled={demoResetting || Boolean(demoLaunchingEmpId)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-800 hover:bg-slate-700 text-amber-200 border border-slate-600 whitespace-nowrap"
                  title="Reset all demo rosters, requests, leave plans, and attendance to initial sample state"
                >
                  <RotateCcw className={`w-3 h-3 ${demoResetting ? 'animate-spin' : ''}`} />
                  {demoResetting ? 'Resetting...' : 'Reset Demo'}
                </button>

                <button
                  type="button"
                  onClick={handleExitDemo}
                  disabled={Boolean(demoLaunchingEmpId)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-rose-600 hover:bg-rose-500 text-white whitespace-nowrap"
                >
                  <ArrowLeft className="w-3 h-3" />
                  Exit Demo
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Clean, low-glare soft light-gray top header */}
        <header
          className={`sticky ${demoMode ? 'top-[46px] sm:top-[44px]' : 'top-0'} z-30 bg-[#f4f6f8]/95 backdrop-blur-md border-b border-slate-200/95 px-3 sm:px-5 lg:px-6 py-2.5 sm:py-3 flex items-center justify-between gap-2 sm:gap-4 shadow-sm shadow-slate-900/5`}
        >
          {/* Left Zone: Navigation trigger, logo (<lg), breadcrumb (xl+), and page title */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 overflow-hidden">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden min-h-[40px] min-w-[40px] -ml-1 flex items-center justify-center text-slate-700 hover:bg-slate-200/70 rounded-xl shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="lg:hidden w-8 h-8 rounded-lg bg-white border border-slate-300/80 p-0.5 flex items-center justify-center shadow-xs shrink-0 overflow-hidden">
              <img
                src={appAssetUrl('assets/aistudio/vertex_logo_00d085fc.jpg')}
                alt="Vertex Global Services logo"
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0 flex-1 overflow-hidden">
              <div className="flex items-center gap-2 text-sm sm:text-base min-w-0">
                <span className="text-slate-400 hidden xl:inline whitespace-nowrap shrink-0 text-xs font-medium">
                  Roster &amp; Attendance Desk /
                </span>
                <h1 className="font-bold text-slate-900 truncate tracking-tight">
                  {currentNav?.label || 'Dashboard'}
                </h1>
              </div>
              <div className="lg:hidden text-[11px] text-slate-500 truncate">
                {user.name} · {user.designation || roleLabel(user.role)}
              </div>
            </div>
          </div>

          {/* Right Zone: Constrained profile trigger, notifications bell, and primary actions */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0 relative">
            {/* Compact initials profile trigger on <xl viewports (zero horizontal bloat) */}
            {!isViewOnlyOthers && (
              <button
                type="button"
                onClick={openProfileSettings}
                aria-label={`Profile Settings — ${user.name}`}
                title={`${user.name} · ${user.designation || roleLabel(user.role)} (${user.empId})`}
                className="xl:hidden btn-3d-secondary min-h-[40px] min-w-[40px] px-2 inline-flex items-center justify-center rounded-xl text-[11px] font-bold text-slate-700 shrink-0"
              >
                {initials}
              </button>
            )}

            {/* Clean truncated profile summary on xl+ viewports */}
            {isViewOnlyOthers ? (
              <div className="hidden xl:inline-flex items-center gap-2 max-w-[260px] min-w-0 px-2.5 py-1.5 rounded-xl text-xs text-slate-600 bg-white/70 border border-slate-200/80">
                <span className="w-7 h-7 rounded-lg bg-slate-100 border border-slate-300/80 flex items-center justify-center text-[10px] font-bold text-slate-700 shrink-0">
                  {initials}
                </span>
                <span className="min-w-0 text-left leading-tight">
                  <span className="block font-semibold text-slate-800 truncate">{user.name}</span>
                  <span className="block text-[10px] text-slate-500 truncate">
                    Others · View-Only Access
                  </span>
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={openProfileSettings}
                className="hidden xl:inline-flex items-center gap-2 max-w-[230px] 2xl:max-w-[320px] min-w-0 px-2.5 py-1.5 rounded-xl text-xs text-slate-600 hover:bg-white/80 hover:text-slate-900 transition-colors"
                title={`${user.name} · ${user.designation || roleLabel(user.role)} · ${user.empId}`}
              >
                <span className="w-7 h-7 rounded-lg bg-white border border-slate-300/80 flex items-center justify-center text-[10px] font-bold text-slate-700 shrink-0">
                  {initials}
                </span>
                <span className="min-w-0 text-left leading-tight">
                  <span className="block font-semibold text-slate-800 truncate">{user.name}</span>
                  <span className="block text-[10px] text-slate-500 truncate">
                    {user.designation || roleLabel(user.role)}
                  </span>
                </span>
              </button>
            )}

            {/* Notifications Bell (hidden for View-Only Others accounts) */}
            {!isViewOnlyOthers && (
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setNotifOpen((v) => !v)}
                  aria-label="Open notifications"
                  className="btn-3d-secondary relative min-h-[40px] min-w-[40px] px-2.5 inline-flex items-center justify-center gap-1.5 rounded-xl text-slate-700"
                >
                  <Bell className="w-4 h-4 text-slate-600" />
                  {alerts.unreadCount > 0 && (
                    <span className="font-mono text-[11px] font-bold text-amber-700 tabular-nums">
                      {alerts.unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-30"
                      onClick={() => setNotifOpen(false)}
                      aria-hidden="true"
                    />
                    <div className="absolute right-0 mt-2 w-[min(22rem,calc(100vw-1.5rem))] sm:w-96 z-40 surface-3d rounded-2xl border border-slate-300/90 overflow-hidden shadow-xl">
                      <div className="px-4 py-3 bg-slate-100/90 border-b border-slate-200 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900">Roster Notifications</div>
                          <div className="text-[11px] text-slate-500">
                            {alerts.unreadCount} unread update(s)
                          </div>
                        </div>
                        {alerts.unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={handleAcknowledgeAll}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 hover:underline whitespace-nowrap shrink-0"
                          >
                            <CheckCheck className="w-3.5 h-3.5" />
                            Mark all read
                          </button>
                        )}
                      </div>
                      <div className="max-h-80 overflow-y-auto divide-y divide-slate-200/70 bg-white">
                        {alerts.notifications.length === 0 ? (
                          <div className="p-6 text-center text-xs text-slate-500">
                            No roster notifications yet.
                          </div>
                        ) : (
                          alerts.notifications.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                setNotifOpen(false);
                                handleAcknowledgePopup(item, true);
                              }}
                              className={`w-full text-left px-4 py-3 hover:bg-slate-50 transition-colors space-y-1 ${
                                item.acknowledged ? 'opacity-75' : 'bg-indigo-50/40'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="text-xs font-semibold text-slate-900 leading-snug">
                                  {item.title}
                                </span>
                                {!item.acknowledged && (
                                  <span className="text-[10px] font-mono font-bold text-amber-700 shrink-0">
                                    NEW
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600 leading-relaxed">{item.message}</p>
                              <div className="text-[10px] font-mono text-slate-400">
                                {item.createdByName} · {formatTimestamp(item.createdAt)}
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {['SUPER_ADMIN', 'MANAGER', 'WFM', 'TL'].includes(user.role) && activeTab !== 'attendance' && (
              <button
                type="button"
                onClick={() => handleNavigate('attendance')}
                className="btn-3d-emerald px-2.5 sm:px-3.5 py-2 text-[11px] sm:text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
              >
                <span className="sm:hidden">Attendance</span>
                <span className="hidden sm:inline">Mark Attendance</span>
              </button>
            )}
            {(['SUPER_ADMIN', 'MANAGER', 'WFM'].includes(user.role) || user.canUploadSupportRoster) &&
              activeTab !== 'upload' && (
                <button
                  type="button"
                  onClick={() => handleNavigate('upload')}
                  className="btn-3d-primary hidden md:inline-flex items-center px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[40px]"
                >
                  Upload Roster
                </button>
              )}
          </div>
        </header>

        <main
          key={`${user.empId}-${demoSessionKey}`}
          className="flex-1 px-3.5 py-4 sm:p-5 lg:p-6 max-w-[1440px] w-full mx-auto min-w-0"
        >
          {activeTab === 'dashboard' && !isViewOnlyOthers && (
            <DashboardView
              user={user}
              data={dashboard}
              loading={dashboardLoading}
              onNavigate={handleNavigate}
            />
          )}
          {activeTab === 'attendance' && (
            <AttendanceView
              user={user}
              onNotify={notify}
              onManageCodes={user.role === 'SUPER_ADMIN' ? handleOpenSettingsSubTab : undefined}
            />
          )}
          {activeTab === 'grid' && (
            <RosterGridView
              user={user}
              selectedRosterId={selectedRosterId}
              onSelectRosterId={setSelectedRosterId}
              onNotify={notify}
              onDataChanged={isViewOnlyOthers ? () => {} : loadDashboard}
            />
          )}
          {activeTab === 'upload' && !isViewOnlyOthers && (
            <UploadRosterView
              user={user}
              onNotify={notify}
              onUploaded={(id) => {
                setSelectedRosterId(id);
                setActiveTab('grid');
                loadDashboard();
              }}
            />
          )}
          {activeTab === 'requests' && !isViewOnlyOthers && (
            <RequestsView user={user} onNotify={notify} onDataChanged={loadDashboard} />
          )}
          {activeTab === 'leaveplan' && !isViewOnlyOthers && (
            <LeavePlanView user={user} onNotify={notify} onDataChanged={loadDashboard} />
          )}
          {activeTab === 'myroster' && !isViewOnlyOthers && (
            <MyRosterView user={user} initialRosterId={selectedRosterId} onNotify={notify} />
          )}
          {activeTab === 'users' && user.role === 'SUPER_ADMIN' && (
            <UsersView
              currentUser={user}
              onNotify={notify}
              onSuperAdminTransferred={handleRefreshMe}
              onCurrentUserUpdated={(updated) => setUser(updated)}
            />
          )}
          {activeTab === 'demo' && user.role === 'SUPER_ADMIN' && (
            <DemoAccountsView
              onNotify={notify}
              onLaunchDemo={handleLaunchDemo}
              onResetDemo={handleResetDemo}
              launchingEmpId={demoLaunchingEmpId}
              inDemoMode={demoMode}
              currentEmpId={user.empId}
            />
          )}
          {activeTab === 'sheetdb' && user.role === 'SUPER_ADMIN' && !demoMode && (
            <GoogleSheetDbPanel
              onNotify={notify}
              onDatabasePulled={() => loadDashboard(false)}
            />
          )}
          {activeTab === 'settings' && user.role === 'SUPER_ADMIN' && (
            <SettingsAuditView
              key={settingsSubTab}
              initialSubTab={settingsSubTab}
              onNotify={notify}
              onDatabasePulled={() => loadDashboard(false)}
            />
          )}
          {activeTab === 'gaskit' && user.role === 'SUPER_ADMIN' && !demoMode && (
            <AppsScriptKitView onNotify={notify} />
          )}
        </main>

        <footer className="border-t border-slate-200/80 bg-[#f4f6f8]/70 px-4 py-3 text-center text-[11px] font-medium text-slate-500">
          Designed &amp; Maintained by Rahul Hajong
        </footer>
      </div>

      {/* Mobile Fixed Thumb-Zone Bottom Tab Bar (<= 9% mobile viewport height) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#f4f6f8]/95 backdrop-blur-md border-t border-slate-200/95 shadow-[0_-8px_24px_-8px_rgba(31,36,43,0.1)] pb-safe"
      >
        <div
          className={`grid items-center h-16 ${
            hasOverflowMobileNav
              ? 'grid-cols-5'
              : mobilePrimaryTabs.length === 2
                ? 'grid-cols-2'
                : mobilePrimaryTabs.length === 3
                  ? 'grid-cols-3'
                  : 'grid-cols-4'
          }`}
        >
          {mobilePrimaryTabs.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`relative min-h-[44px] h-full flex flex-col items-center justify-center gap-1 transition-colors ${
                  active ? 'text-indigo-700 font-semibold' : 'text-slate-500'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] leading-none whitespace-nowrap">{item.shortLabel}</span>
                {item.count !== undefined && item.count > 0 && (
                  <span className="absolute top-2 right-1/4 font-mono text-[10px] font-bold text-amber-700">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}

          {hasOverflowMobileNav && (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className={`min-h-[44px] h-full flex flex-col items-center justify-center gap-1 transition-colors ${
                mobileOverflowActive ? 'text-indigo-700 font-semibold' : 'text-slate-500'
              }`}
            >
              <MoreHorizontal className="w-5 h-5" />
              <span className="text-[10px] leading-none whitespace-nowrap">More</span>
            </button>
          )}
        </div>
      </nav>

      {/* Password Change Modal */}
      {(showPwdModal || mustChangePwd) && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">
                {mustChangePwd ? 'Password Change Required' : 'Change Password'}
              </h2>
              {!mustChangePwd && (
                <button
                  type="button"
                  onClick={() => setShowPwdModal(false)}
                  aria-label="Close password dialog"
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <form onSubmit={handleChangePassword} className="p-5 space-y-3.5">
              {mustChangePwd && (
                <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl p-3 leading-relaxed">
                  First-login security check: your account is currently using the default or temporary password. Please
                  enter your current password and choose a new personal password (minimum 8 characters) to continue.
                </p>
              )}
              <div>
                <label htmlFor="mCurPwd" className="block text-xs font-medium text-slate-700 mb-1">
                  Current Password
                </label>
                <input
                  id="mCurPwd"
                  type="password"
                  value={curPwd}
                  onChange={(e) => setCurPwd(e.target.value)}
                  required
                  className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-xl bg-white"
                />
              </div>
              <div>
                <label htmlFor="mNewPwd" className="block text-xs font-medium text-slate-700 mb-1">
                  New Password (min 8 chars)
                </label>
                <input
                  id="mNewPwd"
                  type="password"
                  minLength={8}
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  required
                  className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-xl bg-white"
                />
              </div>
              <div>
                <label htmlFor="mConfPwd" className="block text-xs font-medium text-slate-700 mb-1">
                  Confirm New Password
                </label>
                <input
                  id="mConfPwd"
                  type="password"
                  minLength={8}
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  required
                  className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-xl bg-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                {mustChangePwd ? (
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="btn-3d-secondary min-h-[42px] px-4 py-2 text-xs font-semibold rounded-xl"
                  >
                    Sign Out
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowPwdModal(false)}
                    className="btn-3d-secondary min-h-[42px] px-4 py-2 text-xs font-semibold rounded-xl"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={pwdBusy}
                  className="btn-3d-primary min-h-[42px] px-4 py-2 text-xs font-semibold rounded-xl"
                >
                  {pwdBusy ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Role-Targeted Tentative Roster Update Popup (Agents & Team Leads) */}
      {!mustChangePwd && !showPwdModal && alerts.pendingPopups.length > 0 && (() => {
        const activePopup = alerts.pendingPopups[0];
        const remainingMs = activePopup.deadlineAt
          ? Math.max(0, Date.parse(activePopup.deadlineAt) - Date.now())
          : 0;
        const isTl = user.role === 'TL';
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="surface-3d rounded-2xl w-full max-w-lg overflow-hidden border border-slate-300">
              <div className="px-5 py-4 bg-slate-100 border-b border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-white border border-slate-300 flex items-center justify-center shrink-0">
                    <Bell className="w-4 h-4 text-indigo-700" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-sm font-bold text-slate-900 truncate">{activePopup.title}</h2>
                    <div className="text-[11px] text-slate-500 truncate">
                      {activePopup.rosterTitle} · Updated by {activePopup.createdByName}
                    </div>
                  </div>
                </div>
                {alerts.pendingPopups.length > 1 && (
                  <span className="font-mono text-[11px] font-semibold text-slate-600 shrink-0">
                    1 of {alerts.pendingPopups.length}
                  </span>
                )}
              </div>

              <div className="p-5 space-y-4 bg-white">
                <p className="text-sm text-slate-800 leading-relaxed">{activePopup.message}</p>

                {activePopup.event === 'ROSTER_REVIEW_CLOSED' ? (
                  <div className="p-3.5 rounded-xl bg-indigo-50/85 border border-indigo-200/90 flex items-start gap-2.5 text-xs text-slate-800">
                    <Clock className="w-4 h-4 text-indigo-700 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-bold text-slate-900">
                        Tentative Roster Closed by WFM — Final Approval Stage
                      </div>
                      <div className="text-slate-700">
                        The tentative roster has been closed by WFM and is now in the final approval stage. Change
                        requests are locked.
                      </div>
                    </div>
                  </div>
                ) : (
                  isTl &&
                  activePopup.deadlineAt &&
                  activePopup.event !== 'ROSTER_FINALIZED' && (
                    <div className="p-3.5 rounded-xl bg-amber-50/85 border border-amber-200/90 flex items-start gap-2.5 text-xs text-amber-950">
                      <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <div className="font-bold">
                          TL Change Request Window · {formatRemainingWindow(remainingMs)}
                        </div>
                        <div className="text-amber-900">
                          Deadline:{' '}
                          <span className="font-mono font-semibold">{formatTimestamp(activePopup.deadlineAt)}</span>.
                          Raise any change request before this closes, or click{' '}
                          <strong>Confirm Roster as Final</strong> once all requests are approved (or if no changes are
                          needed).
                        </div>
                        <div className="text-amber-950 pt-1 border-t border-amber-200/80">
                          <strong>Disclaimer:</strong> Please review and validate the roster within{' '}
                          <strong>
                            {activePopup.reviewWindowHours
                              ? `${activePopup.reviewWindowHours} Hour${activePopup.reviewWindowHours === 1 ? '' : 's'}`
                              : 'the allotted review window'}
                          </strong>{' '}
                          and if you have any change request, kindly raise the same and ensure to get it approved from
                          your dedicated manager within{' '}
                          <strong>
                            {activePopup.reviewWindowHours
                              ? `${activePopup.reviewWindowHours} Hour${activePopup.reviewWindowHours === 1 ? '' : 's'}`
                              : 'this window'}
                          </strong>
                          . Post{' '}
                          <strong>
                            {activePopup.reviewWindowHours
                              ? `${activePopup.reviewWindowHours} Hour${activePopup.reviewWindowHours === 1 ? '' : 's'}`
                              : 'the deadline'}
                          </strong>
                          , no further changes will be picked or entertained and the locked roster will be considered as
                          the <strong>Final roster</strong>.
                        </div>
                      </div>
                    </div>
                  )
                )}

                {user.role === 'AGENT' && activePopup.event !== 'ROSTER_REVIEW_CLOSED' && (
                  <div className="p-3.5 rounded-xl bg-slate-100/90 border border-slate-200 text-xs text-slate-700">
                    Please review your assigned shifts carefully. If you have any concern, reach out to your designated{' '}
                    <strong className="text-slate-900">Team Leader</strong> or{' '}
                    <strong className="text-slate-900">Operations Manager</strong>.
                  </div>
                )}

                <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    disabled={ackBusy}
                    onClick={() => handleAcknowledgePopup(activePopup, false)}
                    className="btn-3d-secondary min-h-[42px] px-4 py-2 text-xs font-semibold rounded-xl"
                  >
                    Acknowledge
                  </button>
                  {user.role !== 'OTHERS' && (
                    <button
                      type="button"
                      disabled={ackBusy}
                      onClick={() => handleAcknowledgePopup(activePopup, true)}
                      className="btn-3d-primary min-h-[42px] px-4 py-2 text-xs font-semibold rounded-xl"
                    >
                      {user.role === 'AGENT' ? 'Review My Roster' : 'Review Roster Grid'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      {/* Profile Settings Modal (Login Role vs Separate Designation) */}
      {showProfileModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="surface-3d rounded-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-100/80">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Profile Settings</h2>
                <p className="text-[11px] text-slate-500">
                  Role-based login access &amp; separate profile designation
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                aria-label="Close profile settings"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveProfile} className="p-5 space-y-4 bg-white">
              <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200/80 rounded-xl p-3.5">
                <div>
                  <div className="text-[11px] text-slate-500">Employee ID</div>
                  <div className="font-mono font-bold text-slate-900 mt-0.5 truncate" title={user.empId}>
                    {user.empId}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Login Role (Access)</div>
                  <div className="font-semibold text-indigo-800 mt-0.5">{roleLabel(user.role)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Full Name</div>
                  <div className="font-semibold text-slate-900 mt-0.5 truncate">{user.name}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Team</div>
                  <div className="font-medium text-slate-800 mt-0.5 truncate">{user.team || '—'}</div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-slate-500">Final Approval Access (Roster Changes &amp; Closure)</div>
                  <div
                    className={`font-semibold mt-0.5 ${
                      user.canFinalApprove ? 'text-teal-700' : 'text-slate-500'
                    }`}
                  >
                    {user.canFinalApprove
                      ? 'Granted by Super Admin'
                      : 'Not Granted (Assigned per user by Super Admin)'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-slate-500">
                    Support Staff Roster Upload Access (Team Leaders, WFM &amp; Managers)
                  </div>
                  <div
                    className={`font-semibold mt-0.5 ${
                      user.canUploadSupportRoster ? 'text-teal-700' : 'text-slate-500'
                    }`}
                  >
                    {user.canUploadSupportRoster
                      ? 'Granted (Default for Super Admin & Managers; editable by Super Admin)'
                      : 'Not Granted (Assigned per user by Super Admin)'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-slate-500">
                    Plan Your Leave Approval Access (Week + 2 Final Approval)
                  </div>
                  <div
                    className={`font-semibold mt-0.5 ${
                      user.canApproveLeavePlan ? 'text-teal-700' : 'text-slate-500'
                    }`}
                  >
                    {user.canApproveLeavePlan
                      ? 'Granted (Default for Super Admin & Managers; editable by Super Admin)'
                      : 'Not Granted (Assigned per user by Super Admin)'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-slate-500">
                    Approved Leave Changes Access (Modify / Cancel Approved Leaves)
                  </div>
                  <div
                    className={`font-semibold mt-0.5 ${
                      user.canModifyApprovedLeave ? 'text-teal-700' : 'text-slate-500'
                    }`}
                  >
                    {user.canModifyApprovedLeave
                      ? 'Granted (Super Admin & explicitly delegated users)'
                      : 'Not Granted (Super Admin decides per user login)'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-slate-500">
                    Real-Time Approved Roster Edit Access (Direct Shift Updates &amp; Swaps)
                  </div>
                  <div
                    className={`font-semibold mt-0.5 ${
                      user.canEditApprovedRoster || user.role === 'SUPER_ADMIN'
                        ? 'text-teal-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {user.canEditApprovedRoster || user.role === 'SUPER_ADMIN'
                      ? 'Granted (Can update or swap shifts directly on approved rosters)'
                      : 'Not Granted (Assigned per user by Super Admin)'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-slate-500">Email &amp; Reporting Manager</div>
                  <div className="text-slate-700 mt-0.5 truncate">
                    {user.email || '—'} · Reports to:{' '}
                    <span className="font-mono font-semibold text-slate-900">{user.tlId || 'None'}</span>
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="profileDesigInput" className="block text-xs font-semibold text-slate-700 mb-1">
                  Designation (Visible Across Directory &amp; Rosters)
                </label>
                {user.role === 'SUPER_ADMIN' ? (
                  <>
                    <input
                      id="profileDesigInput"
                      type="text"
                      maxLength={80}
                      value={profileDesignation}
                      onChange={(e) => setProfileDesignation(e.target.value)}
                      placeholder="e.g. Senior Operations Manager, Assistant Manager - WFM, Senior Team Lead"
                      required
                      className="w-full min-h-[44px] px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      Your Login Role ({roleLabel(user.role)}) controls workspace permissions; your Designation lets everyone know your exact title.
                    </p>
                  </>
                ) : (
                  <>
                    <div
                      id="profileDesigInput"
                      className="w-full min-h-[44px] px-3 py-2.5 text-xs font-medium text-slate-800 border border-slate-200 rounded-xl bg-slate-50 flex items-center"
                    >
                      {user.designation || roleLabel(user.role)}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">
                      Role and designation changes are managed by Super Admin only.
                    </p>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setShowProfileModal(false);
                    setShowPwdModal(true);
                  }}
                  className="btn-3d-secondary min-h-[40px] px-3 py-2 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5"
                >
                  <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                  Change Password
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowProfileModal(false)}
                    className="btn-3d-secondary min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-xl"
                  >
                    {user.role === 'SUPER_ADMIN' ? 'Cancel' : 'Close'}
                  </button>
                  {user.role === 'SUPER_ADMIN' && (
                    <button
                      type="submit"
                      disabled={profileBusy}
                      className="btn-3d-primary min-h-[40px] px-4 py-2 text-xs font-semibold rounded-xl"
                    >
                      {profileBusy ? 'Saving...' : 'Save Designation'}
                    </button>
                  )}
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

const ToastStack: React.FC<{ toasts: ToastMessage[]; onDismiss: (id: number) => void }> = ({
  toasts,
  onDismiss,
}) => {
  if (toasts.length === 0) return null;
  return (
    <div className="fixed top-4 right-4 left-4 sm:left-auto z-[60] space-y-2 sm:max-w-sm w-auto pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`pointer-events-auto flex items-start justify-between gap-3 px-4 py-3 rounded-xl border shadow-lg text-xs ${
            t.isError
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : 'bg-white border-slate-300 text-slate-800'
          }`}
        >
          <span>{t.text}</span>
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            aria-label="Dismiss notification"
            className="opacity-70 hover:opacity-100 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
