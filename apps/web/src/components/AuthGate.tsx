import { useState } from 'react';
import type { AppBranding } from '@takt/shared';
import { TaktLogo } from './TaktLogo';

interface AuthGateProps {
  mode: 'setup' | 'login';
  branding: AppBranding;
  onSetup: (input: {
    name: string;
    username: string;
    password: string;
    composioApiKey?: string;
  }) => Promise<void>;
  onLogin: (input: { username: string; password: string }) => Promise<void>;
}

export function AuthGate({ mode, branding, onSetup, onLogin }: AuthGateProps) {
  const isSetup = mode === 'setup';
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [composioApiKey, setComposioApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submitSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !username.trim() || !password) {
      setError('Name, username, and password are required.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      await onSetup({
        name: name.trim(),
        username: username.trim().toLowerCase(),
        password,
        ...(composioApiKey.trim() ? { composioApiKey: composioApiKey.trim() } : {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete initial setup');
    } finally {
      setSubmitting(false);
    }
  };

  const submitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      setError('Username and password are required.');
      return;
    }
    setSubmitting(true);
    try {
      await onLogin({ username: username.trim().toLowerCase(), password });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex h-full w-full items-center justify-center overflow-y-auto bg-[var(--bg-canvas)] px-4 py-8">
      <form
        onSubmit={isSetup ? submitSetup : submitLogin}
        className="w-full max-w-md space-y-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-2xl"
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <TaktLogo size={40} />
          <div>
            <h1 className="text-lg font-semibold tracking-tight">{branding.appName}</h1>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              {isSetup
                ? 'Create the owner account. Next you will connect your AI provider and models.'
                : 'Sign in to continue to your workspace.'}
            </p>
          </div>
        </div>

        {isSetup && (
          <label className="block space-y-1 text-xs text-[var(--text-secondary)]">
            <span>Owner name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Your name"
              autoComplete="name"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[#0099FF]"
            />
          </label>
        )}

        <label className="block space-y-1 text-xs text-[var(--text-secondary)]">
          <span>Username</span>
          <input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="owner"
            autoComplete="username"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[#0099FF]"
          />
        </label>

        <label className="block space-y-1 text-xs text-[var(--text-secondary)]">
          <span>Password</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={isSetup ? 'At least 8 characters' : 'Password'}
            autoComplete={isSetup ? 'new-password' : 'current-password'}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[#0099FF]"
          />
        </label>

        {isSetup && (
          <>
            <label className="block space-y-1 text-xs text-[var(--text-secondary)]">
              <span>Confirm password</span>
              <input
                type="password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="Repeat password"
                autoComplete="new-password"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[#0099FF]"
              />
            </label>
            <label className="block space-y-1 text-xs text-[var(--text-secondary)]">
              <span>Composio API key (optional)</span>
              <input
                type="password"
                value={composioApiKey}
                onChange={(event) => setComposioApiKey(event.target.value)}
                placeholder="Paste a Composio API key to connect later"
                autoComplete="off"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[#0099FF]"
              />
              <span className="block text-[11px] text-[var(--text-muted)]">
                Takt uses Pi Agent with user-owned provider credentials. You will connect a provider in the next step.
              </span>
            </label>
          </>
        )}

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-lg bg-[#0099FF] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#0088e6] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting ? 'Please wait...' : isSetup ? 'Create owner account' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
