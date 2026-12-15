import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Laptop,
  PlugZap,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { AgyConnectionStatus, AppBranding, UpdateAgyConnectionInput } from '@takt/shared';
import { api } from '../lib/api';
import { BotAvatar } from './BotAvatar';
import { TaktLogo } from './TaktLogo';

interface AuthGateProps {
  mode: 'setup' | 'login';
  branding: AppBranding;
  onSetup: (input: {
    name: string;
    username: string;
    password: string;
    connection?: UpdateAgyConnectionInput;
    composioApiKey?: string;
  }) => Promise<void>;
  onLogin: (input: { username: string; password: string }) => Promise<void>;
}

type EnvChoice = 'pc-windows' | 'pc-unix' | 'vps-linux' | 'docker' | 'remote-ssh';

const STEP_LABELS = ['Owner Account', 'Select Machine', 'Setup agy CLI', 'Finish'] as const;

function CopyCommandBox({
  stepNumber,
  title,
  command,
  hint,
}: {
  stepNumber: number;
  title: string;
  command: string;
  hint?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(command).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--text-primary)]">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--bg-hover)] font-mono-tabular text-[10.5px] text-[#7CC8FF]">
            {stepNumber}
          </span>
          <span>{title}</span>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[#8BE0A4]" strokeWidth={1.8} />
              <span className="text-[#8BE0A4]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" strokeWidth={1.6} />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="mt-2 overflow-x-auto rounded-[6px] bg-[var(--bg-elevated)] px-2.5 py-2 font-mono-tabular text-[11.5px] text-[#D8E8FF] select-all">
        <code>{command}</code>
      </pre>
      {hint && <p className="mt-1.5 text-[11px] leading-[1.45] text-[var(--text-muted)]">{hint}</p>}
    </div>
  );
}

