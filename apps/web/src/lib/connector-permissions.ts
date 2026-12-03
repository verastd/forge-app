/** Human-readable access shared by the consent screen and existing connections. */
const permissions: ReadonlyMap<string, { label: string; allows: readonly string[] }> = new Map([
  ['forge.tasks', {
    label: 'Contribute to FORGE tasks',
    allows: [
      'See FORGE tasks',
      'Claim and release tasks in your name',
      'Report progress',
      'Read your pull request’s check results',
      'Submit your pull request link',
    ],
  }],
  ['forge.creator.read', {
    label: 'Read Studio jobs on your property',
    allows: [
      'List Studio jobs for your verified property',
      'Read each job’s private brief and signed manifest, including its requirements',
    ],
  }],
  ['forge.creator.submit', {
    label: 'Read, edit or delete Studio draft files and submit for validation',
    allows: [
      'See file names, versions and submission status for an existing Studio job on your verified property',
      'Read the contents of individual private text source files in that job',
      'Write or replace text source files in that job',
      'Delete an individual draft file if it still matches the version the app checked',
      'Seal a version, send it to Forge for validation and read its submission receipt',
    ],
  }],
]);

export function scopesDescribed(scopes: readonly string[]): boolean {
  return scopes.length > 0 && scopes.every((scope) => permissions.has(scope));
}

export function allowedActions(scopes: readonly string[]): string[] {
  return Array.from(new Set(scopes)).flatMap((scope) => permissions.get(scope)?.allows ?? []);
}

export function connectionAccess(scopes: readonly string[] = ['forge.tasks']): string {
  const labels = scopes.map((scope) => permissions.get(scope)?.label ?? 'Unrecognized permission');
  return Array.from(new Set(labels)).join(' · ') || 'No permissions';
}
