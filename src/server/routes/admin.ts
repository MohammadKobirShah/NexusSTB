import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { formatSafeUser, requireAuth } from './auth.js';
import {
  type ClientAccount,
  type ServerAccessMode,
  getAllowedPortalIdsForViewer,
  isClientAccountExpired,
  loadPortalsState,
  loadUserAccount,
  revokeAllSessionsForClient,
  saveUserAccount,
} from '../storage.js';
import { generateRandomToken, hashPassword } from '../crypto.js';
import {
  countActiveConnectionsForClient,
  countActivePublicViewers,
  getCallerRawIp,
  kickAllSessionsForClientId,
  kickViewerByKey,
  listActiveViewers,
} from '../viewerTracker.js';
import { scheduleCloudVaultSync } from '../persistenceVault.js';

function formatAdminClientItem(client: ClientAccount) {
  return {
    id: client.id,
    username: client.username,
    displayName: client.displayName,
    note: client.note,
    enabled: client.enabled,
    isExpired: isClientAccountExpired(client),
    expiresAt: client.expiresAt,
    maxConnections: client.maxConnections,
    activeConnections: countActiveConnectionsForClient(client.id),
    allowedPortalIds: client.allowedPortalIds,
    allowM3u: client.allowM3u,
    allowAdult: client.allowAdult,
    playlistToken: client.playlistToken,
    createdAt: client.createdAt,
    lastSeenAt: client.lastSeenAt,
    lastIp: client.lastIp,
  };
}

function buildAdminOverview(req: Request) {
  const user = loadUserAccount()!;
  const portalsState = loadPortalsState();
  const publishedPortalIds = getAllowedPortalIdsForViewer(user, portalsState, null);
  const publishedSet = new Set(publishedPortalIds);

  const totalChannels = portalsState.portals.reduce(
    (sum, p) => sum + (Number(p.channelCount) || 0),
    0
  );
  const publishedChannels = portalsState.portals
    .filter((p) => publishedSet.has(p.id))
    .reduce((sum, p) => sum + (Number(p.channelCount) || 0), 0);

  const clients = user.clientAccounts.map(formatAdminClientItem);
  const activeClients = clients.filter((c) => c.enabled && !c.isExpired).length;
  const expiredClients = clients.filter((c) => c.isExpired).length;
  const activeViewers = listActiveViewers();
  const mem = process.memoryUsage();

  return {
    success: true,
    user: formatSafeUser(user, req),
    publicServer: user.publicServer,
    clients,
    activeViewers,
    stats: {
      totalPortals: portalsState.portals.length,
      publishedPortals: publishedPortalIds.length,
      totalChannels,
      publishedChannels,
      totalClients: clients.length,
      activeClients,
      expiredClients,
      activeViewersCount: activeViewers.length,
      publicViewersCount: countActivePublicViewers(),
      uptimeSec: Math.round(process.uptime()),
      memoryMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      nodeVersion: process.version,
      callerIp: getCallerRawIp(req),
    },
  };
}

