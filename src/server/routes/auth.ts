import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  SESSION_COOKIE_NAME,
  createInitialUserAccount,
  createSession,
  destroySession,
  loadUserAccount,
  saveUserAccount,
  validateSession,
} from '../storage.js';
import {
  generateRandomToken,
  generateXorKey,
  hashPassword,
  verifyPassword,
} from '../crypto.js';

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

function formatSafeUser(user: NonNullable<ReturnType<typeof loadUserAccount>>) {
  return {
    username: user.username,
    streamProxy: user.stream_proxy === 'active',
    xorKeyPreview: `${user.xor_key.slice(0, 8)}••••••••••••••••${user.xor_key.slice(-6)}`,
    playlistTokenEnabled: user.playlistTokenEnabled,
    playlistToken: user.playlistToken,
    idleTimeoutMinutes: user.idleTimeoutMinutes,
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

    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const check = validateSession(sid, true);
    if (!check.valid) {
      if (sid) {
        res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
      }
      res.json({
        isSetupRequired: false,
        authenticated: false,
        expired: Boolean(check.expired),
      });
      return;
    }

    res.json({
      isSetupRequired: false,
      authenticated: true,
      user: formatSafeUser(user),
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
      path: '/',
    });

    res.json({
      success: true,
      authenticated: true,
      user: formatSafeUser(user),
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

    if (user.username !== username || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const sid = createSession(user.username);
    res.cookie(SESSION_COOKIE_NAME, sid, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    });

    res.json({
      success: true,
      authenticated: true,
      user: formatSafeUser(user),
    });
  });

  router.post('/logout', (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    destroySession(sid);
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ success: true });
  });

  router.post('/heartbeat', requireAuth, (_req, res) => {
    res.json({ ok: true, ts: Date.now() });
  });

  router.post('/settings', requireAuth, (req, res) => {
    const user = loadUserAccount();
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const {
      streamProxy,
      playlistTokenEnabled,
      idleTimeoutMinutes,
      regenerateXorKey,
      regeneratePlaylistToken,
      currentPassword,
      newPassword,
    } = req.body || {};

    if (typeof streamProxy === 'boolean') {
      user.stream_proxy = streamProxy ? 'active' : 'inactive';
    }
    if (typeof playlistTokenEnabled === 'boolean') {
      user.playlistTokenEnabled = playlistTokenEnabled;
    }
    if (typeof idleTimeoutMinutes === 'number' && idleTimeoutMinutes >= 0 && idleTimeoutMinutes <= 1440) {
      user.idleTimeoutMinutes = idleTimeoutMinutes;
    }
    if (regenerateXorKey) {
      user.xor_key = generateXorKey(64);
    }
    if (regeneratePlaylistToken) {
      user.playlistToken = generateRandomToken(18);
    }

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
    }

    saveUserAccount(user);
    res.json({
      success: true,
      user: formatSafeUser(user),
    });
  });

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
