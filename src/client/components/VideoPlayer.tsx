import React, { useEffect, useRef, useState, useCallback } from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  RefreshCw,
  Star,
  SkipBack,
  SkipForward,
  RotateCcw,
  Shield,
  Globe,
  AlertTriangle,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  Tv,
  List,
  Ratio,
  Languages,
  X,
  ArrowUpRight,
} from 'lucide-react';
import { api } from '../api';
import {
  hasBrowserUserActivation,
  primeVideoForUnmutedAutoplay,
  registerActiveVideoElement,
  syncAudioPreferences,
  triggerImmediateAudioUnlock,
} from '../audioUnlocker';
import type {
  AspectRatioMode,
  ChannelItem,
  EpgEntry,
  ResolvedStreamInfo,
  SupportedPriorityLang,
} from '../types';

export interface PlayerTelemetry {
  engine: 'HLS.js' | 'MPEGTS.js' | 'Native' | 'StudioSignal' | 'Idle';
  deliveryMode: 'XOR Proxy' | 'Direct HTTPS' | 'Direct HTTP' | 'Loopback';
  resolution: string;
  streamUrl: string;
  status: 'loading' | 'playing' | 'paused' | 'error';
}

interface VideoPlayerProps {
  portalId: string;
  channel: ChannelItem | null;
  epg: EpgEntry[];
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onPrevChannel: () => void;
  onNextChannel: () => void;
  onRecallChannel: () => void;
  numericBuffer: string;
  theaterMode: boolean;
  onToggleTheater: () => void;
  isTvMode: boolean;
  onExitTvMode: () => void;
  onOpenGuideOverlay: () => void;
  isGuideOverlayOpen: boolean;
  miniMode?: boolean;
  onExpandFromMini?: () => void;
  onCloseMini?: () => void;
  volume: number;
  onVolumeChange: (v: number) => void;
  isMuted: boolean;
  onToggleMute: () => void;
  aspectRatio: AspectRatioMode;
  onCycleAspectRatio: () => void;
  primaryLanguage?: SupportedPriorityLang;
  secondaryLanguage?: SupportedPriorityLang;
  osdTrigger: number;
  reloadTrigger: number;
  hudMessage: string | null;
  fullscreenContainerRef: React.RefObject<HTMLDivElement | null>;
  onTelemetryChange?: (telemetry: PlayerTelemetry) => void;
}

