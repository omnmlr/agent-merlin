import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import type { Coordinator, ManagedOrder, ManagedStatus, ObservedTurn, SchedulingPolicy } from '@merlin/intelligence';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { attachCoordinator } from '../src/coordinator-port.ts';
import { ManagedAgentManager } from '../src/managed-agents.ts';
import { CoreStore } from '../src/store.ts';
import type { Principal } from '../src/types.ts';

const fixture=fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url));
const owner={id:'fixture-owner',canCreateProject:false};
const auth=createFixtureAuthenticator([{...owner,token:'disposable-only-test-owner'}]);
const scheduling:SchedulingPolicy={mode:'fixture',scope:'owned',maxTasks:12,maxConcurrent:2,maxTurns:8,
  maxInstructions:12,maxInputBytes:40000,maxDurationMs:60000,maxReadbacks:2,maxResumes:3,
  maxProviderUnits:0,unitsPerInstruction:0};
const start=(workerId='one',instruction='hold')=>({
  kind:'start' as const,workerId,instruction,output:'checkpoint' as const,skill:'audit',
});
function turn(s:ManagedStatus,jobId:string):ObservedTurn {
  const a=s.tasks.find(t=>t.jobId===jobId)!;
  assert(a?.sessionId && a.threadId && a.turnId,JSON.stringify(s));
  return {jobId,sessionId:a.sessionId,threadId:a.threadId,turnId:a.turnId};
}
async function lab(t:TestContext,flags='duplicate-activity') {
  const root=mkdtempSync(join(tmpdir(),'merlin-port-'));
  const path=join(root,'core.sqlite'),database=join(root,'tasks.sqlite');
  const stateDirectory=join(root,'private');
  let store=new CoreStore(path);
  const {id:projectId}=store.createProject('Isolated',owner.id);
  const workers=['one','two'].map(workerId=>{
    const workspaceRoot=join(root,workerId);
    mkdirSync(workspaceRoot,{mode:0o700});
    return {workerId,projectId,workspaceRoot,command:process.execPath,args:[fixture],requestTimeoutMs:3000,
      fixtureEnv:{FIXTURE_STATE_PATH:join(root,workerId+'.json'),FIXTURE_TRACE_PATH:join(root,workerId+'.jsonl'),
        FIXTURE_FLAGS:flags}};
  });
  const catalog={workers:workers.map(({workerId})=>({workerId,resource:workerId,skills:['audit']})),tools:[]};
  let principal:Principal|null=owner;
  const opts={owner,projectId,database,catalog,scheduling,grant:{refresh:async()=>principal,current:()=>true}};
  let manager: ManagedAgentManager, coordinator:Coordinator;
  async function boot() {
    manager=new ManagedAgentManager(store,auth,{mode:'fixture',stateDirectory,workers});
    coordinator=attachCoordinator(store,manager,opts);
    await coordinator.start();
    await coordinator.settled();
  }
  async function stop() { await coordinator?.close(); await manager?.close(); store.close(); }
  t.after(async()=>{try{await stop();}finally{rmSync(root,{recursive:true,force:true});}});
  await boot();
  async function order(id:string,seq:number,direction:ManagedOrder['direction']){
    const expectedProjectRevision=store.getProject(projectId).revision;
    const result=await coordinator.order({projectId,actorId:owner.id,id,seq,direction,expectedProjectRevision},async()=>true);
    await coordinator.settled();
    return result.delivery;
  }
  async function until(condition:(s:ManagedStatus)=>boolean) {
    const expiry=Date.now()+6000;
    for (;;) {
      await coordinator.settled();
      const status=await coordinator.status();
      if(condition(status)) return status;
      if(Date.now()>=expiry) assert.fail(JSON.stringify(status));
      await delay(20);
    }
  }
  return {projectId,order,until,opts,root,path,
    get store(){return store;},get manager(){return manager;},get lane(){return coordinator;},
    restart:async()=>{await stop();store=new CoreStore(path);await boot();},
    authenticate:(p:Principal|null)=>{principal=p;},
    count:(worker:string,method:string)=>readFileSync(join(root,worker+'.jsonl'),'utf8').trim()
      .split('\n').filter(line=>JSON.parse(line).method===method).length,
  };
}

