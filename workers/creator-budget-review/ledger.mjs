// Review-only storage component. No HTTP entry point, provider or deployment.
// The trusted caller must verify identity, session and a priced request ceiling.
export const DAILY_MICRODOLLARS = 5_000_000;
export const MEMBER_DAILY_REQUESTS = 3;
const hash = /^[a-f0-9]{64}$/;
const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
});
function integer(value, min, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}
function dayAt(now) {
  const parts = Object.fromEntries(formatter.formatToParts(now).map(p => [p.type,p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
export function centralBudgetWindow(now) {
  if (!integer(now, 0, 8_000_000_000_000_000)) throw Error('Invalid server clock');
  const day = dayAt(now);
  // Search the actual zoned day boundary; fixed 24-hour resets fail at DST.
  let low = now, high = now + 27 * 60 * 60 * 1000;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (dayAt(middle) === day) low = middle; else high = middle;
  }
  return {day, resetsAt: new Date(high).toISOString()};
}

export class CreatorBudgetLedger {
  constructor(storage) {
    this.storage = storage;
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS creator_budget_clock (
      id INTEGER PRIMARY KEY CHECK(id=1), last_ms INTEGER NOT NULL CHECK(last_ms>=0)
    )`);
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS creator_budget_intents (
      intent TEXT PRIMARY KEY, actor TEXT NOT NULL, digest TEXT NOT NULL,
      day TEXT NOT NULL, reserved INTEGER NOT NULL CHECK(reserved BETWEEN 1 AND 5000000),
      created_ms INTEGER NOT NULL CHECK(created_ms>=0)
    )`);
    storage.sql.exec('CREATE INDEX IF NOT EXISTS creator_budget_day_actor ON creator_budget_intents(day,actor)');
  }

  reserve(input, {enabled = false, now = Date.now(), onReserved} = {}) {
    const deny = reason => ({dispatch:false, reason});
    if (enabled !== true) return deny('disabled');
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).sort().join(',') !== 'actor,digest,intent,maxMicrodollars' ||
        !['actor','intent','digest'].every(key => typeof input[key] === 'string' && hash.test(input[key])) ||
        !integer(input.maxMicrodollars, 1, DAILY_MICRODOLLARS)) return deny('invalid');
    try {
      const window = centralBudgetWindow(now);
      return this.storage.transactionSync(() => {
        const sql = this.storage.sql;
        const clock = sql.exec('SELECT last_ms FROM creator_budget_clock WHERE id=1').toArray()[0];
        if (clock && (!integer(clock.last_ms,0) || now < clock.last_ms)) throw Error('Clock moved backwards');
        sql.exec(`INSERT INTO creator_budget_clock(id,last_ms) VALUES(1,?)
          ON CONFLICT(id) DO UPDATE SET last_ms=excluded.last_ms`, now);
        // Intent keys are global and never reset with the day. Replays cannot
        // receive another dispatch permission, even after a lost response.
        const old = sql.exec('SELECT actor,digest,reserved FROM creator_budget_intents WHERE intent=?', input.intent).toArray()[0];
        if (old) {
          return deny(old.actor === input.actor && old.digest === input.digest &&
            old.reserved === input.maxMicrodollars ? 'duplicate' : 'conflict');
        }
        const total = sql.exec(`SELECT COALESCE(SUM(reserved),0) AS used,
          COUNT(*) AS requests FROM creator_budget_intents WHERE day=?`,window.day).toArray()[0];
        if (!integer(total.used,0,DAILY_MICRODOLLARS) || !integer(total.requests,0)) throw Error('Invalid ledger');
        if (total.used + input.maxMicrodollars > DAILY_MICRODOLLARS) {
          return {...deny('daily_limit'), ...window};
        }
        const member = sql.exec('SELECT COUNT(*) AS n FROM creator_budget_intents WHERE day=? AND actor=?',
          window.day,input.actor).toArray()[0];
        if (!integer(member.n,0)) throw Error('Invalid member ledger');
        if (member.n >= MEMBER_DAILY_REQUESTS) return {...deny('member_limit'), ...window};
        sql.exec(`INSERT INTO creator_budget_intents(intent,actor,digest,day,reserved,created_ms)
          VALUES(?,?,?,?,?,?)`,input.intent,input.actor,input.digest,window.day,input.maxMicrodollars,now);
        // A trusted store can atomically attach its durable job. Async work is
        // forbidden here; no provider call belongs inside this transaction.
        if (onReserved !== undefined) {
          if (typeof onReserved !== 'function') throw Error('Invalid reservation observer');
          const observed = onReserved(window);
          if (observed && typeof observed.then === 'function') throw Error('Async reservation observer');
        }
        // Charge the full ceiling permanently. Timeouts and missing receipts
        // never refund capacity. Actual provider cost must fit this ceiling.
        return {dispatch:true, reason:'reserved', ...window,
          reservedMicrodollars:input.maxMicrodollars,
          remainingMicrodollars:DAILY_MICRODOLLARS-total.used-input.maxMicrodollars};
      });
    } catch {
      return deny('unavailable');
    }
  }
}
