import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Star,
  History,
  Layers,
  X,
  ChevronRight,
  Tv,
  Clock,
} from 'lucide-react';
import { api } from '../api';
import type { ChannelItem, GenreSummary } from '../types';
import { formatLocalClock, getLocalTimezoneInfo } from '../timezone';

interface TvGuideOverlayProps {
  open: boolean;
  onClose: () => void;
  portalId: string;
  portalName: string;
  channels: ChannelItem[];
  genres: GenreSummary[];
  favSet: Set<string>;
  recentIds: string[];
  selectedCategory: string;
  onSelectCategory: (cat: string) => void;
  selectedChannelId: string | null;
  onSelectChannel: (ch: ChannelItem) => void;
  onToggleFavorite: (channelId: string) => void;
}

export const TvGuideOverlay: React.FC<TvGuideOverlayProps> = ({
  open,
  onClose,
  portalId,
  portalName,
  channels,
  genres,
  favSet,
  recentIds,
  selectedCategory,
  onSelectCategory,
  selectedChannelId,
  onSelectChannel,
  onToggleFavorite,
}) => {
  const [focusColumn, setFocusColumn] = useState<'bouquets' | 'channels'>('channels');
  const [focusedBouquetIdx, setFocusedBouquetIdx] = useState(0);
  const [focusedChannelIdx, setFocusedChannelIdx] = useState(0);
  const [search, setSearch] = useState('');
  const [renderLimit, setRenderLimit] = useState(150);
  const tzInfo = getLocalTimezoneInfo();
  const [localClock, setLocalClock] = useState(() => formatLocalClock(new Date()));

  useEffect(() => {
    if (!open) return;
    setLocalClock(formatLocalClock(new Date()));
    const id = window.setInterval(() => {
      setLocalClock(formatLocalClock(new Date()));
    }, 10_000);
    return () => window.clearInterval(id);
  }, [open]);

  const bouquetRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const channelRefs = useRef<Array<HTMLDivElement | null>>([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const banglaCount = useMemo(
    () => channels.filter((c) => c.lang === 'bangla').length,
    [channels]
  );
  const hindiCount = useMemo(
    () => channels.filter((c) => c.lang === 'hindi').length,
    [channels]
  );
  const adultCount = useMemo(
    () => channels.filter((c) => c.censored).length,
    [channels]
  );

  const bouquetItems = useMemo(() => {
    const base = [
      { key: '__ALL__', label: 'All (Bangla → Hindi)', count: channels.length, icon: 'all' },
    ];
    if (banglaCount > 0) {
      base.push({ key: '__BANGLA__', label: '🇧🇩 Bangla TV', count: banglaCount, icon: 'lang' });
    }
    if (hindiCount > 0) {
      base.push({ key: '__HINDI__', label: '🇮🇳 Hindi TV', count: hindiCount, icon: 'lang' });
    }
    if (adultCount > 0) {
      base.push({ key: '__ADULT__', label: '🔞 18+ Adult', count: adultCount, icon: 'adult' });
    }
    base.push(
      { key: '__FAV__', label: 'Favorites', count: favSet.size, icon: 'fav' },
      { key: '__RECENT__', label: 'Recently Watched', count: recentIds.length, icon: 'recent' },
      ...genres.map((g) => ({
        key: g.name,
        label: g.isAdult ? `🔞 ${g.name}` : g.name,
        count: g.count,
        icon: 'genre',
      }))
    );
    return base;
  }, [channels.length, banglaCount, hindiCount, adultCount, favSet.size, recentIds.length, genres]);

  const filteredChannels = useMemo(() => {
    let list = channels;
    if (selectedCategory === '__BANGLA__') {
      list = channels.filter((c) => c.lang === 'bangla');
    } else if (selectedCategory === '__HINDI__') {
      list = channels.filter((c) => c.lang === 'hindi');
    } else if (selectedCategory === '__ADULT__') {
      list = channels.filter((c) => Boolean(c.censored));
    } else if (selectedCategory === '__FAV__') {
      list = channels.filter((c) => favSet.has(c.id));
    } else if (selectedCategory === '__RECENT__') {
      const byId = new Map(channels.map((c) => [c.id, c]));
      list = recentIds.map((id) => byId.get(id)).filter(Boolean) as ChannelItem[];
    } else if (selectedCategory !== '__ALL__') {
      list = channels.filter((c) => c.genre_name === selectedCategory);
    }

    const q = search.trim().toLowerCase();
    if (!q) return list;
    const cleanNum = q.replace(/^#/, '');
    return list.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        String(c.number) === cleanNum ||
        c.genre_name.toLowerCase().includes(q)
    );
  }, [channels, selectedCategory, favSet, recentIds, search]);

  // Sync focus indices when overlay opens
  useEffect(() => {
    if (!open) return;
    setFocusColumn('channels');
    const bIdx = Math.max(
      0,
      bouquetItems.findIndex((b) => b.key === selectedCategory)
    );
    setFocusedBouquetIdx(bIdx);

    const cIdx = Math.max(
      0,
      filteredChannels.findIndex((c) => c.id === selectedChannelId)
    );
    setFocusedChannelIdx(cIdx);
    if (cIdx >= renderLimit) {
      setRenderLimit(cIdx + 80);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-scroll focused item into view for Smart TV D-Pad navigation
  useEffect(() => {
    if (!open) return;
    if (focusColumn === 'bouquets') {
      bouquetRefs.current[focusedBouquetIdx]?.scrollIntoView({
        block: 'nearest',
        behavior: 'smooth',
      });
    } else {
      if (focusedChannelIdx >= renderLimit - 10) {
        setRenderLimit((prev) => Math.min(filteredChannels.length, prev + 100));
      }
      channelRefs.current[focusedChannelIdx]?.scrollIntoView({
        block: 'nearest',
        behavior: 'smooth',
      });
    }
  }, [open, focusColumn, focusedBouquetIdx, focusedChannelIdx, renderLimit, filteredChannels, portalId]);

  // Full D-Pad / Remote Key Navigation inside TV Guide Overlay
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      // Allow typing inside search input unless Escape or Down arrow
      if (document.activeElement === searchInputRef.current) {
        if (e.key === 'Escape') {
          e.preventDefault();
          searchInputRef.current?.blur();
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          searchInputRef.current?.blur();
          setFocusColumn('channels');
          setFocusedChannelIdx(0);
        }
        return;
      }

      switch (e.key) {
        case 'Escape':
        case 'Backspace':
        case 'BrowserBack':
        case 'GoBack':
          e.preventDefault();
          e.stopPropagation();
          onClose();
          break;

        case 'ArrowLeft':
          e.preventDefault();
          e.stopPropagation();
          setFocusColumn('bouquets');
          break;

        case 'ArrowRight':
          e.preventDefault();
          e.stopPropagation();
          if (focusColumn === 'bouquets') {
            const b = bouquetItems[focusedBouquetIdx];
            if (b && b.key !== selectedCategory) {
              onSelectCategory(b.key);
              setFocusedChannelIdx(0);
            }
            setFocusColumn('channels');
          }
          break;

        case 'ArrowUp':
          e.preventDefault();
          e.stopPropagation();
          if (focusColumn === 'bouquets') {
            setFocusedBouquetIdx((idx) => {
              const next = (idx - 1 + bouquetItems.length) % bouquetItems.length;
              onSelectCategory(bouquetItems[next].key);
              setFocusedChannelIdx(0);
              return next;
            });
          } else if (filteredChannels.length > 0) {
            setFocusedChannelIdx(
              (idx) => (idx - 1 + filteredChannels.length) % filteredChannels.length
            );
          }
          break;

        case 'ArrowDown':
          e.preventDefault();
          e.stopPropagation();
          if (focusColumn === 'bouquets') {
            setFocusedBouquetIdx((idx) => {
              const next = (idx + 1) % bouquetItems.length;
              onSelectCategory(bouquetItems[next].key);
              setFocusedChannelIdx(0);
              return next;
            });
          } else if (filteredChannels.length > 0) {
            setFocusedChannelIdx((idx) => (idx + 1) % filteredChannels.length);
          }
          break;

        case 'Enter':
          e.preventDefault();
          e.stopPropagation();
          if (focusColumn === 'bouquets') {
            const b = bouquetItems[focusedBouquetIdx];
            if (b) {
              onSelectCategory(b.key);
              setFocusedChannelIdx(0);
              setFocusColumn('channels');
            }
          } else {
            const ch = filteredChannels[focusedChannelIdx];
            if (ch) {
              if (ch.id === selectedChannelId) {
                // Pressing OK on already playing channel dismisses guide to full TV!
                onClose();
              } else {
                onSelectChannel(ch);
              }
            }
          }
          break;

        case 's':
        case 'S':
          if (focusColumn === 'channels' && filteredChannels[focusedChannelIdx]) {
            e.preventDefault();
            e.stopPropagation();
            onToggleFavorite(filteredChannels[focusedChannelIdx].id);
          }
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    open,
    focusColumn,
    focusedBouquetIdx,
    focusedChannelIdx,
    bouquetItems,
    filteredChannels,
    selectedCategory,
    selectedChannelId,
    onSelectCategory,
    onSelectChannel,
    onToggleFavorite,
    onClose,
  ]);

  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="nexus-modal-backdrop absolute inset-0 z-40 bg-gradient-to-r from-[#03060f]/95 via-[#03060f]/75 to-transparent flex"
    >
      {/* Left Translucent Leanback Guide Panel */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="nexus-drawer-left w-full sm:w-[540px] md:w-[640px] max-w-full h-full bg-[#050915]/90 backdrop-blur-2xl border-r border-white/12 shadow-[24px_0_64px_rgba(0,0,0,0.85)] flex flex-col"
      >
        {/* Guide Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800/90 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-400 shrink-0">
              <Tv className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white truncate">
                {portalName} — Live TV Guide
              </h2>
              <p className="text-[11px] text-slate-400 hidden sm:block">
                D-Pad: ◀/▶ Switch Column • ▲/▼ Navigate • OK Tune Channel • Back Close
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div
              title={`Local Timezone: ${tzInfo.timeZone}`}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-xs font-mono text-sky-200"
            >
              <Clock className="w-3.5 h-3.5 text-sky-400" />
              <span className="font-bold">{localClock}</span>
              <span className="text-[10px] text-slate-400">{tzInfo.offsetLabel}</span>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-xl bg-slate-800/90 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0 focus-visible:ring-2 focus-visible:ring-sky-400 outline-none"
            >
              <X className="w-4 h-4" />
              <span>Close</span>
            </button>
          </div>
        </div>

        {/* Two-Column Leanback Body */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Column 1: Bouquets */}
          <div className="w-40 sm:w-52 shrink-0 border-r border-slate-800/80 flex flex-col min-h-0 bg-slate-950/60">
            <div className="px-3.5 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5 border-b border-slate-800/60">
              <Layers className="w-3.5 h-3.5 text-sky-400" />
              <span>Bouquets</span>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {bouquetItems.map((b, idx) => {
                const isSelected = selectedCategory === b.key;
                const isDpadFocused = focusColumn === 'bouquets' && focusedBouquetIdx === idx;

                return (
                  <button
                    key={b.key}
                    ref={(el) => {
                      bouquetRefs.current[idx] = el;
                    }}
                    type="button"
                    onClick={() => {
                      setFocusedBouquetIdx(idx);
                      onSelectCategory(b.key);
                      setFocusedChannelIdx(0);
                      setFocusColumn('channels');
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition cursor-pointer ${
                      isDpadFocused
                        ? 'bg-sky-500 text-slate-950 font-bold ring-2 ring-white shadow-lg shadow-sky-500/30'
                        : isSelected
                          ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40 font-semibold'
                          : 'text-slate-300 hover:bg-slate-900'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      {b.icon === 'fav' && (
                        <Star
                          className={`w-3.5 h-3.5 shrink-0 ${
                            isDpadFocused ? 'text-slate-950 fill-slate-950' : 'text-amber-400'
                          }`}
                        />
                      )}
                      {b.icon === 'recent' && (
                        <History
                          className={`w-3.5 h-3.5 shrink-0 ${
                            isDpadFocused ? 'text-slate-950' : 'text-indigo-400'
                          }`}
                        />
                      )}
                      <span className="truncate">{b.label}</span>
                    </span>
                    <span
                      className={`text-[11px] font-mono shrink-0 ${
                        isDpadFocused ? 'text-slate-900 font-bold' : 'text-slate-500'
                      }`}
                    >
                      {b.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Column 2: Channels */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <div className="p-2.5 border-b border-slate-800/80">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setFocusedChannelIdx(0);
                  }}
                  placeholder="Filter channel name or #..."
                  className="w-full bg-slate-900/90 border border-slate-700/80 focus:border-sky-400 rounded-xl py-2 pl-9 pr-3 text-xs sm:text-sm text-white placeholder:text-slate-500 outline-none"
                />
              </div>
            </div>

            <div
              className="flex-1 overflow-y-auto p-2 space-y-1"
              onScroll={(e) => {
                const el = e.currentTarget;
                if (el.scrollTop + el.clientHeight >= el.scrollHeight - 200) {
                  setRenderLimit((prev) =>
                    prev < filteredChannels.length ? prev + 120 : prev
                  );
                }
              }}
            >
              {filteredChannels.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-400">
                  No channels in this bouquet.
                </div>
              ) : (
                filteredChannels.slice(0, renderLimit).map((ch, idx) => {
                  const isPlayingNow = ch.id === selectedChannelId;
                  const isDpadFocused =
                    focusColumn === 'channels' && focusedChannelIdx === idx;
                  const isFav = favSet.has(ch.id);

                  return (
                    <div
                      key={ch.id}
                      ref={(el) => {
                        channelRefs.current[idx] = el;
                      }}
                      onClick={() => {
                        setFocusedChannelIdx(idx);
                        setFocusColumn('channels');
                        if (isPlayingNow) {
                          onClose();
                        } else {
                          onSelectChannel(ch);
                        }
                      }}
                      className={`flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer border transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        isDpadFocused
                          ? 'bg-sky-500/25 border-sky-400 ring-2 ring-sky-400/70 text-white shadow-[0_8px_28px_rgba(56,189,248,0.28)] scale-[1.012]'
                          : isPlayingNow
                            ? 'bg-indigo-500/20 border-indigo-400/40 text-white'
                            : 'bg-transparent border-transparent hover:bg-white/[0.05] text-slate-200'
                      }`}
                    >
                      <span
                        className={`w-9 text-center font-mono text-xs sm:text-sm font-extrabold shrink-0 ${
                          isDpadFocused || isPlayingNow ? 'text-sky-300' : 'text-slate-500'
                        }`}
                      >
                        {ch.number}
                      </span>

                      <div className="w-9 h-9 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
                        {ch.logo ? (
                          <img
                            src={`/api/logo?portal=${encodeURIComponent(portalId)}&ch=${encodeURIComponent(ch.id)}`}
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
                          <span className="text-[11px] font-bold text-slate-500">
                            {ch.name.slice(0, 2).toUpperCase()}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs sm:text-sm font-semibold truncate">
                            {ch.name}
                          </span>
                          {ch.lang === 'bangla' && (
                            <span className="text-[9px] font-mono font-bold px-1.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/35 shrink-0">
                              BD
                            </span>
                          )}
                          {ch.lang === 'hindi' && (
                            <span className="text-[9px] font-mono font-bold px-1.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/35 shrink-0">
                              HI
                            </span>
                          )}
                          {ch.censored && (
                            <span className="text-[9px] font-mono font-bold px-1.5 rounded bg-rose-500/25 text-rose-300 border border-rose-500/40 shrink-0">
                              18+
                            </span>
                          )}
                          {ch.drm && (
                            <span className="text-[9px] font-mono font-bold px-1.5 rounded bg-purple-500/25 text-purple-300 border border-purple-400/40 shrink-0">
                              DRM
                            </span>
                          )}
                          {ch.hd && (
                            <span className="text-[10px] font-mono font-bold px-1.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30 shrink-0">
                              HD
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 truncate">
                          {ch.genre_name}
                        </p>
                      </div>

                      {isPlayingNow && (
                        <div className="flex items-end gap-0.5 h-4 px-1 shrink-0">
                          <span className="w-0.5 bg-emerald-400 rounded-full eq-bar-1" />
                          <span className="w-0.5 bg-emerald-400 rounded-full eq-bar-2" />
                          <span className="w-0.5 bg-emerald-400 rounded-full eq-bar-3" />
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavorite(ch.id);
                        }}
                        className={`p-1.5 rounded-lg cursor-pointer shrink-0 ${
                          isFav ? 'text-amber-400' : 'text-slate-600 hover:text-amber-300'
                        }`}
                      >
                        <Star className={`w-4 h-4 ${isFav ? 'fill-amber-400' : ''}`} />
                      </button>

                      {isDpadFocused && (
                        <ChevronRight className="w-4 h-4 text-sky-400 shrink-0 hidden sm:block" />
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
