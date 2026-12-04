/** The public connector gateway is configured independently of the Studio browser and API. */
export function creatorOrigin(): string | null {
  const value = process.env.FORGE_STUDIO_CREATOR_ORIGIN;
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value ? value : null;
  } catch { return null; }
}

export function creatorJob(resource?: string): string | null {
  const origin = creatorOrigin();
  if (!origin || !resource?.startsWith(origin + '/')) return null;
  return /^\/creator\/([0-9a-f]{32})\/mcp$/.exec(resource.slice(origin.length))?.[1] ?? null;
}

export const claudeConnectors = 'https://claude.ai/customize/connectors';

export function claudeConnectUrl(origin: string, job: string, name = 'Forge Studio'): string {
  const url = new URL(claudeConnectors);
  url.searchParams.set('modal', 'add-custom-connector');
  url.searchParams.set('connectorName', name);
  url.searchParams.set('connectorUrl', `${origin}/creator/${job}/mcp`);
  return url.href;
}

export function claudeChatUrl(job: string, submission: string, editable: boolean, name = 'Forge Studio'): string {
  const request = editable
    ? 'Check that this is still the current attempt, then ask what I want to change.'
    : 'Show me the validation and placement status. If I ask for changes to a passing submission, start a private update from this version.';
  const url = new URL('https://claude.ai/new');
  url.searchParams.set('q', `Use my ${name} connector to open job ${job}, attempt ${submission}. Read its signed manifest and status. ${request}`);
  return url.href;
}
