import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  Search,
  Star,
  History,
  Layers,
  Tv,
  Sparkles,
  Plug,
  CalendarClock,
  Activity,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  ArrowUpDown,
  PanelLeft,
  MonitorPlay,
} from 'lucide-react';
import { api } from '../api';
import { triggerImmediateAudioUnlock } from '../audioUnlocker';
import type {
  AspectRatioMode,
  ChannelItem,
  ChannelStore,
  EpgEntry,
  PortalConfig,
  UserState,
} from '../types';
import { VideoPlayer, type PlayerTelemetry } from './VideoPlayer';
import { TvGuideOverlay } from './TvGuideOverlay';
import { formatEpgRangeLocal, getLocalTimezoneInfo } from '../timezone';

const ASPECT_MODES: AspectRatioMode[] = ['contain', 'fill', 'cover', '4:3'];

interface StbWorkspaceProps {
  activePortal: PortalConfig | null;
  channelStore: ChannelStore | null;
  loadingChannels: boolean;
  user: UserState;
  isBackgroundTab: boolean;
  onReturnToTvTab: () => void;
  isTvMode: boolean;
  setIsTvMode: React.Dispatch<React.SetStateAction<boolean>>;
  onToggleFavorite: (channelId: string) => void;
  onRecordRecent: (channelId: string) => void;
  onLaunchDemo: () => Promise<void>;
  onGoToPortals: () => void;
  onResyncActive: () => Promise<void>;
  remoteActionsRef: React.MutableRefObject<{
    digit: (d: number) => void;
    stepChannel: (delta: 1 | -1) => void;
    stepVolume: (delta: number) => void;
    toggleMute: () => void;
    recall: () => void;
    toggleFavorite: () => void;
    toggleInfo: () => void;
    toggleGuide: () => void;
    cycleAspect: () => void;
    reload: () => void;
    fullscreen: () => void;
    toggleTheater: () => void;
  } | null>;
  isMuted: boolean;
  setIsMuted: React.Dispatch<React.SetStateAction<boolean>>;
  isViewerMode?: boolean;
  clientToken?: string;
  allowStreamExport?: boolean;
  serverBrandTitle?: string;
  onOpenAdminLogin?: () => void;
}

