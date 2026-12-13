import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  FlaskConical,
  GitPullRequest,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
  Users,
} from 'lucide-react';
import { apiRequest, roleLabel } from '../api';
import type { DemoAccountsOverviewResponse, DemoPersonaInfo, Role } from '../types';

interface DemoAccountsViewProps {
  onNotify: (msg: string, isError?: boolean) => void;
  onLaunchDemo: (empId: string, preferredTab?: string) => Promise<void>;
  onResetDemo: () => Promise<void>;
  launchingEmpId?: string;
  inDemoMode?: boolean;
  currentEmpId?: string;
}

const ROLE_GROUPS: Array<{
  role: Role;
  title: string;
  subtitle: string;
  accentBorder: string;
  badgeClass: string;
}> = [
  {
    role: 'MANAGER',
    title: 'Operations Managers',
    subtitle: 'Approve or reject TL requests, direct-edit rosters, finalize schedules & approve Week + 2 leave plans.',
    accentBorder: 'border-l-amber-600',
    badgeClass: 'text-amber-800 bg-amber-50 border-amber-200',
  },
  {
    role: 'WFM',
    title: 'Workforce Management (WFM)',
    subtitle: 'Upload tentative Agent rosters in the strict Vertex format, set custom TL review hours & monitor shrinkage.',
    accentBorder: 'border-l-teal-600',
    badgeClass: 'text-teal-800 bg-teal-50 border-teal-200',
  },
  {
    role: 'TL',
    title: 'Team Leaders',
    subtitle: 'Receive the mandatory review-window popup, raise Shift Swap / Leave / WO changes & mark daily attendance.',
    accentBorder: 'border-l-indigo-600',
    badgeClass: 'text-indigo-800 bg-indigo-50 border-indigo-200',
  },
  {
    role: 'SUPPORT_STAFF',
    title: 'Support Staff',
    subtitle: 'Rostered strictly in Support Staff rosters; views own shifts, Support Staff shifts, reporting manager agents shifts & Plan Your Leave.',
    accentBorder: 'border-l-emerald-600',
    badgeClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
  },
  {
    role: 'AGENT',
    title: 'Frontline Agents',
    subtitle: 'Check personal weekly shifts & leadership rosters in My Roster, review attendance & submit Week + 2 leave plans.',
    accentBorder: 'border-l-slate-600',
    badgeClass: 'text-slate-700 bg-slate-100 border-slate-200',
  },
  {
    role: 'OTHERS',
    title: 'Others (View-Only)',
    subtitle: 'Read-only access to Agents & Team Leaders rosters and marked attendance with search by Name, Shift & Reporting TL.',
    accentBorder: 'border-l-sky-600',
    badgeClass: 'text-sky-800 bg-sky-50 border-sky-200',
  },
  {
    role: 'SUPER_ADMIN',
    title: 'Demo Super Admin',
    subtitle: 'Demonstrate user registration, bulk CSV upload template, permission toggles & audit logs safely.',
    accentBorder: 'border-l-emerald-700',
    badgeClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
  },
];

const WALKTHROUGH_STEPS: Array<{
  step: number;
  empId: string;
  roleTitle: string;
  tab: string;
  actionLabel: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    step: 1,
    empId: 'WFM001',
    roleTitle: 'WFM Planner',
    tab: 'upload',
    actionLabel: 'Upload & Window',
    description: 'Show strict roster format validation & configurable TL review hours.',
    icon: Upload,
  },
  {
    step: 2,
    empId: 'TL001',
    roleTitle: 'Team Lead',
    tab: 'grid',
    actionLabel: '24h Popup & Raise',
    description: 'View the 24-Hour disclaimer popup & raise a Shift Swap or Leave request.',
    icon: ClipboardCheck,
  },
  {
    step: 3,
    empId: 'MGR001',
    roleTitle: 'Ops Manager',
    tab: 'requests',
    actionLabel: 'Approve Live',
    description: 'Approve pending TL requests & watch the Roster Grid update immediately.',
    icon: GitPullRequest,
  },
  {
    step: 4,
    empId: 'AG001',
    roleTitle: 'Agent',
    tab: 'myroster',
    actionLabel: 'Schedule & Leave',
    description: 'Inspect My Roster shifts & submit a Week + 2 Plan Your Leave request.',
    icon: CalendarDays,
  },
  {
    step: 5,
    empId: 'DEMO_SA01',
    roleTitle: 'Demo Admin',
    tab: 'users',
    actionLabel: 'Users & Bulk CSV',
    description: 'Show bulk user registration template, permissions & full Audit Log.',
    icon: Users,
  },
];

