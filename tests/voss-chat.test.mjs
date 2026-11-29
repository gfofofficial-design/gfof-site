import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import chat from '../netlify/functions/chat.js';

const origin = 'https://deploy-preview-84--gfof.netlify.app';

async function ask(content, requestOrigin = origin) {
  const request = new Request(`${origin}/api/chat`, {
    method: 'POST',
    headers: { origin: requestOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'command', messages: [{ role: 'user', content }] })
  });
  const response = await chat(request, { requestId: 'voss-test' });
  return { status: response.status, body: await response.json() };
}

test('broad status answer is short and separates usable paths from private lending', async () => {
  const { status, body } = await ask('What can a visitor use today, and what is still being built?');
  assert.equal(status, 200);
  assert.equal(body.code, 'OK');
  assert.equal(body.source, 'reviewed_brief');
  assert.ok(body.reply.split(/\s+/).length <= 100);
  assert.match(body.reply, /\/journey\//);
  assert.match(body.reply, /dossiertrack\.co\/token-structure/);
  assert.match(body.reply, /private synthetic-token prototype/);
  assert.doesNotMatch(body.reply, /live reserve (status|progress)/i);
});

test('treasury answer distinguishes owner disclosures from on-chain balances', async () => {
  const { body } = await ask('Are the purposes of wallets verified on chain?');
  assert.equal(body.source, 'reviewed_brief');
  assert.match(body.reply, /owner-supplied disclosures/);
  assert.match(body.reply, /lock balances.*read from Solana/);
});

test('reserve answer does not promise a live migration progress gauge', async () => {
  const { body } = await ask('Is live migration reserve progress available now?');
  assert.equal(body.source, 'reviewed_brief');
  assert.match(body.reply, /old mint.*quote-reserve/i);
  assert.match(body.reply, /old quote-reserve gauge does not describe current-token progress/i);
  assert.match(body.reply, /\/migration/);
});

test('Journey and lending answer separates the simulation from the private program', async () => {
  const { body } = await ask('How does the Journey relate to the real lending build?');
  assert.equal(body.source, 'reviewed_brief');
  assert.match(body.reply, /fictional educational/);
  assert.match(body.reply, /does not move real money/);
  assert.match(body.reply, /\/building#lending-progress/);
});

test('reviewed answers still reject off-origin requests', async () => {
  const { status, body } = await ask('What is live?', 'https://example.com');
  assert.equal(status, 403);
  assert.equal(body.code, 'E_ORIGIN');
});

test('staking answer uses the reviewed six-month 8 percent total-term proposal', async () => {
 const {body}=await ask('What are the staking targets for six months?');
 assert.equal(body.source,'reviewed_brief');assert.match(body.reply,/8% for six months/);
 assert.match(body.reply,/not APY or funded offers/);assert.doesNotMatch(body.reply,/6%/);
});
test('dashboard answer points to the released route and keeps public accounts closed',async()=>{
 const {body}=await ask('Where is the Command Deck dashboard?');
 assert.equal(body.source,'reviewed_brief');assert.match(body.reply,/\/command-deck/);
 assert.match(body.reply,/email-code sign-in/);assert.match(body.reply,/public registration.*closed/);assert.doesNotMatch(body.reply,/deploy-preview/);
});
test('Lens answer describes the live free guide and keeps model selection disabled',async()=>{
 const {body}=await ask('How does the Dossier Lens report guide work?');
 assert.equal(body.source,'reviewed_brief');assert.match(body.reply,/https:\/\/dossiertrack.co\/token-structure\b/);
 assert.match(body.reply,/without an external model/);assert.match(body.reply,/prepared but disabled/);
 assert.match(body.reply,/not proof of token safety/);assert.match(body.reply,/paid tiers remain closed/);
});
test('lock answer separates dated current-mint schedule from historical mint',async()=>{
 const {body}=await ask('What is locked in Streamflow?');
 assert.equal(body.source,'reviewed_brief');assert.match(body.reply,/three current-mint/);
 assert.match(body.reply,/100M/);assert.match(body.reply,/not a current balance guarantee/);
 assert.match(body.reply,/separate historical lock record/);
});


test('Alliance guidance distinguishes proposed challenges from enrollment',async()=>{
 const {body}=await ask('How do projects join the Alliance competitions?');
 assert.equal(body.source,'reviewed_brief');assert.match(body.reply,/alliance-pilot-briefs/);
 assert.match(body.reply,/competitions are not open/);assert.match(body.reply,/private review, not enrollment or publication/);
 assert.match(body.reply,/closed development build/);
});
test('account guidance supports existing email sign-in without requesting credentials',async()=>{
 const {body}=await ask('How do I sign in or register?');
 assert.equal(body.source,'reviewed_brief');assert.match(body.reply,/eight-digit code at \/account/);
 assert.match(body.reply,/Public registration remains closed/);assert.match(body.reply,/never in this chat/);
 assert.equal(body.sourcePage, '/account');
 assert.match(body.reply,/Account page shows the sign-in methods currently available/);
});

test('guest questions return reviewed answers with the relevant public destination', async () => {
  for (const [question, page] of [
    ['How do I make a meme?', '/alliance-wrong-moon'],
    ['Where is Meme Command?', '/alliance-wrong-moon'],
    ['How do I bring my project?', '/alliance-pilot-briefs'],
    ['How do we submit our project?', '/alliance-pilot-briefs'],
    ['How do I make a meme or bring my project?', '/alliance-wrong-moon']
  ]) {
    const {status, body} = await ask(question);
    assert.equal(status, 200);
    assert.equal(body.source, 'reviewed_brief');
    assert.equal(body.sourcePage, page);
    assert.match(body.reply, /as a guest/);
    assert.equal(body.reviewedOn, page === '/alliance-wrong-moon' ? '2026-11-28' : '2026-11-18');
    if (page === '/alliance-wrong-moon') {
      assert.match(body.reply, /Meme Command/);
    }
    if (page === '/alliance-pilot-briefs') {
      assert.match(body.reply, /^Start with the project challenge briefs/);
      assert.match(body.reply, /private review/);
      assert.match(body.reply, /still to be confirmed/);
    }
  }
});

test('released creator, image-assistance and social guidance never reads a model key or calls a provider',async()=>{
  const oldNetlify=globalThis.Netlify,oldFetch=globalThis.fetch;
  let keys=0,calls=0;
  globalThis.Netlify={env:{get(){keys++;throw Error('Model key must not be read');}}};
  globalThis.fetch=async()=>{calls++;throw Error('No provider request expected');};
  try {
    for(const question of ['Can I generate an image here?','Can I create a poster with AI?',
      'How do I use the AS prompt for a meme?', 'Does Meme Command use ChatGPT?',
      'How do I share to X?','How do I share my meme on Telegram?',
      'Can I challenge another member?','Can we wager GFOF on a challenge?',
      'How do I stake in a meme challenge?']) {
      const {status,body}=await ask(question);
      assert.equal(status,200);assert.equal(body.source,'reviewed_brief');
      assert.equal(body.sourcePage,'/alliance-wrong-moon');
      assert.equal(body.reviewedOn,'2026-11-28');
      if(/image|poster|AS prompt|ChatGPT/.test(question)) {
        assert.match(body.reply,/AS prompt builder/);
        assert.match(body.reply,/Direct image generation.*not connected/);
      }
      if(/share/.test(question)) {
        assert.match(body.reply,/attach it in the social app/);
        assert.match(body.reply,/nothing posts automatically/);
      }
      if(/challenge/.test(question)) {
        assert.match(body.reply,/proposals only/);
        assert.match(body.reply,/does not record opponent acceptance, run community voting, collect funds or provide escrow/);
        assert.doesNotMatch(body.reply,/staking pool|8%/);
      }
    }
    assert.equal(keys,0);assert.equal(calls,0);
  }finally{globalThis.fetch=oldFetch;if(oldNetlify===undefined)delete globalThis.Netlify;else globalThis.Netlify=oldNetlify;}
});

test('Swap guidance credits reviewed quotes and budgets without implying trade execution',async()=>{
  const page=readFileSync(new URL('../command-preview.html',import.meta.url),'utf8');
  assert.ok(page.includes("['/swap', 'Open Galactic Swap quote tools']"));
  for(const question of ['Can I swap GFOF?','What does the SOL quote budget do?','How does slippage work?']) {
    const {body}=await ask(question);
    assert.equal(body.source,'reviewed_brief');assert.equal(body.sourcePage,'/swap');
    assert.equal(body.reviewedOn,'2026-11-28');
    assert.match(body.reply,/Trading remains closed/);
    assert.match(body.reply,/total fees and account setup remain unknown/);
    assert.match(body.reply,/does not sign or submit transactions/);
  }
});

test('new guidance retains the existing origin boundary',async()=>{
  const {status,body}=await ask('How do I share to X?','https://example.com');
  assert.equal(status,403);assert.equal(body.code,'E_ORIGIN');
});
