import { Router, type Request } from 'express';
import crypto from 'node:crypto';
import {
  requireAuth,
  requireViewerAccess,
  type ResolvedViewerAccess,
} from './auth.js';
import {
  type PortalConfig,
  clearAllPortals,
  deletePortal,
  getAllowedPortalIdsForViewer,
  getPortalById,
  loadChannelsForPortal,
  loadPortalsState,
  loadUserAccount,
  resolveEffectiveProxyUrl,
  resolveEffectiveViewerIp,
  sanitizePortalsStateForClient,
  sanitizePortalsStateForViewer,
  saveChannelsForPortal,
  savePortalsState,
  updatePortalToken,
  upsertPortal,
} from '../storage.js';
import {
  validateProxyUrl,
  type PortalProxyMode,
} from '../proxyAgent.js';
import {
  buildSortedGenreSummaries,
  detectChannelLanguage,
  isAdultChannel,
  sortChannelsByLanguagePriority,
} from '../contentClassifier.js';
import {
  ensurePortalChannelsLoaded,
  scheduleCloudVaultSync,
} from '../persistenceVault.js';
import {
  computeStalkerDeviceInfo,
  sanitizeDeviceField,
  sanitizeMacAddress,
  sanitizeStalkerPortalUrl,
  type DeviceExtras,
} from '../crypto.js';
import { StalkerClient, type EpgEntry } from '../stalkerClient.js';
import { DEMO_PORTAL_MAC, DEMO_PORTAL_URL } from '../demoPortal.js';
import { parseM3uPlaylist } from '../m3uParser.js';
import { httpFetchBuffer } from '../httpHelper.js';
import { asyncHandler } from '../asyncHandler.js';
import { encodeProxyTarget } from '../streamProxy.js';

const epgCache = new Map<string, { expiresAt: number; data: EpgEntry[] }>();

