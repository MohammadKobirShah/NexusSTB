import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {
  type ChannelStore,
  type PortalConfig,
  type PortalsState,
  type UserAccount,
  loadChannelsForPortal,
  loadPortalsState,
  loadUserAccount,
  resolveEffectiveProxyUrl,
  saveChannelsForPortal,
  savePortalsState,
  saveUserAccount,
  updatePortalToken,
} from './storage.js';
import { StalkerClient } from './stalkerClient.js';
import { httpFetchBuffer } from './httpHelper.js';
import { parseM3uPlaylist } from './m3uParser.js';

const VAULT_PREFIX = 'nxv2';
const DEFAULT_VAULT_SECRET =
  process.env.NEXUS_VAULT_SECRET || 'nexus-stb-v2-persistent-cloud-vault-key-84e1b9c2';

interface VaultPayloadV2 {
  v: 2;
  exportedAt: string;
  user: UserAccount;
  portalsState: PortalsState;
  channelStores?: Record<string, ChannelStore>;
}

function deriveVaultKey(salt: Buffer): Buffer {
  return crypto.scryptSync(DEFAULT_VAULT_SECRET, salt, 32);
}

export function exportSealedVault(includeFullChannels = true): string {
  const user = loadUserAccount();
  if (!user) {
    throw new Error('Cannot export vault before account is initialized.');
  }

  const portalsState = loadPortalsState();
  const channelStores: Record<string, ChannelStore> = {};

  for (const portal of portalsState.portals) {
    const store = loadChannelsForPortal(portal.id);
    if (!store || store.channels.length === 0) continue;

    if (includeFullChannels && store.channels.length <= 15_000) {
      channelStores[portal.id] = store;
    } else if (
      !includeFullChannels &&
      portal.type === 'm3u' &&
      !portal.url.startsWith('http') &&
      store.channels.length <= 2_000
    ) {
      // Preserve locally-uploaded M3U channels even in compact seeds since they have no remote URL
      channelStores[portal.id] = store;
    }
  }

  const payload: VaultPayloadV2 = {
    v: 2,
    exportedAt: new Date().toISOString(),
    user,
    portalsState,
    channelStores: Object.keys(channelStores).length > 0 ? channelStores : undefined,
  };

  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const compressed = zlib.gzipSync(jsonBuf, { level: 6 });

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveVaultKey(salt);

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    VAULT_PREFIX,
    salt.toString('base64url'),
    iv.toString('base64url'),
    authTag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

export function importSealedVault(sealedToken: string): {
  username: string;
  restoredPortals: number;
  restoredChannels: number;
} {
  const clean = (sealedToken || '').trim();
  const parts = clean.split('.');
  if (parts.length !== 5 || parts[0] !== VAULT_PREFIX) {
    throw new Error('Invalid or unsupported NexusSTB vault format.');
  }

  const [, saltB64, ivB64, tagB64, cipherB64] = parts;
  let decryptedCompressed: Buffer;

  try {
    const salt = Buffer.from(saltB64, 'base64url');
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const encrypted = Buffer.from(cipherB64, 'base64url');

    if (salt.length !== 16 || iv.length !== 12 || authTag.length !== 16) {
      throw new Error('Malformed vault header.');
    }

    const key = deriveVaultKey(salt);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    decryptedCompressed = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  } catch {
    throw new Error('Vault authentication failed (corrupted or invalid vault key).');
  }

  let payload: VaultPayloadV2;
  try {
    const jsonStr = zlib.gunzipSync(decryptedCompressed).toString('utf8');
    payload = JSON.parse(jsonStr) as VaultPayloadV2;
  } catch {
    throw new Error('Could not decompress vault payload.');
  }

  if (
    !payload ||
    payload.v !== 2 ||
    !payload.user ||
    typeof payload.user.username !== 'string' ||
    typeof payload.user.passwordHash !== 'string' ||
    typeof payload.user.xor_key !== 'string'
  ) {
    throw new Error('Vault payload failed integrity validation.');
  }

  saveUserAccount(payload.user);

  let restoredPortals = 0;
  let restoredChannels = 0;

  if (payload.portalsState && Array.isArray(payload.portalsState.portals)) {
    savePortalsState(payload.portalsState);
    restoredPortals = payload.portalsState.portals.length;
  }

  if (payload.channelStores && typeof payload.channelStores === 'object') {
    for (const [portalId, store] of Object.entries(payload.channelStores)) {
      if (store && Array.isArray(store.channels) && store.channels.length > 0) {
        saveChannelsForPortal(
          portalId,
          store.channels,
          store.fetched_at,
          Boolean(store.adultGenresSynced)
        );
        restoredChannels += store.channels.length;
      }
    }
  }

  return {
    username: payload.user.username,
    restoredPortals,
    restoredChannels,
  };
}

// ─── On-Demand Lazy Channel Sync After Cold-Start Wake-Up ────────────────────

const inFlightPortalSyncs = new Map<string, Promise<ChannelStore | null>>();

export async function ensurePortalChannelsLoaded(
  portal: PortalConfig
): Promise<ChannelStore | null> {
  const existing = loadChannelsForPortal(portal.id);
  if (existing && existing.channels.length > 0) {
    return existing;
  }

  const inflight = inFlightPortalSyncs.get(portal.id);
  if (inflight) {
    return inflight;
  }

  const syncPromise = (async (): Promise<ChannelStore | null> => {
    try {
      const effectivePortalProxy = resolveEffectiveProxyUrl(portal, 'portal');

      if (portal.type === 'm3u') {
        if (!portal.url.startsWith('http')) return existing;
        const fetched = await httpFetchBuffer(portal.url, {
          timeoutMs: 25_000,
          proxyUrl: effectivePortalProxy || undefined,
        });
        if (fetched.statusCode !== 200 || !fetched.body) return existing;
        const parsedChannels = parseM3uPlaylist(fetched.body);
        if (parsedChannels.length === 0) return existing;
        return saveChannelsForPortal(portal.id, parsedChannels);
      }

      const client = new StalkerClient(
        portal.url,
        portal.mac,
        portal.model,
        portal.extras || {},
        portal.token,
        portal.server_url,
        portal.portal_base,
        portal.random,
        effectivePortalProxy,
        portal.uaProfile || 'mag'
      );
      const channels = await client.getChannels();
      if (channels.length === 0) return existing;

      const newToken = client.getToken();
      if (newToken && newToken !== portal.token) {
        updatePortalToken(portal.id, newToken, client.getRandom());
      }
      return saveChannelsForPortal(portal.id, channels, undefined, true);
    } catch {
      return existing;
    } finally {
      inFlightPortalSyncs.delete(portal.id);
    }
  })();

  inFlightPortalSyncs.set(portal.id, syncPromise);
  return syncPromise;
}

// ─── Optional Secret GitHub Gist Cloud Sync ──────────────────────────────────

let gistSyncTimer: NodeJS.Timeout | null = null;

export async function pushVaultToGitHubGistNow(
  overrideToken?: string,
  overrideGistId?: string
): Promise<{ success: boolean; gistId?: string; error?: string }> {
  const user = loadUserAccount();
  if (!user) return { success: false, error: 'Account not initialized' };

  const token = (overrideToken ?? user.githubGistToken ?? process.env.GITHUB_GIST_TOKEN ?? '').trim();
  if (!token) return { success: false, error: 'No GitHub token configured' };

  const gistId = (overrideGistId ?? user.githubGistId ?? process.env.GITHUB_GIST_ID ?? '').trim();
  const compactVault = exportSealedVault(false);

  const body = JSON.stringify({
    description: 'NexusSTB Encrypted Cloud Persistence Vault (Do Not Share)',
    public: false,
    files: {
      'nexusstb_vault.enc': {
        content: compactVault,
      },
    },
  });

  const apiUrl = gistId
    ? `https://api.github.com/gists/${encodeURIComponent(gistId)}`
    : 'https://api.github.com/gists';

  try {
    const res = await fetch(apiUrl, {
      method: gistId ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'NexusSTB-CloudSync/2.1',
      },
      body,
    });

    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok) {
      return {
        success: false,
        error: data?.message || `GitHub API returned HTTP ${res.status}`,
      };
    }

    const returnedId = String(data?.id || gistId);
    if (returnedId && user.githubGistId !== returnedId) {
      user.githubGistId = returnedId;
      saveUserAccount(user);
    }
    return { success: true, gistId: returnedId };
  } catch (err) {
    return { success: false, error: (err as Error).message || 'GitHub Gist sync failed' };
  }
}

