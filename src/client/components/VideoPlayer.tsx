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
  KeyRound,
  Lock,
  Unlock,
  Clock,
} from 'lucide-react';
import type shaka from 'shaka-player';
import { api } from '../api';
import {
  formatEpgRangeLocal,
  formatEpgStartLocal,
  formatLocalClock,
  getLocalTimezoneInfo,
} from '../timezone';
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
  engine: 'Shaka DRM/DASH' | 'HLS.js' | 'MPEGTS.js' | 'Native' | 'StudioSignal' | 'Idle';
  deliveryMode:
    | 'User-IP Direct'
    | 'XOR Proxy (User-IP)'
    | 'XOR Proxy'
    | 'Direct HTTPS'
    | 'Direct HTTP'
    | 'Loopback';
  resolution: string;
  streamUrl: string;
  status: 'loading' | 'playing' | 'paused' | 'error';
  drmLabel?: string | null;
}

// Purge any legacy session-stored host delivery map from previous versions
try {
  if (typeof window !== 'undefined') {
    window.sessionStorage.removeItem('nexus_host_delivery_v1');
  }
} catch {
  // ignore storage errors
}

// In-memory record of LAN/ISP/CDN hosts where direct User-IP playback succeeded vs lacked CORS
const directPreferredHosts = new Set<string>();
const corsBlockedDirectHosts = new Set<string>();

// Module-level singleton Shaka Player preloader so the 882KB Shaka bundle & EME polyfills
// are already loaded & JIT-warmed before the user clicks any DASH/DRM channel!
let shakaModulePromise: Promise<typeof shaka> | null = null;
function loadShakaOnce(): Promise<typeof shaka> {
  if (!shakaModulePromise) {
    shakaModulePromise = import('shaka-player').then((mod) => {
      const lib = (mod.default || mod) as typeof shaka;
      lib.polyfill.installAll();
      return lib;
    });
  }
  return shakaModulePromise;
}

