import { loadFlags } from '@forge/flags';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

import { getPublicSession } from '../../lib/session';
import { handoffCookie, pilotParcelUrl } from '../../lib/studio';
import { creatorOrigin } from '../../lib/creator-connection';
import { Studio } from './Studio';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Private Creator Studio · Forge', referrer: 'no-referrer' as const };

export default async function StudioPage() {
  if (!(await loadFlags()).creator_studio) notFound();
  const session = await getPublicSession();
  if (!session) redirect('/signin?next=%2Fstudio');
  if (session.demo) return <main><h1>Private Creator Studio</h1><p>Sign in with your own Forge account to connect your property.</p></main>;
  return <Studio connectorOrigin={creatorOrigin()} login={session.login} handoff={(await cookies()).has(handoffCookie().name)} parcelUrl={pilotParcelUrl()} />;
}
