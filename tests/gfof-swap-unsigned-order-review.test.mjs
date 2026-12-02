import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GFOF, QUOTE_PAIRS, SOL } from '../assets/federation/swap/token-registry.mjs';
import { prepareUnsignedOrder, reviewUnsignedOrder } from '../tools/swap-review/unsigned-order-review.mjs';

const taker = '11111111111111111111111111111111';
const intent = {
  pairId: 'SOL:GFOF', amount: '0.010', capLamports: '12000000', minimumOutput: '900',
  maxNetworkLamports: '2000000', taker, feeBps: 50, feeMint: SOL.mint,
  referralAccount: SOL.mint, referralTokenAccount: GFOF.mint,
};
const message = Buffer.concat([
  Buffer.from([128, 1, 0, 1, 2]), Buffer.alloc(32), Buffer.alloc(32, 7),
  Buffer.alloc(32, 3), Buffer.from([1, 1, 1, 0, 1, 1, 0]),
]);
const transaction = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), message]).toString('base64');
const messageSha256 = createHash('sha256').update(message).digest('hex');
const order = {
  inputMint: SOL.mint, outputMint: GFOF.mint, inAmount: '10000000', outAmount: '1000',
  otherAmountThreshold: '950', swapMode: 'ExactIn', taker, router: 'metis', transactionVersion: 0,
  gasless: false, transaction, lastValidBlockHeight: '101', requestId: 'fictional-review',
  feeBps: 50, feeMint: SOL.mint, referralAccount: SOL.mint, signatureFeeLamports: 5000,
  signatureFeePayer: taker, prioritizationFeeLamports: 6000, prioritizationFeePayer: taker,
  rentFeeLamports: 0, rentFeePayer: null,
};
const context = {
  currentBlockHeight: '100', currentSlot: '200', maxSlotLag: 2,
  blockhashValidity: { blockhashHex: '03'.repeat(32), contextSlot: '199', commitment: 'confirmed', value: true },
};
const debitReceipt = {
  capLamports: intent.capLamports, messageSha256,
  debits: {
    inputLamports: '10000000', baseFeeLamports: '5000', priorityFeeLamports: '2000',
    tipLamports: '4000', accountFundingLamports: '1000', otherDebitsLamports: '0',
  },
};
const captured = { schemaVersion: 1, intent, order };

test('prepare binds only the selected reviewed pair and the unsigned candidate parameters', () => {
  for (const pair of QUOTE_PAIRS) {
    const planned = prepareUnsignedOrder({ ...intent, pairId: pair.id, feeMint: pair.input.mint });
    const url = new URL(planned.url);
    assert.equal(url.origin + url.pathname, 'https://api.jup.ag/swap/v2/order');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      inputMint: pair.input.mint, outputMint: pair.output.mint, amount: planned.inputUnits, taker,
      referralAccount: intent.referralAccount, referralFee: '50',
      maxSupportedTransactionVersion: '0', excludeRouters: 'jupiterz',
    });
    assert.equal(planned.inputLamports, pair.input === SOL ? '10000000' : '0');
    assert.equal(planned.tradeAllowed, false);
  }
  for (const change of [{ maxNetworkLamports: '2000001' }, { capLamports: '9999999' },
    { amount: '0.013' }, { capLamports: '01' }, { pairId: 'SOL:UNKNOWN' }]) {
    assert.throws(() => prepareUnsignedOrder({ ...intent, ...change }));
  }
});

test('a quote and an unsigned build refusal remain distinguishable without echoing provider text', () => {
  for (const [response, expected] of [
    [{ transaction: null }, 'quote-only'],
    [{ transaction: '', errorCode: 123, errorMessage: 'private text' }, 'transaction-unavailable'],
    [{ error: 'private text' }, 'provider-refused'],
  ]) {
    const result = reviewUnsignedOrder({ ...captured, order: { ...order, ...response } });
    assert.equal(result.state, expected);
    assert.equal(result.tradeAllowed, false);
    assert.ok(!JSON.stringify(result).includes('private text'));
  }
});

