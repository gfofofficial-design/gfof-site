import assert from 'node:assert/strict';
import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {LIVE_REVIEW_BUILD, LIVE_REVIEW_CONCEPT} from './as-live-trial-scope.mjs';

const {CONTEXT, REVIEW_ID, DEPLOY_ID, COMMIT_REF, FEDERATION_AS_LIVE_BUILD} = process.env;
assert.equal(FEDERATION_AS_LIVE_BUILD, LIVE_REVIEW_BUILD);
assert.equal(CONTEXT, 'deploy-preview');
assert.equal(REVIEW_ID, '244');
assert.match(DEPLOY_ID ?? '', /^[a-f0-9]{24}$/);
assert.match(COMMIT_REF ?? '', /^[a-f0-9]{40}$/);

const root = new URL('../../', import.meta.url);
const editor = await readFile(new URL('dist/alliance-wrong-moon.html', root), 'utf8');
const form = await readFile(new URL('./meme-command-as-form.html', import.meta.url), 'utf8');
const promptBuilder = '<summary>AS prompt builder</summary>';
const imagePolicy = "img-src 'self' blob:; base-uri 'none'";
assert(editor.includes(promptBuilder));
assert(editor.includes(imagePolicy));
const reviewForm = form
  .replace('Describe your image. Generate with AS sends the description to OpenAI. Keep personal information out of your description.',
    'Cloudflare generates one image from this fictional idea. OpenAI reviews the idea and image for safety. Your caption stays in this editor.')
  .replace(' required></textarea>', ` readonly required>${LIVE_REVIEW_CONCEPT}</textarea>`);
const controls = `<section class="creator-tool" aria-labelledby="as-live-title">
  <h3 id="as-live-title">Protected AS review</h3>
  <form id="as-live-admit"><button type="submit" class="creator-primary">Bind this browser for the test</button></form>
  <p id="as-live-status" class="status" role="status"></p>
  ${reviewForm}
  <form id="as-live-close" hidden><button type="submit" class="creator-primary">Close test</button></form>
  <form id="as-live-verify" hidden><button type="submit" class="creator-primary">Verify closure</button></form>
  <pre id="as-live-receipt" hidden></pre>
</section>`;
const content = editor
  .replace(/<title>[^<]+<\/title>/, '<title>Meme Command · Protected AS review</title>')
  .replace(imagePolicy, "img-src 'self' blob:; connect-src 'self'; base-uri 'none'")
  .replace('</head>', '<meta name="robots" content="noindex, nofollow"><script type="module" src="/private/as-live/review.mjs"></script></head>')
  .replace(promptBuilder, promptBuilder + controls);
const output = new URL('dist/private/as-live/', root);
await mkdir(output, {recursive: true});
await writeFile(new URL('index.html', output), content, {flag: 'wx'});
await copyFile(new URL('as-live-browser.mjs', import.meta.url), new URL('review.mjs', output));

const binding = {review: REVIEW_ID, deploy: DEPLOY_ID, commit: COMMIT_REF};
await writeFile(new URL('netlify/lib/creator-as-live-build.mjs', root), `export default ${JSON.stringify(binding)};\n`);
