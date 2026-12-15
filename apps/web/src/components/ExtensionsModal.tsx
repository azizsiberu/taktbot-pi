import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Link2,
  Loader2,
  Package,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import {
  MCP_TEMPLATES,
  SKILL_TEMPLATES,
  type AgyPlugin,
  type Bot,
  type BotSkill,
  type BotWorkspaceMeta,
  type HealthResponse,
  type McpServerConfig,
  type PluginAuthMethod,
  type PluginCatalogItem,
} from '@takt/shared';
import { api } from '../lib/api';
import { ComposioCatalogSection } from './ComposioCatalogSection';

export type ExtensionsTab = 'plugins-mcp' | 'skills';

interface ExtensionsModalProps {
  bots: Bot[];
  initialBotId: string | null;
  initialTab?: ExtensionsTab;
  agentRuntime: HealthResponse['agentRuntime'];
  agyAvailable: boolean;
  plugins: AgyPlugin[];
  catalog: PluginCatalogItem[];
  onClose: () => void;
  onPluginsChange: (next: AgyPlugin[]) => void;
  onBotWorkspaceUpdated: (botId: string, next: BotWorkspaceMeta) => void;
}

const CATEGORIES: PluginCatalogItem['category'][] = [
  'Google Workspace',
  'Developer & Cloud',
  'Design & Productivity',
];

