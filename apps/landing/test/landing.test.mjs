import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {ribbonPoint,buildGeometry,projectPoint} from '../src/light-form.js';
const asset=path=>readFile(new URL('../'+path,import.meta.url));
test('original folded ribbons are deterministic, finite, and taper to one point',()=>{
  const geometry=buildGeometry();
  assert.deepEqual(geometry,buildGeometry());
  assert.equal(geometry.strips.length,4);
  for(let b=0;b<4;b++){
    for(const t of [0,.25,.5,.75,1])for(const v of [-1,0,1]){
      const p=ribbonPoint(b,t,v);assert.equal(p.length,3);assert.ok(p.every(n=>Number.isFinite(n)&&Math.abs(n)<2));
    }
    for(const t of [0,1])assert.ok(ribbonPoint(b,t,-1).every((n,i)=>Math.abs(n-ribbonPoint(b,t,1)[i])<1e-9));
  }
  for(const args of [[4,0,0],[0,-1,0],[0,.5,2],[0,NaN,0]])assert.throws(()=>ribbonPoint(...args),RangeError);
  const compact=buildGeometry(true);assert.ok(compact.particles.length<geometry.particles.length);
  assert.ok(compact.strips[0].strands.length<geometry.strips[0].strands.length);
});
test('camera projection is finite on desktop and mobile across pointer and time samples',()=>{
  for(const compact of [false,true])for(const time of [0,5,20])for(const px of [-1,0,1]){
    const view={w:compact?390:1000,h:compact?400:900,compact,time,px,py:px};
    for(const strip of buildGeometry(compact).strips){
      for(const p of strip.strands[2].points){
        const q=projectPoint(p,view);assert.ok(q.every(Number.isFinite));assert.ok(q[3]>0);
      }
    }
  }
});
test('captured local fixture artifacts and licensed fonts retain provenance',async()=>{
  const expected={
    'public/proof/revision-r0.png':'28060b430e961c3aff4e510774b44f6933989fe92542eef08dfbedbfb6ba9fa6',
    'public/proof/revision-r1.png':'92f7baed0c5a91ec1107f5caa5d50ed1c31041d2ce7aa0c37378ac23d74b5185',
    'public/fonts/InstrumentSerif-Regular.ttf':'498efd461f6ddfcb7a111bf9a565709d2085d48201d501ead960d93e84ffbb88',
    'public/fonts/InstrumentSerif-Italic.ttf':'08939b8bdf534afec24ae0ef5e03f948940cd9a8fe08e7fecbad040e62327385',
    'public/fonts/InstrumentSans-Variable.ttf':'b24f1812584816958afcf22e22d08e44318c5e51651e25d2438efdde389b33b1',
    'public/fonts/InstrumentSerif-OFL.txt':'129ed7618959716959f2941fdd5b49e0ad6e6c1d78726761786a00253d865521',
    'public/fonts/InstrumentSans-OFL.txt':'9e27a72ed30eb49a08678f6a5d6ed98ec7ba5368f541637ee0683ec9134ef966'
  };
  for(const [path,hash] of Object.entries(expected))assert.equal(createHash('sha256').update(await asset(path)).digest('hex'),hash,path);
  for(const name of ['InstrumentSerif','InstrumentSans'])assert.match((await asset('public/fonts/'+name+'-OFL.txt')).toString(),/SIL OPEN FONT LICENSE Version 1.1/);
});
test('landing distinguishes the artificial presence and synthetic captured artifact from a live agent',async()=>{
  const html=(await asset('index.html')).toString();
  assert.match(html,/Synthetic fixture/);assert.match(html,/No model ran during this fixture test/);
  assert.match(html,/Open source · In development/);assert.match(html,/id="merlin-presence"/);
  assert.match(html,/https:\/\/github\.com\/omnmlr\/agent-merlin/);
  assert.doesNotMatch(html,/script[^>]*src="https?:/i);
});
