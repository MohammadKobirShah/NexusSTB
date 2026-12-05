import crypto from 'node:crypto';
import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  CLIENT_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_MS,
  type ClientAccount,
  type UserAccount,
  createClientSession,
  createInitialUserAccount,
  createSession,
  destroySession,
  getPortalById,
  isClientAccountExpired,
  loadChannelsForPortal,
  loadPortalsState,
  loadUserAccount,
  resolveEffectiveProxyUrl,
  resolveEffectiveViewerIp,
  sanitizePortalsStateForClient,
  saveChannelsForPortal,
  savePortalsState,
  saveUserAccount,
  validateClientSession,
  validateSession,
} from '../storage.js';
import {
  computeViewerKey,
  countActiveConnectionsForClient,
  countActivePublicViewers,
  getCallerRawIp,
  isCallerIpBlocked,
  isViewerKeyKicked,
  recordViewerActivity,
  type ViewerRole,
} from '../viewerTracker.js';
import {
  generateRandomToken,
  generateXorKey,
  hashPassword,
   sanitizeStalkerPortalUrl,
  verifyPassword,
} from '../crypto.js';
import { MAG_USER_AGENT } from '../config.js';
import { extractViewerPublicIp } from '../clientIpHelper.js';
import { httpFetchBuffer } from '../httpHelper.js';
import {
  maskProxyUrl,
  parseProxyBatchInput,
  validateProxyUrl,
  type OutboundProxyScope,
} from '../proxyAgent.js';
import { StalkerClient, resolveStalkerUserAgent } from '../stalkerClient.js';
import { asyncHandler } from '../asyncHandler.js';
import type { SupportedPriorityLang } from '../contentClassifier.js';
import {
  exportSealedVault,
  getKeepAliveStatus,
  importSealedVault,
  pushVaultToGitHubGistNow,
  scheduleCloudVaultSync,
} from '../persistenceVault.js';

// Rate-limiter for Parental Control password unlock attempts (protects 4-digit MAG PINs)
const parentalAttemptTracker = new Map<string, { count: number; lockUntil: number }>();

