import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DATA_DIR,
  USERS_FILE,
  PORTALS_FILE,
  LEGACY_PORTAL_FILE,
  LEGACY_CHANNELS_FILE,
  channelsFileFor,
} from './config.js';
import {
  generateXorKey,
  generateRandomToken,
  hashPassword,
  type ComputedDeviceInfo,
  type DeviceExtras,
  computeStalkerDeviceInfo,
} from './crypto.js';

import type { Request } from 'express';
import type { DetectedLanguage, SupportedPriorityLang } from './contentClassifier.js';
import type { ChannelDrmConfig } from './drmHelper.js';
import { extractViewerPublicIp } from './clientIpHelper.js';
import {
  normalizeProxyUrl,
  type OutboundProxyScope,
  type OutboundProxySettings,
  type PortalProxyMode,
} from './proxyAgent.js';

export type ServerAccessMode = 'private' | 'client_accounts' | 'public';

export interface PublicServerSettings {
  serverMode: ServerAccessMode;
  serverTitle: string;
  serverSubtitle: string;
  logoUrl: string;
  announcementEnabled: boolean;
  announcementText: string;
  supportUrl: string;
  supportLabel: string;
  allowedPortalIds: string[];
  defaultPortalId: string | null;
  allowPublicPortalSwitch: boolean;
  allowPublicM3uDownload: boolean;
  enforceAdultFilterOnPublic: boolean;
  hideUpstreamUrlsFromClients: boolean;
  maxPublicViewers: number;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  blockedIps: string[];
}

export interface ClientAccount {
  id: string;
  username: string;
  passwordHash: string;
  displayName: string;
  note: string;
  enabled: boolean;
  expiresAt: string | null;
  maxConnections: number;
  allowedPortalIds: string[];
  allowM3u: boolean;
  allowAdult: boolean;
  playlistToken: string;
  sessionEpoch: number;
  createdAt: string;
  lastSeenAt: string | null;
  lastIp: string | null;
}

export const DEFAULT_PUBLIC_SERVER_SETTINGS: PublicServerSettings = {
  serverMode: 'private',
  serverTitle: 'NexusSTB',
  serverSubtitle: 'Live TV, Sports & Smart STB Streaming Platform',
  logoUrl: '',
  announcementEnabled: false,
  announcementText: '',
  supportUrl: '',
  supportLabel: 'Community',
  allowedPortalIds: [],
  defaultPortalId: null,
  allowPublicPortalSwitch: true,
  allowPublicM3uDownload: false,
  enforceAdultFilterOnPublic: true,
  hideUpstreamUrlsFromClients: false,
  maxPublicViewers: 0,
  maintenanceMode: false,
  maintenanceMessage:
    'Server is currently undergoing scheduled maintenance. Please check back shortly.',
  blockedIps: [],
};

export interface UserAccount {
  username: string;
  passwordHash: string;
  stream_proxy: 'active' | 'inactive';
  useClientIpLowLatency: boolean;
  outboundProxy: OutboundProxySettings;
  publicServer: PublicServerSettings;
  clientAccounts: ClientAccount[];
  xor_key: string;
  playlistTokenEnabled: boolean;
  playlistToken: string;
  adultFilterEnabled: boolean;
  primaryLanguage: SupportedPriorityLang;
  secondaryLanguage: SupportedPriorityLang;
  idleTimeoutMinutes: number;
  sessionEpoch?: number;
  githubGistToken?: string;
  githubGistId?: string;
  favorites: Record<string, string[]>;
  recentChannels: Array<{ portalId: string; channelId: string; watchedAt: number }>;
  created_at: string;
}

export interface PortalProfile {
  id: string;
  login: string;
  name: string;
  expiry: string | null;
  tariff: string;
  status?: string;
  maxConnections?: string;
  password?: string;
  parentPassword?: string;
  hasParentPassword?: boolean;
}

export type StalkerUaProfile = 'mag' | 'chrome-stb' | 'tivimate' | 'mag-modern';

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
  uaProfile?: StalkerUaProfile;
  device: ComputedDeviceInfo;
  extras?: DeviceExtras;
  proxyMode?: PortalProxyMode;
  proxyUrl?: string;
  profile: PortalProfile;
  channelCount: number;
  lastSyncedAt: string | null;
  saved_at: string;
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
  drm?: ChannelDrmConfig;
  manifestType?: 'mpd' | 'hls' | 'ism';
  streamHeaders?: Record<string, string>;
}

