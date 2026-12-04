import type {
  AuthStatusResponse,
  ChannelStore,
  ComputedDeviceInfo,
  EpgEntry,
  PortalsState,
  ResolvedStreamInfo,
  SupportedPriorityLang,
  UserState,
} from './types';
import { loadBestStoredVault, wasExplicitlyLoggedOut } from './vaultStorage';

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let inFlightAutoRehydrate: Promise<boolean> | null = null;

// Instant 20s client-side stream resolve cache + deduplication so hover/focus zapping takes 0ms
const resolvedStreamCache = new Map<
  string,
  { info: ResolvedStreamInfo; expiresAt: number }
>();
const inFlightResolves = new Map<string, Promise<ResolvedStreamInfo>>();

function inferClientStreamKind(
  url: string,
  manifestType?: 'mpd' | 'hls' | 'ism'
): 'dash' | 'hls' | 'mpegts' | 'mp4' {
  if (manifestType === 'mpd' || manifestType === 'ism') return 'dash';
  if (manifestType === 'hls') return 'hls';
  const lower = url.toLowerCase();
  const pathPart = lower.split('?')[0];
  if (
    pathPart.endsWith('.mpd') ||
    /\/mpd(?:\/|$)/.test(pathPart) ||
    lower.includes('.mpd?') ||
    lower.includes('manifest=mpd') ||
    lower.includes('format=mpd')
  ) {
    return 'dash';
  }
  if (
    pathPart.endsWith('.m3u8') ||
    pathPart.endsWith('.m3u') ||
    lower.includes('m3u8')
  ) {
    return 'hls';
  }
  if (pathPart.endsWith('.mp4') || pathPart.endsWith('.webm')) {
    return 'mp4';
  }
  return 'mpegts';
}

function preseedM3uStreamCache(store: ChannelStore): void {
  if (store.portalType !== 'm3u') return;
  const expiresAt = Date.now() + 10 * 60_000;
  const proxyEnabled = store.proxyEnabled ?? true;

  for (const ch of store.channels) {
    if (!ch.cmd || !/^https?:\/\//i.test(ch.cmd)) continue;
    const cleanUrl = ch.cmd.split('|')[0].trim();
    const requiresHeaderProxy = Boolean(
      (ch.streamHeaders && Object.keys(ch.streamHeaders).length > 0) ||
        ch.cmd.includes('|')
    );
    const effManifest = ch.drm?.manifestType || ch.manifestType;
    const info: ResolvedStreamInfo = {
      success: true,
      portalId: store.portalId,
      channelId: ch.id,
      isDemo: false,
      proxyEnabled,
      requiresHeaderProxy,
      proxyStreamUrl: `/playlist.m3u?id=${encodeURIComponent(ch.id)}&portal=${encodeURIComponent(store.portalId)}&force_proxy=1`,
      directStreamUrl: cleanUrl,
      isDirectHttps: /^https:\/\//i.test(cleanUrl),
      streamKind: inferClientStreamKind(cleanUrl, effManifest),
      drm: ch.drm,
    };
    resolvedStreamCache.set(`${store.portalId}:${ch.id}`, { info, expiresAt });
  }
}

function fetchResolvedStreamCached(
  portalId: string,
  channelId: string,
  bypassCache = false
): Promise<ResolvedStreamInfo> {
  const key = `${portalId}:${channelId}`;
  if (!bypassCache) {
    const hit = resolvedStreamCache.get(key);
    if (hit && hit.expiresAt > Date.now()) {
      return Promise.resolve(hit.info);
    }
    const inflight = inFlightResolves.get(key);
    if (inflight) return inflight;
  }

  const reqPromise = requestJson<ResolvedStreamInfo>(
    `/api/player/resolve/${encodeURIComponent(portalId)}/${encodeURIComponent(channelId)}`
  )
    .then((info) => {
      resolvedStreamCache.set(key, {
        info,
        expiresAt: Date.now() + 20_000,
      });
      return info;
    })
    .finally(() => {
      inFlightResolves.delete(key);
    });

  inFlightResolves.set(key, reqPromise);
  return reqPromise;
}

async function attemptTransparentSleepRecovery(): Promise<boolean> {
  if (wasExplicitlyLoggedOut()) return false;
  if (inFlightAutoRehydrate) return inFlightAutoRehydrate;

  inFlightAutoRehydrate = (async () => {
    try {
      const vault = await loadBestStoredVault();
      if (!vault) return false;

      const statusRes = await fetch('/api/auth/status', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const statusData = (await statusRes.json().catch(() => ({}))) as AuthStatusResponse;
      if (!statusData.isSetupRequired) {
        return false;
      }

      const rehydRes = await fetch('/api/auth/rehydrate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vault }),
      });
      return rehydRes.ok;
    } catch {
      return false;
    } finally {
      inFlightAutoRehydrate = null;
    }
  })();

  return inFlightAutoRehydrate;
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  allowRetry = true
): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  // Transparently recover if an ephemeral cloud server slept & wiped disk mid-session
  if (
    allowRetry &&
    (res.status === 401 || res.status === 503) &&
    !url.startsWith('/api/auth/login') &&
    !url.startsWith('/api/auth/setup') &&
    !url.startsWith('/api/auth/rehydrate') &&
    !url.startsWith('/api/auth/status')
  ) {
    const recovered = await attemptTransparentSleepRecovery();
    if (recovered) {
      return requestJson<T>(url, options, false);
    }
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
  }
  return data as T;
}

