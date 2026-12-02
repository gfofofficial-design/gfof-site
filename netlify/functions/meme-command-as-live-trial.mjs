import {getStore} from '@netlify/blobs';
import {createHash, randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import buildBinding from '../lib/creator-as-live-build.mjs';
import {createCreatorPrivateEditor} from '../lib/creator-private-editor.mjs';
import {runWorkersAiTrial} from '../lib/creator-workers-ai-trial.mjs';
import bounded from '../lib/read-json-bounded.cjs';
import {AS_IMAGE_RESULT_HEADER, MEME_COMMAND_AS_PATH} from '../../workers/creator-budget-review/meme-command-as.mjs';
import {
  LIVE_REVIEW_CONCEPT, LIVE_REVIEW_MODEL, LIVE_REVIEW_PROMPT, LIVE_REVIEW_PROVIDER, LIVE_REVIEW_SITE, LIVE_REVIEW_STEPS,
} from '../../workers/creator-budget-review/as-live-trial-scope.mjs';

const control = '/private/as-live-api/';
const cookie = '__Host-as-live-review';
const storeName = 'meme-command-one-live-workers-free-20261130';
const recordKey = 'trial';
const minute = 60_000;
const hash = /^[a-f0-9]{64}$/;
const deployId = /^[a-f0-9]{24}$/;
const commitId = /^[a-f0-9]{40}$/;
const cloudflareAccount = /^[a-f0-9]{32}$/;
const cloudflareKey = /^cfut_[A-Za-z0-9_-]{40,64}$/;
const moderationKey = /^sk-proj-[A-Za-z0-9_-]{24,504}$/;
const sha = value => createHash('sha256').update(value).digest('hex');
const headers = {
  'Cache-Control': 'private, no-store', 'Netlify-CDN-Cache-Control': 'no-store', Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
};

export const config = {
  path: ['/private/as-live-api/:step', '/private/meme-command-as/:step'],
  method: 'POST',
};

function unavailable(status = 404) { return new Response(null, {status, headers}); }
function json(value) { return Response.json(value, {headers}); }

async function within(milliseconds, operation) {
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('trial_deadline')), milliseconds);
    });
    return await Promise.race([operation(), deadline]);
  } finally { clearTimeout(timer); }
}

function approvalFor(raw, binding, at) {
  const approval = JSON.parse(raw);
  if (approval?.commit !== binding.commit || !hash.test(approval.reviewer) || !hash.test(approval.billingProof) ||
      approval.provider !== LIVE_REVIEW_PROVIDER || approval.plan !== 'workers-free' ||
      typeof approval.accountId !== 'string' || !cloudflareAccount.test(approval.accountId) ||
      approval.currency !== 'USD' || approval.total !== 0 || approval.includedCredits !== 1 || approval.autoRecharge !== false ||
      !Number.isSafeInteger(approval.opensAt) || approval.closesAt !== approval.opensAt + 30 * minute ||
      at < approval.opensAt || at >= approval.closesAt) return null;
  return approval;
}

function matchesSession(record, scope, session) {
  const row = record?.metadata;
  return Boolean(row && typeof record.etag === 'string' && record.etag && row.deploy === scope.deploy && row.reviewer === scope.reviewer &&
    row.billingProof === scope.billingProof && row.requestDigest === scope.requestDigest && hash.test(session ?? '') &&
    row.session === sha(session));
}

