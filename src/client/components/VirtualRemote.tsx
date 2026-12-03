import React, { useRef, useState } from 'react';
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
  List,
  Ratio,
  GripHorizontal,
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
  onToggleGuide: () => void;
  onCycleAspect: () => void;
  onReloadStream: () => void;
  onFullscreen: () => void;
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
  onToggleGuide,
  onCycleAspect,
  onReloadStream,
  onFullscreen,
}) => {
  // Draggable position on Desktop/PC
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (window.innerWidth < 768) return;
    const rect = e.currentTarget.parentElement?.getBoundingClientRect();
    if (!rect) return;
    const origX = pos ? pos.x : rect.left;
    const origY = pos ? pos.y : rect.top;
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX, origY };

    const onMove = (ev: PointerEvent) => {
      if (!dragRef.current) return;
      const nx = Math.max(
        8,
        Math.min(
          window.innerWidth - 250,
          dragRef.current.origX + (ev.clientX - dragRef.current.startX)
        )
      );
      const ny = Math.max(
        8,
        Math.min(
          window.innerHeight - 440,
          dragRef.current.origY + (ev.clientY - dragRef.current.startY)
        )
      );
      setPos({ x: nx, y: ny });
    };

    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <>
      {/* Subtle backdrop on mobile so tapping outside dismisses bottom-sheet remote */}
      <div
        onClick={onClose}
        className="md:hidden fixed inset-0 bg-black/60 backdrop-blur-[2px] z-50"
      />

      <div
        style={pos ? { left: `${pos.x}px`, top: `${pos.y}px`, right: 'auto', bottom: 'auto' } : undefined}
        className="fixed inset-x-3 bottom-16 md:inset-x-auto md:bottom-5 md:right-5 z-50 md:w-60 rounded-3xl bg-slate-950/95 backdrop-blur-2xl border border-slate-700/85 shadow-2xl shadow-black/90 p-4 select-none"
      >
        {/* Draggable Remote Top Header */}
        <div
          onPointerDown={handlePointerDown}
          className="flex items-center justify-between mb-3 pb-2 border-b border-slate-800 md:cursor-grab md:active:cursor-grabbing"
        >
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
            <span className="text-[11px] font-mono font-bold tracking-wider text-slate-200 uppercase">
              MAG-STB Remote
            </span>
            <GripHorizontal className="w-3.5 h-3.5 text-slate-600 hidden md:inline ml-1" />
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Top Row: Reload + Mute + Aspect + Fullscreen */}
        <div className="grid grid-cols-4 gap-2 mb-3">
          <button
            type="button"
            onClick={onReloadStream}
            title="Reload Stream (R)"
            className="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-sky-400 flex items-center justify-center cursor-pointer transition active:scale-95"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            title="Mute / Unmute (M)"
            className={`py-2 rounded-xl border flex items-center justify-center cursor-pointer transition active:scale-95 ${
              isMuted
                ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300'
            }`}
          >
            {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onCycleAspect}
            title="Cycle Aspect Ratio (A)"
            className="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-indigo-300 flex items-center justify-center cursor-pointer transition active:scale-95"
          >
            <Ratio className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onFullscreen}
            title="Fullscreen (F)"
            className="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 flex items-center justify-center cursor-pointer transition active:scale-95"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>

        {/* Numeric Keypad 1-9, Recall, 0, Guide */}
        <div className="grid grid-cols-3 gap-1.5 mb-3">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
            <button
              key={num}
              type="button"
              onClick={() => onDigit(num)}
              className="py-2.5 md:py-2 rounded-xl bg-slate-900 hover:bg-slate-800 active:bg-sky-500/25 border border-slate-800/90 text-sm md:text-xs font-mono font-bold text-slate-100 cursor-pointer transition active:scale-95"
            >
              {num}
            </button>
          ))}
          <button
            type="button"
            onClick={onRecall}
            title="Last Channel Recall (Backspace)"
            className="py-2.5 md:py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800/90 text-slate-300 flex items-center justify-center gap-1 text-[10px] font-bold cursor-pointer transition active:scale-95"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>LAST</span>
          </button>
          <button
            type="button"
            onClick={() => onDigit(0)}
            className="py-2.5 md:py-2 rounded-xl bg-slate-900 hover:bg-slate-800 active:bg-sky-500/25 border border-slate-800/90 text-sm md:text-xs font-mono font-bold text-slate-100 cursor-pointer transition active:scale-95"
          >
            0
          </button>
          <button
            type="button"
            onClick={onToggleGuide}
            title="Open Full TV Guide (G)"
            className="py-2.5 md:py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 flex items-center justify-center gap-1 text-[10px] font-bold cursor-pointer transition active:scale-95"
          >
            <List className="w-3.5 h-3.5" />
            <span>GUIDE</span>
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
              className="h-12 rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 text-white font-bold text-[10px] flex flex-col items-center justify-center shadow-md cursor-pointer active:scale-95"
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
        <div className="grid grid-cols-4 gap-1.5 text-[10px] font-bold text-center">
          <button
            type="button"
            onClick={onToggleFavorite}
            className="py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 flex items-center justify-center gap-1 cursor-pointer"
          >
            <Star className="w-3 h-3" />
            <span>FAV</span>
          </button>
          <button
            type="button"
            onClick={onToggleGuide}
            className="py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 cursor-pointer"
          >
            GUIDE
          </button>
          <button
            type="button"
            onClick={onCycleAspect}
            className="py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 cursor-pointer"
          >
            RATIO
          </button>
          <button
            type="button"
            onClick={onRecall}
            className="py-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 cursor-pointer"
          >
            RECALL
          </button>
        </div>
      </div>
    </>
  );
};
