import crypto from 'node:crypto';
import { MAG_USER_AGENT } from './config.js';
import {
  computeStalkerDeviceInfo,
  sanitizeDeviceField,
  sanitizeMacAddress,
  sanitizeStalkerPortalUrl,
  sha1Lower,
  type ComputedDeviceInfo,
  type DeviceExtras,
} from './crypto.js';
import {
  httpFetchBuffer,
  type HttpFetchOptions,
  type HttpFetchResult,
} from './httpHelper.js';
import type { ChannelItem, PortalProfile, StalkerUaProfile } from './storage.js';
import {
  detectChannelLanguage,
  isAdultChannel,
  isAdultGenreName,
} from './contentClassifier.js';

const ALL_UA_PROFILES: StalkerUaProfile[] = [
  'mag',
  'chrome-stb',
  'tivimate',
  'mag-modern',
];

export function resolveStalkerUserAgent(profile?: StalkerUaProfile): string {
  switch (profile) {
    case 'chrome-stb':
      return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    case 'tivimate':
      return 'TiviMate/5.1.5 (Linux; Android 12; TV Box)';
    case 'mag-modern':
      return 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 4 rev: 2738 Mobile Safari/533.3';
    case 'mag':
    default:
      return MAG_USER_AGENT;
  }
}

export interface EpgEntry {
  id: string;
  name: string;
  descr: string;
  startTimestamp: number;
  stopTimestamp: number;
  time: string;
  timeTo: string;
}

export class StalkerClient {
  private rawPortalUrl: string;
  private mac: string;
  private model: string;
  private serverUrl: string;
  private portalBase: string;
  private candidateEndpoints: Array<{ serverUrl: string; portalBase: string }>;
  private deviceInfo: ComputedDeviceInfo;
  private hasExplicitSignature: boolean;
  private hasExplicitDeviceOverrides: boolean;
  private token: string;
  private random: string;
  private proxyUrl: string;
  private clientIp: string;
  private uaProfile: StalkerUaProfile;
  private usePostRequests = false;
  private tokenVerified = false;
  private lastProfileError = '';

  constructor(
    rawUrl: string,
    rawMac: string,
    model = 'MAG250',
    extras: DeviceExtras = {},
    existingToken = '',
    knownServerUrl = '',
    knownPortalBase = '',
    existingRandom = '',
    proxyUrl = '',
    uaProfile: StalkerUaProfile = 'mag',
    clientIp = ''
  ) {
    this.rawPortalUrl = sanitizeStalkerPortalUrl(rawUrl);
    this.mac = sanitizeMacAddress(rawMac);
    this.model = (model || 'MAG250').trim().toUpperCase();
    this.token = existingToken || '';
    this.random = existingRandom || '';
    this.proxyUrl = (proxyUrl || '').trim();
    this.clientIp = (clientIp || '').trim();
    this.uaProfile = ALL_UA_PROFILES.includes(uaProfile) ? uaProfile : 'mag';
    this.hasExplicitSignature = Boolean(sanitizeDeviceField(extras.signature));
    this.hasExplicitDeviceOverrides = Boolean(
      sanitizeDeviceField(extras.sn_cut) ||
        sanitizeDeviceField(extras.sn) ||
        sanitizeDeviceField(extras.device_id) ||
        sanitizeDeviceField(extras.device_id2)
    );
    this.deviceInfo = computeStalkerDeviceInfo(this.mac, this.model, extras);

    this.candidateEndpoints = this.buildCandidates(this.rawPortalUrl);
    if (knownServerUrl && knownPortalBase) {
      this.serverUrl = sanitizeStalkerPortalUrl(knownServerUrl);
      this.portalBase = sanitizeStalkerPortalUrl(knownPortalBase);
    } else {
      this.serverUrl = this.candidateEndpoints[0].serverUrl;
      this.portalBase = this.candidateEndpoints[0].portalBase;
    }
  }

