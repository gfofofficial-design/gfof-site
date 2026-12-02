import { createReadStream } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SOL } from '../../assets/federation/swap/token-registry.mjs';
import { reviewGrossDebit } from './gross-debit-review.mjs';
import { inspectOrderCandidate, makeUnsignedOrderRequest, reviewOrderPreflight } from './order-preflight.mjs';

const MAX_PACKET_BYTES = 128 * 1024;
const MAX_LAMPORTS = 18_446_744_073_709_551_615n;
const refuse = () => new Error('swap_unsigned_review_refused');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function prepareUnsignedOrder(intent) {
  if (!record(intent) || typeof intent.capLamports !== 'string' || !/^[1-9]\d{0,19}$/.test(intent.capLamports)) throw refuse();
  const cap = BigInt(intent.capLamports);
  const query = makeUnsignedOrderRequest(intent);
  const inputLamports = query.inputMint === SOL.mint ? BigInt(query.inputUnits) : 0n;
  if (cap > MAX_LAMPORTS || inputLamports + BigInt(intent.maxNetworkLamports) > cap) throw refuse();
  return Object.freeze({
    state: 'request-prepared', ...query, inputLamports: inputLamports.toString(),
    capLamports: cap.toString(), minimumOutputUnits: intent.minimumOutput,
    tradeAllowed: false,
  });
}

function checkCapturedCosts(debitReceipt, order, plan) {
  const fields = ['capLamports', 'debits', 'messageSha256', 'knownGrossMinimumLamports'];
  if (!record(debitReceipt) || Object.keys(debitReceipt).some(key => !fields.includes(key)) ||
      debitReceipt.debits?.inputLamports !== plan.inputLamports) throw refuse();
  const { messageSha256, ...receipt } = debitReceipt;
  const costs = reviewGrossDebit({
    ...receipt, message: { sha256: messageSha256, transactionBase64: order.transaction },
  });
  if (costs.capLamports !== plan.capLamports) throw refuse();
  const { baseFeeLamports, priorityFeeLamports, tipLamports, accountFundingLamports } = receipt.debits;
  // Jupiter reports priority and tips together. Compare that figure with the
  // combined independent categories without adding it to the independent sum.
  const conflict = costs.status === 'inconsistent' ||
    (baseFeeLamports !== null && BigInt(baseFeeLamports) < BigInt(order.signatureFeeLamports)) ||
    (priorityFeeLamports !== null && tipLamports !== null &&
      BigInt(priorityFeeLamports) + BigInt(tipLamports) < BigInt(order.prioritizationFeeLamports)) ||
    (accountFundingLamports !== null && BigInt(accountFundingLamports) < BigInt(order.rentFeeLamports));
  return { costs, conflict };
}

export function reviewUnsignedOrder(packet) {
  if (!record(packet) || packet.schemaVersion !== 1 || !record(packet.order)) throw refuse();
  const { intent, order, debitReceipt, context } = packet;
  const plan = prepareUnsignedOrder(intent);
  if (order.transaction === null || order.transaction === '' || order.error) {
    const state = order.error ? 'provider-refused' : order.transaction === null ? 'quote-only' : 'transaction-unavailable';
    const result = { state, tradeAllowed: false };
    if (['metis', 'jupiterz', 'dflow', 'okx'].includes(order.router)) result.router = order.router;
    if (Number.isSafeInteger(order.errorCode)) result.providerCode = order.errorCode;
    return Object.freeze(result);
  }

  const candidate = inspectOrderCandidate(order, intent);
  const providerNetwork = BigInt(candidate.networkLamports);
  const providerTotal = BigInt(plan.inputLamports) + providerNetwork;
  const { costs, conflict } = debitReceipt === undefined
    ? { costs: null, conflict: false } : checkCapturedCosts(debitReceipt, order, plan);
  let state;
  if (providerTotal > BigInt(plan.capLamports) || costs?.status === 'over_cap') state = 'over-total-cap';
  else if (conflict) state = 'cost-evidence-conflict';
  else if (providerNetwork > BigInt(intent.maxNetworkLamports)) state = 'over-network-ceiling';
  else if (context === undefined) state = 'requires-chain-evidence';
  else {
    reviewOrderPreflight(order, intent, context);
    state = costs?.status === 'within_cap' ? 'requires-instruction-review' : 'requires-debit-evidence';
  }
  return Object.freeze({
    state, router: order.router, messageSha256: candidate.messageSha256, requestId: candidate.requestId,
    blockhashHex: candidate.blockhashHex, lastValidBlockHeight: candidate.lastValidBlockHeight,
    inputMint: candidate.inputMint, outputMint: candidate.outputMint, inputUnits: candidate.inputUnits,
    minimumOutputUnits: candidate.minimumOutput, providerReportedNetworkLamports: candidate.networkLamports,
    providerReportedTotalLamports: providerTotal.toString(), capLamports: plan.capLamports,
    unresolvedLookupTables: candidate.unresolvedLookupTables, debitEvidence: costs,
    tradeAllowed: false,
    limitation: 'Supplied artifacts only. Resolve accounts and verify programs, minimum output, recipients, fees, freshness and independent simulation before wallet review.',
  });
}

async function readPacket(path) {
  const chunks = [];
  let length = 0;
  for await (const chunk of createReadStream(path, { end: MAX_PACKET_BYTES })) {
    length += chunk.length;
    if (length > MAX_PACKET_BYTES) throw refuse();
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, path] = process.argv.slice(2);
  if (process.argv.length !== 4 || !['prepare', 'review'].includes(mode)) {
    process.stderr.write('Usage: node tools/swap-review/unsigned-order-review.mjs <prepare|review> <private-json-file>\n');
    process.exitCode = 2;
  } else {
    try {
      const value = await readPacket(path);
      const result = mode === 'prepare' ? prepareUnsignedOrder(value) : reviewUnsignedOrder(value);
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } catch {
      process.stderr.write('Unsigned review refused. Check the request intent, exact message hash, cost receipts and current chain observations.\n');
      process.exitCode = 2;
    }
  }
}
