import { expect, test } from '@playwright/test';
import { signInAs } from './helpers/session';

for (const [current, phase] of [[true, 'submitted'], [false, 'submitted'], [false, 'approved_private']] as const) {
  test(`a publisher can withdraw a quarantined ${current ? 'current' : 'archived'} ${phase} game from its receipt`, async ({ page, baseURL }) => {
    const job = 'a'.repeat(32), submission = 'b'.repeat(32), artifact = 'sha256:' + 'c'.repeat(64);
    const candidate = { draftId: '99b69066-75ad-42ca-a21e-b98011d3c65a', jobId: job, submissionId: submission,
      artifactDigest: artifact, projectId: 'project-1', resultDigest: 'sha256:' + 'd'.repeat(64) };
    await signInAs(page.context(), baseURL!, { sub: '5104001', login: 'studio-owner' });
    const path = '**/bff/studio/jobs/' + job;
    await page.route(path + '?submissionId=' + submission, route => route.fulfill({ json: {
      jobId: job, submissionId: submission, current, lookupMarketplaceDraft: !current,
      state: 'preview_requested', validation: { artifactDigest: artifact }, marketplaceReview: candidate,
    } }));
    await page.route(path + '/release-state', route => route.fulfill({ status: 409, json: {error:'release_blocked'} }));
    const actions: string[] = [];
    const revision = phase === 'approved_private' ? 3 : 1;
    const approval = { manifestDigest: 'sha256:' + 'e'.repeat(64), listingDigest: 'sha256:' + 'f'.repeat(64),
      claimReceiptId: '6bfb147a-629a-426d-8115-d42b35ae0331', publicationAuthorized: false };
    let withdrawn = false;
    await page.route(path + '/marketplace-draft', route => {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({draftId: candidate.draftId, submissionId: submission, artifactDigest: artifact});
      actions.push(body.action);
      if (body.action === 'withdraw_review') {
        expect(body.expectedRevision).toBe(revision);
        withdrawn = true;
      }
      return route.fulfill({json: {...candidate, revision: withdrawn ? revision + 1 : revision, status: withdrawn ? 'withdrawn' : phase,
        reason: null, receiptId: withdrawn ? 'withdrawal' : 'decision', nextActor: withdrawn || phase === 'approved_private' ? 'creator' : 'reviewer',
        ...(!withdrawn && phase === 'approved_private' ? {privateApproval: approval} : {})}});
    });
    await page.goto('/studio/receipts/' + job + '/' + submission);
    if (current) await expect(page.getByText('Playback is blocked for this version.')).toBeVisible();
    if (phase === 'approved_private') {
      await expect(page.getByText('Privately approved', {exact:true})).toBeVisible();
      await expect(page.getByText(/Publication requires separate authorization/)).toBeVisible();
      await page.getByText('Private approval evidence').click();
      for (const value of [approval.manifestDigest, approval.listingDigest, approval.claimReceiptId])
        await expect(page.getByText(value, {exact:true})).toBeVisible();
    }
    await page.getByRole('button', {name:'Withdraw from review'}).click();
    await expect(page.getByText('Withdrawn from review', {exact:true})).toBeVisible();
    await expect(page.getByText('Private approval evidence')).toHaveCount(0);
    await expect(page.getByRole('button', {name:'Submit for private review'})).toHaveCount(0);
    await expect(page.getByRole('button', {name:'Open private preview'})).toHaveCount(0);
    expect(actions[0]).toBe('review_status');
    expect(actions.at(-1)).toBe('review_status');
    expect(actions.filter(action => action !== 'review_status')).toEqual(['withdraw_review']);
  });
}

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
    expect(body.listing).toEqual({
      ...listing, assetUse: 'Original shapes', ownership: 'Test creator', license: 'Multyverz free pilot, play only',
    });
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
  const license = page.getByLabel('Distribution license');
  await expect(license).toHaveValue('Multyverz free pilot, play only');
  await expect(license).toHaveJSProperty('readOnly', true);
  await page.getByLabel('Assets used and where they came from').fill('Original shapes');
  await page.getByLabel('Who owns this game and its assets?').fill('Test creator');
  expect(writes).toBe(0);
  const save = page.getByRole('button', { name: 'Save private review draft' });
  await save.click();
  await expect(page.getByRole('region', { name: 'Marketplace review draft' }).getByRole('alert')).toContainText('unavailable');
  await save.click();
  await expect(page.getByRole('heading', { name: 'Saved private Marketplace draft' })).toBeVisible();
  await expect(license).toHaveValue('Multyverz free pilot, play only');
  await expect(save).toHaveCount(0);
});

