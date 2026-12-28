import crypto from 'node:crypto';
import type {
  McpAuthRequest,
  McpAuthRequestKind,
  McpAuthRequestStatus,
  SecretScope,
} from '@takt/shared';
import type { StreamHub } from '../runner/stream-hub.js';

export interface McpAuthResolution {
  status: McpAuthRequestStatus;
  serverName: string;
  toolCount?: number | null;
  accountLabel?: string | null;
  tokenHint?: string | null;
}

interface PendingMcpAuthEntry {
  request: McpAuthRequest;
  waiters: Array<(res: McpAuthResolution) => void>;
  expireTimer?: NodeJS.Timeout;
  gcTimer?: NodeJS.Timeout;
}

const DEFAULT_TIMEOUT_MS = 240_000; // 4 minutes
const RESOLVED_RETENTION_MS = 10 * 60_000; // keep resolved cards visible for 10 min

/**
 * Coordinates interactive inline MCP connection cards (OAuth 2.0, Bearer/API key,
 * custom headers, plugin OAuth, or Composio toolkits) between bot tool calls
 * (`takt_request_mcp_auth`) and the Takt web UI. Credentials never pass through SSE.
 */
export class McpAuthRequestHub {
  private entries = new Map<string, PendingMcpAuthEntry>();
  private readonly streamHub: StreamHub;

  constructor(streamHub: StreamHub) {
    this.streamHub = streamHub;
  }

  createRequest(input: {
    roomId: string;
    botId: string | null;
    serverName: string;
    title: string;
    description?: string | null;
    kind: McpAuthRequestKind;
    serverUrl?: string | null;
    pluginName?: string | null;
    toolkitSlug?: string | null;
    headerName?: string | null;
    placeholder?: string | null;
    scope: SecretScope;
    timeoutMs?: number;
  }): McpAuthRequest {
    const now = new Date().toISOString();
    const id = `mcpreq_${crypto.randomUUID().slice(0, 10)}`;
    const request: McpAuthRequest = {
      id,
      roomId: input.roomId,
      botId: input.botId,
      serverName: input.serverName,
      title: input.title,
      description: input.description ?? null,
      kind: input.kind,
      serverUrl: input.serverUrl ?? null,
      pluginName: input.pluginName ?? null,
      toolkitSlug: input.toolkitSlug ?? null,
      headerName: input.headerName ?? null,
      placeholder: input.placeholder ?? null,
      scope: input.scope,
      status: 'pending',
      toolCount: null,
      accountLabel: null,
      tokenHint: null,
      createdAt: now,
      resolvedAt: null,
    };

    const entry: PendingMcpAuthEntry = {
      request,
      waiters: [],
    };

    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    entry.expireTimer = setTimeout(() => {
      this.resolveExpired(id);
    }, timeoutMs);
    entry.expireTimer.unref?.();

    this.entries.set(id, entry);

    this.streamHub.publishRoom(request.roomId, {
      type: 'mcp.auth.created',
      roomId: request.roomId,
      request,
      timestamp: now,
    });

    return request;
  }

  getRequest(id: string): McpAuthRequest | null {
    return this.entries.get(id)?.request ?? null;
  }

