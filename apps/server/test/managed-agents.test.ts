import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';
import type { ManagedAgentsConfig } from '../src/managed-agents.ts';
import type { Authenticator, Event, Selection, Surface } from '../src/types.ts';

const fake=fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url));
const ids=()=>randomUUID();
const identities=[
  {id:'fixture-owner',token:'owner-test-'+ids(),canCreateProject:true},
  {id:'fixture-collaborator',token:'collab-test-'+ids()},
  {id:'fixture-viewer',token:'viewer-test-'+ids()},
  {id:'fixture-outsider',token:'outsider-test-'+ids(),canCreateProject:true}
];
const auth=createFixtureAuthenticator(identities);
const [owner,collab,viewer,outsider]=identities.map(i=>i.token) as [string,string,string,string];

async function http(core:ReturnType<typeof createCoreServer>){
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
  const addr=core.server.address();assert(addr&&typeof addr!=='string');
  const base='http://127.0.0.1:'+addr.port;
  async function req(path:string,body?:unknown,token:string|null=owner){
    const headers:Record<string,string>={};if(token)headers.authorization='Bearer '+token;
    const init:RequestInit={headers};
    if(body!==undefined){headers['content-type']='application/json';init.method='POST';init.body=JSON.stringify(body);}
    const r=await fetch(base+path,init);return {status:r.status,data:await r.json() as any};
  }
  return {base,req};
}
async function until(fn:()=>Promise<boolean>,ms=3500){
  const deadline=Date.now()+ms;
  while(!await fn()){if(Date.now()>=deadline)throw new Error('Timed out waiting for observable managed-agent state');await new Promise(r=>setTimeout(r,15));}
}
async function setup(t:TestContext,opts:{timeout?:number;flags?:string;approvalTimeout?:number;contextAwareFixture?:boolean;authOverride?:Authenticator}={}){
  const tmp=await mkdtemp(join(tmpdir(),'merlin-managed-core-'));
  const workspaceRoot=join(tmp,'workspace');
  const stateDirectory=join(tmp,'private-state');
  const db=join(tmp,'workspace.sqlite');
  await mkdir(workspaceRoot,{mode:0o700});
  const first=new CoreStore(db);
  const project=first.createProject('Synthetic managed project','fixture-owner');
  const foreign=first.createProject('Unrelated project','fixture-outsider');
  first.setMember(project.id,'fixture-owner','fixture-collaborator','collaborator');
  first.setMember(project.id,'fixture-owner','fixture-viewer','viewer');
  const prefix='/api/projects/'+project.id;
  const tracePath=join(stateDirectory,'synthetic-trace.jsonl');
  let fixtureProcess=fake;
  if(opts.contextAwareFixture){
    // The same synthetic app-server, with only its deterministic command
    // recognizer accepting a first-line command plus contextual text.
    // Its real wire trace still receives the complete Core-assembled prompt.
    const source=await readFile(fake,'utf8');
    const marker='const prompt = params.input?.[0]?.text;';
    assert.equal(source.split(marker).length,2);
    fixtureProcess=join(tmp,'context-aware-fixture.mjs');
    await writeFile(fixtureProcess,source.replace(marker,"const rawPrompt = params.input?.[0]?.text; const prompt = typeof rawPrompt === 'string' ? rawPrompt.split('\\n')[0] : rawPrompt;"),{mode:0o600});
  }
  const configs:ManagedAgentsConfig={mode:'fixture',stateDirectory,workers:[{
    projectId:project.id,workerId:'fixture-worker',workspaceRoot,command:process.execPath,args:[fixtureProcess],
    fixtureEnv:{FIXTURE_STATE_PATH:join(stateDirectory,'synthetic-provider.json'),FIXTURE_TRACE_PATH:tracePath,FIXTURE_FLAGS:opts.flags??''},
    requestTimeoutMs:opts.timeout??1500,approvalTimeoutMs:opts.approvalTimeout??3000,
  }]};
  const open=async(store:CoreStore)=>{
    const core=createCoreServer({store,auth:opts.authOverride??auth,managedAgents:configs});
    const net=await http(core);
    return {core,store,...net,close:async()=>{await core.stop();store.close();}};
  };
  let current=await open(first);
  let closed=false;
  t.after(async()=>{if(!closed)await current.close();await rm(tmp,{recursive:true,force:true});});
  const restart=async()=>{await current.close();closed=true;current=await open(new CoreStore(db));closed=false;return current;};
  const openBody={requestId:ids(),workerId:'fixture-worker'};
  async function session(){
    const r=await current.req(prefix+'/agents',openBody);
    assert.equal(r.status,201,JSON.stringify(r.data));assert.equal(r.data.verification,'fixture');assert.equal(r.data.agent.mode,'fixture');assert.equal(r.data.agent.providerVerified,false);
    const sid=r.data.agent.sessionId as string;return {sid,route:prefix+'/agents/'+sid,first:r};
  }
  const events=async()=>((await current.req(prefix+'/events?after=0')).data.events as Event[]);
  const trace=async()=>{const text=await readFile(tracePath,'utf8').catch(()=>null);return text?text.trim().split('\n').map(l=>JSON.parse(l) as any):[];};
  return {project,foreign,prefix,workspaceRoot,stateDirectory,tracePath,db,configs,openBody,session,events,trace,current:()=>current,restart};
}

