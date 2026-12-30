import { useEffect, useState } from 'react';
import type { DesktopCommand } from './services/desktop';
import type { Language } from './i18n';
import type { ProjectSnapshot } from './contracts';

export type Theme = 'system' | 'light' | 'dark';
type Locale = 'system' | Language;
export type Recent = { path: string; name: string; revision: string; lock_sha256: string };
export const recentsKey = 'nixflash.recent.v1';
export const languageKey = 'nixflash.language.v1';
const themeKey = 'nixflash.theme.v1';

export function resolveLanguage(choice: Locale, system: string): Language {
  if (choice !== 'system') return choice;
  return system.toLowerCase().split(/[-_.@]/)[0] === 'fr' ? 'fr' : 'en';
}

function read(key: string) {
  try { return window.localStorage.getItem(key); }
  catch { return null; }
}

function write(key: string, value: string) {
  try {
    if (value === 'system' || value === '[]') window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    return true;
  } catch { return false; }
}

export function readRecents(): Recent[] {
  try {
    const entries: unknown = JSON.parse(read(recentsKey) ?? '[]');
    if (!Array.isArray(entries)) return [];
    return entries.filter(item => item && typeof item.path === 'string'
      && item.path.startsWith('/') && typeof item.name === 'string'
      && typeof item.revision === 'string' && typeof item.lock_sha256 === 'string').slice(0, 12);
  } catch { return []; }
}

// Only root paths returned by successful desktop inspections enter this list.
// Never persist the complete snapshot, approvals, selected profile or build options.
export function remember(entries: Recent[], path: string, project: ProjectSnapshot, moved?: string) {
  const { name, revision, lock_sha256 } = project;
  return [{ path, name, revision, lock_sha256 },
    ...entries.filter(entry => entry.path !== path && entry.path !== moved)].slice(0, 12);
}

export function usePreferences(command?: DesktopCommand) {
  const [locale, setLocale] = useState<Locale>(() => {
    const value = read(languageKey);
    return value === 'fr' || value === 'en' ? value : 'system';
  });
  const [theme, setTheme] = useState<Theme>(() => {
    const value = read(themeKey);
    return value === 'light' || value === 'dark' ? value : 'system';
  });
  const [system, setSystem] = useState(navigator.language);
  const [recents, setRecents] = useState(readRecents);
  const [saveError, setSaveError] = useState(false);
  const language = resolveLanguage(locale, system);
  useEffect(() => {
    let disposed = false;
    const changed = () => setSystem(navigator.language);
    if (command) {
      void command('locale', {}).then(value => {
        if (!disposed && value) setSystem(value);
      }).catch(() => { /* Keep the browser locale when native detection is unavailable. */ });
    }
    const refresh = (event: StorageEvent) => {
      if (event.key === recentsKey || event.key === null) setRecents(readRecents());
    };
    window.addEventListener('languagechange', changed);
    window.addEventListener('storage', refresh);
    return () => {
      disposed = true;
      window.removeEventListener('languagechange', changed);
      window.removeEventListener('storage', refresh);
    };
  }, [command]);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)');
    const sync = () => {
      document.documentElement.dataset.theme = theme === 'system' ? (query?.matches ? 'dark' : 'light') : theme;
    };
    sync();
    query?.addEventListener('change', sync);
    return () => query?.removeEventListener('change', sync);
  }, [theme]);
  return {
    locale, theme, language, recents, saveError,
    chooseLocale(value: Locale) {
      setLocale(value);
      setSaveError(!write(languageKey, value));
    },
    chooseTheme(value: Theme) {
      setTheme(value);
      setSaveError(!write(themeKey, value));
    },
    updateRecents(entries: Recent[]) {
      setRecents(entries);
      setSaveError(!write(recentsKey, JSON.stringify(entries)));
    },
  };
}

export type Preferences = ReturnType<typeof usePreferences>;
