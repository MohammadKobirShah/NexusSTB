import React, { useEffect, useState } from 'react';
import {
  Plug,
  Sparkles,
  RefreshCw,
  Trash2,
  CheckCircle2,
  Sliders,
  UserCheck,
  Copy,
  Check,
  FileUp,
  Tv,
  AlertTriangle,
  Wand2,
  Edit3,
  Globe,
  Activity,
} from 'lucide-react';
import { api } from '../api';
import type {
  BatchProxyScanResponse,
  ComputedDeviceInfo,
  PortalConfig,
  PortalProxyMode,
  PortalsState,
  ProxyTestResult,
  UserState,
} from '../types';
import { formatIsoInLocalTz } from '../timezone';

const STB_MODELS = [
  'MAG250',
  'MAG254',
  'MAG256',
  'MAG270',
  'MAG275',
  'MAG322',
  'MAG324',
  'MAG349',
  'MAG351',
  'MAG420',
  'MAG424',
  'MAG520',
  'MAG524',
];

const CLOUDFLARE_WORKER_RELAY_SCRIPT = `export default {
  async fetch(request) {
    const u = new URL(request.url);
    const target = u.searchParams.get("url");
    if (!target) return new Response("NexusSTB Relay Ready", { status: 200 });
    const h = new Headers();
    for (const [k, v] of request.headers.entries()) {
      if (!/^(host|cf-|x-forwarded-|cdn-loop)/i.test(k)) h.set(k, v);
    }
    const cookie = request.headers.get("x-forwarded-cookie") || request.headers.get("cookie");
    const referer = request.headers.get("x-forwarded-referer") || request.headers.get("referer");
    const ua = request.headers.get("x-forwarded-user-agent") || request.headers.get("user-agent");
    if (cookie) h.set("Cookie", cookie);
    if (referer) h.set("Referer", referer);
    if (ua) h.set("User-Agent", ua);
    return fetch(target, {
      method: request.method,
      headers: h,
      body: request.method !== "GET" && request.method !== "HEAD" ? request.body : undefined,
      redirect: "follow",
    });
  },
};`;

interface PortalManagerProps {
  portalsState: PortalsState;
  activePortal: PortalConfig | null;
  user?: UserState | null;
  onStateUpdated: (nextState: PortalsState, openTv?: boolean) => void;
  showToast: (type: 'success' | 'error', msg: string) => void;
}

function formatMacInput(raw: string): string {
  const sepMatch = raw.match(/([0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5})/);
  if (sepMatch) {
    return sepMatch[1].replace(/-/g, ':').toUpperCase();
  }
  const stripped = raw.replace(/^(?:mac\s*address|mac)\s*[:=-]\s*/i, '');
  const hex = stripped.replace(/[^0-9A-Fa-f]/g, '').slice(0, 12).toUpperCase();
  return (hex.match(/.{1,2}/g) || []).join(':');
}

