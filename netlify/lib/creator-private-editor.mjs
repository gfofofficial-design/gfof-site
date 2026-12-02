import bounded from './read-json-bounded.cjs';
import {MEME_COMMAND_AS_PATH} from '../../workers/creator-budget-review/meme-command-as.mjs';

const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Netlify-CDN-Cache-Control': 'no-store',
  Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff',
};
const digest = /^[a-f0-9]{64}$/;
const operations = new Set(['prepare', 'generate', 'image']);
const refused = () => new Response(null, {status: 404, headers: privateHeaders});

// A private host binds this adapter to the reviewed request and supplies
// a preview that verifies the authenticated session independently.
export function createCreatorPrivateEditor({preview, origin, scope}) {
  const {intent, prompt, concept} = scope ?? {};
  if (new URL(origin).origin !== origin || typeof concept !== 'string' || !concept.trim() || concept.length > 500 ||
      concept !== concept.trim() || typeof intent !== 'string' || typeof prompt !== 'string') {
    throw Error('creator_editor_scope_unproved');
  }
  const generation = {intent, prompt};
  return async request => {
    const url = new URL(request.url);
    const prefix = MEME_COMMAND_AS_PATH + '/';
    const operation = url.pathname.startsWith(prefix) && url.pathname.slice(prefix.length);
    if (url.origin !== origin || url.search || !operations.has(operation) || request.method !== 'POST' ||
        request.headers.get('Origin') !== origin ||
        request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return refused();
    try {
      const input = await bounded.readJsonBounded(request.url, {}, {
        maxBytes: 4_096, timeoutMs: 2_000, fetcher: async () => ({ok: true, body: request.body}),
      });
      if (!input || typeof input !== 'object' || Array.isArray(input)) return refused();
      const fields = Object.keys(input).sort().join(',');
      if (operation === 'image') {
        return fields === 'requestDigest' && typeof input.requestDigest === 'string' && digest.test(input.requestDigest)
          ? await preview.readImage({intent, requestDigest: input.requestDigest}, request)
          : refused();
      }
      if (input.concept !== concept) return refused();
      if (operation === 'prepare' && fields === 'concept') {
        const result = await preview.prepare(generation, request);
        if (!result.requestDigest) return refused();
        return Response.json({state: result.state, requestDigest: result.requestDigest}, {headers: privateHeaders});
      }
      if (operation === 'generate' && fields === 'concept,requestDigest' &&
          typeof input.requestDigest === 'string' && digest.test(input.requestDigest)) {
        const result = await preview.generate({...generation, requestDigest: input.requestDigest}, request);
        if (!result.state) return refused();
        return Response.json({state: result.state}, {headers: privateHeaders});
      }
      return refused();
    } catch {
      return refused();
    }
  };
}
