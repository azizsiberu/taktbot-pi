import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  ArrowLeft,
  Bell,
  Check,
  ChevronRight,
  Clock,
  Info,
  KeyRound,
  LayoutGrid,
  Lock,
  LogOut,
  Monitor,
  MonitorSmartphone,
  Moon,
  Palette,
  Plug,
  Sun,
  UserRound,
  X,
} from 'lucide-react';
import type { AppBranding, AuthSessionInfo, AuthUser, HealthResponse } from '@takt/shared';
import { api } from '../lib/api';
import { useChatAccent, useTheme, type ChatAccentMode, type ThemeMode } from '../lib/theme';
import { TaktLogo } from './TaktLogo';
import { GroupedCard, GroupedRow } from './ui/GroupedCard';
import { SegmentedControl } from './ui/SegmentedControl';
import { Toggle } from './ui/Toggle';

interface SettingsModalProps {
  currentUser: AuthUser | null;
  branding: AppBranding;
  health: HealthResponse | null;
  onClose: () => void;
  onOpenRoutines: () => void;
  onOpenExtensions: () => void;
  onOpenSecrets: () => void;
  onOpenProviders: () => void;
  onOpenUsage: () => void;
  onOpenBranding: () => void;
  onLogout?: () => void;
  onLockNow?: () => void;
}

type SettingsView =
  | 'overview'
  | 'account'
  | 'appearance'
  | 'notifications'
  | 'devices'
  | 'security'
  | 'about';

const VIEW_TITLES: Record<SettingsView, string> = {
  overview: 'Settings',
  account: 'Account',
  appearance: 'Appearance',
  notifications: 'Notifications',
  devices: 'Manage devices',
  security: 'App lock',
  about: 'About',
};

const THEME_OPTIONS: { id: ThemeMode; label: string; icon: typeof Monitor }[] = [
  { id: 'system', label: 'System', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
];

const ACCENT_OPTIONS: { id: ChatAccentMode; label: string; swatch: string }[] = [
  { id: 'brand', label: 'Taktbot Blue', swatch: '#0099FF' },
  { id: 'bot', label: 'Bot color', swatch: '#8B7EC8' },
];

function loadBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === '1';
  } catch {
    return fallback;
  }
}

function saveBool(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

function describeUserAgent(ua: string): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua) && !/Edg\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone|iPad|iPod/.test(ua)
        ? 'iOS'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'Unknown OS';
  return `${browser} on ${os}`;
}

function describeDevice(): string {
  if (typeof navigator === 'undefined') return 'This device';
  return describeUserAgent(navigator.userAgent);
}

function formatSessionTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '-';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function SettingsModal({
  currentUser,
  branding,
  health,
  onClose,
  onOpenRoutines,
  onOpenExtensions,
  onOpenSecrets,
  onOpenProviders,
  onOpenUsage,
  onOpenBranding,
  onLogout,
  onLockNow,
}: SettingsModalProps) {
  const [view, setView] = useState<SettingsView>('overview');
  const { mode: themeMode, resolved: resolvedTheme, setMode: setThemeMode } = useTheme();
  const { mode: chatAccent, setMode: setChatAccent } = useChatAccent();

  const [sessions, setSessions] = useState<AuthSessionInfo[] | null>(null);
  const [sessionsBusy, setSessionsBusy] = useState<string | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [appLockEnabled, setAppLockEnabled] = useState(() => loadBool('takt.appLock', false));
  const [notifyReplies, setNotifyReplies] = useState(() => loadBool('takt.notify.replies', true));
  const [notifyRoutines, setNotifyRoutines] = useState(() => loadBool('takt.notify.routines', true));
  const [notifyMentions, setNotifyMentions] = useState(() => loadBool('takt.notify.mentions', true));
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  useEffect(() => {
    if (view !== 'devices') return;
    let active = true;
    setSessionsError(null);
    void api
      .getAuthSessions()
      .then((res) => {
        if (active) setSessions(res.sessions);
      })
      .catch((err: unknown) => {
        if (active) setSessionsError(err instanceof Error ? err.message : 'Failed to load devices');
      });
    return () => {
      active = false;
    };
  }, [view]);

  useEffect(() => {
    let active = true;
    void api
      .getPreferences()
      .then((res) => {
        if (!active) return;
        setNotifyReplies(res.preferences.notifyReplies);
        setNotifyRoutines(res.preferences.notifyRoutines);
        setNotifyMentions(res.preferences.notifyMentions);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setPrefsLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    saveBool('takt.notify.replies', notifyReplies);
  }, [notifyReplies]);
  useEffect(() => {
    saveBool('takt.notify.routines', notifyRoutines);
  }, [notifyRoutines]);
  useEffect(() => {
    saveBool('takt.notify.mentions', notifyMentions);
  }, [notifyMentions]);

  useEffect(() => {
    if (!prefsLoaded) return;
    void api
      .updatePreferences({ notifyReplies, notifyRoutines, notifyMentions })
      .catch(() => {});
  }, [prefsLoaded, notifyReplies, notifyRoutines, notifyMentions]);

  const themeLabel =
    themeMode === 'system' ? `System (${resolvedTheme})` : themeMode === 'light' ? 'Light' : 'Dark';
  const accentLabel = chatAccent === 'brand' ? 'Taktbot Blue' : 'Bot color';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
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
        className="flex max-h-[92dvh] w-full max-w-[560px] flex-col overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex h-[60px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-1.5">
            {view !== 'overview' && (
              <button
                type="button"
                onClick={() => setView('overview')}
                aria-label="Back to settings"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ArrowLeft className="h-4 w-4" strokeWidth={1.8} />
              </button>
            )}
            <h2 className="truncate font-display text-[17px] font-bold text-[var(--text-primary)]">
              {VIEW_TITLES[view]}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.7} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 pb-safe sm:p-5">
          {view === 'overview' && (
            <div className="space-y-3">
              <GroupedCard>
                <GroupedRow
                  icon={<UserRound className="h-4 w-4" strokeWidth={1.7} />}
                  title={currentUser?.name || 'Account'}
                  subtitle={currentUser ? `@${currentUser.username}` : 'Workspace account'}
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('account')}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Palette className="h-4 w-4" strokeWidth={1.7} />}
                  title="Appearance"
                  subtitle={`${themeLabel} · ${accentLabel}`}
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('appearance')}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Bell className="h-4 w-4" strokeWidth={1.7} />}
                  title="Notifications"
                  subtitle="Replies, routines, and mentions"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('notifications')}
                />
              </GroupedCard>

              <GroupedCard>
                <GroupedRow
                  icon={<Clock className="h-4 w-4" strokeWidth={1.7} />}
                  title="Routines"
                  subtitle="Scheduled tasks and webhooks"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={onOpenRoutines}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<LayoutGrid className="h-4 w-4" strokeWidth={1.7} />}
                  title="Apps & plugins"
                  subtitle="Connect external apps and skills"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={onOpenExtensions}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Plug className="h-4 w-4" strokeWidth={1.7} />}
                  title="Model providers"
                  subtitle={
                    health
                      ? `${health.providersConnected}/${health.providersTotal} connected`
                      : 'Connect AI providers'
                  }
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={onOpenProviders}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<KeyRound className="h-4 w-4" strokeWidth={1.7} />}
                  title="Secret vault"
                  subtitle="API keys and tokens"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={onOpenSecrets}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Activity className="h-4 w-4" strokeWidth={1.7} />}
                  title="Usage & quota"
                  subtitle="Token usage and limits"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={onOpenUsage}
                />
              </GroupedCard>

              <GroupedCard>
                <GroupedRow
                  icon={<MonitorSmartphone className="h-4 w-4" strokeWidth={1.7} />}
                  title="Manage devices"
                  subtitle="Active sessions on this workspace"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('devices')}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Lock className="h-4 w-4" strokeWidth={1.7} />}
                  title="App lock"
                  subtitle="Lock the app with your account password"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('security')}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Info className="h-4 w-4" strokeWidth={1.7} />}
                  title="About"
                  subtitle={`${branding.appName} · Taktbot`}
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('about')}
                />
              </GroupedCard>

              <div className="flex flex-col items-center gap-1.5 pt-3 pb-1 text-center">
                <TaktLogo size={26} appName={branding.appName} faviconUrl={branding.faviconUrl} />
                <span className="text-[11px] text-[var(--text-muted)]">Taktbot v0.1.0</span>
              </div>
            </div>
          )}

          {view === 'account' && (
            <div className="space-y-3">
              <div className="flex flex-col items-center gap-2 rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 py-6 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--accent-primary-soft)] font-display text-[22px] font-bold text-[var(--accent-primary)]">
                  {(currentUser?.name?.[0] || 'T').toUpperCase()}
                </div>
                <div>
                  <div className="font-display text-[17px] font-bold text-[var(--text-primary)]">
                    {currentUser?.name || 'Takt Workspace'}
                  </div>
                  <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                    {currentUser ? `@${currentUser.username}` : 'Not signed in'}
                  </div>
                </div>
                {currentUser && (
                  <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                    {currentUser.role === 'owner' ? 'Owner' : currentUser.role}
                  </span>
                )}
              </div>

              <GroupedCard>
                <GroupedRow
                  icon={<Palette className="h-4 w-4" strokeWidth={1.7} />}
                  title="Workspace branding"
                  subtitle={branding.appName}
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={onOpenBranding}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Activity className="h-4 w-4" strokeWidth={1.7} />}
                  title="Usage & quota"
                  subtitle="Token usage and limits"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={onOpenUsage}
                />
              </GroupedCard>

              {currentUser && onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] py-2.5 text-[12.5px] font-semibold text-[var(--accent-danger)] transition-opacity hover:opacity-85"
                >
                  <LogOut className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Sign out</span>
                </button>
              )}
            </div>
          )}

          {view === 'appearance' && (
            <div className="space-y-4">
              <div>
                <div className="mb-2 text-[12px] font-medium text-[var(--text-secondary)]">
                  Theme
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {THEME_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = themeMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setThemeMode(opt.id)}
                        className={`flex flex-col items-center gap-2 rounded-[16px] border px-3 py-4 text-[12px] font-medium transition-colors ${
                          active
                            ? 'border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                            : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Icon className="h-5 w-5" strokeWidth={1.7} />
                        <span>{opt.label}</span>
                        {active && (
                          <span className="inline-flex items-center gap-1 text-[10.5px]">
                            <Check className="h-3 w-3" strokeWidth={2} />
                            Selected
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-2 text-[12px] font-medium text-[var(--text-secondary)]">
                  Chat bubbles
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {ACCENT_OPTIONS.map((opt) => {
                    const active = chatAccent === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setChatAccent(opt.id)}
                        className={`flex items-center gap-2.5 rounded-[16px] border px-3 py-3 text-left transition-colors ${
                          active
                            ? 'border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)]'
                            : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <span
                          className="h-6 w-6 shrink-0 rounded-full border border-[var(--border-hairline)]"
                          style={{ backgroundColor: opt.swatch }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                            {opt.label}
                          </span>
                          <span className="block truncate text-[11px] text-[var(--text-secondary)]">
                            {opt.id === 'brand' ? 'Default accent' : 'Match the bot'}
                          </span>
                        </span>
                        {active && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={2} />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5">
                <div className="mb-2 text-[11px] font-medium text-[var(--text-secondary)]">
                  Preview
                </div>
                <div className="flex justify-end">
                  <div
                    className="rounded-[18px] rounded-br-[6px] px-3.5 py-2 text-[12.5px] text-white"
                    style={{
                      backgroundColor: chatAccent === 'brand' ? '#0099FF' : '#8B7EC8',
                    }}
                  >
                    Hello from Taktbot
                  </div>
                </div>
              </div>
            </div>
          )}

          {view === 'notifications' && (
            <div className="space-y-3">
              <GroupedCard>
                <GroupedRow
                  icon={<Bell className="h-4 w-4" strokeWidth={1.7} />}
                  title="Reply notifications"
                  subtitle="Notify when a bot replies"
                  trailing={
                    <Toggle
                      checked={notifyReplies}
                      onChange={setNotifyReplies}
                      label="Reply notifications"
                    />
                  }
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Clock className="h-4 w-4" strokeWidth={1.7} />}
                  title="Routine updates"
                  subtitle="Notify when a routine fails"
                  trailing={
                    <Toggle
                      checked={notifyRoutines}
                      onChange={setNotifyRoutines}
                      label="Routine updates"
                    />
                  }
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<UserRound className="h-4 w-4" strokeWidth={1.7} />}
                  title="Mentions"
                  subtitle="Notify when a bot mentions you"
                  trailing={
                    <Toggle
                      checked={notifyMentions}
                      onChange={setNotifyMentions}
                      label="Mentions"
                    />
                  }
                />
              </GroupedCard>
              <p className="px-1 text-[11.5px] leading-[1.5] text-[var(--text-muted)]">
                Notification preferences are saved to your workspace account.
              </p>
            </div>
          )}

          {view === 'devices' && (
            <div className="space-y-3">
              {sessionsError && (
                <div className="rounded-[12px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
                  {sessionsError}
                </div>
              )}

              {sessions === null ? (
                <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 text-[12px] text-[var(--text-muted)]">
                  Loading devices?
                </div>
              ) : sessions.length === 0 ? (
                <GroupedCard>
                  <div className="flex items-center gap-3 px-3.5 py-3.5">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                      <MonitorSmartphone className="h-4 w-4" strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                        This device
                      </div>
                      <div className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                        {describeDevice()}
                      </div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] font-medium text-[var(--accent-success)]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-success)]" />
                      Active now
                    </span>
                  </div>
                </GroupedCard>
              ) : (
                <GroupedCard>
                  {sessions.map((session, idx) => (
                    <div key={session.id}>
                      {idx > 0 && <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />}
                      <div className="flex items-center gap-3 px-3.5 py-3.5">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                          <MonitorSmartphone className="h-4 w-4" strokeWidth={1.7} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                              {describeUserAgent(session.userAgent)}
                            </span>
                            {session.current && (
                              <span className="shrink-0 rounded-full border border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent-success)]">
                                This device
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                            Active {formatSessionTime(session.lastSeenAt)} ? signed in {formatSessionTime(session.createdAt)}
                          </div>
                        </div>
                        {!session.current && (
                          <button
                            type="button"
                            disabled={sessionsBusy !== null}
                            onClick={() => {
                              setSessionsBusy(session.id);
                              setSessionsError(null);
                              void api
                                .revokeAuthSession(session.id)
                                .then((res) => setSessions(res.sessions))
                                .catch((err: unknown) =>
                                  setSessionsError(err instanceof Error ? err.message : 'Failed to sign out device')
                                )
                                .finally(() => setSessionsBusy(null));
                            }}
                            className="shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-danger)]/35 hover:text-[var(--accent-danger)] disabled:opacity-40"
                          >
                            {sessionsBusy === session.id ? 'Signing out?' : 'Sign out'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </GroupedCard>
              )}

              {sessions && sessions.some((session) => !session.current) && (
                <button
                  type="button"
                  disabled={sessionsBusy !== null}
                  onClick={() => {
                    setSessionsBusy('others');
                    setSessionsError(null);
                    void api
                      .revokeOtherAuthSessions()
                      .then((res) => setSessions(res.sessions))
                      .catch((err: unknown) =>
                        setSessionsError(err instanceof Error ? err.message : 'Failed to sign out devices')
                      )
                      .finally(() => setSessionsBusy(null));
                  }}
                  className="w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
                >
                  {sessionsBusy === 'others' ? 'Signing out?' : 'Sign out other devices'}
                </button>
              )}

              <p className="px-1 text-[11.5px] leading-[1.55] text-[var(--text-secondary)]">
                Each browser session is tracked separately. Signing out a device revokes its access
                immediately.
              </p>

              {currentUser && onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] py-2.5 text-[12.5px] font-semibold text-[var(--accent-danger)] transition-opacity hover:opacity-85"
                >
                  <LogOut className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Sign out this device</span>
                </button>
              )}
            </div>
          )}

          {view === 'security' && (
            <div className="space-y-3">
              <GroupedCard>
                <GroupedRow
                  icon={<Lock className="h-4 w-4" strokeWidth={1.7} />}
                  title="Lock when reopening"
                  subtitle="Ask for your account password when Taktbot opens"
                  trailing={
                    <Toggle
                      checked={appLockEnabled}
                      onChange={(next) => {
                        setAppLockEnabled(next);
                        saveBool('takt.appLock', next);
                        if (!next) {
                          try {
                            window.sessionStorage.removeItem('takt.unlocked');
                          } catch {
                            // ignore storage errors
                          }
                        }
                      }}
                      label="Lock when reopening"
                    />
                  }
                />
              </GroupedCard>

              <div className="flex flex-col items-center gap-2 rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-6 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
                  <Lock className="h-5 w-5" strokeWidth={1.8} />
                </span>
                <div className="font-display text-[16px] font-bold text-[var(--text-primary)]">
                  App lock
                </div>
                <p className="max-w-[320px] text-[12px] leading-[1.55] text-[var(--text-secondary)]">
                  Lock the app now and require your account password to unlock it on this device.
                </p>
                {currentUser && onLockNow && (
                  <button
                    type="button"
                    onClick={onLockNow}
                    className="mt-2 rounded-full bg-[var(--accent-primary)] px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
                  >
                    Lock now
                  </button>
                )}
              </div>

              <GroupedCard>
                <GroupedRow
                  icon={<KeyRound className="h-4 w-4" strokeWidth={1.7} />}
                  title="Secret vault"
                  subtitle="Manage encrypted keys and tokens"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={onOpenSecrets}
                />
              </GroupedCard>
            </div>
          )}

          {view === 'about' && (
            <div className="flex flex-col items-center gap-3 rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-8 text-center">
              <TaktLogo size={44} appName={branding.appName} faviconUrl={branding.faviconUrl} />
              <div>
                <div className="font-display text-[18px] font-bold text-[var(--text-primary)]">
                  {branding.appName}
                </div>
                <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                  Taktbot · Version 0.1.0
                </div>
              </div>
              <p className="max-w-[340px] text-[12px] leading-[1.55] text-[var(--text-secondary)]">
                A calm workspace for your bots: chat, routines, shared memory, and connected apps in
                one place.
              </p>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
