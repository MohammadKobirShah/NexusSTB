import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { URL } from 'node:url';
import { applyViewerIpHeaders } from './clientIpHelper.js';
import {
  BROWSER_TLS_CIPHERS,
  buildProxyAuthHeader,
  buildRelayTargetUrl,
  createProxyTunnelAgent,
  isLoopbackDemoTarget,
  parseProxyConfig,
  type ParsedProxyConfig,
} from './proxyAgent.js';

export interface HttpFetchOptions {
  method?: 'GET' | 'POST' | 'HEAD';
  body?: Buffer;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  proxyUrl?: string;
  clientIp?: string;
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
  ALPNProtocols: ['http/1.1'],
  ciphers: BROWSER_TLS_CIPHERS,
  ecdhCurve: 'X25519:P-256:P-384',
  minVersion: 'TLSv1.2',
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

function createOutboundRequest(
  targetParsed: URL,
  method: 'GET' | 'POST' | 'HEAD',
  reqHeaders: Record<string, string>,
  timeoutMs: number,
  proxyConfig: ParsedProxyConfig | null,
  onResponse: (res: http.IncomingMessage) => void
): { req: http.ClientRequest; usingProxy: boolean } {
  const isTargetHttps = targetParsed.protocol === 'https:';

  if (proxyConfig && !isLoopbackDemoTarget(targetParsed.toString())) {
    // 1. Relay / Cloudflare Worker prefix proxy (`worker://https://my.workers.dev/?url=`)
    if (proxyConfig.protocol === 'relay' && proxyConfig.relayTemplate) {
      const relayUrl = new URL(
        buildRelayTargetUrl(proxyConfig.relayTemplate, targetParsed.toString())
      );
      const isRelayHttps = relayUrl.protocol === 'https:';
      const relayLib = isRelayHttps ? https : http;
      const relayHeaders: Record<string, string> = { ...reqHeaders };
      delete relayHeaders.Host;
      delete relayHeaders.host;
      if (relayHeaders.Referer) {
        relayHeaders['X-Forwarded-Referer'] = relayHeaders.Referer;
      }
      if (relayHeaders.Cookie) {
        relayHeaders['X-Forwarded-Cookie'] = relayHeaders.Cookie;
      }
      if (relayHeaders['User-Agent']) {
        relayHeaders['X-Forwarded-User-Agent'] = relayHeaders['User-Agent'];
      }
      const req = relayLib.request(
        relayUrl,
        {
          method,
          headers: relayHeaders,
          agent: isRelayHttps ? insecureHttpsAgent : keepAliveHttpAgent,
          insecureHTTPParser: true,
          timeout: timeoutMs,
        },
        onResponse
      );
      return { req, usingProxy: true };
    }

    // 2. HTTP / HTTPS Forward Proxy for plain `http://` targets (with Keep-Alive pooling!)
    if (
      !isTargetHttps &&
      (proxyConfig.protocol === 'http' || proxyConfig.protocol === 'https')
    ) {
      const isProxyHttps = proxyConfig.protocol === 'https';
      const proxyLib = isProxyHttps ? https : http;
      const forwardHeaders: Record<string, string> = {
        ...reqHeaders,
        Host: targetParsed.host,
        'Proxy-Connection': 'keep-alive',
      };
      const proxyAuth = buildProxyAuthHeader(proxyConfig);
      if (proxyAuth) {
        forwardHeaders['Proxy-Authorization'] = proxyAuth;
      }
      const req = proxyLib.request(
        {
          protocol: `${proxyConfig.protocol}:`,
          hostname: proxyConfig.host,
          port: proxyConfig.port,
          method,
          path: targetParsed.toString(),
          headers: forwardHeaders,
          agent: isProxyHttps ? insecureHttpsAgent : keepAliveHttpAgent,
          insecureHTTPParser: true,
          timeout: timeoutMs,
        },
        onResponse
      );
      return { req, usingProxy: true };
    }

    // 3. SOCKS5 / SOCKS5h / SOCKS4 / SOCKS4a (HTTP & HTTPS) + HTTP/HTTPS CONNECT (HTTPS targets)
    const lib = isTargetHttps ? https : http;
    const tunnelAgent = createProxyTunnelAgent(proxyConfig, targetParsed, timeoutMs);
    const req = lib.request(
      targetParsed,
      {
        method,
        headers: reqHeaders,
        agent: tunnelAgent,
        insecureHTTPParser: true,
        timeout: timeoutMs,
      },
      onResponse
    );
    return { req, usingProxy: true };
  }

  // Direct connection (no proxy)
  const lib = isTargetHttps ? https : http;
  const req = lib.request(
    targetParsed,
    {
      method,
      headers: reqHeaders,
      agent: isTargetHttps ? insecureHttpsAgent : keepAliveHttpAgent,
      insecureHTTPParser: true,
      timeout: timeoutMs,
    },
    onResponse
  );
  return { req, usingProxy: false };
}

export function httpFetchBuffer(
  targetUrl: string,
  options: HttpFetchOptions = {}
): Promise<HttpFetchResult> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const initialMethod = options.method ?? 'GET';
  const proxyConfig = options.proxyUrl ? parseProxyConfig(options.proxyUrl) : null;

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
      let reqHeaders = applyUpstreamCookies(currentUrl, {
        Accept: '*/*',
        'Accept-Encoding': 'gzip, deflate',
        Connection: 'keep-alive',
        ...baseHeaders,
      });
      if (!proxyConfig && options.clientIp) {
        reqHeaders = applyViewerIpHeaders(reqHeaders, options.clientIp);
      }
      if (payload && payload.length > 0 && !reqHeaders['Content-Length']) {
        reqHeaders['Content-Length'] = String(payload.length);
      }

      const { req, usingProxy } = createOutboundRequest(
        parsed,
        method,
        reqHeaders,
        timeoutMs,
        proxyConfig,
        (res) => {
          captureUpstreamCookies(currentUrl, res.headers['set-cookie']);
          const code = res.statusCode ?? 0;

          if (code === 407 && usingProxy) {
            res.resume();
            resolve({
              statusCode: 407,
              headers: res.headers,
              body: '',
              buffer: Buffer.alloc(0),
              finalUrl: currentUrl,
              error: 'Proxy authentication failed (HTTP 407) — check proxy username and password',
            });
            return;
          }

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

      if (!usingProxy) {
        req.on('socket', (socket) => {
          attachSocketTuningAndLanFastFail(socket, req);
        });
      }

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
  maxRedirects = 5,
  proxyUrl?: string,
  clientIp?: string
): Promise<UpstreamStreamHandle> {
  const proxyConfig = proxyUrl ? parseProxyConfig(proxyUrl) : null;

  return new Promise((resolve, reject) => {
    const attempt = (currentUrl: string, redirectsLeft: number) => {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch (err) {
        reject(err);
        return;
      }

      let reqHeaders = applyUpstreamCookies(currentUrl, {
        Accept: '*/*',
        Connection: 'keep-alive',
        ...headers,
      });
      if (!proxyConfig && clientIp) {
        reqHeaders = applyViewerIpHeaders(reqHeaders, clientIp);
      }

      const { req, usingProxy } = createOutboundRequest(
        parsed,
        'GET',
        reqHeaders,
        connectTimeoutMs,
        proxyConfig,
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

      if (!usingProxy) {
        req.on('socket', (socket) => {
          attachSocketTuningAndLanFastFail(socket, req);
        });
      }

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
