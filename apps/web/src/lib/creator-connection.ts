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

export function creatorPrompt(job: string, submission: string): string {
  return `Use the Forge connector for Studio job ${job}, attempt ${submission}. Read its signed manifest and current status. Stop if the current attempt differs. Ask what I want to change in the greeting, then read the relevant files and edit that draft. Finalize the exact inventory and give me its signed receipt and private Studio status link. If validation fails, show the diagnostics and help me correct this attempt. I will review the preview in Studio.`;
}