test('a matching capture reports wallet costs only as provider estimates until independently reviewed', () => {
  const result = reviewUnsignedOrder(captured);
  assert.equal(result.state, 'requires-chain-evidence');
  assert.equal(result.providerReportedTotalLamports, '10011000');
  assert.equal(result.debitEvidence, null);
  assert.equal(result.messageSha256, messageSha256);
  assert.equal(result.tradeAllowed, false);
  assert.equal(reviewUnsignedOrder({ ...captured, context }).state, 'requires-debit-evidence');
  const incomplete = { ...debitReceipt, debits: { ...debitReceipt.debits, tipLamports: null } };
  assert.equal(reviewUnsignedOrder({ ...captured, context, debitReceipt: incomplete }).state, 'requires-debit-evidence');
});

test('an above-cap provider benchmark or independent debit blocks the candidate', () => {
  const providerOver = reviewUnsignedOrder({
    ...captured, order: { ...order, prioritizationFeeLamports: 4_348_487 },
  });
  assert.equal(providerOver.providerReportedTotalLamports, '14353487');
  assert.equal(providerOver.state, 'over-total-cap');
  const independentOver = {
    ...debitReceipt, debits: { ...debitReceipt.debits, accountFundingLamports: '2000000' },
  };
  assert.equal(reviewUnsignedOrder({ ...captured, debitReceipt: independentOver }).state, 'over-total-cap');
  const narrow = { ...intent, maxNetworkLamports: '10000' };
  assert.equal(reviewUnsignedOrder({ ...captured, intent: narrow }).state, 'over-network-ceiling');
});

test('the matching gross receipt counts the priority and tip categories once', () => {
  const result = reviewUnsignedOrder({ ...captured, debitReceipt, context });
  assert.equal(result.state, 'requires-instruction-review');
  assert.equal(result.debitEvidence.reportedSubtotalLamports, '10012000');
  assert.equal(result.debitEvidence.headroomLamports, '1988000');
  assert.equal(result.tradeAllowed, false);
  const omittedTip = { ...debitReceipt, debits: { ...debitReceipt.debits, tipLamports: '0' } };
  assert.equal(reviewUnsignedOrder({ ...captured, debitReceipt: omittedTip, context }).state, 'cost-evidence-conflict');
});

test('wrong message, amount, total cap, unexpected signers and expired evidence refuse', () => {
  for (const changed of [
    { ...debitReceipt, messageSha256: 'aa'.repeat(32) },
    { ...debitReceipt, capLamports: '12000001' },
    { ...debitReceipt, debits: { ...debitReceipt.debits, inputLamports: '1' } },
  ]) assert.throws(() => reviewUnsignedOrder({ ...captured, debitReceipt: changed, context }));
  const altered = Buffer.from(transaction, 'base64');
  altered[1] = 1;
  assert.throws(() => reviewUnsignedOrder({ ...captured, order: { ...order, transaction: altered.toString('base64') } }));
  assert.throws(() => reviewUnsignedOrder({ ...captured, order: { ...order, taker: GFOF.mint } }));
  assert.throws(() => reviewUnsignedOrder({ ...captured, debitReceipt, context: { ...context, currentBlockHeight: '101' } }));
});

test('the Dev CLI prepares and reviews local files and withholds raw order bytes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'federation-unsigned-review-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'local review.json');
  const cli = fileURLToPath(new URL('../tools/swap-review/unsigned-order-review.mjs', import.meta.url));
  const run = mode => spawnSync(process.execPath, [cli, mode, path], { encoding: 'utf8', timeout: 5000 });
  await writeFile(path, JSON.stringify(intent));
  const prepared = run('prepare');
  assert.equal(prepared.status, 0);
  assert.equal(JSON.parse(prepared.stdout).method, 'GET');
  await writeFile(path, JSON.stringify({ ...captured, context, debitReceipt }));
  const review = run('review');
  assert.equal(review.status, 0);
  assert.equal(JSON.parse(review.stdout).messageSha256, messageSha256);
  assert.ok(!review.stdout.includes(transaction));
  await writeFile(path, JSON.stringify({ ...captured, debitReceipt, context }) + ' '.repeat(128 * 1024));
  const oversized = run('review');
  assert.equal(oversized.status, 2);
  assert.equal(oversized.stdout, '');
});
