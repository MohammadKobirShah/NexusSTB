import React from 'react';
import {
  Tv,
  Plug,
  ListVideo,
  Shield,
  ShieldOff,
  Gamepad2,
  LogOut,
  ChevronDown,
  Radio,
} from 'lucide-react';
import type { ActiveTab, PortalConfig, UserState } from '../types';

interface TopNavProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  portals: PortalConfig[];
  activePortal: PortalConfig | null;
  onSelectPortal: (portalId: string) => void;
  user: UserState;
  onToggleProxy: () => void;
  showRemote: boolean;
  onToggleRemote: () => void;
  onLogout: () => void;
}

export const TopNav: React.FC<TopNavProps> = ({
  activeTab,
  setActiveTab,
  portals,
  activePortal,
  onSelectPortal,
  user,
  onToggleProxy,
  showRemote,
  onToggleRemote,
  onLogout,
}) => {
  return (
    <header className="h-14 shrink-0 bg-slate-950/90 backdrop-blur-md border-b border-slate-800/90 px-3 sm:px-5 flex items-center justify-between gap-3 z-30">
      {/* Left: Brand + Active Portal Switcher */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={() => setActiveTab('tv')}
          className="flex items-center gap-2.5 shrink-0 group cursor-pointer"
        >
          <img
            src="/logo.png"
            alt="NexusSTB"
            className="w-8 h-8 rounded-lg ring-1 ring-sky-500/30 shadow-md group-hover:ring-sky-400 transition"
          />
          <div className="text-left hidden sm:block">
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-sm tracking-tight text-white">NexusSTB</span>
              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-400 border border-sky-500/25">
                STB
              </span>
            </div>
          </div>
        </button>

        {/* Active Portal Selector */}
        {portals.length > 0 ? (
          <div className="relative flex items-center">
            <span className="w-2 h-2 rounded-full bg-emerald-400 absolute left-2.5 pointer-events-none" />
            <select
              aria-label="Active Portal"
              value={activePortal?.id || ''}
              onChange={(e) => onSelectPortal(e.target.value)}
              className="bg-slate-900 hover:bg-slate-800/90 text-xs font-medium text-slate-200 border border-slate-700/80 rounded-lg pl-6 pr-7 py-1.5 appearance-none outline-none focus:border-sky-500 max-w-[160px] sm:max-w-[230px] truncate cursor-pointer transition"
            >
              {portals.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.channelCount})
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setActiveTab('portals')}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg bg-amber-500/10 text-amber-300 border border-amber-500/25 hover:bg-amber-500/20 transition cursor-pointer"
          >
            <Radio className="w-3.5 h-3.5" />
            <span>No Portal Connected</span>
          </button>
        )}
      </div>

      {/* Center: Navigation Tabs */}
      <nav className="flex items-center bg-slate-900/90 p-1 rounded-xl border border-slate-800">
        <button
          type="button"
          onClick={() => setActiveTab('tv')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
            activeTab === 'tv'
              ? 'bg-gradient-to-r from-sky-500 to-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Tv className="w-3.5 h-3.5" />
          <span>Live TV</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('portals')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
            activeTab === 'portals'
              ? 'bg-gradient-to-r from-sky-500 to-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Plug className="w-3.5 h-3.5" />
          <span>Portals</span>
          {portals.length > 0 && (
            <span className="text-[10px] px-1.5 rounded-full bg-black/25 text-slate-200">
              {portals.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('playlist')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
            activeTab === 'playlist'
              ? 'bg-gradient-to-r from-sky-500 to-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <ListVideo className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">M3U &amp; Proxy</span>
          <span className="sm:hidden">M3U</span>
        </button>
      </nav>

      {/* Right: Proxy Toggle + Virtual Remote + Logout */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onToggleProxy}
          title={
            user.streamProxy
              ? 'Stream Proxy ON (XOR Encrypted Relay) — Click to switch to Direct 302'
              : 'Stream Proxy OFF (Direct 302 CDN) — Click to enable XOR Proxy'
          }
          className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
            user.streamProxy
              ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30 hover:bg-indigo-500/25'
              : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
          }`}
        >
          {user.streamProxy ? (
            <>
              <Shield className="w-3.5 h-3.5 text-indigo-400" />
              <span>XOR Proxy ON</span>
            </>
          ) : (
            <>
              <ShieldOff className="w-3.5 h-3.5 text-slate-500" />
              <span>Direct 302</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onToggleRemote}
          title="Toggle Virtual STB Remote Control"
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
            showRemote
              ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
              : 'bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-700'
          }`}
        >
          <Gamepad2 className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">Remote</span>
        </button>

        <button
          type="button"
          onClick={onLogout}
          title={`Sign out (${user.username})`}
          className="p-1.5 rounded-lg bg-slate-900 hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 border border-slate-800 hover:border-rose-500/30 transition cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
