import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { apiRequest, appAssetUrl, setAuthToken } from '../api';
import type { AuthStatusData, PublicUser } from '../types';

interface LoginViewProps {
  status: AuthStatusData;
  onAuthenticated: (user: PublicUser, mustChangePwd: boolean) => void;
  onRefreshStatus: () => void;
}

export const LoginView: React.FC<LoginViewProps> = ({
  status,
  onAuthenticated,
}) => {
  const [empId, setEmpId] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiRequest<{ token: string; user: PublicUser; mustChangePwd: boolean }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: { empId, password },
        },
      );
      setAuthToken(res.token);
      onAuthenticated(res.user, res.mustChangePwd);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <header className="bg-[#f4f6f8]/95 backdrop-blur-md border-b border-slate-200/95 px-3.5 sm:px-6 py-3 flex items-center justify-between gap-3 shadow-sm shadow-slate-900/5">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 overflow-hidden">
          <div className="w-9 h-9 rounded-xl bg-white border border-slate-300/80 p-1 flex items-center justify-center shadow-xs shrink-0 overflow-hidden">
            <img
              src={appAssetUrl('assets/aistudio/vertex_logo_00d085fc.jpg')}
              alt="Vertex Global Services logo"
              referrerPolicy="no-referrer"
              className="w-full h-full object-contain"
            />
          </div>
          <div className="min-w-0">
            <div className="text-sm sm:text-base lg:text-lg font-bold tracking-tight text-slate-900 leading-tight truncate">
              Roster &amp; Attendance Desk
            </div>
            <div className="text-[11px] font-semibold text-slate-500 truncate">
              {status.orgName}
            </div>
          </div>
        </div>
        <div className="hidden lg:flex items-center gap-2.5 text-xs text-slate-500 shrink-0 whitespace-nowrap">
          <span>Timezone: {status.timezone}</span>
          <span aria-hidden="true">·</span>
          <span>Auth: {status.authMode}</span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6 lg:p-8">
        <div className="w-full max-w-lg surface-3d rounded-3xl p-6 sm:p-8 flex flex-col justify-center">
          <div className="space-y-5">
            <div>
              <h2 className="text-xl font-bold text-slate-900">Sign in to Roster &amp; Attendance Desk</h2>
              <p className="text-xs text-slate-600 mt-1">
                Enter your Employee ID or Email and password to open your Vertex Global Services workspace.
              </p>
            </div>

              {error && (
                <div className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-xl">{error}</div>
              )}

              <form onSubmit={handlePasswordLogin} className="space-y-3.5">
                <div>
                  <label htmlFor="empIdInput" className="block text-xs font-semibold text-slate-700 mb-1">
                    Employee ID or Email
                  </label>
                  <input
                    id="empIdInput"
                    type="text"
                    value={empId}
                    onChange={(e) => setEmpId(e.target.value)}
                    placeholder="Enter your Employee ID or email"
                    required
                    autoComplete="username"
                    className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-xl bg-white placeholder:text-slate-400 placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-indigo-600"
                  />
                </div>
                <div>
                  <label htmlFor="pwdInput" className="block text-xs font-semibold text-slate-700 mb-1">
                    Password
                  </label>
                  <input
                    id="pwdInput"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    required
                    autoComplete="current-password"
                    className="w-full min-h-[44px] px-3.5 py-2 text-sm border border-slate-300 rounded-xl bg-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="btn-3d-primary w-full min-h-[46px] inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold rounded-xl disabled:opacity-60"
                >
                  <Lock className="w-4 h-4" />
                  {busy ? 'Signing in...' : 'Sign In'}
                </button>
              </form>
            </div>
        </div>
      </main>

      <footer className="border-t border-slate-200/80 bg-[#f4f6f8]/80 px-4 py-3 text-center text-[11px] font-medium text-slate-500">
        Designed &amp; Maintained by Rahul Hajong
      </footer>
    </div>
  );
};
