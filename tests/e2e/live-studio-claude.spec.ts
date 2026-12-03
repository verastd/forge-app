import { expect, test, type Page } from '@playwright/test';
import { signInAs } from './helpers/session';

const job = 'a'.repeat(32);
const attempt = 'b'.repeat(32);
const endpoint = '/bff/studio/claude/' + job;
const grant = {
  id: 'grant00000000001',
  clientName: 'Claude',
  redirectHost: 'claude.ai',
  scopes: ['forge.creator.read', 'forge.creator.submit'],
  connectedAt: '2026-12-01T00:00:00Z',
};

async function openStudio(page: Page, baseURL: string, state: 'drafting' | 'preview_requested') {
  await signInAs(page.context(), baseURL, { sub: '5104001', login: 'studio-owner' });
  await page.route('**/bff/studio/jobs', route => route.fulfill({
    json: { propertyName: 'Test property', jobIds: [job] },
  }));
  await page.route('**/bff/studio/jobs/' + job, route => route.fulfill({ json: {
    job: { jobId: job, currentSubmissionId: attempt, manifestDigest: 'a'.repeat(64), state },
    signedManifest: { manifest: { brief: 'Test greeting', base: { revisionId: 'previous' } } },
    source: { 'greeting.txt': 'Hello' },
    inventory: { files: [{ path: 'greeting.txt', digest: 'b'.repeat(64) }] },
    inventoryDigest: 'c'.repeat(64),
    draftRevision: 2,
  } }));
  await page.goto('/studio');
}

for (const state of ['drafting', 'preview_requested'] as const) {
  test(`Claude connects directly to a ${state} project and opens the correct submission`, async ({ page, baseURL }) => {
    let connected = false;
    await page.route('**' + endpoint, route => route.fulfill({ json: { agents: connected ? [grant] : [] } }));
    await openStudio(page, baseURL!, state);

    const install = page.getByRole('link', { name: 'Connect to Claude', exact: true });
    const chat = page.getByRole('link', { name: 'Open in Claude', exact: true });
    await expect(install).toBeVisible();
    const url = new URL((await install.getAttribute('href'))!);
    expect(url.origin + url.pathname).toBe('https://claude.ai/customize/connectors');
    expect(url.searchParams.get('modal')).toBe('add-custom-connector');
    expect(url.searchParams.get('connectorName')).toBeTruthy();
    expect(url.searchParams.get('connectorUrl')).toBe(`https://connector.example/creator/${job}/mcp`);
    await expect(chat).toHaveCount(0);
    await expect(page.getByRole('button', { name: /copy/i })).toHaveCount(0);
    await expect(page.locator('textarea[readonly]')).toHaveCount(0);

    connected = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(chat).toBeVisible();
    const launch = new URL((await chat.getAttribute('href'))!);
    expect(launch.origin + launch.pathname).toBe('https://claude.ai/new');
    const prompt = launch.searchParams.get('q');
    expect(prompt).toContain(job);
    expect(prompt).toContain(attempt);
    expect(prompt).toContain(state === 'drafting' ? 'ask what I want to change' : 'If I ask for changes');
  });
}

test('a failed grant check removes the launch action, and revocation offers connection again', async ({ page, baseURL }) => {
  let connected = true;
  let serviceAvailable = true;
  await page.route('**' + endpoint + '?grant=' + grant.id, async route => {
    expect(route.request().method()).toBe('DELETE');
    connected = false;
    await route.fulfill({ json: { agents: [] } });
  });
  await page.route('**' + endpoint, route => serviceAvailable
    ? route.fulfill({ json: { agents: connected ? [grant] : [] } })
    : route.fulfill({ status: 503, json: { error: 'unavailable' } }));
  await openStudio(page, baseURL!, 'drafting');
  const chat = page.getByRole('link', { name: 'Open in Claude', exact: true });
  await expect(chat).toBeVisible();
  serviceAvailable = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(chat).toHaveCount(0);

  serviceAvailable = true;
  await page.getByRole('button', { name: 'Check connections' }).click();
  await expect(chat).toBeVisible();
  await page.getByText('Manage Claude access', { exact: true }).click();
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Connect to Claude', exact: true })).toBeVisible();
  await expect(chat).toHaveCount(0);
  expect(connected).toBe(false);
});
