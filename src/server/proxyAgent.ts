import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { URL } from 'node:url';
import { PORT } from './config.js';

export type OutboundProxyScope = 'all' | 'portal_auth' | 'streams_only';
export type PortalProxyMode = 'inherit' | 'custom' | 'direct';

export interface OutboundProxySettings {
  enabled: boolean;
  url: string;
  scope: OutboundProxyScope;
}

export type ParsedProxyProtocol =
  | 'http'
  | 'https'
  | 'socks5'
  | 'socks5h'
  | 'socks4'
  | 'socks4a'
  | 'relay';

export interface ParsedProxyConfig {
  protocol: ParsedProxyProtocol;
  normalizedUrl: string;
  host: string;
  port: number;
  username: string;
  password: string;
  relayTemplate?: string;
}

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  '100.100.100.200',
  'fd00:ec2::254',
]);

/**
 * Normalizes any common IPTV / residential proxy input string into a canonical URL:
 * - Standard URLs: `http://user:pass@host:port`, `https://...`, `socks5://...`, `socks5h://...`, `socks4://...`
 * - Residential shorthand: `host:port:username:password` or `socks5://host:port:user:pass`
 * - Auth without scheme: `username:password@host:port` -> `http://username:password@host:port`
 * - Host:port without scheme: `185.199.229.156:8080` -> `http://185.199.229.156:8080`
 * - Cloudflare Worker / HTTP Relay: `https://my-worker.workers.dev/?url=` or `worker://https://.../?url=`
 */
