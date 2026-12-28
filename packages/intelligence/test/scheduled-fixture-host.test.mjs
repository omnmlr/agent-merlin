import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {Coordinator} from '@merlin/intelligence';
import {ScheduledFixtureHost,FIXTURE_CHECKPOINT,scheduledFixtureWire} from '../src/scheduled-fixture-host.ts';
import {fixtureReceiptWire} from '../src/fixture-receipt.ts';
import {temporary} from './world.mjs';

const scope={tenantId:'tenant',projectId:'studio',actorId:'director'};
const workerId='checkpoint-worker',resource='fixture-workspace';
const scheduling={scope:'grant',mode:'fixture',maxTasks:4,maxConcurrent:1,maxTurns:3,maxInstructions:4,maxInputBytes:2048,maxDurationMs:60000,maxReadbacks:2,maxResumes:0,unitsPerInstruction:0,maxProviderUnits:0};
const catalog={workers:[{workerId,skills:['checkpoint'],resource}],tools:[]};
const order=(seq,direction)=>({projectId:scope.projectId,actorId:scope.actorId,id:'order-'+seq,seq,expectedProjectRevision:0,direction});
const start={kind:'start',workerId,skill:'checkpoint',instruction:FIXTURE_CHECKPOINT,output:'checkpoint'};
const signal=()=>new AbortController().signal;
const identity=(task)=>({requestId:task.admissionId,jobId:task.jobId,sessionId:task.sessionId,threadId:task.threadId,turnId:task.turnId});
const observed=(task)=>({jobId:task.jobId,sessionId:task.sessionId,threadId:task.threadId,turnId:task.turnId});

function setup(t){
 const path=temporary(t),journal=join(path,'journal.sqlite'),ledger=join(path,'fixture.sqlite');
 let now=1000,owner=true,c,host,db,loss=false,dispatches=0,last;
 const options=()=>({enabled:true,mode:'local-synthetic',db,scope,grantId:c.lease().grantId,expiresAt:c.lease().expiresAt,maxAdmissions:4,maxInterrupts:2,
  now:()=>now,currentOwner:s=>owner&&JSON.stringify(s)===JSON.stringify(scope),currentFence:command=>c?.current(command)===true});
 async function open(){
  db=new DatabaseSync(ledger);
  const transport={actorId:scope.actorId,projectId:scope.projectId,read:s=>host.read(s),lookup:(cmd,s)=>host.lookup(cmd,s),
   execute(cmd,s){dispatches++;last=structuredClone(cmd);const receipt=host.execute(cmd,s);if(loss&&cmd.kind==='submit'){loss=false;throw Error('synthetic lost response');}return receipt;}};
  c=new Coordinator({projectId:scope.projectId,actorId:scope.actorId,database:journal,catalog,host:transport,scheduling,now:()=>now,
   authorize:()=>owner,subscribe:notice=>host.subscribe(notice)});
  host=new ScheduledFixtureHost(options());
  await c.start();await c.settled();return c;
 }
 async function close(){if(c){await c.close();c=undefined;}if(db){db.close();db=undefined;}}
 t.after(close);
 return {open,close,host:()=>host,c:()=>c,dispatches:()=>dispatches,last:()=>last,lose:()=>{loss=true;},revoke:()=>{owner=false;},restore:()=>{owner=true;},advance:ms=>{now+=ms}};
}

test('exact scheduled fixture wire v2 accepts the actual fenced command, v1 preserves its rejection',()=>{
 const grantId=randomUUID();
 const raw={kind:'open',capability:'checkpoint',requestId:'1'.repeat(64),jobId:'job',projectId:'studio',projectRevision:0,basis:'2'.repeat(64),workerId,
  fence:{grantId,generation:1,binding:'3'.repeat(64),workerId,resource,expiresAt:61000}};
 const result=scheduledFixtureWire(scope,raw);
 assert.equal(result.wire.schema,'scheduled-fixture-v2');assert.deepEqual(result.wire.command.fence,raw.fence);assert.throws(()=>fixtureReceiptWire(raw,'studio'),/fence/);
 assert.throws(()=>scheduledFixtureWire(scope,{...raw,review:{}}));
 assert.throws(()=>scheduledFixtureWire(scope,{...raw,capability:'website'}));
 const {capability:omittedCapability,...withoutCapability}=raw;
 assert.throws(()=>scheduledFixtureWire(scope,withoutCapability));assert.throws(()=>scheduledFixtureWire({...scope,projectId:'other'},raw));
 assert.notEqual(result.fingerprint,scheduledFixtureWire(scope,{...raw,fence:{...raw.fence,generation:2}}).fingerprint);
 assert.notEqual(result.fingerprint,scheduledFixtureWire(scope,{...raw,fence:{...raw.fence,grantId:randomUUID()}}).fingerprint);
 const {grantId:omitted,...incomplete}=raw.fence;
 assert.throws(()=>scheduledFixtureWire(scope,{...raw,fence:incomplete}));
});

