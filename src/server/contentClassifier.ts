import type { ChannelItem } from './storage.js';

export type DetectedLanguage = 'bangla' | 'hindi' | 'other';
export type SupportedPriorityLang = 'bangla' | 'hindi' | 'english' | 'none';

// Safe exceptions that contain words like "adult" in non-pornographic contexts
const SAFE_ALLOWLIST_RE = /\badult\s+swim\b/i;

// Explicit 18+ symbols & tags
const ADULT_SYMBOL_RE = /🔞|\(\s*18\s*\+\s*\)|\[\s*18\s*\+\s*\]|(?:^|[\s|[\]()\-:/])(?:\+18|18\+|21\+)(?:$|[\s|[\]()\-:/])/i;

// Comprehensive Global + South Asian 18+ Genre / Channel Name Classifier
// Uses strict word boundaries (\b) so words like "Sussex", "Middlesex", "Essex", "Six" NEVER match!
const ADULT_KEYWORD_RE = new RegExp(
  '\\b(' +
    [
      // Core adult markers
      'adults?',
      'for\\s*adults?',
      'xxx+',
      'x-rated',
      'porn\\w*',
      'erotic\\w*',
      'erotik\\w*',
      'nsfw',
      'hentai',
      'jav\\s*hd',
      'uncensored\\s*18',
      'milf\\w*',
      'fetish\\w*',
      'bdsm',
      'hardcore',
      'softcore',
      'striptease',
      'camgirl\\w*',
      'live\\s*cams?',
      'sex\\s*cams?',
      'chaturbate',
      'stripchat',
      'onlyfans',
      'fansly',
      'manyvids',
      'sex',
      'sexy',
      // Global 18+ linear TV networks & studios
      'playboy',
      'penthouse',
      'brazzers',
      'bangbros',
      'naughty\\s*america',
      'reality\\s*kings',
      'mofos',
      'babestation',
      'babes\\s*tv',
      'hustler',
      'blue\\s*hustler',
      'vivid\\s*(?:tv|red|hd)',
      'dorcel',
      'private\\s*(?:tv|hd|spice)',
      'redlight',
      'red\\s*light\\s*(?:hd|tv)',
      'pink\\s*o\\s*tv',
      'pink\\s*erotic',
      'passion\\s*xxx',
      'venus\\s*(?:tv|hd|club)',
      'extasy\\s*(?:tv|hd|4k)',
      'erox\\w*',
      'ero\\s*x',
      'centoxcento',
      'spice\\s*(?:platinum|extreme)',
      'xxl\\s*(?:tv|hd|france)',
      'vixen\\s*tv',
      'blacked',
      'tushy',
      'evil\\s*angel',
      'wicked\\s*pictures',
      'digital\\s*playground',
      'fake\\s*taxi',
      'fakehub',
      'pornhub',
      'xvideos',
      'xhamster',
      'xnxx',
      'youporn',
      'redtube',
      'spankbang',
      // South Asian / Desi 18+ OTT linear channels common on IPTV portals
      'ullu',
      'kooku',
      'primeplay',
      'nuefliks',
      'rabbit\\s*movies',
      'fliz\\s*movies',
      'hotshots',
      'hot\\s*shots',
      'besharams',
      'boomex',
      'chikooflix',
      'palang\\s*tod',
      'charmsukh',
      'gandi\\s*baat',
      'mastram',
      'moodx',
      'mood\\s*x',
      'triflicks',
      'hot\\s*masti',
      'masti\\s*prime',
      'desi\\s*(?:18|xxx|mms|bhabhi)',
    ].join('|') +
    ')\\b',
  'i'
);

const ADULT_URL_PATH_RE = /\/(?:xxx|adult|adults|porn|erotic|18plus|nsfw)(?:\/|\b)/i;

export function isAdultGenreName(genreName: string): boolean {
  const clean = (genreName || '').trim();
  if (!clean) return false;
  if (SAFE_ALLOWLIST_RE.test(clean) && !ADULT_SYMBOL_RE.test(clean)) {
    return false;
  }
  return ADULT_SYMBOL_RE.test(clean) || ADULT_KEYWORD_RE.test(clean);
}