export async function handleLiveTrial(request, context, {
  binding = buildBinding, readEnvironment = key => process.env[key], openStore = getStore,
  clock = Date.now, fetcher = fetch, runImage = runWorkersAiTrial,
} = {}) {
  const url = new URL(request.url);
  const deploy = context.deploy?.id;
  const userExpiresAt = Number(new Date(context.user?.expiresAt));
  if (context.site?.id !== LIVE_REVIEW_SITE || context.deploy?.context !== 'deploy-preview' || context.deploy.published ||
      !deployId.test(deploy) || binding?.review !== '244' || binding.deploy !== deploy || !commitId.test(binding.commit) ||
      url.origin !== `https://${deploy}--gfof.netlify.app` || request.headers.get('Origin') !== url.origin ||
      request.method !== 'POST' || url.search || request.headers.get('Content-Type')?.split(';')[0] !== 'application/json' ||
      !context.user?.id || !(userExpiresAt > clock())) return unavailable();

  try {
    const approval = approvalFor(readEnvironment('FEDERATION_AS_LIVE_APPROVAL'), binding, clock());
    const reviewer = sha(context.user.id);
    if (!approval || approval.reviewer !== reviewer) return unavailable();
    const {accountId, billingProof, opensAt, closesAt} = approval;
    const accessUntil = Math.min(closesAt, userExpiresAt);
    const requestDigest = sha(JSON.stringify([binding.commit, deploy, reviewer, billingProof, accountId,
      LIVE_REVIEW_MODEL, LIVE_REVIEW_STEPS, LIVE_REVIEW_PROMPT]));
    const scope = {deploy, reviewer, billingProof, requestDigest};
    const signal = AbortSignal.timeout(url.pathname === MEME_COMMAND_AS_PATH + '/generate' ? 58_000 : 8_000);
    const store = openStore({name: storeName, consistency: 'strong', fetch(input, init) {
      return fetch(input, {...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal});
    }});
    const read = () => store.getMetadata(recordKey);
    const readBody = () => store.getWithMetadata(recordKey, {type: 'arrayBuffer'});
    // State and any PNG share one conditional write. A delayed save cannot recreate an image after closure.
    const write = (record, next, bytes = JSON.stringify(next)) => store.set(recordKey, bytes, {
      metadata: next, ...(record ? {onlyIfMatch: record.etag} : {onlyIfNew: true}),
    });
    const session = context.cookies.get(cookie);
    const current = async () => {
      const record = await read();
      if (clock() >= accessUntil || !matchesSession(record, scope, session)) throw Error('trial_session_unproved');
      return record;
    };
    function credentials() {
      const cloudflareToken = readEnvironment('FEDERATION_AS_LIVE_CLOUDFLARE_TOKEN');
      const moderationToken = readEnvironment('FEDERATION_AS_LIVE_MODERATION_TOKEN');
      if (!cloudflareKey.test(cloudflareToken ?? '') || !moderationKey.test(moderationToken ?? '')) {
        throw Error('trial_credential_binding_unproved');
      }
      return {accountId, cloudflareToken, moderationToken};
    }

    const step = url.pathname.startsWith(control) ? url.pathname.slice(control.length) : null;
    if (step !== null) {
      return await within(8_000, async () => {
        if (!['admit', 'close', 'verify'].includes(step)) return unavailable();
        const body = await bounded.readJsonBounded(request.url, {}, {
          timeoutMs: 1_000, maxBytes: 64, fetcher: async () => ({ok: true, body: request.body}),
        });
        if (!body || Object.getPrototypeOf(body) !== Object.prototype || Object.keys(body).length) return unavailable();
        if (step === 'admit') {
          if (clock() >= opensAt + 22 * minute) return unavailable();
          credentials();
          const session = randomBytes(32).toString('hex');
          const initial = {...scope, phase: 'ready', session: sha(session)};
          if (!(await write(null, initial)).modified) return unavailable();
          if (!matchesSession(await read(), scope, session) || clock() >= accessUntil) return unavailable();
          context.cookies.set({name: cookie, value: session, path: '/', secure: true, httpOnly: true, sameSite: 'strict',
            maxAge: Math.floor((accessUntil - clock()) / 1_000)});
          return json({state: 'admitted', requestDigest});
        }
        const record = await current();
        const row = record.metadata;
        if (row.phase === 'claimed' && clock() < row.claimedAt + minute) return unavailable(409);
        if (step === 'verify' && clock() < opensAt + 22 * minute) return unavailable();
        // An independent verification can finish a lost closure write in this same attempt.
        const closed = {...row, phase: 'closed'};
        delete closed.imageExpiresAt;
        if (row.phase !== 'closed' && !(await write(record, closed)).modified) return unavailable(409);
        if (step === 'close') return json({state: 'closed'});
        const observed = await readBody();
        if (!matchesSession(observed, scope, session) || observed.metadata.phase !== 'closed' ||
            !isDeepStrictEqual(JSON.parse(Buffer.from(observed.data).toString('utf8')), observed.metadata)) return unavailable(503);
        return json({state: 'closure_verified', submitted: closed.evidence?.generationCalls ?? (closed.claimedAt ? 'unconfirmed' : 0),
          evidence: closed.evidence, imageSHA256: closed.imageSHA256});
      });
    }

    const path = MEME_COMMAND_AS_PATH + '/';
    const operation = url.pathname.startsWith(path) ? url.pathname.slice(path.length) : null;
    if (!['prepare', 'generate', 'image'].includes(operation)) return unavailable();

    async function generate(input) {
      if (input.requestDigest !== requestDigest || (clock() < opensAt + 19 * minute) ||
          clock() + minute > opensAt + 22 * minute) return {};
      const boundCredentials = credentials();
      const claimed = await within(2_000, async () => {
        const record = await current();
        if (record.metadata.phase !== 'ready') return null;
        const claim = {...record.metadata, phase: 'claimed', claimedAt: clock()};
        if (!(await write(record, claim)).modified) return null;
        const observed = await current();
        return observed.metadata.phase === 'claimed' && observed.metadata.claimedAt === claim.claimedAt ? observed : null;
      });
      if (!claimed) return {};
      const claim = claimed.metadata;
      const stillTimely = () => clock() < Math.min(opensAt + 22 * minute, claim.claimedAt + 50_000) &&
        clock() < accessUntil && !signal.aborted;
      const result = await runImage({...boundCredentials, fetcher, mayDispatch: async () => {
        const observed = await within(1_000, current);
        return observed.etag === claimed.etag && stillTimely();
      }});
      return await within(4_000, async () => {
        const outcome = {...claim, evidence: {...result.evidence, result: result.state}, phase: 'unconfirmed'};
        const bytes = stillTimely() ? result.bytes : undefined;
        if (bytes) Object.assign(outcome, {phase: 'stored', imageSHA256: sha(bytes), imageExpiresAt: Math.min(accessUntil, clock() + 2 * minute)});
        if (!(await write(claimed, outcome, bytes)).modified) return {};
        const saved = bytes && await readBody();
        if (bytes && (!matchesSession(saved, scope, session) || saved.metadata.phase !== 'stored' ||
            sha(Buffer.from(saved.data)) !== outcome.imageSHA256)) return {};
        return {state: outcome.phase};
      });
    }

    const preview = {
      async prepare() {
        const record = await current();
        if (record.metadata.phase === 'closed') return {};
        return {state: record.metadata.phase === 'ready' ? 'reserved' : record.metadata.phase, requestDigest};
      },
      generate,
      async readImage(input) {
        if (input.requestDigest !== requestDigest) return unavailable();
        const record = await current();
        const row = record.metadata;
        if (row.phase === 'unconfirmed' || (row.phase === 'claimed' && clock() >= row.claimedAt + minute)) {
          return new Response(null, {status: 404, headers: {...headers, [AS_IMAGE_RESULT_HEADER]: 'unconfirmed'}});
        }
        if (row.phase !== 'stored' || clock() >= row.imageExpiresAt) return unavailable();
        const saved = await readBody();
        if (saved?.etag !== record.etag || sha(Buffer.from(saved.data)) !== row.imageSHA256 || clock() >= row.imageExpiresAt ||
            !(await write(record, {...row, phase: 'retrieved'})).modified || clock() >= row.imageExpiresAt) return unavailable();
        return new Response(saved.data, {headers: {...headers, 'Content-Type': 'image/png'}});
      },
    };
    const editor = createCreatorPrivateEditor({preview, origin: url.origin, scope: {
      intent: requestDigest, prompt: LIVE_REVIEW_PROMPT, concept: LIVE_REVIEW_CONCEPT,
    }});
    if (operation === 'generate') {
      const response = await editor(request);
      // Withhold the success reply so Check for image proves saved-result recovery.
      return response.ok ? unavailable(503) : response;
    }
    return await within(8_000, () => editor(request));
  } catch { return unavailable(); }
}

export default (request, context) => handleLiveTrial(request, context);
