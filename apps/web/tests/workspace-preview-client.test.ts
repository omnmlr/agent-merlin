import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {WorkspacePreviewClient,publicationCandidate,parseCanonicalWorkspacePreview,parsePublicationReceipt,
  parsePreviewCapabilities,currentWorkspacePreview} from '../src/preview-client.ts';
import type {WorkspaceSnapshot,Surface} from '../src/types.ts';
import type {Agent} from '../src/managed.ts';
import {openPreviewCoreFixture} from './fixtures/workspace-preview-core.mjs';

test('actual Core fixture publication: fresh candidate, exact cookie/HEAD, immutable historical bytes and restart',async(t)=>{
  const f=await openPreviewCoreFixture('http://127.0.0.1:4711');
  t.after(()=>f.close());
  const calls:{path:string;method:string;authorization:boolean}[]=[];
  const transport=f.transport();
  const logging:typeof fetch=async(input,init)=>{
    calls.push({path:String(input),method:init?.method??'GET',authorization:new Headers(init?.headers).has('Authorization')});
    return transport(input,init);
  };
  const client=new WorkspacePreviewClient(f.token,logging);
  const cap=await client.capabilities(f.project.id);
  assert.deepEqual(cap,{enabled:true,publishEnabled:true,mode:'fixture'});
  assert.equal(publicationCandidate(await f.api.getProject(f.project.id),f.session,cap).candidate,null);
  const first=await f.completed();
  const chosen=publicationCandidate(first.snapshot,first.agent,cap).candidate;
  assert(chosen);assert.equal(chosen.expectedRevision,null);assert.equal(chosen.turnId,first.agent.lastTurnId);
  const body=await f.actualHtml();
  const receipt=await client.publish(chosen,randomUUID());
  assert.equal(receipt.surface.revision,0);
  const current=await f.api.getProject(f.project.id),pin=currentWorkspacePreview(current);
  assert(pin);assert.equal(pin.uri,receipt.surface.artifact?.uri);
  assert.equal(publicationCandidate(current,first.agent,cap).candidate,null);
  const prepared=await client.openCurrentFrame(pin.surface,f.project.id);
  assert.equal(prepared.uri,pin.uri);assert.ok(prepared.expiresAt&&prepared.expiresAt>Date.now());
  const cookieRead=await transport(prepared.uri);assert.equal(cookieRead.status,200);assert.equal(await cookieRead.text(),body);
  assert.ok(calls.some(c=>c.path===pin.uri&&c.method==='HEAD'&&!c.authorization));
  assert.ok(calls.some(c=>c.path.endsWith('/previews/session')&&c.method==='POST'&&c.authorization));
  assert.ok(calls.every(c=>!c.path.includes(f.token)));
  const viewer=new WorkspacePreviewClient(f.viewerToken,f.transport(new Map()));
  await assert.rejects(()=>viewer.openCurrentFrame(pin.surface,f.project.id),{status:403});
  await assert.rejects(()=>viewer.capabilities(f.project.id),{status:403});
  // Wrong project, unknown pin and stale publish request fail before a new POST.
  await assert.rejects(()=>client.openCurrentFrame(pin.surface,f.other.id),{status:502});
  const publishCount=()=>calls.filter(c=>c.path.endsWith('/previews/publish')).length;
  const count=publishCount();
  await assert.rejects(()=>client.publish(chosen,randomUUID()),{status:409});assert.equal(publishCount(),count);
  const second=await f.completed('build second synthetic preview');
  const next=publicationCandidate(second.snapshot,second.agent,cap).candidate;
  assert(next);assert.equal(next.expectedRevision,0);
  const latest=await client.publish(next,randomUUID());assert.equal(latest.surface.revision,1);
  const latestBody=await f.actualHtml();assert.notEqual(latestBody,body);
  // Old receipt/pin is never accepted as current UI state.
  await assert.rejects(()=>client.openCurrentFrame(pin.surface,f.project.id),{status:409});
  const newAccess=await client.openCurrentFrame(latest.surface,f.project.id);
  assert.equal(await (await transport(newAccess.uri)).text(),latestBody);
  assert.equal(await (await transport(prepared.uri)).text(),body);
  await f.restart();
  // Existing ticket expired on server restart. New ticket issued for current exact pin.
  assert.equal((await transport(newAccess.uri)).status,403);
  const restored=currentWorkspacePreview(await f.api.getProject(f.project.id));assert(restored);
  assert.equal(restored.pin.revision,1);
  const reaccess=await client.openCurrentFrame(restored.surface,f.project.id);
  assert.equal(await (await transport(reaccess.uri)).text(),latestBody);
  const old=await fetch(f.base+prepared.uri,{headers:{Authorization:'Bearer '+f.token}});assert.equal(old.status,200);assert.equal(await old.text(),body);
});

