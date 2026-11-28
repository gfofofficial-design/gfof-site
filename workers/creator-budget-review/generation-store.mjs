import {CreatorBudgetLedger} from './ledger.mjs';

const hash = /^[a-f0-9]{64}$/;
const matches = (value,keys,hashKeys=keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...keys].sort().join(',') &&
  hashKeys.every(key => typeof value[key] === 'string' && hash.test(value[key]));
const identity = ['actor','intent','digest'];
const deny = reason => ({dispatch:false,reason});

// Internal, synchronous storage API only. Authentication, provider receipt
// verification, private assets and model calls belong to the later service.
export class CreatorGenerationStore {
  constructor(storage) {
    this.storage = storage;
    this.budget = new CreatorBudgetLedger(storage);
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS creator_generation_jobs (
      intent TEXT PRIMARY KEY REFERENCES creator_budget_intents(intent),
      actor TEXT NOT NULL, digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN('reserved','dispatched','uncertain','succeeded','failed','expired')),
      created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL,
      attempt TEXT, result_ref TEXT,
      CHECK(expires_ms>created_ms),
      CHECK((state IN('reserved','expired') AND attempt IS NULL AND result_ref IS NULL)
        OR (state IN('dispatched','uncertain','failed') AND attempt IS NOT NULL AND result_ref IS NULL)
        OR (state='succeeded' AND attempt IS NOT NULL AND result_ref IS NOT NULL))
    )`);
  }

  clock(now) {
    if (!Number.isSafeInteger(now) || now<0) throw Error('Invalid clock');
    const sql=this.storage.sql;
    const row=sql.exec('SELECT last_ms FROM creator_budget_clock WHERE id=1').toArray()[0];
    if (!row || !Number.isSafeInteger(row.last_ms) || now<row.last_ms) throw Error('Clock moved backwards');
    sql.exec('UPDATE creator_budget_clock SET last_ms=? WHERE id=1',now);
  }

  row(input) {
    const row=this.storage.sql.exec('SELECT * FROM creator_generation_jobs WHERE intent=?',input.intent).toArray()[0];
    // Missing and foreign records deliberately share one refusal response.
    if (!row || row.actor!==input.actor || row.digest!==input.digest) return null;
    return row;
  }

  view(row) {
    return {dispatch:false,reason:'recorded',state:row.state,retryAllowed:false,
      expiresAt:new Date(row.expires_ms).toISOString(),
      ...(row.state==='succeeded' ? {resultRef:row.result_ref} : {})};
  }

  prepare(input,{enabled=false,sessionValid=false,now=Date.now()}={}) {
    if (sessionValid!==true) return deny('refused');
    const result=this.budget.reserve(input,{enabled,now,onReserved:window=>{
      this.storage.sql.exec(`INSERT INTO creator_generation_jobs
        (intent,actor,digest,state,created_ms,expires_ms) VALUES(?,?,?,'reserved',?,?)`,
        input.intent,input.actor,input.digest,now,Math.min(now+30_000,Date.parse(window.resetsAt)));
    }});
    if (result.dispatch) return this.status({actor:input.actor,intent:input.intent,digest:input.digest},{sessionValid,now});
    if (result.reason==='duplicate') return this.status({actor:input.actor,intent:input.intent,digest:input.digest},{sessionValid,now});
    return result;
  }

  status(input,{sessionValid=false,now=Date.now()}={}) {
    if (sessionValid!==true || !matches(input,identity)) return deny('refused');
    try {
      return this.storage.transactionSync(()=>{
        const row=this.row(input);if(!row)return deny('refused');
        this.clock(now);
        if(row.state==='reserved' && now>=row.expires_ms) {
          this.storage.sql.exec("UPDATE creator_generation_jobs SET state='expired' WHERE intent=?",input.intent);
          row.state='expired';
        }
        return this.view(row);
      });
    }catch{return deny('unavailable');}
  }

  claim(input,{enabled=false,sessionValid=false,now=Date.now()}={}) {
    if(enabled!==true)return deny('disabled');
    if(sessionValid!==true || !matches(input,[...identity,'attempt']))return deny('refused');
    try {
      return this.storage.transactionSync(()=>{
        const row=this.row(input);if(!row)return deny('refused');
        this.clock(now);
        if(row.state!=='reserved')return this.view(row);
        if(now>=row.expires_ms) {
          this.storage.sql.exec("UPDATE creator_generation_jobs SET state='expired' WHERE intent=?",input.intent);
          return this.view({...row,state:'expired'});
        }
        this.storage.sql.exec("UPDATE creator_generation_jobs SET state='dispatched',attempt=? WHERE intent=?",input.attempt,input.intent);
        return {dispatch:true,reason:'claimed',attempt:input.attempt,expiresAt:new Date(row.expires_ms).toISOString()};
      });
    }catch{return deny('unavailable');}
  }

  complete(input,{receiptVerified=false,now=Date.now()}={}) {
    // Only a trusted provider adapter may mark success or definite failure.
    const keys=[...identity,'attempt','outcome',...(input?.outcome==='succeeded'?['resultRef']:[])];
    if(receiptVerified!==true || !input || !['succeeded','failed','uncertain'].includes(input.outcome) ||
      !matches(input,keys,keys.filter(key=>key!=='outcome')))return deny('refused');
    try {
      return this.storage.transactionSync(()=>{
        const row=this.row(input);if(!row || row.attempt!==input.attempt)return deny('refused');
        this.clock(now);
        if(row.state==='succeeded' || row.state==='failed') {
          if(row.state!==input.outcome || (row.state==='succeeded' && row.result_ref!==input.resultRef))return deny('conflict');
          return this.view(row);
        }
        if(!['dispatched','uncertain'].includes(row.state))return deny('refused');
        this.storage.sql.exec('UPDATE creator_generation_jobs SET state=?,result_ref=? WHERE intent=?',
          input.outcome,input.resultRef??null,input.intent);
        return this.view({...row,state:input.outcome,result_ref:input.resultRef??null});
      });
    }catch{return deny('unavailable');}
  }
}
