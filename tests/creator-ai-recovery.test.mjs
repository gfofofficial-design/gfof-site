import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CreatorGenerationStore} from '../workers/creator-budget-review/generation-store.mjs';
import {createCreatorGenerationService} from '../workers/creator-budget-review/generation-service.mjs';
import {CreatorPrivateImageStore} from '../workers/creator-budget-review/private-image-store.mjs';
import {createOpenAiImageAdapter} from '../netlify/lib/creator-openai-images.mjs';
import {createCreatorPrivatePreview} from '../netlify/lib/creator-private-preview.mjs';

function fixture(path=':memory:') {
  const db=new DatabaseSync(path);db.exec('PRAGMA busy_timeout=10000');db.exec('PRAGMA foreign_keys=ON');
  return {db,sql:{exec(query,...args) {
    const statement=db.prepare(query);
    if(/^SELECT/.test(query)) {const rows=statement.all(...args);return {toArray:()=>rows};}
    statement.run(...args);return {toArray:()=>[]};
  }},transactionSync(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {const value=fn();db.exec('COMMIT');return value;}
    catch(error) {db.exec('ROLLBACK');throw error;}
  }};
}
const hex=n=>n.toString(16).padStart(64,'0');
const key={actor:hex(1),intent:hex(2),digest:hex(3)};
const priced={...key,maxMicrodollars:1_000_000};
const claim={...key,attempt:hex(4)};
const options={enabled:true,sessionValid:true,now:Date.parse('2026-11-28T16:15:00Z')};
const completed={...claim,outcome:'succeeded',resultRef:hex(5)};

test('prepare and replay return durable state without provider dispatch permission',()=>{
  const s=fixture();try {
    const store=new CreatorGenerationStore(s);
    assert.deepEqual(store.prepare(priced),{dispatch:false,reason:'refused'});
    assert.equal(store.prepare(priced,options).state,'reserved');
    assert.equal(store.prepare(priced,options).dispatch,false);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM creator_generation_jobs').get().n,1);
    assert.equal(store.claim(claim,options).dispatch,true);
    assert.equal(store.prepare(priced,options).state,'dispatched');
    assert.equal(store.claim(claim,options).dispatch,false);
    assert.equal(store.claim({...claim,attempt:hex(99)},options).dispatch,false);
  }finally{s.db.close();}
});

test('a failed job insertion rolls back the budget and its clock atomically',()=>{
  const s=fixture();try {
    const store=new CreatorGenerationStore(s),exec=s.sql.exec;
    s.sql.exec=(query,...args)=>{if(query.includes('INSERT INTO creator_generation_jobs'))throw Error('Synthetic disk failure');return exec(query,...args);};
    assert.equal(store.prepare(priced,options).reason,'unavailable');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM creator_budget_intents').get().n,0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM creator_budget_clock').get().n,0);
    s.sql.exec=exec;assert.equal(store.prepare(priced,options).state,'reserved');
  }finally{s.db.close();}
});

test('private state and claim require matching identity, active session and current enablement',()=>{
  const s=fixture();try {
    const store=new CreatorGenerationStore(s);store.prepare(priced,options);
    for(const change of [{actor:hex(9)},{digest:hex(9)},{intent:hex(9)}]) {
      assert.equal(store.status({...key,...change},options).reason,'refused');
      assert.equal(store.claim({...claim,...change},options).reason,'refused');
    }
    for(const sessionValid of [false,'true',1]) {
      assert.equal(store.status(key,{...options,sessionValid}).reason,'refused');
      assert.equal(store.claim(claim,{...options,sessionValid}).reason,'refused');
    }
    assert.equal(store.claim(claim,{...options,enabled:false}).reason,'disabled');
    assert.equal(store.claim(claim,{...options,now:options.now-1}).reason,'unavailable');
    assert.equal(store.claim(claim,options).dispatch,true);
  }finally{s.db.close();}
});

test('claims expire at 30 seconds or Central midnight and never refund their budget',()=>{
  for(const start of [options.now,Date.parse('2026-11-29T05:59:59.999Z')]) {
    const s=fixture();try {
      const store=new CreatorGenerationStore(s),at={...options,now:start};
      const prepared=store.prepare(priced,at),expires=Date.parse(prepared.expiresAt);
      assert.equal(expires,Math.min(start+30_000,Date.parse('2026-11-29T06:00:00Z')));
      assert.equal(store.claim(claim,{...at,now:expires}).state,'expired');
      assert.equal(store.claim(claim,{...at,now:expires+1}).dispatch,false);
      assert.equal(s.db.prepare('SELECT SUM(reserved) AS used FROM creator_budget_intents').get().used,1_000_000);
    }finally{s.db.close();}
  }
});

