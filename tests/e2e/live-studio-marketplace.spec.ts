import { expect, test } from '@playwright/test';
import { signInAs } from './helpers/session';

test('the played receipt opens a prefill and saves only on the creator’s explicit action', async ({ page, baseURL }) => {
  const job = 'a'.repeat(32), submission = 'b'.repeat(32), artifact = 'sha256:' + 'c'.repeat(64);
  await signInAs(page.context(), baseURL!, { sub: '5104001', login: 'studio-owner' });
  const path = '**/bff/studio/jobs/' + job;
  await page.route(path + '?submissionId=' + submission, route => route.fulfill({ json: {
    jobId: job, submissionId: submission, current: true, state: 'preview_requested',
    validation: { artifactDigest: artifact },
  } }));
  let played = false;
  await page.route(path + '/release-state', route => route.fulfill({ json: {
    state: played ? 'played' : 'unplayed', submissionId: submission, artifactDigest: artifact,
    revision: 0, receiptId: null, marketplaceDraftAvailable: played,
  } }));
  const evidence = { projectId: 'project-1', jobId: job, submissionId: submission,
    artifactDigest: artifact, resultDigest: 'sha256:' + 'd'.repeat(64), capabilities: [],
    acceptance: ['Play a round'], checks: { gameBuild: 'passed', hostPreview: 'pending' },
    assetRights: { sourcePin: { digest: artifact }, authorFields: { starterSource: [], externalAssets: [] } } };
  const listing = { title: 'Signal Run', summary: 'Play a round', version: '0.1.0', audience: 'private_review',
    price: 'free', additionalCost: 'none', dataAccess: 'none', assetUse: '', ownership: '', license: '' };
  let writes = 0;
  let key = '';
  await page.route(path + '/marketplace-draft', async route => {
    const body = route.request().postDataJSON();
    expect(body.submissionId).toBe(submission);
    expect(body.artifactDigest).toBe(artifact);
    if (body.action === 'prepare') return route.fulfill({ json: { ...evidence, listing, state: 'prefill' } });
    expect(body.action).toBe('create');
    expect(body.listing).toEqual({ ...listing, assetUse: 'Original shapes', ownership: 'Test creator', license: 'Test license' });
    if (++writes === 1) {
      key = body.requestId;
      return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    }
    expect(body.requestId).toBe(key);
    return route.fulfill({ json: { ...evidence, state: 'private_draft', draftId: 'saved-draft', listing: body.listing } });
  });
  await page.goto('/studio/receipts/' + job + '/' + submission);
  const prepare = page.getByRole('button', { name: 'Prepare a private Marketplace draft' });
  await expect(page.getByText('Ready to try privately')).toBeVisible();
  await expect(prepare).toHaveCount(0);
  played = true;
  await page.reload();
  await prepare.click();
  await expect(page.getByLabel('Listing title')).toHaveValue('Signal Run');
  await expect(page.getByLabel('Distribution license')).toHaveValue('');
  await page.getByLabel('Assets used and where they came from').fill('Original shapes');
  await page.getByLabel('Who owns this game and its assets?').fill('Test creator');
  await page.getByLabel('Distribution license').fill('Test license');
  expect(writes).toBe(0);
  const save = page.getByRole('button', { name: 'Save private review draft' });
  await save.click();
  await expect(page.getByRole('region', { name: 'Marketplace review draft' }).getByRole('alert')).toContainText('unavailable');
  await save.click();
  await expect(page.getByRole('heading', { name: 'Saved private Marketplace draft' })).toBeVisible();
  await expect(save).toHaveCount(0);
});
