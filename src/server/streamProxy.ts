import type { Request, Response } from 'express';
import zlib from 'node:zlib';
import { URL } from 'node:url';
import { getPublicBaseUrl, MAG_USER_AGENT, PORT } from './config.js';
import { xorDecode, xorEncode } from './crypto.js';
import { httpFetchBuffer, openUpstreamStream } from './httpHelper.js';

export interface ProxyTargetDescriptor {
  url: string;
  headers?: Record<string, string>;
  defaultQuery?: string;
}

export function encodeProxyTarget(
  url: string,
  xorKey: string,
  headers?: Record<string, string>,
  defaultQuery?: string
): string {
  const hasHeaders = Boolean(headers && Object.keys(headers).length > 0);
  const cleanQuery = defaultQuery ? defaultQuery.replace(/^\?/, '') : '';
  if (hasHeaders || cleanQuery) {
    return xorEncode(
      JSON.stringify({
        u: url,
        ...(hasHeaders ? { h: headers } : {}),
        ...(cleanQuery ? { q: cleanQuery } : {}),
      }),
      xorKey
    );
  }
  return xorEncode(url, xorKey);
}

export function decodeProxyTarget(
  token: string,
  xorKey: string
): ProxyTargetDescriptor | null {
  const raw = xorDecode(token, xorKey);
  if (!raw) return null;
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as {
        u?: string;
        h?: Record<string, string>;
        q?: string;
      };
      if (typeof parsed.u === 'string' && parsed.u) {
        return {
          url: parsed.u,
          headers: parsed.h,
          defaultQuery: parsed.q,
        };
      }
    } catch {
      return null;
    }
  }
  return { url: raw };
}

export function encodeUrlSafeXor(
  url: string,
  xorKey: string,
  headers?: Record<string, string>,
  defaultQuery?: string
): string {
  return encodeProxyTarget(url, xorKey, headers, defaultQuery)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function decodeUrlSafeXor(
  urlSafeToken: string,
  xorKey: string
): ProxyTargetDescriptor | null {
  const b64 = urlSafeToken.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (b64.length % 4)) % 4;
  return decodeProxyTarget(b64 + '='.repeat(pad), xorKey);
}

export function isSafeStreamTarget(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    // Block cloud metadata endpoints (SSRF protection)
    const host = parsed.hostname.toLowerCase();
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
      return false;
    }
    // Allow local loopback ONLY for the built-in Demo Stalker Portal path
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
      const portNum = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
      if (portNum === PORT && parsed.pathname.startsWith('/demo-stalker/')) {
        return true;
      }
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function getStreamHeaders(extraHeaders?: Record<string, string>): Record<string, string> {
  return {
    'User-Agent': MAG_USER_AGENT,
    Accept: '*/*',
    'Accept-Encoding': 'identity',
    Connection: 'keep-alive',
    ...extraHeaders,
  };
}

function isLikelySegmentUri(uri: string): boolean {
  try {
    const clean = uri.split('?')[0].toLowerCase();
    return (
      clean.endsWith('.ts') ||
      clean.endsWith('.m4s') ||
      clean.endsWith('.aac') ||
      clean.endsWith('.mp4') ||
      clean.endsWith('.m4a') ||
      clean.endsWith('.cmfv') ||
      clean.endsWith('.cmfa') ||
      clean.endsWith('.vtt') ||
      (clean.includes('/seg') &&
        !clean.endsWith('.m3u8') &&
        !clean.endsWith('.m3u') &&
        !clean.endsWith('.mpd'))
    );
  } catch {
    return false;
  }
}

