import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import { api, ApiError } from './api';
import type {
  ActiveTab,
  ChannelStore,
  PortalsState,
  UserState,
} from './types';
import { AuthScreen } from './components/AuthScreen';
import { TopNav } from './components/TopNav';
import { MobileBottomNav } from './components/MobileBottomNav';
import { StbWorkspace } from './components/StbWorkspace';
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

export const App: React.FC = () => {
  const [booting, setBooting] = useState(true);
  const [isSetupRequired, setIsSetupRequired] = useState(false);
  const [expiredNotice, setExpiredNotice] = useState(false);
  const [user, setUser] = useState<UserState | null>(null);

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

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3800);
    return () => window.clearTimeout(t);
  }, [toast]);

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
                setIsSetupRequired(false);
                setBooting(false);
                return;
              }
              setIsSetupRequired(false);
              setExpiredNotice(false);
              setPortalsState(restored.state);
              setUser(restored.user);
              setBooting(false);
              return;
            } catch {
              // Vault expired or invalid secret; proceed to normal setup
            }
          }
        }

        setIsSetupRequired(res.isSetupRequired);
        setExpiredNotice(Boolean(res.expired));
        if (res.authenticated && res.user) {
          setExplicitLogoutFlag(false);
          setUser(res.user);
        }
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
  }, []);

  // Automatically keep Browser Encrypted Vault synchronized whenever account, portals, or channels update
  useEffect(() => {
    if (!user) return;
    const timer = window.setTimeout(() => {
      api
        .getVault()
        .then((v) => saveBrowserVault(v.compactSeed, v.fullVault))
        .catch(() => {});
    }, 900);
    return () => window.clearTimeout(timer);
  }, [
    user,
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
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        setExpiredNotice(true);
      }
    }
  }, []);

  useEffect(() => {
    if (user) {
      refreshPortals();
    }
  }, [user, refreshPortals]);

  const activePortal = useMemo(() => {
    if (!portalsState.activePortalId) return portalsState.portals[0] || null;
    return (
      portalsState.portals.find((p) => p.id === portalsState.activePortalId) ||
      portalsState.portals[0] ||
      null
    );
  }, [portalsState]);

  // Load channels whenever active portal or its sync timestamp changes
  useEffect(() => {
    if (!user || !activePortal) {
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
          setExpiredNotice(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingChannels(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    user?.username,
    user?.adultFilterEnabled,
    user?.primaryLanguage,
    user?.secondaryLanguage,
    activePortal?.id,
    activePortal?.lastSyncedAt,
  ]);

  // Keep session alive while active portal is playing; enforce idle timeout otherwise
  useEffect(() => {
    if (!user) return;

    if (activePortal) {
      const hb = window.setInterval(() => {
        api.heartbeat().catch(() => {});
      }, 120_000);
      return () => window.clearInterval(hb);
    }

    if (user.idleTimeoutMinutes <= 0) return;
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
  }, [user, activePortal]);

  const handleSelectPortal = async (portalId: string) => {
    try {
      const res = await api.activatePortal(portalId);
      setPortalsState(res.state);
    } catch (err) {
      showToast('error', (err as Error).message || 'Could not switch portal');
    }
  };

  const handleClickAdultFilter = async () => {
    if (!user) return;
    if (user.adultFilterEnabled) {
      // Require Parental Control Password to turn OFF
      setShowParentalModal(true);
      return;
    }
    // 1-Click instant Lock to turn Adult Filter BACK ON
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
          : 'Adult Filter OFF — No 18+ channels reported by this portal (try Resync if provider added new ones).'
      );
    } else {
      showToast('success', 'Parental Control verified — Adult Filter turned OFF.');
    }
  };

  const handleToggleProxyQuick = async () => {
    if (!user) return;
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
      try {
        const res = await api.toggleFavorite(activePortal.id, channelId);
        setUser((prev) => (prev ? { ...prev, favorites: res.favorites } : prev));
      } catch {
        // ignore
      }
    },
    [activePortal]
  );

  const handleRecordRecent = useCallback(
    async (channelId: string) => {
      if (!activePortal) return;
      try {
        const res = await api.recordRecent(activePortal.id, channelId);
        setUser((prev) =>
          prev ? { ...prev, recentChannels: res.recentChannels } : prev
        );
      } catch {
        // ignore
      }
    },
    [activePortal]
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
    if (!activePortal) return;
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
    setIsTvMode(false);
    setExpiredNotice(false);
    setIsSetupRequired(false);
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
          Initializing NexusSTB...
        </span>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        isSetup={isSetupRequired}
        expiredNotice={expiredNotice}
        onAuthenticated={(authedUser) => {
          setExplicitLogoutFlag(false);
          setUser(authedUser);
          setIsSetupRequired(false);
          setExpiredNotice(false);
        }}
      />
    );
  }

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
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          portals={portalsState.portals}
          activePortal={activePortal}
          onSelectPortal={handleSelectPortal}
          user={user}
          adultBlockedCount={channelStore?.adultBlockedCount || 0}
          onClickAdultFilter={handleClickAdultFilter}
          onToggleProxy={handleToggleProxyQuick}
          showRemote={showRemote}
          onToggleRemote={() => setShowRemote((r) => !r)}
          onEnterSmartTvMode={handleEnterSmartTvMode}
          onLogout={handleLogout}
        />
      )}

      {/* Persistent Live TV Workspace (stays mounted as Mini-Player when visiting Portals/M3U!) */}
      <StbWorkspace
        activePortal={activePortal}
        channelStore={channelStore}
        loadingChannels={loadingChannels}
        user={user}
        isBackgroundTab={activeTab !== 'tv'}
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
      />

      {/* Portals View */}
      {activeTab === 'portals' && (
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

      {/* M3U & Proxy Studio View */}
      {activeTab === 'playlist' && (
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

      {/* Parental Control Password Unlock Modal */}
      <ParentalUnlockModal
        open={showParentalModal}
        activePortal={activePortal}
        blockedCount={channelStore?.adultBlockedCount || 0}
        onClose={() => setShowParentalModal(false)}
        onSubmitPassword={handleUnlockAdultFilter}
      />

      {/* Mobile Thumb-Friendly Bottom Tab Bar */}
      {!isTvMode && (
        <MobileBottomNav
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          hasActivePortal={Boolean(activePortal)}
          onEnterSmartTvMode={handleEnterSmartTvMode}
          showRemote={showRemote}
          onToggleRemote={() => setShowRemote((r) => !r)}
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
