import type { ChannelItem } from './storage.js';

export function parseM3uPlaylist(content: string): ChannelItem[] {
  const lines = content.split(/\r?\n/);
  const channels: ChannelItem[] = [];
  let pendingInfo: Partial<ChannelItem> | null = null;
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

      pendingInfo = {
        id: tvgId || `m3u_${index}`,
        name: displayName || tvgName || `Channel ${index}`,
        logo: tvgLogo,
        genre_id: groupTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'general',
        genre_name: groupTitle,
        number: tvgChno,
      };
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (/^https?:\/\//i.test(line)) {
      const chName = pendingInfo?.name || `Channel ${index}`;
      channels.push({
        id: `ch_${index}_${Buffer.from(chName).toString('hex').slice(0, 6)}`,
        name: chName,
        cmd: line,
        logo: pendingInfo?.logo || '',
        genre_id: pendingInfo?.genre_id || 'general',
        genre_name: pendingInfo?.genre_name || 'General',
        number: pendingInfo?.number || index,
        hd: /\b(HD|FHD|4K|UHD|1080p)\b/i.test(chName),
        directHttps: /^https:\/\//i.test(line),
      });
      index++;
      pendingInfo = null;
    }
  }

  return channels;
}
