import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEventStream, parseSurface, ProtocolError } from '@merlin/protocol';
import { runRegression, handleMessage, expectedMessage, freshState } from '@merlin/demo-message-service';
import { FileSessionStore } from '@agent-merlin/agent-adapters';
import { openFixtureCodex } from '@agent-merlin/agent-adapters/testing';
import { ApiError, HttpWorkspace } from '../apps/web/src/api.ts';
import type { WorkspaceEvent, LinkStatus } from '../apps/web/src/types.ts';
import { newDemoTokens, openLocalDemo } from '../scripts/local-demo.ts';

// Tests exercise real local network, actual synthetic service reducer and Core
// persistence. They do NOT run a live model or a sponsor connector.
async function until(predicate:()=>boolean,limit=3500):Promise<void>{
  const expires=Date.now()+limit;
  while(!predicate()){if(Date.now()>=expires)throw new Error('Timed out waiting for a committed fixture event');await new Promise(r=>setTimeout(r,10));}
}
const rejected=(status:number,code?:string)=>(error:unknown)=>error instanceof ApiError&&error.status===status&&(code===undefined||error.code===code);

test('HttpWorkspace → actual Core → shared message service, authenticated SSE, real observations and regression',async t=>{
  const demo=await openLocalDemo();t.after(()=>demo.close());
  const client=demo.client();
  const project=await client.createProject('Synthetic integration fixture');
  assert.equal((await demo.request('/api/projects',undefined)).status,401);
  const boot=await demo.bootstrap(project.id);assert.equal(boot.status,201);
  assert.equal((await demo.bootstrap(project.id)).status,200);
  let surface=parseSurface(boot.body.surface);
  assert.equal(surface.state.mode,'synthetic_fixture');
  assert.equal(surface.state.fixture,true);
  const snapshot=await client.getProject(project.id);
  assert.deepEqual(snapshot.surfaces[0],surface);
  const received:WorkspaceEvent[]=[];let link:LinkStatus='connecting';
  const unsubscribe=client.subscribe(project.id,snapshot.latestSeq!,event=>received.push(event),status=>{link=status;});
  try {
    await until(()=>link==='live');
    let actual=freshState(),reference=freshState();
    for(const command of ['RESERVE CAMERA','CANCEL','STATUS','RESERVE LIGHTING']){
      const req={id:randomUUID(),projectId:project.id,surfaceId:surface.id,actionId:'fixture.send-message',expectedRevision:surface.revision,input:{message:command}};
      const changed=await client.applyAction(req);assert.ok(changed);
      const actualNext=handleMessage(actual,command), expectedNext=expectedMessage(reference,command);
      const last=(changed.state.turns as Array<{actual:unknown;expected:unknown;pass:boolean;mismatches:string[]}>).at(-1)!;
      assert.deepEqual(last.actual,actualNext);
      assert.deepEqual(last.expected,expectedNext);
      assert.equal(last.pass,actualNext.reservation===expectedNext.reservation&&actualNext.reply===expectedNext.reply);
      assert.equal(changed.revision,surface.revision+1);
      actual={reservation:actualNext.reservation};reference={reservation:expectedNext.reservation};
      surface=parseSurface(changed);
      // Same request identity replays rather than submitting another message.
      assert.deepEqual(await client.applyAction(req),surface);
      await until(()=>received.some(event=>event.type==='surface.updated'&&(event.payload.surface as {revision:number}).revision===surface.revision));
    }
    const stale={id:randomUUID(),projectId:project.id,surfaceId:surface.id,actionId:'fixture.send-message',expectedRevision:surface.revision-1,input:{message:'STATUS'}};
    await assert.rejects(client.applyAction(stale),rejected(409,'stale_revision'));
    const checks=await client.applyAction({id:randomUUID(),projectId:project.id,surfaceId:surface.id,actionId:'fixture.run-regression',expectedRevision:surface.revision,input:{}});
    assert.ok(checks);assert.deepEqual(checks.state.report,runRegression());
    surface=parseSurface(checks);
    await until(()=>received.some(event=>event.type==='surface.updated'&&(event.payload.surface as {revision:number}).revision===surface.revision));
    const all=await client.eventsSince(project.id,0);
    assert.equal(parseEventStream(all,project.id,0).at(-1)?.seq,(await client.getProject(project.id)).latestSeq);
    assert.equal(received.filter(event=>event.type==='surface.updated').length,5);
    assert.deepEqual(received.map(event=>event.seq),received.map((_,i)=>snapshot.latestSeq!+i+1));
  } finally { unsubscribe(); }
});

