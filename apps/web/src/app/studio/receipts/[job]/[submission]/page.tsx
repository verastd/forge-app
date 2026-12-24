import { loadFlags } from '@forge/flags';
import { notFound, redirect } from 'next/navigation';
import { getPublicSession } from '../../../../../lib/session';
import { Receipt } from './Receipt';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Private submission receipt · Forge', referrer: 'no-referrer' as const };

export default async function ReceiptPage({ params }: { params: Promise<{ job: string; submission: string }> }) {
  const { job, submission } = await params;
  if (!(await loadFlags()).creator_studio || ![job, submission].every(id => /^[a-f0-9]{32}$/.test(id))) notFound();
  const session = await getPublicSession();
  if (!session || session.demo) redirect('/signin?next=' + encodeURIComponent(`/studio/receipts/${job}/${submission}`));
  return <Receipt job={job} submission={submission} />;
}