export const StbWorkspace: React.FC<StbWorkspaceProps> = ({
  activePortal,
  channelStore,
  loadingChannels,
  user,
  isBackgroundTab,
  onReturnToTvTab,
  isTvMode,
  setIsTvMode,
  onToggleFavorite,
  onRecordRecent,
  onLaunchDemo,
  onGoToPortals,
  onResyncActive,
  remoteActionsRef,
  isMuted,
  setIsMuted,
  isViewerMode = false,
  clientToken,
  allowStreamExport = true,
  serverBrandTitle,
  onOpenAdminLogin,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('__ALL__');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'lang' | 'number' | 'name' | 'fav'>('lang');
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [previousChannelId, setPreviousChannelId] = useState<string | null>(null);
  const [miniDismissed, setMiniDismissed] = useState(false);

  const [epg, setEpg] = useState<EpgEntry[]>([]);
  const [mobileSubTab, setMobileSubTab] = useState<'channels' | 'epg' | 'info'>('channels');
  const [desktopBottomTab, setDesktopBottomTab] = useState<'epg' | 'diagnostics' | 'closed'>('epg');
  const [showBouquetRailDesktop, setShowBouquetRailDesktop] = useState(true);
  const [theaterMode, setTheaterMode] = useState(false);
  const [guideOverlayOpen, setGuideOverlayOpen] = useState(false);

  const [volume, setVolume] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('nexus_stb_volume'));
      if (Number.isFinite(saved) && saved > 0 && saved <= 1) return saved;
    } catch {
      // ignore
    }
    return 1;
  });
  const [aspectRatio, setAspectRatio] = useState<AspectRatioMode>('contain');

  useEffect(() => {
    try {
      if (volume > 0) {
        localStorage.setItem('nexus_stb_volume', String(volume));
      }
    } catch {
      // ignore
    }
  }, [volume]);
  const [hudMessage, setHudMessage] = useState<string | null>(null);
  const [numericBuffer, setNumericBuffer] = useState('');
  const [osdTrigger, setOsdTrigger] = useState(0);
  const [reloadTrigger, setReloadTrigger] = useState(0);
  const [demoLoading, setDemoLoading] = useState(false);
  const [copiedStream, setCopiedStream] = useState(false);
  const [telemetry, setTelemetry] = useState<PlayerTelemetry | null>(null);

  const fullscreenContainerRef = useRef<HTMLDivElement | null>(null);
  const numericTimerRef = useRef<number | null>(null);
  const hudTimerRef = useRef<number | null>(null);

  const flashHud = useCallback((msg: string) => {
    setHudMessage(msg);
    if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => setHudMessage(null), 1500);
  }, []);

  const cycleAspectRatio = useCallback(() => {
    setAspectRatio((curr) => {
      const next = ASPECT_MODES[(ASPECT_MODES.indexOf(curr) + 1) % ASPECT_MODES.length];
      const labels: Record<AspectRatioMode, string> = {
        contain: 'Aspect: Fit (Original)',
        fill: 'Aspect: 16:9 Stretch',
        cover: 'Aspect: Zoom Fill',
        '4:3': 'Aspect: 4:3 Classic',
      };
      flashHud(labels[next]);
      return next;
    });
  }, [flashHud]);

  const channels = channelStore?.channels || [];
  const favSet = useMemo(
    () => new Set(activePortal ? user.favorites[activePortal.id] || [] : []),
    [activePortal, user.favorites]
  );

  const recentIdsForPortal = useMemo(() => {
    if (!activePortal) return [];
    return (user.recentChannels || [])
      .filter((r) => r.portalId === activePortal.id)
      .map((r) => r.channelId);
  }, [activePortal, user.recentChannels]);

  // Select initial channel when portal channels load
  useEffect(() => {
    if (channels.length === 0) {
      setSelectedChannelId(null);
      return;
    }
    if (!selectedChannelId || !channels.some((c) => c.id === selectedChannelId)) {
      const initial =
        recentIdsForPortal.find((id) => channels.some((c) => c.id === id)) ||
        channels[0].id;
      setSelectedChannelId(initial);
      setMiniDismissed(false);
    }
  }, [activePortal?.id, channels, selectedChannelId, recentIdsForPortal]);

  // Re-enable mini-player whenever user returns to TV tab
  useEffect(() => {
    if (!isBackgroundTab) {
      setMiniDismissed(false);
    }
  }, [isBackgroundTab]);

  const banglaCount = useMemo(
    () => channels.filter((c) => c.lang === 'bangla').length,
    [channels]
  );
  const hindiCount = useMemo(
    () => channels.filter((c) => c.lang === 'hindi').length,
    [channels]
  );
  const adultCount = useMemo(
    () => channels.filter((c) => Boolean(c.censored)).length,
    [channels]
  );

  // Auto-focus 18+ Adult bouquet immediately upon unlocking Adult Filter,
  // and auto-reset back to All Channels immediately upon re-locking!
  const prevAdultFilterRef = useRef<boolean>(user.adultFilterEnabled);
  useEffect(() => {
    const wasEnabled = prevAdultFilterRef.current;
    if (wasEnabled && !user.adultFilterEnabled && adultCount > 0) {
      prevAdultFilterRef.current = false;
      setSelectedCategory('__ADULT__');
      return;
    }
    if (!wasEnabled && user.adultFilterEnabled) {
      prevAdultFilterRef.current = true;
      if (
        selectedCategory === '__ADULT__' ||
        (selectedCategory !== '__ALL__' &&
          selectedCategory !== '__BANGLA__' &&
          selectedCategory !== '__HINDI__' &&
          selectedCategory !== '__FAV__' &&
          selectedCategory !== '__RECENT__' &&
          !(channelStore?.genres || []).some((g) => g.name === selectedCategory))
      ) {
        setSelectedCategory('__ALL__');
      }
    }
  }, [user.adultFilterEnabled, adultCount, selectedCategory, channelStore?.genres]);

  // Filtered & Sorted Channels (Default 'lang' preserves 1st: Bangla, 2nd: Hindi, 3rd: Others!)
  const filteredChannels = useMemo(() => {
    let base: ChannelItem[] = channels;

    if (selectedCategory === '__BANGLA__') {
      base = channels.filter((c) => c.lang === 'bangla');
    } else if (selectedCategory === '__HINDI__') {
      base = channels.filter((c) => c.lang === 'hindi');
    } else if (selectedCategory === '__ADULT__') {
      base = channels.filter((c) => Boolean(c.censored));
    } else if (selectedCategory === '__FAV__') {
      base = channels.filter((c) => favSet.has(c.id));
    } else if (selectedCategory === '__RECENT__') {
      const map = new Map(channels.map((c) => [c.id, c]));
      base = recentIdsForPortal.map((id) => map.get(id)).filter(Boolean) as ChannelItem[];
    } else if (selectedCategory !== '__ALL__') {
      base = channels.filter((c) => c.genre_name === selectedCategory);
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const cleanNum = q.replace(/^#/, '');
      base = base.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          String(c.number) === cleanNum ||
          c.genre_name.toLowerCase().includes(q)
      );
    }

    if (selectedCategory === '__RECENT__' || sortBy === 'lang') {
      // Server already sorted channels in Language Priority order (1st: Bangla, 2nd: Hindi, 3rd: Others)
      return base;
    }

    const copy = [...base];
    if (sortBy === 'name') {
      copy.sort((a, b) => a.name.localeCompare(b.name));
    } else if (sortBy === 'fav') {
      copy.sort((a, b) => {
        const af = favSet.has(a.id) ? 0 : 1;
        const bf = favSet.has(b.id) ? 0 : 1;
        return af - bf || a.number - b.number;
      });
    } else {
      copy.sort((a, b) => a.number - b.number);
    }
    return copy;
  }, [channels, selectedCategory, searchQuery, sortBy, favSet, recentIdsForPortal]);

  useEffect(() => {
    setVisibleLimit(120);
  }, [selectedCategory, searchQuery, sortBy, activePortal?.id]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) || null,
    [channels, selectedChannelId]
  );

  const selectChannel = useCallback(
    (ch: ChannelItem) => {
      setIsMuted(false);
      triggerImmediateAudioUnlock();
      setMiniDismissed(false);
      setSelectedChannelId((prev) => {
        if (prev && prev !== ch.id) {
          setPreviousChannelId(prev);
        }
        return ch.id;
      });
      onRecordRecent(ch.id);
    },
    [onRecordRecent, setIsMuted]
  );

  // Load Short EPG when channel changes
  useEffect(() => {
    if (!activePortal || !activeChannel) {
      setEpg([]);
      return;
    }
    let cancelled = false;
    api
      .getEpg(activePortal.id, activeChannel.id)
      .then((res) => {
        if (!cancelled) setEpg(res.epg || []);
      })
      .catch(() => {
        if (!cancelled) setEpg([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activePortal?.id, activeChannel?.id]);

  useEffect(() => {
    const onReload = () => setReloadTrigger((v) => v + 1);
    window.addEventListener('nexus-reload-stream', onReload);
    return () => window.removeEventListener('nexus-reload-stream', onReload);
  }, []);

  const stepChannel = useCallback(
    (delta: 1 | -1) => {
      const list = filteredChannels.length > 0 ? filteredChannels : channels;
      if (list.length === 0) return;
      const idx = list.findIndex((c) => c.id === selectedChannelId);
      const nextIdx = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
      selectChannel(list[nextIdx]);
    },
    [filteredChannels, channels, selectedChannelId, selectChannel]
  );

  const recallLastChannel = useCallback(() => {
    if (!previousChannelId) return;
    const prevObj = channels.find((c) => c.id === previousChannelId);
    if (prevObj) selectChannel(prevObj);
  }, [previousChannelId, channels, selectChannel]);

  const pushDigit = useCallback(
    (digit: number) => {
      setNumericBuffer((prev) => {
        const next = (prev + String(digit)).slice(0, 4);
        if (numericTimerRef.current) {
          window.clearTimeout(numericTimerRef.current);
        }
        numericTimerRef.current = window.setTimeout(() => {
          const targetNum = Number(next);
          const match =
            channels.find((c) => c.number === targetNum) || channels[targetNum - 1];
          if (match) {
            selectChannel(match);
          }
          setNumericBuffer('');
        }, 1100);
        return next;
      });
    },
    [channels, selectChannel]
  );

  // Expose remote actions to App & VirtualRemote
  useEffect(() => {
    remoteActionsRef.current = {
      digit: pushDigit,
      stepChannel,
      stepVolume: (delta) => {
        setIsMuted(false);
        setVolume((v) => Math.max(0, Math.min(1, Number((v + delta).toFixed(2)))));
      },
      toggleMute: () => setIsMuted((m) => !m),
      recall: recallLastChannel,
      toggleFavorite: () => {
        if (activeChannel) onToggleFavorite(activeChannel.id);
      },
      toggleInfo: () => setOsdTrigger((n) => n + 1),
      toggleGuide: () => {
        if (!isTvMode && !document.fullscreenElement) {
          setIsTvMode(true);
        }
        setGuideOverlayOpen((o) => !o);
      },
      cycleAspect: cycleAspectRatio,
      reload: () => setReloadTrigger((n) => n + 1),
      fullscreen: () => {
        const el = fullscreenContainerRef.current;
        if (!el) return;
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else {
          el.requestFullscreen().catch(() => {});
        }
      },
      toggleTheater: () => setTheaterMode((t) => !t),
    };
  }, [
    remoteActionsRef,
    pushDigit,
    stepChannel,
    recallLastChannel,
    activeChannel,
    onToggleFavorite,
    setIsMuted,
    isTvMode,
    setIsTvMode,
    cycleAspectRatio,
  ]);

  // Global PC + Smart TV Remote Keyboard Handler (active when on Live TV or in TV Mode)
  useEffect(() => {
    if (isBackgroundTab && !isTvMode) return;
    if (guideOverlayOpen) return; // TvGuideOverlay handles its own D-Pad events when open!

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      // Smart TV D-Pad horizontal navigation across Player OSD Control Bar buttons
      const isOsdButtonFocused = target?.dataset?.osdControl === '1';
      if (isOsdButtonFocused) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const allBtns = Array.from(
            document.querySelectorAll<HTMLButtonElement>('button[data-osd-control="1"]')
          ).filter((b) => b.offsetParent !== null);
          const curIdx = allBtns.indexOf(target as HTMLButtonElement);
          if (curIdx >= 0 && allBtns.length > 1) {
            e.preventDefault();
            const nextIdx =
              e.key === 'ArrowRight'
                ? (curIdx + 1) % allBtns.length
                : (curIdx - 1 + allBtns.length) % allBtns.length;
            allBtns[nextIdx]?.focus();
            window.dispatchEvent(new CustomEvent('nexus-keep-osd'));
            return;
          }
        }
        if (e.key === 'Enter' || e.key === ' ') {
          // Let native button click fire on the focused OSD control!
          window.dispatchEvent(new CustomEvent('nexus-keep-osd'));
          return;
        }
        if (e.key === 'Escape' || e.key === 'BrowserBack' || e.key === 'GoBack') {
          e.preventDefault();
          (target as HTMLElement).blur();
          return;
        }
      }

      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        pushDigit(Number(e.key));
        return;
      }

      if (e.key === 'Enter') {
        if (numericBuffer) {
          e.preventDefault();
          if (numericTimerRef.current) window.clearTimeout(numericTimerRef.current);
          const targetNum = Number(numericBuffer);
          const match =
            channels.find((c) => c.number === targetNum) || channels[targetNum - 1];
          if (match) selectChannel(match);
          setNumericBuffer('');
          return;
        }
        // In Smart TV Mode or Fullscreen, pressing OK / Enter opens the Live TV Guide Overlay!
        if (isTvMode || document.fullscreenElement) {
          e.preventDefault();
          setGuideOverlayOpen(true);
          return;
        }
      }

      switch (e.key) {
        case ' ':
        case 'k':
        case 'K':
        case 'MediaPlayPause':
        case 'MediaPlay':
        case 'MediaPause':
          if (target?.tagName !== 'BUTTON' && target?.tagName !== 'A') {
            e.preventDefault();
            window.dispatchEvent(new CustomEvent('nexus-toggle-play'));
          }
          break;
        case 'ArrowUp':
        case 'PageUp':
        case 'ChannelUp':
        case 'MediaTrackPrevious':
          e.preventDefault();
          stepChannel(-1);
          break;
        case 'ArrowDown':
        case 'PageDown':
        case 'ChannelDown':
        case 'MediaTrackNext':
          e.preventDefault();
          stepChannel(1);
          break;
        case 'ArrowLeft':
          if (isTvMode || document.fullscreenElement) {
            e.preventDefault();
            setIsMuted(false);
            setVolume((v) => Math.max(0, Math.min(1, Number((v - 0.05).toFixed(2)))));
          }
          break;
        case 'ArrowRight':
          if (isTvMode || document.fullscreenElement) {
            e.preventDefault();
            setIsMuted(false);
            setVolume((v) => Math.max(0, Math.min(1, Number((v + 0.05).toFixed(2)))));
          }
          break;
        case 'g':
        case 'G':
        case 'ColorF3Blue':
          e.preventDefault();
          if (!isTvMode && !document.fullscreenElement) {
            setIsTvMode(true);
          }
          setGuideOverlayOpen((o) => !o);
          break;
        case 'Escape':
        case 'BrowserBack':
        case 'GoBack':
          if (isTvMode && !document.fullscreenElement) {
            e.preventDefault();
            setIsTvMode(false);
          }
          break;
        case 'Backspace':
          e.preventDefault();
          recallLastChannel();
          break;
        case 'a':
        case 'A':
        case 'ColorF1Green':
          e.preventDefault();
          cycleAspectRatio();
          break;
        case 't':
        case 'T':
          if (!isTvMode && !document.fullscreenElement) {
            e.preventDefault();
            setTheaterMode((v) => !v);
          }
          break;
        case 'm':
        case 'M':
          e.preventDefault();
          setIsMuted((m) => !m);
          break;
        case 'f':
        case 'F':
          e.preventDefault();
          remoteActionsRef.current?.fullscreen();
          break;
        case 's':
        case 'S':
        case 'ColorF2Yellow':
          if (activeChannel) {
            e.preventDefault();
            onToggleFavorite(activeChannel.id);
          }
          break;
        case 'i':
        case 'I':
        case 'Info':
          e.preventDefault();
          setOsdTrigger((n) => n + 1);
          window.setTimeout(() => {
            const firstBtn = document.querySelector<HTMLButtonElement>(
              'button[data-osd-primary="1"]'
            );
            firstBtn?.focus();
          }, 40);
          break;
        case 'r':
        case 'R':
        case 'ColorF0Red':
          if (!e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            setReloadTrigger((n) => n + 1);
          }
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isBackgroundTab,
    isTvMode,
    setIsTvMode,
    guideOverlayOpen,
    pushDigit,
    numericBuffer,
    channels,
    selectChannel,
    stepChannel,
    recallLastChannel,
    cycleAspectRatio,
    activeChannel,
    onToggleFavorite,
    remoteActionsRef,
    setIsMuted,
  ]);

  // If user is on Portals or M3U tab, render ONLY the persistent Floating Mini-Player!
  if (isBackgroundTab) {
    if (!activePortal || !activeChannel || miniDismissed) return null;
    return (
      <VideoPlayer
        portalId={activePortal.id}
        channel={activeChannel}
        epg={epg}
        isFavorite={favSet.has(activeChannel.id)}
        onToggleFavorite={() => onToggleFavorite(activeChannel.id)}
        onPrevChannel={() => stepChannel(-1)}
        onNextChannel={() => stepChannel(1)}
        onRecallChannel={recallLastChannel}
        numericBuffer=""
        theaterMode={false}
        onToggleTheater={() => {}}
        isTvMode={false}
        onExitTvMode={() => {}}
        onOpenGuideOverlay={() => {}}
        isGuideOverlayOpen={false}
        miniMode={true}
        onExpandFromMini={onReturnToTvTab}
        onCloseMini={() => setMiniDismissed(true)}
        volume={volume}
        onVolumeChange={setVolume}
        isMuted={isMuted}
        onToggleMute={() => setIsMuted((m) => !m)}
        aspectRatio={aspectRatio}
        onCycleAspectRatio={cycleAspectRatio}
        primaryLanguage={user.primaryLanguage}
        secondaryLanguage={user.secondaryLanguage}
        osdTrigger={osdTrigger}
        reloadTrigger={reloadTrigger}
        hudMessage={null}
        fullscreenContainerRef={fullscreenContainerRef}
      />
    );
  }

  // Empty State when no portal is connected yet
  if (!activePortal) {
    return (
      <div className="nexus-page-enter flex-1 flex items-center justify-center p-4 sm:p-6 overflow-y-auto">
        <div className="max-w-xl w-full rounded-3xl nexus-card-premium p-6 sm:p-9 text-center">
          <div className="relative w-16 h-16 mx-auto mb-5">
            <div className="absolute -inset-2 rounded-3xl bg-gradient-to-tr from-sky-500/30 to-indigo-500/30 blur-xl" />
            <div className="relative w-16 h-16 rounded-2xl bg-gradient-to-br from-sky-500/20 to-indigo-500/20 border border-sky-400/35 flex items-center justify-center shadow-lg">
              <Tv className="w-8 h-8 text-sky-400" />
            </div>
          </div>
          <h2 className="text-lg sm:text-xl font-extrabold tracking-tight text-white mb-2">
            Welcome to {serverBrandTitle || 'NexusSTB'} Live TV
          </h2>
          {isViewerMode ? (
            <>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed mb-6">
                No Live TV bouquets have been published on this server yet. Please check
                back shortly, or sign in as Administrator to connect a playlist.
              </p>
              {onOpenAdminLogin && (
                <div className="flex items-center justify-center">
                  <button
                    type="button"
                    onClick={onOpenAdminLogin}
                    className="nexus-press px-5 py-3 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-100 border border-white/15 hover:border-sky-400/40 font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Plug className="w-4 h-4 text-sky-400" />
                    <span>Administrator Sign In</span>
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed mb-6">
                Adaptive Live TV Player crafted for <strong>Mobile Touch</strong>,{' '}
                <strong>Smart TV D-Pad</strong>, and <strong>PC Workstation</strong>.
                Connect your Stalker Portal or launch the built-in Demo STB Bouquet
                instantly.
              </p>

              <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={demoLoading}
                  onClick={async () => {
                    setDemoLoading(true);
                    try {
                      await onLaunchDemo();
                    } finally {
                      setDemoLoading(false);
                    }
                  }}
                  className="nexus-press w-full sm:w-auto px-5 py-3 rounded-xl bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 text-white font-bold text-sm shadow-[0_8px_28px_-6px_rgba(56,189,248,0.5)] flex items-center justify-center gap-2 cursor-pointer"
                >
                  {demoLoading ? (
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>Launch Demo STB Bouquet</span>
                </button>

                <button
                  type="button"
                  onClick={onGoToPortals}
                  className="nexus-press w-full sm:w-auto px-5 py-3 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-100 border border-white/10 hover:border-sky-400/35 font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Plug className="w-4 h-4 text-sky-400" />
                  <span>Connect Stalker Portal</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const m3uStreamDirectLink = activeChannel
    ? `${window.location.origin}/playlist.m3u?id=${encodeURIComponent(
        activeChannel.id
      )}&portal=${encodeURIComponent(activePortal.id)}${
        clientToken ? `&ctoken=${encodeURIComponent(clientToken)}` : ''
      }`
    : '';

  const mobileCategoryPills = [
    { key: '__ALL__', label: `All (${channels.length})` },
    ...(banglaCount > 0
      ? [{ key: '__BANGLA__', label: `🇧🇩 Bangla (${banglaCount})` }]
      : []),
    ...(hindiCount > 0
      ? [{ key: '__HINDI__', label: `🇮🇳 Hindi (${hindiCount})` }]
      : []),
    ...(adultCount > 0
      ? [{ key: '__ADULT__', label: `🔞 18+ Adult (${adultCount})` }]
      : []),
    { key: '__FAV__', label: `★ Favs (${favSet.size})` },
    { key: '__RECENT__', label: `↺ Recent (${recentIdsForPortal.length})` },
    ...(channelStore?.genres || []).map((g) => ({
      key: g.name,
      label: `${g.isAdult ? '🔞 ' : ''}${g.name} (${g.count})`,
    })),
  ];

  // ─── Adaptive 3-Form-Factor Layout ──────────────────────────────────────────
  // Mobile (< lg): flex-col -> Sticky Video at TOP, Swipeable Chips + Channels BELOW!
  // Desktop (>= lg): lg:flex-row-reverse -> Video Stage on RIGHT, Bouquet/Channel Dock on LEFT!
  // Smart TV Mode (isTvMode): fixed inset-0 full-bleed 10-foot leanback mode with TvGuideOverlay!
  return (
    <div
      className={
        isTvMode
          ? 'fixed inset-0 z-50 bg-black flex flex-col overflow-hidden'
          : 'flex-1 flex flex-col lg:flex-row-reverse min-h-0 overflow-hidden'
      }
    >
      {/* ── STAGE 1: Video Player + Fullscreen/SmartTV Guide Overlay + Desktop EPG Dock ── */}
      <main
        className={
          isTvMode
            ? 'w-full h-full flex-1 min-h-0 relative'
            : 'w-full shrink-0 lg:shrink lg:flex-1 flex flex-col min-w-0 lg:min-h-0 lg:p-3 xl:p-4 lg:gap-3 lg:overflow-hidden'
        }
      >
        {/* Fullscreen Container wraps BOTH VideoPlayer AND TvGuideOverlay so Guide works inside Fullscreen! */}
        <div
          ref={fullscreenContainerRef}
          className={`relative w-full ${
            isTvMode
              ? 'h-full flex-1'
              : 'lg:flex-1 lg:min-h-0 flex items-center justify-center'
          }`}
        >
          <VideoPlayer
            portalId={activePortal.id}
            channel={activeChannel}
            epg={epg}
            isFavorite={activeChannel ? favSet.has(activeChannel.id) : false}
            onToggleFavorite={() => {
              if (activeChannel) onToggleFavorite(activeChannel.id);
            }}
            onPrevChannel={() => stepChannel(-1)}
            onNextChannel={() => stepChannel(1)}
            onRecallChannel={recallLastChannel}
            numericBuffer={numericBuffer}
            theaterMode={theaterMode}
            onToggleTheater={() => setTheaterMode((v) => !v)}
            isTvMode={isTvMode}
            onExitTvMode={() => {
              setGuideOverlayOpen(false);
              setIsTvMode(false);
            }}
            onOpenGuideOverlay={() => setGuideOverlayOpen(true)}
            isGuideOverlayOpen={guideOverlayOpen}
            volume={volume}
            onVolumeChange={(v) => {
              setIsMuted(false);
              setVolume(v);
            }}
            isMuted={isMuted}
            onToggleMute={() => setIsMuted((m) => !m)}
            aspectRatio={aspectRatio}
            onCycleAspectRatio={cycleAspectRatio}
            primaryLanguage={user.primaryLanguage}
            secondaryLanguage={user.secondaryLanguage}
            osdTrigger={osdTrigger}
            reloadTrigger={reloadTrigger}
            hudMessage={hudMessage}
            fullscreenContainerRef={fullscreenContainerRef}
            onTelemetryChange={setTelemetry}
          />

          {/* Translucent 10-Foot Smart TV & Fullscreen Live Guide Overlay */}
          <TvGuideOverlay
            open={guideOverlayOpen}
            onClose={() => setGuideOverlayOpen(false)}
            portalId={activePortal.id}
            portalName={activePortal.name}
            channels={channels}
            genres={channelStore?.genres || []}
            favSet={favSet}
            recentIds={recentIdsForPortal}
            selectedCategory={selectedCategory}
            onSelectCategory={setSelectedCategory}
            selectedChannelId={selectedChannelId}
            onSelectChannel={(ch) => {
              selectChannel(ch);
            }}
            onToggleFavorite={onToggleFavorite}
          />
        </div>

        {/* Desktop Compact Bottom EPG & Stream Bar (Zero page scroll!) */}
        {!isTvMode && activeChannel && (
          <div className="hidden lg:flex flex-col shrink-0 rounded-2xl nexus-card-premium overflow-hidden">
            <div className="px-3.5 py-2 bg-slate-950/65 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setDesktopBottomTab((t) => (t === 'epg' ? 'closed' : 'epg'))
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    desktopBottomTab === 'epg'
                      ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <CalendarClock className="w-3.5 h-3.5" />
                  <span>Live EPG ({getLocalTimezoneInfo().offsetLabel})</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDesktopBottomTab((t) =>
                      t === 'diagnostics' ? 'closed' : 'diagnostics'
                    )
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    desktopBottomTab === 'diagnostics'
                      ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>Stream Info &amp; Hotkeys</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsTvMode(true);
                    setGuideOverlayOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-300 hover:bg-slate-800 transition cursor-pointer"
                >
                  <MonitorPlay className="w-3.5 h-3.5 text-sky-400" />
                  <span>Leanback Guide (G)</span>
                </button>
              </div>

              {allowStreamExport && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(m3uStreamDirectLink);
                      setCopiedStream(true);
                      setTimeout(() => setCopiedStream(false), 1800);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-[11px] font-medium text-slate-300 cursor-pointer"
                  >
                    {copiedStream ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" />
                        <span className="text-emerald-300">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3 text-sky-400" />
                        <span>Copy Stream URL</span>
                      </>
                    )}
                  </button>

                  <a
                    href={`vlc://${m3uStreamDirectLink}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-[11px] font-semibold text-amber-300"
                    title="Open stream in VLC Media Player"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>VLC</span>
                  </a>
                </div>
              )}
            </div>

            {desktopBottomTab === 'epg' && (
              <div className="px-3.5 py-2.5 border-t border-slate-800/80 overflow-x-auto">
                {epg.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No EPG schedule reported for{' '}
                    <strong className="text-slate-200">{activeChannel.name}</strong>.
                  </p>
                ) : (
                  <div className="flex gap-2.5 min-w-max">
                    {epg.slice(0, 5).map((prog, idx) => (
                      <div
                        key={prog.id}
                        className={`w-64 p-2.5 rounded-xl border shrink-0 ${
                          idx === 0
                            ? 'bg-sky-500/10 border-sky-500/30'
                            : 'bg-slate-950/60 border-slate-800/80'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-0.5">
                          <span className="text-[10px] font-mono text-sky-400 font-semibold">
                            {formatEpgRangeLocal(prog)}
                          </span>
                          {idx === 0 && (
                            <span className="text-[9px] font-bold uppercase px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300">
                              LIVE
                            </span>
                          )}
                        </div>
                        <h4 className="text-xs font-bold text-slate-100 truncate">
                          {prog.name}
                        </h4>
                        {prog.descr && (
                          <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-1">
                            {prog.descr}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {desktopBottomTab === 'diagnostics' && (
              <div className="px-3.5 py-2.5 border-t border-slate-800/80 flex items-center justify-between gap-4 flex-wrap text-xs">
                <div className="flex items-center gap-4">
                  <span>
                    <span className="text-slate-500">Engine:</span>{' '}
                    <strong className="font-mono text-sky-300">
                      {telemetry?.engine || 'Auto'}
                    </strong>
                  </span>
                  <span>
                    <span className="text-slate-500">Delivery:</span>{' '}
                    <strong className="font-mono text-indigo-300">
                      {telemetry?.deliveryMode || 'XOR Proxy'}
                    </strong>
                  </span>
                  <span>
                    <span className="text-slate-500">Resolution:</span>{' '}
                    <strong className="font-mono text-emerald-300">
                      {telemetry?.resolution || 'Adaptive'}
                    </strong>
                  </span>
                </div>

                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      ↑/↓
                    </kbd>{' '}
                    Zap
                  </span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      0-9
                    </kbd>{' '}
                    CH#
                  </span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      Wheel
                    </kbd>{' '}
                    Vol
                  </span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      A
                    </kbd>{' '}
                    Aspect
                  </span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      G
                    </kbd>{' '}
                    TV Guide
                  </span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      F
                    </kbd>{' '}
                    Fullscreen
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* ── STAGE 2: Channel & Bouquet Browser (Below Video on Mobile, Left Dock on PC!) ── */}
      {!isTvMode && !theaterMode && (
        <div
          className={`flex-1 lg:flex-initial flex flex-col lg:flex-row min-h-0 overflow-hidden bg-[#050814]/82 backdrop-blur-2xl lg:border-r border-white/[0.075] transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            showBouquetRailDesktop
              ? 'lg:w-[440px] xl:w-[480px]'
              : 'lg:w-[300px] xl:w-[320px]'
          }`}
        >
          {/* Mobile Sub-Navigation Bar (Channels | Live EPG | Stream Info) with Sliding Pill */}
          <div className="lg:hidden shrink-0 border-b border-white/[0.07] bg-[#040711]/95">
            <div className="relative grid grid-cols-3 p-1.5 m-1.5 rounded-2xl bg-slate-950/90 border border-white/[0.07]">
              <div
                aria-hidden="true"
                style={{
                  transform: `translate3d(${
                    mobileSubTab === 'channels'
                      ? 0
                      : mobileSubTab === 'epg'
                        ? 100
                        : 200
                  }%, 0, 0)`,
                }}
                className="absolute top-1.5 bottom-1.5 left-1.5 w-[calc((100%-0.75rem)/3)] rounded-xl bg-gradient-to-r from-sky-500/25 to-indigo-500/25 border border-sky-400/35 shadow-[0_4px_14px_rgba(56,189,248,0.2)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] pointer-events-none"
              />
              <button
                type="button"
                onClick={() => setMobileSubTab('channels')}
                className={`relative z-10 py-1.5 rounded-xl text-xs font-bold transition-colors duration-200 cursor-pointer ${
                  mobileSubTab === 'channels' ? 'text-sky-200' : 'text-slate-400'
                }`}
              >
                Channels ({filteredChannels.length})
              </button>
              <button
                type="button"
                onClick={() => setMobileSubTab('epg')}
                className={`relative z-10 py-1.5 rounded-xl text-xs font-bold transition-colors duration-200 cursor-pointer ${
                  mobileSubTab === 'epg' ? 'text-sky-200' : 'text-slate-400'
                }`}
              >
                Live EPG ({epg.length})
              </button>
              <button
                type="button"
                onClick={() => setMobileSubTab('info')}
                className={`relative z-10 py-1.5 rounded-xl text-xs font-bold transition-colors duration-200 cursor-pointer ${
                  mobileSubTab === 'info' ? 'text-sky-200' : 'text-slate-400'
                }`}
              >
                Stream &amp; VLC
              </button>
            </div>

            {/* Mobile Horizontal Swipeable Bouquet Chips */}
            {mobileSubTab === 'channels' && (
              <div className="flex items-center gap-1.5 px-2.5 pb-2.5 overflow-x-auto no-scrollbar">
                {mobileCategoryPills.map((pill) => {
                  const active = selectedCategory === pill.key;
                  return (
                    <button
                      key={pill.key}
                      type="button"
                      onClick={(e) => {
                        setSelectedCategory(pill.key);
                        e.currentTarget.scrollIntoView({
                          behavior: 'smooth',
                          inline: 'center',
                          block: 'nearest',
                        });
                      }}
                      className={`nexus-press shrink-0 px-3.5 py-1.5 rounded-full text-xs font-semibold border cursor-pointer ${
                        active
                          ? 'bg-gradient-to-r from-sky-500 to-indigo-600 text-white border-sky-400/60 font-bold shadow-[0_4px_14px_rgba(56,189,248,0.35)]'
                          : 'bg-slate-900/85 text-slate-300 border-white/[0.07] hover:border-white/15'
                      }`}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Mobile EPG View */}
          {mobileSubTab === 'epg' && (
            <div className="lg:hidden flex-1 overflow-y-auto p-3 space-y-2.5">
              {epg.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  No EPG program schedule available for this channel.
                </div>
              ) : (
                epg.map((prog, idx) => (
                  <div
                    key={prog.id}
                    className={`p-3.5 rounded-2xl border ${
                      idx === 0
                        ? 'bg-sky-500/10 border-sky-500/35'
                        : 'bg-slate-900/80 border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-mono font-bold text-sky-400">
                        {prog.time} {prog.timeTo ? `– ${prog.timeTo}` : ''}
                      </span>
                      {idx === 0 && (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300">
                          Now Playing
                        </span>
                      )}
                    </div>
                    <h4 className="text-sm font-bold text-white">{prog.name}</h4>
                    {prog.descr && (
                      <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                        {prog.descr}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* Mobile Stream Info & External Player View */}
          {mobileSubTab === 'info' && activeChannel && (
            <div className="lg:hidden flex-1 overflow-y-auto p-4 space-y-3">
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                  <div className="text-[10px] uppercase text-slate-500 font-bold">Engine</div>
                  <div className="font-mono text-sky-300 font-bold mt-0.5">
                    {telemetry?.engine || 'Auto'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                  <div className="text-[10px] uppercase text-slate-500 font-bold">
                    Resolution
                  </div>
                  <div className="font-mono text-emerald-300 font-bold mt-0.5">
                    {telemetry?.resolution || 'Adaptive'}
                  </div>
                </div>
              </div>

              {allowStreamExport && (
                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(m3uStreamDirectLink);
                      setCopiedStream(true);
                      setTimeout(() => setCopiedStream(false), 1800);
                    }}
                    className="flex-1 py-3 rounded-xl bg-sky-500 text-slate-950 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {copiedStream ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    <span>{copiedStream ? 'Copied Stream Link' : 'Copy Stream URL'}</span>
                  </button>

                  <a
                    href={`vlc://${m3uStreamDirectLink}`}
                    className="px-4 py-3 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-300 font-bold text-xs flex items-center justify-center gap-1.5"
                  >
                    <ExternalLink className="w-4 h-4" />
                    <span>Open in VLC</span>
                  </a>
                </div>
              )}

              <p className="text-[11px] text-slate-400 text-center pt-1">
                Tip: Swipe left/right on the video player to switch channels!
              </p>
            </div>
          )}

          {/* Desktop Column 1: Collapsible Bouquet / Genre Rail */}
          {showBouquetRailDesktop && (
            <aside className="hidden lg:flex w-44 shrink-0 border-r border-slate-800/80 flex-col min-h-0 bg-slate-950/80">
              <div className="px-3 py-2.5 border-b border-slate-800/80 text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-sky-400" />
                  <span>Bouquets</span>
                </span>
              </div>

              <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('__ALL__')}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                    selectedCategory === '__ALL__'
                      ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30 font-semibold'
                      : 'text-slate-300 hover:bg-slate-900'
                  }`}
                >
                  <span className="truncate">All Channels</span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {channels.length}
                  </span>
                </button>

                {banglaCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedCategory('__BANGLA__')}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                      selectedCategory === '__BANGLA__'
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 font-semibold'
                        : 'text-emerald-200/90 hover:bg-slate-900'
                    }`}
                  >
                    <span className="truncate">🇧🇩 Bangla TV</span>
                    <span className="text-[10px] font-mono text-emerald-400">
                      {banglaCount}
                    </span>
                  </button>
                )}

                {hindiCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedCategory('__HINDI__')}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                      selectedCategory === '__HINDI__'
                        ? 'bg-amber-500/15 text-amber-300 border border-amber-500/35 font-semibold'
                        : 'text-amber-200/90 hover:bg-slate-900'
                    }`}
                  >
                    <span className="truncate">🇮🇳 Hindi TV</span>
                    <span className="text-[10px] font-mono text-amber-400">
                      {hindiCount}
                    </span>
                  </button>
                )}

                {adultCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedCategory('__ADULT__')}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                      selectedCategory === '__ADULT__'
                        ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40 font-bold'
                        : 'text-rose-300 hover:bg-slate-900'
                    }`}
                  >
                    <span className="truncate">🔞 18+ Adult</span>
                    <span className="text-[10px] font-mono text-rose-400">
                      {adultCount}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setSelectedCategory('__FAV__')}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                    selectedCategory === '__FAV__'
                      ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold'
                      : 'text-slate-300 hover:bg-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <Star className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    Favorites
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {favSet.size}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedCategory('__RECENT__')}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                    selectedCategory === '__RECENT__'
                      ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-semibold'
                      : 'text-slate-300 hover:bg-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <History className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                    Recent
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {recentIdsForPortal.length}
                  </span>
                </button>

                <div className="my-1.5 border-t border-slate-800/80" />

                {(channelStore?.genres || []).map((g) => (
                  <button
                    key={g.name}
                    type="button"
                    onClick={() => setSelectedCategory(g.name)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition cursor-pointer ${
                      selectedCategory === g.name
                        ? g.isAdult
                          ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40 font-semibold'
                          : 'bg-sky-500/15 text-sky-300 border border-sky-500/30 font-semibold'
                        : g.isAdult
                          ? 'text-rose-300/90 hover:text-rose-200 hover:bg-slate-900'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                    }`}
                  >
                    <span className="truncate text-left">
                      {g.isAdult ? `🔞 ${g.name}` : g.name}
                    </span>
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                      {g.count}
                    </span>
                  </button>
                ))}
              </div>
            </aside>
          )}

          {/* Channel Search + Sort + Scrollable Channel List (Desktop Always, Mobile when mobileSubTab === 'channels') */}
          <div
            className={`flex-1 flex flex-col min-w-0 min-h-0 ${
              mobileSubTab !== 'channels' ? 'hidden lg:flex' : 'flex'
            }`}
          >
            <div className="p-2 border-b border-slate-800/80 bg-slate-950/60 flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowBouquetRailDesktop((v) => !v)}
                title={showBouquetRailDesktop ? 'Collapse Bouquet Column' : 'Show Bouquet Column'}
                className="hidden lg:inline-flex p-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-sky-400 cursor-pointer shrink-0"
              >
                <PanelLeft className="w-3.5 h-3.5" />
              </button>

              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search channel or #..."
                  className="w-full bg-slate-900 border border-slate-800 focus:border-sky-500 rounded-lg py-2 lg:py-1.5 pl-8 pr-2.5 text-xs text-slate-100 placeholder:text-slate-500 outline-none"
                />
              </div>

              <button
                type="button"
                onClick={() =>
                  setSortBy((s) =>
                    s === 'lang'
                      ? 'number'
                      : s === 'number'
                        ? 'name'
                        : s === 'name'
                          ? 'fav'
                          : 'lang'
                  )
                }
                title={`Sort: ${
                  sortBy === 'lang'
                    ? 'Primary Bangla → Hindi → #'
                    : sortBy === 'number'
                      ? 'Channel #'
                      : sortBy === 'name'
                        ? 'A-Z'
                        : 'Favorites First'
                }`}
                className="px-2.5 py-2 lg:py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] font-mono text-slate-300 flex items-center gap-1 cursor-pointer shrink-0"
              >
                <ArrowUpDown className="w-3 h-3 text-sky-400" />
                <span>
                  {sortBy === 'lang'
                    ? 'BD→HI'
                    : sortBy === 'number'
                      ? '#'
                      : sortBy === 'name'
                        ? 'A-Z'
                        : '★'}
                </span>
              </button>
            </div>

            <div
              className="flex-1 overflow-y-auto p-2 lg:p-1.5 space-y-1"
              onScroll={(e) => {
                const el = e.currentTarget;
                if (el.scrollTop + el.clientHeight >= el.scrollHeight - 160) {
                  setVisibleLimit((prev) =>
                    prev < filteredChannels.length ? prev + 120 : prev
                  );
                }
              }}
            >
              {loadingChannels ? (
                <div className="p-2 space-y-2">
                  {Array.from({ length: 8 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl border border-white/[0.04] bg-white/[0.015]"
                    >
                      <div className="w-6 h-3.5 rounded nexus-shimmer shrink-0" />
                      <div className="w-8 h-8 rounded-lg nexus-shimmer shrink-0" />
                      <div className="flex-1 space-y-1.5">
                        <div className="h-3 w-3/4 rounded nexus-shimmer" />
                        <div className="h-2.5 w-1/2 rounded nexus-shimmer" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : filteredChannels.length === 0 ? (
                <div className="py-10 px-4 text-center space-y-3">
                  <p className="text-xs text-slate-400">
                    {channels.length === 0
                      ? 'No channels synced for this portal yet.'
                      : 'No channels match your filter.'}
                  </p>
                  {channels.length === 0 && !isViewerMode && (
                    <button
                      type="button"
                      onClick={onResyncActive}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-500 text-slate-950 font-bold text-xs cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Sync Channels Now
                    </button>
                  )}
                </div>
              ) : (
                filteredChannels.slice(0, visibleLimit).map((ch) => {
                  const isSelected = ch.id === selectedChannelId;
                  const isFav = favSet.has(ch.id);

                  return (
                    <div
                      key={ch.id}
                      onMouseEnter={() => {
                        if (activePortal.type === 'm3u') {
                          api.prefetchStream(activePortal.id, ch.id);
                        }
                      }}
                      onClick={() => selectChannel(ch)}
                      className={`relative group flex items-center gap-2.5 px-3 lg:px-2.5 py-2.5 lg:py-2 rounded-xl cursor-pointer border transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        isSelected
                          ? 'bg-gradient-to-r from-sky-500/22 via-blue-500/14 to-indigo-500/15 border-sky-400/45 text-white shadow-[0_6px_22px_-8px_rgba(56,189,248,0.45),inset_0_1px_0_rgba(255,255,255,0.1)]'
                          : 'bg-slate-900/30 lg:bg-transparent border-white/[0.04] lg:border-transparent hover:bg-white/[0.05] hover:border-white/[0.08] lg:hover:translate-x-0.5 text-slate-200 active:scale-[0.985]'
                      }`}
                    >
                      {isSelected && (
                        <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-gradient-to-b from-sky-400 to-indigo-500 shadow-[0_0_8px_#38bdf8]" />
                      )}
                      <span
                        className={`w-8 text-center font-mono text-xs lg:text-[11px] font-bold shrink-0 ${
                          isSelected ? 'text-sky-300' : 'text-slate-500'
                        }`}
                      >
                        {ch.number}
                      </span>

                      <div className="w-9 h-9 lg:w-8 lg:h-8 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
                        {ch.logo ? (
                          <img
                            src={`/api/logo?portal=${encodeURIComponent(activePortal.id)}&ch=${encodeURIComponent(ch.id)}`}
                            alt=""
                            loading="lazy"
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (
                                ch.logo?.startsWith('https://') &&
                                img.dataset.directTried !== '1'
                              ) {
                                img.dataset.directTried = '1';
                                img.src = ch.logo;
                                return;
                              }
                              img.style.display = 'none';
                            }}
                            className="w-full h-full object-contain p-0.5"
                          />
                        ) : (
                          <span className="text-[10px] font-bold text-slate-500">
                            {ch.name.slice(0, 2).toUpperCase()}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm lg:text-xs font-semibold truncate">
                            {ch.name}
                          </span>
                          {ch.lang === 'bangla' && (
                            <span className="text-[9px] font-mono font-bold px-1 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                              BD
                            </span>
                          )}
                          {ch.lang === 'hindi' && (
                            <span className="text-[9px] font-mono font-bold px-1 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                              HI
                            </span>
                          )}
                          {ch.censored && (
                            <span className="text-[9px] font-mono font-bold px-1 rounded bg-rose-500/20 text-rose-300 border border-rose-500/35 shrink-0">
                              18+
                            </span>
                          )}
                          {ch.drm && (
                            <span className="text-[9px] font-mono font-bold px-1 rounded bg-purple-500/20 text-purple-300 border border-purple-400/35 shrink-0">
                              DRM
                            </span>
                          )}
                          {ch.hd && (
                            <span className="text-[9px] font-mono font-bold px-1 rounded bg-sky-500/15 text-sky-400 border border-sky-500/25 shrink-0">
                              HD
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] lg:text-[10px] text-slate-500 truncate">
                          {ch.genre_name}
                        </p>
                      </div>

                      {isSelected && (
                        <div className="flex items-end gap-0.5 h-4 px-1 shrink-0">
                          <span className="w-0.5 bg-sky-400 rounded-full eq-bar-1" />
                          <span className="w-0.5 bg-sky-400 rounded-full eq-bar-2" />
                          <span className="w-0.5 bg-sky-400 rounded-full eq-bar-3" />
                        </div>
                      )}

                      {/* Always touch-accessible on mobile, subtle on desktop hover */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavorite(ch.id);
                        }}
                        title="Toggle Favorite"
                        className={`p-1.5 lg:p-1 rounded-lg transition cursor-pointer shrink-0 ${
                          isFav
                            ? 'text-amber-400'
                            : 'text-slate-600 lg:opacity-0 lg:group-hover:opacity-100 hover:text-amber-300'
                        }`}
                      >
                        <Star className={`w-4 h-4 lg:w-3.5 lg:h-3.5 ${isFav ? 'fill-amber-400' : ''}`} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