export interface ChannelStore {
  portalId: string;
  fetched_at: string;
  count: number;
  adultBlockedCount?: number;
  adultGenresSynced?: boolean;
  genres: Array<{
    id: string;
    name: string;
    count: number;
    lang?: DetectedLanguage;
    isAdult?: boolean;
  }>;
  channels: ChannelItem[];
}

export interface PortalsState {
  activePortalId: string | null;
  portals: PortalConfig[];
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o755 });
  }
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDataDir();
  const dir = path.dirname(filePath);
  const tmpFile = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, filePath);
}

// ─── User Account Management ─────────────────────────────────────────────────

export function loadUserAccount(): UserAccount | null {
  const raw = readJsonSafe<Record<string, unknown>>(USERS_FILE);
  if (!raw || typeof raw.username !== 'string' || !raw.username.trim()) {
    return null;
  }

  let mutated = false;
  const xorKey =
    typeof raw.xor_key === 'string' && raw.xor_key.length >= 16
      ? raw.xor_key
      : ((mutated = true), generateXorKey(64));
  const playlistToken =
    typeof raw.playlistToken === 'string' && raw.playlistToken.length >= 8
      ? raw.playlistToken
      : ((mutated = true), generateRandomToken(18));

  const validLang = (v: unknown, fallback: SupportedPriorityLang): SupportedPriorityLang =>
    v === 'bangla' || v === 'hindi' || v === 'english' || v === 'none' ? v : fallback;

  const validProxyScope = (v: unknown): OutboundProxyScope =>
    v === 'portal_auth' || v === 'streams_only' || v === 'all' ? v : 'all';

  const rawProxy =
    raw.outboundProxy && typeof raw.outboundProxy === 'object'
      ? (raw.outboundProxy as Record<string, unknown>)
      : null;
  const envProxyUrl = normalizeProxyUrl(
    process.env.OUTBOUND_PROXY_URL || process.env.ALL_PROXY || ''
  );
  const outboundProxy: OutboundProxySettings = rawProxy
    ? {
        enabled: Boolean(rawProxy.enabled),
        url: normalizeProxyUrl(String(rawProxy.url || '')),
        scope: validProxyScope(rawProxy.scope),
        fallbacks: Array.isArray(rawProxy.fallbacks)
          ? (rawProxy.fallbacks as unknown[])
              .map((u) => normalizeProxyUrl(String(u || '')))
              .filter(Boolean)
              .slice(0, 30)
          : undefined,
      }
    : {
        enabled: Boolean(envProxyUrl),
        url: envProxyUrl,
        scope: 'all',
      };

  const rawPub =
    raw.publicServer && typeof raw.publicServer === 'object'
      ? (raw.publicServer as Record<string, unknown>)
      : {};
  const validServerMode = (v: unknown): ServerAccessMode =>
    v === 'public' || v === 'client_accounts' || v === 'private' ? v : 'private';

  const publicServer: PublicServerSettings = {
    serverMode: validServerMode(rawPub.serverMode),
    serverTitle:
      typeof rawPub.serverTitle === 'string' && rawPub.serverTitle.trim()
        ? rawPub.serverTitle.trim().slice(0, 64)
        : DEFAULT_PUBLIC_SERVER_SETTINGS.serverTitle,
    serverSubtitle:
      typeof rawPub.serverSubtitle === 'string'
        ? rawPub.serverSubtitle.trim().slice(0, 140)
        : DEFAULT_PUBLIC_SERVER_SETTINGS.serverSubtitle,
    logoUrl:
      typeof rawPub.logoUrl === 'string' ? rawPub.logoUrl.trim().slice(0, 500) : '',
    announcementEnabled: Boolean(rawPub.announcementEnabled),
    announcementText:
      typeof rawPub.announcementText === 'string'
        ? rawPub.announcementText.trim().slice(0, 300)
        : '',
    supportUrl:
      typeof rawPub.supportUrl === 'string' ? rawPub.supportUrl.trim().slice(0, 500) : '',
    supportLabel:
      typeof rawPub.supportLabel === 'string' && rawPub.supportLabel.trim()
        ? rawPub.supportLabel.trim().slice(0, 40)
        : DEFAULT_PUBLIC_SERVER_SETTINGS.supportLabel,
    allowedPortalIds: Array.isArray(rawPub.allowedPortalIds)
      ? (rawPub.allowedPortalIds as unknown[])
          .map((x) => String(x || '').trim())
          .filter(Boolean)
      : [],
    defaultPortalId:
      typeof rawPub.defaultPortalId === 'string' && rawPub.defaultPortalId.trim()
        ? rawPub.defaultPortalId.trim()
        : null,
    allowPublicPortalSwitch:
      typeof rawPub.allowPublicPortalSwitch === 'boolean'
        ? rawPub.allowPublicPortalSwitch
        : true,
    allowPublicM3uDownload: Boolean(rawPub.allowPublicM3uDownload),
    enforceAdultFilterOnPublic:
      typeof rawPub.enforceAdultFilterOnPublic === 'boolean'
        ? rawPub.enforceAdultFilterOnPublic
        : true,
    hideUpstreamUrlsFromClients: Boolean(rawPub.hideUpstreamUrlsFromClients),
    maxPublicViewers:
      typeof rawPub.maxPublicViewers === 'number' && rawPub.maxPublicViewers >= 0
        ? Math.floor(rawPub.maxPublicViewers)
        : 0,
    maintenanceMode: Boolean(rawPub.maintenanceMode),
    maintenanceMessage:
      typeof rawPub.maintenanceMessage === 'string' && rawPub.maintenanceMessage.trim()
        ? rawPub.maintenanceMessage.trim().slice(0, 300)
        : DEFAULT_PUBLIC_SERVER_SETTINGS.maintenanceMessage,
    blockedIps: Array.isArray(rawPub.blockedIps)
      ? (rawPub.blockedIps as unknown[])
          .map((x) => String(x || '').trim())
          .filter(Boolean)
          .slice(0, 500)
      : [],
  };

  const clientAccounts: ClientAccount[] = Array.isArray(raw.clientAccounts)
    ? (raw.clientAccounts as Array<Record<string, unknown>>)
        .filter(
          (c) =>
            c &&
            typeof c === 'object' &&
            typeof c.id === 'string' &&
            typeof c.username === 'string' &&
            Boolean(c.username.trim())
        )
        .map((c) => ({
          id: String(c.id),
          username: String(c.username).trim(),
          passwordHash: String(c.passwordHash || ''),
          displayName: String(c.displayName || c.username || '').trim(),
          note: String(c.note || '').trim(),
          enabled: typeof c.enabled === 'boolean' ? c.enabled : true,
          expiresAt:
            typeof c.expiresAt === 'string' && c.expiresAt.trim() ? c.expiresAt : null,
          maxConnections:
            typeof c.maxConnections === 'number' && c.maxConnections >= 0
              ? Math.floor(c.maxConnections)
              : 2,
          allowedPortalIds: Array.isArray(c.allowedPortalIds)
            ? (c.allowedPortalIds as unknown[])
                .map((x) => String(x || '').trim())
                .filter(Boolean)
            : [],
          allowM3u: typeof c.allowM3u === 'boolean' ? c.allowM3u : true,
          allowAdult: Boolean(c.allowAdult),
          playlistToken:
            typeof c.playlistToken === 'string' && c.playlistToken.length >= 8
              ? c.playlistToken
              : ((mutated = true), generateRandomToken(20)),
          sessionEpoch: typeof c.sessionEpoch === 'number' ? c.sessionEpoch : 1,
          createdAt: String(c.createdAt || new Date().toISOString()),
          lastSeenAt: typeof c.lastSeenAt === 'string' ? c.lastSeenAt : null,
          lastIp: typeof c.lastIp === 'string' ? c.lastIp : null,
        }))
    : [];

  const account: UserAccount = {
    username: raw.username.trim(),
    passwordHash: (raw.passwordHash as string) || (raw.password as string) || '',
    stream_proxy: raw.stream_proxy === 'active' ? 'active' : 'inactive',
    useClientIpLowLatency:
      typeof raw.useClientIpLowLatency === 'boolean' ? raw.useClientIpLowLatency : true,
    outboundProxy,
    publicServer,
    clientAccounts,
    xor_key: xorKey,
    playlistTokenEnabled: Boolean(raw.playlistTokenEnabled),
    playlistToken,
    adultFilterEnabled:
      typeof raw.adultFilterEnabled === 'boolean' ? raw.adultFilterEnabled : true,
    primaryLanguage: validLang(raw.primaryLanguage, 'bangla'),
    secondaryLanguage: validLang(raw.secondaryLanguage, 'hindi'),
    idleTimeoutMinutes:
      typeof raw.idleTimeoutMinutes === 'number' ? raw.idleTimeoutMinutes : 0,
    sessionEpoch: typeof raw.sessionEpoch === 'number' ? raw.sessionEpoch : 1,
    githubGistToken:
      typeof raw.githubGistToken === 'string' ? raw.githubGistToken : undefined,
    githubGistId:
      typeof raw.githubGistId === 'string' ? raw.githubGistId : undefined,
    favorites:
      raw.favorites && typeof raw.favorites === 'object'
        ? (raw.favorites as Record<string, string[]>)
        : {},
    recentChannels: Array.isArray(raw.recentChannels)
      ? (raw.recentChannels as Array<{ portalId: string; channelId: string; watchedAt: number }>)
      : [],
    created_at: (raw.created_at as string) || new Date().toISOString(),
  };

  if (mutated) {
    saveUserAccount(account);
  }
  return account;
}

