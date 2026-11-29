import {getDeployStore} from '@netlify/blobs';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import sharp from 'sharp';
import {createCreatorPrivateEditor} from '../lib/creator-private-editor.mjs';
import {createCreatorPrivatePreview} from '../lib/creator-private-preview.mjs';
import {CreatorGenerationStore} from '../../workers/creator-budget-review/generation-store.mjs';
import {CreatorPrivateImageStore} from '../../workers/creator-budget-review/private-image-store.mjs';
import {MEME_COMMAND_AS_PATH} from '../../workers/creator-budget-review/meme-command-as.mjs';

const SITE = 'e0aa8628-b13e-4ed3-a0aa-e8aff507454c';
const ROOT = '/private/as-rehearsal-api';
const SCENARIOS = ['normal', 'lost'];
const FICTIONAL_TIME = Date.parse('2026-11-29T06:40:00Z');
const RETENTION = 45_000;
const SESSION_LIMIT = 25 * 60_000;
const JSON_HEADERS = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'};
const sha = value => createHash('sha256').update(value).digest('hex');
const cookieName = scenario => '__Host-as-rehearsal-' + scenario;
const unavailable = (status = 404) => new Response(null, {status, headers: JSON_HEADERS});
const json = data => Response.json(data, {headers: JSON_HEADERS});

export const config = {
  path: ['/private/as-rehearsal-api/:step', '/private/meme-command-as/:scenario/:step'],
  method: 'POST',
};

const scopes = {
  normal: '5c58f223-2ab9-4e8b-b759-3447964fea0d',
  lost: 'd7ac018c-52fa-44bf-a0d1-36a37b2d941b',
};
const concept = 'A tiny cat pilots a cardboard rocket.';
const scopeFor = scenario => ({
  actor: sha('fictional AS actor ' + scenario), intent: scopes[scenario], concept,
  prompt: 'Create one fictional Federation meme image. ' + concept + ' No text.',
});

async function withDatabase(snapshot, action, capture = false) {
  const dir = await mkdtemp(join(tmpdir(), 'federation-as-rehearsal-'));
  const file = join(dir, 'fictional.sqlite');
  let db;
  try {
    if (snapshot) await writeFile(file, Buffer.from(snapshot));
    db = new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys=ON');
    const storage = {
      sql: {exec(sql, ...values) {
        const statement = db.prepare(sql);
        if (sql.startsWith('SELECT')) return {toArray: () => statement.all(...values)};
        statement.run(...values);
        return {toArray: () => []};
      }},
      transactionSync(work) {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = work();
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    };
    const result = await action(storage);
    db.close();
    db = undefined;
    return capture ? {...result, bytes: await readFile(file)} : result;
  } finally {
    db?.close();
    await rm(dir, {recursive: true, force: true});
  }
}

function memberFor(context, sessions, scenario) {
  const token = context.cookies.get(cookieName(scenario));
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
      Date.now() >= sessions.expiresAt || sha(token) !== sessions.hashes[scenario]) return null;
  return {creatorAllowed: true, actor: scopeFor(scenario).actor, session: sessions.hashes[scenario],
    expiresAt: FICTIONAL_TIME + 120_000};
}

function previewFor(storage, scenario, member, {calls, time = FICTIONAL_TIME} = {}) {
  const scope = scopeFor(scenario);
  return createCreatorPrivatePreview({
    storage, scope, clock: () => time, retentionMs: RETENTION, isEnabled: () => true,
    verifySession: () => member, apiKey: 'fictional-only',
    settings: {model: 'fixture-image-model', size: '1024x1024', quality: 'low', complexity: 'low',
      usageRates: {textInput: 5, imageOutput: 30}, maxMicrodollars: 100_000, expiresAt: FICTIONAL_TIME + 120_000},
    async fetcher(url, request) {
      if (!calls) throw Error('Unexpected fixture dispatch');
      const body = JSON.parse(request.body);
      if (url === 'https://api.openai.com/v1/moderations') {
        if (typeof body.input === 'string' && body.input === scope.prompt) calls.push('prompt');
        else if (body.input[0]?.image_url?.url?.startsWith('data:image/png;base64,')) calls.push('image');
        else throw Error('Unexpected fixture moderation');
        return Response.json({model: body.model, results: [{flagged: false}]});
      }
      if (url !== 'https://api.openai.com/v1/images/generations' || body.n !== 1 || body.prompt !== scope.prompt) {
        throw Error('Unexpected fixture generation');
      }
      calls.push('generate');
      const image = await sharp({create: {width: 1024, height: 1024, channels: 3,
        background: scenario === 'normal' ? '#174873' : '#6b467d'}}).png().timeout({seconds: 2}).toBuffer();
      return Response.json({data: [{b64_json: image.toString('base64')}],
        usage: {input_tokens: 35, input_tokens_details: {text_tokens: 35, image_tokens: 0},
          output_tokens: 500, total_tokens: 535}}, {headers: {'x-request-id': 'req_fictional_as_rehearsal'}});
    },
  });
}

