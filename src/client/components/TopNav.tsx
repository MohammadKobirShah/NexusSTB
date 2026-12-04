import React, { useEffect, useState } from 'react';
import {
  Tv,
  Plug,
  ListVideo,
  Shield,
  ShieldOff,
  ShieldCheck,
  LockOpen,
  Gamepad2,
  LogOut,
  ChevronDown,
  Radio,
  MonitorPlay,
  Clock,
} from 'lucide-react';
import type { ActiveTab, PortalConfig, UserState } from '../types';
import { formatLocalClock, getLocalTimezoneInfo } from '../timezone';

interface TopNavProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  portals: PortalConfig[];
  activePortal: PortalConfig | null;
  onSelectPortal: (portalId: string) => void;
  user: UserState;
  adultBlockedCount: number;
  onClickAdultFilter: () => void;
  onToggleProxy: () => void;
  showRemote: boolean;
  onToggleRemote: () => void;
  onEnterSmartTvMode: () => void;
  onLogout: () => void;
}

export const TopNav: React.FC<TopNavProps> = ({
  activeTab,
  setActiveTab,
  portals,
  activePortal,
  onSelectPortal,
  user,
  adultBlockedCount,
  onClickAdultFilter,
  onToggleProxy,
  showRemote,
  onToggleRemote,
  onEnterSmartTvMode,
  onLogout,
}) => {
  const activeIdx = activeTab === 'tv' ? 0 : activeTab === 'portals' ? 1 : 2;
  const tzInfo = getLocalTimezoneInfo();
  const [localClock, setLocalClock] = useState(() => formatLocalClock(new Date()));

  useEffect(() => {
    const id = window.setInterval(() => {
      setLocalClock(formatLocalClock(new Date()));
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <header className="h-14 sm:h-[3.65rem] shrink-0 bg-[#050814]/82 backdrop-blur-2xl border-b border-white/[0.075] shadow-[0_10px_36px_-10px_rgba(0,0,0,0.65),inset_0_1px_0_0_rgba(255,255,255,0.06)] px-3 sm:px-5 flex items-center justify-between gap-2 sm:gap-3 z-30">
      {/* Left: Brand + Active Portal Switcher */}
      <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0 flex-1 sm:flex-initial">
        <button
          type="button"
          onClick={() => setActiveTab('tv')}
          className="flex items-center gap-2.5 shrink-0 group cursor-pointer nexus-press"
        >
          <div className="relative">
            <div className="absolute -inset-0.5 rounded-xl bg-gradient-to-tr from-sky-500/40 to-indigo-500/40 blur-[4px] opacity-70 group-hover:opacity-100 transition duration-300" />
            <img
              src="/logo.png"
              alt="NexusSTB"
              className="relative w-8 h-8 sm:w-8.5 sm:h-8.5 rounded-xl ring-1 ring-white/20 shadow-lg object-cover bg-slate-950"
            />
          </div>
          <div className="text-left hidden xs:block sm:block">
            <div className="flex items-center gap-1.5">
              <span className="font-extrabold text-sm tracking-tight bg-gradient-to-r from-white via-slate-100 to-sky-200 bg-clip-text text-transparent">
                NexusSTB
              </span>
              <span className="hidden xl:inline text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md bg-sky-500/12 text-sky-300 border border-sky-400/25">
                v2.1
              </span>
            </div>
          </div>
        </button>

        {/* Active Portal Selector */}
        {portals.length > 0 ? (
          <div className="relative flex items-center min-w-0 group">
            <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)] absolute left-2.5 pointer-events-none" />
            <select
              aria-label="Active Portal"
              value={activePortal?.id || ''}
              onChange={(e) => onSelectPortal(e.target.value)}
              className="bg-slate-900/80 hover:bg-slate-800/90 text-xs font-semibold text-slate-100 border border-white/[0.09] hover:border-sky-400/35 rounded-xl pl-6 pr-7 py-1.5 appearance-none outline-none focus:border-sky-400 max-w-[145px] sm:max-w-[230px] truncate cursor-pointer transition-all duration-200 shadow-inner"
            >
              {portals.map((p) => (
                <option key={p.id} value={p.id} className="bg-slate-950 text-slate-100">
                  {p.name} ({p.channelCount})
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 group-hover:text-sky-300 absolute right-2 pointer-events-none transition-colors" />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setActiveTab('portals')}
            className="nexus-press inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl bg-amber-500/12 text-amber-300 border border-amber-400/25 hover:bg-amber-500/20 cursor-pointer truncate shadow-sm"
          >
            <Radio className="w-3.5 h-3.5 shrink-0 animate-pulse" />
            <span className="truncate">Connect Portal</span>
          </button>
        )}
      </div>

      {/* Center: Smooth Sliding Pill Segmented Navigation */}
      <nav className="hidden md:grid grid-cols-3 relative items-center bg-slate-950/85 p-1 rounded-2xl border border-white/[0.08] shadow-inner min-w-[336px]">
        {/* Animated Gliding Active Pill */}
        <div
          aria-hidden="true"
          style={{ transform: `translate3d(${activeIdx * 100}%, 0, 0)` }}
          className="absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-xl bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-600 shadow-[0_4px_18px_rgba(56,189,248,0.35),inset_0_1px_0_rgba(255,255,255,0.28)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] pointer-events-none"
        />

        <button
          type="button"
          onClick={() => setActiveTab('tv')}
          className={`relative z-10 flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors duration-200 cursor-pointer ${
            activeTab === 'tv' ? 'text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Tv className="w-3.5 h-3.5" />
          <span>Live TV</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('portals')}
          className={`relative z-10 flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors duration-200 cursor-pointer ${
            activeTab === 'portals' ? 'text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Plug className="w-3.5 h-3.5" />
          <span>Portals</span>
          {portals.length > 0 && (
            <span
              className={`text-[10px] font-mono px-1.5 rounded-full transition-colors ${
                activeTab === 'portals'
                  ? 'bg-black/30 text-white'
                  : 'bg-slate-800/90 text-slate-300'
              }`}
            >
              {portals.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('playlist')}
          className={`relative z-10 flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors duration-200 cursor-pointer ${
            activeTab === 'playlist' ? 'text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <ListVideo className="w-3.5 h-3.5" />
          <span>M3U &amp; Proxy</span>
        </button>
      </nav>

      {/* Right: Local Timezone Clock + Adult Filter Shield + TV Mode + Proxy + Remote + Logout */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {/* Live User Local Timezone Clock */}
        <div
          title={`Local Timezone: ${tzInfo.timeZone} (${tzInfo.offsetLabel})`}
          className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900/80 border border-white/[0.08] text-xs font-mono text-slate-200 select-none"
        >
          <Clock className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span className="font-semibold">{localClock}</span>
          <span className="hidden 2xl:inline text-[10px] text-sky-300/90 px-1.5 py-0.2 rounded bg-sky-500/12 border border-sky-400/20">
            {tzInfo.offsetLabel}
          </span>
        </div>

        {/* Parental Control / Adult Filter Shield */}
        <button
          type="button"
          onClick={onClickAdultFilter}
          title={
            user.adultFilterEnabled
              ? `18+ Adult Filter ON${adultBlockedCount > 0 ? ` (${adultBlockedCount} blocked)` : ''} — Password required to turn OFF`
              : '18+ Adult Filter is OFF — Click to immediately Lock & Turn ON'
          }
          className={`nexus-press inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
            user.adultFilterEnabled
              ? 'bg-emerald-500/12 text-emerald-300 border-emerald-400/30 hover:bg-emerald-500/22 shadow-[0_0_16px_-6px_rgba(16,185,129,0.4)]'
              : 'bg-rose-500/15 text-rose-300 border-rose-400/35 hover:bg-rose-500/25 shadow-[0_0_16px_-6px_rgba(244,63,94,0.45)]'
          }`}
        >
          {user.adultFilterEnabled ? (
            <>
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden lg:inline">Safe 18+</span>
              {adultBlockedCount > 0 && (
                <span className="text-[10px] font-mono px-1.5 rounded-md bg-emerald-500/20 text-emerald-200 hidden xl:inline">
                  {adultBlockedCount}
                </span>
              )}
            </>
          ) : (
            <>
              <LockOpen className="w-3.5 h-3.5 text-rose-400" />
              <span className="hidden lg:inline">18+ OFF</span>
            </>
          )}
        </button>

        {activePortal && (
          <button
            type="button"
            onClick={onEnterSmartTvMode}
            title="Launch 10-Foot Smart TV Leanback Mode (D-Pad & Remote Optimized)"
            className="nexus-press hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-sky-500/14 hover:bg-sky-500/25 text-sky-200 border border-sky-400/30 shadow-[0_0_18px_-6px_rgba(56,189,248,0.45)] cursor-pointer"
          >
            <MonitorPlay className="w-3.5 h-3.5 text-sky-400" />
            <span>TV Mode</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleProxy}
          title={
            user.streamProxy
              ? 'Stream Proxy ON (XOR Encrypted Relay) — Click to switch to Direct 302'
              : 'Stream Proxy OFF (Direct 302 CDN) — Click to enable XOR Proxy'
          }
          className={`nexus-press inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
            user.streamProxy
              ? 'bg-indigo-500/14 text-indigo-200 border-indigo-400/30 hover:bg-indigo-500/24'
              : 'bg-slate-900/80 text-slate-400 border-white/[0.08] hover:text-slate-200'
          }`}
        >
          {user.streamProxy ? (
            <>
              <Shield className="w-3.5 h-3.5 text-indigo-400" />
              <span className="hidden xl:inline">XOR Proxy</span>
            </>
          ) : (
            <>
              <ShieldOff className="w-3.5 h-3.5 text-slate-500" />
              <span className="hidden xl:inline">Direct 302</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onToggleRemote}
          title="Toggle Virtual STB Remote Control"
          className={`nexus-press hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
            showRemote
              ? 'bg-sky-500/20 text-sky-200 border-sky-400/40 shadow-[0_0_16px_-6px_rgba(56,189,248,0.5)]'
              : 'bg-slate-900/80 text-slate-300 border-white/[0.08] hover:border-white/20'
          }`}
        >
          <Gamepad2 className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">Remote</span>
        </button>

        <button
          type="button"
          onClick={onLogout}
          title={`Sign out (${user.username})`}
          className="nexus-press p-2 rounded-xl bg-slate-900/80 hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 border border-white/[0.08] hover:border-rose-500/35 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