export function createInitialUserAccount(username: string, password: string): UserAccount {
  const envProxyUrl = normalizeProxyUrl(
    process.env.OUTBOUND_PROXY_URL || process.env.ALL_PROXY || ''
  );
  const account: UserAccount = {
    username: username.trim(),
    passwordHash: hashPassword(password),
    stream_proxy: 'active', // Default ON so Web STB & obfuscated M3U work seamlessly out of the box
    useClientIpLowLatency: true, // Default ON: Direct User-IP playback + Viewer IP edge forwarding for ultra-low latency
    outboundProxy: {
      enabled: Boolean(envProxyUrl),
      url: envProxyUrl,
      scope: 'all',
    },
    publicServer: { ...DEFAULT_PUBLIC_SERVER_SETTINGS },
    clientAccounts: [],
    xor_key: generateXorKey(64),
    playlistTokenEnabled: false,
    playlistToken: generateRandomToken(18),
    adultFilterEnabled: true, // Default ON: Powerful Adult Filter active until unlocked with Parental Control Password
    primaryLanguage: 'bangla',
    secondaryLanguage: 'hindi',
    idleTimeoutMinutes: 0, // Default Disabled (0) so sleeping/waking servers don't unexpectedly log out active devices
    sessionEpoch: 1,
    favorites: {},
    recentChannels: [],
    created_at: new Date().toISOString(),
  };
  saveUserAccount(account);
  return account;
}