test('lost responses remain uncertain until matching trusted evidence resolves them',()=>{
  const s=fixture();try {
    const store=new CreatorGenerationStore(s);store.prepare(priced,options);store.claim(claim,options);
    assert.equal(store.complete(completed,options).reason,'refused');
    const trusted={receiptVerified:true,now:options.now+1};
    assert.equal(store.complete({...claim,outcome:'uncertain'},trusted).state,'uncertain');
    assert.equal(store.claim(claim,{...options,now:options.now+2}).dispatch,false);
    assert.equal(store.complete({...completed,attempt:hex(99)},{...trusted,now:options.now+3}).reason,'refused');
    assert.equal(store.complete({...completed,actor:hex(99)},{...trusted,now:options.now+3}).reason,'refused');
    const result=store.complete(completed,{...trusted,now:options.now+4});
    assert.equal(result.state,'succeeded');assert.equal(result.resultRef,hex(5));
    assert.equal(store.complete(completed,{...trusted,now:options.now+5}).state,'succeeded');
    assert.equal(store.complete({...completed,resultRef:hex(99)},{...trusted,now:options.now+6}).reason,'conflict');
    assert.equal(store.status(key,{...options,now:options.now+7}).resultRef,hex(5));
    assert.equal(store.status(key,{...options,sessionValid:false}).reason,'refused');
  }finally{s.db.close();}
});

test('definite failure is terminal, leaves no result and does not restore allowance',()=>{
  const s=fixture();try {
    const store=new CreatorGenerationStore(s);store.prepare({...priced,maxMicrodollars:5_000_000},options);store.claim(claim,options);
    const trusted={receiptVerified:true,now:options.now};
    const result=store.complete({...claim,outcome:'failed'},trusted);
    assert.equal(result.state,'failed');assert.equal(result.resultRef,undefined);
    assert.equal(store.complete(completed,trusted).reason,'conflict');
    assert.equal(store.prepare({...priced,intent:hex(99)},options).reason,'daily_limit');
  }finally{s.db.close();}
});

test('malformed completion cannot change a claimed generation',()=>{
  const s=fixture();try {
    const store=new CreatorGenerationStore(s);store.prepare(priced,options);store.claim(claim,options);
    for(const value of [null,{}, {...completed,resultRef:'https://other.test/image'},
      {...completed,prompt:'private'}, {...completed,outcome:'unknown'}, {...claim,outcome:'failed',resultRef:hex(5)}]) {
      assert.equal(store.complete(value,{receiptVerified:true,now:options.now}).reason,'refused');
    }
    assert.equal(store.status(key,options).state,'dispatched');
  }finally{s.db.close();}
});

test('a failed claim write grants no permission and leaves the original reservation recoverable',()=>{
  const s=fixture();try {
    const store=new CreatorGenerationStore(s);store.prepare(priced,options);
    const exec=s.sql.exec;
    s.sql.exec=(query,...args)=>{if(query.includes("SET state='dispatched'"))throw Error('Synthetic write failure');return exec(query,...args);};
    assert.deepEqual(store.claim(claim,options),{dispatch:false,reason:'unavailable'});
    s.sql.exec=exec;
    assert.equal(store.status(key,options).state,'reserved');
    assert.equal(store.claim(claim,options).dispatch,true);
    assert.equal(store.claim(claim,options).dispatch,false);
  }finally{s.db.close();}
});

