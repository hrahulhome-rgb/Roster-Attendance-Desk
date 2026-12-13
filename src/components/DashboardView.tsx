import React from 'react';
import { ArrowRight, CheckCircle2, Circle, Clock, ShieldCheck } from 'lucide-react';
import { formatRemainingWindow, formatTimestamp, statusTextColor } from '../api';
import type { DashboardData, PublicUser } from '../types';

interface DashboardViewProps {
  user: PublicUser;
  data: DashboardData | null;
  loading: boolean;
  onNavigate: (tab: string, rosterId?: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({ user, data, loading, onNavigate }) => {
  if (loading || !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 sm:gap-5">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-28 surface-3d rounded-2xl animate-pulse" />
          ))}
        </div>
        <div className="h-48 surface-3d rounded-2xl animate-pulse" />
      </div>
    );
  }

  const r = data.activeRoster;
  const nameOf = (empId: string) => (empId ? `${data.userNameMap[empId] || empId} (${empId})` : 'Pending');

  const steps = r
    ? [
        {
          label: '1. Draft',
          actor: nameOf(r.createdBy),
          time: formatTimestamp(r.createdAt),
          done: true,
          current: r.status === 'DRAFT',
        },
        {
          label: '2. Review',
          actor: nameOf(r.publishedBy),
          time: formatTimestamp(r.publishedAt),
          done: ['REVIEW', 'PENDING_APPROVAL', 'APPROVED'].includes(r.status),
          current: r.status === 'REVIEW',
        },
        {
          label: '3. Manager Approval',
          actor: nameOf(r.submittedBy),
          time: formatTimestamp(r.submittedAt),
          done: ['PENDING_APPROVAL', 'APPROVED'].includes(r.status),
          current: r.status === 'PENDING_APPROVAL',
        },
        {
          label: '4. Approved',
          actor: nameOf(r.approvedBy),
          time: formatTimestamp(r.approvedAt),
          done: r.status === 'APPROVED',
          current: r.status === 'APPROVED',
        },
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Responsive KPI strip: 1 col mobile, 2 cols sm/md/lg-with-sidebar, 4 cols xl+ */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 sm:gap-5">
        <div className="kpi-3d rounded-2xl p-4 sm:p-5 relative overflow-hidden min-w-0">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-indigo-600 via-teal-500 to-emerald-400" />
          <div className="text-[11px] sm:text-xs font-medium text-slate-500">Active Roster Status</div>
          <div
            className={`text-base sm:text-lg xl:text-xl font-bold font-mono tabular-nums mt-1.5 break-words leading-tight ${
              r ? statusTextColor(r.status) : 'text-slate-400'
            }`}
          >
            {r ? r.status.replace('_', ' ') : 'NONE'}
          </div>
          <div className="text-[11px] sm:text-xs text-slate-500 mt-1 truncate" title={r ? r.title : ''}>
            {r ? r.title : 'No active roster'}
          </div>
        </div>

        <div className="kpi-3d rounded-2xl p-4 sm:p-5 relative overflow-hidden min-w-0">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-teal-500 to-emerald-400" />
          <div className="text-[11px] sm:text-xs font-medium text-slate-500">People Rostered</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {data.rosteredCount}
          </div>
          <div className="text-[11px] sm:text-xs text-slate-500 mt-1 truncate">
            {r ? `${r.days} days from ${r.startDate}` : 'Upload a draft to start'}
          </div>
        </div>

        <div className="kpi-3d rounded-2xl p-4 sm:p-5 relative overflow-hidden min-w-0">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-500 to-orange-500" />
          <div className="text-[11px] sm:text-xs font-medium text-slate-500">Open Requests</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-amber-700 mt-1">
            {data.openRequestsCount}
          </div>
          <div className="text-[11px] sm:text-xs text-slate-500 mt-1 truncate">Pending manager decision</div>
        </div>

        <div className="kpi-3d rounded-2xl p-4 sm:p-5 relative overflow-hidden min-w-0">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-violet-500 to-indigo-500" />
          <div className="text-[11px] sm:text-xs font-medium text-slate-500">Changes Applied</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-indigo-950 mt-1">
            {data.changesAppliedCount}
          </div>
          <div className="text-[11px] sm:text-xs text-slate-500 mt-1 truncate">Modified shift cells</div>
        </div>
      </div>

      {/* Status Timeline */}
      {r && (
        <section className="surface-3d rounded-2xl p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm sm:text-base font-bold text-slate-900">Workflow Status Timeline</h2>
              <p className="text-xs text-slate-500 mt-0.5 truncate" title={`${r.title} · ${r.rosterId}`}>
                {r.title} · <span className="font-mono">{r.rosterId}</span> · Start {r.startDate} ({r.days}d)
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(user.role === 'AGENT' ? 'myroster' : 'grid', r.rosterId)}
              className="btn-3d-secondary min-h-[40px] px-3.5 py-2 rounded-xl inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-700 whitespace-nowrap shrink-0"
            >
              {user.role === 'AGENT' ? 'Open My Schedule' : 'Open Roster Grid'}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
            {steps.map((st) => (
              <div
                key={st.label}
                className={`p-4 rounded-xl border transition-all min-w-0 ${
                  st.current
                    ? 'border-indigo-500 bg-gradient-to-b from-indigo-50/80 to-white shadow-md shadow-indigo-900/10'
                    : st.done
                      ? 'border-slate-200/90 bg-slate-50/80'
                      : 'border-slate-200/60 bg-white/70 opacity-60'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  {st.done ? (
                    <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                  ) : st.current ? (
                    <Clock className="w-4 h-4 text-indigo-600 shrink-0" />
                  ) : (
                    <Circle className="w-4 h-4 text-slate-300 shrink-0" />
                  )}
                  <span>{st.label}</span>
                </div>
                <div className="text-xs text-slate-700 font-medium mt-2 truncate" title={st.actor}>
                  {st.actor}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">{st.time}</div>
              </div>
            ))}
          </div>

          {data.activeRosterWindow && (
            <div className="mt-4 pt-3.5 border-t border-slate-200/80 space-y-2.5 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-start sm:items-center gap-2 text-slate-700">
                  {r.status === 'PENDING_APPROVAL' ? (
                    <ShieldCheck className="w-4 h-4 text-indigo-700 shrink-0 mt-0.5 sm:mt-0" />
                  ) : data.activeRosterWindow.windowExpired || r.status === 'APPROVED' ? (
                    <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5 sm:mt-0" />
                  ) : (
                    <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" />
                  )}
                  <div>
                    {r.status === 'PENDING_APPROVAL' ? (
                      <span>
                        <strong className="text-slate-900">Roster Closed by WFM</strong> · This roster is in review with
                        the Manager for final closure. Change requests are locked.
                      </span>
                    ) : r.status === 'APPROVED' ? (
                      <span>
                        <strong className="text-slate-900">
                          {data.activeRosterWindow.autoFinalized
                            ? `Auto-Finalized after ${data.activeRosterWindow.reviewWindowHours}h`
                            : 'Roster Finalized'}
                        </strong>{' '}
                        · Change requests closed; locked roster is considered Final.
                      </span>
                    ) : (
                      <span>
                        <strong className="text-amber-900">
                          {data.activeRosterWindow.reviewWindowHours}h Review Window:{' '}
                          {formatRemainingWindow(data.activeRosterWindow.remainingMs)}
                        </strong>{' '}
                        (deadline <span className="font-mono">{formatTimestamp(data.activeRosterWindow.reviewDeadlineAt)}</span>) ·{' '}
                        <span className="font-mono font-semibold text-slate-800">
                          {data.activeRosterWindow.confirmedTlCount}/{data.activeRosterWindow.totalTlCount}
                        </span>{' '}
                        Team Lead(s) confirmed final
                      </span>
                    )}
                  </div>
                </div>
                {user.role === 'TL' && r.status === 'REVIEW' && !data.activeRosterWindow.windowExpired && (
                  <button
                    type="button"
                    onClick={() => onNavigate('grid', r.rosterId)}
                    className="btn-3d-emerald min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    {data.activeRosterWindow.myTlConfirmed
                      ? 'Team Confirmed Final'
                      : data.activeRosterWindow.myTlCanConfirmFinal
                        ? 'Confirm Roster as Final'
                        : 'Review Team Requests'}
                  </button>
                )}
              </div>
              <div className="text-[11px] text-amber-950 bg-amber-50/80 border border-amber-200/80 rounded-lg px-3 py-1.5 leading-relaxed">
                <strong className="font-bold">Disclaimer:</strong> Please review and validate the roster within{' '}
                <strong className="font-bold">
                  {data.activeRosterWindow.reviewWindowHours} Hour
                  {data.activeRosterWindow.reviewWindowHours === 1 ? '' : 's'}
                </strong>
                , and if you have any change request, kindly raise the same and ensure to get it approved from your
                dedicated manager within{' '}
                <strong className="font-bold">
                  {data.activeRosterWindow.reviewWindowHours} Hour
                  {data.activeRosterWindow.reviewWindowHours === 1 ? '' : 's'}
                </strong>
                . Post{' '}
                <strong className="font-bold">
                  {data.activeRosterWindow.reviewWindowHours} Hour
                  {data.activeRosterWindow.reviewWindowHours === 1 ? '' : 's'}
                </strong>
                , no further changes will be picked or entertained and the locked roster will be considered as the{' '}
                <strong className="font-bold">Final roster</strong>.
              </div>
            </div>
          )}

          {r.managerNote && (
            <div className="mt-3 pt-3 border-t border-slate-200/70 text-xs text-slate-700">
              <span className="font-semibold text-slate-900">Manager Note: </span>
              {r.managerNote}
            </div>
          )}
        </section>
      )}

      {/* Designated Final Approver Queue (user-specific, granted by Super Admin) */}
      {user.canFinalApprove && (
        <section className="surface-3d rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm sm:text-base font-bold text-slate-900">Waiting for Your Approval</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {data.waitingForManager.pendingRequestsCount} open change request(s) ·{' '}
                {data.waitingForManager.pendingRostersCount} roster(s) pending final sign-off
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('requests')}
              className="btn-3d-primary min-h-[40px] px-4 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0"
            >
              Review Queue
            </button>
          </div>

          {data.waitingForManager.pendingRosters.length > 0 && (
            <div className="mb-4 pb-4 border-b border-slate-200/80 space-y-2">
              <div className="text-xs font-semibold text-slate-700">Rosters Pending Final Approval</div>
              {data.waitingForManager.pendingRosters.map((pr) => (
                <div
                  key={pr.rosterId}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 px-3.5 bg-amber-50/75 border border-amber-200/90 rounded-xl text-xs"
                >
                  <div className="min-w-0 flex-1 break-words">
                    <span className="font-semibold text-slate-900">{pr.title}</span>
                    <span className="text-slate-600"> · Submitted by {nameOf(pr.submittedBy)}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('grid', pr.rosterId)}
                    className="font-semibold text-indigo-700 hover:underline whitespace-nowrap shrink-0"
                  >
                    Inspect & Approve
                  </button>
                </div>
              ))}
            </div>
          )}

          {data.waitingForManager.pendingRequests.length === 0 ? (
            <p className="text-xs text-slate-500">No change requests are waiting for approval.</p>
          ) : (
            <>
              {/* Mobile stacked cards */}
              <div className="md:hidden divide-y divide-slate-100">
                {data.waitingForManager.pendingRequests.map((req) => (
                  <div key={req.reqId} className="py-3 space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-slate-900">{req.reqId}</span>
                      <span className="font-mono font-semibold text-indigo-700">{req.type}</span>
                    </div>
                    <div className="text-slate-800 font-medium">
                      {nameOf(req.empId)} · <span className="font-mono">{req.date}</span>
                    </div>
                    <div className="text-slate-600">{req.reason}</div>
                  </div>
                ))}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2.5 pr-3 font-semibold">Request</th>
                      <th className="py-2.5 pr-3 font-semibold">Type</th>
                      <th className="py-2.5 pr-3 font-semibold">Employee</th>
                      <th className="py-2.5 pr-3 font-semibold">Date</th>
                      <th className="py-2.5 pr-3 font-semibold">Raised By</th>
                      <th className="py-2.5 font-semibold">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.waitingForManager.pendingRequests.map((req) => (
                      <tr key={req.reqId} className="hover:bg-indigo-50/30 transition-colors">
                        <td className="py-3 pr-3 font-mono font-semibold text-slate-900">{req.reqId}</td>
                        <td className="py-3 pr-3 font-mono text-indigo-800 font-medium">{req.type}</td>
                        <td className="py-3 pr-3 text-slate-800">{nameOf(req.empId)}</td>
                        <td className="py-3 pr-3 font-mono tabular-nums text-slate-700">{req.date}</td>
                        <td className="py-3 pr-3 text-slate-600">{nameOf(req.raisedBy)}</td>
                        <td className="py-3 text-slate-600 max-w-xs truncate">{req.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* Recent Rosters */}
      <section className="surface-3d rounded-2xl p-5 sm:p-6">
        <h2 className="text-sm sm:text-base font-bold text-slate-900 mb-3">Recent Rosters</h2>
        {data.recentRosters.length === 0 ? (
          <p className="text-xs text-slate-500">No rosters available yet.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {data.recentRosters.map((item) => (
              <div
                key={item.rosterId}
                className="py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-slate-900 truncate">{item.title}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums truncate">
                    {item.rosterId} · {item.startDate} ({item.days}d)
                  </div>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <span className={`font-mono font-bold ${statusTextColor(item.status)}`}>
                    {item.status.replace('_', ' ')}
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate(user.role === 'AGENT' ? 'myroster' : 'grid', item.rosterId)}
                    className="btn-3d-secondary min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold text-indigo-700 whitespace-nowrap"
                  >
                    Open
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