function formatPluginDisplayName(name: string): string {
  if (!name) return name;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function getMethodTabLabel(method: PluginAuthMethod): string {
  switch (method) {
    case 'oauth':
      return 'OAuth 2.0 (1-Click)';
    case 'stdio_token':
      return 'API Token';
    case 'bearer':
      return 'Bearer Token';
    case 'variables':
      return 'Credentials';
  }
}

export function ExtensionsModal({
  bots,
  initialBotId,
  initialTab = 'plugins-mcp',
  agentRuntime,
  agyAvailable,
  plugins,
  catalog,
  onClose,
  onPluginsChange,
  onBotWorkspaceUpdated,
}: ExtensionsModalProps) {
  const [tab, setTab] = useState<ExtensionsTab>(initialTab);
  const [targetBotId, setTargetBotId] = useState<string>(
    initialBotId ?? bots[0]?.id ?? ''
  );
  const [workspace, setWorkspace] = useState<BotWorkspaceMeta | null>(null);
  const [query, setQuery] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Plugin connection drawer state
  const [expandedPluginName, setExpandedPluginName] = useState<string | null>(null);
  const [reconnectMode, setReconnectMode] = useState(false);
  const [selectedMethod, setSelectedMethod] = useState<PluginAuthMethod>('oauth');
  const [tokenInput, setTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [customServerUrl, setCustomServerUrl] = useState('');
  const [variableInputs, setVariableInputs] = useState<Record<string, string>>({});
  const [oauthPending, setOauthPending] = useState<{
    pluginName: string;
    authUrl: string;
    state: string;
    manualCallback?: boolean;
  } | null>(null);
  const [manualCallbackUrl, setManualCallbackUrl] = useState('');

  const oauthPopupRef = useRef<Window | null>(null);

  // Plugin custom target
  const [customPluginTarget, setCustomPluginTarget] = useState('');

  // Custom per-bot MCP form
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('http');
  const [mcpAuthMode, setMcpAuthMode] = useState<'oauth' | 'bearer' | 'headers'>('oauth');
  const [mcpBearerToken, setMcpBearerToken] = useState('');
  const [showMcpToken, setShowMcpToken] = useState(false);
  const [mcpCommand, setMcpCommand] = useState('npx');
  const [mcpArgsText, setMcpArgsText] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpHeadersText, setMcpHeadersText] = useState('');
  const [mcpEnvText, setMcpEnvText] = useState('');

  // Skill URL import & custom form
  const [skillUrl, setSkillUrl] = useState('');
  const [skillSlug, setSkillSlug] = useState<string | undefined>(undefined);
  const [skillName, setSkillName] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillContent, setSkillContent] = useState('');

  const targetBot = useMemo(
    () => bots.find((b) => b.id === targetBotId) ?? bots[0] ?? null,
    [bots, targetBotId]
  );

  // Refresh plugin connection states whenever Extensions Studio opens
  useEffect(() => {
    let active = true;
    void api
      .getPlugins()
      .then((res) => {
        if (active) onPluginsChange(res.plugins);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [onPluginsChange]);

  // Listen for OAuth callback completion from popup window
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as {
        type?: string;
        ok?: boolean;
        plugin?: string;
        detail?: string;
        toolCount?: number | null;
      } | null;
      if (!data || data.type !== 'takt:oauth-complete') return;

      setOauthPending(null);
      setReconnectMode(false);
      oauthPopupRef.current = null;

      if (data.ok) {
        setError(null);
        const toolSuffix =
          typeof data.toolCount === 'number' ? ` (${data.toolCount} active MCP tools)` : '';
        setNotice(
          data.detail
            ? data.detail
            : `${formatPluginDisplayName(data.plugin || 'Plugin')} connected!${toolSuffix}`
        );
        void api
          .getPlugins()
          .then((res) => onPluginsChange(res.plugins))
          .catch(() => {});
      } else {
        setError(data.detail || 'OAuth authorization failed or was canceled.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onPluginsChange]);

  // Fallback poller while OAuth is pending (in case popup opener was blocked or opened in a new tab)
  useEffect(() => {
    if (!oauthPending) return;
    let active = true;
    const interval = window.setInterval(() => {
      void api
        .getPlugins()
        .then((res) => {
          if (!active) return;
          const match = res.plugins.find(
            (p) => p.name.toLowerCase() === oauthPending.pluginName.toLowerCase()
          );
          if (match?.connection?.status === 'connected') {
            onPluginsChange(res.plugins);
            setOauthPending(null);
            setReconnectMode(false);
            setError(null);
            const toolSuffix =
              typeof match.connection.toolCount === 'number'
                ? ` (${match.connection.toolCount} active MCP tools)`
                : '';
            setNotice(`${formatPluginDisplayName(match.name)} connected!${toolSuffix}`);
          }
        })
        .catch(() => {});
    }, 2500);

    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [oauthPending, onPluginsChange]);

  useEffect(() => {
    if (!targetBot) {
      setWorkspace(null);
      return;
    }
    let active = true;
    void api
      .getBotWorkspace(targetBot.id)
      .then((meta) => {
        if (active) setWorkspace(meta);
      })
      .catch(() => {
        if (active) setWorkspace(null);
      });
    return () => {
      active = false;
    };
  }, [targetBot?.id]);

  const installedPluginsByName = useMemo(
    () => new Map(plugins.map((p) => [p.name.toLowerCase(), p])),
    [plugins]
  );

  const gwsCatalogItems = useMemo(
    () => catalog.filter((item) => item.category === 'Google Workspace'),
    [catalog]
  );

  const gwsNameSet = useMemo(
    () => new Set(gwsCatalogItems.map((item) => item.name.toLowerCase())),
    [gwsCatalogItems]
  );

  const gwsInstalledPlugins = useMemo(
    () =>
      gwsCatalogItems
        .map((item) => installedPluginsByName.get(item.name.toLowerCase()))
        .filter((p): p is AgyPlugin => Boolean(p)),
    [gwsCatalogItems, installedPluginsByName]
  );

  const gwsUninstalledItems = useMemo(
    () => gwsCatalogItems.filter((item) => !installedPluginsByName.has(item.name.toLowerCase())),
    [gwsCatalogItems, installedPluginsByName]
  );

  const gwsNeedsAuthPlugins = useMemo(
    () => gwsInstalledPlugins.filter((p) => p.connection?.status === 'needs_auth'),
    [gwsInstalledPlugins]
  );

  const isGwsOAuthPending = Boolean(
    oauthPending && gwsNameSet.has(oauthPending.pluginName.toLowerCase())
  );

  const installedSkillSlugs = useMemo(
    () => new Set((workspace?.skills ?? []).map((s) => s.slug.toLowerCase())),
    [workspace]
  );

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(
      (item) =>
        item.displayName.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
    );
  }, [catalog, query]);

  const filteredSkillTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SKILL_TEMPLATES;
    return SKILL_TEMPLATES.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
    );
  }, [query]);

  const syncWorkspace = (botId: string, meta: BotWorkspaceMeta) => {
    setWorkspace(meta);
    onBotWorkspaceUpdated(botId, meta);
  };

  // --- Global Plugins Actions ---
  const openConnectionPanel = (
    plugin: AgyPlugin,
    startReconnect = false,
    options?: { scrollToPanel?: boolean }
  ) => {
    setError(null);
    setNotice(null);
    if (expandedPluginName === plugin.name && !startReconnect && !options?.scrollToPanel) {
      setExpandedPluginName(null);
      setReconnectMode(false);
      return;
    }
    setExpandedPluginName(plugin.name);
    setReconnectMode(startReconnect);
    const methods = plugin.connection?.supportedMethods ?? [];
    setSelectedMethod(methods[0] ?? 'oauth');
    setTokenInput('');
    setShowToken(false);
    setCustomServerUrl(plugin.connection?.serverUrl ?? '');
    const nextVars: Record<string, string> = {};
    for (const v of plugin.connection?.variables ?? []) {
      nextVars[v.name] = '';
    }
    setVariableInputs(nextVars);

    if (options?.scrollToPanel) {
      requestAnimationFrame(() => {
        const el = document.querySelector(
          `[data-installed-plugin="${CSS.escape(plugin.name)}"]`
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  };

  const handleInstallPlugin = async (target: string, key: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(key);
    try {
      const res = await api.installPlugin(target);
      onPluginsChange(res.plugins);
      setNotice(res.output || `Installed ${target}`);
      // Auto-expand Connect panel if newly installed plugin requires auth
      const targetBase = target.split('@')[0]?.trim().toLowerCase();
      const installedPlugin = res.plugins.find((p) => p.name.toLowerCase() === targetBase);
      if (installedPlugin?.connection?.status === 'needs_auth') {
        openConnectionPanel(installedPlugin, false, { scrollToPanel: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to install plugin');
    } finally {
      setBusyKey(null);
    }
  };

  const handleTogglePlugin = async (plugin: AgyPlugin) => {
    setError(null);
    setNotice(null);
    setBusyKey(`toggle:${plugin.name}`);
    try {
      const res = plugin.enabled
        ? await api.disablePlugin(plugin.name)
        : await api.enablePlugin(plugin.name);
      onPluginsChange(res.plugins);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update plugin');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUninstallPlugin = async (name: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(`del-plugin:${name}`);
    try {
      const res = await api.uninstallPlugin(name);
      onPluginsChange(res.plugins);
      if (expandedPluginName === name) {
        setExpandedPluginName(null);
      }
      setNotice(`Uninstalled ${name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to uninstall plugin');
    } finally {
      setBusyKey(null);
    }
  };

  const handleStartOAuth = async (plugin: AgyPlugin) => {
    setError(null);
    setNotice(null);
    setBusyKey(`oauth:${plugin.name}`);
    try {
      const redirectUri = `${window.location.origin}/api/plugins/oauth/callback`;
      const res = await api.startPluginOAuth(plugin.name, {
        redirectUri,
        serverUrl: customServerUrl.trim() || plugin.connection?.serverUrl,
      });
      setOauthPending({
        pluginName: plugin.name,
        authUrl: res.authUrl,
        state: res.state,
        manualCallback: res.manualCallback,
      });
      setManualCallbackUrl('');

      const w = 540;
      const h = 680;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
      const popup = window.open(
        res.authUrl,
        `takt-oauth-${plugin.name}`,
        `width=${w},height=${h},left=${left},top=${top},noopener=no,noreferrer=no`
      );
      oauthPopupRef.current = popup;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start OAuth sign-in');
    } finally {
      setBusyKey(null);
    }
  };

  const handleInstallAndConnectGoogleWorkspace = async () => {
    if (!agyAvailable || gwsUninstalledItems.length === 0) return;
    setError(null);
    setNotice(null);
    setBusyKey('gws-batch');

    let latestPlugins = plugins;
    const failed: string[] = [];

    try {
      for (let i = 0; i < gwsUninstalledItems.length; i++) {
        const item = gwsUninstalledItems[i]!;
        setNotice(
          `Installing ${item.displayName} (${i + 1}/${gwsUninstalledItems.length})…`
        );
        try {
          const res = await api.installPlugin(item.target);
          latestPlugins = res.plugins;
          onPluginsChange(res.plugins);
        } catch (err) {
          failed.push(
            `${item.displayName}: ${err instanceof Error ? err.message : 'install failed'}`
          );
        }
      }

      const installedGws = latestPlugins.filter((p) =>
        gwsNameSet.has(p.name.toLowerCase())
      );
      const primaryGws =
        installedGws.find((p) => p.connection?.status === 'needs_auth') ??
        installedGws[0];

      if (failed.length > 0) {
        setError(`Some plugins failed to install: ${failed.join(' · ')}`);
      }

      if (primaryGws) {
        setNotice(
          `All Google Workspace plugins ready (${installedGws.length} installed). Opening Google OAuth to grant all scopes…`
        );
        await handleStartOAuth(primaryGws);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleConnectAllGoogleWorkspace = async () => {
    const target = gwsNeedsAuthPlugins[0] ?? gwsInstalledPlugins[0];
    if (!target) return;
    await handleStartOAuth(target);
  };

  const handleCompleteManualOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCallbackUrl.trim()) return;
    setError(null);
    setNotice(null);
    setBusyKey('oauth-manual-complete');
    try {
      const res = await api.completePluginOAuth({
        callbackUrl: manualCallbackUrl.trim(),
      });
      onPluginsChange(res.plugins);
      setOauthPending(null);
      setManualCallbackUrl('');
      setReconnectMode(false);
      const parts: string[] = [];
      if (res.accountLabel) parts.push(res.accountLabel);
      if (res.coveredPlugins.length > 1) {
        parts.push(`active plugins: ${res.coveredPlugins.join(', ')}`);
      }
      const suffix = parts.length > 0 ? ` (${parts.join(' · ')})` : '';
      setNotice(
        `${formatPluginDisplayName(res.pluginName)} connected successfully${suffix}!`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to complete OAuth from redirect URL'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleConnectCredentials = async (
    plugin: AgyPlugin,
    method: 'stdio_token' | 'bearer' | 'variables'
  ) => {
    setError(null);
    setNotice(null);
    setBusyKey(`connect:${plugin.name}`);
    try {
      const res = await api.connectPlugin(plugin.name, {
        method,
        token: method === 'variables' ? undefined : tokenInput.trim(),
        serverUrl:
          method === 'bearer'
            ? customServerUrl.trim() || plugin.connection?.serverUrl
            : undefined,
        variables: method === 'variables' ? variableInputs : undefined,
      });
      onPluginsChange(res.plugins);
      setTokenInput('');
      setReconnectMode(false);
      const label = res.accountLabel ? ` (${res.accountLabel})` : '';
      const tools = typeof res.toolCount === 'number' ? ` · ${res.toolCount} tools` : '';
      setNotice(`${formatPluginDisplayName(plugin.name)} connected successfully${label}${tools}!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect plugin');
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestConnection = async (plugin: AgyPlugin) => {
    setError(null);
    setNotice(null);
    setBusyKey(`test:${plugin.name}`);
    try {
      const res = await api.testPluginConnection(plugin.name);
      onPluginsChange(res.plugins);
      if (res.ok) {
        const parts: string[] = [];
        if (res.accountLabel) parts.push(res.accountLabel);
        if (typeof res.toolCount === 'number') parts.push(`${res.toolCount} MCP tools`);
        const suffix = parts.length > 0 ? ` — ${parts.join(' · ')}` : '';
        setNotice(`${plugin.name} connection is active and verified${suffix}`);
      } else {
        setError(res.error || `Failed to verify ${plugin.name} connection`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to test ${plugin.name} connection`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDisconnectPlugin = async (plugin: AgyPlugin) => {
    setError(null);
    setNotice(null);
    setBusyKey(`disconnect:${plugin.name}`);
    try {
      const res = await api.disconnectPlugin(plugin.name);
      onPluginsChange(res.plugins);
      setReconnectMode(false);
      setNotice(`Disconnected ${plugin.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect plugin');
    } finally {
      setBusyKey(null);
    }
  };

  // --- Per-Bot MCP Actions ---
  const loadMcpIntoForm = (srv: McpServerConfig) => {
    setMcpName(srv.name);
    setMcpTransport(srv.transport);
    setMcpCommand(srv.command ?? 'npx');
    setMcpArgsText((srv.args ?? []).join(' '));
    setMcpUrl(srv.url ?? '');
    const authHeader = srv.headers?.Authorization || srv.headers?.authorization || '';
    if (srv.transport === 'http') {
      if (authHeader.toLowerCase().startsWith('bearer ') && Object.keys(srv.headers ?? {}).length === 1) {
        setMcpAuthMode('bearer');
        setMcpBearerToken(authHeader.slice(7).trim());
        setMcpHeadersText('');
      } else if (srv.headers && Object.keys(srv.headers).length > 0) {
        setMcpAuthMode('headers');
        setMcpBearerToken('');
        setMcpHeadersText(
          Object.entries(srv.headers)
            .map(([k, v]) => `${k}: ${v}`)
            .join('\n')
        );
      } else {
        setMcpAuthMode('oauth');
        setMcpBearerToken('');
        setMcpHeadersText('');
      }
    } else {
      setMcpBearerToken('');
      setMcpHeadersText('');
    }
    setMcpEnvText(
      srv.env
        ? Object.entries(srv.env)
            .map(([k, v]) => `${k}=${v}`)
            .join('\n')
        : ''
    );
  };

  const handleSaveMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = mcpName.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!cleanName) return;

    // Remote HTTP MCP with OAuth 2.0 (DCR + PKCE) — synced globally to all bots with auto-refresh
    if (mcpTransport === 'http' && mcpAuthMode === 'oauth') {
      const cleanUrl = mcpUrl.trim();
      if (!cleanUrl) {
        setError('Enter an MCP server URL (e.g. https://mcp.supabase.com/mcp)');
        return;
      }
      setError(null);
      setNotice(null);
      setBusyKey('custom-mcp-oauth');
      try {
        const redirectUri = `${window.location.origin}/api/plugins/oauth/callback`;
        const res = await api.startPluginOAuth(cleanName, {
          redirectUri,
          serverUrl: cleanUrl,
        });
        setOauthPending({
          pluginName: cleanName,
          authUrl: res.authUrl,
          state: res.state,
          manualCallback: res.manualCallback,
        });
        setManualCallbackUrl('');

        const w = 540;
        const h = 680;
        const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
        const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
        const popup = window.open(
          res.authUrl,
          `takt-oauth-${cleanName}`,
          `width=${w},height=${h},left=${left},top=${top},noopener=no,noreferrer=no`
        );
        oauthPopupRef.current = popup;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to start MCP OAuth');
      } finally {
        setBusyKey(null);
      }
      return;
    }

    if (!targetBot) return;
    setError(null);
    setNotice(null);
    setBusyKey('save-mcp');
    try {
      const env: Record<string, string> = {};
      for (const line of mcpEnvText.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.includes('=')) continue;
        const eqIdx = trimmed.indexOf('=');
        const k = trimmed.slice(0, eqIdx).trim();
        const v = trimmed.slice(eqIdx + 1).trim();
        if (k) env[k] = v;
      }

      const headers: Record<string, string> = {};
      if (mcpTransport === 'http') {
        if (mcpAuthMode === 'bearer') {
          const tok = mcpBearerToken.trim();
          if (tok) {
            headers.Authorization = tok.toLowerCase().startsWith('bearer ')
              ? tok
              : `Bearer ${tok}`;
          }
        } else {
          for (const line of mcpHeadersText.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const sepIdx = trimmed.includes(':') ? trimmed.indexOf(':') : trimmed.indexOf('=');
            if (sepIdx === -1) continue;
            const k = trimmed.slice(0, sepIdx).trim();
            const v = trimmed.slice(sepIdx + 1).trim();
            if (k && v) headers[k] = v;
          }
        }
      }

      const res = await api.upsertBotMcp(targetBot.id, {
        name: cleanName,
        transport: mcpTransport,
        command: mcpTransport === 'stdio' ? mcpCommand.trim() : undefined,
        args:
          mcpTransport === 'stdio'
            ? mcpArgsText.trim().split(/\s+/).filter(Boolean)
            : undefined,
        url: mcpTransport === 'http' ? mcpUrl.trim() : undefined,
        headers: mcpTransport === 'http' && Object.keys(headers).length > 0 ? headers : undefined,
        env: Object.keys(env).length > 0 ? env : undefined,
      });
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Saved MCP "${res.server.name}" to ${targetBot.handle}`);
      setMcpName('');
      setMcpArgsText('');
      setMcpUrl('');
      setMcpBearerToken('');
      setMcpHeadersText('');
      setMcpEnvText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save MCP server');
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleMcp = async (srv: McpServerConfig) => {
    if (!targetBot) return;
    setError(null);
    setBusyKey(`toggle-mcp:${srv.name}`);
    try {
      const res = await api.upsertBotMcp(targetBot.id, { ...srv, disabled: !srv.disabled });
      syncWorkspace(targetBot.id, res.workspace);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update MCP server');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteMcp = async (name: string) => {
    if (!targetBot) return;
    setError(null);
    setBusyKey(`del-mcp:${name}`);
    try {
      const res = await api.deleteBotMcp(targetBot.id, name);
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Removed MCP "${name}" from ${targetBot.handle}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete MCP server');
    } finally {
      setBusyKey(null);
    }
  };

  // --- Skill Actions ---
  const handleQuickInstallSkill = async (tpl: BotSkill) => {
    if (!targetBot) return;
    setError(null);
    setNotice(null);
    setBusyKey(`tpl-skill:${tpl.slug}`);
    try {
      const res = await api.upsertBotSkill(targetBot.id, tpl);
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Installed skill "${tpl.name}" to ${targetBot.handle}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to install skill');
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportSkillUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetBot || !skillUrl.trim()) return;
    setError(null);
    setNotice(null);
    setBusyKey('import-skill-url');
    try {
      const res = await api.importBotSkillUrl(targetBot.id, skillUrl.trim());
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Imported skill "${res.skill.name}" into ${targetBot.handle}`);
      setSkillUrl('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import skill URL');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveCustomSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetBot || !skillName.trim() || !skillContent.trim()) return;
    setError(null);
    setNotice(null);
    setBusyKey('save-skill');
    try {
      const res = await api.upsertBotSkill(targetBot.id, {
        slug: skillSlug,
        name: skillName.trim(),
        description: skillDesc.trim(),
        content: skillContent.trim(),
      });
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Saved skill "${res.skill.name}" to ${targetBot.handle}`);
      setSkillSlug(undefined);
      setSkillName('');
      setSkillDesc('');
      setSkillContent('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save skill');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteSkill = async (slug: string) => {
    if (!targetBot) return;
    setError(null);
    setBusyKey(`del-skill:${slug}`);
    try {
      const res = await api.deleteBotSkill(targetBot.id, slug);
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Removed skill "${slug}" from ${targetBot.handle}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete skill');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Takt Extensions Studio"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-3 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 8 }}
        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
        className="flex max-h-[90dvh] w-full max-w-[780px] flex-col overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Package className="h-4 w-4 text-[#0099FF]" strokeWidth={1.5} />
              <h2 className="font-display truncate text-[16px] font-semibold text-[var(--text-primary)]">
                Extensions Studio
              </h2>
            </div>
            <p className="mt-0.5 truncate font-mono-tabular text-[11px] text-[var(--text-muted)]">
              Plugins, MCP servers, and Skills · synced directly with agy CLI &amp; .agents/
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Tabs + Target Bot Selector */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-input)] px-4 sm:px-5">
          <div className="flex">
            <button
              type="button"
              onClick={() => {
                setTab('plugins-mcp');
                setError(null);
                setNotice(null);
              }}
              className={`flex items-center gap-1.5 border-b-2 px-3 py-2.5 font-mono-tabular text-[12px] transition-colors ${
                tab === 'plugins-mcp'
                  ? 'border-[#0099FF] text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <Plug className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>
                Plugins &amp; MCP ({plugins.length + (workspace?.mcpServers.length ?? 0)})
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('skills');
                setError(null);
                setNotice(null);
              }}
              className={`flex items-center gap-1.5 border-b-2 px-3 py-2.5 font-mono-tabular text-[12px] transition-colors ${
                tab === 'skills'
                  ? 'border-[#0099FF] text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>Skills ({workspace?.skills.length ?? 0})</span>
            </button>
          </div>

          {/* Bot scope picker */}
          {bots.length > 0 && (
            <div className="flex items-center gap-2 py-1.5">
              <span className="font-mono-tabular text-[10.5px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Bot:
              </span>
              <select
                value={targetBot?.id ?? ''}
                onChange={(e) => setTargetBotId(e.target.value)}
                className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1 font-mono-tabular text-[11.5px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
              >
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.handle} ({b.name})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Search Bar */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 py-2 sm:px-5">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" strokeWidth={1.5} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              tab === 'plugins-mcp'
                ? 'Search Google Workspace, Notion, ClickUp, or MCP servers…'
                : 'Search skill library (security-audit, repo-audit, docker-triage…)'
            }
            className="w-full bg-transparent text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
          />
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-5">
          {error && (
            <div className="flex items-start gap-2 rounded-[6px] border border-[rgba(217,83,79,0.35)] bg-[rgba(217,83,79,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#E68A87]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}
          {notice && (
            <div className="flex items-start gap-2 rounded-[6px] border border-[rgba(95,167,119,0.35)] bg-[rgba(95,167,119,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#8AC99E]">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              <span className="min-w-0 flex-1 break-words">{notice}</span>
            </div>
          )}

          {tab === 'plugins-mcp' ? (
            <>
              {/* 1. Installed Global agy Plugins */}
              <section>
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    Global agy Plugins ({plugins.length}) — shared across all bots
                  </span>
                  {!agyAvailable && (
                    <span className="font-mono-tabular text-[10.5px] text-[#D4A359]">
                      agy CLI not detected
                    </span>
                  )}
                </div>

                {plugins.length === 0 ? (
                  <p className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2.5 font-mono-tabular text-[12px] text-[var(--text-muted)]">
                    No global agy plugins installed yet. Install Google Workspace or partner integrations below.
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--border-hairline)] rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)]">
                    {plugins.map((plugin) => {
                      const conn = plugin.connection;
                      const connStatus = conn?.status ?? 'ready';
                      const isExpanded = expandedPluginName === plugin.name;
                      const isBusy =
                        busyKey === `toggle:${plugin.name}` ||
                        busyKey === `del-plugin:${plugin.name}` ||
                        busyKey === `oauth:${plugin.name}` ||
                        busyKey === `connect:${plugin.name}` ||
                        busyKey === `test:${plugin.name}` ||
                        busyKey === `disconnect:${plugin.name}`;
                      const isOAuthWaiting =
                        oauthPending?.pluginName.toLowerCase() === plugin.name.toLowerCase();

                      const dotColor = !plugin.enabled
                        ? 'bg-[#525252]'
                        : connStatus === 'needs_auth' || connStatus === 'cli_auth'
                          ? 'bg-[#D4A359]'
                          : 'bg-[#5FA777]';

                      const supportedMethods = conn?.supportedMethods ?? [];

                      return (
                        <div
                          key={plugin.name}
                          data-installed-plugin={plugin.name}
                          className="transition-colors"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`} />
                                <span className="font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]">
                                  {plugin.name}
                                </span>
                                <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                  {plugin.skills.length} skills · {plugin.mcpServers.length} MCP
                                </span>

                                {connStatus === 'connected' && (
                                  <span className="inline-flex items-center gap-1 rounded border border-[rgba(95,167,119,0.3)] bg-[rgba(95,167,119,0.1)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[#8AC99E]">
                                    <Check className="h-2.5 w-2.5" strokeWidth={2} />
                                    <span>
                                      Connected
                                      {typeof conn?.toolCount === 'number'
                                        ? ` · ${conn.toolCount} tools`
                                        : conn?.accountLabel
                                          ? ` · ${conn.accountLabel}`
                                          : ''}
                                    </span>
                                  </span>
                                )}

                                {connStatus === 'needs_auth' && (
                                  <span className="inline-flex items-center gap-1 rounded border border-[rgba(212,163,89,0.35)] bg-[rgba(212,163,89,0.1)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[#E3BA78]">
                                    <span>Not connected</span>
                                  </span>
                                )}

                                {connStatus === 'cli_auth' && (
                                  <span className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--text-secondary)]">
                                    <span>CLI auth</span>
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {connStatus === 'needs_auth' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openConnectionPanel(plugin, false)}
                                  className="inline-flex items-center gap-1 rounded border border-[rgba(0,153,255,0.45)] bg-[rgba(0,153,255,0.14)] px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium text-[#5CC2FF] transition-colors hover:bg-[#0099FF] hover:text-white disabled:opacity-40"
                                >
                                  <Link2 className="h-3 w-3" strokeWidth={1.75} />
                                  <span>{isExpanded ? 'Close' : 'Connect'}</span>
                                </button>
                              )}

                              {connStatus === 'connected' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openConnectionPanel(plugin, false)}
                                  className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
                                >
                                  <KeyRound className="h-3 w-3" strokeWidth={1.5} />
                                  <span>{isExpanded ? 'Close' : 'Account'}</span>
                                </button>
                              )}

                              {connStatus === 'cli_auth' && (
                                <button
                                  type="button"
                                  onClick={() => openConnectionPanel(plugin, false)}
                                  className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                                >
                                  <Terminal className="h-3 w-3" strokeWidth={1.5} />
                                  <span>{isExpanded ? 'Close' : 'Setup'}</span>
                                </button>
                              )}

                              {plugin.source !== 'custom-mcp' && (
                                <button
                                  type="button"
                                  disabled={!agyAvailable || isBusy}
                                  onClick={() => void handleTogglePlugin(plugin)}
                                  className={`rounded border px-2 py-0.5 font-mono-tabular text-[11px] transition-colors disabled:opacity-40 ${
                                    plugin.enabled
                                      ? 'border-[rgba(95,167,119,0.35)] bg-[rgba(95,167,119,0.1)] text-[#8AC99E]'
                                      : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                                  }`}
                                >
                                  {plugin.enabled ? 'Enabled' : 'Disabled'}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={
                                  (plugin.source !== 'custom-mcp' && !agyAvailable) || isBusy
                                }
                                onClick={() =>
                                  plugin.source === 'custom-mcp'
                                    ? void handleDisconnectPlugin(plugin)
                                    : void handleUninstallPlugin(plugin.name)
                                }
                                title={
                                  plugin.source === 'custom-mcp'
                                    ? `Remove custom MCP ${plugin.name}`
                                    : `Uninstall ${plugin.name}`
                                }
                                className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[#E68A87] disabled:opacity-40"
                              >
                                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                              </button>
                            </div>
                          </div>

                          {/* Expandable Inline Connection Panel */}
                          {isExpanded && conn && (
                            <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-3">
                              {connStatus === 'cli_auth' ? (
                                <div className="space-y-2 text-[12px] text-[var(--text-secondary)]">
                                  <p className="leading-[1.5]">
                                    {conn.cliHint ||
                                      'This plugin does not use an MCP server and requires signing in via the interactive CLI.'}
                                  </p>
                                  <div className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-2 font-mono-tabular text-[11.5px] text-[var(--text-primary)]">
                                    <div># Docker: docker exec -it takt-workspace agy</div>
                                    <div># Local/VPS: agy</div>
                                    <div className="text-[#8AC99E]">
                                      # Inside the TUI, type: /plugin → select {plugin.name}
                                    </div>
                                  </div>
                                </div>
                              ) : connStatus === 'connected' && !reconnectMode ? (
                                <div className="space-y-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="space-y-0.5">
                                      <div className="flex items-center gap-2 font-mono-tabular text-[11.5px] text-[var(--text-primary)]">
                                        <span className="text-[#8AC99E]">● Connected</span>
                                        {conn.authMethod === 'oauth' && (
                                          <span className="text-[var(--text-muted)]">
                                            via OAuth 2.0
                                            {conn.hasRefreshToken ? ' (auto-refresh)' : ''}
                                          </span>
                                        )}
                                        {conn.authMethod === 'stdio_token' && (
                                          <span className="text-[var(--text-muted)]">via API Token</span>
                                        )}
                                        {conn.authMethod === 'bearer' && (
                                          <span className="text-[var(--text-muted)]">via Bearer Token</span>
                                        )}
                                        {conn.authMethod === 'variables' && (
                                          <span className="text-[var(--text-muted)]">via Credentials</span>
                                        )}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                        {conn.accountLabel && <span>{conn.accountLabel}</span>}
                                        {conn.tokenHint && <span>{conn.tokenHint}</span>}
                                        {conn.mcpKey ? (
                                          <span>synced as global MCP `{conn.mcpKey}`</span>
                                        ) : (
                                          <span>auto-injected to all bots</span>
                                        )}
                                      </div>
                                      {conn.lastError && (
                                        <p className="font-mono-tabular text-[11px] text-[#E68A87]">
                                          Last check: {conn.lastError}
                                        </p>
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleTestConnection(plugin)}
                                        className="inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] disabled:opacity-40"
                                      >
                                        {busyKey === `test:${plugin.name}` ? (
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : (
                                          <RefreshCw className="h-3 w-3" strokeWidth={1.5} />
                                        )}
                                        <span>Test</span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => openConnectionPanel(plugin, true)}
                                        className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--text-secondary)] transition-colors hover:text-white disabled:opacity-40"
                                      >
                                        Reconnect
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleDisconnectPlugin(plugin)}
                                        className="inline-flex items-center gap-1 rounded-[5px] border border-[rgba(217,83,79,0.3)] bg-[rgba(217,83,79,0.08)] px-2.5 py-1 font-mono-tabular text-[11px] text-[#E68A87] transition-colors hover:bg-[rgba(217,83,79,0.18)] disabled:opacity-40"
                                      >
                                        <Unplug className="h-3 w-3" strokeWidth={1.5} />
                                        <span>Disconnect</span>
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-3">
                                  {/* Auth Method Selector Tabs */}
                                  {supportedMethods.length > 1 && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {supportedMethods.map((method) => (
                                        <button
                                          key={method}
                                          type="button"
                                          onClick={() => {
                                            setSelectedMethod(method);
                                            setError(null);
                                          }}
                                          className={`rounded-[5px] border px-2.5 py-1 font-mono-tabular text-[11px] transition-colors ${
                                            selectedMethod === method
                                              ? 'border-[rgba(0,153,255,0.45)] bg-[rgba(0,153,255,0.14)] text-[var(--text-primary)]'
                                              : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-secondary)]'
                                          }`}
                                        >
                                          {getMethodTabLabel(method)}
                                        </button>
                                      ))}
                                      {reconnectMode && (
                                        <button
                                          type="button"
                                          onClick={() => setReconnectMode(false)}
                                          className="ml-auto font-mono-tabular text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                                        >
                                          Cancel
                                        </button>
                                      )}
                                    </div>
                                  )}

                                  {/* OAuth 2.0 1-Click Flow */}
                                  {selectedMethod === 'oauth' && (
                                    <div className="space-y-2.5">
                                      <p className="text-[12px] leading-[1.5] text-[var(--text-secondary)]">
                                        Sign in directly via OAuth 2.0 to{' '}
                                        <span className="font-mono-tabular text-[var(--text-primary)]">
                                          {conn.serverUrl || formatPluginDisplayName(plugin.name)}
                                        </span>
                                        . Tokens are automatically synced across all bots and refreshed
                                        before they expire.
                                      </p>

                                      {isOAuthWaiting && oauthPending ? (
                                        <div className="space-y-2.5 rounded-[6px] border border-[rgba(0,153,255,0.3)] bg-[rgba(0,153,255,0.08)] px-3 py-2.5">
                                          <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div className="flex items-center gap-2 font-mono-tabular text-[11.5px] text-[#8AD0FF]">
                                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                              <span>
                                                {oauthPending.manualCallback
                                                  ? 'Remote/domain mode: click Allow in Google, then paste the redirect URL below'
                                                  : 'Waiting for authorization in browser…'}
                                              </span>
                                            </div>
                                            <div className="flex items-center gap-2">
                                              <a
                                                href={oauthPending.authUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[#5CC2FF] underline hover:text-white"
                                              >
                                                <span>Reopen link</span>
                                                <ExternalLink className="h-3 w-3" />
                                              </a>
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setOauthPending(null);
                                                  setManualCallbackUrl('');
                                                }}
                                                className="font-mono-tabular text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                              >
                                                Cancel
                                              </button>
                                            </div>
                                          </div>

                                          <form
                                            onSubmit={(e) => void handleCompleteManualOAuth(e)}
                                            className="space-y-1.5 border-t border-[rgba(0,153,255,0.2)] pt-2"
                                          >
                                            <p className="text-[11.5px] leading-[1.45] text-[#B8D8F0]">
                                              {oauthPending.manualCallback ? (
                                                <>
                                                  After clicking <strong>Allow</strong>, your browser will redirect to{' '}
                                                  <code className="font-mono-tabular text-[#E8F4FF]">
                                                    http://127.0.0.1/oauth2callback?...
                                                  </code>{' '}
                                                  (a page error / failed load is <strong>normal</strong>). Copy the full URL from the address bar and paste it here:
                                                </>
                                              ) : (
                                                <>
                                                  If your browser does not return automatically after clicking <strong>Allow</strong>, copy the redirect URL from the address bar and paste it here:
                                                </>
                                              )}
                                            </p>
                                            <div className="flex flex-col gap-2 sm:flex-row">
                                              <input
                                                type="url"
                                                value={manualCallbackUrl}
                                                onChange={(e) => setManualCallbackUrl(e.target.value)}
                                                placeholder="http://127.0.0.1/oauth2callback?state=...&code=..."
                                                className="min-w-0 flex-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[#0099FF] focus:outline-none"
                                              />
                                              <button
                                                type="submit"
                                                disabled={
                                                  busyKey === 'oauth-manual-complete' ||
                                                  !manualCallbackUrl.trim()
                                                }
                                                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                                              >
                                                {busyKey === 'oauth-manual-complete' && (
                                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                )}
                                                <span>Complete Sign-In</span>
                                              </button>
                                            </div>
                                          </form>
                                        </div>
                                      ) : (
                                        <div className="flex flex-wrap items-center gap-2">
                                          <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => void handleStartOAuth(plugin)}
                                            className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                                          >
                                            {busyKey === `oauth:${plugin.name}` ? (
                                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                            ) : (
                                              <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
                                            )}
                                            <span>
                                              Sign in with {formatPluginDisplayName(plugin.name)}
                                            </span>
                                          </button>
                                          {supportedMethods.includes('stdio_token') && (
                                            <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                              or use the API Token tab for headless setup
                                            </span>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  )}

                                  {/* API Token (stdio_token) or Bearer Token */}
                                  {(selectedMethod === 'stdio_token' ||
                                    selectedMethod === 'bearer') && (
                                    <form
                                      onSubmit={(e) => {
                                        e.preventDefault();
                                        void handleConnectCredentials(plugin, selectedMethod);
                                      }}
                                      className="space-y-2.5"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <label className="font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                                          {conn.tokenLabel ||
                                            `${formatPluginDisplayName(plugin.name)} API Token`}
                                        </label>
                                        {conn.tokenHelpUrl && (
                                          <a
                                            href={conn.tokenHelpUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[#5CC2FF] hover:underline"
                                          >
                                            <span>Get token</span>
                                            <ExternalLink className="h-3 w-3" />
                                          </a>
                                        )}
                                      </div>

                                      {selectedMethod === 'bearer' && !conn.serverUrl && (
                                        <input
                                          type="url"
                                          value={customServerUrl}
                                          onChange={(e) => setCustomServerUrl(e.target.value)}
                                          placeholder="https://mcp.example.com/mcp"
                                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                                        />
                                      )}

                                      <div className="flex flex-col gap-2 sm:flex-row">
                                        <div className="relative flex-1">
                                          <input
                                            type={showToken ? 'text' : 'password'}
                                            value={tokenInput}
                                            onChange={(e) => setTokenInput(e.target.value)}
                                            placeholder={
                                              conn.tokenPlaceholder || 'Paste API token / secret…'
                                            }
                                            className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] py-1.5 pr-9 pl-3 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                                          />
                                          <button
                                            type="button"
                                            onClick={() => setShowToken((s) => !s)}
                                            title={showToken ? 'Hide token' : 'Show token'}
                                            className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                                          >
                                            {showToken ? (
                                              <EyeOff className="h-3.5 w-3.5" />
                                            ) : (
                                              <Eye className="h-3.5 w-3.5" />
                                            )}
                                          </button>
                                        </div>

                                        <button
                                          type="submit"
                                          disabled={isBusy || !tokenInput.trim()}
                                          className="inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                                        >
                                          {busyKey === `connect:${plugin.name}` && (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                          )}
                                          <span>Save &amp; Verify</span>
                                        </button>
                                      </div>

                                      {conn.tokenHelpHint && (
                                        <p className="text-[11.5px] leading-[1.45] text-[var(--text-muted)]">
                                          {conn.tokenHelpHint}
                                        </p>
                                      )}
                                    </form>
                                  )}

                                  {/* Plugin Variables Form */}
                                  {selectedMethod === 'variables' && conn.variables && (
                                    <form
                                      onSubmit={(e) => {
                                        e.preventDefault();
                                        void handleConnectCredentials(plugin, 'variables');
                                      }}
                                      className="space-y-2.5"
                                    >
                                      {conn.variables.map((v) => (
                                        <div key={v.name} className="space-y-1">
                                          <div className="flex items-center justify-between gap-2">
                                            <label className="font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                                              {v.title || v.name}
                                            </label>
                                            {v.link && (
                                              <a
                                                href={v.link}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[#5CC2FF] hover:underline"
                                              >
                                                <span>Open docs</span>
                                                <ExternalLink className="h-3 w-3" />
                                              </a>
                                            )}
                                          </div>
                                          <input
                                            type="password"
                                            value={variableInputs[v.name] ?? ''}
                                            onChange={(e) =>
                                              setVariableInputs((prev) => ({
                                                ...prev,
                                                [v.name]: e.target.value,
                                              }))
                                            }
                                            placeholder={v.name}
                                            className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                                          />
                                          {v.description && (
                                            <p className="text-[11px] text-[var(--text-muted)]">
                                              {v.description}
                                            </p>
                                          )}
                                        </div>
                                      ))}
                                      <div className="flex justify-end">
                                        <button
                                          type="submit"
                                          disabled={isBusy}
                                          className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                                        >
                                          {busyKey === `connect:${plugin.name}` && (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                          )}
                                          <span>Save Credentials</span>
                                        </button>
                                      </div>
                                    </form>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* 2. Marketplace Catalog (Google Workspace & Partners) */}
              {CATEGORIES.map((category) => {
                const items = filteredCatalog.filter((c) => c.category === category);
                if (items.length === 0) return null;
                const isGwsCategory = category === 'Google Workspace';
                const isGwsBusy =
                  busyKey === 'gws-batch' ||
                  (busyKey !== null &&
                    busyKey.startsWith('oauth:') &&
                    gwsNameSet.has(busyKey.slice('oauth:'.length).toLowerCase()));
                return (
                  <section key={category}>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        {category}
                      </span>

                      {isGwsCategory && agyAvailable && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {gwsUninstalledItems.length > 0 && (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleInstallAndConnectGoogleWorkspace()}
                              className="inline-flex items-center gap-1.5 rounded-[5px] border border-[rgba(0,153,255,0.45)] bg-[rgba(0,153,255,0.14)] px-2.5 py-1 font-mono-tabular text-[11px] font-medium text-[#5CC2FF] transition-colors hover:bg-[#0099FF] hover:text-white disabled:opacity-40"
                            >
                              {busyKey === 'gws-batch' ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Download className="h-3 w-3" strokeWidth={1.75} />
                              )}
                              <span>
                                Install &amp; Connect All ({gwsUninstalledItems.length})
                              </span>
                            </button>
                          )}

                          {gwsInstalledPlugins.length > 0 && (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleConnectAllGoogleWorkspace()}
                              className={`inline-flex items-center gap-1.5 rounded-[5px] border px-2.5 py-1 font-mono-tabular text-[11px] font-medium transition-colors disabled:opacity-40 ${
                                gwsNeedsAuthPlugins.length > 0
                                  ? 'border-[rgba(0,153,255,0.45)] bg-[#0099FF] text-white hover:bg-[#19A3FF]'
                                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {isGwsBusy && busyKey !== 'gws-batch' ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : gwsNeedsAuthPlugins.length > 0 ? (
                                <Link2 className="h-3 w-3" strokeWidth={1.75} />
                              ) : (
                                <RefreshCw className="h-3 w-3" strokeWidth={1.75} />
                              )}
                              <span>
                                {gwsNeedsAuthPlugins.length > 0
                                  ? `Connect All (${gwsInstalledPlugins.length})`
                                  : `Reconnect All (${gwsInstalledPlugins.length})`}
                              </span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {isGwsCategory && isGwsOAuthPending && oauthPending && (
                      <div className="mb-2.5 space-y-2.5 rounded-[6px] border border-[rgba(0,153,255,0.3)] bg-[rgba(0,153,255,0.08)] px-3 py-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 font-mono-tabular text-[11.5px] text-[#8AD0FF]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>
                              {oauthPending.manualCallback
                                ? 'Remote/domain mode: click Allow in Google, then paste the redirect URL below'
                                : 'Waiting for Google Workspace authorization in browser (one sign-in for all installed plugins)…'}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <a
                              href={oauthPending.authUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[#5CC2FF] underline hover:text-white"
                            >
                              <span>Open Google Sign-In</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                            <button
                              type="button"
                              onClick={() => {
                                setOauthPending(null);
                                setManualCallbackUrl('');
                              }}
                              className="font-mono-tabular text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>

                        <form
                          onSubmit={(e) => void handleCompleteManualOAuth(e)}
                          className="space-y-1.5 border-t border-[rgba(0,153,255,0.2)] pt-2"
                        >
                          <p className="text-[11.5px] leading-[1.45] text-[#B8D8F0]">
                            {oauthPending.manualCallback ? (
                              <>
                                After clicking <strong>Allow</strong>, your browser will redirect to{' '}
                                <code className="font-mono-tabular text-[#E8F4FF]">
                                  http://127.0.0.1/oauth2callback?...
                                </code>{' '}
                                (an error page is <strong>normal</strong>). Copy the full URL from the address bar and paste it here:
                              </>
                            ) : (
                              <>
                                If your browser does not return automatically after clicking <strong>Allow</strong>, copy the redirect URL from the address bar and paste it here:
                              </>
                            )}
                          </p>
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <input
                              type="url"
                              value={manualCallbackUrl}
                              onChange={(e) => setManualCallbackUrl(e.target.value)}
                              placeholder="http://127.0.0.1/oauth2callback?state=...&code=..."
                              className="min-w-0 flex-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[#0099FF] focus:outline-none"
                            />
                            <button
                              type="submit"
                              disabled={
                                busyKey === 'oauth-manual-complete' ||
                                !manualCallbackUrl.trim()
                              }
                              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                            >
                              {busyKey === 'oauth-manual-complete' && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              )}
                              <span>Complete Sign-In</span>
                            </button>
                          </div>
                        </form>
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {items.map((item) => {
                        const installed = installedPluginsByName.get(item.name.toLowerCase());
                        const isInstalling = busyKey === `install:${item.name}`;
                        return (
                          <div
                            key={item.target}
                            className="flex items-start justify-between gap-3 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[13px] font-medium text-[var(--text-primary)]">
                                  {item.displayName}
                                </span>
                                <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                                  {item.name}
                                </span>
                              </div>
                              <p className="mt-1 text-[12px] leading-[1.45] text-[var(--text-secondary)]">
                                {item.description}
                              </p>
                            </div>

                            {installed ? (
                              installed.connection?.status === 'needs_auth' ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openConnectionPanel(installed, false, { scrollToPanel: true })
                                  }
                                  className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[rgba(0,153,255,0.45)] bg-[rgba(0,153,255,0.14)] px-2.5 py-1 font-mono-tabular text-[11px] text-[#5CC2FF] transition-colors hover:bg-[#0099FF] hover:text-white"
                                >
                                  <Link2 className="h-3 w-3" strokeWidth={1.75} />
                                  <span>Connect</span>
                                </button>
                              ) : (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[rgba(95,167,119,0.3)] bg-[rgba(95,167,119,0.1)] px-2 py-1 font-mono-tabular text-[11px] text-[#8AC99E]">
                                  <Check className="h-3 w-3" strokeWidth={1.75} />
                                  <span>
                                    {installed.connection?.status === 'connected'
                                      ? 'Connected'
                                      : 'Installed'}
                                  </span>
                                </span>
                              )
                            ) : (
                              <button
                                type="button"
                                disabled={!agyAvailable || busyKey !== null}
                                onClick={() =>
                                  void handleInstallPlugin(item.target, `install:${item.name}`)
                                }
                                className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--text-primary)] transition-colors hover:border-[#0099FF] hover:bg-[#0099FF] hover:text-white disabled:opacity-40"
                              >
                                {isInstalling ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Download className="h-3 w-3" strokeWidth={1.5} />
                                )}
                                <span>{isInstalling ? 'Installing' : 'Install'}</span>
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}

              {/* 3. Custom Plugin Target */}
              <section className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5">
                <div className="mb-2 font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  Install Custom agy Plugin Target
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!customPluginTarget.trim()) return;
                    void handleInstallPlugin(customPluginTarget.trim(), 'custom-plugin').then(
                      () => setCustomPluginTarget('')
                    );
                  }}
                  className="flex flex-col gap-2 sm:flex-row"
                >
                  <input
                    type="text"
                    value={customPluginTarget}
                    onChange={(e) => setCustomPluginTarget(e.target.value)}
                    placeholder="plugin@antigravity-plugins-official or /path/to/plugin"
                    className="flex-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!agyAvailable || busyKey !== null || !customPluginTarget.trim()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                  >
                    {busyKey === 'custom-plugin' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Install</span>
                  </button>
                </form>
              </section>

              {/* 3.5 Full Composio MCP Catalog */}
              <ComposioCatalogSection searchQuery={query} />

              {/* Direct MCP configuration remains available only in the legacy Agy runtime. */}
              {agentRuntime === 'agy' && targetBot && (
                <section className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
                  <div className="flex items-center justify-between">
                    <span className="font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      Workspace MCP Servers for {targetBot.handle} (.agents/mcp_config.json)
                    </span>
                  </div>

                  {workspace && workspace.mcpServers.length > 0 && (
                    <div className="divide-y divide-[var(--border-hairline)] rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)]">
                      {workspace.mcpServers.map((srv) => (
                        <div
                          key={srv.name}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                        >
                          <button
                            type="button"
                            onClick={() => loadMcpIntoForm(srv)}
                            className="min-w-0 flex-1 text-left transition-opacity hover:opacity-80"
                          >
                            <div className="flex items-center gap-2">
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  srv.disabled ? 'bg-[#525252]' : 'bg-[#5FA777]'
                                }`}
                              />
                              <span className="font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]">
                                {srv.name}
                              </span>
                              <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.2 font-mono-tabular text-[10px] text-[var(--text-muted)]">
                                {srv.transport}
                              </span>
                            </div>
                            <p className="mt-0.5 truncate font-mono-tabular text-[11px] text-[var(--text-muted)]">
                              {srv.transport === 'http'
                                ? srv.url
                                : `${srv.command ?? ''} ${(srv.args ?? []).join(' ')}`.trim()}
                            </p>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleToggleMcp(srv)}
                              className={`rounded border px-2 py-0.5 font-mono-tabular text-[10.5px] transition-colors ${
                                srv.disabled
                                  ? 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                                  : 'border-[rgba(95,167,119,0.35)] bg-[rgba(95,167,119,0.1)] text-[#7CC092]'
                              }`}
                            >
                              {srv.disabled ? 'Off' : 'On'}
                            </button>
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleDeleteMcp(srv.name)}
                              title="Remove MCP server"
                              className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[#E68A87]"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5">
                    {MCP_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.name}
                        type="button"
                        onClick={() => loadMcpIntoForm(tpl)}
                        className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tabular text-[11.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      >
                        <Plus className="h-3 w-3" strokeWidth={1.5} />
                        <span>{tpl.name}</span>
                      </button>
                    ))}
                  </div>

                  <form
                    onSubmit={handleSaveMcp}
                    className="space-y-3 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                        {mcpTransport === 'http' && mcpAuthMode === 'oauth'
                          ? 'Connect Custom Remote MCP (All Bots)'
                          : `Add Custom MCP to ${targetBot.handle}`}
                      </span>
                      <div className="flex items-center gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5">
                        {(
                          [
                            { id: 'http', label: 'HTTP (Remote)' },
                            { id: 'stdio', label: 'Stdio (Local CLI)' },
                          ] as const
                        ).map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setMcpTransport(t.id)}
                            className={`rounded-[4px] px-2 py-0.5 font-mono-tabular text-[11px] transition-colors ${
                              mcpTransport === t.id
                                ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                            }`}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                          Server Name
                        </label>
                        <input
                          type="text"
                          value={mcpName}
                          onChange={(e) => setMcpName(e.target.value)}
                          placeholder={mcpTransport === 'http' ? 'e.g. supabase, linear' : 'e.g. github'}
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                      </div>

                      {mcpTransport === 'stdio' ? (
                        <div className="space-y-1">
                          <label className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                            Command
                          </label>
                          <input
                            type="text"
                            value={mcpCommand}
                            onChange={(e) => setMcpCommand(e.target.value)}
                            placeholder="npx, uvx, node"
                            className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                          />
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <label className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                            MCP Server URL
                          </label>
                          <input
                            type="url"
                            value={mcpUrl}
                            onChange={(e) => setMcpUrl(e.target.value)}
                            placeholder="https://mcp.supabase.com/mcp"
                            className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                          />
                        </div>
                      )}
                    </div>

                    {mcpTransport === 'http' ? (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                            Auth:
                          </span>
                          {(
                            [
                              { id: 'oauth', label: 'OAuth 2.0 (1-Click)' },
                              { id: 'bearer', label: 'Bearer Token' },
                              { id: 'headers', label: 'Custom Headers / None' },
                            ] as const
                          ).map((mode) => (
                            <button
                              key={mode.id}
                              type="button"
                              onClick={() => setMcpAuthMode(mode.id)}
                              className={`rounded-[5px] border px-2.5 py-1 font-mono-tabular text-[11px] transition-colors ${
                                mcpAuthMode === mode.id
                                  ? 'border-[rgba(0,153,255,0.45)] bg-[rgba(0,153,255,0.14)] text-[#8AD0FF]'
                                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {mode.label}
                            </button>
                          ))}
                        </div>

                        {mcpAuthMode === 'oauth' && (
                          <div className="space-y-2">
                            <p className="text-[11.5px] leading-[1.45] text-[var(--text-secondary)]">
                              Automatically uses OAuth 2.0 + PKCE + Dynamic Client Registration (ideal for{' '}
                              <span className="text-[var(--text-secondary)]">Supabase, Linear, Vercel, Sentry, Notion</span>
                              ). Tokens are synced to all bots with auto-refresh.
                            </p>

                            {oauthPending &&
                              !plugins.some(
                                (p) =>
                                  p.name.toLowerCase() === oauthPending.pluginName.toLowerCase()
                              ) && (
                                <div className="space-y-2 rounded-[6px] border border-[rgba(0,153,255,0.3)] bg-[rgba(0,153,255,0.08)] px-3 py-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 font-mono-tabular text-[11.5px] text-[#8AD0FF]">
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      <span>
                                        Waiting for OAuth authorization for {oauthPending.pluginName}…
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <a
                                        href={oauthPending.authUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[#5CC2FF] underline hover:text-white"
                                      >
                                        <span>Reopen link</span>
                                        <ExternalLink className="h-3 w-3" />
                                      </a>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOauthPending(null);
                                          setManualCallbackUrl('');
                                        }}
                                        className="font-mono-tabular text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                  <div className="flex flex-col gap-2 border-t border-[rgba(0,153,255,0.2)] pt-2 sm:flex-row">
                                    <input
                                      type="url"
                                      value={manualCallbackUrl}
                                      onChange={(e) => setManualCallbackUrl(e.target.value)}
                                      placeholder="If manual completion is needed, paste the redirect URL here…"
                                      className="min-w-0 flex-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[#0099FF] focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      disabled={
                                        busyKey === 'oauth-manual-complete' ||
                                        !manualCallbackUrl.trim()
                                      }
                                      onClick={(ev) =>
                                        void handleCompleteManualOAuth(
                                          ev as unknown as React.FormEvent
                                        )
                                      }
                                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                                    >
                                      {busyKey === 'oauth-manual-complete' && (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      )}
                                      <span>Complete Sign-In</span>
                                    </button>
                                  </div>
                                </div>
                              )}
                          </div>
                        )}

                        {mcpAuthMode === 'bearer' && (
                          <div className="relative">
                            <input
                              type={showMcpToken ? 'text' : 'password'}
                              value={mcpBearerToken}
                              onChange={(e) => setMcpBearerToken(e.target.value)}
                              placeholder="Paste Bearer / Personal Access Token (automatically added to the Authorization header)"
                              className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-1.5 pr-9 pl-3 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setShowMcpToken((s) => !s)}
                              title={showMcpToken ? 'Hide token' : 'Show token'}
                              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                            >
                              {showMcpToken ? (
                                <EyeOff className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        )}

                        {mcpAuthMode === 'headers' && (
                          <textarea
                            rows={2}
                            value={mcpHeadersText}
                            onChange={(e) => setMcpHeadersText(e.target.value)}
                            placeholder="Optional HTTP headers (e.g. x-api-key: YOUR_KEY per line; leave empty if no auth)"
                            className="w-full resize-none rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                          />
                        )}
                      </div>
                    ) : (
                      <>
                        <input
                          type="text"
                          value={mcpArgsText}
                          onChange={(e) => setMcpArgsText(e.target.value)}
                          placeholder="Args (e.g. -y @modelcontextprotocol/server-github)"
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                        <textarea
                          rows={2}
                          value={mcpEnvText}
                          onChange={(e) => setMcpEnvText(e.target.value)}
                          placeholder="Optional env vars (KEY=VALUE per line)"
                          className="w-full resize-none rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                      </>
                    )}

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={
                          busyKey !== null ||
                          !mcpName.trim() ||
                          (mcpTransport === 'http' && !mcpUrl.trim())
                        }
                        className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                      >
                        {(busyKey === 'custom-mcp-oauth' || busyKey === 'save-mcp') && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        )}
                        {mcpTransport === 'http' && mcpAuthMode === 'oauth' ? (
                          <>
                            <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
                            <span>Connect via OAuth 2.0</span>
                          </>
                        ) : (
                          <span>Save MCP to {targetBot.handle}</span>
                        )}
                      </button>
                    </div>
                  </form>
                </section>
              )}
            </>
          ) : (
            /* SKILLS TAB */
            targetBot && (
              <>
                {/* Installed Skills on Target Bot */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      Installed on {targetBot.handle} (.agents/skills/)
                    </span>
                    <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                      Tip: You can also ask @chief to install skills
                    </span>
                  </div>

                  {!workspace || workspace.skills.length === 0 ? (
                    <p className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2.5 font-mono-tabular text-[12px] text-[var(--text-muted)]">
                      No local skills on {targetBot.handle} yet. Install one from the library or URL below.
                    </p>
                  ) : (
                    <div className="divide-y divide-[var(--border-hairline)] rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)]">
                      {workspace.skills.map((skill) => (
                        <div
                          key={skill.slug}
                          className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSkillSlug(skill.slug);
                              setSkillName(skill.name);
                              setSkillDesc(skill.description);
                              setSkillContent(skill.content);
                            }}
                            className="min-w-0 flex-1 text-left transition-opacity hover:opacity-80"
                          >
                            <div className="font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]">
                              {skill.name}
                            </div>
                            {skill.description && (
                              <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                                {skill.description}
                              </p>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => void handleDeleteSkill(skill.slug)}
                            title="Delete skill"
                            className="shrink-0 rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[#E68A87]"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* 1-Click Curated Skill Library */}
                <section>
                  <div className="mb-2 font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    Skill Library (1-Click Install to {targetBot.handle})
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {filteredSkillTemplates.map((tpl) => {
                      const installed = installedSkillSlugs.has(tpl.slug.toLowerCase());
                      const isInstalling = busyKey === `tpl-skill:${tpl.slug}`;
                      return (
                        <div
                          key={tpl.slug}
                          className="flex items-start justify-between gap-3 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]">
                              {tpl.name}
                            </div>
                            <p className="mt-1 text-[12px] leading-[1.45] text-[var(--text-secondary)]">
                              {tpl.description}
                            </p>
                          </div>

                          {installed ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[rgba(95,167,119,0.3)] bg-[rgba(95,167,119,0.1)] px-2 py-1 font-mono-tabular text-[11px] text-[#8AC99E]">
                              <Check className="h-3 w-3" strokeWidth={1.75} />
                              <span>Installed</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleQuickInstallSkill(tpl)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--text-primary)] transition-colors hover:border-[#0099FF] hover:bg-[#0099FF] hover:text-white disabled:opacity-40"
                            >
                              {isInstalling ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Download className="h-3 w-3" strokeWidth={1.5} />
                              )}
                              <span>Install</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Install Skill from URL / GitHub */}
                <section className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5">
                  <div className="mb-2 flex items-center gap-1.5 font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    <Globe className="h-3 w-3" strokeWidth={1.5} />
                    <span>Import SKILL.md from URL or GitHub</span>
                  </div>
                  <form onSubmit={handleImportSkillUrl} className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="url"
                      value={skillUrl}
                      onChange={(e) => setSkillUrl(e.target.value)}
                      placeholder="https://github.com/org/repo/blob/main/skills/my-skill/SKILL.md"
                      className="flex-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busyKey !== null || !skillUrl.trim()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                    >
                      {busyKey === 'import-skill-url' && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      <span>Import</span>
                    </button>
                  </form>
                </section>

                {/* Author Custom SKILL.md */}
                <form
                  onSubmit={handleSaveCustomSkill}
                  className="space-y-3 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                      {skillSlug ? `Edit Skill: ${skillSlug}` : `Author Custom Skill for ${targetBot.handle}`}
                    </span>
                    {skillSlug && (
                      <button
                        type="button"
                        onClick={() => {
                          setSkillSlug(undefined);
                          setSkillName('');
                          setSkillDesc('');
                          setSkillContent('');
                        }}
                        className="font-mono-tabular text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <input
                      type="text"
                      value={skillName}
                      onChange={(e) => setSkillName(e.target.value)}
                      placeholder="Skill slug (e.g. sql-optimizer)"
                      className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                    <input
                      type="text"
                      value={skillDesc}
                      onChange={(e) => setSkillDesc(e.target.value)}
                      placeholder="Description (when should agy activate this?)"
                      className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </div>

                  <textarea
                    rows={4}
                    value={skillContent}
                    onChange={(e) => setSkillContent(e.target.value)}
                    placeholder="# Skill Instructions (Markdown)&#10;Write step-by-step protocols for this bot…"
                    className="w-full resize-none rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular text-[12px] leading-[1.55] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                  />

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={busyKey !== null || !skillName.trim() || !skillContent.trim()}
                      className="rounded-[6px] bg-[#0099FF] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                    >
                      Save SKILL.md
                    </button>
                  </div>
                </form>
              </>
            )
          )}
        </div>
      </motion.div>
    </div>
  );
}
