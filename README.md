# 🚀 NexusSTB — Stalker Portal Manager, XOR Stream Proxy & Web Set-Top Box

<p align="center">
  <img src="public/logo.png" alt="NexusSTB Logo" width="120" height="120" />
</p>

**NexusSTB** is a full-stack Stalker / Ministra IPTV Portal Manager, XOR-obfuscated HLS & MPEG-TS Stream Proxy, Universal M3U8 Playlist Generator, and **Built-in Web Set-Top Box (STB) Live TV Player** — evolved from [`lazyop/Nexus-Stalker2M3u8`](https://github.com/lazyop/Nexus-Stalker2M3u8).

---

## ✨ Key Highlights

- **📺 Adaptive Web STB Live TV Player (Mobile, Smart TV & PC)**:
  - **Mobile Touch Experience**: Sticky top `16:9` video player, horizontal swipeable bouquet pills, floating `Tap to Unmute` autoplay recovery pill, centered touch transport controls, left/right swipe channel zapping, and thumb-friendly bottom navigation bar.
  - **Smart TV 10-Foot Leanback Mode**: Dedicated `TV Mode` with translucent live-video **TV Guide Overlay** (`Bouquets` + `Channels`), high-contrast D-Pad spatial focus navigation (`▲/▼/◀/▶/OK/Back`), hardware TV remote keys (`ChannelUp/Down`, `GoBack`), and 10-foot readable OSD.
  - **PC Workstation Experience**: Zero-scroll `100vh` viewport layout, collapsible Bouquet/Cinema modes, mouse-wheel volume adjustment with HUD, aspect ratio switcher (`Fit` / `16:9` / `Zoom` / `4:3`), draggable virtual MAG-STB remote, and persistent **Floating Mini-Player** while managing portals or playlists.
  - **Multi-Engine Playback**: Bundled **`hls.js`** (adaptive HLS `.m3u8` with quality & multi-audio track selector) + **`mpegts.js`** (continuous live `.ts` streams) + native HLS fallback.
- **🛡️ Parental Control Adult Filter & Language Priority**:
  - **Multi-Layer 18+ Adult Filter (ON by default)**: Blocks Stalker `censored=1` channels/genres, M3U adult flags, and 18+ bouquets/channels across Live TV, Smart TV Guide, stream resolver, and `/playlist.m3u` exports.
  - **Original Parental Control Password Gate**: Turning the Adult Filter **OFF** requires verifying the Stalker Portal account's original `parent_password` (never exposed to client JSON, protected by brute-force rate limiting); re-locking back **ON** is instant in 1 click.
  - **Primary Bangla (`#1`) & Secondary Hindi (`#2`) Priority**: Automatically prioritizes **Bangla** bouquets/channels first and **Hindi** second across channel lists, Smart TV Guide, `/playlist.m3u` exports, and multi-audio HLS stream selection.
- **☁️ Zero-Data-Loss Sleep-Proof Cloud Persistence**:
  - **Automatic AES-256-GCM Browser Vault (`IndexedDB` + `localStorage`)**: Continuously mirrors an encrypted, authenticated snapshot in your browser and transparently rehydrates the server if an ephemeral cloud container (e.g. Render Free Tier) sleeps or redeploys.
  - **Stateless 30-Day HMAC Session Cookies + On-Demand Lazy Channel Sync**: Server restarts never log you out, and `/playlist.m3u` / Live TV automatically re-syncs missing Stalker channel caches on the fly.
  - **Headless Cloud Persistence (`NEXUS_BACKUP_SEED` & Secret GitHub Gist Sync)** + **9-Minute Anti-Sleep Self-Pinger (`/api/health`)**.
- **🎬 Kodi-Compatible Playlist (`?format=kodi`) & Universal DRM + DASH Engine**:
  - **Full Kodi PVR + InputStream Adaptive Support**: Parses and emits `#KODIPROP:inputstream=inputstream.adaptive`, `manifest_type=mpd|hls`, `license_type` & `license_key` (`org.w3.clearkey`, `com.widevine.alpha`, `com.microsoft.playready`, FairPlay), `#EXTVLCOPT:`, `#EXTHTTP:`, and `|User-Agent=...&Referer=...` pipe headers.
  - **Quad-Engine "Play Like Water" Web Player (`Shaka Player` + `HLS.js` + `MPEGTS.js` + `Native`)**: Plays MPEG-DASH (`.mpd`), ClearKey (Hex & JWK), Widevine, PlayReady, AES-128 HLS, and raw Live MPEG-TS with `TCP_NODELAY` Keep-Alive connection pooling, hover/D-Pad pre-resolve caching, MPEG-DASH `/api/dash/:token/*` byte-range proxying, and `/api/drm/license` EME license relay.
- **📟 Complete Stalker / Ministra Engine**:
  - Supports `MAG250`, `MAG254`, `MAG256`, `MAG270`, `MAG275`, `MAG322`, `MAG324`, `MAG349`, `MAG351`, `MAG420`, `MAG424`, `MAG520`, and `MAG524`.
  - Automatically computes `SN`, `SN Cut`, `Device ID 1`, `Device ID 2`, and `Signature` from your MAC address (with optional manual overrides).
  - Multi-endpoint auto-discovery (`/stalker_portal/server/load.php`, `/server/load.php`, `/portal.php`), automatic token refresh on expiry, paginated fallback sync, and Short EPG (`get_short_epg`).
  - **Multi-Portal + Custom M3U Support**: Save and switch between multiple Stalker portals and external `.m3u` / `.m3u8` playlists.
- **🛡️ Upgraded XOR HLS & MPEG-TS Stream Proxy**:
  - **64-Character Installation XOR Key**: Encrypts upstream CDN URLs for sub-manifests (`?chunks=`), AES-128 keys (`?key=`), and transport segments (`?segment=`).
  - **RFC 8216-Compliant Manifest Rewriter**: Preserves `#EXT-X-KEY` `IV` & `METHOD` attributes, `#EXT-X-MAP` fMP4 init segments, `#EXT-X-MEDIA` audio/subtitle tracks, and resolves relative paths against post-redirect CDN edge URLs.
  - **Zero-Buffering Pipe + Instant Socket Cleanup**: Non-blocking Node.js stream relay aborts upstream connections immediately when zapping channels so single-connection MAC limits are respected.
  - **100% URL-Compatible**: Serves both `/playlist.m3u` and legacy `/playlist.php` endpoints for TiviMate, OTT Navigator, VLC, Kodi, Sparkle TV, and GSE Smart IPTV.

---

## ⚡ Quick Start

### Option 1: Node.js (v20+)

```bash
# Install dependencies
npm install

# Run in development mode (Express + Vite HMR on port 3000)
npm run dev

# Or build & start for production
npm run build
npm start
```

Open `http://localhost:3000` in your browser. On first launch, create your administrator username and password.

### Option 2: Docker Compose

```bash
docker compose up -d --build
```

Persistent configuration and channel caches are stored in `./data` (automatically excluded from Git).

---

## 🎮 Web STB Keyboard, Mouse & TV Remote Shortcuts

| Key / Input | Action |
| --- | --- |
| `↑` / `↓`, `PageUp` / `PageDown`, `ChannelUp` / `ChannelDown` | Zap Previous / Next Channel |
| `G` or `Enter / OK` (in TV Mode / Fullscreen) | Open Translucent Live **TV Guide Overlay** |
| `←` / `→` (in TV Mode / Fullscreen) or `Mouse Wheel` | Adjust Volume (`±5%`) with On-Screen HUD |
| `0` – `9` (+ `Enter`) | Direct Numeric Channel Entry (`CH 102`) |
| `A` | Cycle Video Aspect Ratio (`Fit` / `16:9` / `Zoom` / `4:3`) |
| `T` | Toggle Wide Cinema Mode (PC) |
| `Backspace` | Recall Last Watched Channel |
| `S` | Add / Remove Current Channel from Favorites |
| `I` / `Info` | Show STB OSD Info & Live EPG Banner |
| `M` | Mute / Unmute Audio |
| `R` | Reload / Reconnect Current Stream |
| `F` | Toggle Fullscreen |

---

## 🧪 Running End-to-End Verification

```bash
npm run typecheck
npm run build
npm test
```

---

## 🙏 Credits & License

- Inspired by & backward-compatible with [Nexus-Stalker2M3u8](https://github.com/lazyop/Nexus-Stalker2M3u8) by **LazyyXD**.
- Licensed under the [Apache License 2.0](./LICENSE).
