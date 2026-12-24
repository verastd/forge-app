import { type NextRequest } from 'next/server';
import { isSameOrigin, bffError } from '../../../../../lib/bff-forward';
import { creatorRequest } from '../../../../../lib/creator-consent';
import { sessionKeys } from '../../../../../lib/auth/config';
import { getSession } from '../../../../../lib/session';

type Context = { params: Promise<{ job: string }> };
async function handle(req: NextRequest, { params }: Context) {
  if (req.method === 'DELETE' && !isSameOrigin(req)) return bffError(403, 'bad_origin');
  const { job } = await params;
  const grant = req.nextUrl.searchParams.get('grant');
  if (!/^[0-9a-f]{32}$/.test(job) || (req.method === 'DELETE' && !/^[A-Za-z0-9_-]{1,80}$/.test(grant ?? ''))) return bffError(404, 'not_found');
  const session = await getSession();
  if (sessionKeys()?.practiceOnly || !session || session.demo) return bffError(401, 'unauthenticated');
  try {
    const result = await creatorRequest(job, req.method === 'DELETE' ? 'disconnect/' + grant : 'grants', session, '{}');
    if (result?.ok) return Response.json(await result.json(), { headers: { 'cache-control': 'private, no-store' } });
  } catch { /* Connection timed out or the creator service is offline. */ }
  return bffError(503, 'unavailable');
}
export { handle as GET, handle as DELETE };
