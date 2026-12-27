import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import type { Event, RegisteredAction } from '../src/types.ts';

const identities=[
  {id:'owner',token:'owner-local-only-' + randomUUID(),canCreateProject:true},
  {id:'collab',token:'collab-local-only-' + randomUUID()},
  {id:'viewer',token:'viewer-local-only-' + randomUUID()},
  {id:'outsider',token:'outsider-local-only-' + randomUUID(),canCreateProject:true},
];
const auth=createFixtureAuthenticator(identities);
const [owner,collab,viewer,outsider]=identities.map(i=>i.token) as [string,string,string,string];

async function open(dbPath=':memory:') {
  const store=new CoreStore(dbPath);
  const core=createCoreServer({store,auth});
  core.server.listen(0,'127.0.0.1');
  await once(core.server,'listening');
  const address=core.server.address();assert(address&&typeof address!=='string');
  const base='http://127.0.0.1:'+address.port;
  let stopped=false;
  async function close(){if(stopped)return;stopped=true;await core.stop();store.close();}
  async function req(path:string,token:string|null=owner,body?:unknown,headers:Record<string,string>={}):Promise<{status:number;data:any}>{
    const init:RequestInit={headers:{...headers,...(token?{authorization:'Bearer '+token}:{})}};
    if(body!==undefined){init.method='POST';init.body=JSON.stringify(body);(init.headers as Record<string,string>)['content-type']='application/json';}
    const res=await fetch(base+path,init);return {status:res.status,data:await res.json()};
  }
  async function project(token=owner,title='Synthetic project'):Promise<string>{
    const r=await req('/api/projects',token,{title}); assert.equal(r.status,201);return r.data.project.id;
  }
  async function member(projectId:string,subjectId:string,role:'collaborator'|'viewer'){
    const r=await req('/api/projects/'+projectId+'/members',owner,{subjectId,role});assert.equal(r.status,200);return r.data.member;
  }
  async function fixture(projectId:string){
    const r=await req('/api/projects/'+projectId+'/fixture/bootstrap',owner,{});assert.equal(r.status,201);return r.data.surface;
  }
  return {store,core,base,req,project,member,fixture,close};
}
function projectPath(id:string,suffix=''):string{return '/api/projects/'+id+suffix;}
function action(projectId:string,surfaceId:string,expectedRevision:number,amount=1,requestId=randomUUID()){
  return {id:requestId,projectId,surfaceId,actionId:'fixture.increment',expectedRevision,input:{amount}};
}

test('HTTP owner/collaborator/viewer boundaries and isolated projects',async()=>{
  const x=await open();
  try{
    assert.equal((await x.req('/api/projects',null)).status,401);
    assert.equal((await x.req('/api/projects',collab,{title:'Cannot own'})).status,403);
    const p=await x.project();const p2=await x.project(outsider);
    assert.equal((await x.req(projectPath(p),outsider)).status,404);
    assert.equal((await x.req(projectPath(p2),owner)).status,404);
    assert.deepEqual((await x.req('/api/projects',owner)).data.projects.map((v:any)=>v.id),[p]);
    assert.equal((await x.req(projectPath(p),collab)).status,404);
    await x.member(p,'collab','collaborator');await x.member(p,'viewer','viewer');
    assert.equal((await x.req(projectPath(p),collab)).data.role,'collaborator');
    assert.equal((await x.req(projectPath(p),viewer)).data.role,'viewer');
    assert.equal((await x.req(projectPath(p,'/members'),collab,{subjectId:'viewer',role:'collaborator'})).status,403);
    assert.equal((await x.req(projectPath(p,'/members'),owner,{subjectId:'owner',role:'viewer'})).status,409);
    assert.equal((await x.req(projectPath(p,'/members'),owner,{subjectId:'unknown',role:'viewer'})).status,400);
    const s=await x.fixture(p);
    assert.equal((await x.req(projectPath(p,'/actions'),viewer,action(p,s.id,0))).status,403);
    assert.equal((await x.req(projectPath(p,'/events'),viewer,{type:'user.feedback',payload:{note:'no'}})).status,403);
    const e=await x.req(projectPath(p,'/events'),collab,{type:'user.feedback',payload:{note:'Use deterministic counter'}});
    assert.equal(e.status,201);
    const proposed=await x.req(projectPath(p,'/requirements'),collab,{title:'Stable counter',evidenceIds:[e.data.event.id],spec:{expected:1}});
    assert.equal(proposed.status,201);assert.equal(proposed.data.requirement.status,'proposed');
    const rid=proposed.data.requirement.id;
    assert.equal((await x.req(projectPath(p,'/requirements/'+rid+'/approve'),collab,{})).status,403);
    assert.equal((await x.req(projectPath(p,'/requirements/'+rid+'/approve'),viewer,{})).status,403);
    const approved=await x.req(projectPath(p,'/requirements/'+rid+'/approve'),owner,{});
    assert.equal(approved.data.requirement.status,'approved');
    assert.equal((await x.req(projectPath(p,'/requirements/'+rid+'/approve'),owner,{})).data.replayed,true);
    assert.equal((await x.req(projectPath(p,'/requirements'),viewer,{title:'No',evidenceIds:[e.data.event.id],spec:{}})).status,403);
    assert.equal((await x.req(projectPath(p2,'/requirements'),outsider,{title:'Cross-scope',evidenceIds:[e.data.event.id],spec:{}})).status,400);
  }finally{await x.close();}
});

