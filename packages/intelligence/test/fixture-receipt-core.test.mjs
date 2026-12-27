import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir,mkdtemp,readFile,rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoreStore,createCoreServer,createFixtureAuthenticator,makeCounterFixture } from '@merlin/server';
import { CoreHost,Intelligence } from '@merlin/intelligence';
import { digest } from '../src/boundary.ts';
import { fixtureReceiptWire } from '../src/fixture-receipt.ts';

const uuid=()=>randomUUID(),signal=()=>new AbortController().signal;
async function until(fn,predicate,timeout=5000){const end=Date.now()+timeout;for(;;){const v=await fn();if(predicate(v))return v;if(Date.now()>end)throw Error('Timed out waiting for actual local receipt');await new Promise(r=>setTimeout(r,15));}}
async function studio(t,{flags='',timeout=1500}={}){
  const root=await mkdtemp(join(tmpdir(),'merlin-intelligence-receipt-')),workerRoot=join(root,'worker'),stateDirectory=join(root,'private');await mkdir(workerRoot,{mode:0o700});
  const owner={id:'director',token:uuid(),canCreateProject:true},viewer={id:'viewer',token:uuid()},auth=createFixtureAuthenticator([owner,viewer]);
  const db=join(root,'core.sqlite'),database=join(root,'intelligence.sqlite');let store=new CoreStore(db);
  const projectId=store.createProject('Actual local fixture receipt studio',owner.id).id;store.setMember(projectId,owner.id,viewer.id,'viewer');store.putSurface(projectId,makeCounterFixture(projectId));
  const tracePath=join(stateDirectory,'trace.jsonl'),managedAgents={mode:'fixture',stateDirectory,workers:[{projectId,workerId:'frontend',workspaceRoot:workerRoot,command:process.execPath,args:[fileURLToPath(new URL('../../agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url))],fixtureEnv:{FIXTURE_TRACE_PATH:tracePath,FIXTURE_STATE_PATH:join(stateDirectory,'worker.json'),FIXTURE_FLAGS:flags},requestTimeoutMs:timeout}]};
  let core,base,closed=false,drop=null;const calls=[];
  const open=async(managed=true)=>{core=createCoreServer({auth,store,...(managed?{managedAgents}:{})});core.server.listen(0,'127.0.0.1');await once(core.server,'listening');base='http://127.0.0.1:'+core.server.address().port;closed=false;};
  const close=async()=>{if(closed)return;closed=true;await core.stop();store.close();};
  const request=who=>async(path,options)=>{
    assert(/^\/api\/(?:whoami|projects\/)/.test(path)); // fixed relative trusted localhost only
    const {method,body,signal}=options;calls.push({path,method,body:body?structuredClone(body):undefined});
    if(method==='POST'&&drop&&path.endsWith(drop.suffix)){
      const rule=drop;drop=null;const data=JSON.stringify(body);let committed=false,unsubscribe=()=>{};
      return new Promise((resolve,reject)=>{
        const r=httpRequest(base+path,{method,signal,headers:{'content-type':'application/json','content-length':Buffer.byteLength(data),authorization:'Bearer '+who.token}},res=>{res.resume();reject(new Error('Fixture response unexpectedly delivered'));});
        const timer=setTimeout(()=>{r.destroy();reject(new Error('Fixture did not commit'));},4000);
        unsubscribe=store.subscribe(e=>{if(!committed&&rule.event(e,body)){committed=true;r.destroy(new Error('Synthetic transport lost committed response'));}});
        r.on('error',error=>{clearTimeout(timer);reject(error);});r.end(data);
      }).finally(unsubscribe);
    }
    const r=await fetch(base+path,{redirect:'error',method,signal,headers:{'content-type':'application/json',authorization:'Bearer '+who.token},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,body:await r.json()};
  };
  const transport=request(owner),hostOptions={projectId,actorId:owner.id,managed:'fixture',lineage:'v1',receipts:'fixture-v1'};
  const makeHost=(request=transport)=>new CoreHost({...hostOptions,request});
  const engine=(host=makeHost())=>new Intelligence({database,host,projectId,actorId:owner.id,authorize:()=>true,catalog:{workers:[{workerId:'frontend',skills:['code']}],tools:[]}});
  const send=(engine,body)=>{const seq=engine.snapshot().lastUserSeq+1;return engine.input({projectId,actorId:owner.id,id:'input-'+seq,seq,body:typeof body==='string'?{kind:'text',text:body}:body});};
  const trace=async()=>{const raw=await readFile(tracePath,'utf8').catch(()=>null);return raw?raw.trim().split('\n').filter(Boolean).map(JSON.parse):[];};
  try{await open();}catch(error){if(core)await close();await rm(root,{recursive:true,force:true});throw error;}
  t.after(async()=>{await close();await rm(root,{recursive:true,force:true});});
  return {projectId,actorId:owner.id,root,database,host:makeHost,hostOptions,request:transport,viewer:request(viewer),store:()=>store,engine,send,calls,trace,
    dropNext(suffix,event){drop={suffix,event};},async restart(managed=true){await close();store=new CoreStore(db);await open(managed);}};
}
async function command(host,projectId,fields){const w=await host.read(signal()),jobId=uuid(),requestId=uuid();return {projectId,projectRevision:w.project.revision,requestId,jobId,basis:digest({jobId,requestId,revision:w.project.revision}),...fields};}
function posts(lab){return lab.calls.filter(c=>c.method==='POST');}
function lookups(lab){return lab.calls.filter(c=>c.method==='GET'&&c.path.includes('/operations/'));}

test('actual CoreHost/Intelligence lost managed response reconciles exact bound receipt after both restart, never dispatches again or infers terminal state',async t=>{
  const lab=await studio(t,{flags:'ack-only-interrupt'});let host=lab.host(),engine=lab.engine(host);t.after(()=>engine.close());
  await engine.refresh();lab.dropNext('/submit',e=>e.type==='agent.turn.accepted');
  await lab.send(engine,'code: hold');const run=await engine.run();assert.equal(run.reason,'unknown_admission',JSON.stringify([run,engine.trace()]));
  const frozen=engine.snapshot().uncertain[0];assert.equal(frozen.kind,'submit');assert.equal(engine.snapshot().jobs[0].phase,'unknown');
  const wire=fixtureReceiptWire(frozen,lab.projectId),sent=posts(lab).find(c=>c.path.endsWith('/submit'));
  assert.deepEqual(sent.body,wire.body);assert.equal(sent.body.fixtureBinding.expectedProjectRevision,frozen.projectRevision);assert.equal(sent.body.fixtureBinding.decisionFingerprint,frozen.basis);assert.equal(sent.body.fixtureBinding.expectedThreadId,frozen.threadId);assert.equal(sent.body.selection,null);
  assert.equal(posts(lab).filter(c=>c.path.endsWith('/submit')).length,1);
  // The actual HTTP client received no submit response. Wait for the durable
  // exact read-only receipt without applying it, then restart both processes.
  const before=await until(()=>host.lookup(frozen,signal()),r=>r.status==='accepted');assert.equal(before.status,'accepted');assert.equal(before.agent.activeTurnId,before.turnId);
  engine.close();await lab.restart();host=lab.host();engine=lab.engine(host);await engine.refresh();
  const count=posts(lab).length;const next=await engine.reconcileUnknown(frozen.requestId);
  assert.equal(posts(lab).length,count);assert.equal(engine.snapshot().uncertain.length,0);assert.equal(engine.snapshot().jobs[0].turnId,before.turnId);
  assert.notEqual(engine.snapshot().jobs[0].phase,'verified');assert.equal(engine.snapshot().jobs[0].evidence,undefined);assert.equal(engine.snapshot().workspace.agents[0].connection,'detached');
  assert.equal((await lab.trace()).filter(r=>r.method==='turn/start').length,1);assert(lookups(lab).some(c=>c.path===wire.lookupPath));
  assert(['quiet','blocked'].includes(next.kind),'Historical admission is not permission to run a second turn');
  // Explicit owner resume reattaches the exact thread, then cancellation
  // acknowledgment alone must not release replacement work or imply terminal.
  await lab.send(engine,{kind:'resume',sessionId:before.agent.sessionId});await engine.run();
  assert.equal(engine.snapshot().workspace.agents[0].threadId,before.agent.threadId);
  await lab.send(engine,'Instead, code: keep the outline');
  const held=await engine.run();assert.equal(held.reason,'awaiting_terminal',JSON.stringify([held,engine.snapshot().jobs]));
  assert.equal((await lab.trace()).filter(r=>r.method==='turn/start').length,1);assert.equal((await lab.trace()).filter(r=>r.method==='thread/resume').length,1);assert.equal((await lab.trace()).filter(r=>r.method==='turn/interrupt').length,1);
  assert(!engine.snapshot().jobs.some(j=>j.phase==='verified'));
});

test('actual built-in action lost response and restart lookup returns exact historical canonical event; tampered identities and receipts remain unknown',async t=>{
  const lab=await studio(t);let host=lab.host();const w=await host.read(signal()),requestId=uuid();
  const c={projectId:lab.projectId,projectRevision:w.project.revision,requestId,jobId:uuid(),basis:digest({requestId:'counter'}),kind:'action',request:{id:requestId,projectId:lab.projectId,surfaceId:'local-counter',actionId:'fixture.increment',expectedRevision:0,input:{amount:5}}};
  lab.dropNext('/actions',(e,body)=>e.type==='surface.updated'&&e.payload.requestId===body.id);
  assert.deepEqual(await host.execute(c,signal()),{status:'unknown'});assert.equal(lab.store().getSurface(lab.projectId,'local-counter').state.count,5);
  const wire=fixtureReceiptWire(c,lab.projectId),pathsBefore=posts(lab).length;
  await lab.restart(false);host=lab.host();const recovered=await host.lookup(c,signal());assert.equal(recovered.status,'applied');assert.equal(recovered.event.payload.surface.state.count,5);assert.equal(recovered.event.payload.surface.revision,1);
  assert.equal(posts(lab).length,pathsBefore);assert(lookups(lab).some(c=>c.path===wire.lookupPath));
  assert.deepEqual(await host.lookup(c,signal()),recovered);
  const changed={...c,basis:'b'.repeat(64)};assert.deepEqual(await host.lookup(changed,signal()),{status:'unknown'});
  const changedInput={...c,request:{...c.request,input:{amount:9}}};assert.deepEqual(await host.lookup(changedInput,signal()),{status:'unknown'});
  for(const tamper of [b=>b.actorId='other',b=>b.kind='managed',b=>b.projectId='other-project',b=>b.requestFingerprint='0'.repeat(64),b=>b.binding.fixtureBinding.jobId='wrong-job',b=>b.binding.expectedSurfaceRevision=5,b=>b.receipt.event.payload.requestId='wrong-id',b=>b.receipt.event.payload.surface.revision=9]){
    const impostor=lab.host(async(path,opt)=>{const r=await lab.request(path,opt);if(path.includes('/operations/')&&r.body.status==='complete')tamper(r.body);return r;});
    assert.deepEqual(await impostor.lookup(c,signal()),{status:'unknown'});
  }
  const wrong=lab.host(lab.viewer);assert.deepEqual(await wrong.lookup(c,signal()),{status:'unknown'});
  assert.equal(posts(lab).length,pathsBefore);assert.equal(lab.store().getSurface(lab.projectId,'local-counter').state.count,5);
});

test('uncertain fixture admission and stale or wrong decision never become success or a replay, including after restart',async t=>{
  const lab=await studio(t,{timeout:700});let host=lab.host();
  const open=await command(host,lab.projectId,{kind:'open',workerId:'frontend'});const opened=await host.execute(open,signal());assert.equal(opened.status,'accepted',JSON.stringify(opened));
  const c=await command(host,lab.projectId,{kind:'submit',sessionId:opened.agent.sessionId,threadId:opened.agent.threadId,prompt:'timeout',target:null,selection:null});
  // Missing before any mutation is unknown, not a rejection; then look up
  // while the actual fixture request is still pending as well.
  const before=posts(lab).length;assert.deepEqual(await host.lookup(c,signal()),{status:'unknown'});assert.equal(posts(lab).length,before);
  const pending=host.execute(c,signal());await until(()=>lab.trace(),trace=>trace.some(r=>r.method==='turn/start'));
  assert.deepEqual(await host.lookup(c,signal()),{status:'unknown'});
  const result=await pending;assert.deepEqual(result,{status:'unknown'});
  const count=posts(lab).length;assert.equal((await lab.trace()).filter(r=>r.method==='turn/start').length,1);
  assert.deepEqual(await host.lookup(c,signal()),{status:'unknown'});
  const bad={...c,threadId:'different-thread'};assert.deepEqual(await host.lookup(bad,signal()),{status:'unknown'});
  await lab.restart(false);host=lab.host();assert.deepEqual(await host.lookup(c,signal()),{status:'unknown'});
  assert.equal(posts(lab).length,count);assert.equal((await lab.trace()).filter(r=>r.method==='turn/start').length,1);
});

test('bound command is snapshotted before asynchronous reads; only local fixture mode and built-in scope are supported',async t=>{
  const lab=await studio(t),host=lab.host(),open=await command(host,lab.projectId,{kind:'open',workerId:'frontend'});
  const opened=await host.execute(open,signal());assert.equal(opened.status,'accepted');
  const c=await command(host,lab.projectId,{kind:'submit',sessionId:opened.agent.sessionId,threadId:opened.agent.threadId,prompt:'hold',target:null,selection:null}),original=structuredClone(c);let mutated=false;
  const racing=lab.host(async(path,opt)=>{
    if(path==='/api/whoami'&&!mutated){mutated=true;c.prompt='different synthetic text';c.basis='0'.repeat(64);c.threadId='different-thread';}
    return lab.request(path,opt);
  });
  const result=await racing.execute(c,signal());assert.equal(result.status,'accepted');assert(mutated);
  const wire=fixtureReceiptWire(original,lab.projectId);assert.deepEqual(posts(lab).find(r=>r.path.endsWith('/submit')).body,wire.body);
  assert.equal((await lab.trace()).find(r=>r.method==='turn/start').params.input[0].text,'hold');assert.deepEqual(await racing.lookup(c,signal()),{status:'unknown'});
  const before=posts(lab).length;
  assert.equal((await host.execute({...original,basis:'not-a-fingerprint'},signal())).status,'rejected');
  const requestId=uuid();assert.equal((await host.execute({requestId,projectId:lab.projectId,projectRevision:original.projectRevision,jobId:uuid(),basis:digest({requestId}),kind:'action',request:{id:requestId,projectId:lab.projectId,surfaceId:'local-counter',actionId:'custom.unregistered',expectedRevision:0,input:{}}},signal())).status,'rejected');
  const external=lab.host(async(path,opt)=>{const r=await lab.request(path,opt);if(path==='/api/whoami')r.body.authMode='external';return r;});
  assert.equal((await external.execute(original,signal())).status,'rejected');assert.deepEqual(await external.lookup(original,signal()),{status:'unknown'});
  const liveDirectory=lab.host(async(path,opt)=>{const r=await lab.request(path,opt);if(path.endsWith('/agents'))r.body.mode='live';return r;});
  assert.equal((await liveDirectory.execute(original,signal())).status,'rejected');
  assert.equal(posts(lab).length,before);
  assert.throws(()=>new CoreHost({...lab.hostOptions,managed:undefined,request:lab.request}),/fixture_receipt_configuration/);
  assert.throws(()=>new CoreHost({...lab.hostOptions,request:lab.request,lookup:()=>({status:'unknown'})}),/fixture_receipt_configuration/);
});


test('exact selected fixture command and definitive pre-effect rejection use the same bound receipt authority',async t=>{
  const lab=await studio(t),host=lab.host();const opened=await host.execute(await command(host,lab.projectId,{kind:'open',workerId:'frontend'}),signal());assert.equal(opened.status,'accepted');
  const duplicate=await command(host,lab.projectId,{kind:'open',workerId:'frontend'});
  const rejected=await host.execute(duplicate,signal());assert.deepEqual(rejected,{status:'rejected',requestId:duplicate.requestId,code:'stale'});assert.deepEqual(await host.lookup(duplicate,signal()),rejected);
  assert.equal((await lab.trace()).filter(r=>r.method==='thread/start').length,1);
  // Registered immutable selectable object, not browser-provided properties.
  lab.store().putSurface(lab.projectId,{id:'editor',projectId:lab.projectId,kind:'preview',title:'Synthetic selected preview',revision:0,state:{selectableObjects:{chip:{width:88,y:42}}},actions:[]});
  const selection={projectId:lab.projectId,surfaceId:'editor',objectId:'chip',surfaceRevision:0,properties:{width:88,y:42}};
  const c=await command(host,lab.projectId,{kind:'submit',sessionId:opened.agent.sessionId,threadId:opened.agent.threadId,prompt:'Inspect the selected synthetic chip',target:{surfaceId:'editor',revision:0,objectId:'chip'},selection});
  const original=structuredClone(c);let changed=false;
  const racing=lab.host(async(path,opt)=>{if(path==='/api/whoami'&&!changed){changed=true;c.selection.properties.width=999;c.target.objectId='different';}return lab.request(path,opt);});
  const accepted=await racing.execute(c,signal());assert.equal(accepted.status,'accepted');assert(changed);
  const exact=lab.store().preparedManagedInstruction(lab.projectId,original.requestId);assert.deepEqual(exact.selection,original.selection);
  assert.equal((await lab.trace()).find(r=>r.method==='turn/start').params.input[0].text,exact.providerPrompt);
  assert.deepEqual(await host.lookup(original,signal()),accepted);assert.deepEqual(await host.lookup(c,signal()),{status:'unknown'});
  await until(()=>host.read(signal()),w=>w.agents[0]?.phase==='completed');
  // Stale project before dispatch is definite; a later forged selection at
  // the current project revision has no authoritative admission receipt.
  const stale={...original,requestId:uuid()}; lab.store().putSurface(lab.projectId,{id:'other-surface',projectId:lab.projectId,kind:'preview',title:'Other synthetic surface',revision:0,state:{},actions:[]});
  const count=posts(lab).length;assert.equal((await host.execute(stale,signal())).code,'stale');assert.equal(posts(lab).length,count);
  const forged=await command(host,lab.projectId,{kind:'submit',sessionId:opened.agent.sessionId,threadId:opened.agent.threadId,prompt:'synthetic invalid selection',target:original.target,selection:{...original.selection,properties:{width:999,y:42}}});
  assert.deepEqual(await host.execute(forged,signal()),{status:'unknown'});assert.deepEqual(await host.lookup(forged,signal()),{status:'unknown'});
  assert.equal((await lab.trace()).filter(r=>r.method==='turn/start').length,1);
});
