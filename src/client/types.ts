export type DetectedLanguage = 'bangla' | 'hindi' | 'other';
export type SupportedPriorityLang = 'bangla' | 'hindi' | 'english' | 'none';
export type OutboundProxyScope = 'all' | 'portal_auth' | 'streams_only';
export type PortalProxyMode = 'inherit' | 'custom' | 'direct';
export type ServerAccessMode = 'private' | 'client_accounts' | 'public';
export type ViewerRole = 'admin' | 'client' | 'public';

export interface PublicServerInfo {
  serverMode: ServerAccessMode;
  serverTitle: string;
  serverSubtitle: string;
  logoUrl: string;
  announcementEnabled: boolean;
  announcementText: string;
  supportUrl: string;
  supportLabel: string;
  allowPublicPortalSwitch: boolean;
  allowPublicM3uDownload: boolean;
  enforceAdultFilterOnPublic: boolean;
  hideUpstreamUrlsFromClients?: boolean;
  maintenanceMode: boolean;
  maintenanceMessage: string;
}

export interface AdminPublicServerSettings extends PublicServerInfo {
  allowedPortalIds: string[];
  defaultPortalId: string | null;
  hideUpstreamUrlsFromClients: boolean;
  maxPublicViewers: number;
  blockedIps: string[];
}

export interface ClientSessionState {
  id: string;
  username: string;
  displayName: string;
  expiresAt: string | null;
  maxConnections: number;
  allowM3u: boolean;
  allowAdult: boolean;
  playlistToken: string;
  primaryLanguage: SupportedPriorityLang;
  secondaryLanguage: SupportedPriorityLang;
}

export interface AdminClientAccount {
  id: string;
  username: string;
  displayName: string;
  note: string;
  enabled: boolean;
  isExpired: boolean;
  expiresAt: string | null;
  maxConnections: number;
  activeConnections: number;
  allowedPortalIds: string[];
  allowM3u: boolean;
  allowAdult: boolean;
  playlistToken: string;
  createdAt: string;
  lastSeenAt: string | null;
  lastIp: string | null;
}

export interface ActiveViewerRecord {
  viewerKey: string;
  role: ViewerRole;
  clientId?: string;
  username: string;
  ip: string;
  deviceLabel: string;
  userAgent: string;
  portalId?: string;
  portalName?: string;
  channelId?: string;
  channelName?: string;
  deliveryMode?: string;
  connectedAt: number;
  lastSeenAt: number;
}

export interface AdminOverviewStats {
  totalPortals: number;
  publishedPortals: number;
  totalChannels: number;
  publishedChannels: number;
  totalClients: number;
  activeClients: number;
  expiredClients: number;
  activeViewersCount: number;
  publicViewersCount: number;
  uptimeSec: number;
  memoryMb: number;
  nodeVersion: string;
  callerIp: string;
}

export interface AdminOverviewResponse {
  success: boolean;
  user: UserState;
  publicServer: AdminPublicServerSettings;
  clients: AdminClientAccount[];
  activeViewers: ActiveViewerRecord[];
  stats: AdminOverviewStats;
  createdClient?: AdminClientAccount;
}

export interface OutboundProxyState {
  enabled: boolean;
  url: string;
  masked: string;
  scope: OutboundProxyScope;
  fallbacks?: string[];
}

export interface ProxyTestResult {
  success: boolean;
  latencyMs: number;
  protocol: string;
  maskedProxy: string;
  normalizedUrl: string;
  statusCode: number;
  exitIp?: string;
  country?: string;
  isp?: string;
  targetTested?: string;
}

export interface BatchProxyScanItem {
  name: string;
  proxyUrl: string;
  maskedProxy: string;
  protocol: string;
  online: boolean;
  latencyMs: number;
  statusCode: number;
  exitIp?: string;
  country?: string;
  isp?: string;
  error?: string;
}

export interface BatchProxyScanResponse {
  success: boolean;
  total: number;
  onlineCount: number;
  fastest: BatchProxyScanItem | null;
  results: BatchProxyScanItem[];
}

export interface ComputedDeviceInfo {
  mac: string;
  sn: string;
  snCut: string;
  deviceId: string;
  deviceId2: string;
  signature: string;
  model: string;
}

export interface PortalProfile {
  id: string;
  login: string;
  name: string;
  expiry: string | null;
  tariff: string;
  status?: string;
  maxConnections?: string;
  hasParentPassword?: boolean;
}

