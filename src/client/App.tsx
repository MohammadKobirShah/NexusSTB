import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  Megaphone,
  Wrench,
  ShieldAlert,
  KeyRound,
  X,
} from 'lucide-react';
import { api, ApiError } from './api';
import type {
  ActiveTab,
  ChannelStore,
  ClientSessionState,
  PortalsState,
  PublicServerInfo,
  UserState,
  ViewerRole,
} from './types';
import { AuthScreen } from './components/AuthScreen';
import { TopNav } from './components/TopNav';
import { MobileBottomNav } from './components/MobileBottomNav';
import { StbWorkspace } from './components/StbWorkspace';
import { AdminControlPanel } from './components/AdminControlPanel';
import { PortalManager } from './components/PortalManager';
import { PlaylistStudio } from './components/PlaylistStudio';
import { VirtualRemote } from './components/VirtualRemote';
import { ParentalUnlockModal } from './components/ParentalUnlockModal';
import {
  loadBestStoredVault,
  saveBrowserVault,
  setExplicitLogoutFlag,
  wasExplicitlyLoggedOut,
} from './vaultStorage';

function loadLocalViewerFavorites(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem('nexus_viewer_favs');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function loadLocalViewerRecent(): Array<{
  portalId: string;
  channelId: string;
  watchedAt: number;
}> {
  try {
    const raw = localStorage.getItem('nexus_viewer_recent');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const App: React.FC = () => {
  const [booting, setBooting] = useState(true);
  const [isSetupRequired, setIsSetupRequired] = useState(false);
  const [expiredNotice, setExpiredNotice] = useState(false);

  const [viewerRole, setViewerRole] = useState<ViewerRole>('public');
  const [user, setUser] = useState<UserState | null>(null);
  const [clientSession, setClientSession] = useState<ClientSessionState | null>(null);
  const [publicAccessActive, setPublicAccessActive] = useState(false);
  const [publicConfig, setPublicConfig] = useState<PublicServerInfo | null>(null);
  const [ipBlocked, setIpBlocked] = useState(false);

  const [forceLoginScreen, setForceLoginScreen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return params.get('admin') === '1' || window.location.pathname === '/admin';
  });
  const [announcementDismissed, setAnnouncementDismissed] = useState(false);

  // Local favorites & recent channels for Public & Client viewers
  const [viewerFavorites, setViewerFavorites] = useState<Record<string, string[]>>(() =>
    loadLocalViewerFavorites()
  );
  const [viewerRecent, setViewerRecent] = useState<
    Array<{ portalId: string; channelId: string; watchedAt: number }>
  >(() => loadLocalViewerRecent());

  const [activeTab, setActiveTab] = useState<ActiveTab>('tv');
  const [isTvMode, setIsTvMode] = useState(false);
  const [portalsState, setPortalsState] = useState<PortalsState>({
    activePortalId: null,
    portals: [],
  });
  const [channelStore, setChannelStore] = useState<ChannelStore | null>(null);
  const [loadingChannels, setLoadingChannels] = useState(false);

  const [showRemote, setShowRemote] = useState(false);
  const [showParentalModal, setShowParentalModal] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(
    null
  );

  const remoteActionsRef = useRef<{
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
  } | null>(null);

  const showToast = useCallback((type: 'success' | 'error', msg: string) => {
    setToast({ type, msg });
  }, []);

  const notifyAdapter = useCallback(
    (msg: string, type: 'success' | 'error' = 'success') => {
      setToast({ type, msg });
    },
    []
  );

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3800);
    return () => window.clearTimeout(t);
  }, [toast]);

  const applyStatusResponse = useCallback(
    (res: Awaited<ReturnType<typeof api.getAuthStatus>>) => {
      setIsSetupRequired(Boolean(res.isSetupRequired));
      setExpiredNotice(Boolean(res.expired));
      setIpBlocked(Boolean(res.ipBlocked));
      if (res.publicConfig) {
        setPublicConfig(res.publicConfig);
      }

      if (res.authenticated && res.role === 'admin' && res.user) {
        setExplicitLogoutFlag(false);
        setViewerRole('admin');
        setUser(res.user);
        setClientSession(null);
        setPublicAccessActive(false);
        setForceLoginScreen(false);
        if (typeof window !== 'undefined') {
          const params = new URLSearchParams(window.location.search);
          if (params.get('admin') === '1' || window.location.pathname === '/admin') {
            window.history.replaceState({}, '', '/');
            setActiveTab('admin');
          }
        }
        return;
      }

      if (res.authenticated && res.role === 'client' && res.client) {
        setViewerRole('client');
        setClientSession(res.client);
        setUser(null);
        setPublicAccessActive(false);
        setActiveTab('tv');
        return;
      }

      if (res.publicAccess) {
        setViewerRole('public');
        setPublicAccessActive(true);
        setUser(null);
        setClientSession(null);
        setActiveTab('tv');
        return;
      }

      setUser(null);
      setClientSession(null);
      setPublicAccessActive(false);
    },
    []
  );

  // Initial auth check + Automatic Sleep/Redeploy Vault Rehydration
  useEffect(() => {
    let mounted = true;

    const initApp = async () => {
      try {
        const res = await api.getAuthStatus();
        if (!mounted) return;

        // If cloud container woke from sleep with wiped disk, auto-rehydrate from Browser Encrypted Vault!
        if (res.isSetupRequired) {
          const savedVault = await loadBestStoredVault();
          if (savedVault) {
            try {
              const restored = await api.rehydrateVault(savedVault);
              if (!mounted) return;
              if (wasExplicitlyLoggedOut()) {
                await api.logout().catch(() => {});
                const freshStatus = await api.getAuthStatus().catch(() => null);
                if (freshStatus && mounted) applyStatusResponse(freshStatus);
                setBooting(false);
                return;
              }
              setIsSetupRequired(false);
              setExpiredNotice(false);
              setPortalsState(restored.state);
              setViewerRole('admin');
              setUser(restored.user);
              if (restored.user.publicServer) {
                setPublicConfig(restored.user.publicServer);
              }
              setBooting(false);
              return;
            } catch {
              // Vault expired or invalid secret; proceed to normal setup
            }
          }
        }

        applyStatusResponse(res);
      } catch {
        // ignore
      } finally {
        if (mounted) setBooting(false);
      }
    };

    initApp();
    return () => {
      mounted = false;
    };
  }, [applyStatusResponse]);

  const hasAuthorizedWorkspace = Boolean(
    user || clientSession || (publicAccessActive && !forceLoginScreen)
  );

  // Update browser tab title dynamically when custom Server Branding is configured
  const effectivePublicConfig = user?.publicServer || publicConfig;
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const title = effectivePublicConfig?.serverTitle || 'NexusSTB';
    const sub = effectivePublicConfig?.serverSubtitle || 'Live TV & Smart STB';
    document.title = `${title} — ${sub}`;
  }, [effectivePublicConfig?.serverTitle, effectivePublicConfig?.serverSubtitle]);

  // Automatically keep Browser Encrypted Vault synchronized whenever Admin account, portals, or channels update
  useEffect(() => {
    if (!user || viewerRole !== 'admin') return;
    const timer = window.setTimeout(() => {
      api
        .getVault()
        .then((v) => saveBrowserVault(v.compactSeed, v.fullVault))
        .catch(() => {});
    }, 900);
    return () => window.clearTimeout(timer);
  }, [
    user,
    viewerRole,
    portalsState.activePortalId,
    portalsState.portals.length,
    channelStore?.portalId,
    channelStore?.fetched_at,
  ]);

  const refreshPortals = useCallback(async () => {
    try {
      const state = await api.getPortals();
      setPortalsState(state);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        if (viewerRole === 'admin') {
          setUser(null);
          setExpiredNotice(true);
        } else if (viewerRole === 'client') {
          setClientSession(null);
          showToast('error', err.message || 'Session ended.');
        } else {
          setPublicAccessActive(false);
        }
      }
    }
  }, [viewerRole, showToast]);

  useEffect(() => {
    if (hasAuthorizedWorkspace) {
      refreshPortals();
    }
  }, [hasAuthorizedWorkspace, viewerRole, user?.username, clientSession?.id, refreshPortals]);

  const activePortal = useMemo(() => {
    if (!portalsState.activePortalId) return portalsState.portals[0] || null;
    return (
      portalsState.portals.find((p) => p.id === portalsState.activePortalId) ||
      portalsState.portals[0] ||
      null
    );
  }, [portalsState]);

  // Synthesize safe UserState for StbWorkspace & TopNav when viewing as Client or Public Guest
  const effectiveUser: UserState | null = useMemo(() => {
    if (user && viewerRole === 'admin') return user;
    if (viewerRole === 'client' && clientSession) {
      return {
        username: clientSession.username,
        streamProxy: true,
        xorKeyPreview: '',
        playlistTokenEnabled: true,
        playlistToken: clientSession.playlistToken,
        adultFilterEnabled: !clientSession.allowAdult,
        primaryLanguage: clientSession.primaryLanguage || 'bangla',
        secondaryLanguage: clientSession.secondaryLanguage || 'hindi',
        idleTimeoutMinutes: 0,
        favorites: viewerFavorites,
        recentChannels: viewerRecent,
        createdAt: '',
      };
    }
    if (publicAccessActive) {
      return {
        username: 'Guest',
        streamProxy: true,
        xorKeyPreview: '',
        playlistTokenEnabled: false,
        playlistToken: '',
        adultFilterEnabled:
          publicConfig?.enforceAdultFilterOnPublic !== undefined
            ? publicConfig.enforceAdultFilterOnPublic
            : true,
        primaryLanguage: 'bangla',
        secondaryLanguage: 'hindi',
        idleTimeoutMinutes: 0,
        favorites: viewerFavorites,
        recentChannels: viewerRecent,
        createdAt: '',
      };
    }
    return null;
  }, [
    user,
    viewerRole,
    clientSession,
    publicAccessActive,
    publicConfig?.enforceAdultFilterOnPublic,
    viewerFavorites,
    viewerRecent,
  ]);

  // Load channels whenever active portal or its sync timestamp changes
  useEffect(() => {
    if (!hasAuthorizedWorkspace || !activePortal) {
      setChannelStore(null);
      return;
    }

    let cancelled = false;
    setLoadingChannels(true);
    api
      .getChannels(activePortal.id)
      .then((store) => {
        if (!cancelled) setChannelStore(store);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          setUser(null);
          setClientSession(null);
          setPublicAccessActive(false);
          setExpiredNotice(true);
        } else if (err instanceof ApiError && (err.status === 403 || err.status === 429 || err.status === 503)) {
          showToast('error', err.message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingChannels(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    hasAuthorizedWorkspace,
    viewerRole,
    effectiveUser?.username,
    effectiveUser?.adultFilterEnabled,
    effectiveUser?.primaryLanguage,
    effectiveUser?.secondaryLanguage,
    activePortal?.id,
    activePortal?.lastSyncedAt,
    showToast,
  ]);

  // Keep viewer/admin session alive while active portal is open; enforce Admin idle timeout otherwise
  useEffect(() => {
    if (!hasAuthorizedWorkspace) return;

    if (activePortal) {
      const hb = window.setInterval(() => {
        api.heartbeat().catch(() => {});
      }, 90_000);
      return () => window.clearInterval(hb);
    }

    if (viewerRole !== 'admin' || !user || user.idleTimeoutMinutes <= 0) return;
    const timeoutMs = user.idleTimeoutMinutes * 60 * 1000;
    let idleTimer: number;

    const resetIdle = () => {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(async () => {
        await api.logout().catch(() => {});
        setUser(null);
        setExpiredNotice(true);
      }, timeoutMs);
    };

    const events = ['click', 'keydown', 'mousemove', 'scroll', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, resetIdle, { passive: true }));
    resetIdle();

    return () => {
      window.clearTimeout(idleTimer);
      events.forEach((ev) => window.removeEventListener(ev, resetIdle));
    };
  }, [hasAuthorizedWorkspace, viewerRole, user, activePortal]);

  const handleSelectPortal = async (portalId: string) => {
    if (viewerRole !== 'admin') {
      // Switch bouquet locally for Client / Public viewer without mutating global Admin activePortalId
      setPortalsState((prev) => ({ ...prev, activePortalId: portalId }));
      return;
    }
    try {
      const res = await api.activatePortal(portalId);
      setPortalsState(res.state);
    } catch (err) {
      showToast('error', (err as Error).message || 'Could not switch portal');
    }
  };

  const handleClickAdultFilter = async () => {
    if (!user || viewerRole !== 'admin') return;
    if (user.adultFilterEnabled) {
      setShowParentalModal(true);
      return;
    }
    try {
      const res = await api.setAdultFilter({ enabled: true });
      setUser(res.user);
      showToast('success', '18+ Adult Filter locked & enabled!');
    } catch (err) {
      showToast('error', (err as Error).message || 'Failed to enable Adult Filter');
    }
  };

  const handleUnlockAdultFilter = async (password: string) => {
    const res = await api.setAdultFilter({
      enabled: false,
      password,
      portalId: activePortal?.id,
    });
    setUser(res.user);
    await refreshPortals();
    if (activePortal) {
      const freshStore = await api.getChannels(activePortal.id);
      setChannelStore(freshStore);
      const unlockedCount = freshStore.adultBlockedCount || 0;
      showToast(
        'success',
        unlockedCount > 0
          ? `Adult Filter OFF — ${unlockedCount.toLocaleString()} adult channels & categories unlocked!`
          : 'Adult Filter OFF — No 18+ channels reported by this portal.'
      );
    } else {
      showToast('success', 'Parental Control verified — Adult Filter turned OFF.');
    }
  };

  const handleToggleProxyQuick = async () => {
    if (!user || viewerRole !== 'admin') return;
    try {
      const res = await api.updateSettings({ streamProxy: !user.streamProxy });
      setUser(res.user);
      showToast(
        'success',
        res.user.streamProxy
          ? 'XOR Stream Proxy enabled.'
          : 'Switched to Direct 302 CDN mode.'
      );
    } catch (err) {
      showToast('error', (err as Error).message || 'Failed to toggle proxy');
    }
  };

  const handleToggleFavorite = useCallback(
    async (channelId: string) => {
      if (!activePortal) return;
      if (viewerRole !== 'admin') {
        setViewerFavorites((prev) => {
          const list = new Set(prev[activePortal.id] || []);
          if (list.has(channelId)) list.delete(channelId);
          else list.add(channelId);
          const next = { ...prev, [activePortal.id]: Array.from(list) };
          try {
            localStorage.setItem('nexus_viewer_favs', JSON.stringify(next));
          } catch {
            // ignore
          }
          return next;
        });
        return;
      }
      try {
        const res = await api.toggleFavorite(activePortal.id, channelId);
        setUser((prev) => (prev ? { ...prev, favorites: res.favorites } : prev));
      } catch {
        // ignore
      }
    },
    [activePortal, viewerRole]
  );

  const handleRecordRecent = useCallback(
    async (channelId: string) => {
      if (!activePortal) return;
      if (viewerRole !== 'admin') {
        setViewerRecent((prev) => {
          const filtered = prev.filter(
            (r) => !(r.portalId === activePortal.id && r.channelId === channelId)
          );
          const next = [
            { portalId: activePortal.id, channelId, watchedAt: Date.now() },
            ...filtered,
          ].slice(0, 25);
          try {
            localStorage.setItem('nexus_viewer_recent', JSON.stringify(next));
          } catch {
            // ignore
          }
          return next;
        });
        return;
      }
      try {
        const res = await api.recordRecent(activePortal.id, channelId);
        setUser((prev) =>
          prev ? { ...prev, recentChannels: res.recentChannels } : prev
        );
      } catch {
        // ignore
      }
    },
    [activePortal, viewerRole]
  );

  const handleLaunchDemo = async () => {
    try {
      const res = await api.connectDemoPortal();
      setPortalsState(res.state);
      setActiveTab('tv');
      showToast(
        'success',
        `Demo STB Bouquet ready — ${res.syncedCount} channels synced!`
      );
    } catch (err) {
      showToast('error', (err as Error).message || 'Demo portal launch failed');
    }
  };

  const handleResyncActive = async () => {
    if (!activePortal || viewerRole !== 'admin') return;
    try {
      const res = await api.syncPortal(activePortal.id);
      setPortalsState(res.state);
      showToast('success', `Synced ${res.count.toLocaleString()} channels!`);
    } catch (err) {
      showToast('error', (err as Error).message || 'Channel sync failed');
    }
  };

  const handleEnterSmartTvMode = () => {
    setActiveTab('tv');
    setIsTvMode(true);
    window.setTimeout(() => {
      remoteActionsRef.current?.fullscreen();
    }, 60);
  };

  const handleLogout = async () => {
    setExplicitLogoutFlag(true);
    await api.logout().catch(() => {});
    setUser(null);
    setClientSession(null);
    setIsTvMode(false);
    setExpiredNotice(false);
    setIsSetupRequired(false);
    setActiveTab('tv');

    try {
      const status = await api.getAuthStatus();
      applyStatusResponse(status);
    } catch {
      setPublicAccessActive(false);
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen nexus-grid-bg flex flex-col items-center justify-center gap-4">
        <div className="relative w-20 h-20 flex items-center justify-center">
          <div className="absolute -inset-3 rounded-full bg-sky-500/20 blur-xl animate-pulse" />
          <div className="absolute inset-0 rounded-3xl border-2 border-sky-400/25 border-t-sky-400 animate-spin" />
          <img
            src="/logo.png"
            alt="NexusSTB"
            className="relative w-13 h-13 rounded-2xl shadow-2xl ring-1 ring-white/20"
          />
        </div>
        <span className="text-xs font-mono font-semibold text-sky-300/90 tracking-[0.22em] uppercase">
          Initializing Server...
        </span>
      </div>
    );
  }

  // IP Blocked Screen for non-admin visitors (still allows Admin Sign-In!)
  if (ipBlocked && !user && !forceLoginScreen) {
    return (
      <div className="min-h-screen nexus-grid-bg flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-3xl nexus-card-premium border border-rose-500/30 p-7 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-500/15 border border-rose-500/35 flex items-center justify-center text-rose-400">
            <ShieldAlert className="w-7 h-7" />
          </div>
          <h1 className="text-lg font-extrabold text-white">Access Restricted</h1>
          <p className="text-xs text-slate-300 leading-relaxed">
            Access from your IP address has been restricted by the server firewall.
          </p>
          <button
            type="button"
            onClick={() => setForceLoginScreen(true)}
            className="nexus-press inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-200 border border-white/10 text-xs font-semibold cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-sky-400" />
            <span>Administrator Sign In</span>
          </button>
        </div>
      </div>
    );
  }

  // Maintenance Screen for non-admin visitors (still allows Admin Sign-In!)
  if (
    !user &&
    !isSetupRequired &&
    publicConfig?.maintenanceMode &&
    !forceLoginScreen
  ) {
    return (
      <div className="min-h-screen nexus-grid-bg flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-3xl nexus-card-premium border border-amber-500/30 p-7 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-amber-300">
            <Wrench className="w-7 h-7" />
          </div>
          <h1 className="text-lg font-extrabold text-white">
            {publicConfig.serverTitle || 'NexusSTB'} — Scheduled Maintenance
          </h1>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            {publicConfig.maintenanceMessage}
          </p>
          <button
            type="button"
            onClick={() => setForceLoginScreen(true)}
            className="nexus-press inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-200 border border-white/12 text-xs font-semibold cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-sky-400" />
            <span>Administrator Sign In</span>
          </button>
        </div>
      </div>
    );
  }

  if (!effectiveUser || forceLoginScreen) {
    const canReturnToPublic =
      !isSetupRequired &&
      publicConfig?.serverMode === 'public' &&
      !publicConfig?.maintenanceMode &&
      !ipBlocked;

    return (
      <AuthScreen
        isSetup={isSetupRequired}
        expiredNotice={expiredNotice}
        publicConfig={publicConfig}
        onBackToPublicTv={
          canReturnToPublic
            ? () => {
                setForceLoginScreen(false);
                setPublicAccessActive(true);
                setViewerRole('public');
                if (typeof window !== 'undefined') {
                  window.history.replaceState({}, '', '/');
                }
              }
            : undefined
        }
        onAuthenticated={(payload) => {
          setExplicitLogoutFlag(false);
          setIsSetupRequired(false);
          setExpiredNotice(false);
          setIpBlocked(false);
          setForceLoginScreen(false);
          if (payload.publicConfig) {
            setPublicConfig(payload.publicConfig);
          }
          if (typeof window !== 'undefined') {
            const params = new URLSearchParams(window.location.search);
            const wantedAdmin =
              params.get('admin') === '1' || window.location.pathname === '/admin';
            if (wantedAdmin) {
              window.history.replaceState({}, '', '/');
            }
            if (payload.role === 'admin' && payload.user) {
              setViewerRole('admin');
              setUser(payload.user);
              setClientSession(null);
              setPublicAccessActive(false);
              if (wantedAdmin) setActiveTab('admin');
              return;
            }
          }
          if (payload.role === 'admin' && payload.user) {
            setViewerRole('admin');
            setUser(payload.user);
            setClientSession(null);
            setPublicAccessActive(false);
          } else if (payload.role === 'client' && payload.client) {
            setViewerRole('client');
            setClientSession(payload.client);
            setUser(null);
            setPublicAccessActive(false);
            setActiveTab('tv');
          }
        }}
      />
    );
  }

  const isAdmin = viewerRole === 'admin' && Boolean(user);
  const allowStreamExport = isAdmin
    ? true
    : viewerRole === 'client'
    ? Boolean(clientSession?.allowM3u)
    : Boolean(publicConfig?.allowPublicM3uDownload);

  return (
    <div className="h-[100dvh] flex flex-col nexus-grid-bg overflow-hidden">
      {/* Dynamic Island Floating Glass Toast Notification */}
      {toast && (
        <div className="nexus-toast-island fixed top-16 left-1/2 z-[60] max-w-[92vw] sm:max-w-md w-max px-4 py-2.5 rounded-2xl bg-[#060a18]/92 backdrop-blur-2xl border border-white/15 shadow-[0_18px_45px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.1)] flex items-center gap-2.5 text-xs font-semibold text-white">
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 drop-shadow-[0_0_8px_rgba(52,211,153,0.6)]" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 drop-shadow-[0_0_8px_rgba(244,63,94,0.6)]" />
          )}
          <span>{toast.msg}</span>
        </div>
      )}

      {/* Top Navigation Bar (hidden when Smart TV Full-Bleed Mode is active) */}
      {!isTvMode && (
        <TopNav
          viewerRole={viewerRole}
          activeTab={isAdmin ? activeTab : 'tv'}
          setActiveTab={(tab) => {
            if (!isAdmin && tab !== 'tv') return;
            setActiveTab(tab);
          }}
          portals={portalsState.portals}
          activePortal={activePortal}
          onSelectPortal={handleSelectPortal}
          user={effectiveUser}
          clientSession={clientSession}
          publicConfig={effectivePublicConfig}
          adultBlockedCount={channelStore?.adultBlockedCount || 0}
          onClickAdultFilter={handleClickAdultFilter}
          onToggleProxy={handleToggleProxyQuick}
          showRemote={showRemote}
          onToggleRemote={() => setShowRemote((r) => !r)}
          onEnterSmartTvMode={handleEnterSmartTvMode}
          onLogout={handleLogout}
          onOpenLoginModal={() => setForceLoginScreen(true)}
        />
      )}

      {/* Live Broadcast Announcement Banner */}
      {!isTvMode &&
        !announcementDismissed &&
        effectivePublicConfig?.announcementEnabled &&
        effectivePublicConfig?.announcementText && (
          <div className="shrink-0 bg-gradient-to-r from-amber-500/15 via-sky-500/15 to-indigo-500/15 border-b border-amber-400/25 px-3 sm:px-5 py-1.5 flex items-center justify-between gap-3 z-20">
            <div className="flex items-center gap-2 min-w-0 text-xs text-amber-200 font-medium">
              <Megaphone className="w-3.5 h-3.5 text-amber-400 shrink-0 animate-pulse" />
              <span className="truncate">{effectivePublicConfig.announcementText}</span>
            </div>
            <button
              type="button"
              onClick={() => setAnnouncementDismissed(true)}
              className="text-slate-400 hover:text-white p-0.5 cursor-pointer shrink-0"
              title="Dismiss notice"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

      {/* Persistent Live TV Workspace (stays mounted as Mini-Player when Admin visits Admin/Portals/M3U!) */}
      <StbWorkspace
        activePortal={activePortal}
        channelStore={channelStore}
        loadingChannels={loadingChannels}
        user={effectiveUser}
        isBackgroundTab={isAdmin && activeTab !== 'tv'}
        onReturnToTvTab={() => setActiveTab('tv')}
        isTvMode={isTvMode}
        setIsTvMode={setIsTvMode}
        onToggleFavorite={handleToggleFavorite}
        onRecordRecent={handleRecordRecent}
        onLaunchDemo={handleLaunchDemo}
        onGoToPortals={() => setActiveTab('portals')}
        onResyncActive={handleResyncActive}
        remoteActionsRef={remoteActionsRef}
        isMuted={isMuted}
        setIsMuted={setIsMuted}
        isViewerMode={!isAdmin}
        clientToken={viewerRole === 'client' ? clientSession?.playlistToken : undefined}
        allowStreamExport={allowStreamExport}
        serverBrandTitle={effectivePublicConfig?.serverTitle}
        onOpenAdminLogin={!isAdmin ? () => setForceLoginScreen(true) : undefined}
      />

      {/* Main / Admin Pro Control Panel View */}
      {isAdmin && user && activeTab === 'admin' && (
        <AdminControlPanel
          portalsState={portalsState}
          user={user}
          onUserUpdated={(nextUser) => {
            setUser(nextUser);
            if (nextUser.publicServer) {
              setPublicConfig(nextUser.publicServer);
            }
          }}
          onNotify={notifyAdapter}
          onGoToPortals={() => setActiveTab('portals')}
        />
      )}

      {/* Portals View (Admin Only) */}
      {isAdmin && user && activeTab === 'portals' && (
        <PortalManager
          portalsState={portalsState}
          activePortal={activePortal}
          user={user}
          onStateUpdated={(nextState, openTv) => {
            setPortalsState(nextState);
            if (openTv) setActiveTab('tv');
          }}
          showToast={showToast}
        />
      )}

      {/* M3U & Proxy Studio View (Admin Only) */}
      {isAdmin && user && activeTab === 'playlist' && (
        <PlaylistStudio
          portalsState={portalsState}
          activePortal={activePortal}
          channelStore={channelStore}
          user={user}
          onUserUpdated={setUser}
          onStateUpdated={setPortalsState}
          onClickAdultFilter={handleClickAdultFilter}
          showToast={showToast}
        />
      )}

      {/* Parental Control Password Unlock Modal (Admin Only) */}
      {isAdmin && (
        <ParentalUnlockModal
          open={showParentalModal}
          activePortal={activePortal}
          blockedCount={channelStore?.adultBlockedCount || 0}
          onClose={() => setShowParentalModal(false)}
          onSubmitPassword={handleUnlockAdultFilter}
        />
      )}

      {/* Mobile Thumb-Friendly Bottom Tab Bar */}
      {!isTvMode && (
        <MobileBottomNav
          viewerRole={viewerRole}
          activeTab={isAdmin ? activeTab : 'tv'}
          setActiveTab={(tab) => {
            if (!isAdmin && tab !== 'tv') return;
            setActiveTab(tab);
          }}
          hasActivePortal={Boolean(activePortal)}
          onEnterSmartTvMode={handleEnterSmartTvMode}
          showRemote={showRemote}
          onToggleRemote={() => setShowRemote((r) => !r)}
          onOpenLoginModal={() => setForceLoginScreen(true)}
          onLogout={handleLogout}
        />
      )}

      {/* Virtual MAG-STB Remote Overlay (Draggable on PC, Bottom-Sheet on Mobile) */}
      {showRemote && (
        <VirtualRemote
          onClose={() => setShowRemote(false)}
          onDigit={(d) => {
            if (activeTab !== 'tv') setActiveTab('tv');
            remoteActionsRef.current?.digit(d);
          }}
          onChannelStep={(delta) => {
            if (activeTab !== 'tv') setActiveTab('tv');
            remoteActionsRef.current?.stepChannel(delta);
          }}
          onVolumeStep={(delta) => remoteActionsRef.current?.stepVolume(delta)}
          onToggleMute={() => remoteActionsRef.current?.toggleMute()}
          isMuted={isMuted}
          onRecall={() => remoteActionsRef.current?.recall()}
          onToggleFavorite={() => remoteActionsRef.current?.toggleFavorite()}
          onToggleInfo={() => remoteActionsRef.current?.toggleInfo()}
          onToggleGuide={() => {
            setShowRemote(false);
            if (activeTab !== 'tv') setActiveTab('tv');
            remoteActionsRef.current?.toggleGuide();
          }}
          onCycleAspect={() => remoteActionsRef.current?.cycleAspect()}
          onReloadStream={() => remoteActionsRef.current?.reload()}
          onFullscreen={() => remoteActionsRef.current?.fullscreen()}
        />
      )}
    </div>
  );
};
