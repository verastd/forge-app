'use client';

/**
 * The test personas' sign-in, on a staging server that switches them on: one
 * form POST to /auth/persona with the tester key and the persona pressed.
 * Once a persona is pressed it says so ("Signing in as Ada…") with a spinner,
 * and every button is held until the page changes, so a second press can't
 * start a second sign-in. Coming back with Back (the page cache) shows them
 * ready again. A wrong key comes back to /signin with a message.
 */
import { useEffect, useState } from 'react';

export function PersonaButtons({ personas, next }: { personas: readonly string[]; next: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [key, setKey] = useState('');
  useEffect(() => {
    const ready = (event: PageTransitionEvent): void => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener('pageshow', ready);
    return () => window.removeEventListener('pageshow', ready);
  }, []);
  const noKey = key.trim() === '';
  return (
    <form
      className="stack"
      method="post"
      action="/auth/persona"
      aria-busy={busy !== null || undefined}
      onSubmit={(event) => {
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        if (busy !== null || noKey || submitter === null) {
          event.preventDefault();
          return;
        }
        setBusy(submitter.value);
      }}
    >
      <label className="stack">
        <span>Tester key</span>
        <input
          type="password"
          name="key"
          autoComplete="off"
          required
          value={key}
          onChange={(event) => setKey(event.target.value)}
          readOnly={busy !== null}
        />
      </label>
      <input type="hidden" name="next" value={next} />
      <div className="stack" role="group" aria-label="Test personas">
        {personas.map((who) => {
          const name = `${who.charAt(0).toUpperCase()}${who.slice(1)}`;
          const mine = busy === who;
          return (
            <button
              key={who}
              type="submit"
              name="who"
              value={who}
              className="btn btn-lg"
              disabled={(busy !== null && !mine) || noKey}
              aria-disabled={busy !== null || noKey || undefined}
              data-pending={mine ? 'on' : undefined}
            >
              {mine && <span className="spinner" aria-hidden="true" />}
              {mine ? `Signing in as ${name}…` : `Continue as ${name} (test persona)`}
            </button>
          );
        })}
      </div>
      {noKey && busy === null && <p className="muted">Type the tester key to choose a persona.</p>}
    </form>
  );
}
