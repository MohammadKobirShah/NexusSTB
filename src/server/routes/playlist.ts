import express, { Router, type Request, type Response } from 'express';
import { URL } from 'node:url';
import { getPublicBaseUrl, MAG_USER_AGENT } from '../config.js';
import { extractViewerPublicIp } from '../clientIpHelper.js';
import {
  SESSION_COOKIE_NAME,
  getPortalById,
  loadChannelsForPortal,
  loadUserAccount,
  resolveEffectiveProxyUrl,
  resolveEffectiveViewerIp,
  updatePortalToken,
  validateSession,
  type ChannelItem,
  type PortalConfig,
} from '../storage.js';
import { StalkerClient } from '../stalkerClient.js';
import {
  decodeProxyTarget,
  decodeUrlSafeXor,
  encodeProxyTarget,
  getStreamHeaders,
  isSafeStreamTarget,
  proxyBinarySegment,
  proxyDashManifest,
  proxyKeyResource,
  proxySubManifest,
  smartProxyLiveStream,
} from '../streamProxy.js';
import { requireAuth } from './auth.js';
import { httpFetchBuffer } from '../httpHelper.js';
import { asyncHandler } from '../asyncHandler.js';
import {
  isAdultChannel,
  sortChannelsByLanguagePriority,
} from '../contentClassifier.js';
import { ensurePortalChannelsLoaded } from '../persistenceVault.js';
import {
  formatKodiPropsForM3u,
  splitKodiPipeUrl,
  type ChannelDrmConfig,
} from '../drmHelper.js';

// Short-lived stream link cache (25s) so channel zapping, hover prefetch & Kodi double-requests resolve in 0ms
const resolvedLinkCache = new Map<
  string,
  { url: string; headers?: Record<string, string>; expiresAt: number }
>();

// Small LRU logo cache (max 250 logos)
const logoCache = new Map<
  string,
  { contentType: string; buffer: Buffer; expiresAt: number }
>();

async function resolveChannelStreamUrl(
  portal: PortalConfig,
  channelId: string,
  req?: Request
): Promise<{
  url: string;
  channel?: ChannelItem;
  streamHeaders?: Record<string, string>;
  error?: string;
}> {
  const store = await ensurePortalChannelsLoaded(portal);
  if (!store || store.channels.length === 0) {
    return { url: '', error: 'No channels synced for this portal.' };
  }

  const channel = store.channels.find((c) => c.id === channelId);
  if (!channel || !channel.cmd) {
    return { url: '', error: 'Channel not found.' };
  }

  const effectivePortalProxy = resolveEffectiveProxyUrl(portal, 'portal');
  const viewerIp = resolveEffectiveViewerIp(req, effectivePortalProxy);
  const cacheKey = `${portal.id}:${channelId}:${viewerIp || 'server'}`;
  const cached = resolvedLinkCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      url: cached.url,
      channel,
      streamHeaders: cached.headers || channel.streamHeaders,
    };
  }

  if (portal.type === 'm3u') {
    const split = splitKodiPipeUrl(channel.cmd);
    const mergedHeaders = { ...(channel.streamHeaders || {}), ...split.headers };
    const finalHeaders =
      Object.keys(mergedHeaders).length > 0 ? mergedHeaders : undefined;
    return { url: split.url, channel, streamHeaders: finalHeaders };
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

  let rawStreamUrl = await client.createLink(channel.cmd);

  const newToken = client.getToken();
  if (newToken && newToken !== portal.token) {
    updatePortalToken(portal.id, newToken, client.getRandom());
  }

  if (!rawStreamUrl) {
    return { url: '', error: 'Could not resolve stream URL from Stalker portal.' };
  }

  const split = splitKodiPipeUrl(rawStreamUrl);
  const mergedHeaders = { ...(channel.streamHeaders || {}), ...split.headers };
  const finalHeaders =
    Object.keys(mergedHeaders).length > 0 ? mergedHeaders : undefined;

  resolvedLinkCache.set(cacheKey, {
    url: split.url,
    headers: finalHeaders,
    expiresAt: Date.now() + 25_000,
  });

  return { url: split.url, channel, streamHeaders: finalHeaders };
}

function escapeM3uAttr(val: string): string {
  return val.replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim();
}

