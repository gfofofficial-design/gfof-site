import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';
import {handleLiveTrial} from '../netlify/functions/meme-command-as-live-trial.mjs';
import {runReplicateTrial} from '../netlify/lib/creator-replicate-trial.mjs';
import {LIVE_REVIEW_CONCEPT, LIVE_REVIEW_MODEL, LIVE_REVIEW_PROMPT, LIVE_REVIEW_SITE} from '../workers/creator-budget-review/as-live-trial-scope.mjs';

const deploy = 'e'.repeat(24);
const commit = 'b'.repeat(40);
const paymentProof = 'a'.repeat(64);
const owner = 'fictional-reviewer';
const origin = `https://${deploy}--gfof.netlify.app`;
const startsAt = Date.parse('2026-11-29T18:00:00Z');
const minute = 60_000;
const sha = value => createHash('sha256').update(value).digest('hex');
const png = await sharp({create: {width: 1024, height: 1024, channels: 3, background: '#174873'}}).png().toBuffer();
const predictionId = 'testfictionalprediction001';
const delivery = 'https://demo.replicate.delivery/fixture.png';
const generateEndpoint = `https://api.replicate.com/v1/models/${LIVE_REVIEW_MODEL}/predictions`;
const inspectEndpoint = `https://api.replicate.com/v1/predictions/${predictionId}`;
const moderateEndpoint = 'https://api.openai.com/v1/moderations';
const replica = 'r8_' + 'x'.repeat(37);
const moderator = 'sk-proj-fictional-moderation-binding';

function providerFixture({pending = false, blocked = false, prediction = {}, host = delivery, failed = false} = {}) {
  const calls = [];
  const completed = {model: LIVE_REVIEW_MODEL, id: predictionId, status: 'succeeded', version: 'hidden',
    metrics: {model_variant: 'low', image_output_count: 1}, output: [host], ...prediction};
  return {calls, async fetcher(url, options) {
    const normalized = new Headers(options.headers);
    calls.push(url);
    assert.equal(options.redirect, 'error');
    if (url === moderateEndpoint) {
      assert.equal(normalized.get('authorization'), `Bearer ${moderator}`);
      const input = JSON.parse(options.body).input;
      if (typeof input === 'string') assert.equal(input, LIVE_REVIEW_PROMPT);
      else assert.match(input[0].image_url.url, /^data:image\/png;base64,/);
      return Response.json({model: 'omni-moderation-2024-09-26', results: [{flagged: blocked}]});
    }
    if (url === generateEndpoint) {
      assert.equal(options.method, 'POST');
      assert.equal(normalized.get('authorization'), `Bearer ${replica}`);
      assert.equal(normalized.get('cancel-after'), '32s');
      assert.equal(normalized.get('prefer'), 'wait=28');
      assert.deepEqual(JSON.parse(options.body), {input: {prompt: LIVE_REVIEW_PROMPT, aspect_ratio: '1024x1024',
        quality: 'low', number_of_images: 1, output_format: 'png', background: 'opaque', moderation: 'auto'}});
      if (failed) throw Error('fixture transport failed');
      return Response.json(pending ? {...completed, status: 'processing', output: null} : completed);
    }
    if (url === inspectEndpoint) {
      assert.equal(options.method, 'GET');
      assert.equal(normalized.get('authorization'), `Bearer ${replica}`);
      return Response.json(completed);
    }
    assert.equal(url, delivery);
    assert.equal(options.method, 'GET');
    assert.equal(normalized.get('authorization'), null);
    return new Response(png, {headers: {'Content-Type': 'image/png'}});
  }};
}

function session(id = owner, deployId = deploy) {
  const cookies = new Map();
  return {user: {id, expiresAt: startsAt + 31 * minute}, site: {id: LIVE_REVIEW_SITE},
    deploy: {id: deployId, context: 'deploy-preview', published: false},
    cookies: {get: name => cookies.get(name), set: input => {
      assert.equal(input.name, '__Host-as-live-review');
      assert.equal(input.secure, true);
      assert.equal(input.httpOnly, true);
      assert.equal(input.sameSite, 'strict');
      assert.equal(input.path, '/');
      cookies.set(input.name, input.value);
    }},
  };
}

