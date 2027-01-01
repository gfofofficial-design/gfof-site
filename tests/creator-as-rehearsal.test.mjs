import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {handleAsRehearsal} from '../netlify/functions/meme-command-as-rehearsal.mjs';

test('one preview binds two fictional sessions and saves, recovers, and closes one image per scenario', async () => {
  const deploy = '51'.repeat(12);
  const origin = 'https://' + deploy + '--gfof.netlify.app';
  const saved = new Map();
  const cookies = new Map();
  const context = {
    user: {id: 'fictional-team-reviewer', expiresAt: new Date(Date.now() + 3_600_000)},
    site: {id: 'e0aa8628-b13e-4ed3-a0aa-e8aff507454c'},
    deploy: {id: deploy, context: 'deploy-preview'},
    cookies: {get: name => cookies.get(name), set: ({name,value}) => cookies.set(name,value),
      delete: ({name}) => cookies.delete(name)},
  };
  const store = {
    async get(key, {type}) {
      const result = saved.get(key);
      return result === undefined ? null : type === 'json' ? structuredClone(result) : Buffer.from(result);
    },
    async setJSON(key, value, options) {
      return this.set(key, structuredClone(value), options);
    },
    async set(key, value, {onlyIfNew}) {
      assert.equal(onlyIfNew, true);
      if (saved.has(key)) return {modified: false};
      saved.set(key, Buffer.isBuffer(value) ? Buffer.from(value) : value);
      return {modified: true};
    },
    async delete(key) {
      assert.match(key, /^(normal|lost)\/(prepared|completed)$/);
      saved.delete(key);
    },
  };
  let opened = 0;
  function call(route, payload, override = {}) {
    return handleAsRehearsal(new Request(origin + '/private/' + route, {
      method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json'},
      body: payload && JSON.stringify(payload),
    }), {...context, ...override}, options => {
      assert.equal(options.consistency, 'strong');
      assert.equal(options.name, 'as-rehearsal-fictional-v1');
      opened++;
      return store;
    });
  }
  assert.equal((await call('as-rehearsal-api/start', undefined, {user: undefined})).status, 404);
  assert.equal((await call('as-rehearsal-api/start', undefined, {deploy: {id: deploy, context: 'production'}})).status, 404);
  assert.equal(opened, 0);
  assert.deepEqual(await (await call('as-rehearsal-api/start')).json(), {state: 'started'});
  assert.equal(cookies.size, 2);
  assert.equal((await call('meme-command-as/normal/prepare', {concept: 'A tiny cat pilots a cardboard rocket.'})).status, 404);
  const verified = await call('as-rehearsal-api/verify');
  assert.deepEqual(await verified.json(), {state: 'isolated', independentSessions: 2, restartStorage: true});
  const results = {};
  for (const scenario of ['normal','lost']) {
    const path = 'meme-command-as/' + scenario + '/';
    const concept = 'A tiny cat pilots a cardboard rocket.';
    const preparation = await call(path + 'prepare', {concept});
    const {state, requestDigest} = await preparation.json();
    assert.equal(state, 'reserved');
    assert.match(requestDigest, /^[a-f0-9]{64}$/);
    const generation = {concept, requestDigest};
    assert.equal((await call(path + 'generate', generation)).status, scenario === 'normal' ? 200 : 503);
    assert.equal((await call(path + 'generate', generation)).status, 409);
    const response = await call(path + 'image', {requestDigest});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'image/png');
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    results[scenario] = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
  }
  assert.notEqual(results.normal, results.lost);
  const receipt = await (await call('as-rehearsal-api/close')).json();
  assert.equal(receipt.state, 'verified_closed');
  assert.equal(receipt.liveProviderCalls, 0);
  assert.equal(receipt.testImagesRemoved, true);
  for (const scenario of ['normal','lost']) {
    assert.equal(receipt[scenario].imageSHA256, results[scenario]);
    assert.equal(receipt[scenario].simulatedGenerations, 1);
    assert.equal(receipt[scenario].secondSession, 404);
    assert.equal(receipt[scenario].expired, 404);
    assert.equal(saved.has(scenario + '/prepared'), false);
    assert.equal(saved.has(scenario + '/completed'), false);
  }
  assert.equal(cookies.size, 0);
  assert.equal((await call('as-rehearsal-api/start')).status, 409);
});
