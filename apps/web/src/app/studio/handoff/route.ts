import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { loadFlags } from '@forge/flags';

import { readBody, redirectTo, jsonError } from '../../../lib/auth/http';
import { usableApiBase } from '../../../lib/auth/api-url';
import { isTrustedOrigin } from '../../../lib/auth/config';
import { getPublicSession } from '../../../lib/session';
import { handoffCookie } from '../../../lib/studio';

// Deployment protection may resume an interrupted navigation as a GET. Only
// the original host POST can supply a property grant. Let Studio resume an
// existing cookie/link or direct the owner back to the parcel for a new one.
export async function GET(): Promise<Response> {
  if (!(await loadFlags()).creator_studio) return jsonError(404, 'studio_disabled');
  const response = redirectTo('/studio');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}

export async function POST(request: NextRequest): Promise<Response> {
  if (!(await loadFlags()).creator_studio) return jsonError(404, 'studio_disabled');
  const type = request.headers.get('content-type')?.split(';')[0];
  if (type === 'application/json') {
    if (!isTrustedOrigin(request.headers.get('origin'), request.nextUrl.origin)
      || request.headers.get('sec-fetch-site') !== 'same-origin'
      || request.headers.get('x-forge-studio-handoff') !== '1') return jsonError(403, 'bad_origin');
    const session = await getPublicSession();
    if (!session || session.demo) return jsonError(401, 'sign_in_required');
    const raw = await readBody(request, 4096);
    if (raw === null) return jsonError(413, 'too_large');
    let code: unknown;
    try { code = JSON.parse(new TextDecoder().decode(raw))?.code; }
    catch { return jsonError(400, 'invalid_handoff'); }
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) return jsonError(400, 'invalid_handoff');
    const cookie = handoffCookie();
    (await cookies()).set(cookie.name, code, cookie.options);
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }
  const host = usableApiBase(process.env.FORGE_STUDIO_HOST_ORIGIN ?? '');
  if (!host || request.headers.get('origin') !== host) return jsonError(403, 'bad_origin');
  if (type !== 'application/x-www-form-urlencoded') {
    return jsonError(415, 'unsupported_media_type');
  }
  const raw = await readBody(request, 4096);
  if (raw === null) return jsonError(413, 'too_large');
  const codes = new URLSearchParams(new TextDecoder().decode(raw)).getAll('code');
  if (codes.length !== 1 || !/^[a-zA-Z0-9._~-]{16,2048}$/.test(codes[0] ?? '')) {
    return jsonError(400, 'invalid_handoff');
  }
  const cookie = handoffCookie();
  (await cookies()).set(cookie.name, codes[0]!, cookie.options);
  return redirectTo('/studio');
}
