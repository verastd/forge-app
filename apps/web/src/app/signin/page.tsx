/**
 * /signin: what signing in means, then the ways in this server offers, in
 * Multyverz's order: Google, Discord, GitHub, Twitch. FORGE's own GitHub App
 * and Google client when configured (signInAvailability, googleSignIn); with
 * Multyverz's Supabase project configured (supabaseSignIn), the ways in its
 * FORGE_SUPABASE_PROVIDERS names go through it instead, so one account works
 * in both apps, and its GitHub or Google replaces FORGE's own (never two
 * buttons for one provider).
 * Every availability state renders something honest. There is never a button
 * that leads nowhere: with sign-in switched off there is no button at all.
 */
import { safeNext, TEST_PERSONAS } from '@forge/auth';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { testPersonas } from '../../lib/auth/config';
import { getPublicSession, googleSignIn, signInAvailability, supabaseSignIn } from '../../lib/session';
import { PersonaButtons } from './PersonaButtons';
import { SignInLink } from './SignInLink';
import styles from './signin.module.css';

export const metadata: Metadata = {
  title: 'Sign in — FORGE',
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** One entry per `error` value the auth routes send back here. */
const ERRORS: Readonly<Record<string, string>> = {
  unavailable: 'Sign-in isn’t available on this server right now.',
  expired: 'That sign-in took too long or started in another browser. Please try again.',
  state: 'We couldn’t match that sign-in to this browser, so we stopped it. Please try again.',
  denied: 'You didn’t approve the sign-in on GitHub, so nothing was shared.',
  github: 'GitHub didn’t finish the sign-in. Please try again in a moment.',
  google: 'Google didn’t finish the sign-in. Please try again in a moment.',
  google_denied: 'You didn’t approve the sign-in on Google, so nothing was shared.',
  google_unverified: 'That Google account’s email isn’t verified yet. Verify it with Google, then try again.',
  supabase: 'The sign-in didn’t finish. Please try again in a moment.',
  supabase_denied: 'You didn’t approve the sign-in, so nothing was shared.',
  supabase_unverified: 'That Discord account’s email isn’t verified yet. Verify it with Discord, then try again.',
  twitch_unverified: 'That Twitch account’s email isn’t verified yet. Verify it with Twitch, then try again.',
  persona_key: 'That tester key isn’t right, so nobody was signed in. Check it and try again.',
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

type Way = 'google' | 'discord' | 'github' | 'twitch';

const NAMES: Readonly<Record<Way, string>> = { google: 'Google', discord: 'Discord', github: 'GitHub', twitch: 'Twitch' };
const ORDER: readonly Way[] = ['google', 'discord', 'github', 'twitch'];

/** `A`, `A or B`, `A, B or C`. */
function either(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const next = safeNext(first(params.next));
  if ((await getPublicSession()) !== null) redirect(next);

  const availability = await signInAvailability();
  const error = first(params.error);
  const message = error !== undefined && Object.hasOwn(ERRORS, error) ? ERRORS[error] : undefined;
  const personas = availability !== 'demo' && testPersonas();
  // Multyverz's Supabase project, when configured, is the way in for each
  // provider it lists, so a member has one account across both apps.
  const supabase = availability !== 'demo' ? await supabaseSignIn() : null;
  const viaSupabase = new Set<Way>(supabase?.providers ?? []);
  const href = (way: Way): string =>
    viaSupabase.has(way)
      ? `/auth/supabase?${new URLSearchParams({ provider: way, next }).toString()}`
      : way === 'google'
        ? `/auth/google?${new URLSearchParams({ next }).toString()}`
        : `/auth/signin?${new URLSearchParams({ next }).toString()}`;
  // Each way in on its own: Google can be offered without the GitHub App, and the other way round.
  const offered: Readonly<Record<Way, boolean>> = {
    google: viaSupabase.has('google') || (availability !== 'demo' && (await googleSignIn()) !== null),
    discord: viaSupabase.has('discord'),
    github: viaSupabase.has('github') || availability === 'github',
    twitch: viaSupabase.has('twitch'),
  };
  const ways = ORDER.filter((way) => offered[way]);
  const others = ways.filter((way) => way !== 'github').map((way) => NAMES[way]);
  const shared = ways.length > 0 && ways.every((way) => viaSupabase.has(way));
  const lede = shared
    ? `FORGE uses the same ${either(ways.map((way) => NAMES[way]))} account you use in Multyverz to know who you are. That is all it uses it for.`
    : `FORGE uses your ${either(ways.map((way) => NAMES[way]))} account to know who you are. That is all it uses it for.`;

  return (
    <main className="page">
      <div className={styles.panel}>
        <div>
          <h1 className="page-title">Sign in to FORGE</h1>
          <p className="lede">
            {availability === 'demo'
              ? 'This is the practice app, so there is a practice account instead of GitHub.'
              : ways.length > 0
                ? lede
                : 'FORGE uses your GitHub account to know who you are. That is all it uses it for.'}
          </p>
        </div>

        {message !== undefined ? (
          <p className={styles.error} role="alert">
            {message}
          </p>
        ) : null}

        {availability === 'demo' ? (
          <div className="card stack">
            <ul className={styles.points}>
              <li>
                The practice account isn’t linked to any GitHub account, so FORGE learns nothing
                about you from it.
              </li>
              <li>You stay signed in on this browser for up to 7 days, or until you sign out.</li>
            </ul>
            <form method="post" action="/auth/demo">
              <input type="hidden" name="next" value={next} />
              <button type="submit" className="btn btn-primary btn-lg">
                Continue with the practice account
              </button>
            </form>
          </div>
        ) : (
          <div className="card stack">
            <h2 className="section-title">What signing in does</h2>
            <ul className={styles.points}>
              {offered.google && (
                <li>With Google, FORGE sees your name and picture, and uses your email only to check it’s verified.</li>
              )}
              {offered.discord && <li>With Discord, FORGE sees your name and picture.</li>}
              {offered.github && (
                <>
                  <li>FORGE sees your GitHub username, display name and profile picture.</li>
                  <li>It gets no access to your repositories or your code.</li>
                  <li>No GitHub token is kept: FORGE reads your profile once and lets the token go.</li>
                </>
              )}
              {offered.twitch && <li>With Twitch, FORGE sees your name and picture.</li>}
              {others.length > 0 && (
                <li>
                  Signed in with {either(others)}, you can propose, second and vote; contributing code
                  still needs GitHub.
                </li>
              )}
              <li>You stay signed in on this browser for up to 7 days, or until you sign out.</li>
            </ul>
            {ways.length > 0 ? (
              <p className={styles.ways}>
                {ways.map((way) => (
                  <SignInLink key={way} href={href(way)} label={`Continue with ${NAMES[way]}`} pending={`Opening ${NAMES[way]}…`} />
                ))}
              </p>
            ) : (
              <p className="muted">
                Sign-in isn’t switched on yet. Everything that doesn’t need an account still works.
              </p>
            )}
          </div>
        )}

        {personas && (
          <div className="card stack">
            <h2 className="section-title">Test personas</h2>
            <p className="muted">
              This is a staging server. These made-up members can propose, second and vote so a
              rehearsal needs nobody’s real account. They can’t contribute code or be an admin,
              and production never offers them. Signing in as one takes the tester key.
            </p>
            <PersonaButtons personas={TEST_PERSONAS} next={next} />
          </div>
        )}
      </div>
    </main>
  );
}