export const DemoAccountsView: React.FC<DemoAccountsViewProps> = ({
  onNotify,
  onLaunchDemo,
  onResetDemo,
  launchingEmpId = '',
  inDemoMode = false,
  currentEmpId = '',
}) => {
  const [overview, setOverview] = useState<DemoAccountsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [resetting, setResetting] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<DemoAccountsOverviewResponse>('/api/demo/accounts');
      setOverview(data);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load demo accounts.', true);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleReset = async () => {
    setResetting(true);
    try {
      await onResetDemo();
      await loadOverview();
    } finally {
      setResetting(false);
    }
  };

  if (loading && !overview) {
    return (
      <div className="surface-3d rounded-2xl p-8 text-center text-sm text-slate-600">
        Preparing interactive demo workspace...
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="surface-3d rounded-2xl p-8 text-center space-y-3">
        <div className="text-sm font-semibold text-slate-800">Could not load Demo Accounts.</div>
        <button
          type="button"
          onClick={loadOverview}
          className="btn-3d-primary px-4 py-2 text-xs font-semibold rounded-xl"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="surface-3d rounded-2xl p-5 sm:p-6 border border-slate-300/80 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-2 max-w-3xl">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-lg">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              Super Admin Only · 100% Isolated from Production &amp; Master Google Sheet
            </div>
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              Live Interactive Role Demo
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Launch the complete Roster &amp; Attendance Desk as any role to demonstrate live workflows to your team.
              Every upload, shift edit, change request, leave plan, and attendance mark runs inside an isolated demo
              database and never touches your real users or Google Sheet. Switch roles anytime from the top demo bar.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={loadOverview}
              disabled={loading || resetting}
              className="btn-3d-secondary px-3.5 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh Stats
            </button>
            <button
              type="button"
              onClick={handleReset}
              disabled={resetting || Boolean(launchingEmpId)}
              className="btn-3d-secondary px-3.5 py-2.5 rounded-xl text-xs font-semibold text-amber-800 inline-flex items-center gap-1.5"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
              {resetting ? 'Resetting...' : 'Reset Demo Data'}
            </button>
          </div>
        </div>

        {/* Live Demo Dataset KPIs */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-1">
          <div className="bg-slate-50 border border-slate-200/90 rounded-xl p-3">
            <div className="text-[11px] font-medium text-slate-500">Demo Accounts</div>
            <div className="text-xl font-bold font-mono text-slate-900 mt-0.5 tabular-nums">
              {overview.stats.totalUsers}
            </div>
            <div className="text-[11px] text-slate-500">All 7 roles ready</div>
          </div>
          <div className="bg-slate-50 border border-slate-200/90 rounded-xl p-3">
            <div className="text-[11px] font-medium text-slate-500">Active Rosters</div>
            <div className="text-xl font-bold font-mono text-slate-900 mt-0.5 tabular-nums">
              {overview.stats.activeRosters}
            </div>
            <div className="text-[11px] text-slate-500">24h window open</div>
          </div>
          <div className="bg-amber-50/70 border border-amber-200/80 rounded-xl p-3">
            <div className="text-[11px] font-medium text-amber-800">Pending Requests</div>
            <div className="text-xl font-bold font-mono text-amber-900 mt-0.5 tabular-nums">
              {overview.stats.pendingRequests}
            </div>
            <div className="text-[11px] text-amber-700">Ready for Manager</div>
          </div>
          <div className="bg-indigo-50/70 border border-indigo-200/80 rounded-xl p-3">
            <div className="text-[11px] font-medium text-indigo-800">Week + 2 Leave</div>
            <div className="text-xl font-bold font-mono text-indigo-900 mt-0.5 tabular-nums">
              {overview.stats.pendingLeavePlans}
            </div>
            <div className="text-[11px] text-indigo-700">TL &amp; Final stages</div>
          </div>
          <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl p-3 col-span-2 sm:col-span-1">
            <div className="text-[11px] font-medium text-emerald-800">Attendance Today</div>
            <div className="text-xl font-bold font-mono text-emerald-900 mt-0.5 tabular-nums">
              {overview.stats.markedToday}/{overview.stats.totalAgents}
            </div>
            <div className="text-[11px] text-emerald-700">Unmarked ready to test</div>
          </div>
        </div>
      </section>

      {/* Suggested 5-Minute Live Team Walkthrough */}
      <section className="surface-3d rounded-2xl p-5 border border-slate-300/80 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-indigo-600" />
              Guided 5-Minute Team Walkthrough
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any step below to jump straight into that role and screen with live pre-populated data.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          {WALKTHROUGH_STEPS.map((item) => {
            const Icon = item.icon;
            const busy = launchingEmpId === item.empId;
            return (
              <div
                key={item.step}
                className="bg-white border border-slate-200/90 rounded-xl p-3.5 flex flex-col justify-between gap-3 hover:border-slate-400 transition-colors"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono font-bold text-slate-500">
                      STEP {item.step} · {item.empId}
                    </span>
                    <Icon className="w-4 h-4 text-slate-500" />
                  </div>
                  <div className="text-sm font-bold text-slate-900">{item.roleTitle}</div>
                  <p className="text-xs text-slate-600 leading-relaxed">{item.description}</p>
                </div>
                <button
                  type="button"
                  disabled={Boolean(launchingEmpId)}
                  onClick={() => onLaunchDemo(item.empId, item.tab)}
                  className="btn-3d-primary w-full py-2 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  {busy ? 'Launching...' : item.actionLabel}
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Role-by-Role Demo Account Directory */}
      <div className="space-y-5">
        {ROLE_GROUPS.map((group) => {
          const members = overview.accounts.filter((a) => a.role === group.role);
          if (members.length === 0) return null;

          return (
            <section
              key={group.role}
              className="surface-3d rounded-2xl p-5 border border-slate-300/80 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-200/80">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-bold text-slate-900">{group.title}</h3>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${group.badgeClass}`}
                    >
                      {members.length} {members.length === 1 ? 'Account' : 'Accounts'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">{group.subtitle}</p>
                </div>
              </div>

              <div
                className={`grid gap-3.5 ${
                  group.role === 'AGENT'
                    ? 'grid-cols-1 md:grid-cols-2 xl:grid-cols-4'
                    : 'grid-cols-1 md:grid-cols-2'
                }`}
              >
                {members.map((persona) => (
                  <PersonaCard
                    key={persona.empId}
                    persona={persona}
                    accentBorder={group.accentBorder}
                    badgeClass={group.badgeClass}
                    launching={launchingEmpId === persona.empId}
                    disabled={Boolean(launchingEmpId)}
                    isActive={inDemoMode && currentEmpId.toUpperCase() === persona.empId.toUpperCase()}
                    compact={group.role === 'AGENT'}
                    onLaunch={() => onLaunchDemo(persona.empId, persona.recommendedStartTab)}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};

interface PersonaCardProps {
  persona: DemoPersonaInfo;
  accentBorder: string;
  badgeClass: string;
  launching: boolean;
  disabled: boolean;
  isActive: boolean;
  compact: boolean;
  onLaunch: () => void;
}

const PersonaCard: React.FC<PersonaCardProps> = ({
  persona,
  accentBorder,
  badgeClass,
  launching,
  disabled,
  isActive,
  compact,
  onLaunch,
}) => {
  const permLabels: string[] = [];
  if (persona.canFinalApprove) permLabels.push('Final Approver');
  if (persona.canUploadSupportRoster) permLabels.push('Support Roster');
  if (persona.canApproveLeavePlan) permLabels.push('Leave Approver');

  return (
    <div
      className={`bg-white border border-slate-200/90 border-l-4 ${accentBorder} rounded-xl p-4 flex flex-col justify-between gap-3.5 shadow-xs hover:border-slate-400 transition-all`}
    >
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 truncate">{persona.name}</div>
            <div className="text-xs text-slate-600 truncate">{persona.designation}</div>
            <div className="text-[11px] font-mono text-slate-500 mt-0.5">
              {persona.empId} · {persona.team}
              {persona.tlId ? ` · TL: ${persona.tlId}` : ''}
            </div>
          </div>
          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border shrink-0 ${badgeClass}`}>
            {roleLabel(persona.role)}
          </span>
        </div>

        {permLabels.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {permLabels.map((lbl) => (
              <span
                key={lbl}
                className="text-[10px] font-medium text-slate-700 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded"
              >
                {lbl}
              </span>
            ))}
          </div>
        )}

        <p className="text-xs text-slate-600 leading-relaxed">{persona.highlightSummary}</p>

        {!compact && persona.capabilities.length > 0 && (
          <ul className="space-y-1 pt-0.5">
            {persona.capabilities.map((cap) => (
              <li key={cap} className="text-[11px] text-slate-600 flex items-start gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                <span>{cap}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <button
        type="button"
        onClick={onLaunch}
        disabled={disabled}
        className={`w-full py-2.5 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
          isActive ? 'btn-3d-emerald' : 'btn-3d-primary'
        }`}
      >
        <Play className="w-3.5 h-3.5" />
        {launching ? 'Launching Live Demo...' : isActive ? 'Currently Active (Re-open)' : `Launch as ${persona.name.split(' ')[0]}`}
      </button>
    </div>
  );
};