test('the creator submits a saved version explicitly and tracks or withdraws it on its original receipt', async ({ page, baseURL }) => {
  const job = '1'.repeat(32), submission = '2'.repeat(32), artifact = 'sha256:' + 'a'.repeat(64);
  await signInAs(page.context(), baseURL!, { sub: '5104001', login: 'studio-owner' });
  const path = '**/bff/studio/jobs/' + job;
  let archived = false;
  const candidate = { projectId: 'project-1', jobId: job, submissionId: submission, artifactDigest: artifact,
    draftId:'99b69066-75ad-42ca-a21e-b98011d3c65a', resultDigest: 'sha256:' + 'd'.repeat(64) };
  const saved = { ...candidate, state:'private_draft', reviewEnabled:true, acceptance:[], checks:{gameBuild:'passed'},
    capabilities:[], assetRights:{sourcePin:{digest:artifact},authorFields:{starterSource:[],externalAssets:[]}},
    listing:{ title:'Signal Run', summary:'Route the signals', version:'0.1.0', assetUse:'Original', ownership:'Creator',
      license:'Private pilot', audience:'private_review', price:'free', additionalCost:'none', dataAccess:'none' } };
  await page.route(path + '?submissionId=' + submission, route => route.fulfill({ json: {
    jobId:job, submissionId:submission, current:!archived, lookupMarketplaceDraft:archived, state:'preview_requested',
    validation:{artifactDigest:artifact},
  } }));
  await page.route(path + '/release-state', route => route.fulfill({ json: {
    state:'played', submissionId:submission, artifactDigest:artifact, revision:4, receiptId:null, marketplaceDraftAvailable:true,
  } }));
  type Receipt = typeof candidate & { status:string; revision:number; reason:string|null; receiptId:string|null; nextActor:string };
  let receipt:Receipt = { ...candidate, status:'private_draft', revision:0, reason:null, receiptId:null, nextActor:'creator' };
  let key = '', writes = 0;
  await page.route(path + '/marketplace-draft', async route => {
    const body = route.request().postDataJSON();
    expect(body.submissionId).toBe(submission);
    expect(body.artifactDigest).toBe(artifact);
    if (body.action === 'prepare' || body.action === 'lookup_saved') return route.fulfill({json:saved});
    expect(body.draftId).toBe(candidate.draftId);
    if (body.action === 'review_status') return route.fulfill({json:receipt});
    ++writes;
    if (body.action === 'submit_review') {
      expect(body.expectedRevision).toBe(0);
      const ack = { ...receipt, status:'submitted', revision:1, receiptId:'review-1', nextActor:'reviewer' };
      if (!key) {
        key=body.requestId;
        return route.fulfill({status:503,json:{error:'unavailable'}});
      }
      expect(body.requestId).toBe(key);
      receipt = { ...ack, status:'in_review', revision:2, receiptId:'review-2' };
      return route.fulfill({json:ack}); // Replay returns original receipt. The reviewer has since claimed it.
    }
    expect(body.action).toBe('withdraw_review');
    expect(body.expectedRevision).toBe(3);
    receipt = { ...receipt, status:'withdrawn', revision:4, reason:null, receiptId:'review-4', nextActor:'creator' };
    return route.fulfill({json:receipt});
  });
  await page.goto('/studio/receipts/' + job + '/' + submission);
  await page.getByRole('button',{name:'Prepare a private Marketplace draft'}).click();
  const review=page.getByRole('region',{name:'Private review',exact:true});
  await expect(review.getByText('Saved privately')).toBeVisible();
  expect(writes).toBe(0);
  const submit=review.getByRole('button',{name:'Submit for private review'});
  await submit.click();
  await expect(review.getByRole('alert')).toBeVisible();
  await submit.click();
  await expect(review.getByText('In review',{exact:true})).toBeVisible();
  receipt={...receipt,status:'changes_requested',revision:3,reason:'Increase text contrast.',receiptId:'review-3',nextActor:'creator'};
  archived=true;
  await page.reload();
  await page.getByRole('button',{name:'Check for a saved Marketplace draft'}).click();
  await expect(review.getByText('Changes requested',{exact:true})).toBeVisible();
  await expect(review.getByText(/Increase text contrast/)).toBeVisible();
  await review.getByRole('button',{name:'Withdraw from review'}).click();
  await expect(review.getByText('Withdrawn from review',{exact:true})).toBeVisible();
  await expect(submit).toHaveCount(0);
  expect(writes).toBe(3);
});