test('reopened on-disk status recovers the completed result without a second allowance',()=>{
  const dir=mkdtempSync(join(tmpdir(),'creator-recovery-'));const path=join(dir,'ledger.sqlite');
  try {
    let s=fixture(path),store=new CreatorGenerationStore(s);
    store.prepare(priced,options);store.claim(claim,options);
    store.complete(completed,{receiptVerified:true,now:options.now});s.db.close();
    s=fixture(path);try {
      store=new CreatorGenerationStore(s);
      assert.equal(store.prepare(priced,options).resultRef,hex(5));
      assert.equal(store.claim(claim,options).dispatch,false);
      assert.equal(s.db.prepare('SELECT SUM(reserved) AS used FROM creator_budget_intents').get().used,1_000_000);
    }finally{s.db.close();}
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('twelve independent SQLite claimants receive one dispatch permission',{timeout:10000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'creator-claim-'));const path=join(dir,'ledger.sqlite');const workers=[];
  try {
    const s=fixture(path);s.db.exec('PRAGMA journal_mode=WAL');new CreatorGenerationStore(s).prepare(priced,options);s.db.close();
    const source=`const {parentPort,workerData}=require('node:worker_threads');
      const {DatabaseSync}=require('node:sqlite');const fixture=${fixture.toString()};
      import(workerData.module).then(({CreatorGenerationStore})=>{
        const s=fixture(workerData.path);try{parentPort.postMessage(new CreatorGenerationStore(s).claim(workerData.input,workerData.options));}
        finally{s.db.close();}
      }).catch(error=>{throw error;});`;
    const results=await Promise.all(Array.from({length:12},(_,n)=>new Promise((resolve,reject)=>{
      const worker=new Worker(source,{eval:true,workerData:{path,input:{...claim,attempt:hex(20+n)},options,
        module:new URL('../workers/creator-budget-review/generation-store.mjs',import.meta.url).href}});
      workers.push(worker);worker.once('message',resolve);worker.once('error',reject);
      worker.once('exit',code=>{if(code)reject(Error('Worker exited '+code));});
    })));
    assert.equal(results.filter(r=>r.dispatch).length,1);
    assert.equal(results.filter(r=>r.state==='dispatched').length,11);
  }finally{await Promise.all(workers.map(w=>w.terminate()));rmSync(dir,{recursive:true,force:true});}
});

const creatorRequest = {
  intent: '00000000-0000-4000-8000-000000000001',
  prompt: 'A fictional space pilot playing chess.\nUse original artwork.',
};

function generationServiceFixture(t) {
  const storage = fixture();
  t.after(() => storage.db.close());
  const store = new CreatorGenerationStore(storage);
  const member = {
    creatorAllowed: true, actor: hex(201), session: hex(202), expiresAt: options.now + 90_000,
  };
  const sessions = new Map([
    ['member', member],
    ['other', {...member, actor: hex(301), session: hex(302)}],
  ]);
  const state = {
    now: options.now,
    policy: {enabled: true, profile: hex(401), maxMicrodollars: 1_000_000, expiresAt: options.now + 90_000},
    sends: [],
    verifySession(evidence) {return sessions.get(evidence);},
    dispatch({attempt}) {return {attempt, resultRef: hex(501)};},
    verifyReceipt(reply, context) {
      if (reply?.attempt === context.attempt && reply.resultRef) {
        return {outcome: 'succeeded', resultRef: reply.resultRef};
      }
      return null;
    },
  };
  const service = createCreatorGenerationService({
    store, clock: () => state.now,
    verifySession: evidence => state.verifySession(evidence),
    readPolicy: () => state.policy,
    sendImage(input) {state.sends.push(input);return state.dispatch(input);},
    verifyReceipt: (reply, context) => state.verifyReceipt(reply, context),
  });
  return {service, store, sessions, state, db: storage.db};
}

async function preparedRequest(service) {
  const brief = await service.prepare(creatorRequest, 'member');
  assert.equal(brief.state, 'reserved');
  assert.equal(brief.dispatch, false);
  return {...creatorRequest, requestDigest: brief.requestDigest};
}

const statusRequest = ({intent, requestDigest}) => ({intent, requestDigest});

test('image preparation requires an active member and a current approved cost before reserving', async t => {
  const {service, db, state} = generationServiceFixture(t);
  assert.equal((await service.prepare(creatorRequest, 'guest')).reason, 'refused');
  assert.equal((await service.prepare({...creatorRequest, actor: hex(201)}, 'member')).reason, 'invalid');
  assert.equal((await service.prepare({...creatorRequest, prompt: '🌙'.repeat(1001)}, 'member')).reason, 'invalid');
  const policy = state.policy;
  for (const override of [
    {enabled: false}, {enabled: 'true'}, {maxMicrodollars: null},
    {maxMicrodollars: 5_000_001}, {expiresAt: state.now}, {profile: 'model-name'},
  ]) {
    state.policy = {...policy, ...override};
    assert.equal((await service.prepare(creatorRequest, 'member')).reason, 'disabled');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM creator_budget_intents').get().n, 0);
  assert.equal(state.sends.length, 0);
});

test('image requests bind the member, prompt and reviewed policy to the reservation', async t => {
  const {service, db, state} = generationServiceFixture(t);
  const prepared = await preparedRequest(service);
  assert.equal(state.sends.length, 0);
  assert.equal((await service.generate({...prepared, prompt: 'A different image'}, 'member')).reason, 'request_changed');
  assert.equal((await service.generate(prepared, 'other')).reason, 'request_changed');
  assert.equal((await service.status(statusRequest(prepared), 'other')).reason, 'refused');
  state.policy.maxMicrodollars++;
  assert.equal((await service.generate(prepared, 'member')).reason, 'request_changed');
  assert.equal(state.sends.length, 0);
  assert.equal(db.prepare('SELECT SUM(reserved) AS n FROM creator_budget_intents').get().n, 1_000_000);
});

test('repeated image clicks send once and later return the privately verified result', {timeout:5000}, async t => {
  const {service, db, state} = generationServiceFixture(t);
  const prepared = await preparedRequest(service);
  const sent = Promise.withResolvers();
  const reply = Promise.withResolvers();
  state.dispatch = input => {sent.resolve(input);return reply.promise;};
  const clicks = Array.from({length:8}, () => service.generate(prepared, 'member'));
  const outbound = await sent.promise;
  assert.deepEqual(Object.keys(outbound).sort(), ['attempt','profile','prompt']);
  assert.equal(outbound.prompt, creatorRequest.prompt);
  assert.equal(outbound.profile, state.policy.profile);
  reply.resolve({attempt: outbound.attempt, resultRef: hex(501)});
  const outcomes = await Promise.all(clicks);
  assert.equal(state.sends.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM creator_budget_intents').get().n, 1);
  assert.ok(outcomes.some(result => result.state === 'succeeded' && result.resultRef === hex(501)));
  assert.ok(outcomes.every(result => result.dispatch === false));
  state.policy.enabled = false;
  assert.equal((await service.status(statusRequest(prepared), 'member')).resultRef, hex(501));
  assert.equal((await service.status(statusRequest(prepared), 'other')).reason, 'refused');
});

test('the image send rechecks the session and the claim deadline', async t => {
  const {service, state, sessions} = generationServiceFixture(t);
  const prepared = await preparedRequest(service);
  const original = sessions.get('member');
  let verified = 0;
  state.verifySession = evidence => ++verified === 1 ? original : null;
  assert.equal((await service.generate(prepared, 'member')).reason, 'refused');
  state.verifySession = evidence => sessions.get(evidence);
  state.now += 30_000;
  const expired = await service.generate(prepared, 'member');
  assert.equal(expired.state, 'expired');
  assert.equal(state.sends.length, 0);
});

test('a policy switch at the outbound boundary blocks the claimed image and keeps its charge', async t => {
  const {service, store, state, db} = generationServiceFixture(t);
  const prepared = await preparedRequest(service);
  const claim = store.claim.bind(store);
  store.claim = (...args) => {
    const result = claim(...args);
    assert.equal(result.dispatch, true);
    state.policy.enabled = false;
    return result;
  };
  assert.equal((await service.generate(prepared, 'member')).state, 'failed');
  assert.equal(state.sends.length, 0);
  assert.equal(db.prepare('SELECT SUM(reserved) AS n FROM creator_budget_intents').get().n, 1_000_000);
  assert.equal((await service.status(statusRequest(prepared), 'member')).state, 'failed');
});

test('a claim that expires before the send never starts a provider request', async t => {
  const {service, store, state} = generationServiceFixture(t);
  const prepared = await preparedRequest(service);
  const claim = store.claim.bind(store);
  store.claim = (...args) => {
    const result = claim(...args);
    state.now = Date.parse(result.expiresAt);
    return result;
  };
  assert.equal((await service.generate(prepared, 'member')).state, 'failed');
  assert.equal(state.sends.length, 0);
});

test('a lost provider reply remains uncertain and a repeated click cannot send again', async t => {
  const {service, state} = generationServiceFixture(t);
  const prepared = await preparedRequest(service);
  state.dispatch = async () => {throw new Error('Fictional connection loss');};
  assert.equal((await service.generate(prepared, 'member')).state, 'uncertain');
  assert.equal((await service.generate(prepared, 'member')).state, 'uncertain');
  assert.equal((await service.status(statusRequest(prepared), 'member')).state, 'uncertain');
  assert.equal(state.sends.length, 1);
});

test('an invalid receipt cannot expose its contents or become a successful result', async t => {
  const {service, state} = generationServiceFixture(t);
  const prepared = await preparedRequest(service);
  state.dispatch = ({attempt}) => ({attempt, resultRef:'https://example.invalid/private'});
  const result = await service.generate(prepared, 'member');
  assert.equal(result.state, 'uncertain');
  assert.equal(result.resultRef, undefined);
  assert.equal(state.sends.length, 1);
});

test('a revoked session cannot receive a result that finishes later', async t => {
  const {service, state, sessions} = generationServiceFixture(t);
  const prepared = await preparedRequest(service);
  const member = sessions.get('member');
  state.dispatch = ({attempt}) => {
    sessions.delete('member');
    return {attempt, resultRef: hex(501)};
  };
  assert.equal((await service.generate(prepared, 'member')).reason, 'refused');
  assert.equal((await service.status(statusRequest(prepared), 'member')).reason, 'refused');
  sessions.set('new-login', {...member, session: hex(203)});
  assert.equal((await service.status(statusRequest(prepared), 'new-login')).resultRef, hex(501));
  assert.equal(state.sends.length, 1);
});

const testImage = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWMQjG34DwADXwHuQa7szAAAAABJRU5ErkJggg==';
const imageSettings = {
  model:'fixture-image-model', size:'1x1', quality:'low', maxMicrodollars:100_000, expiresAt:options.now+90_000,
};
function imageReply(data = [{b64_json:testImage}], headers = {'x-request-id':'req_fixtureimage'}) {
  return Response.json({data}, {headers});
}

function openAiServiceFixture(t, overrides = {}) {
  const storage = fixture();
  t.after(() => storage.db.close());
  const sends = [], saved = [];
  const member = {creatorAllowed:true, actor:hex(601), session:hex(602), expiresAt:options.now+90_000};
  const adapter = createOpenAiImageAdapter({
    settings:{...imageSettings, ...overrides.settings}, apiKey:'fixture-private-token', clock:()=>options.now,
    fetcher(url, init) {
      sends.push({url, init});
      return overrides.fetcher ? overrides.fetcher(url, init) : imageReply();
    },
    async normalizePng(bytes) {return bytes;},
    async savePrivatePng(input) {
      saved.push(input);
      const {actor, intent, digest, attempt, sha256} = input;
      return {actor, intent, digest, attempt, sha256, persisted:true, resultRef:hex(603), ...overrides.receipt};
    },
  });
  const service = createCreatorGenerationService({
    store:new CreatorGenerationStore(storage), clock:()=>options.now,
    verifySession:evidence=>evidence==='member' ? member : null,
    readPolicy:()=>({...adapter.pricing, enabled:true}),
    sendImage:adapter.sendImage, verifyReceipt:adapter.verifyReceipt,
  });
  return {service, sends, saved};
}

test('one priced OpenAI image request stores a verified private result and survives a replay', async t => {
  const {service, sends, saved} = openAiServiceFixture(t);
  const prepared = await preparedRequest(service);
  assert.equal(sends.length, 0);
  const results = await Promise.all([service.generate(prepared, 'member'), service.generate(prepared, 'member')]);
  assert.equal(sends.length, 1);
  const [{url, init}] = sends;
  assert.equal(url, 'https://api.openai.com/v1/images/generations');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers.Authorization, 'Bearer fixture-private-token');
  assert.deepEqual(JSON.parse(init.body), {
    model:imageSettings.model, size:'1x1', quality:'low', n:1, output_format:'png', prompt:creatorRequest.prompt,
  });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].actor, hex(601));
  assert.equal(saved[0].attempt, init.headers['X-Client-Request-Id']);
  assert.equal(saved[0].type, 'image/png');
  assert.equal(saved[0].providerRequestId, 'req_fixtureimage');
  assert.deepEqual(saved[0].bytes, Buffer.from(testImage, 'base64'));
  assert.ok(results.some(result => result.state === 'succeeded' && result.resultRef === hex(603)));
  const lookup = await service.status(statusRequest(prepared), 'member');
  assert.equal(lookup.resultRef, hex(603));
  assert.equal(JSON.stringify(lookup).includes(testImage), false);
});

