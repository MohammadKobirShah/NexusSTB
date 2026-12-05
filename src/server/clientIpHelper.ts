import net from 'node:net';
import type { Request } from 'express';

/**
 * Checks whether an IPv4 or IPv6 address is a globally routable public unicast IP
 * (rejecting loopback, RFC 1918 LAN, link-local, CGNAT, multicast, and ULA).
 */
export function isPublicRoutableIp(rawIp: string | undefined | null): boolean {
  if (!rawIp) return false;
  const ip = rawIp.trim();
  const ver = net.isIP(ip);
  if (ver === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return false;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT 100.64.0.0/10
    if (a === 198 && (b === 18 || b === 19)) return false; // Benchmark
    if (a >= 224) return false; // Multicast & Reserved
    return true;
  }

  if (ver === 6) {
    const low = ip.toLowerCase();
    if (low === '::' || low === '::1') return false;
    if (low.startsWith('fe80:') || low.startsWith('fc') || low.startsWith('fd')) return false;
    if (low.startsWith('ff')) return false;
    if (low.startsWith('2001:db8:')) return false;
    if (low.startsWith('::ffff:')) {
      return isPublicRoutableIp(low.slice(7));
    }
    return true;
  }

  return false;
}

function cleanCandidateIp(raw: string | undefined): string {
  if (!raw) return '';
  let token = raw.trim().replace(/^["']+|["']+$/g, '');
  if (!token) return '';

  // Strip IPv4:port (e.g. "203.76.110.5:54321")
  const ipv4Port = token.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (ipv4Port) {
    token = ipv4Port[1];
  }

  // Strip bracketed [IPv6]:port
  const ipv6Bracket = token.match(/^\[([0-9a-fA-F:]+)\](?::\d+)?$/);
  if (ipv6Bracket) {
    token = ipv6Bracket[1];
  }

  // Unwrap IPv4-mapped IPv6 (`::ffff:203.76.110.5`)
  if (token.toLowerCase().startsWith('::ffff:')) {
    const v4 = token.slice(7);
    if (net.isIP(v4) === 4) return v4;
  }

  return net.isIP(token) ? token : '';
}

/**
 * Safely extracts the connecting viewer's real public IP address from reverse-proxy headers
 * (`CF-Connecting-IP`, `True-Client-IP`, `X-Real-IP`, `X-Client-IP`, `X-Forwarded-For`) or socket.
 */
export type IncomingIpSource =
  | Pick<Request, 'headers'> & {
      ip?: string;
      socket?: { remoteAddress?: string | null };
    }
  | undefined
  | null;

export function extractViewerPublicIp(req: IncomingIpSource): string {
  if (!req) return '';

  const singleHeaderOrder = [
    'cf-connecting-ip',
    'true-client-ip',
    'x-client-ip',
    'fly-client-ip',
    'fastly-client-ip',
    'x-real-ip',
  ] as const;

  for (const hName of singleHeaderOrder) {
    const val = req.headers?.[hName];
    const first = Array.isArray(val) ? val[0] : val;
    if (typeof first === 'string') {
      const cleaned = cleanCandidateIp(first.split(',')[0]);
      if (isPublicRoutableIp(cleaned)) {
        return cleaned;
      }
    }
  }

  const xff = req.headers?.['x-forwarded-for'];
  const xffStr = Array.isArray(xff) ? xff.join(',') : xff;
  if (typeof xffStr === 'string' && xffStr.trim()) {
    const hops = xffStr.split(',');
    for (const hop of hops) {
      const cleaned = cleanCandidateIp(hop);
      if (isPublicRoutableIp(cleaned)) {
        return cleaned;
      }
    }
  }

  const sockAddr = cleanCandidateIp(req.socket?.remoteAddress || req.ip);
  if (isPublicRoutableIp(sockAddr)) {
    return sockAddr;
  }

  return '';
}

/**
 * Injects standard edge geo-routing client-IP headers (`X-Forwarded-For`, `X-Real-IP`,
 * `True-Client-IP`, `Client-IP`, `Forwarded`) so upstream Stalker load-balancers and CDNs
 * route manifest/token/segment requests to the edge server closest to the viewer's ISP.
 */
export function applyViewerIpHeaders(
  headers: Record<string, string>,
  viewerIp?: string | null
): Record<string, string> {
  if (!viewerIp || !isPublicRoutableIp(viewerIp)) {
    return headers;
  }
  const ip = viewerIp.trim();
  const forwardedVal = ip.includes(':') ? `for="[${ip}]"` : `for=${ip}`;
  return {
    'X-Forwarded-For': ip,
    'X-Real-IP': ip,
    'True-Client-IP': ip,
    'Client-IP': ip,
    Forwarded: forwardedVal,
    ...headers,
  };
}
