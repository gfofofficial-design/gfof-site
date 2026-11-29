import assert from 'node:assert/strict';
import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';

assert.equal(process.env.FEDERATION_AS_REHEARSAL, 'fictional-20261129');
const worker = new URL('./', import.meta.url);
const root = new URL('../../', worker);
const output = new URL('dist/private/as-rehearsal/', root);
const editor = await readFile(new URL('dist/alliance-wrong-moon.html', root), 'utf8');
const form = await readFile(new URL('meme-command-as-form.html', worker), 'utf8');
assert(editor.includes('<summary>AS prompt builder</summary>'));
assert(editor.includes("img-src 'self' blob:; base-uri 'none'"));
const forms = ['normal', 'lost'].map(scenario => form
  .replaceAll('meme-command-as-', scenario + '-as-')
  .replace('Generate an image in Meme Command', scenario === 'normal' ? 'Normal response' : 'Lost response recovery')
  .replace('Describe your image. Generate with AS sends the description to OpenAI. Keep personal information out of your description.',
    'Use the fictional image idea shown below. This test uses a simulated response.')
  .replace(' required></textarea>', ' required>A tiny cat pilots a cardboard rocket.</textarea>')).join('\n');
const test = `<section class="creator-tool" aria-labelledby="as-rehearsal-title">
  <h3 id="as-rehearsal-title">Protected Generate with AS test</h3>
  <form id="as-start">
    <button class="creator-primary" type="submit">Check isolated sessions and storage</button>
  </form>
  <p class="status" id="as-rehearsal-status" role="status"></p>
  ${forms}
  <form id="as-close" hidden>
    <button class="creator-primary" type="submit">Verify and close test</button>
  </form>
  <pre id="as-rehearsal-result" hidden></pre>
</section>`;
const content = editor
  .replace("img-src 'self' blob:; base-uri 'none'", "img-src 'self' blob:; connect-src 'self'; base-uri 'none'")
  .replace('</head>', '<meta name="robots" content="noindex, nofollow"><script type="module" src="/private/as-rehearsal/check.mjs"></script></head>')
  .replace('<summary>AS prompt builder</summary>', '<summary>AS prompt builder and protected test</summary>' + test);
await mkdir(output, {recursive: true});
await writeFile(new URL('index.html', output), content, {flag: 'wx'});
await copyFile(new URL('as-rehearsal-browser.mjs', worker), new URL('check.mjs', output));
await copyFile(new URL('meme-command-as.mjs', worker), new URL('image-client.mjs', output));

for (const [scenario, title] of [['before-cutoff', 'Before cutoff'], ['after-cutoff', 'After cutoff']]) {
  const destination = new URL('spoken/' + scenario + '/', output);
  const spokenForm = form
    .replace('id="meme-command-as-form"', 'id="meme-command-as-form" data-scenario="' + scenario + '"')
    .replace('Generate an image in Meme Command', title)
    .replace('Describe your image. Generate with AS sends the description to OpenAI. Keep personal information out of your description.',
      'Use the fictional image idea shown below. This replay runs in your browser with a simulated result.')
    .replace(' required></textarea>', ' required>A tiny cat pilots a cardboard rocket.</textarea>');
  const spokenPage = editor
    .replace(/<title>[^<]+<\/title>/, '<title>Meme Command · ' + title + '</title>')
    .replace("img-src 'self' blob:; base-uri 'none'", "img-src 'self' blob:; connect-src 'none'; base-uri 'none'")
    .replace('</head>', '<meta name="robots" content="noindex, nofollow"><script type="module" src="/private/as-rehearsal/spoken/replay.mjs"></script></head>')
    .replace('<summary>AS prompt builder</summary>', '<summary>AS image creation and prompt builder</summary>' + spokenForm);
  await mkdir(destination, {recursive: true});
  await writeFile(new URL('index.html', destination), spokenPage, {flag: 'wx'});
}
await copyFile(new URL('as-spoken-replay.mjs', worker), new URL('spoken/replay.mjs', output));