export function resolveEffectiveProxyUrl(
  portal: Pick<PortalConfig, 'isDemo' | 'proxyMode' | 'proxyUrl'> | null | undefined,
  trafficKind: 'portal' | 'stream'
): string {
  if (portal?.isDemo) return '';
  if (portal?.proxyMode === 'direct') return '';
  if (portal?.proxyMode === 'custom') {
    return normalizeProxyUrl(portal.proxyUrl || '');
  }

  const user = loadUserAccount();
  const globalProxy = user?.outboundProxy;
  if (!globalProxy || !globalProxy.enabled || !globalProxy.url) {
    return '';
  }
  if (globalProxy.scope === 'portal_auth' && trafficKind === 'stream') {
    return '';
  }
  if (globalProxy.scope === 'streams_only' && trafficKind === 'portal') {
    return '';
  }
  return normalizeProxyUrl(globalProxy.url);
}

export function resolveFallbackProxyUrls(
  portal: Pick<PortalConfig, 'isDemo' | 'proxyMode' | 'proxyUrl'> | null | undefined,
  trafficKind: 'portal' | 'stream'
): string[] {
  if (portal?.isDemo || portal?.proxyMode === 'direct' || portal?.proxyMode === 'custom') {
    return [];
  }
  const user = loadUserAccount();
  const globalProxy = user?.outboundProxy;
  if (!globalProxy || !globalProxy.enabled || !Array.isArray(globalProxy.fallbacks)) {
    return [];
  }
  if (globalProxy.scope === 'portal_auth' && trafficKind === 'stream') return [];
  if (globalProxy.scope === 'streams_only' && trafficKind === 'portal') return [];
  return globalProxy.fallbacks;
}