test('real registered actions, schema validation, optimistic revisions and persistent idempotency',async()=>{
  const x=await open();
  try{
    const p=await x.project();const s=await x.fixture(p);await x.member(p,'collab','collaborator');
    const first=action(p,s.id,0,3);
    const r=await x.req(projectPath(p,'/actions'),collab,first);
    assert.equal(r.status,200);assert.equal(r.data.surface.state.count,3);assert.equal(r.data.surface.revision,1);assert.equal(r.data.event.type,'surface.updated');assert.equal(r.data.replayed,false);
    const seq=r.data.event.seq;
    const replay=await x.req(projectPath(p,'/actions'),collab,first);
    assert.equal(replay.data.replayed,true);assert.equal(replay.data.event.seq,seq);assert.equal(replay.data.surface.revision,1);
    assert.equal((await x.req(projectPath(p,'/actions'),collab,{...first,input:{amount:5}})).status,409);
    assert.equal((await x.req(projectPath(p,'/actions'),owner,first)).status,409);
    const stale=await x.req(projectPath(p,'/actions'),owner,action(p,s.id,0));
    assert.equal(stale.status,409);assert.equal(stale.data.error.details.actualRevision,1);
    assert.equal((await x.req(projectPath(p,'/actions'),owner,action(p,s.id,1,200))).status,400);
    assert.equal((await x.req(projectPath(p,'/actions'),owner,{...action(p,s.id,1),actionId:'shell.exec'})).status,400);
    const inspected=await x.req(projectPath(p,'/actions'),owner,{...action(p,s.id,1),actionId:'fixture.inspect',input:{}});
    assert.equal(inspected.status,200);assert.equal(inspected.data.surface.revision,1);assert.equal(inspected.data.result.state.count,3);
    assert.equal(inspected.data.event.type,'action.completed');
    const view=(await x.req(projectPath(p))).data;
    assert.equal(view.surfaces[0].state.count,3);
    assert.equal(view.surfaces[0].revision,1);
    assert.equal(view.events.filter((e:any)=>e.seq===seq).length,1);
    assert.equal((await x.req(projectPath(p,'/fixture/surfaces'),owner,{...s,id:'bad',actions:[{id:'fixture.not-registered',label:'Bad',mutates:true,inputSchema:{type:'object'}}]})).status,400);
    assert.equal((await x.req(projectPath(p,'/fixture/surfaces'),owner,{...s,id:'other',artifact:{id:'bad-url',kind:'preview',uri:'javascript:alert(1)',revision:0}})).status,400);
    assert.equal((await x.req(projectPath(p,'/fixture/bootstrap'),owner,{})).data.replayed,true);
  }finally{await x.close();}
});

