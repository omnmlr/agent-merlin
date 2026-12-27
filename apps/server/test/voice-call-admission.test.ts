import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {LocalVoiceCallGate} from '../src/voice-call-admission.ts';
import type {VoiceCallScope,VoiceCallLease} from '../src/voice-call-admission.ts';
const scope=(actorId='owner',sessionId='session',sourceGeneration=1,projectId='project'):VoiceCallScope=>({projectId,tenantId:'tenant',actorId,sessionId,sourceGeneration,consentId:'consent',consentRevision:1});
const allowance={id:'fixture-allowance',evidenceId:'fixture-no-charge-proof',verifiedNoCharge:true as const,expiresAt:10000,totalMs:2500,maxCallMs:1000,maxConcurrent:2,leaseMs:300};
function make(db:DatabaseSync,limits=allowance){
 let now=1000,valid=true,allow=true;
 const observed=new Set<number>();
 const opts={db,enabled:true as const,mode:'local-synthetic' as const,allowance:limits,clock:()=>now,current:()=>valid,verifyAllowance:()=>allow,verifyDisconnected:(l:VoiceCallLease)=>observed.has(l.fence)};
 return {opts,gate:()=>new LocalVoiceCallGate(opts),observed,advance:(ms:number)=>{now+=ms;},revoke:()=>{valid=false;},revokeAllowance:()=>{allow=false;}};
}
test('default disabled, unverified allowance and changed persisted allowance denied',()=>{
 const db=new DatabaseSync(':memory:');try{
  const f=make(db);assert.throws(()=>new LocalVoiceCallGate({...f.opts,enabled:false as true}));assert.throws(()=>new LocalVoiceCallGate({...f.opts,verifyAllowance:()=>false}));
  const g=f.gate();assert.throws(()=>new LocalVoiceCallGate({...f.opts,allowance:{...allowance,totalMs:3000}}));
  assert.equal(g.totals().reservedMs,0);f.revokeAllowance();
  const reopened=f.gate();assert.equal(reopened.admit(scope(),100,()=>{}),null);
 }finally{db.close();}
});
test('shared atomic slot, scoped owner and duration reservations survive disconnect; replay cannot consume budget',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'merlin-voice-admission-'));const path=join(dir,'ledger.db');
 const db1=new DatabaseSync(path),db2=new DatabaseSync(path);
 try{
  const f=make(db1),a=f.gate(),b=new LocalVoiceCallGate({...f.opts,db:db2});
  const first=a.admit(scope(),1000,()=>{});assert(first);
  assert.equal(b.admit(scope('owner','another',1,'other-project'),500,()=>{}),null);
  const second=b.admit(scope('second-owner'),1000,()=>{});assert(second);
  assert.equal(a.admit(scope('third-owner'),100,()=>{}),null);
  assert.equal(b.allowIO(first,true),false); // another process may not adopt an existing source
  assert.deepEqual(a.totals(),{reservedMs:2000,remainingMs:500,occupiedSlots:2,uncertainMs:0});
  assert.equal(a.observeDisconnect(first),false);f.observed.add(first.fence);assert.equal(a.observeDisconnect(first),true);
  assert.equal(a.admit(scope(),100,()=>{}),null); // same session/generation replay
  assert.equal(a.admit(scope('owner','session',2),501,()=>{}),null);
  const third=a.admit(scope('owner','session',2),500,()=>{});assert(third);
  assert.equal(a.observeDisconnect(first),true);assert.equal(a.allowIO(third),true);
  assert.deepEqual(b.totals(),{reservedMs:2500,remainingMs:0,occupiedSlots:2,uncertainMs:0});
 }finally{db1.close();db2.close();await rm(dir,{recursive:true,force:true});}
});
test('expired and orphaned fences hold slot and time until independent observed closure, even across restart',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'merlin-voice-restart-'));const path=join(dir,'ledger.db');
 let db=new DatabaseSync(path);
 try{
  const f=make(db,{...allowance,maxConcurrent:1}),a=f.gate();const l=a.admit(scope(),1000,()=>{});assert(l);db.close();
  db=new DatabaseSync(path);const b=new LocalVoiceCallGate({...f.opts,db});
  assert.equal(b.allowIO(l,true),false);f.advance(300);b.sweep();
  assert.deepEqual(b.totals(),{reservedMs:1000,remainingMs:1500,occupiedSlots:1,uncertainMs:1000});
  assert.equal(b.admit(scope('other'),500,()=>{}),null);assert.equal(b.observeDisconnect(l),false);
  f.observed.add(l.fence);assert.equal(b.observeDisconnect({...l,scope:{...l.scope,consentRevision:2}}),false);
  assert.equal(b.observeDisconnect(l),true);
  assert.deepEqual(b.totals(),{reservedMs:1000,remainingMs:1500,occupiedSlots:0,uncertainMs:1000});
  assert(b.admit(scope('other'),500,()=>{}));
 }finally{db.close();await rm(dir,{recursive:true,force:true});}
});
test('renewal cannot exceed hard deadline, clock rollback and failed stop fence uncertain',()=>{
 const db=new DatabaseSync(':memory:');try{
  const f=make(db),g=f.gate();let stopped=0;const l=g.admit(scope(),500,()=>{stopped++;throw Error('synthetic stop failure');});assert(l);
  f.advance(250);assert.equal(g.allowIO(l,true),true);f.advance(249);assert.equal(g.allowIO(l,true),true);
  f.advance(1);assert.equal(g.allowIO(l),false);assert.equal(stopped,1);
  assert.deepEqual(g.totals(),{reservedMs:500,remainingMs:2000,occupiedSlots:1,uncertainMs:500});assert.equal(g.allowIO(l),false);
  f.observed.add(l.fence);assert(g.observeDisconnect(l));const n=g.admit(scope('owner','new'),500,()=>{stopped++;});assert(n);
  f.advance(-1);g.sweep();assert.equal(stopped,2);assert.equal(g.totals().uncertainMs,1000);
 }finally{db.close();}
});
test('actual local WebSocket revoke, explicit stop and observed disconnect release only the exact source fence',async()=>{
 for(const outcome of ['revoke','stop','disconnect'] as const){
  const db=new DatabaseSync(':memory:'),f=make(db),g=f.gate();
  const server=createServer();const wss=new WebSocketServer({server});server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert(addr&&typeof addr==='object');let client:WebSocket|undefined;
  const l=g.admit(scope(),1000,()=>client?.terminate());assert(l);
  try{
   assert(g.allowIO(l));
   client=new WebSocket('ws://127.0.0.1:'+addr.port);await once(client,'open');
   const closed=new Promise<void>(resolve=>client!.once('close',()=>{f.observed.add(l.fence);assert(g.observeDisconnect(l));resolve();}));
   assert.equal(g.observeDisconnect(l),false);assert.equal(g.totals().occupiedSlots,1);
   if(outcome==='revoke'){f.revoke();g.sweep();}else if(outcome==='stop')assert.equal(g.requestStop(l),true);else for(const ws of wss.clients)ws.close();
   if(outcome!=='disconnect')assert.equal(g.allowIO(l),false);assert.equal(g.totals().occupiedSlots,1);
   await closed;assert.equal(g.totals().occupiedSlots,0);assert.equal(g.totals().reservedMs,1000);
   assert.equal(g.totals().uncertainMs,outcome==='revoke'?1000:0);
  }finally{client?.terminate();for(const ws of wss.clients)ws.terminate();await new Promise<void>(r=>wss.close(()=>r()));await new Promise<void>(r=>server.close(()=>r()));db.close();}
 }
});

test('dedicated files and allowance authority are revalidated, late observed closure accounts uncertainty',()=>{
 const other=new DatabaseSync(':memory:');try{other.exec('CREATE TABLE projects(id TEXT)');assert.throws(()=>make(other).gate());}finally{other.close();}
 const db=new DatabaseSync(':memory:');try{
  const f=make(db),g=f.gate();let stop=0;const a=g.admit(scope(),500,()=>{stop++;});assert(a);
  f.revokeAllowance();g.sweep();assert.equal(stop,1);assert.equal(g.allowIO(a),false);
  f.observed.add(a.fence);assert(g.observeDisconnect(a));assert.equal(g.totals().uncertainMs,500);
 }finally{db.close();}
 const later=new DatabaseSync(':memory:');try{
  const f=make(later),a=f.gate(),l=a.admit(scope(),500,()=>{});assert(l);f.advance(500);
  f.observed.add(l.fence);assert(a.observeDisconnect(l));assert.equal(a.totals().uncertainMs,500);assert.equal(a.totals().occupiedSlots,0);
 }finally{later.close();}
});
