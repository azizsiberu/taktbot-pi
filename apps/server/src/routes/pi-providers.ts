import crypto from 'node:crypto';
import { Hono } from 'hono';
import type { AuthEvent, AuthPrompt } from '@earendil-works/pi-ai';
import type { PiRunner } from '../runner/pi-runner.js';
import {
  PiCustomEndpointNotFoundError,
  PiCustomEndpointValidationError,
} from '../services/pi-custom-providers.js';

const MAX_PENDING_LOGINS = 4;
const LOGIN_TTL_MS = 5 * 60_000;
const DEFAULT_NEXT_POLL_TIMEOUT_MS = 25_000;

type PendingPrompt = {
  kind: 'pending';
  id: string;
  prompt: AuthPrompt;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
};
type LoginState = PendingPrompt | { kind: 'event'; id: string; event: AuthEvent };
type NextStateResult =
  | { kind: 'state'; state: LoginState }
  | { kind: 'done' }
  | { kind: 'timeout' };
interface LoginFlow {
  id: string;
  providerId: string;
  authType: 'api_key' | 'oauth';
  expiresAt: number;
  controller: AbortController;
  states: LoginState[];
  inFlightPrompts: Map<string, PendingPrompt>;
  waiters: Array<(state: LoginState | null) => void>;
  done: boolean;
  error: string | null;
  expiryTimer: ReturnType<typeof setTimeout> | null;
}
type PublicAuthPrompt =
  | { type: 'text' | 'secret' | 'manual_code'; message: string; placeholder?: string }
  | { type: 'select'; message: string; options: readonly { id: string; label: string; description?: string }[] };

function publicPrompt(prompt: AuthPrompt): PublicAuthPrompt {
  if (prompt.type === 'secret') return { type: 'secret', message: prompt.message, placeholder: prompt.placeholder };
  if (prompt.type === 'text' || prompt.type === 'manual_code') return { type: prompt.type, message: prompt.message, placeholder: prompt.placeholder };
  return { type: 'select', message: prompt.message, options: prompt.options };
}

