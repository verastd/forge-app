'use client';

/**
 * The Data app's light/dark switch (issue #87). Dark is FORGE's own look and
 * the default; light is a daytime palette scoped to the Data app's wrapper
 * (`data-theme.module.css`), so every page outside /apps/data stays dark.
 *
 * The choice lives in localStorage under `forge-data-theme` ('light' or
 * 'dark'). It can only be read after hydration, so until then the switch shows
 * the dark default, disabled and marked busy, rather than a state it might
 * flip a moment later. A storage that refuses to answer (private mode, a
 * blocked origin) leaves the switch working for the visit without saving.
 */

import { useCallback, useEffect, useState } from 'react';

import styles from './data-theme.module.css';

export type DataTheme = 'dark' | 'light';

export const DATA_THEME_KEY = 'forge-data-theme';

function readStored(): DataTheme {
  try {
    return window.localStorage.getItem(DATA_THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function store(theme: DataTheme): void {
  try {
    window.localStorage.setItem(DATA_THEME_KEY, theme);
  } catch {
    // Storage refused: the choice still holds until the page is left.
  }
}

/** The Data app's theme, whether the stored choice has been read yet, and a toggle. */
export function useDataTheme(): { theme: DataTheme; ready: boolean; toggle: () => void } {
  const [theme, setTheme] = useState<DataTheme>('dark');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setTheme(readStored());
    setReady(true);
  }, []);

  const toggle = useCallback(() => {
    setTheme((current) => {
      const next: DataTheme = current === 'dark' ? 'light' : 'dark';
      store(next);
      return next;
    });
  }, []);

  return { theme, ready, toggle };
}

export function ThemeSwitch({ theme, ready, onToggle }: { theme: DataTheme; ready: boolean; onToggle: () => void }) {
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-busy={!ready}
      disabled={!ready}
      onClick={onToggle}
      className={styles.switch}
      title={dark ? 'Switch the Data app to the light look' : 'Switch the Data app back to dark'}
    >
      <span className={styles.track} aria-hidden="true">
        <span className={styles.knob} />
      </span>
      <span className={styles.label}>Dark mode</span>
    </button>
  );
}