export function isAdultChannel(ch: Pick<ChannelItem, 'name' | 'genre_name' | 'cmd' | 'censored'>): boolean {
  if (ch.censored) return true;

  const name = (ch.name || '').trim();
  const genre = (ch.genre_name || '').trim();
  const cmd = (ch.cmd || '').trim();

  if (isAdultGenreName(genre)) return true;

  if (SAFE_ALLOWLIST_RE.test(name) && !ADULT_SYMBOL_RE.test(name)) {
    return false;
  }

  if (ADULT_SYMBOL_RE.test(name) || ADULT_KEYWORD_RE.test(name)) {
    return true;
  }

  if (cmd && ADULT_URL_PATH_RE.test(cmd)) {
    return true;
  }

  return false;
}

// ─── Bangla & Hindi Channel / Bouquet Language Detection ────────────────────

const BENGALI_SCRIPT_RE = /[\u0980-\u09FF]/;
const DEVANAGARI_SCRIPT_RE = /[\u0900-\u097F]/;

// Country/region tag for BD e.g. "BD | Somoy", "[BD]", "(BD)", "BD:", "BD - "
const BD_PREFIX_TAG_RE = /(?:^|[\s|[\]()\-:/])BD(?:$|[\s|[\]()\-:/])/;

const BANGLA_KEYWORDS_RE = new RegExp(
  '\\b(' +
    [
      'bangla\\w*',
      'bengali',
      'bangladesh\\w*',
      'bdix',
      'kolkata',
      'west\\s*bengal',
      'dhallywood',
      // Bangladeshi channels
      'somoy(?:\\s*tv|\\s*news)?',
      'jamuna(?:\\s*tv)?',
      'ekattor(?:\\s*tv)?',
      '71\\s*tv',
      'independent\\s*tv',
      'channel\\s*i',
      'channel\\s*24',
      'atn\\s*bangla',
      'atn\\s*news',
      'ntv(?:\\s*bd|\\s*europe)?',
      'rtv(?:\\s*bd)?',
      'banglavision',
      'boishakhi(?:\\s*tv)?',
      'desh\\s*tv',
      'maasranga',
      'gazi\\s*tv',
      'gtv\\s*bd',
      't\\s*sports',
      'tsports',
      'nagorik(?:\\s*tv)?',
      'dbc\\s*news',
      'news\\s*24\\s*bd',
      'ekushey(?:\\s*tv)?',
      'etv\\s*bangla',
      'btv(?:\\s*world|\\s*national|\\s*chattogram)?',
      'sangsad\\s*tv',
      'mohona\\s*tv',
      'bijoy\\s*tv',
      'deepto(?:\\s*tv)?',
      'duronto(?:\\s*tv)?',
      'ananda\\s*tv',
      'my\\s*tv\\s*bd',
      'asian\\s*tv(?:\\s*bd)?',
      'sa\\s*tv',
      'global\\s*tv\\s*bd',
      'green\\s*tv\\s*bd',
      'ekhon(?:\\s*tv)?',
      // Indian Bangla / Kolkata channels
      'star\\s*jalsha',
      'jalsha\\s*movies',
      'zee\\s*bangla(?:\\s*cinema)?',
      'colors\\s*bangla(?:\\s*cinema)?',
      'sony\\s*aath',
      'sun\\s*bangla',
      'enterr?10\\s*bangla',
      'ruposhi\\s*bangla',
      'sangeet\\s*bangla',
      'a?akash\\s*aath',
      '24\\s*ghanta',
      'abp\\s*ananda',
      'news18\\s*bangla',
      'republic\\s*bangla',
      'calcutta\\s*news',
      'dhoom\\s*music',
      'tara\\s*muzik',
      'khushboo\\s*bangla',
    ].join('|') +
    ')\\b',
  'i'
);

