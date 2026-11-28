import test from 'node:test';import assert from 'node:assert/strict';
import {createSwapCatalog} from '../assets/federation/swap/catalog-core.mjs';
import {parseDecimalUnits,formatDecimalUnits} from '../assets/federation/swap/decimal-units.mjs';
import {SWAP_CATALOG,SOL,GFOF,USDC,QUOTE_PAIRS,quoteLinkForMint,quotePairFromSearch} from '../assets/federation/swap/token-registry.mjs';
const flags=()=>({research:true,quote:true,trade:false});
test('handoff links use exact reviewed mints without carrying an address, balance or amount',()=>{
 for(const mint of [SOL.mint,GFOF.mint,USDC.mint]){
  const url=new URL(quoteLinkForMint(mint),'https://example.test');
  assert.equal(url.pathname,'/swap');
  assert.deepEqual([...url.searchParams.keys()],['inputMint','outputMint']);
  assert.equal(quotePairFromSearch(url.search).state,'selected');
 }
 assert.equal(quoteLinkForMint('11111111111111111111111111111111'),null);
 for(const search of ['?inputMint='+SOL.mint,'?outputMint='+GFOF.mint,
  '?inputMint='+SOL.mint+'&inputMint='+SOL.mint+'&outputMint='+GFOF.mint,
  '?inputMint='+SOL.mint+'&outputMint=unknown']){
  assert.equal(quotePairFromSearch(search).state,'invalid');
 }
});
function setup(){
 const data={chains:[{id:'test-a',name:'Synthetic chain A',adapterId:'a'}],tokens:[{id:'a/one',chainId:'test-a',kind:'token',reference:'ref-1',symbol:'SAME',name:'One',decimals:18,capabilities:flags()},{id:'a/two',chainId:'test-a',kind:'token',reference:'ref-2',symbol:'SAME',name:'Two',decimals:0,capabilities:flags()}],routes:[{id:'a/one-to-two',inputId:'a/one',outputId:'a/two',providerId:'p',capabilities:flags()}]};
 const adapters={chainAdapters:{a:{chainId:'test-a',validateAsset:t=>/^ref-\d+$/.test(t.reference),canonicalReference:t=>t.reference}},providerAdapters:{p:{chainIds:['test-a'],buildQuoteRequest:r=>({synthetic:true,input:r.input.reference,amount:r.amount})}}};
 return {data,adapters,build:()=>createSwapCatalog(data,adapters)};
}
test('current registrations preserve all six explicit routes and keep execution closed',()=>{assert.equal(SWAP_CATALOG.chains.length,1);assert.equal(SWAP_CATALOG.routes.length,6);assert.equal(SWAP_CATALOG.executionEnabled,false);for(const p of QUOTE_PAIRS){const r=SWAP_CATALOG.quoteRequest(p.id,'1');assert.equal(new URL(r.url).searchParams.get('inputMint'),p.input.mint);assert.equal(SWAP_CATALOG.route(p.id).executionEnabled,false);}});
test('matching tickers do not merge distinct chain/reference assets',()=>{const c=setup().build();assert.equal(c.tokens[0].symbol,c.tokens[1].symbol);assert.notEqual(c.tokens[0].identity,c.tokens[1].identity);assert.ok(Object.isFrozen(c.tokens[0].capabilities));});
test('new token alone does not create a route or enable execution',()=>{const f=setup();f.data.tokens.push({...f.data.tokens[0],id:'a/three',reference:'ref-3'});const c=f.build();assert.equal(c.tokens.length,3);assert.equal(c.routes.length,1);assert.throws(()=>c.route('a/three'));assert.equal(c.executionEnabled,false);});
test('duplicate ids and canonical references refuse',()=>{for(const change of [f=>f.data.tokens.push({...f.data.tokens[0]}),f=>f.data.tokens[1].reference='ref-1',f=>f.data.chains.push({...f.data.chains[0]}),f=>f.data.routes.push({...f.data.routes[0]})]){const f=setup();change(f);assert.throws(f.build);}});
test('unregistered adapters, invalid references and capability escalation refuse',()=>{for(const change of [f=>f.data.chains[0].adapterId='unknown',f=>f.data.tokens[0].reference='invalid',f=>f.data.tokens[0].decimals=37,f=>f.data.tokens[0].capabilities.quote=false,f=>f.data.routes[0].providerId='unknown']){const f=setup();change(f);assert.throws(f.build);}});
test('a second chain requires its own adapter; same-chain providers cannot bridge',()=>{const f=setup();f.data.chains.push({id:'test-b',name:'Synthetic chain B',adapterId:'b'});f.adapters.chainAdapters.b={...f.adapters.chainAdapters.a,chainId:'test-b'};f.data.tokens.push({...f.data.tokens[1],id:'b/two',chainId:'test-b'});assert.equal(f.build().chains.length,2);f.data.routes.push({...f.data.routes[0],id:'cross',outputId:'b/two'});assert.throws(f.build);});
test('caller mutation cannot replace the registered quote provider or asset bindings',()=>{const f=setup(),c=f.build();f.adapters.providerAdapters.p={chainIds:['test-a'],buildQuoteRequest:()=>{throw Error('replaced');}};f.data.tokens[0].reference='ref-99';assert.equal(c.quoteRequest('a/one-to-two','1').input,'ref-1');});
test('trade capability flags do not expose an execution method',()=>{const f=setup();for(const x of [...f.data.tokens,...f.data.routes])x.capabilities.trade=true;const c=f.build();assert.equal(c.executionEnabled,false);assert.equal(c.route('a/one-to-two').executionEnabled,false);assert.equal(c.execute,undefined);});
test('decimal arithmetic supports zero, six, nine, eighteen and thirty-six without rounding',()=>{const max=(1n<<256n)-1n;for(const d of [0,6,9,18,36]){assert.equal(parseDecimalUnits('1',d,max),(10n**BigInt(d)).toString());assert.equal(formatDecimalUnits((10n**BigInt(d)).toString(),d,max),'1');}assert.equal(parseDecimalUnits('0.000000000000000001',18,max),'1');assert.equal(formatDecimalUnits('1',18,max),'0.000000000000000001');for(const v of ['1e18','-1','1,000','0'])assert.throws(()=>parseDecimalUnits(v,18,max));assert.throws(()=>parseDecimalUnits('256',0,255n));});