test('real stdio workers share a scoped journal, resume only by exact binding and interrupt independently',async t=>{
  const x=await lab(t);
  assert.equal(await x.order('a',1,start()),'recorded');
  assert.equal(await x.order('a',1,start()),'replayed');
  await x.order('b',2,start('two'));
  const running=await x.until(s=>s.tasks.every(j=>j.status==='running')&&s.agents.every(a=>a.threadTotalTokens===58));
  const a=turn(running,'a'),b=turn(running,'b');
  assert.notEqual(a.sessionId,b.sessionId);
  assert.equal(x.count('one','turn/start'),1);
  assert.equal(x.count('two','turn/start'),1);
  assert.doesNotMatch(JSON.stringify([running,x.lane.changes(0)]),/SENTINEL|PRIVATE_|Synthetic public|hold|preview.html/);
  await assert.rejects(x.order('old',3,{kind:'interrupt',observed:{...b,turnId:'old-turn'}}),/stale_turn/);
  await x.order('stop-b',3,{kind:'interrupt',observed:b});
  const stopped=await x.until(s=>s.tasks[1]?.status==='cancelled');
  assert.equal(stopped.tasks[0]!.status,'running');
  assert.equal(x.count('one','turn/interrupt'),0);
  assert.equal(x.count('two','turn/interrupt'),1);
  const lease=x.lane.lease();
  await x.restart();
  assert.equal(x.lane.lease().generation,lease.generation+1);
  assert.equal(x.lane.lease().grantId,lease.grantId);
  assert.equal((await x.lane.status()).tasks[0]?.status,'uncertain');
  assert.equal(x.count('one','thread/resume'),0);
  await x.order('resume-a',4,{kind:'resume',sessionId:a.sessionId,threadId:a.threadId});
  await x.until(s=>s.tasks[0]?.status==='running');
  await x.order('finish-a',5,{kind:'steer',observed:a,instruction:'finish'});
  await x.until(s=>s.tasks[0]?.status==='reviewing');
  await x.order('accept-a',6,{kind:'accept',observed:a,publicationEventId:null});
  assert.equal((await x.lane.status()).tasks[0]?.status,'completed');
  assert.equal(x.count('one','thread/resume'),1);
  assert.equal(x.count('one','turn/start'),1);
  assert.equal(x.count('one','turn/steer'),1);
  assert.equal(x.count('two','thread/resume'),0);
});

test('a distinct journal, expired role, wrong owner, or parallel manual control cannot write',async t=>{
  const x=await lab(t);
  assert.throws(()=>attachCoordinator(x.store,x.manager,{...x.opts,database:join(x.root,'other.sqlite')}),
    /original dedicated project/);
  assert.throws(()=>attachCoordinator(x.store,x.manager,{...x.opts,owner:{...owner,id:'other'}}));
  await assert.rejects(x.manager.open(x.projectId,owner,{requestId:'raw',workerId:'one'}),{code:'scheduler_required'});
  x.authenticate({...owner,roleCeiling:'viewer'});
  await x.order('revoked',1,start());
  const s=await x.lane.status();
  assert.equal(s.tasks[0]?.reason,'policy_denied');
  assert.deepEqual(s.agents,[]);
  x.authenticate(owner);
  await x.order('ok',2,start());
  const a=turn(await x.lane.status(),'ok');
  await assert.rejects(x.manager.control(x.projectId,owner,a.sessionId,'interrupt',
    {requestId:'direct',expectedTurnId:a.turnId}),{code:'scheduler_required'});
  assert.equal(x.count('one','turn/interrupt'),0);
});

test('lost receipt after Core commit is reconciled once by readback after restart with zero re-executions',async t=>{
  const x=await lab(t);
  const original=x.store.orchestration.lookup.bind(x.store.orchestration);
  x.store.orchestration.lookup=(who,mode,cmd)=>cmd.kind==='submit'?null:original(who,mode,cmd);
  await x.order('lost',1,start());
  const before=await x.lane.status();
  assert.equal(before.unresolved.length,1);
  assert.equal(before.tasks[0]?.status,'uncertain');
  await x.restart();
  const after=await x.lane.status();
  assert.deepEqual(after.unresolved,[]);
  assert.equal(after.tasks[0]?.admissionId,before.unresolved[0]);
  await x.restart();
  assert.equal(x.count('one','turn/start'),1);
  const db=new DatabaseSync(x.opts.database,{readOnly:true});
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transitions WHERE event='lookup.reserved'").get()?.n,1);
  } finally {db.close();}
});

test('a lost thread/start response cannot trigger another thread or a prompt',async t=>{
  const x=await lab(t,'lost-thread');
  await x.order('first',1,start());
  await x.restart();
  await x.order('second',2,start());
  const s=await x.lane.status();
  assert.deepEqual(s.tasks.map(j=>j.status),['uncertain','queued']);
  assert.equal(x.count('one','thread/start'),1);
  assert.equal(x.count('one','turn/start'),0);
});

test('changed authoritative receipt stays uncertain and holds the resource after reconnect',async t=>{
  const x=await lab(t);
  const original=x.store.orchestration.lookup.bind(x.store.orchestration);
  x.store.orchestration.lookup=(who,mode,cmd)=>cmd.kind==='submit'?null:original(who,mode,cmd);
  await x.order('lost',1,start());
  const before=await x.lane.status();
  const db=new DatabaseSync(x.path);
  try {
    db.prepare("UPDATE managed_operations SET response='{}' WHERE id=?").run(before.unresolved[0]!);
  } finally {db.close();}
  await x.restart();
  await x.order('next',2,start());
  const now=await x.lane.status();
  assert.deepEqual(now.unresolved,before.unresolved);
  assert.equal(now.tasks[1]?.status,'queued');
  assert.equal(x.count('one','turn/start'),1);
});