test('disabled by default, fixture opt-in and owner-only; a real synthetic subprocess runs via Core HTTP',async(t)=>{
  const h=await setup(t);const x=h.current();
  assert.equal((await x.req('/api/projects/'+h.foreign.id+'/agents',{workerId:'fixture-worker',requestId:ids()},outsider)).status,404);
  assert.equal((await x.req(h.prefix+'/agents',{workerId:'fixture-worker',requestId:ids()},collab)).status,403);
  assert.equal((await x.req(h.prefix+'/agents',undefined,viewer)).status,403);
  assert.equal((await x.req(h.prefix+'/agents',{workerId:'fixture-worker',requestId:ids()},outsider)).status,404);
  assert.equal((await x.req(h.prefix+'/agents',{workerId:'fixture-worker',requestId:ids(),workspaceRoot:'/tmp/forged'})).status,400);
  assert.equal((await x.req(h.prefix+'/agents',{workerId:'fixture-worker'})).status,400);
  const {route,sid}=await h.session();
  const replay=await x.req(h.prefix+'/agents',h.openBody);assert.equal(replay.data.replayed,true);assert.equal(replay.data.agent.sessionId,sid);
  assert.equal((await h.trace()).filter(e=>e.method==='thread/start').length,1);
  assert.equal((await x.req(h.prefix+'/agents',{workerId:'fixture-worker',requestId:ids()})).status,409);
  assert.equal((await x.req(route,undefined,viewer)).status,403);
  assert.equal((await x.req('/api/projects/'+h.foreign.id+'/agents/'+sid,undefined,outsider)).status,404);
  const b={requestId:ids(),prompt:'build preview'};
  const started=await x.req(route+'/submit',b);assert.equal(started.status,200,JSON.stringify(started.data));assert.equal(started.data.result.disposition,'started');
  const retry=await x.req(route+'/submit',b);assert.equal(retry.data.replayed,true);assert.equal(retry.data.result.turnId,started.data.result.turnId);
  assert.equal((await x.req(route+'/submit',{...b,prompt:'different'})).status,409);
  await until(async()=>(await x.req(route)).data.agent.phase==='completed');
  const e=await h.events();
  assert.ok(e.some(v=>v.type==='agent.item.completed'&&v.payload.itemType==='fileChange'));
  assert.match(await readFile(join(h.workspaceRoot,'preview.html'),'utf8'),/Fixture only/);
  assert.equal((await h.trace()).filter(v=>v.method==='turn/start').length,1);
  assert.ok(e.filter(v=>v.type.startsWith('agent.')).every(v=>v.payload.mode==='fixture'&&typeof v.payload.adapterEventId==='string'));
  assert.doesNotMatch(JSON.stringify(e),/PRIVATE_|FOREIGN_|outside-project|escape\.txt|Synthetic public response|build preview/);
  assert.equal((await x.req(route)).data.agent.providerVerified,false);
  assert.throws(()=>x.store.appendInternalEvent(h.project.id,'agent','agent.progress',{adapterEventId:'forged'}),/provenance/);
  // Disabled instance may read owned durable state, but cannot launch a worker or infer "connected".
  const disabledStore=new CoreStore(h.db);
  const disabled=createCoreServer({store:disabledStore,auth});
  const net=await http(disabled);
  try{
    const list=await net.req(h.prefix+'/agents');assert.equal(list.data.enabled,false);assert.equal(list.data.agents[0].connection,'detached');
    assert.equal((await net.req(h.prefix+'/agents',{workerId:'fixture-worker',requestId:ids()})).status,503);
  }finally{await disabled.stop();disabledStore.close();}
});

test('turn-bound steering, queue and cancellation reject stale IDs without duplicate provider RPCs',async(t)=>{
  const h=await setup(t);const x=h.current();const {route}=await h.session();
  const start=await x.req(route+'/submit',{requestId:ids(),prompt:'hold'});
  assert.equal(start.status,200);const turn=start.data.result.turnId;
  await until(async()=>(await x.req(route)).data.agent.phase==='running');
  for(const [op,extra] of [['steer',{prompt:'wrong'}],['queue',{prompt:'wrong queue'}],['interrupt',{}]] as const){
    const r=await x.req(route+'/'+op,{requestId:ids(),expectedTurnId:'old-turn',...extra});
    assert.equal(r.status,409,JSON.stringify(r.data));assert.equal(r.data.error.code,'turn_mismatch');
  }
  let wire=await h.trace();assert.equal(wire.filter(v=>v.method==='turn/steer'||v.method==='turn/interrupt').length,0);
  assert.equal((await x.req(route+'/queue',{requestId:ids(),prompt:'no turn'})).status,400);
  const queued=await x.req(route+'/queue',{requestId:ids(),expectedTurnId:turn,prompt:'next synthetic work'});
  assert.equal(queued.status,200);assert.equal(queued.data.result.disposition,'queued');
  const steered=await x.req(route+'/steer',{requestId:ids(),expectedTurnId:turn,prompt:'finish'});
  assert.equal(steered.status,200);assert.equal(steered.data.result.turnId,turn);
  await until(async()=>{const a=(await x.req(route)).data.agent;return a.phase==='completed'&&a.lastTurnId!==turn;});
  wire=await h.trace();assert.equal(wire.filter(v=>v.method==='turn/start').length,2);
  assert.equal(wire.find(v=>v.method==='turn/steer').params.expectedTurnId,turn);
  const hold=await x.req(route+'/submit',{requestId:ids(),prompt:'hold'});const active=hold.data.result.turnId;
  assert.notEqual(active,turn);
  assert.equal((await x.req(route+'/interrupt',{requestId:ids(),expectedTurnId:turn})).status,409);
  const cancelBody={requestId:ids(),expectedTurnId:active};
  const cancel=await x.req(route+'/interrupt',cancelBody);
  assert.equal(cancel.status,200,JSON.stringify(cancel.data));assert.equal(cancel.data.result,'requested');
  const again=await x.req(route+'/interrupt',cancelBody);assert.equal(again.data.replayed,true);
  await until(async()=>(await x.req(route)).data.agent.phase==='interrupted');
  const events=await h.events();
  const requested=events.findIndex(e=>e.type==='agent.turn.cancelRequested'&&e.payload.turnId===active);
  const terminal=events.findIndex(e=>e.type==='agent.turn.interrupted'&&e.payload.turnId===active);
  assert(requested>=0&&terminal>requested);
  assert.equal((await h.trace()).filter(v=>v.method==='turn/interrupt').length,1);
});

