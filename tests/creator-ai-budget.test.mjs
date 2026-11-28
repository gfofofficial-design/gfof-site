import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Worker} from 'node:worker_threads';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CreatorBudgetLedger,centralBudgetWindow} from '../workers/creator-budget-review/ledger.mjs';

function fixture(path=':memory:') {
  const db=new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=10000');
  return {db,sql:{exec(query,...args) {
    const statement=db.prepare(query);
    if (/^SELECT/.test(query)) {const rows=statement.all(...args);return {toArray:()=>rows};}
    statement.run(...args);return {toArray:()=>[]};
  }},transactionSync(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {const value=fn();db.exec('COMMIT');return value;}
    catch(error) {db.exec('ROLLBACK');throw error;}
  }};
}
const hex=n=>n.toString(16).padStart(64,'0');
const input=(n,actor=n,cost=1_000_000)=>({intent:hex(n),actor:hex(actor),digest:hex(1000+n),maxMicrodollars:cost});
const clock={enabled:true,now:Date.parse('2026-11-28T15:00:00Z')};

test('default-off and malformed requests cannot reserve budget',()=>{
  const s=fixture();try {
    const ledger=new CreatorBudgetLedger(s);
    for(const enabled of [undefined,false,'true',1]) assert.equal(ledger.reserve(input(1),{...clock,enabled}).reason,'disabled');
    for(const change of [{actor:{}},{intent:'bad'},{digest:null},{maxMicrodollars:0},
      {maxMicrodollars:0.5},{maxMicrodollars:5_000_001},{prompt:'Private text'}]) {
      assert.equal(ledger.reserve({...input(1),...change},clock).reason,'invalid');
    }
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM creator_budget_intents').get().n,0);
  } finally {s.db.close();}
});

test('shared $5 ceiling refuses overspend and replay never authorizes dispatch twice',()=>{
  const s=fixture();try {
    const ledger=new CreatorBudgetLedger(s);
    for(let n=1;n<=5;n++) assert.equal(ledger.reserve(input(n),clock).dispatch,true);
    assert.equal(ledger.reserve(input(6),clock).reason,'daily_limit');
    assert.equal(ledger.reserve(input(1),clock).reason,'duplicate');
    assert.equal(ledger.reserve({...input(1),actor:hex(20)},clock).reason,'conflict');
    assert.equal(ledger.reserve({...input(1),digest:hex(20)},clock).reason,'conflict');
    assert.equal(ledger.reserve({...input(1),maxMicrodollars:500},clock).reason,'conflict');
    assert.equal(s.db.prepare('SELECT SUM(reserved) AS used FROM creator_budget_intents').get().used,5_000_000);
  } finally {s.db.close();}
});

test('three member attempts share the global allowance and failed work gets no refund',()=>{
  const s=fixture();try {
    const a=new CreatorBudgetLedger(s);
    for(let n=1;n<=3;n++) assert.equal(a.reserve(input(n,1,10_000),clock).dispatch,true);
    const b=new CreatorBudgetLedger(s);
    assert.equal(b.reserve(input(4,1,10_000),clock).reason,'member_limit');
    assert.equal(b.reserve(input(5,2,10_000),clock).remainingMicrodollars,4_960_000);
    assert.equal(b.reserve(input(1,1,10_000),clock).dispatch,false);
  } finally {s.db.close();}
});

test('Central midnight, spring-forward and fall-back use actual calendar boundaries',()=>{
  for(const [at,day,reset] of [
    ['2026-11-29T05:59:59.999Z','2026-11-28','2026-11-29T06:00:00.000Z'],
    ['2026-11-29T06:00:00.000Z','2026-11-29','2026-11-30T06:00:00.000Z'],
    ['2026-03-08T06:00:00.000Z','2026-03-08','2026-03-09T05:00:00.000Z'],
    ['2026-11-01T05:00:00.000Z','2026-11-01','2026-11-02T06:00:00.000Z'],
  ]) assert.deepEqual(centralBudgetWindow(Date.parse(at)),{day,resetsAt:reset});
  assert.throws(()=>centralBudgetWindow(NaN));
});