export function resolveEffectiveViewerIp(
  req: Request | undefined | null,
  effectiveProxyUrl?: string
): string {
  // When an explicit outbound SOCKS/HTTP proxy tunnel is active, keep the proxy's own exit IP clean;
  // otherwise forward the viewer's real public IP so Stalker/CDNs pick the nearest regional edge!
  if (effectiveProxyUrl) return '';
  const user = loadUserAccount();
  if (user && user.useClientIpLowLatency === false) return '';
  return extractViewerPublicIp(req);
}

export function isClientAccountExpired(client: Pick<ClientAccount, 'expiresAt'>): boolean {
  if (!client.expiresAt) return false;
  const ts = Date.parse(client.expiresAt);
  if (!Number.isFinite(ts)) return false;
  return Date.now() > ts;
}

export function getAllowedPortalIdsForViewer(
  user: UserAccount,
  state: PortalsState,
  client?: ClientAccount | null
): string[] {
  const allIds = state.portals.map((p) => p.id);
  if (client && client.allowedPortalIds.length > 0) {
    const allowedSet = new Set(client.allowedPortalIds);
    return allIds.filter((id) => allowedSet.has(id));
  }
  if (user.publicServer.allowedPortalIds.length > 0) {
    const pubSet = new Set(user.publicServer.allowedPortalIds);
    return allIds.filter((id) => pubSet.has(id));
  }
  return allIds;
}

/**
 * Strips all sensitive provider secrets (MAC, Stalker URLs, tokens, proxy URLs, device IDs)
 * when serving portal metadata to Public or Client viewers.
 */
export function sanitizePortalsStateForViewer(
  state: PortalsState,
  user: UserAccount,
  client?: ClientAccount | null
): PortalsState {
  const allowedIds = getAllowedPortalIdsForViewer(user, state, client);
  const allowedSet = new Set(allowedIds);
  let visiblePortals = state.portals.filter((p) => allowedSet.has(p.id));

  const preferredId =
    (user.publicServer.defaultPortalId &&
    allowedSet.has(user.publicServer.defaultPortalId)
      ? user.publicServer.defaultPortalId
      : null) ||
    (state.activePortalId && allowedSet.has(state.activePortalId)
      ? state.activePortalId
      : visiblePortals[0]?.id || null);

  if (!user.publicServer.allowPublicPortalSwitch && preferredId) {
    visiblePortals = visiblePortals.filter((p) => p.id === preferredId);
  }

  return {
    activePortalId: preferredId,
    portals: visiblePortals.map((p) => ({
      id: p.id,
      type: p.type,
      isDemo: Boolean(p.isDemo),
      name: p.name,
      url: '',
      mac: 'PROTECTED',
      model: p.type === 'm3u' ? 'M3U8' : 'STB',
      token: '',
      random: '',
      server_url: '',
      portal_base: '',
      device: {
        mac: 'PROTECTED',
        sn: '',
        snCut: '',
        deviceId: '',
        deviceId2: '',
        signature: '',
        model: p.type === 'm3u' ? 'M3U8' : 'STB',
      },
      profile: {
        id: p.id,
        login: 'viewer',
        name: p.name,
        expiry: null,
        tariff: 'Live Bouquet',
        status: 'Active',
      },
      channelCount: p.channelCount,
      lastSyncedAt: p.lastSyncedAt,
      saved_at: p.saved_at,
    })),
  };
}

