import bounded from './read-json-bounded.cjs';
import {createOpenAiCreatorModeration} from './creator-openai-moderation.mjs';
import {MAX_CREATOR_PNG_BYTES, normalizeCreatorPng} from '../../lib/alliance-avatar-runtime/creator-png.mjs';
import {LIVE_REVIEW_MODEL, LIVE_REVIEW_PROMPT, LIVE_REVIEW_STEPS} from '../../workers/creator-budget-review/as-live-trial-scope.mjs';

const dimensions = Object.freeze({width: 1024, height: 1024, format: 'jpeg'});
const maxResponseBytes = Math.ceil(MAX_CREATOR_PNG_BYTES / 3) * 4 + 4096;
const requestBody = JSON.stringify({prompt: LIVE_REVIEW_PROMPT, steps: LIVE_REVIEW_STEPS});

export async function runWorkersAiTrial({accountId, cloudflareToken, moderationToken, mayDispatch, fetcher}) {
  const evidence = {moderationCalls: 0, generationCalls: 0};
  const moderation = createOpenAiCreatorModeration({apiKey: moderationToken, fetcher: (url, options) => {
    evidence.moderationCalls += 1;
    return fetcher(url, options);
  }});
  try {
    if (await moderation.reviewPrompt(LIVE_REVIEW_PROMPT) !== 'allowed') return {evidence, state: 'prompt_unavailable'};
    if (await mayDispatch() !== true) return {evidence, state: 'dispatch_refused'};

    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${LIVE_REVIEW_MODEL}`;
    evidence.generationCalls = 1;
    const response = await bounded.readJsonBounded(endpoint, {
      method: 'POST', headers: {Authorization: `Bearer ${cloudflareToken}`, 'Content-Type': 'application/json'},
      body: requestBody,
    }, {timeoutMs: 30_000, maxBytes: maxResponseBytes, fetcher});
    const encoded = response?.result?.image;
    if (response?.success !== true || typeof encoded !== 'string' || !encoded.length || response.errors?.length) {
      return {evidence, state: 'unconfirmed'};
    }
    const jpeg = Buffer.from(encoded, 'base64');
    if (jpeg.toString('base64') !== encoded) return {evidence, state: 'unconfirmed'};
    const png = await normalizeCreatorPng(jpeg, dimensions);
    if (await moderation.reviewImage(png) !== 'allowed') return {evidence, state: 'image_unavailable'};
    return {evidence, bytes: png, state: 'stored_candidate'};
  } catch {
    return {evidence, state: 'unconfirmed'};
  }
}
