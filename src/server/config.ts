import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';

export const PORT = Number(process.env.PORT || 3000);
export const HOST = process.env.HOST || '0.0.0.0';
export const IS_PROD = process.env.NODE_ENV === 'production';

function resolveDefaultDataDir(): string {
  if (process.env.DATA_DIR) {
    return path.resolve(process.cwd(), process.env.DATA_DIR);
  }
  // Auto-detect Render / Cloud persistent disk mount at /var/data if available and writable
  try {
    if (fs.existsSync('/var/data')) {
      fs.accessSync('/var/data', fs.constants.W_OK);
      return '/var/data/nexusstb';
    }
  } catch {
    // fallback to local ./data
  }
  return path.resolve(process.cwd(), 'data');
}

export const DATA_DIR = resolveDefaultDataDir();
export const USERS_FILE = path.join(DATA_DIR, 'users_account.json');
export const PORTALS_FILE = path.join(DATA_DIR, 'portals.json');
export const LEGACY_PORTAL_FILE = path.join(DATA_DIR, 'portal.json');
export const LEGACY_CHANNELS_FILE = path.join(DATA_DIR, 'channels.json');

export function channelsFileFor(portalId: string): string {
  const safeId = portalId.replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(DATA_DIR, `channels_${safeId}.json`);
}

export const SUPPORTED_STB_MODELS = [
  'MAG250',
  'MAG254',
  'MAG256',
  'MAG270',
  'MAG275',
  'MAG322',
  'MAG324',
  'MAG349',
  'MAG351',
  'MAG420',
  'MAG424',
  'MAG520',
  'MAG524',
] as const;

export const MAG_USER_AGENT =
  'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3';

export function getPublicBaseUrl(req: Request): string {
  const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim();
  const proto = forwardedProto || req.protocol || 'http';
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim();
  const host = forwardedHost || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}