test('fixture scope, protected approval and stale visual correction through HTTP adapter',async t=>{
  const demo=await openLocalDemo();t.after(()=>demo.close());
  const owner=demo.client(),collaborator=demo.client(demo.tokens.collaborator),viewer=demo.client(demo.tokens.viewer),outsider=demo.client(demo.tokens.outsider);
  const p=await owner.createProject('Role guarded synthetic workspace');
  assert.equal((await demo.bootstrap(p.id)).status,201);
  assert.equal((await demo.addMember(p.id,'fixture-collaborator','collaborator')).status,200);
  assert.equal((await demo.addMember(p.id,'fixture-viewer','viewer')).status,200);
  await assert.rejects(outsider.getProject(p.id),rejected(404));
  const surface=(await viewer.getProject(p.id)).surfaces[0]!;
  await assert.rejects(viewer.applyAction({id:'viewer-mutation',projectId:p.id,surfaceId:surface.id,actionId:'fixture.reset',expectedRevision:surface.revision,input:{}}),rejected(403));
  const rejectedRegistration=await demo.request('/api/projects/'+p.id+'/fixture/surfaces',demo.tokens.owner,{...surface,id:'tampered-fixture'});
  assert.equal(rejectedRegistration.status,400);assert.equal((rejectedRegistration.body.error as {code:string}).code,'fixture_only');
  const selection={projectId:p.id,surfaceId:surface.id,objectId:'reservation-state',surfaceRevision:surface.revision,properties:{expected:null}};
  const event=await collaborator.appendEvent(p.id,'user.feedback',{text:'Cancellation should release equipment.',selection});
  const req=await collaborator.proposeRequirement(p.id,'Release equipment on cancellation',{kind:'uncompiled-feedback',selection,direction:'Cancellation should release equipment.'},[event.id]);
  await assert.rejects(collaborator.approveRequirement(p.id,req.id),rejected(403));
  const approved=await owner.approveRequirement(p.id,req.id);
  assert.equal(approved.status,'approved');
  assert.equal(approved.spec.kind,'uncompiled-feedback'); // not executable evidence yet
  await owner.applyAction({id:'owner-reset',projectId:p.id,surfaceId:surface.id,actionId:'fixture.reset',expectedRevision:surface.revision,input:{}});
  await assert.rejects(collaborator.appendEvent(p.id,'user.feedback',{text:'stale',selection}),rejected(409,'stale_selection'));
  const next=(await owner.getProject(p.id)).surfaces[0]!;
  await assert.rejects(collaborator.appendEvent(p.id,'user.feedback',{text:'scope mismatch',selection:{...selection,projectId:'another-project',surfaceRevision:next.revision}}),rejected(400,'scope_mismatch'));
});

