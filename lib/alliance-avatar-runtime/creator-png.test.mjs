import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {crc32} from 'node:zlib';
import sharp from 'sharp';
import {createOpenAiImageAdapter} from '../../netlify/lib/creator-openai-images.mjs';
import {pngChunks} from './limits.mjs';

const width = 1024;
const height = 1024;
const source = await sharp({create: {width, height, channels: 4, background: '#174873c0'}}).png().toBuffer();
const attempt = 'a'.repeat(64);
const resultRef = 'b'.repeat(64);

function writeChecksum(bytes, offset) {
  const end = offset + 8 + bytes.readUInt32BE(offset);
  bytes.writeUInt32BE(crc32(bytes.subarray(offset + 4, end)), end);
}

function fixture(bytes) {
  const now = Date.parse('2026-11-29T04:00:00Z');
  const saved = [];
  let sends = 0;
  const adapter = createOpenAiImageAdapter({
    settings: {model: 'fixture-image-model', size: `${width}x${height}`, quality: 'low',
      maxMicrodollars: 100_000, expiresAt: now + 90_000},
    apiKey: 'fixture-private-token', clock: () => now,
    fetcher() {
      sends++;
      return Response.json({data: [{b64_json: bytes.toString('base64')}]}, {
        headers: {'x-request-id': 'req_fixture_native_png'},
      });
    },
    savePrivatePng(input) {
      saved.push(input);
      const {actor, intent, digest, attempt, sha256} = input;
      return {actor, intent, digest, attempt, sha256, resultRef, persisted: true};
    },
  });
  const profile = adapter.pricing.profile;
  const context = {profile, attempt, actor: 'c'.repeat(64), intent: 'd'.repeat(64), digest: 'e'.repeat(64)};
  return {adapter, context, saved, get sends() { return sends; }};
}

test('default image adapter stores only re-encoded pixels with the original dimensions and alpha', async () => {
  const text = Buffer.from('Comment\x00Synthetic fixture metadata');
  const chunk = Buffer.alloc(text.length + 12);
  chunk.writeUInt32BE(text.length);
  chunk.write('tEXt', 4);
  text.copy(chunk, 8);
  writeChecksum(chunk, 0);
  const original = Buffer.concat([source.subarray(0, -12), chunk, source.subarray(-12)]);
  assert.ok(pngChunks(original).chunks.includes('tEXt'));

  const run = fixture(original);
  const handle = await run.adapter.sendImage({profile: run.context.profile, prompt: 'Fictional image', attempt});
  assert.deepEqual(await run.adapter.verifyReceipt(handle, run.context), {outcome: 'succeeded', resultRef});
  assert.equal(run.sends, 1);
  assert.equal(run.saved.length, 1);
  const [{bytes, sha256}] = run.saved;
  assert.equal(sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual([pngChunks(bytes).width, pngChunks(bytes).height], [width, height]);
  assert.ok(!pngChunks(bytes).chunks.includes('tEXt'));
  assert.ok(!bytes.includes(text));
  assert.deepEqual(await sharp(bytes).raw().toBuffer(), await sharp(source).raw().toBuffer());
  assert.equal(await run.adapter.verifyReceipt(handle, run.context), null);
  assert.equal(run.saved.length, 1);
});

test('PNG with valid chunk checksums and unusable pixels never reaches private storage', async () => {
  const broken = Buffer.from(source);
  let at = 8;
  while (broken.toString('ascii', at + 4, at + 8) !== 'IDAT') at += broken.readUInt32BE(at) + 12;
  broken.fill(0, at + 8, at + 8 + broken.readUInt32BE(at));
  writeChecksum(broken, at);
  assert.equal(pngChunks(broken).width, width);

  const run = fixture(broken);
  const handle = await run.adapter.sendImage({profile: run.context.profile, prompt: 'Fictional image', attempt});
  await assert.rejects(run.adapter.verifyReceipt(handle, run.context));
  assert.equal(run.sends, 1);
  assert.equal(run.saved.length, 0);
});
