export type DrmScheme = 'clearkey' | 'widevine' | 'playready' | 'fairplay' | 'aes-128';

export interface ChannelDrmConfig {
  scheme: DrmScheme;
  kodiLicenseType?: string;
  rawLicenseKey?: string;
  clearKeys?: Record<string, string>;
  licenseUrl?: string;
  proxiedLicenseUrl?: string;
  licenseHeaders?: Record<string, string>;
  serverCertificate?: string;
  manifestType?: 'mpd' | 'hls' | 'ism';
}

export function base64UrlToHex(b64u: string): string {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64')
    .toString('hex')
    .toLowerCase();
}

export function hexToBase64Url(hex: string): string {
  return Buffer.from(hex.replace(/[^0-9a-fA-F]/g, ''), 'hex')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Parses URL-encoded header query strings used by Kodi pipe syntax and #KODIPROP stream_headers:
 * e.g. "User-Agent=Mozilla%2F5.0&Referer=https%3A%2F%2Fexample.com"
 */
export function parseHeaderQueryPairs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || !raw.trim()) return out;

  for (const part of raw.split('&')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const rawKey = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!rawKey) continue;
    try {
      out[decodeURIComponent(rawKey)] = decodeURIComponent(rawVal.replace(/\+/g, '%20'));
    } catch {
      out[rawKey] = rawVal;
    }
  }
  return out;
}

/**
 * Encodes headers into Kodi pipe / stream_headers query string format.
 */
export function encodeKodiHeaderPairs(headers?: Record<string, string>): string {
  if (!headers) return '';
  const entries = Object.entries(headers).filter(([k, v]) => Boolean(k && v));
  if (entries.length === 0) return '';
  return entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

/**
 * Splits a Kodi pipe URL (`https://cdn.example.com/live.mpd|User-Agent=...&Referer=...`)
 * into a clean HTTP(S) URL and parsed request headers.
 */
export function splitKodiPipeUrl(rawLine: string): {
  url: string;
  headers: Record<string, string>;
} {
  const pipeIdx = rawLine.indexOf('|');
  if (pipeIdx < 0) {
    return { url: rawLine.trim(), headers: {} };
  }
  const cleanUrl = rawLine.slice(0, pipeIdx).trim();
  const pipePart = rawLine.slice(pipeIdx + 1).trim();
  return {
    url: cleanUrl,
    headers: parseHeaderQueryPairs(pipePart),
  };
}

export function normalizeLicenseScheme(rawType: string): {
  scheme: DrmScheme;
  kodiLicenseType: string;
} | null {
  const lower = rawType.trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes('clearkey') || lower === 'org.w3.clearkey') {
    return { scheme: 'clearkey', kodiLicenseType: 'org.w3.clearkey' };
  }
  if (lower.includes('widevine') || lower === 'com.widevine.alpha') {
    return { scheme: 'widevine', kodiLicenseType: 'com.widevine.alpha' };
  }
  if (lower.includes('playready') || lower === 'com.microsoft.playready') {
    return { scheme: 'playready', kodiLicenseType: 'com.microsoft.playready' };
  }
  if (lower.includes('fairplay') || lower.includes('apple.fps')) {
    return { scheme: 'fairplay', kodiLicenseType: 'com.apple.fps.1_0' };
  }
  if (lower.includes('aes')) {
    return { scheme: 'aes-128', kodiLicenseType: rawType.trim() };
  }
  return null;
}

/**
 * Parses ClearKey definitions in any common IPTV/Kodi format:
 * 1. Hex pair(s): `kidHex:keyHex` or `kid1:key1,kid2:key2` (dashed UUIDs also supported)
 * 2. Inline JWK JSON: `{"keys":[{"kty":"oct","k":"...","kid":"..."}]}`
 * 3. Data URI: `data:application/json;base64,...`
 */