test('SQLite restart retains shared service state, idempotent receipts and approved uncompiled feedback',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'merlin-integration-restart-'));
  const dbPath=join(dir,'workspace.sqlite'), tokens=newDemoTokens();
  let demo=await openLocalDemo(dbPath,tokens);
  t.after(async()=>{await demo.close();await rm(dir,{recursive:true,force:true});});
  let owner=demo.client();
  const project=await owner.createProject('Persistent synthetic fixture');
  await demo.bootstrap(project.id);
  const before=(await owner.getProject(project.id)).surfaces[0]!;
  const action={id:'restart-receipt',projectId:project.id,surfaceId:before.id,actionId:'fixture.send-message',expectedRevision:before.revision,input:{message:'RESERVE CAMERA'}};
  const applied=await owner.applyAction(action);assert.ok(applied);
  const evidence=await owner.appendEvent(project.id,'user.feedback',{text:'Preserve the visible reservation',selection:{projectId:project.id,surfaceId:before.id,objectId:'reservation-state',surfaceRevision:applied.revision,properties:{actual:'camera'}}});
  const proposed=await owner.proposeRequirement(project.id,'Preserve reservation',{kind:'uncompiled-feedback',direction:evidence.payload.text,selection:evidence.payload.selection},[evidence.id]);
  await owner.approveRequirement(project.id,proposed.id);
  const old=await owner.getProject(project.id);
  await demo.close();demo=await openLocalDemo(dbPath,tokens);owner=demo.client();
  const recovered=await owner.getProject(project.id);
  assert.deepEqual(recovered.surfaces,old.surfaces);
  assert.deepEqual(recovered.requirements,old.requirements);
  assert.equal(recovered.latestSeq,old.latestSeq);
  assert.deepEqual(await owner.applyAction(action),applied);
  assert.equal((await owner.getProject(project.id)).latestSeq,old.latestSeq);
  assert.equal((await owner.eventsSince(project.id,0)).length,old.latestSeq);
});

test('explicit synthetic app-server subprocess publishes only fixture events into Core and browser adapter',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'merlin-integration-agent-fixture-'));
  const demo=await openLocalDemo();
  const client=demo.client(), p=await client.createProject('Synthetic app-server event bridge');
  const workspaceRoot=join(dir,'project');await mkdir(workspaceRoot);
  const fixture=fileURLToPath(new URL('../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url));
  const opened=await openFixtureCodex({
    fixture:true,command:process.execPath,args:[fixture],projectId:p.id,workerId:'synthetic-worker',workspaceRoot,
    store:new FileSessionStore(join(dir,'sessions')),fixtureEnv:{FIXTURE_STATE_PATH:join(dir,'state.json'),FIXTURE_TRACE_PATH:join(dir,'trace.jsonl'),FIXTURE_FLAGS:''},
    requestTimeoutMs:1200,authorizeApproval:()=>false,
    onEvent:event=>{assert.equal(event.payload.mode,'fixture');demo.store.appendInternalEvent(event.projectId,event.source,event.type,event.payload);},
  });
  if(opened.status!=='available'){await demo.close();await rm(dir,{recursive:true,force:true});throw new Error('Explicit synthetic app-server unavailable');}
  const adapter=opened.adapter;
  t.after(async()=>{await adapter.close();await demo.close();await rm(dir,{recursive:true,force:true});});
  assert.equal(opened.mode,'fixture');
  const submitted=await adapter.submit('build preview');
  assert.equal(submitted.disposition,'started');
  await until(()=>adapter.snapshot().phase==='completed');
  let seen:WorkspaceEvent[]=[];
  for(let j=0;j<50;j++){seen=await client.eventsSince(p.id,0);if(seen.some(e=>e.type==='agent.turn.completed'))break;await new Promise(r=>setTimeout(r,10));}
  assert.ok(seen.some(e=>e.type==='agent.turn.completed'));
  assert.ok(seen.some(e=>e.type==='agent.item.completed'&&e.payload.itemType==='fileChange'));
  assert.ok(seen.filter(e=>e.type.startsWith('agent.')).every(e=>e.payload.mode==='fixture'));
  assert.equal(adapter.snapshot().providerVerified,false);
  assert.match(await readFile(join(workspaceRoot,'preview.html'),'utf8'),/Fixture only/);
  assert.doesNotMatch(JSON.stringify(seen),/PRIVATE_|FOREIGN_|escape\.txt/);
});

test('browser HTTP boundary rejects malformed or cross-workspace shared protocol data',async()=>{
  const mock=(datum:unknown)=>new HttpWorkspace('',async()=>new Response(JSON.stringify(datum),{headers:{'content-type':'application/json'}}));
  await assert.rejects(mock({project:{id:'p',title:'P',revision:0},surfaces:[{id:'s',projectId:'other',kind:'preview',title:'S',revision:0,state:{},actions:[]}],events:[],requirements:[]}).getProject('p'),rejected(502,'scope_mismatch'));
  await assert.rejects(mock({projects:[{id:'p',title:'P',revision:-1}]}).listProjects(),rejected(502,'protocol_invalid'));
  const eve=(seq:number)=>({id:'e'+seq,projectId:'p',source:'system',timestamp:'2026-12-27T00:00:00.000Z',type:'surface.updated',payload:{},seq});
  await assert.rejects(mock({events:[eve(3)]}).eventsSince('p',1),rejected(502,'event_order'));
});

