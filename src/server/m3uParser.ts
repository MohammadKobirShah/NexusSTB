import type { ChannelItem } from './storage.js';
import { detectChannelLanguage, isAdultChannel } from './contentClassifier.js';

export function parseM3uPlaylist(content: string): ChannelItem[] {
  const lines = content.split(/\r?\n/);
  const channels: ChannelItem[] = [];
  let pendingInfo: (Partial<ChannelItem> & { attrAdult?: boolean }) | null = null;
  let index = 1;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const commaIdx = line.lastIndexOf(',');
      const attrPart = commaIdx >= 0 ? line.slice(8, commaIdx) : line.slice(8);
      const displayName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : `Channel ${index}`;

      const getAttr = (name: string): string => {
        const regex = new RegExp(`${name}="([^"]*)"`, 'i');
        return attrPart.match(regex)?.[1]?.trim() || '';
      };

      const tvgId = getAttr('tvg-id');
      const tvgLogo = getAttr('tvg-logo');
      const groupTitle = getAttr('group-title') || 'General';
      const tvgChno = Number(getAttr('tvg-chno')) || index;
      const tvgName = getAttr('tvg-name');
      const censoredAttr = getAttr('censored') || getAttr('adult') || getAttr('tvg-adult');
      const parentCode = getAttr('parent-code');
      const ageRating = Number(getAttr('age-rating') || 0);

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

    if (/^https?:\/\//i.test(line)) {
      const chName = pendingInfo?.name || `Channel ${index}`;
      const genreName = pendingInfo?.genre_name || 'General';
      const censored =
        Boolean(pendingInfo?.attrAdult) ||
        isAdultChannel({ name: chName, genre_name: genreName, cmd: line, censored: false });
      const lang = detectChannelLanguage({ name: chName, genre_name: genreName });

      channels.push({
        id: `ch_${index}_${Buffer.from(chName).toString('hex').slice(0, 6)}`,
        name: chName,
        cmd: line,
        logo: pendingInfo?.logo || '',
        genre_id: pendingInfo?.genre_id || 'general',
        genre_name: genreName,
        number: pendingInfo?.number || index,
        hd: /\b(HD|FHD|4K|UHD|1080p)\b/i.test(chName),
        directHttps: /^https:\/\//i.test(line),
        censored,
        lang,
      });
      index++;
      pendingInfo = null;
    }
  }

  return channels;
}