test('new Central day grants fresh allowance without replaying old intent keys',()=>{
  const s=fixture();try {
    const ledger=new CreatorBudgetLedger(s);
    assert.equal(ledger.reserve(input(1,1,5_000_000),clock).dispatch,true);
    const next={...clock,now:Date.parse('2026-11-29T06:00:00Z')};
    assert.equal(ledger.reserve(input(1,1,5_000_000),next).reason,'duplicate');
    assert.equal(ledger.reserve(input(2,1,5_000_000),next).dispatch,true);
  } finally {s.db.close();}
});

test('a closed and reopened database preserves lost-confirmation reservations',()=>{
  const dir=mkdtempSync(join(tmpdir(),'creator-budget-'));const path=join(dir,'ledger.sqlite');
  try {
    let s=fixture(path);assert.equal(new CreatorBudgetLedger(s).reserve(input(1,1,5_000_000),clock).dispatch,true);s.db.close();
    s=fixture(path);try {
      const ledger=new CreatorBudgetLedger(s);
      assert.equal(ledger.reserve(input(1,1,5_000_000),clock).reason,'duplicate');
      assert.equal(ledger.reserve(input(2),clock).reason,'daily_limit');
    } finally {s.db.close();}
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('clock rollback and storage faults fail closed and failed insert rolls back the clock',()=>{
  const s=fixture();try {
    const ledger=new CreatorBudgetLedger(s);
    assert.equal(ledger.reserve(input(1),clock).dispatch,true);
    assert.equal(ledger.reserve(input(2),{...clock,now:clock.now-1}).reason,'unavailable');
    const exec=s.sql.exec;
    s.sql.exec=(query,...args)=>{if(query.includes('INSERT INTO creator_budget_intents'))throw Error('Synthetic disk failure');return exec(query,...args);};
    assert.equal(ledger.reserve(input(2),{...clock,now:clock.now+1000}).reason,'unavailable');
    s.sql.exec=exec;
    assert.equal(s.db.prepare('SELECT last_ms FROM creator_budget_clock').get().last_ms,clock.now);
    assert.equal(ledger.reserve(input(2),clock).dispatch,true);
  } finally {s.db.close();}
});

for (const duplicate of [false,true]) test(duplicate ?
  'concurrent duplicate delivery across independent SQLite connections permits one dispatch' :
  'independent concurrent SQLite connections admit only five $1 requests', {timeout:10000}, async()=>{
  const dir=mkdtempSync(join(tmpdir(),'creator-budget-parallel-'));const path=join(dir,'ledger.sqlite');
  const workers=[];
  try {
    const s=fixture(path);s.db.exec('PRAGMA journal_mode=WAL');new CreatorBudgetLedger(s);s.db.close();
    const source=`const {parentPort,workerData}=require('node:worker_threads');
      const {DatabaseSync}=require('node:sqlite');const fixture=${fixture.toString()};
      import(workerData.module).then(({CreatorBudgetLedger})=>{
        const s=fixture(workerData.path);try{
          const value=new CreatorBudgetLedger(s).reserve(workerData.input,workerData.clock);
          parentPort.postMessage(value);
        }finally{s.db.close();}
      }).catch(error=>{throw error;});`;
    const results=await Promise.all(Array.from({length:12},(_,n)=>new Promise((resolve,reject)=>{
      const worker=new Worker(source,{eval:true,workerData:{path,input:input(duplicate ? 1 : n+1),clock,
        module:new URL('../workers/creator-budget-review/ledger.mjs',import.meta.url).href}});
      workers.push(worker);worker.once('message',resolve);worker.once('error',reject);
      worker.once('exit',code=>{if(code)reject(Error('Worker exited '+code));});
    })));
    assert.equal(results.filter(r=>r.dispatch).length,duplicate ? 1 : 5);
    assert.equal(results.filter(r=>r.reason===(duplicate ? 'duplicate' : 'daily_limit')).length,duplicate ? 11 : 7);
    const check=fixture(path);try {
      assert.equal(check.db.prepare('SELECT SUM(reserved) AS used FROM creator_budget_intents').get().used,duplicate ? 1_000_000 : 5_000_000);
    } finally {check.db.close();}
  } finally {await Promise.all(workers.map(w=>w.terminate()));rmSync(dir,{recursive:true,force:true});}
});
