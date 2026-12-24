import { createHmac } from 'node:crypto';
import { mintApiAssertion, type ApiIdentity } from '@forge/auth';
import { apiAssertionSecret } from './auth/config';
import { creatorOrigin } from './creator-connection';

export async function creatorRequest(job: string, operation: string, identity: ApiIdentity, body: string) {
  const origin = creatorOrigin();
  const secret = apiAssertionSecret();
  if (!origin || !secret || !/^[0-9a-f]{32}$/.test(job)
      || !/^(?:check|approve|deny|grants|disconnect\/[a-zA-Z0-9_-]{1,80})$/.test(operation)) return null;
  const path = `/creator/${job}/consent/${operation}`;
  const scopedSecret = createHmac('sha256', secret).update(`studio-consent-v1\n${path}\n${body}`).digest('hex');
  const assertion = await mintApiAssertion(identity, scopedSecret);
  return fetch(origin + path, { method: 'POST', body, headers: {
    authorization: `Bearer ${assertion}`, 'content-type': 'application/json',
  }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
}
