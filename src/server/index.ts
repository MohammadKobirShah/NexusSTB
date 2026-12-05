import express, { type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import { HOST, IS_PROD, PORT } from './config.js';
import { createDemoPortalRouter } from './demoPortal.js';
import { createAuthRouter, requireAuth } from './routes/auth.js';
import { createAdminRouter } from './routes/admin.js';
import { createPortalsRouter } from './routes/portals.js';
import { createPlayerApiRouter, handlePlaylistAndProxy } from './routes/playlist.js';
import { asyncHandler } from './asyncHandler.js';
import {
  getActivePortal,
  loadUserAccount,
  resolveEffectiveProxyUrl,
  saveChannelsForPortal,
  updatePortalToken,
} from './storage.js';
import { StalkerClient } from './stalkerClient.js';
import {
  getKeepAliveStatus,
  observeExternalOrigin,
  restoreStateOnServerBoot,
  startAntiSleepKeepAlive,
} from './persistenceVault.js';

export async function createApp() {
  // Automatically restore state from Cloud Gist or NEXUS_BACKUP_SEED if ephemeral disk woke up empty
  await restoreStateOnServerBoot();
  startAntiSleepKeepAlive();

  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  const jsonParser = express.json({ limit: '25mb' });
  const urlencodedParser = express.urlencoded({ extended: true, limit: '25mb' });

  // Never run JSON / form body parsers on /api/drm/* so raw binary Widevine/PlayReady EME
  // challenges (which Shaka sends with Content-Type: application/x-www-form-urlencoded) stay intact!
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/drm/')) {
      next();
      return;
    }
    jsonParser(req, res, next);
  });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/drm/')) {
      next();
      return;
    }
    urlencodedParser(req, res, next);
  });
  app.use(cookieParser());

  // Learn public HTTPS host on Render/Koyeb/Railway/Fly for anti-sleep self-pinging
  // and explicitly permit unmuted autoplay, Widevine/PlayReady EME encrypted-media, fullscreen, and PiP
  app.use((req, res, next) => {
    res.setHeader(
      'Permissions-Policy',
      'autoplay=*, encrypted-media=*, fullscreen=*, picture-in-picture=*'
    );
    const proto =
      (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() ||
      req.protocol ||
      'http';
    const host =
      (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() ||
      req.headers.host ||
      '';
    observeExternalOrigin(proto, host);
    next();
  });

  // Strictly block any direct HTTP access to /data directory
  app.use('/data', (_req, res) => {
    res.status(403).json({
      error: 'Access Denied',
      message: 'Protected NexusSTB data directory is strictly off-limits over HTTP.',
    });
  });

  // Healthcheck & Anti-Sleep Keep-Alive Endpoint (for UptimeRobot / Cron-Job.org / Render)
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      service: 'NexusSTB',
      version: '2.1.0',
      uptimeSec: Math.round(process.uptime()),
      initialized: Boolean(loadUserAccount()),
      keepAlive: getKeepAliveStatus(),
    });
  });

  // Built-in Demo Stalker Portal Simulator
  app.use('/demo-stalker', createDemoPortalRouter());

  // Core API Routes
  app.use('/api/auth', createAuthRouter());
  app.use('/api/admin', createAdminRouter());
  app.use('/api/portals', createPortalsRouter());
  app.use('/api', createPlayerApiRouter());

  // M3U8 Generator & XOR Stream Proxy (both /playlist.m3u and legacy /playlist.php)
  app.get('/playlist.m3u', asyncHandler(handlePlaylistAndProxy));
  app.get('/playlist.php', asyncHandler(handlePlaylistAndProxy));

  // Legacy-compatible /sync.php route
  app.get(
    '/sync.php',
    requireAuth,
    asyncHandler(async (req, res) => {
      const portal = getActivePortal();
      if (!portal) {
        res.status(400).json({ success: false, error: 'No portal configured' });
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
        resolveEffectiveProxyUrl(portal, 'portal'),
        portal.uaProfile || 'mag'
      );
      const channels = await client.getChannels();
      if (channels.length === 0) {
        res.status(400).json({ success: false, error: 'No channels received from portal.' });
        return;
      }
      const newToken = client.getToken();
      if (newToken && newToken !== portal.token) {
        updatePortalToken(portal.id, newToken, client.getRandom());
      }
      saveChannelsForPortal(portal.id, channels);
      if (req.query.format === 'json') {
        res.json({
          success: true,
          count: channels.length,
          message: `${channels.length} channels synced successfully.`,
        });
        return;
      }
      res.redirect(302, '/');
    })
  );

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: { host: '127.0.0.1' },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const clientDist = path.resolve(process.cwd(), 'dist/client');
    const publicDir = path.resolve(process.cwd(), 'public');
    if (fs.existsSync(publicDir)) {
      app.use(express.static(publicDir));
    }
    app.use(express.static(clientDist));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Global Express Error Handler (prevents unhandled async crashes)
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[NexusSTB Error]:', err.message);
    if (!res.headersSent) {
      res.status(500).json({
        error: 'Internal server error',
        detail: err.message,
      });
    } else {
      res.end();
    }
  });

  return app;
}

async function main() {
  const app = await createApp();
  app.listen(PORT, HOST, () => {
    console.log(
      `🚀 NexusSTB server listening on http://${HOST}:${PORT} (${IS_PROD ? 'production' : 'development'})`
    );
  });
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.js'));

if (isDirectRun) {
  main().catch((err) => {
    console.error('Fatal startup error:', err);
    process.exit(1);
  });
}