function cleanPortalUrlInput(raw: string): string {
  let clean = raw.trim();
  const mdMatch = clean.match(/\]\((https?:\/\/[^)\s]+)\)/i);
  if (mdMatch) {
    clean = mdMatch[1];
  } else {
    const httpMatch = clean.match(/(https?:\/\/[^\s<>"')\]`]+)/i);
    if (httpMatch && clean.startsWith('[')) {
      clean = httpMatch[1];
    }
  }
  return clean.replace(/^(?:portal\s*url|url)\s*[:=-]\s*/i, '').trim();
}

function cleanDeviceInput(raw: string): string {
  return raw
    .replace(
      /^(?:serial\s*number|serial|sn_cut|sn|device\s*id\s*[12]?|device_id2?|dev\s*id\s*[12]?|signature|sig)\s*[:=-]\s*/i,
      ''
    )
    .replace(/^[:=\-\s"'`]+|[\s"'`]+$/g, '');
}

function parseSmartStalkerBlock(text: string): {
  url?: string;
  mac?: string;
  sn?: string;
  deviceId?: string;
  deviceId2?: string;
  signature?: string;
} | null {
  if (!text) return null;
  const urlMatch =
    text.match(/\]\((https?:\/\/[^)\s]+)\)/i) ||
    text.match(/(https?:\/\/[^\s<>"')\]`]+)/i);
  const macMatch = text.match(/([0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5})/);

  // Only treat as a multi-field credential block if at least 2 distinct fields are present
  const snMatch = text.match(/\b(?:serial\s*number|sn_cut|sn)\s*[:=-]\s*([A-Za-z0-9]{8,32})\b/i);
  const dev1Match = text.match(
    /\b(?:device\s*id\s*1|device_id\b|dev\s*id\s*1)\s*[:=-]\s*([0-9A-Fa-f]{32,64})\b/i
  );
  const dev2Match = text.match(
    /\b(?:device\s*id\s*2|device_id2|dev\s*id\s*2)\s*[:=-]\s*([0-9A-Fa-f]{32,64})\b/i
  );
  const sigMatch = text.match(/\b(?:signature|sig)\s*[:=-]\s*([0-9A-Fa-f]{32,64})\b/i);

  const count =
    Number(Boolean(urlMatch)) +
    Number(Boolean(macMatch)) +
    Number(Boolean(snMatch)) +
    Number(Boolean(dev1Match)) +
    Number(Boolean(dev2Match));

  if (count < 2) return null;

  return {
    url: urlMatch ? urlMatch[1].trim() : undefined,
    mac: macMatch ? macMatch[1].replace(/-/g, ':').toUpperCase() : undefined,
    sn: snMatch ? snMatch[1].toUpperCase() : undefined,
    deviceId: dev1Match ? dev1Match[1].toUpperCase() : undefined,
    deviceId2: dev2Match ? dev2Match[1].toUpperCase() : undefined,
    signature: sigMatch ? sigMatch[1].toUpperCase() : undefined,
  };
}

function randomMagMac(): string {
  const randByte = () =>
    Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `00:1A:79:${randByte()}:${randByte()}:${randByte()}`;
}

export const PortalManager: React.FC<PortalManagerProps> = ({
  portalsState,
  activePortal,
  user,
  onStateUpdated,
  showToast,
}) => {
  const [editingId, setEditingId] = useState<string>('');
  const [name, setName] = useState('');
  const [model, setModel] = useState('MAG250');
  const [url, setUrl] = useState('');
  const [mac, setMac] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(true);
  const [snCut, setSnCut] = useState('');
  const [signature, setSignature] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [deviceId2, setDeviceId2] = useState('');
  const [proxyMode, setProxyMode] = useState<PortalProxyMode>('inherit');
  const [proxyUrl, setProxyUrl] = useState('');
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestInfo, setProxyTestInfo] = useState<ProxyTestResult | null>(null);
  const [firewallBlockError, setFirewallBlockError] = useState<string | null>(null);
  const [showWorkerHelper, setShowWorkerHelper] = useState(false);
  const [copiedWorkerCode, setCopiedWorkerCode] = useState(false);
  const [showPortalBatchScanner, setShowPortalBatchScanner] = useState(false);
  const [portalBatchText, setPortalBatchText] = useState('');
  const [scanningPortalBatch, setScanningPortalBatch] = useState(false);
  const [portalBatchResult, setPortalBatchResult] = useState<BatchProxyScanResponse | null>(null);
  const [computedPreview, setComputedPreview] = useState<ComputedDeviceInfo | null>(null);

  const applySmartBlockIfPresent = (rawText: string): boolean => {
    const parsed = parseSmartStalkerBlock(rawText);
    if (!parsed) return false;
    if (parsed.url) {
      setUrl(parsed.url);
      if (!name.trim()) {
        try {
          setName(new URL(parsed.url).hostname);
        } catch {
          // keep blank
        }
      }
    }
    if (parsed.mac) setMac(parsed.mac);
    if (parsed.sn) {
      setSnCut(parsed.sn);
      setShowAdvanced(true);
    }
    if (parsed.deviceId) {
      setDeviceId(parsed.deviceId);
      setShowAdvanced(true);
    }
    if (parsed.deviceId2) {
      setDeviceId2(parsed.deviceId2);
      setShowAdvanced(true);
    }
    if (parsed.signature) {
      setSignature(parsed.signature);
      setShowAdvanced(true);
    }
    showToast('success', 'Auto-filled Portal URL, MAC, SN & Device IDs!');
    return true;
  };

  const [connecting, setConnecting] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  // M3U Import Form
  const [m3uName, setM3uName] = useState('');
  const [m3uUrl, setM3uUrl] = useState('');
  const [m3uProxyUrl, setM3uProxyUrl] = useState('');
  const [m3uContent, setM3uContent] = useState('');
  const [importingM3u, setImportingM3u] = useState(false);

  const [copiedToken, setCopiedToken] = useState(false);
  const [confirmWipeAll, setConfirmWipeAll] = useState(false);

  // Live preview of auto-computed MD5/SHA256 device identifiers when typing MAC
  useEffect(() => {
    if (mac.length !== 17) {
      setComputedPreview(null);
      return;
    }
    const timer = window.setTimeout(() => {
      api
        .computeDevice(mac, model, {
          sn_cut: snCut,
          device_id: deviceId,
          device_id2: deviceId2,
          signature,
        })
        .then((res) => setComputedPreview(res.device))
        .catch(() => {});
    }, 200);
    return () => window.clearTimeout(timer);
  }, [mac, model, snCut, deviceId, deviceId2, signature]);

  const populateForEdit = (p: PortalConfig) => {
    setEditingId(p.id);
    setName(p.name);
    setModel(p.model || 'MAG250');
    setUrl(p.url);
    setMac(p.mac);
    setSnCut(p.extras?.sn_cut || '');
    setSignature(p.extras?.signature || '');
    setDeviceId(p.extras?.device_id || '');
    setDeviceId2(p.extras?.device_id2 || '');
    setProxyMode(p.proxyMode || (p.proxyUrl ? 'custom' : 'inherit'));
    setProxyUrl(p.proxyUrl || '');
    setProxyTestInfo(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const resetForm = () => {
    setEditingId('');
    setName('');
    setModel('MAG250');
    setUrl('');
    setMac('');
    setSnCut('');
    setSignature('');
    setDeviceId('');
    setDeviceId2('');
    setProxyMode('inherit');
    setProxyUrl('');
    setProxyTestInfo(null);
    setFirewallBlockError(null);
    setShowWorkerHelper(false);
  };

  const handleTestPortalProxy = async () => {
    const targetProxy =
      proxyMode === 'custom'
        ? proxyUrl.trim()
        : user?.outboundProxy?.enabled
          ? user.outboundProxy.url
          : '';
    if (!targetProxy) {
      showToast('error', 'Enter a Custom Proxy URL first (or enable Global Proxy in Settings).');
      return;
    }
    setTestingProxy(true);
    setProxyTestInfo(null);
    try {
      const res = await api.testProxy({
        proxyUrl: targetProxy,
        targetUrl: url.trim() || undefined,
      });
      setProxyTestInfo(res);
      if (proxyMode === 'custom' && res.normalizedUrl) {
        setProxyUrl(res.normalizedUrl);
      }
      showToast(
        'success',
        res.exitIp
          ? `Proxy OK (${res.protocol} • ${res.latencyMs}ms • Exit IP ${res.exitIp}${res.country ? ` ${res.country}` : ''})!`
          : `Proxy reached portal (${res.protocol} • ${res.latencyMs}ms • HTTP ${res.statusCode})!`
      );
    } catch (err) {
      showToast('error', (err as Error).message || 'Proxy test failed');
    } finally {
      setTestingProxy(false);
    }
  };

  const handleConnectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedUrl = cleanPortalUrlInput(url);
    let effectiveName = name.trim();
    if (!effectiveName && cleanedUrl) {
      try {
        const withProto = /^https?:\/\//i.test(cleanedUrl)
          ? cleanedUrl
          : `http://${cleanedUrl}`;
        effectiveName = new URL(withProto).hostname;
      } catch {
        effectiveName = 'Stalker Portal';
      }
    }

    const effectiveProxyMode: PortalProxyMode =
      proxyMode === 'direct'
        ? 'direct'
        : proxyUrl.trim()
          ? 'custom'
          : proxyMode;

    setConnecting(true);
    setFirewallBlockError(null);
    try {
      const res = await api.connectPortal({
        id: editingId || undefined,
        name: effectiveName,
        url: cleanedUrl,
        mac: formatMacInput(mac),
        model,
        sn_cut: cleanDeviceInput(snCut),
        signature: cleanDeviceInput(signature),
        device_id: cleanDeviceInput(deviceId),
        device_id2: cleanDeviceInput(deviceId2),
        proxyMode: effectiveProxyMode,
        proxyUrl: effectiveProxyMode === 'custom' ? proxyUrl.trim() : '',
      });
      onStateUpdated(res.state, res.syncedCount > 0);
      resetForm();
      if (res.syncWarning) {
        showToast('error', res.syncWarning);
      } else {
        showToast(
          'success',
          `Connected "${effectiveName}" — synced ${res.syncedCount.toLocaleString()} channels!`
        );
      }
    } catch (err) {
      const errMsg = (err as Error).message || 'Stalker handshake failed';
      if (/403|cloudflare|firewall|region/i.test(errMsg)) {
        setFirewallBlockError(errMsg);
        if (proxyMode === 'inherit' && !user?.outboundProxy?.enabled) {
          setProxyMode('custom');
        }
      }
      showToast('error', errMsg);
    } finally {
      setConnecting(false);
    }
  };

  const handleConnectDemo = async () => {
    setDemoLoading(true);
    try {
      const res = await api.connectDemoPortal();
      onStateUpdated(res.state, true);
      showToast(
        'success',
        `Demo STB Bouquet connected with ${res.syncedCount} live test channels!`
      );
    } catch (err) {
      showToast('error', (err as Error).message || 'Failed to launch Demo Portal');
    } finally {
      setDemoLoading(false);
    }
  };

  const handleImportM3u = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveName = m3uName.trim() || 'Kodi / Custom M3U';
    setImportingM3u(true);
    try {
      let res;
      try {
        res = await api.importM3u({
          name: effectiveName,
          url: m3uUrl,
          content: m3uContent,
          proxyMode: m3uProxyUrl.trim() ? 'custom' : 'inherit',
          proxyUrl: m3uProxyUrl.trim() || undefined,
        });
      } catch (serverErr) {
        // Fallback: if Remote M3U URL is on the user's home LAN / local DNS (e.g. tv.home.*)
        // or unreachable from cloud egress, download directly in the browser and upload content!
        if (m3uUrl.trim() && !m3uContent.trim() && !m3uProxyUrl.trim()) {
          const browserFetch = await fetch(m3uUrl.trim());
          if (!browserFetch.ok) {
            throw serverErr;
          }
          const browserText = await browserFetch.text();
          res = await api.importM3u({
            name: effectiveName,
            url: m3uUrl.trim(),
            content: browserText,
          });
        } else {
          throw serverErr;
        }
      }
      onStateUpdated(res.state, true);
      setM3uName('');
      setM3uUrl('');
      setM3uProxyUrl('');
      setM3uContent('');
      showToast(
        'success',
        `Imported "${effectiveName}" (${res.syncedCount.toLocaleString()} channels)!`
      );
    } catch (err) {
      showToast('error', (err as Error).message || 'M3U import failed');
    } finally {
      setImportingM3u(false);
    }
  };

  const handleResync = async (portalId: string) => {
    setSyncingId(portalId);
    try {
      const targetPortal = portalsState.portals.find((x) => x.id === portalId);
      const m3uDirectUrl =
        user?.useClientIpLowLatency !== false &&
        targetPortal?.type === 'm3u' &&
        targetPortal?.proxyMode !== 'custom' &&
        targetPortal?.url.startsWith('http')
          ? targetPortal.url
          : undefined;
      const res = await api.syncPortal(portalId, m3uDirectUrl);
      onStateUpdated(res.state, false);
      showToast('success', `${res.count.toLocaleString()} channels synced!`);
    } catch (err) {
      showToast('error', (err as Error).message || 'Sync failed');
    } finally {
      setSyncingId(null);
    }
  };

  const handleDeletePortal = async (p: PortalConfig) => {
    try {
      const res = await api.deletePortal(p.id);
      onStateUpdated(res.state, false);
      showToast('success', `Removed portal "${p.name}".`);
    } catch (err) {
      showToast('error', (err as Error).message || 'Failed to delete portal');
    }
  };

  const handleWipeAll = async () => {
    try {
      const res = await api.clearAllPortals();
      setConfirmWipeAll(false);
      onStateUpdated(res.state, false);
      showToast('success', 'All portal credentials and cached channels wiped.');
    } catch (err) {
      showToast('error', (err as Error).message || 'Wipe failed');
    }
  };

  return (
    <div className="nexus-page-enter flex-1 overflow-y-auto p-4 sm:p-6 pb-24 md:pb-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Demo Quick-Start Banner */}
        <div className="rounded-2xl bg-gradient-to-r from-sky-500/15 via-indigo-500/15 to-purple-500/15 border border-sky-500/30 p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-500/20 border border-sky-500/30 flex items-center justify-center shrink-0 text-sky-300">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">
                Built-in Stalker Portal Simulator &amp; Test Bouquet
              </h3>
              <p className="text-xs text-slate-300/85 mt-0.5">
                Want to test handshake, EPG guide, XOR HLS proxy, and Web STB playback right away? Connect the built-in Demo STB Bouquet with 1 click.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={demoLoading}
            onClick={handleConnectDemo}
            className="shrink-0 px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow-lg shadow-sky-500/20 cursor-pointer transition"
          >
            {demoLoading ? (
              <span className="w-3.5 h-3.5 border-2 border-slate-950/30 border-t-slate-950 rounded-full animate-spin" />
            ) : (
              <Tv className="w-3.5 h-3.5" />
            )}
            <span>Connect Demo Bouquet</span>
          </button>
        </div>

        {/* Saved Portals List (Multi-Portal Switcher) */}
        {portalsState.portals.length > 0 && (
          <div className="rounded-3xl nexus-card-premium overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-950/50 border-b border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                Configured Portals ({portalsState.portals.length})
              </h2>
              <button
                type="button"
                onClick={() => setConfirmWipeAll(true)}
                className="text-xs font-semibold text-rose-400 hover:text-rose-300 flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete All
              </button>
            </div>

            <div className="divide-y divide-slate-800/80">
              {portalsState.portals.map((p) => {
                const isActive = p.id === portalsState.activePortalId;
                return (
                  <div
                    key={p.id}
                    className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      isActive ? 'bg-sky-500/5' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-white">{p.name}</span>
                        {isActive && (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                            Active
                          </span>
                        )}
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                          {p.type === 'm3u' ? 'M3U8' : p.model}
                        </span>
                        {!p.isDemo && p.proxyMode === 'custom' && p.proxyUrl && (
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30">
                            CUSTOM PROXY
                          </span>
                        )}
                        {!p.isDemo &&
                          (p.proxyMode || 'inherit') === 'inherit' &&
                          user?.outboundProxy?.enabled && (
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                              GLOBAL PROXY
                            </span>
                          )}
                        {!p.isDemo && p.proxyMode === 'direct' && (
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800/90 text-slate-400 border border-slate-700">
                            DIRECT
                          </span>
                        )}
                        <span className="text-xs text-sky-400 font-semibold">
                          {p.channelCount.toLocaleString()} channels
                        </span>
                      </div>
                      <div className="text-xs font-mono text-slate-400 truncate mt-1">
                        {p.mac} • {p.url}
                        {p.lastSyncedAt ? ` • Synced ${formatIsoInLocalTz(p.lastSyncedAt)}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      {!isActive && (
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await api.activatePortal(p.id);
                            onStateUpdated(res.state, false);
                            showToast('success', `Switched active portal to "${p.name}".`);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 text-xs font-semibold cursor-pointer"
                        >
                          Set Active
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={async () => {
                          if (!isActive) {
                            const res = await api.activatePortal(p.id);
                            onStateUpdated(res.state, true);
                          } else {
                            onStateUpdated(portalsState, true);
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Tv className="w-3.5 h-3.5" />
                        Watch TV
                      </button>

                      <button
                        type="button"
                        disabled={syncingId === p.id}
                        onClick={() => handleResync(p.id)}
                        title="Force Resync Channels"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            syncingId === p.id ? 'animate-spin text-sky-400' : ''
                          }`}
                        />
                      </button>

                      {p.type === 'stalker' && (
                        <button
                          type="button"
                          onClick={() => populateForEdit(p)}
                          title="Edit Portal Credentials"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleDeletePortal(p)}
                        title="Delete Portal"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 border border-slate-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Two-Column Forms: Stalker Portal Setup + Custom M3U Import */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Stalker Portal Setup Card (2/3 width) */}
          <div className="lg:col-span-2 rounded-3xl nexus-card-premium overflow-hidden">
            <div className="px-5 py-4 bg-slate-950/50 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-400 flex items-center justify-center">
                  <Plug className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-white">
                    {editingId ? 'Update Stalker Portal' : 'Add Stalker / Ministra Portal'}
                  </h2>
                  <p className="text-xs text-slate-400">
                    Automated MAG handshake, token verification &amp; channel sync
                  </p>
                </div>
              </div>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            <form onSubmit={handleConnectSubmit} className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Portal Name <span className="text-slate-500 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Auto-named from Portal URL if blank"
                    className="w-full bg-slate-950 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white placeholder:text-slate-600 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    STB Device Model
                  </label>
                  <select
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm text-white outline-none"
                  >
                    {STB_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5 gap-2">
                  <label className="block text-xs font-semibold text-slate-300">
                    Portal URL
                  </label>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const clip = await navigator.clipboard.readText();
                        if (!applySmartBlockIfPresent(clip) && clip.trim()) {
                          setUrl(cleanPortalUrlInput(clip));
                        }
                      } catch {
                        showToast(
                          'error',
                          'Paste your full credentials directly into the Portal URL field!'
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300 cursor-pointer"
                    title="Paste multi-line URL + MAC + SN + Device IDs from clipboard"
                  >
                    <Copy className="w-3 h-3" />
                    Smart Paste Full Credentials
                  </button>
                </div>
                <input
                  type="text"
                  required
                  value={url}
                  onPaste={(e) => {
                    const pasted = e.clipboardData.getData('text');
                    if (applySmartBlockIfPresent(pasted)) {
                      e.preventDefault();
                    }
                  }}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!applySmartBlockIfPresent(val)) {
                      setUrl(cleanPortalUrlInput(val));
                    }
                  }}
                  placeholder="http://tv.stream4k.cc/stalker_portal/c/"
                  className="w-full bg-slate-950 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm font-mono text-white placeholder:text-slate-600 outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-slate-300">
                    MAC Address
                  </label>
                  <button
                    type="button"
                    onClick={() => setMac(randomMagMac())}
                    className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
                  >
                    <Wand2 className="w-3 h-3" />
                    Generate 00:1A:79 MAC
                  </button>
                </div>
                <input
                  type="text"
                  required
                  value={mac}
                  onPaste={(e) => {
                    const pasted = e.clipboardData.getData('text');
                    if (applySmartBlockIfPresent(pasted)) {
                      e.preventDefault();
                    }
                  }}
                  onChange={(e) => setMac(formatMacInput(e.target.value))}
                  placeholder="00:1A:79:XX:XX:XX"
                  pattern="[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}"
                  className="w-full bg-slate-950 border border-slate-700/80 focus:border-sky-500 rounded-xl px-3.5 py-2 text-sm font-mono tracking-wider text-sky-300 placeholder:text-slate-600 outline-none"
                />
              </div>

              {/* Advanced Identifiers Toggle */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  <Sliders className="w-3.5 h-3.5 text-sky-400" />
                  <span>
                    {showAdvanced ? 'Hide' : 'Show'} Device Identifiers (SN / Device ID 1 &amp; 2 / Signature)
                  </span>
                </button>

                {showAdvanced && (
                  <div className="mt-3 pt-3 border-t border-dashed border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                        Serial Number / SN (13 chars)
                      </label>
                      <input
                        type="text"
                        value={snCut}
                        onChange={(e) => setSnCut(cleanDeviceInput(e.target.value))}
                        placeholder={computedPreview?.snCut || 'Auto (MD5 derived)'}
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 placeholder:text-slate-600 outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                        Signature (optional — auto-negotiated if blank)
                      </label>
                      <input
                        type="text"
                        value={signature}
                        onChange={(e) => setSignature(cleanDeviceInput(e.target.value))}
                        placeholder="Auto-negotiated (TiviMate / SHA256)"
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 placeholder:text-slate-600 outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                        Device ID 1
                      </label>
                      <input
                        type="text"
                        value={deviceId}
                        onChange={(e) => setDeviceId(cleanDeviceInput(e.target.value))}
                        placeholder={
                          computedPreview?.deviceId
                            ? `${computedPreview.deviceId.slice(0, 18)}...`
                            : 'Auto (SHA256 derived)'
                        }
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 placeholder:text-slate-600 outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                        Device ID 2
                      </label>
                      <input
                        type="text"
                        value={deviceId2}
                        onChange={(e) => setDeviceId2(cleanDeviceInput(e.target.value))}
                        placeholder={
                          computedPreview?.deviceId2
                            ? `${computedPreview.deviceId2.slice(0, 18)}...`
                            : 'Auto (Matches Device ID 1)'
                        }
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 placeholder:text-slate-600 outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Outbound Proxy Support (HTTP / HTTPS / SOCKS5 / Residential / Worker) */}
              <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Globe className="w-3.5 h-3.5 text-purple-400" />
                    <span className="text-xs font-semibold text-slate-200">
                      Outbound Proxy (HTTP / SOCKS5 / Residential / Worker)
                    </span>
                  </div>

                  <div className="flex items-center bg-slate-900 rounded-lg p-0.5 border border-slate-800 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setProxyMode('inherit');
                        setProxyTestInfo(null);
                      }}
                      className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                        proxyMode === 'inherit'
                          ? 'bg-sky-500/20 text-sky-300 border border-sky-500/35'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Global ({user?.outboundProxy?.enabled ? 'ON' : 'OFF'})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProxyMode('custom');
                        setProxyTestInfo(null);
                      }}
                      className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                        proxyMode === 'custom'
                          ? 'bg-purple-500/25 text-purple-200 border border-purple-400/40'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Custom Proxy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProxyMode('direct');
                        setProxyTestInfo(null);
                      }}
                      className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                        proxyMode === 'direct'
                          ? 'bg-slate-700/80 text-white border border-slate-600'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Direct
                    </button>
                  </div>
                </div>

                {firewallBlockError && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 space-y-2 text-xs">
                    <div className="flex items-start gap-2 text-amber-200">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <div className="font-bold text-amber-200">
                          Cloudflare / Region-Lock Blocked Server IP (HTTP 403)
                        </div>
                        <p className="text-[11px] text-amber-100/85 leading-relaxed">
                          This portal blocks cloud datacenter IPs (AWS / GCP / Render). Paste a{' '}
                          <span className="font-mono text-white">SOCKS5 / HTTP Residential Proxy</span>{' '}
                          below, <span className="font-bold text-white">OR</span> deploy a{' '}
                          <button
                            type="button"
                            onClick={() => setShowWorkerHelper((v) => !v)}
                            className="underline text-sky-300 hover:text-sky-200 font-semibold cursor-pointer"
                          >
                            100% Free Cloudflare Worker Relay
                          </button>{' '}
                          in 20 seconds and paste its{' '}
                          <span className="font-mono text-purple-200">https://...workers.dev/?url=</span>{' '}
                          link below!
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {proxyMode === 'custom' && (
                  <div className="space-y-2">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={proxyUrl}
                        onChange={(e) => {
                          setProxyUrl(e.target.value);
                          setProxyTestInfo(null);
                        }}
                        placeholder="socks5://user:pass@ip:port, ip:port:user:pass, or https://my-relay.workers.dev/?url="
                        className="flex-1 bg-slate-950 border border-slate-700/80 focus:border-purple-500 rounded-xl px-3 py-2 text-xs font-mono text-purple-200 placeholder:text-slate-600 outline-none"
                      />
                      <button
                        type="button"
                        disabled={testingProxy || !proxyUrl.trim()}
                        onClick={handleTestPortalProxy}
                        className="px-3.5 py-2 rounded-xl bg-purple-500/20 hover:bg-purple-500/30 disabled:opacity-45 border border-purple-400/35 text-purple-200 text-xs font-semibold flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition"
                      >
                        <Activity className={`w-3.5 h-3.5 ${testingProxy ? 'animate-pulse' : ''}`} />
                        <span>{testingProxy ? 'Testing...' : 'Test Proxy'}</span>
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span>
                        Supports <span className="font-mono text-slate-300">SOCKS5</span>,{' '}
                        <span className="font-mono text-slate-300">HTTP/HTTPS</span>,{' '}
                        <span className="font-mono text-slate-300">ip:port:user:pass</span> &amp;{' '}
                        <span className="font-mono text-slate-300">Cloudflare Worker</span>.
                      </span>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setShowPortalBatchScanner((v) => !v)}
                          className="text-purple-300 hover:text-purple-200 font-semibold cursor-pointer"
                        >
                          {showPortalBatchScanner ? 'Hide YAML Scanner' : 'Bulk Scan Clash YAML'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowWorkerHelper((v) => !v)}
                          className="text-sky-400 hover:text-sky-300 font-semibold cursor-pointer"
                        >
                          {showWorkerHelper
                            ? 'Hide Free Worker Script'
                            : 'Copy Free CF Worker Script'}
                        </button>
                      </div>
                    </div>

                    {showPortalBatchScanner && (
                      <div className="p-3 rounded-xl bg-slate-900/95 border border-purple-500/35 space-y-2 text-[11px]">
                        <div className="font-semibold text-purple-200">
                          Paste Clash YAML (<span className="font-mono">proxies:</span>) or Multi-Line Proxy List
                        </div>
                        <textarea
                          rows={4}
                          value={portalBatchText}
                          onChange={(e) => setPortalBatchText(e.target.value)}
                          placeholder={'proxies:\n  - name: "Server-1"\n    type: socks5\n    server: 103.x.x.x\n    port: 1080\n    username: "@bdiix_bypass"\n    password: "@bdiix_bypass"'}
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 font-mono text-[10px] text-slate-200 outline-none"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={scanningPortalBatch || !portalBatchText.trim()}
                            onClick={async () => {
                              setScanningPortalBatch(true);
                              setPortalBatchResult(null);
                              try {
                                const res = await api.testProxiesBatch({
                                  rawInput: portalBatchText,
                                  targetUrl: url.trim() || undefined,
                                });
                                setPortalBatchResult(res);
                                if (res.fastest) {
                                  setProxyUrl(res.fastest.proxyUrl);
                                  showToast(
                                    'success',
                                    `Found ${res.onlineCount}/${res.total} LIVE proxies! Auto-selected fastest: ${res.fastest.name} (${res.fastest.latencyMs}ms)`
                                  );
                                } else {
                                  showToast(
                                    'error',
                                    `0/${res.total} proxies reachable from this server network.`
                                  );
                                }
                              } catch (err) {
                                showToast('error', (err as Error).message || 'Scan failed');
                              } finally {
                                setScanningPortalBatch(false);
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-45 text-white font-semibold cursor-pointer"
                          >
                            {scanningPortalBatch ? 'Scanning...' : 'Scan All & Pick Fastest'}
                          </button>
                          {portalBatchResult && (
                            <span className="text-slate-300 font-mono">
                              {portalBatchResult.onlineCount}/{portalBatchResult.total} LIVE
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {showWorkerHelper && (
                      <div className="p-3 rounded-xl bg-slate-900/95 border border-sky-500/30 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-sky-300">
                            Free Cloudflare Worker Stalker Relay (dash.cloudflare.com → Workers → Create)
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              await navigator.clipboard.writeText(CLOUDFLARE_WORKER_RELAY_SCRIPT);
                              setCopiedWorkerCode(true);
                              setTimeout(() => setCopiedWorkerCode(false), 2000);
                              showToast('success', 'Copied Cloudflare Worker Relay script!');
                            }}
                            className="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/35 text-sky-200 font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            {copiedWorkerCode ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span>Copied!</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Copy Worker Code</span>
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[10px] font-mono text-slate-300 overflow-x-auto max-h-36">
                          {CLOUDFLARE_WORKER_RELAY_SCRIPT}
                        </pre>
                        <p className="text-slate-400">
                          Deploy the Worker, then paste{' '}
                          <span className="font-mono text-purple-300">
                            https://your-worker.your-subdomain.workers.dev/?url=
                          </span>{' '}
                          into the Custom Proxy box above and click <strong>Connect &amp; Fetch Playlist</strong>.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {proxyMode === 'inherit' && user?.outboundProxy?.enabled && (
                  <div className="flex items-center justify-between gap-2 text-[11px] text-indigo-300 bg-indigo-500/10 border border-indigo-500/25 rounded-xl px-3 py-1.5">
                    <span className="font-mono truncate">
                      Using Global Proxy: {user.outboundProxy.masked || user.outboundProxy.url}
                    </span>
                    <button
                      type="button"
                      disabled={testingProxy}
                      onClick={handleTestPortalProxy}
                      className="text-sky-300 hover:text-sky-200 font-semibold shrink-0 cursor-pointer"
                    >
                      {testingProxy ? 'Testing...' : 'Test'}
                    </button>
                  </div>
                )}

                {proxyTestInfo && (
                  <div className="text-[11px] font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-1.5 flex items-center justify-between gap-2">
                    <span>
                      ✓ {proxyTestInfo.protocol} OK • {proxyTestInfo.latencyMs}ms
                      {proxyTestInfo.exitIp ? ` • Exit IP: ${proxyTestInfo.exitIp}` : ''}
                      {proxyTestInfo.country ? ` (${proxyTestInfo.country})` : ''}
                      {proxyTestInfo.targetTested ? ` • Portal HTTP ${proxyTestInfo.statusCode}` : ''}
                    </span>
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={connecting}
                className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 disabled:opacity-50 text-white font-semibold text-sm shadow-lg shadow-sky-500/20 flex items-center justify-center gap-2 cursor-pointer transition"
              >
                {connecting ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>Performing Handshake &amp; Syncing...</span>
                  </>
                ) : (
                  <>
                    <Plug className="w-4 h-4" />
                    <span>
                      {editingId ? 'Save & Re-Sync Portal' : 'Connect & Fetch Playlist'}
                    </span>
                  </>
                )}
              </button>
            </form>
          </div>

          {/* Custom M3U Playlist Importer Card (1/3 width) */}
          <div className="rounded-3xl nexus-card-premium overflow-hidden flex flex-col">
            <div className="px-5 py-4 bg-slate-950/50 border-b border-slate-800 flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 flex items-center justify-center">
                <FileUp className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-white">Import Custom / Kodi M3U</h2>
                <p className="text-xs text-slate-400">
                  Supports #KODIPROP, ClearKey, Widevine, PlayReady &amp; |Headers
                </p>
              </div>
            </div>

            <form onSubmit={handleImportM3u} className="p-5 space-y-3.5 flex-1 flex flex-col">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Playlist Name
                </label>
                <input
                  type="text"
                  value={m3uName}
                  onChange={(e) => setM3uName(e.target.value)}
                  placeholder="Kodi / JioTV M3U (auto-named if blank)"
                  className="w-full bg-slate-950 border border-slate-700/80 focus:border-indigo-500 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Remote M3U URL (optional)
                </label>
                <input
                  type="text"
                  value={m3uUrl}
                  onChange={(e) => setM3uUrl(e.target.value)}
                  placeholder="https://example.com/list.m3u8"
                  className="w-full bg-slate-950 border border-slate-700/80 focus:border-indigo-500 rounded-xl px-3 py-2 text-xs font-mono text-white placeholder:text-slate-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Custom Proxy for M3U &amp; Streams <span className="text-slate-500 font-normal">(optional)</span>
                </label>
                <input
                  type="text"
                  value={m3uProxyUrl}
                  onChange={(e) => setM3uProxyUrl(e.target.value)}
                  placeholder={
                    user?.outboundProxy?.enabled
                      ? `Default: Global Proxy (${user.outboundProxy.masked})`
                      : 'socks5://user:pass@ip:port or http://ip:port'
                  }
                  className="w-full bg-slate-950 border border-slate-800 focus:border-purple-500 rounded-xl px-3 py-1.5 text-[11px] font-mono text-purple-200 placeholder:text-slate-600 outline-none"
                />
              </div>

              <div className="flex-1">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-slate-300">
                    Or Paste / Upload .m3u
                  </label>
                  <label className="text-[11px] text-indigo-400 hover:text-indigo-300 cursor-pointer">
                    Choose File
                    <input
                      type="file"
                      accept=".m3u,.m3u8,.txt"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        if (!m3uName) setM3uName(file.name.replace(/\.m3u8?$/i, ''));
                        file.text().then((txt) => setM3uContent(txt));
                      }}
                    />
                  </label>
                </div>
                <textarea
                  rows={4}
                  value={m3uContent}
                  onChange={(e) => setM3uContent(e.target.value)}
                  placeholder="#EXTM3U&#10;#EXTINF:-1,Channel&#10;https://..."
                  className="w-full bg-slate-950 border border-slate-700/80 focus:border-indigo-500 rounded-xl p-2.5 text-[11px] font-mono text-slate-200 placeholder:text-slate-600 outline-none resize-none"
                />
              </div>

              <button
                type="submit"
                disabled={importingM3u}
                className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer transition"
              >
                <FileUp className="w-4 h-4" />
                <span>{importingM3u ? 'Importing...' : 'Import M3U Playlist'}</span>
              </button>
            </form>
          </div>
        </div>

        {/* Active Stalker Profile Inspector */}
        {activePortal && (
          <div className="rounded-3xl nexus-card-premium overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-950/50 border-b border-slate-800 flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center">
                <UserCheck className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-white">
                  Active Subscriber Profile — {activePortal.name}
                </h2>
                <p className="text-xs text-slate-400">
                  Synced {activePortal.channelCount.toLocaleString()} channels •{' '}
                  {activePortal.profile.expiry
                    ? `Expires: ${activePortal.profile.expiry}`
                    : 'No expiration reported'}
                </p>
              </div>
            </div>

            <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] uppercase font-bold text-slate-500">
                  Account Owner
                </div>
                <div className="text-sm font-bold text-white mt-0.5 truncate">
                  {activePortal.profile.name || 'Subscriber'}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] uppercase font-bold text-slate-500">
                  Login / Profile ID
                </div>
                <div className="text-sm font-mono font-semibold text-emerald-400 mt-0.5 truncate">
                  {activePortal.profile.login || 'stb'}{' '}
                  {activePortal.profile.id ? `(#${activePortal.profile.id})` : ''}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] uppercase font-bold text-slate-500">
                  Billing Expiry
                </div>
                <div className="text-sm font-semibold text-sky-300 mt-0.5 truncate">
                  {activePortal.profile.expiry || 'Unlimited / Active'}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] uppercase font-bold text-slate-500">
                  Tariff Bouquet
                </div>
                <div className="text-sm font-semibold text-slate-200 mt-0.5 truncate">
                  {activePortal.profile.tariff || 'Standard IPTV'}
                </div>
              </div>

              {activePortal.token && (
                <div className="sm:col-span-2 lg:col-span-4 p-3 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase font-bold text-slate-500">
                      Stalker Bearer Token &amp; Endpoint
                    </div>
                    <div className="font-mono text-xs text-sky-400 truncate mt-0.5">
                      {activePortal.token} — {activePortal.server_url}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(activePortal.token);
                      setCopiedToken(true);
                      setTimeout(() => setCopiedToken(false), 1600);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    {copiedToken ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Token</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Delete All Portals Confirmation Modal */}
      {confirmWipeAll && (
        <div
          onClick={() => setConfirmWipeAll(false)}
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-2xl bg-slate-900 border border-slate-700 p-6 shadow-2xl space-y-4"
          >
            <div className="w-12 h-12 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="text-center">
              <h3 className="text-base font-bold text-white">Delete All Portals?</h3>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                This will permanently erase all saved Stalker portals, tokens, and cached channel lists from this server.
              </p>
            </div>
            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmWipeAll(false)}
                className="flex-1 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleWipeAll}
                className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
              >
                Yes, Wipe Everything
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