export function rewriteHlsManifest(
  manifestText: string,
  sourceUrl: string,
  proxyEndpoint: string,
  xorKey: string,
  customHeaders?: Record<string, string>
): string {
  const lines = manifestText.split(/\r?\n/);
  const outLines: string[] = [];

  let expectSegmentNext = false;
  let expectVariantNext = false;

  const resolveAgainstSource = (ref: string): string => {
    try {
      return new URL(ref.trim(), sourceUrl).toString();
    } catch {
      return ref.trim();
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      outLines.push('');
      continue;
    }

    if (line.startsWith('#')) {
      if (line.startsWith('#EXTINF:')) {
        expectSegmentNext = true;
        expectVariantNext = false;
        outLines.push(line);
        continue;
      }

      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        expectVariantNext = true;
        expectSegmentNext = false;
        outLines.push(line);
        continue;
      }

      // Rewrite URI="..." inside #EXT-X-KEY, #EXT-X-SESSION-KEY, #EXT-X-MAP, #EXT-X-PART, #EXT-X-MEDIA, #EXT-X-I-FRAME-STREAM-INF
      if (line.includes('URI="')) {
        const isKeyTag =
          line.startsWith('#EXT-X-KEY:') || line.startsWith('#EXT-X-SESSION-KEY:');
        const isBinarySegmentTag =
          line.startsWith('#EXT-X-MAP:') ||
          line.startsWith('#EXT-X-PART:') ||
          line.startsWith('#EXT-X-PRELOAD-HINT:');

        const rewrittenTag = line.replace(/URI="([^"]+)"/g, (_match, innerUri: string) => {
          // Preserve inline skd:// (FairPlay) or data:application/octet-stream Widevine/PlayReady PSSH URIs!
          const lowerUri = innerUri.trim().toLowerCase();
          if (lowerUri.startsWith('data:') || lowerUri.startsWith('skd://')) {
            return `URI="${innerUri}"`;
          }
          const fullUri = resolveAgainstSource(innerUri);
          const enc = encodeURIComponent(
            encodeProxyTarget(fullUri, xorKey, customHeaders)
          );
          if (isKeyTag) {
            return `URI="${proxyEndpoint}?key=${enc}"`;
          }
          if (isBinarySegmentTag) {
            return `URI="${proxyEndpoint}?segment=${enc}"`;
          }
          return `URI="${proxyEndpoint}?chunks=${enc}"`;
        });

        outLines.push(rewrittenTag);
        continue;
      }

      outLines.push(line);
      continue;
    }

    // Non-comment URI line (either media segment or variant sub-manifest)
    const fullUrl = resolveAgainstSource(line);
    const enc = encodeURIComponent(encodeProxyTarget(fullUrl, xorKey, customHeaders));

    const treatAsSegment =
      expectSegmentNext || (!expectVariantNext && isLikelySegmentUri(line));

    if (treatAsSegment) {
      outLines.push(`${proxyEndpoint}?segment=${enc}`);
    } else {
      outLines.push(`${proxyEndpoint}?chunks=${enc}`);
    }

    expectSegmentNext = false;
    expectVariantNext = false;
  }

  return outLines.join('\n');
}