function fixture({policy = {}, provider = {}, missingApproval = false, omitCredentials = false, swapCredentials = false, failFirstClosure = false} = {}) {
  let current;
  let now = startsAt + 20 * minute;
  let accesses = 0;
  const approval = {commit, reviewer: sha(owner), billingProof: paymentProof, currency: 'USD', price: 12_000,
    total: 12_960, includedCredits: 1, autoRecharge: false, autoReload: false, opensAt: startsAt, closesAt: startsAt + 30 * minute,
    ...policy};
  const env = {'FEDERATION_AS_LIVE_REPLICATE_TOKEN': omitCredentials ? undefined : swapCredentials ? moderator : replica,
    'FEDERATION_AS_LIVE_MODERATION_TOKEN': swapCredentials ? replica : moderator,
    'FEDERATION_AS_LIVE_APPROVAL': missingApproval ? undefined : JSON.stringify(approval)};
  const fakeProvider = providerFixture(provider);
  const operator = session();
  const binding = {review: '244', deploy, commit};
  const store = {
    async getMetadata(key) {
      assert.equal(key, 'trial');
      return current ? {metadata: structuredClone(current.metadata), etag: current.etag} : null;
    },
    async getWithMetadata(key, options) {
      assert.equal(key, 'trial');
      assert.equal(options.type, 'arrayBuffer');
      return current ? {...await this.getMetadata(key), data: Uint8Array.from(current.bytes).buffer} : null;
    },
    async set(key, bytes, options) {
      assert.equal(key, 'trial');
      if (options.onlyIfNew ? current : current?.etag !== options.onlyIfMatch) return {modified: false};
      if (options.metadata.phase === 'closed' && failFirstClosure) {
        failFirstClosure = false;
        throw Error('fictional closure response lost');
      }
      const body = Buffer.from(bytes);
      current = {metadata: structuredClone(options.metadata), etag: sha(body), bytes: body};
      return {modified: true, etag: current.etag};
    },
  };
  async function call(path, input = {}, {caller = operator, requestOrigin = origin, build = binding} = {}) {
    const request = new Request(requestOrigin + path, {method: 'POST', body: JSON.stringify(input),
      headers: {Origin: requestOrigin, 'Content-Type': 'application/json'}});
    return handleLiveTrial(request, caller, {binding: build, clock: () => now, readEnvironment: key => env[key],
      fetcher: fakeProvider.fetcher, openStore(options) {
        assert.equal(options.consistency, 'strong');
        accesses += 1;
        return store;
      }});
  }
  const control = (step, options) => call('/private/as-live-api/' + step, {}, options);
  async function admit() {
    const response = await control('admit');
    assert.equal(response.status, 200);
    return (await response.json()).requestDigest;
  }
  return {call, control, admit, fakeProvider, operator,
    get record() { return current; }, get accesses() { return accesses; }, set afterMinutes(value) { now = startsAt + value * minute; }};
}

const prepare = '/private/meme-command-as/prepare';
const generate = '/private/meme-command-as/generate';
const image = '/private/meme-command-as/image';
const concept = LIVE_REVIEW_CONCEPT;

test('signed-out, production, foreign owner, mutable origin and wrong deploy requests open no storage', async () => {
  const run = fixture();
  for (const options of [
    {caller: {...session(), user: undefined}},
    {caller: {...session(), deploy: {id: deploy, context: 'production', published: true}}},
    {caller: session('other-fictional-reviewer')},
    {requestOrigin: 'https://deploy-preview-244--gfof.netlify.app'},
    {build: null}, {build: {review: '245', deploy, commit}}, {build: {review: '244', deploy: 'f'.repeat(24), commit}},
  ]) assert.equal((await run.control('admit', options)).status, 404);
  assert.equal(run.accesses, 0);
  assert.equal(run.fakeProvider.calls.length, 0);
});

test('unproved billing and missing or swapped credentials fail before any provider call', async () => {
  for (const options of [{missingApproval: true}, {policy: {total: 100_001}}, {policy: {autoReload: true}},
    {policy: {currency: 'EUR'}}, {policy: {billingProof: ''}}, {omitCredentials: true}, {swapCredentials: true}]) {
    const run = fixture(options);
    assert.equal((await run.control('admit')).status, 404);
    assert.equal(run.record, undefined);
    assert.deepEqual(run.fakeProvider.calls, []);
  }
});

