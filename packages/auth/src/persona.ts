/**
 * Test personas: made-up members a staging server can switch on
 * (FORGE_TEST_PERSONAS=1, on the web and the API alike) so people and agents
 * can rehearse the Propose floor (move, second, consent, the house's draft)
 * without anyone's real account. Off everywhere else: a server without the
 * setting refuses their sessions and assertions, whatever was sealed.
 *
 * A persona can never pass for a real member: its `sub` is
 * `persona:<name>`, its handle `t.<name>`, neither of which any GitHub,
 * Google or Discord identity can be. It is never a GitHub account (so it
 * can't claim, contribute or be an admin) and has no lobby member id.
 */
export const TEST_PERSONAS = ['ada', 'ben', 'cleo', 'dev'] as const;
export type TestPersona = (typeof TEST_PERSONAS)[number];

export const TEST_PERSONAS_ENV = 'FORGE_TEST_PERSONAS';

export function isTestPersona(value: unknown): value is TestPersona {
  return typeof value === 'string' && (TEST_PERSONAS as readonly string[]).includes(value);
}

export function isPersonaSub(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('persona:') && isTestPersona(value.slice('persona:'.length));
}

export function isPersonaLogin(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('t.') && isTestPersona(value.slice(2));
}

/** A persona's sub and handle as one pair: never mixed with another persona's. */
export function isPersonaPair(sub: unknown, login: unknown): boolean {
  return isPersonaSub(sub) && isPersonaLogin(login) && sub.slice('persona:'.length) === login.slice(2);
}

/** Whether `env` switches test personas on: exactly `1`. */
export function testPersonasOn(env: Record<string, string | undefined>): boolean {
  return env[TEST_PERSONAS_ENV] === '1';
}

/** The session identity a persona signs in with. */
export function personaIdentity(name: TestPersona): { sub: string; login: string; name: string; avatarUrl: null; demo: false } {
  return {
    sub: `persona:${name}`,
    login: `t.${name}`,
    name: `Test persona ${name.charAt(0).toUpperCase()}${name.slice(1)}`,
    avatarUrl: null,
    demo: false,
  };
}
