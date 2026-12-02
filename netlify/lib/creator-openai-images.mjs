import {createHash} from 'node:crypto';
import bounded from './read-json-bounded.cjs';
import {
  MAX_CREATOR_IMAGE_PIXELS, MAX_CREATOR_PNG_BYTES, normalizeCreatorPng,
} from '../../lib/alliance-avatar-runtime/creator-png.mjs';
import {pngChunks} from '../../lib/alliance-avatar-runtime/limits.mjs';
import {DAILY_MICRODOLLARS} from '../../workers/creator-budget-review/ledger.mjs';
import {MAX_CREATOR_PROMPT_BYTES} from '../../workers/creator-budget-review/generation-service.mjs';

const IMAGE_ENDPOINT = 'https://api.openai.com/v1/images/generations';
const MAX_BASE64_BYTES = Math.ceil(MAX_CREATOR_PNG_BYTES / 3) * 4;
const pngParts = new Set(['IHDR','PLTE','IDAT','IEND','tRNS','pHYs','sRGB','gAMA','cHRM']);
const hash = /^[0-9a-f]{64}$/;
const requestIdShape = /^[A-Za-z0-9_-]{8,128}$/;
const proofFields = ['actor','intent','digest','attempt'];
const sha = body => createHash('sha256').update(body).digest('hex');
const isHash = value => typeof value === 'string' && hash.test(value);

function pricing(settings) {
  const {model, size, quality, complexity, usageRates, expiresAt, maxMicrodollars, timeoutMs = 45_000} = settings ?? {};
  const pixels = typeof size === 'string' && /^([1-9][0-9]{0,3})x([1-9][0-9]{0,3})$/.exec(size);
  if (typeof model !== 'string' || !/^[a-z][a-z0-9.-]{0,79}$/.test(model) ||
      !pixels || Number(pixels[1]) * Number(pixels[2]) > MAX_CREATOR_IMAGE_PIXELS ||
      !['low','medium','high'].includes(quality) || !Number.isSafeInteger(expiresAt) || expiresAt <= 0 ||
      (complexity !== undefined && !['low','medium','high'].includes(complexity)) ||
      !Number.isSafeInteger(maxMicrodollars) || maxMicrodollars < 1 || maxMicrodollars > DAILY_MICRODOLLARS ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 45_000) {
    throw new Error('openai_image_profile_unproved');
  }
  let rates;
  if (usageRates !== undefined) {
    const {textInput, imageOutput} = usageRates ?? {};
    if (![textInput, imageOutput].every(rate => Number.isSafeInteger(rate) && rate > 0)) {
      throw new Error('openai_image_profile_unproved');
    }
    rates = {textInput, imageOutput};
  }
  const parameters = Object.freeze({model, size, quality, n: 1, output_format: 'png',
    ...(complexity === undefined ? {} : {complexity})});
  const profile = sha(JSON.stringify(['creator-openai-image-v1', IMAGE_ENDPOINT, parameters,
    maxMicrodollars, expiresAt, timeoutMs, ...(rates === undefined ? [] : [rates])]));
  return {parameters, profile, maxMicrodollars, expiresAt, timeoutMs, rates,
    width:Number(pixels[1]), height:Number(pixels[2])};
}

function reportedCharge(usage, rates) {
  const {input_tokens: input, output_tokens: output, total_tokens: total,
    input_tokens_details: inputDetail, output_tokens_details: outputDetail} = usage ?? {};
  if (![input, output, total].every(count => Number.isSafeInteger(count) && count >= 0) || output === 0 ||
      input + output !== total || inputDetail?.text_tokens !== input || inputDetail?.image_tokens !== 0 ||
      (outputDetail !== undefined && (outputDetail?.image_tokens !== output || outputDetail?.text_tokens !== 0))) {
    return null;
  }
  const charge = input * rates.textInput + output * rates.imageOutput;
  return Number.isSafeInteger(charge) ? charge : null;
}

function png(bytes, width, height, normalized = false) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CREATOR_PNG_BYTES) {
    throw new Error('openai_image_bytes_unproved');
  }
  const info = pngChunks(bytes);
  if (info.width !== width || info.height !== height ||
      (normalized && info.chunks.some(chunk => !pngParts.has(chunk)))) throw new Error('openai_image_shape_unproved');
  return bytes;
}