test('real Coordinator commits fixed synthetic task, lost ack recovers original durable receipt on reopen without replay, explicit owner acceptance',async t=>{
 const f=setup(t);let c=await f.open();f.lose();
 await c.order(order(1,start),async()=>true);await c.settled();
 let status=await c.status();assert.equal(status.tasks[0].status,'uncertain');assert.equal(f.dispatches(),2);
 const original=f.last();const grant=c.lease().grantId;assert.equal(original.capability,'checkpoint');assert.equal(original.fence.grantId,grant);assert.equal(original.kind,'submit');assert.equal(original.previousTurnId,null);
 const historical=f.host().lookup(original,signal());assert.equal(historical.status,'accepted');assert.equal(f.host().lookup({...original,basis:'f'.repeat(64)},signal()).status,'unknown');
 await f.close();c=await f.open();await c.settled();assert.equal(c.lease().grantId,grant);
 status=await c.status();const active=status.tasks[0];assert.equal(active.status,'running');assert.equal(f.dispatches(),2);
 const proof=f.host().observeTerminal(identity(active));assert.equal(proof.terminal,'completed');
 await c.settled();const review=(await c.status()).tasks[0];assert.equal(review.status,'reviewing');assert.deepEqual(f.host().terminalEvidence(identity(active)),proof);
 assert.equal(f.host().terminalEvidence({...identity(active),jobId:'foreign'}),null);
 await assert.rejects(c.order(order(2,{kind:'accept',observed:observed(review),publicationEventId:null}),async()=>false),/owner_required/);
 await c.order(order(2,{kind:'accept',observed:observed(review),publicationEventId:null}),async()=>true);await c.settled();
 assert.equal((await c.status()).tasks[0].phase,'completed');assert.equal(f.dispatches(),2);
});

test('exact interrupt acknowledgement is not completion; only stored terminal observation ends synthetic turn',async t=>{
 const f=setup(t),c=await f.open();await c.order(order(1,start),async()=>true);await c.settled();
 const active=(await c.status()).tasks[0];await c.order(order(2,{kind:'interrupt',observed:observed(active)}),async()=>true);await c.settled();
 const waiting=(await c.status()).tasks[0];assert.equal(waiting.phase,'stopping');
 assert.equal(f.host().terminalEvidence(identity(active)),null);
 const proof=f.host().observeTerminal(identity(active));assert.equal(proof.terminal,'interrupted');await c.settled();
 assert.equal((await c.status()).tasks[0].status,'cancelled');assert.deepEqual(f.host().terminalEvidence(identity(active)),proof);
});

test('arbitrary prompt, rejected owner/fence, stale predecessor and exhausted grant never execute',async t=>{
 const f=setup(t),c=await f.open();await c.order(order(1,start),async()=>true);await c.settled();const task=(await c.status()).tasks[0],cmd=f.last();
 assert.equal(f.host().execute({...cmd,prompt:'not the fixed template'},signal()).status,'rejected');
 assert.equal(f.host().execute({...cmd,review:{}},signal()).status,'rejected');
 assert.equal(f.host().execute({...cmd,previousTurnId:'foreign'},signal()).status,'rejected');
 assert.equal(f.host().execute(cmd,signal()).status,'rejected'); // exact pending fence no longer current
 f.revoke();assert.equal(f.host().lookup(cmd,signal()).status,'unknown');assert.throws(()=>f.host().observeTerminal(identity(task)),/owner_required/);
 assert.throws(()=>f.host().read(signal()),/owner_required/);
 f.restore();f.advance(60000);c.wake();await c.settled();
 assert.equal((await c.status()).tasks[0].phase,'stopping');assert.equal(f.host().observeTerminal(identity(task)).terminal,'interrupted');
 await c.settled();assert.equal((await c.status()).tasks[0].status,'cancelled');
});