export function normalizeProxyUrl(raw: string | undefined | null): string {
  if (!raw) return '';
  let clean = String(raw).trim();
  if (!clean) return '';

  // Unwrap Markdown [label](url) if pasted from chat
  const mdMatch = clean.match(/\]\(([^)\s]+)\)/);
  if (mdMatch?.[1]) {
    clean = mdMatch[1].trim();
  }

  // Strip common pasted prefixes like "PROXY:", "Proxy-", "SOCKS5 -"
  clean = clean
    .replace(/^(?:outbound\s*proxy|proxy\s*url|proxy)\s*[:=-]\s*/i, '')
    .replace(/^[<"'`\s]+|[>"'`\s]+$/g, '')
    .trim();

  if (!clean) return '';

  // Relay / Cloudflare Worker prefix shorthand
  if (/^worker:\/\//i.test(clean)) {
    const inner = clean.replace(/^worker:\/\//i, '').trim();
    return /^https?:\/\//i.test(inner) ? `worker://${inner}` : `worker://https://${inner}`;
  }

  if (/^https?:\/\//i.test(clean) && (clean.includes('{url}') || /[?&]url=$/i.test(clean))) {
    return `worker://${clean}`;
  }

  // Handle `socks5://host:port:user:pass` or `http://host:port:user:pass` (4 colon-separated segments after scheme, no `@`)
  const schemeColonShorthand = clean.match(
    /^(https?|socks5h?|socks4a?|socks):\/\/([^/@:\s]+):(\d{1,5}):([^/@:\s]+):(.+)$/i
  );
  if (schemeColonShorthand) {
    const [, protoRaw, host, port, user, pass] = schemeColonShorthand;
    const proto = protoRaw.toLowerCase() === 'socks' ? 'socks5h' : protoRaw.toLowerCase();
    return `${proto}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
  }

  // Handle `socks5:host:port:user:pass`
  const prefixShorthand = clean.match(
    /^(https?|socks5h?|socks4a?|socks):([^/@:\s]+):(\d{1,5})(?::([^:\s]+):(.+))?$/i
  );
  if (prefixShorthand) {
    const [, protoRaw, host, port, user, pass] = prefixShorthand;
    const proto = protoRaw.toLowerCase() === 'socks' ? 'socks5h' : protoRaw.toLowerCase();
    if (user !== undefined && pass !== undefined) {
      return `${proto}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
    }
    return `${proto}://${host}:${port}`;
  }

  // Handle residential `host:port:username:password` (even if password contains `@` or `:`)
  if (!clean.includes('://')) {
    const lastAtIdx = clean.lastIndexOf('@');
    const afterLastAt = lastAtIdx >= 0 ? clean.slice(lastAtIdx + 1) : '';
    const looksLikeStandardUserAtHost =
      lastAtIdx >= 0 &&
      (/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(afterLastAt) ||
        /^\[[0-9a-fA-F:]+\](?::\d{1,5})?$/.test(afterLastAt));

    if (!looksLikeStandardUserAtHost) {
      const parts = clean.split(':');
      if (parts.length >= 4 && /^[A-Za-z0-9.-]+$/.test(parts[0]) && /^\d{1,5}$/.test(parts[1])) {
        const host = parts[0].trim();
        const port = parts[1].trim();
        const user = parts[2].trim();
        const pass = parts.slice(3).join(':').trim();
        return `http://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
      }
      if (parts.length === 2 && /^\d{1,5}$/.test(parts[1])) {
        return `http://${clean}`;
      }
    }
  }

  // Handle `user:pass@host:port` without scheme
  if (!clean.includes('://') && clean.includes('@')) {
    return `http://${clean}`;
  }

  // Normalize `socks://` -> `socks5h://`
  if (/^socks:\/\//i.test(clean)) {
    return clean.replace(/^socks:\/\//i, 'socks5h://');
  }

  return clean;
}

export function parseProxyConfig(raw: string | undefined | null): ParsedProxyConfig | null {
  const normalized = normalizeProxyUrl(raw);
  if (!normalized) return null;

  if (normalized.startsWith('worker://')) {
    const relayUrl = normalized.slice('worker://'.length).trim();
    try {
      const parsedRelay = new URL(relayUrl);
      const host = parsedRelay.hostname.toLowerCase();
      if (BLOCKED_METADATA_HOSTS.has(host)) return null;
      return {
        protocol: 'relay',
        normalizedUrl: normalized,
        host: parsedRelay.hostname,
        port: Number(parsedRelay.port || (parsedRelay.protocol === 'https:' ? 443 : 80)),
        username: decodeURIComponent(parsedRelay.username || ''),
        password: decodeURIComponent(parsedRelay.password || ''),
        relayTemplate: relayUrl,
      };
    } catch {
      return null;
    }
  }

  try {
    const u = new URL(normalized);
    const scheme = u.protocol.replace(/:$/, '').toLowerCase();
    if (
      scheme !== 'http' &&
      scheme !== 'https' &&
      scheme !== 'socks5' &&
      scheme !== 'socks5h' &&
      scheme !== 'socks4' &&
      scheme !== 'socks4a'
    ) {
      return null;
    }

    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (!host || BLOCKED_METADATA_HOSTS.has(host.toLowerCase())) {
      return null;
    }

    const defaultPort =
      scheme === 'https' ? 443 : scheme.startsWith('socks') ? 1080 : 8080;
    const port = Number(u.port || defaultPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return null;
    }

    // Prevent accidental proxy self-loop back into NexusSTB's own HTTP port
    const lowerHost = host.toLowerCase();
    if (
      (lowerHost === '127.0.0.1' || lowerHost === 'localhost' || lowerHost === '::1') &&
      port === PORT
    ) {
      return null;
    }

    return {
      protocol: scheme as ParsedProxyProtocol,
      normalizedUrl: normalized,
      host,
      port,
      username: decodeURIComponent(u.username || ''),
      password: decodeURIComponent(u.password || ''),
    };
  } catch {
    return null;
  }
}

export function validateProxyUrl(raw: string | undefined | null): {
  valid: boolean;
  normalized: string;
  protocol?: ParsedProxyProtocol;
  masked?: string;
  error?: string;
} {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }
  const parsed = parseProxyConfig(trimmed);
  if (!parsed) {
    return {
      valid: false,
      normalized: '',
      error:
        'Invalid proxy URL. Supported formats: http://user:pass@ip:port, socks5://user:pass@ip:port, ip:port:user:pass, or https://worker.dev/?url=',
    };
  }
  return {
    valid: true,
    normalized: parsed.normalizedUrl,
    protocol: parsed.protocol,
    masked: maskProxyUrl(parsed.normalizedUrl),
  };
}

export function maskProxyUrl(raw: string | undefined | null): string {
  const parsed = parseProxyConfig(raw);
  if (!parsed) return '';
  if (parsed.protocol === 'relay') {
    return `relay://${parsed.host}`;
  }
  const authPrefix = parsed.username
    ? `${parsed.username}:${parsed.password ? '••••' : ''}@`
    : '';
  return `${parsed.protocol}://${authPrefix}${parsed.host}:${parsed.port}`;
}

export function isLoopbackDemoTarget(targetUrl: string): boolean {
  try {
    const u = new URL(targetUrl);
    const h = u.hostname.toLowerCase();
    return (
      (h === '127.0.0.1' || h === 'localhost' || h === '::1') &&
      u.pathname.startsWith('/demo-stalker/')
    );
  } catch {
    return false;
  }
}

export function buildRelayTargetUrl(relayTemplate: string, targetUrl: string): string {
  if (relayTemplate.includes('{url}')) {
    return relayTemplate.replace(/\{url\}/g, encodeURIComponent(targetUrl));
  }
  return `${relayTemplate}${encodeURIComponent(targetUrl)}`;
}

/**
 * Lossless buffered reader over a raw net/tls Socket during proxy handshake negotiation.
 * Detaches all temporary listeners and unshifts any unread trailing bytes back onto the socket!
 */
class HandshakeSocketReader {
  private buf: Buffer = Buffer.alloc(0);
  private ended = false;
  private sockErr: Error | null = null;
  private waiter: (() => void) | null = null;
  private onData: (chunk: Buffer) => void;
  private onError: (err: Error) => void;
  private onClose: () => void;

  constructor(private socket: net.Socket) {
    this.onData = (chunk: Buffer) => {
      this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w();
      }
    };
    this.onError = (err: Error) => {
      this.sockErr = err;
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w();
      }
    };
    this.onClose = () => {
      this.ended = true;
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w();
      }
    };
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
    socket.on('end', this.onClose);
  }

  private waitNextChunk(): Promise<void> {
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }

  public async readExact(n: number): Promise<Buffer> {
    while (this.buf.length < n) {
      if (this.sockErr) throw this.sockErr;
      if (this.ended) {
        throw new Error('Proxy closed connection unexpectedly during handshake');
      }
      await this.waitNextChunk();
    }
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  public async readUntilHeaderEnd(maxBytes = 16_384): Promise<string> {
    while (true) {
      const idx = this.buf.indexOf('\r\n\r\n');
      if (idx >= 0) {
        const headerBytes = this.buf.subarray(0, idx + 4);
        this.buf = this.buf.subarray(idx + 4);
        return headerBytes.toString('latin1');
      }
      if (this.buf.length > maxBytes) {
        throw new Error('Proxy CONNECT response header exceeded limit');
      }
      if (this.sockErr) throw this.sockErr;
      if (this.ended) {
        throw new Error('Proxy closed connection before completing CONNECT tunnel');
      }
      await this.waitNextChunk();
    }
  }

  public release(): void {
    this.socket.removeListener('data', this.onData);
    this.socket.removeListener('error', this.onError);
    this.socket.removeListener('close', this.onClose);
    this.socket.removeListener('end', this.onClose);
    if (this.buf.length > 0) {
      this.socket.unshift(this.buf);
      this.buf = Buffer.alloc(0);
    }
  }
}