test('owned session survives Core restart and reattaches exact thread; a second writer is denied',async(t)=>{
  const h=await setup(t);let x=h.current();const {route,sid}=await h.session();
  const held=await x.req(route+'/submit',{requestId:ids(),prompt:'hold'});
  assert.equal(held.status,200);
  const turn=held.data.result.turnId;const thread=(await x.req(route)).data.agent.threadId;
  const secondStore=new CoreStore(h.db);const second=createCoreServer({store:secondStore,auth,managedAgents:h.configs});
  const net=await http(second);
  try{
    const r=await net.req(route+'/resume',{requestId:ids()});
    assert.equal(r.status,409,JSON.stringify(r.data));assert.equal(r.data.error.code,'managed_writer_locked');
  }finally{await second.stop();secondStore.close();}
  const detached=await x.req(route+'/detach',{requestId:ids()});assert.equal(detached.status,200);
  assert.equal(detached.data.agent.connection,'detached');
  assert.equal(detached.data.agent.phase,'disconnected'); // no false cancelled state
  assert.equal((await x.req(route+'/submit',{requestId:ids(),prompt:'must not start'})).status,409);
  x=await h.restart();
  const saved=(await x.req(route)).data.agent;assert.equal(saved.sessionId,sid);assert.equal(saved.connection,'detached');assert.equal(saved.activeTurnId,turn);assert.equal(saved.providerVerified,false);
  assert.equal((await x.req(route+'/resume',{requestId:ids()},collab)).status,403);
  const resumed=await x.req(route+'/resume',{requestId:ids()});
  assert.equal(resumed.status,200,JSON.stringify(resumed.data));assert.equal(resumed.data.agent.threadId,thread);assert.equal(resumed.data.agent.sessionId,sid);assert.equal(resumed.data.agent.activeTurnId,turn);
  const finish=await x.req(route+'/steer',{requestId:ids(),expectedTurnId:turn,prompt:'finish'});assert.equal(finish.status,200);
  await until(async()=>(await x.req(route)).data.agent.phase==='completed');
  const trace=await h.trace();assert.equal(trace.filter(v=>v.method==='thread/start').length,1);assert.equal(trace.filter(v=>v.method==='thread/resume').length,1);
  assert.equal(trace.find(v=>v.method==='thread/resume').params.threadId,thread);
  assert.ok((await h.events()).some(v=>v.type==='agent.session.resumed'));
});

test('approval is owner-only, bound to exact digest and operation, and one-time even across HTTP retries',async(t)=>{
  const h=await setup(t);const x=h.current();const {route}=await h.session();
  const start=await x.req(route+'/submit',{requestId:ids(),prompt:'approve'});assert.equal(start.status,200);
  await until(async()=>(await h.events()).some(e=>e.type==='agent.approval.requested'));
  const e=(await h.events()).find(e=>e.type==='agent.approval.requested')!;
  const aid=e.payload.approvalId;
  const approvalPath=route+'/approvals/'+aid;
  assert.equal((await x.req(approvalPath,undefined,viewer)).status,403);
  assert.equal((await x.req(approvalPath,undefined,collab)).status,403);
  const prev=await x.req(approvalPath);assert.equal(prev.status,200);assert.equal(prev.data.approval.details.command,'echo synthetic-approval');
  assert.equal(prev.data.approval.turnId,start.data.result.turnId);
  assert.doesNotMatch(JSON.stringify(await h.events()),/echo synthetic-approval|fixture approval request/);
  assert.equal((await x.req(approvalPath+'/decide',{requestId:ids(),expectedDigest:prev.data.approval.digest,decision:'accept'},collab)).status,403);
  assert.equal((await x.req(approvalPath+'/decide',{requestId:ids(),expectedDigest:'0'.repeat(64),decision:'accept'})).status,409);
  assert.equal((await h.trace()).filter(w=>String(w.id).startsWith('approval-wire')&&!w.method).length,0);
  const body={requestId:ids(),expectedDigest:prev.data.approval.digest,decision:'accept'};
  const decision=await x.req(approvalPath+'/decide',body);assert.equal(decision.status,200,JSON.stringify(decision.data));assert.equal(decision.data.status,'decision-sent');
  const replay=await x.req(approvalPath+'/decide',body);assert.equal(replay.data.replayed,true);
  assert.equal((await x.req(approvalPath+'/decide',{...body,decision:'decline'})).status,409);
  await until(async()=>(await x.req(route)).data.agent.phase==='completed');
  assert.equal((await x.req(approvalPath)).status,404);
  assert.equal((await x.req(approvalPath+'/decide',{...body,requestId:ids()})).status,404);
  const responses=(await h.trace()).filter(w=>String(w.id).startsWith('approval-wire')&&!w.method);
  assert.equal(responses.length,1);assert.deepEqual(responses[0].result,{decision:'accept'});
  // A file-change approval without an independently reviewed patch is not accept-capable.
  await x.req(route+'/submit',{requestId:ids(),prompt:'approve-file'});
  await until(async()=>(await h.events()).filter(v=>v.type==='agent.approval.requested').length===2);
  const last=(await h.events()).filter(v=>v.type==='agent.approval.requested').at(-1)!;
  const path=route+'/approvals/'+last.payload.approvalId;
  const filePreview=await x.req(path);assert.equal(filePreview.data.approval.canAccept,false);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:filePreview.data.approval.digest,decision:'accept'})).status,403);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:filePreview.data.approval.digest,decision:'decline'})).status,200);
});