test('host independently enforces exact predecessor, immutable receipt and finite admission ceiling',()=>{
 const db=new DatabaseSync(':memory:');try{
  let expected=null,now=1000,owner=true;
  const grantId=randomUUID(),foreignGrant=randomUUID();
  const options={enabled:true,mode:'local-synthetic',db,scope,grantId,expiresAt:2000,maxAdmissions:2,maxInterrupts:1,
   now:()=>now,currentOwner:()=>owner,currentFence:c=>scheduledFixtureWire(scope,c).fingerprint===expected};
  const host=new ScheduledFixtureHost(options);
  assert.throws(()=>new ScheduledFixtureHost({...options,grantId:foreignGrant}),/fixture_grant_changed/);
  const common={projectId:'studio',projectRevision:0,jobId:'job',capability:'checkpoint',basis:'a'.repeat(64),fence:{grantId,generation:1,binding:'b'.repeat(64),workerId,resource,expiresAt:2000}};
  const run=c=>{expected=scheduledFixtureWire(scope,c).fingerprint;return host.execute(c,signal());};
  const opened={...common,kind:'open',workerId,requestId:'1'.repeat(64)};
  const wrongGrant={...opened,fence:{...opened.fence,grantId:foreignGrant}};
  assert.deepEqual(run(wrongGrant),{status:'rejected',requestId:opened.requestId,code:'stale'});
  assert.equal(host.read(signal()).cursor,0);
  assert.equal(host.lookup(wrongGrant,signal()).status,'unknown');
  assert.deepEqual(host.execute({...opened,capability:'website'},signal()),{status:'rejected',requestId:opened.requestId,code:'invalid'});
  assert.equal(host.read(signal()).cursor,0);
  assert.equal(run(opened).status,'accepted');
  assert.equal(host.lookup(wrongGrant,signal()).status,'unknown');
  const submit={...common,kind:'submit',sessionId:'checkpoint-session',threadId:'checkpoint-thread',prompt:FIXTURE_CHECKPOINT,target:null,selection:null,previousTurnId:'wrong',requestId:'2'.repeat(64)};
  assert.deepEqual(run(submit),{status:'rejected',requestId:submit.requestId,code:'stale'});
  const accepted={...submit,previousTurnId:null,requestId:'3'.repeat(64)};
  const receipt=run(accepted);assert.equal(receipt.status,'accepted');
  assert.equal(run(accepted).status,'unknown');assert.deepEqual(host.lookup(accepted,signal()),receipt);
  assert.equal(host.lookup({...accepted,fence:{...accepted.fence,generation:2}},signal()).status,'unknown');
  const proof=host.observeTerminal({requestId:accepted.requestId,jobId:accepted.jobId,sessionId:accepted.sessionId,threadId:accepted.threadId,turnId:receipt.turnId});
  assert.equal(proof.receiptFingerprint,scheduledFixtureWire(scope,accepted).fingerprint);
  const exhausted={...accepted,requestId:'4'.repeat(64),previousTurnId:receipt.turnId};
  assert.deepEqual(run(exhausted),{status:'rejected',requestId:exhausted.requestId,code:'unavailable'});
  assert.equal(host.read(signal()).cursor,3);
  owner=false;assert.equal(host.lookup(accepted,signal()).status,'unknown');
 }finally{db.close();}
});
test('revocation during last host fence check and expiry during admission fail before durable effect',()=>{
 for(const change of ['revoke','expire']){
  const db=new DatabaseSync(':memory:');try{
   let owner=true,now=1000,checks=0;const grantId=randomUUID();
   const host=new ScheduledFixtureHost({enabled:true,mode:'local-synthetic',db,scope,grantId,expiresAt:2000,maxAdmissions:2,maxInterrupts:1,
    now:()=>now,currentOwner:()=>owner,currentFence:()=>{if(++checks===1){if(change==='revoke')owner=false;else now=2000;}return true;}});
   const c={kind:'open',capability:'checkpoint',requestId:'1'.repeat(64),projectId:'studio',projectRevision:0,jobId:'job',basis:'a'.repeat(64),workerId,
    fence:{grantId,generation:1,binding:'b'.repeat(64),workerId,resource,expiresAt:2000}};
   assert.equal(host.execute(c,signal()).status,'rejected');owner=true;
   assert.equal(host.lookup(c,signal()).status,'unknown');assert.equal(host.read(signal()).agents.length,0);assert.equal(host.read(signal()).cursor,0);
  }finally{db.close();}
 }
});