test('admission and prepare bind the browser, exact concept and a single durable spend', async () => {
  const run = fixture();
  const requestDigest = await run.admit();
  assert.equal((await run.control('admit', {caller: session()})).status, 404);
  assert.equal((await run.call(prepare, {concept}, {caller: session()})).status, 404);
  assert.equal((await run.call(prepare, {concept: 'Unapproved text'})).status, 404);
  assert.deepEqual(await (await run.call(prepare, {concept})).json(), {state: 'reserved', requestDigest});
  const results = await Promise.all([run.call(generate, {concept, requestDigest}), run.call(generate, {concept, requestDigest})]);
  assert.deepEqual(results.map(response => response.status).sort(), [404, 503]);
  const receipt = run.record.metadata;
  assert.equal(receipt.phase, 'stored');
  assert.deepEqual(run.fakeProvider.calls, [moderateEndpoint, generateEndpoint, delivery, moderateEndpoint]);
  assert.equal((await run.call(image, {requestDigest}, {caller: session()})).status, 404);
  const recovered = await run.call(image, {requestDigest});
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(sha(Buffer.from(await recovered.arrayBuffer())), receipt.imageSHA256);
  assert.equal((await run.call(image, {requestDigest})).status, 404);
  assert.equal((await run.call(generate, {concept, requestDigest})).status, 404);
  assert.equal(run.fakeProvider.calls.length, 4);
  run.afterMinutes = 22;
  assert.equal((await run.control('close')).status, 200);
  const verification = await (await run.control('verify')).json();
  assert.equal(verification.state, 'closure_verified');
  assert.equal(verification.submitted, 1);
  assert.equal(verification.imageSHA256, receipt.imageSHA256);
  assert.equal(JSON.parse(run.record.bytes).phase, 'closed');
});

test('generated image expiry and the one closure continuation remove the private image', async () => {
  const run = fixture({failFirstClosure: true});
  const requestDigest = await run.admit();
  assert.equal((await run.call(generate, {concept, requestDigest})).status, 503);
  run.afterMinutes = 22;
  assert.equal((await run.call(image, {requestDigest})).status, 404);
  assert.equal((await run.control('close')).status, 404);
  assert.equal((await (await run.control('verify')).json()).state, 'closure_verified');
  assert.equal(JSON.parse(run.record.bytes).phase, 'closed');
  assert.equal(run.fakeProvider.calls.length, 4);
});

test('a lost provider response consumes the attempt and returns the unconfirmed status on retrieval', async () => {
  const run = fixture({provider: {failed: true}});
  const requestDigest = await run.admit();
  assert.equal((await run.call(generate, {concept, requestDigest})).status, 503);
  assert.equal((await run.call(generate, {concept, requestDigest})).status, 404);
  const response = await run.call(image, {requestDigest});
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('X-Federation-Image-Result'), 'unconfirmed');
  assert.deepEqual(run.fakeProvider.calls, [moderateEndpoint, generateEndpoint]);
});

test('an attempt outside its time window cannot call either provider', async () => {
  const run = fixture();
  run.afterMinutes = 18;
  const requestDigest = await run.admit();
  assert.equal((await run.call(generate, {concept, requestDigest})).status, 404);
  run.afterMinutes = 21.5;
  assert.equal((await run.call(generate, {concept, requestDigest})).status, 404);
  run.afterMinutes = 30;
  assert.equal((await run.call(image, {requestDigest})).status, 404);
  assert.equal(run.record.metadata.phase, 'ready');
  assert.deepEqual(run.fakeProvider.calls, []);
});

test('Replicate pending status uses at most one read and the image download omits authorization', async () => {
  const run = providerFixture({pending: true});
  const result = await runReplicateTrial({replicateToken: replica, moderationToken: moderator,
    mayDispatch: async () => true, fetcher: run.fetcher});
  assert.ok(result.bytes?.byteLength > 0);
  assert.deepEqual(run.calls, [moderateEndpoint, generateEndpoint, inspectEndpoint, delivery, moderateEndpoint]);
  assert.equal(result.evidence.predictionReads, 1);
});

test('foreign output and changed model or billable result shape never lead to image download', async () => {
  for (const options of [{host: 'https://unexpected.example/asset.png'}, {prediction: {model: 'different-model'}},
    {prediction: {metrics: {model_variant: 'high', image_output_count: 1}}}, {prediction: {output: [delivery, delivery]}}]) {
    const run = providerFixture(options);
    const result = await runReplicateTrial({replicateToken: replica, moderationToken: moderator,
      mayDispatch: async () => true, fetcher: run.fetcher});
    assert.equal(result.bytes, undefined);
    assert.deepEqual(run.calls, [moderateEndpoint, generateEndpoint]);
  }
});

test('blocked prompt and lost admission permit cause zero paid provider calls', async () => {
  for (const blocked of [false, true]) {
    const run = providerFixture({blocked});
    const result = await runReplicateTrial({replicateToken: replica, moderationToken: moderator,
      mayDispatch: async () => false, fetcher: run.fetcher});
    assert.equal(result.evidence.generationCalls, 0);
    assert.deepEqual(run.calls, [moderateEndpoint]);
  }
});
