import React from 'react';
import {
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  VolumeX,
  Volume2,
  RotateCcw,
  Star,
  Info,
  X,
  RefreshCw,
  Maximize2,
} from 'lucide-react';

interface VirtualRemoteProps {
  onClose: () => void;
  onDigit: (digit: number) => void;
  onChannelStep: (delta: 1 | -1) => void;
  onVolumeStep: (delta: number) => void;
  onToggleMute: () => void;
  isMuted: boolean;
  onRecall: () => void;
  onToggleFavorite: () => void;
  onToggleInfo: () => void;
  onReloadStream: () => void;
  onFullscreen: () => void;
  onToggleTheater: () => void;
}

export const VirtualRemote: React.FC<VirtualRemoteProps> = ({
  onClose,
  onDigit,
  onChannelStep,
  onVolumeStep,
  onToggleMute,
  isMuted,
  onRecall,
  onToggleFavorite,
  onToggleInfo,
  onReloadStream,
  onFullscreen,
  onToggleTheater,
}) => {
  return (
    <div className="fixed bottom-4 right-4 z-50 w-56 rounded-3xl bg-slate-950/95 backdrop-blur-xl border border-slate-700/80 shadow-2xl shadow-black/80 p-4 select-none">
      {/* Remote Top Header */}
      <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-800">
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
          <span className="text-[11px] font-mono font-bold tracking-wider text-slate-300 uppercase">
            MAG-STB Remote
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-500 hover:text-slate-200 p-0.5 rounded cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Power / Reload + Mute + Fullscreen */}
      <div className="grid grid-cols-3 gap-2 mb-3">
        <button
          type="button"
          onClick={onReloadStream}
          title="Reload Stream (R)"
          className="py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-sky-400 flex items-center justify-center cursor-pointer transition active:scale-95"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onToggleMute}
          title="Mute / Unmute (M)"
          className={`py-1.5 rounded-xl border flex items-center justify-center cursor-pointer transition active:scale-95 ${
            isMuted
              ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
              : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300'
          }`}
        >
          {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
        </button>
        <button
          type="button"
          onClick={onFullscreen}
          title="Fullscreen (F)"
          className="py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 flex items-center justify-center cursor-pointer transition active:scale-95"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Numeric Keypad 1-9, Recall, 0, Fav */}
      <div className="grid grid-cols-3 gap-1.5 mb-3">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
          <button
            key={num}
            type="button"
            onClick={() => onDigit(num)}
            className="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 active:bg-sky-500/20 border border-slate-800/90 text-xs font-mono font-bold text-slate-100 cursor-pointer transition active:scale-95"
          >
            {num}
          </button>
        ))}
        <button
          type="button"
          onClick={onRecall}
          title="Last Channel Recall (Backspace)"
          className="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800/90 text-slate-300 flex items-center justify-center cursor-pointer transition active:scale-95"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onDigit(0)}
          className="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 active:bg-sky-500/20 border border-slate-800/90 text-xs font-mono font-bold text-slate-100 cursor-pointer transition active:scale-95"
        >
          0
        </button>
        <button
          type="button"
          onClick={onToggleFavorite}
          title="Toggle Favorite (S)"
          className="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800/90 text-amber-400 flex items-center justify-center cursor-pointer transition active:scale-95"
        >
          <Star className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* D-Pad Navigation (CH+ / CH- / VOL- / VOL+ / OK-INFO) */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-2.5 mb-3">
        <div className="grid grid-cols-3 gap-1.5 items-center">
          <div />
          <button
            type="button"
            onClick={() => onChannelStep(-1)}
            title="Previous Channel (Up Arrow)"
            className="py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 flex flex-col items-center justify-center cursor-pointer active:scale-95"
          >
            <ChevronUp className="w-4 h-4" />
            <span className="text-[9px] font-mono text-slate-400">CH+</span>
          </button>
          <div />

          <button
            type="button"
            onClick={() => onVolumeStep(-0.1)}
            title="Volume Down"
            className="py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 flex flex-col items-center justify-center cursor-pointer active:scale-95"
          >
            <ChevronLeft className="w-4 h-4" />
            <span className="text-[9px] font-mono text-slate-400">VOL-</span>
          </button>

          <button
            type="button"
            onClick={onToggleInfo}
            title="Show OSD Info Banner (I)"
            className="h-11 rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 text-white font-bold text-[10px] flex flex-col items-center justify-center shadow-md cursor-pointer active:scale-95"
          >
            <Info className="w-3.5 h-3.5 mb-0.5" />
            <span>INFO</span>
          </button>

          <button
            type="button"
            onClick={() => onVolumeStep(0.1)}
            title="Volume Up"
            className="py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 flex flex-col items-center justify-center cursor-pointer active:scale-95"
          >
            <ChevronRight className="w-4 h-4" />
            <span className="text-[9px] font-mono text-slate-400">VOL+</span>
          </button>

          <div />
          <button
            type="button"
            onClick={() => onChannelStep(1)}
            title="Next Channel (Down Arrow)"
            className="py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 flex flex-col items-center justify-center cursor-pointer active:scale-95"
          >
            <span className="text-[9px] font-mono text-slate-400">CH-</span>
            <ChevronDown className="w-4 h-4" />
          </button>
          <div />
        </div>
      </div>

      {/* Classic STB 4-Color Function Keys */}
      <div className="grid grid-cols-4 gap-1.5 text-[9px] font-bold text-center">
        <button
          type="button"
          onClick={onToggleFavorite}
          className="py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 cursor-pointer"
        >
          FAV
        </button>
        <button
          type="button"
          onClick={onToggleInfo}
          className="py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 cursor-pointer"
        >
          EPG
        </button>
        <button
          type="button"
          onClick={onToggleTheater}
          className="py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 cursor-pointer"
        >
          WIDE
        </button>
        <button
          type="button"
          onClick={onRecall}
          className="py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 cursor-pointer"
        >
          LAST
        </button>
      </div>
    </div>
  );
};
