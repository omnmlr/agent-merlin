import test from 'node:test';
import assert from 'node:assert/strict';
import {budget,stateFor,interpolateState} from '../src/geometry.ts';
import {pixelSize} from '../src/index.ts';
test('explicit states, actual listening level only, controlled color and motion',()=>{
 assert.equal(stateFor('working',1).level,0);assert.equal(stateFor('idle',1).level,0);
 assert.equal(stateFor('listening',8).level,1);assert.equal(stateFor('listening',NaN).level,0);
 const from=stateFor('idle'),target=stateFor('working');
 const progress=interpolateState(from,target,.1);
 assert(progress.motion>from.motion&&progress.motion<target.motion);
 assert(stateFor('approval').flow<stateFor('idle').flow);
 assert(stateFor('working').chroma>stateFor('idle').chroma);
 assert.notEqual(stateFor('listening').hue,stateFor('approval').hue);
 assert.throws(()=>stateFor('arbitrary' as never));
});
test('fixed ray budget compact vs rich hero and static still supplies meaningful state',()=>{
 const hero=budget('high','hero'),compact=budget('low','compact');
 assert(hero.steps<=64&&hero.interiorSamples<=9&&hero.sparks<=12);
 assert(compact.steps<hero.steps&&compact.interiorSamples<hero.interiorSamples&&compact.sparks<hero.sparks);
 assert(budget('static','compact').steps>0);
});
test('backing buffer resolution remains limited at extreme sizes and density',()=>{
 for(const args of [[1600,900,3],[390,844,4],[88,76,3],[99999999,99999999,50],[0,0,2]] as const){
  const p=pixelSize(args[0],args[1],args[2],'high','hero');assert(p.width*p.height<=420_000&&p.width<=2048&&p.height<=2048);
 }
 assert(pixelSize(64,64,3,'low','compact').dpr<=1.75);
 assert(pixelSize(3000,3000,3,'low','compact').width*pixelSize(3000,3000,3,'low','compact').height<=90_000);
});