// Non-Hindi regional languages so "IN | Tamil" isn't mistakenly tagged as Hindi
const NON_HINDI_REGIONAL_RE =
  /\b(tamil|telugu|malayalam|kannada|punjabi|marathi|gujarati|odia|oriya|assamese|bhojpuri|urdu|sinhala|nepali|english|uk|usa)\b/i;

const IN_PREFIX_TAG_RE = /(?:^|[\s|[\]()\-:/])(?:IN|IND)(?:$|[\s|[\]()\-:/])/;

const HINDI_EXPLICIT_RE = new RegExp(
  '\\b(' +
    [
      'hindi',
      'bollywood',
      'hindustani',
      // Major Hindi GEC, Movie, News, Kids & Music channels
      'star\\s*plus',
      'star\\s*bharat',
      'star\\s*gold(?:\\s*2|\\s*select|\\s*romance|\\s*thrills)?',
      'star\\s*utsav(?:\\s*movies)?',
      'sony\\s*set',
      'set\\s*(?:hd|india)',
      'sony\\s*sab',
      'sab\\s*(?:tv|hd)',
      'sony\\s*max(?:\\s*2)?',
      'sony\\s*wah',
      'sony\\s*pal',
      'colors\\s*(?:hd|sd|tv|cineplex|rishtey)',
      'zee\\s*(?:tv|cinema|classic|action|bollywood|anmol)',
      'and\\s*tv',
      'and\\s*pictures',
      'dangal(?:\\s*2)?',
      'shemaroo(?:\\s*tv|\\s*umang|\\s*marathi)?',
      'ishara\\s*tv',
      'nazara\\s*tv',
      'b4u\\s*(?:movies|music|kadak)',
      '9xm',
      '9x\\s*jalwa',
      'mastiii',
      'zoom\\s*tv',
      'mtv\\s*beats',
      'showbox',
      'zing\\s*tv',
      'aaj\\s*tak',
      'abp\\s*news',
      'ndtv\\s*india',
      'india\\s*tv',
      'zee\\s*news',
      'republic\\s*bharat',
      'news18\\s*india',
      'times\\s*now\\s*navbharat',
      'good\\s*news\\s*today',
      'tv9\\s*bharatvarsh',
      'dd\\s*(?:national|news|bharati|kisan|retro|india)',
      'sanskar\\s*tv',
      'aastha\\s*tv',
      'pogo\\s*tv',
      'hungama\\s*tv',
      'gubbare',
    ].join('|') +
    ')\\b',
  'i'
);

const AMPERSAND_HINDI_RE = /(?:^|\s)&(?:tv|pictures|xplor\w*)\b/i;
const INDIA_GENERAL_RE = /\b(india|indian|desi)\b/i;

export function detectTextLanguage(text: string): DetectedLanguage {
  const s = (text || '').trim();
  if (!s) return 'other';

  // 1. Bangla always takes top priority (e.g., "Indian Bangla" or "IN | Star Jalsha")
  if (BENGALI_SCRIPT_RE.test(s) || BD_PREFIX_TAG_RE.test(s) || BANGLA_KEYWORDS_RE.test(s)) {
    return 'bangla';
  }

  // 2. Explicit Hindi / Bollywood / Devanagari / Hindi channel brands
  if (
    DEVANAGARI_SCRIPT_RE.test(s) ||
    HINDI_EXPLICIT_RE.test(s) ||
    AMPERSAND_HINDI_RE.test(s)
  ) {
    return 'hindi';
  }

  // 3. Generic "India / IN | ..." group when not another regional language
  if ((IN_PREFIX_TAG_RE.test(s) || INDIA_GENERAL_RE.test(s)) && !NON_HINDI_REGIONAL_RE.test(s)) {
    return 'hindi';
  }

  return 'other';
}

