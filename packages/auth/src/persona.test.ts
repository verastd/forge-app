import { describe, expect, it } from 'vitest';

import {
  acceptSession,
  AuthError,
  isGitHubSession,
  isPersonaLogin,
  isPersonaPair,
  isPersonaSub,
  isTestPersona,
  memberId,
  mintApiAssertion,
  openSession,
  personaIdentity,
  resolveSessionKeys,
  sealSession,
  sessionAllowed,
  TEST_PERSONAS,
  testPersonasOn,
} from './index.js';
import type { SessionKeys } from './index.js';

const NOW = 1_800_000_000;
const SECRET = 'current-session-secret-0123456789abcdef';
const keys = resolveSessionKeys({ secret: SECRET, previous: undefined, development: false }) as SessionKeys;
const practice = resolveSessionKeys({ secret: undefined, previous: undefined, development: true }) as SessionKeys;

describe('test personas', () => {
  it('are a fixed list, recognised only as a matching pair', () => {
    expect(TEST_PERSONAS).toEqual(['ada', 'ben', 'cleo', 'dev']);
    expect(isTestPersona('ada')).toBe(true);
    expect(isTestPersona('eve')).toBe(false);
    expect(isTestPersona(3)).toBe(false);
    expect(isPersonaSub('persona:ada')).toBe(true);
    expect(isPersonaSub('persona:eve')).toBe(false);
    expect(isPersonaSub('ada')).toBe(false);
    expect(isPersonaLogin('t.ben')).toBe(true);
    expect(isPersonaLogin('ben')).toBe(false);
    expect(isPersonaPair('persona:ada', 't.ada')).toBe(true);
    expect(isPersonaPair('persona:ada', 't.ben')).toBe(false);
    expect(isPersonaPair('583231', 't.ada')).toBe(false);
  });

  it('switch on only with exactly 1', () => {
    expect(testPersonasOn({ FORGE_TEST_PERSONAS: '1' })).toBe(true);
    expect(testPersonasOn({ FORGE_TEST_PERSONAS: 'true' })).toBe(false);
    expect(testPersonasOn({})).toBe(false);
  });

  it('name each persona plainly', () => {
    expect(personaIdentity('cleo')).toEqual({
      sub: 'persona:cleo',
      login: 't.cleo',
      name: 'Test persona Cleo',
      avatarUrl: null,
      demo: false,
    });
  });

  it('seal and open, with no member id, and are no GitHub session', async () => {
    const token = await sealSession(personaIdentity('ada'), SECRET, { now: NOW });
    const session = await openSession(token, [SECRET], { now: NOW + 60 });
    expect(session).toMatchObject({ sub: 'persona:ada', login: 't.ada' });
    expect(memberId(session!)).toBeNull();
    expect(isGitHubSession(session!)).toBe(false);
  });

  it('count as signed in only where personas are on, and never under public keys', async () => {
    const token = await sealSession(personaIdentity('ada'), SECRET, { now: NOW });
    expect(await acceptSession(token, keys, { demoBuild: false, now: NOW + 1 })).toBeNull();
    expect(await acceptSession(token, keys, { demoBuild: false, personas: false, now: NOW + 1 })).toBeNull();
    expect(await acceptSession(token, keys, { demoBuild: false, personas: true, now: NOW + 1 })).toMatchObject({
      sub: 'persona:ada',
    });
    expect(sessionAllowed(personaIdentity('ada'), practice, { demoBuild: false, personas: true })).toBe(false);
    expect(sessionAllowed({ sub: '583231', demo: false }, keys, { demoBuild: false })).toBe(true);
  });

  it('never mix with another kind of identity', async () => {
    await expect(sealSession({ ...personaIdentity('ada'), login: 't.ben' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
    await expect(sealSession({ ...personaIdentity('ada'), demo: true }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
    await expect(sealSession({ ...personaIdentity('ada'), login: 'octocat' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
  });

  it('can call the API, whose own switch decides', async () => {
    await expect(mintApiAssertion({ sub: 'persona:ben', login: 't.ben' }, SECRET, { now: NOW })).resolves.toMatch(/^ey/);
    await expect(mintApiAssertion({ sub: 'persona:ben', login: 't.ada' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
  });
});