function unescapeXmlUrl(val: string): string {
  return val
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function escapeXmlUrl(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function extractUrlQuery(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return u.search ? u.search.slice(1) : '';
  } catch {
    const qIdx = rawUrl.indexOf('?');
    return qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '';
  }
}

function getBaseDirectoryUrl(manifestUrl: string): string {
  try {
    const u = new URL('./', manifestUrl);
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    const noQuery = manifestUrl.split('?')[0];
    const slashIdx = noQuery.lastIndexOf('/');
    return slashIdx > 8 ? noQuery.slice(0, slashIdx + 1) : noQuery;
  }
}

function getOriginRootUrl(manifestUrl: string): string {
  try {
    const u = new URL(manifestUrl);
    return `${u.protocol}//${u.host}/`;
  } catch {
    return getBaseDirectoryUrl(manifestUrl);
  }
}

/**
 * Rewrites MPEG-DASH (.mpd) XML manifests so ALL segment templates ($RepresentationID$, $Number$, $Time$),
 * root-relative JioTV-Go paths (/render.dash?auth=..., /bpk-tv/...), absolute CDN URLs,
 * initialization maps, <BaseURL> entries, and live <Location> updates flow cleanly through the XOR proxy!
 */
export function rewriteDashManifest(
  mpdXml: string,
  sourceUrl: string,
  publicBaseUrl: string,
  proxyEndpoint: string,
  xorKey: string,
  customHeaders?: Record<string, string>
): string {
  const manifestDir = getBaseDirectoryUrl(sourceUrl);
  const originRoot = getOriginRootUrl(sourceUrl);
  const manifestQuery = extractUrlQuery(sourceUrl);
  const rootToken = encodeUrlSafeXor(
    manifestDir,
    xorKey,
    customHeaders,
    manifestQuery || undefined
  );
  const proxiedRootBase = `${publicBaseUrl}/api/dash/${rootToken}/`;

  let xml = mpdXml;

  // 1. Rewrite dynamic <Location>...</Location> so live MPD refreshes stay proxied
  xml = xml.replace(/<Location>\s*([^<]+?)\s*<\/Location>/gi, (_m, locRef: string) => {
    const rawLoc = unescapeXmlUrl(locRef.trim());
    let fullLoc = rawLoc;
    try {
      fullLoc = new URL(rawLoc, sourceUrl).toString();
    } catch {
      // keep raw
    }
    const enc = encodeURIComponent(encodeProxyTarget(fullLoc, xorKey, customHeaders));
    return `<Location>${escapeXmlUrl(`${proxyEndpoint}?mpd=${enc}`)}</Location>`;
  });

  // 2. Rewrite ALL <BaseURL>...</BaseURL> (absolute https://..., root-relative /bpk-tv/..., or relative subdirs)
  xml = xml.replace(/<BaseURL>\s*([^<]+?)\s*<\/BaseURL>/gi, (_m, rawBaseContent: string) => {
    const clean = unescapeXmlUrl(rawBaseContent.trim());
    if (!clean || clean.includes('/api/dash/')) {
      return `<BaseURL>${escapeXmlUrl(clean)}</BaseURL>`;
    }

    let resolvedBase: string;
    try {
      resolvedBase = new URL(clean, sourceUrl).toString();
    } catch {
      return `<BaseURL>${escapeXmlUrl(clean)}</BaseURL>`;
    }

    const baseQuery = extractUrlQuery(resolvedBase) || manifestQuery;
    const withoutQuery = resolvedBase.split('?')[0];
    const endsWithSlash = withoutQuery.endsWith('/');
    const baseDir = endsWithSlash ? withoutQuery : getBaseDirectoryUrl(withoutQuery);
    const tail = endsWithSlash ? '' : withoutQuery.slice(baseDir.length);
    const tok = encodeUrlSafeXor(
      baseDir,
      xorKey,
      customHeaders,
      baseQuery || undefined
    );
    return `<BaseURL>${escapeXmlUrl(`${publicBaseUrl}/api/dash/${tok}/${tail}`)}</BaseURL>`;
  });

  // 3. Rewrite absolute (https?://...) AND root-relative (/render.dash?..., /bpk-tv/...)
  // initialization, media, and index attributes while keeping $RepresentationID$/$Number$/$Time$ macros intact!
  xml = xml.replace(
    /\b(initialization|media|index)="((?:https?:\/\/|\/)[^"]+)"/gi,
    (_m, attrName: string, rawAttrVal: string) => {
      const unescaped = unescapeXmlUrl(rawAttrVal.trim());
      if (unescaped.includes('/api/dash/')) {
        return `${attrName}="${escapeXmlUrl(unescaped)}"`;
      }

      if (unescaped.startsWith('/')) {
        // Root-relative path (e.g. JioTV-Go `/render.dash?auth=...&seg=$Time$` or `/bpk-tv/out/seg-$Number$.m4s`)
        const relTrimmed = unescaped.replace(/^\/+/, '');
        const tok = encodeUrlSafeXor(
          originRoot,
          xorKey,
          customHeaders,
          manifestQuery || undefined
        );
        return `${attrName}="${escapeXmlUrl(`${publicBaseUrl}/api/dash/${tok}/${relTrimmed}`)}"`;
      }

      // Absolute http(s):// attribute URL (keep query string & $Time$/$Number$ template intact!)
      const qIdx = unescaped.indexOf('?');
      const pathPart = qIdx >= 0 ? unescaped.slice(0, qIdx) : unescaped;
      const queryPart = qIdx >= 0 ? unescaped.slice(qIdx) : '';
      const slashIdx = pathPart.lastIndexOf('/');
      if (slashIdx > 8) {
        const dirUrl = pathPart.slice(0, slashIdx + 1);
        const fileTemplate = pathPart.slice(slashIdx + 1) + queryPart;
        const tok = encodeUrlSafeXor(
          dirUrl,
          xorKey,
          customHeaders,
          manifestQuery || undefined
        );
        return `${attrName}="${escapeXmlUrl(`${publicBaseUrl}/api/dash/${tok}/${fileTemplate}`)}"`;
      }
      return `${attrName}="${escapeXmlUrl(unescaped)}"`;
    }
  );

  // 4. Inject root <BaseURL> immediately after <MPD ...> if no root <BaseURL> exists before first <Period
  const mpdOpenMatch = xml.match(/<MPD\b[^>]*>/i);
  if (mpdOpenMatch && mpdOpenMatch.index !== undefined) {
    const insertPos = mpdOpenMatch.index + mpdOpenMatch[0].length;
    const periodPos = xml.indexOf('<Period', insertPos);
    const beforePeriod = periodPos >= 0 ? xml.slice(insertPos, periodPos) : xml.slice(insertPos);
    if (!/<BaseURL>/i.test(beforePeriod)) {
      xml =
        xml.slice(0, insertPos) +
        `\n  <BaseURL>${escapeXmlUrl(proxiedRootBase)}</BaseURL>` +
        xml.slice(insertPos);
    }
  }

  return xml;
}

