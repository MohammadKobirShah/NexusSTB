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

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
  }
  return data as T;
}

export const api = {
  getAuthStatus: () => requestJson<AuthStatusResponse>('/api/auth/status'),

  setupAccount: (username: string, password: string) =>
    requestJson<{ success: boolean; user: UserState }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  login: (username: string, password: string) =>
    requestJson<{ success: boolean; user: UserState }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  logout: () =>
    requestJson<{ success: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  heartbeat: () =>
    requestJson<{ ok: boolean }>('/api/auth/heartbeat', {
      method: 'POST',
    }),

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
    requestJson<ChannelStore>(`/api/portals/${encodeURIComponent(portalId)}/channels`),

  getEpg: (portalId: string, channelId: string) =>
    requestJson<{ epg: EpgEntry[] }>(
      `/api/portals/${encodeURIComponent(portalId)}/epg/${encodeURIComponent(channelId)}`
    ),

  resolveStream: (portalId: string, channelId: string) =>
    requestJson<ResolvedStreamInfo>(
      `/api/player/resolve/${encodeURIComponent(portalId)}/${encodeURIComponent(channelId)}`
    ),
};

export { ApiError };