test('lost turn admission must not be retried or inferred successful; explicit resume reconciles',async(t)=>{
  const h=await setup(t,{timeout:600});const x=h.current();const {route}=await h.session();
  const body={requestId:ids(),prompt:'timeout'};
  const first=await x.req(route+'/submit',body);assert.equal(first.status,409);assert.equal(first.data.error.code,'managed_operation_uncertain');
  const retry=await x.req(route+'/submit',body);assert.equal(retry.status,409);assert.equal(retry.data.error.code,'operation_uncertain');
  assert.equal((await h.trace()).filter(w=>w.method==='turn/start').length,1);
  const state=(await x.req(route)).data.agent;assert.equal(state.phase,'uncertain');
  const detached=await x.req(route+'/detach',{requestId:ids()});assert.equal(detached.status,200);
  const resumed=await x.req(route+'/resume',{requestId:ids()});assert.equal(resumed.status,200);assert.equal(resumed.data.agent.phase,'running');
  assert.equal((await x.req(route+'/steer',{requestId:ids(),expectedTurnId:resumed.data.agent.activeTurnId,prompt:'finish'})).status,200);
  await until(async()=>(await x.req(route)).data.agent.phase==='completed');
});

test('fixture and live authorization modes fail closed; live policy denial makes no process request',async(t)=>{
  const tmp=await mkdtemp(join(tmpdir(),'merlin-disabled-live-'));
  const store=new CoreStore(join(tmp,'core.sqlite'));
  const project=store.createProject('Synthetic external test','external-owner');
  const external:Authenticator={mode:'external',authenticate:headers=>headers.authorization==='Bearer test-external-owner'?{id:'external-owner',canCreateProject:true}:null};
  let authorizedCalls=0;
  const configs:ManagedAgentsConfig={mode:'live',stateDirectory:join(tmp,'state'),workers:[{projectId:project.id,workerId:'live-worker',workspaceRoot:join(tmp,'nonexistent'),workerHome:join(tmp,'nonexistent-home'),codexHome:join(tmp,'nonexistent-home','codex'),authorization:{confirmed:true,kind:'fly-connector'},binary:'/nonexistent-never-spawned'}],authorizeLiveOperation:()=>{authorizedCalls++;return false;}};
  assert.throws(()=>createCoreServer({store,auth,managedAgents:configs}),/Live managed agents require external authentication/);
  assert.throws(()=>createCoreServer({store,auth:external,managedAgents:{mode:'fixture',stateDirectory:join(tmp,'state'),workers:[]}}),/fixture transport requires local/);
  const core=createCoreServer({store,auth:external,managedAgents:configs});
  const net=await http(core);
  try{
    const r=await net.req('/api/projects/'+project.id+'/agents',{requestId:ids(),workerId:'live-worker'},'test-external-owner');
    assert.equal(r.status,403);assert.equal(r.data.error.code,'live_operation_not_authorized');assert.equal(authorizedCalls,1);
    assert.equal((await net.req('/api/projects/'+project.id+'/agents',undefined,'test-external-owner')).data.agents.length,0);
    assert.equal(await readFile(join(tmp,'state','.merlin-managed-core.lock'),'utf8').catch(()=>null),null);
  }finally{await core.stop();store.close();await rm(tmp,{recursive:true,force:true});}
});

test('managed events appear on authenticated websocket live stream with exact durable cursor and canonical receipt',async(t)=>{
  const h=await setup(t);const x=h.current();const {route,sid}=await h.session();
  const after=(await x.req(h.prefix)).data.latestSeq as number;
  const socket=new WebSocket(x.base.replace('http:','ws:')+'/api/live?projectId='+h.project.id+'&after='+after,['merlin.v0','bearer.'+Buffer.from(viewer).toString('base64url')]);
  const seen:Event[]=[];
  socket.on('message',data=>seen.push(JSON.parse(data.toString()) as Event));
  await once(socket,'open');
  try{
    const start=await x.req(route+'/submit',{requestId:ids(),prompt:'build preview'});
    assert.equal(start.status,200);
    await until(async()=>seen.some(e=>e.type==='agent.turn.completed'));
    const filtered=seen.filter(e=>e.payload.sessionId===sid);
    assert.ok(filtered.some(e=>e.type==='agent.item.started'));
    assert.ok(filtered.some(e=>e.type==='agent.item.completed'&&e.payload.itemType==='fileChange'));
    assert.deepEqual(seen.map(e=>e.seq),Array.from({length:seen.length},(_,i)=>after+i+1));
    const durable=(await x.req(h.prefix+'/events?after='+after)).data.events as Event[];
    assert.deepEqual(durable.slice(0,seen.length).map(e=>e.id),seen.map(e=>e.id));
    assert.ok(filtered.every(e=>typeof e.payload.adapterEventId==='string'&&e.payload.mode==='fixture'));
    // Trusted generic events cannot impersonate Core-issued managed provenance.
    const record=x.store.getManagedAgent(h.project.id,sid);
    const raw={id:ids(),projectId:h.project.id,timestamp:new Date().toISOString(),source:'system' as const,type:'agent.turn.completed',payload:{provider:'codex',mode:'fixture',sessionId:sid,threadId:record.snapshot.threadId,turnId:record.snapshot.lastTurnId,status:'completed'}};
    assert.throws(()=>x.store.ingestManagedAdapterEvent(record,raw),/does not match its source/);
    const leaked={...record,snapshot:{...record.snapshot,queue:[{id:ids(),status:'queued',prompt:'synthetic-private-prompt'}]}} as unknown as typeof record;
    assert.throws(()=>x.store.ingestManagedAdapterEvent(leaked,{...raw,source:'agent'}),/unsupported field/);
  }finally{const done=once(socket,'close');socket.close();await done;}
});

