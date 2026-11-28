import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAiBrief,buildChallengeDraft} from '../assets/federation/fed-creator-tools.mjs';

const now = new Date('2026-11-28T14:00:00Z');
const challenge = {
  challenger:'GFOF crew',opponent:'Example crew',opponentKind:'project',format:'meme',
  theme:'The first day two crews share a station',entriesClose:'2026-12-05T18:00',
  votingClose:'2026-12-06T18:00',pledgeKind:'honor',pledgeDetail:'',
};

test('AI briefs preserve the concept and request original art, accessible text and editable captions',()=>{
  const prompt=buildAiBrief({concept:'A shuttle delivers a moon-sized pizza',format:'meme',tone:'playful'});
  assert.match(prompt,/moon-sized pizza/);
  assert.match(prompt,/at most 90 characters/);
  assert.match(prompt,/accessible image description/);
  assert.match(prompt,/original characters/);
  assert.throws(()=>buildAiBrief({concept:'',format:'meme',tone:'playful'}));
  assert.throws(()=>buildAiBrief({concept:'A moon',format:'unknown',tone:'playful'}));
});

test('challenge proposals retain UTC deadlines, voting limits and unresolved acceptance',()=>{
  const text=buildChallengeDraft(challenge,now);
  assert.match(text,/GFOF crew challenges Example crew/);
  assert.match(text,/2026-12-05T18:00:00.000Z/);
  assert.match(text,/One entry choice per eligible verified Federation account/);
  assert.match(text,/records no opponent acceptance, live ballot, funded prize or escrow/);
  assert.match(text,/Bragging rights/);
});

test('matched stakes are explicit proposals and require terms and amount details',()=>{
  const text=buildChallengeDraft({...challenge,pledgeKind:'matched',pledgeDetail:'Each crew proposes 100 GFOF'},now);
  assert.match(text,/Matched crypto stake proposal · Each crew proposes 100 GFOF/);
  assert.match(text,/jurisdiction and age eligibility review/);
  assert.match(text,/refund terms/);
  assert.throws(()=>buildChallengeDraft({...challenge,pledgeKind:'matched'},now),/Describe the proposed/);
});

test('invalid, past or inverted deadlines and self-challenges refuse a usable brief',()=>{
  for(const change of [
    {entriesClose:'2026-11-27T18:00'},{entriesClose:'2026-02-30T18:00'},
    {votingClose:'2026-12-05T17:59'},{votingClose:''},{opponent:'gfof CREW'},
    {opponentKind:'unknown'},{pledgeKind:'unknown'},{theme:'x'.repeat(301)},
  ]) assert.throws(()=>buildChallengeDraft({...challenge,...change},now));
});