export function scheduleCloudVaultSync(): void {
  const user = loadUserAccount();
  const hasToken = Boolean(user?.githubGistToken || process.env.GITHUB_GIST_TOKEN);
  if (!hasToken) return;

  if (gistSyncTimer) clearTimeout(gistSyncTimer);
  gistSyncTimer = setTimeout(() => {
    pushVaultToGitHubGistNow().catch(() => {});
  }, 1500);
  gistSyncTimer.unref?.();
}

export async function restoreStateOnServerBoot(): Promise<void> {
  // Already has persistent state on disk
  if (loadUserAccount()) {
    return;
  }

  // 1. Restore from Secret GitHub Gist if GITHUB_GIST_TOKEN + GITHUB_GIST_ID env vars are set
  const gistToken = (process.env.GITHUB_GIST_TOKEN || '').trim();
  const gistId = (process.env.GITHUB_GIST_ID || '').trim();
  if (gistToken && gistId) {
    try {
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
        headers: {
          Authorization: `Bearer ${gistToken}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'NexusSTB-CloudSync/2.1',
        },
      });
      if (res.ok) {
        const data = (await res.json()) as Record<string, any>;
        const encContent = data?.files?.['nexusstb_vault.enc']?.content;
        if (typeof encContent === 'string' && encContent.startsWith('nxv2.')) {
          const info = importSealedVault(encContent);
          console.log(
            `☁️  [NexusSTB] Restored ${info.restoredPortals} portal(s) for '${info.username}' from GitHub Gist!`
          );
          return;
        }
      }
    } catch (err) {
      console.warn('[NexusSTB] GitHub Gist boot restore skipped:', (err as Error).message);
    }
  }

  // 2. Restore from NEXUS_BACKUP_SEED environment variable if set
  const envSeed = (process.env.NEXUS_BACKUP_SEED || '').trim();
  if (envSeed && envSeed.startsWith('nxv2.')) {
    try {
      const info = importSealedVault(envSeed);
      console.log(
        `☁️  [NexusSTB] Restored ${info.restoredPortals} portal(s) for '${info.username}' from NEXUS_BACKUP_SEED!`
      );
    } catch (err) {
      console.warn('[NexusSTB] NEXUS_BACKUP_SEED restore failed:', (err as Error).message);
    }
  }
}

// ─── Anti-Sleep Cloud Keep-Alive Pinger ──────────────────────────────────────

let learnedExternalOrigin = (
  process.env.RENDER_EXTERNAL_URL ||
  process.env.PUBLIC_URL ||
  ''
)
  .trim()
  .replace(/\/+$/, '');
let keepAliveInterval: NodeJS.Timeout | null = null;
let lastKeepAlivePingAt: string | null = null;

export function observeExternalOrigin(proto: string, host: string): void {
  if (learnedExternalOrigin) return;
  if (!host) return;
  const lower = host.toLowerCase();
  // Auto-learn cloud free-tier public domains that spin down on 15m inactivity
  if (
    proto === 'https' &&
    (lower.endsWith('.onrender.com') ||
      lower.endsWith('.koyeb.app') ||
      lower.endsWith('.up.railway.app') ||
      lower.endsWith('.fly.dev'))
  ) {
    learnedExternalOrigin = `https://${host}`;
  }
}

export function startAntiSleepKeepAlive(): void {
  if (process.env.DISABLE_KEEP_ALIVE === 'true' || keepAliveInterval) return;

  // Ping every 9 minutes (safely below Render's 15-minute idle sleep threshold)
  keepAliveInterval = setInterval(() => {
    if (!learnedExternalOrigin) return;
    fetch(`${learnedExternalOrigin}/api/health`, {
      headers: { 'User-Agent': 'NexusSTB-KeepAlive/2.1' },
    })
      .then(() => {
        lastKeepAlivePingAt = new Date().toISOString();
      })
      .catch(() => {});
  }, 9 * 60 * 1000);

  keepAliveInterval.unref?.();
}

export function getKeepAliveStatus() {
  return {
    enabled: process.env.DISABLE_KEEP_ALIVE !== 'true',
    targetOrigin: learnedExternalOrigin || null,
    lastPingAt: lastKeepAlivePingAt,
  };
}