test('wrong image shape, unavailable request evidence and unsafe bytes never reach private storage', async t => {
  const scenarios = [
    ['only a URL', () => imageReply([{url:'https://example.invalid/image'}])],
    ['multiple images', () => imageReply([{b64_json:testImage}, {b64_json:testImage}])],
    ['missing receipt identifier', () => imageReply(undefined, {})],
    ['malformed bytes', () => imageReply([{b64_json:'YWJjZA=='}])],
    ['oversized response', () => new Response(' '.repeat(6 * 1024 * 1024))],
    ['rate limited', () => Response.json({error:{code:'rate_limit'}}, {status:429})],
    ['redirected', () => new Response(null, {status:307, headers:{Location:'https://example.invalid'}})],
  ];
  for (const [name, fetcher] of scenarios) {
    await t.test(name, async fixture => {
      const {service, sends, saved} = openAiServiceFixture(fixture, {fetcher});
      const prepared = await preparedRequest(service);
      assert.equal((await service.generate(prepared, 'member')).state, 'uncertain');
      assert.equal(sends.length, 1);
      assert.equal(saved.length, 0);
    });
  }
});

test('a reply with dimensions outside the priced profile cannot be stored', async t => {
  const {service, sends, saved} = openAiServiceFixture(t, {settings:{size:'2x1'}});
  const prepared = await preparedRequest(service);
  assert.equal((await service.generate(prepared, 'member')).state, 'uncertain');
  assert.equal(sends.length, 1);
  assert.equal(saved.length, 0);
});

