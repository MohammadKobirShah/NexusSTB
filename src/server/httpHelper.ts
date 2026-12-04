import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { URL } from 'node:url';

export interface HttpFetchOptions {
  method?: 'GET' | 'POST' | 'HEAD';
  body?: Buffer;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
}

export interface HttpFetchResult {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  buffer: Buffer;
  finalUrl: string;
  error?: string;
}

const insecureHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 128,
  maxFreeSockets: 32,
  scheduling: 'lifo',
  rejectUnauthorized: false,
});

const keepAliveHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 128,
  maxFreeSockets: 32,
  scheduling: 'lifo',
});

// Bounded per-host cookie jar (max 200 hosts, 2h TTL) so CDN/JioTV-Go auth cookies
// (e.g. Set-Cookie: __hdnea__=... on .mpd) automatically flow to .dash/.m4s segments & /live/key/... DRM license POSTs!
const upstreamCookieJar = new Map<
  string,
  { cookies: Map<string, string>; updatedAt: number }
>();

export function captureUpstreamCookies(
  targetUrl: string,
  setCookieHeader?: string | string[]
): void {
  if (!setCookieHeader) return;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  if (list.length === 0) return;

  let hostKey: string;
  try {
    hostKey = new URL(targetUrl).host.toLowerCase();
  } catch {
    return;
  }

  let entry = upstreamCookieJar.get(hostKey);
  if (!entry) {
    if (upstreamCookieJar.size >= 200) {
      const oldest = upstreamCookieJar.keys().next().value;
      if (oldest) upstreamCookieJar.delete(oldest);
    }
    entry = { cookies: new Map(), updatedAt: Date.now() };
    upstreamCookieJar.set(hostKey, entry);
  }
  entry.updatedAt = Date.now();

  for (const rawCookie of list) {
    const firstPart = rawCookie.split(';')[0]?.trim() || '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const cName = firstPart.slice(0, eqIdx).trim();
      const cVal = firstPart.slice(eqIdx + 1).trim();
      if (cName) {
        entry.cookies.set(cName, cVal);
      }
    }
  }
}

