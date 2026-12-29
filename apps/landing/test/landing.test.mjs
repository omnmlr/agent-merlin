import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {streamPoint,portalPoint,project3D,cubePoint,persistentLag} from '../src/data-field.js';
const read=p=>readFile(new URL('../'+p,import.meta.url));
test('pixel streams and orbital layers are original finite depth geometry',()=>{
  for(const side of [-1,1])for(const lane of [0,5,18])for(const t of [0,.25,.5,.75,1]){
    const p=streamPoint(side,lane,t);assert.ok(p.every(Number.isFinite));
    for(const [w,h,compact] of [[1440,369,false],[390,365,true]]){
      const a=project3D(p,{w,h,compact,yaw:.1,pitch:.2}),b=project3D(p,{w,h,compact,yaw:.41,pitch:.13});
      assert.equal(a.length,4);assert.ok(a.every(Number.isFinite));assert.notDeepEqual(a,b);
    }
  }
  assert.ok(Math.abs(streamPoint(1,2,1)[0])<1e-9);
  const first=portalPoint(4,.3,0);assert.notDeepEqual(first,portalPoint(4,.3,3));
  assert.throws(()=>streamPoint(0,1,.25),RangeError);assert.throws(()=>portalPoint(-1,0),RangeError);
});
test('projected memory cube responds to assembly and camera',()=>{
  for(const i of [0,24,120,342])for(const t of [.2,.6,1]){
    const p=cubePoint(i,7,t,1);assert.ok(p.every(Number.isFinite));
    assert.ok(project3D(p,{w:390,h:600,compact:true,mode:'memory'}).every(Number.isFinite));
  }
  assert.notDeepEqual(cubePoint(17,7,.3,0),cubePoint(17,7,1,0));
  assert.notDeepEqual(cubePoint(17,7,1,0),cubePoint(17,7,1,2));
});
test('low-power threshold requires repeated slow frames; ordinary cadence stays running',()=>{
  let n=0;for(const d of [16,33,66,100])n=persistentLag(n,d);assert.equal(n,0);
  for(let i=0;i<7;i++)n=persistentLag(n,137);assert.equal(n,7);
  n=persistentLag(n,16);assert.equal(n,6);n=persistentLag(n,151);n=persistentLag(n,155);assert.equal(n,8);
  for(let i=0;i<8;i++)n=persistentLag(n,33);assert.equal(n,0);
});
test('same approved artwork and official shared Geist font bytes remain unchanged',async()=>{
  const files={
    'public/proof/workspace-ready-mobile.png':'689f1ec8c8da7ee48509bdd19c26eaf7f80359323d5a5b54a5917e60984d0d14',
    'public/proof/workspace-direction-mobile.png':'cb0bea718b80d9020fea4dc6722321e9b06afc855bc1e581d7388f59d07a7d21',
    'public/proof/workspace-direction-desktop.png':'9865746cd977b8a22a2015065663e736d061dd0f4d452ed0a3663394d8af702c',
    'public/proof/workspace-ready-desktop.png':'2fdafa75a79d6c4d56a055f45786c610c03666dc66afba16b0f0094003dbd345',
    'public/fonts/GeistSans-Variable.woff2':'a369fcf5628ea2aa4e1b9e2ec6a5b3624e365bda588e1f0f2f12b564f728fbb8',
    'public/fonts/GeistMono-Variable.woff2':'fba8f577f38a2bbcbe818efa6348dd58f36303a10b8737c42fefad275be563ab',
    'public/fonts/Geist-OFL.txt':'930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137',
    '../../packages/presence-visual/assets/merlin-approved-blue.webp':'e13216d0e29af8f77ddbbc783fed2a8d4784515faff75fffa7039c854f395863'
  };
  for(const [path,digest] of Object.entries(files))assert.equal(createHash('sha256').update(await read(path)).digest('hex'),digest,path);
  assert.match((await read('public/fonts/Geist-OFL.txt')).toString(),/SIL OPEN FONT LICENSE Version 1.1/i);
});
test('one actual Try Merlin route, honest fixture language, no old identity or remote scripts',async()=>{
  const html=(await read('index.html')).toString();
  assert.equal((html.match(/href="\/workspace\/"/g)||[]).length,1);
  assert.doesNotMatch(html,/href="\/workspace\/\?fixture=1"/,'example is explicit after the blank workspace');
  assert.match(html,/No live AI or provider access/);
  assert.match(html,/merlin-approved-blue\.webp/);assert.match(html,/Actual local workspace/);assert.doesNotMatch(html,/revision-r0|revision-r1/);
  assert.doesNotMatch(html,/Instrument Serif|sigil\.svg|silver ribbon|STILL STUDIO|FORME \/ WEBSITE STUDY/i);
  assert.doesNotMatch(html,/<script[^>]*src="https?:/i);
  assert.match(html,/<header[^>]*>[\s\S]*?class="brand"[\s\S]*?class="repo-link"[\s\S]*?<span>GitHub<\/span>[\s\S]*?<\/header>/);
  const footer=html.match(/<footer[^>]*>[\s\S]*?<\/footer>/)?.[0];
  assert.ok(footer);
  assert.match(footer,/href="https:\/\/x\.com\/omnmlr"/);
  assert.match(footer,/X · @omnmlr/);
  assert.equal((html.match(/href="https:\/\/x\.com\/omnmlr"/g)||[]).length,1);
});