test('private storage acknowledgement must match the original image and member', async t => {
  const {service, saved} = openAiServiceFixture(t, {receipt:{actor:hex(999)}});
  const prepared = await preparedRequest(service);
  const result = await service.generate(prepared, 'member');
  assert.equal(result.state, 'uncertain');
  assert.equal(result.resultRef, undefined);
  assert.equal(saved.length, 1);
});

test('one provider timeout preserves uncertainty without another dispatch', async t => {
  const {service, sends, saved} = openAiServiceFixture(t, {
    settings:{timeoutMs:10},
    fetcher:()=>new Promise(()=>{}),
  });
  const prepared = await preparedRequest(service);
  assert.equal((await service.generate(prepared, 'member')).state, 'uncertain');
  assert.equal((await service.generate(prepared, 'member')).state, 'uncertain');
  assert.equal(sends.length, 1);
  assert.equal(saved.length, 0);
});

function privatePreviewFixture(t, {durable = false} = {}) {
  const directory = durable ? mkdtempSync(join(tmpdir(), 'meme-command-preview-')) : null;
  const path = directory ? join(directory, 'ledger.sqlite') : ':memory:';
  const calls = [];
  const member = {creatorAllowed: true, actor: hex(801), session: hex(802), expiresAt: options.now + 90_000};
  const sessions = new Map([['member', member], ['other member', {...member, actor: hex(803), session: hex(804)}]]);
  const state = {now: options.now, enabled: true, results: {prompt: false, image: false}};
  const usage = {input_tokens: 35, input_tokens_details: {text_tokens: 35, image_tokens: 0},
    output_tokens: 500, total_tokens: 535};
  state.usage = usage;
  let storage = fixture(path);
  t.after(() => {
    storage.db.close();
    if (directory) rmSync(directory, {recursive: true, force: true});
  });
  function open() {
    return createCreatorPrivatePreview({storage, scope: {...creatorRequest, actor: member.actor},
      clock: () => state.now, retentionMs: 10_000, isEnabled: () => state.enabled,
      verifySession(evidence) {
        state.onSession?.();
        return sessions.get(evidence);
      },
      settings: {...imageSettings, complexity: 'low', usageRates: {textInput: 5, imageOutput: 30}},
      apiKey: 'fixture-private-token', normalizePng: bytes => bytes,
      fetcher(url, init) {
        assert.equal(init.redirect, 'error');
        const body = JSON.parse(init.body);
        if (url === 'https://api.openai.com/v1/moderations') {
          assert.equal(body.model, 'omni-moderation-2024-09-26');
          const stage = typeof body.input === 'string' ? 'prompt' : 'image';
          assert.deepEqual(body.input, stage === 'prompt' ? creatorRequest.prompt : [
            {type: 'image_url', image_url: {url: 'data:image/png;base64,' + testImage}},
          ]);
          calls.push(stage);
          if (stage === 'prompt') state.afterPrompt?.();
          return Response.json({model: body.model, results: [{flagged: state.results[stage]}]});
        }
        assert.equal(url, 'https://api.openai.com/v1/images/generations');
        assert.equal(body.complexity, 'low');
        assert.equal(Object.hasOwn(body, 'safety_identifier'), false);
        calls.push('generate');
        return Response.json({data: [{b64_json: testImage}], usage: state.usage}, {
          headers: {'x-request-id': 'req_fixturepreview'},
        });
      },
    });
  }
  return {preview: open(), calls, state, sessions, get db() { return storage.db; },
    purge(resultRef) {
      return new CreatorPrivateImageStore(new CreatorGenerationStore(storage), {
        retentionMs: 10_000, clock: () => state.now,
      }).purgeExpired(resultRef);
    },
    reopen() {
      storage.db.close();
      storage = fixture(path);
      return open();
    },
  };
}

