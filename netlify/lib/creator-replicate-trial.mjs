import bounded from './read-json-bounded.cjs';
import {createOpenAiCreatorModeration} from './creator-openai-moderation.mjs';
import {MAX_CREATOR_PNG_BYTES, normalizeCreatorPng} from '../../lib/alliance-avatar-runtime/creator-png.mjs';
import {pngChunks} from '../../lib/alliance-avatar-runtime/limits.mjs';
import {LIVE_REVIEW_MODEL, LIVE_REVIEW_PROMPT} from '../../workers/creator-budget-review/as-live-trial-scope.mjs';

const api = 'https://api.replicate.com/v1';
const createPrediction = `${api}/models/${LIVE_REVIEW_MODEL}/predictions`;
const predictionId = /^[a-z0-9]{12,64}$/;
const pending = new Set(['starting', 'processing']);
const dimensions = Object.freeze({width: 1024, height: 1024});
const requestBody = JSON.stringify({input: {
  prompt: LIVE_REVIEW_PROMPT,
  aspect_ratio: '1024x1024',
  quality: 'low',
  number_of_images: 1,
  output_format: 'png',
  background: 'opaque',
  moderation: 'auto',
}});

function checkPng(bytes) {
  const {width, height} = pngChunks(bytes);
  if (width !== dimensions.width || height !== dimensions.height || bytes.byteLength > MAX_CREATOR_PNG_BYTES) {
    throw Error('trial_png_unproved');
  }
}

function verifyPrediction(body, id) {
  if (typeof body?.id !== 'string' || !predictionId.test(body.id) || (id && id !== body.id) ||
      (body.model !== undefined && body.model !== LIVE_REVIEW_MODEL)) throw Error('trial_prediction_unproved');
}

// The host has already consumed the only durable attempt before entering here.
// All network capabilities are injected in the offline qualification.
export async function runReplicateTrial({replicateToken, moderationToken, mayDispatch, fetcher, normalize = normalizeCreatorPng}) {
  const evidence = {moderationCalls: 0, generationCalls: 0, predictionReads: 0, fileReads: 0};
  const authorization = {Authorization: `Bearer ${replicateToken}`};
  const moderation = createOpenAiCreatorModeration({apiKey: moderationToken, fetcher: (url, options) => {
    evidence.moderationCalls += 1;
    return fetcher(url, options);
  }});
  const readPrediction = (url, options, timeoutMs) => bounded.readJsonBounded(url, options, {
    fetcher, timeoutMs, maxBytes: 65_536,
  });
  try {
    if (await moderation.reviewPrompt(LIVE_REVIEW_PROMPT) !== 'allowed') return {evidence, state: 'prompt_unavailable'};
    if (await mayDispatch() !== true) return {evidence, state: 'dispatch_refused'};
    evidence.generationCalls = 1;
    let prediction = await readPrediction(createPrediction, {
      method: 'POST',
      headers: {...authorization, 'Content-Type': 'application/json', Prefer: 'wait=28', 'Cancel-After': '32s'},
      body: requestBody,
    }, 30_000);
    verifyPrediction(prediction);
    evidence.predictionId = prediction.id;
    if (pending.has(prediction.status)) {
      evidence.predictionReads = 1;
      prediction = await readPrediction(`${api}/predictions/${evidence.predictionId}`, {
        method: 'GET', headers: authorization,
      }, 3_000);
      verifyPrediction(prediction, evidence.predictionId);
    }
    if (prediction.status !== 'succeeded' || prediction.error || prediction.metrics?.model_variant !== 'low' ||
        prediction.metrics.image_output_count !== 1 || !Array.isArray(prediction.output) ||
        prediction.output.length !== 1 || typeof prediction.output[0] !== 'string') {
      return {evidence, state: 'unconfirmed'};
    }
    if (typeof prediction.version === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(prediction.version)) {
      evidence.version = prediction.version;
    }
    const output = new URL(prediction.output[0]);
    if (output.protocol !== 'https:' || output.port || output.username || output.password ||
        !(output.hostname === 'replicate.delivery' || output.hostname.endsWith('.replicate.delivery'))) {
      throw Error('trial_output_origin_unproved');
    }
    evidence.fileReads = 1;
    const bytes = await bounded.readBytesBounded(output.href, {method: 'GET'}, {
      maxBytes: MAX_CREATOR_PNG_BYTES,
      timeoutMs: 3_000,
      async fetcher(url, options) {
        const response = await fetcher(url, options);
        const type = response.headers.get('content-type')?.split(';')[0].toLowerCase();
        if (type !== 'image/png' && type !== 'application/octet-stream') throw Error('trial_output_type_unproved');
        return response;
      },
    });
    checkPng(bytes);
    const normalized = await normalize(bytes, dimensions);
    checkPng(normalized);
    if (await moderation.reviewImage(normalized) !== 'allowed') return {evidence, state: 'image_unavailable'};
    return {evidence, bytes: normalized, state: 'stored_candidate'};
  } catch {
    return {evidence, state: 'unconfirmed'};
  }
}
