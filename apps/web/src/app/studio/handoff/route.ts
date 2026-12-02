import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { loadFlags } from '@forge/flags';

import { readBody, redirectTo, jsonError } from '../../../lib/auth/http';
import { usableApiBase } from '../../../lib/auth/api-url';
import { handoffCookie } from '../../../lib/studio';

export async function POST(request: NextRequest): Promise<Response> {
  if (!(await loadFlags()).creator_studio) return jsonError(404, 'studio_disabled');
  const host = usableApiBase(process.env.FORGE_STUDIO_HOST_ORIGIN ?? '');
  if (!host || request.headers.get('origin') !== host) return jsonError(403, 'bad_origin');
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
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
