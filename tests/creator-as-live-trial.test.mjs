import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';
import {handleLiveTrial} from '../netlify/functions/meme-command-as-live-trial.mjs';
import {runWorkersAiTrial} from '../netlify/lib/creator-workers-ai-trial.mjs';
import {
  LIVE_REVIEW_CONCEPT, LIVE_REVIEW_MODEL, LIVE_REVIEW_PROMPT, LIVE_REVIEW_PROVIDER, LIVE_REVIEW_SITE,
} from '../workers/creator-budget-review/as-live-trial-scope.mjs';

const deploy = 'e'.repeat(24);
const commit = 'b'.repeat(40);
const paymentProof = 'a'.repeat(64);
const owner = 'fictional-reviewer';
const origin = `https://${deploy}--gfof.netlify.app`;
const startsAt = Date.parse('2026-11-29T18:00:00Z');
const minute = 60_000;
const sha = value => createHash('sha256').update(value).digest('hex');
const fixtureImage = {create: {width: 1024, height: 1024, channels: 3, background: '#174873'}};
const jpeg = await sharp(fixtureImage).withMetadata({orientation: 1}).jpeg().toBuffer();
const accountId = 'c'.repeat(32);
const generateEndpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${LIVE_REVIEW_MODEL}`;
const moderateEndpoint = 'https://api.openai.com/v1/moderations';
const fluxToken = 'cfut_' + 'x'.repeat(44);
const moderator = 'sk-proj-fictional-moderation-binding';

function providerFixture({blocked = false, imageBlocked = false, result = {image: jpeg.toString('base64')},
  failed = false, status = 200} = {}) {
  const calls = [];
  return {calls, async fetcher(url, options) {
    const normalized = new Headers(options.headers);
    calls.push(url);
    assert.equal(options.redirect, 'error');
    if (url === moderateEndpoint) {
      assert.equal(normalized.get('authorization'), `Bearer ${moderator}`);
      const input = JSON.parse(options.body).input;
      if (typeof input === 'string') assert.equal(input, LIVE_REVIEW_PROMPT);
      else assert.match(input[0].image_url.url, /^data:image\/png;base64,/);
      return Response.json({model: 'omni-moderation-2024-09-26', results: [{flagged: blocked || (imageBlocked && typeof input !== 'string')}]});
    }
    assert.equal(url, generateEndpoint);
    assert.equal(options.method, 'POST');
    assert.equal(normalized.get('authorization'), `Bearer ${fluxToken}`);
    assert.equal(normalized.has('cf-aig-gateway-id'), false);
    assert.deepEqual(JSON.parse(options.body), {prompt: LIVE_REVIEW_PROMPT, steps: 4});
    if (failed) throw new DOMException('fixture response timed out', 'AbortError');
    return Response.json({success: status === 200, result, errors: []}, {status});
  }};
}

function runProvider(fixture, mayDispatch = async () => true) {
  return runWorkersAiTrial({accountId, cloudflareToken: fluxToken, moderationToken: moderator,
    mayDispatch, fetcher: fixture.fetcher});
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
  const approval = {commit, reviewer: sha(owner), billingProof: paymentProof, currency: 'USD',
    provider: LIVE_REVIEW_PROVIDER, plan: 'workers-free', accountId, total: 0, includedCredits: 1,
    autoRecharge: false, opensAt: startsAt, closesAt: startsAt + 30 * minute,
    ...policy};
  const env = {'FEDERATION_AS_LIVE_CLOUDFLARE_TOKEN': omitCredentials ? undefined : swapCredentials ? moderator : fluxToken,
    'FEDERATION_AS_LIVE_MODERATION_TOKEN': swapCredentials ? fluxToken : moderator,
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
  for (const options of [{missingApproval: true}, {policy: {total: 1}}, {policy: {plan: 'workers-paid'}},
    {policy: {autoRecharge: true}}, {policy: {accountId: ''}}, {policy: {provider: 'replicate'}},
    {policy: {currency: 'EUR'}}, {policy: {billingProof: ''}}, {omitCredentials: true}, {swapCredentials: true}]) {
    const run = fixture(options);
    assert.equal((await run.control('admit')).status, 404);
    assert.equal(run.record, undefined);
    assert.deepEqual(run.fakeProvider.calls, []);
  }
});

test('admission and prepare bind the browser, exact concept and a single generation attempt', async () => {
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
  assert.deepEqual(run.fakeProvider.calls, [moderateEndpoint, generateEndpoint, moderateEndpoint]);
  assert.equal((await run.call(image, {requestDigest}, {caller: session()})).status, 404);
  const recovered = await run.call(image, {requestDigest});
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(sha(Buffer.from(await recovered.arrayBuffer())), receipt.imageSHA256);
  assert.equal((await run.call(image, {requestDigest})).status, 404);
  assert.equal((await run.call(generate, {concept, requestDigest})).status, 404);
  assert.equal(run.fakeProvider.calls.length, 3);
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
  assert.equal(run.fakeProvider.calls.length, 3);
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

test('one inline Cloudflare JPEG becomes a metadata-free PNG with no separate download', async () => {
  const run = providerFixture();
  const result = await runProvider(run);
  assert.equal(result.state, 'stored_candidate');
  const {format, width, height, exif} = await sharp(result.bytes).metadata();
  assert.deepEqual({format, width, height, exif}, {format: 'png', width: 1024, height: 1024, exif: undefined});
  assert.deepEqual(run.calls, [moderateEndpoint, generateEndpoint, moderateEndpoint]);
  assert.deepEqual(result.evidence, {moderationCalls: 2, generationCalls: 1});
});

test('quota refusal, partial and oversized responses and unexpected image formats stop without another request', async () => {
  const png = await sharp(fixtureImage).png().toBuffer();
  const small = await sharp(jpeg).resize(512, 512).jpeg().toBuffer();
  for (const options of [{status: 429}, {status: 503}, {result: null}, {result: {image: 'https://unexpected.example/file'}},
    {result: {image: [jpeg.toString('base64')]}}, {result: {image: jpeg.subarray(0, 80).toString('base64')}},
    {result: {image: png.toString('base64')}}, {result: {image: small.toString('base64')}},
    {result: {image: 'A'.repeat(6_000_000)}}]) {
    const run = providerFixture(options);
    const result = await runProvider(run);
    assert.equal(result.state, 'unconfirmed');
    assert.equal(result.bytes, undefined);
    assert.deepEqual(run.calls, [moderateEndpoint, generateEndpoint]);
  }
});

test('blocked prompt and lost admission permit cause zero generation calls', async () => {
  for (const blocked of [false, true]) {
    const run = providerFixture({blocked});
    const result = await runProvider(run, async () => false);
    assert.equal(result.evidence.generationCalls, 0);
    assert.deepEqual(run.calls, [moderateEndpoint]);
  }
});

test('image moderation refusal omits the image and keeps the attempt spent', async () => {
  const run = fixture({provider: {imageBlocked: true}});
  const requestDigest = await run.admit();
  assert.equal((await run.call(generate, {concept, requestDigest})).status, 503);
  assert.equal(run.record.metadata.evidence.result, 'image_unavailable');
  assert.equal((await run.call(image, {requestDigest})).status, 404);
  assert.equal((await run.call(generate, {concept, requestDigest})).status, 404);
  assert.deepEqual(run.fakeProvider.calls, [moderateEndpoint, generateEndpoint, moderateEndpoint]);
});
