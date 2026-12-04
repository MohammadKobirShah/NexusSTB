import express, { Router } from 'express';
import crypto from 'node:crypto';
import { PORT } from './config.js';

export const DEMO_PORTAL_URL = `http://127.0.0.1:${PORT}/demo-stalker/stalker_portal/c/`;
export const DEMO_PORTAL_MAC = '00:1A:79:4E:58:53';

interface DemoChannelSpec {
  id: string;
  number: number;
  name: string;
  genreId: string;
  slug: string;
  badge: string;
  accent: string;
  streamUrl: string;
  shows: Array<{ title: string; descr: string; durationMin: number }>;
}

const DEMO_GENRES = [
  { id: '1', title: 'Cinema & Sci-Fi', censored: 0 },
  { id: '2', title: 'Live Broadcast & Tech', censored: 0 },
  { id: '3', title: 'Animation & Family', censored: 0 },
  { id: '4', title: 'Action & Adventure', censored: 0 },
  { id: '5', title: 'Bangla Live TV', censored: 0 },
  { id: '6', title: 'Hindi & Bollywood', censored: 0 },
  { id: '99', title: 'For Adults 18+', censored: 1 },
];

function getDemoChannels(basePort: number): DemoChannelSpec[] {
  return [
    {
      id: '101',
      number: 101,
      name: 'Nexus Cinema 4K — Tears of Steel',
      genreId: '1',
      slug: 'nexus-cinema',
      badge: '4K',
      accent: '#38bdf8',
      streamUrl:
        'https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8',
      shows: [
        {
          title: 'Tears of Steel (4K Open Movie)',
          descr: 'In a futuristic Amsterdam, a group of warriors and scientists gather at the Oude Kerk to stage a crucial event from the past.',
          durationMin: 45,
        },
        {
          title: 'Behind the VFX: Blender Institute',
          descr: 'Deep dive into open-source motion tracking, compositing, and sci-fi visual effects.',
          durationMin: 30,
        },
        {
          title: 'Cyberpunk Short Anthology',
          descr: 'Curated science-fiction shorts mastered in adaptive high dynamic range.',
          durationMin: 60,
        },
      ],
    },
    {
      id: '102',
      number: 102,
      name: 'Nexus Animation HD — Big Buck Bunny',
      genreId: '3',
      slug: 'nexus-anim',
      badge: 'FHD',
      accent: '#10b981',
      streamUrl: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      shows: [
        {
          title: 'Big Buck Bunny Remastered',
          descr: 'A giant, gentle rabbit deals with three bullying woodland creatures in crisp 1080p adaptive HLS.',
          durationMin: 30,
        },
        {
          title: 'Cosmos Laundromat: First Cycle',
          descr: 'On a desolate island, a suicidal sheep named Franck meets a quirky salesman offering the gift of many lifetimes.',
          durationMin: 45,
        },
        {
          title: 'Spring — Open Animation Showcase',
          descr: 'Poetic fantasy adventure of a shepherd girl and her dog facing ancient spirits to continue the cycle of life.',
          durationMin: 30,
        },
      ],
    },
    {
      id: '103',
      number: 103,
      name: 'Nexus Premiere — Sintel Fantasy HD',
      genreId: '4',
      slug: 'nexus-sintel',
      badge: 'HD',
      accent: '#8b5cf6',
      streamUrl: 'https://bitdash-a.akamaihd.net/content/sintel/hls/playlist.m3u8',
      shows: [
        {
          title: 'Sintel: Dragon Quest',
          descr: 'A lonely young woman searches the perilous lands of Sintels world for her companion baby dragon Scales.',
          durationMin: 40,
        },
        {
          title: 'Hero — 2D Grease Pencil Showcase',
          descr: 'Epic hand-drawn action sequence demonstrating next-gen 2D/3D hybrid storytelling.',
          durationMin: 25,
        },
        {
          title: 'Elephants Dream Classic',
          descr: 'Proog and Emo journey through the surreal, infinite machinery of the Machine.',
          durationMin: 35,
        },
      ],
    },
    {
      id: '104',
      number: 104,
      name: 'BD | Nexus Bangla Live 24/7 HD',
      genreId: '5',
      slug: 'akamai-live',
      badge: 'BD',
      accent: '#10b981',
      streamUrl: 'https://cph-p2p-msl.akamaized.net/hls/live/2000341/test/master.m3u8',
      shows: [
        {
          title: 'Bangla Prime News & 24/7 Live Feed',
          descr: 'Continuous real-time low-latency HLS live broadcast feed prioritized as Primary Language (Bangla).',
          durationMin: 60,
        },
        {
          title: 'Dhaka Studio Live Magazine',
          descr: 'Live adaptive multi-bitrate broadcast showcase.',
          durationMin: 60,
        },
      ],
    },
    {
      id: '105',
      number: 105,
      name: 'IN | Nexus Hindi Multi-Audio HD',
      genreId: '6',
      slug: 'apple-lab',
      badge: 'HINDI',
      accent: '#f59e0b',
      streamUrl:
        'https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_ts/master.m3u8',
      shows: [
        {
          title: 'Hindi Cinema & Multi-Track Broadcast',
          descr: 'Reference multi-audio and multi-bitrate HLS broadcast prioritized as Secondary Language (Hindi).',
          durationMin: 30,
        },
        {
          title: 'Bollywood Evening Showcase',
          descr: 'Adaptive HD entertainment and multi-track audio verification.',
          durationMin: 30,
        },
      ],
    },
    {
      id: '106',
      number: 106,
      name: 'Nexus Action HD — Parkour & Sports',
      genreId: '4',
      slug: 'nexus-sports',
      badge: 'HD',
      accent: '#ef4444',
      streamUrl: 'https://bitdash-a.akamaihd.net/content/MI201109210084_1/m3u8s/f08e80da-bf1d-4e3d-8899-f0f6155f6efa.m3u8',
      shows: [
        {
          title: 'Urban Freerunning & Parkour World Tour',
          descr: 'High-adrenaline rooftop freerunning, precision jumps, and extreme athletics captured in high framerate HD.',
          durationMin: 45,
        },
        {
          title: 'Extreme Mountain Trials',
          descr: ' Alpine ridge descents and technical endurance runs across European peaks.',
          durationMin: 45,
        },
      ],
    },
    {
      id: '107',
      number: 107,
      name: 'Nexus Local Loopback Proxy Test',
      genreId: '2',
      slug: 'nexus-local',
      badge: 'XOR',
      accent: '#06b6d4',
      streamUrl: `http://127.0.0.1:${basePort}/demo-stalker/hls/local/master.m3u8`,
      shows: [
        {
          title: 'Local XOR Stream Proxy Diagnostic',
          descr: 'Built-in loopback HLS manifest + AES-128 key + MPEG-TS transport packet generator for offline server verification.',
          durationMin: 60,
        },
      ],
    },
  ];
}

