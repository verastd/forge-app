import { afterEach, describe, expect, it, vi } from 'vitest';
import { creatorJob, creatorOrigin, creatorPrompt } from '../../lib/creator-connection';
import { GET } from './claude/[job]/authorize/route';
import { NextRequest } from 'next/server';

const gateway = 'https://connector.example';
const web = 'https://studio.example';
const job = 'a'.repeat(32);
const submission = 'b'.repeat(32);
const resource = gateway + '/creator/' + job + '/mcp';
afterEach(() => vi.unstubAllEnvs());

describe('a Claude connection to the selected Studio job', () => {
  it('accepts only the configured gateway and exact job resource', () => {
    vi.stubEnv('FORGE_STUDIO_CREATOR_ORIGIN', gateway);
    expect(creatorJob(resource)).toBe(job);
    for (const value of [resource + '?x=1', resource + '/more', resource.replace(gateway, gateway + '.other'), gateway + '/mcp'])
      expect(creatorJob(value)).toBeNull();
    vi.stubEnv('FORGE_STUDIO_CREATOR_ORIGIN', gateway + '/userinfo');
    expect(creatorOrigin()).toBeNull();
  });
  it('binds native consent to the registered browser origin and job even if the client omits resource', async () => {
    vi.stubEnv('FORGE_STUDIO_CREATOR_ORIGIN', gateway);
    vi.stubEnv('FORGE_PUBLIC_ORIGIN', web);
    const route = (query: string) => GET(new NextRequest(web + '/studio/claude/' + job + '/authorize?' + query),
      { params: Promise.resolve({ job }) });
    const res = await route('state=abc');
    const next = new URL(res.headers.get('location')!);
    expect(res.status).toBe(303);
    expect(next.origin + next.pathname).toBe(web + '/oauth/authorize');
    expect(next.searchParams.get('resource')).toBe(resource);
    expect(next.searchParams.get('state')).toBe('abc');
    expect((await route('resource=' + encodeURIComponent(gateway + '/mcp'))).status).toBe(400);
  });
  it('names the saved job and attempt and asks for the signed receipt and status link', () => {
    const prompt = creatorPrompt(job, submission);
    for (const item of [job, submission, 'signed manifest', 'signed receipt', 'private Studio status link'])
      expect(prompt).toContain(item);
  });
});
