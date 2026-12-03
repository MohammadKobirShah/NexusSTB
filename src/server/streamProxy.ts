import type { Request, Response } from 'express';
import zlib from 'node:zlib';
import { URL } from 'node:url';
import { MAG_USER_AGENT, PORT } from './config.js';
import { xorEncode } from './crypto.js';
import { httpFetchBuffer, openUpstreamStream } from './httpHelper.js';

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
      (clean.includes('/seg') && !clean.endsWith('.m3u8') && !clean.endsWith('.m3u'))
    );
  } catch {
    return false;
  }
}

export function rewriteHlsManifest(
  manifestText: string,
  sourceUrl: string,
  proxyEndpoint: string,
  xorKey: string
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
          const fullUri = resolveAgainstSource(innerUri);
          const enc = encodeURIComponent(xorEncode(fullUri, xorKey));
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
    const enc = encodeURIComponent(xorEncode(fullUrl, xorKey));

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

export async function proxyBinarySegment(
  targetUrl: string,
  req: Request,
  res: Response,
  defaultContentType = 'video/mp2t'
): Promise<void> {
  if (!isSafeStreamTarget(targetUrl)) {
    res.status(400).send('Blocked or invalid stream URL');
    return;
  }

  try {
    const forwardHeaders: Record<string, string> = {};
    if (typeof req.headers.range === 'string') {
      forwardHeaders.Range = req.headers.range;
    }

    const upstream = await openUpstreamStream(targetUrl, getStreamHeaders(forwardHeaders), 12_000);

    // Tear down upstream socket ONLY if client disconnects before response finishes
    res.on('close', () => {
      if (!res.writableEnded) {
        upstream.destroy();
      }
    });

    if (upstream.statusCode >= 400 || upstream.statusCode === 0) {
      upstream.destroy();
      res.status(502).send(`Segment upstream error (HTTP ${upstream.statusCode})`);
      return;
    }

    res.status(upstream.statusCode === 206 ? 206 : 200);
    const upstreamCt = upstream.headers['content-type'];
    res.setHeader(
      'Content-Type',
      upstreamCt && !upstreamCt.includes('text/html') ? upstreamCt : defaultContentType
    );
    if (upstream.headers['content-length']) {
      res.setHeader('Content-Length', upstream.headers['content-length']);
    }
    if (upstream.headers['content-range']) {
      res.setHeader('Content-Range', upstream.headers['content-range']);
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Accel-Buffering', 'no');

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

export async function proxyKeyResource(targetUrl: string, res: Response): Promise<void> {
  if (!isSafeStreamTarget(targetUrl)) {
    res.status(400).send('Blocked or invalid key URL');
    return;
  }

  const fetched = await httpFetchBuffer(targetUrl, {
    headers: getStreamHeaders(),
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

export async function proxySubManifest(
  targetUrl: string,
  proxyEndpoint: string,
  xorKey: string,
  req: Request,
  res: Response
): Promise<void> {
  if (!isSafeStreamTarget(targetUrl)) {
    res.status(400).send('Blocked or invalid manifest URL');
    return;
  }

  const fetched = await httpFetchBuffer(targetUrl, {
    headers: getStreamHeaders(),
    timeoutMs: 20_000,
  });

  if (fetched.statusCode !== 200 || fetched.buffer.length === 0) {
    res.status(502).json({
      error: 'Sub-manifest fetch failed',
      statusCode: fetched.statusCode,
      detail: fetched.error || '',
    });
    return;
  }

  if (!fetched.body.includes('#EXTM3U') && !fetched.body.includes('#EXT-X')) {
    // Upstream returned binary segment instead of manifest — proxy safely without leaking URL
    await proxyBinarySegment(fetched.finalUrl, req, res, 'video/mp2t');
    return;
  }

  const rewritten = rewriteHlsManifest(fetched.body, fetched.finalUrl, proxyEndpoint, xorKey);
  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.send(rewritten);
}

export async function smartProxyLiveStream(
  targetUrl: string,
  proxyEndpoint: string,
  xorKey: string,
  _req: Request,
  res: Response
): Promise<void> {
  if (!isSafeStreamTarget(targetUrl)) {
    res.status(400).send('Blocked or invalid stream URL');
    return;
  }

  try {
    const upstream = await openUpstreamStream(targetUrl, getStreamHeaders(), 12_000);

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

    let decidedMode: 'playlist' | 'binary' | null = isKnownPlaylistHeader ? 'playlist' : null;
    const playlistChunks: Buffer[] = [];
    let playlistBytes = 0;
    const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;

    sourceStream.on('data', (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);

      if (decidedMode === null) {
        const headText = buf.subarray(0, 32).toString('utf8').trimStart();
        if (headText.startsWith('#EXTM3U') || headText.startsWith('#EXT-X')) {
          decidedMode = 'playlist';
        } else {
          decidedMode = 'binary';
          res.status(200);
          res.setHeader('Content-Type', 'video/mp2t');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('X-Accel-Buffering', 'no');
        }
      }

      if (decidedMode === 'playlist') {
        playlistBytes += buf.length;
        if (playlistBytes <= MAX_MANIFEST_BYTES) {
          playlistChunks.push(buf);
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
        const rawManifest = Buffer.concat(playlistChunks).toString('utf8');
        const rewritten = rewriteHlsManifest(
          rawManifest,
          upstream.finalUrl,
          proxyEndpoint,
          xorKey
        );
        res.status(200);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-cache, no-store');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.send(rewritten);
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
