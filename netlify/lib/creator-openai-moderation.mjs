import bounded from './read-json-bounded.cjs';
import {MAX_CREATOR_PNG_BYTES} from '../../lib/alliance-avatar-runtime/creator-png.mjs';
import {MAX_CREATOR_PROMPT_BYTES} from '../../workers/creator-budget-review/generation-service.mjs';

const ENDPOINT = 'https://api.openai.com/v1/moderations';
const MODEL = 'omni-moderation-2024-09-26';

export function createOpenAiCreatorModeration({apiKey, fetcher}) {
  if (typeof apiKey !== 'string' || !/^[A-Za-z0-9_-]{8,512}$/.test(apiKey) || typeof fetcher !== 'function') {
    throw new Error('creator_moderation_unavailable');
  }
  async function review(input) {
    try {
      const response = await bounded.readJsonBounded(ENDPOINT, {
        method: 'POST',
        headers: {Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json'},
        body: JSON.stringify({model: MODEL, input}),
      }, {timeoutMs: 5_000, maxBytes: 16_384, fetcher});
      const results = response?.results;
      if (response?.error || response?.model !== MODEL || !Array.isArray(results) || results.length !== 1) {
        return 'unavailable';
      }
      if (results[0]?.flagged === false) return 'allowed';
      return results[0]?.flagged === true ? 'blocked' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }
  return Object.freeze({
    async reviewPrompt(prompt) {
      if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt, 'utf8') > MAX_CREATOR_PROMPT_BYTES) {
        return 'unavailable';
      }
      return review(prompt);
    },
    async reviewImage(bytes) {
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_CREATOR_PNG_BYTES) {
        return 'unavailable';
      }
      const url = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64');
      return review([{type: 'image_url', image_url: {url}}]);
    },
  });
}
