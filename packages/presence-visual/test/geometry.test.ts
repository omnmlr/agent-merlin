import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {particleBudget,stateFor,interpolateState,fitArtwork} from '../src/geometry.ts';
import {APPROVED_ARTWORK_SHA256,DELIVERY_ARTWORK_SHA256,pixelSize} from '../src/index.ts';
test('canonical approved PNG and exact derivative bytes remain pinned',()=>{
 const hash=(file:string)=>createHash('sha256').update(readFileSync(new URL('../assets/'+file,import.meta.url))).digest('hex');
 assert.equal(hash('merlin-approved-blue.png'),APPROVED_ARTWORK_SHA256);
 assert.equal(hash('merlin-approved-blue.webp'),DELIVERY_ARTWORK_SHA256);
});
test('states use only real listening level and blue-spectrum accents',()=>{
 assert.equal(stateFor('working',1).level,0);assert.equal(stateFor('idle',1).level,0);
 assert.equal(stateFor('listening',8).level,1);assert.equal(stateFor('listening',NaN).level,0);
 assert(stateFor('listening',1).brightness>stateFor('listening',0).brightness);
 const from=stateFor('idle'),target=stateFor('working'),progress=interpolateState(from,target,.1);
 assert(progress.bob>from.bob&&progress.bob<target.bob);
 assert(stateFor('approval').speed<stateFor('idle').speed);
 for(const state of ['idle','working','listening','approval'] as const){
  const tone=stateFor(state);assert(tone.blue>=tone.green&&tone.green>=tone.red);
 }
 assert.throws(()=>stateFor('arbitrary' as never));
});
test('approved image keeps aspect ratio and particle work stays bounded',()=>{
 const hero=particleBudget('high','hero'),compact=particleBudget('low','compact');
 assert(hero<=22&&compact<=5&&compact<hero);
 const p=fitArtwork(72,72,1216,1293);
 assert(p.width<=72&&p.height<=72&&Math.abs(p.width/p.height-1216/1293)<.02);
});
test('backing buffer resolution remains limited at extreme sizes',()=>{
 for(const args of [[1600,900,3],[390,844,4],[88,76,3],[99999999,99999999,50],[0,0,2]] as const){
  const p=pixelSize(args[0],args[1],args[2],'high','hero');assert(p.width*p.height<=420_000&&p.width<=2048&&p.height<=2048);
 }
 assert(pixelSize(64,64,3,'low','compact').dpr<=1.75);
 const c=pixelSize(3000,3000,3,'low','compact');assert(c.width*c.height<=90_000);
});