test('one approved preview survives reopening and delivers only to the signed-in owner until expiry', async t => {
  const run = privatePreviewFixture(t, {durable: true});
  const {preview, calls, state, sessions} = run;
  assert.equal((await preview.prepare(creatorRequest, 'other member')).reason, 'refused');
  assert.equal((await preview.prepare({...creatorRequest, prompt: 'Another prompt'}, 'member')).reason, 'refused');
  const prepared = await preparedRequest(preview);
  assert.deepEqual(calls, []);
  const outcomes = await Promise.all(Array.from({length: 8}, () => preview.generate(prepared, 'member')));
  const completed = outcomes.find(result => result.state === 'succeeded');
  assert.ok(completed);
  assert.deepEqual(calls, ['prompt', 'generate', 'image']);
  assert.equal(run.db.prepare('SELECT reported_usd_micros FROM creator_private_images').get().reported_usd_micros, 15_175);
  assert.equal(run.purge(completed.resultRef), false);

  const reopened = run.reopen();
  const request = statusRequest(prepared);
  assert.equal((await reopened.generate(prepared, 'member')).resultRef, completed.resultRef);
  assert.equal((await reopened.readImage(request, 'other member')).status, 404);
  assert.equal((await reopened.readImage({...request, resultRef: completed.resultRef}, 'member')).status, 404);
  const owner = await reopened.readImage(request, 'member');
  assert.equal(owner.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(owner.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await owner.arrayBuffer()), Buffer.from(testImage, 'base64'));
  state.enabled = false;
  assert.equal((await reopened.readImage(request, 'member')).status, 404);
  state.enabled = true;
  const member = sessions.get('member');
  sessions.delete('member');
  assert.equal((await reopened.readImage(request, 'member')).status, 404);
  sessions.set('member', member);
  state.now += 10_000;
  assert.equal((await reopened.readImage(request, 'member')).status, 404);
  assert.equal(run.purge(completed.resultRef), true);
  assert.equal(run.db.prepare('SELECT COUNT(*) AS n FROM creator_private_image_chunks').get().n, 0);
  assert.deepEqual(calls, ['prompt', 'generate', 'image']);
});

