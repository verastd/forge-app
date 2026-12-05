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

test('an owner can create a second project with the advertised pins and open that job in Claude', async ({ page, baseURL }) => {
  await signInAs(page.context(), baseURL!, { sub: '5104001', login: 'studio-owner' });
  const game = 'c'.repeat(32);
  const gameAttempt = 'd'.repeat(32);
  const pin = { id: 'test', revisionId: 'v1', digest: 'sha256:' + 'a'.repeat(64) };
  const pins = { template: { ...pin, id: 'template' }, validationProfile: pin };
  const projects = [{ jobId: job, projectType: 'greeting', label: 'Parcel greeting' }];
  let created = false;
  await page.route('**/bff/studio/jobs', async route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ brief: 'Route signals', projectType: 'signal-run', expectedPins: pins });
      created = true;
      projects.push({ jobId: game, projectType: 'signal-run', label: 'Signal Run' });
      return route.fulfill({ json: { jobId: game } });
    }
    return route.fulfill({ json: { propertyName: 'Test property', projects,
      jobIds: projects.map(p => p.jobId), projectTypes: created ? [] : [{ id: 'signal-run', label: 'Signal Run', pins }] } });
  });
  for (const [id, name, submission, path] of [
    [job, 'Earlier greeting', attempt, 'src/main.js'],
    [game, 'Route signals', gameAttempt, 'src/game.json'],
  ] as const) {
    await page.route('**/bff/studio/jobs/' + id, route => route.fulfill({ json: {
      job: { jobId: id, currentSubmissionId: submission, state: 'drafting' },
      projectType: id === game ? 'signal-run' : 'greeting',
      signedManifest: { manifest: { brief: name } }, source: { [path]: '{}' },
      inventory: { files: [{ path, digest: pin.digest }] },
    } }));
    await page.route('**/bff/studio/claude/' + id, route => route.fulfill({ json: { agents: [grant] } }));
  }
  await page.goto('/studio');
  const picker = page.getByLabel('Private project', { exact: true });
  await picker.selectOption('');
  await expect(page.getByLabel('Project type')).toHaveValue('signal-run');
  await page.getByLabel('What should your project do?').fill('Route signals');
  await page.getByRole('button', { name: 'Create private project' }).click();
  await expect(page.getByLabel('Project file')).toHaveValue('src/game.json');
  await page.reload();
  await expect(picker).toHaveValue(game);
  const chat = page.getByRole('link', { name: 'Open in Claude' });
  const prompt = new URL((await chat.getAttribute('href'))!).searchParams.get('q');
  expect(prompt).toContain(game);
  expect(prompt).toContain(gameAttempt);
  expect(prompt).toContain('Forge Studio Signal Run');
  await picker.selectOption(job);
  await expect(page.getByRole('heading', { name: 'Earlier greeting' })).toBeVisible();
  await expect(page.getByLabel('Project file')).toHaveValue('src/main.js');

  await page.evaluate(id => { window.location.hash = 'project=' + id; }, game);
  await expect(picker).toHaveValue(game);
  await expect(page.getByLabel('Project file')).toHaveValue('src/game.json');
  await page.getByLabel('Source text').fill('Unsaved game text');
  await page.evaluate(id => { window.location.hash = 'project=' + id; }, job);
  await expect(picker).toHaveValue(game);
  await expect(page.getByLabel('Source text')).toHaveValue('Unsaved game text');
});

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