test('standalone Core CLI boots only explicit managed fixture and submits through actual localhost HTTP',async(t)=>{
  const tmp=await mkdtemp(join(tmpdir(),'merlin-managed-cli-'));
  const workspace=join(tmp,'demo-workspace');const state=join(tmp,'private-agent-state');const db=join(tmp,'workspace.sqlite');
  await mkdir(workspace,{mode:0o700});
  const store=new CoreStore(db);const project=store.createProject('Synthetic CLI managed project','fixture-owner');store.close();
  const entry=fileURLToPath(new URL('../src/index.ts',import.meta.url));
  const token='cli-fixture-'+ids();
  const child=spawn(process.execPath,['--experimental-strip-types',entry],{
    env:{...process.env,MERLIN_AUTH_MODE:'local-fixture',MERLIN_OWNER_TOKEN:token,MERLIN_HOST:'127.0.0.1',MERLIN_PORT:'0',MERLIN_DB_PATH:db,MERLIN_MANAGED_AGENT_MODE:'fixture',MERLIN_MANAGED_PROJECT_ID:project.id,MERLIN_MANAGED_STATE_DIR:state,MERLIN_MANAGED_WORKSPACE_DIR:workspace},
    stdio:['ignore','pipe','pipe']
  });
  const exited=once(child,'exit');let output='';
  try{
    const port=await new Promise<number>((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error('Managed fixture CLI did not start')),5000);
      child.stdout.on('data',data=>{output+=data.toString();const m=/listening on 127\.0\.0\.1:(\d+)/.exec(output);if(m?.[1]){clearTimeout(timeout);resolve(Number(m[1]));}});
      child.once('exit',code=>{clearTimeout(timeout);reject(new Error('CLI exited before listen: '+code));});
      child.once('error',err=>{clearTimeout(timeout);reject(err);});
    });
    const base='http://127.0.0.1:'+port+'/api/projects/'+project.id+'/agents';
    const headers={authorization:'Bearer '+token,'content-type':'application/json'};
    const start=await fetch(base,{method:'POST',headers,body:JSON.stringify({workerId:'fixture-worker',requestId:ids()})});
    const admitted=await start.json() as any;assert.equal(start.status,201,JSON.stringify(admitted));assert.equal(admitted.agent.mode,'fixture');
    const route=base+'/'+admitted.agent.sessionId;
    const submit=await fetch(route+'/submit',{method:'POST',headers,body:JSON.stringify({requestId:ids(),prompt:'build preview'})});
    assert.equal(submit.status,200);await submit.json();
    await until(async()=>((await (await fetch(route,{headers})).json()) as any).agent.phase==='completed');
    assert.match(await readFile(join(workspace,'preview.html'),'utf8'),/Fixture only/);
    assert.doesNotMatch(output,new RegExp(token));
  }finally{
    child.kill('SIGTERM');const [code]=await exited;assert.equal(code,0);
    assert.equal(await readFile(join(state,'.merlin-managed-core.lock'),'utf8').catch(()=>null),null);
    await rm(tmp,{recursive:true,force:true});
  }
});

function selectedSurface(projectId:string):{surface:Surface;selection:Selection}{
  const properties={label:'CTA button',color:'#123456',radius:8};
  const surface:Surface={projectId,id:'lineage-preview',title:'Synthetic visual manifest',kind:'preview',revision:0,state:{selectableObjects:{'hero.cta':properties}},actions:[]};
  return {surface,selection:{projectId,surfaceId:surface.id,objectId:'hero.cta',surfaceRevision:0,properties}};
}
async function pendingApproval(h:Awaited<ReturnType<typeof setup>>,route:string,turnId:string){
  let found:Event|undefined;
  await until(async()=>{found=(await h.events()).find(e=>e.type==='agent.approval.requested'&&e.payload.turnId===turnId);return !!found;});
  return route+'/approvals/'+found!.payload.approvalId;
}

