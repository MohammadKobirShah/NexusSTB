import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { URL } from 'node:url';

export interface HttpFetchOptions {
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
  rejectUnauthorized: false,
});

const keepAliveHttpAgent = new http.Agent({
  keepAlive: true,
});

export function httpFetchBuffer(
  targetUrl: string,
  options: HttpFetchOptions = {}
): Promise<HttpFetchResult> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 20_000;

  return new Promise((resolve) => {
    const attempt = (currentUrl: string, redirectsLeft: number) => {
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

      const req = lib.request(
        parsed,
        {
          method: 'GET',
          headers: {
            Accept: '*/*',
            'Accept-Encoding': 'gzip, deflate',
            Connection: 'keep-alive',
            ...options.headers,
          },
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
              attempt(nextUrl, redirectsLeft - 1);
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

      req.end();
    };

    attempt(targetUrl, maxRedirects);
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
