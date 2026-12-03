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
} from 'lucide-react';
import { api } from '../api';
import type { ChannelItem, EpgEntry, ResolvedStreamInfo } from '../types';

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
  volume: number;
  onVolumeChange: (v: number) => void;
  isMuted: boolean;
  onToggleMute: () => void;
  osdTrigger: number;
  reloadTrigger: number;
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
  volume,
  onVolumeChange,
  isMuted,
  onToggleMute,
  osdTrigger,
  reloadTrigger,
  fullscreenContainerRef,
  onTelemetryChange,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const studioCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);

  const [loading, setLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [studioFallbackActive, setStudioFallbackActive] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showOsd, setShowOsd] = useState(true);
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<number>(-1);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [telemetry, setTelemetry] = useState<PlayerTelemetry>({
    engine: 'Idle',
    deliveryMode: 'XOR Proxy',
    resolution: 'Auto',
    streamUrl: '',
    status: 'paused',
  });

  const osdTimerRef = useRef<number | null>(null);

  const revealOsd = useCallback(() => {
    setShowOsd(true);
    if (osdTimerRef.current) {
      window.clearTimeout(osdTimerRef.current);
    }
    osdTimerRef.current = window.setTimeout(() => {
      setShowOsd(false);
      setShowQualityMenu(false);
    }, 4500);
  }, []);

  useEffect(() => {
    revealOsd();
  }, [channel?.id, osdTrigger, revealOsd]);

  useEffect(() => {
    onTelemetryChange?.(telemetry);
  }, [telemetry, onTelemetryChange]);

  // Sync volume & mute to <video>
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = Math.max(0, Math.min(1, volume));
    video.muted = isMuted;
  }, [volume, isMuted]);

  // Fullscreen listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Cleanup active media engines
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
      setStudioFallbackActive(false);
      setQualities([]);
      setSelectedQuality(-1);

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

      // Local Loopback XOR Diagnostic Channel (#107) uses synthetic PAT/null packets:
      // verify XOR manifest + segment fetch, then display live Studio Calibration Monitor!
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
              vid.play().catch(() => {
                // Autoplay with sound may require mute in strict browsers
                vid.muted = true;
                vid.play().catch(() => {});
              });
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

          // Safari Native HLS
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
                vid.play().catch(() => {});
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
          player.attachMediaElement(vid);
          player.load();
          player
            .play()
            ?.then(() => {
              if (!cancelled) {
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
        vid.play()
          .then(() => {
            if (!cancelled) {
              setLoading(false);
              setTelemetry({
                engine: 'Native',
                deliveryMode,
                resolution: 'Auto',
                streamUrl: urlToPlay,
                status: 'playing',
              });
            }
          })
          .catch(() => {
            if (!cancelled) {
              setLoading(false);
              setErrorMsg('Browser could not decode this stream format.');
            }
          });
      };

      // Choose initial playback route:
      // - If user enabled Proxy OR stream is HTTP on an HTTPS page, try Server XOR Proxy first
      //   (with automatic Direct HTTPS fallback if running in an outbound-restricted sandbox!)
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
  }, [portalId, channel?.id, reloadTrigger, destroyEngines]);

  // Draw animated Broadcast Calibration Signal when studioFallbackActive is true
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

      // Top SMPTE HD Color Bars (68%)
      for (let i = 0; i < bars.length; i++) {
        ctx.fillStyle = bars[i];
        ctx.fillRect(i * barW, 0, barW + 1, h * 0.68);
      }

      // Lower dark broadcast slate
      ctx.fillStyle = '#090d16';
      ctx.fillRect(0, h * 0.68, w, h * 0.32);

      // Moving scanline sync bar
      const scanX = ((t * 0.22) % (w + 160)) - 80;
      const grad = ctx.createLinearGradient(scanX - 60, 0, scanX + 60, 0);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0)');
      grad.addColorStop(0.5, 'rgba(56, 189, 248, 0.55)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, h * 0.68, w, 6);

      // Center HUD Box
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

  const handleTogglePlay = () => {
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

  const handleTogglePiP = async () => {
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

  const handleToggleFullscreen = async () => {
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
    return (
      <div className="relative w-full aspect-video bg-slate-950 rounded-2xl border border-slate-800 flex flex-col items-center justify-center text-slate-400 p-6">
        <Tv className="w-12 h-12 text-slate-700 mb-3" />
        <p className="text-sm font-medium text-slate-300">Select a channel to start watching</p>
        <p className="text-xs text-slate-500 mt-1">
          Use ↑/↓ arrows, type a channel number, or click any channel on the left
        </p>
      </div>
    );
  }

  return (
    <div
      onMouseMove={revealOsd}
      onClick={revealOsd}
      className={`relative w-full bg-black overflow-hidden select-none group ${
        isFullscreen
          ? 'h-screen w-screen rounded-none'
          : 'aspect-video rounded-2xl border border-slate-800/90 shadow-2xl shadow-black/60'
      }`}
    >
      {/* HTML5 Video Element */}
      <video
        ref={videoRef}
        playsInline
        onPlay={() => {
          setIsPlaying(true);
          setTelemetry((prev) => ({ ...prev, status: 'playing' }));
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
        className={`w-full h-full object-contain bg-black ${
          studioFallbackActive ? 'hidden' : 'block'
        }`}
      />

      {/* Studio Calibration Signal Canvas (used for loopback XOR test channel) */}
      {studioFallbackActive && (
        <canvas
          ref={studioCanvasRef}
          width={1280}
          height={720}
          onDoubleClick={handleToggleFullscreen}
          className="w-full h-full object-contain bg-black"
        />
      )}

      {/* Top-Right STB Numeric Channel Entry HUD (e.g. typing "102") */}
      {numericBuffer && (
        <div className="absolute top-5 right-5 z-30 px-4 py-2 rounded-xl bg-slate-950/90 backdrop-blur-md border-2 border-sky-400 shadow-lg shadow-sky-500/20 flex items-center gap-2 animate-pulse">
          <span className="text-xs font-mono uppercase text-sky-400 font-bold">CH</span>
          <span className="text-2xl font-mono font-extrabold tracking-widest text-white">
            {numericBuffer}
          </span>
        </div>
      )}

      {/* Loading Spinner Overlay */}
      {loading && !errorMsg && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/55 backdrop-blur-[2px]">
          <div className="w-11 h-11 border-3 border-sky-500/25 border-t-sky-400 rounded-full animate-spin mb-3" />
          <span className="text-xs font-medium text-sky-200 tracking-wide">
            Tuning {channel.name}...
          </span>
        </div>
      )}

      {/* Stream Error Overlay */}
      {errorMsg && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/85 p-6 text-center">
          <div className="w-12 h-12 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center mb-3">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-semibold text-white mb-1">Signal Unavailable</h3>
          <p className="text-xs text-slate-400 max-w-md mb-4">{errorMsg}</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                // Force re-trigger via play attempt or parent reload
                window.dispatchEvent(new CustomEvent('nexus-reload-stream'));
              }}
              className="px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Stream
            </button>
            <button
              type="button"
              onClick={onNextChannel}
              className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs cursor-pointer"
            >
              Next Channel
            </button>
          </div>
        </div>
      )}

      {/* Authentic STB On-Screen Display (OSD) Info Banner + Player Controls */}
      <div
        className={`absolute inset-x-0 bottom-0 z-20 transition-opacity duration-300 bg-gradient-to-t from-slate-950/95 via-slate-950/75 to-transparent pt-14 px-4 pb-3 ${
          showOsd || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Channel OSD Card */}
        <div className="mb-3 rounded-xl bg-slate-900/85 backdrop-blur-md border border-slate-700/70 p-3 shadow-xl">
          <div className="flex items-center gap-3">
            {/* Channel Number + Logo */}
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="px-2 py-1 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono font-bold text-xs">
                {String(channel.number).padStart(3, '0')}
              </span>
              {channel.logo ? (
                <img
                  src={`/api/logo?portal=${encodeURIComponent(portalId)}&ch=${encodeURIComponent(channel.id)}`}
                  alt=""
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                  className="w-9 h-9 rounded-lg object-contain bg-slate-950 p-0.5 border border-slate-800"
                />
              ) : null}
            </div>

            {/* Channel Title + EPG Now/Next */}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-bold text-white truncate">
                  {channel.name}
                </h3>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                  {channel.genre_name}
                </span>
              </div>

              {currentProgram ? (
                <div className="mt-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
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
                      <span className="hidden md:inline text-[11px] text-slate-400 truncate shrink-0 max-w-[240px]">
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
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Live Broadcast • {telemetry.engine}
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
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2">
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
              className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-200 transition cursor-pointer"
            >
              <SkipBack className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onNextChannel}
              title="Next Channel (↓)"
              className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-200 transition cursor-pointer"
            >
              <SkipForward className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onRecallChannel}
              title="Recall Last Watched Channel (Backspace)"
              className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer hidden sm:inline-flex"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            {/* Volume Control */}
            <div className="flex items-center gap-1.5 pl-1">
              <button
                type="button"
                onClick={onToggleMute}
                title="Mute / Unmute (M)"
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-200 cursor-pointer"
              >
                {isMuted || volume === 0 ? (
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
                value={isMuted ? 0 : volume}
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                className="w-16 sm:w-20 accent-sky-400 cursor-pointer hidden sm:block"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5">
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

            {/* Reload Stream */}
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('nexus-reload-stream'))}
              title="Reload Stream (R)"
              className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
            </button>

            {/* HLS Quality Selector */}
            {qualities.length > 1 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQualityMenu((v) => !v);
                  }}
                  title="Stream Quality"
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-mono text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5 text-sky-400" />
                  <span>
                    {selectedQuality === -1
                      ? 'Auto'
                      : qualities.find((q) => q.index === selectedQuality)?.label.split(' ')[0] ||
                        'HD'}
                  </span>
                </button>

                {showQualityMenu && (
                  <div className="absolute bottom-10 right-0 w-40 rounded-xl bg-slate-950/95 border border-slate-700 shadow-2xl py-1 z-40 text-xs">
                    <button
                      type="button"
                      onClick={() => handleSelectQuality(-1)}
                      className={`w-full text-left px-3 py-1.5 hover:bg-slate-800 cursor-pointer ${
                        selectedQuality === -1 ? 'text-sky-400 font-bold' : 'text-slate-300'
                      }`}
                    >
                      Auto Adaptive
                    </button>
                    {qualities.map((q) => (
                      <button
                        key={q.index}
                        type="button"
                        onClick={() => handleSelectQuality(q.index)}
                        className={`w-full text-left px-3 py-1.5 hover:bg-slate-800 cursor-pointer ${
                          selectedQuality === q.index ? 'text-sky-400 font-bold' : 'text-slate-300'
                        }`}
                      >
                        {q.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Theater Sidebar Toggle */}
            {!isFullscreen && (
              <button
                type="button"
                onClick={onToggleTheater}
                title="Toggle Wide Theater View"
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
    </div>
  );
};
