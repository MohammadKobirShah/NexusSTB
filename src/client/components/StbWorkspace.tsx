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
} from 'lucide-react';
import { api } from '../api';
import type {
  ChannelItem,
  ChannelStore,
  EpgEntry,
  PortalConfig,
  UserState,
} from '../types';
import { VideoPlayer, type PlayerTelemetry } from './VideoPlayer';

interface StbWorkspaceProps {
  activePortal: PortalConfig | null;
  channelStore: ChannelStore | null;
  loadingChannels: boolean;
  user: UserState;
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
    reload: () => void;
    fullscreen: () => void;
    toggleTheater: () => void;
  } | null>;
  isMuted: boolean;
  setIsMuted: React.Dispatch<React.SetStateAction<boolean>>;
}

export const StbWorkspace: React.FC<StbWorkspaceProps> = ({
  activePortal,
  channelStore,
  loadingChannels,
  user,
  onToggleFavorite,
  onRecordRecent,
  onLaunchDemo,
  onGoToPortals,
  onResyncActive,
  remoteActionsRef,
  isMuted,
  setIsMuted,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('__ALL__');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [previousChannelId, setPreviousChannelId] = useState<string | null>(null);
  const [epg, setEpg] = useState<EpgEntry[]>([]);
  const [bottomPanel, setBottomPanel] = useState<'epg' | 'diagnostics'>('epg');
  const [theaterMode, setTheaterMode] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [numericBuffer, setNumericBuffer] = useState('');
  const [osdTrigger, setOsdTrigger] = useState(0);
  const [reloadTrigger, setReloadTrigger] = useState(0);
  const [demoLoading, setDemoLoading] = useState(false);
  const [copiedStream, setCopiedStream] = useState(false);
  const [telemetry, setTelemetry] = useState<PlayerTelemetry | null>(null);

  const fullscreenContainerRef = useRef<HTMLDivElement | null>(null);
  const numericTimerRef = useRef<number | null>(null);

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

  // Select first channel automatically when portal channels load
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
    }
  }, [activePortal?.id, channels, selectedChannelId, recentIdsForPortal]);

  // Filtered channels based on category & instant search
  const filteredChannels = useMemo(() => {
    let base: ChannelItem[] = channels;

    if (selectedCategory === '__FAV__') {
      base = channels.filter((c) => favSet.has(c.id));
    } else if (selectedCategory === '__RECENT__') {
      const map = new Map(channels.map((c) => [c.id, c]));
      base = recentIdsForPortal.map((id) => map.get(id)).filter(Boolean) as ChannelItem[];
    } else if (selectedCategory !== '__ALL__') {
      base = channels.filter((c) => c.genre_name === selectedCategory);
    }

    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;

    const cleanNum = q.replace(/^#/, '');
    return base.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        String(c.number) === cleanNum ||
        c.genre_name.toLowerCase().includes(q)
    );
  }, [channels, selectedCategory, searchQuery, favSet, recentIdsForPortal]);

  useEffect(() => {
    setVisibleLimit(120);
  }, [selectedCategory, searchQuery, activePortal?.id]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) || null,
    [channels, selectedChannelId]
  );

  const selectChannel = useCallback(
    (ch: ChannelItem) => {
      setSelectedChannelId((prev) => {
        if (prev && prev !== ch.id) {
          setPreviousChannelId(prev);
        }
        return ch.id;
      });
      onRecordRecent(ch.id);
    },
    [onRecordRecent]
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

  // Listen for custom reload stream events from VideoPlayer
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
      const nextIdx =
        idx < 0 ? 0 : (idx + delta + list.length) % list.length;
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

  // Expose remote actions to App/VirtualRemote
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
  ]);

  // Global STB Keyboard Shortcuts while on Live TV tab
  useEffect(() => {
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

      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        pushDigit(Number(e.key));
        return;
      }

      if (e.key === 'Enter' && numericBuffer) {
        e.preventDefault();
        if (numericTimerRef.current) window.clearTimeout(numericTimerRef.current);
        const targetNum = Number(numericBuffer);
        const match =
          channels.find((c) => c.number === targetNum) || channels[targetNum - 1];
        if (match) selectChannel(match);
        setNumericBuffer('');
        return;
      }

      switch (e.key) {
        case 'ArrowUp':
        case 'PageUp':
          e.preventDefault();
          stepChannel(-1);
          break;
        case 'ArrowDown':
        case 'PageDown':
          e.preventDefault();
          stepChannel(1);
          break;
        case 'Backspace':
          e.preventDefault();
          recallLastChannel();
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
          if (activeChannel) {
            e.preventDefault();
            onToggleFavorite(activeChannel.id);
          }
          break;
        case 'i':
        case 'I':
          e.preventDefault();
          setOsdTrigger((n) => n + 1);
          break;
        case 'r':
        case 'R':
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
    pushDigit,
    numericBuffer,
    channels,
    selectChannel,
    stepChannel,
    recallLastChannel,
    activeChannel,
    onToggleFavorite,
    remoteActionsRef,
    setIsMuted,
  ]);

  // Empty State when no portal is connected yet
  if (!activePortal) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-xl w-full rounded-3xl bg-slate-900/90 border border-slate-800 p-8 text-center shadow-2xl">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-sky-500/20 to-indigo-500/20 border border-sky-500/30 flex items-center justify-center mx-auto mb-5">
            <Tv className="w-8 h-8 text-sky-400" />
          </div>
          <h2 className="text-xl font-bold text-white mb-2">
            Welcome to NexusSTB Live TV
          </h2>
          <p className="text-sm text-slate-400 leading-relaxed mb-6">
            Connect any MAG / Ministra Stalker Portal (MAC &amp; URL) or import an M3U
            playlist to watch live channels with EPG, OSD zapping, and XOR stream
            proxying — or launch the built-in Demo STB Bouquet instantly.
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
              className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 text-white font-semibold text-sm shadow-lg shadow-sky-500/25 flex items-center justify-center gap-2 cursor-pointer transition"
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
              className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer transition"
            >
              <Plug className="w-4 h-4 text-sky-400" />
              <span>Connect Stalker Portal</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const m3uStreamDirectLink = activeChannel
    ? `${window.location.origin}/playlist.m3u?id=${encodeURIComponent(activeChannel.id)}&portal=${encodeURIComponent(activePortal.id)}`
    : '';

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
      {/* Left Sidebars (Bouquet Categories + Channel List) */}
      {!theaterMode && (
        <div className="w-full lg:w-[460px] xl:w-[500px] shrink-0 flex border-b lg:border-b-0 lg:border-r border-slate-800/90 bg-slate-950/65 max-h-[44vh] lg:max-h-none min-h-0">
          {/* Column 1: Bouquet / Genre Rail */}
          <aside className="w-40 sm:w-44 shrink-0 border-r border-slate-800/80 flex flex-col min-h-0 bg-slate-950/80">
            <div className="px-3 py-2.5 border-b border-slate-800/80 text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-sky-400" />
              <span>Bouquets</span>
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
                      ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30 font-semibold'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                  }`}
                >
                  <span className="truncate text-left">{g.name}</span>
                  <span className="text-[10px] font-mono text-slate-500 shrink-0">
                    {g.count}
                  </span>
                </button>
              ))}
            </div>
          </aside>

          {/* Column 2: Fast Searchable Channel List */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <div className="p-2 border-b border-slate-800/80 bg-slate-950/50">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search channel or #number..."
                  className="w-full bg-slate-900 border border-slate-800 focus:border-sky-500 rounded-lg py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 outline-none"
                />
              </div>
            </div>

            <div
              className="flex-1 overflow-y-auto p-1.5 space-y-1"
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
                <div className="py-12 text-center text-xs text-slate-400">
                  Loading channels...
                </div>
              ) : filteredChannels.length === 0 ? (
                <div className="py-10 px-4 text-center space-y-3">
                  <p className="text-xs text-slate-400">
                    {channels.length === 0
                      ? 'No channels synced for this portal yet.'
                      : 'No channels match your filter.'}
                  </p>
                  {channels.length === 0 && (
                    <button
                      type="button"
                      onClick={onResyncActive}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 text-slate-950 font-semibold text-xs cursor-pointer"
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
                      onClick={() => selectChannel(ch)}
                      className={`group flex items-center gap-2.5 px-2.5 py-2 rounded-xl cursor-pointer transition border ${
                        isSelected
                          ? 'bg-gradient-to-r from-sky-500/20 to-indigo-500/15 border-sky-500/40 text-white shadow-sm'
                          : 'bg-transparent border-transparent hover:bg-slate-900/90 text-slate-200'
                      }`}
                    >
                      <span
                        className={`w-8 text-center font-mono text-[11px] font-bold shrink-0 ${
                          isSelected ? 'text-sky-300' : 'text-slate-500'
                        }`}
                      >
                        {ch.number}
                      </span>

                      <div className="w-8 h-8 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
                        {ch.logo ? (
                          <img
                            src={`/api/logo?portal=${encodeURIComponent(activePortal.id)}&ch=${encodeURIComponent(ch.id)}`}
                            alt=""
                            loading="lazy"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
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
                          <span className="text-xs font-semibold truncate">
                            {ch.name}
                          </span>
                          {ch.hd && (
                            <span className="text-[9px] font-mono font-bold px-1 rounded bg-sky-500/15 text-sky-400 border border-sky-500/25 shrink-0">
                              HD
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-slate-500 truncate">
                          {ch.genre_name}
                        </p>
                      </div>

                      {/* Active Equalizer Indicator */}
                      {isSelected && (
                        <div className="flex items-end gap-0.5 h-4 px-1 shrink-0">
                          <span className="w-0.5 bg-sky-400 rounded-full eq-bar-1" />
                          <span className="w-0.5 bg-sky-400 rounded-full eq-bar-2" />
                          <span className="w-0.5 bg-sky-400 rounded-full eq-bar-3" />
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavorite(ch.id);
                        }}
                        title="Toggle Favorite"
                        className={`p-1 rounded-md transition cursor-pointer shrink-0 ${
                          isFav
                            ? 'text-amber-400'
                            : 'text-slate-600 opacity-0 group-hover:opacity-100 hover:text-amber-300'
                        }`}
                      >
                        <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-amber-400' : ''}`} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Right / Main Stage: Live Video Player + EPG & Stream Diagnostics */}
      <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-y-auto p-3 sm:p-4 lg:p-5 space-y-4">
        <div ref={fullscreenContainerRef} className="w-full max-w-6xl mx-auto">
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
            volume={volume}
            onVolumeChange={(v) => {
              setIsMuted(false);
              setVolume(v);
            }}
            isMuted={isMuted}
            onToggleMute={() => setIsMuted((m) => !m)}
            osdTrigger={osdTrigger}
            reloadTrigger={reloadTrigger}
            fullscreenContainerRef={fullscreenContainerRef}
            onTelemetryChange={setTelemetry}
          />
        </div>

        {/* Lower EPG Guide & Stream Diagnostics Card */}
        {activeChannel && (
          <div className="w-full max-w-6xl mx-auto rounded-2xl bg-slate-900/80 border border-slate-800/90 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-950/60 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBottomPanel('epg')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    bottomPanel === 'epg'
                      ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <CalendarClock className="w-3.5 h-3.5" />
                  <span>Program Guide (EPG)</span>
                </button>

                <button
                  type="button"
                  onClick={() => setBottomPanel('diagnostics')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    bottomPanel === 'diagnostics'
                      ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>Stream &amp; STB Hotkeys</span>
                </button>
              </div>

              {/* Quick External Player Actions */}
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
                      <span className="text-emerald-300">Copied Link</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3 text-sky-400" />
                      <span>Copy Channel URL</span>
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
            </div>

            {bottomPanel === 'epg' ? (
              <div className="p-4">
                {epg.length === 0 ? (
                  <p className="text-xs text-slate-400 py-2">
                    No EPG schedule reported by portal for{' '}
                    <strong className="text-slate-200">{activeChannel.name}</strong>.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {epg.slice(0, 6).map((prog, idx) => (
                      <div
                        key={prog.id}
                        className={`p-3 rounded-xl border ${
                          idx === 0
                            ? 'bg-sky-500/10 border-sky-500/30'
                            : 'bg-slate-950/60 border-slate-800/80'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="text-[11px] font-mono text-sky-400 font-semibold">
                            {prog.time} {prog.timeTo ? `– ${prog.timeTo}` : ''}
                          </span>
                          {idx === 0 && (
                            <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                              Now Playing
                            </span>
                          )}
                        </div>
                        <h4 className="text-xs font-bold text-slate-100 line-clamp-1">
                          {prog.name}
                        </h4>
                        {prog.descr && (
                          <p className="text-[11px] text-slate-400 mt-1 line-clamp-2 leading-relaxed">
                            {prog.descr}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 space-y-3 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                    <div className="text-[10px] uppercase text-slate-500 font-bold">
                      Media Engine
                    </div>
                    <div className="font-mono text-sky-300 font-semibold mt-0.5">
                      {telemetry?.engine || 'Auto'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                    <div className="text-[10px] uppercase text-slate-500 font-bold">
                      Stream Delivery
                    </div>
                    <div className="font-mono text-indigo-300 font-semibold mt-0.5">
                      {telemetry?.deliveryMode || 'XOR Proxy'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                    <div className="text-[10px] uppercase text-slate-500 font-bold">
                      Video Resolution
                    </div>
                    <div className="font-mono text-emerald-300 font-semibold mt-0.5">
                      {telemetry?.resolution || 'Adaptive'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                    <div className="text-[10px] uppercase text-slate-500 font-bold">
                      STB Device Profile
                    </div>
                    <div className="font-mono text-slate-200 font-semibold mt-0.5">
                      {activePortal.model}
                    </div>
                  </div>
                </div>

                {/* Keyboard Shortcuts Strip */}
                <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300 mr-1">STB Keys:</span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      ↑ / ↓
                    </kbd>{' '}
                    Zap Channel
                  </span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      0–9
                    </kbd>{' '}
                    Direct CH#
                  </span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      Backspace
                    </kbd>{' '}
                    Recall Last
                  </span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      S
                    </kbd>{' '}
                    Favorite
                  </span>
                  <span>
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                      I
                    </kbd>{' '}
                    OSD Info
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
    </div>
  );
};
