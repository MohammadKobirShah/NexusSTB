import React, { useState } from 'react';
import {
  Eye,
  EyeOff,
  Lock,
  ShieldCheck,
  Tv,
  User,
  UserPlus,
  LogIn,
  Radio,
  AlertCircle,
  ArrowLeft,
  Globe,
} from 'lucide-react';
import { api } from '../api';
import type {
  ClientSessionState,
  PublicServerInfo,
  UserState,
} from '../types';

interface AuthScreenProps {
  isSetup: boolean;
  expiredNotice?: boolean;
  publicConfig?: PublicServerInfo | null;
  onBackToPublicTv?: () => void;
  onAuthenticated: (payload: {
    role: 'admin' | 'client';
    user?: UserState;
    client?: ClientSessionState;
    publicConfig?: PublicServerInfo;
  }) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  isSetup,
  expiredNotice,
  publicConfig,
  onBackToPublicTv,
  onAuthenticated,
}) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(
    expiredNotice ? 'Session expired due to inactivity. Please sign in again.' : null
  );

  const brandTitle =
    !isSetup && publicConfig?.serverTitle ? publicConfig.serverTitle : 'NexusSTB';
  const brandSubtitle =
    !isSetup && publicConfig?.serverSubtitle
      ? publicConfig.serverSubtitle
      : 'Stalker Portal Manager & Web Set-Top Box';
  const brandLogo =
    !isSetup && publicConfig?.logoUrl ? publicConfig.logoUrl : '/logo.png';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (isSetup) {
        const res = await api.setupAccount(username, password);
        onAuthenticated({ role: 'admin', user: res.user });
      } else {
        const res = await api.login(username, password);
        onAuthenticated({
          role: res.role,
          user: res.user,
          client: res.client,
          publicConfig: res.publicConfig,
        });
      }
    } catch (err) {
      setError((err as Error).message || 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen nexus-grid-bg flex flex-col items-center justify-center p-4">
      <div className="nexus-page-enter w-full max-w-md space-y-5">
        {/* Brand Header Card */}
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-sky-600 via-blue-600 to-indigo-600 p-5 shadow-[0_24px_60px_-12px_rgba(14,165,233,0.35)] border border-white/20">
          <div className="flex items-center gap-4">
            <img
              src={brandLogo}
              alt={brandTitle}
              className="w-12 h-12 rounded-2xl shadow-lg ring-1 ring-white/25 object-cover bg-slate-950"
            />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-extrabold tracking-tight text-white">
                  {brandTitle}
                </h1>
                <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/15 text-sky-100 border border-white/20">
                  v2.1
                </span>
              </div>
              <p className="text-xs text-sky-100/85 mt-0.5 line-clamp-1">{brandSubtitle}</p>
            </div>
            <div className="ml-auto">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full bg-slate-950/35 text-white border border-white/15">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                {isSetup
                  ? 'First-Run Setup'
                  : publicConfig?.serverMode === 'client_accounts'
                  ? 'Client Portal'
                  : 'Sign In'}
              </span>
            </div>
          </div>
        </div>

        {/* Auth Form Card */}
        <div className="rounded-3xl nexus-glass border border-white/12 overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-800/80 bg-slate-950/40 flex items-center gap-3">
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center ${
                isSetup
                  ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/25'
                  : 'bg-sky-500/15 text-sky-400 border border-sky-500/25'
              }`}
            >
              {isSetup ? <UserPlus className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                {isSetup
                  ? 'Create Administrator Account'
                  : `Sign In to ${brandTitle}`}
              </h2>
              <p className="text-xs text-slate-400">
                {isSetup
                  ? 'One-time setup generates your unique 64-char XOR stream encryption key'
                  : 'Sign in with Administrator or Client Subscriber credentials'}
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            {error && (
              <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs font-medium">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Username
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  required
                  autoFocus
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="w-full bg-slate-950/80 border border-slate-700/80 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/20 rounded-xl py-2.5 pl-10 pr-4 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  minLength={4}
                  autoComplete={isSetup ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 4 characters"
                  className="w-full bg-slate-950/80 border border-slate-700/80 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/20 rounded-xl py-2.5 pl-10 pr-11 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-1"
                  title={showPass ? 'Hide password' : 'Show password'}
                >
                  {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 disabled:opacity-50 text-white font-semibold text-sm shadow-lg shadow-sky-500/20 flex items-center justify-center gap-2 transition cursor-pointer"
            >
              {loading ? (
                <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : isSetup ? (
                <>
                  <UserPlus className="w-4 h-4" />
                  Initialize NexusSTB
                </>
              ) : (
                <>
                  <LogIn className="w-4 h-4" />
                  Sign In
                </>
              )}
            </button>

            {onBackToPublicTv && (
              <button
                type="button"
                onClick={onBackToPublicTv}
                className="w-full py-2.5 px-4 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-emerald-300 border border-emerald-500/30 font-semibold text-xs flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <Globe className="w-3.5 h-3.5" />
                <span>Return to Public Live TV (No Login Needed)</span>
              </button>
            )}
          </form>

          <div className="px-6 py-3.5 bg-slate-950/60 border-t border-slate-800/80 grid grid-cols-3 gap-2 text-[11px] text-slate-400">
            <div className="flex items-center gap-1.5">
              <Tv className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span className="truncate">Web STB Player</span>
            </div>
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="truncate">XOR HLS Proxy</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="truncate">M3U8 Export</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
