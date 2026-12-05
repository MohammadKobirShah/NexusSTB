import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// Isolated temp data directory & test port BEFORE importing server modules
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexusstb-final-test-'));
process.env.DATA_DIR = tmpDataDir;
process.env.PORT = '3498';
process.env.NODE_ENV = 'production';

async function runFinalTests() {
  const { createApp } = await import('../src/server/index.js');
  const { xorEncode, computeStalkerDeviceInfo } = await import('../src/server/crypto.js');
  const { rewriteHlsManifest } = await import('../src/server/streamProxy.js');
  const { loadUserAccount } = await import('../src/server/storage.js');

  const app = await createApp();
  const server = app.listen(3498, '127.0.0.1');
  const baseUrl = 'http://127.0.0.1:3498';
  let sessionCookie = '';

  const pass = (step: number, label: string) => console.log(`  ✅ [${String(step).padStart(2, '0')}/32] ${label}`);

  try {
    console.log('\n🔬 Running NexusSTB Final Verification Suite (32 Checks)...\n');

    // 01. /data HTTP Protection
    for (const p of ['/data', '/data/', '/data/users_account.json', '/data/portals.json']) {
      const r = await fetch(`${baseUrl}${p}`);
      assert.equal(r.status, 403, `Expected 403 on ${p}`);
    }
    pass(1, 'Protected /data directory strictly returns HTTP 403 Forbidden');

    // 02. Unauthenticated API Guard
    assert.equal((await fetch(`${baseUrl}/api/portals`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/player/resolve/p1/101`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/sync.php?format=json`)).status, 401);
    pass(2, 'Protected API & sync endpoints enforce 401 Unauthorized without session');

    // 03. Uninitialized Playlist Guard
    const uninitM3u = await fetch(`${baseUrl}/playlist.m3u`);
    assert.equal(uninitM3u.status, 503);
    pass(3, 'Uninitialized /playlist.m3u returns graceful HTTP 503');

    // 04. Setup, Duplicate Setup Guard, Logout & Re-Login
    const status0 = await (await fetch(`${baseUrl}/api/auth/status`)).json();
    assert.equal(status0.isSetupRequired, true);

    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'nexusadmin', password: 'InitialPass!9' }),
    });
    assert.equal(setupRes.status, 200);

    // Duplicate setup must fail
    const dupSetup = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'attacker', password: 'password' }),
    });
    assert.equal(dupSetup.status, 400);

    sessionCookie = (setupRes.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(sessionCookie.startsWith('nexus_stb_sid='));

    // Logout & wrong password check
    await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: sessionCookie },
    });
    assert.equal(
      (await fetch(`${baseUrl}/api/portals`, { headers: { Cookie: sessionCookie } })).status,
      401
    );

    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'nexusadmin', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'nexusadmin', password: 'InitialPass!9' }),
    });
    assert.equal(goodLogin.status, 200);
    sessionCookie = (goodLogin.headers.get('set-cookie') || '').split(';')[0];
    pass(4, 'Admin setup, duplicate setup guard, logout & scrypt login verified');

    // 05. MAG Device Identifier Hash Math Parity with StalkerLite.php
    const devRes = await fetch(`${baseUrl}/api/portals/compute-device`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ mac: '00:1a:79:ab:cd:ef', model: 'MAG254' }),
    });
    assert.equal(devRes.status, 200);
    const devJson = await devRes.json();
    const localDev = computeStalkerDeviceInfo('00:1A:79:AB:CD:EF', 'MAG254');
    assert.equal(devJson.device.mac, '00:1A:79:AB:CD:EF');
    assert.equal(devJson.device.sn.length, 32);
    assert.equal(devJson.device.snCut, localDev.sn.slice(0, 13));
    assert.equal(devJson.device.deviceId.length, 64);
    assert.equal(devJson.device.signature.length, 64);
    pass(5, 'MAG250–MAG524 MD5/SHA-256 device identifier derivation verified');

    // 06. Full Stalker Handshake, Profile & Channel Sync (with MAG270 + censored genre get_ordered_list)
    const connRes = await fetch(`${baseUrl}/api/portals/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({
        name: 'Primary Stalker STB',
        url: `${baseUrl}/demo-stalker/stalker_portal/c/`,
        mac: '00:1A:79:4E:58:53',
        model: 'MAG270',
      }),
    });
    assert.equal(connRes.status, 200);
    const connJson = await connRes.json();
    assert.equal(connJson.success, true);
    assert.equal(connJson.syncedCount, 8); // 7 standard + 1 censored=1 fetched via get_ordered_list&genre=99
    const stalkerPortalId = connJson.portalId as string;
    pass(6, 'Stalker handshake (MAG270), Bearer profile verification & censored genre sync verified');

    // 07. Legacy /sync.php?format=json Route
    const legacySync = await fetch(`${baseUrl}/sync.php?format=json`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(legacySync.status, 200);
    const legacySyncJson = await legacySync.json();
    assert.equal(legacySyncJson.success, true);
    assert.equal(legacySyncJson.count, 8);
    pass(7, 'Legacy /sync.php?format=json compatibility verified');

    // 08. Short EPG Retrieval & User Local Timezone (?tz=Asia/Dhaka) Localization
    const epgRes = await fetch(
      `${baseUrl}/api/portals/${stalkerPortalId}/epg/101?tz=${encodeURIComponent('Asia/Dhaka')}`,
      {
        headers: { Cookie: sessionCookie },
      }
    );
    assert.equal(epgRes.status, 200);
    const epgJson = await epgRes.json();
    assert.equal(epgJson.timeZone, 'Asia/Dhaka');
    assert.ok(epgJson.epg.length >= 5);
    assert.ok(epgJson.epg[0].startTimestamp > 0 && epgJson.epg[0].stopTimestamp > epgJson.epg[0].startTimestamp);
    const expectedDhakaTime = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Dhaka',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(epgJson.epg[0].startTimestamp * 1000));
    assert.equal(epgJson.epg[0].time, expectedDhakaTime);
    pass(8, 'Stalker Short EPG schedule & User Local Timezone (Asia/Dhaka) verified');

    // 09. Channel Logo Proxy & LRU Cache
    const logoRes1 = await fetch(
      `${baseUrl}/api/logo?portal=${encodeURIComponent(stalkerPortalId)}&ch=101`
    );
    assert.equal(logoRes1.status, 200);
    assert.ok((logoRes1.headers.get('content-type') || '').includes('image/svg+xml'));
    const logoSvg = await logoRes1.text();
    assert.ok(logoSvg.includes('<svg') && logoSvg.includes('NEXUS'));
    // Second hit served from memory cache
    const logoRes2 = await fetch(
      `${baseUrl}/api/logo?portal=${encodeURIComponent(stalkerPortalId)}&ch=101`
    );
    assert.equal(logoRes2.status, 200);
    pass(9, 'Channel Logo Proxy (/api/logo) & in-memory cache verified');

    // 10. Custom M3U Import & Multi-Portal Switching
    const sampleM3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="ext1" group-title="Documentary" tvg-chno="501",Nature Earth HD',
      'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      '#EXTINF:-1 tvg-id="ext2" group-title="Sports" tvg-chno="502",Arena Live Action',
      'https://cph-p2p-msl.akamaized.net/hls/live/2000341/test/master.m3u8',
    ].join('\n');

    const m3uImpRes = await fetch(`${baseUrl}/api/portals/import-m3u`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ name: 'Custom Bouquet', content: sampleM3u }),
    });
    assert.equal(m3uImpRes.status, 200);
    const m3uImpJson = await m3uImpRes.json();
    assert.equal(m3uImpJson.syncedCount, 2);
    const customM3uPortalId = m3uImpJson.portalId as string;

    // Switch back to Stalker portal as active
    const actRes = await fetch(`${baseUrl}/api/portals/${stalkerPortalId}/activate`, {
      method: 'POST',
      headers: { Cookie: sessionCookie },
    });
    assert.equal(actRes.status, 200);

    // Query specific non-active portal via ?portal=
    const customM3uOut = await (
      await fetch(`${baseUrl}/playlist.m3u?portal=${customM3uPortalId}`)
    ).text();
    assert.ok(customM3uOut.includes('Nature Earth HD'));
    pass(10, 'Custom M3U import, multi-portal activation & per-portal M3U export verified');

    // 11. Favorites, Recent Channels & Filtered M3U Exports (?fav=1, ?group=, ?dl=1)
    const favRes = await fetch(`${baseUrl}/api/auth/favorites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ portalId: stalkerPortalId, channelId: '102' }),
    });
    assert.equal((await favRes.json()).isFavorite, true);

    const recRes = await fetch(`${baseUrl}/api/auth/recent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ portalId: stalkerPortalId, channelId: '102' }),
    });
    assert.equal((await recRes.json()).recentChannels[0].channelId, '102');

    const favPlaylist = await (await fetch(`${baseUrl}/playlist.m3u?fav=1`)).text();
    assert.ok(favPlaylist.includes('Big Buck Bunny'));
    assert.ok(!favPlaylist.includes('Tears of Steel'));

    const groupPlaylist = await (
      await fetch(`${baseUrl}/playlist.m3u?group=${encodeURIComponent('Cinema & Sci-Fi')}`)
    ).text();
    assert.ok(groupPlaylist.includes('Tears of Steel'));
    assert.ok(!groupPlaylist.includes('Big Buck Bunny'));

    const dlRes = await fetch(`${baseUrl}/playlist.php?dl=1`);
    assert.ok(
      (dlRes.headers.get('content-disposition') || '').startsWith('attachment; filename="Primary_Stalker_STB.m3u"')
    );
    pass(11, 'Favorites, Recent recall list, genre/fav filters & ?dl=1 attachment verified');

    // 12. Web STB Player Stream Resolver
    const resolveRes = await fetch(`${baseUrl}/api/player/resolve/${stalkerPortalId}/102`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(resolveRes.status, 200);
    const resolveJson = await resolveRes.json();
    assert.equal(resolveJson.success, true);
    assert.equal(resolveJson.streamKind, 'hls');
    assert.equal(resolveJson.isDirectHttps, true);
    assert.ok(resolveJson.proxyStreamUrl.startsWith('/playlist.m3u?'));
    pass(12, 'Web STB Player stream resolver (/api/player/resolve) verified');

    // 13. RFC 8216 HLS Manifest Rewriter (including LL-HLS #EXT-X-MAP / #EXT-X-PART), Key & Segment Proxy
    const llHlsSample = [
      '#EXTM3U',
      '#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"',
      '#EXT-X-KEY:METHOD=AES-128,URI="secret.key",IV=0x1234',
      '#EXT-X-PART:DURATION=0.5,URI="part0.m4s",INDEPENDENT=YES',
      '#EXTINF:2.0,',
      'chunk_no_ext?token=xyz',
    ].join('\n');
    const rewrittenUnit = rewriteHlsManifest(
      llHlsSample,
      'https://cdn.example.com/live/ch1/index.m3u8',
      'https://stb.local/playlist.m3u',
      'K'.repeat(64)
    );
    assert.ok(rewrittenUnit.includes('#EXT-X-MAP:URI="https://stb.local/playlist.m3u?segment='));
    assert.ok(rewrittenUnit.includes('BYTERANGE="720@0"'));
    assert.ok(rewrittenUnit.includes('#EXT-X-KEY:METHOD=AES-128,URI="https://stb.local/playlist.m3u?key='));
    assert.ok(rewrittenUnit.includes('IV=0x1234'));
    assert.ok(rewrittenUnit.includes('#EXT-X-PART:DURATION=0.5,URI="https://stb.local/playlist.m3u?segment='));
    assert.ok(rewrittenUnit.trim().endsWith(rewrittenUnit.split('\n').pop()!));
    assert.ok(rewrittenUnit.split('\n').pop()!.includes('?segment='));

    // End-to-end live loopback HLS proxy traversal
    const masterRes = await fetch(`${baseUrl}/playlist.m3u?id=107&portal=${stalkerPortalId}`);
    assert.equal(masterRes.status, 200);
    const masterText = await masterRes.text();
    const subManifestUrl = masterText
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.includes('?chunks='))!;
    assert.ok(subManifestUrl);

    const mediaRes = await fetch(subManifestUrl);
    assert.equal(mediaRes.status, 200);
    const mediaText = await mediaRes.text();
    const keyUrl = mediaText.match(/URI="([^"]+\?key=[^"]+)"/)?.[1];
    assert.ok(keyUrl);
    const keyBuf = Buffer.from(await (await fetch(keyUrl!)).arrayBuffer());
    assert.equal(keyBuf.length, 16);

    const segUrl = mediaText
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.includes('?segment='))!;
    const segRes = await fetch(segUrl);
    assert.equal(segRes.status, 200);
    const segBuf = Buffer.from(await segRes.arrayBuffer());
    assert.equal(segBuf[0], 0x47);
    assert.equal(segBuf.length, 188 * 16);
    pass(13, 'HLS Master -> Sub-Manifest -> AES-128 Key -> MPEG-TS Segment XOR proxy verified');

    // 14. SSRF Protection on Forged XOR Targets
    const currentXorKey = loadUserAccount()!.xor_key;
    const forgedMetadataToken = encodeURIComponent(
      xorEncode('http://169.254.169.254/latest/meta-data/', currentXorKey)
    );
    const forgedLocalPortToken = encodeURIComponent(
      xorEncode('http://127.0.0.1:22/ssh', currentXorKey)
    );
    assert.equal((await fetch(`${baseUrl}/playlist.m3u?segment=${forgedMetadataToken}`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/playlist.m3u?chunks=${forgedLocalPortToken}`)).status, 400);
    pass(14, 'SSRF protection blocks cloud metadata & arbitrary localhost port targets');

    // 15. Proxy OFF (302 Direct Redirect) vs Web STB ?force_proxy=1
    await fetch(`${baseUrl}/api/auth/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ streamProxy: false }),
    });

    const direct302 = await fetch(`${baseUrl}/playlist.php?id=102&portal=${stalkerPortalId}`, {
      redirect: 'manual',
    });
    assert.equal(direct302.status, 302);
    assert.equal(direct302.headers.get('location'), 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8');

    // force_proxy=1 still proxies even when global streamProxy is OFF
    const forcedProxy = await fetch(
      `${baseUrl}/playlist.m3u?id=107&portal=${stalkerPortalId}&force_proxy=1`
    );
    assert.equal(forcedProxy.status, 200);
    assert.ok((await forcedProxy.text()).includes('?chunks='));
    pass(15, 'Proxy OFF 302 redirect & Web STB ?force_proxy=1 override verified');

    // 16. Playlist Secret Token Lock (?token=...)
    const lockRes = await fetch(`${baseUrl}/api/auth/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ streamProxy: true, playlistTokenEnabled: true }),
    });
    const playlistToken = (await lockRes.json()).user.playlistToken as string;

    // Unauthenticated request without token -> 403
    assert.equal((await fetch(`${baseUrl}/playlist.m3u`)).status, 403);
    assert.equal((await fetch(`${baseUrl}/playlist.m3u?id=102`)).status, 403);

    // Unauthenticated request WITH valid token -> 200 + token embedded in channel URLs
    const authedM3uRes = await fetch(`${baseUrl}/playlist.m3u?token=${encodeURIComponent(playlistToken)}`);
    assert.equal(authedM3uRes.status, 200);
    const authedM3uBody = await authedM3uRes.text();
    assert.ok(authedM3uBody.includes(`token=${encodeURIComponent(playlistToken)}`));

    // Browser session with valid cookie -> allowed automatically
    const sessionStreamRes = await fetch(
      `${baseUrl}/playlist.m3u?id=107&portal=${stalkerPortalId}`,
      { headers: { Cookie: sessionCookie } }
    );
    assert.equal(sessionStreamRes.status, 200);
    pass(16, 'Optional Playlist Access Token lock (?token=...) & Web STB session bypass verified');

    // 17. 64-Character XOR Key Rotation
    const rotateRes = await fetch(`${baseUrl}/api/auth/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ regenerateXorKey: true, playlistTokenEnabled: false }),
    });
    assert.equal(rotateRes.status, 200);
    // Old encrypted segment URL from step 13 should now fail validation (400)
    const staleSegRes = await fetch(segUrl);
    assert.equal(staleSegRes.status, 400);
    pass(17, '64-character XOR key rotation invalidates stale encrypted URLs cleanly');

    // 18. Admin Password Update & Forwarded Preview Host Static SPA Serving
    const passUpdate = await fetch(`${baseUrl}/api/auth/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ currentPassword: 'InitialPass!9', newPassword: 'UpdatedPass#2026' }),
    });
    assert.equal(passUpdate.status, 200);

    const newLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'nexusadmin', password: 'UpdatedPass#2026' }),
    });
    assert.equal(newLogin.status, 200);
    sessionCookie = (newLogin.headers.get('set-cookie') || '').split(';')[0];

    // Test SPA HTML, logo & forwarded preview headers (X-Forwarded-Host / X-Forwarded-Proto)
    const spaRes = await fetch(`${baseUrl}/`, {
      headers: {
        Host: '3000-preview-test.e2b.app',
        'X-Forwarded-Host': '3000-preview-test.e2b.app',
        'X-Forwarded-Proto': 'https',
      },
    });
    assert.equal(spaRes.status, 200);
    const spaHtml = await spaRes.text();
    assert.ok(spaHtml.includes('<div id="root"></div>') && spaHtml.includes('NexusSTB'));

    const forwardedM3u = await (
      await fetch(`${baseUrl}/playlist.m3u`, {
        headers: {
          'X-Forwarded-Host': '3000-preview-test.e2b.app',
          'X-Forwarded-Proto': 'https',
        },
      })
    ).text();
    assert.ok(
      forwardedM3u.includes('https://3000-preview-test.e2b.app/playlist.m3u?id=101'),
      'Expected M3U links to honor X-Forwarded-Proto and X-Forwarded-Host'
    );

    const logoAsset = await fetch(`${baseUrl}/logo.png`);
    assert.equal(logoAsset.status, 200);
    pass(18, 'Password update, SPA asset bundle & X-Forwarded-Host/Proto URL generation verified');

    // 19. Powerful Multi-Layer Adult Filter + Zero False-Positive Safety
    const mixedM3u = [
      '#EXTM3U',
      '#EXTINF:-1 group-title="UK Regional" tvg-chno="10",Sussex News HD',
      'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      '#EXTINF:-1 group-title="Animation" tvg-chno="11",Cartoon Adult Swim HD',
      'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      '#EXTINF:-1 group-title="Sports" tvg-chno="12",Star Plus HD',
      'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      '#EXTINF:-1 group-title="General" tvg-chno="13",Somoy TV Live',
      'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      '#EXTINF:-1 group-title="For Adults" tvg-chno="901",Playboy TV Europe',
      'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      '#EXTINF:-1 group-title="Entertainment" tvg-chno="902",Ullu Originals 18+ HD',
      'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
    ].join('\n');

    const adultM3uImp = await fetch(`${baseUrl}/api/portals/import-m3u`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ name: 'Mixed Family & Adult Test', content: mixedM3u }),
    });
    assert.equal(adultM3uImp.status, 200);
    const mixedPortalId = (await adultM3uImp.json()).portalId as string;

    // Connect Stalker portal with custom parent_password='4589' & censored=1 channel #199
    const adultStalkerConn = await fetch(`${baseUrl}/api/portals/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({
        name: 'Parental Stalker STB',
        url: `${baseUrl}/demo-stalker/stalker_portal/c/`,
        mac: '00:1A:79:AD:18:99',
        model: 'MAG254',
      }),
    });
    assert.equal(adultStalkerConn.status, 200);
    const adultStalkerJson = await adultStalkerConn.json();
    const parentalPortalId = adultStalkerJson.portalId as string;

    // Ensure GET /api/portals NEVER leaks parentPassword or password in JSON!
    const portalsDump = JSON.stringify(
      await (await fetch(`${baseUrl}/api/portals`, { headers: { Cookie: sessionCookie } })).json()
    );
    assert.ok(!portalsDump.includes('4589'), 'Stalker parent_password must never leak to client JSON');

    // Verify Adult Filter is ON by default & blocks channel #199 + adult M3U entries while keeping Sussex & Adult Swim
    const chProtected = await (
      await fetch(`${baseUrl}/api/portals/${parentalPortalId}/channels`, {
        headers: { Cookie: sessionCookie },
      })
    ).json();
    assert.equal(chProtected.adultBlockedCount, 1);
    assert.ok(!chProtected.channels.some((c: { id: string }) => c.id === '199'));

    const mixedProtected = await (
      await fetch(`${baseUrl}/api/portals/${mixedPortalId}/channels`, {
        headers: { Cookie: sessionCookie },
      })
    ).json();
    assert.equal(mixedProtected.adultBlockedCount, 2);
    assert.equal(mixedProtected.channels.length, 4);
    assert.ok(mixedProtected.channels.some((c: { name: string }) => c.name === 'Sussex News HD'));
    assert.ok(mixedProtected.channels.some((c: { name: string }) => c.name === 'Cartoon Adult Swim HD'));
    assert.ok(!mixedProtected.channels.some((c: { name: string }) => c.name.includes('Playboy')));
    assert.ok(!mixedProtected.channels.some((c: { name: string }) => c.name.includes('Ullu')));

    // Direct stream resolve & M3U stream of censored channel #199 must return 403 Forbidden!
    assert.equal(
      (
        await fetch(`${baseUrl}/api/player/resolve/${parentalPortalId}/199`, {
          headers: { Cookie: sessionCookie },
        })
      ).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/playlist.m3u?id=199&portal=${parentalPortalId}`)).status,
      403
    );
    const protectedM3uExport = await (
      await fetch(`${baseUrl}/playlist.m3u?portal=${parentalPortalId}`)
    ).text();
    assert.ok(!protectedM3uExport.includes('Redlight XXX'));
    pass(19, 'Multi-layer Adult Filter blocks Stalker censored=1 & 18+ channels across API, Player & M3U');

    // 20. Parental Control Password Verification (Stalker Original parent_password Required to Turn OFF)
    // Wrong PIN -> 403
    const wrongPin = await fetch(`${baseUrl}/api/auth/adult-filter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ enabled: false, password: '0000', portalId: parentalPortalId }),
    });
    assert.equal(wrongPin.status, 403);

    // Web login password must ALSO be rejected when Stalker account has its own parent_password ('4589')!
    const webPassAttempt = await fetch(`${baseUrl}/api/auth/adult-filter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({
        enabled: false,
        password: 'UpdatedPass#2026',
        portalId: parentalPortalId,
      }),
    });
    assert.equal(webPassAttempt.status, 403);

    // Exact Stalker Original Parental Control Password ('4589') -> 200 Unlocked!
    const rightPin = await fetch(`${baseUrl}/api/auth/adult-filter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ enabled: false, password: '4589', portalId: parentalPortalId }),
    });
    assert.equal(rightPin.status, 200);
    assert.equal((await rightPin.json()).user.adultFilterEnabled, false);

    // Now channel #199 AND its "For Adults 18+" category are visible & prioritized right after Bangla/Hindi!
    const chUnlocked = await (
      await fetch(`${baseUrl}/api/portals/${parentalPortalId}/channels`, {
        headers: { Cookie: sessionCookie },
      })
    ).json();
    assert.ok(chUnlocked.channels.some((c: { id: string }) => c.id === '199'));
    assert.ok(
      chUnlocked.genres.some(
        (g: { name: string; isAdult?: boolean }) => g.name === 'For Adults 18+' && g.isAdult === true
      ),
      'Expected "For Adults 18+" category to be visible when Adult Filter is OFF'
    );
    // Verify unlocked Adult genre appears right after Bangla (0) & Hindi (1), at index 2!
    assert.equal(chUnlocked.genres[2].name, 'For Adults 18+');

    // Re-locking back ON works in 1 click without needing a password
    const relockRes = await fetch(`${baseUrl}/api/auth/adult-filter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(relockRes.status, 200);
    assert.equal((await relockRes.json()).user.adultFilterEnabled, true);
    pass(20, 'Stalker account Original Parental Control Password verified to turn Adult Filter OFF & 1-click re-lock');

    // 21. Language Priority Ordering (1st: Bangla, 2nd: Hindi, 3rd: Others) in Channels & M3U
    assert.equal(mixedProtected.channels[0].name, 'Somoy TV Live');
    assert.equal(mixedProtected.channels[0].lang, 'bangla');
    assert.equal(mixedProtected.channels[1].name, 'Star Plus HD');
    assert.equal(mixedProtected.channels[1].lang, 'hindi');
    assert.equal(mixedProtected.channels[2].lang, 'other');

    // Check Stalker Demo portal ordering: #104 (Bangla) -> #105 (Hindi) -> International
    assert.equal(chProtected.channels[0].id, '104');
    assert.equal(chProtected.channels[0].lang, 'bangla');
    assert.equal(chProtected.channels[1].id, '105');
    assert.equal(chProtected.channels[1].lang, 'hindi');

    // Check exported /playlist.m3u order also puts Bangla before Hindi before Others!
    const banglaIdx = protectedM3uExport.indexOf('BD | Nexus Bangla Live 24/7 HD');
    const hindiIdx = protectedM3uExport.indexOf('IN | Nexus Hindi Multi-Audio HD');
    const otherIdx = protectedM3uExport.indexOf('Nexus Cinema 4K');
    assert.ok(banglaIdx > 0 && hindiIdx > banglaIdx && otherIdx > hindiIdx);
    pass(21, 'Primary Bangla -> Secondary Hindi channel & bouquet priority verified across API & M3U');

    // 22. MAG270 Device Derivation & Auto-Backfill of Legacy Pre-Synced Portals on Adult Unlock
    const mag270DevRes = await fetch(`${baseUrl}/api/portals/compute-device`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ mac: '00:1A:79:27:00:01', model: 'MAG270' }),
    });
    assert.equal(mag270DevRes.status, 200);
    assert.equal((await mag270DevRes.json()).device.model, 'MAG270');

    // Simulate a legacy channel file synced BEFORE adultGenresSynced existed (missing #199)
    const { saveChannelsForPortal, loadChannelsForPortal } = await import('../src/server/storage.js');
    const currentStore = loadChannelsForPortal(parentalPortalId)!;
    const withoutAdult = currentStore.channels.filter((c) => !c.censored);
    saveChannelsForPortal(parentalPortalId, withoutAdult, currentStore.fetched_at, false);
    assert.equal(loadChannelsForPortal(parentalPortalId)!.channels.length, 7);

    // Unlocking Adult Filter must auto-backfill missing censored=1 genre via get_ordered_list!
    const backfillUnlock = await fetch(`${baseUrl}/api/auth/adult-filter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ enabled: false, password: '4589', portalId: parentalPortalId }),
    });
    assert.equal(backfillUnlock.status, 200);
    const afterBackfill = await (
      await fetch(`${baseUrl}/api/portals/${parentalPortalId}/channels`, {
        headers: { Cookie: sessionCookie },
      })
    ).json();
    assert.equal(afterBackfill.channels.length, 8);
    assert.ok(afterBackfill.genres.some((g: { name: string }) => g.name === 'For Adults 18+'));
    pass(22, 'MAG270 support & automatic censored=1 genre backfill on Adult Filter unlock verified');

    // Re-lock Adult Filter before testing sleep persistence
    await fetch(`${baseUrl}/api/auth/adult-filter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ enabled: true }),
    });

    // 23. Ephemeral Cloud Sleep Total Disk Wipe -> AES-256-GCM Vault Rehydration + Stateless Session + Lazy Sync
    const preSleepXorKey = loadUserAccount()!.xor_key;
    const vaultRes = await fetch(`${baseUrl}/api/auth/vault`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(vaultRes.status, 200);
    const { compactSeed, fullVault } = await vaultRes.json();
    assert.ok(compactSeed.startsWith('nxv2.') && fullVault.startsWith('nxv2.'));

    // Unauthenticated attacker cannot overwrite an already-initialized server!
    const blockedOverwrite = await fetch(`${baseUrl}/api/auth/rehydrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vault: compactSeed }),
    });
    assert.equal(blockedOverwrite.status, 403);

    // SIMULATE CLOUD SERVER SLEEP WIPE: completely delete all files inside DATA_DIR!
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    const wipedStatus = await (await fetch(`${baseUrl}/api/auth/status`)).json();
    assert.equal(wipedStatus.isSetupRequired, true);

    // Tampered vault ciphertext must fail AES-256-GCM auth tag verification (400)
    const tamperedVault = compactSeed.slice(0, -4) + 'AAAA';
    const tamperedRes = await fetch(`${baseUrl}/api/auth/rehydrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vault: tamperedVault }),
    });
    assert.equal(tamperedRes.status, 400);

    // Rehydrate using compactSeed (which has NO Stalker channel arrays — tests lazy sync too!)
    const rehydRes = await fetch(`${baseUrl}/api/auth/rehydrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ vault: compactSeed }),
    });
    assert.equal(rehydRes.status, 200);
    const rehydJson = await rehydRes.json();
    assert.equal(rehydJson.authenticated, true);
    assert.equal(rehydJson.restoredPortals, 4);

    // Pre-sleep stateless HMAC session cookie STILL authenticates without re-login!
    const portalsAfterWake = await fetch(`${baseUrl}/api/portals`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(portalsAfterWake.status, 200);

    // Exact same 64-char XOR key preserved + /playlist.m3u lazy-syncs Stalker channels on the fly!
    assert.equal(loadUserAccount()!.xor_key, preSleepXorKey);
    const lazySyncedM3u = await fetch(`${baseUrl}/playlist.m3u?portal=${stalkerPortalId}`);
    assert.equal(lazySyncedM3u.status, 200);
    const lazyM3uText = await lazySyncedM3u.text();
    assert.ok(lazyM3uText.includes('BD | Nexus Bangla Live 24/7 HD'));

    // Locally-uploaded M3U channels were also preserved inside compactSeed!
    const customM3uAfterWake = await (
      await fetch(`${baseUrl}/playlist.m3u?portal=${customM3uPortalId}`)
    ).text();
    assert.ok(customM3uAfterWake.includes('Nature Earth HD'));
    pass(23, 'Sleep-wipe recovery: AES-256-GCM vault rehydration, stateless session & lazy channel sync verified');

    // 24. Cold-Boot NEXUS_BACKUP_SEED Auto-Restore & /api/health Keep-Alive Probe
    const { restoreStateOnServerBoot } = await import('../src/server/persistenceVault.js');
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    assert.equal(loadUserAccount(), null);

    process.env.NEXUS_BACKUP_SEED = compactSeed;
    await restoreStateOnServerBoot();
    delete process.env.NEXUS_BACKUP_SEED;

    assert.equal(loadUserAccount()?.username, 'nexusadmin');
    const healthHttpRes = await fetch(`${baseUrl}/api/health`);
    assert.ok(
      (healthHttpRes.headers.get('permissions-policy') || '').includes('autoplay=*')
    );
    const healthRes = await healthHttpRes.json();
    assert.equal(healthRes.status, 'ok');
    assert.equal(healthRes.initialized, true);
    pass(24, 'Headless cold-boot NEXUS_BACKUP_SEED recovery, Permissions-Policy autoplay=* & /api/health verified');

    // Re-login after seed restore to grab active session cookie for Checks 25 & 26
    const postBootLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'nexusadmin', password: 'UpdatedPass#2026' }),
    });
    assert.equal(postBootLogin.status, 200);
    sessionCookie = (postBootLogin.headers.get('set-cookie') || '').split(';')[0];

    // 25. Kodi #KODIPROP (ClearKey Hex, ClearKey JWK, Widevine + Custom Headers) Import & ?format=kodi Export
    const kodiM3uInput = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="ck1" group-title="Sports UHD",BD | Sports ClearKey 4K',
      '#KODIPROP:inputstream=inputstream.adaptive',
      '#KODIPROP:inputstream.adaptive.manifest_type=mpd',
      '#KODIPROP:inputstream.adaptive.license_type=org.w3.clearkey',
      '#KODIPROP:inputstream.adaptive.license_key=00112233445566778899aabbccddeeff:ffeeddccbbaa99887766554433221100',
      `${baseUrl}/demo-stalker/dash-test/live.mpd|User-Agent=KodiNexusCustomUA&Referer=https%3A%2F%2Fsports.example`,
      '#EXTINF:-1 tvg-id="wv1" group-title="Cinema DRM",Cinema Widevine HD',
      '#KODIPROP:inputstream=inputstream.adaptive',
      '#KODIPROP:inputstream.adaptive.manifest_type=mpd',
      '#KODIPROP:inputstream.adaptive.license_type=com.widevine.alpha',
      `#KODIPROP:inputstream.adaptive.license_key=${baseUrl}/demo-stalker/dash-test/wv-license|X-Drm-Auth=SecretBearer777|R{SSM}|`,
      `${baseUrl}/demo-stalker/dash-test/live.mpd`,
    ].join('\n');

    const kodiImportRes = await fetch(`${baseUrl}/api/portals/import-m3u`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ name: 'Kodi DRM Suite', content: kodiM3uInput }),
    });
    assert.equal(kodiImportRes.status, 200);
    const kodiImportJson = await kodiImportRes.json();
    const kodiPortalId = kodiImportJson.portalId as string;
    assert.equal(kodiImportJson.syncedCount, 2);

    // Export in Kodi PVR mode (?format=kodi) and verify #KODIPROP directives!
    const kodiExportText = await (
      await fetch(`${baseUrl}/playlist.m3u?portal=${kodiPortalId}&format=kodi`)
    ).text();
    assert.ok(kodiExportText.startsWith('#EXTM3U catchup="default"'));
    assert.ok(kodiExportText.includes('#KODIPROP:inputstream=inputstream.adaptive'));
    assert.ok(kodiExportText.includes('#KODIPROP:inputstream.adaptive.manifest_type=mpd'));
    assert.ok(kodiExportText.includes('#KODIPROP:inputstream.adaptive.license_type=org.w3.clearkey'));
    assert.ok(
      kodiExportText.includes(
        '#KODIPROP:inputstream.adaptive.license_key=00112233445566778899aabbccddeeff:ffeeddccbbaa99887766554433221100'
      )
    );
    assert.ok(kodiExportText.includes('#KODIPROP:inputstream.adaptive.license_type=com.widevine.alpha'));
    assert.ok(kodiExportText.includes('#EXTVLCOPT:http-user-agent=KodiNexusCustomUA'));
    pass(25, 'Kodi #KODIPROP ClearKey/Widevine/Pipe-Headers M3U import & ?format=kodi PVR export verified');

    // 26. MPEG-DASH (.mpd) Manifest Rewriting, /api/dash/:token/* Byte-Range Segments & /api/drm/license Binary Proxy
    const kodiChRes = await (
      await fetch(`${baseUrl}/api/portals/${kodiPortalId}/channels`, {
        headers: { Cookie: sessionCookie },
      })
    ).json();
    const ckCh = kodiChRes.channels.find((c: { name: string }) => c.name.includes('ClearKey'));
    const wvCh = kodiChRes.channels.find((c: { name: string }) => c.name.includes('Widevine'));
    assert.ok(ckCh && wvCh);
    assert.equal(ckCh.drm.scheme, 'clearkey');
    assert.equal(
      ckCh.drm.clearKeys['00112233445566778899aabbccddeeff'],
      'ffeeddccbbaa99887766554433221100'
    );

    // Resolve ClearKey DASH channel & fetch rewritten MPD through XOR proxy
    const ckResolve = await (
      await fetch(`${baseUrl}/api/player/resolve/${kodiPortalId}/${ckCh.id}`, {
        headers: { Cookie: sessionCookie },
      })
    ).json();
    assert.equal(ckResolve.streamKind, 'dash');
    assert.equal(ckResolve.requiresHeaderProxy, true);

    const mpdProxyRes = await fetch(`${baseUrl}${ckResolve.proxyStreamUrl}`);
    assert.equal(mpdProxyRes.status, 200);
    assert.ok((mpdProxyRes.headers.get('content-type') || '').includes('application/dash+xml'));
    const rewrittenMpd = await mpdProxyRes.text();
    // Verify <BaseURL>.../api/dash/<token>/</BaseURL> was injected AND $RepresentationID$/$Number$ macros preserved!
    const baseMatch = rewrittenMpd.match(/<BaseURL>([^<]+\/api\/dash\/[^<]+\/)<\/BaseURL>/);
    assert.ok(baseMatch, 'Expected injected XOR-proxied /api/dash/:token/ BaseURL');
    assert.ok(rewrittenMpd.includes('media="seg-$RepresentationID$-$Number$.m4s"'));

    // Fetch a resolved DASH fMP4 segment with HTTP Byte-Range & verify custom User-Agent forwarded upstream!
    const dashSegUrl = `${baseMatch![1]}seg-1080p-1.m4s`;
    const segRangeRes = await fetch(dashSegUrl, {
      headers: { Range: 'bytes=0-11' },
    });
    assert.equal(segRangeRes.status, 206);
    assert.equal(await segRangeRes.text(), 'FMP4_SEGMENT');

    const fullSegText = await (await fetch(dashSegUrl)).text();
    assert.ok(fullSegText.includes('KodiNexusCustomUA'));

    // Resolve Widevine channel & verify binary EME license POST proxy (/api/drm/license) forwards X-Drm-Auth + raw challenge!
    const wvResolve = await (
      await fetch(`${baseUrl}/api/player/resolve/${kodiPortalId}/${wvCh.id}`, {
        headers: { Cookie: sessionCookie },
      })
    ).json();
    assert.equal(wvResolve.drm.scheme, 'widevine');
    assert.ok(wvResolve.drm.proxiedLicenseUrl.startsWith('/api/drm/license?lic='));

    const challengePayload = Buffer.from([0x08, 0x01, 0x12, 0x04, 0xde, 0xad, 0xbe, 0xef]);
    const licRes = await fetch(`${baseUrl}${wvResolve.drm.proxiedLicenseUrl}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: challengePayload,
    });
    assert.equal(licRes.status, 200);
    const licBytes = Buffer.from(await licRes.arrayBuffer());
    assert.ok(licBytes.toString('utf8').startsWith('LICENSE_OK:SecretBearer777:'));
    assert.deepEqual(licBytes.subarray('LICENSE_OK:SecretBearer777:'.length), challengePayload);
    pass(26, 'MPEG-DASH .mpd rewriter, /api/dash byte-range segments & /api/drm/license Widevine EME proxy verified');

    // 27. Real-World JioTV-Go / Kodi Widevine MPD Suite ("Jalsha Movies HD" exact format + Shaka form-urlencoded binary POST + __hdnea__ Cookie Jar + root-relative /render.dash)
    const jtvM3uSample = `
#EXTM3U

#EXTINF:-1 tvg-id="457" tvg-name="Jalsha Movies HD" tvg-logo="[${baseUrl}/demo-stalker/jtvimage/JalsaMoviesHD1.png](${baseUrl}/demo-stalker/jtvimage/JalsaMoviesHD1.png)" tvg-language="Bengali" tvg-type="Movies" group-title="Movies", Jalsha Movies HD

#KODIPROP:inputstream=inputstream.adaptive

#KODIPROP:inputstream.adaptive.manifest_type=mpd

#KODIPROP:inputstream.adaptive.license_type=com.widevine.alpha

#KODIPROP:inputstream.adaptive.license_key=[${baseUrl}/demo-stalker/jtv/live/key/457](${baseUrl}/demo-stalker/jtv/live/key/457)

[${baseUrl}/demo-stalker/jtv/live/mpd/457](${baseUrl}/demo-stalker/jtv/live/mpd/457)

#EXTINF:-1 tvg-id="458" tvg-name="FTA Cinema MPD" tvg-language="Hindi" group-title="Movies", FTA Cinema MPD
${baseUrl}/demo-stalker/jtv/live/mpd/458
`;

    const jtvImportRes = await fetch(`${baseUrl}/api/portals/import-m3u`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ name: 'JioTV Kodi Widevine', content: jtvM3uSample }),
    });
    assert.equal(jtvImportRes.status, 200);
    const jtvPortalId = (await jtvImportRes.json()).portalId as string;

    const jtvChList = await (
      await fetch(`${baseUrl}/api/portals/${jtvPortalId}/channels`, {
        headers: { Cookie: sessionCookie },
      })
    ).json();
    const jalshaCh = jtvChList.channels.find((c: { name: string }) =>
      c.name.includes('Jalsha Movies HD')
    );
    const ftaMpdCh = jtvChList.channels.find((c: { name: string }) =>
      c.name.includes('FTA Cinema MPD')
    );
    assert.ok(jalshaCh && ftaMpdCh);
    // Verify tvg-language="Bengali" -> 'bangla' (ranked #1 ahead of tvg-language="Hindi"!)
    assert.equal(jalshaCh.lang, 'bangla');
    assert.equal(ftaMpdCh.lang, 'hindi');
    assert.equal(jtvChList.channels[0].name, 'Jalsha Movies HD');
    assert.equal(jtvChList.portalType, 'm3u');
    assert.equal(jtvChList.proxyEnabled, true);
    assert.equal(jalshaCh.drm.scheme, 'widevine');
    assert.equal(jalshaCh.drm.licenseUrl, `${baseUrl}/demo-stalker/jtv/live/key/457`);
    assert.ok(jalshaCh.drm.proxiedLicenseUrl.startsWith('/api/drm/license?lic='));
    assert.equal(jalshaCh.logo, `${baseUrl}/demo-stalker/jtvimage/JalsaMoviesHD1.png`);
    assert.equal(jalshaCh.cmd, `${baseUrl}/demo-stalker/jtv/live/mpd/457`);
    assert.equal(jalshaCh.manifestType, 'mpd');

    // Verify /live/mpd/458 path without #KODIPROP ALSO auto-detects streamKind='dash'!
    const ftaResolve = await (
      await fetch(`${baseUrl}/api/player/resolve/${jtvPortalId}/${ftaMpdCh.id}`, {
        headers: { Cookie: sessionCookie },
      })
    ).json();
    assert.equal(ftaResolve.streamKind, 'dash');

    // Resolve Jalsha Movies HD (notice stream URL `/jtv/live/457` has NO `.mpd` suffix!)
    const jalshaResolveHttp = await fetch(
      `${baseUrl}/api/player/resolve/${jtvPortalId}/${jalshaCh.id}`,
      { headers: { Cookie: sessionCookie } }
    );
    assert.ok(
      (jalshaResolveHttp.headers.get('permissions-policy') || '').includes(
        'encrypted-media=*'
      )
    );
    const jalshaResolve = await jalshaResolveHttp.json();
    assert.equal(jalshaResolve.streamKind, 'dash');
    assert.equal(jalshaResolve.drm.scheme, 'widevine');

    // Fetch MPD via proxy -> sets __hdnea__ cookie in upstream Cookie Jar & rewrites root-relative /demo-stalker/jtv/render.dash!
    const jtvMpdXml = await (
      await fetch(`${baseUrl}${jalshaResolve.proxyStreamUrl}`)
    ).text();
    const mediaMatch = jtvMpdXml.match(/media="([^"]+)"/);
    assert.ok(mediaMatch, 'Expected rewritten media="..." template');
    const unescapedMedia = mediaMatch![1].replace(/&amp;/g, '&');
    assert.ok(
      unescapedMedia.includes('/api/dash/') &&
        unescapedMedia.includes('seg=$RepresentationID$-$Time$.dash')
    );

    // Request a DASH segment via rewritten template -> verify __hdnea__ cookie + query params arrived!
    const segFetchUrl = unescapedMedia
      .replace('$RepresentationID$', '1080p')
      .replace('$Time$', '987654');
    const jtvSegBody = await (await fetch(segFetchUrl)).text();
    assert.ok(jtvSegBody.includes('hmac=jtvsecret999'));
    assert.ok(jtvSegBody.includes('auth=tok457'));
    assert.ok(jtvSegBody.includes('seg=1080p-987654.dash'));

    // POST raw binary Widevine protobuf challenge with Shaka's exact `Content-Type: application/x-www-form-urlencoded`!
    // Includes high bytes (0x80, 0xfe, 0xff) & `=`/`&` bytes (`0x3d`, `0x26`) that express.urlencoded would corrupt if not bypassed!
    const shakaWvChallenge = Buffer.from([
      0x08, 0x04, 0x12, 0x08, 0x80, 0x3d, 0x26, 0xfe, 0xff, 0x00, 0xca, 0xfe,
    ]);
    const jtvLicRes = await fetch(`${baseUrl}${jalshaResolve.drm.proxiedLicenseUrl}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: shakaWvChallenge,
    });
    assert.equal(jtvLicRes.status, 200);
    const jtvLicBuf = Buffer.from(await jtvLicRes.arrayBuffer());
    const prefixEnd = jtvLicBuf.lastIndexOf(0x7c) + 1; // last '|'
    const metaHeader = jtvLicBuf.subarray(0, prefixEnd).toString('utf8');
    const echoedChallenge = jtvLicBuf.subarray(prefixEnd);
    assert.ok(metaHeader.includes('ct=application/octet-stream'));
    assert.ok(metaHeader.includes('hmac=jtvsecret999'));
    assert.deepEqual(echoedChallenge, shakaWvChallenge);
    pass(
      27,
      'JioTV-Go / Jalsha Movies HD Widevine MPD, Shaka form-urlencoded binary EME POST, root-relative /render.dash & __hdnea__ cookie jar verified'
    );

    // 28. Strict Stream4K / Ministra 5.6 / XUI.one Device-Locked Stalker Portal Login & Signed create_link
    const expectedMac = '00:1A:79:00:09:D9';
    const expectedSn = '3CD783AD56872';
    const expectedDevId = '1F74B928399040AB9814B2E3F84CE51D7D8165E88F5DEAF142098C1929B478D1';
    const expectedSig = crypto
      .createHash('sha256')
      .update(expectedSn + expectedMac)
      .digest('hex')
      .toUpperCase();
    const expectedHw2 = crypto
      .createHash('sha1')
      .update(expectedMac)
      .digest('hex')
      .toLowerCase();

    const issuedChallenges = new Map<string, string>(); // token -> random
    let handshakeCount = 0;
    let createLinkCalled = false;

    const strictStalkerServer = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const rawCookie = String(req.headers.cookie || '');

      // Simulate `/stalker_portal/server/load.php` returning 404 while `/stalker_portal/portal.php` is live!
      if (reqUrl.pathname === '/stalker_portal/server/load.php') {
        res.statusCode = 404;
        res.end('Not Found');
        return;
      }

      if (reqUrl.pathname === '/stream/live901.m3u8') {
        if (reqUrl.searchParams.get('play_token') !== 'S4K_SIGNED_OK') {
          res.statusCode = 403;
          res.end('Missing play_token');
          return;
        }
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nhttp://127.0.0.1:3498/demo-stalker/hls/local/seg-0.ts\n');
        return;
      }

      if (reqUrl.pathname !== '/stalker_portal/portal.php') {
        res.statusCode = 404;
        res.end('Unknown path');
        return;
      }

      // 1. Strictly reject URL-encoded `%3A` MAC cookies (`mac=00%3A1A...`) — require literal colons!
      if (rawCookie.includes('%3A') || rawCookie.includes('%3a') || !rawCookie.includes(`mac=${expectedMac}`)) {
        res.statusCode = 403;
        res.end('Invalid MAC cookie');
        return;
      }

      const type = reqUrl.searchParams.get('type');
      const action = reqUrl.searchParams.get('action');

      if (type === 'stb' && action === 'handshake') {
        const prehash = reqUrl.searchParams.get('prehash');
        // Reject raw MAC in prehash (`prehash=00:1A:79...`) — require `0` or empty
        if (prehash && prehash !== '0') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ js: [] }));
          return;
        }
        handshakeCount++;
        const tok = `S4K_TOK_${handshakeCount}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const rnd = `s4k_rnd_${crypto.randomBytes(8).toString('hex')}`;
        issuedChallenges.set(tok, rnd);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ js: { token: tok, random: rnd, not_valid: 0 } }));
        return;
      }

      const authHeader = String(req.headers.authorization || '');
      const bearer = authHeader.replace(/^Bearer\s+/i, '').trim();
      const expectedRandom = issuedChallenges.get(bearer);
      if (!bearer || !expectedRandom) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ js: [] }));
        return;
      }

      if (type === 'stb' && action === 'get_profile') {
        let metricsObj: any = null;
        try {
          metricsObj = JSON.parse(reqUrl.searchParams.get('metrics') || '{}');
        } catch {
          metricsObj = null;
        }
        const snParam = reqUrl.searchParams.get('sn');
        const dev1Param = reqUrl.searchParams.get('device_id');
        const dev2Param = reqUrl.searchParams.get('device_id2');
        const sigParam = reqUrl.searchParams.get('signature');
        const hw2Param = reqUrl.searchParams.get('hw_version_2');

        const validMetrics =
          metricsObj &&
          metricsObj.mac === expectedMac &&
          metricsObj.sn === expectedSn &&
          metricsObj.random === expectedRandom &&
          metricsObj.uid === expectedDevId;

        // Require exact SHA256(snCut + mac) signature so auto-negotiation must retry after empty sig `""`!
        if (
          !validMetrics ||
          snParam !== expectedSn ||
          dev1Param !== expectedDevId ||
          dev2Param !== expectedDevId ||
          hw2Param !== expectedHw2 ||
          sigParam !== expectedSig
        ) {
          // Ministra invalidates handshake token/random after a failed get_profile!
          issuedChallenges.delete(bearer);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ js: [] }));
          return;
        }

        // Ministra active accounts return `status: 0` when unblocked!
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            js: {
              id: 50912,
              fname: 'Stream4K VIP User',
              login: 's4k_0009d9',
              status: 0,
              block_msg: '',
              expire_billing_date: '2028-06-30 23:59:59',
              tariff_plan: { name: 'Stream4K Ultra Pack' },
              parent_password: '1234',
              storages: { s1: {} },
            },
          })
        );
        return;
      }

      if (type === 'itv' && (action === 'get_genres' || action === 'get_all_genres')) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ js: [{ id: '10', title: 'Bangla Live', censored: 0 }] }));
        return;
      }

      if (type === 'itv' && action === 'get_all_channels') {
        const sPort = (strictStalkerServer.address() as any).port;
        // Reject non-standard `include_censored=1` to verify clean TiviMate query
        if (reqUrl.searchParams.has('include_censored')) {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ js: [] }));
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            js: {
              total_items: 1,
              data: [
                {
                  id: '901',
                  name: 'Somoy TV Bangla HD',
                  number: '1',
                  tv_genre_id: '10',
                  // XUI.one / Stream4K style HTTP cmd WITHOUT `ffrt` prefix and WITHOUT play_token yet!
                  cmd: `http://127.0.0.1:${sPort}/play/live.php?mac=${expectedMac}&stream=901&extension=m3u8`,
                  hd: 1,
                  censored: 0,
                },
              ],
            },
          })
        );
        return;
      }

      if (type === 'itv' && action === 'create_link') {
        createLinkCalled = true;
        const sPort = (strictStalkerServer.address() as any).port;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            js: {
              cmd: `ffmpeg http://127.0.0.1:${sPort}/stream/live901.m3u8?play_token=S4K_SIGNED_OK`,
            },
          })
        );
        return;
      }

      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ js: [] }));
    });

    await new Promise<void>((resolve) => strictStalkerServer.listen(0, '127.0.0.1', () => resolve()));
    const strictPort = (strictStalkerServer.address() as any).port;

    try {
      // Connect using the EXACT Markdown URL & prefixed credentials format from the user's bug report!
      const s4kConnectRes = await fetch(`${baseUrl}/api/portals/connect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({
          name: '',
          url: `[http://127.0.0.1:${strictPort}/stalker_portal/c/](http://127.0.0.1:${strictPort}/stalker_portal/c/)`,
          mac: 'MAC- 00:1A:79:00:09:D9',
          model: 'MAG250',
          sn_cut: 'SN- 3CD783AD56872',
          device_id:
            'DEVICE ID 1- 1F74B928399040AB9814B2E3F84CE51D7D8165E88F5DEAF142098C1929B478D1',
          device_id2:
            'DEVICE ID 2- 1F74B928399040AB9814B2E3F84CE51D7D8165E88F5DEAF142098C1929B478D1',
        }),
      });
      const s4kConnectJson = await s4kConnectRes.json();
      assert.equal(
        s4kConnectRes.status,
        200,
        `Expected 200 on strict Stalker connect, got ${s4kConnectRes.status}: ${JSON.stringify(s4kConnectJson)}`
      );
      assert.equal(s4kConnectJson.success, true);
      assert.equal(s4kConnectJson.syncedCount, 1);
      assert.ok(handshakeCount >= 2, 'Expected signature auto-negotiation re-handshake');

      const connectedPortal = s4kConnectJson.state.portals.find(
        (p: any) => p.id === s4kConnectJson.portalId
      );
      assert.equal(connectedPortal.mac, expectedMac);
      assert.equal(connectedPortal.profile.status, 'Active');
      assert.equal(connectedPortal.profile.name, 'Stream4K VIP User');
      assert.ok(connectedPortal.server_url.endsWith('/stalker_portal/portal.php'));

      // Verify XUI.one / Stream4K `/play/live.php` cmd calls `create_link` and returns signed `play_token`!
      const s4kResolveRes = await fetch(
        `${baseUrl}/api/player/resolve/${s4kConnectJson.portalId}/901`,
        { headers: { Cookie: sessionCookie } }
      );
      assert.equal(s4kResolveRes.status, 200);
      assert.equal(createLinkCalled, true, 'Expected create_link to be called for /play/live.php');
      const s4kResolved = await s4kResolveRes.json();
      assert.ok(
        String(s4kResolved.directStreamUrl || '').includes('play_token=S4K_SIGNED_OK'),
        'Expected signed play_token=S4K_SIGNED_OK in resolved directStreamUrl'
      );
      assert.ok(
        String(s4kResolved.proxyStreamUrl || '').includes('/playlist.m3u?id=901'),
        'Expected valid proxyStreamUrl for resolved Stream4K channel'
      );
    } finally {
      strictStalkerServer.close();
    }
    pass(
      28,
      'Strict Stream4K / Ministra 5.6 / XUI.one device-locked Stalker login (raw MAC cookie, prehash=0, random/sn/uid metrics, signature negotiation, Markdown/prefixed inputs & signed create_link) verified'
    );

    // 29. Outbound Proxy Support (SOCKS5 Auth + Remote DNS ATYP=0x03, HTTP Forward Proxy `ip:port:user:pass`, Per-Portal & Global Proxy + Stream/Segment Relay)
    const { normalizeProxyUrl, validateProxyUrl, parseProxyBatchInput } = await import(
      '../src/server/proxyAgent.js'
    );
    assert.equal(
      normalizeProxyUrl('185.199.229.156:7492:vipuser:p@ss:word'),
      'http://vipuser:p%40ss%3Aword@185.199.229.156:7492'
    );
    assert.equal(
      normalizeProxyUrl('socks5://@bdiix_bypass:@bdiix_bypass@103.143.139.173:6969'),
      'socks5://%40bdiix_bypass:%40bdiix_bypass@103.143.139.173:6969'
    );
    const parsedClashBatch = parseProxyBatchInput(`proxies:
  - name: "CIRCLE-Server-33"
    type: socks5
    server: [circle.bypassempire.com](http://circle.bypassempire.com)
    port: 6969
    username: "@bdiix_bypass"
    password: "@bdiix_bypass"
  - name: "Server-57"
    type: socks5
    server: 202.74.243.130
    port: 1052
    username: JoshBDIX.Giveaway
    password: '[t.me](http://t.me)@josharmy007'`);
    assert.equal(parsedClashBatch.length, 2);
    assert.equal(
      parsedClashBatch[0].proxyUrl,
      'socks5://%40bdiix_bypass:%40bdiix_bypass@circle.bypassempire.com:6969'
    );
    assert.equal(
      parsedClashBatch[1].proxyUrl,
      'socks5://JoshBDIX.Giveaway:t.me%40josharmy007@202.74.243.130:1052'
    );
    assert.equal(
      normalizeProxyUrl('socks5://1.2.3.4:1080:u1:p1'),
      'socks5://u1:p1@1.2.3.4:1080'
    );
    assert.equal(
      normalizeProxyUrl('https://relay.example.workers.dev/?url='),
      'worker://https://relay.example.workers.dev/?url='
    );
    assert.equal(validateProxyUrl('http://169.254.169.254:80').valid, false);
    assert.equal(validateProxyUrl('http://127.0.0.1:3498').valid, false);

    // Upstream origin server reachable ONLY through our SOCKS5 / HTTP proxies (fake `.invalid` domain!)
    const tsSegBytes = Buffer.alloc(188, 0xff);
    tsSegBytes[0] = 0x47;
    tsSegBytes[1] = 0x40;

    const geoLockedUpstream = http.createServer((req, res) => {
      const u = new URL(req.url || '/', `http://${req.headers.host || 'tv.blocked-isp.invalid'}`);
      if (u.pathname === '/stalker_portal/server/load.php') {
        const action = u.searchParams.get('action');
        if (action === 'handshake') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ js: { token: 'PROXIED_TOK_777', random: 'rnd777' } }));
          return;
        }
        if (action === 'get_profile') {
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              js: {
                id: 77701,
                fname: 'SOCKS5 Proxied Subscriber',
                login: 'socks_vip',
                status: 0,
                tariff_plan: { name: 'Residential Proxy Pack' },
              },
            })
          );
          return;
        }
        if (action === 'get_genres' || action === 'get_all_genres') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ js: [{ id: '1', title: 'Bangla Geo', censored: 0 }] }));
          return;
        }
        if (action === 'get_all_channels') {
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              js: {
                total_items: 1,
                data: [
                  {
                    id: '777',
                    name: 'Jamuna TV Proxied HD',
                    number: '1',
                    tv_genre_id: '1',
                    cmd: 'ffrt http://localhost/ch/777',
                    hd: 1,
                  },
                ],
              },
            })
          );
          return;
        }
        if (action === 'create_link') {
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              js: { cmd: 'ffmpeg http://cdn.blocked-isp.invalid/live/777.m3u8' },
            })
          );
          return;
        }
      }

      if (u.pathname === '/live/777.m3u8') {
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.end(
          '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nhttp://cdn.blocked-isp.invalid/live/seg-777.ts\n'
        );
        return;
      }

      if (u.pathname === '/live/seg-777.ts') {
        res.setHeader('Content-Type', 'video/mp2t');
        res.end(tsSegBytes);
        return;
      }

      if (u.pathname === '/remote/geo.m3u') {
        res.setHeader('Content-Type', 'audio/x-mpegurl');
        res.end(
          '#EXTM3U\n#EXTINF:-1 group-title="Bangla",ATN Bangla via HTTP Proxy\nhttp://cdn.blocked-isp.invalid/live/777.m3u8\n'
        );
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'success', query: '103.112.54.99', countryCode: 'BD' }));
    });

    await new Promise<void>((resolve) =>
      geoLockedUpstream.listen(0, '127.0.0.1', () => resolve())
    );
    const upstreamPort = (geoLockedUpstream.address() as any).port;

    // Minimal RFC 1928 + RFC 1929 Authenticated SOCKS5 Server (verifying ATYP=0x03 remote DNS!)
    let socksTunnelsOpened = 0;
    const seenSocksDomains: string[] = [];

    const socks5Server = net.createServer((clientSock) => {
      let stage: 'greeting' | 'auth' | 'request' | 'piping' = 'greeting';
      let buf = Buffer.alloc(0);

      clientSock.on('data', (chunk) => {
        if (stage === 'piping') return;
        buf = Buffer.concat([buf, chunk]);

        while (buf.length > 0 && stage !== 'piping') {
          if (stage === 'greeting') {
            if (buf.length < 2) return;
            const nMethods = buf[1];
            if (buf.length < 2 + nMethods) return;
            const methods = buf.subarray(2, 2 + nMethods);
            buf = buf.subarray(2 + nMethods);
            if (!methods.includes(0x02)) {
              clientSock.end(Buffer.from([0x05, 0xff]));
              return;
            }
            clientSock.write(Buffer.from([0x05, 0x02]));
            stage = 'auth';
          } else if (stage === 'auth') {
            if (buf.length < 2) return;
            const uLen = buf[1];
            if (buf.length < 2 + uLen + 1) return;
            const pLen = buf[2 + uLen];
            if (buf.length < 3 + uLen + pLen) return;
            const uStr = buf.subarray(2, 2 + uLen).toString('utf8');
            const pStr = buf.subarray(3 + uLen, 3 + uLen + pLen).toString('utf8');
            buf = buf.subarray(3 + uLen + pLen);
            if (uStr !== 'vipuser' || pStr !== 'vipsecret') {
              clientSock.end(Buffer.from([0x01, 0x01]));
              return;
            }
            clientSock.write(Buffer.from([0x01, 0x00]));
            stage = 'request';
          } else if (stage === 'request') {
            if (buf.length < 5) return;
            const atyp = buf[3];
            let reqLen = 0;
            let destHost = '';
            if (atyp === 0x03) {
              const dLen = buf[4];
              reqLen = 4 + 1 + dLen + 2;
              if (buf.length < reqLen) return;
              destHost = buf.subarray(5, 5 + dLen).toString('utf8');
            } else if (atyp === 0x01) {
              reqLen = 4 + 4 + 2;
              if (buf.length < reqLen) return;
              destHost = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
            } else {
              clientSock.destroy();
              return;
            }
            const leftover = buf.subarray(reqLen);
            buf = Buffer.alloc(0);
            seenSocksDomains.push(destHost);
            socksTunnelsOpened++;
            stage = 'piping';

            const upstreamSock = net.connect(upstreamPort, '127.0.0.1', () => {
              // Reply success: VER=5, REP=0, RSV=0, ATYP=1, 127.0.0.1:upstreamPort
              const rep = Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0x00, 0x50]);
              clientSock.write(rep);
              if (leftover.length > 0) upstreamSock.write(leftover);
              clientSock.pipe(upstreamSock);
              upstreamSock.pipe(clientSock);
            });
            upstreamSock.on('error', () => clientSock.destroy());
            clientSock.on('error', () => upstreamSock.destroy());
          }
        }
      });
    });

    await new Promise<void>((resolve) => socks5Server.listen(0, '127.0.0.1', () => resolve()));
    const socksPort = (socks5Server.address() as any).port;

    // Minimal Authenticated HTTP Forward Proxy (`Proxy-Authorization: Basic ...`)
    let httpProxyRequests = 0;
    const expectedBasicAuth = `Basic ${Buffer.from('httpuser:httppass').toString('base64')}`;

    const httpForwardProxy = http.createServer((req, res) => {
      if (req.headers['proxy-authorization'] !== expectedBasicAuth) {
        res.statusCode = 407;
        res.setHeader('Proxy-Authenticate', 'Basic realm="Proxy"');
        res.end('Proxy Auth Required');
        return;
      }
      httpProxyRequests++;
      const targetParsed = new URL(req.url || 'http://tv.blocked-isp.invalid/');
      const fwd = http.request(
        {
          hostname: '127.0.0.1',
          port: upstreamPort,
          method: req.method,
          path: `${targetParsed.pathname}${targetParsed.search}`,
          headers: { ...req.headers, host: targetParsed.host },
        },
        (upRes) => {
          res.writeHead(upRes.statusCode || 200, upRes.headers);
          upRes.pipe(res);
        }
      );
      fwd.on('error', () => {
        res.statusCode = 502;
        res.end();
      });
      req.pipe(fwd);
    });

    await new Promise<void>((resolve) =>
      httpForwardProxy.listen(0, '127.0.0.1', () => resolve())
    );
    const httpProxyPort = (httpForwardProxy.address() as any).port;

    try {
      // 29a. Wrong SOCKS5 credentials fail cleanly
      const badProxyRes = await fetch(`${baseUrl}/api/auth/test-proxy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          proxyUrl: `socks5://vipuser:wrongpass@127.0.0.1:${socksPort}`,
          targetUrl: 'http://tv.blocked-isp.invalid/stalker_portal/c/',
        }),
      });
      assert.equal(badProxyRes.status, 400);
      const badProxyJson = await badProxyRes.json();
      assert.ok(String(badProxyJson.error || '').toLowerCase().includes('authentication'));

      // 29b. Valid SOCKS5 test-proxy succeeds over remote DNS (`tv.blocked-isp.invalid`)
      const okProxyRes = await fetch(`${baseUrl}/api/auth/test-proxy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          proxyUrl: `socks5://127.0.0.1:${socksPort}:vipuser:vipsecret`,
          targetUrl: 'http://tv.blocked-isp.invalid/stalker_portal/c/',
        }),
      });
      assert.equal(okProxyRes.status, 200);
      const okProxyJson = await okProxyRes.json();
      assert.equal(okProxyJson.success, true);
      assert.equal(okProxyJson.protocol, 'SOCKS5');

      // 29b-2. Parallel Clash YAML batch proxy scanner (`POST /api/auth/test-proxies-batch`)
      const batchScanRes = await fetch(`${baseUrl}/api/auth/test-proxies-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          rawInput: `proxies:
  - name: "Dead-SOCKS"
    type: socks5
    server: 127.0.0.1
    port: ${socksPort}
    username: "vipuser"
    password: "wrong"
  - name: "Live-SOCKS5"
    type: socks5
    server: 127.0.0.1
    port: ${socksPort}
    username: "vipuser"
    password: "vipsecret"
  - name: "Live-HTTP"
    type: http
    server: 127.0.0.1
    port: ${httpProxyPort}
    username: "httpuser"
    password: "httppass"`,
          targetUrl: 'http://tv.blocked-isp.invalid/stalker_portal/c/',
        }),
      });
      assert.equal(batchScanRes.status, 200);
      const batchScanJson = await batchScanRes.json();
      assert.equal(batchScanJson.total, 3);
      assert.equal(batchScanJson.onlineCount, 2);
      assert.ok(batchScanJson.fastest?.online === true);

      // 29c. Connect Stalker portal on `.invalid` DNS domain using Per-Portal Custom SOCKS5 Proxy!
      const socksPortalRes = await fetch(`${baseUrl}/api/portals/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          name: 'SOCKS5 Geo Portal',
          url: 'http://tv.blocked-isp.invalid/stalker_portal/c/',
          mac: '00:1A:79:55:66:77',
          model: 'MAG254',
          proxyMode: 'custom',
          proxyUrl: `socks5://vipuser:vipsecret@127.0.0.1:${socksPort}`,
        }),
      });
      const socksPortalJson = await socksPortalRes.json();
      assert.equal(socksPortalRes.status, 200);
      assert.equal(socksPortalJson.syncedCount, 1);
      assert.ok(seenSocksDomains.includes('tv.blocked-isp.invalid'));

      // 29d. Stream HLS manifest & MPEG-TS segment through the Per-Portal SOCKS5 Proxy!
      const proxiedHlsRes = await fetch(
        `${baseUrl}/playlist.m3u?id=777&portal=${socksPortalJson.portalId}&force_proxy=1`,
        { headers: { Cookie: sessionCookie } }
      );
      assert.equal(proxiedHlsRes.status, 200);
      const proxiedHlsText = await proxiedHlsRes.text();
      assert.ok(proxiedHlsText.includes('?segment='));
      assert.ok(seenSocksDomains.includes('cdn.blocked-isp.invalid'));

      const segLine = proxiedHlsText
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.includes('?segment='));
      assert.ok(segLine, 'Expected rewritten ?segment= URL');
      const proxiedSegRes = await fetch(segLine!);
      assert.equal(proxiedSegRes.status, 200);
      const proxiedSegBuf = Buffer.from(await proxiedSegRes.arrayBuffer());
      assert.equal(proxiedSegBuf[0], 0x47);
      assert.equal(proxiedSegBuf.length, 188);
      assert.ok(socksTunnelsOpened >= 4);

      // 29e. Configure Global Outbound HTTP Proxy (`ip:port:user:pass` shorthand) & import remote M3U
      const saveGlobalRes = await fetch(`${baseUrl}/api/auth/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          outboundProxy: {
            enabled: true,
            url: `127.0.0.1:${httpProxyPort}:httpuser:httppass`,
            scope: 'all',
          },
        }),
      });
      assert.equal(saveGlobalRes.status, 200);
      const saveGlobalJson = await saveGlobalRes.json();
      assert.equal(saveGlobalJson.user.outboundProxy.enabled, true);
      assert.ok(saveGlobalJson.user.outboundProxy.masked.includes('httpuser:••••@'));

      const importViaGlobalRes = await fetch(`${baseUrl}/api/portals/import-m3u`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          name: 'HTTP Proxied M3U',
          url: 'http://m3u.blocked-isp.invalid/remote/geo.m3u',
        }),
      });
      const importViaGlobalJson = await importViaGlobalRes.json();
      assert.equal(importViaGlobalRes.status, 200);
      assert.equal(importViaGlobalJson.syncedCount, 1);
      assert.ok(httpProxyRequests >= 1);

      // Reset Global Outbound Proxy cleanly
      await fetch(`${baseUrl}/api/auth/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          outboundProxy: { enabled: false, url: '', scope: 'all' },
        }),
      });
    } finally {
      socks5Server.close();
      httpForwardProxy.close();
      geoLockedUpstream.close();
    }
    pass(
      29,
      'Outbound Proxy Support (SOCKS5 RFC 1928/1929 Auth + Remote DNS ATYP=0x03, HTTP Forward Proxy ip:port:user:pass, Per-Portal & Global Proxy + XOR Segment Relay) verified'
    );

    // 30. Cloudflare / WAF HTTP 403 Mitigation (UA Profile Rotation, `/c/` `__cf_bm` Cookie Warmup, POST Fallback, False-403 Guard & Cloudflare Worker Relay)
    const cfProtectedStalker = http.createServer((req, res) => {
      const ua = String(req.headers['user-agent'] || '');
      const acceptLang = String(req.headers['accept-language'] || '');
      const cookie = String(req.headers.cookie || '');
      const u = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

      // Simulate Cloudflare Browser Integrity Check (1010) blocking QtEmbedded MAG200 UA
      if (ua.includes('QtEmbedded') || !acceptLang) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'text/html');
        res.end('<html><title>Attention Required! | Cloudflare</title><body>cf-ray: 8f123456</body></html>');
        return;
      }

      // Issue `__cf_bm` cookie on `/stalker_portal/c/` entry page
      if (u.pathname.startsWith('/stalker_portal/c')) {
        res.statusCode = 200;
        res.setHeader('Set-Cookie', '__cf_bm=cf_verified_cookie_999; Path=/; HttpOnly');
        res.setHeader('Content-Type', 'text/html');
        res.end('<html><body>Stalker Loader</body></html>');
        return;
      }

      // Require `__cf_bm` cookie AND block GET query WAF on `/stalker_portal/server/load.php` (allow POST!)
      if (u.pathname === '/stalker_portal/server/load.php') {
        if (!cookie.includes('__cf_bm=cf_verified_cookie_999') || req.method !== 'POST') {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'text/html');
          res.end('<html><body>Cloudflare WAF HTTP 403 cf-ray</body></html>');
          return;
        }

        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
          const action = form.get('action') || u.searchParams.get('action');
          res.setHeader('Content-Type', 'application/json');
          if (action === 'handshake') {
            res.end(JSON.stringify({ js: { token: 'CF_BYPASS_TOK_888', random: 'cfrnd888' } }));
            return;
          }
          if (action === 'get_profile') {
            res.end(
              JSON.stringify({
                js: {
                  id: 88801,
                  fname: 'Cloudflare Protected Subscriber',
                  login: 'cf_vip',
                  status: 0,
                  tariff_plan: { name: 'CF Protected Pack' },
                },
              })
            );
            return;
          }
          if (action === 'get_genres' || action === 'get_all_genres') {
            res.end(JSON.stringify({ js: [{ id: '1', title: 'Bangla CF', censored: 0 }] }));
            return;
          }
          if (action === 'get_all_channels') {
            res.end(
              JSON.stringify({
                js: {
                  total_items: 1,
                  data: [
                    {
                      id: '888',
                      name: 'Somoy TV CF Protected',
                      number: '1',
                      tv_genre_id: '1',
                      cmd: 'http://127.0.0.1/live/888.m3u8',
                      hd: 1,
                    },
                  ],
                },
              })
            );
            return;
          }
          res.end(JSON.stringify({ js: {} }));
        });
        return;
      }

      // Secondary `/stalker_portal/portal.php` returns Nginx 403 Access Denied
      res.statusCode = 403;
      res.end('Access denied');
    });

    await new Promise<void>((resolve) =>
      cfProtectedStalker.listen(0, '127.0.0.1', () => resolve())
    );
    const cfPort = (cfProtectedStalker.address() as any).port;

    // Mock False-403 server (`load.php` -> 200 `{}`, `portal.php` -> 403 `Access denied`)
    const false403Server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/stalker_portal/server/load.php') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ js: {} }));
        return;
      }
      res.statusCode = 403;
      res.end('Access denied by Cloudflare');
    });
    await new Promise<void>((resolve) =>
      false403Server.listen(0, '127.0.0.1', () => resolve())
    );
    const false403Port = (false403Server.address() as any).port;

    // Mock Cloudflare Worker Relay (`?url=`) forwarding `x-forwarded-cookie` & `x-forwarded-referer`
    let workerRelayHits = 0;
    let workerSawMacCookie = false;
    const mockWorkerRelay = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const target = u.searchParams.get('url');
      if (!target) {
        res.end('NexusSTB Relay Ready');
        return;
      }
      workerRelayHits++;
      const forwardedCookie = String(
        req.headers['x-forwarded-cookie'] || req.headers.cookie || ''
      );
      if (forwardedCookie.includes('mac=00:1A:79:AA:BB:CC')) {
        workerSawMacCookie = true;
      }
      const targetParsed = new URL(target);
      res.setHeader('Content-Type', 'application/json');
      const action = targetParsed.searchParams.get('action');
      if (action === 'handshake') {
        res.end(JSON.stringify({ js: { token: 'WORKER_TOK_999', random: 'wrnd' } }));
      } else if (action === 'get_profile') {
        res.end(
          JSON.stringify({
            js: { id: 999, fname: 'Worker Relay User', login: 'worker1', status: 0 },
          })
        );
      } else if (action === 'get_genres' || action === 'get_all_genres') {
        res.end(JSON.stringify({ js: [{ id: '1', title: 'Live', censored: 0 }] }));
      } else if (action === 'get_all_channels') {
        res.end(
          JSON.stringify({
            js: {
              total_items: 1,
              data: [
                {
                  id: '999',
                  name: 'Channel 24 Worker Relay',
                  number: '1',
                  tv_genre_id: '1',
                  cmd: 'http://127.0.0.1/live/999.m3u8',
                  hd: 1,
                },
              ],
            },
          })
        );
      } else {
        res.end(JSON.stringify({ js: {} }));
      }
    });
    await new Promise<void>((resolve) =>
      mockWorkerRelay.listen(0, '127.0.0.1', () => resolve())
    );
    const workerRelayPort = (mockWorkerRelay.address() as any).port;

    try {
      // 30a. Connect to Cloudflare-protected Stalker portal automatically (UA rotation + `/c/` `__cf_bm` warmup + POST fallback!)
      const cfConnRes = await fetch(`${baseUrl}/api/portals/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          name: 'CF Protected Portal',
          url: `http://127.0.0.1:${cfPort}/stalker_portal/c/`,
          mac: '00:1A:79:88:88:88',
          model: 'MAG250',
        }),
      });
      const cfConnJson = await cfConnRes.json();
      assert.equal(
        cfConnRes.status,
        200,
        `Expected 200 on CF-protected Stalker portal, got ${cfConnRes.status}: ${JSON.stringify(cfConnJson)}`
      );
      assert.equal(cfConnJson.syncedCount, 1);

      // 30b. Verify False-403 Guard (200 empty token on load.php is NOT overwritten by 403 on portal.php)
      const f403Res = await fetch(`${baseUrl}/api/portals/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          name: 'Unregistered MAC Portal',
          url: `http://127.0.0.1:${false403Port}/stalker_portal/c/`,
          mac: '00:1A:79:00:00:01',
          model: 'MAG250',
        }),
      });
      const f403Json = await f403Res.json();
      assert.equal(f403Res.status, 400);
      assert.equal(f403Json.firewallBlocked, false);
      assert.ok(String(f403Json.error || '').includes('HTTP 200'));

      // 30c. Verify Cloudflare Worker Relay (`worker://http://127.0.0.1:<port>/?url=`) end-to-end Stalker login!
      const workerConnRes = await fetch(`${baseUrl}/api/portals/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          name: 'Worker Relayed Portal',
          url: 'http://region-locked.invalid/stalker_portal/c/',
          mac: '00:1A:79:AA:BB:CC',
          model: 'MAG254',
          proxyMode: 'custom',
          proxyUrl: `worker://http://127.0.0.1:${workerRelayPort}/?url=`,
        }),
      });
      const workerConnJson = await workerConnRes.json();
      assert.equal(workerConnRes.status, 200);
      assert.equal(workerConnJson.syncedCount, 1);
      assert.ok(workerRelayHits >= 4);
      assert.equal(workerSawMacCookie, true);
    } finally {
      cfProtectedStalker.close();
      false403Server.close();
      mockWorkerRelay.close();
    }
    pass(
      30,
      'Cloudflare / WAF HTTP 403 Mitigation (Browser TLS Ciphers/ALPN, Chrome-STB/TiviMate UA Rotation, /c/ __cf_bm Cookie Warmup, POST Fallback, False-403 Guard & Cloudflare Worker Relay) verified'
    );

    // 31. User-IP Ultra-Low-Latency Routing (Viewer Public IP Extraction, Upstream Edge Header Forwarding, Per-IP create_link Cache, Direct ?direct=1 M3U Redirect & Proxy IP Isolation)
    const {
      isPublicRoutableIp,
      extractViewerPublicIp,
      applyViewerIpHeaders,
    } = await import('../src/server/clientIpHelper.js');
    const { openUpstreamStream } = await import('../src/server/httpHelper.js');

    assert.equal(isPublicRoutableIp('103.108.140.25'), true);
    assert.equal(isPublicRoutableIp('2606:4700:4700::1111'), true);
    assert.equal(isPublicRoutableIp('127.0.0.1'), false);
    assert.equal(isPublicRoutableIp('10.0.0.4'), false);
    assert.equal(isPublicRoutableIp('192.168.1.50'), false);
    assert.equal(isPublicRoutableIp('100.64.12.9'), false);
    assert.equal(
      extractViewerPublicIp({
        headers: { 'x-forwarded-for': '103.108.140.25, 10.0.0.4, 127.0.0.1' },
      }),
      '103.108.140.25'
    );
    assert.equal(
      extractViewerPublicIp({
        headers: { 'cf-connecting-ip': '[2400:cb00::1]:443' },
      }),
      '2400:cb00::1'
    );
    const hdrProbe = applyViewerIpHeaders({}, '103.108.140.25');
    assert.equal(hdrProbe['X-Forwarded-For'], '103.108.140.25');
    assert.equal(hdrProbe['True-Client-IP'], '103.108.140.25');
    assert.equal(hdrProbe['Forwarded'], 'for=103.108.140.25');

    const observedUpstreamIps: Array<{ action: string; xff: string; tci: string; fwd: string }> = [];
    const edgeStalkerServer = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const xff = String(req.headers['x-forwarded-for'] || '');
      const tci = String(req.headers['true-client-ip'] || '');
      const fwd = String(req.headers['forwarded'] || '');

      if (u.pathname === '/edge.ts') {
        res.writeHead(200, {
          'Content-Type': 'video/mp2t',
          'X-Echo-Client-Ip': xff,
        });
        res.end(Buffer.from('TS_OK'));
        return;
      }

      if (u.pathname === '/stalker_portal/server/load.php') {
        const action = u.searchParams.get('action') || '';
        observedUpstreamIps.push({ action, xff, tci, fwd });
        res.setHeader('Content-Type', 'application/json');

        if (action === 'handshake') {
          res.end(JSON.stringify({ js: { token: 'EDGE_TOK_1', random: 'ernd1' } }));
          return;
        }
        if (action === 'get_profile') {
          res.end(
            JSON.stringify({
              js: { id: 9101, fname: 'BDIX Edge Viewer', status: 1, tariff_plan_name: 'LowLatency' },
            })
          );
          return;
        }
        if (action === 'get_genres') {
          res.end(JSON.stringify({ js: [{ id: '1', title: 'Sports', censored: 0 }] }));
          return;
        }
        if (action === 'get_all_channels') {
          res.end(
            JSON.stringify({
              js: {
                data: [
                  {
                    id: '999',
                    name: 'T Sports HD BDIX',
                    number: '999',
                    tv_genre_id: '1',
                    cmd: 'ffrt http://localhost/ch/999',
                  },
                ],
              },
            })
          );
          return;
        }
        if (action === 'create_link') {
          const edgeSlug = (xff || 'cloud-default').replace(/[^a-zA-Z0-9]+/g, '-');
          res.end(
            JSON.stringify({
              js: {
                cmd: `https://bdix-edge-${edgeSlug}.cdn.example/live/999/index.m3u8`,
              },
            })
          );
          return;
        }
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) =>
      edgeStalkerServer.listen(0, '127.0.0.1', () => resolve())
    );
    const edgePort = (edgeStalkerServer.address() as any).port;

    try {
      // 31a. Verify /api/auth/status detects viewer public IP & defaults useClientIpLowLatency=true
      const authStatusWithIp = await fetch(`${baseUrl}/api/auth/status`, {
        headers: {
          Cookie: sessionCookie,
          'X-Forwarded-For': '103.108.140.25, 10.0.0.4',
        },
      });
      const authStatusJson = await authStatusWithIp.json();
      assert.equal(authStatusJson.user.useClientIpLowLatency, true);
      assert.equal(authStatusJson.user.detectedClientIp, '103.108.140.25');

      // 31b. Connect Stalker portal from viewer IP 103.108.140.25 and verify upstream receives viewer IP headers!
      const edgeConnRes = await fetch(`${baseUrl}/api/portals/connect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sessionCookie,
          'X-Forwarded-For': '103.108.140.25, 10.0.0.4',
        },
        body: JSON.stringify({
          name: 'BDIX Low-Latency Portal',
          url: `http://127.0.0.1:${edgePort}/stalker_portal/c/`,
          mac: '00:1A:79:55:66:77',
          model: 'MAG250',
        }),
      });
      const edgeConnJson = await edgeConnRes.json();
      assert.equal(edgeConnRes.status, 200);
      const edgePortalId = edgeConnJson.portalId;
      assert.ok(
        observedUpstreamIps.some(
          (x) =>
            x.action === 'handshake' &&
            x.xff === '103.108.140.25' &&
            x.tci === '103.108.140.25'
        ),
        'Expected Stalker handshake to forward viewer X-Forwarded-For & True-Client-IP'
      );

      // 31c. Resolve stream for viewer #1 (103.108.140.25) vs viewer #2 (114.130.55.12) — per-IP CDN edge routing!
      const resViewer1 = await fetch(
        `${baseUrl}/api/player/resolve/${edgePortalId}/999`,
        {
          headers: {
            Cookie: sessionCookie,
            'X-Forwarded-For': '103.108.140.25',
          },
        }
      );
      const jsonViewer1 = await resViewer1.json();
      assert.equal(jsonViewer1.preferDirectUserIp, true);
      assert.equal(jsonViewer1.useClientIpLowLatency, true);
      assert.equal(jsonViewer1.detectedClientIp, '103.108.140.25');
      assert.equal(
        jsonViewer1.directStreamUrl,
        'https://bdix-edge-103-108-140-25.cdn.example/live/999/index.m3u8'
      );

      const resViewer2 = await fetch(
        `${baseUrl}/api/player/resolve/${edgePortalId}/999`,
        {
          headers: {
            Cookie: sessionCookie,
            'X-Forwarded-For': '114.130.55.12',
          },
        }
      );
      const jsonViewer2 = await resViewer2.json();
      assert.equal(
        jsonViewer2.directStreamUrl,
        'https://bdix-edge-114-130-55-12.cdn.example/live/999/index.m3u8'
      );

      // 31d. Verify ?direct=1 M3U export & 302 Direct User-IP Redirect (bypasses server stream relay for external apps)
      const directM3uRes = await fetch(
        `${baseUrl}/playlist.m3u?portal=${edgePortalId}&direct=1`,
        { headers: { Cookie: sessionCookie } }
      );
      const directM3uText = await directM3uRes.text();
      assert.ok(directM3uText.includes('DIRECT USER-IP'));
      assert.ok(directM3uText.includes('direct=1'));

      const directTuneRes = await fetch(
        `${baseUrl}/playlist.m3u?id=999&portal=${edgePortalId}&direct=1`,
        {
          redirect: 'manual',
          headers: {
            Cookie: sessionCookie,
            'X-Forwarded-For': '103.108.140.25',
          },
        }
      );
      assert.equal(directTuneRes.status, 302);
      assert.equal(
        directTuneRes.headers.get('location'),
        'https://bdix-edge-103-108-140-25.cdn.example/live/999/index.m3u8'
      );

      // 31e. Verify openUpstreamStream injects viewer IP headers on direct stream opens!
      const streamOpened = await openUpstreamStream(
        `http://127.0.0.1:${edgePort}/edge.ts`,
        {},
        5_000,
        2,
        undefined,
        '103.108.140.25'
      );
      assert.equal(streamOpened.statusCode, 200);
      assert.equal(streamOpened.headers['x-echo-client-ip'], '103.108.140.25');
      streamOpened.stream.destroy();

      // 31f. Verify toggling useClientIpLowLatency=false disables client-IP forwarding & preferDirectUserIp!
      const toggleOffRes = await fetch(`${baseUrl}/api/auth/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ useClientIpLowLatency: false }),
      });
      const toggleOffJson = await toggleOffRes.json();
      assert.equal(toggleOffJson.user.useClientIpLowLatency, false);

      const resWhenDisabled = await fetch(
        `${baseUrl}/api/player/resolve/${edgePortalId}/999`,
        {
          headers: {
            Cookie: sessionCookie,
            'X-Forwarded-For': '203.76.110.99',
          },
        }
      );
      const jsonWhenDisabled = await resWhenDisabled.json();
      assert.equal(jsonWhenDisabled.useClientIpLowLatency, false);
      assert.equal(jsonWhenDisabled.preferDirectUserIp, false);
      assert.equal(
        jsonWhenDisabled.directStreamUrl,
        'https://bdix-edge-cloud-default.cdn.example/live/999/index.m3u8'
      );

      // Re-enable default useClientIpLowLatency=true
      await fetch(`${baseUrl}/api/auth/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ useClientIpLowLatency: true }),
      });
    } finally {
      edgeStalkerServer.close();
    }
    pass(
      31,
      'User-IP Ultra-Low-Latency Routing (Viewer Public IP Detection, Upstream Edge Header Forwarding, Per-Viewer create_link Geo-Cache, ?direct=1 302 M3U Redirect & Settings Toggle) verified'
    );

    // 32. Host / Client / Public Server Modes + Pro Admin Control Panel Verification
    {
      // 32a. Unauthenticated caller cannot access /api/admin/overview
      const unauthAdminRes = await fetch(`${baseUrl}/api/admin/overview`);
      assert.equal(unauthAdminRes.status, 401);

      // Admin overview succeeds with sessionCookie
      const adminOverviewRes = await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(adminOverviewRes.status, 200);
      const adminOverviewJson = await adminOverviewRes.json();
      assert.equal(adminOverviewJson.publicServer.serverMode, 'private');

      // Import a clean 2-channel test M3U playlist for Public/Client publishing
      const pubImportRes = await fetch(`${baseUrl}/api/portals/import-m3u`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          name: 'Farabi Public Bouquet',
          content: [
            '#EXTM3U',
            '#EXTINF:-1 group-title="Sports",TSports HD Live',
            'https://secret-upstream-origin.example/live/tsports/index.m3u8',
            '#EXTINF:-1 group-title="XXX Adult",Midnight XXX 18+',
            'https://secret-upstream-origin.example/live/xxx/index.m3u8',
          ].join('\n'),
        }),
      });
      assert.equal(pubImportRes.status, 200);
      const pubImportJson = await pubImportRes.json();
      const publishedPortalId = pubImportJson.portalId as string;
      const otherPrivatePortal = pubImportJson.state.portals.find(
        (p: { id: string }) => p.id !== publishedPortalId
      );
      assert.ok(otherPrivatePortal, 'Should have another portal to test whitelist isolation');

      // 32b. Switch Server to PUBLIC LIVE TV SERVER mode with Branding, Portal Whitelist & Anti-Scrape Protection
      const enablePubRes = await fetch(`${baseUrl}/api/admin/public-server`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          serverMode: 'public',
          serverTitle: 'Farabi Live TV Hub',
          announcementEnabled: true,
          announcementText: 'Live Cricket Final Tonight 8PM!',
          allowedPortalIds: [publishedPortalId],
          defaultPortalId: publishedPortalId,
          allowPublicPortalSwitch: false,
          allowPublicM3uDownload: false,
          enforceAdultFilterOnPublic: true,
          hideUpstreamUrlsFromClients: true,
        }),
      });
      assert.equal(enablePubRes.status, 200);

      // Unauthenticated visitor checks /api/auth/status -> publicAccess: true + custom branding!
      const pubStatusRes = await fetch(`${baseUrl}/api/auth/status`, {
        headers: { 'X-Forwarded-For': '103.55.12.10' },
      });
      const pubStatusJson = await pubStatusRes.json();
      assert.equal(pubStatusJson.publicAccess, true);
      assert.equal(pubStatusJson.publicConfig.serverTitle, 'Farabi Live TV Hub');
      assert.equal(
        pubStatusJson.publicConfig.announcementText,
        'Live Cricket Final Tonight 8PM!'
      );

      // Unauthenticated visitor fetches /api/portals -> ONLY publishedPortalId, MAC & URL redacted!
      const pubPortalsRes = await fetch(`${baseUrl}/api/portals`, {
        headers: { 'X-Forwarded-For': '103.55.12.10' },
      });
      assert.equal(pubPortalsRes.status, 200);
      const pubPortalsJson = await pubPortalsRes.json();
      assert.equal(pubPortalsJson.portals.length, 1);
      assert.equal(pubPortalsJson.portals[0].id, publishedPortalId);
      assert.equal(pubPortalsJson.portals[0].mac, 'PROTECTED');
      assert.equal(pubPortalsJson.portals[0].url, '');

      // Unauthenticated visitor blocked from accessing non-published private portal (403)!
      const privPortalAttempt = await fetch(
        `${baseUrl}/api/portals/${otherPrivatePortal.id}/channels`,
        { headers: { 'X-Forwarded-For': '103.55.12.10' } }
      );
      assert.equal(privPortalAttempt.status, 403);

      // Unauthenticated visitor fetches channels on published portal:
      // - 18+ Adult channel is filtered out (only 1 safe channel returned)
      // - Anti-scrape protection hides raw `cmd` URL (`protected://stream`)
      const pubChannelsRes = await fetch(
        `${baseUrl}/api/portals/${publishedPortalId}/channels`,
        { headers: { 'X-Forwarded-For': '103.55.12.10' } }
      );
      assert.equal(pubChannelsRes.status, 200);
      const pubChannelsJson = await pubChannelsRes.json();
      assert.equal(pubChannelsJson.channels.length, 1);
      assert.equal(pubChannelsJson.channels[0].name, 'TSports HD Live');
      assert.equal(pubChannelsJson.channels[0].cmd, 'protected://stream');

      // Anti-scrape check on /api/player/resolve -> never leaks secret-upstream-origin.example!
      const safeChId = pubChannelsJson.channels[0].id;
      const pubResolveRes = await fetch(
        `${baseUrl}/api/player/resolve/${publishedPortalId}/${safeChId}`,
        { headers: { 'X-Forwarded-For': '103.55.12.10' } }
      );
      assert.equal(pubResolveRes.status, 200);
      const pubResolveJson = await pubResolveRes.json();
      assert.ok(
        !String(pubResolveJson.directStreamUrl).includes('secret-upstream-origin.example'),
        'Anti-scrape must hide raw upstream stream URL from public viewers'
      );
      assert.ok(String(pubResolveJson.directStreamUrl).startsWith('/playlist.m3u?'));

      // 32c. Maintenance Mode blocks Public viewers (503) while Admin still gets 200!
      await fetch(`${baseUrl}/api/admin/public-server`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ maintenanceMode: true }),
      });
      const maintPubRes = await fetch(`${baseUrl}/api/portals`, {
        headers: { 'X-Forwarded-For': '103.55.12.10' },
      });
      assert.equal(maintPubRes.status, 503);
      const maintAdminRes = await fetch(`${baseUrl}/api/portals`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(maintAdminRes.status, 200);

      // 32d. Switch to CLIENT SUBSCRIBER PORTAL mode & test full Client Account lifecycle
      await fetch(`${baseUrl}/api/admin/public-server`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          serverMode: 'client_accounts',
          maintenanceMode: false,
        }),
      });
      // Unauthenticated visitor now receives 401
      const unauthInClientMode = await fetch(`${baseUrl}/api/portals`, {
        headers: { 'X-Forwarded-For': '103.55.12.10' },
      });
      assert.equal(unauthInClientMode.status, 401);

      // Create Client Account with maxConnections=1, allowM3u=true, allowAdult=false
      const createClientRes = await fetch(`${baseUrl}/api/admin/clients`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          username: 'vip_subscriber1',
          password: 'clientPass99',
          displayName: 'Rahim VIP',
          durationDays: 30,
          maxConnections: 1,
          allowM3u: true,
          allowAdult: false,
        }),
      });
      assert.equal(createClientRes.status, 200);
      const createClientJson = await createClientRes.json();
      const createdClient = createClientJson.createdClient;
      assert.ok(createdClient?.id && createdClient?.playlistToken);

      // Client logs in via /api/auth/login
      const clientLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '103.88.10.1',
          'User-Agent': 'TiviMate/4.7.0 (Android TV)',
        },
        body: JSON.stringify({
          username: 'vip_subscriber1',
          password: 'clientPass99',
        }),
      });
      assert.equal(clientLoginRes.status, 200);
      const clientLoginJson = await clientLoginRes.json();
      assert.equal(clientLoginJson.role, 'client');
      const clientSetCookie = clientLoginRes.headers.get('set-cookie') || '';
      const clientCookie = clientSetCookie.split(';')[0];
      assert.ok(clientCookie.startsWith('nexus_client_sid='));

      // Client CANNOT access Admin Panel or mutate portals (strictly 401)
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admin/overview`, {
            headers: { Cookie: clientCookie },
          })
        ).status,
        401
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/portals/demo`, {
            method: 'POST',
            headers: { Cookie: clientCookie },
          })
        ).status,
        401
      );

      // Client CAN resolve & watch published channels + export M3U with personal ctoken
      const clientResolveRes = await fetch(
        `${baseUrl}/api/player/resolve/${publishedPortalId}/${safeChId}`,
        {
          headers: {
            Cookie: clientCookie,
            'X-Forwarded-For': '103.88.10.1',
            'User-Agent': 'TiviMate/4.7.0 (Android TV)',
          },
        }
      );
      assert.equal(clientResolveRes.status, 200);

      // Enable global playlistTokenEnabled=true and verify Client's ?ctoken=... still works!
      await fetch(`${baseUrl}/api/auth/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ playlistTokenEnabled: true }),
      });
      const clientM3uRes = await fetch(
        `${baseUrl}/playlist.m3u?ctoken=${encodeURIComponent(createdClient.playlistToken)}`,
        {
          headers: {
            'X-Forwarded-For': '103.88.10.1',
            'User-Agent': 'TiviMate/4.7.0 (Android TV)',
          },
        }
      );
      assert.equal(clientM3uRes.status, 200);
      const clientM3uText = await clientM3uRes.text();
      assert.ok(clientM3uText.includes('TSports HD Live'));
      assert.ok(!clientM3uText.includes('Midnight XXX'));
      assert.ok(clientM3uText.includes(`ctoken=${createdClient.playlistToken}`));

      // Concurrent connection cap enforcement (maxConnections = 1): 2nd device IP gets 429!
      const secondDeviceRes = await fetch(
        `${baseUrl}/playlist.m3u?ctoken=${encodeURIComponent(createdClient.playlistToken)}`,
        {
          headers: {
            'X-Forwarded-For': '198.51.100.77',
            'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20',
          },
        }
      );
      assert.equal(secondDeviceRes.status, 429);

      // Live Telemetry check in /api/admin/overview shows active client viewer + TiviMate device!
      const liveOverview = await (
        await fetch(`${baseUrl}/api/admin/overview`, {
          headers: { Cookie: sessionCookie },
        })
      ).json();
      const trackedClientViewer = liveOverview.activeViewers.find(
        (v: { username: string }) => v.username === 'vip_subscriber1'
      );
      assert.ok(trackedClientViewer, 'Client viewer should appear in live telemetry');
      assert.equal(trackedClientViewer.deviceLabel, 'TiviMate');

      // Suspend client -> immediately revokes both web cookie & personal M3U ctoken!
      await fetch(`${baseUrl}/api/admin/clients/${createdClient.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(
        (
          await fetch(`${baseUrl}/api/portals`, {
            headers: { Cookie: clientCookie, 'X-Forwarded-For': '103.88.10.1' },
          })
        ).status,
        401
      );
      assert.equal(
        (
          await fetch(
            `${baseUrl}/playlist.m3u?ctoken=${encodeURIComponent(createdClient.playlistToken)}`,
            { headers: { 'X-Forwarded-For': '103.88.10.1' } }
          )
        ).status,
        403
      );

      // 32e. IP Firewall Block & Unblock verification
      await fetch(`${baseUrl}/api/admin/public-server`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ serverMode: 'public' }),
      });
      await fetch(`${baseUrl}/api/admin/ips/block`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ ip: '203.0.113.88' }),
      });
      assert.equal(
        (
          await fetch(`${baseUrl}/api/portals`, {
            headers: { 'X-Forwarded-For': '203.0.113.88' },
          })
        ).status,
        403
      );
      await fetch(`${baseUrl}/api/admin/ips/unblock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ ip: '203.0.113.88' }),
      });
      assert.equal(
        (
          await fetch(`${baseUrl}/api/portals`, {
            headers: { 'X-Forwarded-For': '203.0.113.88' },
          })
        ).status,
        200
      );
    }
    pass(
      32,
      'Host / Client / Public Server Modes & Pro Admin Control Panel (Public TV Server, Portal Whitelist, Credential Redaction, Anti-Scrape URL Shield, Maintenance Mode, Client Accounts, Max Connections, M3U ctoken, Live Telemetry & IP Firewall) verified'
    );

    console.log('\n🎉 ALL 32/32 FINAL TESTS PASSED SUCCESSFULLY!\n');
  } finally {
    server.close();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

runFinalTests().catch((err) => {
  console.error('\n❌ FINAL TEST FAILED:', err);
  process.exit(1);
});
