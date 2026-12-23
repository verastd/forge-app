/**
 * POST /auth/persona — signs in as one of the test personas (@forge/auth's
 * persona.ts), on a server that switches them on (FORGE_TEST_PERSONAS=1, for
 * staging rehearsals). Everywhere else it answers 404. A form with `who` (a
 * persona's name) and `next`, from this site only.
 */
import { AuthError, isTestPersona, personaIdentity, safeNext } from '@forge/auth';
import { after } from 'next/server';
import type { NextRequest } from 'next/server';

import { isTrustedOrigin, testPersonas } from '../../../lib/auth/config';
import { jsonError, readBody, redirectTo, signInFailed } from '../../../lib/auth/http';
import { postAsUser } from '../../../lib/bff-forward';
import { isDemoMode } from '../../../lib/mode';
import { setSessionCookie } from '../../../lib/session';
import { sayHello } from '../callback/members-hello';

export const dynamic = 'force-dynamic';

/** `who` and a `next` path of up to 2048 characters, form-encoded. */
const MAX_BODY_BYTES = 8192;

export async function POST(request: NextRequest): Promise<Response> {
  if (!testPersonas() || isDemoMode()) return jsonError(404, 'not_found');
  if (!isTrustedOrigin(request.headers.get('origin'), request.nextUrl.origin)) {
    return jsonError(403, 'bad_origin');
  }
  const body = await readBody(request, MAX_BODY_BYTES);
  if (body === null) return jsonError(413, 'too_large');
  const form = new URLSearchParams(new TextDecoder().decode(body));
  const who = form.get('who');
  if (!isTestPersona(who)) return jsonError(400, 'invalid_request');
  const next = safeNext(form.get('next'));
  const persona = personaIdentity(who);

  try {
    await setSessionCookie(persona);
  } catch (error) {
    if (error instanceof AuthError) return signInFailed('unavailable');
    throw error;
  }
  after(async () => {
    const outcome = await sayHello({ sub: persona.sub, login: persona.login }, (path, member, timeoutMs) =>
      postAsUser(path, member, {}, timeoutMs),
    );
    if (!outcome.ok) console.warn(`members hello: ${outcome.code}`);
  });
  return redirectTo(next);
}
