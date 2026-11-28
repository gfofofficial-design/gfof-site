import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Worker} from 'node:worker_threads';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CreatorGenerationStore} from '../workers/creator-budget-review/generation-store.mjs';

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
