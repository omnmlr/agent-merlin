import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { rmSync, symlinkSync } from 'node:fs';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { configuration, directories, lab, selected } from './orchestration-lab.ts';

const audit={kind:'start' as const,workerId:'inspector',capability:'audit' as const};
const route='/orchestration',orders=route+'/orders';

test('default-off contract exposes no scheduler effects',async t=>{
  const x=await lab(t,{disabled:true});
  assert.deepEqual((await x.req(route)).body,{enabled:false,mode:'disabled'});
  assert.equal((await x.req(orders,{})).code,503);
  assert.equal((await x.req(route+'/changes')).code,503);
});

test('reject non-private, aliased, overlapping and unbound registrations before admission',()=>{
  const root=directories();
  const store=new CoreStore(join(root,'core','test.sqlite'));
  const owner='synthetic',projectId=store.createProject('Controlled',owner).id;
  const auth=createFixtureAuthenticator([{id:owner,token:'fixture-qualification-test'}]);
  const server=(config:ReturnType<typeof configuration>)=>createCoreServer({auth,store,...config});
  try {
    const config=configuration(root,projectId,owner);
    const worker=config.managedAgents.workers[0]!;
    const original=worker.workspaceRoot;
    worker.workspaceRoot=join(root,'inspector');
    assert.throws(()=>server(config),/storage_overlap/);
    worker.workspaceRoot=join(root,'journal','sub');
    assert.throws(()=>server(config),/storage_overlap/);
    worker.workspaceRoot=join(root,'alias');
    symlinkSync(original,worker.workspaceRoot);
    assert.throws(()=>server(config),/noncanonical/);
    worker.workspaceRoot=original;
    worker.projectId='other';
    assert.throws(()=>server(config),/dedicated_worker/);
    worker.projectId=projectId;
    config.orchestration.workers[0]!.capabilities=['revise'];
    assert.throws(()=>server(config),/reviewed_fixture/);
    assert.equal(store.orchestration.enrolled(projectId),false);
  } finally {store.close();rmSync(root,{recursive:true,force:true});}
});

test('same-owner HTTP orders reject partial or ungrounded text, credentials, forged identities and direct prompts',async t=>{
  const x=await lab(t);
  assert.equal((await x.req(route,undefined,x.readToken)).code,403);
  assert.equal((await x.req(route,undefined,x.otherToken)).code,404);
  assert.equal((await x.req(route,undefined,null)).code,401);
  assert.equal((await x.req('/api/projects/'+x.foreign+route,undefined,x.otherToken)).code,404);
  const s=await x.status();
  assert.equal(s.enabled,true);assert.equal(s.mode,'fixture');assert.equal(s.nextSeq,1);
  const body={requestId:'first',seq:s.nextSeq,expectedProjectRevision:s.projectRevision,direction:audit};
  for (const d of [{...audit,credentials:'untrusted'},{...audit,prompt:'send a message'},
    {...audit,workerId:'someone-else'}, {kind:'start',capability:'shell'},
    {...audit,capability:'external-send'}, {kind:'approval',decision:'accept'}, {kind:'start',capability:'audit'}]){
    const r=await x.req(orders,{...body,direction:d});
    assert([400,409,422].includes(r.code),JSON.stringify(r));
  }
  assert.equal((await x.req(orders,{...body,actorId:'other'})).code,400);
  assert.equal((await x.req(orders,{...body,expectedProjectRevision:s.projectRevision!+1})).code,409);
  assert.equal((await x.req(orders,{...body,seq:3})).code,409);
  assert.equal((await x.req(orders,body,x.readToken)).code,403);
  assert.equal((await x.req('/agents',{requestId:'raw',workerId:'studio'})).code,403);
  for(const final of [false,'true',undefined]){
    assert.equal((await x.req(route+'/interpret',{channel:'voice',final,text:'check the website'})).code,400);
  }
  const question=await x.req(route+'/interpret',{channel:'text',final:true,text:'What are the workers doing?'});
  assert.equal(question.body.suggestion.kind,'status');
  const ambiguous=await x.req(route+'/interpret',{channel:'text',final:true,text:'wider please'});
  assert.equal(ambiguous.body.suggestion.kind,'clarify');
  assert.deepEqual((await x.status()).tasks,[]);
  assert.equal((await x.status()).nextSeq,1);
  assert.deepEqual(x.store.listManagedAgents(x.projectId),[]);
});