test('managed selection must resolve exact canonical object and original private instruction; forged public intent cannot bind it',async(t)=>{
  const h=await setup(t,{contextAwareFixture:true});const x=h.current();const {route,sid}=await h.session();
  const {surface,selection}=selectedSurface(h.project.id);
  x.core.registerSurface(h.project.id,surface);
  const requestId=ids(),prompt='approve\nPRIVATE_INSTRUCTION_SENTINEL: inspect chosen button';
  const forged=await x.req(h.prefix+'/events',{type:'user.managed-intent',payload:{sessionId:sid,requestId,operation:'submit',originalInstruction:'FORGED_USER_TEXT'}},collab);
  assert.equal(forged.status,201);
  const base={requestId,prompt,selection};
  assert.equal((await x.req(route+'/submit',{...base,sourceEventId:forged.data.event.id})).status,400);
  assert.equal((await x.req(route+'/submit',{...base,submissionId:ids()})).status,400);
  assert.equal((await x.req(route+'/submit',{...base,selection:{...selection,properties:{...selection.properties,color:'#ffffff'}}})).status,409);
  assert.equal((await x.req(route+'/submit',{...base,selection:{...selection,objectId:'hero.nonexistent'}})).status,409);
  assert.equal((await x.req(route+'/submit',{...base,selection:{...selection,surfaceRevision:1}})).status,409);
  assert.equal((await x.req(route+'/submit',{...base,selection:{...selection,projectId:h.foreign.id}})).status,400);
  assert.equal((await h.trace()).filter(e=>e.method==='turn/start').length,0);
  assert.equal((await x.req(route+'/submit',base,collab)).status,403);
  const receipt=await x.req(route+'/submit',base);assert.equal(receipt.status,200,JSON.stringify(receipt.data));
  const turn=receipt.data.result.turnId,submission=receipt.data.result.submissionId;
  const path=await pendingApproval(h,route,turn);
  const ownerView=await x.req(path);assert.equal(ownerView.status,200);
  const p=ownerView.data.approval;assert.equal(p.adapterCanAccept,true);assert.equal(p.canAccept,true);
  assert.deepEqual(p.context,{status:'verified',originalInstruction:prompt,selection,requestId,submissionId:submission,sourceEventId:p.context.sourceEventId,turnId:turn});
  assert.match(p.context.sourceEventId,/^[0-9a-f-]{36}$/);
  assert.notEqual(p.context.sourceEventId,forged.data.event.id);
  assert.deepEqual((await x.req(path)).data.approval,p); // fresh browser review, not tab memory
  assert.equal((await x.req(path,undefined,collab)).status,403);
  assert.equal((await x.req(path,undefined,viewer)).status,403);
  assert.equal((await x.req(route+'/submit',base)).data.replayed,true);
  assert.equal((await x.req(route+'/submit',{...base,prompt:'different'})).status,409);
  const wire=(await h.trace()).filter(e=>e.method==='turn/start');
  assert.equal(wire.length,1);assert(wire[0].params.input[0].text.startsWith(prompt+'\n\n[Merlin selected object context'));
  assert(wire[0].params.input[0].text.includes('"objectId":"hero.cta"'));assert(wire[0].params.input[0].text.includes('"surfaceRevision":0'));
  const publicData=JSON.stringify((await x.req(h.prefix,undefined,collab)).data);
  assert(!publicData.includes('PRIVATE_INSTRUCTION_SENTINEL'));assert(!publicData.includes(p.context.sourceEventId));
  assert(!JSON.stringify(await h.events()).includes('PRIVATE_INSTRUCTION_SENTINEL'));
  // A guessed original adapter digest is not the Core-reviewed context digest.
  const adapterDigest=createHash('sha256').update(JSON.stringify({method:p.method,turnId:p.turnId,itemId:p.itemId,details:p.details})).digest('hex');
  assert.notEqual(adapterDigest,p.digest);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:adapterDigest,decision:'accept'})).status,409);
  // Collaborator receives only normal WS events, not private source records.
  const seen:string[]=[];
  const ws=new WebSocket(x.base.replace('http:','ws:')+'/api/live?projectId='+h.project.id+'&after=0',{headers:{authorization:'Bearer '+collab}});
  ws.on('message',data=>seen.push(data.toString()));await once(ws,'open');
  await until(async()=>seen.length>0&&seen.some(raw=>JSON.parse(raw).type==='agent.approval.requested'));
  assert(!seen.join('').includes('PRIVATE_INSTRUCTION_SENTINEL'));assert(!seen.join('').includes(p.context.sourceEventId));
  const closed=once(ws,'close');ws.close();await closed;
  const sse=await fetch(x.base+h.prefix+'/stream?after=0',{headers:{authorization:'Bearer '+collab},signal:AbortSignal.timeout(3500)});
  assert.equal(sse.status,200);const reader=sse.body!.getReader();let streamed='';
  try{while(!streamed.includes('"type":"agent.approval.requested"')){const chunk=await reader.read();assert(!chunk.done);streamed+=Buffer.from(chunk.value!).toString();}}
  finally{await reader.cancel();}
  assert(!streamed.includes('PRIVATE_INSTRUCTION_SENTINEL'));assert(!streamed.includes(p.context.sourceEventId));
  const decision={requestId:ids(),expectedDigest:p.digest,decision:'accept'};
  assert.equal((await x.req(path+'/decide',decision)).status,200);
  assert.equal((await x.req(path+'/decide',decision)).data.replayed,true);
  await until(async()=>(await x.req(route)).data.agent.phase==='completed');
  const sent=(await h.trace()).filter(w=>String(w.id).startsWith('approval-wire')&&!w.method);assert.equal(sent.length,1);assert.deepEqual(sent[0].result,{decision:'accept'});
});

test('approval digest changes if canonical selection becomes stale; current preview allows only decline/cancel',async(t)=>{
  const h=await setup(t,{contextAwareFixture:true});const x=h.current();const {route}=await h.session();
  const {surface,selection}=selectedSurface(h.project.id);x.core.registerSurface(h.project.id,surface);
  const r=await x.req(route+'/submit',{requestId:ids(),prompt:'approve',selection});assert.equal(r.status,200);
  const path=await pendingApproval(h,route,r.data.result.turnId);
  const shown=(await x.req(path)).data.approval;assert.equal(shown.context.status,'verified');
  x.core.registerSurface(h.project.id,{...surface,state:{selectableObjects:{'hero.cta':{...selection.properties,radius:12}}}},0);
  const fresh=(await x.req(path)).data.approval;assert.equal(fresh.adapterCanAccept,true);assert.equal(fresh.canAccept,false);
  assert.deepEqual(fresh.context,{status:'unavailable',reason:'stale_selection'});assert.notEqual(fresh.digest,shown.digest);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:shown.digest,decision:'accept'})).status,409);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:fresh.digest,decision:'accept'})).status,403);
  assert.equal((await h.trace()).filter(w=>String(w.id).startsWith('approval-wire')&&!w.method).length,0);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:fresh.digest,decision:'decline'})).status,200);
  assert.deepEqual((await h.trace()).filter(w=>String(w.id).startsWith('approval-wire')&&!w.method)[0].result,{decision:'decline'});
});

