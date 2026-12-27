import test from 'node:test';
import assert from 'node:assert/strict';
import {KNOTS,ROOT,centerline,surfacePoint,projectPoint,budget,createGeometry,stateFor,interpolateState} from '../src/geometry.ts';
import {pixelSize} from '../src/index.ts';
test('separate non-spherical ribbon arcs are continuous and finite',()=>{
 for(let b=0;b<KNOTS.length;b++){
  assert.deepEqual(centerline(b,0),ROOT);
  let previous=centerline(b,0);
  for(let i=1;i<=100;i++){
   const p=centerline(b,i/100);
   assert(p.every(Number.isFinite));assert.ok(Math.hypot(...p.map((x,j)=>x-previous[j]!))<.35);
   previous=p;
   for(const u of [-1,0,1])assert(surfacePoint(b,i/100,u,2,stateFor('working')).every(Number.isFinite));
  }
 }
 assert.notDeepEqual(centerline(0,.55),centerline(1,.55));
 assert.ok(centerline(2,.43)[1]>.6);
 const p=projectPoint(ROOT,88,76,'compact');assert(p[1]>55&&p[1]<76);
});
test('states use explicit host state, real listening amplitude only and smooth transitions',()=>{
 assert.equal(stateFor('working',1).level,0);assert.equal(stateFor('idle',1).level,0);
 assert.equal(stateFor('listening',8).level,1);assert.equal(stateFor('listening',NaN).level,0);
 const from=stateFor('idle'),target=stateFor('working');
 const progress=interpolateState(from,target,.1);assert(progress.spread>from.spread&&progress.spread<target.spread);
 assert(stateFor('approval').flow<stateFor('idle').flow);
 assert.throws(()=>stateFor('arbitrary' as never));
});
test('bounded immutable parameter model for compact and hero quality',()=>{
 const big=createGeometry('high','hero'),small=createGeometry('low','compact');
 assert.equal(big.budget.branches,5);assert.equal(small.budget.branches,3);
 assert(big.mesh.length/5<40_000);assert(big.filaments.length/5<50_000);
 assert.equal(big.particles.length/5,budget('high','hero').particles);
 assert(small.mesh.length<big.mesh.length/3);assert(small.particles.length<big.particles.length);
 assert.deepEqual(createGeometry('low','compact').particles,small.particles);
 assert([...small.mesh].every(Number.isFinite));
});
test('backing buffer resolution remains limited at extreme sizes and density',()=>{
 for(const args of [[1600,900,3],[390,844,4],[88,76,3],[99999999,99999999,50],[0,0,2]] as const){
  const p=pixelSize(args[0],args[1],args[2],'high','hero');assert(p.width*p.height<=1_450_000&&p.width<=2048&&p.height<=2048);
 }
 assert(pixelSize(64,64,3,'low','compact').dpr<=1.75);
});
