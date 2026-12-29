import type {
  ActiveRunInfo,
  AppBranding,
  AppUpdateStatus,
  AuthSessionInfo,
  AuthStatusResponse,
  AuthUser,
  BackgroundJob,
  BackgroundJobLogsResponse,
  Bot,
  BotLibraryItem,
  BotSecret,
  BotSkill,
  BotWorkspaceMeta,
  ComposioCatalogResponse,
  ComposioStatusResponse,
  CreateBotInput,
  CreateRoomInput,
  CreateRoutineInput,
  HealthResponse,
  ImportMemoryUrlInput,
  McpAuthRequest,
  McpConnectionInfo,
  McpServerConfig,
  MemoryContextPreview,
  MemoryEntry,
  MemoryScope,
  MemorySearchResult,
  Message,
  MessageAttachment,
  PiCustomDiscoverInput,
  PiCustomDiscoverResponse,
  PiCustomEndpointInput,
  PiModelOption,
  PiProviderOption,
  Room,
  Routine,
  SecretRequest,
  SecretScope,
  SendMessageInput,
  SendMessageResponse,
  TaktSseEvent,
  UpdateAppBrandingInput,
  UpdateBotInput,
  UpdateMemoryInput,
  UpdateRoomInput,
  UpdateRoutineInput,
  UpsertMemoryInput,
  UpsertSecretInput,
  UpsertSkillInput,
  UsageResponse,
  UserPreferences,
  WorkspaceFilePreview,
} from '@takt/shared';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    let errText = `${res.status} ${res.statusText}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) errText = data.error;
    } catch {
      // ignore json parse error
    }
    throw new Error(errText);
  }

  return res.json() as Promise<T>;
}

export const api = {
  getAuthStatus: () => request<AuthStatusResponse>('/api/auth/status'),

  getAuthSessions: () => request<{ sessions: AuthSessionInfo[] }>('/api/auth/sessions'),

  revokeAuthSession: (id: string) =>
    request<{ sessions: AuthSessionInfo[] }>(`/api/auth/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  revokeOtherAuthSessions: () =>
    request<{ sessions: AuthSessionInfo[] }>('/api/auth/sessions/revoke-others', {
      method: 'POST',
    }),

  verifyPassword: (password: string) =>
    request<{ ok: boolean }>('/api/auth/verify-password', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  getPreferences: () => request<{ preferences: UserPreferences }>('/api/preferences'),

  updatePreferences: (input: Partial<UserPreferences>) =>
    request<{ preferences: UserPreferences }>('/api/preferences', {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  setupOwner: (input: {
    name: string;
    username: string;
    password: string;
    composioApiKey?: string;
  }) =>
    request<{
      authenticated: boolean;
      user: AuthUser;
      composioConnected?: boolean;
      composioError?: string | null;
    }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  login: (input: { username?: string; password: string }) =>
    request<{ authenticated: boolean; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  logout: () =>
    request<{ authenticated: boolean; user: null }>('/api/auth/logout', {
      method: 'POST',
    }),

  getPiProviders: () => request<{ providers: PiProviderOption[] }>('/api/pi/providers'),

  getPiModels: (providerId?: string, force = false) => {
    const query = new URLSearchParams();
    if (providerId) query.set('provider', providerId);
    if (force) query.set('refresh', '1');
    const suffix = query.size ? `?${query.toString()}` : '';
    return request<{ models: PiModelOption[] }>(`/api/pi/models${suffix}`);
  },

  startPiLogin: (providerId: string, authType: 'api_key' | 'oauth') =>
    request<{ flowId: string; expiresAt: string }>('/api/pi/login', {
      method: 'POST',
      body: JSON.stringify({ providerId, authType }),
    }),

  getPiLoginNext: (flowId: string) => request<{
    id?: string;
    type?: 'event' | 'prompt';
    pending?: boolean;
    done?: boolean;
    error?: string | null;
    event?: { type: 'info' | 'auth_url' | 'device_code' | 'progress'; message?: string; url?: string; instructions?: string; links?: Array<{ url: string; label?: string }>; userCode?: string; verificationUri?: string; intervalSeconds?: number; expiresInSeconds?: number };
    prompt?: { type: 'text' | 'secret' | 'manual_code' | 'select'; message: string; placeholder?: string; options?: Array<{ id: string; label: string; description?: string }> };
  }>(`/api/pi/login/${encodeURIComponent(flowId)}/next`),

  getPiLoginEvents: (flowId: string) => request<{
    flowId: string;
    done: boolean;
    error: string | null;
    events: Array<{ id: string; type: 'event' | 'prompt'; event?: unknown; prompt?: unknown }>;
  }>(`/api/pi/login/${encodeURIComponent(flowId)}/events`),

  respondPiLogin: (flowId: string, id: string, value: string) =>
    request<{ accepted: boolean }>(`/api/pi/login/${encodeURIComponent(flowId)}/respond`, {
      method: 'POST',
      body: JSON.stringify({ id, value }),
    }),

  cancelPiLogin: (flowId: string) => request<{ canceled: boolean }>(`/api/pi/login/${encodeURIComponent(flowId)}/cancel`, { method: 'POST' }),

  disconnectPiProvider: (providerId: string) =>
    request<{ disconnected: boolean; providerId: string }>(`/api/pi/providers/${encodeURIComponent(providerId)}`, { method: 'DELETE' }),

  discoverPiCustomModels: (input: PiCustomDiscoverInput) =>
    request<PiCustomDiscoverResponse>('/api/pi/providers/custom/discover', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  savePiCustomEndpoint: (input: PiCustomEndpointInput, providerId?: string) =>
    request<{ provider: PiProviderOption }>(
      providerId
        ? `/api/pi/providers/custom/${encodeURIComponent(providerId)}`
        : '/api/pi/providers/custom',
      {
        method: providerId ? 'PUT' : 'POST',
        body: JSON.stringify(input),
      }
    ),

  getHealth: () => request<HealthResponse>('/api/health'),
  checkUpdates: (force = false) =>
    request<AppUpdateStatus>(`/api/updates/check${force ? '?force=1' : ''}`),

  getBranding: () => request<AppBranding>('/api/branding'),

  updateBranding: (input: UpdateAppBrandingInput) =>
    request<AppBranding>('/api/branding', {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  uploadBrandingFavicon: async (file: File): Promise<AppBranding> => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/branding/favicon', {
      method: 'POST',
      credentials: 'include',
      body: form,
    });
    if (!res.ok) {
      let errText = `${res.status} ${res.statusText}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) errText = data.error;
      } catch {
        // ignore json parse error
      }
      throw new Error(errText);
    }
    return res.json() as Promise<AppBranding>;
  },

  resetBrandingFavicon: () =>
    request<AppBranding>('/api/branding/favicon', {
      method: 'DELETE',
    }),

  uploadBrandingPwaIcons: async (icon192: Blob, icon512: Blob): Promise<AppBranding> => {
    const form = new FormData();
    form.append('icon192', icon192, 'icon-192.png');
    form.append('icon512', icon512, 'icon-512.png');
    const res = await fetch('/api/branding/pwa-icons', {
      method: 'POST',
      credentials: 'include',
      body: form,
    });
    if (!res.ok) {
      let errText = `${res.status} ${res.statusText}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) errText = data.error;
      } catch {
        // ignore json parse error
      }
      throw new Error(errText);
    }
    return res.json() as Promise<AppBranding>;
  },

  getBots: () => request<{ bots: Bot[] }>('/api/bots'),

  getBotWorkspace: (botId: string) =>
    request<BotWorkspaceMeta>(`/api/bots/${encodeURIComponent(botId)}/workspace`),

  getBotLibrary: (botId: string) =>
    request<{ items: BotLibraryItem[] }>(`/api/bots/${encodeURIComponent(botId)}/library`),

  getBotFileContent: (botId: string, filePath: string) =>
    request<WorkspaceFilePreview>(
      `/api/bots/${encodeURIComponent(botId)}/files/content?path=${encodeURIComponent(filePath)}`
    ),

  upsertBotSkill: (botId: string, input: UpsertSkillInput) =>
    request<{ skill: BotSkill; workspace: BotWorkspaceMeta }>(
      `/api/bots/${encodeURIComponent(botId)}/skills`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    ),

  importBotSkillUrl: (botId: string, url: string, name?: string) =>
    request<{ skill: BotSkill; workspace: BotWorkspaceMeta }>(
      `/api/bots/${encodeURIComponent(botId)}/skills/import-url`,
      {
        method: 'POST',
        body: JSON.stringify({ url, name }),
      }
    ),

  deleteBotSkill: (botId: string, slug: string) =>
    request<{ deleted: boolean; workspace: BotWorkspaceMeta }>(
      `/api/bots/${encodeURIComponent(botId)}/skills/${encodeURIComponent(slug)}`,
      { method: 'DELETE' }
    ),

  upsertBotMcp: (botId: string, server: McpServerConfig) =>
    request<{ server: McpServerConfig; workspace: BotWorkspaceMeta }>(
      `/api/bots/${encodeURIComponent(botId)}/mcp`,
      {
        method: 'POST',
        body: JSON.stringify(server),
      }
    ),

  deleteBotMcp: (botId: string, name: string) =>
    request<{ deleted: boolean; workspace: BotWorkspaceMeta }>(
      `/api/bots/${encodeURIComponent(botId)}/mcp/${encodeURIComponent(name)}`,
      { method: 'DELETE' }
    ),

  createBot: (input: CreateBotInput) =>
    request<{ bot: Bot }>('/api/bots', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateBot: (botId: string, input: UpdateBotInput) =>
    request<{ bot: Bot }>(`/api/bots/${encodeURIComponent(botId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteBot: (botId: string) =>
    request<{ deleted: boolean; id: string }>(`/api/bots/${encodeURIComponent(botId)}`, {
      method: 'DELETE',
    }),

  getRooms: () => request<{ rooms: Room[] }>('/api/rooms'),

  markRoomRead: (roomId: string) =>
    request<{ roomId: string; lastReadAt: string; unreadCount: number }>(
      `/api/rooms/${encodeURIComponent(roomId)}/read`,
      { method: 'POST' }
    ),

  getSecrets: () => request<{ secrets: BotSecret[] }>('/api/secrets'),

  createSecret: (input: UpsertSecretInput) =>
    request<{ secret: BotSecret }>('/api/secrets', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateSecret: (id: string, input: UpsertSecretInput) =>
    request<{ secret: BotSecret }>(`/api/secrets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteSecret: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/secrets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getSecretRequests: (roomId?: string) =>
    request<{ requests: SecretRequest[] }>(
      roomId ? `/api/secrets/requests?roomId=${encodeURIComponent(roomId)}` : '/api/secrets/requests'
    ),

  submitSecretRequest: (id: string, input: { value: string; scope?: SecretScope }) =>
    request<{ status: 'saved'; request: SecretRequest; secret: BotSecret }>(
      `/api/secrets/requests/${encodeURIComponent(id)}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    ),

  skipSecretRequest: (id: string) =>
    request<{ status: 'skipped'; request: SecretRequest }>(
      `/api/secrets/requests/${encodeURIComponent(id)}/skip`,
      { method: 'POST' }
    ),

  getMcpConnections: (botId?: string) =>
    request<{ connections: McpConnectionInfo[] }>(
      botId ? `/api/mcp/connections?botId=${encodeURIComponent(botId)}` : '/api/mcp/connections'
    ),

  startDirectMcpOAuth: (input: {
    name: string;
    serverUrl: string;
    scope?: SecretScope;
    botId?: string | null;
    redirectUri?: string;
    clientId?: string;
    clientSecret?: string;
  }) =>
    request<{
      authUrl: string;
      state: string;
      serverUrl: string;
      name: string;
      manualCallback?: boolean;
    }>('/api/mcp/oauth/start', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  completeDirectMcpOAuth: (input: { callbackUrl: string; state?: string }) =>
    request<{
      connected: boolean;
      connection: McpConnectionInfo;
      connections: McpConnectionInfo[];
    }>('/api/mcp/oauth/complete', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  connectDirectMcp: (input: {
    name: string;
    serverUrl: string;
    authMethod: 'bearer' | 'headers' | 'none';
    token?: string;
    headerName?: string;
    headers?: Record<string, string>;
    scope?: SecretScope;
    botId?: string | null;
  }) =>
    request<{
      connected: boolean;
      connection: McpConnectionInfo;
      connections: McpConnectionInfo[];
    }>('/api/mcp/connect', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  testDirectMcpConnection: (name: string) =>
    request<{
      ok: boolean;
      toolCount: number | null;
      error?: string;
      connection: McpConnectionInfo | null;
      connections: McpConnectionInfo[];
    }>(`/api/mcp/connections/${encodeURIComponent(name)}/test`, {
      method: 'POST',
    }),

  disconnectDirectMcpConnection: (name: string) =>
    request<{ deleted: boolean; name: string; connections: McpConnectionInfo[] }>(
      `/api/mcp/connections/${encodeURIComponent(name)}`,
      { method: 'DELETE' }
    ),

  getMcpAuthRequests: (roomId?: string) =>
    request<{ requests: McpAuthRequest[] }>(
      roomId
        ? `/api/mcp/auth-requests?roomId=${encodeURIComponent(roomId)}`
        : '/api/mcp/auth-requests'
    ),

  startMcpAuthRequestOAuth: (
    id: string,
    input?: { serverUrl?: string; scope?: SecretScope; redirectUri?: string }
  ) =>
    request<{
      authUrl?: string;
      state?: string;
      serverUrl?: string;
      manualCallback?: boolean;
      composio?: boolean;
      alreadyConnected?: boolean;
      request?: McpAuthRequest;
    }>(`/api/mcp/auth-requests/${encodeURIComponent(id)}/oauth/start`, {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),

  completeMcpAuthRequestOAuth: (id: string, input: { callbackUrl?: string; state?: string }) =>
    request<{ status: 'connected'; request?: McpAuthRequest }>(
      `/api/mcp/auth-requests/${encodeURIComponent(id)}/oauth/complete`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    ),

  connectMcpAuthRequest: (
    id: string,
    input: {
      authMethod: 'bearer' | 'headers' | 'none';
      serverUrl: string;
      token?: string;
      headerName?: string;
      headers?: Record<string, string>;
      scope?: SecretScope;
    }
  ) =>
    request<{ status: 'connected'; request?: McpAuthRequest }>(
      `/api/mcp/auth-requests/${encodeURIComponent(id)}/connect`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    ),

  confirmMcpAuthRequestComposio: (id: string) =>
    request<{ connected: boolean; request?: McpAuthRequest }>(
      `/api/mcp/auth-requests/${encodeURIComponent(id)}/confirm-composio`,
      { method: 'POST' }
    ),

  skipMcpAuthRequest: (id: string) =>
    request<{ status: 'skipped'; request: McpAuthRequest }>(
      `/api/mcp/auth-requests/${encodeURIComponent(id)}/skip`,
      { method: 'POST' }
    ),

  createRoom: (input: CreateRoomInput) =>
    request<{ room: Room }>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateRoom: (roomId: string, input: UpdateRoomInput) =>
    request<{ room: Room }>(`/api/rooms/${encodeURIComponent(roomId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteRoom: (roomId: string) =>
    request<{ deleted: boolean; id: string }>(`/api/rooms/${encodeURIComponent(roomId)}`, {
      method: 'DELETE',
    }),

  setMainRoom: (roomId: string) =>
    request<{ roomId: string; familyKey: string; isMainThread: boolean }>(
      `/api/rooms/${encodeURIComponent(roomId)}/set-main`,
      {
        method: 'POST',
      }
    ),

  clearRoom: (roomId: string) =>
    request<{ cleared: boolean; roomId: string }>(
      `/api/rooms/${encodeURIComponent(roomId)}/clear`,
      {
        method: 'POST',
      }
    ),

  getRoomMessages: (
    roomId: string,
    opts?: { limit?: number; before?: string | null; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams();
    if (opts?.limit) qs.set('limit', String(opts.limit));
    if (opts?.before) qs.set('before', opts.before);
    const query = qs.toString();
    return request<{
      room: Room;
      messages: Message[];
      hasMore?: boolean;
      nextCursor?: string | null;
    }>(
      `/api/rooms/${encodeURIComponent(roomId)}/messages${query ? `?${query}` : ''}`,
      opts?.signal ? { signal: opts.signal } : undefined
    );
  },

  sendMessage: (roomId: string, input: SendMessageInput) =>
    request<SendMessageResponse>(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  uploadRoomAttachments: async (
    roomId: string,
    files: File[]
  ): Promise<{ attachments: MessageAttachment[] }> => {
    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file, file.name || 'attachment');
    }
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/attachments`, {
      method: 'POST',
      credentials: 'include',
      body: formData,
    });
    if (!res.ok) {
      let errText = `${res.status} ${res.statusText}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) errText = data.error;
      } catch {
        // ignore json parse error
      }
      throw new Error(errText);
    }
    return res.json() as Promise<{ attachments: MessageAttachment[] }>;
  },

  resetRoomSession: (roomId: string, botId?: string) =>
    request<{ reset: boolean }>(`/api/rooms/${encodeURIComponent(roomId)}/reset`, {
      method: 'POST',
      body: JSON.stringify(botId ? { botId } : {}),
    }),

  getActiveRuns: () => request<{ activeRuns: ActiveRunInfo[] }>('/api/runs'),

  cancelRun: (runId: string) =>
    request<{ runId: string; canceled: boolean }>(
      `/api/runs/${encodeURIComponent(runId)}/cancel`,
      { method: 'POST' }
    ),

  getUsage: (refresh = false) =>
    request<UsageResponse>(`/api/usage${refresh ? '?refresh=1' : ''}`),

  getRoutines: () => request<{ routines: Routine[] }>('/api/routines'),

  createRoutine: (input: CreateRoutineInput) =>
    request<{ routine: Routine }>('/api/routines', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateRoutine: (id: string, input: UpdateRoutineInput) =>
    request<{ routine: Routine }>(`/api/routines/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteRoutine: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/routines/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  runRoutineNow: (id: string) =>
    request<{ status: 'ok' | 'silent' | 'error'; messageId?: string; error?: string; routine: Routine | null }>(
      `/api/routines/${encodeURIComponent(id)}/run`,
      { method: 'POST' }
    ),

  listRoomJobs: (roomId: string, activeOnly = false) =>
    request<{ jobs: BackgroundJob[] }>(
      `/api/jobs/room/${encodeURIComponent(roomId)}${activeOnly ? '?active=1' : ''}`
    ),

  getJobLogs: (jobId: string, tail = 80) =>
    request<BackgroundJobLogsResponse>(`/api/jobs/${encodeURIComponent(jobId)}/logs?tail=${tail}`),

  cancelJob: (jobId: string) =>
    request<{ job: BackgroundJob }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    }),

  getComposioStatus: () => request<ComposioStatusResponse>('/api/composio/status'),

  getComposioCatalog: (q?: string) =>
    request<ComposioCatalogResponse>(
      `/api/composio/catalog${q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`
    ),

  connectComposio: (apiKey: string) =>
    request<ComposioCatalogResponse>('/api/composio/connect', {
      method: 'POST',
      body: JSON.stringify({ apiKey }),
    }),

  createComposioToolkitLink: (slug: string, callbackUrl?: string) =>
    request<{ redirectUrl: string; toolkit: string }>(
      `/api/composio/toolkits/${encodeURIComponent(slug)}/link`,
      {
        method: 'POST',
        body: JSON.stringify(callbackUrl ? { callbackUrl } : {}),
      }
    ),

  setComposioToolkitAccess: (slug: string, botId: string, enabled: boolean) =>
    request<ComposioCatalogResponse>(
      `/api/composio/toolkits/${encodeURIComponent(slug)}/access/${encodeURIComponent(botId)}`,
      { method: 'PUT', body: JSON.stringify({ enabled }) }
    ),

  disconnectComposioToolkit: (accountId: string) =>
    request<ComposioCatalogResponse>(
      `/api/composio/accounts/${encodeURIComponent(accountId)}`,
      { method: 'DELETE' }
    ),

  disconnectComposio: () =>
    request<ComposioCatalogResponse>('/api/composio/connect', {
      method: 'DELETE',
    }),

  exportRoomUrl: (roomId: string) => `/api/rooms/${encodeURIComponent(roomId)}/export`,

  getMemories: (params?: {
    q?: string;
    scope?: MemoryScope;
    roomId?: string | null;
    botId?: string | null;
    tag?: string;
    pinned?: boolean;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.scope) qs.set('scope', params.scope);
    if (params?.roomId) qs.set('roomId', params.roomId);
    if (params?.botId) qs.set('botId', params.botId);
    if (params?.tag?.trim()) qs.set('tag', params.tag.trim());
    if (params?.pinned) qs.set('pinned', '1');
    if (params?.limit) qs.set('limit', String(params.limit));
    const query = qs.toString();
    return request<{ entries: MemoryEntry[]; results: MemorySearchResult[] }>(
      `/api/memories${query ? `?${query}` : ''}`
    );
  },

  getMemoryContext: (roomId?: string | null, botId?: string | null) => {
    const qs = new URLSearchParams();
    if (roomId) qs.set('roomId', roomId);
    if (botId) qs.set('botId', botId);
    const query = qs.toString();
    return request<{ context: MemoryContextPreview }>(
      `/api/memories/context${query ? `?${query}` : ''}`
    );
  },

  getMemoryEntry: (idOrSlug: string) =>
    request<{ entry: MemoryEntry }>(`/api/memories/${encodeURIComponent(idOrSlug)}`),

  upsertMemory: (input: UpsertMemoryInput) =>
    request<{ entry: MemoryEntry; action: 'created' | 'updated' }>('/api/memories', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  importMemoryUrl: (input: ImportMemoryUrlInput) =>
    request<{ entry: MemoryEntry; action: 'created' | 'updated' }>('/api/memories/import-url', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateMemory: (id: string, patch: UpdateMemoryInput) =>
    request<{ entry: MemoryEntry }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteMemory: (id: string, scope?: MemoryScope) =>
    request<{ deleted: boolean; entry: MemoryEntry }>(
      `/api/memories/${encodeURIComponent(id)}${scope ? `?scope=${encodeURIComponent(scope)}` : ''}`,
      { method: 'DELETE' }
    ),

  exportMemoriesUrl: (params?: {
    id?: string;
    scope?: MemoryScope;
    roomId?: string | null;
    botId?: string | null;
    q?: string;
    tag?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.id) qs.set('id', params.id);
    if (params?.scope) qs.set('scope', params.scope);
    if (params?.roomId) qs.set('roomId', params.roomId);
    if (params?.botId) qs.set('botId', params.botId);
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.tag?.trim()) qs.set('tag', params.tag.trim());
    const query = qs.toString();
    return `/api/memories/export${query ? `?${query}` : ''}`;
  },
};

const SSE_EVENT_TYPES: TaktSseEvent['type'][] = [
  'message.created',
  'message.updated',
  'run.queued',
  'run.init',
  'message.delta',
  'thought.delta',
  'tool.start',
  'tool.end',
  'run.done',
  'run.error',
  'secret.request.created',
  'secret.request.resolved',
  'mcp.auth.created',
  'mcp.auth.resolved',
  'job.updated',
  'room.cleared',
  'room.deleted',
  'bot.deleted',
];

const GLOBAL_SSE_EVENT_TYPES: TaktSseEvent['type'][] = [
  'message.created',
  'message.updated',
  'run.queued',
  'run.init',
  'tool.start',
  'run.done',
  'run.error',
  'secret.request.created',
  'secret.request.resolved',
  'mcp.auth.created',
  'mcp.auth.resolved',
  'job.updated',
  'room.cleared',
  'room.deleted',
  'bot.deleted',
];

export function subscribeRunStream(
  runId: string,
  onEvent: (event: TaktSseEvent) => void,
  onClose?: () => void
): () => void {
  const es = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream`, {
    withCredentials: true,
  });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    es.close();
    onClose?.();
  };

  for (const type of SSE_EVENT_TYPES) {
    es.addEventListener(type, (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as TaktSseEvent;
        onEvent(parsed);
        if (parsed.type === 'run.done' || parsed.type === 'run.error') {
          close();
        }
      } catch {
        // ignore malformed event
      }
    });
  }

  es.onerror = () => {
    close();
  };

  return close;
}

export function subscribeRoomEvents(
  roomId: string,
  onEvent: (event: TaktSseEvent) => void
): () => void {
  const es = new EventSource(`/api/rooms/${encodeURIComponent(roomId)}/events`, {
    withCredentials: true,
  });

  for (const type of SSE_EVENT_TYPES) {
    es.addEventListener(type, (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as TaktSseEvent;
        onEvent(parsed);
      } catch {
        // ignore malformed event
      }
    });
  }

  return () => {
    es.close();
  };
}

export function subscribeWorkspaceEvents(
  onEvent: (event: TaktSseEvent) => void
): () => void {
  const es = new EventSource('/api/events', {
    withCredentials: true,
  });

  for (const type of GLOBAL_SSE_EVENT_TYPES) {
    es.addEventListener(type, (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as TaktSseEvent;
        onEvent(parsed);
      } catch {
        // ignore malformed event
      }
    });
  }

  return () => {
    es.close();
  };
}
