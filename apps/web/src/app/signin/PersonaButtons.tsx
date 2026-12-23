'use client';

/**
 * The test personas' sign-in buttons, on a staging server that switches them
 * on. Each is a plain form POST to /auth/persona. Once one is pressed it says
 * so ("Signing in as Ada…") with a spinner, and every button is held until
 * the page changes, so a second press can't start a second sign-in. Coming
 * back with Back (the page cache) shows them ready again.
 */
import { useEffect, useState } from 'react';

export function PersonaButtons({ personas, next }: { personas: readonly string[]; next: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const ready = (event: PageTransitionEvent): void => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener('pageshow', ready);
    return () => window.removeEventListener('pageshow', ready);
  }, []);
  return (
    <div className="stack" role="group" aria-label="Test personas" aria-busy={busy !== null || undefined}>
      {personas.map((who) => {
        const name = `${who.charAt(0).toUpperCase()}${who.slice(1)}`;
        const mine = busy === who;
        return (
          <form
            key={who}
            method="post"
            action="/auth/persona"
            onSubmit={(event) => {
              if (busy !== null) {
                event.preventDefault();
                return;
              }
              setBusy(who);
            }}
          >
            <input type="hidden" name="who" value={who} />
            <input type="hidden" name="next" value={next} />
            <button
              type="submit"
              className="btn btn-lg"
              disabled={busy !== null && !mine}
              aria-disabled={busy !== null || undefined}
              data-pending={mine ? 'on' : undefined}
            >
              {mine && <span className="spinner" aria-hidden="true" />}
              {mine ? `Signing in as ${name}…` : `Continue as ${name} (test persona)`}
            </button>
          </form>
        );
      })}
    </div>
  );
}