function extractUrlHost(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return '';
  }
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
  const shakaRef = useRef<shaka.Player | null>(null);
  const shakaDestroyChainRef = useRef<Promise<void>>(Promise.resolve());
  const prevReloadTriggerRef = useRef<number>(reloadTrigger);
  const shakaVariantsRef = useRef<shaka.extern.Track[]>([]);
  const shakaAudioTracksRef = useRef<shaka.extern.AudioTrack[]>([]);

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
  const [showMobileVol, setShowMobileVol] = useState(false);
  const [isScreenLocked, setIsScreenLocked] = useState(false);
  const [localClock, setLocalClock] = useState(() => formatLocalClock(new Date()));
  const [volumeHud, setVolumeHud] = useState<number | null>(null);
  const [telemetry, setTelemetry] = useState<PlayerTelemetry>({
    engine: 'Idle',
    deliveryMode: 'XOR Proxy',
    resolution: 'Auto',
    streamUrl: '',
    status: 'paused',
  });
  const tzInfo = getLocalTimezoneInfo();

  const osdTimerRef = useRef<number | null>(null);
  const volHudTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; t: number; startVol: number } | null>(
    null
  );
  const menuOpenRef = useRef<boolean>(false);
  const volumeRef = useRef<number>(volume);
  const isMutedRef = useRef<boolean>(isMuted);

  menuOpenRef.current = showQualityMenu || showAudioMenu || showMobileVol;
  volumeRef.current = volume;
  isMutedRef.current = isMuted;
  syncAudioPreferences(volume, isMuted);

  const revealOsd = useCallback(() => {
    setShowOsd(true);
    if (osdTimerRef.current) {
      window.clearTimeout(osdTimerRef.current);
    }
    const isCoarsePointer =
      typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const hideDelay = isCoarsePointer || isTvMode ? 5200 : 3800;
    osdTimerRef.current = window.setTimeout(() => {
      if (menuOpenRef.current) return;
      setShowOsd(false);
    }, hideDelay);
  }, [isTvMode]);

  // Keep live local clock ticking for Smart TV / Fullscreen OSD & EPG progress bar
  useEffect(() => {
    const id = window.setInterval(() => {
      setLocalClock(formatLocalClock(new Date()));
    }, 10_000);
    return () => window.clearInterval(id);
  }, []);

  // Re-arm OSD auto-hide once menus close
  useEffect(() => {
    if (!showQualityMenu && !showAudioMenu && !showMobileVol && showOsd) {
      revealOsd();
    }
  }, [showQualityMenu, showAudioMenu, showMobileVol, showOsd, revealOsd]);

  // Support global keyboard/remote Play-Pause & Smart TV OSD D-Pad keep-alive
  useEffect(() => {
    const onTogglePlayEvt = () => {
      const vid = videoRef.current;
      if (!vid || studioFallbackActive) return;
      if (vid.paused) {
        vid.play().catch(() => {});
      } else {
        vid.pause();
      }
      revealOsd();
    };
    const onKeepOsdEvt = () => revealOsd();
    window.addEventListener('nexus-toggle-play', onTogglePlayEvt);
    window.addEventListener('nexus-keep-osd', onKeepOsdEvt);
    return () => {
      window.removeEventListener('nexus-toggle-play', onTogglePlayEvt);
      window.removeEventListener('nexus-keep-osd', onKeepOsdEvt);
    };
  }, [studioFallbackActive, revealOsd]);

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

  // Pre-warm Shaka Player bundle in idle background right after mount so DRM/DASH starts in 0ms
  useEffect(() => {
    const t = window.setTimeout(() => {
      loadShakaOnce().catch(() => {});
    }, 120);
    return () => window.clearTimeout(t);
  }, []);

  // Fullscreen listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const destroyEnginesAsync = useCallback(async () => {
    if (shakaRef.current) {
      const sp = shakaRef.current;
      shakaRef.current = null;
      shakaVariantsRef.current = [];
      shakaAudioTracksRef.current = [];
      shakaDestroyChainRef.current = shakaDestroyChainRef.current.then(() =>
        sp.destroy().catch(() => {})
      );
    }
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
    await shakaDestroyChainRef.current;
    const video = videoRef.current;
    if (video) {
      video.pause();
      if (video.hasAttribute('src')) {
        video.removeAttribute('src');
        video.load();
      }
    }
  }, []);

  const destroyEngines = useCallback(() => {
    void destroyEnginesAsync();
  }, [destroyEnginesAsync]);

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

    const isManualReload = reloadTrigger !== prevReloadTriggerRef.current;
    prevReloadTriggerRef.current = reloadTrigger;

    const startPlayback = async () => {
      setLoading(true);
      setErrorMsg(null);
      setAutoMutedByBrowser(false);
      setStudioFallbackActive(false);
      setQualities([]);
      setSelectedQuality(-1);
      setAudioTracks([]);
      setSelectedAudioTrack(0);

      await destroyEnginesAsync();
      if (cancelled) return;

      let info: ResolvedStreamInfo;
      try {
        info = await api.resolveStream(portalId, channel.id, isManualReload);
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        setErrorMsg((err as Error).message || 'Could not resolve stream from portal');
        return;
      }

      if (isManualReload) {
        const reloadHost = extractUrlHost(info.directStreamUrl);
        if (reloadHost) directPreferredHosts.delete(reloadHost);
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

      const matchesPrefLang = (hay: string, pref: SupportedPriorityLang) => {
        if (pref === 'bangla') return /\b(bn|ben|bangla|bengali)\b/.test(hay);
        if (pref === 'hindi') return /\b(hi|hin|hindi)\b/.test(hay);
        if (pref === 'english') return /\b(en|eng|english)\b/.test(hay);
        return false;
      };

      const activeDrm = info.drm || channel.drm;
      const drmBadgeText = activeDrm
        ? `DRM • ${activeDrm.scheme.toUpperCase()}`
        : info.streamKind === 'dash'
          ? 'MPEG-DASH'
          : null;

      const b64UrlToHexClient = (b64u: string): string => {
        try {
          const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
          const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
          const bin = window.atob(padded);
          let hex = '';
          for (let i = 0; i < bin.length; i++) {
            hex += bin.charCodeAt(i).toString(16).padStart(2, '0');
          }
          return hex.toLowerCase();
        } catch {
          return '';
        }
      };

      const proxyModeLabel: PlayerTelemetry['deliveryMode'] =
        info.useClientIpLowLatency !== false && !info.isDemo
          ? 'XOR Proxy (User-IP)'
          : 'XOR Proxy';
      const directModeLabel: PlayerTelemetry['deliveryMode'] =
        info.useClientIpLowLatency !== false
          ? 'User-IP Direct'
          : info.isDirectHttps
            ? 'Direct HTTPS'
            : 'Direct HTTP';

      const tryPlayUrl = (
        urlToPlay: string,
        deliveryMode: PlayerTelemetry['deliveryMode'],
        fallbackDirection: 'to-proxy' | 'to-direct' | 'none'
      ) => {
        if (cancelled || !videoRef.current) return;
        const vid = videoRef.current;
        const pageHttps = window.location.protocol === 'https:';
        const isProxyDelivery = deliveryMode.startsWith('XOR Proxy');
        const directHost = extractUrlHost(info.directStreamUrl);

        const canFallbackToDirect =
          fallbackDirection === 'to-direct' &&
          !info.requiresHeaderProxy &&
          !info.isDemo &&
          Boolean(info.directStreamUrl) &&
          info.directStreamUrl !== urlToPlay &&
          (info.isDirectHttps || !pageHttps);

        const canFallbackToProxy =
          fallbackDirection === 'to-proxy' &&
          Boolean(info.proxyStreamUrl) &&
          info.proxyStreamUrl !== urlToPlay;

        const hasAlternateFallback = canFallbackToDirect || canFallbackToProxy;
        let fallbackTriggered = false;
        let playbackConfirmed = false;

        const fallbackToAlternateOnce = async (): Promise<boolean> => {
          if (!hasAlternateFallback || fallbackTriggered || cancelled) return false;
          fallbackTriggered = true;
          if (canFallbackToProxy && !playbackConfirmed && directHost) {
            corsBlockedDirectHosts.add(directHost);
          }
          await destroyEnginesAsync();
          if (cancelled) return true;
          if (canFallbackToProxy) {
            tryPlayUrl(info.proxyStreamUrl, proxyModeLabel, 'none');
          } else {
            tryPlayUrl(info.directStreamUrl, directModeLabel, 'none');
          }
          return true;
        };

        // 0. Universal Shaka Player Engine for MPEG-DASH (.mpd) & ALL DRM Streams
        // (ClearKey, Widevine, PlayReady, FairPlay, DASH+DRM, HLS+DRM)
        if (info.streamKind === 'dash' || Boolean(activeDrm)) {
          (async () => {
            let loadCompleted = false;
            try {
              await shakaDestroyChainRef.current;
              const shakaLib = await loadShakaOnce();
              if (cancelled || !videoRef.current) return;

              if (!shakaLib.Player.isBrowserSupported()) {
                throw new Error('Browser EME/MSE is not supported for DASH/DRM');
              }

              const sp = new shakaLib.Player();
              shakaRef.current = sp;
              await sp.attach(vid);

              const drmServers: Record<string, string> = {};
              let clearKeysMap: Record<string, string> | undefined = activeDrm?.clearKeys
                ? { ...activeDrm.clearKeys }
                : undefined;

              const useProxyLicense = isProxyDelivery;
              const licTarget = useProxyLicense
                ? activeDrm?.proxiedLicenseUrl || activeDrm?.licenseUrl
                : activeDrm?.licenseUrl || activeDrm?.proxiedLicenseUrl;

              if (activeDrm?.scheme === 'clearkey') {
                if (!clearKeysMap && licTarget) {
                  // Probe if remote ClearKey URL serves static JWK Set JSON over GET
                  try {
                    const ckRes = await fetch(licTarget);
                    if (ckRes.ok) {
                      const ckJson = (await ckRes.json()) as {
                        keys?: Array<{ kid?: string; k?: string }>;
                      };
                      if (Array.isArray(ckJson.keys) && ckJson.keys.length > 0) {
                        const parsedMap: Record<string, string> = {};
                        for (const entry of ckJson.keys) {
                          if (entry.kid && entry.k) {
                            const kIdHex = b64UrlToHexClient(entry.kid);
                            const kValHex = b64UrlToHexClient(entry.k);
                            if (kIdHex && kValHex) parsedMap[kIdHex] = kValHex;
                          }
                        }
                        if (Object.keys(parsedMap).length > 0) {
                          clearKeysMap = parsedMap;
                        }
                      }
                    }
                  } catch {
                    // Falls back to standard EME POST license server below
                  }
                }
                if (!clearKeysMap && licTarget) {
                  drmServers['org.w3.clearkey'] = licTarget;
                }
              } else if (activeDrm?.scheme === 'widevine' && licTarget) {
                drmServers['com.widevine.alpha'] = licTarget;
              } else if (activeDrm?.scheme === 'playready' && licTarget) {
                drmServers['com.microsoft.playready'] = licTarget;
              } else if (activeDrm?.scheme === 'fairplay' && licTarget) {
                drmServers['com.apple.fps.1_0'] = licTarget;
              }

              // Attach custom license headers when talking directly to upstream license server
              const usingDirectLicense =
                licTarget && licTarget === activeDrm?.licenseUrl;
              if (
                usingDirectLicense &&
                activeDrm?.licenseHeaders &&
                Object.keys(activeDrm.licenseHeaders).length > 0
              ) {
                const hdrs = activeDrm.licenseHeaders;
                sp.getNetworkingEngine()?.registerRequestFilter((reqType, request) => {
                  if (reqType === shakaLib.net.NetworkingEngine.RequestType.LICENSE) {
                    Object.assign(request.headers, hdrs);
                  }
                });
              }

              // Decode optional Base64 server_certificate (#KODIPROP:inputstream.adaptive.server_certificate)
              let serverCertBytes: Uint8Array | undefined;
              if (activeDrm?.serverCertificate) {
                try {
                  const rawBin = window.atob(
                    activeDrm.serverCertificate.replace(/-/g, '+').replace(/_/g, '/')
                  );
                  serverCertBytes = new Uint8Array(rawBin.length);
                  for (let i = 0; i < rawBin.length; i++) {
                    serverCertBytes[i] = rawBin.charCodeAt(i);
                  }
                } catch {
                  serverCertBytes = undefined;
                }
              }

              sp.configure({
                manifest: {
                  retryParameters: {
                    maxAttempts: hasAlternateFallback ? 1 : 3,
                    baseDelay: 250,
                    backoffFactor: 1.5,
                    fuzzFactor: 0.2,
                    timeout: hasAlternateFallback ? 6500 : 14000,
                  },
                },
                streaming: {
                  rebufferingGoal: 1.0,
                  bufferingGoal: 15,
                  bufferBehind: 25,
                  segmentPrefetchLimit: 2,
                  gapDetectionThreshold: 0.3,
                  stallEnabled: true,
                  stallThreshold: 1.5,
                  stallSkip: 0.25,
                  retryParameters: {
                    maxAttempts: hasAlternateFallback ? 2 : 4,
                    baseDelay: 300,
                    backoffFactor: 1.5,
                    fuzzFactor: 0.2,
                    timeout: 12000,
                  },
                },
                abr: {
                  enabled: true,
                },
                drm: {
                  delayLicenseRequestUntilPlayed: false,
                  defaultAudioRobustnessForWidevine: 'SW_SECURE_CRYPTO',
                  defaultVideoRobustnessForWidevine: 'SW_SECURE_CRYPTO',
                  retryParameters: {
                    maxAttempts: hasAlternateFallback ? 1 : 3,
                    baseDelay: 300,
                    backoffFactor: 1.5,
                    fuzzFactor: 0.2,
                    timeout: 12000,
                  },
                  ...(clearKeysMap ? { clearKeys: clearKeysMap } : {}),
                  ...(Object.keys(drmServers).length > 0 ? { servers: drmServers } : {}),
                  advanced: {
                    'com.widevine.alpha': {
                      videoRobustness: ['SW_SECURE_DECODE', 'SW_SECURE_CRYPTO'],
                      audioRobustness: ['SW_SECURE_CRYPTO'],
                      ...(serverCertBytes ? { serverCertificate: serverCertBytes } : {}),
                    },
                  },
                },
              });

              sp.addEventListener('adaptation', () => {
                if (cancelled) return;
                const activeTrack = sp.getVariantTracks().find((t) => t.active);
                if (activeTrack?.width && activeTrack?.height) {
                  setTelemetry((prev) => ({
                    ...prev,
                    resolution: `${activeTrack.width}x${activeTrack.height}`,
                  }));
                }
              });

              const formatDrmError = (code?: number, msg?: string) => {
                if (code === 6001) {
                  return window.self !== window.top
                    ? 'Widevine DRM requires top-level browser permissions. Click "Open Full Tab" below to unlock hardware EME.'
                    : 'Widevine DRM CDM is unavailable or disabled in this browser (enable Protected Content in browser settings).';
                }
                if (code === 6007 || code === 6008) {
                  return 'Widevine/DRM license server rejected or could not be reached for this channel.';
                }
                return msg || `DRM / DASH stream error (code ${code || 'unknown'}).`;
              };

              sp.addEventListener('error', (evt: Event) => {
                // During initial sp.load(), errors are handled exclusively in catch (err) below
                // so we never double-destroy or double-fallback!
                if (cancelled || !loadCompleted) return;
                const detail = (evt as CustomEvent).detail;
                if (detail?.severity === 2) {
                  if (detail?.code !== 6001 && hasAlternateFallback) {
                    void fallbackToAlternateOnce();
                    return;
                  }
                  setLoading(false);
                  setErrorMsg(formatDrmError(detail?.code));
                }
              });

              const mimeHint =
                info.streamKind === 'dash'
                  ? 'application/dash+xml'
                  : info.streamKind === 'hls'
                    ? 'application/x-mpegurl'
                    : undefined;

              await sp.load(urlToPlay, null, mimeHint);
              if (cancelled) return;
              loadCompleted = true;
              playbackConfirmed = true;

              if (!isProxyDelivery && directHost) {
                directPreferredHosts.add(directHost);
                corsBlockedDirectHosts.delete(directHost);
              }

              // Populate quality variants (deduplicated by height, descending)
              const allVariants = sp
                .getVariantTracks()
                .filter((t) => Boolean(t.height))
                .sort((a, b) => (b.height || 0) - (a.height || 0));
              const uniqueVariants: shaka.extern.Track[] = [];
              const seenHeights = new Set<number>();
              for (const v of allVariants) {
                if (v.height && !seenHeights.has(v.height)) {
                  seenHeights.add(v.height);
                  uniqueVariants.push(v);
                }
              }
              shakaVariantsRef.current = uniqueVariants;
              setQualities(
                uniqueVariants.map((v, idx) => ({
                  index: idx,
                  label: `${v.height}p (${Math.round((v.bandwidth || 0) / 1000)}k)`,
                }))
              );

              // Populate audio tracks & enforce Primary (Bangla) -> Secondary (Hindi)
              const aTracks = sp.getAudioTracks();
              shakaAudioTracksRef.current = aTracks;
              if (aTracks.length > 0) {
                setAudioTracks(
                  aTracks.map((tr, idx) => ({
                    index: idx,
                    label: (tr.label || tr.language || `Audio ${idx + 1}`).toUpperCase(),
                  }))
                );
                let prefIdx = aTracks.findIndex((tr) =>
                  matchesPrefLang(
                    `${tr.language || ''} ${tr.label || ''}`.toLowerCase(),
                    primaryLanguage
                  )
                );
                if (prefIdx < 0) {
                  prefIdx = aTracks.findIndex((tr) =>
                    matchesPrefLang(
                      `${tr.language || ''} ${tr.label || ''}`.toLowerCase(),
                      secondaryLanguage
                    )
                  );
                }
                if (prefIdx >= 0) {
                  sp.selectAudioTrack(aTracks[prefIdx]);
                  setSelectedAudioTrack(prefIdx);
                } else {
                  const activeIdx = aTracks.findIndex((tr) => tr.active);
                  setSelectedAudioTrack(Math.max(0, activeIdx));
                }
              }

              setLoading(false);
              setTelemetry({
                engine: 'Shaka DRM/DASH',
                deliveryMode,
                resolution: uniqueVariants[0]?.height
                  ? `${uniqueVariants[0].width || ''}x${uniqueVariants[0].height}`
                  : 'Adaptive',
                streamUrl: urlToPlay,
                status: 'playing',
                drmLabel: drmBadgeText,
              });
              attemptAutoplay(vid);
            } catch (err) {
              if (cancelled) return;
              const shakaErr = err as { code?: number; message?: string };
              if (shakaErr?.code !== 6001 && hasAlternateFallback) {
                const didFallback = await fallbackToAlternateOnce();
                if (didFallback) return;
              }
              setLoading(false);
              if (shakaErr?.code === 6001) {
                setErrorMsg(
                  window.self !== window.top
                    ? 'Widevine DRM requires top-level browser permissions. Click "Open Full Tab" below to unlock hardware EME.'
                    : 'Widevine DRM CDM is unavailable or disabled in this browser (enable Protected Content in browser settings).'
                );
              } else {
                setErrorMsg(
                  shakaErr?.message || 'DRM / MPEG-DASH stream failed to initialize.'
                );
              }
            }
          })();
          return;
        }

        // 1. Water-Smooth Tuned HLS Playback (Low-Latency Direct User-IP + Instant Proxy Failover)
        if (info.streamKind === 'hls') {
          if (Hls.isSupported()) {
            let networkRetries = 0;
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: false,
              startFragPrefetch: true,
              capLevelToPlayerSize: true,
              backBufferLength: 30,
              maxBufferLength: isProxyDelivery ? 30 : 24,
              maxMaxBufferLength: 60,
              maxBufferHole: 0.5,
              highBufferWatchdogPeriod: 2,
              nudgeOffset: 0.2,
              nudgeMaxRetry: 10,
              liveSyncDurationCount: isProxyDelivery ? 3 : 2.5,
              liveMaxLatencyDurationCount: isProxyDelivery ? 8 : 6,
              manifestLoadingMaxRetry: canFallbackToProxy ? 0 : hasAlternateFallback ? 1 : 4,
              levelLoadingMaxRetry: canFallbackToProxy ? 1 : 4,
              fragLoadingMaxRetry: canFallbackToProxy ? 1 : 6,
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
                drmLabel: null,
              }));
              attemptAutoplay(vid);
            });

            hls.on(Hls.Events.FRAG_BUFFERED, () => {
              playbackConfirmed = true;
              if (!cancelled && !isProxyDelivery && directHost) {
                directPreferredHosts.add(directHost);
                corsBlockedDirectHosts.delete(directHost);
              }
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

              let preferredIdx = tracks.findIndex((t) =>
                matchesPrefLang(t.haystack, primaryLanguage)
              );
              if (preferredIdx < 0) {
                preferredIdx = tracks.findIndex((t) =>
                  matchesPrefLang(t.haystack, secondaryLanguage)
                );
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

              if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                hls.recoverMediaError();
                return;
              }

              if (
                data.type === Hls.ErrorTypes.NETWORK_ERROR &&
                !hasAlternateFallback &&
                networkRetries < 2
              ) {
                networkRetries++;
                hls.startLoad();
                return;
              }

              if (hasAlternateFallback) {
                void fallbackToAlternateOnce();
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
                if (hasAlternateFallback) {
                  void fallbackToAlternateOnce();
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

        // 2. Water-Smooth Raw MPEG-TS Live Stream Playback
        if (info.streamKind === 'mpegts' && mpegts.isSupported()) {
          const player = mpegts.createPlayer(
            {
              type: 'mpegts',
              isLive: true,
              cors: true,
              url: urlToPlay,
            },
            {
              enableWorker: true,
              enableStashBuffer: true,
              stashInitialSize: 32 * 1024,
              autoCleanupSourceBuffer: true,
              autoCleanupMaxBackwardDuration: 30,
              autoCleanupMinBackwardDuration: 15,
              liveBufferLatencyChasing: true,
              liveBufferLatencyMaxLatency: 4.5,
              liveBufferLatencyMinRemain: 1.2,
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
                  drmLabel: null,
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
            if (hasAlternateFallback) {
              void fallbackToAlternateOnce();
            } else {
              destroyEngines();
              setLoading(false);
              setErrorMsg('MPEG-TS live stream interrupted or unreachable.');
            }
          });
          return;
        }

        // 3. Generic MP4 / Native video fallback
        vid.src = urlToPlay;
        vid.addEventListener(
          'error',
          () => {
            if (!cancelled && hasAlternateFallback) {
              void fallbackToAlternateOnce();
            }
          },
          { once: true }
        );
        attemptAutoplay(vid);
        setLoading(false);
        setTelemetry({
          engine: 'Native',
          deliveryMode,
          resolution: 'Auto',
          streamUrl: urlToPlay,
          status: 'playing',
          drmLabel: null,
        });
      };

      const pageIsHttps = window.location.protocol === 'https:';
      const upstreamHost = extractUrlHost(info.directStreamUrl);
      const isDirectMixedContentBlocked = pageIsHttps && !info.isDirectHttps;
      const isHostCorsBlocked = Boolean(
        upstreamHost && corsBlockedDirectHosts.has(upstreamHost)
      );
      const needsProxyForDrmLicense = Boolean(
        activeDrm &&
          activeDrm.scheme !== 'clearkey' &&
          activeDrm.proxiedLicenseUrl
      );

      // User-IP Ultra-Low-Latency Direct Mode:
      // When enabled (and not requiring custom Stalker/M3U HTTP headers or mixed-content proxy),
      // connect directly from the viewer's browser IP to the CDN edge first, with instant (~40ms)
      // zero-interruption failover to the XOR Proxy (which also forwards viewer IP edge headers)!
      const canTryDirectUserIpFirst =
        !info.isDemo &&
        !info.requiresHeaderProxy &&
        !isDirectMixedContentBlocked &&
        !isHostCorsBlocked &&
        !needsProxyForDrmLicense &&
        Boolean(info.directStreamUrl) &&
        (Boolean(info.preferDirectUserIp) ||
          Boolean(upstreamHost && directPreferredHosts.has(upstreamHost)) ||
          !info.proxyEnabled);

      if (canTryDirectUserIpFirst) {
        tryPlayUrl(
          info.directStreamUrl,
          directModeLabel,
          info.proxyStreamUrl ? 'to-proxy' : 'none'
        );
      } else {
        tryPlayUrl(
          info.proxyStreamUrl,
          proxyModeLabel,
          !info.requiresHeaderProxy && !isDirectMixedContentBlocked
            ? 'to-direct'
            : 'none'
        );
      }
    };

    startPlayback();

    return () => {
      cancelled = true;
      destroyEngines();
    };
  }, [portalId, channel?.id, reloadTrigger, miniMode, destroyEngines, destroyEnginesAsync, attemptAutoplay]);

  // Self-Healing Live Stream Stall Watchdog (nudges over micro-gaps so playback flows like water)
  useEffect(() => {
    if (!channel || studioFallbackActive || errorMsg) return;
    let lastTime = -1;
    let stuckTicks = 0;

    const timer = window.setInterval(() => {
      const vid = videoRef.current;
      if (!vid || vid.paused || vid.ended) {
        stuckTicks = 0;
        return;
      }
      if (Math.abs(vid.currentTime - lastTime) < 0.01) {
        stuckTicks++;
        if (stuckTicks === 2 && vid.buffered.length > 0) {
          // Jump micro-hole into next buffered segment
          for (let i = 0; i < vid.buffered.length; i++) {
            const start = vid.buffered.start(i);
            const end = vid.buffered.end(i);
            if (start > vid.currentTime && start - vid.currentTime < 4) {
              vid.currentTime = start + 0.1;
              break;
            }
            if (end > vid.currentTime + 0.5 && vid.readyState < 3) {
              vid.currentTime = Math.min(end - 0.3, vid.currentTime + 0.25);
              break;
            }
          }
        } else if (stuckTicks >= 4 && hlsRef.current) {
          hlsRef.current.startLoad();
          stuckTicks = 0;
        }
      } else {
        lastTime = vid.currentTime;
        stuckTicks = 0;
      }
    }, 2200);

    return () => window.clearInterval(timer);
  }, [channel?.id, studioFallbackActive, errorMsg]);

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

      const localTimeStr = formatLocalClock(new Date(), true);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '14px monospace';
      ctx.fillText(
        `LOCAL TIME: ${localTimeStr} (${tzInfo.timeZone} • ${tzInfo.offsetLabel})  •  1080p60`,
        w / 2,
        h / 2 + 40
      );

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
    } else if (shakaRef.current) {
      if (levelIdx === -1) {
        shakaRef.current.configure({ abr: { enabled: true } });
      } else {
        shakaRef.current.configure({ abr: { enabled: false } });
        const targetTrack = shakaVariantsRef.current[levelIdx];
        if (targetTrack) {
          shakaRef.current.selectVariantTrack(targetTrack, true);
        }
      }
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
      const orient = (window.screen as Screen & {
        orientation?: {
          lock?: (mode: string) => Promise<void>;
          unlock?: () => void;
        };
      })?.orientation;

      if (document.fullscreenElement) {
        orient?.unlock?.();
        await document.exitFullscreen();
      } else {
        await target.requestFullscreen();
        if (window.matchMedia?.('(pointer: coarse)').matches) {
          orient?.lock?.('landscape').catch(() => {});
        }
      }
    } catch {
      // ignore
    }
  };

  // PC Mouse Wheel Volume Adjust
  const handleWheel = (e: React.WheelEvent) => {
    if (miniMode || isGuideOverlayOpen || isScreenLocked) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    const next = Math.max(0, Math.min(1, Number((volume + delta).toFixed(2))));
    setAutoMutedByBrowser(false);
    onVolumeChange(next);
  };

  // Mobile Touch Gestures: Horizontal Swipe = Zap Channels, Right-Side Vertical Drag in Fullscreen = Volume
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      t: Date.now(),
      startVol: volume,
    };
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (isScreenLocked || !touchStartRef.current || e.touches.length !== 1) return;
    if (!(isFullscreen || isTvMode)) return;
    const curX = e.touches[0].clientX;
    const curY = e.touches[0].clientY;
    const dx = curX - touchStartRef.current.x;
    const dy = touchStartRef.current.y - curY; // swipe up = increase volume
    // Right half of screen vertical gesture adjusts volume smoothly on Mobile Landscape
    if (
      touchStartRef.current.x > window.innerWidth * 0.52 &&
      Math.abs(dy) > 22 &&
      Math.abs(dx) < 35
    ) {
      const volDelta = dy / 220;
      const nextVol = Math.max(
        0,
        Math.min(1, Number((touchStartRef.current.startVol + volDelta).toFixed(2)))
      );
      setAutoMutedByBrowser(false);
      onVolumeChange(nextVol);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || e.changedTouches.length !== 1) return;
    if (isScreenLocked) {
      touchStartRef.current = null;
      return;
    }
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
  const remainingMins =
    currentProgram && currentProgram.stopTimestamp > nowSec
      ? Math.max(1, Math.ceil((currentProgram.stopTimestamp - nowSec) / 60))
      : null;

  const osdBtnFocusClass =
    'focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:bg-sky-500/30 focus-visible:text-white focus-visible:scale-105 outline-none';

  return (
    <div
      onMouseMove={() => {
        if (!isScreenLocked) revealOsd();
      }}
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onClick={() => {
        if (showQualityMenu || showAudioMenu || showMobileVol) {
          setShowQualityMenu(false);
          setShowAudioMenu(false);
          setShowMobileVol(false);
          return;
        }
        if (window.matchMedia('(pointer: coarse)').matches) {
          setShowOsd((prev) => !prev);
        } else {
          revealOsd();
        }
      }}
      className={`relative w-full bg-black overflow-hidden select-none group flex items-center justify-center transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isImmersive
          ? `h-full w-full rounded-none ${!showOsd ? 'cursor-none' : ''}`
          : 'aspect-video lg:rounded-2xl nexus-cinema-stage lg:max-h-[calc(100vh-12.5rem)]'
      }`}
    >
      {/* HTML5 Video Element */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        preload="auto"
        onPlay={() => {
          setIsPlaying(true);
          setTelemetry((prev) => ({ ...prev, status: 'playing' }));
        }}
        onPlaying={(e) => {
          setLoading(false);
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
        onDoubleClick={(e) => {
          if (!isScreenLocked) handleToggleFullscreen(e);
        }}
        className={`bg-black transition-opacity duration-150 ease-out ${
          loading ? 'opacity-85' : 'opacity-100'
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

      {/* Mobile Touch Screen Lock Pill (prevents accidental taps/swipes while holding phone) */}
      {isScreenLocked && (
        <div
          className={`absolute top-3 right-3 sm:top-4 sm:right-4 z-30 transition-opacity duration-300 ${
            showOsd ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsScreenLocked(false);
              revealOsd();
            }}
            className="px-3.5 py-2 rounded-full bg-amber-500/95 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-xl flex items-center gap-1.5 cursor-pointer active:scale-95 transition"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Screen Locked • Tap to Unlock</span>
          </button>
        </div>
      )}

      {/* Top Bar Inside Immersive / Fullscreen / Smart TV Mode (with Live User Local Timezone Clock!) */}
      {isImmersive && !isGuideOverlayOpen && !isScreenLocked && (
        <div
          className={`absolute top-0 inset-x-0 z-30 p-3 sm:p-4 bg-gradient-to-b from-slate-950/90 via-slate-950/45 to-transparent flex items-center justify-between gap-2 transition-opacity duration-300 ${
            showOsd ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <button
            type="button"
            data-osd-control="1"
            onClick={(e) => {
              e.stopPropagation();
              onOpenGuideOverlay();
            }}
            className={`px-3.5 sm:px-4 py-2 rounded-xl bg-slate-900/90 hover:bg-sky-500 hover:text-slate-950 text-white border border-slate-700 font-bold text-xs sm:text-sm flex items-center gap-2 shadow-lg cursor-pointer transition ${osdBtnFocusClass}`}
          >
            <List className="w-4 h-4" />
            <span>Channel Guide (OK)</span>
          </button>

          <div className="flex items-center gap-2">
            {/* Live User Local Timezone Clock */}
            <div
              title={`Local Timezone: ${tzInfo.timeZone} (${tzInfo.offsetLabel})`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900/90 backdrop-blur-md border border-white/12 text-xs sm:text-sm font-mono text-white shadow-lg"
            >
              <Clock className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span className="font-bold">{localClock}</span>
              <span className="hidden sm:inline text-[11px] text-sky-300/90 px-1.5 py-0.2 rounded bg-sky-500/15 border border-sky-400/25">
                {tzInfo.cityLabel} • {tzInfo.offsetLabel}
              </span>
            </div>

            {isTvMode && (
              <button
                type="button"
                data-osd-control="1"
                onClick={(e) => {
                  e.stopPropagation();
                  if (document.fullscreenElement) {
                    document.exitFullscreen().catch(() => {});
                  }
                  onExitTvMode();
                }}
                className={`px-3 sm:px-3.5 py-2 rounded-xl bg-slate-900/90 hover:bg-rose-500/20 text-slate-200 hover:text-rose-200 border border-slate-700 text-xs sm:text-sm font-semibold flex items-center gap-1.5 cursor-pointer transition ${osdBtnFocusClass}`}
              >
                <X className="w-4 h-4" />
                <span className="hidden xs:inline sm:inline">Exit TV</span>
              </button>
            )}
          </div>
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
      {showOsd && !loading && !errorMsg && !isGuideOverlayOpen && !isScreenLocked && (
        <div className="md:hidden absolute inset-0 z-20 flex items-center justify-center gap-7 pointer-events-none">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPrevChannel();
              revealOsd();
            }}
            className="pointer-events-auto w-11 h-11 rounded-full bg-slate-950/80 backdrop-blur-md border border-white/20 text-white shadow-lg flex items-center justify-center active:scale-90 transition"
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
            className="pointer-events-auto w-14 h-14 rounded-full bg-sky-500/95 text-slate-950 shadow-[0_8px_28px_rgba(56,189,248,0.45)] flex items-center justify-center active:scale-90 transition"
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
            className="pointer-events-auto w-11 h-11 rounded-full bg-slate-950/80 backdrop-blur-md border border-white/20 text-white shadow-lg flex items-center justify-center active:scale-90 transition"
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
          <div className="flex flex-wrap items-center justify-center gap-2.5">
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
            {window.self !== window.top && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  window.open(window.location.href, '_blank', 'noopener,noreferrer');
                }}
                className="px-4 py-2 rounded-xl bg-purple-500/25 hover:bg-purple-500/35 border border-purple-400/40 text-purple-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                Open Full Tab
              </button>
            )}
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

      {/* Authentic STB On-Screen Display (OSD) Info Banner + Multi-Device Player Controls */}
      {!isGuideOverlayOpen && !isScreenLocked && (
        <div
          onClick={(e) => {
            e.stopPropagation();
            revealOsd();
          }}
          className={`absolute inset-x-0 bottom-0 z-20 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] bg-gradient-to-t from-[#040711]/98 via-[#040711]/84 to-transparent pt-10 sm:pt-16 px-2.5 sm:px-5 pb-2 sm:pb-4 ${
            showOsd || !isPlaying
              ? 'opacity-100 translate-y-0'
              : 'opacity-0 translate-y-3 pointer-events-none'
          }`}
        >
          {/* Channel OSD Card (scales larger in Smart TV / Fullscreen mode for 10-foot viewing!) */}
          <div
            className={`mb-2 sm:mb-3 rounded-xl sm:rounded-2xl bg-[#070b18]/88 backdrop-blur-2xl border border-white/[0.11] shadow-[0_18px_45px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.08)] ${
              isImmersive ? 'p-3 sm:p-4 max-w-5xl mx-auto' : 'p-2 sm:p-3'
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
                      const img = e.currentTarget;
                      if (
                        channel.logo?.startsWith('https://') &&
                        img.dataset.directTried !== '1'
                      ) {
                        img.dataset.directTried = '1';
                        img.src = channel.logo;
                        return;
                      }
                      img.style.display = 'none';
                    }}
                    className={`rounded-lg object-contain bg-slate-950 p-0.5 border border-slate-800 hidden xs:block sm:block ${
                      isImmersive ? 'w-11 h-11' : 'w-8 h-8 sm:w-9 sm:h-9'
                    }`}
                  />
                ) : null}
              </div>

              {/* Channel Title + Local Timezone EPG Now/Next */}
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <h3
                      className={`font-bold text-white truncate ${
                        isImmersive ? 'text-sm sm:text-xl' : 'text-xs sm:text-base'
                      }`}
                    >
                      {channel.name}
                    </h3>
                    <span className="hidden sm:inline text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 shrink-0">
                      {channel.genre_name}
                    </span>
                  </div>

                  {/* Compact Mobile Live + Local Clock pill */}
                  <span className="sm:hidden inline-flex items-center gap-1 text-[10px] font-mono text-slate-300 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                    {localClock}
                  </span>
                </div>

                {currentProgram ? (
                  <div className="mt-0.5 sm:mt-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs">
                      <span className="text-sky-300 font-medium truncate">
                        <span className="text-[10px] font-mono uppercase text-emerald-400 mr-1.5">
                          NOW
                        </span>
                        {formatEpgRangeLocal(currentProgram) && (
                          <span className="font-mono text-slate-300 mr-1.5">
                            {formatEpgRangeLocal(currentProgram)}
                          </span>
                        )}
                        {currentProgram.name}
                        {remainingMins !== null && (
                          <span className="hidden sm:inline text-[10px] font-mono text-slate-400 ml-1.5">
                            ({remainingMins}m left)
                          </span>
                        )}
                      </span>
                      {nextProgram && (
                        <span className="hidden md:inline text-[11px] text-slate-400 truncate shrink-0 max-w-[270px]">
                          Next {formatEpgStartLocal(nextProgram) ? `${formatEpgStartLocal(nextProgram)}: ` : ': '}
                          {nextProgram.name}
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
                    {channel.genre_name} • {telemetry.engine} • {localClock} ({tzInfo.offsetLabel})
                  </p>
                )}
              </div>

              {/* Right Stream & Local Timezone Badges */}
              <div className="hidden sm:flex flex-col items-end gap-1 shrink-0">
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                    LIVE
                  </span>
                  {telemetry.drmLabel && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-400/35">
                      <KeyRound className="w-2.5 h-2.5 text-emerald-400" />
                      {telemetry.drmLabel}
                    </span>
                  )}
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-sky-300 border border-slate-700">
                    {telemetry.resolution}
                  </span>
                </div>
                <span className="inline-flex items-center gap-1.5 text-[10px] font-medium text-slate-400">
                  {telemetry.deliveryMode.startsWith('XOR Proxy') ? (
                    <>
                      <Shield className="w-3 h-3 text-indigo-400" />
                      {telemetry.deliveryMode}
                    </>
                  ) : (
                    <>
                      <Globe className="w-3 h-3 text-emerald-400" />
                      <span className="text-emerald-300 font-semibold">
                        {telemetry.deliveryMode}
                      </span>
                    </>
                  )}
                  <span className="text-slate-600">•</span>
                  <span className="font-mono text-slate-300" title={tzInfo.timeZone}>
                    {localClock} ({tzInfo.offsetLabel})
                  </span>
                </span>
              </div>
            </div>
          </div>

          {/* Bottom Interactive Controls Row — Adaptive for Mobile Touch, Smart TV D-Pad & PC */}
          <div
            className={`flex items-center justify-between gap-1.5 sm:gap-2 ${
              isImmersive ? 'max-w-5xl mx-auto' : ''
            }`}
          >
            {/* Left Transport & Volume Cluster */}
            <div className="flex items-center gap-1 sm:gap-1.5">
              {isImmersive && (
                <button
                  type="button"
                  data-osd-control="1"
                  onClick={onOpenGuideOverlay}
                  title="Open Channel Guide (OK / G)"
                  className={`px-2.5 py-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-300 border border-sky-500/30 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${osdBtnFocusClass}`}
                >
                  <List className="w-4 h-4" />
                  <span className="hidden sm:inline">Guide</span>
                </button>
              )}

              <button
                type="button"
                data-osd-control="1"
                data-osd-primary="1"
                onClick={handleTogglePlay}
                title="Play / Pause (Space / K)"
                className={`p-2 sm:p-2.5 rounded-lg bg-white/12 hover:bg-white/22 text-white transition cursor-pointer ${osdBtnFocusClass}`}
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>

              <button
                type="button"
                data-osd-control="1"
                onClick={onPrevChannel}
                title="Previous Channel (↑ / CH-)"
                className={`p-2 sm:p-2.5 rounded-lg bg-white/5 hover:bg-white/15 text-slate-200 transition cursor-pointer hidden md:inline-flex ${osdBtnFocusClass}`}
              >
                <SkipBack className="w-4 h-4" />
              </button>

              <button
                type="button"
                data-osd-control="1"
                onClick={onNextChannel}
                title="Next Channel (↓ / CH+)"
                className={`p-2 sm:p-2.5 rounded-lg bg-white/5 hover:bg-white/15 text-slate-200 transition cursor-pointer hidden md:inline-flex ${osdBtnFocusClass}`}
              >
                <SkipForward className="w-4 h-4" />
              </button>

              <button
                type="button"
                data-osd-control="1"
                onClick={onRecallChannel}
                title="Recall Previous Channel (Backspace)"
                className={`p-2 sm:p-2.5 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer ${osdBtnFocusClass}`}
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              {/* Adaptive Volume Control: Popover Slider on Mobile (< sm), Inline Slider on Tablet/PC/TV */}
              <div className="relative flex items-center gap-1.5 pl-0.5">
                <button
                  type="button"
                  data-osd-control="1"
                  onClick={() => {
                    if (window.innerWidth < 640) {
                      setShowQualityMenu(false);
                      setShowAudioMenu(false);
                      if (autoMutedByBrowser) {
                        setAutoMutedByBrowser(false);
                      } else {
                        setShowMobileVol((v) => !v);
                      }
                      return;
                    }
                    if (autoMutedByBrowser) {
                      setAutoMutedByBrowser(false);
                    } else {
                      onToggleMute();
                    }
                  }}
                  title="Volume / Mute (M or Mouse Wheel)"
                  className={`p-2 sm:p-2.5 rounded-lg hover:bg-white/10 text-slate-200 transition cursor-pointer ${osdBtnFocusClass}`}
                >
                  {isMuted || autoMutedByBrowser || volume === 0 ? (
                    <VolumeX className="w-4 h-4 text-rose-400" />
                  ) : (
                    <Volume2 className="w-4 h-4" />
                  )}
                </button>

                {/* Mobile Touch Volume Popover (< sm) */}
                {showMobileVol && (
                  <div className="sm:hidden nexus-popover-up absolute bottom-12 left-0 px-3 py-2.5 rounded-2xl bg-[#060a17]/96 backdrop-blur-2xl border border-white/15 shadow-2xl flex items-center gap-2.5 z-40">
                    <button
                      type="button"
                      onClick={() => onToggleMute()}
                      className="p-1.5 rounded-lg bg-slate-800 text-slate-200"
                    >
                      {isMuted || volume === 0 ? (
                        <VolumeX className="w-3.5 h-3.5 text-rose-400" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5 text-sky-400" />
                      )}
                    </button>
                    <input
                      type="range"
                      aria-label="Mobile Volume"
                      min={0}
                      max={1}
                      step={0.05}
                      value={isMuted || autoMutedByBrowser ? 0 : volume}
                      onChange={(e) => {
                        setAutoMutedByBrowser(false);
                        onVolumeChange(Number(e.target.value));
                      }}
                      className="w-28 accent-sky-400"
                    />
                    <span className="text-[11px] font-mono font-bold text-white w-8 text-right">
                      {isMuted ? 0 : Math.round(volume * 100)}%
                    </span>
                  </div>
                )}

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

            {/* Right Utility, Audio/Quality, Screen-Lock & Fullscreen Cluster */}
            <div className="flex items-center gap-1 sm:gap-1.5">
              {/* Favorite Star */}
              <button
                type="button"
                data-osd-control="1"
                onClick={onToggleFavorite}
                title="Toggle Favorite (S / Yellow)"
                className={`p-2 sm:p-2.5 rounded-lg transition cursor-pointer ${osdBtnFocusClass} ${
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
                data-osd-control="1"
                onClick={onCycleAspectRatio}
                title={`Aspect Ratio: ${aspectRatio.toUpperCase()} (A / Green)`}
                className={`px-2 py-2 rounded-lg bg-white/5 hover:bg-white/15 text-[11px] font-mono text-slate-200 flex items-center gap-1 transition cursor-pointer ${osdBtnFocusClass}`}
              >
                <Ratio className="w-3.5 h-3.5 text-sky-400" />
                <span className="hidden md:inline uppercase">{aspectRatio}</span>
              </button>

              {/* Reload Stream */}
              <button
                type="button"
                data-osd-control="1"
                onClick={() => window.dispatchEvent(new CustomEvent('nexus-reload-stream'))}
                title="Reload Stream (R / Red)"
                className={`p-2 sm:p-2.5 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer ${osdBtnFocusClass}`}
              >
                <RefreshCw className="w-4 h-4" />
              </button>

              {/* Multi-Audio Language Selector (HLS & Shaka DASH/DRM) */}
              {audioTracks.length > 1 && (
                <div className="relative">
                  <button
                    type="button"
                    data-osd-control="1"
                    onClick={() => {
                      setShowQualityMenu(false);
                      setShowMobileVol(false);
                      setShowAudioMenu((v) => !v);
                    }}
                    title="Audio Language Track (Auto-prefers Bangla, then Hindi)"
                    className={`px-2 sm:px-2.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-mono text-slate-200 flex items-center gap-1 transition cursor-pointer ${osdBtnFocusClass}`}
                  >
                    <Languages className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="hidden sm:inline max-w-[70px] truncate">
                      {audioTracks.find((t) => t.index === selectedAudioTrack)?.label ||
                        'Audio'}
                    </span>
                  </button>

                  {showAudioMenu && (
                    <div className="nexus-popover-up absolute bottom-12 right-0 w-48 max-h-60 overflow-y-auto rounded-2xl bg-[#060a17]/96 backdrop-blur-2xl border border-white/15 shadow-2xl py-1.5 z-40 text-xs">
                      <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 border-b border-white/[0.06]">
                        Audio Track
                      </div>
                      {audioTracks.map((t) => (
                        <button
                          key={t.index}
                          type="button"
                          onClick={() => {
                            setSelectedAudioTrack(t.index);
                            setShowAudioMenu(false);
                            if (hlsRef.current) {
                              hlsRef.current.audioTrack = t.index;
                            } else if (shakaRef.current) {
                              const tr = shakaAudioTracksRef.current[t.index];
                              if (tr) {
                                shakaRef.current.selectAudioTrack(tr);
                              }
                            }
                          }}
                          className={`w-full text-left px-3 py-2.5 hover:bg-slate-800 cursor-pointer flex items-center justify-between ${
                            selectedAudioTrack === t.index
                              ? 'text-emerald-400 font-bold bg-emerald-500/10'
                              : 'text-slate-300'
                          }`}
                        >
                          <span className="truncate">{t.label}</span>
                          {selectedAudioTrack === t.index && (
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Stream Quality Selector (HLS & Shaka DASH/DRM) */}
              {qualities.length > 1 && (
                <div className="relative">
                  <button
                    type="button"
                    data-osd-control="1"
                    onClick={() => {
                      setShowAudioMenu(false);
                      setShowMobileVol(false);
                      setShowQualityMenu((v) => !v);
                    }}
                    title="Stream Resolution / Bitrate"
                    className={`px-2 sm:px-2.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-mono text-slate-200 flex items-center gap-1 transition cursor-pointer ${osdBtnFocusClass}`}
                  >
                    <Settings className="w-3.5 h-3.5 text-sky-400" />
                    <span className="text-[11px] sm:text-xs">
                      {selectedQuality === -1
                        ? 'Auto'
                        : qualities
                            .find((q) => q.index === selectedQuality)
                            ?.label.split(' ')[0] || 'HD'}
                    </span>
                  </button>

                  {showQualityMenu && (
                    <div className="nexus-popover-up absolute bottom-12 right-0 w-48 max-h-60 overflow-y-auto rounded-2xl bg-[#060a17]/96 backdrop-blur-2xl border border-white/15 shadow-2xl py-1.5 z-40 text-xs">
                      <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 border-b border-white/[0.06]">
                        Video Quality
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSelectQuality(-1)}
                        className={`w-full text-left px-3 py-2.5 hover:bg-slate-800 cursor-pointer flex items-center justify-between ${
                          selectedQuality === -1
                            ? 'text-sky-400 font-bold bg-sky-500/10'
                            : 'text-slate-300'
                        }`}
                      >
                        <span>
                          Auto Adaptive
                          {telemetry.resolution && telemetry.resolution !== 'Auto'
                            ? ` (${telemetry.resolution.split('x')[1] || telemetry.resolution}p)`
                            : ''}
                        </span>
                        {selectedQuality === -1 && (
                          <span className="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" />
                        )}
                      </button>
                      {qualities.map((q) => (
                        <button
                          key={q.index}
                          type="button"
                          onClick={() => handleSelectQuality(q.index)}
                          className={`w-full text-left px-3 py-2.5 hover:bg-slate-800 cursor-pointer flex items-center justify-between ${
                            selectedQuality === q.index
                              ? 'text-sky-400 font-bold bg-sky-500/10'
                              : 'text-slate-300'
                          }`}
                        >
                          <span>{q.label}</span>
                          {selectedQuality === q.index && (
                            <span className="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" />
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Mobile Touch Lock Toggle (< md) */}
              <button
                type="button"
                onClick={() => setIsScreenLocked(true)}
                title="Lock Touch Controls"
                className="md:hidden p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer"
              >
                <Unlock className="w-4 h-4" />
              </button>

              {/* Desktop Sidebar / Cinema View Toggle */}
              {!isImmersive && (
                <button
                  type="button"
                  data-osd-control="1"
                  onClick={onToggleTheater}
                  title="Toggle Wide Cinema View (T)"
                  className={`p-2 sm:p-2.5 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer hidden lg:inline-flex ${osdBtnFocusClass}`}
                >
                  {theaterMode ? (
                    <PanelLeftOpen className="w-4 h-4 text-sky-400" />
                  ) : (
                    <PanelLeftClose className="w-4 h-4" />
                  )}
                </button>
              )}

              {/* Picture-in-Picture (PC / Tablet) */}
              <button
                type="button"
                data-osd-control="1"
                onClick={handleTogglePiP}
                title="Picture-in-Picture (P)"
                className={`p-2 sm:p-2.5 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition cursor-pointer hidden sm:inline-flex ${osdBtnFocusClass}`}
              >
                <PictureInPicture2 className="w-4 h-4" />
              </button>

              {/* Fullscreen (Auto-rotates Landscape on Mobile!) */}
              <button
                type="button"
                data-osd-control="1"
                onClick={handleToggleFullscreen}
                title="Fullscreen (F / Double-Click)"
                className={`p-2 sm:p-2.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-300 border border-sky-500/30 transition cursor-pointer ${osdBtnFocusClass}`}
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