test('moderation and a fresh permission check gate the only paid attempt and private attachment', async t => {
  const scenarios = [
    ['blocked prompt', run => {run.state.results.prompt = true;}, ['prompt'], 'failed'],
    ['unproved prompt', run => {run.state.results.prompt = undefined;}, ['prompt'], 'failed'],
    ['revoked after prompt', run => {run.state.afterPrompt = () => run.sessions.delete('member');}, ['prompt'], undefined],
    ['claim expired after prompt', run => {run.state.afterPrompt = () => {run.state.now += 30_000;};}, ['prompt'], 'failed'],
    ['disabled after prompt', run => {run.state.afterPrompt = () => {run.state.enabled = false;};}, ['prompt'], 'failed'],
    ['blocked image', run => {run.state.results.image = true;}, ['prompt', 'generate', 'image'], 'failed'],
    ['unproved image', run => {run.state.results.image = null;}, ['prompt', 'generate', 'image'], 'uncertain'],
    ['unproved usage', run => {run.state.usage = undefined;}, ['prompt', 'generate'], 'uncertain'],
    ['usage above reservation', run => {
      run.state.usage = {...run.state.usage, output_tokens: 4_000, total_tokens: 4_035};
    }, ['prompt', 'generate'], 'uncertain'],
  ];
  for (const [label, arrange, calls, state] of scenarios) {
    await t.test(label, async child => {
      const run = privatePreviewFixture(child);
      const prepared = await preparedRequest(run.preview);
      arrange(run);
      assert.equal((await run.preview.generate(prepared, 'member')).state, state);
      await run.preview.generate(prepared, 'member');
      assert.deepEqual(run.calls, calls);
      assert.equal(run.db.prepare('SELECT COUNT(*) AS n FROM creator_private_images').get().n, 0);
    });
  }
});