test('server assigns event identity, prevents forged sources, replays ordered cursor pages',async()=>{
  const x=await open();
  try{
    const p=await x.project();
    const body={type:'user.feedback',payload:{note:'from a user'},clientEventId:'event-id'};
    const a=await x.req(projectPath(p,'/events'),owner,body);
    assert.equal(a.status,201);assert.equal(a.data.event.source,'user');assert.equal(a.data.event.seq,2);assert(a.data.event.timestamp);
    const b=await x.req(projectPath(p,'/events'),owner,body);assert.equal(b.status,200);assert.equal(b.data.event.id,a.data.event.id);assert.equal(b.data.replayed,true);
    assert.equal((await x.req(projectPath(p,'/events'),owner,{...body,payload:{note:'different'}})).status,409);
    assert.equal((await x.req(projectPath(p,'/events'),owner,{source:'agent',type:'user.feedback',payload:{}})).status,400);
    assert.equal((await x.req(projectPath(p,'/events'),owner,{type:'surface.updated',payload:{}})).status,400);
    assert.equal((await x.req(projectPath(p,'/events'),owner,{type:'user.feedback',payload:JSON.parse('{"__proto__":{"polluted":true}}')})).status,400);
    assert.equal(({} as any).polluted,undefined);
    assert.throws(()=>x.store.appendInternalEvent(p,'agent','agent.reasoning',{text:'redacted fixture placeholder'}),/private model reasoning/);
    const native=x.store.appendInternalEvent(p,'agent','agent.progress',{message:'Observed fixture step'});
    assert.equal(native.seq,3); assert.equal(native.source,'agent');
    const page1=await x.req(projectPath(p,'/events?after=0&limit=2'));
    assert.deepEqual(page1.data.events.map((e:Event)=>e.seq),[1,2]);assert.equal(page1.data.hasMore,true);
    const page2=await x.req(projectPath(p,'/events?after=2&limit=2'));
    assert.deepEqual(page2.data.events.map((e:Event)=>e.seq),[3]);assert.equal(page2.data.hasMore,false);
    assert.equal((await x.req(projectPath(p,'/events?after=4'))).status,409);
    assert.equal((await x.req(projectPath(p,'/events?after=-1'))).status,400);
    assert.equal((await x.req(projectPath(p,'/events?limit=501'))).status,400);
    assert.equal((await x.req(projectPath(p,'/events'),owner,{type:'user.note',payload:{}},{origin:'https://untrusted.invalid'})).status,403);
  }finally{await x.close();}
});

async function connect(base:string,projectId:string,after:number,token:string) {
  const ws=new WebSocket(base.replace('http:','ws:')+'/api/live?projectId='+projectId+'&after='+after,['merlin.v0','bearer.'+Buffer.from(token).toString('base64url')]);
  const values:Event[]=[];
  ws.on('message',data=>values.push(JSON.parse(data.toString()) as Event));
  await once(ws,'open');
  async function waitFor(count:number):Promise<Event[]>{
    const deadline=Date.now()+2500;
    while(values.length<count&&Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
    assert(values.length>=count,'Timed out waiting for websocket events');return [...values];
  }
  async function close(){if(ws.readyState===WebSocket.CLOSED)return;const c=once(ws,'close');ws.close();await c;}
  return {ws,waitFor,close};
}

test('real websocket reconnect replays committed events exactly in order and rejects another project',async()=>{
  const x=await open();
  let a:Awaited<ReturnType<typeof connect>>|undefined;
  let b:Awaited<ReturnType<typeof connect>>|undefined;
  try{
    const p=await x.project();await x.member(p,'viewer','viewer');
    a=await connect(x.base,p,0,viewer);assert.equal(a.ws.protocol,'merlin.v0');
    assert.deepEqual((await a.waitFor(2)).map(e=>e.seq),[1,2]);
    const e=await x.req(projectPath(p,'/events'),owner,{type:'user.note',payload:{text:'new'}});
    assert.equal(e.status,201);
    assert.equal((await a.waitFor(3)).at(-1)?.id,e.data.event.id);
    await a.close();a=undefined;
    await x.req(projectPath(p,'/events'),owner,{type:'user.note',payload:{text:'offline'}});
    b=await connect(x.base,p,3,viewer);
    assert.deepEqual((await b.waitFor(1)).map(e=>e.seq),[4]);
    await x.req(projectPath(p,'/events'),owner,{type:'user.note',payload:{text:'reconnected'}});
    assert.deepEqual((await b.waitFor(2)).map(e=>e.seq),[4,5]);
    const denied=new WebSocket(x.base.replace('http:','ws:')+'/api/live?projectId='+p,{headers:{authorization:'Bearer '+outsider}});
    const status=await new Promise<number>((resolve,reject)=>{denied.once('unexpected-response',(_req,res)=>{res.resume();denied.terminate();resolve(res.statusCode??0);});denied.once('error',()=>{});setTimeout(()=>reject(new Error('Unexpected websocket auth result')),1500).unref();});
    assert.equal(status,404);
  }finally{await a?.close();await b?.close();await x.close();}
});

test('authenticated SSE provides reconnectable committed event stream',async()=>{
  const x=await open();
  const ctrl=new AbortController();
  try{
    const p=await x.project();const e=await x.req(projectPath(p,'/events'),owner,{type:'user.note',payload:{text:'replay'}});
    const stream=await fetch(x.base+projectPath(p,'/stream'),{headers:{authorization:'Bearer '+owner,'last-event-id':'1'},signal:ctrl.signal});
    assert.equal(stream.status,200);
    const reader=stream.body!.getReader();
    const decoder=new TextDecoder();let body='';
    const next=await x.req(projectPath(p,'/events'),owner,{type:'user.note',payload:{text:'live'}});
    assert.equal(next.status,201);
    const deadline=Date.now()+2500;
    while(!body.includes('id: 3\n')&&Date.now()<deadline){
      const chunk=await Promise.race([reader.read(),new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error('SSE timeout')),2000).unref())]);
      if(chunk.done)break;
      body+=decoder.decode(chunk.value,{stream:true});
    }
    const data=body.split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)) as Event);
    assert.deepEqual(data.map(v=>v.seq),[2,3]);
    assert.deepEqual(data.map(v=>v.id),[e.data.event.id,next.data.event.id]);
    ctrl.abort();
    await reader.cancel().catch(()=>{});
  }finally{ctrl.abort();await x.close();}
});

