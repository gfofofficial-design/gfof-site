import test from 'node:test';
import assert from 'node:assert/strict';
import {socialShareTargets,updateSocialLinks} from '../assets/federation/fed-creator-social.mjs';
const activity='https://galacticfederation.co/alliance-wrong-moon';

test('social composers encode the current text and canonical link on fixed HTTPS origins',()=>{
  const caption='It followed us home! & why? #GFOF 🚀';
  const links=socialShareTargets(caption);
  const x=new URL(links.x),telegram=new URL(links.telegram),whatsapp=new URL(links.whatsapp),bluesky=new URL(links.bluesky);
  assert.equal(x.origin,'https://x.com');assert.equal(x.pathname,'/intent/tweet');
  assert.equal(x.searchParams.get('text'),caption);assert.equal(x.searchParams.get('url'),activity);
  assert.equal(telegram.origin,'https://t.me');assert.equal(telegram.searchParams.get('text'),caption);
  assert.equal(telegram.searchParams.get('url'),activity);
  assert.equal(whatsapp.origin,'https://wa.me');assert.equal(whatsapp.searchParams.get('text'),caption+'\n\n'+activity);
  assert.equal(bluesky.origin,'https://bsky.app');assert.equal(bluesky.searchParams.get('text'),caption+'\n\n'+activity);
});

test('long social excerpts retain the canonical link and do not split Unicode surrogate pairs',()=>{
  const links=socialShareTargets('🚀'.repeat(400)+'\n'+activity);
  const x=new URL(links.x),bluesky=new URL(links.bluesky);
  assert.equal(Array.from(x.searchParams.get('text')).length,120);
  assert.match(x.searchParams.get('text'),/…$/);
  assert.equal(x.searchParams.get('url'),activity);
  assert.ok(Array.from(bluesky.searchParams.get('text')).length<=300);
  for(const link of Object.values(links))assert.ok(!link.includes('%EF%BF%BD'));
  assert.equal(new URL(links.telegram).searchParams.get('text'),'🚀'.repeat(400));
  const family='👨‍👩‍👧‍👦';
  const short=new URL(socialShareTargets(family.repeat(40)).x).searchParams.get('text');
  assert.equal(short.slice(0,-1).split(family).join(''),'');
});

test('invalid or empty text produces no outgoing link and edits remove stale destinations',()=>{
  for(const value of ['',null,undefined,' '.repeat(3),'x'.repeat(6001),activity])assert.equal(socialShareTargets(value),null);
  const elements=new Map();
  const document={getElementById(id){if(!elements.has(id))elements.set(id,{removeAttribute(key){delete this[key];}});return elements.get(id);}};
  updateSocialLinks(document,'share','First caption');
  assert.equal(elements.get('share').hidden,false);
  assert.equal(elements.get('share-x').rel,'noopener noreferrer');
  assert.equal(elements.get('share-x').target,'_blank');
  updateSocialLinks(document,'share','Edited caption');
  assert.equal(new URL(elements.get('share-x').href).searchParams.get('text'),'Edited caption');
  updateSocialLinks(document,'share','');
  assert.equal(elements.get('share').hidden,true);
  for(const platform of ['x','telegram','whatsapp','bluesky'])assert.equal(elements.get('share-'+platform).href,undefined);
});