export function inferStreamKind(
  url: string,
  drm?: ChannelDrmConfig,
  manifestType?: 'mpd' | 'hls' | 'ism'
): 'dash' | 'hls' | 'mpegts' | 'mp4' {
  const effectiveManifest = drm?.manifestType || manifestType;
  if (effectiveManifest === 'mpd' || effectiveManifest === 'ism') return 'dash';
  if (effectiveManifest === 'hls') return 'hls';

  const lowerFull = url.toLowerCase();
  const lowerPath = lowerFull.split('?')[0];
  if (
    lowerPath.endsWith('.mpd') ||
    /\/mpd(?:\/|$)/.test(lowerPath) ||
    lowerFull.includes('.mpd?') ||
    lowerFull.includes('manifest=mpd') ||
    lowerFull.includes('format=mpd')
  ) {
    return 'dash';
  }
  if (
    lowerPath.endsWith('.m3u8') ||
    lowerPath.endsWith('.m3u') ||
    lowerFull.includes('m3u8')
  ) {
    return 'hls';
  }
  if (lowerPath.endsWith('.mp4') || lowerPath.endsWith('.webm')) {
    return 'mp4';
  }
  return 'mpegts';
}

export async function handlePlaylistAndProxy(req: Request, res: Response): Promise<void> {
  const user = loadUserAccount();
  if (!user || !user.xor_key) {
    res
      .status(503)
      .type('text/plain')
      .send('NexusSTB is not initialized yet. Visit the web dashboard to complete setup.');
    return;
  }

  const baseUrl = getPublicBaseUrl(req);
  const scriptPath = req.path.endsWith('.php') ? '/playlist.php' : '/playlist.m3u';
  const selfEndpoint = `${baseUrl}${scriptPath}`;

  // 1. Proxy Segment (?segment=ENC) — protected by installation-unique 64-char XOR key
  if (typeof req.query.segment === 'string' && req.query.segment) {
    const desc = decodeProxyTarget(req.query.segment, user.xor_key);
    if (!desc) {
      res.status(400).send('Invalid encrypted segment token');
      return;
    }
    await proxyBinarySegment(desc.url, req, res, 'video/mp2t', desc.headers, desc.proxyUrl);
    return;
  }

  // 2. Proxy AES-128 / Sample-AES Key (?key=ENC)
  if (typeof req.query.key === 'string' && req.query.key) {
    const desc = decodeProxyTarget(req.query.key, user.xor_key);
    if (!desc) {
      res.status(400).send('Invalid encrypted key token');
      return;
    }
    await proxyKeyResource(desc.url, res, desc.headers, desc.proxyUrl, req);
    return;
  }

  // 3. Proxy HLS Sub-Manifest (?chunks=ENC)
  if (typeof req.query.chunks === 'string' && req.query.chunks) {
    const desc = decodeProxyTarget(req.query.chunks, user.xor_key);
    if (!desc) {
      res.status(400).send('Invalid encrypted chunk token');
      return;
    }
    await proxySubManifest(
      desc.url,
      selfEndpoint,
      user.xor_key,
      req,
      res,
      desc.headers,
      desc.proxyUrl
    );
    return;
  }

  // 4. Proxy MPEG-DASH MPD Manifest (?mpd=ENC)
  if (typeof req.query.mpd === 'string' && req.query.mpd) {
    const desc = decodeProxyTarget(req.query.mpd, user.xor_key);
    if (!desc) {
      res.status(400).send('Invalid encrypted MPD token');
      return;
    }
    await proxyDashManifest(
      desc.url,
      selfEndpoint,
      user.xor_key,
      req,
      res,
      desc.headers,
      desc.proxyUrl
    );
    return;
  }

  // Check optional Playlist Access Token (allow authenticated Web STB sessions automatically)
  if (user.playlistTokenEnabled) {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const hasValidSession = validateSession(sid, false).valid;
    const providedToken = typeof req.query.token === 'string' ? req.query.token : '';
    if (!hasValidSession && providedToken !== user.playlistToken) {
      res
        .status(403)
        .type('text/plain; charset=utf-8')
        .send('# ERROR: Invalid or missing playlist access token.\n');
      return;
    }
  }

  // 5. Resolve & Stream Channel (?id=CHANNEL_ID)
  if (typeof req.query.id === 'string') {
    const channelId = req.query.id.trim();
    if (!channelId) {
      res.status(400).send('Missing channel ID');
      return;
    }

    const portalIdParam = typeof req.query.portal === 'string' ? req.query.portal : undefined;
    const portal = getPortalById(portalIdParam);
    if (!portal) {
      res.status(503).send('No active portal configured');
      return;
    }

    if (user.adultFilterEnabled) {
      const chStore = loadChannelsForPortal(portal.id);
      const chObj = chStore?.channels.find((c) => c.id === channelId);
      if (chObj && isAdultChannel(chObj)) {
        res.status(403).type('text/plain').send('Blocked by Parental Control / Adult Filter');
        return;
      }
    }

    const resolved = await resolveChannelStreamUrl(portal, channelId, req);
    if (!resolved.url) {
      res.status(502).send(resolved.error || 'Could not resolve stream URL');
      return;
    }

    const forceProxy = req.query.force_proxy === '1';
    const forceDirect = req.query.direct === '1' && !forceProxy;
    const effectiveStreamProxy = resolveEffectiveProxyUrl(portal, 'stream');
    const proxyEnabled =
      !forceDirect &&
      (forceProxy || user.stream_proxy === 'active' || Boolean(effectiveStreamProxy));

    if (proxyEnabled) {
      const kind = inferStreamKind(
        resolved.url,
        resolved.channel?.drm,
        resolved.channel?.manifestType
      );
      if (kind === 'dash') {
        await proxyDashManifest(
          resolved.url,
          selfEndpoint,
          user.xor_key,
          req,
          res,
          resolved.streamHeaders,
          effectiveStreamProxy || undefined
        );
        return;
      }
      if (kind === 'hls') {
        await proxySubManifest(
          resolved.url,
          selfEndpoint,
          user.xor_key,
          req,
          res,
          resolved.streamHeaders,
          effectiveStreamProxy || undefined
        );
        return;
      }
      await smartProxyLiveStream(
        resolved.url,
        selfEndpoint,
        user.xor_key,
        req,
        res,
        resolved.streamHeaders,
        effectiveStreamProxy || undefined
      );
      return;
    }

    res.redirect(302, resolved.url);
    return;
  }

  // 6. Generate Universal or Kodi-Compatible M3U8 Playlist
  const portalIdParam = typeof req.query.portal === 'string' ? req.query.portal : undefined;
  const portal = getPortalById(portalIdParam);
  if (!portal) {
    res
      .status(503)
      .type('text/plain; charset=utf-8')
      .send(`# ERROR: No portal configured.\n# Visit: ${baseUrl}\n`);
    return;
  }

  const store = await ensurePortalChannelsLoaded(portal);
  if (!store || store.channels.length === 0) {
    res
      .status(503)
      .type('text/plain; charset=utf-8')
      .send('# ERROR: No channels synced yet.\n# Visit the NexusSTB dashboard and sync channels first.\n');
    return;
  }

  const filterGroup = typeof req.query.group === 'string' ? req.query.group.trim() : '';
  const onlyFavorites = req.query.fav === '1';
  const kodiMode =
    (typeof req.query.format === 'string' && req.query.format.toLowerCase() === 'kodi') ||
    req.query.kodi === '1';
  const favSet = new Set(user.favorites[portal.id] || []);

  const baseFiltered = store.channels.filter((ch) => {
    if (!ch.cmd || !ch.id) return false;
    if (user.adultFilterEnabled && isAdultChannel(ch)) return false;
    if (onlyFavorites && !favSet.has(ch.id)) return false;
    if (filterGroup && ch.genre_name.toLowerCase() !== filterGroup.toLowerCase()) return false;
    return true;
  });

  const filteredChannels = sortChannelsByLanguagePriority(
    baseFiltered,
    user.primaryLanguage || 'bangla',
    user.secondaryLanguage || 'hindi'
  );

  const safeFilename =
    (portal.name.replace(/[^a-z0-9_-]/gi, '_') || 'NexusSTB') +
    (kodiMode ? '_Kodi' : '');
  if (req.query.dl === '1') {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}.m3u"`);
  } else {
    res.setHeader('Content-Type', 'application/x-mpegurl; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${safeFilename}.m3u"`);
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Access-Control-Allow-Origin', '*');

  const directMode = req.query.direct === '1';
  const proxyOn = !directMode && user.stream_proxy === 'active';
  const lines: string[] = [
    kodiMode ? '#EXTM3U catchup="default"' : '#EXTM3U',
    '#',
    '#  ███╗░░██╗███████╗██╗░░██╗██╗░░░██╗░██████╗░██████╗████████╗██████╗░',
    '#  ████╗░██║██╔════╝╚██╗██╔╝██║░░░██║██╔════╝██╔════╝╚══██╔══╝██╔══██╗',
    '#  ██╔██╗██║█████╗░░░╚███╔╝░██║░░░██║╚█████╗░╚█████╗░░░░██║░░░██████╦╝',
    '#  ██║╚████║██╔══╝░░░██╔██╗░██║░░░██║░╚═══██╗░╚═══██╗░░░██║░░░██╔══██╗',
    '#  ██║░╚███║███████╗██╔╝╚██╗╚██████╔╝██████╔╝██████╔╝░░░██║░░░██████╦╝',
    '#  ╚═╝░░╚══╝╚══════╝╚═╝░░╚═╝░╚═════╝░╚═════╝░╚═════╝░░░░╚═╝░░░╚═════╝░',
    '#',
    '#  NexusSTB — Stalker Portal Manager, Kodi PVR & Universal DRM Suite',
    `#  Portal   : ${portal.name}`,
    `#  Profile  : ${kodiMode ? 'Kodi PVR + InputStream Adaptive / FFmpegDirect' : 'Universal M3U8 (TiviMate / OTT / VLC / Kodi)'}`,
    `#  Channels : ${filteredChannels.length}`,
    `#  Proxy    : ${directMode ? 'DIRECT USER-IP (302 Ultra-Low-Latency Redirect)' : proxyOn ? 'ON (XOR Encrypted + DRM/DASH Relay)' : 'OFF (302 Direct)'}`,
    `#  Synced   : ${store.fetched_at}`,
    `#  Generated: ${new Date().toISOString()}`,
    '#',
    '',
  ];

  for (const ch of filteredChannels) {
    const params = new URLSearchParams({ id: ch.id, portal: portal.id });
    if (directMode) {
      params.set('direct', '1');
    }
    if (user.playlistTokenEnabled && user.playlistToken) {
      params.set('token', user.playlistToken);
    }
    const streamLink = `${selfEndpoint}?${params.toString()}`;
    const logoUrl = ch.logo
      ? `${baseUrl}/api/logo?portal=${encodeURIComponent(portal.id)}&ch=${encodeURIComponent(ch.id)}`
      : '';

    let proxiedLicenseEndpoint: string | undefined;
    const portalStreamProxy = resolveEffectiveProxyUrl(portal, 'stream');
    if ((proxyOn || Boolean(portalStreamProxy)) && ch.drm?.licenseUrl) {
      const encLic = encodeURIComponent(
        encodeProxyTarget(
          ch.drm.licenseUrl,
          user.xor_key,
          ch.drm.licenseHeaders,
          undefined,
          portalStreamProxy || undefined
        )
      );
      proxiedLicenseEndpoint = `${baseUrl}/api/drm/license?lic=${encLic}`;
    }

    lines.push(
      `#EXTINF:-1 tvg-id="${escapeM3uAttr(ch.id)}" tvg-name="${escapeM3uAttr(ch.name)}" tvg-logo="${escapeM3uAttr(logoUrl)}" group-title="${escapeM3uAttr(ch.genre_name || 'General')}" tvg-chno="${Number(ch.number) || 0}",${ch.name}`
    );

    const propLines = formatKodiPropsForM3u({
      drm: ch.drm,
      manifestType: ch.manifestType,
      streamHeaders: ch.streamHeaders,
      streamUrl: ch.cmd,
      kodiMode,
      proxiedLicenseEndpoint,
    });
    for (const pLine of propLines) {
      lines.push(pLine);
    }

    lines.push(streamLink);
  }

  res.send(lines.join('\n') + '\n');
}

export function createPlayerApiRouter(): Router {
  const router = Router();

  // MPEG-DASH (.mpd) Relative Segment & Init Map Proxy (/api/dash/:token/*)
  router.get(
    '/dash/:token/*',
    asyncHandler(async (req, res) => {
      const user = loadUserAccount();
      if (!user?.xor_key) {
        res.status(503).end();
        return;
      }

      const desc = decodeUrlSafeXor(req.params.token, user.xor_key);
      if (!desc || !desc.url) {
        res.status(400).send('Invalid DASH segment token');
        return;
      }

      const wildcardPath = (req.params as unknown as Record<string, string>)[0] || '';
      if (wildcardPath.includes('..')) {
        res.status(400).send('Invalid segment path');
        return;
      }

      const qIdx = req.originalUrl.indexOf('?');
      let rawQuery = qIdx >= 0 ? req.originalUrl.slice(qIdx) : '';
      if (!rawQuery && desc.defaultQuery) {
        rawQuery = `?${desc.defaultQuery}`;
      }

      let resolvedSegUrl: string;
      try {
        resolvedSegUrl = new URL(wildcardPath + rawQuery, desc.url).toString();
      } catch {
        res.status(400).send('Malformed DASH segment URL');
        return;
      }

      await proxyBinarySegment(
        resolvedSegUrl,
        req,
        res,
        'video/iso.segment',
        desc.headers,
        desc.proxyUrl
      );
    })
  );

  // Universal DRM License Proxy (Widevine, PlayReady, FairPlay & Remote ClearKey)
  router.options('/drm/license', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Expose-Headers', '*');
    res.status(204).end();
  });

  router.all(
    '/drm/license',
    express.raw({ type: () => true, limit: '4mb' }),
    asyncHandler(async (req, res) => {
      const user = loadUserAccount();
      if (!user?.xor_key) {
        res.status(503).send('Server uninitialized');
        return;
      }

      const licToken = typeof req.query.lic === 'string' ? req.query.lic : '';
      if (!licToken) {
        res.status(400).send('Missing license token');
        return;
      }

      const desc = decodeProxyTarget(licToken, user.xor_key);
      if (!desc || !isSafeStreamTarget(desc.url)) {
        res.status(400).send('Blocked or invalid DRM license URL');
        return;
      }

      const method = req.method === 'POST' ? 'POST' : 'GET';
      const bodyBuf =
        method === 'POST' && Buffer.isBuffer(req.body)
          ? req.body
          : method === 'POST' && typeof req.body === 'string'
            ? Buffer.from(req.body, 'binary')
            : undefined;

      const explicitCt =
        desc.headers?.['Content-Type'] || desc.headers?.['content-type'];
      const incomingCt = String(req.headers['content-type'] || '').toLowerCase();

      const forwardHeaders: Record<string, string> = {
        ...getStreamHeaders(desc.headers),
      };

      if (explicitCt) {
        forwardHeaders['Content-Type'] = explicitCt;
      } else if (incomingCt.includes('xml') || incomingCt.includes('json')) {
        // Preserve PlayReady SOAP XML & ClearKey EME JSON Content-Types
        forwardHeaders['Content-Type'] = String(req.headers['content-type']);
      } else if (method === 'POST') {
        // Normalize Shaka's default Widevine `application/x-www-form-urlencoded` header
        // to `application/octet-stream` so upstream license servers (e.g. JioTV-Go /live/key/:id)
        // never misparse raw Widevine protobuf bytes as URL-encoded form fields!
        forwardHeaders['Content-Type'] = 'application/octet-stream';
      }

      const upstream = await httpFetchBuffer(desc.url, {
        method,
        body: bodyBuf,
        headers: forwardHeaders,
        timeoutMs: 15_000,
        proxyUrl: desc.proxyUrl,
        clientIp: resolveEffectiveViewerIp(req, desc.proxyUrl) || undefined,
      });

      if (upstream.statusCode === 0 || upstream.statusCode >= 500) {
        res.status(502).send('DRM license server unreachable');
        return;
      }

      res.status(upstream.statusCode);
      res.setHeader(
        'Content-Type',
        String(upstream.headers['content-type'] || 'application/octet-stream')
      );
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', '*');
      res.send(upstream.buffer);
    })
  );

  // Public-safe Channel Logo Proxy (handles HTTP Stalker logos on HTTPS pages)
  router.get(
    '/logo',
    asyncHandler(async (req, res) => {
      const portalId = typeof req.query.portal === 'string' ? req.query.portal : '';
      const chId = typeof req.query.ch === 'string' ? req.query.ch : '';
      if (!portalId || !chId) {
        res.status(400).end();
        return;
      }

      const cacheKey = `${portalId}:${chId}`;
      const cached = logoCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.send(cached.buffer);
        return;
      }

      const store = loadChannelsForPortal(portalId);
      const ch = store?.channels.find((c) => c.id === chId);
      if (!ch?.logo || !isSafeStreamTarget(ch.logo)) {
        res.status(404).end();
        return;
      }

      const portalObj = getPortalById(portalId);
      const logoProxyUrl = resolveEffectiveProxyUrl(portalObj, 'portal');
      const fetched = await httpFetchBuffer(ch.logo, {
        headers: { 'User-Agent': MAG_USER_AGENT },
        timeoutMs: 8_000,
        proxyUrl: logoProxyUrl || undefined,
        clientIp: resolveEffectiveViewerIp(req, logoProxyUrl) || undefined,
      });

      const contentType = String(fetched.headers['content-type'] || 'image/png');
      if (
        fetched.statusCode !== 200 ||
        fetched.buffer.length === 0 ||
        contentType.toLowerCase().includes('text/html')
      ) {
        res.status(404).end();
        return;
      }
      if (logoCache.size >= 250) {
        const oldestKey = logoCache.keys().next().value;
        if (oldestKey) logoCache.delete(oldestKey);
      }
      logoCache.set(cacheKey, {
        contentType,
        buffer: fetched.buffer,
        expiresAt: Date.now() + 30 * 60_000,
      });

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(fetched.buffer);
    })
  );

  // Protected Web STB Player Stream Resolver (returns stream + DRM + header proxy hints)
  router.get(
    '/player/resolve/:portalId/:channelId',
    requireAuth,
    asyncHandler(async (req, res) => {
      const portal = getPortalById(req.params.portalId);
      if (!portal) {
        res.status(404).json({ error: 'Portal not found.' });
        return;
      }

      const channelId = String(req.params.channelId || '');
      const user = loadUserAccount();

      if (user?.adultFilterEnabled) {
        const chStore = loadChannelsForPortal(portal.id);
        const chObj = chStore?.channels.find((c) => c.id === channelId);
        if (chObj && isAdultChannel(chObj)) {
          res.status(403).json({
            success: false,
            error: 'Blocked by Parental Control (18+ Adult Filter is active).',
          });
          return;
        }
      }

      const resolved = await resolveChannelStreamUrl(portal, channelId, req);
      if (!resolved.url) {
        res.status(502).json({
          success: false,
          error: resolved.error || 'Could not resolve stream URL from portal.',
        });
        return;
      }

      const drm = resolved.channel?.drm;
      const effectiveStreamProxy = resolveEffectiveProxyUrl(portal, 'stream');
      const proxyEnabled =
        user?.stream_proxy === 'active' || Boolean(effectiveStreamProxy);
      const isDirectHttps = /^https:\/\//i.test(resolved.url);
      const streamKind = inferStreamKind(
        resolved.url,
        drm,
        resolved.channel?.manifestType
      );
      const requiresHeaderProxy =
        Boolean(
          resolved.streamHeaders && Object.keys(resolved.streamHeaders).length > 0
        ) || Boolean(effectiveStreamProxy);
      const useClientIpLowLatency = user?.useClientIpLowLatency !== false;
      const preferDirectUserIp = Boolean(
        useClientIpLowLatency && !portal.isDemo && !requiresHeaderProxy
      );
      const detectedClientIp = extractViewerPublicIp(req) || null;

      let clientDrm:
        | (ChannelDrmConfig & { proxiedLicenseUrl?: string })
        | undefined;
      if (drm) {
        let proxiedLicenseUrl: string | undefined;
        if (drm.licenseUrl && user?.xor_key) {
          const encLic = encodeURIComponent(
            encodeProxyTarget(
              drm.licenseUrl,
              user.xor_key,
              drm.licenseHeaders,
              undefined,
              effectiveStreamProxy || undefined
            )
          );
          proxiedLicenseUrl = `/api/drm/license?lic=${encLic}`;
        }
        clientDrm = {
          ...drm,
          proxiedLicenseUrl,
        };
      }

      // Relative URL so browser always uses its current origin/preview host
      const proxyStreamUrl = `/playlist.m3u?id=${encodeURIComponent(channelId)}&portal=${encodeURIComponent(portal.id)}&force_proxy=1`;

      res.json({
        success: true,
        portalId: portal.id,
        channelId,
        isDemo: Boolean(portal.isDemo),
        proxyEnabled,
        useClientIpLowLatency,
        preferDirectUserIp,
        detectedClientIp,
        requiresHeaderProxy,
        proxyStreamUrl,
        directStreamUrl: resolved.url,
        isDirectHttps,
        streamKind,
        drm: clientDrm,
      });
    })
  );

  return router;
}