export function detectChannelLanguage(
  ch: Pick<ChannelItem, 'name' | 'genre_name' | 'lang'>
): DetectedLanguage {
  if (ch.lang === 'bangla' || ch.lang === 'hindi') {
    return ch.lang;
  }

  // Check channel name + genre combined, prioritizing Bangla first
  const nameLang = detectTextLanguage(ch.name);
  if (nameLang === 'bangla') return 'bangla';

  const genreLang = detectTextLanguage(ch.genre_name);
  if (genreLang === 'bangla') return 'bangla';

  if (nameLang === 'hindi' || genreLang === 'hindi') return 'hindi';

  return 'other';
}

export function getLanguagePriorityRank(
  lang: DetectedLanguage,
  primary: SupportedPriorityLang = 'bangla',
  secondary: SupportedPriorityLang = 'hindi'
): number {
  if (primary !== 'none' && lang === primary) return 0;
  if (secondary !== 'none' && lang === secondary) return 1;
  return 2;
}

export function sortChannelsByLanguagePriority<T extends ChannelItem>(
  channels: T[],
  primary: SupportedPriorityLang = 'bangla',
  secondary: SupportedPriorityLang = 'hindi'
): T[] {
  if (primary === 'none' && secondary === 'none') {
    return channels;
  }

  return [...channels].sort((a, b) => {
    const langA = detectChannelLanguage(a);
    const langB = detectChannelLanguage(b);
    const rankA = getLanguagePriorityRank(langA, primary, secondary);
    const rankB = getLanguagePriorityRank(langB, primary, secondary);
    if (rankA !== rankB) return rankA - rankB;
    return (a.number || 0) - (b.number || 0);
  });
}

export function buildSortedGenreSummaries(
  channels: ChannelItem[],
  primary: SupportedPriorityLang = 'bangla',
  secondary: SupportedPriorityLang = 'hindi',
  prioritizeUnlockedAdult = false
): Array<{ id: string; name: string; count: number; lang: DetectedLanguage; isAdult: boolean }> {
  const map = new Map<
    string,
    {
      id: string;
      name: string;
      count: number;
      banglaCount: number;
      hindiCount: number;
      adultCount: number;
    }
  >();

  for (const ch of channels) {
    const gname = ch.genre_name || 'General';
    const chLang = detectChannelLanguage(ch);
    const chAdult = isAdultChannel(ch);
    const existing = map.get(gname);
    if (existing) {
      existing.count++;
      if (chLang === 'bangla') existing.banglaCount++;
      if (chLang === 'hindi') existing.hindiCount++;
      if (chAdult) existing.adultCount++;
    } else {
      map.set(gname, {
        id: ch.genre_id || '0',
        name: gname,
        count: 1,
        banglaCount: chLang === 'bangla' ? 1 : 0,
        hindiCount: chLang === 'hindi' ? 1 : 0,
        adultCount: chAdult ? 1 : 0,
      });
    }
  }

  const list = Array.from(map.values()).map((g) => {
    let lang = detectTextLanguage(g.name);
    if (lang === 'other') {
      if (g.banglaCount > 0 && g.banglaCount >= g.count * 0.5) {
        lang = 'bangla';
      } else if (g.hindiCount > 0 && g.hindiCount >= g.count * 0.5) {
        lang = 'hindi';
      }
    }
    const isAdult = isAdultGenreName(g.name) || (g.adultCount > 0 && g.adultCount >= g.count * 0.5);
    return {
      id: g.id,
      name: g.name,
      count: g.count,
      lang,
      isAdult,
    };
  });

  return list.sort((a, b) => {
    const getGroupOrder = (item: typeof a): number => {
      const baseRank = getLanguagePriorityRank(item.lang, primary, secondary);
      if (baseRank === 0) return 0; // 1st: Primary (Bangla)
      if (baseRank === 1) return 1; // 2nd: Secondary (Hindi)
      if (prioritizeUnlockedAdult && item.isAdult) return 2; // 3rd when unlocked: 18+ Adult bouquets visible without scrolling past 80 countries!
      return 3; // 4th: All other international bouquets
    };

    const rankA = getGroupOrder(a);
    const rankB = getGroupOrder(b);
    if (rankA !== rankB) return rankA - rankB;
    return a.name.localeCompare(b.name);
  });
}