test('durable restart retains role, surface, event receipt, approved requirement and cancel-request state',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'merlin-test-'));const path=join(dir,'core.sqlite');
  let x=await open(path);
  try{
    const p=await x.project();await x.member(p,'viewer','viewer');const s=await x.fixture(p);
    const req=action(p,s.id,0,7);const receipt=(await x.req(projectPath(p,'/actions'),owner,req)).data;
    const eventReq={type:'user.feedback',payload:{text:'keep count 7'},clientEventId:'note-7'};
    const e=(await x.req(projectPath(p,'/events'),owner,eventReq)).data.event;
    const requirement=(await x.req(projectPath(p,'/requirements'),owner,{title:'Preserve value',spec:{count:7},evidenceIds:[e.id]})).data.requirement;
    const approved=await x.req(projectPath(p,'/requirements/'+requirement.id+'/approve'),owner,{});
    assert.equal(approved.status,200);
    const session=(await x.req(projectPath(p,'/fixture/sessions'),owner,{adapter:'fixture:managed-agent',threadId:'fixture-thread'})).data.session;
    assert.equal(session.status,'queued');
    const running=(await x.req(projectPath(p,'/fixture/sessions/'+session.id+'/status'),owner,{expectedRevision:0,status:'running',turnId:'fixture-turn'})).data.session;
    assert.equal(running.turnId,'fixture-turn');
    const cancellation=(await x.req(projectPath(p,'/fixture/sessions/'+session.id+'/status'),owner,{expectedRevision:1,status:'cancel_requested'})).data.session;
    assert.equal(cancellation.status,'cancel_requested');
    const before=(await x.req(projectPath(p))).data.latestSeq;
    await x.close();x=await open(path);
    const view=(await x.req(projectPath(p),viewer)).data;
    assert.equal(view.latestSeq,before);assert.equal(view.role,'viewer');assert.equal(view.surfaces[0].state.count,7);
    assert.equal(view.requirements[0].status,'approved');assert.equal(view.sessions[0].status,'cancel_requested');assert.equal(view.sessions[0].threadId,'fixture-thread');
    assert.equal(view.sessions[0].turnId,'fixture-turn');
    const replay=(await x.req(projectPath(p,'/actions'),owner,req)).data;
    assert.equal(replay.replayed,true);assert.equal(replay.event.id,receipt.event.id);
    assert.equal((await x.req(projectPath(p,'/events'),owner,eventReq)).data.event.id,e.id);
    assert.equal((await x.req(projectPath(p))).data.latestSeq,before);
    assert.equal((await x.req(projectPath(p,'/fixture/sessions/'+session.id+'/status'),owner,{expectedRevision:1,status:'cancelled'})).status,409);
    const confirmed=(await x.req(projectPath(p,'/fixture/sessions/'+session.id+'/status'),owner,{expectedRevision:2,status:'cancelled'})).data.session;
    assert.equal(confirmed.status,'cancelled');
    assert.equal((await x.req(projectPath(p,'/fixture/sessions/'+session.id+'/status'),owner,{expectedRevision:3,status:'running'})).status,409);
  }finally{await x.close();await rm(dir,{recursive:true,force:true});}
});