async function verifyReceipt(store, scenario, members) {
  const key = scenario + '/completed';
  const snapshot = await store.get(key, {type: 'arrayBuffer'});
  if (!snapshot) throw Error('Missing preserved test image');
  return withDatabase(snapshot, async storage => {
    const [job] = storage.sql.exec('SELECT digest,result_ref FROM creator_generation_jobs WHERE state = ?', 'succeeded').toArray();
    const input = {intent: scopes[scenario], requestDigest: job?.digest};
    const present = await previewFor(storage, scenario, members[scenario]).readImage(input);
    const other = scenario === 'normal' ? 'lost' : 'normal';
    const denied = await previewFor(storage, scenario, members[other]).readImage(input);
    const time = FICTIONAL_TIME + RETENTION;
    const expired = await previewFor(storage, scenario, members[scenario], {time}).readImage(input);
    const images = new CreatorPrivateImageStore(new CreatorGenerationStore(storage), {retentionMs: RETENTION, clock: () => time});
    if (!present.ok || denied.status !== 404 || expired.status !== 404 || !images.purgeExpired(job.result_ref)) {
      throw Error('The test image could not be verified and retired');
    }
    const image = Buffer.from(await present.arrayBuffer());
    return {imageSHA256: sha(image), imageBytes: image.length, simulatedGenerations: 1,
      secondSession: denied.status, expired: expired.status, reopened: true};
  });
}

