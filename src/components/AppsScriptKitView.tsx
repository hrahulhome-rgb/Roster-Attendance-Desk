import React, { useEffect, useState } from 'react';
import JSZip from 'jszip';
import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import { apiRequest, downloadTextFile } from '../api';
import type { GasKitData } from '../types';

interface AppsScriptKitViewProps {
  onNotify: (msg: string, isError?: boolean) => void;
  standalone?: boolean;
  onBack?: () => void;
}

export const AppsScriptKitView: React.FC<AppsScriptKitViewProps> = ({
  onNotify,
  standalone,
  onBack,
}) => {
  const [kit, setKit] = useState<GasKitData | null>(null);
  const [tab, setTab] = useState<'code' | 'deploy' | 'csv' | 'tests' | 'limits'>('code');
  const [selectedFile, setSelectedFile] = useState('appsscript.json');
  const [copiedFile, setCopiedFile] = useState('');

  useEffect(() => {
    apiRequest<GasKitData>('/api/gas-kit')
      .then((res) => {
        setKit(res);
        if (res.files.length > 0) setSelectedFile(res.files[0].filename);
      })
      .catch((err) => onNotify(err instanceof Error ? err.message : 'Failed to load Apps Script kit.', true));
  }, []);

  const handleCopy = (label: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedFile(label);
    onNotify(`Copied ${label} to clipboard.`);
    setTimeout(() => setCopiedFile(''), 1800);
  };

  const handleDownloadZip = async () => {
    if (!kit) return;
    const zip = new JSZip();
    for (const f of kit.files) {
      zip.file(f.filename, f.content);
    }
    zip.file('sample-users.csv', kit.sampleUsersCsv);
    zip.file('sample-roster-7days.csv', kit.sampleRosterCsv);

    const readme = [
      '# Roster & Attendance Desk (Vertex Global Services) — Google Apps Script Deployment Bundle',
      '',
      '## Step-by-Step Deployment',
      ...kit.deploymentSteps.map((s) => `${s.step}. ${s.title}\n   ${s.details}`),
      '',
      '## Role-by-Role Test Checklist',
      ...kit.testChecklist.map(
        (t) => `- ${t.role}\n  Allowed: ${t.allowedCheck}\n  Blocked: ${t.blockedCheck}`,
      ),
      '',
      '## Apps Script Limits & Architecture',
      ...kit.limitsGuide.map((l) => `- ${l.limit} (${l.threshold}): ${l.mitigation}`),
    ].join('\n');
    zip.file('DEPLOYMENT_GUIDE.md', readme);

    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'roster-desk-apps-script-kit.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onNotify('Downloaded roster-desk-apps-script-kit.zip (all 14 files + sample CSVs + guide).');
  };

  if (!kit) {
    return (
      <div className="surface-3d rounded-2xl p-12 text-center text-xs text-slate-500">
        Loading Google Apps Script production kit...
      </div>
    );
  }

  const currentFile = kit.files.find((f) => f.filename === selectedFile) || kit.files[0];

  return (
    <div className={standalone ? 'min-h-screen p-4 sm:p-6 max-w-7xl mx-auto space-y-5' : 'space-y-5'}>
      <div className="surface-3d-light-panel rounded-2xl p-5 sm:p-6 text-slate-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="text-[11px] font-mono tracking-wide text-slate-500 font-semibold">
            Google Apps Script Bundle
          </div>
          <h2 className="text-lg font-extrabold tracking-tight text-slate-900 mt-1">
            Production Kit ({kit.files.length} Complete Files)
          </h2>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed max-w-2xl">
            Every server `.gs` module, manifest, and HtmlService `.html` file written in full — zero placeholders,
            ready to paste into Google Sheets → Extensions → Apps Script.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {standalone && onBack && (
            <button
              type="button"
              onClick={onBack}
              className="btn-3d-secondary px-4 py-2.5 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[42px]"
            >
              Back to Sign In
            </button>
          )}
          <button
            type="button"
            onClick={handleDownloadZip}
            className="btn-3d-primary inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 min-h-[42px] w-full sm:w-auto"
          >
            <Download className="w-4 h-4" />
            Download Complete .ZIP Bundle
          </button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="overflow-x-auto pb-1">
        <div className="inline-flex items-center p-1 bg-white/85 border border-slate-200/90 rounded-2xl shadow-sm">
          {[
            { id: 'code', label: `Source Files (${kit.files.length})` },
            { id: 'deploy', label: 'Deployment Steps' },
            { id: 'csv', label: 'Sample CSVs' },
            { id: 'tests', label: 'Role Test Checklist' },
            { id: 'limits', label: 'Apps Script Limits' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`px-3.5 py-2 text-xs font-semibold rounded-xl transition-all whitespace-nowrap shrink-0 min-h-[38px] ${
                tab === t.id
                  ? 'bg-gradient-to-b from-indigo-600 to-blue-700 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'code' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          {/* Mobile file selector dropdown + desktop sidebar list */}
          <div className="lg:hidden surface-3d rounded-2xl p-3">
            <label htmlFor="mobileGasFile" className="block text-[11px] font-semibold text-slate-500 mb-1.5">
              Select Source File
            </label>
            <select
              id="mobileGasFile"
              value={currentFile.filename}
              onChange={(e) => setSelectedFile(e.target.value)}
              className="w-full px-3 py-2.5 text-xs font-mono font-semibold border border-slate-300 rounded-xl bg-white min-h-[44px]"
            >
              {kit.files.map((f) => (
                <option key={f.filename} value={f.filename}>
                  {f.filename} ({f.category})
                </option>
              ))}
            </select>
          </div>

          <div className="hidden lg:block lg:col-span-3 surface-3d rounded-2xl p-3 space-y-1 max-h-[70vh] overflow-y-auto roster-scroll">
            {kit.files.map((f) => (
              <button
                key={f.filename}
                type="button"
                onClick={() => setSelectedFile(f.filename)}
                className={`w-full text-left px-3 py-2.5 rounded-xl text-xs flex items-center justify-between transition-all ${
                  f.filename === currentFile.filename
                    ? 'bg-gradient-to-r from-indigo-600 to-blue-600 text-white font-semibold shadow-sm'
                    : 'text-slate-700 hover:bg-indigo-50/60'
                }`}
              >
                <span className="inline-flex items-center gap-2 font-mono truncate">
                  <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-80" />
                  {f.filename}
                </span>
                <span
                  className={`text-[10px] uppercase font-mono ${
                    f.filename === currentFile.filename ? 'text-indigo-200' : 'text-slate-400'
                  }`}
                >
                  {f.category}
                </span>
              </button>
            ))}
          </div>

          <div className="lg:col-span-9 surface-3d rounded-2xl overflow-hidden flex flex-col max-h-[70vh]">
            <div className="px-4 py-3 border-b border-slate-200/80 bg-slate-50/80 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono text-xs font-bold text-slate-900">{currentFile.filename}</div>
                <div className="text-[11px] text-slate-500">{currentFile.description}</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy(currentFile.filename, currentFile.content)}
                  className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl min-h-[38px]"
                >
                  {copiedFile === currentFile.filename ? (
                    <Check className="w-3.5 h-3.5 text-teal-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Copy File
                </button>
                <button
                  type="button"
                  onClick={() => downloadTextFile(currentFile.filename, currentFile.content, 'text/plain;charset=utf-8')}
                  className="btn-3d-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl min-h-[38px]"
                >
                  <Download className="w-3.5 h-3.5 text-indigo-600" />
                  Download
                </button>
              </div>
            </div>
            <pre className="p-4 text-[12px] leading-relaxed font-mono text-slate-100 bg-slate-950 overflow-auto flex-1 roster-scroll">
              <code>{currentFile.content}</code>
            </pre>
          </div>
        </div>
      )}

      {tab === 'deploy' && (
        <div className="surface-3d rounded-2xl divide-y divide-slate-200/80 overflow-hidden">
          {kit.deploymentSteps.map((s) => (
            <div key={s.step} className="p-5 flex items-start gap-4">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-blue-700 text-white font-mono text-xs font-bold flex items-center justify-center shrink-0 shadow-sm">
                {s.step}
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">{s.title}</h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">{s.details}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'csv' && (
        <div className="grid grid-cols-1 gap-4">
          <div className="surface-3d rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200/80 bg-slate-50/80 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-900">Sample Users CSV (sample-users.csv)</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy('sample-users.csv', kit.sampleUsersCsv)}
                  className="btn-3d-secondary px-3 py-1.5 text-xs font-semibold rounded-xl"
                >
                  Copy
                </button>
                <button
                  type="button"
                  onClick={() => downloadTextFile('sample-users.csv', kit.sampleUsersCsv)}
                  className="btn-3d-secondary px-3 py-1.5 text-xs font-semibold rounded-xl"
                >
                  Download
                </button>
              </div>
            </div>
            <pre className="p-4 text-xs font-mono text-slate-100 bg-slate-950 overflow-x-auto roster-scroll">
              {kit.sampleUsersCsv}
            </pre>
          </div>

          <div className="surface-3d rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200/80 bg-slate-50/80 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-900">
                Sample 7-Day Roster CSV (sample-roster-7days.csv)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy('sample-roster-7days.csv', kit.sampleRosterCsv)}
                  className="btn-3d-secondary px-3 py-1.5 text-xs font-semibold rounded-xl"
                >
                  Copy
                </button>
                <button
                  type="button"
                  onClick={() => downloadTextFile('sample-roster-7days.csv', kit.sampleRosterCsv)}
                  className="btn-3d-secondary px-3 py-1.5 text-xs font-semibold rounded-xl"
                >
                  Download
                </button>
              </div>
            </div>
            <pre className="p-4 text-xs font-mono text-slate-100 bg-slate-950 overflow-x-auto roster-scroll">
              {kit.sampleRosterCsv}
            </pre>
          </div>
        </div>
      )}

      {tab === 'tests' && (
        <div className="surface-3d rounded-2xl overflow-hidden">
          {/* Mobile Cards */}
          <div className="md:hidden divide-y divide-slate-100">
            {kit.testChecklist.map((t) => (
              <div key={t.role} className="p-4 space-y-2 text-xs">
                <div className="font-mono font-extrabold text-indigo-700">{t.role}</div>
                <div>
                  <span className="font-semibold text-teal-700">Allowed: </span>
                  <span className="text-slate-700 leading-relaxed">{t.allowedCheck}</span>
                </div>
                <div>
                  <span className="font-semibold text-rose-700">Server-Refused: </span>
                  <span className="text-rose-800 leading-relaxed">{t.blockedCheck}</span>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-semibold w-36">Role</th>
                  <th className="px-4 py-3 font-semibold">Allowed Action Verification</th>
                  <th className="px-4 py-3 font-semibold">Server-Refused Action Verification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {kit.testChecklist.map((t) => (
                  <tr key={t.role} className="align-top hover:bg-indigo-50/30">
                    <td className="px-4 py-3.5 font-mono font-bold text-indigo-700">{t.role}</td>
                    <td className="px-4 py-3.5 text-slate-700 leading-relaxed">{t.allowedCheck}</td>
                    <td className="px-4 py-3.5 text-rose-800 leading-relaxed">{t.blockedCheck}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'limits' && (
        <div className="surface-3d rounded-2xl divide-y divide-slate-200/80 overflow-hidden">
          {kit.limitsGuide.map((item) => (
            <div key={item.limit} className="p-5">
              <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="text-sm font-bold text-slate-900">{item.limit}</h3>
                <span className="text-xs font-mono font-semibold text-indigo-700">· {item.threshold}</span>
              </div>
              <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">{item.mitigation}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