function guessSegmentMime(targetUrl: string, fallback: string): string {
  const clean = targetUrl.split('?')[0].toLowerCase();
  if (clean.endsWith('.m4s') || clean.endsWith('.cmfv') || clean.endsWith('.mp4')) {
    return 'video/iso.segment';
  }
  if (clean.endsWith('.m4a') || clean.endsWith('.cmfa')) {
    return 'audio/mp4';
  }
  if (clean.endsWith('.vtt')) {
    return 'text/vtt';
  }
  return fallback;
}

export async function proxyBinarySegment(
  targetUrl: string,
  req: Request,
  res: Response,
  defaultContentType = 'video/mp2t',
  customHeaders?: Record<string, string>
): Promise<void> {
  if (!isSafeStreamTarget(targetUrl)) {
    res.status(400).send('Blocked or invalid stream URL');
    return;
  }

  try {
    const forwardHeaders: Record<string, string> = { ...(customHeaders || {}) };
    if (typeof req.headers.range === 'string') {
      forwardHeaders.Range = req.headers.range;
    }

    const upstream = await openUpstreamStream(
      targetUrl,
      getStreamHeaders(forwardHeaders),
      12_000
    );

    // Tear down upstream socket ONLY if client disconnects before response finishes
    res.on('close', () => {
      if (!res.writableEnded) {
        upstream.destroy();
      }
    });

    if (upstream.statusCode >= 400 || upstream.statusCode === 0) {
      upstream.destroy();
      res.status(upstream.statusCode === 404 ? 404 : 502).send(
        `Segment upstream error (HTTP ${upstream.statusCode})`
      );
      return;
    }

    res.status(upstream.statusCode === 206 ? 206 : 200);
    const upstreamCt = upstream.headers['content-type'];
    res.setHeader(
      'Content-Type',
      upstreamCt && !upstreamCt.includes('text/html')
        ? upstreamCt
        : guessSegmentMime(targetUrl, defaultContentType)
    );
    if (upstream.headers['content-length']) {
      res.setHeader('Content-Length', upstream.headers['content-length']);
    }
    if (upstream.headers['content-range']) {
      res.setHeader('Content-Range', upstream.headers['content-range']);
    }
    if (upstream.headers['accept-ranges']) {
      res.setHeader('Accept-Ranges', upstream.headers['accept-ranges']);
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    upstream.stream.pipe(res);
    upstream.stream.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.end();
      }
    });
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({
        error: 'Upstream segment unreachable',
        detail: (err as Error).message,
      });
    } else {
      res.end();
    }
  }
}

export async function proxyKeyResource(
  targetUrl: string,
  res: Response,
  customHeaders?: Record<string, string>
): Promise<void> {
  if (!isSafeStreamTarget(targetUrl)) {
    res.status(400).send('Blocked or invalid key URL');
    return;
  }

  const fetched = await httpFetchBuffer(targetUrl, {
    headers: getStreamHeaders(customHeaders),
    timeoutMs: 12_000,
  });

  if (fetched.statusCode !== 200 || fetched.buffer.length === 0) {
    res.status(502).send('Failed to fetch encryption key');
    return;
  }

  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.send(fetched.buffer);
}

// Ultra-short (1.8s) manifest micro-cache to deduplicate back-to-back probe + player manifest loads
// Keyed by xorKey prefix so XOR key rotation immediately produces fresh tokens.
const manifestMicroCache = new Map<
  string,
  { contentType: string; body: string; expiresAt: number }
>();