// Private server adapter. The caller supplies the reviewed cost profile and
// durable owner-bound storage. The decoder can be replaced by offline fixtures.
export function createOpenAiImageAdapter({
  settings, apiKey, fetcher, normalizePng = normalizeCreatorPng, reviewImage, savePrivatePng, clock = Date.now,
}) {
  const approved = pricing(settings);
  if (typeof apiKey !== 'string' || !/^[A-Za-z0-9_-]{8,512}$/.test(apiKey) ||
      (reviewImage !== undefined && typeof reviewImage !== 'function') ||
      [fetcher, normalizePng, savePrivatePng].some(hook => typeof hook !== 'function')) {
    throw new Error('openai_image_adapter_unavailable');
  }

  const pendingReplies = new WeakMap();

  function sendImage({profile, prompt, attempt}) {
    const now = clock();
    if (profile !== approved.profile || !isHash(attempt) || !Number.isSafeInteger(now) || now < 0 ||
        now >= approved.expiresAt || typeof prompt !== 'string' || !prompt.trim() ||
        Buffer.byteLength(prompt, 'utf8') > MAX_CREATOR_PROMPT_BYTES) {
      throw new Error('openai_image_request_unproved');
    }
    let providerRequestId;
    // The fetch is invoked before this function returns the promise.
    return bounded.readJsonBounded(IMAGE_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-Client-Request-Id': attempt,
      },
      body: JSON.stringify({...approved.parameters, prompt}),
    }, {
      timeoutMs: approved.timeoutMs, maxBytes: MAX_BASE64_BYTES + 65_536,
      fetcher: async (url, options) => {
        const response = await fetcher(url, options);
        providerRequestId = response.headers.get('x-request-id');
        return response;
      },
    }).then(body => {
      const handle = Object.freeze({});
      pendingReplies.set(handle, {body, attempt, providerRequestId});
      return handle;
    });
  }

  async function verifyReceipt(handle, context) {
    const received = pendingReplies.get(handle);
    if (!received || !context || context.profile !== approved.profile || context.attempt !== received.attempt ||
        !proofFields.every(field => isHash(context[field]))) return null;
    pendingReplies.delete(handle);
    const {body, providerRequestId} = received;
    const encoded = body?.data?.[0]?.b64_json;
    if (body?.error || typeof providerRequestId !== 'string' || !requestIdShape.test(providerRequestId) ||
        !Array.isArray(body?.data) || body.data.length !== 1 || typeof encoded !== 'string' ||
        encoded.length > MAX_BASE64_BYTES) return null;
    const charge = approved.rates ? reportedCharge(body.usage, approved.rates) : null;
    if (approved.rates && (charge === null || charge > approved.maxMicrodollars)) return null;
    const decoded = Buffer.from(encoded, 'base64');
    if (decoded.toString('base64') !== encoded) return null;
    const {width, height} = approved;
    png(decoded, width, height);
    const normalized = png(await normalizePng(decoded, {width, height}), width, height, true);
    if (reviewImage) {
      const verdict = await reviewImage(normalized);
      if (verdict === 'blocked') return {outcome: 'failed'};
      if (verdict !== 'allowed') return null;
    }
    const scope = Object.fromEntries(proofFields.map(field => [field, context[field]]));
    const sha256 = sha(normalized);
    const saved = await savePrivatePng({...scope, sha256, providerRequestId, bytes: normalized, width, height,
      type: 'image/png', reportedMicrodollars: charge});
    if (saved?.persisted !== true || saved.sha256 !== sha256 || !isHash(saved.resultRef) ||
        !proofFields.every(field => saved[field] === scope[field])) return null;
    return {outcome: 'succeeded', resultRef: saved.resultRef};
  }

  return Object.freeze({
    pricing: Object.freeze({profile: approved.profile, maxMicrodollars: approved.maxMicrodollars, expiresAt: approved.expiresAt}),
    sendImage, verifyReceipt,
  });
}