export function sanitizePortalsStateForClient(state: PortalsState): PortalsState {
  return {
    activePortalId: state.activePortalId,
    portals: state.portals.map((p) => {
      const { password, parentPassword, ...safeProfile } = p.profile || {
        id: '',
        login: '',
        name: '',
        expiry: null,
        tariff: '',
      };
      return {
        ...p,
        profile: {
          ...safeProfile,
          hasParentPassword: Boolean(
            (parentPassword && parentPassword.trim()) || (password && password.trim())
          ),
        },
      };
    }),
  };
}

export function saveUserAccount(account: UserAccount): void {
  writeJsonAtomic(USERS_FILE, account);
}

// ─── Multi-Portal + Legacy Migration ─────────────────────────────────────────

export function loadPortalsState(): PortalsState {
  const existing = readJsonSafe<PortalsState>(PORTALS_FILE);
  if (existing && Array.isArray(existing.portals)) {
    // Ensure activePortalId points to a valid portal if any exist
    if (
      existing.portals.length > 0 &&
      (!existing.activePortalId ||
        !existing.portals.some((p) => p.id === existing.activePortalId))
    ) {
      existing.activePortalId = existing.portals[0].id;
      savePortalsState(existing);
    }
    return existing;
  }

  // Migrate legacy single-portal data/portal.json if present
  const legacy = readJsonSafe<Record<string, unknown>>(LEGACY_PORTAL_FILE);
  if (legacy && typeof legacy.url === 'string' && typeof legacy.mac === 'string') {
    const id = 'portal_' + crypto.randomBytes(5).toString('hex');
    const legacyCh = readJsonSafe<{ fetched_at?: string; channels?: ChannelItem[] }>(
      LEGACY_CHANNELS_FILE
    );
    const chList = Array.isArray(legacyCh?.channels) ? legacyCh!.channels : [];
    const migrated: PortalConfig = {
      id,
      type: 'stalker',
      name: (legacy.name as string) || 'Migrated Portal',
      url: legacy.url,
      mac: legacy.mac.toUpperCase(),
      model: (legacy.model as string) || 'MAG250',
      token: (legacy.token as string) || '',
      random: (legacy.random as string) || '',
      server_url: (legacy.server_url as string) || '',
      portal_base: (legacy.portal_base as string) || '',
      device:
        (legacy.device as ComputedDeviceInfo) ||
        computeStalkerDeviceInfo(legacy.mac, (legacy.model as string) || 'MAG250'),
      profile: (legacy.profile as PortalProfile) || {
        id: '',
        login: '',
        name: '',
        expiry: null,
        tariff: '',
      },
      channelCount: chList.length,
      lastSyncedAt: legacyCh?.fetched_at || null,
      saved_at: (legacy.saved_at as string) || new Date().toISOString(),
    };
    const state: PortalsState = {
      activePortalId: id,
      portals: [migrated],
    };
    savePortalsState(state);
    if (chList.length > 0) {
      saveChannelsForPortal(id, chList, legacyCh?.fetched_at);
    }
    return state;
  }

  return { activePortalId: null, portals: [] };
}

export function savePortalsState(state: PortalsState): void {
  writeJsonAtomic(PORTALS_FILE, state);
}

export function getActivePortal(): PortalConfig | null {
  const state = loadPortalsState();
  if (!state.activePortalId) return state.portals[0] || null;
  return (
    state.portals.find((p) => p.id === state.activePortalId) || state.portals[0] || null
  );
}

export function getPortalById(portalId?: string | null): PortalConfig | null {
  if (!portalId) return getActivePortal();
  const state = loadPortalsState();
  return state.portals.find((p) => p.id === portalId) || null;
}

export function upsertPortal(portal: PortalConfig, makeActive = true): PortalsState {
  const state = loadPortalsState();
  const idx = state.portals.findIndex((p) => p.id === portal.id);
  if (idx >= 0) {
    state.portals[idx] = portal;
  } else {
    state.portals.push(portal);
  }
  if (makeActive || !state.activePortalId) {
    state.activePortalId = portal.id;
  }
  savePortalsState(state);
  return state;
}

export function updatePortalToken(portalId: string, token: string, random = ''): void {
  const state = loadPortalsState();
  const target = state.portals.find((p) => p.id === portalId);
  if (!target) return;
  target.token = token;
  if (random) target.random = random;
  target.saved_at = new Date().toISOString();
  savePortalsState(state);
}

