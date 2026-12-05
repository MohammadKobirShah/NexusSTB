import crypto from 'node:crypto';
import type { Request } from 'express';
import { extractViewerPublicIp } from './clientIpHelper.js';

export type ViewerRole = 'admin' | 'client' | 'public';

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

const VIEWER_ACTIVE_TTL_MS = 3 * 60 * 1000; // 3 minutes rolling live window
const KICK_LOCKOUT_MS = 10 * 60 * 1000; // 10-minute cooldown when kicked by Admin

const activeViewers = new Map<string, ActiveViewerRecord>();
const kickedViewerKeys = new Map<string, number>();

export function getCallerRawIp(req: Request): string {
  const pubIp = extractViewerPublicIp(req);
  if (pubIp) return pubIp;

  const xff = req.headers['x-forwarded-for'];
  const firstXff = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
  if (firstXff) return firstXff.replace(/^::ffff:/i, '');

  const sock = (req.socket?.remoteAddress || req.ip || '127.0.0.1').trim();
  return sock.replace(/^::ffff:/i, '');
}

export function isCallerIpBlocked(ip: string, blockedIps: string[]): boolean {
  if (!ip || !Array.isArray(blockedIps) || blockedIps.length === 0) return false;
  const normalized = ip.trim().toLowerCase();
  return blockedIps.some((b) => b.trim().toLowerCase() === normalized);
}

export function classifyViewerDevice(uaRaw?: string): string {
  const ua = (uaRaw || '').toLowerCase();
  if (!ua) return 'IPTV Player';
  if (ua.includes('tivimate')) return 'TiviMate';
  if (ua.includes('ott navigator') || ua.includes('ott-navigator')) return 'OTT Navigator';
  if (ua.includes('vlc') || ua.includes('libvlc')) return 'VLC Player';
  if (ua.includes('kodi')) return 'Kodi PVR';
  if (ua.includes('lavf') || ua.includes('ffmpeg') || ua.includes('mpv')) return 'FFmpeg / MPV';
  if (ua.includes('infobox') || ua.includes('mag25') || ua.includes('qtembedded')) return 'MAG Set-Top Box';
  if (
    ua.includes('smart-tv') ||
    ua.includes('smarttv') ||
    ua.includes('googletv') ||
    ua.includes('android tv') ||
    ua.includes('aftm') ||
    ua.includes('bravia') ||
    ua.includes('web0s') ||
    ua.includes('tizen')
  ) {
    return 'Smart TV / Android TV';
  }
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ios')) return 'iOS Safari';
  if (ua.includes('android')) return 'Android Mobile';
  if (ua.includes('edg/')) return 'Edge Desktop';
  if (ua.includes('chrome/')) return 'Chrome Desktop';
  if (ua.includes('firefox/')) return 'Firefox Desktop';
  if (ua.includes('safari/')) return 'Safari macOS';
  return 'Web / IPTV Client';
}

export function computeViewerKey(
  req: Request,
  role: ViewerRole,
  sessionIdentifier?: string,
  clientId?: string
): string {
  const ip = getCallerRawIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 140);
  const seed =
    role === 'client' && clientId
      ? `client:${clientId}:${ip}`
      : sessionIdentifier
      ? `${role}:${sessionIdentifier}:${ip}`
      : `${role}:${ip}:${ua}`;
  return (
    `${role}_` +
    crypto.createHash('sha1').update(seed).digest('hex').slice(0, 14)
  );
}

function pruneStaleViewers(): void {
  const now = Date.now();
  for (const [key, rec] of activeViewers.entries()) {
    if (now - rec.lastSeenAt > VIEWER_ACTIVE_TTL_MS) {
      activeViewers.delete(key);
    }
  }
  for (const [key, until] of kickedViewerKeys.entries()) {
    if (now > until) {
      kickedViewerKeys.delete(key);
    }
  }
}

export function isViewerKeyKicked(viewerKey: string): boolean {
  pruneStaleViewers();
  const until = kickedViewerKeys.get(viewerKey);
  if (!until) return false;
  if (Date.now() > until) {
    kickedViewerKeys.delete(viewerKey);
    return false;
  }
  return true;
}

export function kickViewerByKey(viewerKey: string): boolean {
  const existed = activeViewers.delete(viewerKey);
  kickedViewerKeys.set(viewerKey, Date.now() + KICK_LOCKOUT_MS);
  return existed;
}

export function kickAllSessionsForClientId(clientId: string): number {
  let count = 0;
  for (const [key, rec] of activeViewers.entries()) {
    if (rec.clientId === clientId) {
      activeViewers.delete(key);
      kickedViewerKeys.set(key, Date.now() + KICK_LOCKOUT_MS);
      count++;
    }
  }
  return count;
}

export function countActiveConnectionsForClient(
  clientId: string,
  excludeViewerKey?: string
): number {
  pruneStaleViewers();
  let count = 0;
  for (const rec of activeViewers.values()) {
    if (rec.clientId === clientId && rec.viewerKey !== excludeViewerKey) {
      count++;
    }
  }
  return count;
}

export function countActivePublicViewers(excludeViewerKey?: string): number {
  pruneStaleViewers();
  let count = 0;
  for (const rec of activeViewers.values()) {
    if (rec.role === 'public' && rec.viewerKey !== excludeViewerKey) {
      count++;
    }
  }
  return count;
}

export function recordViewerActivity(params: {
  req: Request;
  role: ViewerRole;
  username: string;
  clientId?: string;
  sessionIdentifier?: string;
  portalId?: string;
  portalName?: string;
  channelId?: string;
  channelName?: string;
  deliveryMode?: string;
}): ActiveViewerRecord {
  pruneStaleViewers();
  const now = Date.now();
  const viewerKey = computeViewerKey(
    params.req,
    params.role,
    params.sessionIdentifier,
    params.clientId
  );
  const existing = activeViewers.get(viewerKey);
  const ua = String(params.req.headers['user-agent'] || '').slice(0, 200);
  const ip = getCallerRawIp(params.req);

  const updated: ActiveViewerRecord = {
    viewerKey,
    role: params.role,
    clientId: params.clientId || existing?.clientId,
    username: params.username,
    ip,
    deviceLabel: classifyViewerDevice(ua),
    userAgent: ua,
    portalId: params.portalId ?? existing?.portalId,
    portalName: params.portalName ?? existing?.portalName,
    channelId: params.channelId ?? existing?.channelId,
    channelName: params.channelName ?? existing?.channelName,
    deliveryMode: params.deliveryMode ?? existing?.deliveryMode,
    connectedAt: existing?.connectedAt || now,
    lastSeenAt: now,
  };
  activeViewers.set(viewerKey, updated);
  return updated;
}

export function listActiveViewers(): ActiveViewerRecord[] {
  pruneStaleViewers();
  return Array.from(activeViewers.values()).sort(
    (a, b) => b.lastSeenAt - a.lastSeenAt
  );
}
