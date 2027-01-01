import {CreatorGenerationStore} from '../../workers/creator-budget-review/generation-store.mjs';
import {createCreatorGenerationService, MAX_CREATOR_PROMPT_BYTES} from '../../workers/creator-budget-review/generation-service.mjs';
import {CreatorPrivateImageStore} from '../../workers/creator-budget-review/private-image-store.mjs';
import {AS_IMAGE_RESULT_HEADER} from '../../workers/creator-budget-review/meme-command-as.mjs';
import {createOpenAiImageAdapter} from './creator-openai-images.mjs';
import {createOpenAiCreatorModeration} from './creator-openai-moderation.mjs';

const privateHeaders = {
  'Cache-Control': 'private, no-store', 'Netlify-CDN-Cache-Control': 'no-store', Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
};

// Unmounted. The host supplies verified member sessions, an exact price policy,
// and private transactional storage. None of these may come from the browser.
export function createCreatorPrivatePreview({
  storage, verifySession, isEnabled, scope, settings, apiKey, fetcher, normalizePng, retentionMs, clock = Date.now,
}) {
  const {actor, intent, prompt} = scope ?? {};
  if (typeof actor !== 'string' || !/^[a-f0-9]{64}$/.test(actor) || typeof intent !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(intent) ||
      typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt, 'utf8') > MAX_CREATOR_PROMPT_BYTES ||
      typeof verifySession !== 'function' || typeof isEnabled !== 'function' || !settings?.usageRates) {
    throw Error('creator_preview_scope_unproved');
  }
  const jobs = new CreatorGenerationStore(storage);
  const images = new CreatorPrivateImageStore(jobs, {retentionMs, clock});
  const moderation = createOpenAiCreatorModeration({apiKey, fetcher});
  const adapter = createOpenAiImageAdapter({settings, apiKey, fetcher, normalizePng, clock,
    reviewImage: moderation.reviewImage, savePrivatePng: input => images.save(input)});
  const service = createCreatorGenerationService({store: jobs, clock,
    async verifySession(evidence) {
      const member = await verifySession(evidence);
      return member?.actor === actor ? member : null;
    },
    readPolicy: () => ({...adapter.pricing, enabled: isEnabled() === true}),
    reviewPrompt: moderation.reviewPrompt, sendImage: adapter.sendImage, verifyReceipt: adapter.verifyReceipt});
  const refused = () => ({dispatch: false, reason: 'refused'});
  const exactRequest = input => input?.intent === intent && input.prompt === prompt;
  return Object.freeze({
    async prepare(input, evidence) {
      return exactRequest(input) ? service.prepare(input, evidence) : refused();
    },
    async generate(input, evidence) {
      return exactRequest(input) ? service.generate(input, evidence) : refused();
    },
    async status(input, evidence) {
      return input?.intent === intent ? service.status(input, evidence) : refused();
    },
    async readImage(input, evidence) {
      const unavailable = () => new Response(null, {status: 404, headers: privateHeaders});
      if (input?.intent !== intent) return unavailable();
      try {
        if (isEnabled() !== true) return unavailable();
        const first = await service.status(input, evidence);
        if (first.state === 'uncertain') {
          const observedAt = clock();
          if (Number.isSafeInteger(observedAt) && observedAt < adapter.pricing.expiresAt && isEnabled() === true) {
            return new Response(null, {status: 404, headers: {...privateHeaders, [AS_IMAGE_RESULT_HEADER]: 'unconfirmed'}});
          }
        }
        if (first.state !== 'succeeded') return unavailable();
        const asset = images.load(first.resultRef);
        if (!asset) return unavailable();
        const checked = await service.status(input, evidence);
        const releasedAt = clock();
        if (checked.state !== 'succeeded' || checked.resultRef !== first.resultRef ||
            !Number.isSafeInteger(releasedAt) || releasedAt >= Math.min(asset.expiresAt, adapter.pricing.expiresAt) ||
            isEnabled() !== true) {
          return unavailable();
        }
        return new Response(asset.bytes, {headers: {...privateHeaders, 'Content-Type': 'image/png'}});
      } catch {
        return unavailable();
      }
    },
  });
}