export function applyUpstreamCookies(
  targetUrl: string,
  headers: Record<string, string>
): Record<string, string> {
  try {
    const hostKey = new URL(targetUrl).host.toLowerCase();
    const entry = upstreamCookieJar.get(hostKey);
    if (!entry || entry.cookies.size === 0) return headers;
    if (Date.now() - entry.updatedAt > 2 * 3600_000) {
      upstreamCookieJar.delete(hostKey);
      return headers;
    }

    const jarPairs = Array.from(entry.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    const existingKey = Object.keys(headers).find(
      (k) => k.toLowerCase() === 'cookie'
    );
    const out = { ...headers };
    if (existingKey && out[existingKey]) {
      out[existingKey] = `${jarPairs}; ${out[existingKey]}`;
    } else {
      out.Cookie = jarPairs;
    }
    return out;
  } catch {
    return headers;
  }
}

function isPrivateOrTailscaleIp(ip: string): boolean {
  if (/^10\./.test(ip) || /^192\.168\./.test(ip)) return true;
  const m172 = ip.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  const m100 = ip.match(/^100\.(\d+)\./);
  if (m100 && Number(m100[1]) >= 64 && Number(m100[1]) <= 127) return true;
  const low = ip.toLowerCase();
  if (low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80:')) return true;
  return false;
}

function attachSocketTuningAndLanFastFail(
  socket: import('node:net').Socket,
  req: http.ClientRequest
): void {
  socket.setNoDelay(true);
  if (!socket.connecting) return;

  let lanTimer: ReturnType<typeof setTimeout> | null = null;
  const clearLanTimer = () => {
    if (lanTimer) {
      clearTimeout(lanTimer);
      lanTimer = null;
    }
  };

  const armFastTimer = () => {
    if (lanTimer || !socket.connecting) return;
    lanTimer = setTimeout(() => {
      if (socket.connecting) {
        req.destroy(new Error('LAN upstream IP unreachable from server'));
      }
    }, 950);
  };

  if (socket.remoteAddress && isPrivateOrTailscaleIp(socket.remoteAddress)) {
    armFastTimer();
  }

  socket.once('lookup', (err, address) => {
    if (!err && typeof address === 'string' && isPrivateOrTailscaleIp(address)) {
      armFastTimer();
    }
  });
  socket.once('connect', clearLanTimer);
  socket.once('close', clearLanTimer);
}

export function httpFetchBuffer(
  targetUrl: string,
  options: HttpFetchOptions = {}
): Promise<HttpFetchResult> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const initialMethod = options.method ?? 'GET';

  return new Promise((resolve) => {
    const attempt = (
      currentUrl: string,
      redirectsLeft: number,
      method: 'GET' | 'POST' | 'HEAD',
      payload?: Buffer
    ) => {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch (err) {
        resolve({
          statusCode: 0,
          headers: {},
          body: '',
          buffer: Buffer.alloc(0),
          finalUrl: currentUrl,
          error: (err as Error).message || 'Invalid URL',
        });
        return;
      }

      const isHttps = parsed.protocol === 'https:';
      const lib = isHttps ? https : http;
      const baseHeaders = { ...options.headers };
      if (baseHeaders.Referer) {
        try {
          const refUrl = new URL(baseHeaders.Referer);
          if (refUrl.origin !== parsed.origin) {
            baseHeaders.Referer = `${parsed.origin}${refUrl.pathname}`;
          }
        } catch {
          // keep original Referer
        }
      }
      const reqHeaders = applyUpstreamCookies(currentUrl, {
        Accept: '*/*',
        'Accept-Encoding': 'gzip, deflate',
        Connection: 'keep-alive',
        ...baseHeaders,
      });
      if (payload && payload.length > 0 && !reqHeaders['Content-Length']) {
        reqHeaders['Content-Length'] = String(payload.length);
      }

      const req = lib.request(
        parsed,
        {
          method,
          headers: reqHeaders,
          agent: isHttps ? insecureHttpsAgent : keepAliveHttpAgent,
          insecureHTTPParser: true,
          timeout: timeoutMs,
        },
        (res) => {
          captureUpstreamCookies(currentUrl, res.headers['set-cookie']);
          const code = res.statusCode ?? 0;

          // Follow 301/302/303/307/308 redirects while tracking finalUrl & cookies
          if (
            [301, 302, 303, 307, 308].includes(code) &&
            res.headers.location &&
            redirectsLeft > 0
          ) {
            res.resume();
            try {
              const nextUrl = new URL(res.headers.location, currentUrl).toString();
              const preservePost = code === 307 || code === 308;
              attempt(
                nextUrl,
                redirectsLeft - 1,
                preservePost ? method : 'GET',
                preservePost ? payload : undefined
              );
              return;
            } catch {
              // Fall through if redirect URL is malformed
            }
          }

          const encoding = (res.headers['content-encoding'] || '').toLowerCase();
          let stream: NodeJS.ReadableStream = res;
          if (encoding.includes('gzip')) {
            stream = res.pipe(zlib.createGunzip());
          } else if (encoding.includes('deflate')) {
            stream = res.pipe(zlib.createInflate());
          } else if (encoding.includes('br')) {
            stream = res.pipe(zlib.createBrotliDecompress());
          }

          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          stream.on('end', () => {
            const buffer = Buffer.concat(chunks);
            resolve({
              statusCode: code,
              headers: res.headers,
              body: buffer.toString('utf8'),
              buffer,
              finalUrl: currentUrl,
            });
          });
          stream.on('error', (err) => {
            const buffer = Buffer.concat(chunks);
            resolve({
              statusCode: code,
              headers: res.headers,
              body: buffer.toString('utf8'),
              buffer,
              finalUrl: currentUrl,
              error: err.message,
            });
          });
        }
      );

      req.on('socket', (socket) => {
        attachSocketTuningAndLanFastFail(socket, req);
      });

      req.on('timeout', () => {
        req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
      });

      req.on('error', (err) => {
        resolve({
          statusCode: 0,
          headers: {},
          body: '',
          buffer: Buffer.alloc(0),
          finalUrl: currentUrl,
          error: err.message,
        });
      });

      if (payload && payload.length > 0) {
        req.write(payload);
      }
      req.end();
    };

    attempt(targetUrl, maxRedirects, initialMethod, options.body);
  });
}

export interface UpstreamStreamHandle {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
  finalUrl: string;
  destroy: () => void;
}

export function openUpstreamStream(
  targetUrl: string,
  headers: Record<string, string> = {},
  connectTimeoutMs = 12_000,
  maxRedirects = 5
): Promise<UpstreamStreamHandle> {
  return new Promise((resolve, reject) => {
    const attempt = (currentUrl: string, redirectsLeft: number) => {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch (err) {
        reject(err);
        return;
      }

      const isHttps = parsed.protocol === 'https:';
      const lib = isHttps ? https : http;
      const reqHeaders = applyUpstreamCookies(currentUrl, {
        Accept: '*/*',
        Connection: 'keep-alive',
        ...headers,
      });

      const req = lib.request(
        parsed,
        {
          method: 'GET',
          headers: reqHeaders,
          agent: isHttps ? insecureHttpsAgent : keepAliveHttpAgent,
          insecureHTTPParser: true,
        },
        (res) => {
          clearTimeout(connectTimer);
          captureUpstreamCookies(currentUrl, res.headers['set-cookie']);
          const code = res.statusCode ?? 0;

          if (
            [301, 302, 303, 307, 308].includes(code) &&
            res.headers.location &&
            redirectsLeft > 0
          ) {
            res.resume();
            try {
              const nextUrl = new URL(res.headers.location, currentUrl).toString();
              attempt(nextUrl, redirectsLeft - 1);
              return;
            } catch (err) {
              reject(err);
              return;
            }
          }

          resolve({
            statusCode: code,
            headers: res.headers,
            stream: res,
            finalUrl: currentUrl,
            destroy: () => {
              res.destroy();
              req.destroy();
            },
          });
        }
      );

      req.on('socket', (socket) => {
        attachSocketTuningAndLanFastFail(socket, req);
      });

      const connectTimer = setTimeout(() => {
        req.destroy(new Error('Upstream stream connection timed out'));
      }, connectTimeoutMs);

      req.on('error', (err) => {
        clearTimeout(connectTimer);
        reject(err);
      });

      req.end();
    };

    attempt(targetUrl, maxRedirects);
  });
}