test('the creator reviews public terms and explicitly signs once on the approved receipt', async ({ page, baseURL }) => {
  const job = '4'.repeat(32), submission = '5'.repeat(32), sha = 'sha256:' + '7'.repeat(64);
  const candidate = { draftId: 'ae50d21b-af6a-4174-9e0d-b899e7c2272c', projectId: 'project',
    jobId: job, submissionId: submission, artifactDigest: sha, resultDigest: sha };
  const approvalReceiptId = '2537e080-a264-4b7f-a502-ed15fac8d945';
  await signInAs(page.context(), baseURL!, { sub: '5104001', login: 'studio-owner' });
  const path = '**/bff/studio/jobs/' + job;
  await page.route(path + '?submissionId=' + submission, route => route.fulfill({json: {
    jobId:job, submissionId:submission, current:true, state:'preview_requested',
    validation:{artifactDigest:sha}, marketplaceReview:candidate,
  }}));
  await page.route(path + '/release-state', route => route.fulfill({json: {
    state:'played', submissionId:submission, artifactDigest:sha, marketplaceDraftAvailable:true, revision:1,
  }}));
  const terms = { title:'Signal Run', summary:'Play a round', version:'0.1.0', license:'Example license',
    audience:'public', price:'free', additionalCost:'none', dataAccess:'none', assetUse:'Original shapes', ownership:'QA creator' };
  const offer = {scope:{...candidate, approvalReceiptId, revision:3, audience:terms.audience,
    publicListing:terms, publicListingDigest:sha, releaseManifestDigest:sha, publicMediaDigests:[],
    declaredBehavior:{behavior:terms.summary,capabilities:[]}}, scopeDigest:sha};
  let receipt: object | null = null;
  const actions: string[] = [];
  await page.route(path + '/marketplace-draft', route => {
    const body = route.request().postDataJSON();
    actions.push(body.action);
    if (body.action === 'review_status') return route.fulfill({json:{...candidate,status:'approved_private',revision:3,
      receiptId:approvalReceiptId,reason:null,nextActor:'creator',distributionAvailable:true,
      privateApproval:{publicationAuthorized:false,manifestDigest:sha,listingDigest:sha,claimReceiptId:'claim'}}});
    expect(body).toMatchObject({draftId:candidate.draftId,submissionId:submission,artifactDigest:sha,approvalReceiptId,expectedRevision:3});
    if (body.action === 'authorize_free_distribution') {
      expect(body.expectedScopeDigest).toBe(sha);
      expect(body.requestId).toMatch(/^[a-f0-9-]{36}$/);
      receipt={consent:{decision:'authorize_free_distribution',scopeDigest:sha,publicationAuthorized:false},consentDigest:sha,signature:'test'};
    } else expect(body.action).toBe('distribution_status');
    return route.fulfill({json:{...offer,consentReceipt:receipt}});
  });
  await page.goto('/studio/receipts/' + job + '/' + submission);
  await page.getByRole('button',{name:'Review free distribution terms'}).click();
  const region=page.getByRole('region',{name:'Free Marketplace distribution'});
  await expect(region.getByText('Example license')).toBeVisible();
  await expect(region.getByText('QA creator')).toBeVisible();
  await expect(region.getByText(/eligible Multyverz property owners/)).toBeVisible();
  expect(actions.filter(action => action !== 'review_status')).toEqual(['distribution_status']);
  await region.getByRole('button',{name:'Authorize free distribution of this version'}).click();
  await expect(region.getByRole('link',{name:'Download signed consent receipt'})).toBeVisible();
  await page.reload();
  await page.getByRole('button',{name:'Review free distribution terms'}).click();
  await expect(region.getByRole('status')).toContainText('You authorized free distribution');
  await expect(region.getByRole('button',{name:'Authorize free distribution of this version'})).toHaveCount(0);
  expect(actions.filter(x=>x==='authorize_free_distribution')).toHaveLength(1);
});
