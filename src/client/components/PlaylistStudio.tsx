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
} from 'lucide-react';
import { api } from '../api';
import type {
  ChannelStore,
  PortalConfig,
  PortalsState,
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
  const [endpointStyle, setEndpointStyle] = useState<'m3u' | 'php'>('m3u');
  const [filterGenre, setFilterGenre] = useState('');
  const [onlyFavs, setOnlyFavs] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Password Change State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPass, setSavingPass] = useState(false);

  const generatedPlaylistUrl = useMemo(() => {
    const origin = window.location.origin;
    const basePath = endpointStyle === 'php' ? '/playlist.php' : '/playlist.m3u';
    const params = new URLSearchParams();
    if (activePortal && portalsState.portals.length > 1) {
      params.set('portal', activePortal.id);
    }
    if (filterGenre) {
      params.set('group', filterGenre);
    }
    if (onlyFavs) {
      params.set('fav', '1');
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
      const res = await api.syncPortal(activePortal.id);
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
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 pb-24 md:pb-8">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* M3U8 Playlist Generator Card */}
        <div className="rounded-2xl bg-slate-900/95 border border-slate-800 shadow-2xl overflow-hidden">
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

            {/* Endpoint Format Switcher (/playlist.m3u vs legacy /playlist.php) */}
            <div className="flex items-center bg-slate-900 rounded-lg p-0.5 border border-slate-800 text-xs">
              <button
                type="button"
                onClick={() => setEndpointStyle('m3u')}
                className={`px-2.5 py-1 rounded-md font-mono transition cursor-pointer ${
                  endpointStyle === 'm3u'
                    ? 'bg-sky-500/20 text-sky-300 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                /playlist.m3u
              </button>
              <button
                type="button"
                onClick={() => setEndpointStyle('php')}
                className={`px-2.5 py-1 rounded-md font-mono transition cursor-pointer ${
                  endpointStyle === 'php'
                    ? 'bg-sky-500/20 text-sky-300 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                /playlist.php
              </button>
            </div>
          </div>

          <div className="p-6 space-y-5">
            {/* Optional Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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

            <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-400">
              <span>Compatible with:</span>
              {['TiviMate', 'OTT Navigator', 'VLC', 'Kodi', 'Sparkle TV', 'GSE Smart IPTV'].map(
                (app) => (
                  <span
                    key={app}
                    className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-slate-300 font-medium"
                  >
                    {app}
                  </span>
                )
              )}
            </div>
          </div>
        </div>

        {/* Parental Control Adult Filter + Language Priority (Bangla -> Hindi) Card */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Powerful 18+ Adult Filter */}
          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 flex flex-col justify-between gap-4">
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
          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 space-y-3.5">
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

        {/* Stream Proxy & XOR Encryption Card */}
        <div className="rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden">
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
          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 space-y-4">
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
            className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 space-y-3.5"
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