interface QualityOption {
  index: number;
  label: string;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  portalId,
  channel,
  epg,
  isFavorite,
  onToggleFavorite,
  onPrevChannel,
  onNextChannel,
  onRecallChannel,
  numericBuffer,
  theaterMode,
  onToggleTheater,
  isTvMode,
  onExitTvMode,
  onOpenGuideOverlay,
  isGuideOverlayOpen,
  miniMode = false,
  onExpandFromMini,
  onCloseMini,
  volume,
  onVolumeChange,
  isMuted,
  onToggleMute,
  aspectRatio,
  onCycleAspectRatio,
  primaryLanguage = 'bangla',
  secondaryLanguage = 'hindi',
  osdTrigger,
  reloadTrigger,
  hudMessage,
  fullscreenContainerRef,
  onTelemetryChange,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const studioCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);

  const [loading, setLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoMutedByBrowser, setAutoMutedByBrowser] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [studioFallbackActive, setStudioFallbackActive] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showOsd, setShowOsd] = useState(true);
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<number>(-1);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [audioTracks, setAudioTracks] = useState<Array<{ index: number; label: string }>>([]);
  const [selectedAudioTrack, setSelectedAudioTrack] = useState<number>(0);
  const [showAudioMenu, setShowAudioMenu] = useState(false);
  const [volumeHud, setVolumeHud] = useState<number | null>(null);
  const [telemetry, setTelemetry] = useState<PlayerTelemetry>({
    engine: 'Idle',
    deliveryMode: 'XOR Proxy',
    resolution: 'Auto',
    streamUrl: '',
    status: 'paused',
  });

  const osdTimerRef = useRef<number | null>(null);
  const volHudTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const volumeRef = useRef<number>(volume);
  const isMutedRef = useRef<boolean>(isMuted);

  volumeRef.current = volume;
  isMutedRef.current = isMuted;
  syncAudioPreferences(volume, isMuted);

  const revealOsd = useCallback(() => {
    setShowOsd(true);
    if (osdTimerRef.current) {
      window.clearTimeout(osdTimerRef.current);
    }
    osdTimerRef.current = window.setTimeout(() => {
      setShowOsd(false);
      setShowQualityMenu(false);
      setShowAudioMenu(false);
    }, 4200);
  }, []);

  const flashVolumeHud = useCallback((pct: number) => {
    setVolumeHud(pct);
    if (volHudTimerRef.current) window.clearTimeout(volHudTimerRef.current);
    volHudTimerRef.current = window.setTimeout(() => setVolumeHud(null), 1400);
  }, []);

  useEffect(() => {
    revealOsd();
  }, [channel?.id, osdTrigger, revealOsd]);

  useEffect(() => {
    onTelemetryChange?.(telemetry);
  }, [telemetry, onTelemetryChange]);

  // Register active <video> with global capture-phase audio unlocker and sync volume & mute
  useEffect(() => {
    const video = videoRef.current;
    registerActiveVideoElement(video, () => setAutoMutedByBrowser(false));
    return () => {
      registerActiveVideoElement(null);
    };
  }, [channel?.id, miniMode]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const effectiveVol = volume > 0 ? Math.min(1, volume) : 1;
    video.volume = isMuted ? 0 : effectiveVol;
    video.defaultMuted = false;
    video.muted = isMuted || autoMutedByBrowser;
  }, [volume, isMuted, autoMutedByBrowser, miniMode, channel?.id]);

  // Show volume HUD whenever volume changes via remote/keys/wheel
  const prevVolRef = useRef(volume);
  useEffect(() => {
    if (prevVolRef.current !== volume) {
      prevVolRef.current = volume;
      flashVolumeHud(isMuted ? 0 : Math.round(volume * 100));
    }
  }, [volume, isMuted, flashVolumeHud]);

  // Fullscreen listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const destroyEngines = useCallback(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (mpegtsRef.current) {
      try {
        mpegtsRef.current.unload();
        mpegtsRef.current.detachMediaElement();
        mpegtsRef.current.destroy();
      } catch {
        // ignore
      }
      mpegtsRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      video.removeAttribute('src');
      video.load();
    }
  }, []);

  const attemptAutoplay = useCallback((vid: HTMLVideoElement) => {
    // Always force sound ON (defaultMuted=false, muted=false, full volume) before calling play()
    // unless the user explicitly clicked Mute.
    primeVideoForUnmutedAutoplay(vid, volumeRef.current, isMutedRef.current);

    vid
      .play()
      .then(() => {
        if (!isMutedRef.current) {
          vid.muted = false;
          vid.volume = volumeRef.current > 0 ? Math.min(1, volumeRef.current) : 1;
        }
        setAutoMutedByBrowser(false);
      })
      .catch(() => {
        // Only if the OS/browser strictly blocks unmuted play on cold 0-gesture load:
        // start playback immediately AND auto-unmute on the very first interaction anywhere!
        if (hasBrowserUserActivation() && !isMutedRef.current) {
          triggerImmediateAudioUnlock();
          vid
            .play()
            .then(() => {
              setAutoMutedByBrowser(false);
            })
            .catch(() => {
              vid.muted = true;
              setAutoMutedByBrowser(true);
              vid.play().catch(() => {});
            });
          return;
        }
        vid.muted = true;
        setAutoMutedByBrowser(true);
        vid.play().catch(() => {});
      });
  }, []);

  // Load & play resolved stream
  useEffect(() => {
    if (!channel || !portalId) {
      destroyEngines();
      setErrorMsg(null);
      setStudioFallbackActive(false);
      return;
    }

    let cancelled = false;

    const startPlayback = async () => {
      destroyEngines();
      setLoading(true);
      setErrorMsg(null);
      setAutoMutedByBrowser(false);
      setStudioFallbackActive(false);
      setQualities([]);
      setSelectedQuality(-1);
      setAudioTracks([]);
      setSelectedAudioTrack(0);

      let info: ResolvedStreamInfo;
      try {
        info = await api.resolveStream(portalId, channel.id);
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        setErrorMsg((err as Error).message || 'Could not resolve stream from portal');
        return;
      }

      if (cancelled) return;
      const video = videoRef.current;
      if (!video) return;

      // Local Loopback XOR Diagnostic Channel (#107)
      if (info.directStreamUrl.includes('/demo-stalker/hls/local/')) {
        try {
          const masterRes = await fetch(info.proxyStreamUrl);
          const masterText = await masterRes.text();
          const subLine = masterText.split('\n').find((l) => l.includes('?chunks='));
          if (subLine) {
            await fetch(subLine.trim());
          }
          if (!cancelled) {
            setLoading(false);
            setStudioFallbackActive(true);
            setIsPlaying(true);
            setTelemetry({
              engine: 'StudioSignal',
              deliveryMode: 'XOR Proxy',
              resolution: '1920x1080',
              streamUrl: info.proxyStreamUrl,
              status: 'playing',
            });
          }
          return;
        } catch {
          // continue
        }
      }

      const tryPlayUrl = (
        urlToPlay: string,
        deliveryMode: PlayerTelemetry['deliveryMode'],
        allowDirectFallback: boolean
      ) => {
        if (cancelled || !videoRef.current) return;
        const vid = videoRef.current;

        // 1. HLS Playback
        if (info.streamKind === 'hls') {
          if (Hls.isSupported()) {
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: true,
              backBufferLength: 30,
              maxBufferLength: 30,
            });
            hlsRef.current = hls;

            hls.loadSource(urlToPlay);
            hls.attachMedia(vid);

            hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
              if (cancelled) return;
              const opts: QualityOption[] = data.levels.map((lvl, idx) => ({
                index: idx,
                label: lvl.height
                  ? `${lvl.height}p (${Math.round((lvl.bitrate || 0) / 1000)}k)`
                  : `Level ${idx + 1}`,
              }));
              setQualities(opts);
              setLoading(false);
              setTelemetry((prev) => ({
                ...prev,
                engine: 'HLS.js',
                deliveryMode,
                streamUrl: urlToPlay,
                status: 'playing',
              }));
              attemptAutoplay(vid);
            });

            // Auto-select Primary (Bangla) -> Secondary (Hindi) HLS multi-audio track
            hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_evt, aData) => {
              if (cancelled || !aData.audioTracks || aData.audioTracks.length === 0) return;
              const tracks = aData.audioTracks.map((t, idx) => ({
                index: idx,
                label: t.name || t.lang || `Audio ${idx + 1}`,
                haystack: `${t.lang || ''} ${t.name || ''}`.toLowerCase(),
              }));
              setAudioTracks(tracks.map(({ index, label }) => ({ index, label })));

              const matchesPref = (hay: string, pref: SupportedPriorityLang) => {
                if (pref === 'bangla') return /\b(bn|ben|bangla|bengali)\b/.test(hay);
                if (pref === 'hindi') return /\b(hi|hin|hindi)\b/.test(hay);
                if (pref === 'english') return /\b(en|eng|english)\b/.test(hay);
                return false;
              };

              let preferredIdx = tracks.findIndex((t) => matchesPref(t.haystack, primaryLanguage));
              if (preferredIdx < 0) {
                preferredIdx = tracks.findIndex((t) => matchesPref(t.haystack, secondaryLanguage));
              }
              if (preferredIdx >= 0 && hls.audioTrack !== preferredIdx) {
                hls.audioTrack = preferredIdx;
                setSelectedAudioTrack(preferredIdx);
              } else {
                setSelectedAudioTrack(Math.max(0, hls.audioTrack));
              }
            });

            hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
              const lvl = hls.levels[data.level];
              if (lvl?.width && lvl?.height) {
                setTelemetry((prev) => ({
                  ...prev,
                  resolution: `${lvl.width}x${lvl.height}`,
                }));
              }
            });

            hls.on(Hls.Events.ERROR, (_evt, data) => {
              if (!data.fatal || cancelled) return;
              if (
                allowDirectFallback &&
                info.isDirectHttps &&
                info.directStreamUrl &&
                info.directStreamUrl !== urlToPlay
              ) {
                hls.destroy();
                hlsRef.current = null;
                tryPlayUrl(info.directStreamUrl, 'Direct HTTPS', false);
                return;
              }

              if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                hls.recoverMediaError();
                return;
              }

              hls.destroy();
              hlsRef.current = null;
              setLoading(false);
              if (info.isDemo) {
                setStudioFallbackActive(true);
                setIsPlaying(true);
              } else {
                setErrorMsg(
                  `Stream playback error (${data.details || 'network/upstream unreachable'}).`
                );
              }
            });
            return;
          }

          // Safari / iOS Native HLS
          if (vid.canPlayType('application/vnd.apple.mpegurl')) {
            vid.src = urlToPlay;
            vid.addEventListener(
              'loadedmetadata',
              () => {
                if (cancelled) return;
                setLoading(false);
                setTelemetry({
                  engine: 'Native',
                  deliveryMode,
                  resolution: 'Auto',
                  streamUrl: urlToPlay,
                  status: 'playing',
                });
                attemptAutoplay(vid);
              },
              { once: true }
            );
            vid.addEventListener(
              'error',
              () => {
                if (cancelled) return;
                if (allowDirectFallback && info.isDirectHttps && info.directStreamUrl) {
                  tryPlayUrl(info.directStreamUrl, 'Direct HTTPS', false);
                } else {
                  setLoading(false);
                  setErrorMsg('Native HLS stream failed to load.');
                }
              },
              { once: true }
            );
            return;
          }
        }

        // 2. Raw MPEG-TS Live Stream Playback
        if (info.streamKind === 'mpegts' && mpegts.isSupported()) {
          const player = mpegts.createPlayer(
            {
              type: 'mpegts',
              isLive: true,
              url: urlToPlay,
            },
            {
              enableWorker: true,
              enableStashBuffer: false,
              stashInitialSize: 128,
            }
          );
          mpegtsRef.current = player;
          primeVideoForUnmutedAutoplay(vid, volumeRef.current, isMutedRef.current);
          player.attachMediaElement(vid);
          player.load();
          player
            .play()
            ?.then(() => {
              if (!cancelled) {
                if (!isMutedRef.current) {
                  vid.muted = false;
                  vid.volume = volumeRef.current > 0 ? Math.min(1, volumeRef.current) : 1;
                }
                setAutoMutedByBrowser(false);
                setLoading(false);
                setTelemetry({
                  engine: 'MPEGTS.js',
                  deliveryMode,
                  resolution: 'Live TS',
                  streamUrl: urlToPlay,
                  status: 'playing',
                });
              }
            })
            .catch(() => {
              vid.muted = true;
              setAutoMutedByBrowser(true);
              setLoading(false);
              player.play()?.catch(() => {});
            });

          player.on(mpegts.Events.ERROR, () => {
            if (cancelled) return;
            if (allowDirectFallback && info.isDirectHttps && info.directStreamUrl) {
              destroyEngines();
              tryPlayUrl(info.directStreamUrl, 'Direct HTTPS', false);
            } else {
              setLoading(false);
              setErrorMsg('MPEG-TS live stream interrupted or unreachable.');
            }
          });
          return;
        }

        // 3. Generic MP4 / Native video fallback
        vid.src = urlToPlay;
        attemptAutoplay(vid);
        setLoading(false);
        setTelemetry({
          engine: 'Native',
          deliveryMode,
          resolution: 'Auto',
          streamUrl: urlToPlay,
          status: 'playing',
        });
      };

      const pageIsHttps = window.location.protocol === 'https:';
      const mustTryProxyFirst = info.proxyEnabled || (pageIsHttps && !info.isDirectHttps);

      if (mustTryProxyFirst) {
        tryPlayUrl(info.proxyStreamUrl, 'XOR Proxy', true);
      } else {
        tryPlayUrl(
          info.directStreamUrl,
          info.isDirectHttps ? 'Direct HTTPS' : 'Direct HTTP',
          false
        );
      }
    };

    startPlayback();

    return () => {
      cancelled = true;
      destroyEngines();
    };
  }, [portalId, channel?.id, reloadTrigger, miniMode, destroyEngines, attemptAutoplay]);

  // Studio Calibration Signal Canvas for loopback XOR test channel
  useEffect(() => {
    if (!studioFallbackActive || !studioCanvasRef.current) return;
    const canvas = studioCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;
    const bars = [
      '#e2e8f0',
      '#facc15',
      '#22d3ee',
      '#4ade80',
      '#e879f9',
      '#f87171',
      '#3b82f6',
    ];

    const render = (t: number) => {
      const w = canvas.width;
      const h = canvas.height;
      const barW = w / bars.length;

      for (let i = 0; i < bars.length; i++) {
        ctx.fillStyle = bars[i];
        ctx.fillRect(i * barW, 0, barW + 1, h * 0.68);
      }

      ctx.fillStyle = '#090d16';
      ctx.fillRect(0, h * 0.68, w, h * 0.32);

      const scanX = ((t * 0.22) % (w + 160)) - 80;
      const grad = ctx.createLinearGradient(scanX - 60, 0, scanX + 60, 0);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0)');
      grad.addColorStop(0.5, 'rgba(56, 189, 248, 0.55)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, h * 0.68, w, 6);

      ctx.fillStyle = 'rgba(6, 9, 19, 0.86)';
      ctx.fillRect(w / 2 - 250, h / 2 - 74, 500, 148);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.strokeRect(w / 2 - 250, h / 2 - 74, 500, 148);

      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 15px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('NEXUS-STB // XOR STREAM PROXY VERIFIED', w / 2, h / 2 - 36);

      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 22px system-ui, sans-serif';
      ctx.fillText(channel?.name || 'NEXUS TEST SIGNAL', w / 2, h / 2 + 2);

      const utcClock = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
      ctx.fillStyle = '#94a3b8';
      ctx.font = '14px monospace';
      ctx.fillText(`LIVE TIMECODE: ${utcClock}  •  1080p60`, w / 2, h / 2 + 40);

      animId = window.requestAnimationFrame(render);
    };

    animId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(animId);
  }, [studioFallbackActive, channel?.name]);

  const handleTogglePlay = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const video = videoRef.current;
    if (!video || studioFallbackActive) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  const handleSelectQuality = (levelIdx: number) => {
    setSelectedQuality(levelIdx);
    setShowQualityMenu(false);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIdx;
    }
  };

  const handleTogglePiP = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await video.requestPictureInPicture();
      }
    } catch {
      // ignore
    }
  };

  const handleToggleFullscreen = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const target = fullscreenContainerRef.current;
    if (!target) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await target.requestFullscreen();
      }
    } catch {
      // ignore
    }
  };

  // PC Mouse Wheel Volume Adjust
  const handleWheel = (e: React.WheelEvent) => {
    if (miniMode || isGuideOverlayOpen) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    const next = Math.max(0, Math.min(1, Number((volume + delta).toFixed(2))));
    setAutoMutedByBrowser(false);
    onVolumeChange(next);
  };

  // Mobile Touch Swipe Left/Right to Zap Channels + Tap to Toggle OSD
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      t: Date.now(),
    };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    const dt = Date.now() - touchStartRef.current.t;
    touchStartRef.current = null;

    if (dt < 500 && Math.abs(dx) > 70 && Math.abs(dy) < 45) {
      if (dx < 0) {
        onNextChannel();
      } else {
        onPrevChannel();
      }
    }
  };

  // Video Aspect Ratio styling
  const videoFitClass =
    aspectRatio === 'fill'
      ? 'object-fill w-full h-full'
      : aspectRatio === 'cover'
        ? 'object-cover w-full h-full'
        : aspectRatio === '4:3'
          ? 'object-fill h-full aspect-[4/3] mx-auto'
          : 'object-contain w-full h-full';

  // Compute Now & Next EPG progress
  const nowSec = Math.floor(Date.now() / 1000);
  const currentProgram =
    epg.find((p) => p.startTimestamp <= nowSec && p.stopTimestamp > nowSec) || epg[0];
  const nextProgram = currentProgram
    ? epg[epg.indexOf(currentProgram) + 1]
    : epg[1];

  let epgProgress = 0;
  if (
    currentProgram &&
    currentProgram.stopTimestamp > currentProgram.startTimestamp
  ) {
    epgProgress = Math.min(
      100,
      Math.max(
        4,
        ((nowSec - currentProgram.startTimestamp) /
          (currentProgram.stopTimestamp - currentProgram.startTimestamp)) *
          100
      )
    );
  }

  if (!channel) {
    if (miniMode) return null;
    return (
      <div className="relative w-full aspect-video bg-[#040711] lg:rounded-2xl border-b lg:border border-white/[0.08] nexus-cinema-stage flex flex-col items-center justify-center text-slate-400 p-6">
        <video ref={videoRef} autoPlay playsInline className="hidden" />
        <div className="w-14 h-14 rounded-2xl bg-sky-500/10 border border-sky-400/20 flex items-center justify-center mb-3 shadow-inner">
          <Tv className="w-7 h-7 text-sky-400/80" />
        </div>
        <p className="text-sm font-semibold text-slate-200">Select a channel to start watching</p>
        <p className="text-xs text-slate-500 mt-1 text-center">
          Tap any channel below, press ↑/↓ arrows, or enter TV Mode
        </p>
      </div>
    );
  }

  // ─── Floating Mini-Player Rendering (when user visits Portals or M3U tab) ───
  if (miniMode) {
    return (
      <div className="nexus-modal-pop fixed bottom-20 md:bottom-5 left-4 z-40 w-72 sm:w-80 aspect-video rounded-2xl bg-black ring-1 ring-white/15 shadow-[0_24px_60px_rgba(0,0,0,0.88),0_0_40px_-12px_rgba(56,189,248,0.3)] overflow-hidden group transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:scale-[1.02]">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          onPlay={() => setIsPlaying(true)}
          onPlaying={(e) => {
            if (autoMutedByBrowser && !isMutedRef.current && hasBrowserUserActivation()) {
              primeVideoForUnmutedAutoplay(e.currentTarget, volumeRef.current, false);
              setAutoMutedByBrowser(false);
            }
          }}
          onPause={() => setIsPlaying(false)}
          onClick={onExpandFromMini}
          className="w-full h-full object-contain bg-black cursor-pointer"
        />
        {studioFallbackActive && (
          <canvas
            ref={studioCanvasRef}
            width={640}
            height={360}
            onClick={onExpandFromMini}
            className="w-full h-full object-contain bg-black cursor-pointer"
          />
        )}

        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/95 via-slate-950/75 to-transparent p-2.5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onExpandFromMini}
            className="min-w-0 flex-1 text-left cursor-pointer"
          >
            <div className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse shrink-0" />
              <span className="text-xs font-bold text-white truncate">
                {channel.name}
              </span>
            </div>
            <span className="text-[10px] text-sky-400 flex items-center gap-0.5">
              Return to Live TV <ArrowUpRight className="w-3 h-3" />
            </span>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (autoMutedByBrowser) {
                  setAutoMutedByBrowser(false);
                } else {
                  onToggleMute();
                }
              }}
              className="p-1.5 rounded-lg bg-slate-900/90 text-slate-200 hover:bg-slate-800 cursor-pointer"
              title="Mute / Unmute"
            >
              {isMuted || autoMutedByBrowser ? (
                <VolumeX className="w-3.5 h-3.5 text-rose-400" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onNextChannel();
              }}
              className="p-1.5 rounded-lg bg-slate-900/90 text-slate-200 hover:bg-slate-800 cursor-pointer"
              title="Next Channel"
            >
              <SkipForward className="w-3.5 h-3.5" />
            </button>
            {onCloseMini && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  destroyEngines();
                  onCloseMini();
                }}
                className="p-1.5 rounded-lg bg-slate-900/90 text-slate-400 hover:text-rose-400 cursor-pointer"
                title="Stop Stream"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const isImmersive = isFullscreen || isTvMode;

  return (
    <div
      onMouseMove={revealOsd}
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onClick={() => {
        if (window.matchMedia('(pointer: coarse)').matches) {
          setShowOsd((prev) => !prev);
        } else {
          revealOsd();
        }
      }}
      className={`relative w-full bg-black overflow-hidden select-none group flex items-center justify-center transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isImmersive
          ? 'h-full w-full rounded-none'
          : 'aspect-video lg:rounded-2xl nexus-cinema-stage lg:max-h-[calc(100vh-12.5rem)]'
      }`}
    >
      {/* HTML5 Video Element */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        onPlay={() => {
          setIsPlaying(true);
          setTelemetry((prev) => ({ ...prev, status: 'playing' }));
        }}
        onPlaying={(e) => {
          if (autoMutedByBrowser && !isMutedRef.current && hasBrowserUserActivation()) {
            primeVideoForUnmutedAutoplay(e.currentTarget, volumeRef.current, false);
            setAutoMutedByBrowser(false);
          }
        }}
        onTimeUpdate={(e) => {
          if (autoMutedByBrowser && !isMutedRef.current && hasBrowserUserActivation()) {
            primeVideoForUnmutedAutoplay(e.currentTarget, volumeRef.current, false);
            setAutoMutedByBrowser(false);
          }
        }}
        onPause={() => {
          setIsPlaying(false);
          setTelemetry((prev) => ({ ...prev, status: 'paused' }));
        }}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth && v.videoHeight) {
            setTelemetry((prev) => ({
              ...prev,
              resolution: `${v.videoWidth}x${v.videoHeight}`,
            }));
          }
        }}
        onDoubleClick={handleToggleFullscreen}
        className={`bg-black transition-opacity duration-300 ease-out ${
          loading ? 'opacity-65' : 'opacity-100'
        } ${videoFitClass} ${studioFallbackActive ? 'hidden' : 'block'}`}
      />

      {/* Studio Calibration Signal Canvas */}
      {studioFallbackActive && (
        <canvas
          ref={studioCanvasRef}
          width={1280}
          height={720}
          onDoubleClick={handleToggleFullscreen}
          className={`bg-black ${videoFitClass}`}
        />
      )}

      {/* Browser Forced-Mute Recovery Pill (Critical for Mobile & Smart TV Autoplay!) */}
      {autoMutedByBrowser && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setAutoMutedByBrowser(false);
            if (videoRef.current) {
              videoRef.current.muted = false;
              videoRef.current.play().catch(() => {});
            }
          }}
          className="absolute top-3 left-3 sm:top-4 sm:left-4 z-30 px-3.5 py-2 rounded-full bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs sm:text-sm shadow-xl flex items-center gap-2 cursor-pointer animate-bounce"
        >
          <VolumeX className="w-4 h-4" />
          <span>Tap to Unmute Audio</span>
        </button>
      )}

      {/* Top Bar Inside Immersive / Fullscreen / Smart TV Mode */}
      {isImmersive && !isGuideOverlayOpen && (
        <div
          className={`absolute top-0 inset-x-0 z-30 p-4 bg-gradient-to-b from-slate-950/85 to-transparent flex items-center justify-between transition-opacity duration-300 ${
            showOsd ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenGuideOverlay();
            }}
            className="px-4 py-2 rounded-xl bg-slate-900/90 hover:bg-sky-500 hover:text-slate-950 text-white border border-slate-700 font-bold text-xs sm:text-sm flex items-center gap-2 shadow-lg cursor-pointer transition"
          >
            <List className="w-4 h-4" />
            <span>Channel Guide (OK)</span>
          </button>

          {isTvMode && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (document.fullscreenElement) {
                  document.exitFullscreen().catch(() => {});
                }
                onExitTvMode();
              }}
              className="px-3.5 py-2 rounded-xl bg-slate-900/90 hover:bg-rose-500/20 text-slate-200 hover:text-rose-200 border border-slate-700 text-xs sm:text-sm font-semibold flex items-center gap-1.5 cursor-pointer transition"
            >
              <X className="w-4 h-4" />
              <span>Exit TV Mode</span>
            </button>
          )}
        </div>
      )}

      {/* Top-Center On-Screen Volume / Aspect Ratio HUD */}
      {(volumeHud !== null || hudMessage) && (
        <div className="nexus-modal-pop absolute top-5 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-2xl bg-[#050814]/88 backdrop-blur-2xl border border-white/15 shadow-[0_12px_36px_rgba(0,0,0,0.75)] flex items-center gap-3">
          {hudMessage ? (
            <span className="text-xs sm:text-sm font-bold text-sky-300 font-mono">
              {hudMessage}
            </span>
          ) : (
            <>
              {volumeHud === 0 ? (
                <VolumeX className="w-4 h-4 text-rose-400" />
              ) : (
                <Volume2 className="w-4 h-4 text-sky-400" />
              )}
              <div className="w-24 h-1.5 bg-slate-800/90 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-sky-400 to-indigo-500 rounded-full transition-all duration-150 ease-out"
                  style={{ width: `${volumeHud ?? 0}%` }}
                />
              </div>
              <span className="text-xs font-mono font-bold text-white w-9 text-right">
                {volumeHud}%
              </span>
            </>
          )}
        </div>
      )}

      {/* Top-Right STB Numeric Channel Entry HUD */}
      {numericBuffer && (
        <div className="nexus-modal-pop absolute top-5 right-5 z-30 px-5 py-2.5 rounded-2xl bg-[#050814]/92 backdrop-blur-2xl border border-sky-400/60 shadow-[0_12px_40px_rgba(56,189,248,0.3)] flex items-center gap-2.5">
          <span className="text-xs sm:text-sm font-mono uppercase text-sky-400 font-bold">
            CH
          </span>
          <span className="text-2xl sm:text-4xl font-mono font-extrabold tracking-widest text-white">
            {numericBuffer}
          </span>
        </div>
      )}

      {/* Mobile / Touch Centered Quick Transport Controls when OSD is visible */}
      {showOsd && !loading && !errorMsg && !isGuideOverlayOpen && (
        <div className="md:hidden absolute inset-0 z-20 flex items-center justify-center gap-7 pointer-events-none">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPrevChannel();
              revealOsd();
            }}
            className="pointer-events-auto w-11 h-11 rounded-full bg-slate-950/75 backdrop-blur-md border border-white/15 text-white flex items-center justify-center active:scale-90 transition"
            aria-label="Previous Channel"
          >
            <SkipBack className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              handleTogglePlay(e);
              revealOsd();
            }}
            className="pointer-events-auto w-14 h-14 rounded-full bg-sky-500/90 text-slate-950 shadow-lg shadow-sky-500/30 flex items-center justify-center active:scale-90 transition"
            aria-label="Play or Pause"
          >
            {isPlaying ? <Pause className="w-6 h-6" /> : <Play className="w-6 h-6 ml-0.5" />}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onNextChannel();
              revealOsd();
            }}
            className="pointer-events-auto w-11 h-11 rounded-full bg-slate-950/75 backdrop-blur-md border border-white/15 text-white flex items-center justify-center active:scale-90 transition"
            aria-label="Next Channel"
          >
            <SkipForward className="w-5 h-5" />
          </button>
        </div>
      )}

      {/* Refined Floating Glass Tuning Capsule */}
      {loading && !errorMsg && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/25 backdrop-blur-[2px] pointer-events-none transition-opacity duration-300">
          <div className="nexus-modal-pop px-5 py-3.5 rounded-2xl bg-[#050814]/86 backdrop-blur-2xl border border-white/12 shadow-[0_20px_50px_rgba(0,0,0,0.75)] flex items-center gap-3.5 max-w-[85%]">
            <div className="relative w-8 h-8 shrink-0 flex items-center justify-center">
              <div className="absolute inset-0 rounded-full border-2 border-sky-400/20" />
              <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-sky-400 border-r-indigo-400 animate-spin" />
              <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
            </div>
            <div className="min-w-0 text-left">
              <div className="text-[10px] font-mono uppercase tracking-widest text-sky-400 font-bold">
                Tuning CH {String(channel.number).padStart(3, '0')}
              </div>
              <div className="text-xs sm:text-sm font-bold text-white truncate">
                {channel.name}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Stream Error Overlay */}
      {errorMsg && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/90 p-6 text-center">
          <div className="w-12 h-12 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center mb-3">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h3 className="text-sm sm:text-base font-semibold text-white mb-1">
            Signal Unavailable
          </h3>
          <p className="text-xs text-slate-400 max-w-md mb-4">{errorMsg}</p>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setErrorMsg(null);
                window.dispatchEvent(new CustomEvent('nexus-reload-stream'));
              }}
              className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Stream
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onNextChannel();
              }}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs cursor-pointer"
            >
              Next Channel
            </button>
          </div>
        </div>
      )}

      {/* Authentic STB On-Screen Display (OSD) Info Banner + Player Controls */}
      {!isGuideOverlayOpen && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`absolute inset-x-0 bottom-0 z-20 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] bg-gradient-to-t from-[#040711]/98 via-[#040711]/82 to-transparent pt-12 sm:pt-16 px-3 sm:px-5 pb-2.5 sm:pb-4 ${
            showOsd || !isPlaying
              ? 'opacity-100 translate-y-0'
              : 'opacity-0 translate-y-3 pointer-events-none'
          }`}
        >
          {/* Channel OSD Card (scales larger in Smart TV / Fullscreen mode for 10-foot viewing!) */}
          <div
            className={`mb-2 sm:mb-3 rounded-xl sm:rounded-2xl bg-[#070b18]/86 backdrop-blur-2xl border border-white/[0.11] shadow-[0_18px_45px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.08)] ${
              isImmersive ? 'p-3.5 sm:p-4 max-w-5xl mx-auto' : 'p-2.5 sm:p-3'
            }`}
          >
            <div className="flex items-center gap-2.5 sm:gap-3.5">
              {/* Channel Number + Logo */}
              <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
                <span
                  className={`rounded-lg bg-sky-500/20 border border-sky-500/35 text-sky-300 font-mono font-extrabold ${
                    isImmersive
                      ? 'px-2.5 py-1.5 text-sm sm:text-base'
                      : 'px-2 py-1 text-xs'
                  }`}
                >
                  {String(channel.number).padStart(3, '0')}
                </span>
                {channel.logo ? (
                  <img
                    src={`/api/logo?portal=${encodeURIComponent(portalId)}&ch=${encodeURIComponent(channel.id)}`}
                    alt=""
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                    className={`rounded-lg object-contain bg-slate-950 p-0.5 border border-slate-800 hidden xs:block sm:block ${
                      isImmersive ? 'w-11 h-11' : 'w-8 h-8 sm:w-9 sm:h-9'
                    }`}
                  />
                ) : null}
              </div>

              {/* Channel Title + EPG Now/Next */}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3
                    className={`font-bold text-white truncate ${
                      isImmersive ? 'text-base sm:text-xl' : 'text-xs sm:text-base'
                    }`}
                  >
                    {channel.name}
                  </h3>
                  <span className="hidden sm:inline text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                    {channel.genre_name}
                  </span>
                </div>

                {currentProgram ? (
                  <div className="mt-0.5 sm:mt-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs">
                      <span className="text-sky-300 font-medium truncate">
                        <span className="text-[10px] font-mono uppercase text-emerald-400 mr-1.5">
                          NOW
                        </span>
                        {currentProgram.time && (
                          <span className="font-mono text-slate-400 mr-1.5">
                            {currentProgram.time}
                          </span>
                        )}
                        {currentProgram.name}
                      </span>
                      {nextProgram && (
                        <span className="hidden md:inline text-[11px] text-slate-400 truncate shrink-0 max-w-[260px]">
                          Next: {nextProgram.name}
                        </span>
                      )}
                    </div>
                    <div className="w-full h-1 bg-slate-800 rounded-full overflow-hidden mt-1">
                      <div
                        className="h-full bg-gradient-to-r from-sky-400 to-indigo-500 rounded-full transition-all"
                        style={{ width: `${epgProgress}%` }}
                      />
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                    {channel.genre_name} • {telemetry.engine}
                  </p>
                )}
              </div>

              {/* Right Stream Badges */}
              <div className="hidden sm:flex flex-col items-end gap-1 shrink-0">
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                    LIVE
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-sky-300 border border-slate-700">
                    {telemetry.resolution}
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-400">
                  {telemetry.deliveryMode === 'XOR Proxy' ? (
                    <>
                      <Shield className="w-3 h-3 text-indigo-400" />
                      XOR Proxy
                    </>
                  ) : (
                    <>
                      <Globe className="w-3 h-3 text-emerald-400" />
                      {telemetry.deliveryMode}
                    </>
                  )}
                </span>
              </div>
            </div>
          </div>

          {/* Bottom Interactive Controls Row */}
          <div
            className={`flex items-center justify-between gap-2 ${
              isImmersive ? 'max-w-5xl mx-auto' : ''
            }`}
          >
            <div className="flex items-center gap-1 sm:gap-2">
              {isImmersive && (
                <button
                  type="button"
                  onClick={onOpenGuideOverlay}
                  title="Open Channel Guide (Enter / G)"
                  className="px-2.5 py-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-300 border border-sky-500/30 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <List className="w-4 h-4" />
                  <span className="hidden sm:inline">Guide</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleTogglePlay}
                title="Play / Pause (Space)"
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition cursor-pointer"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={onPrevChannel}
                title="Previous Channel (↑)"
                className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-200 transition cursor-pointer hidden md:inline-flex"
              >
                <SkipBack className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={onNextChannel}
                title="Next Channel (↓)"
                className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-200 transition cursor-pointer hidden md:inline-flex"
              >
                <SkipForward className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={onRecallChannel}
                title="Recall Last Watched Channel (Backspace)"
                className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              {/* Volume Control */}
              <div className="flex items-center gap-1.5 pl-0.5">
                <button
                  type="button"
                  onClick={() => {
                    if (autoMutedByBrowser) {
                      setAutoMutedByBrowser(false);
                    } else {
                      onToggleMute();
                    }
                  }}
                  title="Mute / Unmute (M)"
                  className="p-2 rounded-lg hover:bg-white/10 text-slate-200 cursor-pointer"
                >
                  {isMuted || autoMutedByBrowser || volume === 0 ? (
                    <VolumeX className="w-4 h-4 text-rose-400" />
                  ) : (
                    <Volume2 className="w-4 h-4" />
                  )}
                </button>
                <input
                  type="range"
                  aria-label="Volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMuted || autoMutedByBrowser ? 0 : volume}
                  onChange={(e) => {
                    setAutoMutedByBrowser(false);
                    onVolumeChange(Number(e.target.value));
                  }}
                  className="w-16 sm:w-24 accent-sky-400 cursor-pointer hidden sm:block"
                />
              </div>
            </div>

            <div className="flex items-center gap-1 sm:gap-1.5">
              {/* Favorite Star */}
              <button
                type="button"
                onClick={onToggleFavorite}
                title="Toggle Favorite (S)"
                className={`p-2 rounded-lg transition cursor-pointer ${
                  isFavorite
                    ? 'bg-amber-500/20 text-amber-400 border border-amber-500/40'
                    : 'bg-white/5 hover:bg-white/15 text-slate-300'
                }`}
              >
                <Star className={`w-4 h-4 ${isFavorite ? 'fill-amber-400' : ''}`} />
              </button>

              {/* Aspect Ratio Switcher */}
              <button
                type="button"
                onClick={onCycleAspectRatio}
                title={`Aspect Ratio: ${aspectRatio.toUpperCase()} (Press A)`}
                className="px-2 py-1.5 rounded-lg bg-white/5 hover:bg-white/15 text-[11px] font-mono text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                <Ratio className="w-3.5 h-3.5 text-sky-400" />
                <span className="hidden sm:inline uppercase">{aspectRatio}</span>
              </button>

              {/* Reload Stream */}
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('nexus-reload-stream'))}
                title="Reload Stream (R)"
                className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
              </button>

      {/* HLS Multi-Audio Language Selector */}
              {audioTracks.length > 1 && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setShowQualityMenu(false);
                      setShowAudioMenu((v) => !v);
                    }}
                    title="Audio Language Track (Auto-prefers Bangla, then Hindi)"
                    className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-mono text-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    <Languages className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="hidden sm:inline max-w-[70px] truncate">
                      {audioTracks.find((t) => t.index === selectedAudioTrack)?.label ||
                        'Audio'}
                    </span>
                  </button>

                  {showAudioMenu && (
                    <div className="nexus-popover-up absolute bottom-11 right-0 w-44 rounded-2xl bg-[#060a17]/96 backdrop-blur-2xl border border-white/15 shadow-2xl py-1.5 z-40 text-xs">
                      {audioTracks.map((t) => (
                        <button
                          key={t.index}
                          type="button"
                          onClick={() => {
                            setSelectedAudioTrack(t.index);
                            setShowAudioMenu(false);
                            if (hlsRef.current) {
                              hlsRef.current.audioTrack = t.index;
                            }
                          }}
                          className={`w-full text-left px-3 py-2 hover:bg-slate-800 cursor-pointer ${
                            selectedAudioTrack === t.index
                              ? 'text-emerald-400 font-bold'
                              : 'text-slate-300'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* HLS Quality Selector */}
              {qualities.length > 1 && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setShowQualityMenu((v) => !v)}
                    title="Stream Quality"
                    className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-mono text-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5 text-sky-400" />
                    <span>
                      {selectedQuality === -1
                        ? 'Auto'
                        : qualities
                            .find((q) => q.index === selectedQuality)
                            ?.label.split(' ')[0] || 'HD'}
                    </span>
                  </button>

                  {showQualityMenu && (
                    <div className="nexus-popover-up absolute bottom-11 right-0 w-44 rounded-2xl bg-[#060a17]/96 backdrop-blur-2xl border border-white/15 shadow-2xl py-1.5 z-40 text-xs">
                      <button
                        type="button"
                        onClick={() => handleSelectQuality(-1)}
                        className={`w-full text-left px-3 py-2 hover:bg-slate-800 cursor-pointer ${
                          selectedQuality === -1
                            ? 'text-sky-400 font-bold'
                            : 'text-slate-300'
                        }`}
                      >
                        Auto Adaptive
                      </button>
                      {qualities.map((q) => (
                        <button
                          key={q.index}
                          type="button"
                          onClick={() => handleSelectQuality(q.index)}
                          className={`w-full text-left px-3 py-2 hover:bg-slate-800 cursor-pointer ${
                            selectedQuality === q.index
                              ? 'text-sky-400 font-bold'
                              : 'text-slate-300'
                          }`}
                        >
                          {q.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Desktop Sidebar Toggle */}
              {!isImmersive && (
                <button
                  type="button"
                  onClick={onToggleTheater}
                  title="Toggle Wide Cinema View (T)"
                  className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer hidden lg:inline-flex"
                >
                  {theaterMode ? (
                    <PanelLeftOpen className="w-4 h-4 text-sky-400" />
                  ) : (
                    <PanelLeftClose className="w-4 h-4" />
                  )}
                </button>
              )}

              {/* Picture-in-Picture */}
              <button
                type="button"
                onClick={handleTogglePiP}
                title="Picture-in-Picture (P)"
                className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer hidden sm:inline-flex"
              >
                <PictureInPicture2 className="w-4 h-4" />
              </button>

              {/* Fullscreen */}
              <button
                type="button"
                onClick={handleToggleFullscreen}
                title="Fullscreen (F)"
                className="p-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-300 border border-sky-500/30 transition cursor-pointer"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-4 h-4" />
                ) : (
                  <Maximize2 className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
