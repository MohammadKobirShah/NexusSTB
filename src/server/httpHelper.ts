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
      const reqHeaders: Record<string, string> = {
        Accept: '*/*',
        'Accept-Encoding': 'gzip, deflate',
        Connection: 'keep-alive',
        ...options.headers,
      };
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
          const code = res.statusCode ?? 0;

          // Follow 301/302/303/307/308 redirects while tracking finalUrl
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
        socket.setNoDelay(true);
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

      const req = lib.request(
        parsed,
        {
          method: 'GET',
          headers: {
            Accept: '*/*',
            Connection: 'keep-alive',
            ...headers,
          },
          agent: isHttps ? insecureHttpsAgent : keepAliveHttpAgent,
          insecureHTTPParser: true,
        },
        (res) => {
          clearTimeout(connectTimer);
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
        socket.setNoDelay(true);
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