export function AuthGate({ mode, branding, onSetup, onLogin }: AuthGateProps) {
  // Account state
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Onboarding wizard state
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [envChoice, setEnvChoice] = useState<EnvChoice>(() => {
    if (typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)) {
      return 'pc-windows';
    }
    return 'pc-unix';
  });
  const [localAgyBin, setLocalAgyBin] = useState('agy');
  const [sshHost, setSshHost] = useState('');
  const [sshPort, setSshPort] = useState('22');
  const [sshUser, setSshUser] = useState('');
  const [sshKey, setSshKey] = useState('');
  const [remoteAgyBin, setRemoteAgyBin] = useState('agy');
  const [remoteBotsDir, setRemoteBotsDir] = useState('~/takt-bots');
  const [composioApiKey, setComposioApiKey] = useState('');

  // Probe & submit state
  const [testing, setTesting] = useState(false);
  const [probeStatus, setProbeStatus] = useState<AgyConnectionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isSetup = mode === 'setup';
  const isSsh = envChoice === 'remote-ssh';

  const buildConnectionPayload = (forceAutoFallback = false): UpdateAgyConnectionInput => {
    if (isSsh) {
      return {
        transport: 'ssh',
        requestedMode: forceAutoFallback ? 'auto' : 'cli',
        ssh: {
          host: sshHost.trim(),
          port: Number(sshPort) || 22,
          username: sshUser.trim(),
          identityFile: sshKey.trim(),
          remoteAgyBin: remoteAgyBin.trim() || 'agy',
          remoteBotsDir: remoteBotsDir.trim() || '~/takt-bots',
        },
      };
    }

    return {
      transport: 'local',
      requestedMode: probeStatus?.available && !forceAutoFallback ? 'cli' : 'auto',
      localAgyBin: localAgyBin.trim() || 'agy',
    };
  };

  const handleTestConnection = async () => {
    setError(null);
    if (isSsh && !sshHost.trim()) {
      setError('Enter a Host / IP / SSH Alias before testing the connection.');
      return;
    }

    setTesting(true);
    try {
      const payload = buildConnectionPayload(false);
      // Always test with 'cli' so we know whether real agy binary is reachable
      const res = await api.testConnection({ ...payload, requestedMode: 'cli' });
      setProbeStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to check agy CLI connection');
    } finally {
      setTesting(false);
    }
  };

  const validateStep1 = (): boolean => {
    setError(null);
    if (name.trim().length < 2) {
      setError('Display name must be at least 2 characters.');
      return false;
    }
    if (username.trim().length < 2) {
      setError('Username must be at least 2 characters.');
      return false;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return false;
    }
    if (password !== confirmPassword) {
      setError('Password confirmation does not match.');
      return false;
    }
    return true;
  };

  const goNextFromStep1 = () => {
    if (!validateStep1()) return;
    setStep(2);
  };

  const goNextFromStep2 = () => {
    setError(null);
    setProbeStatus(null);
    setStep(3);
  };

  const goNextFromStep3 = () => {
    setError(null);
    if (isSsh && !sshHost.trim()) {
      setError('Enter the SSH server Host / IP first, or go back to select a local PC/VPS.');
      return;
    }
    setStep(4);
  };

  const finishSetup = async () => {
    if (!validateStep1()) {
      setStep(1);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onSetup({
        name: name.trim(),
        username: username.trim().toLowerCase(),
        password,
        connection: buildConnectionPayload(!probeStatus?.available),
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
    if (!password.trim()) {
      setError('Please enter your password.');
      return;
    }
    setSubmitting(true);
    try {
      await onLogin({
        username: username.trim().toLowerCase(),
        password,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Locked Sign-In Screen (after Owner already exists)
  if (!isSetup) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)] px-4">
        <form
          onSubmit={(e) => void submitLogin(e)}
          className="w-full max-w-[380px] rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-6 shadow-2xl"
        >
          <div className="mb-5">
            <TaktLogo size={24} appName={branding.appName} faviconUrl={branding.faviconUrl} />
            <h1 className="mt-4 font-display text-[19px] font-semibold text-[var(--text-primary)]">
              Sign in to {branding.appName}
            </h1>
            <p className="mt-1 text-[12.5px] leading-[1.5] text-[var(--text-secondary)]">
              Registration is closed (Single-Owner). Sign in with your workspace owner account.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Username
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoFocus
                autoComplete="username"
                placeholder="aziz"
                className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Password
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="Enter password"
                className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <div className="mt-3 rounded-[8px] border border-[rgba(217,83,79,0.35)] bg-[rgba(217,83,79,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#E68A87]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mt-4 w-full rounded-[8px] bg-[#4285F4] py-2.5 text-[13.5px] font-medium text-white transition-colors hover:bg-[#5390F5] disabled:opacity-40"
          >
            {submitting ? 'Verifying…' : 'Sign In'}
          </button>
        </form>
      </div>
    );
  }

  const envLabel =
    envChoice === 'pc-windows'
      ? 'This PC (Windows)'
      : envChoice === 'pc-unix'
        ? 'This PC (macOS / Linux)'
        : envChoice === 'vps-linux'
          ? 'Linux VPS / Server (Same Host)'
          : envChoice === 'docker'
            ? 'Docker Compose (All-in-One)'
            : `Remote SSH Server (${sshUser ? `${sshUser}@` : ''}${sshHost || 'not set'})`;

  // Interactive 4-Step First-Run Onboarding Wizard
  return (
    <div className="flex h-full w-full items-center justify-center overflow-y-auto bg-[var(--bg-canvas)] px-4 py-6">
      <div className="w-full max-w-[560px] overflow-hidden rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl">
        {/* Top Bar + Stepper */}
        <div className="border-b border-[var(--border-hairline)] px-6 pt-5 pb-4">
          <div className="flex items-center justify-between">
            <TaktLogo size={24} appName={branding.appName} faviconUrl={branding.faviconUrl} />
            <span className="inline-flex items-center gap-1 rounded-full border border-[rgba(66,133,244,0.35)] bg-[rgba(66,133,244,0.1)] px-2.5 py-0.5 font-mono-tabular text-[10.5px] text-[#7CC8FF]">
              <ShieldCheck className="h-3 w-3" strokeWidth={1.6} />
              <span>Onboarding · Step {step}/4</span>
            </span>
          </div>

          {/* Stepper Pills */}
          <div className="mt-4 grid grid-cols-4 gap-2">
            {STEP_LABELS.map((label, idx) => {
              const num = (idx + 1) as 1 | 2 | 3 | 4;
              const isDone = step > num;
              const isActive = step === num;
              return (
                <div key={label} className="min-w-0">
                  <div
                    className={`h-1.5 w-full rounded-full transition-colors ${
                      isDone
                        ? 'bg-[#34A853]'
                        : isActive
                          ? 'bg-[#4285F4]'
                          : 'bg-[rgba(255,255,255,0.08)]'
                    }`}
                  />
                  <div
                    className={`mt-1.5 truncate font-mono-tabular text-[10.5px] ${
                      isActive
                        ? 'font-medium text-[var(--text-primary)]'
                        : isDone
                          ? 'text-[#8BE0A4]'
                          : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {num}. {label}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Step Body */}
        <div className="p-6">
          <AnimatePresence mode="wait">
            {step === 1 && (
              <motion.div
                key="step-1"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.16 }}
              >
                <h1 className="font-display text-[19px] font-semibold text-[var(--text-primary)]">
                  Create Owner Account
                </h1>
                <p className="mt-1 text-[12.5px] leading-[1.55] text-[var(--text-secondary)]">
                  Takt is <strong className="text-[var(--text-primary)]">Single-Owner</strong>. Sign up once as
                  the owner of this workspace — once completed, registration is permanently locked.
                </p>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    goNextFromStep1();
                  }}
                  className="mt-4 space-y-3"
                >
                  <div>
                    <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                      Display Name
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      autoFocus
                      placeholder="e.g. Aziz"
                      className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[13.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                      Username
                    </label>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoComplete="username"
                      placeholder="aziz"
                      className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        Password
                      </label>
                      <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete="new-password"
                        placeholder="Min. 6 characters"
                        className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        Confirm Password
                      </label>
                      <input
                        type="password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        autoComplete="new-password"
                        placeholder="Repeat password"
                        className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                      />
                    </div>
                  </div>

                  {error && (
                    <div className="rounded-[8px] border border-[rgba(217,83,79,0.35)] bg-[rgba(217,83,79,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#E68A87]">
                      {error}
                    </div>
                  )}

                  <div className="flex justify-end pt-2">
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1.5 rounded-[8px] bg-[#4285F4] px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-[#5390F5]"
                    >
                      <span>Continue</span>
                      <ArrowRight className="h-4 w-4" strokeWidth={1.7} />
                    </button>
                  </div>
                </form>
              </motion.div>
            )}

            {step === 2 && (
              <motion.div
                key="step-2"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.16 }}
              >
                <h1 className="font-display text-[19px] font-semibold text-[var(--text-primary)]">
                  Where Are Takt &amp; `agy` CLI Running?
                </h1>
                <p className="mt-1 text-[12.5px] leading-[1.55] text-[var(--text-secondary)]">
                  Choose your environment so we can show the best install &amp; sign-in guide.
                  The cleanest setup is running Takt on the <strong className="text-[var(--text-primary)]">same machine</strong> as `agy` CLI.
                </p>

                <div className="mt-4 space-y-2.5">
                  {(
                    [
                      {
                        id: 'pc-windows',
                        icon: Laptop,
                        badge: 'Recommended for PC',
                        title: 'This PC — Windows',
                        desc: 'Install agy CLI via PowerShell & sign in with Google directly on this Windows machine.',
                      },
                      {
                        id: 'pc-unix',
                        icon: Laptop,
                        title: 'This PC — macOS / Linux',
                        desc: 'Install agy CLI via curl in your local macOS or Linux terminal.',
                      },
                      {
                        id: 'vps-linux',
                        icon: Server,
                        badge: 'Recommended for Server',
                        title: 'Linux VPS / Server (Same Host)',
                        desc: 'Takt runs directly on the same Linux VPS as agy CLI (headless sign-in via URL + code).',
                      },
                      {
                        id: 'docker',
                        icon: Server,
                        badge: 'All-in-One',
                        title: 'Docker Compose (Takt + agy CLI)',
                        desc: 'agy CLI is pre-installed inside the container — just sign in once via docker compose exec.',
                      },
                      {
                        id: 'remote-ssh',
                        icon: PlugZap,
                        title: 'Remote Server via SSH (Optional)',
                        desc: 'Takt runs on this PC, but executes the agy binary on another Linux server over SSH.',
                      },
                    ] as Array<{
                      id: EnvChoice;
                      icon: typeof Laptop;
                      badge?: string;
                      title: string;
                      desc: string;
                    }>
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = envChoice === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setEnvChoice(opt.id)}
                        className={`flex w-full items-start gap-3 rounded-[11px] border p-3.5 text-left transition-all ${
                          active
                            ? 'border-[rgba(66,133,244,0.65)] bg-[rgba(66,133,244,0.1)]'
                            : 'border-[var(--border-hairline)] bg-[var(--bg-input)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <div
                          className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] ${
                            active
                              ? 'bg-[#4285F4]/20 text-[#7CC8FF]'
                              : 'bg-[var(--bg-hover)] text-[var(--text-secondary)]'
                          }`}
                        >
                          <Icon className="h-4 w-4" strokeWidth={1.6} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                              {opt.title}
                            </span>
                            {opt.badge && (
                              <span className="rounded-full bg-[rgba(52,168,83,0.14)] px-2 py-0.5 font-mono-tabular text-[10px] text-[#8BE0A4]">
                                {opt.badge}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[12px] leading-[1.45] text-[var(--text-secondary)]">
                            {opt.desc}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-5 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setStep(1);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-[8px] px-3 py-2 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.7} />
                    <span>Back</span>
                  </button>
                  <button
                    type="button"
                    onClick={goNextFromStep2}
                    className="inline-flex items-center gap-1.5 rounded-[8px] bg-[#4285F4] px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-[#5390F5]"
                  >
                    <span>Continue to Guide</span>
                    <ArrowRight className="h-4 w-4" strokeWidth={1.7} />
                  </button>
                </div>
              </motion.div>
            )}

            {step === 3 && (
              <motion.div
                key="step-3"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.16 }}
              >
                <div className="flex items-center justify-between gap-2">
                  <h1 className="font-display text-[19px] font-semibold text-[var(--text-primary)]">
                    {isSsh ? 'Connect Remote Server (SSH)' : 'Install & Sign In to agy CLI'}
                  </h1>
                  <span className="shrink-0 rounded-full bg-[var(--bg-hover)] px-2.5 py-0.5 font-mono-tabular text-[10.5px] text-[#A8A8A8]">
                    {envChoice === 'pc-windows'
                      ? 'Windows'
                      : envChoice === 'pc-unix'
                        ? 'macOS / Linux'
                        : envChoice === 'vps-linux'
                          ? 'Linux VPS'
                          : envChoice === 'docker'
                            ? 'Docker'
                            : 'SSH'}
                  </span>
                </div>

                {!isSsh ? (
                  <div className="mt-3 space-y-2.5">
                    {envChoice === 'docker' ? (
                      <>
                        <CopyCommandBox
                          stepNumber={1}
                          title="Build & start container (includes agy CLI)"
                          command="docker compose up -d --build"
                          hint="The Dockerfile automatically installs agy CLI at /home/takt/.local/bin/agy and persists login sessions in the takt_gemini volume."
                        />
                        <CopyCommandBox
                          stepNumber={2}
                          title="Sign in with Google inside the container"
                          command="docker compose exec -it takt agy"
                          hint="Open the URL and enter the one-time code printed in the terminal using your phone or laptop browser, then type /exit."
                        />
                        <CopyCommandBox
                          stepNumber={3}
                          title="Test headless mode inside the container (optional)"
                          command='docker compose exec takt agy -p "ping" --output-format stream-json'
                        />
                      </>
                    ) : envChoice === 'pc-windows' ? (
                      <>
                        <CopyCommandBox
                          stepNumber={1}
                          title="Install agy CLI in PowerShell"
                          command="irm https://antigravity.google/cli/install.ps1 | iex"
                          hint="The binary is installed automatically to %LOCALAPPDATA%\agy\bin\agy.exe."
                        />
                        <CopyCommandBox
                          stepNumber={2}
                          title="Open a new terminal & sign in with Google"
                          command="agy"
                          hint="Complete OAuth sign-in in your browser (or automatic if already signed in to the Antigravity App), then type /exit."
                        />
                        <CopyCommandBox
                          stepNumber={3}
                          title="Test headless mode (optional)"
                          command='agy -p "ping" --output-format stream-json'
                        />
                      </>
                    ) : (
                      <>
                        <CopyCommandBox
                          stepNumber={1}
                          title="Install agy CLI in your terminal"
                          command="curl -fsSL https://antigravity.google/cli/install.sh | bash"
                          hint="The binary is installed automatically to ~/.local/bin/agy."
                        />
                        <CopyCommandBox
                          stepNumber={2}
                          title={
                            envChoice === 'vps-linux'
                              ? 'Sign in with Google on VPS (URL + one-time code)'
                              : 'Sign in with Google once'
                          }
                          command='export PATH="$HOME/.local/bin:$PATH" && agy'
                          hint={
                            envChoice === 'vps-linux'
                              ? 'On a headless VPS without a browser, agy will print a URL and one-time code — open that URL on your phone or laptop, then type /exit.'
                              : 'Complete Google sign-in in your browser, then type /exit.'
                          }
                        />
                        <CopyCommandBox
                          stepNumber={3}
                          title="Test headless mode (optional)"
                          command='agy -p "ping" --output-format stream-json'
                        />
                      </>
                    )}

                    {/* Optional custom local binary path */}
                    <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2.5">
                      <label className="mb-1 flex items-center gap-1.5 font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                        <Terminal className="h-3 w-3" strokeWidth={1.6} />
                        <span>agy Binary Path (keep default if you used the installer above)</span>
                      </label>
                      <input
                        type="text"
                        value={localAgyBin}
                        onChange={(e) => setLocalAgyBin(e.target.value)}
                        placeholder="agy"
                        className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
                    <div className="grid grid-cols-3 gap-2.5">
                      <div className="col-span-2">
                        <label className="mb-1 block font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                          Host / IP / SSH Alias *
                        </label>
                        <input
                          type="text"
                          value={sshHost}
                          onChange={(e) => setSshHost(e.target.value)}
                          placeholder="e.g. 192.168.1.50 or vps-agy"
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                          Port
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          value={sshPort}
                          onChange={(e) => setSshPort(e.target.value)}
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                          SSH Username
                        </label>
                        <input
                          type="text"
                          value={sshUser}
                          onChange={(e) => setSshUser(e.target.value)}
                          placeholder="ubuntu / root"
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                          Private Key Path (optional)
                        </label>
                        <input
                          type="text"
                          value={sshKey}
                          onChange={(e) => setSshKey(e.target.value)}
                          placeholder="~/.ssh/id_ed25519"
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                          Remote agy Binary
                        </label>
                        <input
                          type="text"
                          value={remoteAgyBin}
                          onChange={(e) => setRemoteAgyBin(e.target.value)}
                          placeholder="agy"
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                          Remote Workspace Directory
                        </label>
                        <input
                          type="text"
                          value={remoteBotsDir}
                          onChange={(e) => setRemoteBotsDir(e.target.value)}
                          placeholder="~/takt-bots"
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Live Probe Box */}
                <div className="mt-3.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                        Verify agy CLI Connection
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                        Finished installing &amp; signing in? Click the button on the right to check now.
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={testing}
                      onClick={() => void handleTestConnection()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-active)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-active)] disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`}
                        strokeWidth={1.7}
                      />
                      <span>{testing ? 'Checking…' : 'Check Connection'}</span>
                    </button>
                  </div>

                  {probeStatus && (
                    <div
                      className={`mt-2.5 flex items-start gap-2 rounded-[8px] border px-3 py-2 text-[11.5px] ${
                        probeStatus.available
                          ? 'border-[rgba(52,168,83,0.35)] bg-[rgba(52,168,83,0.1)] text-[#8BE0A4]'
                          : 'border-[rgba(251,188,4,0.34)] bg-[rgba(251,188,4,0.08)] text-[#FDE69E]'
                      }`}
                    >
                      {probeStatus.available ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.7} />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.7} />
                      )}
                      <div className="min-w-0">
                        <div className="font-medium">
                          {probeStatus.available
                            ? `Connected! agy CLI is ready (${probeStatus.version ?? 'installed'})`
                            : 'agy CLI not detected yet — you can still continue using Simulator Mode for now.'}
                        </div>
                        {!probeStatus.available && probeStatus.error && (
                          <div className="mt-0.5 font-mono-tabular text-[10.5px] opacity-85 break-all">
                            {probeStatus.error}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {error && (
                  <div className="mt-3 rounded-[8px] border border-[rgba(217,83,79,0.35)] bg-[rgba(217,83,79,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#E68A87]">
                    {error}
                  </div>
                )}

                <div className="mt-5 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setStep(2);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-[8px] px-3 py-2 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.7} />
                    <span>Back</span>
                  </button>

                  <button
                    type="button"
                    onClick={goNextFromStep3}
                    className="inline-flex items-center gap-1.5 rounded-[8px] bg-[#4285F4] px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-[#5390F5]"
                  >
                    <span>
                      {probeStatus?.available ? 'Continue' : 'Continue (Configure Later)'}
                    </span>
                    <ArrowRight className="h-4 w-4" strokeWidth={1.7} />
                  </button>
                </div>
              </motion.div>
            )}

            {step === 4 && (
              <motion.div
                key="step-4"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.16 }}
              >
                <div className="flex items-center gap-3.5">
                  <BotAvatar id="bot_chief" isChief size={52} />
                  <div>
                    <h1 className="font-display text-[19px] font-semibold text-[var(--text-primary)]">
                      Ready to Enter Workspace!
                    </h1>
                    <p className="mt-0.5 text-[12.5px] text-[var(--text-secondary)]">
                      <strong className="text-[var(--text-primary)]">Chief of Staff (`@chief`)</strong> is
                      waiting in <code className="text-[#C8BFF4]">#hq</code> to help recruit your
                      first bot.
                    </p>
                  </div>
                </div>

                {/* Summary Box */}
                <div className="mt-4 space-y-2 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 text-[12.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Owner</span>
                    <span className="font-medium text-[var(--text-primary)]">
                      {name.trim()} <span className="font-mono-tabular text-[var(--text-secondary)]">(@{username.trim().toLowerCase()})</span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Environment</span>
                    <span className="font-mono-tabular text-[12px] text-[var(--text-primary)]">{envLabel}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">agy CLI Status</span>
                    {probeStatus?.available ? (
                      <span className="inline-flex items-center gap-1 font-mono-tabular text-[11.5px] text-[#8BE0A4]">
                        <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.7} />
                        <span>Connected ({probeStatus.version ?? 'live'})</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-mono-tabular text-[11.5px] text-[#FDE69E]">
                        <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.7} />
                        <span>Simulator Mode for now (can change later)</span>
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Starting Team</span>
                    <span className="text-[#C8BFF4]">@chief only (clean slate, no preset bots)</span>
                  </div>
                </div>

                {/* Optional Composio Integration API Key */}
                <div className="mt-3.5 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[#EFEFEF]">
                      <PlugZap className="h-3.5 w-3.5 text-[#7CC8FF]" strokeWidth={1.7} />
                      <span>Composio Integration Catalog</span>
                      <span className="rounded bg-white/8 px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--text-secondary)]">
                        Optional
                      </span>
                    </div>
                    <a
                      href="https://app.composio.dev/settings"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11.5px] text-[#7CC8FF] hover:underline"
                    >
                      Get API Key →
                    </a>
                  </div>
                  <p className="mt-1 text-[11.5px] leading-[1.45] text-[var(--text-secondary)]">
                    Enable 1-click OAuth catalog for Figma, Slack, GitHub, Linear, Jira, and more
                    in Extensions Studio (20k–100k free calls/mo). Leave blank to configure later.
                  </p>
                  <input
                    type="password"
                    value={composioApiKey}
                    onChange={(e) => setComposioApiKey(e.target.value)}
                    placeholder="Paste Composio API Key (e.g. ak_...)"
                    autoComplete="off"
                    className="mt-2.5 w-full rounded-[8px] border border-[var(--border-hairline)] bg-[#080808] px-3 py-2 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[#0099FF]"
                  />
                </div>

                {/* Quick next-steps hint */}
                <div className="mt-3.5 rounded-[10px] border border-[rgba(66,133,244,0.22)] bg-[rgba(66,133,244,0.06)] p-3.5 text-[12px] leading-[1.55] text-[#B8D4F8]">
                  <div className="flex items-center gap-1.5 font-medium text-[#DDECFD]">
                    <Sparkles className="h-3.5 w-3.5 text-[#7CC8FF]" strokeWidth={1.7} />
                    <span>First steps in Takt:</span>
                  </div>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[#A9C4E8]">
                    <li>
                      Reply to <strong>Chief of Staff</strong> in <code>#hq</code> and describe the
                      bots you need.
                    </li>
                    <li>
                      If <code>agy</code> isn&apos;t installed yet, the warning banner above the
                      chat will guide you anytime.
                    </li>
                  </ul>
                </div>

                {error && (
                  <div className="mt-3 rounded-[8px] border border-[rgba(217,83,79,0.35)] bg-[rgba(217,83,79,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#E68A87]">
                    {error}
                  </div>
                )}

                <div className="mt-5 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setError(null);
                      setStep(3);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-[8px] px-3 py-2 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.7} />
                    <span>Back</span>
                  </button>

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void finishSetup()}
                    className="inline-flex items-center gap-2 rounded-[8px] bg-[#34A853] px-5 py-2.5 text-[13.5px] font-medium text-white transition-colors hover:bg-[#3EB860] disabled:opacity-40"
                  >
                    <Check className="h-4 w-4" strokeWidth={2} />
                    <span>{submitting ? 'Setting up Workspace…' : 'Done & Launch Takt'}</span>
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