test('real event stream closes independently of task, causal replay survives Core restart, bounded queue is local',async t=>{
  const x=await lab(t,{maxConcurrent:1});
  const feed=await x.events();
  const body=await x.order('first',audit);
  const active=await x.until(s=>s.tasks[0]?.status==='running' && !!s.tasks[0].activity);
  const observed=selected(active,'first');
  const replay=await x.req(orders,body);
  assert.equal(replay.code,200);assert.equal(replay.body.delivery,'replayed');
  assert.equal((await x.req(orders,{...body,direction:{...audit,workerId:'studio'}})).code,409);
  assert.equal((await x.req('/agents/'+observed.sessionId+'/steer',{prompt:'invalid'})).code,403);
  await x.order('queued',{...audit,kind:'queue',observed});
  await x.order('other',{...audit,workerId:'studio'});
  const waiting=await x.status();
  assert.deepEqual(waiting.tasks.map(t=>t.status),['running','queued','queued']);
  assert.equal(waiting.agents[0]?.queued,0);
  await feed.stop();
  assert(feed.events.some(e=>e.type==='agent.turn.accepted' && e.payload.turnId===observed.turnId));
  assert(feed.events.every((e,i)=>e.projectId===x.projectId&&e.seq===i+1));
  assert.doesNotMatch(JSON.stringify(feed.events),/SENTINEL|Synthetic public response/);
  const cursor=feed.events.at(-1)!.seq;
  await x.order('cancel-next',{kind:'cancel',jobId:'queued'});
  await x.order('finish',{kind:'steer',observed,directive:'finish'});
  const after=await x.until(s=>s.tasks[2]?.status==='running');
  assert.deepEqual(after.tasks.map(t=>t.status),['reviewing','cancelled','running']);
  const second=selected(after,'other');
  const changes=await x.req(route+'/changes?after=0&limit=1');
  assert.equal(changes.body.changes.length,1);assert.equal(changes.body.hasMore,true);
  for(const q of ['?after=99999','?after=0&after=1','?limit=65','?after=0.5','?token=bad'])
    assert.equal((await x.req(route+'/changes'+q)).code,400);
  await x.restart();
  const restarted=await x.status();
  assert.equal(restarted.tasks[2]?.status,'uncertain');
  assert.equal((await x.req(route+'/changes?after=0&limit=1')).body.changes[0].seq,1);
  const rejoin=await x.events(cursor);
  await x.order('resume',{kind:'resume',sessionId:second.sessionId,threadId:second.threadId});
  await x.until(s=>s.tasks[2]?.status==='running');
  await x.order('stop',{kind:'interrupt',observed:second});
  const stopped=await x.until(s=>s.tasks[2]?.status==='cancelled');
  await rejoin.stop();
  assert.equal(rejoin.events[0]?.seq,cursor+1);
  assert(rejoin.events.some(e=>e.type==='agent.session.resumed'));
  assert.equal(x.count('inspector','turn/start'),1);
  assert.equal(x.count('studio','thread/resume'),1);
  assert.equal(x.count('studio','turn/interrupt'),1);
  const tail=await x.req(route+'/changes?after='+after.taskCursor);
  assert.equal(tail.body.latest,stopped.taskCursor);
  assert(tail.body.changes.some((c:any)=>c.task.status==='uncertain'));
  assert.equal(tail.body.changes.at(-1).task.status,'cancelled');
});

test('simultaneous delivery records one decision and replacement withdraws only queued descendants',async t=>{
  const x=await lab(t);
  const s=await x.status();
  const first={requestId:'a',seq:1,expectedProjectRevision:s.projectRevision,direction:audit};
  const sent=await Promise.all(Array.from({length:5},()=>x.req(orders,first)));
  assert.deepEqual(sent.map(r=>r.code).sort(),[200,200,200,200,202]);
  const observed=selected(await x.until(s=>s.tasks[0]?.phase==='running'),'a');
  await x.order('a-followup',{...audit,kind:'queue',observed});
  await x.order('b',{...audit,workerId:'studio'});
  const b=selected(await x.until(s=>s.tasks[2]?.phase==='running'),'b');
  await x.order('replacement',{...audit,kind:'replace',observed});
  const final=await x.until(s=>s.tasks[3]?.phase==='running');
  assert.deepEqual(final.tasks.map(t=>t.phase),['superseded','superseded','running','running']);
  assert.deepEqual(selected(final,'b'),b);
  assert.notEqual(selected(final,'replacement').turnId,observed.turnId);
  assert.equal(x.count('inspector','turn/start'),2);
  assert.equal(x.count('inspector','turn/interrupt'),1);
  assert.equal(x.count('studio','turn/interrupt'),0);
});