// Create valid 188-byte MPEG-TS null/PAT/PMT packet buffer for local proxy verification
function createMockMpegTsSegment(seq: number): Buffer {
  const packetCount = 16;
  const buf = Buffer.alloc(188 * packetCount, 0xff);
  for (let i = 0; i < packetCount; i++) {
    const offset = i * 188;
    buf[offset] = 0x47; // MPEG-TS sync byte
    if (i === 0) {
      // PAT PID 0x0000
      buf[offset + 1] = 0x40;
      buf[offset + 2] = 0x00;
      buf[offset + 3] = 0x10 | (seq & 0x0f);
      buf[offset + 4] = 0x00;
    } else {
      // Null packet PID 0x1FFF
      buf[offset + 1] = 0x1f;
      buf[offset + 2] = 0xff;
      buf[offset + 3] = 0x10 | ((seq + i) & 0x0f);
    }
  }
  return buf;
}

export function createDemoPortalRouter(): Router {
  const router = Router();
  const validTokens = new Set<string>();

  // SVG Channel Logos (both /stalker_portal/misc/logos/320/* and /misc/logos/320/*)
  router.get(['/misc/logos/320/:slug.svg', '/stalker_portal/misc/logos/320/:slug.svg'], (req, res) => {
    const slug = String(req.params.slug || '');
    const channels = getDemoChannels(PORT);
    const ch = channels.find((c) => c.slug === slug);
    const label = ch?.badge || 'TV';
    const accent = ch?.accent || '#38bdf8';

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0f172a"/>
          <stop offset="100%" stop-color="#1e293b"/>
        </linearGradient>
      </defs>
      <rect width="160" height="160" rx="32" fill="url(#g)" stroke="${accent}" stroke-width="4"/>
      <circle cx="128" cy="32" r="8" fill="${accent}"/>
      <text x="80" y="76" text-anchor="middle" fill="#f8fafc" font-family="system-ui, sans-serif" font-weight="800" font-size="28">NEXUS</text>
      <rect x="36" y="94" width="88" height="34" rx="10" fill="${accent}" fill-opacity="0.18" stroke="${accent}" stroke-width="1.5"/>
      <text x="80" y="117" text-anchor="middle" fill="${accent}" font-family="monospace" font-weight="700" font-size="18">${label}</text>
    </svg>`;

    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(svg);
  });

  // Local Loopback HLS Endpoints (Master -> Media -> Key -> Segment)
  router.get('/hls/local/master.m3u8', (_req, res) => {
    const m3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
      '1080p/index.m3u8',
      '',
    ].join('\n');
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.send(m3u8);
  });

  router.get('/hls/local/1080p/index.m3u8', (_req, res) => {
    const seq = Math.floor(Date.now() / 4000) % 1000;
    const m3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:4',
      `#EXT-X-MEDIA-SEQUENCE:${seq}`,
      '#EXT-X-KEY:METHOD=AES-128,URI="../keys/aes.key",IV=0x00000000000000000000000000000001',
      '#EXTINF:4.000,',
      `seg_${seq}.ts`,
      '#EXTINF:4.000,',
      `seg_${seq + 1}.ts`,
      '',
    ].join('\n');
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.send(m3u8);
  });

  router.get('/hls/local/keys/aes.key', (_req, res) => {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.send(Buffer.alloc(16, 0x42));
  });

  router.get('/hls/local/1080p/seg_:seq.ts', (req, res) => {
    const seq = Number(req.params.seq || 0) || 0;
    res.setHeader('Content-Type', 'video/mp2t');
    res.send(createMockMpegTsSegment(seq));
  });

  // Stalker Portal Server Emulator (/stalker_portal/server/load.php)
  router.get('/stalker_portal/server/load.php', (req, res) => {
    const type = String(req.query.type || '');
    const action = String(req.query.action || '');
    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (type === 'stb' && action === 'handshake') {
      const token = 'NXDEMO_' + crypto.randomBytes(12).toString('hex').toUpperCase();
      const random = crypto.randomBytes(8).toString('hex');
      validTokens.add(token);
      res.json({ js: { token, random } });
      return;
    }

    // Require valid handshake token for authenticated endpoints
    if (!bearer || (!validTokens.has(bearer) && !bearer.startsWith('NXDEMO_'))) {
      res.status(401).json({ js: [] });
      return;
    }

    const cookieHdr = decodeURIComponent(String(req.headers.cookie || '')).toUpperCase();
    const isAdultTestMac = cookieHdr.includes('00:1A:79:AD:18:99');

    if (type === 'stb' && action === 'get_profile') {
      res.json({
        js: {
          id: '884201',
          name: 'NexusSTB Demo Subscriber',
          fname: 'NexusSTB Demo Subscriber',
          login: 'nexus_vip_stb',
          parent_password: isAdultTestMac ? '4589' : '0000',
          expire_billing_date: '2027-12-31 23:59:59',
          status: 1,
          tariff_plan: { name: 'Nexus Platinum UHD + Live Sports' },
          storages: { s1: {} },
        },
      });
      return;
    }

    if (type === 'account_info' && action === 'get_main_info') {
      res.json({
        js: {
          mac: DEMO_PORTAL_MAC,
          phone: '2027-12-31 23:59:59',
          tariff_plan: 'Nexus Platinum UHD + Live Sports',
        },
      });
      return;
    }

    if (type === 'itv' && (action === 'get_genres' || action === 'get_all_genres')) {
      res.json({ js: DEMO_GENRES });
      return;
    }

    const channels = getDemoChannels(PORT);

    if (type === 'itv' && action === 'get_all_channels') {
      // Just like real Infomir Stalker/Ministra servers, get_all_channels omits censored=1 channels!
      const data: Array<Record<string, unknown>> = channels.map((ch) => ({
        id: ch.id,
        name: ch.name,
        number: String(ch.number),
        tv_genre_id: ch.genreId,
        cmd: `ffrt http://localhost/ch/${ch.id}`,
        logo: `${ch.slug}.svg`,
        hd: 1,
        censored: 0,
        enable_tv_archive: 1,
      }));
      res.json({ js: { total_items: data.length, data } });
      return;
    }

    if (type === 'itv' && action === 'get_ordered_list') {
      const genre = String(req.query.genre || '*');
      const page = Number(req.query.p || 1);
      if (page > 1) {
        res.json({ js: { total_items: 0, max_page_items: 14, cur_page: page, data: [] } });
        return;
      }

      if (genre === '99') {
        // Real Stalker servers return censored=1 channels when querying get_ordered_list for that genre!
        const adultEntry = {
          id: '199',
          name: isAdultTestMac
            ? 'Redlight XXX 18+ Adult Club'
            : 'Late Night 18+ Cinema (Parental Demo)',
          number: '199',
          tv_genre_id: '99',
          cmd: 'ffrt http://localhost/ch/103',
          logo: 'nexus-sintel.svg',
          hd: 1,
          censored: 1,
          enable_tv_archive: 0,
        };
        res.json({
          js: {
            total_items: 1,
            max_page_items: 14,
            cur_page: 1,
            data: [adultEntry],
          },
        });
        return;
      }

      const filtered =
        genre === '*'
          ? channels
          : channels.filter((c) => c.genreId === genre);
      const data = filtered.map((ch) => ({
        id: ch.id,
        name: ch.name,
        number: String(ch.number),
        tv_genre_id: ch.genreId,
        cmd: `ffrt http://localhost/ch/${ch.id}`,
        logo: `${ch.slug}.svg`,
        hd: 1,
        censored: 0,
        enable_tv_archive: 1,
      }));
      res.json({
        js: {
          total_items: data.length,
          max_page_items: 14,
          cur_page: 1,
          data,
        },
      });
      return;
    }

    if (type === 'itv' && action === 'get_short_epg') {
      const chId = String(req.query.ch_id || '');
      const ch = channels.find((c) => c.id === chId) || channels[0];
      const nowSec = Math.floor(Date.now() / 1000);
      // Align start to current half-hour boundary so progress bar looks natural
      const slotStart = nowSec - (nowSec % 1800);
      let cursor = slotStart;
      const epgList = [];

      for (let i = 0; i < 6; i++) {
        const spec = ch.shows[i % ch.shows.length];
        const durSec = spec.durationMin * 60;
        const start = cursor;
        const stop = cursor + durSec;
        const fmt = (ts: number) => {
          const d = new Date(ts * 1000);
          return d.toISOString().slice(11, 16);
        };
        epgList.push({
          id: `${ch.id}_${i}`,
          ch_id: ch.id,
          name: spec.title,
          descr: spec.descr,
          start_timestamp: start,
          stop_timestamp: stop,
          t_time: fmt(start),
          t_time_to: fmt(stop),
        });
        cursor = stop;
      }

      res.json({ js: epgList });
      return;
    }

    if (type === 'itv' && action === 'create_link') {
      const cmd = String(req.query.cmd || '');
      const match = cmd.match(/\/ch\/(\d+)/);
      const chId = match ? match[1] : '101';
      const ch = channels.find((c) => c.id === chId) || channels[0];
      res.json({
        js: {
          id: ch.id,
          cmd: `ffmpeg ${ch.streamUrl}`,
        },
      });
      return;
    }

    res.json({ js: [] });
  });

  // Loopback MPEG-DASH (.mpd), fMP4 Segment Range & DRM License Test Endpoints
  router.get('/dash-test/live.mpd', (req, res) => {
    res.setHeader('Content-Type', 'application/dash+xml');
    res.setHeader('X-Seen-UA', String(req.headers['user-agent'] || ''));
    res.send(`<?xml version="1.0" encoding="utf-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" profiles="urn:mpeg:dash:profile:isoff-live:2011">
  <Period id="0">
    <AdaptationSet mimeType="video/mp4" contentType="video">
      <SegmentTemplate initialization="init-$RepresentationID$.mp4" media="seg-$RepresentationID$-$Number$.m4s" startNumber="1" duration="4" />
      <Representation id="1080p" width="1920" height="1080" bandwidth="4500000" />
    </AdaptationSet>
  </Period>
</MPD>`);
  });

  router.get('/dash-test/:segFile', (req, res) => {
    const sample = Buffer.from(`FMP4_SEGMENT:${req.params.segFile}:${req.headers['user-agent'] || ''}`);
    const range = req.headers.range;
    if (typeof range === 'string' && range.startsWith('bytes=')) {
      const [s, e] = range.slice(6).split('-');
      const start = Number(s) || 0;
      const end = e ? Math.min(sample.length - 1, Number(e)) : sample.length - 1;
      const slice = sample.subarray(start, end + 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${sample.length}`);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', 'video/iso.segment');
      res.send(slice);
      return;
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'video/iso.segment');
    res.send(sample);
  });

  router.post(
    '/dash-test/wv-license',
    express.raw({ type: '*/*', limit: '1mb' }),
    (req, res) => {
      const authHdr = String(req.headers['x-drm-auth'] || '');
      const challenge = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.send(
        Buffer.concat([
          Buffer.from(`LICENSE_OK:${authHdr}:`),
          challenge,
        ])
      );
    }
  );

  // JioTV-Go / Kodi Widevine MPD + Set-Cookie (__hdnea__) + Root-Relative /render.dash Test Suite
  router.get('/jtv/live/mpd/:id', (_req, res) => {
    res.setHeader(
      'Set-Cookie',
      '__hdnea__=st=1700000000~acl=/*~hmac=jtvsecret999; Path=/'
    );
    res.setHeader('Content-Type', 'application/dash+xml');
    res.send(`<?xml version="1.0" encoding="utf-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic">
  <Period id="0">
    <AdaptationSet mimeType="video/mp4" contentType="video">
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" />
      <SegmentTemplate initialization="/demo-stalker/jtv/render.dash?auth=tok457&amp;init=1" media="/demo-stalker/jtv/render.dash?auth=tok457&amp;seg=$RepresentationID$-$Time$.dash" startNumber="1" />
      <Representation id="1080p" width="1920" height="1080" bandwidth="5000000" />
    </AdaptationSet>
  </Period>
</MPD>`);
  });

  router.get('/jtv/render.dash', (req, res) => {
    const cookieHdr = String(req.headers.cookie || '');
    const authQ = String(req.query.auth || '');
    const segQ = String(req.query.seg || req.query.init || '');
    res.setHeader('Content-Type', 'video/iso.segment');
    res.send(Buffer.from(`JTV_DASH_OK|cookie=${cookieHdr}|auth=${authQ}|seg=${segQ}`));
  });

  router.post(
    '/jtv/live/key/:id',
    express.raw({ type: () => true, limit: '1mb' }),
    (req, res) => {
      const cookieHdr = String(req.headers.cookie || '');
      const seenCt = String(req.headers['content-type'] || '');
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.send(
        Buffer.concat([
          Buffer.from(`JTV_WV_LIC|ct=${seenCt}|cookie=${cookieHdr}|`),
          rawBody,
        ])
      );
    }
  );

  return router;
}
