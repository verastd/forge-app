export class StudioError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}

export async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const result = await fetch('/bff/studio/' + path, {
    method, cache: 'no-store', credentials: 'same-origin', signal,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!result.ok) {
    const error = await result.json().catch(() => ({})) as { error?: string };
    throw new StudioError(error.error ?? 'unavailable', result.status);
  }
  return await result.json() as T;
}
