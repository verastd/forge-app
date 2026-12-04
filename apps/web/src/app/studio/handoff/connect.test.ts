import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '../../bff/studio/[...path]/route';
import { handoffRecovery } from '../../../lib/studio-errors';

const { set, forward } = vi.hoisted(() => ({ set: vi.fn(), forward: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'fixture-grant' }), set }) }));
vi.mock('../../../lib/bff-forward', () => ({ forward, isSameOrigin: () => true,
  bffError: (status: number, error: string) => Response.json({ error }, { status }) }));

function connect() {
  return POST(new NextRequest('https://studio.example/bff/studio/connect', { method: 'POST' }),
    { params: Promise.resolve({ path: ['connect'] }) });
}

describe('explicit property consent', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each([
    [403, 'attestation_required', 'parcel'], [403, 'not_invited', 'parcel'],
    [401, 'host_sign_in_required', 'parcel'], [403, 'entitlement_revoked', 'parcel'],
    [403, 'banned', 'stop'], [403, 'already_linked', 'stop'],
    [410, 'handoff_unusable', 'connect'], [409, 'handoff_used', 'connect'],
  ] as const)('clears rejected consent and selects the right action for %s %s', async (status, error, action) => {
    forward.mockResolvedValueOnce(Response.json({ error }, { status }));
    const response = await connect();
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
    expect(set).toHaveBeenCalledWith(expect.any(String), '', expect.objectContaining({ maxAge: 0 }));
    expect(handoffRecovery(error)).toBe(action);
  });

  it('preserves the grant across a transient callback failure and clears it on success', async () => {
    forward.mockResolvedValueOnce(Response.json({ error: 'integration_unavailable' }, { status: 503 }));
    expect((await connect()).status).toBe(503);
    expect(set).not.toHaveBeenCalled();
    forward.mockResolvedValueOnce(Response.json({ connected: true }));
    expect((await connect()).ok).toBe(true);
    expect(set).toHaveBeenCalledOnce();
  });

  it('forwards only the authenticated read of a release and refuses owner mutations in Studio', async () => {
    const id = 'a'.repeat(32);
    const ctx = (action: string) => ({ params: Promise.resolve({ path: ['jobs', id, action] }) });
    const request = (action: string, method: string) => new NextRequest(`https://studio.example/bff/studio/jobs/${id}/${action}`, { method });
    forward.mockResolvedValueOnce(Response.json({ state: 'unplayed' }));
    const response = await GET(request('release-state', 'GET'), ctx('release-state'));
    expect(response.status).toBe(200);
    expect(forward).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      method: 'GET', identity: 'required', upstreamPath: `/api/studio/jobs/${id}/release-state`,
    }));
    for (const action of ['release-state', 'approve', 'activate', 'rollback']) {
      expect((await POST(request(action, 'POST'), ctx(action))).status).toBe(404);
    }
    expect(forward).toHaveBeenCalledOnce();
  });

  it('forwards the private draft action only as an authenticated Studio request', async () => {
    const id = 'a'.repeat(32);
    const path = ['jobs', id, 'marketplace-draft'];
    const ctx = { params: Promise.resolve({ path }) };
    const url = 'https://studio.example/bff/studio/' + path.join('/');
    expect((await GET(new NextRequest(url), ctx)).status).toBe(404);
    forward.mockResolvedValueOnce(Response.json({ state: 'prefill' }));
    expect((await POST(new NextRequest(url, { method: 'POST' }), ctx)).ok).toBe(true);
    expect(forward).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      identity: 'required', method: 'POST', upstreamPath: '/api/studio/' + path.join('/'),
    }));
  });
});