export const api = {
  getAuthStatus: () => requestJson<AuthStatusResponse>('/api/auth/status', {}, false),

  setupAccount: (username: string, password: string) =>
    requestJson<{ success: boolean; user: UserState }>(
      '/api/auth/setup',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
      false
    ),

  login: (username: string, password: string) =>
    requestJson<{ success: boolean; user: UserState }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
      false
    ),

  logout: () =>
    requestJson<{ success: boolean }>(
      '/api/auth/logout',
      {
        method: 'POST',
      },
      false
    ),

  heartbeat: () =>
    requestJson<{ ok: boolean }>('/api/auth/heartbeat', {
      method: 'POST',
    }),

  getVault: () =>
    requestJson<{
      success: boolean;
      compactSeed: string;
      fullVault: string;
      keepAlive: {
        enabled: boolean;
        targetOrigin: string | null;
        lastPingAt: string | null;
      };
    }>('/api/auth/vault'),

  rehydrateVault: (vault: string) =>
    requestJson<{
      success: boolean;
      authenticated: boolean;
      restoredPortals: number;
      restoredChannels: number;
      user: UserState;
      state: PortalsState;
    }>(
      '/api/auth/rehydrate',
      {
        method: 'POST',
        body: JSON.stringify({ vault }),
      },
      false
    ),

  configureCloudGist: (payload: { token?: string; gistId?: string; clear?: boolean }) =>
    requestJson<{ success: boolean; gistId?: string; user: UserState }>(
      '/api/auth/cloud-gist',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  setAdultFilter: (payload: {
    enabled: boolean;
    password?: string;
    portalId?: string;
  }) =>
    requestJson<{ success: boolean; user: UserState }>('/api/auth/adult-filter', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSettings: (payload: {
    streamProxy?: boolean;
    playlistTokenEnabled?: boolean;
    primaryLanguage?: SupportedPriorityLang;
    secondaryLanguage?: SupportedPriorityLang;
    idleTimeoutMinutes?: number;
    regenerateXorKey?: boolean;
    regeneratePlaylistToken?: boolean;
    currentPassword?: string;
    newPassword?: string;
  }) =>
    requestJson<{ success: boolean; user: UserState }>('/api/auth/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((res) => {
      if (payload.streamProxy !== undefined || payload.regenerateXorKey) {
        resolvedStreamCache.clear();
      }
      return res;
    }),

  toggleFavorite: (portalId: string, channelId: string) =>
    requestJson<{
      success: boolean;
      isFavorite: boolean;
      favorites: Record<string, string[]>;
    }>('/api/auth/favorites', {
      method: 'POST',
      body: JSON.stringify({ portalId, channelId }),
    }),

  recordRecent: (portalId: string, channelId: string) =>
    requestJson<{
      success: boolean;
      recentChannels: Array<{ portalId: string; channelId: string; watchedAt: number }>;
    }>('/api/auth/recent', {
      method: 'POST',
      body: JSON.stringify({ portalId, channelId }),
    }),

  getPortals: () => requestJson<PortalsState>('/api/portals'),

  computeDevice: (
    mac: string,
    model: string,
    extras: Record<string, string> = {}
  ) =>
    requestJson<{ device: ComputedDeviceInfo }>('/api/portals/compute-device', {
      method: 'POST',
      body: JSON.stringify({ mac, model, extras }),
    }),

  connectPortal: (payload: {
    id?: string;
    name: string;
    url: string;
    mac: string;
    model: string;
    sn_cut?: string;
    device_id?: string;
    device_id2?: string;
    signature?: string;
  }) =>
    requestJson<{
      success: boolean;
      portalId: string;
      syncedCount: number;
      syncWarning: string | null;
      state: PortalsState;
    }>('/api/portals/connect', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  connectDemoPortal: () =>
    requestJson<{
      success: boolean;
      portalId: string;
      syncedCount: number;
      state: PortalsState;
    }>('/api/portals/demo', {
      method: 'POST',
    }),

  importM3u: (payload: { name: string; url?: string; content?: string }) =>
    requestJson<{
      success: boolean;
      portalId: string;
      syncedCount: number;
      state: PortalsState;
    }>('/api/portals/import-m3u', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  activatePortal: (portalId: string) =>
    requestJson<{ success: boolean; state: PortalsState }>(
      `/api/portals/${encodeURIComponent(portalId)}/activate`,
      { method: 'POST' }
    ),

  syncPortal: (portalId: string) =>
    requestJson<{ success: boolean; count: number; state: PortalsState }>(
      `/api/portals/${encodeURIComponent(portalId)}/sync`,
      { method: 'POST' }
    ),

  deletePortal: (portalId: string) =>
    requestJson<{ success: boolean; state: PortalsState }>(
      `/api/portals/${encodeURIComponent(portalId)}`,
      { method: 'DELETE' }
    ),

  clearAllPortals: () =>
    requestJson<{ success: boolean; state: PortalsState }>('/api/portals', {
      method: 'DELETE',
    }),

  getChannels: (portalId: string) =>
    requestJson<ChannelStore>(`/api/portals/${encodeURIComponent(portalId)}/channels`).then(
      (store) => {
        preseedM3uStreamCache(store);
        return store;
      }
    ),

  getEpg: (portalId: string, channelId: string) =>
    requestJson<{ epg: EpgEntry[] }>(
      `/api/portals/${encodeURIComponent(portalId)}/epg/${encodeURIComponent(channelId)}`
    ),

  resolveStream: (portalId: string, channelId: string, bypassCache = false) =>
    fetchResolvedStreamCached(portalId, channelId, bypassCache),

  prefetchStream: (portalId: string, channelId: string) => {
    fetchResolvedStreamCached(portalId, channelId, false).catch(() => {});
  },
};

export { ApiError };
