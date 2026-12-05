import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Ban,
  Check,
  Copy,
  Crown,
  Edit3,
  ExternalLink,
  Eye,
  Globe,
  KeyRound,
  Layers,
  Lock,
  Megaphone,
  MonitorPlay,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  Shield,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  Users,
  Wifi,
  Wrench,
} from 'lucide-react';
import { api } from '../api';
import type {
  AdminClientAccount,
  AdminOverviewResponse,
  AdminPublicServerSettings,
  PortalsState,
  ServerAccessMode,
  UserState,
} from '../types';

interface AdminControlPanelProps {
  portalsState: PortalsState;
  user: UserState;
  onUserUpdated: (user: UserState) => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
  onGoToPortals: () => void;
}

type AdminSubTab = 'server' | 'clients' | 'viewers';

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return `${hrs}h ${remMins}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

function formatRelativeTime(tsOrIso: number | string | null | undefined): string {
  if (!tsOrIso) return 'Never';
  const ts = typeof tsOrIso === 'number' ? tsOrIso : Date.parse(tsOrIso);
  if (!Number.isFinite(ts)) return 'Unknown';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function formatExpiryBadge(expiresAt: string | null, isExpired: boolean): string {
  if (!expiresAt) return 'Unlimited';
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return 'Unlimited';
  if (isExpired || ts <= Date.now()) return 'Expired';
  const daysLeft = Math.ceil((ts - Date.now()) / (24 * 60 * 60 * 1000));
  if (daysLeft <= 1) {
    const hrs = Math.max(1, Math.ceil((ts - Date.now()) / (60 * 60 * 1000)));
    return `${hrs}h left`;
  }
  return `${daysLeft}d left`;
}

function generateClientPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 10; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export const AdminControlPanel: React.FC<AdminControlPanelProps> = ({
  portalsState,
  onUserUpdated,
  onNotify,
  onGoToPortals,
}) => {
  const [subTab, setSubTab] = useState<AdminSubTab>('server');
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingServer, setSavingServer] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Editable Server & Branding Form State
  const [draft, setDraft] = useState<AdminPublicServerSettings | null>(null);
  const [publishAllPortals, setPublishAllPortals] = useState(true);

  // Create Client Form State
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState(() => generateClientPassword());
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newNote, setNewNote] = useState('');
  const [newDurationDays, setNewDurationDays] = useState<number>(30);
  const [newMaxConnections, setNewMaxConnections] = useState<number>(2);
  const [newAllowM3u, setNewAllowM3u] = useState(true);
  const [newAllowAdult, setNewAllowAdult] = useState(false);
  const [creatingClient, setCreatingClient] = useState(false);
  const [clientSearch, setClientSearch] = useState('');

  // Reset Password inline state
  const [editingClientId, setEditingClientId] = useState<string | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [editMaxConns, setEditMaxConns] = useState<number>(2);

  // Manual IP Block input
  const [manualBlockIp, setManualBlockIp] = useState('');

  const applyOverview = useCallback(
    (data: AdminOverviewResponse, syncForm = false) => {
      setOverview(data);
      if (data.user) {
        onUserUpdated(data.user);
      }
      if (syncForm || !draft) {
        setDraft(data.publicServer);
        setPublishAllPortals(data.publicServer.allowedPortalIds.length === 0);
      }
    },
    [draft, onUserUpdated]
  );

  const fetchOverview = useCallback(
    async (syncForm = false) => {
      try {
        const res = await api.getAdminOverview();
        applyOverview(res, syncForm);
      } catch (err) {
        onNotify((err as Error).message || 'Failed to load Admin Control Panel', 'error');
      } finally {
        setLoading(false);
      }
    },
    [applyOverview, onNotify]
  );

  useEffect(() => {
    fetchOverview(true);
  }, []);

  // Live viewer & connection telemetry auto-refresh every 8 seconds
  useEffect(() => {
    const timer = window.setInterval(() => {
      api
        .getAdminOverview()
        .then((res) => {
          setOverview(res);
        })
        .catch(() => {});
    }, 8_000);
    return () => window.clearInterval(timer);
  }, []);

  const copyText = (key: string, text: string, label?: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    if (label) onNotify(`${label} copied to clipboard!`);
  };

  const handleQuickModeSwitch = async (mode: ServerAccessMode) => {
    if (!draft) return;
    setSavingServer(true);
    try {
      const res = await api.updatePublicServer({ serverMode: mode });
      setDraft(res.publicServer);
      setPublishAllPortals(res.publicServer.allowedPortalIds.length === 0);
      applyOverview(res, true);
      const labels: Record<ServerAccessMode, string> = {
        private: 'Private Host Mode enabled (Admin & Created Clients only)',
        client_accounts: 'Client Portal Mode enabled (Subscriber Login Wall active)',
        public: 'Public Live TV Server is LIVE! Visitors can watch immediately',
      };
      onNotify(labels[mode]);
    } catch (err) {
      onNotify((err as Error).message, 'error');
    } finally {
      setSavingServer(false);
    }
  };

  const handleSaveServerSettings = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!draft) return;
    setSavingServer(true);
    try {
      const payload: Partial<AdminPublicServerSettings> = {
        ...draft,
        allowedPortalIds: publishAllPortals ? [] : draft.allowedPortalIds,
      };
      const res = await api.updatePublicServer(payload);
      setDraft(res.publicServer);
      setPublishAllPortals(res.publicServer.allowedPortalIds.length === 0);
      applyOverview(res, true);
      onNotify('Server, Branding & Access Controls saved!');
    } catch (err) {
      onNotify((err as Error).message, 'error');
    } finally {
      setSavingServer(false);
    }
  };

  const handleTogglePublishedPortal = (portalId: string) => {
    if (!draft) return;
    const set = new Set(draft.allowedPortalIds);
    if (set.has(portalId)) {
      set.delete(portalId);
    } else {
      set.add(portalId);
    }
    setDraft({
      ...draft,
      allowedPortalIds: Array.from(set),
    });
  };

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingClient(true);
    try {
      const createdUsername = newUsername.trim();
      const createdPass = newPassword;
      const res = await api.createClient({
        username: createdUsername,
        password: createdPass,
        displayName: newDisplayName.trim() || createdUsername,
        note: newNote.trim(),
        durationDays: newDurationDays > 0 ? newDurationDays : undefined,
        expiresAt: newDurationDays === 0 ? null : undefined,
        maxConnections: newMaxConnections,
        allowM3u: newAllowM3u,
        allowAdult: newAllowAdult,
      });
      applyOverview(res, false);
      const token = res.createdClient?.playlistToken || '';
      const credsSummary = [
        `Server URL: ${window.location.origin}`,
        `Username: ${createdUsername}`,
        `Password: ${createdPass}`,
        ...(token && newAllowM3u
          ? [`M3U URL: ${window.location.origin}/playlist.m3u?ctoken=${token}`]
          : []),
      ].join('\n');
      navigator.clipboard.writeText(credsSummary).catch(() => {});

      setNewUsername('');
      setNewDisplayName('');
      setNewNote('');
      setNewPassword(generateClientPassword());
      onNotify(
        `Client "${createdUsername}" created & credentials copied to clipboard!`
      );
    } catch (err) {
      onNotify((err as Error).message, 'error');
    } finally {
      setCreatingClient(false);
    }
  };

  const handleUpdateClient = async (
    client: AdminClientAccount,
    patch: Parameters<typeof api.updateClient>[1],
    successMsg: string
  ) => {
    try {
      const res = await api.updateClient(client.id, patch);
      applyOverview(res, false);
      onNotify(successMsg);
    } catch (err) {
      onNotify((err as Error).message, 'error');
    }
  };

  const handleDeleteClient = async (client: AdminClientAccount) => {
    if (!window.confirm(`Delete client account "${client.username}" permanently?`)) {
      return;
    }
    try {
      const res = await api.deleteClient(client.id);
      applyOverview(res, false);
      onNotify(`Deleted client "${client.username}".`);
    } catch (err) {
      onNotify((err as Error).message, 'error');
    }
  };

  const handleKickViewer = async (viewerKey: string, username: string) => {
    try {
      const res = await api.kickViewer(viewerKey);
      applyOverview(res, false);
      onNotify(`Disconnected viewer session (${username}).`);
    } catch (err) {
      onNotify((err as Error).message, 'error');
    }
  };

  const handleBlockIp = async (ip: string) => {
    const clean = ip.trim();
    if (!clean) return;
    try {
      const res = await api.blockIp(clean);
      setDraft(res.publicServer);
      applyOverview(res, false);
      setManualBlockIp('');
      onNotify(`IP ${clean} added to firewall blocklist.`);
    } catch (err) {
      onNotify((err as Error).message, 'error');
    }
  };

  const handleUnblockIp = async (ip: string) => {
    try {
      const res = await api.unblockIp(ip);
      setDraft(res.publicServer);
      applyOverview(res, false);
      onNotify(`Unblocked IP ${ip}.`);
    } catch (err) {
      onNotify((err as Error).message, 'error');
    }
  };

  const filteredClients = useMemo(() => {
    const list = overview?.clients || [];
    const q = clientSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.username.toLowerCase().includes(q) ||
        c.displayName.toLowerCase().includes(q) ||
        c.note.toLowerCase().includes(q) ||
        (c.lastIp || '').toLowerCase().includes(q)
    );
  }, [overview?.clients, clientSearch]);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const publicUrl = `${origin}/`;
  const adminShortcutUrl = `${origin}/?admin=1`;

  if (loading && !overview) {
    return (
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="flex items-center gap-3 text-slate-300 text-sm">
          <div className="w-5 h-5 border-2 border-sky-500/30 border-t-sky-400 rounded-full animate-spin" />
          <span>Loading Pro Admin Control Panel...</span>
        </div>
      </div>
    );
  }

  const stats = overview?.stats;
  const activeMode: ServerAccessMode = draft?.serverMode || 'private';

  return (
    <div className="nexus-page-enter flex-1 overflow-y-auto nexus-scrollbar">
      <div className="max-w-7xl mx-auto p-3 sm:p-5 lg:p-6 space-y-5 pb-20">
        {/* ── HERO: Host / Client / Public Server Pro Command Center ── */}
        <div className="rounded-3xl nexus-card-premium border border-sky-500/25 overflow-hidden">
          <div className="p-4 sm:p-6 bg-gradient-to-r from-sky-950/70 via-slate-900/90 to-indigo-950/70 border-b border-white/10">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-sky-500/25 to-indigo-500/25 border border-sky-400/35 flex items-center justify-center shrink-0 shadow-lg">
                  <Crown className="w-6 h-6 text-sky-300" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h1 className="text-lg sm:text-xl font-extrabold tracking-tight text-white">
                      Main / Admin Pro Control Panel
                    </h1>
                    <span
                      className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full border ${
                        activeMode === 'public'
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/35'
                          : activeMode === 'client_accounts'
                          ? 'bg-amber-500/20 text-amber-300 border-amber-400/35'
                          : 'bg-sky-500/20 text-sky-300 border-sky-400/35'
                      }`}
                    >
                      {activeMode === 'public'
                        ? '● Public Live Server'
                        : activeMode === 'client_accounts'
                        ? '● Client Subscriber Server'
                        : '● Private Host Mode'}
                    </span>
                    {draft?.maintenanceMode && (
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-400/35">
                        Maintenance ON
                      </span>
                    )}
                  </div>
                  <p className="text-xs sm:text-sm text-slate-300/85 mt-1">
                    Host your own <strong>Public Live TV Web Server</strong>, manage{' '}
                    <strong>Client Subscriber Accounts</strong> with device limits &amp; M3U
                    tokens, and monitor live viewers in real time.
                  </p>
                </div>
              </div>

              {/* Shareable Server Links + Refresh */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyText('pubUrl', publicUrl, 'Server URL')}
                  className="nexus-press inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-white/10 text-xs font-semibold cursor-pointer"
                  title={publicUrl}
                >
                  {copiedKey === 'pubUrl' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Globe className="w-3.5 h-3.5 text-sky-400" />
                  )}
                  <span>Copy Viewer Link</span>
                </button>

                <button
                  type="button"
                  onClick={() => copyText('admUrl', adminShortcutUrl, 'Admin Login Link')}
                  className="nexus-press inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-white/10 text-xs font-semibold cursor-pointer"
                  title={adminShortcutUrl}
                >
                  {copiedKey === 'admUrl' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span>Admin Link (?admin=1)</span>
                </button>

                <button
                  type="button"
                  onClick={() => fetchOverview(false)}
                  className="nexus-press inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 text-xs font-semibold cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            {/* ── 3-Mode Instant Server Switcher Cards ── */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-5">
              {(
                [
                  {
                    mode: 'private' as const,
                    title: '1. Private Host Server',
                    subtitle: 'Locked personal STB & reseller hub. Requires Admin or Client login.',
                    icon: Lock,
                    accent: 'sky',
                  },
                  {
                    mode: 'client_accounts' as const,
                    title: '2. Client Subscriber Portal',
                    subtitle:
                      'Dedicated Client Login wall with expiry dates, max devices & private M3U tokens.',
                    icon: Users,
                    accent: 'amber',
                  },
                  {
                    mode: 'public' as const,
                    title: '3. Public Live TV Server',
                    subtitle:
                      'Zero-login instant Web Live TV portal for everyone (fslivetv style) + Admin control.',
                    icon: Globe,
                    accent: 'emerald',
                  },
                ] as const
              ).map((card) => {
                const Icon = card.icon;
                const isSelected = activeMode === card.mode;
                const borderCls = isSelected
                  ? card.accent === 'emerald'
                    ? 'border-emerald-400/60 bg-emerald-500/15 shadow-[0_0_25px_-6px_rgba(16,185,129,0.4)]'
                    : card.accent === 'amber'
                    ? 'border-amber-400/60 bg-amber-500/15 shadow-[0_0_25px_-6px_rgba(245,158,11,0.4)]'
                    : 'border-sky-400/60 bg-sky-500/15 shadow-[0_0_25px_-6px_rgba(56,189,248,0.4)]'
                  : 'border-white/10 bg-slate-950/60 hover:bg-slate-900/75 hover:border-white/20';

                return (
                  <button
                    key={card.mode}
                    type="button"
                    disabled={savingServer}
                    onClick={() => handleQuickModeSwitch(card.mode)}
                    className={`nexus-press text-left p-3.5 rounded-2xl border transition flex items-start gap-3 cursor-pointer ${borderCls}`}
                  >
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                        isSelected
                          ? 'bg-white/15 text-white border-white/25'
                          : 'bg-slate-900 text-slate-400 border-slate-800'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs sm:text-sm font-bold text-white">
                          {card.title}
                        </span>
                        {isSelected && (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-white/15 text-white">
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-300/80 mt-0.5 leading-snug">
                        {card.subtitle}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* ── Live Telemetry KPI Strip ── */}
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-800/80 bg-slate-950/75">
            <div className="p-3.5 sm:px-5 flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <Activity className="w-4 h-4" />
              </div>
              <div>
                <div className="text-[11px] text-slate-400 font-medium">Live Viewers</div>
                <div className="text-base sm:text-lg font-extrabold text-white">
                  {stats?.activeViewersCount ?? 0}{' '}
                  <span className="text-[11px] font-normal text-slate-400">
                    ({stats?.publicViewersCount ?? 0} public)
                  </span>
                </div>
              </div>
            </div>

            <div className="p-3.5 sm:px-5 flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
                <MonitorPlay className="w-4 h-4" />
              </div>
              <div>
                <div className="text-[11px] text-slate-400 font-medium">
                  Published Channels
                </div>
                <div className="text-base sm:text-lg font-extrabold text-white">
                  {(stats?.publishedChannels ?? 0).toLocaleString()}{' '}
                  <span className="text-[11px] font-normal text-slate-400">
                    ({stats?.publishedPortals ?? 0}/{stats?.totalPortals ?? 0} portals)
                  </span>
                </div>
              </div>
            </div>

            <div className="p-3.5 sm:px-5 flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                <Users className="w-4 h-4" />
              </div>
              <div>
                <div className="text-[11px] text-slate-400 font-medium">Client Accounts</div>
                <div className="text-base sm:text-lg font-extrabold text-white">
                  {stats?.activeClients ?? 0}{' '}
                  <span className="text-[11px] font-normal text-slate-400">
                    active / {stats?.totalClients ?? 0} total
                  </span>
                </div>
              </div>
            </div>

            <div className="p-3.5 sm:px-5 flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
                <Server className="w-4 h-4" />
              </div>
              <div>
                <div className="text-[11px] text-slate-400 font-medium">Host Health</div>
                <div className="text-base sm:text-lg font-extrabold text-white">
                  {formatUptime(stats?.uptimeSec ?? 0)}{' '}
                  <span className="text-[11px] font-normal text-slate-400">
                    • {stats?.memoryMb ?? 0} MB
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ── Sub-Navigation Pills ── */}
        <div className="flex items-center gap-2 overflow-x-auto nexus-scrollbar pb-1">
          <button
            type="button"
            onClick={() => setSubTab('server')}
            className={`nexus-press inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition shrink-0 cursor-pointer ${
              subTab === 'server'
                ? 'bg-sky-500 text-slate-950 shadow-lg shadow-sky-500/25'
                : 'bg-slate-900/85 text-slate-300 border border-white/10 hover:text-white'
            }`}
          >
            <Globe className="w-4 h-4" />
            <span>Public / Host Branding &amp; Access</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('clients')}
            className={`nexus-press inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition shrink-0 cursor-pointer ${
              subTab === 'clients'
                ? 'bg-sky-500 text-slate-950 shadow-lg shadow-sky-500/25'
                : 'bg-slate-900/85 text-slate-300 border border-white/10 hover:text-white'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Client Accounts ({overview?.clients.length || 0})</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('viewers')}
            className={`nexus-press inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition shrink-0 cursor-pointer ${
              subTab === 'viewers'
                ? 'bg-sky-500 text-slate-950 shadow-lg shadow-sky-500/25'
                : 'bg-slate-900/85 text-slate-300 border border-white/10 hover:text-white'
            }`}
          >
            <Wifi className="w-4 h-4" />
            <span>
              Live Viewers &amp; IP Firewall ({overview?.activeViewers.length || 0})
            </span>
          </button>
        </div>

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 1: PUBLIC / HOST BRANDING, PORTAL PUBLISHING & SECURITY POLICIES
        ═══════════════════════════════════════════════════════════════════════ */}
        {subTab === 'server' && draft && (
          <form onSubmit={handleSaveServerSettings} className="space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Branding & Announcements Card */}
              <div className="rounded-3xl nexus-card-premium p-5 space-y-4">
                <div className="flex items-center gap-2.5 border-b border-slate-800/80 pb-3">
                  <Sparkles className="w-4 h-4 text-sky-400" />
                  <h2 className="text-sm font-bold text-white">
                    Custom Server Branding &amp; Live Broadcast Notice
                  </h2>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Server / Portal Brand Name
                    </label>
                    <input
                      type="text"
                      maxLength={64}
                      value={draft.serverTitle}
                      onChange={(e) =>
                        setDraft({ ...draft, serverTitle: e.target.value })
                      }
                      placeholder="e.g. Farabi Live TV / NexusSTB"
                      className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Custom Logo URL (Optional)
                    </label>
                    <input
                      type="text"
                      value={draft.logoUrl}
                      onChange={(e) => setDraft({ ...draft, logoUrl: e.target.value })}
                      placeholder="https://.../logo.png (blank = default)"
                      className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Server Subtitle / Tagline
                  </label>
                  <input
                    type="text"
                    maxLength={140}
                    value={draft.serverSubtitle}
                    onChange={(e) =>
                      setDraft({ ...draft, serverSubtitle: e.target.value })
                    }
                    placeholder="Watch Free Live TV, Sports & Movies"
                    className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-1">
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Support Button Label
                    </label>
                    <input
                      type="text"
                      maxLength={40}
                      value={draft.supportLabel}
                      onChange={(e) =>
                        setDraft({ ...draft, supportLabel: e.target.value })
                      }
                      placeholder="Telegram"
                      className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Telegram / Community / Support Link
                    </label>
                    <input
                      type="text"
                      value={draft.supportUrl}
                      onChange={(e) =>
                        setDraft({ ...draft, supportUrl: e.target.value })
                      }
                      placeholder="https://t.me/your_channel"
                      className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                    />
                  </div>
                </div>

                {/* Live Announcement Banner */}
                <div className="p-3.5 rounded-2xl bg-slate-950/75 border border-slate-800 space-y-2.5">
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <span className="flex items-center gap-2 text-xs font-bold text-amber-300">
                      <Megaphone className="w-4 h-4" />
                      Live Top Announcement Banner
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.announcementEnabled}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          announcementEnabled: e.target.checked,
                        })
                      }
                      className="w-4 h-4 accent-sky-500 rounded cursor-pointer"
                    />
                  </label>
                  <input
                    type="text"
                    maxLength={300}
                    value={draft.announcementText}
                    onChange={(e) =>
                      setDraft({ ...draft, announcementText: e.target.value })
                    }
                    placeholder="e.g. Tonight 8:00 PM Live Cricket HD on Sports Bouquet!"
                    className="w-full bg-slate-900 border border-slate-700/80 focus:border-amber-400 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none"
                  />
                </div>

                {/* Maintenance Mode */}
                <div className="p-3.5 rounded-2xl bg-rose-950/20 border border-rose-500/25 space-y-2.5">
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <span className="flex items-center gap-2 text-xs font-bold text-rose-300">
                      <Wrench className="w-4 h-4" />
                      Maintenance Mode (Pauses Public &amp; Client Access; Admin Stays Live)
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.maintenanceMode}
                      onChange={(e) =>
                        setDraft({ ...draft, maintenanceMode: e.target.checked })
                      }
                      className="w-4 h-4 accent-rose-500 rounded cursor-pointer"
                    />
                  </label>
                  <input
                    type="text"
                    maxLength={300}
                    value={draft.maintenanceMessage}
                    onChange={(e) =>
                      setDraft({ ...draft, maintenanceMessage: e.target.value })
                    }
                    placeholder="Scheduled maintenance message shown to visitors..."
                    className="w-full bg-slate-950/90 border border-rose-500/25 focus:border-rose-400 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none"
                  />
                </div>
              </div>

              {/* Security, Anti-Scrape & Viewer Limits Card */}
              <div className="rounded-3xl nexus-card-premium p-5 space-y-4">
                <div className="flex items-center gap-2.5 border-b border-slate-800/80 pb-3">
                  <Shield className="w-4 h-4 text-emerald-400" />
                  <h2 className="text-sm font-bold text-white">
                    Pro Security, Stream Protection &amp; Capacity Controls
                  </h2>
                </div>

                <div className="space-y-2.5">
                  {[
                    {
                      key: 'hideUpstreamUrlsFromClients' as const,
                      title: 'Anti-Scrape Stream URL Protection (Hide Raw Upstream URLs)',
                      desc: 'Forces XOR stream proxy for Public/Clients and strips raw upstream M3U8/MPD/DRM URLs from API responses.',
                    },
                    {
                      key: 'enforceAdultFilterOnPublic' as const,
                      title: 'Enforce 18+ Parental Filter on Public Viewers',
                      desc: 'Automatically blocks 18+ censored channels & adult bouquets for unauthenticated Public visitors.',
                    },
                    {
                      key: 'allowPublicPortalSwitch' as const,
                      title: 'Allow Viewers to Switch Between Published Bouquets',
                      desc: 'Shows a bouquet/playlist selector in the header when multiple portals are published.',
                    },
                    {
                      key: 'allowPublicM3uDownload' as const,
                      title: 'Allow Public M3U Playlist Export (/playlist.m3u)',
                      desc: 'Permits unauthenticated Public visitors to copy/open /playlist.m3u in VLC, TiviMate, or OTT Navigator.',
                    },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex items-start justify-between gap-3 p-3 rounded-2xl bg-slate-950/70 border border-slate-800/90 hover:border-slate-700 cursor-pointer"
                    >
                      <div>
                        <div className="text-xs font-bold text-slate-100">
                          {item.title}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                          {item.desc}
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(draft[item.key])}
                        onChange={(e) =>
                          setDraft({ ...draft, [item.key]: e.target.checked })
                        }
                        className="mt-0.5 w-4 h-4 accent-emerald-500 rounded cursor-pointer shrink-0"
                      />
                    </label>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Max Simultaneous Public Viewers (0 = Unlimited)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100000}
                      value={draft.maxPublicViewers}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          maxPublicViewers: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Default Landing Portal for Viewers
                    </label>
                    <select
                      value={draft.defaultPortalId || ''}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          defaultPortalId: e.target.value || null,
                        })
                      }
                      className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                    >
                      <option value="">Follow Active Host Portal</option>
                      {portalsState.portals.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.channelCount} ch)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </div>

            {/* Published Portals / Bouquets Selector */}
            <div className="rounded-3xl nexus-card-premium p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-800/80 pb-3">
                <div className="flex items-center gap-2.5">
                  <Layers className="w-4 h-4 text-indigo-400" />
                  <div>
                    <h2 className="text-sm font-bold text-white">
                      Published Portals &amp; M3U Bouquets Visibility
                    </h2>
                    <p className="text-xs text-slate-400">
                      Control which Stalker / M3U playlists Public &amp; Client viewers can
                      watch. MACs &amp; provider URLs are always redacted.
                    </p>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-950/80 border border-slate-800 text-xs font-semibold text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={publishAllPortals}
                    onChange={(e) => setPublishAllPortals(e.target.checked)}
                    className="w-4 h-4 accent-sky-500 rounded cursor-pointer"
                  />
                  <span>Publish All Connected Portals</span>
                </label>
              </div>

              {portalsState.portals.length === 0 ? (
                <div className="p-6 text-center rounded-2xl bg-slate-950/60 border border-slate-800/80">
                  <p className="text-xs text-slate-400 mb-3">
                    No Stalker Portals or M3U Playlists connected yet. Add an M3U playlist or
                    Stalker Portal first!
                  </p>
                  <button
                    type="button"
                    onClick={onGoToPortals}
                    className="nexus-press inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-500 text-slate-950 font-bold text-xs cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Go to Portals &amp; Import M3U</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {portalsState.portals.map((p) => {
                    const checked =
                      publishAllPortals || draft.allowedPortalIds.includes(p.id);
                    return (
                      <label
                        key={p.id}
                        className={`flex items-center justify-between gap-3 p-3.5 rounded-2xl border transition ${
                          publishAllPortals
                            ? 'bg-slate-950/50 border-slate-800 opacity-80'
                            : checked
                            ? 'bg-sky-500/10 border-sky-500/40 cursor-pointer'
                            : 'bg-slate-950/70 border-slate-800/80 cursor-pointer hover:border-slate-700'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-white truncate">
                              {p.name}
                            </span>
                            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                              {p.type}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {p.channelCount.toLocaleString()} channels
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          disabled={publishAllPortals}
                          checked={checked}
                          onChange={() => handleTogglePublishedPortal(p.id)}
                          className="w-4 h-4 accent-sky-500 rounded cursor-pointer shrink-0"
                        />
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Save Bar */}
            <div className="flex items-center justify-end gap-3">
              <button
                type="submit"
                disabled={savingServer}
                className="nexus-press inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 text-white font-bold text-sm shadow-[0_10px_30px_-8px_rgba(56,189,248,0.6)] cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{savingServer ? 'Saving Configuration...' : 'Save Server & Branding Settings'}</span>
              </button>
            </div>
          </form>
        )}

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 2: PRO CLIENT SUBSCRIBER ACCOUNT MANAGER
        ═══════════════════════════════════════════════════════════════════════ */}
        {subTab === 'clients' && (
          <div className="space-y-5">
            {/* Create Client Account Card */}
            <form
              onSubmit={handleCreateClient}
              className="rounded-3xl nexus-card-premium p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
                <div className="flex items-center gap-2.5">
                  <UserPlus className="w-4 h-4 text-emerald-400" />
                  <div>
                    <h2 className="text-sm font-bold text-white">
                      Create Client / Subscriber Account
                    </h2>
                    <p className="text-xs text-slate-400">
                      Each client gets Web STB login credentials + a revocable personal M3U
                      link (<code className="text-sky-300">/playlist.m3u?ctoken=...</code>).
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Client Username *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={40}
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    placeholder="e.g. vip_rahim"
                    className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Client Password *
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      required
                      minLength={4}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3 py-2 text-sm font-mono text-emerald-300 outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setNewPassword(generateClientPassword())}
                      className="px-2.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
                      title="Generate random password"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Subscription Duration
                  </label>
                  <select
                    value={newDurationDays}
                    onChange={(e) => setNewDurationDays(Number(e.target.value))}
                    className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                  >
                    <option value={1}>24-Hour Trial (1 Day)</option>
                    <option value={7}>7 Days</option>
                    <option value={30}>1 Month (30 Days)</option>
                    <option value={90}>3 Months (90 Days)</option>
                    <option value={180}>6 Months (180 Days)</option>
                    <option value={365}>1 Year (365 Days)</option>
                    <option value={0}>Unlimited (Never Expires)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Max Concurrent Devices
                  </label>
                  <select
                    value={newMaxConnections}
                    onChange={(e) => setNewMaxConnections(Number(e.target.value))}
                    className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                  >
                    <option value={1}>1 Device</option>
                    <option value={2}>2 Devices</option>
                    <option value={3}>3 Devices</option>
                    <option value={5}>5 Devices</option>
                    <option value={10}>10 Devices</option>
                    <option value={0}>Unlimited Devices</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Display Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={newDisplayName}
                    onChange={(e) => setNewDisplayName(e.target.value)}
                    placeholder="Customer full name"
                    className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Admin Note (Phone / Plan)
                  </label>
                  <input
                    type="text"
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    placeholder="Optional note"
                    className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                  />
                </div>

                <div className="flex items-center gap-4 py-2">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newAllowM3u}
                      onChange={(e) => setNewAllowM3u(e.target.checked)}
                      className="w-4 h-4 accent-sky-500 rounded cursor-pointer"
                    />
                    <span>Allow M3U</span>
                  </label>

                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newAllowAdult}
                      onChange={(e) => setNewAllowAdult(e.target.checked)}
                      className="w-4 h-4 accent-rose-500 rounded cursor-pointer"
                    />
                    <span>Allow 18+</span>
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={creatingClient}
                  className="nexus-press w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{creatingClient ? 'Creating...' : 'Create & Copy Credentials'}</span>
                </button>
              </div>
            </form>

            {/* Client Accounts Directory */}
            <div className="rounded-3xl nexus-card-premium p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-sky-400" />
                  <h2 className="text-sm font-bold text-white">
                    Managed Client Accounts ({filteredClients.length})
                  </h2>
                </div>

                <div className="relative w-full sm:w-72">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={clientSearch}
                    onChange={(e) => setClientSearch(e.target.value)}
                    placeholder="Search username, note, IP..."
                    className="w-full bg-slate-950/90 border border-slate-700/80 focus:border-sky-500 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white outline-none"
                  />
                </div>
              </div>

              {filteredClients.length === 0 ? (
                <div className="p-8 text-center rounded-2xl bg-slate-950/60 border border-slate-800/80 text-xs text-slate-400">
                  No client accounts yet. Use the form above to create subscriber logins with
                  expiry &amp; personal M3U links.
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredClients.map((c) => {
                    const clientM3uUrl = `${origin}/playlist.m3u?ctoken=${encodeURIComponent(
                      c.playlistToken
                    )}`;
                    const isEditing = editingClientId === c.id;
                    return (
                      <div
                        key={c.id}
                        className="p-4 rounded-2xl bg-slate-950/75 border border-slate-800/90 hover:border-slate-700/80 transition space-y-3"
                      >
                        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-extrabold text-white font-mono">
                                {c.username}
                              </span>
                              {c.displayName && c.displayName !== c.username && (
                                <span className="text-xs text-slate-400">
                                  ({c.displayName})
                                </span>
                              )}
                              <span
                                className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                                  !c.enabled
                                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                    : c.isExpired
                                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                }`}
                              >
                                {!c.enabled
                                  ? 'Suspended'
                                  : c.isExpired
                                  ? 'Expired'
                                  : 'Active'}
                              </span>
                              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-900 text-sky-300 border border-slate-700">
                                Connections: {c.activeConnections}/
                                {c.maxConnections === 0 ? '∞' : c.maxConnections}
                              </span>
                              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-900 text-slate-300 border border-slate-700">
                                {formatExpiryBadge(c.expiresAt, c.isExpired)}
                              </span>
                              {c.allowAdult && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/25">
                                  18+ Allowed
                                </span>
                              )}
                            </div>

                            <div className="text-[11px] text-slate-400 flex items-center gap-3 flex-wrap">
                              <span>
                                Last seen: <strong>{formatRelativeTime(c.lastSeenAt)}</strong>
                              </span>
                              {c.lastIp && (
                                <span>
                                  Last IP:{' '}
                                  <code className="text-slate-300 font-mono">{c.lastIp}</code>
                                </span>
                              )}
                              {c.note && <span className="text-amber-300/90">• {c.note}</span>}
                            </div>
                          </div>

                          {/* Action Toolbar */}
                          <div className="flex flex-wrap items-center gap-1.5">
                            {c.allowM3u && (
                              <button
                                type="button"
                                onClick={() =>
                                  copyText(`m3u_${c.id}`, clientM3uUrl, `${c.username} M3U URL`)
                                }
                                className="nexus-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 text-xs font-semibold cursor-pointer"
                              >
                                {copiedKey === `m3u_${c.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                                <span>Copy M3U</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateClient(
                                  c,
                                  { extendDays: 30, enabled: true },
                                  `Extended "${c.username}" by +30 days!`
                                )
                              }
                              className="nexus-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-xs font-semibold cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>+30d</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                if (isEditing) {
                                  setEditingClientId(null);
                                } else {
                                  setEditingClientId(c.id);
                                  setResetPasswordInput('');
                                  setEditMaxConns(c.maxConnections);
                                }
                              }}
                              className="nexus-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 text-xs font-semibold cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateClient(
                                  c,
                                  { enabled: !c.enabled },
                                  c.enabled
                                    ? `Suspended "${c.username}".`
                                    : `Re-activated "${c.username}".`
                                )
                              }
                              className={`nexus-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                                c.enabled
                                  ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border-amber-500/30'
                                  : 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-500/30'
                              }`}
                            >
                              {c.enabled ? (
                                <>
                                  <UserX className="w-3.5 h-3.5" />
                                  <span>Suspend</span>
                                </>
                              ) : (
                                <>
                                  <UserCheck className="w-3.5 h-3.5" />
                                  <span>Activate</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleDeleteClient(c)}
                              className="nexus-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-xs font-semibold cursor-pointer"
                              title="Delete client"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Inline Edit Drawer */}
                        {isEditing && (
                          <div className="pt-3 border-t border-slate-800/80 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                                Reset Password (leave blank to keep)
                              </label>
                              <input
                                type="text"
                                value={resetPasswordInput}
                                onChange={(e) => setResetPasswordInput(e.target.value)}
                                placeholder="New password..."
                                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-white outline-none"
                              />
                            </div>

                            <div>
                              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                                Max Connections (0 = Unlimited)
                              </label>
                              <input
                                type="number"
                                min={0}
                                max={1000}
                                value={editMaxConns}
                                onChange={(e) =>
                                  setEditMaxConns(Math.max(0, Number(e.target.value) || 0))
                                }
                                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-white outline-none"
                              />
                            </div>

                            <div className="flex items-center gap-3 py-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateClient(
                                    c,
                                    { allowM3u: !c.allowM3u },
                                    `Updated M3U access for "${c.username}".`
                                  )
                                }
                                className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                              >
                                M3U: {c.allowM3u ? 'ON' : 'OFF'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateClient(
                                    c,
                                    { allowAdult: !c.allowAdult },
                                    `Updated 18+ filter for "${c.username}".`
                                  )
                                }
                                className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                              >
                                18+: {c.allowAdult ? 'ON' : 'OFF'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateClient(
                                    c,
                                    { regeneratePlaylistToken: true },
                                    `Rotated M3U token for "${c.username}".`
                                  )
                                }
                                className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-amber-300 cursor-pointer"
                                title="Invalidate old M3U link and issue a new one"
                              >
                                Rotate Token
                              </button>
                            </div>

                            <div className="flex items-center gap-2 justify-end">
                              <button
                                type="button"
                                onClick={async () => {
                                  await handleUpdateClient(
                                    c,
                                    {
                                      ...(resetPasswordInput.trim()
                                        ? { password: resetPasswordInput.trim() }
                                        : {}),
                                      maxConnections: editMaxConns,
                                    },
                                    `Saved changes for "${c.username}".`
                                  );
                                  setEditingClientId(null);
                                }}
                                className="px-4 py-1.5 rounded-xl bg-sky-500 text-slate-950 font-bold text-xs cursor-pointer"
                              >
                                Save Client
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 3: LIVE CONNECTED VIEWERS MONITOR & IP FIREWALL
        ═══════════════════════════════════════════════════════════════════════ */}
        {subTab === 'viewers' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Active Viewers Table */}
            <div className="lg:col-span-2 rounded-3xl nexus-card-premium p-5 space-y-4">
              <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
                <div className="flex items-center gap-2.5">
                  <Eye className="w-4 h-4 text-emerald-400" />
                  <div>
                    <h2 className="text-sm font-bold text-white">
                      Real-Time Active Viewers &amp; Streams (
                      {overview?.activeViewers.length || 0})
                    </h2>
                    <p className="text-xs text-slate-400">
                      Auto-updates every 8 seconds. Kick sessions or block abusive IPs
                      instantly.
                    </p>
                  </div>
                </div>
              </div>

              {(overview?.activeViewers || []).length === 0 ? (
                <div className="p-8 text-center rounded-2xl bg-slate-950/60 border border-slate-800/80 text-xs text-slate-400">
                  No active viewers in the last 3 minutes.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {(overview?.activeViewers || []).map((v) => (
                    <div
                      key={v.viewerKey}
                      className="p-3.5 rounded-2xl bg-slate-950/75 border border-slate-800/90 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                              v.role === 'admin'
                                ? 'bg-sky-500/20 text-sky-300 border-sky-400/35'
                                : v.role === 'client'
                                ? 'bg-amber-500/20 text-amber-300 border-amber-400/35'
                                : 'bg-emerald-500/20 text-emerald-300 border-emerald-400/35'
                            }`}
                          >
                            {v.role}
                          </span>
                          <span className="text-xs font-bold text-white">{v.username}</span>
                          <span className="text-[11px] font-mono text-slate-400">
                            {v.ip}
                          </span>
                          <span className="text-[10px] px-2 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-800">
                            {v.deviceLabel}
                          </span>
                        </div>

                        <div className="text-xs text-slate-300 flex items-center gap-2 flex-wrap">
                          {v.channelName ? (
                            <span>
                              Watching:{' '}
                              <strong className="text-sky-300">{v.channelName}</strong>
                              {v.portalName ? ` (${v.portalName})` : ''}
                            </span>
                          ) : (
                            <span className="text-slate-400">Browsing Guide / Idle</span>
                          )}
                          {v.deliveryMode && (
                            <span className="text-[10px] font-mono text-indigo-300">
                              • {v.deliveryMode}
                            </span>
                          )}
                          <span className="text-[11px] text-slate-500">
                            • Active {formatRelativeTime(v.lastSeenAt)}
                          </span>
                        </div>
                      </div>

                      {v.role !== 'admin' && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleKickViewer(v.viewerKey, v.username)}
                            className="nexus-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-xs font-semibold cursor-pointer"
                          >
                            <Power className="w-3.5 h-3.5" />
                            <span>Kick</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleBlockIp(v.ip)}
                            className="nexus-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-xs font-semibold cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            <span>Ban IP</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* IP Firewall Card */}
            <div className="rounded-3xl nexus-card-premium p-5 space-y-4">
              <div className="flex items-center gap-2.5 border-b border-slate-800/80 pb-3">
                <ShieldAlert className="w-4 h-4 text-rose-400" />
                <div>
                  <h2 className="text-sm font-bold text-white">IP Firewall Blocklist</h2>
                  <p className="text-xs text-slate-400">
                    Blocked IPs are denied Web &amp; M3U access immediately.
                  </p>
                </div>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualBlockIp}
                  onChange={(e) => setManualBlockIp(e.target.value)}
                  placeholder="Enter IP (e.g. 203.0.113.9)"
                  className="flex-1 bg-slate-950/90 border border-slate-700/80 focus:border-rose-500 rounded-xl px-3 py-2 text-xs font-mono text-white outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleBlockIp(manualBlockIp)}
                  className="nexus-press px-3.5 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/35 text-xs font-bold cursor-pointer"
                >
                  Block
                </button>
              </div>

              <div className="space-y-2 max-h-80 overflow-y-auto nexus-scrollbar">
                {(overview?.publicServer.blockedIps || []).length === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-6">
                    No blocked IP addresses.
                  </p>
                ) : (
                  (overview?.publicServer.blockedIps || []).map((ip) => (
                    <div
                      key={ip}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/80 border border-slate-800"
                    >
                      <code className="text-xs font-mono text-rose-300">{ip}</code>
                      <button
                        type="button"
                        onClick={() => handleUnblockIp(ip)}
                        className="text-xs font-semibold text-sky-400 hover:text-sky-300 cursor-pointer"
                      >
                        Unblock
                      </button>
                    </div>
                  ))
                )}
              </div>

              {stats?.callerIp && (
                <div className="pt-2 border-t border-slate-800/80 text-[11px] text-slate-500 flex items-center justify-between">
                  <span>Your current session IP:</span>
                  <code className="font-mono text-slate-300">{stats.callerIp}</code>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