export function createPortalsRouter(): Router {
  const router = Router();

  router.get('/', requireViewerAccess, (req, res) => {
    const access = (req as Request & { viewerAccess?: ResolvedViewerAccess }).viewerAccess;
    const state = loadPortalsState();
    if (access?.role === 'admin') {
      res.json(sanitizePortalsStateForClient(state));
      return;
    }
    res.json(sanitizePortalsStateForViewer(state, access!.user!, access?.client));
  });

  router.post('/compute-device', requireAuth, (req, res) => {
    const mac = sanitizeMacAddress(String(req.body?.mac || ''));
    const model = String(req.body?.model || 'MAG250').trim();
    const extras: DeviceExtras = req.body?.extras || {};
    if (!mac) {
      res.status(400).json({ error: 'MAC address required' });
      return;
    }
    res.json({
      device: computeStalkerDeviceInfo(mac, model, extras),
    });
  });

  // Connect & Auto-Sync Stalker Portal
  router.post(
    '/connect',
    requireAuth,
    asyncHandler(async (req, res) => {
      const existingId = String(req.body?.id || '').trim();
      const rawName = String(req.body?.name || '').trim();
      const url = sanitizeStalkerPortalUrl(String(req.body?.url || ''));
      const mac = sanitizeMacAddress(String(req.body?.mac || ''));
      const model = String(req.body?.model || 'MAG250').trim().toUpperCase();
      const extras: DeviceExtras = {
        sn_cut: sanitizeDeviceField(req.body?.sn_cut || req.body?.sn),
        device_id: sanitizeDeviceField(req.body?.device_id),
        device_id2: sanitizeDeviceField(req.body?.device_id2),
        signature: sanitizeDeviceField(req.body?.signature),
      };

      let name = rawName;
      if (!name && url) {
        try {
          name = new URL(url).hostname;
        } catch {
          name = 'Stalker Portal';
        }
      }

      if (!url || !mac) {
        res.status(400).json({ error: 'Portal URL and MAC Address are required.' });
        return;
      }

      const macRegex = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/;
      if (!macRegex.test(mac)) {
        res.status(400).json({ error: 'Invalid MAC address format. Expected 00:1A:79:XX:XX:XX.' });
        return;
      }

      const rawProxyUrl = String(req.body?.proxyUrl || '').trim();
      const rawProxyMode = String(req.body?.proxyMode || '').trim();
      let proxyMode: PortalProxyMode =
        rawProxyMode === 'custom' || rawProxyMode === 'direct' ? rawProxyMode : 'inherit';
      let normalizedProxyUrl = '';

      if (rawProxyUrl) {
        const proxyCheck = validateProxyUrl(rawProxyUrl);
        if (!proxyCheck.valid) {
          res.status(400).json({ error: proxyCheck.error || 'Invalid portal proxy URL.' });
          return;
        }
        normalizedProxyUrl = proxyCheck.normalized;
        if (proxyMode === 'inherit' && normalizedProxyUrl) {
          proxyMode = 'custom';
        }
      } else if (proxyMode === 'custom') {
        proxyMode = 'inherit';
      }

      const isDemo = url.includes('/demo-stalker/');
      const effectivePortalProxy = resolveEffectiveProxyUrl(
        { isDemo, proxyMode, proxyUrl: normalizedProxyUrl },
        'portal'
      );
      const viewerIp = resolveEffectiveViewerIp(req, effectivePortalProxy);

      const client = new StalkerClient(
        url,
        mac,
        model,
        extras,
        '',
        '',
        '',
        '',
        effectivePortalProxy,
        'mag',
        viewerIp
      );
      const conn = await client.connect();

      if (!conn.success || !conn.device || !conn.profile) {
        res.status(400).json({
          success: false,
          error: conn.error || 'Stalker handshake failed. Check URL and MAC address.',
          raw: conn.raw || '',
          firewallBlocked: Boolean(conn.firewallBlocked),
        });
        return;
      }

      const portalId = existingId || 'portal_' + crypto.randomBytes(5).toString('hex');
      const portal: PortalConfig = {
        id: portalId,
        type: 'stalker',
        isDemo,
        name,
        url,
        mac,
        model,
        token: conn.token || '',
        random: conn.random || '',
        server_url: conn.server_url || client.getServerUrl(),
        portal_base: conn.portal_base || client.getPortalBase(),
        uaProfile: conn.ua_profile || client.getUaProfile(),
        device: conn.device,
        extras,
        proxyMode,
        proxyUrl: normalizedProxyUrl || undefined,
        profile: conn.profile,
        channelCount: 0,
        lastSyncedAt: null,
        saved_at: conn.saved_at || new Date().toISOString(),
      };

      upsertPortal(portal, true);

      // Immediately sync channels (without failing login if a huge 30k+ channel portal times out once)
      let channels: Awaited<ReturnType<typeof client.getChannels>> = [];
      let syncWarning: string | null = null;
      try {
        channels = await client.getChannels();
        if (channels.length > 0) {
          saveChannelsForPortal(portalId, channels);
        } else {
          syncWarning =
            'Handshake & profile verified, but automatic channel sync returned 0 channels. Try manual resync.';
        }
      } catch {
        syncWarning =
          'Portal login succeeded! Initial channel list sync timed out — click Resync to finish loading channels.';
      }
      scheduleCloudVaultSync();

      const updatedState = sanitizePortalsStateForClient(loadPortalsState());
      res.json({
        success: true,
        portalId,
        syncedCount: channels.length,
        syncWarning,
        state: updatedState,
      });
    })
  );

  // 1-Click Connect Built-in Demo STB Portal
  router.post(
    '/demo',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const state = loadPortalsState();
      const existingDemo = state.portals.find((p) => p.isDemo);
      const portalId = existingDemo?.id || 'portal_demo_stb';

      const client = new StalkerClient(DEMO_PORTAL_URL, DEMO_PORTAL_MAC, 'MAG254');
      const conn = await client.connect();

      if (!conn.success || !conn.device || !conn.profile) {
        res.status(500).json({
          error: conn.error || 'Demo portal initialization failed.',
        });
        return;
      }

      const portal: PortalConfig = {
        id: portalId,
        type: 'stalker',
        isDemo: true,
        name: 'Nexus Demo STB Bouquet',
        url: DEMO_PORTAL_URL,
        mac: DEMO_PORTAL_MAC,
        model: 'MAG254',
        token: conn.token || '',
        random: conn.random || '',
        server_url: conn.server_url || client.getServerUrl(),
        portal_base: conn.portal_base || client.getPortalBase(),
        device: conn.device,
        profile: conn.profile,
        channelCount: 0,
        lastSyncedAt: null,
        saved_at: new Date().toISOString(),
      };

      upsertPortal(portal, true);
      const channels = await client.getChannels();
      saveChannelsForPortal(portalId, channels);
      scheduleCloudVaultSync();

      res.json({
        success: true,
        portalId,
        syncedCount: channels.length,
        state: sanitizePortalsStateForClient(loadPortalsState()),
      });
    })
  );

  // Import External M3U Playlist (URL or raw text)
  router.post(
    '/import-m3u',
    requireAuth,
    asyncHandler(async (req, res) => {
      const name = String(req.body?.name || '').trim();
      const m3uUrl = String(req.body?.url || '').trim();
      const rawContent = String(req.body?.content || '').trim();
      const rawProxyUrl = String(req.body?.proxyUrl || '').trim();
      const rawProxyMode = String(req.body?.proxyMode || '').trim();
      let proxyMode: PortalProxyMode =
        rawProxyMode === 'custom' || rawProxyMode === 'direct' ? rawProxyMode : 'inherit';
      let normalizedProxyUrl = '';

      if (rawProxyUrl) {
        const proxyCheck = validateProxyUrl(rawProxyUrl);
        if (!proxyCheck.valid) {
          res.status(400).json({ error: proxyCheck.error || 'Invalid M3U proxy URL.' });
          return;
        }
        normalizedProxyUrl = proxyCheck.normalized;
        if (proxyMode === 'inherit' && normalizedProxyUrl) {
          proxyMode = 'custom';
        }
      } else if (proxyMode === 'custom') {
        proxyMode = 'inherit';
      }

      if (!name || (!m3uUrl && !rawContent)) {
        res
          .status(400)
          .json({ error: 'Playlist name and either M3U URL or M3U content are required.' });
        return;
      }

      const effectiveM3uProxy = resolveEffectiveProxyUrl(
        { proxyMode, proxyUrl: normalizedProxyUrl },
        'portal'
      );

      let playlistText = rawContent;
      let effectiveBaseUrl = m3uUrl || undefined;
      if (!playlistText && m3uUrl) {
        const viewerIp = resolveEffectiveViewerIp(req, effectiveM3uProxy);
        const fetched = await httpFetchBuffer(m3uUrl, {
          timeoutMs: 25_000,
          proxyUrl: effectiveM3uProxy || undefined,
          clientIp: viewerIp || undefined,
        });
        if (fetched.statusCode !== 200 || !fetched.body) {
          res.status(400).json({
            error: fetched.error || `Failed to download M3U playlist (HTTP ${fetched.statusCode}).`,
          });
          return;
        }
        playlistText = fetched.body;
        effectiveBaseUrl = fetched.finalUrl || m3uUrl;
      }

      const channels = parseM3uPlaylist(playlistText, effectiveBaseUrl);
      if (channels.length === 0) {
        res.status(400).json({ error: 'No valid HTTP(S) stream entries found in M3U playlist.' });
        return;
      }

      const portalId = 'm3u_' + crypto.randomBytes(5).toString('hex');
      const portal: PortalConfig = {
        id: portalId,
        type: 'm3u',
        name,
        url: m3uUrl || 'local://uploaded.m3u',
        mac: 'M3U-PLAYLIST',
        model: 'M3U8',
        token: '',
        random: '',
        server_url: m3uUrl,
        portal_base: m3uUrl,
        device: computeStalkerDeviceInfo('00:1A:79:00:00:00', 'M3U8'),
        proxyMode,
        proxyUrl: normalizedProxyUrl || undefined,
        profile: {
          id: portalId,
          login: 'm3u_direct',
          name,
          expiry: null,
          tariff: 'Custom M3U Playlist',
          status: 'Active',
        },
        channelCount: channels.length,
        lastSyncedAt: new Date().toISOString(),
        saved_at: new Date().toISOString(),
      };

      upsertPortal(portal, true);
      saveChannelsForPortal(portalId, channels);
      scheduleCloudVaultSync();

      res.json({
        success: true,
        portalId,
        syncedCount: channels.length,
        state: sanitizePortalsStateForClient(loadPortalsState()),
      });
    })
  );

  // Activate Portal
  router.post('/:portalId/activate', requireAuth, (req, res) => {
    const portalId = String(req.params.portalId || '');
    const state = loadPortalsState();
    const found = state.portals.find((p) => p.id === portalId);
    if (!found) {
      res.status(404).json({ error: 'Portal not found.' });
      return;
    }
    state.activePortalId = portalId;
    savePortalsState(state);
    scheduleCloudVaultSync();
    res.json({ success: true, state: sanitizePortalsStateForClient(state) });
  });

  // Resync Channels for Portal
  router.post(
    '/:portalId/sync',
    requireAuth,
    asyncHandler(async (req, res) => {
      const portal = getPortalById(req.params.portalId);
      if (!portal) {
        res.status(404).json({ error: 'Portal not found.' });
        return;
      }

      const effectivePortalProxy = resolveEffectiveProxyUrl(portal, 'portal');
      const viewerIp = resolveEffectiveViewerIp(req, effectivePortalProxy);

      if (portal.type === 'm3u') {
        const clientPrefetched = String(req.body?.content || '').trim();
        if (clientPrefetched) {
          const channels = parseM3uPlaylist(
            clientPrefetched,
            portal.url.startsWith('http') ? portal.url : undefined
          );
          if (channels.length === 0) {
            res.status(400).json({ error: 'No valid stream entries found in playlist.' });
            return;
          }
          saveChannelsForPortal(portal.id, channels);
          res.json({
            success: true,
            count: channels.length,
            state: sanitizePortalsStateForClient(loadPortalsState()),
          });
          return;
        }
        if (!portal.url.startsWith('http')) {
          res.status(400).json({ error: 'Uploaded M3U file cannot be remotely resynced.' });
          return;
        }
        const fetched = await httpFetchBuffer(portal.url, {
          timeoutMs: 25_000,
          proxyUrl: effectivePortalProxy || undefined,
          clientIp: viewerIp || undefined,
        });
        if (fetched.statusCode !== 200 || !fetched.body) {
          res.status(400).json({ error: 'Failed to re-fetch M3U URL.' });
          return;
        }
        const channels = parseM3uPlaylist(fetched.body, fetched.finalUrl || portal.url);
        saveChannelsForPortal(portal.id, channels);
        res.json({
          success: true,
          count: channels.length,
          state: sanitizePortalsStateForClient(loadPortalsState()),
        });
        return;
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
        portal.uaProfile || 'mag',
        viewerIp
      );

      const channels = await client.getChannels();
      if (channels.length === 0) {
        res.status(400).json({
          success: false,
          error: 'No channels received from portal. Token may have expired or provider is unreachable.',
        });
        return;
      }

      const newToken = client.getToken();
      if (newToken && newToken !== portal.token) {
        updatePortalToken(portal.id, newToken, client.getRandom());
      }

      saveChannelsForPortal(portal.id, channels);
      res.json({
        success: true,
        count: channels.length,
        state: sanitizePortalsStateForClient(loadPortalsState()),
      });
    })
  );

  // Get Channels for Portal (Enforces Adult Filter, Bangla -> Hindi Priority & Lazy Wake-Up Sync!)
  router.get(
    '/:portalId/channels',
    requireViewerAccess,
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');

      const access = (req as Request & { viewerAccess?: ResolvedViewerAccess }).viewerAccess;
      const portal = getPortalById(req.params.portalId);
      if (!portal) {
        res.status(404).json({ error: 'Portal not found.' });
        return;
      }

      const user = access?.user || loadUserAccount();
      if (access && access.role !== 'admin' && user) {
        const allowedIds = getAllowedPortalIdsForViewer(
          user,
          loadPortalsState(),
          access.client
        );
        if (!allowedIds.includes(portal.id)) {
          res.status(403).json({ error: 'Access to this portal is not permitted.' });
          return;
        }
      }

      const isAdminViewer = access?.role === 'admin';
      const adultFilterOn = isAdminViewer
        ? Boolean(user ? user.adultFilterEnabled : true)
        : access?.role === 'client'
        ? !access.client?.allowAdult
        : Boolean(user ? user.publicServer.enforceAdultFilterOnPublic : true);

      const hideRawUrls =
        !isAdminViewer && Boolean(user?.publicServer.hideUpstreamUrlsFromClients);

      const primaryLang = user?.primaryLanguage || 'bangla';
      const secondaryLang = user?.secondaryLanguage || 'hindi';

      const store = await ensurePortalChannelsLoaded(portal);
      if (!store) {
        res.json({
          portalId: portal.id,
          portalType: portal.type,
          proxyEnabled: user?.stream_proxy === 'active',
          fetched_at: null,
          count: 0,
          adultBlockedCount: 0,
          genres: [],
          channels: [],
        });
        return;
      }

      let adultBlockedCount = 0;
      const enriched: Array<
        (typeof store.channels)[number] & {
          drm?: NonNullable<(typeof store.channels)[number]['drm']> & {
            proxiedLicenseUrl?: string;
          };
        }
      > = [];

      const effectiveStreamProxy = resolveEffectiveProxyUrl(portal, 'stream');

      for (const ch of store.channels) {
        const adult = isAdultChannel(ch);
        if (adult) {
          adultBlockedCount++;
          if (adultFilterOn) continue;
        }
        let clientDrm = ch.drm ? { ...ch.drm } : undefined;
        if (clientDrm?.licenseUrl && user?.xor_key) {
          const encLic = encodeURIComponent(
            encodeProxyTarget(
              clientDrm.licenseUrl,
              user.xor_key,
              clientDrm.licenseHeaders,
              undefined,
              effectiveStreamProxy || undefined
            )
          );
          clientDrm = {
            ...clientDrm,
            ...(hideRawUrls ? { licenseUrl: '' } : {}),
            proxiedLicenseUrl: `/api/drm/license?lic=${encLic}`,
          };
        }
        enriched.push({
          ...ch,
          ...(hideRawUrls ? { cmd: 'protected://stream' } : {}),
          ...(clientDrm ? { drm: clientDrm } : {}),
          censored: adult,
          lang: ch.lang && ch.lang !== 'other' ? ch.lang : detectChannelLanguage(ch),
        });
      }

      const sortedChannels = sortChannelsByLanguagePriority(
        enriched,
        primaryLang,
        secondaryLang
      );
      const sortedGenres = buildSortedGenreSummaries(
        sortedChannels,
        primaryLang,
        secondaryLang,
        !adultFilterOn
      );

      res.json({
        portalId: portal.id,
        portalType: portal.type,
        proxyEnabled: user?.stream_proxy === 'active',
        fetched_at: store.fetched_at,
        count: sortedChannels.length,
        adultBlockedCount,
        genres: sortedGenres,
        channels: sortedChannels,
      });
    })
  );

  // Get Short EPG for Channel (supports ?tz=Asia/Dhaka to localize time/timeTo to user's timezone)
  router.get(
    '/:portalId/epg/:channelId',
    requireViewerAccess,
    asyncHandler(async (req, res) => {
      const access = (req as Request & { viewerAccess?: ResolvedViewerAccess }).viewerAccess;
      const portal = getPortalById(req.params.portalId);
      if (!portal || portal.type !== 'stalker') {
        res.json({ epg: [] });
        return;
      }
      if (access && access.role !== 'admin' && access.user) {
        const allowedIds = getAllowedPortalIdsForViewer(
          access.user,
          loadPortalsState(),
          access.client
        );
        if (!allowedIds.includes(portal.id)) {
          res.status(403).json({ error: 'Access to this portal is not permitted.' });
          return;
        }
      }

      const rawTz = String(req.query.tz || req.headers['x-client-timezone'] || '').trim();
      let validTz: string | null = null;
      if (rawTz && rawTz.length <= 64 && /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/.test(rawTz)) {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: rawTz });
          validTz = rawTz;
        } catch {
          validTz = null;
        }
      }

      const localizeEpgEntries = (items: EpgEntry[]): EpgEntry[] => {
        if (!validTz) return items;
        const fmt = new Intl.DateTimeFormat('en-US', {
          timeZone: validTz,
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        });
        return items.map((entry) => ({
          ...entry,
          time:
            entry.startTimestamp > 0
              ? fmt.format(new Date(entry.startTimestamp * 1000))
              : entry.time,
          timeTo:
            entry.stopTimestamp > 0
              ? fmt.format(new Date(entry.stopTimestamp * 1000))
              : entry.timeTo,
        }));
      };

      const channelId = String(req.params.channelId || '');
      const cacheKey = `${portal.id}:${channelId}`;
      const cached = epgCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({ epg: localizeEpgEntries(cached.data), timeZone: validTz || 'UTC' });
        return;
      }

      const effectiveEpgProxy = resolveEffectiveProxyUrl(portal, 'portal');
      const client = new StalkerClient(
        portal.url,
        portal.mac,
        portal.model,
        portal.extras || {},
        portal.token,
        portal.server_url,
        portal.portal_base,
        portal.random,
        effectiveEpgProxy,
        portal.uaProfile || 'mag',
        resolveEffectiveViewerIp(req, effectiveEpgProxy)
      );
      const epg = await client.getShortEpg(channelId, 8);
      const newToken = client.getToken();
      if (newToken && newToken !== portal.token) {
        updatePortalToken(portal.id, newToken, client.getRandom());
      }

      epgCache.set(cacheKey, { expiresAt: Date.now() + 60_000, data: epg });
      res.json({ epg: localizeEpgEntries(epg), timeZone: validTz || 'UTC' });
    })
  );

  // Delete single portal
  router.delete('/:portalId', requireAuth, (req, res) => {
    const state = deletePortal(req.params.portalId);
    scheduleCloudVaultSync();
    res.json({ success: true, state: sanitizePortalsStateForClient(state) });
  });

  // Clear all portals
  router.delete('/', requireAuth, (_req, res) => {
    clearAllPortals();
    scheduleCloudVaultSync();
    res.json({
      success: true,
      state: { activePortalId: null, portals: [] },
    });
  });

  return router;
}