test('collaborator cannot forge canonical state through user events or attach unrelated visual feedback',async t=>{
  const demo=await openLocalDemo();t.after(()=>demo.close());
  const owner=demo.client(),collaborator=demo.client(demo.tokens.collaborator);
  const p=await owner.createProject('Hostile synthetic workspace');
  await demo.bootstrap(p.id);
  assert.equal((await demo.addMember(p.id,'fixture-collaborator','collaborator')).status,200);
  const initial=await owner.getProject(p.id),surface=initial.surfaces[0]!;
  const fakeSurface={...surface,revision:999,title:'Forged surface',state:{actualReservation:'forged'}};
  const fakeRequirement={id:'forged',projectId:p.id,title:'Forged approved requirement',status:'approved',spec:{},evidenceIds:['forged']};
  await assert.rejects(collaborator.appendEvent(p.id,'user.direction',{text:'fake surface',surface:fakeSurface}),rejected(400,'reserved_event_payload'));
  await assert.rejects(collaborator.appendEvent(p.id,'user.direction',{text:'fake approval',requirement:fakeRequirement}),rejected(400,'reserved_event_payload'));
  assert.throws(()=>demo.store.appendInternalEvent(p.id,'system','surface.updated',{surface:fakeSurface}),/authoritative Core mutation/);
  assert.throws(()=>demo.store.appendInternalEvent(p.id,'agent','requirement.approved',{requirement:fakeRequirement}),/authoritative Core mutation/);
  assert.deepEqual(await owner.getProject(p.id),initial);

  const selection={projectId:p.id,surfaceId:surface.id,objectId:'case-a',surfaceRevision:surface.revision,properties:{radius:7}};
  const correction='Exact recorded correction';
  const feedback=await collaborator.appendEvent(p.id,'user.feedback',{text:correction,selection});
  const other=await collaborator.appendEvent(p.id,'user.selection',{selection});
  const correct={kind:'uncompiled-feedback',direction:correction,selection};
  for(const spec of [
    {...correct,direction:'Different words'},
    {...correct,selection:{...selection,objectId:'case-b'}},
    {...correct,selection:{...selection,properties:{radius:999}}},
    {kind:'uncompiled-feedback'},
  ]) await assert.rejects(collaborator.proposeRequirement(p.id,'Invalid',spec,[feedback.id]),rejected(400,'protocol_invalid'));
  await assert.rejects(collaborator.proposeRequirement(p.id,'Wrong evidence',correct,[other.id]),rejected(400,'protocol_invalid'));
  await assert.rejects(collaborator.proposeRequirement(p.id,'Ambiguous evidence',correct,[feedback.id,other.id]),rejected(400,'invalid_evidence'));
  assert.deepEqual((await owner.getProject(p.id)).requirements,[]);
  const accepted=await collaborator.proposeRequirement(p.id,'Preserve exactly',correct,[feedback.id]);
  assert.equal(accepted.status,'proposed');
  const advanced=await owner.applyAction({id:'advance-after-feedback',projectId:p.id,surfaceId:surface.id,actionId:'fixture.reset',expectedRevision:surface.revision,input:{}});
  assert.ok(advanced);
  await assert.rejects(collaborator.proposeRequirement(p.id,'Stale evidence',correct,[feedback.id]),rejected(409,'stale_selection'));
  const historical=await owner.approveRequirement(p.id,accepted.id);
  assert.equal(historical.status,'approved');
  assert.deepEqual(historical.spec,correct);
  assert.deepEqual(historical.evidenceIds,[feedback.id]);
  assert.deepEqual((await owner.getProject(p.id)).requirements,[historical]);
});
