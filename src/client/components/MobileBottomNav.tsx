import React from 'react';
import {
  Tv,
  MonitorPlay,
  Plug,
  ListVideo,
  Gamepad2,
  Crown,
  LogIn,
  LogOut,
} from 'lucide-react';
import type { ActiveTab, ViewerRole } from '../types';

interface MobileBottomNavProps {
  viewerRole: ViewerRole;
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  hasActivePortal: boolean;
  onEnterSmartTvMode: () => void;
  showRemote: boolean;
  onToggleRemote: () => void;
  onOpenLoginModal?: () => void;
  onLogout?: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  viewerRole,
  activeTab,
  setActiveTab,
  hasActivePortal,
  onEnterSmartTvMode,
  showRemote,
  onToggleRemote,
  onOpenLoginModal,
  onLogout,
}) => {
  const isAdmin = viewerRole === 'admin';

  if (!isAdmin) {
    return (
      <nav className="md:hidden shrink-0 bg-[#050814]/88 backdrop-blur-2xl border-t border-white/[0.08] shadow-[0_-10px_32px_rgba(0,0,0,0.6)] px-2 pt-1.5 pb-safe z-40">
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('tv')}
            className="nexus-press relative flex flex-col items-center justify-center py-1.5 rounded-2xl text-sky-300 bg-gradient-to-b from-sky-500/18 to-indigo-500/10 font-bold cursor-pointer"
          >
            <Tv className="w-5 h-5 mb-0.5 text-sky-400" />
            <span className="text-[10px] tracking-tight">Live TV</span>
          </button>

          <button
            type="button"
            disabled={!hasActivePortal}
            onClick={() => {
              if (hasActivePortal) onEnterSmartTvMode();
            }}
            className="nexus-press flex flex-col items-center justify-center py-1.5 rounded-2xl text-slate-400 disabled:opacity-40 cursor-pointer"
          >
            <MonitorPlay className="w-5 h-5 mb-0.5 text-indigo-400" />
            <span className="text-[10px] tracking-tight">TV Mode</span>
          </button>

          <button
            type="button"
            onClick={onToggleRemote}
            className={`nexus-press flex flex-col items-center justify-center py-1.5 rounded-2xl cursor-pointer ${
              showRemote ? 'text-amber-300 bg-amber-500/15 font-bold' : 'text-slate-400'
            }`}
          >
            <Gamepad2 className="w-5 h-5 mb-0.5 text-amber-400" />
            <span className="text-[10px] tracking-tight">Remote</span>
          </button>

          {viewerRole === 'client' ? (
            <button
              type="button"
              onClick={onLogout}
              className="nexus-press flex flex-col items-center justify-center py-1.5 rounded-2xl text-slate-400 cursor-pointer"
            >
              <LogOut className="w-5 h-5 mb-0.5 text-rose-400" />
              <span className="text-[10px] tracking-tight">Sign Out</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenLoginModal}
              className="nexus-press flex flex-col items-center justify-center py-1.5 rounded-2xl text-slate-400 cursor-pointer"
            >
              <LogIn className="w-5 h-5 mb-0.5 text-sky-400" />
              <span className="text-[10px] tracking-tight">Sign In</span>
            </button>
          )}
        </div>
      </nav>
    );
  }

  return (
    <nav className="md:hidden shrink-0 bg-[#050814]/88 backdrop-blur-2xl border-t border-white/[0.08] shadow-[0_-10px_32px_rgba(0,0,0,0.6)] px-2 pt-1.5 pb-safe z-40">
      <div className="grid grid-cols-5 gap-1">
        <button
          type="button"
          onClick={() => setActiveTab('tv')}
          className={`nexus-press relative flex flex-col items-center justify-center py-1.5 rounded-2xl cursor-pointer ${
            activeTab === 'tv'
              ? 'text-sky-300 bg-gradient-to-b from-sky-500/18 to-indigo-500/10 font-bold shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
              : 'text-slate-400 active:bg-white/5'
          }`}
        >
          {activeTab === 'tv' && (
            <span className="absolute top-0.5 w-5 h-0.5 rounded-full bg-sky-400 shadow-[0_0_8px_#38bdf8]" />
          )}
          <Tv
            className={`w-5 h-5 mb-0.5 transition-transform duration-200 ${
              activeTab === 'tv' ? '-translate-y-0.5 scale-105 text-sky-400' : ''
            }`}
          />
          <span className="text-[10px] tracking-tight">Live TV</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('admin')}
          className={`nexus-press relative flex flex-col items-center justify-center py-1.5 rounded-2xl cursor-pointer ${
            activeTab === 'admin'
              ? 'text-amber-300 bg-gradient-to-b from-amber-500/18 to-indigo-500/10 font-bold shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
              : 'text-slate-400 active:bg-white/5'
          }`}
        >
          {activeTab === 'admin' && (
            <span className="absolute top-0.5 w-5 h-0.5 rounded-full bg-amber-400 shadow-[0_0_8px_#fbbf24]" />
          )}
          <Crown
            className={`w-5 h-5 mb-0.5 transition-transform duration-200 ${
              activeTab === 'admin' ? '-translate-y-0.5 scale-105 text-amber-400' : 'text-amber-400/80'
            }`}
          />
          <span className="text-[10px] tracking-tight">Admin</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('portals')}
          className={`nexus-press relative flex flex-col items-center justify-center py-1.5 rounded-2xl cursor-pointer ${
            activeTab === 'portals'
              ? 'text-sky-300 bg-gradient-to-b from-sky-500/18 to-indigo-500/10 font-bold shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
              : 'text-slate-400 active:bg-white/5'
          }`}
        >
          {activeTab === 'portals' && (
            <span className="absolute top-0.5 w-5 h-0.5 rounded-full bg-sky-400 shadow-[0_0_8px_#38bdf8]" />
          )}
          <Plug
            className={`w-5 h-5 mb-0.5 transition-transform duration-200 ${
              activeTab === 'portals' ? '-translate-y-0.5 scale-105 text-sky-400' : ''
            }`}
          />
          <span className="text-[10px] tracking-tight">Portals</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('playlist')}
          className={`nexus-press relative flex flex-col items-center justify-center py-1.5 rounded-2xl cursor-pointer ${
            activeTab === 'playlist'
              ? 'text-sky-300 bg-gradient-to-b from-sky-500/18 to-indigo-500/10 font-bold shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
              : 'text-slate-400 active:bg-white/5'
          }`}
        >
          {activeTab === 'playlist' && (
            <span className="absolute top-0.5 w-5 h-0.5 rounded-full bg-sky-400 shadow-[0_0_8px_#38bdf8]" />
          )}
          <ListVideo
            className={`w-5 h-5 mb-0.5 transition-transform duration-200 ${
              activeTab === 'playlist' ? '-translate-y-0.5 scale-105 text-sky-400' : ''
            }`}
          />
          <span className="text-[10px] tracking-tight">M3U</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (hasActivePortal && !showRemote) {
              onToggleRemote();
            } else {
              onToggleRemote();
            }
          }}
          className={`nexus-press relative flex flex-col items-center justify-center py-1.5 rounded-2xl cursor-pointer ${
            showRemote
              ? 'text-amber-300 bg-amber-500/15 font-bold shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
              : 'text-slate-400 active:bg-white/5'
          }`}
        >
          {showRemote && (
            <span className="absolute top-0.5 w-5 h-0.5 rounded-full bg-amber-400 shadow-[0_0_8px_#fbbf24]" />
          )}
          <Gamepad2
            className={`w-5 h-5 mb-0.5 transition-transform duration-200 ${
              showRemote ? '-translate-y-0.5 scale-105 text-amber-400' : ''
            }`}
          />
          <span className="text-[10px] tracking-tight">Remote</span>
        </button>
      </div>
    </nav>
  );
};