function openRawProxySocket(
  proxy: ParsedProxyConfig,
  timeoutMs: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket =
      proxy.protocol === 'https'
        ? tls.connect({
            host: proxy.host,
            port: proxy.port,
            servername: net.isIP(proxy.host) ? undefined : proxy.host,
            rejectUnauthorized: false,
          })
        : net.connect({
            host: proxy.host,
            port: proxy.port,
          });

    socket.setNoDelay(true);

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Proxy connection timed out (${proxy.host}:${proxy.port})`));
    }, timeoutMs);

    const onReady = () => {
      clearTimeout(timer);
      socket.removeListener('error', onErr);
      resolve(socket);
    };
    const onErr = (err: Error) => {
      clearTimeout(timer);
      socket.removeListener('connect', onReady);
      socket.removeListener('secureConnect', onReady);
      reject(new Error(`Proxy unreachable (${proxy.host}:${proxy.port}): ${err.message}`));
    };

    socket.once('error', onErr);
    if (proxy.protocol === 'https') {
      socket.once('secureConnect', onReady);
    } else {
      socket.once('connect', onReady);
    }
  });
}

function encodeIpv4Bytes(ip: string): Buffer {
  const parts = ip.split('.').map((n) => Number(n));
  return Buffer.from([parts[0] & 0xff, parts[1] & 0xff, parts[2] & 0xff, parts[3] & 0xff]);
}

function encodeIpv6Bytes(ip: string): Buffer {
  const clean = ip.replace(/^\[|\]$/g, '');
  const [left, right] = clean.split('::');
  const leftGroups = left ? left.split(':').filter(Boolean) : [];
  const rightGroups = right !== undefined ? (right ? right.split(':').filter(Boolean) : []) : [];
  const groups: number[] = [];

  if (right !== undefined) {
    const missing = 8 - (leftGroups.length + rightGroups.length);
    for (const g of leftGroups) groups.push(parseInt(g, 16) || 0);
    for (let i = 0; i < missing; i++) groups.push(0);
    for (const g of rightGroups) groups.push(parseInt(g, 16) || 0);
  } else {
    for (const g of leftGroups) groups.push(parseInt(g, 16) || 0);
  }

  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    out.writeUInt16BE((groups[i] || 0) & 0xffff, i * 2);
  }
  return out;
}

const SOCKS5_ERROR_MESSAGES: Record<number, string> = {
  0x01: 'General SOCKS server failure',
  0x02: 'Connection not allowed by SOCKS5 ruleset',
  0x03: 'Target network unreachable from proxy',
  0x04: 'Target host unreachable from proxy',
  0x05: 'Target connection refused',
  0x06: 'TTL expired',
  0x07: 'Command not supported',
  0x08: 'Address type not supported',
};

async function negotiateSocks5Tunnel(
  socket: net.Socket,
  proxy: ParsedProxyConfig,
  targetHost: string,
  targetPort: number
): Promise<void> {
  const reader = new HandshakeSocketReader(socket);
  try {
    const hasAuth = Boolean(proxy.username || proxy.password);
    const greeting = hasAuth
      ? Buffer.from([0x05, 0x02, 0x00, 0x02])
      : Buffer.from([0x05, 0x01, 0x00]);
    socket.write(greeting);

    const methodResp = await reader.readExact(2);
    if (methodResp[0] !== 0x05) {
      throw new Error(`Invalid SOCKS5 version byte (${methodResp[0]}) — check proxy protocol`);
    }
    if (methodResp[1] === 0xff) {
      throw new Error('SOCKS5 proxy rejected authentication methods (credentials required)');
    }

    if (methodResp[1] === 0x02) {
      const uBuf = Buffer.from(proxy.username || '', 'utf8');
      const pBuf = Buffer.from(proxy.password || '', 'utf8');
      if (uBuf.length > 255 || pBuf.length > 255) {
        throw new Error('SOCKS5 username/password exceeds 255 bytes');
      }
      const authReq = Buffer.concat([
        Buffer.from([0x01, uBuf.length]),
        uBuf,
        Buffer.from([pBuf.length]),
        pBuf,
      ]);
      socket.write(authReq);
      const authResp = await reader.readExact(2);
      if (authResp[1] !== 0x00) {
        throw new Error('SOCKS5 proxy authentication failed — check username and password');
      }
    } else if (methodResp[1] !== 0x00) {
      throw new Error(`Unsupported SOCKS5 auth method (${methodResp[1]})`);
    }

    const cleanHost = targetHost.replace(/^\[|\]$/g, '');
    const ipKind = net.isIP(cleanHost);
    let addrBuf: Buffer;
    if (ipKind === 4) {
      addrBuf = Buffer.concat([Buffer.from([0x01]), encodeIpv4Bytes(cleanHost)]);
    } else if (ipKind === 6) {
      addrBuf = Buffer.concat([Buffer.from([0x04]), encodeIpv6Bytes(cleanHost)]);
    } else {
      // Domain name (ATYP 0x03) — resolves DNS remotely on the SOCKS5 proxy!
      const hostBytes = Buffer.from(cleanHost, 'utf8');
      if (hostBytes.length > 255) {
        throw new Error('Target hostname exceeds 255 bytes');
      }
      addrBuf = Buffer.concat([Buffer.from([0x03, hostBytes.length]), hostBytes]);
    }

    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);

    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrBuf, portBuf]));

    const replyHead = await reader.readExact(4);
    if (replyHead[0] !== 0x05) {
      throw new Error('Malformed SOCKS5 CONNECT reply');
    }
    if (replyHead[1] !== 0x00) {
      const detail = SOCKS5_ERROR_MESSAGES[replyHead[1]] || `code 0x${replyHead[1].toString(16)}`;
      throw new Error(`SOCKS5 tunnel failed: ${detail}`);
    }

    const atyp = replyHead[3];
    if (atyp === 0x01) {
      await reader.readExact(4 + 2);
    } else if (atyp === 0x04) {
      await reader.readExact(16 + 2);
    } else if (atyp === 0x03) {
      const lenBuf = await reader.readExact(1);
      await reader.readExact(lenBuf[0] + 2);
    } else {
      throw new Error(`Unsupported SOCKS5 bound address type (${atyp})`);
    }
  } finally {
    reader.release();
  }
}

async function negotiateSocks4Tunnel(
  socket: net.Socket,
  proxy: ParsedProxyConfig,
  targetHost: string,
  targetPort: number
): Promise<void> {
  const reader = new HandshakeSocketReader(socket);
  try {
    const cleanHost = targetHost.replace(/^\[|\]$/g, '');
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    const userBuf = Buffer.from(proxy.username || '', 'utf8');

    let reqPkt: Buffer;
    if (net.isIP(cleanHost) === 4) {
      reqPkt = Buffer.concat([
        Buffer.from([0x04, 0x01]),
        portBuf,
        encodeIpv4Bytes(cleanHost),
        userBuf,
        Buffer.from([0x00]),
      ]);
    } else {
      // SOCKS4a remote hostname resolution (0.0.0.1 + userId\0 + hostname\0)
      const hostBuf = Buffer.from(cleanHost, 'utf8');
      reqPkt = Buffer.concat([
        Buffer.from([0x04, 0x01]),
        portBuf,
        Buffer.from([0x00, 0x00, 0x00, 0x01]),
        userBuf,
        Buffer.from([0x00]),
        hostBuf,
        Buffer.from([0x00]),
      ]);
    }

    socket.write(reqPkt);
    const resp = await reader.readExact(8);
    if (resp[1] !== 0x5a) {
      throw new Error(`SOCKS4 tunnel rejected (code 0x${resp[1].toString(16)})`);
    }
  } finally {
    reader.release();
  }
}

export function buildProxyAuthHeader(proxy: ParsedProxyConfig): string | undefined {
  if (!proxy.username && !proxy.password) return undefined;
  const creds = Buffer.from(`${proxy.username}:${proxy.password}`, 'utf8').toString('base64');
  return `Basic ${creds}`;
}

async function negotiateHttpConnectTunnel(
  socket: net.Socket,
  proxy: ParsedProxyConfig,
  targetHost: string,
  targetPort: number
): Promise<void> {
  const reader = new HandshakeSocketReader(socket);
  try {
    const hostPort =
      targetHost.includes(':') && !targetHost.startsWith('[')
        ? `[${targetHost}]:${targetPort}`
        : `${targetHost}:${targetPort}`;
    const lines = [
      `CONNECT ${hostPort} HTTP/1.1`,
      `Host: ${hostPort}`,
      'Proxy-Connection: keep-alive',
    ];
    const auth = buildProxyAuthHeader(proxy);
    if (auth) {
      lines.push(`Proxy-Authorization: ${auth}`);
    }
    lines.push('', '');
    socket.write(lines.join('\r\n'));

    const rawHeaders = await reader.readUntilHeaderEnd();
    const firstLine = rawHeaders.split('\r\n')[0] || '';
    const statusMatch = firstLine.match(/^HTTP\/\d\.\d\s+(\d{3})/i);
    const code = statusMatch ? Number(statusMatch[1]) : 0;

    if (code === 407) {
      throw new Error('Proxy authentication failed (HTTP 407) — check proxy username and password');
    }
    if (code !== 200) {
      throw new Error(`Proxy CONNECT failed (HTTP ${code || 'unknown'})`);
    }
  } finally {
    reader.release();
  }
}

// Browser-aligned BoringSSL / Chrome TLS cipher order & ECDH curves so Cloudflare / WAF
// TLS fingerprinting (JA3 / ALPN) treats outbound HTTPS connections like modern browsers/STBs.
export const BROWSER_TLS_CIPHERS = [
  'TLS_AES_128_GCM_SHA256',
  'TLS_AES_256_GCM_SHA384',
  'TLS_CHACHA20_POLY1305_SHA256',
  'ECDHE-ECDSA-AES128-GCM-SHA256',
  'ECDHE-RSA-AES128-GCM-SHA256',
  'ECDHE-ECDSA-AES256-GCM-SHA384',
  'ECDHE-RSA-AES256-GCM-SHA384',
  'ECDHE-ECDSA-CHACHA20-POLY1305',
  'ECDHE-RSA-CHACHA20-POLY1305',
  'ECDHE-RSA-AES128-SHA',
  'ECDHE-RSA-AES256-SHA',
  'AES128-GCM-SHA256',
  'AES256-GCM-SHA384',
  'AES128-SHA',
  'AES256-SHA',
].join(':');

function upgradeSocketToTls(
  rawSocket: net.Socket,
  targetHost: string,
  timeoutMs: number
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const cleanHost = targetHost.replace(/^\[|\]$/g, '');
    const tlsSocket = tls.connect({
      socket: rawSocket,
      servername: net.isIP(cleanHost) ? undefined : cleanHost,
      ALPNProtocols: ['http/1.1'],
      ciphers: BROWSER_TLS_CIPHERS,
      ecdhCurve: 'X25519:P-256:P-384',
      minVersion: 'TLSv1.2',
      rejectUnauthorized: false,
    });

    const timer = setTimeout(() => {
      tlsSocket.destroy();
      reject(new Error('TLS handshake over proxy timed out'));
    }, timeoutMs);

    const onSecure = () => {
      clearTimeout(timer);
      tlsSocket.removeListener('error', onErr);
      resolve(tlsSocket);
    };
    const onErr = (err: Error) => {
      clearTimeout(timer);
      tlsSocket.removeListener('secureConnect', onSecure);
      reject(err);
    };

    tlsSocket.once('secureConnect', onSecure);
    tlsSocket.once('error', onErr);
  });
}

export async function openProxiedTunnelSocket(
  proxy: ParsedProxyConfig,
  targetUrl: URL,
  timeoutMs: number
): Promise<net.Socket> {
  const isTargetHttps = targetUrl.protocol === 'https:';
  const targetHost = targetUrl.hostname;
  const targetPort = Number(targetUrl.port || (isTargetHttps ? 443 : 80));
  const startedAt = Date.now();

  const rawSocket = await openRawProxySocket(proxy, timeoutMs);
  try {
    const remainingMs = Math.max(2_500, timeoutMs - (Date.now() - startedAt));
    const hsTimer = setTimeout(() => {
      rawSocket.destroy(new Error('Proxy tunnel negotiation timed out'));
    }, remainingMs);

    try {
      if (proxy.protocol === 'socks5' || proxy.protocol === 'socks5h') {
        await negotiateSocks5Tunnel(rawSocket, proxy, targetHost, targetPort);
      } else if (proxy.protocol === 'socks4' || proxy.protocol === 'socks4a') {
        await negotiateSocks4Tunnel(rawSocket, proxy, targetHost, targetPort);
      } else {
        await negotiateHttpConnectTunnel(rawSocket, proxy, targetHost, targetPort);
      }
    } finally {
      clearTimeout(hsTimer);
    }

    if (isTargetHttps) {
      const tlsRemaining = Math.max(2_500, timeoutMs - (Date.now() - startedAt));
      return await upgradeSocketToTls(rawSocket, targetHost, tlsRemaining);
    }
    return rawSocket;
  } catch (err) {
    rawSocket.destroy();
    throw err;
  }
}

/**
 * Creates a single-request Node http.Agent / https.Agent whose `createConnection`
 * establishes the SOCKS5 / SOCKS4 / HTTP-CONNECT (+ TLS) tunnel transparently.
 */
export function createProxyTunnelAgent(
  proxy: ParsedProxyConfig,
  targetUrl: URL,
  timeoutMs: number
): http.Agent | https.Agent {
  const isTargetHttps = targetUrl.protocol === 'https:';
  const AgentClass = isTargetHttps ? https.Agent : http.Agent;
  const agent = new AgentClass({ keepAlive: false });

  // Override createConnection to establish our async proxy tunnel
  (agent as any).createConnection = (
    _opts: unknown,
    cb: (err: Error | null, socket?: net.Socket) => void
  ) => {
    openProxiedTunnelSocket(proxy, targetUrl, timeoutMs)
      .then((sock) => cb(null, sock))
      .catch((err) => cb(err as Error));
    return undefined;
  };

  return agent;
}