function getMicroCachedManifest(key: string): { contentType: string; body: string } | null {
  const hit = manifestMicroCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    manifestMicroCache.delete(key);
    return null;
  }
  return { contentType: hit.contentType, body: hit.body };
}

function setMicroCachedManifest(key: string, contentType: string, body: string): void {
  if (manifestMicroCache.size >= 100) {
    const oldest = manifestMicroCache.keys().next().value;
    if (oldest) manifestMicroCache.delete(oldest);
  }
  manifestMicroCache.set(key, {
    contentType,
    body,
    expiresAt: Date.now() + 1_800,
  });
}

export async function proxyDashManifest(
  targetUrl: string,
  proxyEndpoint: string,
  xorKey: string,
  req: Request,
  res: Response,
  customHeaders?: Record<string, string>
): Promise<void> {
  if (!isSafeStreamTarget(targetUrl)) {
    res.status(400).send('Blocked or invalid MPD URL');
    return;
  }

  const publicBaseUrl = getPublicBaseUrl(req);
  const microKey = `mpd|${xorKey.slice(0, 12)}|${publicBaseUrl}|${proxyEndpoint}|${targetUrl}|${JSON.stringify(customHeaders || {})}`;
  const cached = getMicroCachedManifest(microKey);
  if (cached) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'no-cache, no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(cached.body);
    return;
  }

  const fetched = await httpFetchBuffer(targetUrl, {
    headers: getStreamHeaders(customHeaders),
    timeoutMs: 8_000,
  });

  if (fetched.statusCode !== 200 || fetched.buffer.length === 0) {
    res.status(502).json({
      error: 'DASH MPD fetch failed',
      statusCode: fetched.statusCode,
      detail: fetched.error || '',
    });
    return;
  }

  const rewritten = rewriteDashManifest(
    fetched.body,
    fetched.finalUrl,
    publicBaseUrl,
    proxyEndpoint,
    xorKey,
    customHeaders
  );

  const ct = 'application/dash+xml; charset=utf-8';
  setMicroCachedManifest(microKey, ct, rewritten);

  res.setHeader('Content-Type', ct);
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.send(rewritten);
}

export async function proxySubManifest(
  targetUrl: string,
  proxyEndpoint: string,
  xorKey: string,
  req: Request,
  res: Response,
  customHeaders?: Record<string, string>
): Promise<void> {
  if (!isSafeStreamTarget(targetUrl)) {
    res.status(400).send('Blocked or invalid manifest URL');
    return;
  }

  const publicBaseUrl = getPublicBaseUrl(req);
  const microKey = `hls|${xorKey.slice(0, 12)}|${publicBaseUrl}|${proxyEndpoint}|${targetUrl}|${JSON.stringify(customHeaders || {})}`;
  const cached = getMicroCachedManifest(microKey);
  if (cached) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'no-cache, no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(cached.body);
    return;
  }

  const fetched = await httpFetchBuffer(targetUrl, {
    headers: getStreamHeaders(customHeaders),
    timeoutMs: 10_000,
  });

  if (fetched.statusCode !== 200 || fetched.buffer.length === 0) {
    res.status(502).json({
      error: 'Sub-manifest fetch failed',
      statusCode: fetched.statusCode,
      detail: fetched.error || '',
    });
    return;
  }

  if (/<MPD[\s>]/i.test(fetched.body.slice(0, 512))) {
    const rewrittenMpd = rewriteDashManifest(
      fetched.body,
      fetched.finalUrl,
      publicBaseUrl,
      proxyEndpoint,
      xorKey,
      customHeaders
    );
    const mpdCt = 'application/dash+xml; charset=utf-8';
    setMicroCachedManifest(microKey, mpdCt, rewrittenMpd);
    res.setHeader('Content-Type', mpdCt);
    res.setHeader('Cache-Control', 'no-cache, no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(rewrittenMpd);
    return;
  }

  if (!fetched.body.includes('#EXTM3U') && !fetched.body.includes('#EXT-X')) {
    // Upstream returned binary segment instead of manifest — proxy safely without leaking URL
    await proxyBinarySegment(fetched.finalUrl, req, res, 'video/mp2t', customHeaders);
    return;
  }

  const rewritten = rewriteHlsManifest(
    fetched.body,
    fetched.finalUrl,
    proxyEndpoint,
    xorKey,
    customHeaders
  );
  const hlsCt = 'application/vnd.apple.mpegurl';
  setMicroCachedManifest(microKey, hlsCt, rewritten);
  res.setHeader('Content-Type', hlsCt);
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.send(rewritten);
}