test('external injected auth mode does not install fixture routes or handlers',async()=>{
  const store=new CoreStore(':memory:');
  const core=createCoreServer({store,auth:{mode:'external',authenticate:()=>({id:'test-subject',canCreateProject:true})}});
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
  const addr=core.server.address();assert(addr&&typeof addr!=='string');
  try{
    const p=store.createProject('Externally authenticated test','test-subject');
    const response=await fetch('http://127.0.0.1:'+addr.port+projectPath(p.id,'/fixture/bootstrap'),{method:'POST',body:'{}',headers:{'content-type':'application/json'}});
    assert.equal(response.status,404);assert.equal(core.registry.has('fixture.increment'),false);
  }finally{await core.stop();store.close();}
  const actions=new Map<string,RegisteredAction>([['fixture.fake',{mutates:false,handle:()=>({result:{}})}]]);
  const blocked=new CoreStore(':memory:');
  try {assert.throws(()=>createCoreServer({store:blocked,auth:{mode:'external',authenticate:()=>null},actions}),/Fixture handlers cannot/);}
  finally {blocked.close();}
});

test('visual feedback is scoped to the exact rendered revision, not a stale or foreign surface',async()=>{
  const x=await open();
  try{
    const p=await x.project();const q=await x.project();const s=await x.fixture(p);
    const selection={projectId:p,surfaceId:s.id,objectId:'counter-label',surfaceRevision:0,properties:{label:'Counter'}};
    const e=await x.req(projectPath(p,'/events'),owner,{type:'user.selection',payload:{selection},clientEventId:'selection-before'});
    assert.equal(e.status,201);
    assert.equal((await x.req(projectPath(q,'/events'),owner,{type:'user.selection',payload:{selection}})).status,400);
    assert.equal((await x.req(projectPath(p,'/events'),owner,{type:'user.feedback',payload:{text:'General feedback',selection:null}})).status,201);
    await x.req(projectPath(p,'/actions'),owner,action(p,s.id,0,1));
    const stale=await x.req(projectPath(p,'/events'),owner,{type:'user.feedback',payload:{text:'Old selection',selection}});
    assert.equal(stale.status,409);assert.equal(stale.data.error.code,'stale_selection');
    assert.equal((await x.req(projectPath(p,'/events'),owner,{type:'user.selection',payload:{selection},clientEventId:'selection-before'})).data.replayed,true);
    const fresh=await x.req(projectPath(p,'/events'),owner,{type:'user.feedback',payload:{text:'Exact revision',selection:{...selection,surfaceRevision:1}}});
    assert.equal(fresh.status,201);
    assert.equal((await x.req(projectPath(p,'/events'),owner,{type:'user.selection',payload:{selection:null}})).status,400);
    assert.throws(()=>x.store.appendInternalEvent(p,'agent','agent.progress',{nested:{accessToken:'synthetic-secret-placeholder'}}),/Credentials cannot be stored/);
  }finally{await x.close();}
});

test('standalone CLI requires authentication, serves real loopback HTTP, and shuts down',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'merlin-cli-'));
  const token='cli-local-only-'+randomUUID();
  const entry=fileURLToPath(new URL('../src/index.ts',import.meta.url));
  const child=spawn(process.execPath,['--experimental-strip-types',entry],{
    env:{...process.env,MERLIN_AUTH_MODE:'local-fixture',MERLIN_HOST:'127.0.0.1',MERLIN_PORT:'0',MERLIN_DB_PATH:join(dir,'state.sqlite'),MERLIN_OWNER_TOKEN:token},
    stdio:['ignore','pipe','pipe'],
  });
  let output='';
  let exit=once(child,'exit');
  try{
    const port=await new Promise<number>((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error('CLI did not start')),5000);
      const onData=(data:Buffer)=>{output+=data.toString();const m=/listening on 127\.0\.0\.1:(\d+)/.exec(output);if(m?.[1]){clearTimeout(timeout);resolve(Number(m[1]));}};
      child.stdout!.on('data',onData);
      child.once('exit',(code)=>{clearTimeout(timeout);reject(new Error('CLI exited before listen: '+code));});
      child.once('error',(err)=>{clearTimeout(timeout);reject(err);});
    });
    assert(!output.includes(token));
    assert.equal((await fetch('http://127.0.0.1:'+port+'/api/projects')).status,401);
    const created=await fetch('http://127.0.0.1:'+port+'/api/projects',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({title:'CLI fixture'})});
    assert.equal(created.status,201);
    assert.equal((await created.json() as any).project.title,'CLI fixture');
  }finally{
    child.kill('SIGTERM');const [code]=await exit;assert.equal(code,0);await rm(dir,{recursive:true,force:true});
  }
});