function timingSafeStringMatch(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

export interface ResolvedViewerAccess {
  ok: boolean;
  status?: number;
  error?: string;
  maintenance?: boolean;
  role?: ViewerRole;
  user?: UserAccount;
  client?: ClientAccount;
  sessionId?: string;
  viewerKey?: string;
}

export function formatPublicServerInfo(user: UserAccount) {
  const ps = user.publicServer;
  return {
    serverMode: ps.serverMode,
    serverTitle: ps.serverTitle,
    serverSubtitle: ps.serverSubtitle,
    logoUrl: ps.logoUrl,
    announcementEnabled: ps.announcementEnabled,
    announcementText: ps.announcementText,
    supportUrl: ps.supportUrl,
    supportLabel: ps.supportLabel,
    allowPublicPortalSwitch: ps.allowPublicPortalSwitch,
    allowPublicM3uDownload: ps.allowPublicM3uDownload,
    enforceAdultFilterOnPublic: ps.enforceAdultFilterOnPublic,
    hideUpstreamUrlsFromClients: ps.hideUpstreamUrlsFromClients,
    maintenanceMode: ps.maintenanceMode,
    maintenanceMessage: ps.maintenanceMessage,
  };
}

export function formatSafeClientSession(client: ClientAccount, user: UserAccount) {
  return {
    id: client.id,
    username: client.username,
    displayName: client.displayName || client.username,
    expiresAt: client.expiresAt,
    maxConnections: client.maxConnections,
    allowM3u: client.allowM3u,
    allowAdult: client.allowAdult,
    playlistToken: client.allowM3u ? client.playlistToken : '',
    primaryLanguage: user.primaryLanguage,
    secondaryLanguage: user.secondaryLanguage,
  };
}

export function resolveViewerAccess(
  req: Request,
  touchActivity = true
): ResolvedViewerAccess {
  const user = loadUserAccount();
  if (!user) {
    return { ok: false, status: 401, error: 'Server is not initialized.' };
  }

  // 1. Administrator / Host Session always has full priority
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const adminCheck = validateSession(sid, touchActivity);
  if (adminCheck.valid) {
    const viewerKey = computeViewerKey(req, 'admin', sid);
    if (touchActivity) {
      recordViewerActivity({
        req,
        role: 'admin',
        username: user.username,
        sessionIdentifier: sid,
      });
    }
    return {
      ok: true,
      role: 'admin',
      user,
      sessionId: sid,
      viewerKey,
    };
  }

  // 2. IP Firewall Check for Non-Admin Traffic
  const callerIp = getCallerRawIp(req);
  if (isCallerIpBlocked(callerIp, user.publicServer.blockedIps)) {
    return {
      ok: false,
      status: 403,
      error: 'Access from your IP address has been restricted by the server administrator.',
    };
  }

  // 3. Maintenance Mode Gate for Public & Client Viewers
  if (user.publicServer.maintenanceMode) {
    return {
      ok: false,
      status: 503,
      maintenance: true,
      error: user.publicServer.maintenanceMessage,
    };
  }

  // 4. Authenticated Client Subscriber Session
  const csid = req.cookies?.[CLIENT_SESSION_COOKIE_NAME] as string | undefined;
  if (csid) {
    const clientCheck = validateClientSession(csid, touchActivity);
    if (clientCheck.valid && clientCheck.client) {
      const client = clientCheck.client;
      const viewerKey = computeViewerKey(req, 'client', csid, client.id);
      if (isViewerKeyKicked(viewerKey)) {
        return {
          ok: false,
          status: 403,
          error: 'Your viewing session was disconnected by the administrator.',
        };
      }
      if (
        client.maxConnections > 0 &&
        countActiveConnectionsForClient(client.id, viewerKey) >= client.maxConnections
      ) {
        return {
          ok: false,
          status: 429,
          error: `Maximum concurrent device limit (${client.maxConnections}) reached for your account.`,
        };
      }
      if (touchActivity) {
        recordViewerActivity({
          req,
          role: 'client',
          clientId: client.id,
          username: client.username,
          sessionIdentifier: csid,
        });
      }
      return {
        ok: true,
        role: 'client',
        user,
        client,
        sessionId: csid,
        viewerKey,
      };
    }
  }

  // 5. Public Live TV Server Mode (Zero-Login Guest Access)
  if (user.publicServer.serverMode === 'public') {
    const viewerKey = computeViewerKey(req, 'public');
    if (isViewerKeyKicked(viewerKey)) {
      return {
        ok: false,
        status: 403,
        error: 'Your connection was temporarily paused by the administrator.',
      };
    }
    if (
      user.publicServer.maxPublicViewers > 0 &&
      countActivePublicViewers(viewerKey) >= user.publicServer.maxPublicViewers
    ) {
      return {
        ok: false,
        status: 429,
        error: `Public server capacity (${user.publicServer.maxPublicViewers} viewers) is currently full.`,
      };
    }
    if (touchActivity) {
      recordViewerActivity({
        req,
        role: 'public',
        username: 'Public Guest',
      });
    }
    return {
      ok: true,
      role: 'public',
      user,
      viewerKey,
    };
  }

  return {
    ok: false,
    status: 401,
    error: 'Authentication required.',
  };
}

export function requireViewerAccess(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const access = resolveViewerAccess(req, true);
  if (!access.ok) {
    res.status(access.status || 401).json({
      authenticated: false,
      maintenance: Boolean(access.maintenance),
      error: access.error || 'Authentication required.',
    });
    return;
  }
  (req as Request & { viewerAccess?: ResolvedViewerAccess }).viewerAccess = access;
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const check = validateSession(sid, true);
  if (!check.valid) {
    res.status(401).json({
      authenticated: false,
      expired: Boolean(check.expired),
      error: check.expired
        ? 'Session expired due to inactivity. Please sign in again.'
        : 'Authentication required.',
    });
    return;
  }
  next();
}

export function formatSafeUser(
  user: NonNullable<ReturnType<typeof loadUserAccount>>,
  req?: Request
) {
  const detectedClientIp = extractViewerPublicIp(req);
  return {
    username: user.username,
    role: 'admin' as const,
    streamProxy: user.stream_proxy === 'active',
    useClientIpLowLatency: user.useClientIpLowLatency !== false,
    detectedClientIp: detectedClientIp || null,
    outboundProxy: {
      enabled: Boolean(user.outboundProxy?.enabled),
      url: user.outboundProxy?.url || '',
      masked: maskProxyUrl(user.outboundProxy?.url || ''),
      scope: user.outboundProxy?.scope || 'all',
      fallbacks: user.outboundProxy?.fallbacks || [],
    },
    publicServer: formatPublicServerInfo(user),
    clientAccountsCount: user.clientAccounts.length,
    xorKeyPreview: `${user.xor_key.slice(0, 8)}••••••••••••••••${user.xor_key.slice(-6)}`,
    playlistTokenEnabled: user.playlistTokenEnabled,
    playlistToken: user.playlistToken,
    adultFilterEnabled: user.adultFilterEnabled,
    primaryLanguage: user.primaryLanguage,
    secondaryLanguage: user.secondaryLanguage,
    idleTimeoutMinutes: user.idleTimeoutMinutes,
    githubGistConfigured: Boolean(user.githubGistToken || process.env.GITHUB_GIST_TOKEN),
    githubGistId: user.githubGistId || process.env.GITHUB_GIST_ID || null,
    favorites: user.favorites,
    recentChannels: user.recentChannels,
    createdAt: user.created_at,
  };
}

export function createAuthRouter(): Router {
  const router = Router();

  router.get('/status', (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.json({
        isSetupRequired: true,
        authenticated: false,
      });
      return;
    }

    const publicConfig = formatPublicServerInfo(user);

    // 1. Check Admin session
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const check = validateSession(sid, true);
    if (check.valid) {
      recordViewerActivity({
        req,
        role: 'admin',
        username: user.username,
        sessionIdentifier: sid,
      });
      res.json({
        isSetupRequired: false,
        authenticated: true,
        role: 'admin',
        user: formatSafeUser(user, req),
        publicConfig,
      });
      return;
    }
    if (sid) {
      res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    }

    // 2. Check IP Firewall for non-admin
    const callerIp = getCallerRawIp(req);
    if (isCallerIpBlocked(callerIp, user.publicServer.blockedIps)) {
      res.json({
        isSetupRequired: false,
        authenticated: false,
        ipBlocked: true,
        publicConfig,
      });
      return;
    }

    // 3. Check Client Subscriber session
    const csid = req.cookies?.[CLIENT_SESSION_COOKIE_NAME] as string | undefined;
    if (csid) {
      const clientCheck = validateClientSession(csid, true);
      if (clientCheck.valid && clientCheck.client && !user.publicServer.maintenanceMode) {
        recordViewerActivity({
          req,
          role: 'client',
          clientId: clientCheck.client.id,
          username: clientCheck.client.username,
          sessionIdentifier: csid,
        });
        res.json({
          isSetupRequired: false,
          authenticated: true,
          role: 'client',
          client: formatSafeClientSession(clientCheck.client, user),
          publicConfig,
        });
        return;
      }
      res.clearCookie(CLIENT_SESSION_COOKIE_NAME, { path: '/' });
    }

    // 4. Public Live TV Server mode (open access unless maintenance mode is active)
    if (user.publicServer.serverMode === 'public') {
      res.json({
        isSetupRequired: false,
        authenticated: false,
        publicAccess: !user.publicServer.maintenanceMode,
        role: 'public',
        expired: Boolean(check.expired),
        publicConfig,
      });
      return;
    }

    res.json({
      isSetupRequired: false,
      authenticated: false,
      expired: Boolean(check.expired),
      publicConfig,
    });
  });

  router.post('/setup', (req, res) => {
    const existing = loadUserAccount();
    if (existing) {
      res.status(400).json({ error: 'Admin account is already configured. Please sign in.' });
      return;
    }

    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }
    if (password.length < 4) {
      res.status(400).json({ error: 'Password must be at least 4 characters.' });
      return;
    }

    const user = createInitialUserAccount(username, password);
    const sid = createSession(user.username);
    res.cookie(SESSION_COOKIE_NAME, sid, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: SESSION_MAX_AGE_MS,
      path: '/',
    });
    scheduleCloudVaultSync();

    res.json({
      success: true,
      authenticated: true,
      user: formatSafeUser(user, req),
    });
  });

  router.post('/login', (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(400).json({ error: 'No account exists yet. Complete initial setup first.' });
      return;
    }

    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (!username || !password) {
      res.status(400).json({ error: 'Please enter both username and password.' });
      return;
    }

    // 1. Administrator Login
    if (user.username === username) {
      if (!verifyPassword(password, user.passwordHash)) {
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      const sid = createSession(user.username);
      res.cookie(SESSION_COOKIE_NAME, sid, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: SESSION_MAX_AGE_MS,
        path: '/',
      });
      res.clearCookie(CLIENT_SESSION_COOKIE_NAME, { path: '/' });
      recordViewerActivity({
        req,
        role: 'admin',
        username: user.username,
        sessionIdentifier: sid,
      });

      res.json({
        success: true,
        authenticated: true,
        role: 'admin',
        user: formatSafeUser(user, req),
        publicConfig: formatPublicServerInfo(user),
      });
      return;
    }

    // 2. Client Subscriber Account Login
    const callerIp = getCallerRawIp(req);
    if (isCallerIpBlocked(callerIp, user.publicServer.blockedIps)) {
      res.status(403).json({
        error: 'Access from your IP address has been restricted by the administrator.',
      });
      return;
    }

    const client = user.clientAccounts.find(
      (c) => c.username.toLowerCase() === username.toLowerCase()
    );
    if (!client || !verifyPassword(password, client.passwordHash)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    if (!client.enabled) {
      res.status(403).json({
        error: 'Your client account is currently suspended. Please contact the administrator.',
      });
      return;
    }

    if (isClientAccountExpired(client)) {
      res.status(403).json({
        error: 'Your subscription has expired. Please contact the administrator to renew.',
      });
      return;
    }

    if (user.publicServer.maintenanceMode) {
      res.status(503).json({ error: user.publicServer.maintenanceMessage });
      return;
    }

    const csid = createClientSession(client);
    const viewerKey = computeViewerKey(req, 'client', csid, client.id);
    if (
      client.maxConnections > 0 &&
      countActiveConnectionsForClient(client.id, viewerKey) >= client.maxConnections
    ) {
      res.status(429).json({
        error: `Maximum concurrent device limit (${client.maxConnections}) reached for your account.`,
      });
      return;
    }

    client.lastSeenAt = new Date().toISOString();
    client.lastIp = callerIp;
    saveUserAccount(user);

    res.cookie(CLIENT_SESSION_COOKIE_NAME, csid, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: SESSION_MAX_AGE_MS,
      path: '/',
    });
    recordViewerActivity({
      req,
      role: 'client',
      clientId: client.id,
      username: client.username,
      sessionIdentifier: csid,
    });

    res.json({
      success: true,
      authenticated: true,
      role: 'client',
      client: formatSafeClientSession(client, user),
      publicConfig: formatPublicServerInfo(user),
    });
  });

  router.post('/logout', (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const csid = req.cookies?.[CLIENT_SESSION_COOKIE_NAME] as string | undefined;
    destroySession(sid);
    destroySession(csid);
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.clearCookie(CLIENT_SESSION_COOKIE_NAME, { path: '/' });
    res.json({ success: true });
  });

  router.post('/heartbeat', requireViewerAccess, (_req, res) => {
    res.json({ ok: true, ts: Date.now() });
  });

  // Export AES-256-GCM Sealed Recovery Vault (for Browser IndexedDB/localStorage + Manual Backup)
  router.get('/vault', requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const compactSeed = exportSealedVault(false);
    const fullVault = exportSealedVault(true);
    res.json({
      success: true,
      compactSeed,
      fullVault,
      keepAlive: getKeepAliveStatus(),
    });
  });

  // Rehydrate Server State After Ephemeral Sleep / Redeploy (or Authenticated Manual Restore)
  router.post('/rehydrate', (req, res) => {
    const existingUser = loadUserAccount();
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const callerAuthed = existingUser ? validateSession(sid, false).valid : false;

    // Security Gate: Only allow rehydration when server woke up wiped/uninitialized OR caller is authenticated!
    if (existingUser && !callerAuthed) {
      res.status(403).json({
        error: 'Server is already initialized. Sign in first to restore a backup.',
      });
      return;
    }

    const vaultToken = String(req.body?.vault || '').trim();
    if (!vaultToken) {
      res.status(400).json({ error: 'Missing encrypted vault payload.' });
      return;
    }

    try {
      const info = importSealedVault(vaultToken);
      const restoredUser = loadUserAccount()!;

      // Check if existing signed cookie matches, or issue a fresh signed cookie since the caller
      // possessed the authentic AES-256-GCM server-sealed admin vault!
      const checkAfter = validateSession(sid, true);
      if (!checkAfter.valid) {
        const freshSid = createSession(restoredUser.username);
        res.cookie(SESSION_COOKIE_NAME, freshSid, {
          httpOnly: true,
          sameSite: 'lax',
          maxAge: SESSION_MAX_AGE_MS,
          path: '/',
        });
      }

      res.json({
        success: true,
        authenticated: true,
        restoredPortals: info.restoredPortals,
        restoredChannels: info.restoredChannels,
        user: formatSafeUser(restoredUser, req),
        state: sanitizePortalsStateForClient(loadPortalsState()),
      });
    } catch (err) {
      res.status(400).json({
        error: (err as Error).message || 'Failed to restore vault.',
      });
    }
  });

  // Configure Optional Secret GitHub Gist Cloud Auto-Backup
  router.post(
    '/cloud-gist',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = loadUserAccount();
      if (!user) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }

      const clear = Boolean(req.body?.clear);
      if (clear) {
        delete user.githubGistToken;
        delete user.githubGistId;
        saveUserAccount(user);
        res.json({ success: true, user: formatSafeUser(user) });
        return;
      }

      const token = String(req.body?.token || user.githubGistToken || '').trim();
      const gistId = String(req.body?.gistId ?? user.githubGistId ?? '').trim();
      if (!token) {
        res.status(400).json({ error: 'GitHub Personal Access Token (gist scope) is required.' });
        return;
      }

      user.githubGistToken = token;
      if (gistId) user.githubGistId = gistId;
      saveUserAccount(user);

      const syncRes = await pushVaultToGitHubGistNow(token, gistId);
      if (!syncRes.success) {
        res.status(400).json({ error: syncRes.error || 'GitHub Gist sync failed.' });
        return;
      }

      const updatedUser = loadUserAccount()!;
      res.json({
        success: true,
        gistId: syncRes.gistId,
        user: formatSafeUser(updatedUser),
      });
    })
  );

  // Parental Control / Adult Filter Lock & Password-Protected Unlock
  router.post(
    '/adult-filter',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = loadUserAccount();
      if (!user) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }

      const enabled = Boolean(req.body?.enabled);

      // Re-enabling Adult Filter is always instant (1-click Safe Lock, no password needed)
      if (enabled) {
        user.adultFilterEnabled = true;
        saveUserAccount(user);
        scheduleCloudVaultSync();
        res.json({
          success: true,
          user: formatSafeUser(user),
        });
        return;
      }

      // Turning Adult Filter OFF requires Parental Control Password verification
      const clientKey =
        (req.cookies?.[SESSION_COOKIE_NAME] as string) || req.ip || 'default';
      const now = Date.now();
      const attempt = parentalAttemptTracker.get(clientKey);
      if (attempt && attempt.lockUntil > now) {
        const waitSec = Math.ceil((attempt.lockUntil - now) / 1000);
        res.status(429).json({
          error: `Too many failed Parental Control attempts. Try again in ${waitSec}s.`,
        });
        return;
      }

      const submittedPassword = String(req.body?.password ?? '').trim();
      if (!submittedPassword) {
        res.status(400).json({
          error: 'Parental Control password is required to turn off the Adult Filter.',
        });
        return;
      }

      const requestedPortalId =
        typeof req.body?.portalId === 'string' ? req.body.portalId.trim() : '';
      let targetPortal = getPortalById(requestedPortalId || undefined);
      if (!targetPortal || targetPortal.type !== 'stalker') {
        // Check if any Stalker portal exists in state
        const allState = loadPortalsState();
        const fallbackStalker = allState.portals.find((p) => p.type === 'stalker');
        if (fallbackStalker && (!targetPortal || !requestedPortalId)) {
          targetPortal = fallbackStalker;
        }
      }

      let authorized = false;
      let expectedSource: 'stalker' | 'account' = 'account';

      if (targetPortal && targetPortal.type === 'stalker') {
        expectedSource = 'stalker';
        let stalkerParentPass = (
          targetPortal.profile?.parentPassword ||
          targetPortal.profile?.password ||
          ''
        ).trim();

        // If portal was saved before parentPassword tracking, fetch fresh profile from Stalker server
        if (!stalkerParentPass) {
          const targetPortalProxy = resolveEffectiveProxyUrl(targetPortal, 'portal');
          const client = new StalkerClient(
            targetPortal.url,
            targetPortal.mac,
            targetPortal.model,
            targetPortal.extras || {},
            targetPortal.token,
            targetPortal.server_url,
            targetPortal.portal_base,
            targetPortal.random,
            targetPortalProxy,
            targetPortal.uaProfile || 'mag',
            resolveEffectiveViewerIp(req, targetPortalProxy)
          );
          if (await client.ensureToken()) {
            const freshProfile = await client.getProfile();
            if (freshProfile) {
              stalkerParentPass = (
                freshProfile.parentPassword ||
                freshProfile.password ||
                ''
              ).trim();
              const state = loadPortalsState();
              const pRef = state.portals.find((p) => p.id === targetPortal!.id);
              if (pRef) {
                pRef.profile = {
                  ...pRef.profile,
                  ...freshProfile,
                };
                savePortalsState(state);
              }
            }
          }
        }

        if (stalkerParentPass) {
          authorized = timingSafeStringMatch(submittedPassword, stalkerParentPass);
        } else {
          // Minimalist Stalker emulator with empty parent_password: accept MAG factory '0000' or account password
          authorized =
            timingSafeStringMatch(submittedPassword, '0000') ||
            verifyPassword(submittedPassword, user.passwordHash);
        }
      } else {
        // Custom M3U-only setup without a Stalker portal: verify NexusSTB account password
        authorized = verifyPassword(submittedPassword, user.passwordHash);
      }

      if (!authorized) {
        const nextCount = (attempt?.count || 0) + 1;
        parentalAttemptTracker.set(clientKey, {
          count: nextCount,
          lockUntil: nextCount >= 5 ? now + 60_000 : 0,
        });
        res.status(403).json({
          error:
            expectedSource === 'stalker'
              ? "Incorrect Parental Control password. Enter your Stalker account's original Parental Control password."
              : 'Incorrect account password.',
        });
        return;
      }

      parentalAttemptTracker.delete(clientKey);
      user.adultFilterEnabled = false;
      saveUserAccount(user);
      scheduleCloudVaultSync();

      // Auto-backfill censored=1 Stalker genres if an already-connected portal was synced before adultGenresSynced!
      const stateForBackfill = loadPortalsState();
      for (const p of stateForBackfill.portals) {
        if (p.type !== 'stalker') continue;
        const store = loadChannelsForPortal(p.id);
        if (store && !store.adultGenresSynced) {
          try {
            const pProxy = resolveEffectiveProxyUrl(p, 'portal');
            const client = new StalkerClient(
              p.url,
              p.mac,
              p.model,
              p.extras || {},
              p.token,
              p.server_url,
              p.portal_base,
              p.random,
              pProxy,
              p.uaProfile || 'mag',
              resolveEffectiveViewerIp(req, pProxy)
            );
            const updatedChannels = await client.syncMissingAdultChannels(store.channels);
            saveChannelsForPortal(p.id, updatedChannels, store.fetched_at, true);
          } catch {
            // ignore backfill network errors; user can manual resync if portal is temporarily offline
          }
        }
      }

      res.json({
        success: true,
        user: formatSafeUser(user, req),
      });
    })
  );

  router.post('/settings', requireAuth, (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const {
      streamProxy,
      useClientIpLowLatency,
      outboundProxy,
      playlistTokenEnabled,
      primaryLanguage,
      secondaryLanguage,
      idleTimeoutMinutes,
      regenerateXorKey,
      regeneratePlaylistToken,
      currentPassword,
      newPassword,
    } = req.body || {};

    const isValidLang = (v: unknown): v is SupportedPriorityLang =>
      v === 'bangla' || v === 'hindi' || v === 'english' || v === 'none';

    const isValidScope = (v: unknown): v is OutboundProxyScope =>
      v === 'all' || v === 'portal_auth' || v === 'streams_only';

    if (typeof streamProxy === 'boolean') {
      user.stream_proxy = streamProxy ? 'active' : 'inactive';
    }
    if (typeof useClientIpLowLatency === 'boolean') {
      user.useClientIpLowLatency = useClientIpLowLatency;
    }
    if (outboundProxy && typeof outboundProxy === 'object') {
      if (typeof outboundProxy.url === 'string') {
        const check = validateProxyUrl(outboundProxy.url);
        if (!check.valid) {
          res.status(400).json({ error: check.error || 'Invalid outbound proxy URL.' });
          return;
        }
        user.outboundProxy.url = check.normalized;
        if (!check.normalized) {
          user.outboundProxy.enabled = false;
        }
      }
      if (typeof outboundProxy.enabled === 'boolean') {
        if (outboundProxy.enabled && !user.outboundProxy.url) {
          res.status(400).json({
            error: 'Enter a valid Proxy Server URL before enabling Outbound Proxy.',
          });
          return;
        }
        user.outboundProxy.enabled = outboundProxy.enabled;
      }
      if (isValidScope(outboundProxy.scope)) {
        user.outboundProxy.scope = outboundProxy.scope;
      }
      if (Array.isArray(outboundProxy.fallbacks)) {
        user.outboundProxy.fallbacks = outboundProxy.fallbacks
          .map((raw: unknown) => validateProxyUrl(String(raw || '')))
          .filter((c: { valid: boolean; normalized: string }) => c.valid && Boolean(c.normalized))
          .map((c: { normalized: string }) => c.normalized)
          .slice(0, 30);
      }
    }
    if (typeof playlistTokenEnabled === 'boolean') {
      user.playlistTokenEnabled = playlistTokenEnabled;
    }
    if (isValidLang(primaryLanguage)) {
      user.primaryLanguage = primaryLanguage;
    }
    if (isValidLang(secondaryLanguage)) {
      user.secondaryLanguage = secondaryLanguage;
    }
    if (
      typeof idleTimeoutMinutes === 'number' &&
      idleTimeoutMinutes >= 0 &&
      idleTimeoutMinutes <= 1440
    ) {
      user.idleTimeoutMinutes = idleTimeoutMinutes;
    }
    if (regenerateXorKey) {
      user.xor_key = generateXorKey(64);
    }
    if (regeneratePlaylistToken) {
      user.playlistToken = generateRandomToken(18);
    }

    let passwordUpdated = false;
    if (newPassword) {
      if (!currentPassword || !verifyPassword(String(currentPassword), user.passwordHash)) {
        res.status(400).json({ error: 'Current password is incorrect.' });
        return;
      }
      if (String(newPassword).length < 4) {
        res.status(400).json({ error: 'New password must be at least 4 characters.' });
        return;
      }
      user.passwordHash = hashPassword(String(newPassword));
      user.sessionEpoch = (user.sessionEpoch || 1) + 1;
      passwordUpdated = true;
    }

    saveUserAccount(user);
    scheduleCloudVaultSync();

    if (passwordUpdated) {
      const freshSid = createSession(user.username);
      res.cookie(SESSION_COOKIE_NAME, freshSid, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: SESSION_MAX_AGE_MS,
        path: '/',
      });
    }

    res.json({
      success: true,
      user: formatSafeUser(user, req),
    });
  });

  // Live Outbound Proxy Connectivity & Exit-IP Diagnostic
  router.post(
    '/test-proxy',
    requireAuth,
    asyncHandler(async (req, res) => {
      const rawProxy = String(req.body?.proxyUrl || '').trim();
      const rawTarget = String(req.body?.targetUrl || '').trim();

      if (!rawProxy) {
        res.status(400).json({ error: 'Enter a Proxy Server URL to test.' });
        return;
      }

      const check = validateProxyUrl(rawProxy);
      if (!check.valid || !check.normalized) {
        res.status(400).json({ error: check.error || 'Invalid proxy URL.' });
        return;
      }

      let customTarget = '';
      if (rawTarget) {
        const cleanTarget = sanitizeStalkerPortalUrl(rawTarget);
        try {
          const parsedT = new URL(cleanTarget);
          const lowerH = parsedT.hostname.toLowerCase();
          if (lowerH !== '169.254.169.254' && lowerH !== 'metadata.google.internal') {
            customTarget = cleanTarget;
          }
        } catch {
          customTarget = '';
        }
      }

      const startedAt = Date.now();

      if (customTarget) {
        let probe = await httpFetchBuffer(customTarget, {
          headers: {
            'User-Agent': MAG_USER_AGENT,
            'Accept-Language': 'en-US,en;q=0.9',
          },
          timeoutMs: 12_000,
          proxyUrl: check.normalized,
        });
        if (probe.statusCode === 403 || probe.statusCode === 503) {
          const retryProbe = await httpFetchBuffer(customTarget, {
            headers: {
              'User-Agent': resolveStalkerUserAgent('chrome-stb'),
              'Accept-Language': 'en-US,en;q=0.9',
            },
            timeoutMs: 10_000,
            proxyUrl: check.normalized,
          });
          if (retryProbe.statusCode > 0 && retryProbe.statusCode !== 407) {
            probe = retryProbe;
          }
        }
        const latencyMs = Date.now() - startedAt;
        if (probe.statusCode === 0 || probe.statusCode === 407) {
          res.status(400).json({
            success: false,
            error: probe.error || `Proxy connection failed (HTTP ${probe.statusCode}).`,
          });
          return;
        }
        if (
          probe.statusCode === 403 &&
          /cloudflare|cf-ray|access denied/i.test(probe.body || '')
        ) {
          res.status(400).json({
            success: false,
            error:
              'Proxy connected, but this proxy IP is ALSO blocked by the portal firewall / Cloudflare (HTTP 403). Use a Residential Proxy in the portal’s country or a Cloudflare Worker Relay.',
          });
          return;
        }
        res.json({
          success: true,
          latencyMs,
          protocol: (check.protocol || 'http').toUpperCase(),
          maskedProxy: check.masked || maskProxyUrl(check.normalized),
          normalizedUrl: check.normalized,
          statusCode: probe.statusCode,
          targetTested: customTarget,
        });
        return;
      }

      // Probe exit IP via lightweight JSON IP echo endpoints
      const ipEndpoints = [
        'http://ip-api.com/json/?fields=status,query,country,countryCode,isp',
        'https://api.ipify.org?format=json',
      ];

      let lastErr = '';
      for (const ep of ipEndpoints) {
        const t0 = Date.now();
        const probe = await httpFetchBuffer(ep, {
          headers: { 'User-Agent': 'NexusSTB-ProxyCheck/2.0' },
          timeoutMs: 10_000,
          proxyUrl: check.normalized,
        });
        const latencyMs = Date.now() - t0;

        if (probe.statusCode === 200 && probe.body) {
          let exitIp = '';
          let country = '';
          let isp = '';
          try {
            const parsed = JSON.parse(probe.body);
            exitIp = String(parsed.query || parsed.ip || '').trim();
            country = String(parsed.countryCode || parsed.country || '').trim();
            isp = String(parsed.isp || '').trim();
          } catch {
            exitIp = probe.body.trim().slice(0, 45);
          }

          res.json({
            success: true,
            latencyMs,
            protocol: (check.protocol || 'http').toUpperCase(),
            maskedProxy: check.masked || maskProxyUrl(check.normalized),
            normalizedUrl: check.normalized,
            statusCode: 200,
            exitIp: exitIp || undefined,
            country: country || undefined,
            isp: isp || undefined,
          });
          return;
        }
        lastErr = probe.error || `HTTP ${probe.statusCode}`;
        if (probe.statusCode === 407) break;
      }

      res.status(400).json({
        success: false,
        error: lastErr || 'Could not reach test endpoint through this proxy.',
      });
    })
  );

  // Parallel Batch Proxy Scanner (Supports Clash/Mihomo YAML `proxies:` blocks & multi-line proxy lists!)
  router.post(
    '/test-proxies-batch',
    requireAuth,
    asyncHandler(async (req, res) => {
      const rawInput = String(req.body?.rawInput || '').trim();
      const rawTarget = String(req.body?.targetUrl || '').trim();

      if (!rawInput) {
        res.status(400).json({
          error: 'Paste a Clash YAML `proxies:` list or multi-line proxy URLs to scan.',
        });
        return;
      }

      const parsedItems = parseProxyBatchInput(rawInput).slice(0, 100);
      if (parsedItems.length === 0) {
        res.status(400).json({
          error: 'No valid HTTP/SOCKS5 proxies found in input.',
        });
        return;
      }

      let customTarget = '';
      if (rawTarget) {
        const cleanTarget = sanitizeStalkerPortalUrl(rawTarget);
        try {
          const parsedT = new URL(cleanTarget);
          const lowerH = parsedT.hostname.toLowerCase();
          if (lowerH !== '169.254.169.254' && lowerH !== 'metadata.google.internal') {
            customTarget = parsedT.toString();
          }
        } catch {
          customTarget = '';
        }
      }

      const probeUrl =
        customTarget || 'http://ip-api.com/json/?fields=status,query,countryCode,isp';

      const probeSingle = async (entry: { name: string; proxyUrl: string }) => {
        const check = validateProxyUrl(entry.proxyUrl);
        if (!check.valid || !check.normalized) {
          return {
            name: entry.name,
            proxyUrl: entry.proxyUrl,
            maskedProxy: maskProxyUrl(entry.proxyUrl),
            protocol: 'INVALID',
            online: false,
            latencyMs: 0,
            statusCode: 0,
            error: check.error || 'Invalid proxy URL',
          };
        }

        const t0 = Date.now();
        const probe = await httpFetchBuffer(probeUrl, {
          headers: {
            'User-Agent': resolveStalkerUserAgent('chrome-stb'),
            'Accept-Language': 'en-US,en;q=0.9',
          },
          timeoutMs: 6_500,
          proxyUrl: check.normalized,
        });
        const latencyMs = Date.now() - t0;

        let exitIp: string | undefined;
        let country: string | undefined;
        let isp: string | undefined;

        if (!customTarget && probe.statusCode === 200 && probe.body) {
          try {
            const j = JSON.parse(probe.body);
            exitIp = String(j.query || j.ip || '').trim() || undefined;
            country = String(j.countryCode || '').trim() || undefined;
            isp = String(j.isp || '').trim() || undefined;
          } catch {
            // ignore
          }
        }

        const isCfBlock =
          probe.statusCode === 403 &&
          /cloudflare|cf-ray|access denied/i.test(probe.body || '');

        const online =
          probe.statusCode > 0 &&
          probe.statusCode !== 407 &&
          probe.statusCode < 500 &&
          !isCfBlock;

        return {
          name: entry.name,
          proxyUrl: check.normalized,
          maskedProxy: check.masked || maskProxyUrl(check.normalized),
          protocol: (check.protocol || 'http').toUpperCase(),
          online,
          latencyMs,
          statusCode: probe.statusCode,
          exitIp,
          country,
          isp,
          error: online
            ? undefined
            : isCfBlock
              ? 'Blocked by portal Cloudflare (HTTP 403)'
              : probe.error || `HTTP ${probe.statusCode}`,
        };
      };

      const results: Array<Awaited<ReturnType<typeof probeSingle>>> = new Array(
        parsedItems.length
      );
      let cursor = 0;
      const concurrency = Math.min(12, parsedItems.length);
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (cursor < parsedItems.length) {
            const idx = cursor++;
            results[idx] = await probeSingle(parsedItems[idx]);
          }
        })
      );

      results.sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1;
        return a.latencyMs - b.latencyMs;
      });

      const onlineList = results.filter((r) => r.online);
      res.json({
        success: true,
        total: results.length,
        onlineCount: onlineList.length,
        fastest: onlineList[0] || null,
        results,
      });
    })
  );

  router.post('/favorites', requireAuth, (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const portalId = String(req.body?.portalId || '').trim();
    const channelId = String(req.body?.channelId || '').trim();
    if (!portalId || !channelId) {
      res.status(400).json({ error: 'portalId and channelId are required.' });
      return;
    }

    const current = new Set(user.favorites[portalId] || []);
    let isFavorite = false;
    if (current.has(channelId)) {
      current.delete(channelId);
      isFavorite = false;
    } else {
      current.add(channelId);
      isFavorite = true;
    }
    user.favorites[portalId] = Array.from(current);
    saveUserAccount(user);

    res.json({
      success: true,
      isFavorite,
      favorites: user.favorites,
    });
  });

  router.post('/recent', requireAuth, (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const portalId = String(req.body?.portalId || '').trim();
    const channelId = String(req.body?.channelId || '').trim();
    if (!portalId || !channelId) {
      res.status(400).json({ error: 'portalId and channelId are required.' });
      return;
    }

    const filtered = (user.recentChannels || []).filter(
      (r) => !(r.portalId === portalId && r.channelId === channelId)
    );
    filtered.unshift({ portalId, channelId, watchedAt: Date.now() });
    user.recentChannels = filtered.slice(0, 30);
    saveUserAccount(user);

    res.json({
      success: true,
      recentChannels: user.recentChannels,
    });
  });

  return router;
}
