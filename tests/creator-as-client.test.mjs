import assert from 'node:assert/strict';
import test from 'node:test';
import {AS_IMAGE_RESULT_HEADER, MEME_COMMAND_AS_PATH, mountMemeCommandAs} from '../workers/creator-budget-review/meme-command-as.mjs';

const conceptText = 'A tiny cat pilots a cardboard rocket.';
const requestDigest = '1'.repeat(64);
const prepared = () => Response.json({state: 'reserved', requestDigest});
const recoveryHelp = ' Check for image only looks for a saved result. You can keep editing.';

function editorFixture(t, replies) {
  const concept = {value: conceptText};
  const status = {textContent: ''};
  const attributes = new Map();
  const button = {textContent: 'Generate with AS',
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name)};
  const imageBlobs = [];
  const requests = [];
  let submit;
  const form = {
    hidden: true,
    elements: {namedItem: () => concept},
    querySelector: selector => selector === '[role="status"]' ? status : button,
    addEventListener: (_type, handler) => { submit = handler; },
  };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const [expectedPath, makeReply] = replies.shift();
    assert.equal(path, MEME_COMMAND_AS_PATH + '/' + expectedPath);
    assert.equal(options.method, 'POST');
    requests.push({step: expectedPath, input: JSON.parse(options.body)});
    return makeReply();
  });
  mountMemeCommandAs(form, async image => {
    imageBlobs.push(image);
    return true;
  });
  assert.equal(form.hidden, false);
  return {status, button, imageBlobs, requests, attributes, submit: () => submit({preventDefault() {}})};
}

test('an expired wait offers one read and explains an authenticated unconfirmed result', async t => {
  const editor = editorFixture(t, [
    ['prepare', prepared],
    ['generate', () => { throw new DOMException('Fixture wait ended', 'TimeoutError'); }],
    ['image', () => new Response(null, {status: 404, headers: {[AS_IMAGE_RESULT_HEADER]: 'unconfirmed'}})],
  ]);
  await editor.submit();
  assert.equal(editor.button.textContent, 'Check for image');
  assert.equal(editor.status.textContent, 'The wait ended before we could confirm your image.' + recoveryHelp);
  assert.equal(editor.attributes.has('aria-disabled'), false);
  await editor.submit();
  assert.equal(editor.status.textContent, 'This request ended without a confirmed image.' + recoveryHelp);
  assert.equal(editor.button.textContent, 'Check for image');
  assert.equal(editor.imageBlobs.length, 0);
  assert.deepEqual(editor.requests, [
    {step: 'prepare', input: {concept: conceptText}},
    {step: 'generate', input: {concept: conceptText, requestDigest}},
    {step: 'image', input: {requestDigest}},
  ]);
});

test('a lost confirmation can recover the saved image without generating again', async t => {
  const editor = editorFixture(t, [
    ['prepare', prepared],
    ['generate', () => new Response(null, {status: 503})],
    ['image', () => new Response(null, {status: 404})],
    ['image', () => new Response('test image', {headers: {'Content-Type': 'image/png'}})],
  ]);
  await editor.submit();
  assert.equal(editor.status.textContent, 'We couldn’t confirm your image yet.' + recoveryHelp);
  await editor.submit();
  assert.equal(editor.status.textContent, 'We couldn’t confirm your image yet.' + recoveryHelp);
  await editor.submit();
  assert.equal(editor.status.textContent, 'Image ready in the meme editor. Add a caption or save it.');
  assert.equal(editor.imageBlobs.length, 1);
  assert.equal(await editor.imageBlobs[0].text(), 'test image');
  assert.deepEqual(editor.requests.map(request => request.step), ['prepare', 'generate', 'image', 'image']);
  assert.ok(editor.requests.slice(2).every(request => request.input.requestDigest === requestDigest));
});