export function parseClearKeyValue(rawKey: string): {
  clearKeys?: Record<string, string>;
  licenseUrl?: string;
  licenseHeaders?: Record<string, string>;
} {
  const trimmed = rawKey.trim();
  if (!trimmed) return {};

  // Remote ClearKey License Server URL (with optional |Headers)
  if (/^https?:\/\//i.test(trimmed)) {
    const [urlPart, headerPart] = trimmed.split('|');
    return {
      licenseUrl: urlPart.trim(),
      licenseHeaders: headerPart ? parseHeaderQueryPairs(headerPart) : undefined,
    };
  }

  // data:application/json;base64,...
  let jsonCandidate = trimmed;
  if (trimmed.toLowerCase().startsWith('data:')) {
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx > 0) {
      const meta = trimmed.slice(0, commaIdx).toLowerCase();
      const payload = trimmed.slice(commaIdx + 1);
      jsonCandidate = meta.includes('base64')
        ? Buffer.from(payload, 'base64').toString('utf8')
        : decodeURIComponent(payload);
    }
  }

  // JWK JSON ClearKey format
  if (jsonCandidate.startsWith('{')) {
    try {
      const parsed = JSON.parse(jsonCandidate) as {
        keys?: Array<{ kid?: string; k?: string }>;
      };
      if (Array.isArray(parsed.keys) && parsed.keys.length > 0) {
        const clearKeys: Record<string, string> = {};
        for (const entry of parsed.keys) {
          if (entry.kid && entry.k) {
            const kidHex = base64UrlToHex(entry.kid);
            const keyHex = base64UrlToHex(entry.k);
            if (kidHex && keyHex) {
              clearKeys[kidHex] = keyHex;
            }
          }
        }
        if (Object.keys(clearKeys).length > 0) {
          return { clearKeys };
        }
      }
    } catch {
      // fall through to hex pair check
    }
  }

  // Hex kid:key or kid1:key1,kid2:key2
  const clearKeys: Record<string, string> = {};
  for (const pair of trimmed.split(',')) {
    const colonIdx = pair.indexOf(':');
    if (colonIdx <= 0) continue;
    const kidClean = pair
      .slice(0, colonIdx)
      .replace(/-/g, '')
      .trim()
      .toLowerCase();
    const keyClean = pair
      .slice(colonIdx + 1)
      .replace(/-/g, '')
      .trim()
      .toLowerCase();
    if (/^[0-9a-f]{16,64}$/.test(kidClean) && /^[0-9a-f]{16,64}$/.test(keyClean)) {
      clearKeys[kidClean] = keyClean;
    }
  }

  if (Object.keys(clearKeys).length > 0) {
    return { clearKeys };
  }
  return {};
}

export function normalizeManifestType(
  rawManifest?: string
): 'mpd' | 'hls' | 'ism' | undefined {
  const clean = (rawManifest || '').trim().toLowerCase();
  if (clean === 'mpd' || clean === 'dash' || clean === 'application/dash+xml') {
    return 'mpd';
  }
  if (clean === 'hls' || clean === 'm3u8' || clean === 'application/x-mpegurl') {
    return 'hls';
  }
  if (clean === 'ism') {
    return 'ism';
  }
  return undefined;
}

/**
 * Unwraps Markdown link formatting (`[https://...](https://...)` or `<https://...>`)
 * that chat apps / browsers often inject when users copy-paste M3U snippets.
 */
export function unwrapMarkdownUrl(input: string): string {
  if (!input) return '';
  return input
    .trim()
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi, '$2')
    .replace(/<(https?:\/\/[^>\s]+)>/gi, '$1')
    .trim();
}