test('automatic queued dispatch binds the original queue request to the new actual accepted turn, not the preceding turn',async(t)=>{
  const h=await setup(t);const x=h.current();const {route}=await h.session();
  const first=await x.req(route+'/submit',{requestId:ids(),prompt:'hold',selection:null});
  const oldTurn=first.data.result.turnId;
  const requestId=ids();const q=await x.req(route+'/queue',{requestId,prompt:'approve',selection:null,expectedTurnId:oldTurn});
  assert.equal(q.status,200);assert.equal(q.data.result.turnId,null);
  const submissionId=q.data.result.submissionId;
  assert.equal((await x.req(route+'/steer',{requestId:ids(),prompt:'finish',expectedTurnId:oldTurn,selection:null})).status,200);
  let accepted:Event|undefined;await until(async()=>{accepted=(await h.events()).find(e=>e.type==='agent.turn.accepted'&&e.payload.submissionId===submissionId);return !!accepted;});
  const newTurn=String(accepted!.payload.turnId);assert.notEqual(newTurn,oldTurn);
  const path=await pendingApproval(h,route,newTurn);const p=(await x.req(path)).data.approval;
  assert.equal(p.canAccept,true);assert.equal(p.context.requestId,requestId);assert.equal(p.context.submissionId,submissionId);assert.equal(p.context.turnId,newTurn);assert.equal(p.context.originalInstruction,'approve');assert.equal(p.context.selection,null);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:p.digest,decision:'accept'})).status,200);
});

test('queued private lineage survives Core restart and exact reattach before explicit later dispatch',async(t)=>{
  const h=await setup(t);let x=h.current();const {route}=await h.session();
  const held=await x.req(route+'/submit',{requestId:ids(),prompt:'hold',selection:null});
  const oldTurn=held.data.result.turnId,requestId=ids();
  const q=await x.req(route+'/queue',{requestId,prompt:'approve',selection:null,expectedTurnId:oldTurn});assert.equal(q.status,200);
  const submissionId=q.data.result.submissionId;
  const persisted=x.store.preparedManagedInstruction(h.project.id,requestId);assert(persisted);
  assert.equal((await x.req(route+'/detach',{requestId:ids()})).status,200);
  x=await h.restart();assert.deepEqual(x.store.preparedManagedInstruction(h.project.id,requestId),persisted);
  assert.equal((await x.req(route+'/resume',{requestId:ids()})).status,200);
  assert.equal((await x.req(route+'/steer',{requestId:ids(),prompt:'finish',expectedTurnId:oldTurn,selection:null})).status,200);
  await until(async()=>(await x.req(route)).data.agent.phase==='completed');
  const advance=await x.req(route+'/advance',{requestId:ids()});assert.equal(advance.status,200,JSON.stringify(advance.data));
  const turn=advance.data.result.turnId;assert.notEqual(turn,oldTurn);assert.equal(advance.data.result.submissionId,submissionId);
  const path=await pendingApproval(h,route,turn),p=(await x.req(path)).data.approval;
  assert.equal(p.canAccept,true);assert.equal(p.context.sourceEventId,persisted.sourceEventId);assert.equal(p.context.turnId,turn);assert.equal(p.context.requestId,requestId);assert.equal(p.context.submissionId,submissionId);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:p.digest,decision:'accept'})).status,200);
});

test('steering after initial approval preview makes instruction attribution ambiguous and invalidates its digest',async(t)=>{
  const h=await setup(t);const x=h.current();const {route}=await h.session();
  const start=await x.req(route+'/submit',{requestId:ids(),prompt:'approve',selection:null});assert.equal(start.status,200);
  const turn=start.data.result.turnId,path=await pendingApproval(h,route,turn);
  const shown=(await x.req(path)).data.approval;assert.equal(shown.canAccept,true);
  assert.equal((await x.req(route+'/steer',{requestId:ids(),prompt:'Change direction',selection:null,expectedTurnId:turn})).status,200);
  const current=(await x.req(path)).data.approval;
  assert.deepEqual(current.context,{status:'unavailable',reason:'ambiguous_turn'});assert.equal(current.canAccept,false);assert.notEqual(current.digest,shown.digest);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:shown.digest,decision:'accept'})).status,409);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:current.digest,decision:'accept'})).status,403);
  assert.equal((await h.trace()).filter(w=>String(w.id).startsWith('approval-wire')&&!w.method).length,0);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:current.digest,decision:'cancel'})).status,200);
});

test('missing private source (legacy or incomplete admission) cannot be replaced by forged public events',async(t)=>{
  const h=await setup(t);const x=h.current();const {route,sid}=await h.session();
  const requestId=ids(),start=await x.req(route+'/submit',{requestId,prompt:'approve',selection:null});
  const turn=start.data.result.turnId,submissionId=start.data.result.submissionId;
  const path=await pendingApproval(h,route,turn);
  assert.equal((await x.req(path)).data.approval.canAccept,true);
  // Synthetic local migration/failure case: a real provider approval exists,
  // but this exact durable private source is absent (as pre-v4 data would be).
  const db=new DatabaseSync(h.db);db.prepare('DELETE FROM managed_instruction_events WHERE project_id=? AND request_id=?').run(h.project.id,requestId);db.close();
  const forged=await x.req(h.prefix+'/events',{type:'user.managed-intent',payload:{requestId,submissionId,sessionId:sid,turnId:turn,originalInstruction:'approve'}});
  assert.equal(forged.status,201);
  x.store.appendInternalEvent(h.project.id,'system','agent.turn.accepted',{submissionId,turnId:turn,sessionId:sid});
  const p=(await x.req(path)).data.approval;assert.equal(p.adapterCanAccept,true);assert.equal(p.canAccept,false);assert.deepEqual(p.context,{status:'unavailable',reason:'missing_admission'});
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:p.digest,decision:'accept'})).status,403);
  assert.equal((await h.trace()).filter(w=>String(w.id).startsWith('approval-wire')&&!w.method).length,0);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:p.digest,decision:'cancel'})).status,200);
});

