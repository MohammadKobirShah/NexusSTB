import crypto from 'node:crypto';
import { MAG_USER_AGENT } from './config.js';
import {
  computeStalkerDeviceInfo,
  type ComputedDeviceInfo,
  type DeviceExtras,
} from './crypto.js';
import { httpFetchBuffer } from './httpHelper.js';
import type { ChannelItem, PortalProfile } from './storage.js';
import {
  detectChannelLanguage,
  isAdultChannel,
  isAdultGenreName,
} from './contentClassifier.js';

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
  private mac: string;
  private model: string;
  private serverUrl: string;
  private portalBase: string;
  private candidateEndpoints: Array<{ serverUrl: string; portalBase: string }>;
  private deviceInfo: ComputedDeviceInfo;
  private token: string;
  private tokenVerified = false;

  constructor(
    rawUrl: string,
    rawMac: string,
    model = 'MAG250',
    extras: DeviceExtras = {},
    existingToken = '',
    knownServerUrl = '',
    knownPortalBase = ''
  ) {
    this.mac = rawMac.trim().toUpperCase();
    this.model = model || 'MAG250';
    this.token = existingToken || '';
    this.deviceInfo = computeStalkerDeviceInfo(this.mac, this.model, extras);

    this.candidateEndpoints = this.buildCandidates(rawUrl);
    if (knownServerUrl && knownPortalBase) {
      this.serverUrl = knownServerUrl;
      this.portalBase = knownPortalBase;
    } else {
      this.serverUrl = this.candidateEndpoints[0].serverUrl;
      this.portalBase = this.candidateEndpoints[0].portalBase;
    }
  }

  private buildCandidates(
    rawUrl: string
  ): Array<{ serverUrl: string; portalBase: string }> {
    let clean = rawUrl.trim().replace(/\/+$/, '');
    const hadStalkerPortal = /\/stalker_portal(\/|$)/i.test(clean);

    // Strip known endpoint suffixes to get clean base URL
    clean = clean
      .replace(/\/server\/load\.php$/i, '')
      .replace(/\/portal\.php$/i, '')
      .replace(/\/c$/i, '')
      .replace(/\/stalker_portal$/i, '')
      .replace(/\/+$/, '');

    const withStalker = {
      serverUrl: `${clean}/stalker_portal/server/load.php`,
      portalBase: `${clean}/stalker_portal/c/`,
    };
    const rootLoad = {
      serverUrl: `${clean}/server/load.php`,
      portalBase: `${clean}/c/`,
    };
    const portalPhp = {
      serverUrl: `${clean}/portal.php`,
      portalBase: `${clean}/c/`,
    };

    return hadStalkerPortal
      ? [withStalker, rootLoad, portalPhp]
      : [withStalker, rootLoad, portalPhp];
  }

  private buildHeaders(includeAuth = true): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': MAG_USER_AGENT,
      'X-User-Agent': `Model: ${this.model}; Link: WiFi`,
      Accept: '*/*',
      Cookie: `mac=${encodeURIComponent(this.mac)}; stb_lang=en; timezone=GMT`,
      Referer: this.portalBase,
    };
    if (includeAuth && this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  private parseJsonLoose(body: string): Record<string, any> | null {
    if (!body) return null;
    try {
      return JSON.parse(body);
    } catch {
      // Some portals prepend BOM or whitespace/warnings before JSON object
      const start = body.indexOf('{');
      const end = body.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try {
          return JSON.parse(body.slice(start, end + 1));
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  public async handshake(): Promise<{
    success: boolean;
    token: string;
    random?: string;
    error?: string;
    raw?: string;
  }> {
    let lastStatus = 0;
    let lastBody = '';
    let lastErr = '';

    // Put current serverUrl first, followed by other candidates
    const ordered = [
      { serverUrl: this.serverUrl, portalBase: this.portalBase },
      ...this.candidateEndpoints.filter((c) => c.serverUrl !== this.serverUrl),
    ];

    for (const candidate of ordered) {
      this.serverUrl = candidate.serverUrl;
      this.portalBase = candidate.portalBase;

      const qs = new URLSearchParams({
        type: 'stb',
        action: 'handshake',
        prehash: this.mac,
        token: '',
        JsHttpRequest: '1-xml',
      });
      const url = `${this.serverUrl}?${qs.toString()}`;
      const res = await httpFetchBuffer(url, {
        headers: this.buildHeaders(false),
        timeoutMs: 15_000,
      });

      lastStatus = res.statusCode;
      lastBody = res.body;
      lastErr = res.error || '';

      if (res.statusCode === 429) {
        return {
          success: false,
          token: '',
          error: 'Rate limited by portal (HTTP 429). Please wait a moment and try again.',
        };
      }

      if (res.statusCode === 200 && res.body) {
        const parsed = this.parseJsonLoose(res.body);
        const token = parsed?.js?.token || parsed?.token || '';
        if (token) {
          this.token = String(token);
          return {
            success: true,
            token: this.token,
            random: parsed?.js?.random ? String(parsed.js.random) : '',
          };
        }
      }
    }

    if (lastErr) {
      return {
        success: false,
        token: '',
        error: `Connection error: ${lastErr}`,
      };
    }

    return {
      success: false,
      token: '',
      error: lastBody
        ? `No Stalker token received (HTTP ${lastStatus})`
        : `Empty response from portal (HTTP ${lastStatus})`,
      raw: lastBody.slice(0, 300),
    };
  }

  public async getProfile(): Promise<PortalProfile | null> {
    if (!this.token) return null;

    const di = this.deviceInfo;
    const metrics = JSON.stringify({
      mac: di.mac,
      sn: di.sn,
      model: di.model,
      type: 'STB',
      random: crypto.randomBytes(8).toString('hex'),
    });

    const qs = new URLSearchParams({
      type: 'stb',
      action: 'get_profile',
      hd: '1',
      sn: di.snCut,
      stb_type: di.model,
      device_id: di.deviceId,
      device_id2: di.deviceId2,
      signature: di.signature,
      timestamp: String(Math.floor(Date.now() / 1000)),
      metrics,
      JsHttpRequest: '1-xml',
    });

    const res = await httpFetchBuffer(`${this.serverUrl}?${qs.toString()}`, {
      headers: this.buildHeaders(true),
      timeoutMs: 18_000,
    });

    const parsed = this.parseJsonLoose(res.body);
    const js = parsed?.js ?? parsed;
    if (!js || typeof js !== 'object') return null;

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
      const accRes = await httpFetchBuffer(`${this.serverUrl}?${accQs.toString()}`, {
        headers: this.buildHeaders(true),
        timeoutMs: 8_000,
      });
      const accParsed = this.parseJsonLoose(accRes.body);
      const accJs = accParsed?.js;
      if (accJs && typeof accJs === 'object') {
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

    return {
      id: String(js.id ?? ''),
      login: String(js.login ?? ''),
      name: String(js.name || js.fname || ''),
      expiry: expiry ? String(expiry) : null,
      tariff: String(tariff || ''),
      status: js.status !== undefined ? (Number(js.status) === 0 ? 'Blocked' : 'Active') : 'Active',
      maxConnections: js.storages ? String(Object.keys(js.storages).length) : undefined,
      password: String(parentPassword || js.password || ''),
      parentPassword,
      hasParentPassword: Boolean(parentPassword),
    };
  }

  public async ensureToken(): Promise<boolean> {
    if (this.tokenVerified) return true;

    if (this.token) {
      const profile = await this.getProfile();
      if (profile && profile.id) {
        this.tokenVerified = true;
        return true;
      }
      this.token = '';
    }

    const hs = await this.handshake();
    if (!hs.success) return false;

    const profile = await this.getProfile();
    if (profile && (profile.id || profile.login || profile.name)) {
      this.tokenVerified = true;
      return true;
    }
    // Some minimalist Stalker emulators return {} for get_profile but valid token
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
    profile?: PortalProfile;
    saved_at?: string;
    error?: string;
    raw?: string;
  }> {
    this.tokenVerified = false;
    const hs = await this.handshake();
    if (!hs.success) {
      return {
        success: false,
        error: hs.error || 'Handshake failed',
        raw: hs.raw || '',
      };
    }

    const profile = await this.getProfile();
    if (!profile) {
      return {
        success: false,
        error: 'Handshake succeeded, but profile verification failed (MAC may be unauthorized or blocked).',
        token: hs.token,
      };
    }

    this.tokenVerified = true;
    return {
      success: true,
      token: hs.token,
      random: hs.random || '',
      device: this.deviceInfo,
      server_url: this.serverUrl,
      portal_base: this.portalBase,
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
      const res = await httpFetchBuffer(`${this.serverUrl}${ep}`, {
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

    const genreDetails = await this.getGenreDetails(false);

    const res = await httpFetchBuffer(
      `${this.serverUrl}?type=itv&action=get_all_channels&include_censored=1&JsHttpRequest=1-xml`,
      {
        headers: this.buildHeaders(true),
        timeoutMs: 90_000,
      }
    );

    const parsed = this.parseJsonLoose(res.body);
    let raw: any[] = [];

    if (Array.isArray(parsed?.js?.data)) {
      raw = parsed.js.data;
    } else if (Array.isArray(parsed?.data)) {
      raw = parsed.data;
    } else if (Array.isArray(parsed?.js)) {
      raw = parsed.js;
    } else if (parsed?.js && typeof parsed.js === 'object') {
      for (const val of Object.values(parsed.js)) {
        if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'object') {
          raw = val;
          break;
        }
      }
    }

    if (raw.length === 0) {
      raw = await this.fetchChannelsPaginated('*', 350);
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
    // Fetch each censored/adult genre directly via get_ordered_list&genre=<gid> so unlocking Adult Filter shows them!
    const censoredGenres = Object.entries(genreDetails).filter(([, info]) => info.censored);
    for (const [gid] of censoredGenres) {
      if ((countPerGenre.get(gid) || 0) === 0) {
        const adultRaw = await this.fetchChannelsPaginated(gid, 120);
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

      const res = await httpFetchBuffer(`${this.serverUrl}?${qs.toString()}`, {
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

    const res = await httpFetchBuffer(`${this.serverUrl}?${qs.toString()}`, {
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

    // Check if cmd is ALREADY a real external HTTP(S) stream URL without Stalker placeholders
    const strippedCheck = cmd.replace(/^(ffmpeg|ffrt\d*|solution)\s+/i, '').trim();
    const isDirectExternal =
      /^https?:\/\//i.test(strippedCheck) &&
      !/^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(strippedCheck) &&
      !/^(ffrt|ffmpeg|solution)\b/i.test(cmd);

    if (isDirectExternal) {
      const m = strippedCheck.match(/(https?:\/\/[^\s"']+)/i);
      return m ? m[1] : strippedCheck;
    }

    // Call Stalker create_link API with the original cmd
    const qs = new URLSearchParams({
      type: 'itv',
      action: 'create_link',
      cmd,
      forced_storage: 'undefined',
      disable_ad: '1',
      JsHttpRequest: '1-xml',
    });

    const res = await httpFetchBuffer(`${this.serverUrl}?${qs.toString()}`, {
      headers: this.buildHeaders(true),
      timeoutMs: 15_000,
    });
    const parsed = this.parseJsonLoose(res.body);
    const js = parsed?.js ?? parsed;
    const resolvedRaw = String(js?.cmd ?? js?.url ?? '').trim();

    if (resolvedRaw) {
      const clean = resolvedRaw.replace(/^(ffmpeg|ffrt\d*|solution)\s+/i, '').trim();
      const match = clean.match(/(https?:\/\/[^\s"']+)/i);
      if (match) return match[1];
      if (/^https?:\/\//i.test(clean)) return clean;
    }

    // Fallback: if cmd contained a non-localhost HTTP URL despite ffmpeg prefix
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

  public getServerUrl(): string {
    return this.serverUrl;
  }

  public getPortalBase(): string {
    return this.portalBase;
  }

  public getDeviceInfo(): ComputedDeviceInfo {
    return this.deviceInfo;
  }
}