function resolveMaybeRelativeUrl(rawUrl: string, baseUrl?: string): string {
  const trimmed = unwrapMarkdownUrl(rawUrl);
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (baseUrl && /^https?:\/\//i.test(baseUrl)) {
    try {
      return new URL(trimmed, baseUrl).toString();
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

/**
 * Parses Kodi license_key for Widevine / PlayReady / FairPlay / ClearKey:
 * Supports Kodi's `URL|Header1=Val1&Header2=Val2|R{SSM}|` syntax.
 */
export function buildDrmConfigFromProps(
  props: {
    licenseType?: string;
    licenseKey?: string;
    manifestType?: string;
    serverCertificate?: string;
  },
  baseUrl?: string
): ChannelDrmConfig | undefined {
  const rawType = (props.licenseType || '').trim();
  const rawKey = unwrapMarkdownUrl(props.licenseKey || '');
  const manifestType = normalizeManifestType(props.manifestType);

  let normalized = normalizeLicenseScheme(rawType);

  // Auto-infer ClearKey or Widevine if license_key was provided without license_type
  if (!normalized && rawKey) {
    const ckProbe = parseClearKeyValue(rawKey);
    if (ckProbe.clearKeys) {
      normalized = { scheme: 'clearkey', kodiLicenseType: 'org.w3.clearkey' };
    } else if (/^(https?:\/\/|\/)/i.test(rawKey)) {
      normalized = { scheme: 'widevine', kodiLicenseType: 'com.widevine.alpha' };
    }
  }

  if (!normalized) {
    return undefined;
  }

  const config: ChannelDrmConfig = {
    scheme: normalized.scheme,
    kodiLicenseType: normalized.kodiLicenseType,
    rawLicenseKey: rawKey || undefined,
    manifestType,
    serverCertificate: props.serverCertificate?.trim() || undefined,
  };

  if (normalized.scheme === 'clearkey' && rawKey) {
    const ck = parseClearKeyValue(rawKey);
    if (ck.clearKeys) config.clearKeys = ck.clearKeys;
    if (ck.licenseUrl) {
      config.licenseUrl = resolveMaybeRelativeUrl(ck.licenseUrl, baseUrl);
    } else if (rawKey.startsWith('/') && baseUrl) {
      const [relPart, hdrPart] = rawKey.split('|');
      config.licenseUrl = resolveMaybeRelativeUrl(relPart, baseUrl);
      if (hdrPart) config.licenseHeaders = parseHeaderQueryPairs(hdrPart);
    }
    if (ck.licenseHeaders && Object.keys(ck.licenseHeaders).length > 0) {
      config.licenseHeaders = ck.licenseHeaders;
    }
    return config;
  }

  if (rawKey) {
    // Kodi syntax: LicenseURL|Headers|PostData|Response
    const parts = rawKey.split('|');
    const urlCandidate = resolveMaybeRelativeUrl(parts[0]?.trim() || '', baseUrl);
    if (/^https?:\/\//i.test(urlCandidate)) {
      config.licenseUrl = urlCandidate;
    }
    const headerPart = parts[1]?.trim() || '';
    if (headerPart) {
      const parsedHeaders = parseHeaderQueryPairs(headerPart);
      if (Object.keys(parsedHeaders).length > 0) {
        config.licenseHeaders = parsedHeaders;
      }
    }
  }

  return config;
}

/**
 * Formats ClearKey map into JWK Set JSON (supported by both W3C EME & Kodi InputStream Adaptive).
 */
export function clearKeysToJwkJson(clearKeys: Record<string, string>): string {
  const keys = Object.entries(clearKeys).map(([kidHex, keyHex]) => ({
    kty: 'oct',
    kid: hexToBase64Url(kidHex),
    k: hexToBase64Url(keyHex),
  }));
  return JSON.stringify({ keys, type: 'temporary' });
}

/**
 * Formats #KODIPROP and #EXTVLCOPT lines for Kodi PVR IPTV Simple Client + TiviMate + OTT Navigator.
 */
export function formatKodiPropsForM3u(opts: {
  drm?: ChannelDrmConfig;
  manifestType?: 'mpd' | 'hls' | 'ism';
  streamHeaders?: Record<string, string>;
  streamUrl: string;
  kodiMode: boolean;
  proxiedLicenseEndpoint?: string;
}): string[] {
  const lines: string[] = [];
  const { drm, manifestType, streamHeaders, streamUrl, kodiMode, proxiedLicenseEndpoint } =
    opts;

  const effectiveManifest = drm?.manifestType || manifestType;
  const lowerUrl = streamUrl.toLowerCase();
  const lowerPath = lowerUrl.split('?')[0];
  const isDash =
    effectiveManifest === 'mpd' ||
    lowerPath.endsWith('.mpd') ||
    /\/mpd(?:\/|$)/.test(lowerPath) ||
    lowerUrl.includes('.mpd?') ||
    lowerUrl.includes('manifest=mpd');

  if (drm || isDash || effectiveManifest === 'ism') {
    lines.push('#KODIPROP:inputstream=inputstream.adaptive');
    lines.push(
      `#KODIPROP:inputstream.adaptive.manifest_type=${isDash ? 'mpd' : effectiveManifest || 'hls'}`
    );

    if (drm) {
      const licType =
        drm.kodiLicenseType ||
        (drm.scheme === 'clearkey'
          ? 'org.w3.clearkey'
          : drm.scheme === 'widevine'
            ? 'com.widevine.alpha'
            : drm.scheme === 'playready'
              ? 'com.microsoft.playready'
              : 'com.apple.fps.1_0');
      lines.push(`#KODIPROP:inputstream.adaptive.license_type=${licType}`);

      if (drm.scheme === 'clearkey' && drm.clearKeys && Object.keys(drm.clearKeys).length > 0) {
        // Kodi InputStream Adaptive natively supports hex kid:key (single or comma-separated)
        const hexPairs = Object.entries(drm.clearKeys)
          .map(([kid, key]) => `${kid}:${key}`)
          .join(',');
        lines.push(`#KODIPROP:inputstream.adaptive.license_key=${hexPairs}`);
      } else if (proxiedLicenseEndpoint && drm.licenseUrl) {
        if (drm.scheme === 'clearkey') {
          lines.push(`#KODIPROP:inputstream.adaptive.license_key=${proxiedLicenseEndpoint}`);
        } else {
          lines.push(
            `#KODIPROP:inputstream.adaptive.license_key=${proxiedLicenseEndpoint}|Content-Type=application/octet-stream|R{SSM}|`
          );
        }
      } else if (drm.rawLicenseKey) {
        lines.push(`#KODIPROP:inputstream.adaptive.license_key=${drm.rawLicenseKey}`);
      } else if (drm.licenseUrl) {
        const hdr = encodeKodiHeaderPairs(drm.licenseHeaders);
        lines.push(
          `#KODIPROP:inputstream.adaptive.license_key=${drm.licenseUrl}|${hdr}|R{SSM}|`
        );
      }

      if (drm.serverCertificate) {
        lines.push(
          `#KODIPROP:inputstream.adaptive.server_certificate=${drm.serverCertificate}`
        );
      }
    }
  } else if (kodiMode) {
    // Smooth live playback hint for Kodi PVR IPTV Simple Client + FFmpegDirect
    lines.push('#KODIPROP:inputstream=inputstream.ffmpegdirect');
    lines.push('#KODIPROP:inputstream.ffmpegdirect.is_realtime_stream=true');
    lines.push('#KODIPROP:inputstream.ffmpegdirect.open_mode=ffmpeg');
  }

  if (streamHeaders && Object.keys(streamHeaders).length > 0) {
    const encodedHdrs = encodeKodiHeaderPairs(streamHeaders);
    if (encodedHdrs && (drm || isDash || kodiMode)) {
      lines.push(`#KODIPROP:inputstream.adaptive.stream_headers=${encodedHdrs}`);
    }
    const ua = streamHeaders['User-Agent'] || streamHeaders['user-agent'];
    const ref = streamHeaders['Referer'] || streamHeaders['referer'];
    if (ua) lines.push(`#EXTVLCOPT:http-user-agent=${ua}`);
    if (ref) lines.push(`#EXTVLCOPT:http-referrer=${ref}`);
  }

  return lines;
}