export function deletePortal(portalId: string): PortalsState {
  const state = loadPortalsState();
  state.portals = state.portals.filter((p) => p.id !== portalId);
  if (state.activePortalId === portalId) {
    state.activePortalId = state.portals[0]?.id || null;
  }
  savePortalsState(state);
  const chFile = channelsFileFor(portalId);
  try {
    if (fs.existsSync(chFile)) fs.unlinkSync(chFile);
  } catch {
    // ignore
  }
  return state;
}

export function clearAllPortals(): void {
  const state = loadPortalsState();
  for (const p of state.portals) {
    const chFile = channelsFileFor(p.id);
    try {
      if (fs.existsSync(chFile)) fs.unlinkSync(chFile);
    } catch {
      // ignore
    }
  }
  savePortalsState({ activePortalId: null, portals: [] });
}

// ─── Channel Cache Storage ───────────────────────────────────────────────────

export function buildGenreSummary(
  channels: ChannelItem[]
): Array<{ id: string; name: string; count: number }> {
  const counts = new Map<string, { id: string; name: string; count: number }>();
  for (const ch of channels) {
    const key = ch.genre_name || 'General';
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { id: ch.genre_id || key, name: key, count: 1 });
    }
  }
  return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function saveChannelsForPortal(
  portalId: string,
  channels: ChannelItem[],
  fetchedAt?: string,
  adultGenresSynced = true
): ChannelStore {
  const timestamp = fetchedAt || new Date().toISOString();
  const genres = buildGenreSummary(channels);
  const payload: ChannelStore = {
    portalId,
    fetched_at: timestamp,
    count: channels.length,
    adultGenresSynced,
    genres,
    channels,
  };
  writeJsonAtomic(channelsFileFor(portalId), payload);

  const state = loadPortalsState();
  const portal = state.portals.find((p) => p.id === portalId);
  if (portal) {
    portal.channelCount = channels.length;
    portal.lastSyncedAt = timestamp;
    savePortalsState(state);
  }
  return payload;
}

export function loadChannelsForPortal(portalId: string): ChannelStore | null {
  const store = readJsonSafe<ChannelStore>(channelsFileFor(portalId));
  if (!store || !Array.isArray(store.channels)) return null;
  if (!Array.isArray(store.genres)) {
    store.genres = buildGenreSummary(store.channels);
  }
  return store;
}

// ─── Stateless Restart-Proof Signed Session Store ───────────────────────────

export const SESSION_COOKIE_NAME = 'nexus_stb_sid';
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// Track explicit logouts & rolling activity within the active process
const revokedSessionTokens = new Set<string>();
const sessionLastActivity = new Map<string, number>();

function computeSessionHmac(payloadB64: string, user: UserAccount): string {
  const secret = `${user.username}:${user.passwordHash}:${user.sessionEpoch || 1}`;
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function createSession(username: string): string {
  const user = loadUserAccount();
  const nonce = generateRandomToken(12);
  const now = Date.now();

  if (!user) {
    const fallback = `mem.${nonce}`;
    sessionLastActivity.set(fallback, now);
    return fallback;
  }

  const payloadB64 = Buffer.from(
    JSON.stringify({
      u: username,
      iat: now,
      ep: user.sessionEpoch || 1,
      n: nonce,
    }),
    'utf8'
  ).toString('base64url');

  const sig = computeSessionHmac(payloadB64, user);
  const token = `s1.${payloadB64}.${sig}`;
  sessionLastActivity.set(token, now);
  return token;
}

export function validateSession(
  sid: string | undefined,
  touchActivity = true
): { valid: boolean; expired?: boolean; username?: string } {
  if (!sid || revokedSessionTokens.has(sid)) {
    return { valid: false };
  }

  const user = loadUserAccount();
  if (!user) {
    return { valid: false };
  }

  if (!sid.startsWith('s1.')) {
    return { valid: false };
  }

  const parts = sid.split('.');
  if (parts.length !== 3) return { valid: false };
  const [, payloadB64, providedSig] = parts;

  const expectedSig = computeSessionHmac(payloadB64, user);
  const bufA = Buffer.from(providedSig, 'utf8');
  const bufB = Buffer.from(expectedSig, 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return { valid: false };
  }

  let parsed: { u?: string; iat?: number; ep?: number };
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false };
  }

  if (!parsed.u || parsed.u !== user.username || (parsed.ep || 1) !== (user.sessionEpoch || 1)) {
    return { valid: false };
  }

  const now = Date.now();
  if (parsed.iat && now - parsed.iat > SESSION_MAX_AGE_MS) {
    return { valid: false, expired: true };
  }

  const timeoutMin = user.idleTimeoutMinutes;
  if (timeoutMin > 0) {
    const lastAct = sessionLastActivity.get(sid);
    if (lastAct !== undefined && now - lastAct > timeoutMin * 60 * 1000) {
      revokedSessionTokens.add(sid);
      sessionLastActivity.delete(sid);
      return { valid: false, expired: true };
    }
  }

  if (touchActivity) {
    sessionLastActivity.set(sid, now);
  }
  return { valid: true, username: user.username };
}