export function createAdminRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  // Full Pro Control Panel Overview (Telemetry, Public/Host Settings, Clients & Live Viewers)
  router.get('/overview', (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Administrator account not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildAdminOverview(req));
  });

  // Update Host / Client / Public Server Configuration & Branding
  router.post('/public-server', (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Administrator account not found.' });
      return;
    }

    const body = req.body || {};
    const ps = user.publicServer;

    const isValidMode = (v: unknown): v is ServerAccessMode =>
      v === 'private' || v === 'client_accounts' || v === 'public';

    if (isValidMode(body.serverMode)) {
      ps.serverMode = body.serverMode;
    }
    if (typeof body.serverTitle === 'string') {
      ps.serverTitle = body.serverTitle.trim().slice(0, 64) || 'NexusSTB';
    }
    if (typeof body.serverSubtitle === 'string') {
      ps.serverSubtitle = body.serverSubtitle.trim().slice(0, 140);
    }
    if (typeof body.logoUrl === 'string') {
      ps.logoUrl = body.logoUrl.trim().slice(0, 500);
    }
    if (typeof body.announcementEnabled === 'boolean') {
      ps.announcementEnabled = body.announcementEnabled;
    }
    if (typeof body.announcementText === 'string') {
      ps.announcementText = body.announcementText.trim().slice(0, 300);
    }
    if (typeof body.supportUrl === 'string') {
      ps.supportUrl = body.supportUrl.trim().slice(0, 500);
    }
    if (typeof body.supportLabel === 'string') {
      ps.supportLabel = body.supportLabel.trim().slice(0, 40) || 'Community';
    }
    if (Array.isArray(body.allowedPortalIds)) {
      ps.allowedPortalIds = body.allowedPortalIds
        .map((id: unknown) => String(id || '').trim())
        .filter(Boolean);
    }
    if (body.defaultPortalId === null || typeof body.defaultPortalId === 'string') {
      ps.defaultPortalId =
        typeof body.defaultPortalId === 'string' && body.defaultPortalId.trim()
          ? body.defaultPortalId.trim()
          : null;
    }
    if (typeof body.allowPublicPortalSwitch === 'boolean') {
      ps.allowPublicPortalSwitch = body.allowPublicPortalSwitch;
    }
    if (typeof body.allowPublicM3uDownload === 'boolean') {
      ps.allowPublicM3uDownload = body.allowPublicM3uDownload;
    }
    if (typeof body.enforceAdultFilterOnPublic === 'boolean') {
      ps.enforceAdultFilterOnPublic = body.enforceAdultFilterOnPublic;
    }
    if (typeof body.hideUpstreamUrlsFromClients === 'boolean') {
      ps.hideUpstreamUrlsFromClients = body.hideUpstreamUrlsFromClients;
    }
    if (typeof body.maxPublicViewers === 'number' && body.maxPublicViewers >= 0) {
      ps.maxPublicViewers = Math.min(100_000, Math.floor(body.maxPublicViewers));
    }
    if (typeof body.maintenanceMode === 'boolean') {
      ps.maintenanceMode = body.maintenanceMode;
    }
    if (typeof body.maintenanceMessage === 'string') {
      ps.maintenanceMessage =
        body.maintenanceMessage.trim().slice(0, 300) ||
        'Server is currently undergoing scheduled maintenance. Please check back shortly.';
    }

    saveUserAccount(user);
    scheduleCloudVaultSync();
    res.json(buildAdminOverview(req));
  });

  // Create Client Subscriber Account
  router.post('/clients', (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Administrator account not found.' });
      return;
    }

    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const displayName = String(req.body?.displayName || username).trim().slice(0, 64);
    const note = String(req.body?.note || '').trim().slice(0, 200);

    if (!username || username.length < 2 || username.length > 40) {
      res.status(400).json({ error: 'Client username must be between 2 and 40 characters.' });
      return;
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(username)) {
      res.status(400).json({
        error: 'Client username may only contain letters, numbers, dots, hyphens, and underscores.',
      });
      return;
    }
    if (!password || password.length < 4) {
      res.status(400).json({ error: 'Client password must be at least 4 characters.' });
      return;
    }
    if (username.toLowerCase() === user.username.toLowerCase()) {
      res.status(400).json({
        error: 'Client username cannot be identical to the Administrator username.',
      });
      return;
    }
    if (user.clientAccounts.some((c) => c.username.toLowerCase() === username.toLowerCase())) {
      res.status(400).json({ error: `A client account with username "${username}" already exists.` });
      return;
    }

    let expiresAt: string | null = null;
    if (typeof req.body?.expiresAt === 'string' && req.body.expiresAt.trim()) {
      const parsedTs = Date.parse(req.body.expiresAt);
      if (!Number.isFinite(parsedTs)) {
        res.status(400).json({ error: 'Invalid expiration date format.' });
        return;
      }
      expiresAt = new Date(parsedTs).toISOString();
    } else if (typeof req.body?.durationDays === 'number' && req.body.durationDays > 0) {
      expiresAt = new Date(
        Date.now() + req.body.durationDays * 24 * 60 * 60 * 1000
      ).toISOString();
    }

    const maxConnections =
      typeof req.body?.maxConnections === 'number' && req.body.maxConnections >= 0
        ? Math.min(1000, Math.floor(req.body.maxConnections))
        : 2;

    const allowedPortalIds = Array.isArray(req.body?.allowedPortalIds)
      ? req.body.allowedPortalIds
          .map((id: unknown) => String(id || '').trim())
          .filter(Boolean)
      : [];

    const newClient: ClientAccount = {
      id: 'client_' + crypto.randomBytes(6).toString('hex'),
      username,
      passwordHash: hashPassword(password),
      displayName: displayName || username,
      note,
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : true,
      expiresAt,
      maxConnections,
      allowedPortalIds,
      allowM3u: typeof req.body?.allowM3u === 'boolean' ? req.body.allowM3u : true,
      allowAdult: Boolean(req.body?.allowAdult),
      playlistToken: generateRandomToken(20),
      sessionEpoch: 1,
      createdAt: new Date().toISOString(),
      lastSeenAt: null,
      lastIp: null,
    };

    user.clientAccounts.unshift(newClient);
    saveUserAccount(user);
    scheduleCloudVaultSync();

    res.json({
      ...buildAdminOverview(req),
      createdClient: formatAdminClientItem(newClient),
    });
  });

  // Update / Suspend / Extend / Rotate Token for Client Account
  router.put('/clients/:clientId', (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Administrator account not found.' });
      return;
    }

    const client = user.clientAccounts.find((c) => c.id === req.params.clientId);
    if (!client) {
      res.status(404).json({ error: 'Client account not found.' });
      return;
    }

    const body = req.body || {};
    let shouldRevokeSessions = Boolean(body.disconnectSessions);

    if (typeof body.displayName === 'string') {
      client.displayName = body.displayName.trim().slice(0, 64) || client.username;
    }
    if (typeof body.note === 'string') {
      client.note = body.note.trim().slice(0, 200);
    }
    if (typeof body.password === 'string' && body.password.length > 0) {
      if (body.password.length < 4) {
        res.status(400).json({ error: 'New password must be at least 4 characters.' });
        return;
      }
      client.passwordHash = hashPassword(body.password);
      shouldRevokeSessions = true;
    }
    if (typeof body.enabled === 'boolean') {
      if (client.enabled && !body.enabled) {
        shouldRevokeSessions = true;
      }
      client.enabled = body.enabled;
    }
    if (body.expiresAt === null) {
      client.expiresAt = null;
    } else if (typeof body.expiresAt === 'string' && body.expiresAt.trim()) {
      const parsedTs = Date.parse(body.expiresAt);
      if (!Number.isFinite(parsedTs)) {
        res.status(400).json({ error: 'Invalid expiration date.' });
        return;
      }
      client.expiresAt = new Date(parsedTs).toISOString();
    } else if (typeof body.extendDays === 'number' && body.extendDays !== 0) {
      const baseTs =
        client.expiresAt && Date.parse(client.expiresAt) > Date.now()
          ? Date.parse(client.expiresAt)
          : Date.now();
      client.expiresAt = new Date(
        baseTs + body.extendDays * 24 * 60 * 60 * 1000
      ).toISOString();
    }
    if (typeof body.maxConnections === 'number' && body.maxConnections >= 0) {
      client.maxConnections = Math.min(1000, Math.floor(body.maxConnections));
    }
    if (Array.isArray(body.allowedPortalIds)) {
      client.allowedPortalIds = body.allowedPortalIds
        .map((id: unknown) => String(id || '').trim())
        .filter(Boolean);
    }
    if (typeof body.allowM3u === 'boolean') {
      client.allowM3u = body.allowM3u;
    }
    if (typeof body.allowAdult === 'boolean') {
      client.allowAdult = body.allowAdult;
    }
    if (body.regeneratePlaylistToken) {
      client.playlistToken = generateRandomToken(20);
    }

    if (shouldRevokeSessions) {
      client.sessionEpoch = (client.sessionEpoch || 1) + 1;
      revokeAllSessionsForClient(client.id, client.sessionEpoch);
      kickAllSessionsForClientId(client.id);
    }

    saveUserAccount(user);
    scheduleCloudVaultSync();
    res.json(buildAdminOverview(req));
  });

  // Delete Client Account
  router.delete('/clients/:clientId', (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Administrator account not found.' });
      return;
    }

    const idx = user.clientAccounts.findIndex((c) => c.id === req.params.clientId);
    if (idx < 0) {
      res.status(404).json({ error: 'Client account not found.' });
      return;
    }

    const removed = user.clientAccounts[idx];
    user.clientAccounts.splice(idx, 1);
    revokeAllSessionsForClient(removed.id, (removed.sessionEpoch || 1) + 100);
    kickAllSessionsForClientId(removed.id);

    saveUserAccount(user);
    scheduleCloudVaultSync();
    res.json(buildAdminOverview(req));
  });

  // Kick Active Viewer Session
  router.post('/viewers/kick', (req, res) => {
    const viewerKey = String(req.body?.viewerKey || '').trim();
    if (!viewerKey) {
      res.status(400).json({ error: 'Missing viewerKey.' });
      return;
    }
    if (viewerKey.startsWith('admin_')) {
      res.status(400).json({ error: 'Cannot kick the active Administrator session.' });
      return;
    }
    kickViewerByKey(viewerKey);
    res.json(buildAdminOverview(req));
  });

  // Block Abusive IP Address
  router.post('/ips/block', (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Administrator account not found.' });
      return;
    }

    const ip = String(req.body?.ip || '').trim();
    if (!ip || ip.length > 64) {
      res.status(400).json({ error: 'Enter a valid IPv4 or IPv6 address to block.' });
      return;
    }
    if (ip === '127.0.0.1' || ip === '::1' || ip.toLowerCase() === 'localhost') {
      res.status(400).json({ error: 'Cannot block local loopback interface.' });
      return;
    }

    if (!user.publicServer.blockedIps.some((x) => x.toLowerCase() === ip.toLowerCase())) {
      user.publicServer.blockedIps.unshift(ip);
      user.publicServer.blockedIps = user.publicServer.blockedIps.slice(0, 500);
      saveUserAccount(user);
      scheduleCloudVaultSync();
    }

    // Immediately kick any active non-admin viewer matching this IP
    for (const v of listActiveViewers()) {
      if (v.role !== 'admin' && v.ip.toLowerCase() === ip.toLowerCase()) {
        kickViewerByKey(v.viewerKey);
      }
    }

    res.json(buildAdminOverview(req));
  });

  // Unblock IP Address
  router.post('/ips/unblock', (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Administrator account not found.' });
      return;
    }

    const ip = String(req.body?.ip || '').trim().toLowerCase();
    user.publicServer.blockedIps = user.publicServer.blockedIps.filter(
      (x) => x.toLowerCase() !== ip
    );
    saveUserAccount(user);
    scheduleCloudVaultSync();
    res.json(buildAdminOverview(req));
  });

  return router;
}