export async function smartProxyLiveStream(
  targetUrl: string,
  proxyEndpoint: string,
  xorKey: string,
  req: Request,
  res: Response,
  customHeaders?: Record<string, string>
): Promise<void> {
  if (!isSafeStreamTarget(targetUrl)) {
    res.status(400).send('Blocked or invalid stream URL');
    return;
  }

  try {
    const upstream = await openUpstreamStream(
      targetUrl,
      getStreamHeaders(customHeaders),
      12_000
    );

    // Tear down upstream socket ONLY when client disconnects before response completes
    res.on('close', () => {
      if (!res.writableEnded) {
        upstream.destroy();
      }
    });

    if (upstream.statusCode >= 400 || upstream.statusCode === 0) {
      upstream.destroy();
      res.status(502).json({
        error: `Upstream stream returned HTTP ${upstream.statusCode}`,
      });
      return;
    }

    const encoding = (upstream.headers['content-encoding'] || '').toLowerCase();
    let sourceStream: NodeJS.ReadableStream = upstream.stream;
    if (encoding.includes('gzip')) {
      sourceStream = upstream.stream.pipe(zlib.createGunzip());
    } else if (encoding.includes('deflate')) {
      sourceStream = upstream.stream.pipe(zlib.createInflate());
    }

    const contentType = (upstream.headers['content-type'] || '').toLowerCase();
    const isKnownPlaylistHeader =
      contentType.includes('mpegurl') || contentType.includes('x-mpegurl');
    const isKnownDashHeader = contentType.includes('dash+xml');

    let decidedMode: 'playlist' | 'dash' | 'binary' | null = isKnownDashHeader
      ? 'dash'
      : isKnownPlaylistHeader
        ? 'playlist'
        : null;

    const manifestChunks: Buffer[] = [];
    let manifestBytes = 0;
    const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;

    sourceStream.on('data', (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);

      if (decidedMode === null) {
        const headText = buf.subarray(0, 128).toString('utf8').trimStart();
        if (headText.startsWith('#EXTM3U') || headText.startsWith('#EXT-X')) {
          decidedMode = 'playlist';
        } else if (/<MPD[\s>]/i.test(headText) || (headText.startsWith('<?xml') && buf.subarray(0, 512).toString('utf8').includes('<MPD'))) {
          decidedMode = 'dash';
        } else {
          decidedMode = 'binary';
          res.status(200);
          res.setHeader('Content-Type', 'video/mp2t');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders();
        }
      }

      if (decidedMode === 'playlist' || decidedMode === 'dash') {
        manifestBytes += buf.length;
        if (manifestBytes <= MAX_MANIFEST_BYTES) {
          manifestChunks.push(buf);
        } else {
          upstream.destroy();
        }
      } else {
        const canContinue = res.write(buf);
        if (!canContinue && 'pause' in sourceStream && typeof sourceStream.pause === 'function') {
          sourceStream.pause();
          res.once('drain', () => {
            if ('resume' in sourceStream && typeof sourceStream.resume === 'function') {
              sourceStream.resume();
            }
          });
        }
      }
    });

    sourceStream.on('end', () => {
      if (decidedMode === 'playlist') {
        const rawManifest = Buffer.concat(manifestChunks).toString('utf8');
        const rewritten = rewriteHlsManifest(
          rawManifest,
          upstream.finalUrl,
          proxyEndpoint,
          xorKey,
          customHeaders
        );
        res.status(200);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-cache, no-store');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.send(rewritten);
      } else if (decidedMode === 'dash') {
        const rawMpd = Buffer.concat(manifestChunks).toString('utf8');
        const publicBaseUrl = getPublicBaseUrl(req);
        const rewrittenMpd = rewriteDashManifest(
          rawMpd,
          upstream.finalUrl,
          publicBaseUrl,
          proxyEndpoint,
          xorKey,
          customHeaders
        );
        res.status(200);
        res.setHeader('Content-Type', 'application/dash+xml; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.send(rewrittenMpd);
      } else {
        res.end();
      }
    });

    sourceStream.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.end();
      }
    });
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({
        error: 'Could not reach upstream stream server',
        detail: (err as Error).message,
      });
    } else {
      res.end();
    }
  }
}
