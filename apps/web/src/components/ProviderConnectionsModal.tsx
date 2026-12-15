import { useEffect, useMemo, useState } from 'react';
import { Check, ExternalLink, KeyRound, LoaderCircle, PlugZap, Unplug, X } from 'lucide-react';
import type { PiAuthMethod, PiProviderOption } from '@takt/shared';
import { api } from '../lib/api';

interface ProviderConnectionsModalProps {
  onClose: () => void;
  onProvidersChanged?: () => void;
}

interface AuthPromptView {
  type: 'text' | 'secret' | 'manual_code' | 'select';
  message: string;
  placeholder?: string;
  options?: Array<{ id: string; label: string; description?: string }>;
}

interface AuthEventView {
  type: 'info' | 'auth_url' | 'device_code' | 'progress';
  message?: string;
  url?: string;
  instructions?: string;
  links?: Array<{ url: string; label?: string }>;
  userCode?: string;
  verificationUri?: string;
  intervalSeconds?: number;
  expiresInSeconds?: number;
}

interface LoginEventResponse {
  id?: string;
  type?: 'event' | 'prompt';
  done?: boolean;
  error?: string | null;
  event?: AuthEventView;
  prompt?: AuthPromptView;
}

export function ProviderConnectionsModal({ onClose, onProvidersChanged }: ProviderConnectionsModalProps) {
  const [providers, setProviders] = useState<PiProviderOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<{ flowId: string; id: string; details: AuthPromptView } | null>(null);
  const [authEvent, setAuthEvent] = useState<AuthEventView | null>(null);
  const [response, setResponse] = useState('');
  const [loginFlowId, setLoginFlowId] = useState<string | null>(null);
  const [promptBusy, setPromptBusy] = useState(false);

  const groupedProviders = useMemo(() => {
    const connected = providers.filter((provider) => provider.connected);
    const available = providers.filter((provider) => !provider.connected && provider.authMethods.length > 0);
    const unavailable = providers.filter((provider) => !provider.connected && provider.authMethods.length === 0);
    return { connected, available, unavailable };
  }, [providers]);

  const refreshProviders = async () => {
    const result = await api.getPiProviders();
    setProviders(result.providers);
  };

  useEffect(() => {
    let mounted = true;
    void api.getPiProviders().then((result) => {
      if (mounted) setProviders(result.providers);
    }).catch((err) => {
      if (mounted) setError(err instanceof Error ? err.message : 'Could not load model providers.');
    }).finally(() => {
      if (mounted) setLoading(false);
    });
    return () => { mounted = false; };
  }, []);

  const startLogin = async (provider: PiProviderOption, method: PiAuthMethod) => {
    setError(null);
    setNotice(null);
    setAuthEvent(null);
    setPrompt(null);
    setWorking(provider.id);
    try {
      const { flowId } = await api.startPiLogin(provider.id, method.type);
      setLoginFlowId(flowId);
      let done = false;
      while (!done) {
        const next = await api.getPiLoginNext(flowId);
        if (next.done) {
          if (next.error) throw new Error(next.error);
          break;
        }
        if (next.type === 'prompt' && next.id && next.prompt) {
          setPrompt({ flowId, id: next.id, details: next.prompt });
          setResponse('');
          setWorking(null);
          return;
        }
        if (next.type === 'event' && next.event) {
          setAuthEvent(next.event);

          await new Promise((resolve) => window.setTimeout(resolve, 250));
          continue;
        }
        done = true;
      }
      await refreshProviders();
      onProvidersChanged?.();
      setNotice(`${provider.name} is connected.`);
      setLoginFlowId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Provider sign-in failed.');
      setLoginFlowId(null);
    } finally {
      setWorking(null);
      setPrompt(null);
    }
  };

  const submitPrompt = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!prompt || !response.trim()) return;
    const flowId = prompt.flowId;
    setPromptBusy(true);
    setError(null);
    try {
      await api.respondPiLogin(flowId, prompt.id, response);
      setPrompt(null);
      setResponse('');
      while (true) {
        const next = await api.getPiLoginNext(flowId);
        if (next.done) {
          if (next.error) throw new Error(next.error);
          break;
        }
        if (next.type === 'prompt' && next.id && next.prompt) {
          setPrompt({ flowId, id: next.id, details: next.prompt });
          return;
        }
        if (next.type === 'event' && next.event) {
          setAuthEvent(next.event);

        }
      }
      await refreshProviders();
      setNotice('Provider connected.');
      setLoginFlowId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete provider sign-in.');
      setLoginFlowId(null);
      setPrompt(null);
    } finally {
      setPromptBusy(false);
    }
  };

  const disconnect = async (provider: PiProviderOption) => {
    setWorking(provider.id);
    setError(null);
    try {
      await api.disconnectPiProvider(provider.id);
      await refreshProviders();
      onProvidersChanged?.();
      setNotice(`${provider.name} was disconnected from Takt.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disconnect provider.');
    } finally {
      setWorking(null);
    }
  };

  const cancelLogin = async () => {
    if (loginFlowId) await api.cancelPiLogin(loginFlowId).catch(() => undefined);
    setLoginFlowId(null);
    setPrompt(null);
    setWorking(null);
    setAuthEvent(null);
  };

  const renderProvider = (provider: PiProviderOption) => (
    <div key={provider.id} className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3">
      <div className="min-w-0">
        <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">{provider.name}</div>
        <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--text-muted)]">{provider.id}</div>
      </div>
      {provider.connected ? (
        <button type="button" onClick={() => void disconnect(provider)} disabled={working !== null} className="flex shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50">
          {working === provider.id ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Unplug className="h-3.5 w-3.5" />}
          Disconnect
        </button>
      ) : (
        <div className="flex shrink-0 gap-1.5">
          {provider.authMethods.map((method) => (
            <button key={method.type} type="button" onClick={() => void startLogin(provider, method)} disabled={working !== null} className="flex items-center gap-1.5 rounded-[8px] bg-[#0099FF] px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-[#168FE0] disabled:opacity-50">
              {working === provider.id ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : method.type === 'oauth' ? <ExternalLink className="h-3.5 w-3.5" /> : <KeyRound className="h-3.5 w-3.5" />}
              {method.type === 'oauth' ? `Sign in${method.subscription ? '' : ' with OAuth'}` : 'Use API key'}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div role="dialog" aria-modal="true" aria-label="Model provider connections" className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--overlay-backdrop)] p-3 sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="flex max-h-[88dvh] w-full max-w-[560px] flex-col overflow-hidden rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl">
        <header className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <PlugZap className="h-4 w-4 text-[#0099FF]" />
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">Model providers</h2>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">Connect your accounts. Takt does not provide model access.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-[7px] p-1.5 text-[var(--text-muted)] hover:bg-white/5 hover:text-[var(--text-primary)]"><X className="h-4 w-4" /></button>
        </header>

        <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
          {error && <div role="alert" className="mb-3 rounded-[9px] border border-red-500/20 bg-red-500/5 px-3 py-2 text-[12px] text-red-300">{error}</div>}
          {notice && <div role="status" className="mb-3 flex items-center gap-2 rounded-[9px] border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-[12px] text-emerald-300"><Check className="h-3.5 w-3.5" />{notice}</div>}

          {authEvent && <div role="status" className="mb-3 space-y-2 rounded-[9px] border border-[#0099FF]/20 bg-[#0099FF]/5 px-3 py-2.5 text-[12px] text-[var(--text-secondary)]">
            {authEvent.message && <p>{authEvent.message}</p>}
            {authEvent.instructions && <p>{authEvent.instructions}</p>}
            {authEvent.type === 'device_code' && <div className="flex flex-wrap items-center gap-2"><code className="rounded bg-black/30 px-2 py-1 font-mono-tabular text-[14px] text-[var(--text-primary)]">{authEvent.userCode}</code>{authEvent.verificationUri && <a href={authEvent.verificationUri} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#7CC8FF] hover:underline">Open sign-in page <ExternalLink className="h-3 w-3" /></a>}</div>}
            {authEvent.type === 'auth_url' && authEvent.url && <a href={authEvent.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#7CC8FF] hover:underline">Continue sign-in <ExternalLink className="h-3 w-3" /></a>}
            {authEvent.links?.map((link) => <a key={link.url} href={link.url} target="_blank" rel="noreferrer" className="mr-3 inline-flex items-center gap-1 text-[#7CC8FF] hover:underline">{link.label ?? 'Open link'} <ExternalLink className="h-3 w-3" /></a>)}
          </div>}

          {prompt && <form onSubmit={(event) => void submitPrompt(event)} className="mb-4 rounded-[10px] border border-[#0099FF]/25 bg-[#0099FF]/5 p-3">
            <label className="block text-[12px] font-medium text-[var(--text-primary)]">{prompt.details.message}</label>
            {prompt.details.type === 'select' ? <select value={response} onChange={(event) => setResponse(event.target.value)} className="mt-2 w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 text-[12px] text-[var(--text-primary)]"><option value="">Choose an option</option>{prompt.details.options?.map((option) => <option key={option.id} value={option.id}>{option.label}{option.description ? ` — ${option.description}` : ''}</option>)}</select> : <input autoFocus type={prompt.details.type === 'secret' ? 'password' : 'text'} value={response} onChange={(event) => setResponse(event.target.value)} placeholder={prompt.details.placeholder} autoComplete="off" className="mt-2 w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[#0099FF]" />}
            <div className="mt-2 flex justify-end gap-2"><button type="button" onClick={() => void cancelLogin()} disabled={promptBusy} className="rounded-[7px] px-2.5 py-1.5 text-[11px] text-[var(--text-muted)] disabled:opacity-50">Cancel</button><button type="submit" disabled={!response.trim() || promptBusy} className="rounded-[7px] bg-[#0099FF] px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-50">Continue</button></div>
          </form>}

          {loading ? <div className="flex items-center justify-center gap-2 py-12 text-[12px] text-[var(--text-muted)]"><LoaderCircle className="h-4 w-4 animate-spin" />Loading providers…</div> : <>
            <section>
              <div className="mb-2 font-mono-tabular text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]">Connected</div>
              <div className="space-y-2">{groupedProviders.connected.length ? groupedProviders.connected.map(renderProvider) : <p className="rounded-[9px] border border-dashed border-[var(--border-hairline)] px-3 py-4 text-center text-[12px] text-[var(--text-muted)]">No model providers connected yet.</p>}</div>
            </section>
            <section className="mt-5">
              <div className="mb-2 font-mono-tabular text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]">Available to connect</div>
              <div className="space-y-2">{groupedProviders.available.map(renderProvider)}</div>
            </section>
            {groupedProviders.unavailable.length > 0 && <section className="mt-5">
              <div className="mb-2 font-mono-tabular text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]">Unavailable through Pi sign-in</div>
              <div className="space-y-2">{groupedProviders.unavailable.map((provider) => <div key={provider.id} className="rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2.5">
                <div className="text-[12px] font-medium text-[var(--text-secondary)]">{provider.name}</div>
                <p className="mt-1 text-[10px] leading-relaxed text-[var(--text-muted)]">Pi does not expose a supported sign-in method for this provider in the current runtime.</p>
              </div>)}</div>
            </section>}
          </>}
        </div>
        <footer className="border-t border-[var(--border-hairline)] px-4 py-3 text-[10px] leading-relaxed text-[var(--text-muted)] sm:px-5">Sign-in credentials are stored encrypted by this Takt instance. Disconnect removes them from Takt; revoke access with the provider if you want to invalidate it there as well.</footer>
      </div>
    </div>
  );
}
