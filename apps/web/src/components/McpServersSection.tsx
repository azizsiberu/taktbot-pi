import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import type {
  Bot,
  BotWorkspaceMeta,
  McpConnectionInfo,
  McpServerConfig,
  SecretScope,
} from '@takt/shared';
import { api } from '../lib/api';

const INTERNAL_MCP_NAMES = new Set([
  'takt-control',
  'takt-tasks',
  'takt-memory',
  'takt-vault',
]);

const REMOTE_MCP_PRESETS = [
  { name: 'supabase', label: 'Supabase', url: 'https://mcp.supabase.com/mcp', auth: 'oauth' as const },
  { name: 'linear', label: 'Linear', url: 'https://mcp.linear.app/mcp', auth: 'oauth' as const },
  { name: 'notion', label: 'Notion', url: 'https://mcp.notion.com/mcp', auth: 'oauth' as const },
  { name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', auth: 'oauth' as const },
  { name: 'stripe', label: 'Stripe', url: 'https://mcp.stripe.com', auth: 'oauth' as const },
  { name: 'github', label: 'GitHub', url: 'https://api.githubcopilot.com/mcp/', auth: 'bearer' as const },
];

interface McpServersSectionProps {
  targetBot: Bot | null;
  workspace: BotWorkspaceMeta | null;
  onWorkspaceUpdated: (botId: string, next: BotWorkspaceMeta) => void;
  onCountChange?: (count: number) => void;
}

export function McpServersSection({
  targetBot,
  workspace,
  onWorkspaceUpdated,
  onCountChange,
}: McpServersSectionProps) {
  const [connections, setConnections] = useState<McpConnectionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Form state
  const [transport, setTransport] = useState<'http' | 'stdio'>('http');
  const [name, setName] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [authMode, setAuthMode] = useState<'oauth' | 'bearer' | 'headers' | 'none'>('oauth');
  const [scope, setScope] = useState<SecretScope>('all');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [headerName, setHeaderName] = useState('Authorization');
  const [headersText, setHeadersText] = useState('');
  const [command, setCommand] = useState('npx');
  const [argsText, setArgsText] = useState('');
  const [envText, setEnvText] = useState('');

  // Pending OAuth flow
  const [oauthPending, setOauthPending] = useState<{
    name: string;
    authUrl: string;
    state: string;
  } | null>(null);
  const [manualCallbackUrl, setManualCallbackUrl] = useState('');
  const [showManualCallback, setShowManualCallback] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);

  const loadConnections = useCallback(async () => {
    try {
      const res = await api.getMcpConnections();
      setConnections(res.connections);
      onCountChange?.(res.connections.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load MCP connections');
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  useEffect(() => {
    if (!oauthPending) return;

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as {
        type?: string;
        ok?: boolean;
        serverName?: string;
        detail?: string;
        toolCount?: number | null;
      } | null;
      if (!data || data.type !== 'takt:mcp-oauth-complete') return;

      setOauthPending(null);
      setShowManualCallback(false);
      setManualCallbackUrl('');
      if (data.ok) {
        setError(null);
        const suffix = typeof data.toolCount === 'number' ? ` (${data.toolCount} MCP tools)` : '';
        setNotice(`${data.serverName || oauthPending.name} connected via OAuth 2.0${suffix}.`);
        setName('');
        setServerUrl('');
        setShowAddForm(false);
        void loadConnections();
      } else {
        setError(data.detail || 'OAuth authorization failed or was cancelled.');
      }
    };

    window.addEventListener('message', handleMessage);
    const interval = window.setInterval(() => {
      void api
        .getMcpConnections()
        .then((res) => {
          const found = res.connections.find(
            (c) => c.name.toLowerCase() === oauthPending.name.toLowerCase()
          );
          if (found) {
            setConnections(res.connections);
            onCountChange?.(res.connections.length);
            setOauthPending(null);
            setShowManualCallback(false);
            setManualCallbackUrl('');
            setError(null);
            const suffix =
              typeof found.toolCount === 'number' ? ` (${found.toolCount} MCP tools)` : '';
            setNotice(`${found.name} connected via OAuth 2.0${suffix}.`);
            setName('');
            setServerUrl('');
          }
        })
        .catch(() => {});
    }, 2500);

    return () => {
      window.removeEventListener('message', handleMessage);
      window.clearInterval(interval);
    };
  }, [loadConnections, oauthPending, onCountChange]);

  const workspaceServers = (workspace?.mcpServers ?? []).filter(
    (s) => !INTERNAL_MCP_NAMES.has(s.name.toLowerCase())
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const cleanName = name.trim();
    if (!cleanName) {
      setError('Enter an MCP server name (e.g. supabase, linear, github).');
      return;
    }

    if (transport === 'http') {
      const cleanUrl = serverUrl.trim();
      if (!cleanUrl) {
        setError('Enter the remote MCP server URL (e.g. https://mcp.supabase.com/mcp).');
        return;
      }

      if (authMode === 'oauth') {
        const popup = window.open(
          'about:blank',
          'takt-direct-mcp-oauth',
          'width=540,height=680,noopener=no'
        );
        setBusyKey('mcp-oauth');
        try {
          const redirectUri = `${window.location.origin}/api/mcp/oauth/callback`;
          const started = await api.startDirectMcpOAuth({
            name: cleanName,
            serverUrl: cleanUrl,
            scope,
            botId: scope === 'bots' ? targetBot?.id ?? null : null,
            redirectUri,
          });
          if (popup && !popup.closed) {
            popup.location.href = started.authUrl;
          } else {
            window.open(started.authUrl, '_blank', 'noopener,noreferrer');
          }
          setOauthPending({
            name: started.name,
            authUrl: started.authUrl,
            state: started.state,
          });
          if (started.manualCallback) setShowManualCallback(true);
        } catch (err) {
          popup?.close();
          setError(err instanceof Error ? err.message : 'Failed to start OAuth 2.0 flow.');
        } finally {
          setBusyKey(null);
        }
        return;
      }

      setBusyKey('mcp-connect');
      try {
        let parsedHeaders: Record<string, string> | undefined;
        if (authMode === 'headers') {
          parsedHeaders = {};
          for (const line of headersText.split('\n')) {
            const idx = line.indexOf(':');
            if (idx > 0) {
              const k = line.slice(0, idx).trim();
              const v = line.slice(idx + 1).trim();
              if (k && v) parsedHeaders[k] = v;
            }
          }
          if (Object.keys(parsedHeaders).length === 0) {
            setError('Enter at least one header line (e.g. X-API-Key: your-key).');
            setBusyKey(null);
            return;
          }
        }

        const res = await api.connectDirectMcp({
          name: cleanName,
          serverUrl: cleanUrl,
          authMethod: authMode,
          token: authMode === 'bearer' ? token.trim() : undefined,
          headerName: authMode === 'bearer' ? headerName.trim() || 'Authorization' : undefined,
          headers: parsedHeaders,
          scope,
          botId: scope === 'bots' ? targetBot?.id ?? null : null,
        });
        setConnections(res.connections);
        onCountChange?.(res.connections.length);
        const suffix =
          typeof res.connection.toolCount === 'number'
            ? ` (${res.connection.toolCount} MCP tools)`
            : '';
        setNotice(
          res.connection.lastError
            ? `Saved "${res.connection.name}", but connection test reported: ${res.connection.lastError}`
            : `Connected "${res.connection.name}"${suffix}.`
        );
        setName('');
        setServerUrl('');
        setToken('');
        setHeadersText('');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to connect MCP server.');
      } finally {
        setBusyKey(null);
      }
      return;
    }

    // Stdio MCP server (per-bot .agents/mcp_config.json)
    if (!targetBot) {
      setError('Select a bot first for stdio MCP servers.');
      return;
    }
    if (!command.trim()) {
      setError('Enter a command for stdio transport (e.g. npx, uvx, node).');
      return;
    }

    setBusyKey('mcp-stdio');
    try {
      const env: Record<string, string> = {};
      for (const line of envText.split('\n')) {
        const idx = line.indexOf('=');
        if (idx > 0) {
          const k = line.slice(0, idx).trim();
          const v = line.slice(idx + 1).trim();
          if (k) env[k] = v;
        }
      }

      const res = await api.upsertBotMcp(targetBot.id, {
        name: cleanName,
        transport: 'stdio',
        command: command.trim(),
        args: argsText.trim() ? argsText.trim().split(/\s+/).filter(Boolean) : [],
        env: Object.keys(env).length > 0 ? env : undefined,
      });
      onWorkspaceUpdated(targetBot.id, res.workspace);
      setNotice(`Saved stdio MCP server "${cleanName}" on ${targetBot.handle}.`);
      setName('');
      setArgsText('');
      setEnvText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save stdio MCP server.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCompleteManualOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCallbackUrl.trim()) return;
    setError(null);
    setBusyKey('mcp-oauth-manual');
    try {
      const res = await api.completeDirectMcpOAuth({
        callbackUrl: manualCallbackUrl.trim(),
        state: oauthPending?.state,
      });
      setConnections(res.connections);
      onCountChange?.(res.connections.length);
      setOauthPending(null);
      setShowManualCallback(false);
      setManualCallbackUrl('');
      setName('');
      setServerUrl('');
      const suffix =
        typeof res.connection.toolCount === 'number'
          ? ` (${res.connection.toolCount} MCP tools)`
          : '';
      setNotice(`Connected "${res.connection.name}" via OAuth 2.0${suffix}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete OAuth callback.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestConnection = async (srvName: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(`test:${srvName}`);
    try {
      const res = await api.testDirectMcpConnection(srvName);
      setConnections(res.connections);
      setNotice(
        typeof res.toolCount === 'number'
          ? `${srvName} is healthy (${res.toolCount} MCP tools available).`
          : `${srvName} connection verified.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : `Connection test failed for ${srvName}.`);
      void loadConnections();
    } finally {
      setBusyKey(null);
    }
  };

  const handleDisconnect = async (srvName: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(`del:${srvName}`);
    try {
      const res = await api.disconnectDirectMcpConnection(srvName);
      setConnections(res.connections);
      onCountChange?.(res.connections.length);
      setNotice(`Disconnected "${srvName}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to disconnect ${srvName}.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleWorkspaceServer = async (srv: McpServerConfig) => {
    if (!targetBot) return;
    setBusyKey(`toggle-ws:${srv.name}`);
    setError(null);
    try {
      const res = await api.upsertBotMcp(targetBot.id, {
        ...srv,
        disabled: !srv.disabled,
      });
      onWorkspaceUpdated(targetBot.id, res.workspace);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update MCP server.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteWorkspaceServer = async (srvName: string) => {
    if (!targetBot) return;
    setBusyKey(`del-ws:${srvName}`);
    setError(null);
    try {
      const res = await api.deleteBotMcp(targetBot.id, srvName);
      onWorkspaceUpdated(targetBot.id, res.workspace);
      setNotice(`Removed workspace MCP server "${srvName}" from ${targetBot.handle}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete workspace MCP server.');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="flex items-start gap-2 rounded-[12px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
          <span className="min-w-0 flex-1 break-words">{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-start gap-2 rounded-[12px] border border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] px-3 py-2 text-[12px] text-[var(--accent-success)]">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
          <span className="min-w-0 flex-1 break-words">{notice}</span>
        </div>
      )}

      {/* 1. Direct Remote MCP Connections (OAuth 2.0 & API Key outside Composio) */}
      <section>
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            Direct MCP Connections (OAuth 2.0 &amp; API Key)
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            Works outside Composio · Encrypted in Takt
          </span>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-4 text-[12px] text-[var(--text-secondary)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
            <span>Loading MCP connections…</span>
          </div>
        ) : connections.length === 0 ? (
          <div className="rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-3 text-[12px] text-[var(--text-secondary)]">
            No direct remote MCP servers connected yet. Connect any remote MCP server below via
            OAuth 2.0, Bearer token / API key, or custom headers.
          </div>
        ) : (
          <div className="space-y-2">
            {connections.map((conn) => (
              <div
                key={conn.name}
                className="flex flex-wrap items-center justify-between gap-2.5 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Plug className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                    <span className="font-mono-tabular text-[13px] font-semibold text-[var(--text-primary)]">
                      {conn.name}
                    </span>
                    <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                      {conn.authMethod === 'oauth'
                        ? 'OAuth 2.0'
                        : conn.authMethod === 'bearer'
                          ? 'API Key / Bearer'
                          : conn.authMethod === 'headers'
                            ? 'Headers'
                            : 'Public'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                        conn.status === 'connected'
                          ? 'border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] text-[var(--accent-success)]'
                          : 'border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                      }`}
                    >
                      {conn.status === 'connected' && <Check className="h-2.5 w-2.5" />}
                      <span>
                        {conn.status === 'connected'
                          ? typeof conn.toolCount === 'number'
                            ? `${conn.toolCount} tools`
                            : 'Connected'
                          : 'Error'}
                      </span>
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                    {conn.serverUrl}
                    {conn.tokenHint ? ` · ${conn.tokenHint}` : ''}
                    {conn.scope === 'bots' ? ' · Bot-scoped' : ' · All bots'}
                  </div>
                  {conn.lastError && (
                    <div className="mt-1 text-[11px] text-[var(--accent-danger)]">
                      {conn.lastError}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleTestConnection(conn.name)}
                    title="Test connection"
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${busyKey === `test:${conn.name}` ? 'animate-spin' : ''}`}
                    />
                    <span>Test</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleDisconnect(conn.name)}
                    title={`Disconnect ${conn.name}`}
                    className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent-danger)] disabled:opacity-40"
                  >
                    <Unplug className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 2. Add / Connect New MCP Server */}
      {!showAddForm && !oauthPending ? (
        <section>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowAddForm(true);
            }}
            className="inline-flex w-full items-center justify-center gap-2 rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] px-4 py-3 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary-border)] hover:bg-[var(--accent-primary-soft)] hover:text-[var(--accent-primary)]"
          >
            <Plus className="h-4 w-4" strokeWidth={2} />
            <span>Add MCP Server</span>
          </button>
        </section>
      ) : (
      <section className="rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                Add MCP Server
              </div>
              {!oauthPending && (
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  title="Hide Add MCP Server form"
                  aria-label="Hide Add MCP Server form"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.8} />
                </button>
              )}
            </div>
            <p className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
              Connect any remote Streamable HTTP MCP (OAuth 2.0 or API key) or run a local stdio
              MCP command.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5">
            {(
              [
                { id: 'http', label: 'Remote HTTP', icon: Globe },
                { id: 'stdio', label: 'Local Stdio', icon: Terminal },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTransport(t.id)}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                    transport === t.id
                      ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-hairline)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {transport === 'http' && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">Presets:</span>
            {REMOTE_MCP_PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                onClick={() => {
                  setName(preset.name);
                  setServerUrl(preset.url);
                  setAuthMode(preset.auth);
                  setError(null);
                }}
                className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-primary-border)] hover:text-[var(--accent-primary)]"
              >
                {preset.label}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                Server Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={transport === 'http' ? 'e.g. supabase, linear' : 'e.g. filesystem, postgres'}
                className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>

            {transport === 'http' ? (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  Streamable HTTP URL
                </label>
                <input
                  type="url"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="https://mcp.supabase.com/mcp"
                  className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
            ) : (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  Command
                </label>
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx"
                  className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
            )}
          </div>

          {transport === 'http' ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5">
                  {(
                    [
                      { id: 'oauth', label: 'OAuth 2.0' },
                      { id: 'bearer', label: 'API Key / Bearer' },
                      { id: 'headers', label: 'Headers' },
                      { id: 'none', label: 'No Auth' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setAuthMode(m.id)}
                      className={`rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                        authMode === m.id
                          ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-hairline)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {targetBot && (
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value as SecretScope)}
                    className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1 text-[11.5px] text-[var(--text-secondary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    <option value="all">Shared across all bots</option>
                    <option value="bots">Only {targetBot.handle}</option>
                  </select>
                )}
              </div>

              {authMode === 'bearer' && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_160px]">
                  <div className="flex items-center gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 focus-within:border-[var(--accent-primary)]">
                    <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <input
                      type={showToken ? 'text' : 'password'}
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                      placeholder="Paste API key or Bearer token"
                      className="min-w-0 flex-1 bg-transparent font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <input
                    type="text"
                    value={headerName}
                    onChange={(e) => setHeaderName(e.target.value)}
                    placeholder="Authorization"
                    title="HTTP Header Name"
                    className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </div>
              )}

              {authMode === 'headers' && (
                <textarea
                  rows={3}
                  value={headersText}
                  onChange={(e) => setHeadersText(e.target.value)}
                  placeholder={'Authorization: Bearer ...\nX-API-Key: ...'}
                  className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              )}

              {oauthPending && (
                <div className="space-y-2 rounded-[12px] border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[12px] text-[var(--text-primary)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                      <span>Waiting for OAuth sign-in for {oauthPending.name}…</span>
                    </div>
                    <a
                      href={oauthPending.authUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--accent-primary)] hover:underline"
                    >
                      <span>Open login page</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>

                  {!showManualCallback ? (
                    <button
                      type="button"
                      onClick={() => setShowManualCallback(true)}
                      className="text-[11.5px] text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]"
                    >
                      Paste redirect URL manually
                    </button>
                  ) : (
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="url"
                        value={manualCallbackUrl}
                        onChange={(e) => setManualCallbackUrl(e.target.value)}
                        placeholder="Paste full callback URL (?code=...&state=...)"
                        className="min-w-0 flex-1 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={!manualCallbackUrl.trim() || busyKey !== null}
                        onClick={(e) => void handleCompleteManualOAuth(e)}
                        className="rounded-[8px] bg-[var(--accent-primary)] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
                      >
                        Complete
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-2.5">
              <input
                type="text"
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
                placeholder="Arguments (e.g. -y @modelcontextprotocol/server-filesystem /workspace)"
                className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
              <textarea
                rows={2}
                value={envText}
                onChange={(e) => setEnvText(e.target.value)}
                placeholder="Optional env vars (KEY=value per line; Secret Vault keys are auto-injected)"
                className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busyKey !== null || !name.trim() || (transport === 'http' && !serverUrl.trim())}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
            >
              {(busyKey === 'mcp-oauth' || busyKey === 'mcp-connect' || busyKey === 'mcp-stdio') && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              <span>
                {transport === 'http' && authMode === 'oauth'
                  ? 'Connect with OAuth 2.0'
                  : transport === 'http'
                    ? 'Connect & Save MCP'
                    : `Save stdio MCP to ${targetBot?.handle ?? 'bot'}`}
              </span>
            </button>
          </div>
        </form>
      </section>
      )}

      {/* 3. Per-Bot Workspace MCP Servers (.agents/mcp_config.json) */}
      {targetBot && (
        <section>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
              Workspace MCP Servers for {targetBot.handle} (.agents/mcp_config.json)
            </span>
          </div>

          {workspaceServers.length === 0 ? (
            <div className="rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-3 text-[12px] text-[var(--text-secondary)]">
              No custom workspace MCP servers configured for {targetBot.handle}.
            </div>
          ) : (
            <div className="space-y-2">
              {workspaceServers.map((srv) => (
                <div
                  key={srv.name}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-tabular text-[13px] font-medium text-[var(--text-primary)]">
                        {srv.name}
                      </span>
                      <span className="rounded-full bg-[var(--bg-panel)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                        {srv.transport}
                      </span>
                      {srv.disabled && (
                        <span className="rounded-full bg-[var(--accent-warn-soft)] px-2 py-0.5 text-[10.5px] text-[var(--accent-warn)]">
                          Disabled
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                      {srv.transport === 'http'
                        ? srv.url
                        : [srv.command, ...(srv.args ?? [])].filter(Boolean).join(' ')}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleToggleWorkspaceServer(srv)}
                      className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      {srv.disabled ? 'Enable' : 'Disable'}
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleDeleteWorkspaceServer(srv.name)}
                      title={`Delete ${srv.name}`}
                      className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent-danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
