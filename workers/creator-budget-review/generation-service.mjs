import {DAILY_MICRODOLLARS} from './ledger.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const INTENT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const MAX_CREATOR_PROMPT_BYTES = 4_000;
const utf8 = new TextEncoder();
const deny = reason => ({dispatch: false, reason});
const isHash = value => typeof value === 'string' && SHA256.test(value);
const isTime = value => Number.isSafeInteger(value) && value >= 0;
const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === expected;
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const digest = async parts => hex(new Uint8Array(await crypto.subtle.digest(
  'SHA-256', utf8.encode(JSON.stringify(parts))
)));

function promptText(value) {
  if (typeof value !== 'string' || value.length > MAX_CREATOR_PROMPT_BYTES || !value.isWellFormed()) return null;
  const text = value.normalize('NFC').trim();
  if (!text || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(text) ||
      utf8.encode(text).length > MAX_CREATOR_PROMPT_BYTES) return null;
  return text;
}

function active(session, at) {
  return session?.creatorAllowed === true && isHash(session.actor) && isHash(session.session) &&
    isTime(at) && isTime(session.expiresAt) && at < session.expiresAt;
}

function sameSession(first, current) {
  return current?.actor === first.actor && current.session === first.session;
}

function validPolicy(policy, at) {
  return policy?.enabled === true && isHash(policy.profile) && isTime(policy.expiresAt) &&
    isTime(at) && at < policy.expiresAt && Number.isSafeInteger(policy.maxMicrodollars) &&
    policy.maxMicrodollars >= 1 && policy.maxMicrodollars <= DAILY_MICRODOLLARS;
}

function samePolicy(first, current, at) {
  return validPolicy(current, at) && current.profile === first.profile &&
    current.maxMicrodollars === first.maxMicrodollars && current.expiresAt === first.expiresAt;
}

// The profile hash pins the model parameters and complete maximum cost. The
// host supplies policy and verified sessions separately from the request body.
// sendImage must start the one approved dispatch synchronously when called.
// verifyReceipt validates the provider reply and persists any asset privately
// for this attempt before returning an opaque reference.
export function createCreatorGenerationService({
  store, verifySession, readPolicy, reviewPrompt, sendImage, verifyReceipt, clock = Date.now,
}) {
  if (reviewPrompt !== undefined && typeof reviewPrompt !== 'function') throw Error('Invalid creator moderation');
  async function sessionFor(evidence) {
    try {
      const session = await verifySession(evidence);
      const current = session && {
        creatorAllowed: session.creatorAllowed, actor: session.actor,
        session: session.session, expiresAt: session.expiresAt,
      };
      return active(current, clock()) ? current : null;
    } catch {
      return null;
    }
  }

  function policyFor() {
    try {
      const policy = readPolicy();
      return policy && {
        enabled: policy.enabled, profile: policy.profile,
        maxMicrodollars: policy.maxMicrodollars, expiresAt: policy.expiresAt,
      };
    } catch {
      return null;
    }
  }

  async function intentKey(actor, intent) {
    return digest(['creator-image-intent-v1', actor, intent]);
  }

  async function requestKey(actor, intent, text, policy) {
    const key = await intentKey(actor, intent);
    return {actor, intent: key, digest: await digest([
      'creator-image-request-v1', key, text, policy.profile, policy.maxMicrodollars, policy.expiresAt,
    ])};
  }

  async function prepare(input, evidence) {
    if (!keys(input, 'intent,prompt') || typeof input.intent !== 'string' || !INTENT_ID.test(input.intent)) {
      return deny('invalid');
    }
    const text = promptText(input.prompt);
    if (!text) return deny('invalid');
    const session = await sessionFor(evidence);
    if (!session) return deny('refused');
    const policy = policyFor();
    if (!validPolicy(policy, clock())) return deny('disabled');
    const key = await requestKey(session.actor, input.intent, text, policy);
    const current = await sessionFor(evidence);
    const latest = policyFor();
    const now = clock();
    if (!sameSession(session, current) || !active(current, now)) return deny('refused');
    if (!samePolicy(policy, latest, now)) return deny('disabled');
    const record = store.prepare({...key, maxMicrodollars: policy.maxMicrodollars}, {
      enabled: true, sessionValid: true, now,
    });
    return record.reason === 'recorded' ? {...record, requestDigest: key.digest} : record;
  }

  async function status(input, evidence) {
    if (!keys(input, 'intent,requestDigest') || typeof input.intent !== 'string' ||
        !INTENT_ID.test(input.intent) || !isHash(input.requestDigest)) return deny('invalid');
    const session = await sessionFor(evidence);
    if (!session) return deny('refused');
    const intent = await intentKey(session.actor, input.intent);
    const current = await sessionFor(evidence);
    const now = clock();
    if (!sameSession(session, current) || !active(current, now)) return deny('refused');
    return store.status({actor: session.actor, intent, digest: input.requestDigest}, {sessionValid: true, now});
  }

  async function generate(input, evidence) {
    if (!keys(input, 'intent,prompt,requestDigest') || typeof input.intent !== 'string' ||
        !INTENT_ID.test(input.intent) || !isHash(input.requestDigest)) return deny('invalid');
    const text = promptText(input.prompt);
    if (!text) return deny('invalid');
    const session = await sessionFor(evidence);
    if (!session) return deny('refused');
    const policy = policyFor();
    if (!validPolicy(policy, clock())) return deny('disabled');
    const key = await requestKey(session.actor, input.intent, text, policy);
    if (key.digest !== input.requestDigest) return deny('request_changed');

    const current = await sessionFor(evidence);
    const latest = policyFor();
    const attempt = hex(crypto.getRandomValues(new Uint8Array(32)));
    const now = clock();
    if (!sameSession(session, current) || !active(current, now)) return deny('refused');
    if (!samePolicy(policy, latest, now)) return deny('disabled');
    const claimKey = {...key, attempt};
    const claim = store.claim(claimKey, {enabled: true, sessionValid: true, now});
    if (claim.dispatch !== true) return claim;

    function dispatchAllowed(member) {
      const outboundPolicy = policyFor();
      const sendAt = clock();
      return sendAt >= now && active(member, sendAt) && samePolicy(policy, outboundPolicy, sendAt) &&
        claim.attempt === attempt && sendAt < Date.parse(claim.expiresAt);
    }
    let maySend = dispatchAllowed(current);
    if (maySend && reviewPrompt) {
      try {
        const verdict = await reviewPrompt(text);
        const checked = verdict === 'allowed' ? await sessionFor(evidence) : null;
        maySend = sameSession(current, checked) && dispatchAllowed(checked);
      } catch {
        maySend = false;
      }
    }
    let completion = {outcome: 'failed'};
    if (maySend) {
      completion = {outcome: 'uncertain'};
      try {
        const reply = await sendImage({profile: policy.profile, prompt: text, attempt});
        const verified = await verifyReceipt(reply, {...claimKey, profile: policy.profile});
        if (keys(verified, 'outcome,resultRef') && verified.outcome === 'succeeded' && isHash(verified.resultRef)) {
          completion = {outcome: 'succeeded', resultRef: verified.resultRef};
        } else if (keys(verified, 'outcome') && verified.outcome === 'failed') {
          completion = {outcome: 'failed'};
        }
      } catch {
        // Uncertain delivery consumes the original reservation.
      }
    }
    const record = store.complete({...claimKey, ...completion}, {receiptVerified: true, now: clock()});
    const recipient = await sessionFor(evidence);
    return sameSession(current, recipient) ? record : deny('refused');
  }

  return Object.freeze({prepare, generate, status});
}
