'use client';

/**
 * The Data app's front door: the `upland_data` kill switch, then the AppBar
 * and sub-nav every screen under /apps/data hangs off. Flags fail closed, so
 * a flag service we cannot reach reads exactly like a switch somebody threw
 * on purpose, same shape as the Bridge's (`../../contribute/layout.tsx`). The
 * demo app forces it open instead.
 *
 * The AppBar renders unconditionally (loading, closed, or open): it's the
 * only way back to the lobby once SiteChrome has stopped rendering the site
 * nav for anything under /apps/<slug> (Phase 2 addendum).
 *
 * The light/dark switch (issue #87) sits beside the section tabs, and the
 * wrapper below carries `data-theme` so the light palette stays inside the
 * Data app.
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useFlags } from '@forge/flags/react';
import type { ReactNode } from 'react';

import { AppBar } from '../../../components/AppBar';
import { chipClass } from '../../../components/Chip';
import { demoFlagFallback } from '../../../lib/flags';
import { isDemoMode } from '../../../lib/mode';
import styles from './data-theme.module.css';
import { ThemeSwitch, useDataTheme } from './ThemeSwitch';

const TABS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/apps/data', label: 'Overview' },
  { href: '/apps/data/actions', label: 'Actions' },
  { href: '/apps/data/sales', label: 'Sales' },
];

export default function DataLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const demo = isDemoMode();
  const { flags, loading } = useFlags(demoFlagFallback());
  const open = demo || flags.upland_data;
  const { theme, ready, toggle } = useDataTheme();

  let body: ReactNode;

  if (loading && !demo) {
    body = (
      <main className="page">
        <div className="card stack" aria-busy="true">
          <p className="loading-line">
            <span className="spinner" aria-hidden="true" />
            Opening the ledger…
          </p>
          <div className="skeleton" style={{ width: '45%' }} />
          <div className="skeleton" style={{ width: '70%' }} />
        </div>
      </main>
    );
  } else if (!open) {
    body = (
      <main className="page stack">
        <h1 className="page-title">Data — Private Beta</h1>
        <div className="card stack" role="alert">
          <p className="muted">Data is in private beta and is not enabled for you yet.</p>
        </div>
        <p>
          <Link href="/apps" className="btn">
            Back to the lobby
          </Link>
        </p>
      </main>
    );
  } else {
    body = (
      <>
        <div className={`subnav-bar ${styles.bar}`}>
          <nav className="subnav" aria-label="Data sections">
            {TABS.map((tab) => {
              const current = pathname === tab.href;
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
                  className={chipClass('neutral', 'chip-button subnav-link')}
                  aria-current={current ? 'page' : undefined}
                >
                  {tab.label}
                </Link>
              );
            })}
          </nav>
          <ThemeSwitch theme={theme} ready={ready} onToggle={toggle} />
        </div>
        {children}
      </>
    );
  }

  // The wrapper carries the theme for everything under /apps/data, the AppBar included.
  return (
    <div className={styles.wrapper} data-theme={theme}>
      <AppBar title="Data" slug="data" />
      {body}
    </div>
  );
}
