import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { handoffCookie, pilotParcelUrl } from '../../../lib/studio';
import { GET, POST } from './route';

const { flags, setCookie, session } = vi.hoisted(() => ({ flags: vi.fn(), setCookie: vi.fn(), session: vi.fn() }));
vi.mock('@forge/flags', () => ({ loadFlags: flags }));
vi.mock('next/headers', () => ({ cookies: async () => ({ set: setCookie }) }));
vi.mock('../../../lib/session', () => ({ getPublicSession: session }));

const host = 'https://host.example';
const code = 'test-code-0000000000000000';
const studio = 'https://studio.example';

function json(code: string, headers: Record<string, string> = {}) {
  const url = new URL('/studio/handoff', studio);
  return Object.assign(new Request(url, { method: 'POST', body: JSON.stringify({ code }), headers: {
    origin: studio, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-forge-studio-handoff': '1', ...headers,
  } }), { nextUrl: url }) as NextRequest;
}

function form(origin: string, body: string) {
  return new Request('https://studio.example/studio/handoff', {
    method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body,
  }) as NextRequest;
}

describe('Studio handoff', () => {
  beforeEach(() => {
    flags.mockResolvedValue({ creator_studio: true });
    session.mockResolvedValue({ demo: false });
    vi.stubEnv('FORGE_STUDIO_HOST_ORIGIN', host);
    vi.stubEnv('FORGE_PUBLIC_ORIGIN', studio);
    setCookie.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('recovers a GET via normal Studio sign-in without setting a grant', async () => {
    const response = await GET();
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/studio');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(setCookie).not.toHaveBeenCalled();
  });

  it('does not expose the recovery route when Studio is disabled', async () => {
    flags.mockResolvedValue({ creator_studio: false });
    expect((await GET()).status).toBe(404);
    expect((await POST(form(host, `code=${code}`))).status).toBe(404);
    expect(setCookie).not.toHaveBeenCalled();
  });

  it('stores only an exact-host form submission in the handoff cookie', async () => {
    expect((await POST(form('https://other.example', `code=${code}`))).status).toBe(403);
    expect((await POST(form(host, ''))).status).toBe(400);
    expect(setCookie).not.toHaveBeenCalled();
    const response = await POST(form(host, `code=${code}`));
    expect(response.headers.get('Location')).toBe('/studio');
    const cookie = handoffCookie();
    expect(setCookie).toHaveBeenCalledWith(cookie.name, code, cookie.options);
  });

  it('links the owner to the permitted parcel on the configured host', () => {
    expect(pilotParcelUrl()).toBe(`${host}/?forgeParcel=7247028`);
    for (const malformed of ['', 'http://host.example', `${host}/elsewhere`, `${host}/?next=elsewhere`]) {
      vi.stubEnv('FORGE_STUDIO_HOST_ORIGIN', malformed);
      expect(pilotParcelUrl()).toBeNull();
    }
  });

  it('saves a same-origin authenticated JSON grant without redeeming it or echoing it', async () => {
    const grant = 'a'.repeat(43);
    const response = await POST(json(grant));
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    const cookie = handoffCookie();
    expect(setCookie).toHaveBeenCalledWith(cookie.name, grant, cookie.options);
  });

  it('requires a strict Studio origin, same-origin fetch, custom header and real login for JSON', async () => {
    const grant = 'a'.repeat(43);
    expect((await POST(json(grant, { origin: host }))).status).toBe(403);
    expect((await POST(json(grant, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect((await POST(json(grant, { 'x-forge-studio-handoff': '' }))).status).toBe(403);
    expect((await POST(json('bad'))).status).toBe(400);
    session.mockResolvedValue({ demo: true });
    expect((await POST(json(grant))).status).toBe(401);
    session.mockResolvedValue(null);
    expect((await POST(json(grant))).status).toBe(401);
    expect(setCookie).not.toHaveBeenCalled();
  });
});