test('expiry during a private attachment read discards the loaded bytes', async t => {
  const run = privatePreviewFixture(t);
  const prepared = await preparedRequest(run.preview);
  assert.equal((await run.preview.generate(prepared, 'member')).state, 'succeeded');
  let checks = 0;
  run.state.onSession = () => {
    if (++checks === 3) run.state.now += 10_000;
  };
  const response = await run.preview.readImage(statusRequest(prepared), 'member');
  assert.equal(response.status, 404);
  assert.equal((await response.arrayBuffer()).byteLength, 0);
});

test('an unconfirmed image result is visible only to the active owner of the matching request', async t => {
  const run = privatePreviewFixture(t, {durable: true});
  const prepared = await preparedRequest(run.preview);
  run.state.usage = undefined;
  assert.equal((await run.preview.generate(prepared, 'member')).state, 'uncertain');
  const reopened = run.reopen();
  const request = statusRequest(prepared);
  const owner = await reopened.readImage(request, 'member');
  assert.equal(owner.status, 404);
  assert.equal(owner.headers.get('X-Federation-Image-Result'), 'unconfirmed');
  assert.equal(owner.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await owner.arrayBuffer()).byteLength, 0);
  for (const response of [
    await reopened.readImage(request, 'other member'),
    await reopened.readImage(request, 'signed out'),
    await reopened.readImage({...request, requestDigest: hex(900)}, 'member'),
  ]) {
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('X-Federation-Image-Result'), null);
  }
  const member = run.sessions.get('member');
  run.sessions.delete('member');
  assert.equal((await reopened.readImage(request, 'member')).headers.get('X-Federation-Image-Result'), null);
  run.sessions.set('member', member);
  run.state.enabled = false;
  assert.equal((await reopened.readImage(request, 'member')).headers.get('X-Federation-Image-Result'), null);
  run.state.enabled = true;
  // The session can outlive the reviewed price and request window.
  member.expiresAt = imageSettings.expiresAt + 60_000;
  run.state.now = imageSettings.expiresAt;
  assert.equal((await reopened.readImage(request, 'member')).headers.get('X-Federation-Image-Result'), null);
  assert.deepEqual(run.calls, ['prompt', 'generate']);
});

test('a partial chunk write rolls back and altered chunks cannot recreate the saved asset', t => {
  const storage = fixture();
  t.after(() => storage.db.close());
  const jobs = new CreatorGenerationStore(storage);
  const images = new CreatorPrivateImageStore(jobs, {retentionMs: 10_000, clock: () => options.now});
  const bytes = Buffer.alloc(512 * 1024 + 1, 23);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const asset = {...claim, bytes, sha256, type: 'image/png', reportedMicrodollars: 15_175};
  jobs.prepare(priced, options);
  jobs.claim(claim, options);
  storage.db.exec(`CREATE TRIGGER fail_second_chunk BEFORE INSERT ON creator_private_image_chunks
    WHEN new.ordinal = 1 BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END;`);
  assert.throws(() => images.save(asset), /fixture write failure/);
  assert.equal(storage.db.prepare('SELECT COUNT(*) AS n FROM creator_private_images').get().n, 0);
  assert.equal(storage.db.prepare('SELECT COUNT(*) AS n FROM creator_private_image_chunks').get().n, 0);
  storage.db.exec('DROP TRIGGER fail_second_chunk');
  const stored = images.save(asset);
  assert.equal(images.save(asset).resultRef, stored.resultRef);
  assert.equal(images.load(stored.resultRef), null);
  jobs.complete({...completed, resultRef: stored.resultRef}, {receiptVerified: true, now: options.now});
  assert.deepEqual(images.load(stored.resultRef).bytes, bytes);
  storage.db.prepare('UPDATE creator_private_image_chunks SET payload = ? WHERE ordinal = 1').run(Buffer.from([24]));
  assert.equal(images.load(stored.resultRef), null);
});