test('candidate derives exact evidence and refuses wrong project, cancellation, ambiguity and stale lineage',async(t)=>{
  const f=await openPreviewCoreFixture('http://127.0.0.1:4711');t.after(()=>f.close());
  const cap=await new WorkspacePreviewClient(f.token,f.transport()).capabilities(f.project.id);
  const {snapshot,agent}=await f.completed();
  assert(publicationCandidate(snapshot,agent,cap).candidate);
  const blocked=(s:WorkspaceSnapshot,a:Agent|null)=>assert.equal(publicationCandidate(s,a,cap).candidate,null);
  blocked({...snapshot,role:'viewer'},agent);blocked(snapshot,{...agent,projectId:f.other.id});
  blocked(snapshot,{...agent,connection:'detached'});blocked(snapshot,{...agent,phase:'cancel-requested'});
  blocked(snapshot,{...agent,mode:'live'});blocked(snapshot,{...agent,queue:[{id:'queued',status:'queued'}]});
  blocked({...snapshot,events:snapshot.events.filter(e=>e.type!=='agent.item.completed')},agent);
  const finished=snapshot.events.find(e=>e.type==='agent.turn.completed')!;
  blocked({...snapshot,events:[...snapshot.events,{...finished,id:'test-cancel',seq:finished.seq!+1,type:'agent.turn.cancelRequested'}]},agent);
  blocked({...snapshot,events:[...snapshot.events,{...finished,id:'test-duplicate',seq:finished.seq!+1}]},agent);
});

test('strict canonical route/receipt rejects forged digest, URI, revision or event and malformed capabilities',async(t)=>{
  const f=await openPreviewCoreFixture('http://127.0.0.1:4711');t.after(()=>f.close());
  const c=new WorkspacePreviewClient(f.token,f.transport()),cap=await c.capabilities(f.project.id),ready=await f.completed();
  const candidate=publicationCandidate(ready.snapshot,ready.agent,cap).candidate;assert(candidate);
  const receipt=await c.publish(candidate,randomUUID()),surface=receipt.surface;
  assert.equal(parseCanonicalWorkspacePreview(surface,f.project.id).pin.sha256,receipt.pin.sha256);
  const forge=(fields:Partial<Surface>)=>assert.throws(()=>parseCanonicalWorkspacePreview({...surface,...fields},f.project.id));
  forge({projectId:f.other.id});forge({revision:99});
  forge({artifact:{...surface.artifact!,uri:'https://external.invalid/preview.html'}});
  forge({artifact:{...surface.artifact!,uri:surface.artifact!.uri+'?token=fixture'}});
  forge({artifact:{...surface.artifact!,uri:surface.artifact!.uri.replace('/preview.html','/other.html')}});
  forge({state:{...surface.state,scriptMode:'trusted-fixture'}});
  forge({state:{...surface.state,lineage:{...(surface.state.lineage as object),htmlSha256:surface.artifact!.sha256}}});
  assert.throws(()=>parsePublicationReceipt({...receipt,pin:{...receipt.pin,sha256:'0'.repeat(64)}},candidate,201));
  assert.throws(()=>parsePublicationReceipt({...receipt,event:{...receipt.event,source:'user'}},candidate,201));
  assert.throws(()=>parsePublicationReceipt({...receipt,replayed:true},candidate,201));
  assert.throws(()=>parsePreviewCapabilities({enabled:true,publishEnabled:true,mode:'serve-only'}));
  assert.throws(()=>parsePreviewCapabilities({enabled:false,publishEnabled:false,mode:'fixture'}));
});

test('an actual newer running or interrupted fixture turn invalidates the prior completion before Publish POST',async(t)=>{
  const f=await openPreviewCoreFixture('http://127.0.0.1:4711');t.after(()=>f.close());
  const transport=f.transport();
  let publications=0;
  const client=new WorkspacePreviewClient(f.token,async(input,init)=>{
    if(String(input).endsWith('/previews/publish'))publications++;
    return transport(input,init);
  });
  const cap=await client.capabilities(f.project.id),old=await f.completed();
  const candidate=publicationCandidate(old.snapshot,old.agent,cap).candidate;assert(candidate);
  const held=await f.api.controlAgent(old.agent,'submit',randomUUID(),{prompt:'hold',selection:null});
  const active=held.submission?.turnId;assert(active);
  await assert.rejects(()=>client.publish(candidate,randomUUID()),{status:409});
  assert.equal(publications,0);
  const running=await f.api.getAgent(f.project.id,f.session.sessionId);
  assert.equal(publicationCandidate(await f.api.getProject(f.project.id),running,cap).candidate,null);
  await f.api.controlAgent(running,'interrupt',randomUUID(),{expectedTurnId:active});
  const end=Date.now()+3500;let interrupted;
  do{
    interrupted=await f.api.getAgent(f.project.id,f.session.sessionId);
    if(Date.now()>end)throw Error('Timed out waiting for real interruption');
    if(interrupted.phase!=='interrupted')await new Promise(r=>setTimeout(r,15));
  }while(interrupted.phase!=='interrupted');
  assert.equal(publicationCandidate(await f.api.getProject(f.project.id),interrupted,cap).candidate,null);
  assert.equal(publications,0);
});