export function destroySession(sid: string | undefined): void {
  if (sid) {
    revokedSessionTokens.add(sid);
    sessionLastActivity.delete(sid);
  }
}

// ─── Stateless Signed Client Subscriber Sessions ─────────────────────────────

export const CLIENT_SESSION_COOKIE_NAME = 'nexus_client_sid';
const revokedClientIdsEpochs = new Map<string, number>();

function computeClientHmac(
  payloadB64: string,
  user: UserAccount,
  client: ClientAccount
): string {
  const secret = `client:${user.xor_key}:${client.id}:${client.passwordHash}:${client.sessionEpoch || 1}`;
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function createClientSession(client: ClientAccount): string {
  const user = loadUserAccount();
  const nonce = generateRandomToken(10);
  const now = Date.now();
  if (!user) return '';

  const payloadB64 = Buffer.from(
    JSON.stringify({
      cid: client.id,
      iat: now,
      ep: client.sessionEpoch || 1,
      n: nonce,
    }),
    'utf8'
  ).toString('base64url');

  const sig = computeClientHmac(payloadB64, user, client);
  const token = `c1.${payloadB64}.${sig}`;
  sessionLastActivity.set(token, now);
  return token;
}

export function validateClientSession(
  csid: string | undefined,
  touchActivity = true
): {
  valid: boolean;
  expired?: boolean;
  reason?: string;
  client?: ClientAccount;
} {
  if (!csid || revokedSessionTokens.has(csid) || !csid.startsWith('c1.')) {
    return { valid: false };
  }

  const user = loadUserAccount();
  if (!user) return { valid: false };

  const parts = csid.split('.');
  if (parts.length !== 3) return { valid: false };
  const [, payloadB64, providedSig] = parts;

  let parsed: { cid?: string; iat?: number; ep?: number };
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false };
  }
  if (!parsed.cid) return { valid: false };

  const client = user.clientAccounts.find((c) => c.id === parsed.cid);
  if (!client) {
    return { valid: false, reason: 'Client account no longer exists.' };
  }

  const minEpoch = Math.max(
    client.sessionEpoch || 1,
    revokedClientIdsEpochs.get(client.id) || 1
  );
  if ((parsed.ep || 1) < minEpoch) {
    return { valid: false, expired: true, reason: 'Session was revoked by administrator.' };
  }

  const expectedSig = computeClientHmac(payloadB64, user, client);
  const bufA = Buffer.from(providedSig, 'utf8');
  const bufB = Buffer.from(expectedSig, 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return { valid: false };
  }

  if (!client.enabled) {
    return { valid: false, reason: 'Your client account is currently suspended.' };
  }

  if (isClientAccountExpired(client)) {
    return { valid: false, expired: true, reason: 'Your subscription has expired.' };
  }

  const now = Date.now();
  if (parsed.iat && now - parsed.iat > SESSION_MAX_AGE_MS) {
    return { valid: false, expired: true };
  }

  if (touchActivity) {
    sessionLastActivity.set(csid, now);
  }
  return { valid: true, client };
}

export function revokeAllSessionsForClient(clientId: string, nextEpoch: number): void {
  revokedClientIdsEpochs.set(clientId, nextEpoch);
}
