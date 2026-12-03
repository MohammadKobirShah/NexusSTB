import React from 'react';
import { Tv, MonitorPlay, Plug, ListVideo, Gamepad2 } from 'lucide-react';
import type { ActiveTab } from '../types';

interface MobileBottomNavProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  hasActivePortal: boolean;
  onEnterSmartTvMode: () => void;
  showRemote: boolean;
  onToggleRemote: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  setActiveTab,
  hasActivePortal,
  onEnterSmartTvMode,
  showRemote,
  onToggleRemote,
}) => {
  return (
    <nav className="md:hidden shrink-0 bg-slate-950/95 backdrop-blur-xl border-t border-slate-800/90 px-2 pt-1.5 pb-safe z-40">
      <div className="grid grid-cols-5 gap-1">
        <button
          type="button"
          onClick={() => setActiveTab('tv')}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition cursor-pointer ${
            activeTab === 'tv'
              ? 'text-sky-400 bg-sky-500/10 font-bold'
              : 'text-slate-400 active:bg-slate-900'
          }`}
        >
          <Tv className="w-5 h-5 mb-0.5" />
          <span className="text-[10px]">Live TV</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (hasActivePortal) {
              onEnterSmartTvMode();
            } else {
              setActiveTab('portals');
            }
          }}
          className="flex flex-col items-center justify-center py-1.5 rounded-xl text-slate-400 active:bg-slate-900 transition cursor-pointer"
        >
          <MonitorPlay className="w-5 h-5 mb-0.5 text-indigo-400" />
          <span className="text-[10px]">TV Mode</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('portals')}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition cursor-pointer ${
            activeTab === 'portals'
              ? 'text-sky-400 bg-sky-500/10 font-bold'
              : 'text-slate-400 active:bg-slate-900'
          }`}
        >
          <Plug className="w-5 h-5 mb-0.5" />
          <span className="text-[10px]">Portals</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('playlist')}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition cursor-pointer ${
            activeTab === 'playlist'
              ? 'text-sky-400 bg-sky-500/10 font-bold'
              : 'text-slate-400 active:bg-slate-900'
          }`}
        >
          <ListVideo className="w-5 h-5 mb-0.5" />
          <span className="text-[10px]">M3U</span>
        </button>

        <button
          type="button"
          onClick={onToggleRemote}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition cursor-pointer ${
            showRemote
              ? 'text-amber-300 bg-amber-500/15 font-bold'
              : 'text-slate-400 active:bg-slate-900'
          }`}
        >
          <Gamepad2 className="w-5 h-5 mb-0.5" />
          <span className="text-[10px]">Remote</span>
        </button>
      </div>
    </nav>
  );
};
