import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mountSwapPage, formatPriceImpact} from '../assets/federation/swap/swap-page.mjs';
import {GFOF, SOL, USDC, QUOTE_MAX_AGE_MS} from '../assets/federation/swap/quote-core.mjs';
import {QUOTE_TOKENS} from '../assets/federation/swap/token-registry.mjs';

const html = readFileSync(new URL('../swap.html', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
const good = (change = {}) => new Response(JSON.stringify({inputMint: SOL.mint, outputMint: GFOF.mint, inAmount: '10000000', outAmount: '47504969523', swapMode: 'ExactIn', router: 'okx', feeBps: 10, transaction: null, ...change}), {headers: {'content-type': 'application/json'}});
function fixture(fetchImpl = async () => good(), walletOptions, quoteOptions = {}) {
  const nodes = new Map(), calls = []; let doc;
  class Element {
    constructor() { this.events = new Map(); this.attributes = {}; this.value = ''; this.textContent = ''; }
    replaceChildren() { this.options = []; this.value = ''; }
    append(option) { this.options.push(option); if (this.options.length === 1) this.value = option.value; }
    setAttribute(k, v) { this.attributes[k] = String(v); } getAttribute(k) { return this.attributes[k] ?? null; }
    removeAttribute(k) { delete this.attributes[k]; }
    contains(node) { return node === this || node?.parentElement === this; }
    addEventListener(k, f) { this.events.set(k, f); } removeEventListener(k) { this.events.delete(k); }
    emit(k) { return this.events.get(k)?.({preventDefault() {}}); } focus() { doc.activeElement = this; }
    select() { this.selected = true; }
  }
  for (const match of html.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    assert.equal(nodes.has(match[1]), false); const n = new Element();
    n.hidden = /\shidden(?:\s|>)/.test(match[0]); n.disabled = /\sdisabled(?:\s|>)/.test(match[0]); nodes.set(match[1], n);
  }
  const result = html.match(/<section id="swap-result"[^>]*>[\s\S]*?<\/section>/)[0];
  for (const match of result.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    if (match[1] !== 'swap-result') nodes.get(match[1]).parentElement = nodes.get('swap-result');
  }
  doc = new Element(); doc.getElementById = id => nodes.get(id); doc.defaultView = new Element();
  for (const id of ['swap-from', 'swap-to']) {
    const block = html.match(new RegExp('<select id="' + id + '"[^>]*>([\\s\\S]*?)</select>'))[1];
    const select = nodes.get(id); select.options = [];
    for (const match of block.matchAll(/<option value="([^"]+)"([^>]*)>([^<]+)<\/option>/g)) {
      const option = new Element(); option.value = match[1]; option.textContent = match[3]; option.disabled = match[2].includes('disabled');
      select.options.push(option); if (match[2].includes('selected')) select.value = option.value;
    }
  }
  doc.createElement = () => new Element();
  const api = mountSwapPage(doc, {...quoteOptions, walletOptions, fetchImpl: (...args) => { calls.push(args); return fetchImpl(...args); }});
  return {doc, api, calls, get: id => nodes.get(id)};
}

test('page initialization enables quote checks only and requests nothing', () => {
  const f = fixture(); assert.equal(f.calls.length, 0); assert.equal(f.get('swap-check').disabled, false);
  assert.equal(f.get('swap-trade').disabled, true); assert.equal(f.get('swap-result').hidden, true);
  assert.match(f.get('swap-message').textContent, /Trading is closed/); f.api.dispose();
});

test('the tool handoff preselects only an explicit reviewed pair and waits for user input', () => {
  const search = '?inputMint='+SOL.mint+'&outputMint='+USDC.mint+'&amount=999&taker=untrusted';
  const f = fixture(async () => good(), undefined, {search});
  assert.equal(f.get('swap-from').value,'SOL');
  assert.equal(f.get('swap-to').value,'USDC');
  assert.equal(f.get('swap-amount').value,'');
  assert.match(f.get('swap-handoff-note').textContent,/SOL → USDC selected from the link/);
  f.doc.defaultView.emit('pageshow');
  assert.equal(f.get('swap-handoff-note').hidden,false);
  assert.equal(f.get('swap-research').getAttribute('href'),'https://dossiertrack.co/token-structure?mint='+USDC.mint);
  assert.equal(f.calls.length,0);
  f.api.dispose();
  const invalid = fixture(async () => good(), undefined, {search:'?outputMint=unreviewed'});
  assert.match(invalid.get('swap-handoff-note').textContent,/linked token pair is unavailable/);
  assert.equal(invalid.calls.length,0);
  invalid.api.dispose();
});

test('copying a quote includes exact mints, missing costs and receipt time without another request', async () => {
  const writes = [];
  const f = fixture(async () => good(), undefined, {clipboard:{async writeText(text) { writes.push(text); }}});
  f.get('swap-amount').value = '0.01';
  f.get('swap-form').emit('submit');
  await flush();
  f.get('swap-copy-quote').focus();
  await f.get('swap-copy-quote').emit('click');
  assert.equal(writes.length, 1);
  assert.ok(writes[0].includes(SOL.mint));
  assert.ok(writes[0].includes(GFOF.mint));
  assert.match(writes[0], /Estimated receive · 47,504.969523 GFOF/);
  assert.match(writes[0], /Provider quoted minimum · Not returned/);
  assert.match(writes[0], /account setup · unknown/);
  assert.match(writes[0], /Received on this device · \d{4}-/);
  assert.match(writes[0], /Historical quote/);
  assert.equal(f.get('swap-copy-status').textContent, 'Quote summary copied.');
  assert.equal(f.calls.length, 1);
  f.api.dispose();
});

test('clipboard denial provides named text and Clear removes it', async () => {
  const f = fixture(async () => good(), undefined, {clipboard:{async writeText() { throw Error('Denied'); }}});
  f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  f.get('swap-copy-quote').focus();
  await f.get('swap-copy-quote').emit('click');
  const fallback = f.get('swap-copy-fallback');
  assert.equal(fallback.hidden, false);
  assert.ok(fallback.value.includes(GFOF.mint));
  assert.equal(f.doc.activeElement, fallback);
  assert.equal(fallback.selected, true);
  f.get('swap-clear').emit('click');
  assert.equal(fallback.hidden, true);
  assert.equal(fallback.value, '');
  assert.equal(f.calls.length, 1);
  f.api.dispose();
});

test('an expired or replaced quote cannot restore a late clipboard result', async () => {
  const timers = new Map(); let sequence = 0, rejectWrite;
  const f = fixture(async () => good(), undefined, {
    clipboard:{writeText() { return new Promise((_, reject) => { rejectWrite = reject; }); }},
    setTimer(fn, ms) { const id = ++sequence; timers.set(id, {fn, ms}); return id; },
    clearTimer(id) { timers.delete(id); },
  });
  f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  const copying = f.get('swap-copy-quote').emit('click');
  const expires = [...timers.values()].find(timer => timer.ms === QUOTE_MAX_AGE_MS);
  assert.ok(expires);
  expires.fn();
  await copying;
  rejectWrite(Error('Late refusal'));
  await flush();
  assert.equal(f.get('swap-result').hidden, true);
  assert.equal(f.get('swap-copy-fallback').hidden, true);
  assert.equal(f.get('swap-copy-fallback').value, '');
  assert.equal(f.get('swap-copy-status').textContent, '');
  assert.equal(f.calls.length, 1);
  f.api.dispose();
});

test('a delayed expiry timer cannot allow an expired quote to be copied', async () => {
  const writes = [];
  let elapsed = 1000;
  const f = fixture(async () => good(), undefined, {
    now: () => 100000, monotonic: () => elapsed,
    clipboard: {async writeText(text) { writes.push(text); }},
  });
  f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  assert.equal(f.get('swap-result').hidden, false);
  elapsed += QUOTE_MAX_AGE_MS;
  f.get('swap-copy-quote').focus();
  await f.get('swap-copy-quote').emit('click');
  assert.equal(writes.length, 0);
  assert.equal(f.get('swap-result').hidden, true);
  assert.match(f.get('swap-message').textContent, /expired/);
  assert.equal(f.doc.activeElement, f.get('swap-check'));
  f.api.dispose();
});

test('the budget check updates offline and clears when the quote form is cleared', () => {
  const f = fixture();
  const amount = f.get('swap-amount'), budget = f.get('swap-budget-amount');
  const status = f.get('swap-budget-status'), figures = f.get('swap-budget-figures');
  assert.equal(f.get('swap-budget-panel').hidden, false);
  assert.equal(figures.hidden, true);
  amount.value = '0.01'; amount.emit('input');
  budget.value = '0.012'; budget.emit('input');
  assert.equal(figures.hidden, false);
  assert.equal(f.get('swap-budget-difference').textContent, '0.002 SOL');
  assert.match(status.textContent, /before fees and setup/);
  budget.value = '0.009'; budget.emit('input');
  assert.match(status.textContent, /input alone exceeds/);
  assert.equal(f.get('swap-budget-difference-label').textContent, 'Input over budget');
  budget.value = '1e-2'; budget.emit('input');
  assert.equal(figures.hidden, true);
  assert.equal(f.get('swap-budget-difference').textContent, '');
  assert.equal(budget.getAttribute('aria-invalid'), 'true');
  f.get('swap-reverse').emit('click');
  assert.equal(budget.disabled, true);
  assert.match(status.textContent, /SOL fees for this pair remain unknown/);
  f.get('swap-reverse').emit('click');
  assert.equal(budget.disabled, false);
  f.get('swap-clear').emit('click');
  assert.equal(budget.value, '');
  assert.equal(f.calls.length, 0);
  assert.equal(f.get('swap-trade').disabled, true);
  f.api.dispose();
  assert.equal(budget.events.size, 0);
});

test('the explicit quote sends the selected amount and keeps the budget on the page', async () => {
  const f = fixture();
  const amount = f.get('swap-amount'), budget = f.get('swap-budget-amount');
  amount.value = '0.010'; amount.emit('input');
  budget.value = '0.012'; budget.emit('input');
  f.get('swap-form').emit('submit');
  await flush();
  assert.equal(f.calls.length, 1);
  const quote = new URL(f.calls[0][0]);
  assert.deepEqual(Object.fromEntries(quote.searchParams), {
    inputMint: SOL.mint, outputMint: GFOF.mint, amount:'10000000',
  });
  assert.equal(budget.value, '0.012');
  assert.equal(f.get('swap-trade').disabled, true);
  f.api.dispose();
});

test('invalid input is explained and focused before any provider request', () => {
  const f = fixture(); f.get('swap-amount').value = '1e6'; f.get('swap-form').emit('submit');
  assert.equal(f.calls.length, 0); assert.equal(f.doc.activeElement, f.get('swap-amount'));
  assert.equal(f.get('swap-amount').getAttribute('aria-invalid'), 'true'); f.api.dispose();
});

test('a valid quote renders exact units without opening trading; an edit clears every result', async () => {
  const f = fixture(); f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  assert.equal(f.get('swap-output').textContent, '47,504.969523 GFOF'); assert.equal(f.get('swap-result').hidden, false);
  assert.equal(f.get('swap-trade').disabled, true); assert.match(f.get('swap-fee').textContent, /total costs not verified/);
  f.get('swap-amount').emit('input'); assert.equal(f.get('swap-result').hidden, true);
  for (const id of ['swap-input', 'swap-output', 'swap-router', 'swap-fee', 'swap-time']) assert.equal(f.get(id).textContent, '—');
  assert.equal(f.calls.length, 1); f.api.dispose();
});

test('reversing tokens clears the old amount and explains the correct unit precision', () => {
  const f = fixture(); f.get('swap-amount').value = '0.01'; f.get('swap-reverse').emit('click');
  assert.equal(f.get('swap-amount').value, ''); assert.equal(f.get('swap-amount-label').textContent, 'GFOF amount to quote');
  assert.match(f.get('swap-amount-help').textContent, /6 decimal places/); assert.equal(f.calls.length, 0); f.api.dispose();
});

test('visibility and navigation events clear a quote without making another request', async () => {
  for (const event of ['visibilitychange', 'pagehide', 'pageshow']) {
    const f = fixture(); f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
    (event === 'visibilitychange' ? f.doc : f.doc.defaultView).emit(event);
    assert.equal(f.get('swap-result').hidden, true); assert.equal(f.get('swap-output').textContent, '—');
    assert.equal(f.calls.length, 1); f.api.dispose();
  }
});

test('cancel and clear remain usable during a stalled quote check', async () => {
  const f = fixture(() => new Promise(() => {})); f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit');
  assert.equal(f.get('swap-cancel').hidden, false); f.get('swap-cancel').emit('click'); await flush();
  assert.equal(f.get('swap-check').disabled, false); assert.match(f.get('swap-message').textContent, /cancelled/);
  f.get('swap-clear').emit('click'); assert.equal(f.get('swap-amount').value, '');
  assert.equal(f.doc.activeElement, f.get('swap-amount')); assert.equal(f.calls.length, 1); f.api.dispose();
});

test('disposal removes handlers and cannot leave an enabled quote button', () => {
  const f = fixture(); f.api.dispose(); f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit');
  assert.equal(f.calls.length, 0); assert.equal(f.get('swap-check').disabled, true);
  assert.equal(f.doc.events.size, 0); assert.equal(f.doc.defaultView.events.size, 0);
});

test('the preview has strict CSP, disabled trading and no wallet/plugin execution entry', () => {
  assert.match(html, /connect-src https:\/\/api\.jup\.ag;/);
  assert.match(html, /form-action 'none'/); assert.match(html, /script-src 'self'/);
  assert.match(html, /id="swap-trade" disabled/);
  assert.doesNotMatch(html, /<script[^>]*src="https:|unsafe-inline|iframe|window\.solana/i);
  for (const file of ['token-registry.mjs', 'quote-core.mjs', 'swap-page.mjs']) {
    const source = readFileSync(new URL('../assets/federation/swap/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /innerHTML|localStorage|sessionStorage|document\.cookie|signTransaction|signAllTransactions|sendTransaction|\/execute|Jupiter\.init|window\.solana/);
  }
});

test('the hosted swap policy permits only its quote origin and keeps mint links consistent', () => {
  const config = readFileSync(new URL('../netlify.toml', import.meta.url), 'utf8');
  const blocks = config.split('[[headers]]');
  const swap = blocks.filter(block => /for = "\/swap\*"/.test(block));
  assert.equal(swap.length, 1);
  assert.match(swap[0], /connect-src https:\/\/api\.jup\.ag;/);
  assert.match(swap[0], /frame-ancestors 'none'/);
  assert.match(swap[0], /Cache-Control = "private, no-store"/);
  assert.doesNotMatch(swap[0], /unsafe-inline|plugin\.jup\.ag/);
  assert.match(config, /from = "\/swap"\s+to = "\/swap\.html"\s+status = 200/);
  const globalPolicy = blocks.find(block => /for = "\/\*"/.test(block));
  assert.doesNotMatch(globalPolicy, /api\.jup\.ag/);
  for (const origin of ['https://solscan.io/token/', 'https://tebfun.xyz/token/']) assert.ok(html.includes('href="' + origin + GFOF.mint + '"'));
  assert.ok(html.includes('<code data-copy-mint>' + GFOF.mint + '</code>'));
});

test('reported protections are labelled, cleared with edits and never enable trading', async () => {
  const f = fixture(async () => good({priceImpact: -0.15, otherAmountThreshold: '47000000001', slippageBps: 75}));
  f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  assert.equal(f.get('swap-impact').textContent, '-0.15%');
  assert.equal(f.get('swap-minimum').textContent, '47,000.000001 GFOF');
  assert.equal(f.get('swap-slippage').textContent, '0.75%');
  assert.match(f.get('swap-review-notes').textContent, /No protection is enforced/);
  assert.equal(f.get('swap-trade').disabled, true);
  f.get('swap-amount').emit('input');
  for (const id of ['swap-impact', 'swap-minimum', 'swap-slippage', 'swap-review-notes']) assert.equal(f.get(id).textContent, '—');
  f.api.dispose();
});

test('missing protection data is explained without inventing a minimum or slippage', async () => {
  const f = fixture(); f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  for (const id of ['swap-impact', 'swap-minimum', 'swap-slippage']) assert.equal(f.get(id).textContent, 'Not returned');
  assert.match(f.get('swap-review-notes').textContent, /Minimum output was not returned/);
  assert.equal(f.get('swap-trade').disabled, true); f.api.dispose();
});

 test('optional wallet connection clears quotes but never requests one or includes an address', async () => {
  const address = '11111111111111111111111111111111'; let connections = 0, change;
  const wallet = {name: '<fake wallet>', chains: ['solana:mainnet'], features: {
    'standard:connect': {version: '1.0.0', connect: async () => { connections++; return {accounts: [{address, publicKey: new Uint8Array(32), chains: ['solana:mainnet']}]}; }},
    'standard:disconnect': {version: '1.0.0', disconnect: async () => {}},
    'standard:events': {version: '1.0.0', on: (_event, fn) => {change = fn; return () => {};}}
  }};
  const f = fixture(async () => good(), {registry: {get: () => [wallet], on: () => () => {}}});
  assert.equal(connections, 0); assert.equal(f.calls.length, 0); assert.equal(f.get('swap-wallet-connect').disabled, true); assert.equal(f.get('swap-wallet-select').options[1].textContent, '<fake wallet>');
  f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  f.get('swap-wallet-select').value = '1'; f.get('swap-wallet-select').onchange();
  f.get('swap-wallet-connect').emit('click'); await flush();
  assert.equal(connections, 1); assert.equal(f.calls.length, 1); assert.equal(f.get('swap-result').hidden, true);
  assert.equal(f.get('swap-wallet-address').textContent, address); assert.equal(f.get('swap-trade').disabled, true);
  assert.deepEqual([...new URL(f.calls[0][0]).searchParams.keys()].sort(), ['amount', 'inputMint', 'outputMint']);
  change(); assert.equal(f.get('swap-wallet-address').textContent, 'No address displayed'); assert.equal(f.calls.length, 1);
  f.api.dispose();
});

test('broken optional wallet discovery cannot block manual quotes', async () => {
  const f=fixture(async()=>good(),{registry:{get:()=>[],on:()=>{throw Error('extension failure');}}});
  assert.match(f.get('swap-wallet-message').textContent,/discovery is unavailable/);
  assert.equal(f.get('swap-wallet-connect').disabled,true);
  f.get('swap-amount').value='0.01';f.get('swap-form').emit('submit');await flush();
  assert.equal(f.calls.length,1);assert.equal(f.get('swap-result').hidden,false);assert.equal(f.get('swap-trade').disabled,true);f.api.dispose();
});

test('network failures explain uncertainty without asking users to weaken browser security', async () => {
  const f = fixture(async () => { throw new TypeError('certificate detail'); });
  f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  assert.match(f.get('swap-message').textContent, /could not reach the quote service/);
  assert.match(f.get('swap-message').textContent, /cannot identify which/);
  assert.match(f.get('swap-message').textContent, /Do not bypass security warnings/);
  assert.equal(f.get('swap-message').textContent.includes('certificate detail'), false);
  assert.equal(f.get('swap-trade').disabled, true); assert.equal(f.calls.length, 1); f.api.dispose();
});

test('price impact is readable without losing sign or presenting tiny values as zero', () => {
  assert.equal(formatPriceImpact(-1.359343895885477), '≈ -1.3593%');
  assert.equal(formatPriceImpact(1.2399722312336638), '≈ 1.24%');
  assert.equal(formatPriceImpact(-0.000001), 'Between -0.0001% and 0%');
  assert.equal(formatPriceImpact(0.000001), 'Between 0% and 0.0001%');
  assert.equal(formatPriceImpact(0), '0%');
  assert.equal(formatPriceImpact(null), 'Not returned');
});

test('both native selectors match the reviewed list; same-token choices are disabled', () => {
  const f = fixture();
  for (const id of ['swap-from', 'swap-to']) assert.deepEqual(f.get(id).options.map(o => o.value), QUOTE_TOKENS.map(t => t.id));
  assert.equal(f.get('swap-from').options.find(o => o.value === 'GFOF').disabled, true);
  assert.equal(f.get('swap-to').options.find(o => o.value === 'SOL').disabled, true);
  assert.equal(f.calls.length, 0); f.api.dispose();
});

test('selecting USDC updates quote units, mint verification and research without fetching', async () => {
  const f = fixture(async () => good({outputMint: USDC.mint, outAmount: '1234567'}));
  f.get('swap-to').value = 'USDC'; f.get('swap-to').emit('change');
  assert.equal(f.get('quote-title').textContent, 'SOL → USDC');
  assert.equal(f.get('swap-to-mint').textContent, USDC.mint);
  assert.equal(f.get('swap-to-explorer').getAttribute('href'), 'https://solscan.io/token/' + USDC.mint);
  assert.equal(f.get('swap-research').getAttribute('href'), 'https://dossiertrack.co/token-structure?mint=' + USDC.mint);
  assert.equal(f.get('swap-research-label').textContent, 'Research USDC'); assert.equal(f.calls.length, 0);
  f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  assert.equal(f.get('swap-output').textContent, '1.234567 USDC');
  assert.equal(f.get('swap-trade').disabled, true); f.api.dispose();
});

test('reversing USDC clears amount and result, retains precision and makes no automatic request', async () => {
  const f = fixture(async () => good({outputMint: USDC.mint, outAmount: '1234567'}));
  f.get('swap-to').value = 'USDC'; f.get('swap-to').emit('change');
  f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit'); await flush();
  f.get('swap-reverse').emit('click');
  assert.equal(f.get('swap-from').value, 'USDC'); assert.equal(f.get('swap-to').value, 'SOL');
  assert.equal(f.get('swap-amount').value, ''); assert.equal(f.get('swap-result').hidden, true);
  assert.equal(f.get('swap-output').textContent, '—');
  assert.equal(f.get('swap-amount-label').textContent, 'USDC amount to quote');
  assert.match(f.get('swap-amount-help').textContent, /6 decimal places/);
  assert.equal(f.get('swap-from-mint').textContent, USDC.mint);
  assert.equal(f.calls.length, 1); f.api.dispose();
});

test('a pair change cancels the outstanding quote and suppresses its late response', async () => {
  let resolve;
  const f = fixture(() => new Promise(r => { resolve = r; }));
  f.get('swap-amount').value = '0.01'; f.get('swap-form').emit('submit');
  f.get('swap-to').value = 'USDC'; f.get('swap-to').emit('change'); await flush();
  resolve(good()); await flush();
  assert.equal(f.get('quote-title').textContent, 'SOL → USDC');
  assert.equal(f.get('swap-result').hidden, true); assert.equal(f.get('swap-output').textContent, '—');
  assert.equal(f.get('swap-check').disabled, false); assert.equal(f.calls.length, 1); f.api.dispose();
});

test('an invalid pair is explained and focused without a provider call', () => {
  const f = fixture(); f.get('swap-to').value = 'BTC'; f.get('swap-amount').value = '1'; f.get('swap-form').emit('submit');
  assert.match(f.get('swap-message').textContent, /Choose two different tokens/);
  assert.equal(f.doc.activeElement, f.get('swap-from')); assert.equal(f.calls.length, 0);
  assert.equal(f.get('swap-check').disabled, true); f.api.dispose();
});

test('quote evidence distinguishes recorded, partial and unavailable provider fields', async () => {
  const scenarios = [
    [{feeBps: 0, priceImpact: 0, otherAmountThreshold: '0', slippageBps: 0}, 'Recorded', 4],
    [{feeBps: 10}, 'Partial', 1],
    [{feeBps: null}, 'Unavailable', 0],
  ];
  for (const [quoted, label, count] of scenarios) {
    const f=fixture(async () => good(quoted));
    f.get('swap-amount').value='0.01'; f.get('swap-form').emit('submit'); await flush();
    assert.equal(f.get('swap-result').hidden, false);
    assert.equal(f.get('swap-evidence-coverage').textContent, label);
    assert.match(f.get('swap-evidence-description').textContent, new RegExp('^' + count + ' of 4 details returned'));
    assert.match(f.get('swap-time').getAttribute('datetime'), /^\d{4}-\d\d-\d\dT/);
    assert.match(f.get('swap-message').textContent, /Estimated output 47,504\.969523 GFOF\. Trading is closed/);
    assert.equal(f.get('swap-trade').disabled, true);
    f.api.dispose();
  }
});

test('source details open and return to the evidence heading without another request', async () => {
  const f=fixture();
  f.get('swap-amount').value='0.01'; f.get('swap-form').emit('submit'); await flush();
  f.get('swap-source-link').emit('click');
  assert.equal(f.get('swap-source-details').open, true);
  assert.equal(f.doc.activeElement, f.get('swap-source-summary'));
  f.get('swap-source-return').emit('click');
  assert.equal(f.get('swap-evidence').open, true);
  assert.equal(f.doc.activeElement, f.get('swap-evidence-summary'));
  assert.equal(f.calls.length, 1);
  f.api.dispose();
});

test('duplicate quote activation is ignored while Check retains focus and cancellation returns it', async () => {
  let resolve;
  const f=fixture(() => new Promise(done => { resolve=done; }));
  f.get('swap-amount').value='0.01'; f.get('swap-check').focus();
  f.get('swap-form').emit('submit'); f.get('swap-form').emit('submit');
  assert.equal(f.calls.length, 1);
  assert.equal(f.get('swap-check').disabled, false);
  assert.equal(f.get('swap-check').getAttribute('aria-disabled'), 'true');
  assert.equal(f.doc.activeElement, f.get('swap-check'));
  f.get('swap-cancel').focus(); f.get('swap-cancel').emit('click');
  resolve(good()); await flush();
  assert.equal(f.doc.activeElement, f.get('swap-check'));
  assert.equal(f.get('swap-check').getAttribute('aria-disabled'), 'false');
  assert.equal(f.get('swap-result').hidden, true);
  assert.equal(f.get('swap-evidence-coverage').textContent, '—');
  f.api.dispose();
});

test('expiry clears the details and timestamp and returns focus to Check', async () => {
  let expire;
  const f=fixture(async () => good(), undefined, {
    setTimer(callback, milliseconds) { if (milliseconds === QUOTE_MAX_AGE_MS) expire=callback; return 1; },
    clearTimer() {},
  });
  f.get('swap-amount').value='0.01'; f.get('swap-form').emit('submit'); await flush();
  f.get('swap-source-link').emit('click');
  assert.equal(f.doc.activeElement, f.get('swap-source-summary'));
  expire();
  assert.equal(f.get('swap-result').hidden, true);
  assert.equal(f.get('swap-source-details').open, false);
  assert.equal(f.get('swap-evidence').open, false);
  assert.equal(f.get('swap-time').getAttribute('datetime'), null);
  assert.equal(f.get('swap-evidence-coverage').textContent, '—');
  assert.equal(f.doc.activeElement, f.get('swap-check'));
  assert.match(f.get('swap-message').textContent, /expired after 30 seconds/);
  assert.equal(f.calls.length, 1);
  f.api.dispose();
});
