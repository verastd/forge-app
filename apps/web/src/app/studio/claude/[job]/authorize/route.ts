import { type NextRequest, NextResponse } from 'next/server';
import { publicOrigin } from '../../../../../lib/auth/config';
import { creatorOrigin } from '../../../../../lib/creator-connection';

export async function GET(req: NextRequest, { params }: { params: Promise<{ job: string }> }) {
  const { job } = await params;
  const gateway = creatorOrigin();
  const web = publicOrigin();
  if (!gateway || !web || !/^[a-f0-9]{32}$/.test(job)) return new Response(null, { status: 404 });
  const resource = `${gateway}/creator/${job}/mcp`;
  const query = new URLSearchParams(req.nextUrl.search);
  if (query.getAll('resource').some(value => value !== resource)) return new Response(null, { status: 400 });
  query.set('resource', resource);
  return NextResponse.redirect(`${web}/oauth/authorize?${query}`, { status: 303, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}
