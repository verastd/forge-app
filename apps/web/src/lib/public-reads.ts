/**
 * Which of the API's public reads this origin answers itself
 * (`app/api/[...path]/route.ts`), and whether it may: pure, so the route's
 * unit tests check it directly.
 */

const SEGMENT = /^[a-z0-9_-]{1,64}$/;
const MAX_SEGMENTS = 3;
const ID = '[1-9][0-9]{0,8}';
const CURSOR = /^[0-9]{1,16}$/;

interface PublicRead {
  path: RegExp;
  /** The one query parameter this read takes, a numeric paging cursor. */
  cursor?: string;
}

/** The public reads the web app makes, and nothing else. */
export const PUBLIC_READS: readonly PublicRead[] = [
  { path: /^flags$/ },
  { path: /^health$/ },
  { path: /^proposals$/, cursor: 'decidedBefore' },
  { path: new RegExp(`^proposals/${ID}$`) },
  { path: new RegExp(`^proposals/${ID}/comments$`), cursor: 'before' },
  { path: /^bridge\/(?:tasks|rails)$/ },
  { path: new RegExp(`^bridge/(?:tasks|status|checks)/${ID}$`) },
];

function originOf(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/**
 * Whether this server may forward public reads: FORGE_API_URL is set, and it
 * is neither the origin the browser reads the API from nor this request's own.
 */
export function mirrorConfigured(env: Record<string, string | undefined>, requestOrigin: string): boolean {
  const api = originOf(env.FORGE_API_URL);
  if (api === null) return false;
  return api !== originOf(env.NEXT_PUBLIC_API_URL) && api !== requestOrigin;
}

/**
 * The upstream path and query for `segments` and `search`: `not_found` when
 * it isn't a listed read, `invalid_request` (as the API says it) when it is
 * one but the query isn't its one numeric cursor.
 */
export function upstreamFor(
  segments: readonly string[],
  search: URLSearchParams,
): { path: string } | { error: 'not_found' | 'invalid_request' } {
  if (segments.length === 0 || segments.length > MAX_SEGMENTS || !segments.every((s) => SEGMENT.test(s))) {
    return { error: 'not_found' };
  }
  const route = segments.join('/');
  const read = PUBLIC_READS.find((candidate) => candidate.path.test(route));
  if (read === undefined) return { error: 'not_found' };
  const keys = [...new Set(search.keys())];
  if (keys.length === 0) return { path: `/api/${route}` };
  if (read.cursor === undefined || keys.length !== 1 || keys[0] !== read.cursor) return { error: 'invalid_request' };
  const values = search.getAll(read.cursor);
  const value = values[0];
  if (values.length !== 1 || value === undefined || !CURSOR.test(value)) return { error: 'invalid_request' };
  return { path: `/api/${route}?${read.cursor}=${value}` };
}
