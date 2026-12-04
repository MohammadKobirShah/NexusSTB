import type { ChannelItem } from './storage.js';
import { detectChannelLanguage, isAdultChannel } from './contentClassifier.js';
import {
  buildDrmConfigFromProps,
  parseHeaderQueryPairs,
  splitKodiPipeUrl,
} from './drmHelper.js';

interface PendingDrmAccum {
  licenseType?: string;
  licenseKey?: string;
  manifestType?: string;
  serverCertificate?: string;
}

export function parseM3uPlaylist(content: string): ChannelItem[] {
  const lines = content.split(/\r?\n/);
  const channels: ChannelItem[] = [];

  let pendingInfo: (Partial<ChannelItem> & { attrAdult?: boolean }) | null = null;
  let pendingDrm: PendingDrmAccum = {};
  let pendingHeaders: Record<string, string> = {};
  let index = 1;

  const resetPending = () => {
    pendingInfo = null;
    pendingDrm = {};
    pendingHeaders = {};
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 1. #KODIPROP:<key>=<value> (can appear BEFORE #EXTINF or BETWEEN #EXTINF and URL!)
    if (/^#KODIPROP:/i.test(line)) {
      const body = line.slice(10).trim();
      const eqIdx = body.indexOf('=');
      if (eqIdx > 0) {
        const propKey = body.slice(0, eqIdx).trim().toLowerCase();
        const propVal = body.slice(eqIdx + 1).trim();

        if (
          propKey === 'inputstream.adaptive.license_type' ||
          propKey === 'license_type'
        ) {
          pendingDrm.licenseType = propVal;
        } else if (
          propKey === 'inputstream.adaptive.license_key' ||
          propKey === 'license_key'
        ) {
          pendingDrm.licenseKey = propVal;
        } else if (
          propKey === 'inputstream.adaptive.manifest_type' ||
          propKey === 'manifest_type'
        ) {
          pendingDrm.manifestType = propVal;
        } else if (propKey === 'inputstream.adaptive.server_certificate') {
          pendingDrm.serverCertificate = propVal;
        } else if (
          propKey === 'inputstream.adaptive.stream_headers' ||
          propKey === 'inputstream.adaptive.manifest_headers'
        ) {
          Object.assign(pendingHeaders, parseHeaderQueryPairs(propVal));
        }
      }
      continue;
    }

    // 2. #EXTVLCOPT:http-user-agent=... / http-referrer=... / http-origin=...
    if (/^#EXTVLCOPT:/i.test(line)) {
      const body = line.slice(10).trim();
      const eqIdx = body.indexOf('=');
      if (eqIdx > 0) {
        const optKey = body.slice(0, eqIdx).trim().toLowerCase();
        const optVal = body.slice(eqIdx + 1).trim();
        if (optKey === 'http-user-agent') pendingHeaders['User-Agent'] = optVal;
        else if (optKey === 'http-referrer' || optKey === 'http-referer')
          pendingHeaders['Referer'] = optVal;
        else if (optKey === 'http-origin') pendingHeaders['Origin'] = optVal;
        else if (optKey === 'http-cookie') pendingHeaders['Cookie'] = optVal;
      }
      continue;
    }

    // 3. #EXTHTTP:{"User-Agent":"...","Referer":"..."} (TiviMate / OTT Navigator)
    if (/^#EXTHTTP:/i.test(line)) {
      try {
        const parsed = JSON.parse(line.slice(9).trim()) as Record<string, unknown>;
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string' && v.trim()) {
            pendingHeaders[k] = v.trim();
          }
        }
      } catch {
        // ignore invalid JSON
      }
      continue;
    }

    // 4. #EXTINF:...
    if (line.startsWith('#EXTINF:')) {
      const commaIdx = line.lastIndexOf(',');
      const attrPart = commaIdx >= 0 ? line.slice(8, commaIdx) : line.slice(8);
      const displayName =
        commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : `Channel ${index}`;

      const getAttr = (name: string): string => {
        const regex = new RegExp(`${name}="([^"]*)"`, 'i');
        return attrPart.match(regex)?.[1]?.trim() || '';
      };

      const tvgId = getAttr('tvg-id');
      const tvgLogo = getAttr('tvg-logo');
      const groupTitle = getAttr('group-title') || 'General';
      const tvgChno = Number(getAttr('tvg-chno')) || index;
      const tvgName = getAttr('tvg-name');
      const censoredAttr =
        getAttr('censored') || getAttr('adult') || getAttr('tvg-adult');
      const parentCode = getAttr('parent-code');
      const ageRating = Number(getAttr('age-rating') || 0);

      // Optional inline attributes sometimes used in M3U playlists
      const inlineUa = getAttr('http-user-agent') || getAttr('user-agent');
      const inlineRef = getAttr('http-referrer') || getAttr('http-referer');
      const inlineLicType = getAttr('key-system') || getAttr('license-type');
      const inlineLicKey = getAttr('license-key');
      if (inlineUa) pendingHeaders['User-Agent'] = inlineUa;
      if (inlineRef) pendingHeaders['Referer'] = inlineRef;
      if (inlineLicType && !pendingDrm.licenseType) pendingDrm.licenseType = inlineLicType;
      if (inlineLicKey && !pendingDrm.licenseKey) pendingDrm.licenseKey = inlineLicKey;

      const attrAdult =
        censoredAttr === '1' ||
        censoredAttr.toLowerCase() === 'true' ||
        censoredAttr.toLowerCase() === 'yes' ||
        Boolean(parentCode) ||
        ageRating >= 18;

      pendingInfo = {
        id: tvgId || `m3u_${index}`,
        name: displayName || tvgName || `Channel ${index}`,
        logo: tvgLogo,
        genre_id: groupTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'general',
        genre_name: groupTitle,
        number: tvgChno,
        attrAdult,
      };
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    // 5. Stream URL line (supports Kodi pipe headers `https://...|User-Agent=...&Referer=...`)
    if (/^https?:\/\//i.test(line)) {
      const { url: cleanUrl, headers: pipeHeaders } = splitKodiPipeUrl(line);
      const mergedHeaders = { ...pendingHeaders, ...pipeHeaders };

      const chName = pendingInfo?.name || `Channel ${index}`;
      const genreName = pendingInfo?.genre_name || 'General';
      const censored =
        Boolean(pendingInfo?.attrAdult) ||
        isAdultChannel({
          name: chName,
          genre_name: genreName,
          cmd: cleanUrl,
          censored: false,
        });
      const lang = detectChannelLanguage({ name: chName, genre_name: genreName });

      const drm = buildDrmConfigFromProps(pendingDrm);

      const channelItem: ChannelItem = {
        id: `ch_${index}_${Buffer.from(chName).toString('hex').slice(0, 6)}`,
        name: chName,
        cmd: cleanUrl,
        logo: pendingInfo?.logo || '',
        genre_id: pendingInfo?.genre_id || 'general',
        genre_name: genreName,
        number: pendingInfo?.number || index,
        hd: /\b(HD|FHD|4K|UHD|1080p)\b/i.test(chName),
        directHttps: /^https:\/\//i.test(cleanUrl),
        censored,
        lang,
      };

      if (drm) {
        channelItem.drm = drm;
      }
      if (Object.keys(mergedHeaders).length > 0) {
        channelItem.streamHeaders = mergedHeaders;
      }

      channels.push(channelItem);
      index++;
      resetPending();
    }
  }

  return channels;
}
