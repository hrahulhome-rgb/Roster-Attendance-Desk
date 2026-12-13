import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import {
  apiRequest,
  isBlackoutDate,
  rangeHasBlackoutDate,
  REQUEST_BLACKOUT_LABEL,
} from '../api';
import type { CellEffect, PublicUser, RequestType, RosterRecord, ShiftCodeRecord } from '../types';

interface RaiseRequestModalProps {
  roster: RosterRecord;
  dates: string[];
  employees: PublicUser[];
  allUsers: PublicUser[];
  shiftCodes: ShiftCodeRecord[];
  currentUser: PublicUser;
  initialEmpId?: string;
  initialDate?: string;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}

export const RaiseRequestModal: React.FC<RaiseRequestModalProps> = ({
  roster,
  dates,
  employees,
  allUsers,
  shiftCodes,
  currentUser,
  initialEmpId,
  initialDate,
  onClose,
  onSuccess,
}) => {
  const eligibleAgents =
    currentUser.role === 'TL'
      ? employees.filter((e) => e.tlId.toUpperCase() === currentUser.empId.toUpperCase())
      : employees;

  const nonBlackoutDates = dates.filter((d) => !isBlackoutDate(d));
  const rosterHasBlackoutDates = dates.some((d) => isBlackoutDate(d));

  const [type, setType] = useState<RequestType>('SHIFT_CHANGE');
  const [empId, setEmpId] = useState(initialEmpId || eligibleAgents[0]?.empId || '');
  const [peerEmpId, setPeerEmpId] = useState('');
  const [date, setDate] = useState(initialDate || nonBlackoutDates[0] || dates[0] || '');
  const [date2, setDate2] = useState(nonBlackoutDates[1] || nonBlackoutDates[0] || dates[1] || dates[0] || '');
  const [newShift, setNewShift] = useState(shiftCodes.find((c) => c.type === 'WORK')?.code || '09:00-18:00');
  const [leaveType, setLeaveType] = useState('Planned');
  const [reason, setReason] = useState('');

  const selectionBlocked =
    type === 'LEAVE'
      ? rangeHasBlackoutDate(date, date2)
      : isBlackoutDate(date) || (type === 'WO_CHANGE' && isBlackoutDate(date2));

  const [previewEffects, setPreviewEffects] = useState<CellEffect[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [previewError, setPreviewError] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const swapPartners = employees.filter((e) => e.empId !== empId);

  useEffect(() => {
    if (type === 'SWAP' && !peerEmpId && swapPartners.length > 0) {
      setPeerEmpId(swapPartners[0].empId);
    }
  }, [type, empId, peerEmpId, swapPartners]);

  useEffect(() => {
    if (!empId || !date) return;
    let cancelled = false;
    setPreviewBusy(true);
    setPreviewError('');
    const timer = setTimeout(async () => {
      try {
        const res = await apiRequest<{ effects: CellEffect[]; warnings: string[] }>('/api/requests/preview', {
          method: 'POST',
          body: {
            rosterId: roster.rosterId,
            type,
            empId,
            peerEmpId: type === 'SWAP' ? peerEmpId : '',
            date,
            date2: type === 'LEAVE' || type === 'WO_CHANGE' ? date2 : '',
            newShift: type === 'SHIFT_CHANGE' ? newShift : '',
            leaveType: type === 'LEAVE' ? leaveType : '',
            reason: reason || 'preview',
          },
        });
        if (!cancelled) {
          setPreviewEffects(res.effects);
          setWarnings(res.warnings);
          setPreviewError('');
        }
      } catch (err) {
        if (!cancelled) {
          setPreviewEffects([]);
          setWarnings([]);
          setPreviewError(err instanceof Error ? err.message : 'Invalid request configuration.');
        }
      } finally {
        if (!cancelled) setPreviewBusy(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [roster.rosterId, type, empId, peerEmpId, date, date2, newShift, leaveType]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setPreviewError('Reason is required.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ request: { reqId: string } }>('/api/requests', {
        method: 'POST',
        body: {
          rosterId: roster.rosterId,
          type,
          empId,
          peerEmpId: type === 'SWAP' ? peerEmpId : '',
          date,
          date2: type === 'LEAVE' || type === 'WO_CHANGE' ? date2 : '',
          newShift: type === 'SHIFT_CHANGE' ? newShift : '',
          leaveType: type === 'LEAVE' ? leaveType : '',
          reason: reason.trim(),
        },
      });
      onSuccess(`Change request ${res.request.reqId} raised and sent to Managers.`);
      onClose();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Failed to submit request.');
    } finally {
      setSubmitting(false);
    }
  };

  const userNameMap = new Map(allUsers.map((u) => [u.empId, u.name]));

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div
        className="surface-3d rounded-t-3xl sm:rounded-2xl w-full max-w-xl max-h-[92vh] flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="raiseReqTitle"
      >
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200/80 bg-slate-50/70 flex items-center justify-between">
          <div>
            <h2 id="raiseReqTitle" className="text-base font-bold text-slate-900">
              Raise Change Request
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {roster.title} · Status: <span className="font-mono font-semibold text-indigo-700">{roster.status}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 text-slate-400 hover:text-slate-700 rounded-xl"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 sm:p-6 overflow-y-auto space-y-4">
          {rosterHasBlackoutDates && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <strong>Blackout Period ({REQUEST_BLACKOUT_LABEL}):</strong> All roster change requests are
                blocked for everyone from {REQUEST_BLACKOUT_LABEL}. Blocked dates cannot be selected.
              </div>
            </div>
          )}

          {eligibleAgents.length === 0 ? (
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
              No agents on this roster report to you (TL_ID = {currentUser.empId}).
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="reqAgent" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Agent {currentUser.role === 'TL' ? '(Your Team Only)' : ''}
                  </label>
                  <select
                    id="reqAgent"
                    value={empId}
                    onChange={(e) => setEmpId(e.target.value)}
                    className="w-full px-3 py-2.5 text-xs border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {eligibleAgents.map((a) => (
                      <option key={a.empId} value={a.empId}>
                        {a.name} ({a.empId}) · {a.team}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="reqType" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Request Type
                  </label>
                  <select
                    id="reqType"
                    value={type}
                    onChange={(e) => setType(e.target.value as RequestType)}
                    className="w-full px-3 py-2.5 text-xs border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="SHIFT_CHANGE">Shift Change</option>
                    <option value="SWAP">Shift Swap</option>
                    <option value="LEAVE">Leave (skips existing WO)</option>
                    <option value="COMP_OFF">Comp Off</option>
                    <option value="WO_CHANGE">Week Off (WO) Change</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="reqDate" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    {type === 'LEAVE' ? 'From Date' : type === 'WO_CHANGE' ? 'Current WO Date' : 'Date'}
                  </label>
                  <select
                    id="reqDate"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full px-3 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {dates.map((d) => {
                      const blocked = isBlackoutDate(d);
                      return (
                        <option key={d} value={d} disabled={blocked}>
                          {blocked ? `${d} (Blocked: 24 Dec–1 Jan)` : d}
                        </option>
                      );
                    })}
                  </select>
                </div>

                {type === 'SWAP' && (
                  <div>
                    <label htmlFor="reqPeer" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Swap Partner (Any Rostered Agent)
                    </label>
                    <select
                      id="reqPeer"
                      value={peerEmpId}
                      onChange={(e) => setPeerEmpId(e.target.value)}
                      className="w-full px-3 py-2.5 text-xs border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {swapPartners.map((p) => (
                        <option key={p.empId} value={p.empId}>
                          {p.name} ({p.empId}) · {p.team}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {type === 'LEAVE' && (
                  <div>
                    <label htmlFor="reqDate2" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      To Date
                    </label>
                    <select
                      id="reqDate2"
                      value={date2}
                      onChange={(e) => setDate2(e.target.value)}
                      className="w-full px-3 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {dates.map((d) => {
                        const blocked = isBlackoutDate(d);
                        return (
                          <option key={d} value={d} disabled={blocked}>
                            {blocked ? `${d} (Blocked: 24 Dec–1 Jan)` : d}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}

                {type === 'WO_CHANGE' && (
                  <div>
                    <label htmlFor="reqNewWo" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      New WO Date
                    </label>
                    <select
                      id="reqNewWo"
                      value={date2}
                      onChange={(e) => setDate2(e.target.value)}
                      className="w-full px-3 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {dates.map((d) => {
                        const blocked = isBlackoutDate(d);
                        return (
                          <option key={d} value={d} disabled={blocked}>
                            {blocked ? `${d} (Blocked: 24 Dec–1 Jan)` : d}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}

                {type === 'SHIFT_CHANGE' && (
                  <div>
                    <label htmlFor="reqNewShift" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      New Shift
                    </label>
                    <select
                      id="reqNewShift"
                      value={newShift}
                      onChange={(e) => setNewShift(e.target.value)}
                      className="w-full px-3 py-2.5 text-xs font-mono border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {shiftCodes.map((sc) => (
                        <option key={sc.code} value={sc.code}>
                          {sc.code} — {sc.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {type === 'LEAVE' && (
                <div>
                  <label htmlFor="reqLeaveType" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Leave Category
                  </label>
                  <select
                    id="reqLeaveType"
                    value={leaveType}
                    onChange={(e) => setLeaveType(e.target.value)}
                    className="w-full px-3 py-2.5 text-xs border border-slate-300 rounded-xl bg-white min-h-[44px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="Planned">Planned</option>
                    <option value="Sick">Sick</option>
                    <option value="Casual">Casual</option>
                    <option value="Emergency">Emergency</option>
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="reqReason" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Reason (required)
                </label>
                <textarea
                  id="reqReason"
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Provide business or agent context for the operations manager..."
                  required
                  className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {/* Live Before -> After Cell Preview */}
              <div className="border border-indigo-200/80 rounded-xl p-3.5 bg-indigo-50/40">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-slate-900">Live Cell Impact Preview</span>
                  {previewBusy && <span className="text-[11px] font-medium text-indigo-600">Checking...</span>}
                </div>

                {previewError ? (
                  <p className="text-xs font-medium text-rose-700">{previewError}</p>
                ) : previewEffects.length === 0 ? (
                  <p className="text-xs text-slate-500">Select valid dates and options to preview changes.</p>
                ) : (
                  <ul className="space-y-1.5 text-xs">
                    {previewEffects.map((eff) => (
                      <li
                        key={`${eff.empId}-${eff.date}`}
                        className="flex flex-wrap items-center justify-between gap-1 py-1.5 border-b border-indigo-200/50 last:border-b-0"
                      >
                        <span className="text-slate-700">
                          <span className="font-semibold text-slate-900">
                            {eff.empName || userNameMap.get(eff.empId) || eff.empId}
                          </span>{' '}
                          <span className="font-mono text-slate-500">({eff.empId})</span> ·{' '}
                          <span className="font-mono tabular-nums">{eff.date}</span>
                        </span>
                        <span className="font-mono tabular-nums">
                          <span className="text-slate-400 line-through mr-1.5">{eff.before}</span>
                          <span className="text-indigo-700 font-bold">→ {eff.after}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {warnings.length > 0 && (
                  <div className="mt-2.5 pt-2.5 border-t border-amber-200 space-y-1">
                    {warnings.map((w, i) => (
                      <div key={i} className="flex items-start gap-1.5 text-xs text-amber-800">
                        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-600" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200/80 pb-safe">
            <button
              type="button"
              onClick={onClose}
              className="btn-3d-secondary px-4 py-2.5 text-xs font-semibold rounded-xl min-h-[42px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || selectionBlocked || previewEffects.length === 0 || Boolean(previewError)}
              className="btn-3d-primary px-5 py-2.5 text-xs font-semibold disabled:opacity-50 rounded-xl min-h-[42px]"
            >
              {submitting ? 'Submitting...' : 'Submit Request'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