export function createPiProviderRoutes(deps: { runner: PiRunner; nextTimeoutMs?: number }): Hono {
  const app = new Hono();
  const flows = new Map<string, LoginFlow>();
  const nextTimeoutMs = Math.max(50, deps.nextTimeoutMs ?? DEFAULT_NEXT_POLL_TIMEOUT_MS);

  const publish = (flow: LoginFlow, state: LoginState) => {
    const waiter = flow.waiters.shift();
    if (waiter) waiter(state);
    else flow.states.push(state);
  };

  const nextState = (flow: LoginFlow, signal?: AbortSignal): Promise<NextStateResult> => {
    const next = flow.states.shift();
    if (next) return Promise.resolve({ kind: 'state', state: next });
    if (flow.done || flow.expiresAt <= Date.now()) return Promise.resolve({ kind: 'done' });
    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const idx = flow.waiters.indexOf(onState);
        if (idx >= 0) flow.waiters.splice(idx, 1);
      };
      const finish = (result: NextStateResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };
      const onState = (state: LoginState | null) => {
        finish(state ? { kind: 'state', state } : { kind: 'done' });
      };
      const onAbort = () => finish({ kind: 'timeout' });
      const timer = setTimeout(() => finish({ kind: 'timeout' }), nextTimeoutMs);
      if (signal?.aborted) {
        finish({ kind: 'timeout' });
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      flow.waiters.push(onState);
    });
  };

  const stopFlow = (flow: LoginFlow, message: string) => {
    if (flow.done) return;
    flow.done = true;
    if (flow.expiryTimer) clearTimeout(flow.expiryTimer);
    flow.expiryTimer = null;
    flow.error = message;
    flow.controller.abort();
    for (const state of flow.states) if (state.kind === 'pending') state.reject(new Error(message));
    for (const state of flow.inFlightPrompts.values()) state.reject(new Error(message));
    flow.inFlightPrompts.clear();
    flow.states = [];
    for (const waiter of flow.waiters.splice(0)) waiter(null);
  };

  const expireFlows = () => {
    for (const flow of flows.values()) if (flow.expiresAt <= Date.now()) stopFlow(flow, 'Sign-in expired. Start again.');
  };

  app.get('/providers', async (c) => {
    try {
      return c.json({ providers: await deps.runner.listProviders() });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : 'Could not load providers.' }, 500);
    }
  });

  app.get('/models', async (c) => {
    const providerId = c.req.query('provider')?.trim() || undefined;
    const force = c.req.query('refresh') === '1';
    try {
      return c.json({ models: await deps.runner.listModels(providerId, { force }) });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : 'Could not load models.' }, 500);
    }
  });

  app.post('/providers/custom/discover', async (c) => {
    const body = await c.req.json().catch(() => null);
    try {
      const result = await deps.runner.discoverCustomEndpoint(body);
      return c.json(result);
    } catch (error) {
      if (error instanceof PiCustomEndpointValidationError) return c.json({ error: error.message }, 400);
      if (error instanceof PiCustomEndpointNotFoundError) return c.json({ error: error.message }, 404);
      return c.json({ error: error instanceof Error ? error.message : 'Could not detect models from this endpoint.' }, 500);
    }
  });

  app.post('/providers/custom', async (c) => {
    const body = await c.req.json().catch(() => null);
    try {
      const provider = await deps.runner.saveCustomEndpoint(body);
      return c.json({ provider }, 201);
    } catch (error) {
      if (error instanceof PiCustomEndpointValidationError) return c.json({ error: error.message }, 400);
      return c.json({ error: error instanceof Error ? error.message : 'Could not save custom endpoint.' }, 500);
    }
  });

  app.put('/providers/custom/:providerId', async (c) => {
    const providerId = c.req.param('providerId');
    const body = await c.req.json().catch(() => null);
    try {
      const provider = await deps.runner.saveCustomEndpoint(body, providerId);
      return c.json({ provider });
    } catch (error) {
      if (error instanceof PiCustomEndpointValidationError) return c.json({ error: error.message }, 400);
      if (error instanceof PiCustomEndpointNotFoundError) return c.json({ error: error.message }, 404);
      return c.json({ error: error instanceof Error ? error.message : 'Could not update custom endpoint.' }, 500);
    }
  });

  app.post('/login', async (c) => {
    expireFlows();
    if (flows.size >= MAX_PENDING_LOGINS) return c.json({ error: 'Too many sign-in attempts. Try again shortly.' }, 429);
    const body = (await c.req.json().catch(() => ({}))) as { providerId?: string; authType?: string };
    const providerId = typeof body.providerId === 'string' ? body.providerId.trim() : '';
    const authType = body.authType === 'oauth' ? 'oauth' : body.authType === 'api_key' ? 'api_key' : null;
    if (!providerId || !authType) return c.json({ error: 'Choose a provider and sign-in method.' }, 400);

    const flow: LoginFlow = {
      id: crypto.randomUUID(),
      providerId,
      authType,
      expiresAt: Date.now() + LOGIN_TTL_MS,
      controller: new AbortController(),
      states: [],
      inFlightPrompts: new Map(),
      waiters: [],
      done: false,
      error: null,
      expiryTimer: null,
    };
    flows.set(flow.id, flow);
    flow.expiryTimer = setTimeout(() => {
      stopFlow(flow, 'Sign-in expired. Start again.');
      flows.delete(flow.id);
    }, LOGIN_TTL_MS);
    flow.expiryTimer.unref();

    const interaction = {
      signal: flow.controller.signal,
      prompt: async (prompt: AuthPrompt) => new Promise<string>((resolve, reject) => {
        const state: PendingPrompt = { kind: 'pending', id: crypto.randomUUID(), prompt, resolve, reject };
        flow.inFlightPrompts.set(state.id, state);
        publish(flow, state);
      }),
      notify: (event: AuthEvent) => publish(flow, { kind: 'event', id: crypto.randomUUID(), event }),
    };

    void deps.runner.login(providerId, authType, interaction)
      .then(() => {
        flow.done = true;
        flow.error = null;
        if (flow.expiryTimer) clearTimeout(flow.expiryTimer);
        flow.expiryTimer = null;
        for (const waiter of flow.waiters.splice(0)) waiter(null);
      })
      .catch((error: unknown) => {
        flow.done = true;
        flow.error = error instanceof Error ? error.message : 'Sign-in failed.';
        if (flow.expiryTimer) clearTimeout(flow.expiryTimer);
        flow.expiryTimer = null;
        for (const state of flow.states) if (state.kind === 'pending') state.reject(new Error(flow.error));
        for (const state of flow.inFlightPrompts.values()) state.reject(new Error(flow.error));
        flow.inFlightPrompts.clear();
        flow.states = [];
        for (const waiter of flow.waiters.splice(0)) waiter(null);
      })
      .finally(() => setTimeout(() => flows.delete(flow.id), 60_000).unref());

    return c.json({ flowId: flow.id, expiresAt: new Date(flow.expiresAt).toISOString() }, 202);
  });

  app.get('/login/:flowId/events', (c) => {
    const flow = flows.get(c.req.param('flowId'));
    if (!flow) return c.json({ error: 'Sign-in session was not found or has expired.' }, 404);
    const events = flow.states.map((state) => state.kind === 'event'
      ? { id: state.id, type: 'event', event: state.event }
      : { id: state.id, type: 'prompt', prompt: publicPrompt(state.prompt) });
    return c.json({ flowId: flow.id, providerId: flow.providerId, authType: flow.authType, expiresAt: new Date(flow.expiresAt).toISOString(), done: flow.done, error: flow.error, events });
  });

  app.get('/login/:flowId/next', async (c) => {
    const flow = flows.get(c.req.param('flowId'));
    if (!flow) return c.json({ error: 'Sign-in session was not found or has expired.' }, 404);
    const result = await nextState(flow, c.req.raw.signal);
    if (result.kind === 'timeout') return c.json({ pending: true });
    if (result.kind === 'done') return c.json({ done: flow.done, error: flow.error });
    const { state } = result;
    return state.kind === 'event'
      ? c.json({ id: state.id, type: 'event', event: state.event })
      : c.json({ id: state.id, type: 'prompt', prompt: publicPrompt(state.prompt) });
  });

  app.post('/login/:flowId/respond', async (c) => {
    const flow = flows.get(c.req.param('flowId'));
    if (!flow) return c.json({ error: 'Sign-in session was not found or has expired.' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { id?: unknown; value?: unknown };
    const id = typeof body.id === 'string' ? body.id : '';
    const value = typeof body.value === 'string' ? body.value : null;
    if (!id || value === null) return c.json({ error: 'A prompt ID and response are required.' }, 400);
    const state = flow.states.find((candidate) => candidate.kind === 'pending' && candidate.id === id) ?? flow.inFlightPrompts.get(id);
    if (!state || state.kind !== 'pending') return c.json({ error: 'There is no active sign-in prompt.' }, 409);
    const queuedIndex = flow.states.indexOf(state);
    if (queuedIndex >= 0) flow.states.splice(queuedIndex, 1);
    flow.inFlightPrompts.delete(id);
    state.resolve(value);
    return c.json({ accepted: true });
  });

  app.post('/login/:flowId/cancel', (c) => {
    const flow = flows.get(c.req.param('flowId'));
    if (!flow) return c.json({ canceled: true });
    stopFlow(flow, 'Sign-in canceled.');
    return c.json({ canceled: true });
  });

  app.delete('/providers/:providerId', async (c) => {
    const providerId = c.req.param('providerId');
    try {
      await deps.runner.logout(providerId);
      return c.json({ disconnected: true, providerId });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : 'Could not disconnect provider.' }, 400);
    }
  });

  return app;
}
