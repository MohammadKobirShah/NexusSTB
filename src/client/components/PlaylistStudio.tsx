import React, { useMemo, useState } from 'react';
import {
  ListVideo,
  Copy,
  Check,
  Download,
  RefreshCw,
  Shield,
  ShieldCheck,
  LockOpen,
  Languages,
  KeyRound,
  Lock,
  Clock,
  Cloud,
  Upload,
  HeartPulse,
  Globe,
  Activity,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import { saveBrowserVault, getLastVaultSyncTime } from '../vaultStorage';
import type {
  BatchProxyScanResponse,
  ChannelStore,
  OutboundProxyScope,
  PortalConfig,
  PortalsState,
  ProxyTestResult,
  SupportedPriorityLang,
  UserState,
} from '../types';

interface PlaylistStudioProps {
  portalsState: PortalsState;
  activePortal: PortalConfig | null;
  channelStore: ChannelStore | null;
  user: UserState;
  onUserUpdated: (user: UserState) => void;
  onStateUpdated: (state: PortalsState) => void;
  onClickAdultFilter: () => void;
  showToast: (type: 'success' | 'error', msg: string) => void;
}

export const PlaylistStudio: React.FC<PlaylistStudioProps> = ({
  portalsState,
  activePortal,
  channelStore,
  user,
  onUserUpdated,
  onStateUpdated,
  onClickAdultFilter,
  showToast,
}) => {
  const [endpointStyle, setEndpointStyle] = useState<'m3u' | 'kodi' | 'php'>('m3u');
  const [filterGenre, setFilterGenre] = useState('');
  const [onlyFavs, setOnlyFavs] = useState(false);
  const [directExport, setDirectExport] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Global Outbound Proxy State
  const [proxyUrlInput, setProxyUrlInput] = useState(user.outboundProxy?.url || '');
  const [proxyScope, setProxyScope] = useState<OutboundProxyScope>(
    user.outboundProxy?.scope || 'all'
  );
  const [savingProxy, setSavingProxy] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<ProxyTestResult | null>(null);
  const [showBatchScanner, setShowBatchScanner] = useState(false);
  const [batchRawInput, setBatchRawInput] = useState('');
  const [scanningBatch, setScanningBatch] = useState(false);
  const [batchScanResult, setBatchScanResult] = useState<BatchProxyScanResponse | null>(null);

  // Password Change State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPass, setSavingPass] = useState(false);

  // Cloud Persistence & Anti-Sleep State
  const [copiedHealth, setCopiedHealth] = useState(false);
  const [copiedSeed, setCopiedSeed] = useState(false);
  const [gistToken, setGistToken] = useState('');
  const [gistId, setGistId] = useState(user.githubGistId || '');
  const [savingGist, setSavingGist] = useState(false);
  const healthPingUrl = `${window.location.origin}/api/health`;
  const lastVaultSync = getLastVaultSyncTime();

  const generatedPlaylistUrl = useMemo(() => {
    const origin = window.location.origin;
    const basePath = endpointStyle === 'php' ? '/playlist.php' : '/playlist.m3u';
    const params = new URLSearchParams();
    if (endpointStyle === 'kodi') {
      params.set('format', 'kodi');
    }
    if (activePortal && portalsState.portals.length > 1) {
      params.set('portal', activePortal.id);
    }
    if (filterGenre) {
      params.set('group', filterGenre);
    }
    if (onlyFavs) {
      params.set('fav', '1');
    }
    if (directExport) {
      params.set('direct', '1');
    }
    if (user.playlistTokenEnabled && user.playlistToken) {
      params.set('token', user.playlistToken);
    }
    const qs = params.toString();
    return `${origin}${basePath}${qs ? `?${qs}` : ''}`;
  }, [
    endpointStyle,
    activePortal,
    portalsState.portals.length,
    filterGenre,
    onlyFavs,
    directExport,
    user.playlistTokenEnabled,
    user.playlistToken,
  ]);

  const downloadUrl = useMemo(() => {
    const sep = generatedPlaylistUrl.includes('?') ? '&' : '?';
    return `${generatedPlaylistUrl}${sep}dl=1`;
  }, [generatedPlaylistUrl]);

  const handleCopy = () => {
    navigator.clipboard?.writeText(generatedPlaylistUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 1800);
  };

  const handleResync = async () => {
    if (!activePortal) return;
    setSyncing(true);
    try {
      const m3uDirectUrl =
        user.useClientIpLowLatency !== false &&
        activePortal.type === 'm3u' &&
        activePortal.proxyMode !== 'custom' &&
        activePortal.url.startsWith('http')
          ? activePortal.url
          : undefined;
      const res = await api.syncPortal(activePortal.id, m3uDirectUrl);
      onStateUpdated(res.state);
      showToast('success', `Resynced ${res.count.toLocaleString()} channels!`);
    } catch (err) {
      showToast('error', (err as Error).message || 'Resync failed');
    } finally {
      setSyncing(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPass(true);
    try {
      const res = await api.updateSettings({ currentPassword, newPassword });
      onUserUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      showToast('success', 'Administrator password updated!');
    } catch (err) {
      showToast('error', (err as Error).message || 'Failed to update password');
    } finally {
      setSavingPass(false);
    }
  };

  return (
    <div className="nexus-page-enter flex-1 overflow-y-auto p-4 sm:p-6 pb-24 md:pb-8">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* M3U8 Playlist Generator Card */}
        <div className="rounded-3xl nexus-card-premium overflow-hidden">
          <div className="px-6 py-4 bg-slate-950/60 border-b border-slate-800 flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400 flex items-center justify-center">
                <ListVideo className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-white">
                  Universal M3U Playlist Generator
                </h2>
                <p className="text-xs text-slate-400">
                  {activePortal
                    ? `${activePortal.name} • ${activePortal.channelCount.toLocaleString()} channels synced`
                    : 'Connect a portal first to generate your M3U playlist'}
                </p>
              </div>
            </div>

            {/* Endpoint Format Switcher (Universal / Kodi PVR + DRM / Legacy PHP) */}
            <div className="flex items-center bg-slate-900/90 rounded-xl p-1 border border-white/10 text-xs">
              <button
                type="button"
                onClick={() => setEndpointStyle('m3u')}
                className={`px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer ${
                  endpointStyle === 'm3u'
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Universal M3U8
              </button>
              <button
                type="button"
                onClick={() => setEndpointStyle('kodi')}
                className={`px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer ${
                  endpointStyle === 'kodi'
                    ? 'bg-purple-500/25 text-purple-200 border border-purple-400/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Kodi PVR + DRM
              </button>
              <button
                type="button"
                onClick={() => setEndpointStyle('php')}
                className={`px-2.5 py-1.5 rounded-lg font-mono transition cursor-pointer ${
                  endpointStyle === 'php'
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                /playlist.php
              </button>
            </div>
          </div>

          <div className="p-6 space-y-5">
            {/* Optional Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">
                  Filter by Bouquet / Genre
                </label>
                <select
                  value={filterGenre}
                  onChange={(e) => setFilterGenre(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none focus:border-sky-500"
                >
                  <option value="">All Genres ({channelStore?.count || 0})</option>
                  {(channelStore?.genres || []).map((g) => (
                    <option key={g.name} value={g.name}>
                      {g.name} ({g.count})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-end">
                <label className="w-full flex items-center justify-between px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 cursor-pointer">
                  <span className="text-xs font-medium text-slate-300">
                    Export Favorites Only
                  </span>
                  <input
                    type="checkbox"
                    checked={onlyFavs}
                    onChange={(e) => setOnlyFavs(e.target.checked)}
                    className="accent-sky-500 w-4 h-4"
                  />
                </label>
              </div>

              <div className="flex items-end">
                <label
                  title="External IPTV players (TiviMate, OTT Navigator, VLC, Kodi) connect directly from your own IP via instant 302 redirect for minimum latency"
                  className="w-full flex items-center justify-between px-3.5 py-2 rounded-xl bg-slate-950 border border-emerald-500/35 cursor-pointer"
                >
                  <span className="text-xs font-medium text-emerald-300 flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    Direct User-IP (Low Latency)
                  </span>
                  <input
                    type="checkbox"
                    checked={directExport}
                    onChange={(e) => setDirectExport(e.target.checked)}
                    className="accent-emerald-500 w-4 h-4"
                  />
                </label>
              </div>
            </div>

            {/* Generated URL Box */}
            <div className="p-3.5 rounded-xl bg-slate-950 border border-dashed border-sky-500/40 text-center">
              <code className="text-xs sm:text-sm font-mono font-semibold text-sky-300 break-all">
                {generatedPlaylistUrl}
              </code>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleCopy}
                className="px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs flex items-center gap-2 shadow-lg shadow-sky-500/20 cursor-pointer transition"
              >
                {copiedUrl ? (
                  <>
                    <Check className="w-4 h-4" />
                    <span>Copied M3U URL!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    <span>Copy M3U URL</span>
                  </>
                )}
              </button>

              <a
                href={downloadUrl}
                className="px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 font-semibold text-xs flex items-center gap-2 transition"
              >
                <Download className="w-4 h-4 text-sky-400" />
                <span>Download .M3U File</span>
              </a>

              {activePortal && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={handleResync}
                  className="px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-semibold text-xs flex items-center gap-2 cursor-pointer transition"
                >
                  <RefreshCw className={`w-4 h-4 text-emerald-400 ${syncing ? 'animate-spin' : ''}`} />
                  <span>{syncing ? 'Syncing...' : 'Force Resync Channels'}</span>
                </button>
              )}
            </div>

            <div className="pt-2 border-t border-slate-800/80 space-y-2 text-[11px] text-slate-400">
              <div className="flex flex-wrap items-center justify-center gap-2">
                <span>Compatible Players:</span>
                {[
                  'Kodi 19–22 (PVR IPTV Simple)',
                  'TiviMate',
                  'OTT Navigator',
                  'VLC',
                  'Sparkle TV',
                  'GSE Smart IPTV',
                ].map((app) => (
                  <span
                    key={app}
                    className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-slate-300 font-medium"
                  >
                    {app}
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                <span className="text-slate-500">Supported DRM &amp; Manifests:</span>
                {[
                  'Widevine L1/L3',
                  'PlayReady',
                  'ClearKey (Hex & JWK)',
                  'AES-128 / Sample-AES',
                  'MPEG-DASH (.mpd)',
                  'HLS (.m3u8)',
                  'Live MPEG-TS',
                ].map((proto) => (
                  <span
                    key={proto}
                    className="px-2 py-0.5 rounded-md bg-purple-500/10 border border-purple-400/25 text-purple-200 font-mono text-[10px]"
                  >
                    {proto}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Parental Control Adult Filter + Language Priority (Bangla -> Hindi) Card */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Powerful 18+ Adult Filter */}
          <div className="rounded-3xl nexus-card-premium p-5 flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck
                    className={`w-5 h-5 ${
                      user.adultFilterEnabled ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  />
                  <h3 className="text-sm font-bold text-white">
                    Parental Control &amp; 18+ Adult Filter
                  </h3>
                </div>
                <span
                  className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${
                    user.adultFilterEnabled
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                      : 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                  }`}
                >
                  {user.adultFilterEnabled ? 'PROTECTED' : 'UNLOCKED'}
                </span>
              </div>

              <p className="text-xs text-slate-400 leading-relaxed">
                Blocks Stalker <code className="text-slate-300">censored=1</code> flags, 18+
                bouquets, and adult channels across Live TV, Smart TV Guide, and{' '}
                <code className="text-slate-300">/playlist.m3u</code>. Turning it{' '}
                <strong>OFF</strong> requires your Portal Account&apos;s Original Parental
                Control Password.
              </p>

              {(channelStore?.adultBlockedCount ?? 0) > 0 && (
                <p className="text-[11px] font-mono text-emerald-400">
                  {user.adultFilterEnabled
                    ? `Currently blocking ${channelStore?.adultBlockedCount} adult channels on ${activePortal?.name}.`
                    : `${channelStore?.adultBlockedCount} adult channels currently visible while unlocked.`}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={onClickAdultFilter}
              className={`w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 border transition cursor-pointer ${
                user.adultFilterEnabled
                  ? 'bg-slate-950 hover:bg-slate-800 border-slate-700 text-amber-300'
                  : 'bg-emerald-500 hover:bg-emerald-400 border-emerald-400 text-slate-950 shadow-lg'
              }`}
            >
              {user.adultFilterEnabled ? (
                <>
                  <LockOpen className="w-4 h-4" />
                  <span>Turn Adult Filter OFF (Requires Password)</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Lock &amp; Enable 18+ Adult Filter Now</span>
                </>
              )}
            </button>
          </div>

          {/* Primary & Secondary Channel Language Priority */}
          <div className="rounded-3xl nexus-card-premium p-5 space-y-3.5">
            <div className="flex items-center gap-2.5">
              <Languages className="w-5 h-5 text-sky-400" />
              <div>
                <h3 className="text-sm font-bold text-white">
                  Channel &amp; Audio Language Priority
                </h3>
                <p className="text-[11px] text-slate-400">
                  Orders Bouquets, Live TV Channels, M3U exports &amp; HLS multi-audio tracks
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-xs font-semibold text-emerald-300 mb-1">
                  1st Primary Language
                </label>
                <select
                  value={user.primaryLanguage}
                  onChange={async (e) => {
                    const primaryLanguage = e.target.value as SupportedPriorityLang;
                    const res = await api.updateSettings({ primaryLanguage });
                    onUserUpdated(res.user);
                    showToast('success', `Primary language set to ${primaryLanguage.toUpperCase()}.`);
                  }}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                >
                  <option value="bangla">🇧🇩 Bangla (Default)</option>
                  <option value="hindi">🇮🇳 Hindi</option>
                  <option value="english">🌐 English</option>
                  <option value="none">Original Portal Order</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-amber-300 mb-1">
                  2nd Secondary Language
                </label>
                <select
                  value={user.secondaryLanguage}
                  onChange={async (e) => {
                    const secondaryLanguage = e.target.value as SupportedPriorityLang;
                    const res = await api.updateSettings({ secondaryLanguage });
                    onUserUpdated(res.user);
                    showToast(
                      'success',
                      `Secondary language set to ${secondaryLanguage.toUpperCase()}.`
                    );
                  }}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                >
                  <option value="hindi">🇮🇳 Hindi (Default)</option>
                  <option value="bangla">🇧🇩 Bangla</option>
                  <option value="english">🌐 English</option>
                  <option value="none">None</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* Anti-Sleep & Cloud Persistence Vault Card */}
        <div className="rounded-3xl nexus-card-premium border-emerald-500/30 overflow-hidden">
          <div className="px-6 py-4 bg-slate-950/60 border-b border-slate-800 flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 flex items-center justify-center">
                <Cloud className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">
                  Sleep-Proof Cloud Persistence &amp; Keep-Alive Vault
                </h3>
                <p className="text-xs text-slate-400">
                  Protects your account, portals, MAC &amp; channels when free cloud servers sleep or redeploy
                </p>
              </div>
            </div>
            <span className="text-[10px] font-mono font-bold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
              AUTO-VAULT ACTIVE
            </span>
          </div>

          <div className="p-6 space-y-5 text-xs">
            {/* 1. Browser Auto-Vault + Export / Restore + Render Seed */}
            <div className="p-4 rounded-xl bg-slate-950/75 border border-slate-800 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-slate-100">
                    1. Automatic Browser Vault + Render Environment Seed
                  </div>
                  <p className="text-slate-400 mt-0.5">
                    Your browser automatically stores an AES-256-GCM encrypted snapshot and restores the server on wake-up
                    {lastVaultSync ? ` (Last synced: ${lastVaultSync.slice(11, 19)} UTC)` : ''}. For headless 24/7 TV players (TiviMate/VLC), copy <code className="text-sky-300">NEXUS_BACKUP_SEED</code> into your Render Environment Variables.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const v = await api.getVault();
                      await saveBrowserVault(v.compactSeed, v.fullVault);
                      await navigator.clipboard?.writeText(v.compactSeed);
                      setCopiedSeed(true);
                      setTimeout(() => setCopiedSeed(false), 2200);
                      showToast(
                        'success',
                        'Copied NEXUS_BACKUP_SEED! Paste it as an Environment Variable on Render for permanent headless persistence.'
                      );
                    } catch (err) {
                      showToast('error', (err as Error).message || 'Could not export seed');
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold flex items-center gap-1.5 cursor-pointer transition"
                >
                  {copiedSeed ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedSeed ? 'Copied NEXUS_BACKUP_SEED!' : 'Copy NEXUS_BACKUP_SEED'}</span>
                </button>

                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const v = await api.getVault();
                      await saveBrowserVault(v.compactSeed, v.fullVault);
                      const blob = new Blob([v.fullVault], { type: 'text/plain;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `nexusstb-backup-${new Date().toISOString().slice(0, 10)}.nexusvault`;
                      a.click();
                      URL.revokeObjectURL(url);
                      showToast('success', 'Downloaded encrypted .nexusvault backup file!');
                    } catch (err) {
                      showToast('error', (err as Error).message || 'Backup export failed');
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-semibold flex items-center gap-1.5 cursor-pointer transition"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Download Backup</span>
                </button>

                <label className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-semibold flex items-center gap-1.5 cursor-pointer transition">
                  <Upload className="w-3.5 h-3.5 text-amber-400" />
                  <span>Restore Backup</span>
                  <input
                    type="file"
                    accept=".nexusvault,.txt"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      try {
                        const text = (await file.text()).trim();
                        const res = await api.rehydrateVault(text);
                        onUserUpdated(res.user);
                        onStateUpdated(res.state);
                        const freshVault = await api.getVault();
                        await saveBrowserVault(freshVault.compactSeed, freshVault.fullVault);
                        showToast(
                          'success',
                          `Restored ${res.restoredPortals} portal(s) & ${res.restoredChannels.toLocaleString()} channels!`
                        );
                      } catch (err) {
                        showToast('error', (err as Error).message || 'Invalid backup file');
                      }
                    }}
                  />
                </label>
              </div>
            </div>

            {/* 2. Anti-Sleep Keep-Alive Health URL */}
            <div className="p-4 rounded-xl bg-slate-950/75 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-bold text-slate-100 flex items-center gap-1.5">
                  <HeartPulse className="w-4 h-4 text-rose-400" />
                  <span>2. Prevent Server Sleep Completely (UptimeRobot / Cron-Job.org)</span>
                </div>
                <p className="text-slate-400 mt-0.5">
                  Built-in 9-minute self-pinger is active. Add <code className="text-emerald-300">{healthPingUrl}</code> to UptimeRobot (5-min HTTP monitor) so Render never spins down.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(healthPingUrl);
                  setCopiedHealth(true);
                  setTimeout(() => setCopiedHealth(false), 1800);
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                {copiedHealth ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Copied Health URL</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-sky-400" />
                    <span>Copy /api/health</span>
                  </>
                )}
              </button>
            </div>

            {/* 3. Optional Secret GitHub Gist Auto-Cloud Sync */}
            <div className="p-4 rounded-xl bg-slate-950/75 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold text-slate-100">
                  3. Optional Automatic GitHub Secret Gist Sync
                </div>
                {user.githubGistConfigured && (
                  <span className="text-[10px] font-mono text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded">
                    Gist Linked: {user.githubGistId?.slice(0, 8)}...
                  </span>
                )}
              </div>
              <p className="text-slate-400">
                Automatically backs up your encrypted vault to a private GitHub Gist on every portal/channel change. Set <code className="text-slate-300">GITHUB_GIST_TOKEN</code> &amp; <code className="text-slate-300">GITHUB_GIST_ID</code> on Render to auto-restore on cold boot.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="password"
                  value={gistToken}
                  onChange={(e) => setGistToken(e.target.value)}
                  placeholder={
                    user.githubGistConfigured
                      ? '•••••••• (Token saved — enter new to update)'
                      : 'ghp_... (GitHub Token with gist scope)'
                  }
                  className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-sky-500"
                />
                <input
                  type="text"
                  value={gistId}
                  onChange={(e) => setGistId(e.target.value)}
                  placeholder="Optional existing Gist ID"
                  className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white font-mono outline-none focus:border-sky-500"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={savingGist}
                    onClick={async () => {
                      setSavingGist(true);
                      try {
                        const res = await api.configureCloudGist({
                          token: gistToken || undefined,
                          gistId: gistId || undefined,
                        });
                        if (res.gistId) setGistId(res.gistId);
                        setGistToken('');
                        onUserUpdated(res.user);
                        showToast('success', `Synced encrypted vault to Secret Gist (${res.gistId})!`);
                      } catch (err) {
                        showToast('error', (err as Error).message || 'GitHub Gist sync failed');
                      } finally {
                        setSavingGist(false);
                      }
                    }}
                    className="flex-1 py-2 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer transition disabled:opacity-50"
                  >
                    {savingGist ? 'Syncing...' : 'Sync Gist'}
                  </button>
                  {user.githubGistConfigured && (
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await api.configureCloudGist({ clear: true });
                        setGistId('');
                        setGistToken('');
                        onUserUpdated(res.user);
                        showToast('success', 'Disconnected GitHub Gist sync.');
                      }}
                      className="py-2 px-3 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 border border-slate-700 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* User-IP Ultra-Low-Latency Mode (Direct Browser Edge + Upstream Client-IP Forwarding) */}
        <div className="rounded-3xl nexus-card-premium border-sky-500/35 overflow-hidden">
          <div className="px-6 py-4 bg-slate-950/60 border-b border-slate-800 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/35 text-sky-400 flex items-center justify-center">
                <Zap className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-bold text-white">
                    User-IP Ultra-Low-Latency Routing (Direct Edge + Client-IP Forwarding)
                  </h3>
                  <span
                    className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${
                      user.useClientIpLowLatency !== false
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                        : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    {user.useClientIpLowLatency !== false ? 'LOW-LATENCY ON' : 'OFF'}
                  </span>
                  {user.detectedClientIp && (
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30">
                      YOUR IP: {user.detectedClientIp}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400">
                  Sends stream &amp; portal requests using your own IP for nearest BDIX / regional CDN edge routing &amp; zero cloud relay lag
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={async () => {
                const nextVal = user.useClientIpLowLatency === false;
                try {
                  const res = await api.updateSettings({
                    useClientIpLowLatency: nextVal,
                  });
                  onUserUpdated(res.user);
                  showToast(
                    'success',
                    nextVal
                      ? 'User-IP Ultra-Low-Latency Mode enabled!'
                      : 'User-IP Low-Latency Mode disabled (routing strictly via server).'
                  );
                } catch (err) {
                  showToast('error', (err as Error).message || 'Could not update setting');
                }
              }}
              className={`w-13 h-7 rounded-full p-1 transition cursor-pointer shrink-0 ${
                user.useClientIpLowLatency !== false ? 'bg-sky-500' : 'bg-slate-700'
              }`}
            >
              <div
                className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                  user.useClientIpLowLatency !== false ? 'translate-x-6' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="p-5 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
              <div className="font-bold text-emerald-300 flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5" />
                1. Direct Browser-to-CDN Stream
              </div>
              <p className="text-slate-400 leading-relaxed">
                Web STB connects directly from your ISP / BDIX IP first, eliminating cloud hop latency, with instant ~40ms auto-failover to XOR Proxy if CORS or HTTP mixed-content requires relay.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
              <div className="font-bold text-sky-300 flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5" />
                2. Upstream Viewer-IP Edge Headers
              </div>
              <p className="text-slate-400 leading-relaxed">
                Stalker <code className="text-slate-300">create_link</code>, M3U sync &amp; XOR Proxy forward your real IP (<code className="text-slate-300">X-Forwarded-For</code> / <code className="text-slate-300">True-Client-IP</code>) so multi-CDN balancers assign your closest local edge.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
              <div className="font-bold text-purple-300 flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5" />
                3. Smart Proxy Coexistence
              </div>
              <p className="text-slate-400 leading-relaxed">
                Whenever an Outbound SOCKS5/HTTP Proxy is enabled for a geo-locked portal, NexusSTB automatically isolates your IP so the proxy&apos;s regional exit IP is never leaked.
              </p>
            </div>
          </div>
        </div>

        {/* Global Outbound Proxy (HTTP / HTTPS / SOCKS5 / Residential / Worker Relay) Card */}
        <div className="rounded-3xl nexus-card-premium border-purple-500/30 overflow-hidden">
          <div className="px-6 py-4 bg-slate-950/60 border-b border-slate-800 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-purple-500/15 border border-purple-500/35 text-purple-400 flex items-center justify-center">
                <Globe className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-bold text-white">
                    Global Outbound Proxy (HTTP / HTTPS / SOCKS5 / Residential / Worker)
                  </h3>
                  {user.outboundProxy?.enabled && (
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                      ACTIVE • {user.outboundProxy.masked || 'PROXY ON'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400">
                  Bypasses ISP, geo-restrictions &amp; cloud datacenter IP blocks on Stalker portals, DRM &amp; streams
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={async () => {
                const nextEnabled = !user.outboundProxy?.enabled;
                if (nextEnabled && !proxyUrlInput.trim()) {
                  showToast('error', 'Enter a Proxy Server URL below before turning Global Proxy ON.');
                  return;
                }
                try {
                  const res = await api.updateSettings({
                    outboundProxy: {
                      enabled: nextEnabled,
                      url: proxyUrlInput.trim(),
                      scope: proxyScope,
                    },
                  });
                  onUserUpdated(res.user);
                  if (res.user.outboundProxy?.url) {
                    setProxyUrlInput(res.user.outboundProxy.url);
                  }
                  showToast(
                    'success',
                    nextEnabled
                      ? `Global Outbound Proxy enabled (${res.user.outboundProxy?.masked})!`
                      : 'Global Outbound Proxy disabled.'
                  );
                } catch (err) {
                  showToast('error', (err as Error).message || 'Could not update proxy setting');
                }
              }}
              className={`w-13 h-7 rounded-full p-1 transition cursor-pointer shrink-0 ${
                user.outboundProxy?.enabled ? 'bg-purple-600' : 'bg-slate-700'
              }`}
            >
              <div
                className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                  user.outboundProxy?.enabled ? 'translate-x-6' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="p-6 space-y-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Proxy Server URL
                </label>
                <input
                  type="text"
                  value={proxyUrlInput}
                  onChange={(e) => {
                    setProxyUrlInput(e.target.value);
                    setProxyTestResult(null);
                  }}
                  placeholder="socks5://user:pass@ip:port, http://user:pass@ip:port, ip:port:user:pass, or https://worker.dev/?url="
                  className="w-full bg-slate-950 border border-slate-800 focus:border-purple-500 rounded-xl px-3.5 py-2 text-xs font-mono text-purple-200 placeholder:text-slate-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Routing Scope
                </label>
                <select
                  value={proxyScope}
                  onChange={(e) => setProxyScope(e.target.value as OutboundProxyScope)}
                  className="w-full bg-slate-950 border border-slate-800 focus:border-purple-500 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none"
                >
                  <option value="all">All Traffic (Portals + DRM + Streams)</option>
                  <option value="portal_auth">Portal Login, Sync &amp; Token Only (Save Bandwidth)</option>
                  <option value="streams_only">Live Streams &amp; DRM Only</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savingProxy}
                  onClick={async () => {
                    setSavingProxy(true);
                    try {
                      const trimmed = proxyUrlInput.trim();
                      const res = await api.updateSettings({
                        outboundProxy: {
                          url: trimmed,
                          enabled: Boolean(trimmed),
                          scope: proxyScope,
                        },
                      });
                      onUserUpdated(res.user);
                      setProxyUrlInput(res.user.outboundProxy?.url || '');
                      showToast(
                        'success',
                        trimmed
                          ? `Saved & enabled Global Outbound Proxy (${res.user.outboundProxy?.masked})!`
                          : 'Cleared Global Outbound Proxy.'
                      );
                    } catch (err) {
                      showToast('error', (err as Error).message || 'Invalid proxy URL');
                    } finally {
                      setSavingProxy(false);
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white font-bold text-xs cursor-pointer transition shadow-lg shadow-purple-500/20"
                >
                  {savingProxy ? 'Saving...' : 'Save & Apply Proxy'}
                </button>

                <button
                  type="button"
                  disabled={testingProxy || !proxyUrlInput.trim()}
                  onClick={async () => {
                    setTestingProxy(true);
                    setProxyTestResult(null);
                    try {
                      const res = await api.testProxy({
                        proxyUrl: proxyUrlInput.trim(),
                        targetUrl: activePortal && !activePortal.isDemo ? activePortal.url : undefined,
                      });
                      setProxyTestResult(res);
                      if (res.normalizedUrl) {
                        setProxyUrlInput(res.normalizedUrl);
                      }
                      showToast(
                        'success',
                        res.exitIp
                          ? `Proxy verified (${res.protocol} • ${res.latencyMs}ms • Exit IP ${res.exitIp})!`
                          : `Proxy verified (${res.protocol} • ${res.latencyMs}ms • HTTP ${res.statusCode})!`
                      );
                    } catch (err) {
                      showToast('error', (err as Error).message || 'Proxy test failed');
                    } finally {
                      setTestingProxy(false);
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-45 border border-slate-700 text-slate-200 font-semibold text-xs flex items-center gap-1.5 cursor-pointer transition"
                >
                  <Activity className={`w-3.5 h-3.5 text-purple-400 ${testingProxy ? 'animate-pulse' : ''}`} />
                  <span>{testingProxy ? 'Testing Proxy...' : 'Test Proxy Connection'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowBatchScanner((v) => !v)}
                  className="px-3.5 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 font-semibold text-xs cursor-pointer transition"
                >
                  {showBatchScanner ? 'Hide Bulk YAML Scanner' : 'Bulk Scan Clash YAML / List'}
                </button>

                {user.outboundProxy?.url && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await api.updateSettings({
                        outboundProxy: { enabled: false, url: '', scope: 'all', fallbacks: [] },
                      });
                      setProxyUrlInput('');
                      setProxyTestResult(null);
                      onUserUpdated(res.user);
                      showToast('success', 'Cleared Global Outbound Proxy.');
                    }}
                    className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-rose-500/15 border border-slate-800 text-slate-400 hover:text-rose-300 font-semibold text-xs cursor-pointer transition"
                  >
                    Clear
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-slate-400">
                {['HTTP', 'HTTPS', 'SOCKS5 / SOCKS5h', 'Clash YAML', 'ip:port:user:pass', 'CF Worker'].map(
                  (tag) => (
                    <span
                      key={tag}
                      className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300"
                    >
                      {tag}
                    </span>
                  )
                )}
              </div>
            </div>

            {showBatchScanner && (
              <div className="p-4 rounded-2xl bg-slate-950/90 border border-sky-500/30 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-white text-xs">
                      Bulk Live Proxy Scanner (Clash / Mihomo YAML or Multi-Line Proxy List)
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Paste your entire <span className="font-mono text-sky-300">proxies:</span> YAML block or multiple{' '}
                      <span className="font-mono text-sky-300">socks5://</span> / <span className="font-mono text-sky-300">http://</span> lines to test all servers in parallel and auto-select the fastest live BDIX/residential server!
                    </p>
                  </div>
                </div>

                <textarea
                  rows={5}
                  value={batchRawInput}
                  onChange={(e) => setBatchRawInput(e.target.value)}
                  placeholder={'proxies:\n  - name: "Server-1"\n    type: socks5\n    server: 103.x.x.x\n    port: 1080\n    username: "@bdiix_bypass"\n    password: "@bdiix_bypass"'}
                  className="w-full bg-slate-900 border border-slate-800 focus:border-sky-500 rounded-xl p-3 text-[11px] font-mono text-slate-200 placeholder:text-slate-600 outline-none"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={scanningBatch || !batchRawInput.trim()}
                    onClick={async () => {
                      setScanningBatch(true);
                      setBatchScanResult(null);
                      try {
                        const res = await api.testProxiesBatch({
                          rawInput: batchRawInput,
                          targetUrl: activePortal && !activePortal.isDemo ? activePortal.url : undefined,
                        });
                        setBatchScanResult(res);
                        if (res.fastest) {
                          setProxyUrlInput(res.fastest.proxyUrl);
                          showToast(
                            'success',
                            `Found ${res.onlineCount}/${res.total} LIVE proxies! Fastest: ${res.fastest.name} (${res.fastest.latencyMs}ms)`
                          );
                        } else {
                          showToast(
                            'error',
                            `Tested ${res.total} proxies — 0 reachable from this server network.`
                          );
                        }
                      } catch (err) {
                        showToast('error', (err as Error).message || 'Bulk proxy scan failed');
                      } finally {
                        setScanningBatch(false);
                      }
                    }}
                    className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-45 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition"
                  >
                    <Activity className={`w-3.5 h-3.5 ${scanningBatch ? 'animate-spin' : ''}`} />
                    <span>{scanningBatch ? 'Scanning All Proxies...' : 'Scan All Proxies Now'}</span>
                  </button>

                  {batchScanResult && batchScanResult.onlineCount > 0 && batchScanResult.fastest && (
                    <button
                      type="button"
                      onClick={async () => {
                        const liveList = batchScanResult.results.filter((r) => r.online);
                        const primary = liveList[0];
                        const backups = liveList.slice(1).map((r) => r.proxyUrl);
                        const res = await api.updateSettings({
                          outboundProxy: {
                            enabled: true,
                            url: primary.proxyUrl,
                            scope: proxyScope,
                            fallbacks: backups,
                          },
                        });
                        onUserUpdated(res.user);
                        setProxyUrlInput(primary.proxyUrl);
                        showToast(
                          'success',
                          `Applied fastest proxy "${primary.name}" (${primary.latencyMs}ms) + ${backups.length} backup proxy(s)!`
                        );
                      }}
                      className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer transition"
                    >
                      Apply Fastest ({batchScanResult.fastest.name} • {batchScanResult.fastest.latencyMs}ms) + {Math.max(0, batchScanResult.onlineCount - 1)} Backups
                    </button>
                  )}
                </div>

                {batchScanResult && (
                  <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-800 divide-y divide-slate-800/80 bg-slate-950">
                    {batchScanResult.results.map((item, idx) => (
                      <div
                        key={`${item.name}-${idx}`}
                        className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-bold ${
                              item.online
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                                : 'bg-rose-500/15 text-rose-300 border border-rose-500/25'
                            }`}
                          >
                            {item.online ? `LIVE ${item.latencyMs}ms` : 'OFFLINE'}
                          </span>
                          <span className="font-semibold text-white truncate">{item.name}</span>
                          <span className="font-mono text-slate-400 truncate hidden sm:inline">
                            {item.maskedProxy}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {item.online ? (
                            <>
                              {item.exitIp && (
                                <span className="font-mono text-emerald-300">
                                  {item.exitIp}
                                  {item.country ? ` (${item.country})` : ''}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await api.updateSettings({
                                    outboundProxy: {
                                      enabled: true,
                                      url: item.proxyUrl,
                                      scope: proxyScope,
                                    },
                                  });
                                  onUserUpdated(res.user);
                                  setProxyUrlInput(item.proxyUrl);
                                  showToast('success', `Activated proxy "${item.name}"!`);
                                }}
                                className="px-2.5 py-1 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer"
                              >
                                Use
                              </button>
                            </>
                          ) : (
                            <span className="text-slate-500 font-mono truncate max-w-[240px]">
                              {item.error || 'Unreachable'}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {proxyTestResult && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 font-mono text-[11px] text-emerald-300 flex flex-wrap items-center justify-between gap-2">
                <span>
                  ✓ {proxyTestResult.protocol} Tunnel Verified ({proxyTestResult.maskedProxy}) •{' '}
                  {proxyTestResult.latencyMs}ms
                  {proxyTestResult.exitIp ? ` • Exit IP: ${proxyTestResult.exitIp}` : ''}
                  {proxyTestResult.country ? ` (${proxyTestResult.country})` : ''}
                  {proxyTestResult.isp ? ` • ${proxyTestResult.isp}` : ''}
                  {proxyTestResult.targetTested ? ` • Portal HTTP ${proxyTestResult.statusCode}` : ''}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Stream Proxy & XOR Encryption Card */}
        <div className="rounded-3xl nexus-card-premium overflow-hidden">
          <div className="px-6 py-4 bg-slate-950/50 border-b border-slate-800 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 flex items-center justify-center">
                <Shield className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">
                  XOR Stream Proxy &amp; HLS Manifest Rewriter
                </h3>
                <p className="text-xs text-slate-400">
                  {user.streamProxy
                    ? 'Active — Manifests, AES keys & .ts segments are encrypted and relayed via your server'
                    : 'Inactive — External IPTV players receive a 302 Found redirect directly to the CDN'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={async () => {
                const res = await api.updateSettings({ streamProxy: !user.streamProxy });
                onUserUpdated(res.user);
                showToast(
                  'success',
                  `Stream Proxy ${res.user.streamProxy ? 'enabled' : 'disabled'}.`
                );
              }}
              className={`w-13 h-7 rounded-full p-1 transition cursor-pointer shrink-0 ${
                user.streamProxy ? 'bg-indigo-600' : 'bg-slate-700'
              }`}
            >
              <div
                className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                  user.streamProxy ? 'translate-x-6' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="p-6 space-y-4 text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
              <div>
                <div className="font-semibold text-slate-200 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-indigo-400" />
                  <span>64-Character Installation XOR Key</span>
                </div>
                <div className="font-mono text-slate-400 mt-0.5">{user.xorKeyPreview}</div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  const res = await api.updateSettings({ regenerateXorKey: true });
                  onUserUpdated(res.user);
                  showToast('success', 'Generated a fresh 64-character XOR key!');
                }}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold cursor-pointer shrink-0"
              >
                Rotate XOR Key
              </button>
            </div>
          </div>
        </div>

        {/* Security & Session Timeout Card */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="rounded-3xl nexus-card-premium p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <Clock className="w-4 h-4 text-sky-400" />
              <h3 className="text-sm font-bold text-white">Security &amp; Session Controls</h3>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Dashboard Idle Auto-Logout
              </label>
              <select
                value={user.idleTimeoutMinutes}
                onChange={async (e) => {
                  const mins = Number(e.target.value);
                  const res = await api.updateSettings({ idleTimeoutMinutes: mins });
                  onUserUpdated(res.user);
                  showToast(
                    'success',
                    mins === 0
                      ? 'Idle session timeout disabled.'
                      : `Idle timeout set to ${mins} minutes.`
                  );
                }}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none"
              >
                <option value={5}>5 Minutes (Classic Nexus)</option>
                <option value={15}>15 Minutes (Recommended)</option>
                <option value={30}>30 Minutes</option>
                <option value={60}>60 Minutes</option>
                <option value={0}>Disabled (Never expire while open)</option>
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Active Live TV playback sends automatic keep-alive heartbeats so watching TV never logs you out.
              </p>
            </div>

            <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-slate-200">
                  Require Secret Token on M3U URL
                </div>
                <div className="text-[11px] text-slate-400">
                  Protects /playlist.m3u with ?token=...
                </div>
              </div>
              <input
                type="checkbox"
                checked={user.playlistTokenEnabled}
                onChange={async (e) => {
                  const res = await api.updateSettings({
                    playlistTokenEnabled: e.target.checked,
                  });
                  onUserUpdated(res.user);
                  showToast(
                    'success',
                    res.user.playlistTokenEnabled
                      ? 'Playlist token protection enabled!'
                      : 'Playlist token protection disabled.'
                  );
                }}
                className="accent-sky-500 w-4 h-4 cursor-pointer"
              />
            </div>
          </div>

          {/* Change Admin Password Card */}
          <form
            onSubmit={handlePasswordChange}
            className="rounded-3xl nexus-card-premium p-5 space-y-3.5"
          >
            <div className="flex items-center gap-2.5">
              <Lock className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-bold text-white">Change Admin Password</h3>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                Current Password
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-sky-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                New Password
              </label>
              <input
                type="password"
                required
                minLength={4}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-sky-500"
              />
            </div>

            <button
              type="submit"
              disabled={savingPass}
              className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-xs font-semibold cursor-pointer transition"
            >
              {savingPass ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
