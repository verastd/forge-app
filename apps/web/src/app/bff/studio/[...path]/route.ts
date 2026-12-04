import { cookies } from 'next/headers';
import { NextRequest } from 'next/server';
import { bffError, forward, isSameOrigin } from '../../../../lib/bff-forward';
import { handoffCookie } from '../../../../lib/studio';
import { handoffRecovery } from '../../../../lib/studio-errors';

type Context = { params: Promise<{ path: string[] }> };

async function handle(request: NextRequest, context: Context): Promise<Response> {
  const { path } = await context.params;
  const route = path.join('/');
  if (route === 'connect' && request.method === 'POST') {
    if (!isSameOrigin(request)) return bffError(403, 'bad_origin');
    const jar = await cookies();
    const cookie = handoffCookie();
    const code = jar.get(cookie.name)?.value;
    if (!code) return bffError(400, 'handoff_expired');
    const headers = new Headers(request.headers);
    headers.set('content-type', 'application/json');
    headers.delete('content-length');
    const exchange = new NextRequest(request.url, { method: 'POST', headers, body: JSON.stringify({ code }) });
    const response = await forward(exchange, { method: 'POST', identity: 'required', upstreamPath: '/api/studio/connect' });
    let clear = response.ok || response.status === 409;
    if (!clear && [400, 401, 403, 410].includes(response.status)) {
      const refusal = await response.clone().json().catch(() => null);
      clear = handoffRecovery(refusal?.error) !== null;
    }
    if (clear) jar.set(cookie.name, '', { ...cookie.options, maxAge: 0 });
    return response;
  }
  const method = request.method;
  const allowed = route === 'jobs' && (method === 'GET' || method === 'POST')
    || /^jobs\/[a-f0-9]{32}$/.test(route) && method === 'GET'
    || /^jobs\/[a-f0-9]{32}\/release-state$/.test(route) && method === 'GET'
    || /^jobs\/[a-f0-9]{32}\/file$/.test(route) && method === 'PUT'
    || /^jobs\/[a-f0-9]{32}\/(finalize|preview|revise|marketplace-draft)$/.test(route) && method === 'POST';
  if (!allowed || (method !== 'GET' && method !== 'PUT' && method !== 'POST')) return bffError(404, 'not_found');
  const submission = request.nextUrl.searchParams.get('submissionId');
  if (submission !== null && (method !== 'GET' || !/^jobs\/[a-f0-9]{32}$/.test(route) || !/^[a-f0-9]{32}$/.test(submission))) return bffError(400, 'invalid_submission');
  const query = submission === null ? '' : '?submissionId=' + submission;
  return forward(request, { method, upstreamPath: '/api/studio/' + route + query, identity: 'required', maxBodyBytes: 256 * 1024 });
}

export { handle as GET, handle as POST, handle as PUT };