export async function handleAsRehearsal(request, context, openStore = getDeployStore) {
  const url = new URL(request.url);
  const expires = Number(new Date(context.user?.expiresAt));
  if (context.deploy?.context !== 'deploy-preview' || context.site?.id !== SITE ||
      !/^[a-f0-9]{24}$/.test(context.deploy.id) || url.origin !== 'https://' + context.deploy.id + '--gfof.netlify.app' ||
      !context.user?.id || !Number.isFinite(expires) || Date.now() >= expires || request.method !== 'POST' ||
      request.headers.get('Origin') !== url.origin || url.search) return unavailable();

  const signal = AbortSignal.timeout(8_000);
  try {
    const store = openStore({name: 'as-rehearsal-fictional-v1', consistency: 'strong', fetch(input, init) {
      return fetch(input, {...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal});
    }});
    const viewer = sha(context.user.id);
    if (url.pathname === ROOT + '/start') {
      if (process.platform !== 'linux' || sharp.versions.sharp !== '0.35.5') return unavailable(503);
      const values = Object.fromEntries(SCENARIOS.map(scenario => [scenario, randomBytes(32).toString('hex')]));
      const sessions = {deploy: context.deploy.id, viewer, expiresAt: Date.now() + SESSION_LIMIT,
        hashes: Object.fromEntries(SCENARIOS.map(scenario => [scenario, sha(values[scenario])]))};
      if (!(await store.setJSON('sessions', sessions, {onlyIfNew: true})).modified) return unavailable(409);
      for (const scenario of SCENARIOS) context.cookies.set({name: cookieName(scenario), value: values[scenario],
        secure: true, httpOnly: true, sameSite: 'strict', path: '/', maxAge: SESSION_LIMIT / 1000});
      return json({state: 'started'});
    }
    const sessions = await store.get('sessions', {type: 'json'});
    if (!sessions || sessions.viewer !== viewer || sessions.deploy !== context.deploy.id) return unavailable();
    const members = Object.fromEntries(SCENARIOS.map(scenario => [scenario, memberFor(context, sessions, scenario)]));
    if (!members.normal || !members.lost || members.normal.session === members.lost.session) return unavailable();
    if (await store.get('closed', {type: 'json'})) return unavailable();

    if (url.pathname === ROOT + '/verify') {
      const scope = scopeFor('normal');
      await withDatabase(null, async storage => {
        const input = {intent: scope.intent, prompt: scope.prompt};
        const denied = await previewFor(storage, 'normal', members.lost).prepare(input);
        const allowed = await previewFor(storage, 'normal', members.normal).prepare(input);
        if (denied.requestDigest || !allowed.requestDigest) throw Error('Test sessions overlap');
      });
      signal.throwIfAborted();
      if (!(await store.setJSON('ready', {deploy: sessions.deploy, viewer}, {onlyIfNew: true})).modified) {
        return unavailable(409);
      }
      return json({state: 'isolated', independentSessions: 2, restartStorage: true});
    }

    const admitted = await store.get('ready', {type: 'json'});
    if (admitted?.deploy !== context.deploy.id || admitted.viewer !== viewer) return unavailable();
    if (url.pathname === ROOT + '/close') {
      const normal = await verifyReceipt(store, 'normal', members);
      const lost = await verifyReceipt(store, 'lost', members);
      signal.throwIfAborted();
      if (!(await store.setJSON('closed', {viewer, normal, lost}, {onlyIfNew: true})).modified) return unavailable(409);
      for (const scenario of SCENARIOS) {
        await store.delete(scenario + '/prepared');
        await store.delete(scenario + '/completed');
        if (await store.get(scenario + '/completed', {type: 'arrayBuffer'}) !== null) {
          throw Error('Test image still present');
        }
        context.cookies.delete({name: cookieName(scenario), path: '/', secure: true});
      }
      return json({state: 'verified_closed', normal, lost, liveProviderCalls: 0, testImagesRemoved: true});
    }

    const [scenario, step] = url.pathname.slice(MEME_COMMAND_AS_PATH.length + 1).split('/');
    if (!SCENARIOS.includes(scenario) || !['prepare', 'generate', 'image'].includes(step) ||
        url.pathname !== MEME_COMMAND_AS_PATH + '/' + scenario + '/' + step) return unavailable();
    const completed = scenario + '/completed';
    const prepared = scenario + '/prepared';
    const snapshot = step === 'image' || step === 'prepare' ? await store.get(completed, {type: 'arrayBuffer'}) : null;
    const saved = step === 'image' ? snapshot : snapshot ?? await store.get(prepared, {type: 'arrayBuffer'});
    if (step !== 'prepare' && !saved) return unavailable();
    if (step === 'generate' && !(await store.setJSON(scenario + '/started', {viewer}, {onlyIfNew: true})).modified) {
      return unavailable(409);
    }
    const calls = [];
    const action = storage => {
      signal.throwIfAborted();
      const preview = previewFor(storage, scenario, members[scenario], {calls: step === 'generate' ? calls : undefined});
      const editor = createCreatorPrivateEditor({preview, origin: url.origin, scope: scopeFor(scenario)});
      return editor(new Request(url.origin + MEME_COMMAND_AS_PATH + '/' + step, {method: 'POST',
        headers: request.headers, body: request.body, duplex: 'half', signal})).then(response => ({response}));
    };
    const result = await withDatabase(saved, action, step !== 'image');
    signal.throwIfAborted();
    if (!result.response.ok || step === 'image') return result.response;
    if (step === 'prepare') {
      if (!saved && !(await store.set(prepared, result.bytes, {onlyIfNew: true})).modified) return unavailable(409);
      return result.response;
    }
    const final = await result.response.json();
    if (final.state !== 'succeeded' || calls.join(',') !== 'prompt,generate,image' ||
        !(await store.set(completed, result.bytes, {onlyIfNew: true})).modified) return unavailable(503);
    return scenario === 'lost' ? unavailable(503) : json({state: 'succeeded'});
  } catch (error) {
    if (openStore !== getDeployStore) throw error;
    return unavailable(503);
  }
}

export default (request, context) => handleAsRehearsal(request, context);