export interface PortalConfig {
  id: string;
  type: 'stalker' | 'm3u';
  isDemo?: boolean;
  name: string;
  url: string;
  mac: string;
  model: string;
  token: string;
  random: string;
  server_url: string;
  portal_base: string;
  device: ComputedDeviceInfo;
  extras?: {
    sn_cut?: string;
    device_id?: string;
    device_id2?: string;
    signature?: string;
  };
  proxyMode?: PortalProxyMode;
  proxyUrl?: string;
  profile: PortalProfile;
  channelCount: number;
  lastSyncedAt: string | null;
  saved_at: string;
}

export interface PortalsState {
  activePortalId: string | null;
  portals: PortalConfig[];
}

export type DrmScheme = 'clearkey' | 'widevine' | 'playready' | 'fairplay' | 'aes-128';

export interface ChannelDrmInfo {
  scheme: DrmScheme;
  kodiLicenseType?: string;
  rawLicenseKey?: string;
  clearKeys?: Record<string, string>;
  licenseUrl?: string;
  proxiedLicenseUrl?: string;
  licenseHeaders?: Record<string, string>;
  serverCertificate?: string;
  manifestType?: 'mpd' | 'hls' | 'ism';
}

export interface ChannelItem {
  id: string;
  name: string;
  cmd: string;
  logo: string;
  genre_id: string;
  genre_name: string;
  number: number;
  hd?: boolean;
  archive?: boolean;
  directHttps?: boolean;
  censored?: boolean;
  lang?: DetectedLanguage;
  drm?: ChannelDrmInfo;
  manifestType?: 'mpd' | 'hls' | 'ism';
  streamHeaders?: Record<string, string>;
}

export interface GenreSummary {
  id: string;
  name: string;
  count: number;
  lang?: DetectedLanguage;
  isAdult?: boolean;
}

export interface ChannelStore {
  portalId: string;
  portalType?: 'stalker' | 'm3u';
  proxyEnabled?: boolean;
  fetched_at: string | null;
  count: number;
  adultBlockedCount?: number;
  genres: GenreSummary[];
  channels: ChannelItem[];
}

export interface EpgEntry {
  id: string;
  name: string;
  descr: string;
  startTimestamp: number;
  stopTimestamp: number;
  time: string;
  timeTo: string;
}

export interface UserState {
  username: string;
  role?: 'admin';
  streamProxy: boolean;
  useClientIpLowLatency?: boolean;
  detectedClientIp?: string | null;
  outboundProxy?: OutboundProxyState;
  publicServer?: PublicServerInfo;
  clientAccountsCount?: number;
  xorKeyPreview: string;
  playlistTokenEnabled: boolean;
  playlistToken: string;
  adultFilterEnabled: boolean;
  primaryLanguage: SupportedPriorityLang;
  secondaryLanguage: SupportedPriorityLang;
  idleTimeoutMinutes: number;
  githubGistConfigured?: boolean;
  githubGistId?: string | null;
  favorites: Record<string, string[]>;
  recentChannels: Array<{ portalId: string; channelId: string; watchedAt: number }>;
  createdAt: string;
}

export interface AuthStatusResponse {
  isSetupRequired: boolean;
  authenticated: boolean;
  publicAccess?: boolean;
  ipBlocked?: boolean;
  role?: ViewerRole;
  expired?: boolean;
  user?: UserState;
  client?: ClientSessionState;
  publicConfig?: PublicServerInfo;
}

export interface LoginResponse {
  success: boolean;
  authenticated: boolean;
  role: 'admin' | 'client';
  user?: UserState;
  client?: ClientSessionState;
  publicConfig?: PublicServerInfo;
}

export interface ResolvedStreamInfo {
  success: boolean;
  portalId: string;
  channelId: string;
  isDemo: boolean;
  proxyEnabled: boolean;
  useClientIpLowLatency?: boolean;
  preferDirectUserIp?: boolean;
  detectedClientIp?: string | null;
  requiresHeaderProxy?: boolean;
  proxyStreamUrl: string;
  directStreamUrl: string;
  isDirectHttps: boolean;
  streamKind: 'dash' | 'hls' | 'mpegts' | 'mp4';
  drm?: ChannelDrmInfo;
  error?: string;
}

export type ActiveTab = 'tv' | 'admin' | 'portals' | 'playlist';

export type AspectRatioMode = 'contain' | 'fill' | 'cover' | '4:3';
