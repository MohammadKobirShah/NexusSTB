import { Router, type Request, type Response } from 'express';
import { getPublicBaseUrl, MAG_USER_AGENT } from '../config.js';
import { xorDecode } from '../crypto.js';
import {
  SESSION_COOKIE_NAME,
  getPortalById,
  loadChannelsForPortal,
  loadUserAccount,
  updatePortalToken,
  validateSession,
  type PortalConfig,
} from '../storage.js';
import { StalkerClient } from '../stalkerClient.js';
import {
  isSafeStreamTarget,
  proxyBinarySegment,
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

// Short-lived stream link cache (20s) so double-requests from HLS players don't trigger 429
const resolvedLinkCache = new Map<string, { url: string; expiresAt: number }>();

// Small LRU logo cache (max 250 logos)
const logoCache = new Map<string, { contentType: string; buffer: Buffer; expiresAt: number }>();

async function resolveChannelStreamUrl(
  portal: PortalConfig,
  channelId: string
): Promise<{ url: string; error?: string }> {
  const cacheKey = `${portal.id}:${channelId}`;
  const cached = resolvedLinkCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { url: cached.url };
  }

  const store = await ensurePortalChannelsLoaded(portal);
  if (!store || store.channels.length === 0) {
    return { url: '', error: 'No channels synced for this portal.' };
  }

  const channel = store.channels.find((c) => c.id === channelId);
  if (!channel || !channel.cmd) {
    return { url: '', error: 'Channel not found.' };
  }

  if (portal.type === 'm3u') {
    return { url: channel.cmd };
  }

  const client = new StalkerClient(
    portal.url,
    portal.mac,
    portal.model,
    portal.extras || {},
    portal.token,
    portal.server_url,
    portal.portal_base
  );

  let streamUrl = await client.createLink(channel.cmd);

  if (!streamUrl) {
    // Token may have expired — perform fresh handshake + profile session init once
    const fresh = await client.handshake();
    if (fresh.success) {
      updatePortalToken(portal.id, fresh.token, fresh.random || '');
      await client.getProfile();
      streamUrl = await client.createLink(channel.cmd);
    }
  }

  if (!streamUrl) {
    return { url: '', error: 'Could not resolve stream URL from Stalker portal.' };
  }

  resolvedLinkCache.set(cacheKey, {
    url: streamUrl,
    expiresAt: Date.now() + 20_000,
  });

  return { url: streamUrl };
}

function escapeM3uAttr(val: string): string {
  return val.replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim();
}

