import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Plug,
  X,
} from 'lucide-react';
import type { Bot, McpAuthRequest, SecretScope } from '@takt/shared';
import { api } from '../lib/api';

interface McpAuthRequestCardProps {
  request: McpAuthRequest;
  bot?: Bot;
  onUpdated: (next: McpAuthRequest) => void;
  onSkip: (requestId: string) => Promise<void>;
}

type CardAuthMode = 'oauth' | 'bearer' | 'headers';

export function McpAuthRequestCard({
  request,
  bot,
  onUpdated,
  onSkip,
}: McpAuthRequestCardProps) {
  const isComposio = request.kind === 'composio';
  const [mode, setMode] = useState<CardAuthMode>(
    request.kind === 'bearer'
      ? 'bearer'
      : request.kind === 'headers'
        ? 'headers'
        : 'oauth'
  );
  const [serverUrl, setServerUrl] = useState(request.serverUrl ?? '');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [headerName, setHeaderName] = useState(request.headerName ?? 'Authorization');
  const [headersText, setHeadersText] = useState('');
  const [scope, setScope] = useState<SecretScope>(request.scope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oauthState, setOauthState] = useState<{
    authUrl: string;
    state: string;
    composio?: boolean;
  } | null>(null);
  const [manualCallbackUrl, setManualCallbackUrl] = useState('');
  const [showManualCallback, setShowManualCallback] = useState(false);

  const popupRef = useRef<Window | null>(null);

  useEffect(() => {
    if (!oauthState || request.status !== 'pending') return;

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as {
        type?: string;
        ok?: boolean;
        detail?: string;
      } | null;
      if (!data || (data.type !== 'takt:mcp-oauth-complete' && data.type !== 'takt:oauth-complete')) {
        return;
      }
      if (data.ok) {
        setOauthState(null);
        setError(null);
        void api
          .getMcpAuthRequests(request.roomId)
          .then((res) => {
            const updated = res.requests.find((r) => r.id === request.id);
            if (updated) onUpdated(updated);
          })
          .catch(() => {});
      } else {
        setError(data.detail || 'OAuth authorization failed or was cancelled.');
        setOauthState(null);
      }
    };

    window.addEventListener('message', handleMessage);
    const interval = window.setInterval(() => {
      if (oauthState.composio) {
        void api
          .confirmMcpAuthRequestComposio(request.id)
          .then((res) => {
            if (res.connected && res.request) {
              setOauthState(null);
              onUpdated(res.request);
            }
          })
          .catch(() => {});
        return;
      }
      void api
        .getMcpAuthRequests(request.roomId)
        .then((res) => {
          const updated = res.requests.find((r) => r.id === request.id);
          if (updated && updated.status !== 'pending') {
            setOauthState(null);
            onUpdated(updated);
          }
        })
        .catch(() => {});
    }, 2500);

    return () => {
      window.removeEventListener('message', handleMessage);
      window.clearInterval(interval);
    };
  }, [oauthState, onUpdated, request.id, request.roomId, request.status]);

  if (request.status === 'connected') {
    const metaParts: string[] = [];
    if (request.accountLabel) metaParts.push(request.accountLabel);
    if (request.tokenHint) metaParts.push(request.tokenHint);
    if (typeof request.toolCount === 'number') {
      metaParts.push(`${request.toolCount} MCP tools`);
    }

    return (
      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex items-center gap-2.5 rounded-[12px] border border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--text-primary)]"
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-success)]/20 text-[var(--accent-success)]">
          <Check className="h-3 w-3" strokeWidth={2.4} />
        </span>
        <div className="min-w-0 flex-1">
          <span className="font-mono-tabular font-semibold text-[var(--accent-success)]">
            {request.serverName}
          </span>{' '}
          {metaParts.length > 0 && (
            <span className="text-[var(--text-secondary)]">({metaParts.join(' · ')}) </span>
          )}
          <span>connected securely — credentials stay encrypted in Takt.</span>
        </div>
      </motion.div>
    );
  }

  if (request.status === 'skipped' || request.status === 'expired') {
    return (
      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex items-center gap-2.5 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-[12.5px] text-[var(--text-secondary)]"
      >
        <X className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.8} />
        <span>
          <span className="font-mono-tabular font-medium text-[var(--text-primary)]">
            {request.serverName}
          </span>{' '}
          MCP connection {request.status === 'expired' ? 'expired.' : 'skipped.'}
        </span>
      </motion.div>
    );
  }

  const handleStartOAuth = async () => {
    if (busy) return;
    setError(null);
    const trimmedUrl = serverUrl.trim();
    if (!isComposio && !trimmedUrl) {
      setError('Enter the remote MCP server URL first (e.g. https://mcp.example.com/mcp).');
      return;
    }

    const popup = window.open(
      'about:blank',
      'takt-mcp-oauth',
      'width=540,height=680,noopener=no'
    );
    popupRef.current = popup;

    setBusy(true);
    try {
      const res = await api.startMcpAuthRequestOAuth(request.id, {
        serverUrl: trimmedUrl || undefined,
        scope,
      });
      if (res.alreadyConnected && res.request) {
        popup?.close();
        onUpdated(res.request);
        return;
      }
      if (!res.authUrl) {
        popup?.close();
        setError('Server did not return an OAuth authorization URL.');
        return;
      }
      if (popup && !popup.closed) {
        popup.location.href = res.authUrl;
      } else {
        window.open(res.authUrl, '_blank', 'noopener,noreferrer');
      }
      setOauthState({
        authUrl: res.authUrl,
        state: res.state ?? '',
        composio: Boolean(res.composio),
      });
      if (res.manualCallback) {
        setShowManualCallback(true);
      }
    } catch (err) {
      popup?.close();
      setError(err instanceof Error ? err.message : 'Failed to initialize OAuth 2.0 flow.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteManualOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCallbackUrl.trim() || busy) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.completeMcpAuthRequestOAuth(request.id, {
        callbackUrl: manualCallbackUrl.trim(),
        state: oauthState?.state || undefined,
      });
      setOauthState(null);
      setManualCallbackUrl('');
      if (res.request) onUpdated(res.request);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete OAuth callback.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmedUrl = serverUrl.trim();
    if (!trimmedUrl) {
      setError('Enter the remote MCP server URL.');
      return;
    }

    setError(null);
    setBusy(true);
    try {
      if (mode === 'bearer') {
        if (!token.trim()) {
          setError('Enter an API key or Bearer token.');
          setBusy(false);
          return;
        }
        const res = await api.connectMcpAuthRequest(request.id, {
          authMethod: 'bearer',
          serverUrl: trimmedUrl,
          token: token.trim(),
          headerName: headerName.trim() || 'Authorization',
          scope,
        });
        setToken('');
        if (res.request) onUpdated(res.request);
      } else {
        const parsedHeaders: Record<string, string> = {};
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
          setBusy(false);
          return;
        }
        const res = await api.connectMcpAuthRequest(request.id, {
          authMethod: 'headers',
          serverUrl: trimmedUrl,
          headers: parsedHeaders,
          scope,
        });
        setHeadersText('');
        if (res.request) onUpdated(res.request);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect MCP server.');
    } finally {
      setBusy(false);
    }
  };

  const handleSkip = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await onSkip(request.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel request.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 6, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
      className="rounded-[14px] border border-[var(--accent-primary-border)] bg-[var(--bg-panel)] p-4"
      style={{ boxShadow: 'var(--shadow-card)' }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Plug className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.9} />
          <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
            {request.title}
          </span>
          <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 font-mono-tabular text-[10.5px] font-medium text-[var(--accent-primary)]">
            {request.serverName}
          </span>
        </div>
        <span className="shrink-0 text-[11px] font-medium text-[var(--text-muted)]">
          MCP connection needed
        </span>
      </div>

      <p className="mt-1.5 text-[12.5px] leading-[1.5] text-[var(--text-secondary)]">
        {request.description ||
          `${bot ? `${bot.name} (${bot.handle})` : 'Bot'} needs the "${request.serverName}" MCP server. Credentials are stored encrypted outside the workspace.`}
      </p>

      {!isComposio && (
        <div className="mt-3 flex flex-wrap items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5 w-fit">
          {(
            [
              { id: 'oauth', label: 'OAuth 2.0' },
              { id: 'bearer', label: 'API Key / Bearer' },
              { id: 'headers', label: 'Headers' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setMode(tab.id);
                setError(null);
              }}
              className={`rounded-full px-3 py-1 text-[11.5px] font-medium transition-colors ${
                mode === tab.id
                  ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-hairline)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}

      {!isComposio && (
        <div className="mt-3">
          <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
            MCP Server URL
          </label>
          <div className="flex items-center gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 focus-within:border-[var(--accent-primary)]">
            <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.7} />
            <input
              type="url"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="https://mcp.example.com/mcp"
              className="min-w-0 flex-1 bg-transparent font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
            />
          </div>
        </div>
      )}

      {(isComposio || mode === 'oauth') && (
        <div className="mt-3 space-y-2.5">
          {oauthState ? (
            <div className="space-y-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[12px] text-[var(--text-primary)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                  <span>Waiting for OAuth sign-in to finish…</span>
                </div>
                <a
                  href={oauthState.authUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--accent-primary)] hover:underline"
                >
                  <span>Open login page</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              {!oauthState.composio && (
                <div className="pt-1">
                  {!showManualCallback ? (
                    <button
                      type="button"
                      onClick={() => setShowManualCallback(true)}
                      className="text-[11.5px] text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]"
                    >
                      Callback didn&apos;t return automatically? Paste redirect URL manually
                    </button>
                  ) : (
                    <form onSubmit={(e) => void handleCompleteManualOAuth(e)} className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="url"
                        value={manualCallbackUrl}
                        onChange={(e) => setManualCallbackUrl(e.target.value)}
                        placeholder="Paste full callback URL (?code=...&state=...)"
                        className="min-w-0 flex-1 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={!manualCallbackUrl.trim() || busy}
                        className="rounded-[8px] bg-[var(--accent-primary)] px-3 py-1.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
                      >
                        Complete
                      </button>
                    </form>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {!isComposio && request.botId && (
                <select
                  value={scope}
                  onChange={(e) => setScope(e.target.value as SecretScope)}
                  className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  <option value="all">Shared with all bots</option>
                  <option value="bots">Only {bot?.handle ?? 'this bot'}</option>
                </select>
              )}
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSkip()}
                  disabled={busy}
                  className="rounded-full border border-[var(--border-hairline)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  Skip
                </button>
                <button
                  type="button"
                  onClick={() => void handleStartOAuth()}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-4 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
                >
                  {busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.8} />
                  )}
                  <span>{isComposio ? `Authorize ${request.serverName}` : 'Connect with OAuth'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!isComposio && (mode === 'bearer' || mode === 'headers') && (
        <form onSubmit={(e) => void handleSubmitCredentials(e)} className="mt-3 space-y-2.5">
          {mode === 'bearer' ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 focus-within:border-[var(--accent-primary)]">
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.7} />
                <input
                  type={showToken ? 'text' : 'password'}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={request.placeholder || 'Paste API key or Bearer token'}
                  autoComplete="off"
                  className="min-w-0 flex-1 bg-transparent font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  aria-label={showToken ? 'Hide token' : 'Show token'}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                <Lock className="h-3 w-3 shrink-0" />
                <span>Header:</span>
                <input
                  type="text"
                  value={headerName}
                  onChange={(e) => setHeaderName(e.target.value)}
                  placeholder="Authorization"
                  className="w-36 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
            </div>
          ) : (
            <textarea
              rows={3}
              value={headersText}
              onChange={(e) => setHeadersText(e.target.value)}
              placeholder={'Authorization: Bearer ...\nX-API-Key: ...'}
              className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-2.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {request.botId && (
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as SecretScope)}
                className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="all">Shared with all bots</option>
                <option value="bots">Only {bot?.handle ?? 'this bot'}</option>
              </select>
            )}
            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSkip()}
                disabled={busy}
                className="rounded-full border border-[var(--border-hairline)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                Skip
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-4 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Connect &amp; Save</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {error && (
        <div className="mt-2.5 rounded-[8px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--accent-danger)]">
          {error}
        </div>
      )}
    </motion.div>
  );
}
