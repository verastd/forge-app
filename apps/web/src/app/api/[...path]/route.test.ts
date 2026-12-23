// The same-origin public reads (route.ts): a private-API deployment's flags,
// floor and board reads reach the API through this server, as nobody, and
// nothing else does.
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mirrorConfigured, upstreamFor } from '../../../lib/public-reads';
import { GET } from './route';

const ORIGIN = 'https://forge-staging.example.test';
const PRIVATE_API = 'http://127.0.0.1:8041';

function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  const url = new URL(path, ORIGIN);
  const segments = url.pathname.replace(/^\/api\//, '').split('/').map(decodeURIComponent);
  return GET(new NextRequest(url, { headers }), { params: Promise.resolve({ path: segments }) });
}

describe('upstreamFor', () => {
  it.each([
    ['flags', '', '/api/flags'],
    ['health', '', '/api/health'],
    ['proposals', '', '/api/proposals'],
    ['proposals', 'decidedBefore=1797987000', '/api/proposals?decidedBefore=1797987000'],
    ['proposals/12', '', '/api/proposals/12'],
    ['proposals/12/comments', 'before=40', '/api/proposals/12/comments?before=40'],
    ['bridge/tasks', '', '/api/bridge/tasks'],
    ['bridge/rails', '', '/api/bridge/rails'],
    ['bridge/tasks/7', '', '/api/bridge/tasks/7'],
    ['bridge/status/7', '', '/api/bridge/status/7'],
    ['bridge/checks/7', '', '/api/bridge/checks/7'],
  ])('passes %s?%s on as %s', (route, query, expected) => {
    expect(upstreamFor(route.split('/'), new URLSearchParams(query))).toEqual({ path: expected });
  });

  it.each([
    'proposals/me',
    'proposals/0',
    'proposals/12/vote',
    'proposals/12/admin/publish-task',
    'bridge/me/keys',
    'bridge/profile',
    'bridge/tasks/7/brief',
    'oauth/grants',
    'studio/jobs',
    'members',
    'flags/extra',
    '..',
    'Flags',
  ])('refuses %s as not_found', (route) => {
    expect(upstreamFor(route.split('/'), new URLSearchParams())).toEqual({ error: 'not_found' });
  });

  it('refuses no path and too many segments', () => {
    expect(upstreamFor([], new URLSearchParams())).toEqual({ error: 'not_found' });
    expect(upstreamFor(['bridge', 'tasks', '7', 'x'], new URLSearchParams())).toEqual({ error: 'not_found' });
  });

  it.each([
    ['flags', 'x=1'],
    ['proposals', 'decidedBefore=abc'],
    ['proposals', 'decidedBefore=1&decidedBefore=2'],
    ['proposals', 'decidedBefore=1&before=2'],
    ['proposals', 'before=2'],
    ['proposals/12/comments', 'before=-1'],
    ['proposals/12/comments', 'before=12345678901234567'],
  ])('refuses %s?%s as invalid_request', (route, query) => {
    expect(upstreamFor(route.split('/'), new URLSearchParams(query))).toEqual({ error: 'invalid_request' });
  });
});

describe('mirrorConfigured', () => {
  it('needs FORGE_API_URL', () => {
    expect(mirrorConfigured({ NEXT_PUBLIC_API_URL: ORIGIN }, ORIGIN)).toBe(false);
    expect(mirrorConfigured({ FORGE_API_URL: 'not a url' }, ORIGIN)).toBe(false);
  });

  it('never forwards to the origin the browser reads from, or to itself', () => {
    expect(mirrorConfigured({ FORGE_API_URL: ORIGIN, NEXT_PUBLIC_API_URL: ORIGIN }, 'http://10.0.1.1:8042')).toBe(false);
    expect(mirrorConfigured({ FORGE_API_URL: `${ORIGIN}/` }, ORIGIN)).toBe(false);
  });

  it('forwards to a separate private API', () => {
    expect(mirrorConfigured({ FORGE_API_URL: PRIVATE_API, NEXT_PUBLIC_API_URL: ORIGIN }, ORIGIN)).toBe(true);
  });
});

describe('GET', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubEnv('FORGE_API_URL', PRIVATE_API);
    vi.stubEnv('NEXT_PUBLIC_API_URL', ORIGIN);
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('answers the flags from the private API, as nobody', async () => {
    fetchMock.mockResolvedValue(Response.json({ proposals: true, github_signin: true }));
    const response = await get('/api/flags', { cookie: 'forge-session=abc', authorization: 'Bearer forged' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ proposals: true, github_signin: true });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`${PRIVATE_API}/api/flags`);
    expect(init?.method).toBe('GET');
    // Nothing of the browser's goes up: no cookie, no authorization of its own.
    expect(init?.headers).toEqual({ accept: 'application/json' });
  });

  it('passes the floor cursor on', async () => {
    fetchMock.mockResolvedValue(Response.json({ proposals: [], testTimers: false }));
    const response = await get('/api/proposals?decidedBefore=1797987000');
    expect(response.status).toBe(200);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${PRIVATE_API}/api/proposals?decidedBefore=1797987000`);
  });

  it('passes the API refusal through, so a switched-off floor reads as switched off', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'proposals-disabled' }, { status: 404 }));
    const response = await get('/api/proposals');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'proposals-disabled' });
  });

  it('is 404 for a path it does not mirror, without calling the API', async () => {
    const response = await get('/api/proposals/me');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is 400 for a listed read with a bad query, without calling the API', async () => {
    const response = await get('/api/proposals?decidedBefore=soon');
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is 503 not_configured without a separate FORGE_API_URL, so the flags fail closed', async () => {
    vi.stubEnv('FORGE_API_URL', '');
    const response = await get('/api/flags');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers /api/flags from this server's own flags with FORGE_WEB_FLAGS=1, without calling the API", async () => {
    vi.stubEnv('FORGE_WEB_FLAGS', '1');
    vi.stubEnv('FORGE_API_URL', '');
    vi.stubEnv('FORGE_FLAGS_JSON', JSON.stringify({ creator_studio: true, github_signin: true, proposals: false }));
    const response = await get('/api/flags');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const flags = (await response.json()) as Record<string, boolean>;
    expect(flags.github_signin).toBe(true);
    expect(flags.proposals).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails the flags closed with FORGE_WEB_FLAGS=1 when the flag config is broken', async () => {
    vi.stubEnv('FORGE_WEB_FLAGS', '1');
    vi.stubEnv('FORGE_FLAGS_JSON', '{not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const response = await get('/api/flags');
    const flags = (await response.json()) as Record<string, boolean>;
    expect(Object.values(flags).every((on) => on === false)).toBe(true);
    warn.mockRestore();
  });

  it('still forwards the other reads with FORGE_WEB_FLAGS=1', async () => {
    vi.stubEnv('FORGE_WEB_FLAGS', '1');
    fetchMock.mockResolvedValue(Response.json({ status: 'ok', version: '0.2.0' }));
    const response = await get('/api/health');
    expect(response.status).toBe(200);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${PRIVATE_API}/api/health`);
  });

  it('is 502 when the private API is down', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const response = await get('/api/flags');
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'service_unreachable' });
  });
});