  listRequests(roomId?: string): McpAuthRequest[] {
    const out: McpAuthRequest[] = [];
    for (const entry of this.entries.values()) {
      if (roomId && entry.request.roomId !== roomId) continue;
      out.push(entry.request);
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  waitForResolution(id: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<McpAuthResolution> {
    const entry = this.entries.get(id);
    if (!entry) {
      return Promise.resolve({ status: 'expired', serverName: '' });
    }
    if (entry.request.status !== 'pending') {
      return Promise.resolve({
        status: entry.request.status,
        serverName: entry.request.serverName,
        toolCount: entry.request.toolCount,
        accountLabel: entry.request.accountLabel,
        tokenHint: entry.request.tokenHint,
      });
    }

    return new Promise<McpAuthResolution>((resolve) => {
      const timer = setTimeout(() => {
        this.resolveExpired(id);
      }, timeoutMs);
      timer.unref?.();

      entry.waiters.push((resolution) => {
        clearTimeout(timer);
        resolve(resolution);
      });
    });
  }

  resolveConnected(
    id: string,
    meta?: {
      toolCount?: number | null;
      accountLabel?: string | null;
      tokenHint?: string | null;
      scope?: SecretScope;
      serverUrl?: string | null;
    }
  ): McpAuthRequest | null {
    const entry = this.entries.get(id);
    if (!entry || entry.request.status !== 'pending') return entry?.request ?? null;

    if (entry.expireTimer) clearTimeout(entry.expireTimer);
    const now = new Date().toISOString();
    entry.request = {
      ...entry.request,
      scope: meta?.scope ?? entry.request.scope,
      serverUrl: meta?.serverUrl ?? entry.request.serverUrl,
      status: 'connected',
      toolCount: meta?.toolCount ?? null,
      accountLabel: meta?.accountLabel ?? null,
      tokenHint: meta?.tokenHint ?? null,
      resolvedAt: now,
    };

    this.finishEntry(entry, {
      status: 'connected',
      serverName: entry.request.serverName,
      toolCount: entry.request.toolCount,
      accountLabel: entry.request.accountLabel,
      tokenHint: entry.request.tokenHint,
    });
    return entry.request;
  }

  resolveMatchingPending(
    matcher: { serverName?: string; pluginName?: string; toolkitSlug?: string },
    meta?: {
      toolCount?: number | null;
      accountLabel?: string | null;
      tokenHint?: string | null;
      serverUrl?: string | null;
    }
  ): McpAuthRequest[] {
    const resolved: McpAuthRequest[] = [];
    const targetServer = matcher.serverName?.trim().toLowerCase();
    const targetPlugin = matcher.pluginName?.trim().toLowerCase();
    const targetToolkit = matcher.toolkitSlug?.trim().toLowerCase();

    for (const [id, entry] of this.entries.entries()) {
      if (entry.request.status !== 'pending') continue;
      const reqServer = entry.request.serverName.trim().toLowerCase();
      const reqPlugin = (entry.request.pluginName ?? '').trim().toLowerCase();
      const reqToolkit = (entry.request.toolkitSlug ?? '').trim().toLowerCase();
      const matched =
        (targetServer && (reqServer === targetServer || reqPlugin === targetServer)) ||
        (targetPlugin && (reqPlugin === targetPlugin || reqServer === targetPlugin)) ||
        (targetToolkit && (reqToolkit === targetToolkit || reqServer === targetToolkit));
      if (matched) {
        const updated = this.resolveConnected(id, meta);
        if (updated) resolved.push(updated);
      }
    }
    return resolved;
  }

  resolveSkipped(id: string): McpAuthRequest | null {
    const entry = this.entries.get(id);
    if (!entry || entry.request.status !== 'pending') return entry?.request ?? null;

    if (entry.expireTimer) clearTimeout(entry.expireTimer);
    const now = new Date().toISOString();
    entry.request = {
      ...entry.request,
      status: 'skipped',
      resolvedAt: now,
    };

    this.finishEntry(entry, {
      status: 'skipped',
      serverName: entry.request.serverName,
    });
    return entry.request;
  }

  private resolveExpired(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.request.status !== 'pending') return;

    const now = new Date().toISOString();
    entry.request = {
      ...entry.request,
      status: 'expired',
      resolvedAt: now,
    };

    this.finishEntry(entry, {
      status: 'expired',
      serverName: entry.request.serverName,
    });
  }

  private finishEntry(entry: PendingMcpAuthEntry, resolution: McpAuthResolution): void {
    const waiters = entry.waiters.splice(0, entry.waiters.length);
    for (const waiter of waiters) {
      try {
        waiter(resolution);
      } catch {
        // ignore
      }
    }

    this.streamHub.publishRoom(entry.request.roomId, {
      type: 'mcp.auth.resolved',
      roomId: entry.request.roomId,
      request: entry.request,
      timestamp: new Date().toISOString(),
    });

    entry.gcTimer = setTimeout(() => {
      this.entries.delete(entry.request.id);
    }, RESOLVED_RETENTION_MS);
    entry.gcTimer.unref?.();
  }
}