  private fetchPortal(url: string, options: HttpFetchOptions = {}): Promise<HttpFetchResult> {
    if (this.usePostRequests && (!options.method || options.method === 'GET')) {
      try {
        const parsed = new URL(url);
        if (parsed.search && parsed.search.length > 1) {
          const formBody = Buffer.from(parsed.search.slice(1), 'utf8');
          parsed.search = '';
          return httpFetchBuffer(parsed.toString(), {
            ...options,
            method: 'POST',
            body: formBody,
            headers: {
              ...(options.headers || {}),
              'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            },
            ...(this.proxyUrl ? { proxyUrl: this.proxyUrl } : {}),
            ...(this.clientIp ? { clientIp: this.clientIp } : {}),
          });
        }
      } catch {
        // fallback to GET
      }
    }
    return httpFetchBuffer(url, {
      ...options,
      ...(this.proxyUrl ? { proxyUrl: this.proxyUrl } : {}),
      ...(this.clientIp ? { clientIp: this.clientIp } : {}),
    });
  }

  private buildCandidates(
    rawUrl: string
  ): Array<{ serverUrl: string; portalBase: string }> {
    let clean = sanitizeStalkerPortalUrl(rawUrl).replace(/[?#].*$/, '').replace(/\/+$/, '');
    const hadStalkerPortal = /\/stalker_portal(\/|$)/i.test(clean);
    const hadExplicitPortalPhp = /\/portal\.php$/i.test(clean);

    // Strip known endpoint suffixes to get clean base origin + optional subpath
    clean = clean
      .replace(/\/server\/load\.php$/i, '')
      .replace(/\/portal\.php$/i, '')
      .replace(/\/index\.html?$/i, '')
      .replace(/\/c$/i, '')
      .replace(/\/stalker_portal$/i, '')
      .replace(/\/+$/, '');

    const withStalkerLoad = {
      serverUrl: `${clean}/stalker_portal/server/load.php`,
      portalBase: `${clean}/stalker_portal/c/`,
    };
    const withStalkerPortalPhp = {
      serverUrl: `${clean}/stalker_portal/portal.php`,
      portalBase: `${clean}/stalker_portal/c/`,
    };
    const rootPortalPhp = {
      serverUrl: `${clean}/portal.php`,
      portalBase: `${clean}/c/`,
    };
    const rootLoad = {
      serverUrl: `${clean}/server/load.php`,
      portalBase: `${clean}/c/`,
    };

    // Prioritize `/stalker_portal/server/load.php` & `/portal.php` BEFORE `/stalker_portal/portal.php`
    // so Nginx `deny all;` rules on secondary PHP files never trigger unnecessary WAF 403s.
    const ordered: Array<{ serverUrl: string; portalBase: string }> = hadExplicitPortalPhp
      ? hadStalkerPortal
        ? [withStalkerPortalPhp, withStalkerLoad, rootPortalPhp, rootLoad]
        : [rootPortalPhp, rootLoad, withStalkerLoad, withStalkerPortalPhp]
      : hadStalkerPortal
        ? [withStalkerLoad, withStalkerPortalPhp, rootPortalPhp, rootLoad]
        : [withStalkerLoad, rootPortalPhp, rootLoad, withStalkerPortalPhp];

    // If `clean` had a custom subpath (e.g. `http://host/tv`), also append bare origin candidates
    try {
      const parsedOrigin = new URL(clean).origin;
      if (parsedOrigin && parsedOrigin !== clean) {
        ordered.push(
          {
            serverUrl: `${parsedOrigin}/stalker_portal/server/load.php`,
            portalBase: `${parsedOrigin}/stalker_portal/c/`,
          },
          {
            serverUrl: `${parsedOrigin}/portal.php`,
            portalBase: `${parsedOrigin}/c/`,
          },
          {
            serverUrl: `${parsedOrigin}/server/load.php`,
            portalBase: `${parsedOrigin}/c/`,
          }
        );
      }
    } catch {
      // ignore invalid URL
    }

    const seen = new Set<string>();
    return ordered.filter((item) => {
      if (seen.has(item.serverUrl)) return false;
      seen.add(item.serverUrl);
      return true;
    });
  }

  private syncEndpointFromRedirect(finalUrl: string): void {
    if (!finalUrl) return;
    try {
      const parsed = new URL(finalUrl);
      const cleanServer = `${parsed.origin}${parsed.pathname}`;
      if (/\/(load|portal)\.php$/i.test(cleanServer)) {
        this.serverUrl = cleanServer;
        if (/\/stalker_portal\//i.test(cleanServer)) {
          const basePrefix = cleanServer.replace(/\/stalker_portal\/.*$/i, '');
          this.portalBase = `${basePrefix}/stalker_portal/c/`;
        } else {
          const basePrefix = cleanServer
            .replace(/\/server\/load\.php$/i, '')
            .replace(/\/portal\.php$/i, '');
          this.portalBase = `${basePrefix}/c/`;
        }
      }
    } catch {
      // keep existing serverUrl / portalBase
    }
  }

  private buildHeaders(
    includeAuth = true,
    profileOverride?: StalkerUaProfile
  ): Record<string, string> {
    const activeProfile = profileOverride || this.uaProfile;
    // CRITICAL: Real Infomir MAG STBs, TiviMate, OTT Navigator, and StbEmu send literal colons
    // in the MAC cookie (`mac=00:1A:79:00:09:D9`), NOT URL-encoded `%3A`. Stream4K / XUI.one /
    // Nginx gateways validate raw `$http_cookie` regexes and reject `00%3A1A%3A79...`!
    const linkType =
      activeProfile === 'tivimate' || activeProfile === 'mag-modern' ? 'Ethernet' : 'WiFi';
    const headers: Record<string, string> = {
      'User-Agent': resolveStalkerUserAgent(activeProfile),
      'X-User-Agent': `Model: ${this.model}; Link: ${linkType}`,
      Accept:
        activeProfile === 'chrome-stb'
          ? 'application/json, text/javascript, */*; q=0.01'
          : '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      Cookie: `mac=${this.mac}; stb_lang=en; timezone=GMT`,
      Referer: this.portalBase,
    };
    if (activeProfile === 'chrome-stb') {
      headers['X-Requested-With'] = 'XMLHttpRequest';
      headers['Cache-Control'] = 'no-cache';
      try {
        headers.Origin = new URL(this.portalBase).origin;
      } catch {
        // omit Origin
      }
    }
    if (includeAuth && this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  private parseJsonLoose(body: string): Record<string, any> | null {
    if (!body) return null;
    try {
      const direct = JSON.parse(body);
      return direct && typeof direct === 'object' ? direct : null;
    } catch {
      // Some portals prepend BOM or PHP warnings before JSON object
      const start = body.indexOf('{');
      const end = body.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try {
          const sliced = JSON.parse(body.slice(start, end + 1));
          return sliced && typeof sliced === 'object' ? sliced : null;
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  private isWafOrBotBlockStatus(statusCode: number, body: string): boolean {
    if (statusCode === 403 || statusCode === 406 || statusCode === 503) return true;
    if (statusCode === 200 && body) {
      const low = body.toLowerCase();
      if (
        !low.includes('"token"') &&
        (low.includes('just a moment...') ||
          low.includes('cf_chl_opt') ||
          low.includes('attention required! | cloudflare') ||
          low.includes('ddos-guard'))
      ) {
        return true;
      }
    }
    return false;
  }

  private extractTokenFromHandshakeResponse(
    res: HttpFetchResult
  ): { token: string; random: string } | null {
    if (res.statusCode !== 200 || !res.body) return null;
    const parsed = this.parseJsonLoose(res.body);
    const token = parsed?.js?.token || parsed?.token || '';
    if (!token) return null;
    const random = parsed?.js?.random
      ? String(parsed.js.random).trim()
      : parsed?.random
        ? String(parsed.random).trim()
        : '';
    return { token: String(token).trim(), random };
  }

  private async tryHandshakeOnCandidate(
    candidate: { serverUrl: string; portalBase: string }
  ): Promise<{
    success: boolean;
    token: string;
    random?: string;
    statusCode: number;
    body: string;
    error: string;
    rateLimited?: boolean;
  }> {
    this.serverUrl = candidate.serverUrl;
    this.portalBase = candidate.portalBase;

    const handshakeQueries = [
      new URLSearchParams({
        type: 'stb',
        action: 'handshake',
        token: '',
        prehash: '0',
        JsHttpRequest: '1-xml',
      }),
      new URLSearchParams({
        type: 'stb',
        action: 'handshake',
        token: '',
        JsHttpRequest: '1-xml',
      }),
    ];

    // Order UA profiles starting with the portal's preferred/current profile
    const profileOrder: StalkerUaProfile[] = [
      this.uaProfile,
      ...ALL_UA_PROFILES.filter((p) => p !== this.uaProfile),
    ];

    let lastStatus = 0;
    let lastBody = '';
    let lastErr = '';

    for (let pIdx = 0; pIdx < profileOrder.length; pIdx++) {
      const profileToTry = profileOrder[pIdx];

      for (let i = 0; i < handshakeQueries.length; i++) {
        const qsStr = handshakeQueries[i].toString();
        const url = `${this.serverUrl}?${qsStr}`;
        const res = await httpFetchBuffer(url, {
          headers: this.buildHeaders(false, profileToTry),
          timeoutMs: 12_000,
          ...(this.proxyUrl ? { proxyUrl: this.proxyUrl } : {}),
          ...(this.clientIp ? { clientIp: this.clientIp } : {}),
        });

        lastStatus = res.statusCode;
        lastBody = res.body;
        lastErr = res.error || '';

        if (res.statusCode === 429) {
          return {
            success: false,
            token: '',
            statusCode: 429,
            body: res.body,
            error: 'Rate limited by portal (HTTP 429). Please wait a moment and try again.',
            rateLimited: true,
          };
        }

        const extracted = this.extractTokenFromHandshakeResponse(res);
        if (extracted) {
          this.uaProfile = profileToTry;
          this.usePostRequests = false;
          this.syncEndpointFromRedirect(res.finalUrl);
          this.token = extracted.token;
          this.random = extracted.random;
          return {
            success: true,
            token: this.token,
            random: this.random,
            statusCode: 200,
            body: res.body,
            error: '',
          };
        }

        // Only try the second query variant (without prehash) if HTTP 200 answered without a WAF challenge
        if (res.statusCode !== 200 || this.isWafOrBotBlockStatus(res.statusCode, res.body)) {
          break;
        }
      }

      // If GET returned 403/405 with chrome-stb, also try POST form-urlencoded once (bypasses GET query WAF rules)
      if ((lastStatus === 403 || lastStatus === 405) && profileToTry === 'chrome-stb') {
        const postBody = Buffer.from(handshakeQueries[0].toString(), 'utf8');
        const postRes = await httpFetchBuffer(this.serverUrl, {
          method: 'POST',
          body: postBody,
          headers: {
            ...this.buildHeaders(false, profileToTry),
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          },
          timeoutMs: 12_000,
          ...(this.proxyUrl ? { proxyUrl: this.proxyUrl } : {}),
          ...(this.clientIp ? { clientIp: this.clientIp } : {}),
        });
        const extractedPost = this.extractTokenFromHandshakeResponse(postRes);
        if (extractedPost) {
          this.uaProfile = profileToTry;
          this.usePostRequests = true;
          this.syncEndpointFromRedirect(postRes.finalUrl);
          this.token = extractedPost.token;
          this.random = extractedPost.random;
          return {
            success: true,
            token: this.token,
            random: this.random,
            statusCode: 200,
            body: postRes.body,
            error: '',
          };
        }
      }

      // Only rotate User-Agent profiles if this candidate looked blocked by Cloudflare/WAF (403/406/503/challenge);
      // if it returned 404 Not Found or network error, immediately move to the next URL candidate!
      if (!this.isWafOrBotBlockStatus(lastStatus, lastBody)) {
        break;
      }
    }

    return {
      success: false,
      token: '',
      statusCode: lastStatus,
      body: lastBody,
      error: lastErr,
    };
  }

  private async warmupAndDiscoverCandidates(
    entryUrl: string,
    knownServers: Set<string>
  ): Promise<{
    extraCandidates: Array<{ serverUrl: string; portalBase: string }>;
    receivedCookies: boolean;
  }> {
    if (!entryUrl) return { extraCandidates: [], receivedCookies: false };

    let res = await httpFetchBuffer(entryUrl, {
      headers: this.buildHeaders(false, 'chrome-stb'),
      timeoutMs: 10_000,
      ...(this.proxyUrl ? { proxyUrl: this.proxyUrl } : {}),
      ...(this.clientIp ? { clientIp: this.clientIp } : {}),
    });

    if (res.statusCode === 403) {
      const fallbackRes = await httpFetchBuffer(entryUrl, {
        headers: this.buildHeaders(false, 'mag'),
        timeoutMs: 8_000,
        ...(this.proxyUrl ? { proxyUrl: this.proxyUrl } : {}),
        ...(this.clientIp ? { clientIp: this.clientIp } : {}),
      });
      if (fallbackRes.statusCode === 200 || fallbackRes.headers['set-cookie']) {
        res = fallbackRes;
      }
    }

    const receivedCookies = Boolean(res.headers['set-cookie']);
    const discoveredUrls = new Set<string>();
    if (res.finalUrl && res.finalUrl !== entryUrl) {
      discoveredUrls.add(res.finalUrl);
    }

    // Detect HTML meta-refresh, JS location, or Stalker xpcom loader paths
    if (res.body) {
      const metaMatch = res.body.match(
        /http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'\s>]+)/i
      );
      if (metaMatch?.[1]) {
        try {
          discoveredUrls.add(new URL(metaMatch[1], res.finalUrl || entryUrl).toString());
        } catch {
          // ignore invalid URL
        }
      }
      const jsLocMatch = res.body.match(
        /(?:window\.)?location(?:\.href|\.replace)?\s*(?:=|\()\s*["'](https?:\/\/[^"']+)["']/i
      );
      if (jsLocMatch?.[1]) {
        discoveredUrls.add(jsLocMatch[1]);
      }
      const apiPathMatch = res.body.match(
        /["']((?:https?:\/\/[^"']+)?\/[A-Za-z0-9_/-]*?(?:server\/load|portal)\.php)["']/i
      );
      if (apiPathMatch?.[1]) {
        try {
          discoveredUrls.add(new URL(apiPathMatch[1], res.finalUrl || entryUrl).toString());
        } catch {
          // ignore
        }
      }
    }

    const extraCandidates: Array<{ serverUrl: string; portalBase: string }> = [];
    for (const disc of discoveredUrls) {
      for (const cand of this.buildCandidates(disc)) {
        if (!knownServers.has(cand.serverUrl)) {
          knownServers.add(cand.serverUrl);
          extraCandidates.push(cand);
        }
      }
    }
    return { extraCandidates, receivedCookies };
  }

  private buildAlternateSchemeUrl(rawUrl: string): string | null {
    try {
      const parsed = new URL(rawUrl);
      const isLocal =
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname.endsWith('.invalid');
      if (isLocal) return null;
      // Only auto-switch http <-> https when no custom non-standard port (like :8080) was specified
      if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
        return null;
      }
      parsed.port = '';
      parsed.protocol = parsed.protocol === 'https:' ? 'http:' : 'https:';
      return parsed.toString();
    } catch {
      return null;
    }
  }

  public async handshake(): Promise<{
    success: boolean;
    token: string;
    random?: string;
    error?: string;
    raw?: string;
    firewallBlocked?: boolean;
  }> {
    let lastStatus = 0;
    let lastBody = '';
    let lastErr = '';
    let sawHttp200 = false;
    let bestNon403Status = 0;
    let bestNon403Body = '';
    let sawFirewall403 = false;

    const recordFailure = (attempt: {
      statusCode: number;
      body: string;
      error: string;
    }) => {
      lastStatus = attempt.statusCode;
      lastBody = attempt.body;
      lastErr = attempt.error;

      if (attempt.statusCode === 200 && !this.isWafOrBotBlockStatus(200, attempt.body)) {
        sawHttp200 = true;
        bestNon403Status = 200;
        bestNon403Body = attempt.body;
      } else if (
        attempt.statusCode > 0 &&
        attempt.statusCode !== 403 &&
        attempt.statusCode !== 404 &&
        bestNon403Status !== 200
      ) {
        bestNon403Status = attempt.statusCode;
        bestNon403Body = attempt.body;
      }

      if (this.isWafOrBotBlockStatus(attempt.statusCode, attempt.body)) {
        sawFirewall403 = true;
      }
    };

    // Put current serverUrl first, followed by other candidates
    const seen = new Set<string>();
    const ordered = [
      { serverUrl: this.serverUrl, portalBase: this.portalBase },
      ...this.candidateEndpoints,
    ].filter((c) => {
      if (seen.has(c.serverUrl)) return false;
      seen.add(c.serverUrl);
      return true;
    });

    for (const candidate of ordered) {
      const attempt = await this.tryHandshakeOnCandidate(candidate);
      if (attempt.rateLimited) {
        return { success: false, token: '', error: attempt.error };
      }
      if (attempt.success) {
        return { success: true, token: attempt.token, random: attempt.random || '' };
      }
      recordFailure(attempt);
    }

    // Stage 2: Warmup `/c/` portal entry (captures Cloudflare `__cf_bm` / session cookies & discovers redirects)
    const { extraCandidates, receivedCookies } = await this.warmupAndDiscoverCandidates(
      this.rawPortalUrl,
      seen
    );

    // If `/c/` issued upstream session/Cloudflare cookies, re-test primary candidate with those cookies!
    if (receivedCookies && ordered[0]) {
      const retryWithCookie = await this.tryHandshakeOnCandidate(ordered[0]);
      if (retryWithCookie.rateLimited) {
        return { success: false, token: '', error: retryWithCookie.error };
      }
      if (retryWithCookie.success) {
        return {
          success: true,
          token: retryWithCookie.token,
          random: retryWithCookie.random || '',
        };
      }
      recordFailure(retryWithCookie);
    }

    for (const candidate of extraCandidates) {
      const attempt = await this.tryHandshakeOnCandidate(candidate);
      if (attempt.rateLimited) {
        return { success: false, token: '', error: attempt.error };
      }
      if (attempt.success) {
        this.candidateEndpoints.unshift({
          serverUrl: this.serverUrl,
          portalBase: this.portalBase,
        });
        return { success: true, token: attempt.token, random: attempt.random || '' };
      }
      recordFailure(attempt);
    }

    // Stage 3: Automatic HTTP <-> HTTPS scheme fallback (many Cloudflare Stalker portals block HTTP API calls
    // with 403 while allowing HTTPS, OR block HTTPS TLS JA3 while allowing plain HTTP on port 80!)
    const altSchemeUrl = this.buildAlternateSchemeUrl(this.rawPortalUrl);
    if (altSchemeUrl && (sawFirewall403 || lastErr || lastStatus >= 500 || lastStatus === 0)) {
      const altCandidates = this.buildCandidates(altSchemeUrl).filter((c) => {
        if (seen.has(c.serverUrl)) return false;
        seen.add(c.serverUrl);
        return true;
      });

      for (const candidate of altCandidates) {
        const attempt = await this.tryHandshakeOnCandidate(candidate);
        if (attempt.rateLimited) {
          return { success: false, token: '', error: attempt.error };
        }
        if (attempt.success) {
          this.candidateEndpoints.unshift({
            serverUrl: this.serverUrl,
            portalBase: this.portalBase,
          });
          return { success: true, token: attempt.token, random: attempt.random || '' };
        }
        recordFailure(attempt);
      }
    }

    if (lastErr && !sawHttp200 && !sawFirewall403) {
      return {
        success: false,
        token: '',
        error: `Connection error: ${lastErr}`,
      };
    }

    // Avoid false-403 overwrite: if an earlier endpoint answered HTTP 200 (not a WAF page), report that!
    const effectiveStatus = sawHttp200
      ? 200
      : bestNon403Status || lastStatus;
    const effectiveBody = sawHttp200
      ? bestNon403Body
      : bestNon403Body || lastBody;
    const lowerBody = (effectiveBody || lastBody || '').toLowerCase();

    if (lowerBody.includes('banned') || lowerBody.includes('your stb is blocked')) {
      return {
        success: false,
        token: '',
        error: 'Portal rejected MAC during handshake (MAC blocked or banned by provider).',
        raw: (effectiveBody || lastBody).slice(0, 300),
      };
    }

    if (
      !sawHttp200 &&
      (sawFirewall403 ||
        (effectiveStatus === 403 &&
          (lowerBody.includes('cloudflare') ||
            lowerBody.includes('cf-ray') ||
            lowerBody.includes('access denied') ||
            lowerBody.includes('forbidden'))))
    ) {
      const isInteractiveChallenge =
        lowerBody.includes('just a moment...') || lowerBody.includes('cf_chl_opt');
      const viaProxyNote = this.proxyUrl
        ? ' Your active proxy IP is also blocked by this portal — switch to a Residential Proxy in the portal’s target country.'
        : ' This cloud server’s datacenter IP is region/ASN-blocked by the portal — enable a Residential / SOCKS5 / Cloudflare Worker Proxy below to connect.';
      return {
        success: false,
        token: '',
        firewallBlocked: true,
        error: isInteractiveChallenge
          ? `Cloudflare Bot/JS Challenge blocked datacenter IP (HTTP ${lastStatus || 403}).${viaProxyNote}`
          : `Portal firewall / Cloudflare blocked server IP (HTTP ${lastStatus || 403}).${viaProxyNote}`,
        raw: (lastBody || effectiveBody).slice(0, 300),
      };
    }

    return {
      success: false,
      token: '',
      error: effectiveBody
        ? `No Stalker token received (HTTP ${effectiveStatus})`
        : `Empty response from portal (HTTP ${effectiveStatus})`,
      raw: (effectiveBody || lastBody).slice(0, 300),
    };
  }

  private buildMagVerString(model: string): string {
    const modelNum = model.replace(/[^0-9]/g, '') || '250';
    return (
      `ImageDescription: 0.2.18-r23-${modelNum}; ` +
      `ImageDate: Wed Aug 29 10:49:53 EEST 2018; ` +
      `PORTAL version: 5.6.1; ` +
      `API Version: JS API version: 343; STB API version: 146; Player Engine version: 0x58c`
    );
  }

  private extractProfileErrorMessage(js: any, rawBody: string): string {
    if (js && typeof js === 'object' && !Array.isArray(js)) {
      const blockMsg = String(js.block_msg || '').trim();
      if (blockMsg && !js.id) {
        return blockMsg.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      }
      const msg = String(js.msg || js.text_msg || '').trim();
      if (msg && !js.id && !js.fname && !js.login) {
        return msg.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      }
    }
    const trimmed = (rawBody || '').trim();
    if (trimmed && !trimmed.startsWith('{') && trimmed.length < 180) {
      return trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
    return '';
  }

  private isValidProfileObject(js: any): js is Record<string, any> {
    if (!js || typeof js !== 'object' || Array.isArray(js)) {
      return false;
    }

    // Explicit device-lock / authentication error returned instead of user profile
    const errText = String(js.block_msg || js.msg || '').toLowerCase();
    if (
      !js.id &&
      (errText.includes('device conflict') ||
        errText.includes('authentication') ||
        errText.includes('auth') ||
        errText.includes('not valid') ||
        errText.includes('wrong') ||
        errText.includes('invalid'))
    ) {
      return false;
    }

    // Valid Ministra / Stalker / XUI.one profiles contain at least one subscriber field
    return (
      js.id !== undefined ||
      js.fname !== undefined ||
      js.name !== undefined ||
      js.login !== undefined ||
      js.mac !== undefined ||
      js.tariff_plan !== undefined ||
      js.tariff_plan_name !== undefined ||
      js.expire_billing_date !== undefined ||
      js.end_date !== undefined ||
      js.parent_password !== undefined ||
      js.storages !== undefined
    );
  }

  private async requestProfileOnce(
    signatureValue: string,
    authSecondStep: '0' | '1',
    minimalQuery = false
  ): Promise<{ js: any; rawBody: string; statusCode: number }> {
    const di = this.deviceInfo;
    const randomToken = this.random || crypto.randomBytes(16).toString('hex');
    const metrics = JSON.stringify({
      mac: di.mac,
      sn: di.snCut,
      model: di.model,
      type: 'STB',
      uid: di.deviceId2 || di.deviceId,
      random: randomToken,
    });

    const qs = minimalQuery
      ? new URLSearchParams({
          type: 'stb',
          action: 'get_profile',
          hd: '1',
          sn: di.snCut,
          stb_type: di.model,
          device_id: di.deviceId,
          device_id2: di.deviceId2,
          signature: signatureValue,
          auth_second_step: authSecondStep,
          not_valid_token: '0',
          metrics,
          JsHttpRequest: '1-xml',
        })
      : new URLSearchParams({
          type: 'stb',
          action: 'get_profile',
          hd: '1',
          ver: this.buildMagVerString(di.model),
          num_banks: '2',
          sn: di.snCut,
          stb_type: di.model,
          client_type: 'STB',
          image_version: '218',
          video_out: 'hdmi',
          device_id: di.deviceId,
          device_id2: di.deviceId2,
          signature: signatureValue,
          auth_second_step: authSecondStep,
          hw_version: '1.7-BD-00',
          not_valid_token: '0',
          hw_version_2: sha1Lower(di.mac),
          timestamp: String(Math.floor(Date.now() / 1000)),
          api_signature: '263',
          metrics,
          prehash: '0',
          JsHttpRequest: '1-xml',
        });

    const res = await this.fetchPortal(`${this.serverUrl}?${qs.toString()}`, {
      headers: this.buildHeaders(true),
      timeoutMs: 18_000,
    });

    const parsed = this.parseJsonLoose(res.body);
    const js = parsed?.js !== undefined ? parsed.js : parsed;
    return { js, rawBody: res.body, statusCode: res.statusCode };
  }

  public async getProfile(allowRehandshake = true): Promise<PortalProfile | null> {
    if (!this.token) return null;
    this.lastProfileError = '';

    const di = this.deviceInfo;

    // Signature negotiation order:
    // - If user explicitly entered a Signature -> try [explicitSig, '']
    // - If user provided MAC + SN / Device ID 1 / Device ID 2 without Signature (standard TiviMate /
    //   OTT Navigator / Stream4K setup) -> try '' (TiviMate default) first, then SHA256(snCut + mac) (StbEmu)!
    // - Otherwise -> try SHA256(snCut + mac) first, then ''!
    const sigCandidates: Array<{ sig: string; minimal: boolean }> = this.hasExplicitSignature
      ? [
          { sig: di.signature, minimal: false },
          { sig: '', minimal: false },
          { sig: di.signature, minimal: true },
        ]
      : this.hasExplicitDeviceOverrides
        ? [
            { sig: '', minimal: false },
            { sig: di.signature, minimal: false },
            { sig: '', minimal: true },
          ]
        : [
            { sig: di.signature, minimal: false },
            { sig: '', minimal: false },
            { sig: '', minimal: true },
          ];

    let validJs: Record<string, any> | null = null;

    for (let idx = 0; idx < sigCandidates.length; idx++) {
      if (idx > 0) {
        if (!allowRehandshake) break;
        // Ministra invalidates `handshake` random/token after a rejected `get_profile`,
        // so refresh handshake before trying the next signature variant!
        const hs = await this.handshake();
        if (!hs.success) break;
      }

      const candidate = sigCandidates[idx];
      let attempt = await this.requestProfileOnce(candidate.sig, '0', candidate.minimal);

      // Handle Ministra 2-step authentication request (`status === 2` without profile id)
      if (
        attempt.js &&
        typeof attempt.js === 'object' &&
        !Array.isArray(attempt.js) &&
        Number(attempt.js.status) === 2 &&
        !attempt.js.id
      ) {
        attempt = await this.requestProfileOnce(candidate.sig, '1', candidate.minimal);
      }

      if (this.isValidProfileObject(attempt.js)) {
        validJs = attempt.js;
        break;
      }

      const extractedErr = this.extractProfileErrorMessage(attempt.js, attempt.rawBody);
      if (extractedErr) {
        this.lastProfileError = extractedErr;
      }
    }

    if (!validJs) {
      return null;
    }

    const js = validJs;

    // Optional secondary account_info fetch for portals storing expiry in get_main_info
    let expiry: string | null =
      js.expire_billing_date || js.end_date || js.phone || null;
    let tariff =
      typeof js.tariff_plan === 'object' && js.tariff_plan !== null
        ? js.tariff_plan.name || ''
        : typeof js.tariff_plan_name === 'string'
          ? js.tariff_plan_name
          : '';

    if (!expiry) {
      const accQs = new URLSearchParams({
        type: 'account_info',
        action: 'get_main_info',
        JsHttpRequest: '1-xml',
      });
      const accRes = await this.fetchPortal(`${this.serverUrl}?${accQs.toString()}`, {
        headers: this.buildHeaders(true),
        timeoutMs: 7_000,
      });
      const accParsed = this.parseJsonLoose(accRes.body);
      const accJs = accParsed?.js;
      if (accJs && typeof accJs === 'object' && !Array.isArray(accJs)) {
        expiry = accJs.phone || accJs.end_date || expiry;
        if (!tariff && typeof accJs.tariff_plan === 'string') {
          tariff = accJs.tariff_plan;
        }
      }
    }

    const parentPassword =
      js.parent_password !== undefined && js.parent_password !== null
        ? String(js.parent_password).trim()
        : '';

    const isBlocked =
      Boolean(js.block_msg) || String(js.status || '').toLowerCase() === 'blocked';

    return {
      id: String(js.id ?? ''),
      login: String(js.login ?? ''),
      name: String(js.name || js.fname || ''),
      expiry: expiry ? String(expiry) : null,
      tariff: String(tariff || ''),
      status: isBlocked ? 'Blocked' : 'Active',
      maxConnections: js.storages ? String(Object.keys(js.storages).length) : undefined,
      password: String(parentPassword || js.password || ''),
      parentPassword,
      hasParentPassword: Boolean(parentPassword),
    };
  }

  public async ensureToken(): Promise<boolean> {
    if (this.tokenVerified) return true;

    if (this.token) {
      const profile = await this.getProfile(false);
      if (profile) {
        this.tokenVerified = true;
        return true;
      }
      this.token = '';
    }

    const hs = await this.handshake();
    if (!hs.success) return false;

    const profile = await this.getProfile(true);
    if (profile) {
      this.tokenVerified = true;
      return true;
    }
    return false;
  }

  public async connect(): Promise<{
    success: boolean;
    token?: string;
    random?: string;
    device?: ComputedDeviceInfo;
    server_url?: string;
    portal_base?: string;
    ua_profile?: StalkerUaProfile;
    profile?: PortalProfile;
    saved_at?: string;
    error?: string;
    raw?: string;
    firewallBlocked?: boolean;
  }> {
    this.tokenVerified = false;
    if (!this.mac) {
      return {
        success: false,
        error: 'Valid MAC address is required (e.g. 00:1A:79:00:09:D9).',
      };
    }

    const hs = await this.handshake();
    if (!hs.success) {
      return {
        success: false,
        error: hs.error || 'Handshake failed',
        raw: hs.raw || '',
        firewallBlocked: hs.firewallBlocked,
      };
    }

    const profile = await this.getProfile(true);
    if (!profile) {
      const detail = this.lastProfileError
        ? ` (${this.lastProfileError})`
        : ' (MAC/SN/Device ID may be unauthorized, locked to another signature, or expired)';
      return {
        success: false,
        error: `Handshake succeeded, but profile verification failed${detail}.`,
        token: this.token,
      };
    }

    this.tokenVerified = true;
    return {
      success: true,
      token: this.token,
      random: this.random || '',
      device: this.deviceInfo,
      server_url: this.serverUrl,
      portal_base: this.portalBase,
      ua_profile: this.uaProfile,
      profile,
      saved_at: new Date().toISOString(),
    };
  }

  public async getGenreDetails(
    verify = true
  ): Promise<Record<string, { title: string; censored: boolean }>> {
    if (verify && !(await this.ensureToken())) return {};

    const endpoints = [
      '?type=itv&action=get_genres&JsHttpRequest=1-xml',
      '?type=itv&action=get_all_genres&JsHttpRequest=1-xml',
    ];

    const merged: Record<string, { title: string; censored: boolean }> = {};

    for (const ep of endpoints) {
      const res = await this.fetchPortal(`${this.serverUrl}${ep}`, {
        headers: this.buildHeaders(true),
        timeoutMs: 25_000,
      });
      const parsed = this.parseJsonLoose(res.body);
      const list = parsed?.js?.data ?? parsed?.js ?? parsed?.data;
      if (Array.isArray(list) && list.length > 0) {
        for (const g of list) {
          if (!g || typeof g !== 'object') continue;
          const id = String(g.id ?? g.genre_id ?? '0');
          const title = String(g.title ?? g.name ?? 'General').trim() || 'General';
          if (id === '*' || title.toLowerCase() === 'all') continue;
          const alias = String(g.alias ?? '').trim();
          const censored =
            Boolean(Number(g.censored ?? 0)) ||
            g.censored === true ||
            isAdultGenreName(title) ||
            isAdultGenreName(alias);
          if (!merged[id]) {
            merged[id] = { title, censored };
          } else if (censored) {
            merged[id].censored = true;
          }
        }
        // If get_genres already included censored/adult genres, no extra round-trip needed;
        // otherwise also check get_all_genres in case get_genres hid censored=1 categories!
        if (Object.values(merged).some((g) => g.censored)) {
          break;
        }
      }
    }
    return merged;
  }

  public async getGenres(verify = true): Promise<Record<string, string>> {
    const details = await this.getGenreDetails(verify);
    const out: Record<string, string> = {};
    for (const [id, info] of Object.entries(details)) {
      out[id] = info.title;
    }
    return out;
  }

  private normalizeRawChannel(
    ch: any,
    fallbackIndex: number,
    genreDetails: Record<string, { title: string; censored: boolean }>,
    fallbackGenreId?: string
  ): ChannelItem | null {
    if (!ch || typeof ch !== 'object') return null;

    const gid = String(ch.tv_genre_id ?? ch.genre_id ?? fallbackGenreId ?? '0');
    const firstCmdFromList =
      Array.isArray(ch.cmds) && ch.cmds[0]
        ? String(ch.cmds[0].cmd ?? ch.cmds[0].url ?? '').trim()
        : '';
    const cmd = String(
      ch.cmd ||
        ch.url ||
        firstCmdFromList ||
        (ch.id ? `ffrt http://localhost/ch/${ch.id}` : '')
    ).trim();
    if (!cmd) return null;

    const name = String(ch.name ?? ch.title ?? `Channel ${fallbackIndex}`).trim();
    const gInfo = genreDetails[gid];
    const genre_name = gInfo?.title || 'General';
    const protocolCensored =
      Boolean(Number(ch.censored ?? 0)) ||
      ch.censored === true ||
      Boolean(Number(ch.is_adult ?? ch.adult ?? ch.for_adults ?? 0)) ||
      Number(ch.age_limit ?? 0) >= 18 ||
      Boolean(gInfo?.censored);

    const censored =
      protocolCensored || isAdultChannel({ name, genre_name, cmd, censored: false });
    const lang = detectChannelLanguage({ name, genre_name });

    return {
      id: String(ch.id ?? ch.channel_id ?? fallbackIndex),
      name,
      cmd,
      logo: this.buildLogoUrl(String(ch.logo ?? '')),
      genre_id: gid,
      genre_name,
      number: Number(ch.number ?? fallbackIndex) || fallbackIndex,
      hd: Boolean(Number(ch.hd ?? 0)) || /\b(HD|FHD|4K|UHD)\b/i.test(name),
      archive: Boolean(Number(ch.enable_tv_archive ?? 0)),
      censored,
      lang,
    };
  }

  public async getChannels(): Promise<ChannelItem[]> {
    if (!(await this.ensureToken())) return [];

    const syncStartedAt = Date.now();
    const genreDetails = await this.getGenreDetails(false);

    const extractChannelArray = (parsed: Record<string, any> | null): any[] => {
      if (!parsed) return [];
      if (Array.isArray(parsed?.js?.data)) return parsed.js.data;
      if (Array.isArray(parsed?.data)) return parsed.data;
      if (Array.isArray(parsed?.js)) return parsed.js;
      if (parsed?.js && typeof parsed.js === 'object') {
        for (const val of Object.values(parsed.js)) {
          if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'object') {
            return val;
          }
        }
      }
      return [];
    };

    // Standard Infomir MAG / TiviMate get_all_channels query (avoids non-standard params rejected by strict WAFs)
    const allChQueries = [
      '?type=itv&action=get_all_channels&JsHttpRequest=1-xml',
      '?type=itv&action=get_all_channels&force_ch_link_check=0&JsHttpRequest=1-xml',
    ];

    let raw: any[] = [];
    for (const q of allChQueries) {
      const res = await this.fetchPortal(`${this.serverUrl}${q}`, {
        headers: this.buildHeaders(true),
        timeoutMs: 45_000,
      });
      raw = extractChannelArray(this.parseJsonLoose(res.body));
      if (raw.length > 0) break;
    }

    if (raw.length === 0) {
      raw = await this.fetchChannelsPaginated('*', 200);
    }

    const channels: ChannelItem[] = [];
    const seenChannelIds = new Set<string>();
    const countPerGenre = new Map<string, number>();

    for (let i = 0; i < raw.length; i++) {
      const normalized = this.normalizeRawChannel(raw[i], i + 1, genreDetails);
      if (!normalized || seenChannelIds.has(normalized.id)) continue;
      seenChannelIds.add(normalized.id);
      channels.push(normalized);
      countPerGenre.set(
        normalized.genre_id,
        (countPerGenre.get(normalized.genre_id) || 0) + 1
      );
    }

    // Stalker/Ministra/XtreamUI get_all_channels & genre=* explicitly omit censored=1 genres!
    // Bound initial-connect backfill time so 30k+ channel portals never hit cloud gateway timeouts
    // (full backfill also runs on-demand via syncMissingAdultChannels when Adult Filter is unlocked).
    const censoredGenres = Object.entries(genreDetails).filter(([, info]) => info.censored);
    for (const [gid] of censoredGenres) {
      if (Date.now() - syncStartedAt > 20_000) break;
      if ((countPerGenre.get(gid) || 0) === 0) {
        const adultRaw = await this.fetchChannelsPaginated(gid, 25);
        for (let j = 0; j < adultRaw.length; j++) {
          const normalized = this.normalizeRawChannel(
            { ...adultRaw[j], censored: 1 },
            channels.length + j + 1,
            genreDetails,
            gid
          );
          if (!normalized || seenChannelIds.has(normalized.id)) continue;
          seenChannelIds.add(normalized.id);
          channels.push(normalized);
        }
      }
    }

    return channels;
  }

  /**
   * Fast backfill for already-synced Stalker portals whose initial sync didn't pull censored=1 genres.
   */
  public async syncMissingAdultChannels(existingChannels: ChannelItem[]): Promise<ChannelItem[]> {
    if (!(await this.ensureToken())) return existingChannels;

    const genreDetails = await this.getGenreDetails(false);
    const censoredGenres = Object.entries(genreDetails).filter(([, info]) => info.censored);
    if (censoredGenres.length === 0) return existingChannels;

    const merged = [...existingChannels];
    const seenIds = new Set(merged.map((c) => c.id));

    for (const [gid] of censoredGenres) {
      const alreadyHasGenre = merged.some((c) => c.genre_id === gid);
      if (alreadyHasGenre) continue;

      const adultRaw = await this.fetchChannelsPaginated(gid, 120);
      for (let j = 0; j < adultRaw.length; j++) {
        const normalized = this.normalizeRawChannel(
          { ...adultRaw[j], censored: 1 },
          merged.length + j + 1,
          genreDetails,
          gid
        );
        if (!normalized || seenIds.has(normalized.id)) continue;
        seenIds.add(normalized.id);
        merged.push(normalized);
      }
    }

    return merged;
  }

  private async fetchChannelsPaginated(genreId = '*', maxPages = 150): Promise<any[]> {
    const all: any[] = [];
    const seenIds = new Set<string>();

    for (let page = 1; page <= maxPages; page++) {
      const qs = new URLSearchParams({
        type: 'itv',
        action: 'get_ordered_list',
        genre: genreId,
        force_ch_link_check: '',
        fav: '0',
        sortby: 'number',
        hd: '0',
        p: String(page),
        JsHttpRequest: '1-xml',
      });

      const res = await this.fetchPortal(`${this.serverUrl}?${qs.toString()}`, {
        headers: this.buildHeaders(true),
        timeoutMs: 30_000,
      });
      const parsed = this.parseJsonLoose(res.body);
      const list = parsed?.js?.data ?? parsed?.data;
      if (!Array.isArray(list) || list.length === 0) break;

      let addedThisPage = 0;
      for (const item of list) {
        const key = String(item?.id ?? item?.cmd ?? Math.random());
        if (!seenIds.has(key)) {
          seenIds.add(key);
          all.push(item);
          addedThisPage++;
        }
      }

      if (addedThisPage === 0) break;
      const total = Number(parsed?.js?.total_items ?? 0);
      if (total > 0 && all.length >= total) break;
    }

    return all;
  }

  public async getShortEpg(channelId: string, size = 8): Promise<EpgEntry[]> {
    if (!(await this.ensureToken())) return [];

    const qs = new URLSearchParams({
      type: 'itv',
      action: 'get_short_epg',
      ch_id: channelId,
      size: String(size),
      JsHttpRequest: '1-xml',
    });

    const res = await this.fetchPortal(`${this.serverUrl}?${qs.toString()}`, {
      headers: this.buildHeaders(true),
      timeoutMs: 10_000,
    });
    const parsed = this.parseJsonLoose(res.body);
    const list = Array.isArray(parsed?.js)
      ? parsed.js
      : Array.isArray(parsed?.js?.data)
        ? parsed.js.data
        : [];

    return list
      .filter((item: any) => item && typeof item === 'object')
      .map((item: any, idx: number) => {
        const parseUtcEpochFallback = (rawTs: unknown, rawDt: unknown): number => {
          const num = Number(rawTs ?? 0);
          if (Number.isFinite(num) && num > 0) return Math.floor(num);
          const str = String(rawDt ?? '').trim();
          const m = str.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/);
          if (m) {
            const hhmmss = m[2].length === 5 ? `${m[2]}:00` : m[2];
            const ms = Date.parse(`${m[1]}T${hhmmss}Z`);
            if (!Number.isNaN(ms)) return Math.floor(ms / 1000);
          }
          return 0;
        };

        return {
          id: String(item.id ?? idx),
          name: String(item.name ?? 'Program').trim(),
          descr: String(item.descr ?? '').trim(),
          startTimestamp: parseUtcEpochFallback(item.start_timestamp, item.time),
          stopTimestamp: parseUtcEpochFallback(item.stop_timestamp, item.time_to),
          time: String(item.t_time ?? item.time ?? ''),
          timeTo: String(item.t_time_to ?? item.time_to ?? ''),
        };
      });
  }

  public async createLink(rawCmd: string): Promise<string> {
    const cmd = rawCmd.trim();
    if (!cmd) return '';

    const strippedCheck = cmd.replace(/^(ffmpeg|ffrt\d*|solution)\s+/i, '').trim();
    let samePortalHost = false;
    try {
      if (/^https?:\/\//i.test(strippedCheck) && this.serverUrl) {
        samePortalHost =
          new URL(strippedCheck).hostname.toLowerCase() ===
          new URL(this.serverUrl).hostname.toLowerCase();
      }
    } catch {
      samePortalHost = false;
    }

    // Stream4K / XUI.one / XtreamUI often return `http://host/play/live.php?mac=...&stream=...`
    // WITHOUT `ffrt` prefix and WITHOUT `&play_token=...` — `create_link` MUST be called to sign it!
    const needsCreateLink =
      /^(ffrt|ffmpeg|solution)\b/i.test(cmd) ||
      /^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(strippedCheck) ||
      /\/play\/(live|movie|b2b)\.php/i.test(strippedCheck) ||
      /\/ch\/\d+/i.test(strippedCheck) ||
      samePortalHost ||
      !/^https?:\/\//i.test(strippedCheck);

    if (!needsCreateLink) {
      const m = strippedCheck.match(/(https?:\/\/[^\s"']+)/i);
      return m ? m[1] : strippedCheck;
    }

    if (!this.token) {
      await this.ensureToken();
    }

    const requestLinkOnce = async (): Promise<string> => {
      const qs = new URLSearchParams({
        type: 'itv',
        action: 'create_link',
        cmd,
        series: '',
        forced_storage: 'undefined',
        disable_ad: '0',
        download: '0',
        force_ch_link_check: '0',
        JsHttpRequest: '1-xml',
      });

      const res = await this.fetchPortal(`${this.serverUrl}?${qs.toString()}`, {
        headers: this.buildHeaders(true),
        timeoutMs: 15_000,
      });
      const parsed = this.parseJsonLoose(res.body);
      const js = parsed?.js ?? parsed;
      const resolvedRaw = String(js?.cmd ?? js?.url ?? '').trim();
      if (!resolvedRaw) return '';

      const clean = resolvedRaw.replace(/^(ffmpeg|ffrt\d*|solution)\s+/i, '').trim();
      const match = clean.match(/(https?:\/\/[^\s"']+)/i);
      if (match) return match[1];
      if (/^https?:\/\//i.test(clean)) return clean;
      if (clean.startsWith('/') && this.serverUrl) {
        try {
          return new URL(clean, this.serverUrl).toString();
        } catch {
          return '';
        }
      }
      return '';
    };

    let resolved = await requestLinkOnce();
    if (!resolved) {
      // Stale Stalker token recovery: re-handshake + get_profile once and retry create_link
      this.token = '';
      this.tokenVerified = false;
      if (await this.ensureToken()) {
        resolved = await requestLinkOnce();
      }
    }

    if (resolved) return resolved;

    // Fallback: if cmd contained a non-localhost HTTP URL
    if (
      /^https?:\/\//i.test(strippedCheck) &&
      !/^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(strippedCheck)
    ) {
      const m = strippedCheck.match(/(https?:\/\/[^\s"']+)/i);
      return m ? m[1] : strippedCheck;
    }

    return '';
  }

  private buildLogoUrl(logo: string): string {
    const clean = logo.trim();
    if (!clean) return '';
    if (/^https?:\/\//i.test(clean)) return clean;
    const base = this.serverUrl
      .replace(/\/server\/load\.php$/i, '')
      .replace(/\/portal\.php$/i, '')
      .replace(/\/+$/, '');
    return `${base}/misc/logos/320/${clean.replace(/^\/+/, '')}`;
  }

  public getToken(): string {
    return this.token;
  }

  public getRandom(): string {
    return this.random;
  }

  public getServerUrl(): string {
    return this.serverUrl;
  }

  public getPortalBase(): string {
    return this.portalBase;
  }

  public getDeviceInfo(): ComputedDeviceInfo {
    return this.deviceInfo;
  }

  public getUaProfile(): StalkerUaProfile {
    return this.uaProfile;
  }
}