test('revoked role inside adapter approval serializer cannot send the one-time provider response',async(t)=>{
  let armed=false,checks=0,revoked=false;
  const dynamicAuth:Authenticator={...auth,async authenticate(headers){
    const principal=await auth.authenticate(headers);if(!principal)return null;
    if(principal.id==='fixture-owner'&&armed){checks++;if(checks>=3)revoked=true;}
    if(principal.id==='fixture-owner'&&revoked)return {...principal,roleCeiling:'viewer'};
    return principal;
  }};
  const h=await setup(t,{authOverride:dynamicAuth});const x=h.current();const {route}=await h.session();
  const r=await x.req(route+'/submit',{requestId:ids(),prompt:'approve',selection:null});assert.equal(r.status,200);
  const path=await pendingApproval(h,route,r.data.result.turnId);
  const p=(await x.req(path)).data.approval;assert.equal(p.canAccept,true);
  armed=true;
  const result=await x.req(path+'/decide',{requestId:ids(),expectedDigest:p.digest,decision:'accept'});
  assert.equal(result.status,403,JSON.stringify(result.data));assert.equal(result.data.error.code,'approval_authorization_revoked');
  assert(checks>=3);assert.equal((await h.trace()).filter(w=>String(w.id).startsWith('approval-wire')&&!w.method).length,0);
  assert.equal((await x.req(path)).status,403);
  armed=false;revoked=false;
  const current=(await x.req(path)).data.approval;
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:current.digest,decision:'decline'})).status,200);
});

test('message-service selection is derived from the real committed observation, not caller properties',async(t)=>{
  const h=await setup(t,{contextAwareFixture:true});const x=h.current();const {route}=await h.session();
  const boot=await x.req(h.prefix+'/fixture/bootstrap-message',{});assert.equal(boot.status,201);
  const surface=boot.data.surface;
  const result=await x.req(h.prefix+'/actions',{id:ids(),projectId:h.project.id,surfaceId:surface.id,actionId:'fixture.send-message',expectedRevision:surface.revision,input:{message:'RESERVE CAMERA'}});
  assert.equal(result.status,200);const current=result.data.surface,turn=current.state.turns[0];
  const selection:Selection={projectId:h.project.id,surfaceId:surface.id,objectId:turn.id,surfaceRevision:current.revision,
    properties:{label:'Message case',input:turn.input,actualReply:turn.actual.reply,expectedReply:turn.expected.reply,actualReservation:turn.actual.reservation,expectedReservation:turn.expected.reservation,pass:turn.pass}};
  assert.equal((await x.req(route+'/submit',{requestId:ids(),prompt:'approve',selection:{...selection,properties:{...selection.properties,pass:!turn.pass}}})).status,409);
  const start=await x.req(route+'/submit',{requestId:ids(),prompt:'approve',selection});assert.equal(start.status,200,JSON.stringify(start.data));
  const path=await pendingApproval(h,route,start.data.result.turnId),p=(await x.req(path)).data.approval;
  assert.equal(p.canAccept,true);assert.deepEqual(p.context.selection,selection);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:p.digest,decision:'accept'})).status,200);
});

test('a duplicate canonical adapter admission is ambiguous even when the provider approval is still active',async(t)=>{
  const h=await setup(t);const x=h.current();const {route,sid}=await h.session();
  const r=await x.req(route+'/submit',{requestId:ids(),prompt:'approve',selection:null});assert.equal(r.status,200);
  const turnId=r.data.result.turnId,submissionId=r.data.result.submissionId;
  const path=await pendingApproval(h,route,turnId);
  const record=x.store.getManagedAgent(h.project.id,sid);
  const payload={provider:'codex',mode:'fixture',sessionId:sid,threadId:record.snapshot.threadId,turnId,submissionId};
  x.store.appendInternalEvent(h.project.id,'system','agent.turn.accepted',payload);
  assert.equal((await x.req(path)).data.approval.canAccept,true); // generic internal event has no adapter-journal authority
  const raw={id:ids(),projectId:h.project.id,timestamp:new Date().toISOString(),source:'system' as const,type:'agent.turn.accepted',payload:{...payload,turnId:'foreign-turn'}};
  assert.throws(()=>x.store.ingestManagedAdapterEvent(record,raw),/confirmed running turn/);
  // Deliberately inject a second trusted canonical admission receipt for the
  // same running turn to emulate conflicting adapter evidence, not user data.
  x.store.ingestManagedAdapterEvent(record,{...raw,id:ids(),payload});
  const p=(await x.req(path)).data.approval;assert.equal(p.canAccept,false);assert.deepEqual(p.context,{status:'unavailable',reason:'ambiguous_turn'});
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:p.digest,decision:'accept'})).status,403);
  assert.equal((await h.trace()).filter(w=>String(w.id).startsWith('approval-wire')&&!w.method).length,0);
  assert.equal((await x.req(path+'/decide',{requestId:ids(),expectedDigest:p.digest,decision:'cancel'})).status,200);
});
