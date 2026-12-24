// Offline byte-level interoperability check for the synthetic fixture.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const v = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url), 'utf8'));
const sha = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(
      (key) => JSON.stringify(key) + ':' + canonical(value[key]),
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

function inventory(texts) {
  return {
    type: 'forge.creator.inventory.v1',
    schemaVersion: '1.0',
    files: Object.keys(texts).sort().map((path) => {
      const bytes = Buffer.from(texts[path], 'utf8');
      return { path, bytes: bytes.length, digest: sha(bytes) };
    }),
  };
}

const key = createPublicKey({
  key: { kty: 'OKP', crv: 'Ed25519', x: v.publicKeyRawBase64url },
  format: 'jwk',
});
function validSignature(body, signature) {
  return verify(null, Buffer.from(canonical(body), 'utf8'), key, Buffer.from(signature, 'base64url'));
}

const { manifest, manifestDigest } = v.signedManifest;
const { receipt, receiptDigest } = v.signedReceipt;
const final = { ...v.baseText, ...v.writes };
for (const path of v.tombstones) delete final[path];

assert.equal(sha(canonical(inventory(v.baseText))), manifest.base.inventoryDigest);
assert.deepEqual(inventory(final), v.inventory);
assert.equal(sha(canonical(v.inventory)), v.finalize.expectedInventoryDigest);
assert.equal(sha(canonical(manifest)), manifestDigest);
assert.equal(sha(canonical(v.finalize)), v.finalizeRequestDigest);
assert.equal(sha(canonical(receipt.submission)), receipt.submissionDigest);
assert.equal(sha(canonical(receipt)), receiptDigest);
assert.equal(receipt.fileCount, v.inventory.files.length);
assert.equal(receipt.totalBytes, v.inventory.files.reduce((sum, file) => sum + file.bytes, 0));
assert.equal(receipt.submission.inventoryDigest, v.finalize.expectedInventoryDigest);
assert.equal(receipt.submission.manifestDigest, manifestDigest);
assert.equal(v.job.manifestDigest, manifestDigest);
assert.equal(v.finalize.manifestDigest, manifestDigest);
assert.equal(v.job.currentSubmissionId, v.finalize.submissionId);
assert.equal(receipt.submissionId, v.finalize.submissionId);
assert.equal(receipt.sealedDraftRevision, v.finalize.expectedDraftRevision);
assert.equal(receipt.submission.baseRevisionId, manifest.base.revisionId);
assert.equal(receipt.validationProfileDigest, manifest.validationProfile.digest);
assert.equal(receipt.propertyId, manifest.propertyId);
assert.equal(receipt.ownershipEpoch, manifest.ownershipEpoch);
for (const field of ['tenantId', 'projectId', 'jobId']) {
  assert.equal(receipt.submission[field], manifest[field]);
}
assert.ok(validSignature(manifest, v.signedManifest.signature));
assert.ok(validSignature(receipt, v.signedReceipt.signature));
assert.ok(!validSignature({ ...manifest, brief: 'Changed' }, v.signedManifest.signature));
assert.ok(!validSignature({ ...receipt, totalBytes: receipt.totalBytes + 1 }, v.signedReceipt.signature));
const lfOnly = { ...final, 'src/main.js': final['src/main.js'].replaceAll('\r\n', '\n') };
assert.notEqual(sha(canonical(inventory(lfOnly))), v.finalize.expectedInventoryDigest);
console.log('Verified synthetic source, inventory, manifest, request, submission, receipt and signature vectors.');
