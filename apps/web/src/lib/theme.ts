import { useEffect, useState } from 'react';

export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'dark' | 'light';
export type ChatAccentMode = 'brand' | 'bot';

const STORAGE_KEY = 'takt.theme';
const THEME_CHANGE_EVENT = 'takt:theme-change';
const CHAT_ACCENT_KEY = 'takt.chatAccent';
const CHAT_ACCENT_CHANGE_EVENT = 'takt:chat-accent-change';

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function getStoredThemeMode(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage errors in restricted environments
  }
  return 'system';
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  return mode === 'system' ? getSystemTheme() : mode;
}

export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveTheme(mode);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.classList.toggle('dark', resolved === 'dark');
    root.classList.toggle('light', resolved === 'light');
    root.style.colorScheme = resolved;

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', resolved === 'dark' ? '#0A0A0A' : '#FFFFFF');
    }
  }
  return resolved;
}

export function setThemeMode(mode: ThemeMode): ResolvedTheme {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // Ignore storage errors
    }
  }
  const resolved = applyTheme(mode);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { mode, resolved } }));
  }
  return resolved;
}

export function getCurrentResolvedTheme(): ResolvedTheme {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light') {
    return 'light';
  }
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark') {
    return 'dark';
  }
  return resolveTheme(getStoredThemeMode());
}

export function useTheme(): {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode: (next: ThemeMode) => void;
} {
  const [mode, setModeState] = useState<ThemeMode>(() => getStoredThemeMode());
  const [resolved, setResolved] = useState<ResolvedTheme>(() => applyTheme(getStoredThemeMode()));

  useEffect(() => {
    const sync = () => {
      const currentMode = getStoredThemeMode();
      setModeState(currentMode);
      setResolved(applyTheme(currentMode));
    };

    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onMediaChange = () => {
      if (getStoredThemeMode() === 'system') {
        setResolved(applyTheme('system'));
      }
    };

    window.addEventListener(THEME_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    media?.addEventListener?.('change', onMediaChange);

    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
      media?.removeEventListener?.('change', onMediaChange);
    };
  }, []);

  const setMode = (next: ThemeMode) => {
    setModeState(next);
    setResolved(setThemeMode(next));
  };

  return { mode, resolved, setMode };
}

export function getChatAccentMode(): ChatAccentMode {
  if (typeof window === 'undefined') return 'brand';
  try {
    return window.localStorage.getItem(CHAT_ACCENT_KEY) === 'bot' ? 'bot' : 'brand';
  } catch {
    return 'brand';
  }
}

export function setChatAccentMode(mode: ChatAccentMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CHAT_ACCENT_KEY, mode);
  } catch {
    // Ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(CHAT_ACCENT_CHANGE_EVENT, { detail: { mode } }));
}

export function useChatAccent(): {
  mode: ChatAccentMode;
  setMode: (next: ChatAccentMode) => void;
} {
  const [mode, setModeState] = useState<ChatAccentMode>(() => getChatAccentMode());

  useEffect(() => {
    const sync = () => setModeState(getChatAccentMode());
    window.addEventListener(CHAT_ACCENT_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHAT_ACCENT_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const setMode = (next: ChatAccentMode) => {
    setModeState(next);
    setChatAccentMode(next);
  };

  return { mode, setMode };
}
