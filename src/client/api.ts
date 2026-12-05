import type {
  AdminOverviewResponse,
  AdminPublicServerSettings,
  AuthStatusResponse,
  BatchProxyScanResponse,
  ChannelStore,
  ComputedDeviceInfo,
  EpgEntry,
  LoginResponse,
  OutboundProxyScope,
  PortalProxyMode,
  PortalsState,
  ProxyTestResult,
  ResolvedStreamInfo,
  SupportedPriorityLang,
  UserState,
} from './types';
import { loadBestStoredVault, wasExplicitlyLoggedOut } from './vaultStorage';
import { getLocalTimezoneInfo } from './timezone';

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let inFlightAutoRehydrate: Promise<boolean> | null = null;

/**
 * Attempts a fast direct fetch from the user's browser/ISP IP for CORS-enabled M3U URLs
 * (e.g. BDIX local playlists, GitHub/Gist raw, Workers) before falling back to server fetch.
 */
async function tryBrowserDirectM3uFetch(rawUrl?: string): Promise<string | undefined> {
  if (!rawUrl || typeof window === 'undefined') return undefined;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  if (window.location.protocol === 'https:' && !/^https:\/\//i.test(trimmed)) {
    return undefined;
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 4_500);
  try {
    const res = await fetch(trimmed, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      signal: ctrl.signal,
    });
    if (!res.ok) return undefined;
    const text = await res.text();
    if (text && text.includes('#EXTM3U')) {
      return text;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    window.clearTimeout(timer);
  }
}

// Instant 20s client-side stream resolve cache + deduplication so hover/focus zapping takes 0ms
const resolvedStreamCache = new Map<
  string,
  { info: ResolvedStreamInfo; expiresAt: number }
>();
const inFlightResolves = new Map<string, Promise<ResolvedStreamInfo>>();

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
    requestJson<LoginResponse>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
      false
    ).then((res) => {
      resolvedStreamCache.clear();
      return res;
    }),

  logout: () =>
    requestJson<{ success: boolean }>(
      '/api/auth/logout',
      {
        method: 'POST',
      },
      false
    ).then((res) => {
      resolvedStreamCache.clear();
      return res;
    }),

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
    useClientIpLowLatency?: boolean;
    outboundProxy?: {
      enabled?: boolean;
      url?: string;
      scope?: OutboundProxyScope;
      fallbacks?: string[];
    };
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
      resolvedStreamCache.clear();
      return res;
    }),

  testProxy: (payload: { proxyUrl: string; targetUrl?: string }) =>
    requestJson<ProxyTestResult>('/api/auth/test-proxy', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testProxiesBatch: (payload: { rawInput: string; targetUrl?: string }) =>
    requestJson<BatchProxyScanResponse>('/api/auth/test-proxies-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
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
    proxyMode?: PortalProxyMode;
    proxyUrl?: string;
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
    }).then((res) => {
      resolvedStreamCache.clear();
      return res;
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

  importM3u: async (payload: {
    name: string;
    url?: string;
    content?: string;
    proxyMode?: PortalProxyMode;
    proxyUrl?: string;
  }) => {
    let prefetchedContent = payload.content;
    if (!prefetchedContent && payload.url && payload.proxyMode !== 'custom') {
      prefetchedContent = await tryBrowserDirectM3uFetch(payload.url);
    }
    const res = await requestJson<{
      success: boolean;
      portalId: string;
      syncedCount: number;
      state: PortalsState;
    }>('/api/portals/import-m3u', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        ...(prefetchedContent ? { content: prefetchedContent } : {}),
      }),
    });
    resolvedStreamCache.clear();
    return res;
  },

  activatePortal: (portalId: string) =>
    requestJson<{ success: boolean; state: PortalsState }>(
      `/api/portals/${encodeURIComponent(portalId)}/activate`,
      { method: 'POST' }
    ),

  syncPortal: async (portalId: string, m3uDirectUrl?: string) => {
    const prefetched = m3uDirectUrl ? await tryBrowserDirectM3uFetch(m3uDirectUrl) : undefined;
    const res = await requestJson<{ success: boolean; count: number; state: PortalsState }>(
      `/api/portals/${encodeURIComponent(portalId)}/sync`,
      {
        method: 'POST',
        body: JSON.stringify(prefetched ? { content: prefetched } : {}),
      }
    );
    resolvedStreamCache.clear();
    return res;
  },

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
    requestJson<ChannelStore>(`/api/portals/${encodeURIComponent(portalId)}/channels`),

  getEpg: (portalId: string, channelId: string) => {
    const tz = getLocalTimezoneInfo().timeZone;
    return requestJson<{ epg: EpgEntry[]; timeZone?: string }>(
      `/api/portals/${encodeURIComponent(portalId)}/epg/${encodeURIComponent(channelId)}?tz=${encodeURIComponent(tz)}`
    );
  },

  resolveStream: (portalId: string, channelId: string, bypassCache = false) =>
    fetchResolvedStreamCached(portalId, channelId, bypassCache),

  prefetchStream: (portalId: string, channelId: string) => {
    fetchResolvedStreamCached(portalId, channelId, false).catch(() => {});
  },

  clearStreamCache: () => {
    resolvedStreamCache.clear();
  },

  // ─── Pro Admin / Host / Client / Public Server Control Panel API ───
  getAdminOverview: () => requestJson<AdminOverviewResponse>('/api/admin/overview'),

  updatePublicServer: (payload: Partial<AdminPublicServerSettings>) =>
    requestJson<AdminOverviewResponse>('/api/admin/public-server', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((res) => {
      resolvedStreamCache.clear();
      return res;
    }),

  createClient: (payload: {
    username: string;
    password: string;
    displayName?: string;
    note?: string;
    durationDays?: number;
    expiresAt?: string | null;
    maxConnections?: number;
    allowedPortalIds?: string[];
    allowM3u?: boolean;
    allowAdult?: boolean;
    enabled?: boolean;
  }) =>
    requestJson<AdminOverviewResponse>('/api/admin/clients', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateClient: (
    clientId: string,
    payload: {
      displayName?: string;
      note?: string;
      password?: string;
      enabled?: boolean;
      expiresAt?: string | null;
      extendDays?: number;
      maxConnections?: number;
      allowedPortalIds?: string[];
      allowM3u?: boolean;
      allowAdult?: boolean;
      regeneratePlaylistToken?: boolean;
      disconnectSessions?: boolean;
    }
  ) =>
    requestJson<AdminOverviewResponse>(
      `/api/admin/clients/${encodeURIComponent(clientId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  deleteClient: (clientId: string) =>
    requestJson<AdminOverviewResponse>(
      `/api/admin/clients/${encodeURIComponent(clientId)}`,
      { method: 'DELETE' }
    ),

  kickViewer: (viewerKey: string) =>
    requestJson<AdminOverviewResponse>('/api/admin/viewers/kick', {
      method: 'POST',
      body: JSON.stringify({ viewerKey }),
    }),

  blockIp: (ip: string) =>
    requestJson<AdminOverviewResponse>('/api/admin/ips/block', {
      method: 'POST',
      body: JSON.stringify({ ip }),
    }),

  unblockIp: (ip: string) =>
    requestJson<AdminOverviewResponse>('/api/admin/ips/unblock', {
      method: 'POST',
      body: JSON.stringify({ ip }),
    }),
};

export { ApiError };
