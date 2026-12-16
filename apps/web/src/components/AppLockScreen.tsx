import { useState } from 'react';
import { ArrowRight, Lock } from 'lucide-react';
import type { AppBranding } from '@takt/shared';
import { api } from '../lib/api';
import { TaktLogo } from './TaktLogo';

interface AppLockScreenProps {
  branding: AppBranding;
  onUnlock: () => void;
}

export function AppLockScreen({ branding, onUnlock }: AppLockScreenProps) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.verifyPassword(password);
      if (res.ok) {
        setPassword('');
        onUnlock();
      } else {
        setError('Incorrect password. Try again.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify password');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--bg-canvas)] px-4">
      <form
        onSubmit={(e) => void submit(e)}
        className="w-full max-w-[360px] rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-6 text-center shadow-[var(--shadow-modal)]"
      >
        <div className="flex justify-center">
          <TaktLogo size={40} appName={branding.appName} faviconUrl={branding.faviconUrl} />
        </div>
        <div className="mx-auto mt-4 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
          <Lock className="h-5 w-5" strokeWidth={1.8} />
        </div>
        <h1 className="mt-3 font-display text-[19px] font-bold text-[var(--text-primary)]">
          App locked
        </h1>
        <p className="mt-1 text-[12.5px] leading-[1.5] text-[var(--text-secondary)]">
          Enter your account password to unlock Taktbot.
        </p>
        <input
          type="password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          autoComplete="current-password"
          className="mt-4 w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2.5 text-center text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-primary)]"
        />
        {error && <p className="mt-2 text-[12px] text-[var(--accent-danger)]">{error}</p>}
        <button
          type="submit"
          disabled={busy || !password}
          className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent-primary)] py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
        >
          {busy ? 'Unlocking…' : 'Unlock'}
          <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} />
        </button>
      </form>
    </div>
  );
}
