import test from 'node:test';
import assert from 'node:assert/strict';
import {parseArtifactRef} from '@merlin/protocol';
import {PinnedBundle,resolveAnchor} from '@merlin/evidence-runtime';
const f={stableId:null,tag:'button',role:'button',name:'Continue',context:['landmark:region:Checkout','landmark:main:Store'],href:null};
const a={objectId:'cta',fingerprint:f};
const m=(index,changes={})=>({index,fingerprint:{...f,...changes},properties:{width:100}});
test('frozen identity matrix: exact semantic keys, structural corroboration and abstention',()=>{
 const cases=[
 ['stable key after reorder',{...a,fingerprint:{...f,stableId:'buy'}},[m(5,{stableId:'buy'}),m(1)],'matched'],
 ['unique fallback after reorder',a,[m(8,{name:'Cancel'}),m(5)],'matched'],
 ['same context duplicate',a,[m(1),m(2)],'blocked'],
 ['same stable key duplicate',{...a,fingerprint:{...f,stableId:'buy'}},[m(1,{stableId:'buy'}),m(2,{stableId:'buy'})],'blocked'],
 ['lost stable key',{...a,fingerprint:{...f,stableId:'buy'}},[m(1)],'blocked'],
 ['renamed neighbor',a,[m(1,{name:'Continue now'})],'blocked'],
 ['added unlabelled hierarchy',a,[m(1,{context:['landmark:region:Checkout']})],'matched'],
 ['lost contextual anchor',a,[m(1,{context:['landmark:region:Other']})],'blocked'],
 ['reused key with different role',{...a,fingerprint:{...f,stableId:'buy'}},[m(1,{stableId:'buy',role:'link'})],'blocked'],
 ['conflicting deepest context',a,[m(1,{context:['landmark:region:Returns','landmark:main:Store']})],'blocked']
 ];
 for(const [label,anchor,candidates,expected] of cases)assert.equal(resolveAnchor(anchor,candidates).status,expected,label);
});
test('byte pin is immutable, order-independent and rejects path tricks',()=>{
 const bytes=Buffer.from('<button>one</button>');
 const a={path:'/index.html',bytes},b={path:'/app.js',bytes:Buffer.from('1;')};
 const bundle=new PinnedBundle('/index.html',[a,b]);
 assert.equal(bundle.digest,new PinnedBundle('/index.html',[b,a]).digest);
 const pin=bundle.artifact('build',1);
 class FakeBundle extends PinnedBundle{resource(){return {bytes:Buffer.from('forged'),contentType:'text/html'};}}
 assert.throws(()=>new FakeBundle('/index.html',[a,b]),/native pinned bundle/);
 assert.throws(()=>PinnedBundle.assertNative(Object.create(PinnedBundle.prototype)),/native pinned bundle/);
 assert.throws(()=>PinnedBundle.assertNative(new Proxy(bundle,{})),/native pinned bundle/);
 assert.ok(Object.isFrozen(PinnedBundle.prototype));
 assert.deepEqual(parseArtifactRef(pin),pin);
 for(const id of ['bad/id','bad@id','a'.repeat(129),'constructor'])assert.throws(()=>bundle.artifact(id,1));
 assert.throws(()=>bundle.assertPin({...pin,uri:'merlin-bundle:'+pin.sha256}));
 bytes[0]=0;bundle.resource('/index.html').bytes[0]=0;
 assert.equal(bundle.resource('/index.html').bytes.toString(),'<button>one</button>');
 assert.throws(()=>new PinnedBundle('/index.html',[a,b]).assertPin(pin),/match pin/);
 for(const path of ['/../index.html','/%2e%2e/index.html','//index.html','/index.html?x=1'])assert.throws(()=>new PinnedBundle('/index.html',[{path,bytes}]));
 assert.notEqual(new PinnedBundle('/index.html?fixture=1',[a,b]).digest,new PinnedBundle('/index.html',[a,b]).digest);
});
