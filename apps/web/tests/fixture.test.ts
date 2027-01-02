import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FixtureWorkspace } from '../src/fixture.ts';
import { ApiError, HttpWorkspace } from '../src/api.ts';
import type { ActionRequest } from '../src/types.ts';

const projectId='local-forme',surfaceId='forme-preview';
function action(id:string,revision:number,input:Record<string,unknown>,actionId='preview.set-style'):ActionRequest{
  return {id,projectId,surfaceId,expectedRevision:revision,actionId,input};
}

test('fixture begins with no agent activity and real revisioned style changes',async()=>{
  const client=new FixtureWorkspace();
  const before=await client.getProject(projectId);
  assert.equal(before.events.length,0);
  const applied=await client.applyAction(action('a',0,{objectId:'hero.cta',color:'#2955cc',radius:22}));
  assert.equal(applied.revision,1);
  assert.deepEqual((applied.state.styles as Record<string,unknown>)['hero.cta'],{color:'#2955cc',radius:22});
  const after=await client.getProject(projectId);
  assert.equal(after.events.length,1);
  assert.equal(after.events[0].source,'system');
  assert.equal(after.events[0].type,'surface.updated');
  assert.equal((after.events[0].payload.surface as {revision:number}).revision,1);
});

test('stale writes, unregistered actions, invalid colors and other-project access fail', async()=>{
  const client=new FixtureWorkspace();
  await client.applyAction(action('a',0,{objectId:'hero.cta',radius:20}));
  await assert.rejects(client.applyAction(action('b',0,{objectId:'hero.cta',radius:45})),(e:unknown)=>e instanceof ApiError&&e.status===409);
  await assert.rejects(client.applyAction(action('c',1,{},'shell.exec')),/not registered/);
  await assert.rejects(client.applyAction(action('d',1,{objectId:'hero.cta',color:'url(https://evil.invalid)'})),/hex color/);
  await assert.rejects(client.applyAction({...action('e',0,{}),projectId:'local-empty'}),/Surface not found/);
  assert.equal((await client.getProject(projectId)).surfaces[0].revision,1);
});

test('action request replay is idempotent within local fixture session',async()=>{
  const c=new FixtureWorkspace();
  const req=action('replay',0,{},'preview.add');
  const one=await c.applyAction(req); const two=await c.applyAction(req);
  assert.equal(one.state.count,1); assert.deepEqual(one,two);
  await assert.rejects(c.applyAction({...req,input:{different:true}}),/Action ID reused/);
  assert.equal((await c.getProject(projectId)).events.length,1);
});

test('recorded feedback stays explicit and approvable, not a fake compiled assertion',async()=>{
  const c=new FixtureWorkspace();
  const selection={projectId,surfaceId,objectId:'hero.cta',surfaceRevision:0,properties:{label:'Explore collection'}};
  const e=await c.appendEvent(projectId,'user.feedback',{text:'Keep the button rounded',selection});
  assert.deepEqual(e.payload.selection,selection);
  const requirement=await c.proposeRequirement(projectId,'Keep the button rounded',{kind:'uncompiled-feedback',direction:'Keep the button rounded',selection},[e.id]);
  assert.equal(requirement.status,'proposed');
  const approved=await c.approveRequirement(projectId,requirement.id);
  assert.equal(approved.status,'approved');
  assert.equal(approved.spec.kind,'uncompiled-feedback');
  await assert.rejects(c.proposeRequirement('local-empty','Wrong project',{},[e.id]),/evidence/);
});

test('fixture state persists through simulated reopen and project creation',async()=>{
  const memory=new Map<string,string>();
  const storage={getItem:(k:string)=>memory.get(k)||null,setItem:(k:string,v:string)=>{memory.set(k,v);}};
  const c=new FixtureWorkspace(storage);
  await c.applyAction(action('a',0,{objectId:'hero.cta',radius:33}));
  const p=await c.createProject('My test workspace');
  const r=new FixtureWorkspace(storage);
  assert.ok((await r.listProjects()).some(item=>item.id===p.id));
  assert.equal((await r.getProject(projectId)).surfaces[0].revision,1);
  assert.equal((await r.getProject(p.id)).events.length,0);
});

test('live adapter uses same-origin scoped JSON requests, not query-string bearer',async()=>{
  const calls: {path:string;init?:RequestInit}[]=[];
  const request=async(input:RequestInfo|URL,init?:RequestInit)=>{
    calls.push({path:String(input),init});
    return new Response(JSON.stringify({projects:[{id:'p',title:'P',revision:0}]}),{headers:{'content-type':'application/json'}});
  };
  const c=new HttpWorkspace('fixture-auth-token',request as typeof fetch);
  const list=await c.listProjects();
  assert.equal(list[0].id,'p');
  assert.equal(calls[0].path,'/api/projects');
  assert.equal(new Headers(calls[0].init?.headers).get('Authorization'),'Bearer fixture-auth-token');
  assert.equal(calls[0].init?.credentials,'same-origin');
  const bad=new HttpWorkspace('',async()=>new Response(JSON.stringify({error:{code:'stale_selection',message:'Select again'}}),{status:409,headers:{'content-type':'application/json'}}));
  await assert.rejects(bad.listProjects(),(e:unknown)=>e instanceof ApiError&&e.status===409&&e.code==='stale_selection');
});

test('local fixture denies reserved state forgery and mismatched or stale uncompiled evidence',async()=>{
  const c=new FixtureWorkspace();
  const initial=await c.getProject(projectId);
  const selected: Record<string,unknown>={projectId,surfaceId,objectId:'hero.cta',surfaceRevision:0,properties:{radius:7}};
  await assert.rejects(c.appendEvent(projectId,'user.direction',{surface:{...initial.surfaces[0],revision:999}}),error=>error instanceof ApiError&&error.code==='reserved_event_payload');
  const feedback=await c.appendEvent(projectId,'user.feedback',{text:'Keep shape',selection:selected});
  await assert.rejects(c.proposeRequirement(projectId,'Wrong object',{kind:'uncompiled-feedback',direction:'Keep shape',selection:{...selected,objectId:'hero.card'}},[feedback.id]),error=>error instanceof ApiError&&error.status===400);
  const spec={kind:'uncompiled-feedback',direction:'Keep shape',selection:selected};
  const exact=await c.proposeRequirement(projectId,'Keep shape',spec,[feedback.id]);
  await c.applyAction(action('advance',0,{objectId:'hero.cta',radius:9}));
  await assert.rejects(c.proposeRequirement(projectId,'Stale',spec,[feedback.id]),error=>error instanceof ApiError&&error.status===409);
  const approved=await c.approveRequirement(projectId,exact.id);
  assert.equal(approved.status,'approved');
  assert.deepEqual(approved.spec,spec);
});

test('public workspace starts with the real OpenChess surface, excludes Forme and preserves visitor-created workspaces',async()=>{
  const values=new Map<string,string>();
  const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
  const classic=new FixtureWorkspace(storage);
  assert.ok((await classic.listProjects()).some(p=>p.id==='local-forme'));
  const live=new FixtureWorkspace(storage,true);
  assert.deepEqual((await live.listProjects()).map(p=>p.id),['public-openchess','public-empty']);
  const project=await live.getProject('public-openchess');
  assert.equal(project.surfaces[0].id,'openchess-public-website');
  assert.equal(project.surfaces[0].actions.length,0);
  const created=await live.createProject('My workspace');
  assert.ok((await new FixtureWorkspace(storage,true).listProjects()).some(p=>p.id===created.id));
  assert.ok((await new FixtureWorkspace(storage).listProjects()).some(p=>p.id==='local-forme'));
});