function inferStreamKind(url: string): 'hls' | 'mpegts' | 'mp4' {
  const lower = url.toLowerCase().split('?')[0];
  if (lower.endsWith('.m3u8') || lower.endsWith('.m3u') || url.toLowerCase().includes('m3u8')) {
    return 'hls';
  }
  if (lower.endsWith('.mp4') || lower.endsWith('.webm')) {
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
    const decodedUrl = xorDecode(req.query.segment, user.xor_key);
    if (!decodedUrl) {
      res.status(400).send('Invalid encrypted segment token');
      return;
    }
    await proxyBinarySegment(decodedUrl, req, res, 'video/mp2t');
    return;
  }

  // 2. Proxy AES-128 / DRM Key (?key=ENC)
  if (typeof req.query.key === 'string' && req.query.key) {
    const decodedUrl = xorDecode(req.query.key, user.xor_key);
    if (!decodedUrl) {
      res.status(400).send('Invalid encrypted key token');
      return;
    }
    await proxyKeyResource(decodedUrl, res);
    return;
  }

  // 3. Proxy Sub-Manifest (?chunks=ENC)
  if (typeof req.query.chunks === 'string' && req.query.chunks) {
    const decodedUrl = xorDecode(req.query.chunks, user.xor_key);
    if (!decodedUrl) {
      res.status(400).send('Invalid encrypted chunk token');
      return;
    }
    await proxySubManifest(decodedUrl, selfEndpoint, user.xor_key, req, res);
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

  // 4. Resolve & Stream Channel (?id=CHANNEL_ID)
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

    const resolved = await resolveChannelStreamUrl(portal, channelId);
    if (!resolved.url) {
      res.status(502).send(resolved.error || 'Could not resolve stream URL');
      return;
    }

    const forceProxy = req.query.force_proxy === '1';
    const proxyEnabled = forceProxy || user.stream_proxy === 'active';

    if (proxyEnabled) {
      const lower = resolved.url.toLowerCase();
      if (lower.includes('.m3u8') || lower.includes('.m3u')) {
        await proxySubManifest(resolved.url, selfEndpoint, user.xor_key, req, res);
        return;
      }
      await smartProxyLiveStream(resolved.url, selfEndpoint, user.xor_key, req, res);
      return;
    }

    res.redirect(302, resolved.url);
    return;
  }

  // 5. Generate M3U8 Playlist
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

  const safeFilename = portal.name.replace(/[^a-z0-9_-]/gi, '_') || 'NexusSTB';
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

  const proxyOn = user.stream_proxy === 'active';
  const lines: string[] = [
    '#EXTM3U',
    '#',
    '#  ███╗░░██╗███████╗██╗░░██╗██╗░░░██╗░██████╗░██████╗████████╗██████╗░',
    '#  ████╗░██║██╔════╝╚██╗██╔╝██║░░░██║██╔════╝██╔════╝╚══██╔══╝██╔══██╗',
    '#  ██╔██╗██║█████╗░░░╚███╔╝░██║░░░██║╚█████╗░╚█████╗░░░░██║░░░██████╦╝',
    '#  ██║╚████║██╔══╝░░░██╔██╗░██║░░░██║░╚═══██╗░╚═══██╗░░░██║░░░██╔══██╗',
    '#  ██║░╚███║███████╗██╔╝╚██╗╚██████╔╝██████╔╝██████╔╝░░░██║░░░██████╦╝',
    '#  ╚═╝░░╚══╝╚══════╝╚═╝░░╚═╝░╚═════╝░╚═════╝░╚═════╝░░░░╚═╝░░░╚═════╝░',
    '#',
    '#  NexusSTB — Stalker Portal Manager & Live TV Suite',
    `#  Portal   : ${portal.name}`,
    `#  Channels : ${filteredChannels.length}`,
    `#  Proxy    : ${proxyOn ? 'ON (XOR Encrypted)' : 'OFF (302 Direct)'}`,
    `#  Synced   : ${store.fetched_at}`,
    `#  Generated: ${new Date().toISOString()}`,
    '#',
    '',
  ];

  for (const ch of filteredChannels) {
    const params = new URLSearchParams({ id: ch.id, portal: portal.id });
    if (user.playlistTokenEnabled && user.playlistToken) {
      params.set('token', user.playlistToken);
    }
    const streamLink = `${selfEndpoint}?${params.toString()}`;
    const logoUrl = ch.logo
      ? `${baseUrl}/api/logo?portal=${encodeURIComponent(portal.id)}&ch=${encodeURIComponent(ch.id)}`
      : '';

    lines.push(
      `#EXTINF:-1 tvg-id="${escapeM3uAttr(ch.id)}" tvg-name="${escapeM3uAttr(ch.name)}" tvg-logo="${escapeM3uAttr(logoUrl)}" group-title="${escapeM3uAttr(ch.genre_name || 'General')}" tvg-chno="${Number(ch.number) || 0}",${ch.name}`
    );
    lines.push(streamLink);
  }

  res.send(lines.join('\n') + '\n');
}

export function createPlayerApiRouter(): Router {
  const router = Router();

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

      const fetched = await httpFetchBuffer(ch.logo, {
        headers: { 'User-Agent': MAG_USER_AGENT },
        timeoutMs: 8_000,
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

  // Protected Web STB Player Stream Resolver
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

      const resolved = await resolveChannelStreamUrl(portal, channelId);
      if (!resolved.url) {
        res.status(502).json({
          success: false,
          error: resolved.error || 'Could not resolve stream URL from portal.',
        });
        return;
      }

      const proxyEnabled = user?.stream_proxy === 'active';
      const isDirectHttps = /^https:\/\//i.test(resolved.url);
      const streamKind = inferStreamKind(resolved.url);

      // Relative URL so browser always uses its current origin/preview host
      const proxyStreamUrl = `/playlist.m3u?id=${encodeURIComponent(channelId)}&portal=${encodeURIComponent(portal.id)}&force_proxy=1`;

      res.json({
        success: true,
        portalId: portal.id,
        channelId,
        isDemo: Boolean(portal.isDemo),
        proxyEnabled,
        proxyStreamUrl,
        directStreamUrl: resolved.url,
        isDirectHttps,
        streamKind,
      });
    })
  );

  return router;
}
