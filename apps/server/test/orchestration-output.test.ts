import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createHash } from 'node:crypto';
import { rmSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configuration,directories,lab,selected } from './orchestration-lab.ts';
import { createCoreServer } from '../src/server.ts';
import { CoreStore } from '../src/store.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';

const html='<!doctype html><title>Synthetic preview</title><button>Fixture only</button>';
const sha=createHash('sha256').update(html).digest('hex');
const web={kind:'start' as const,capability:'website' as const};
const publish='/previews/publish';

async function baseline(t:TestContext,allow=sha){
  const x=await lab(t,{html:[allow]});
  const proposal=await x.req('/orchestration/interpret',{channel:'text',final:true,text:'Check the website.'});
  assert.equal(proposal.body.suggestion.kind,'proposal');
  assert.deepEqual(proposal.body.status.tasks,[]);
  await x.order('site',proposal.body.suggestion.direction);
  const s=await x.until(s=>s.tasks[0]?.reason==='awaiting_publication');
  assert.equal(s.outputPolicy,'manual');
  assert.deepEqual(s.outputReservations,[]);
  const observed=selected(s,'site');
  const body={requestId:'publish-0',sessionId:observed.sessionId,expectedTurnId:observed.turnId,expectedRevision:null};
  return {x,observed,body};
}
test('each task publication binds observed output, actual bytes and exact owner acceptance',async t=>{
  const {x,body,observed}=await baseline(t);
  assert.equal((await x.req(publish,body,x.readToken)).code,403);
  const r=await x.req(publish,body);
  assert.equal(r.code,201,JSON.stringify(r));
  const s=await x.status();
  assert.equal(s.refreshRequired,false);
  assert.equal(s.tasks[0]?.status,'reviewing');
  assert.equal(s.tasks[0]?.artifact?.current,true);
  assert.equal(s.artifacts[0]?.requestId,s.tasks[0]!.admissionId);
  assert.equal(s.artifacts[0]?.publicationEventId,r.body.event.id);
  assert.equal(s.artifacts[0]?.fileEventId,r.body.surface.state.lineage.fileEventId);
  assert.equal(s.artifacts[0]?.htmlSha256,sha);
  assert.equal(s.artifacts[0]?.bytes,Buffer.byteLength(html));
  assert.equal(s.artifacts[0]?.artifact.sha256,r.body.pin.sha256);
  assert.notEqual(sha,r.body.pin.sha256);
  assert.equal((await x.req(publish,body)).code,200);
  assert.equal((await x.req(publish,{...body,requestId:'again'})).code,409);
  await x.order('accept-site',{kind:'accept',observed,publicationEventId:r.body.event.id});
  const accepted=await x.status();
  assert.equal(accepted.tasks[0]?.status,'completed');
  assert.equal(accepted.tasks[0]?.evidence,null);
  await x.order('new',web);
  await x.until(s=>s.tasks[1]?.reason==='awaiting_publication');
  const second=selected(await x.status(),'new');
  const next=await x.req(publish,{requestId:'next',sessionId:second.sessionId,expectedTurnId:second.turnId,expectedRevision:0});
  assert.equal(next.code,201);
  const changed=await x.status();
  assert.deepEqual(changed.artifacts.map(a=>a.current),[false,true]);
  assert.equal(changed.tasks[0]?.acceptedBy,'accept-site');
  await x.restart();
  assert.deepEqual((await x.status()).artifacts,changed.artifacts);
});

test('unknown or changed output cannot publish and explicit discard releases the writer',async t=>{
  const {x,body,observed}=await baseline(t,'e'.repeat(64));
  const refused=await x.req(publish,body);
  assert.equal(refused.body.error.code,'publication_not_authorized');
  await x.order('new',web);
  assert.equal((await x.status()).tasks[1]?.status,'queued');
  writeFileSync(join(x.root,'studio','preview.html'),'changed after terminal receipt');
  assert.equal((await x.req(publish,body)).body.error.code,'preview_output_changed');
  await x.order('discard',{kind:'discard',observed});
  const next=await x.until(s=>s.tasks[1]?.reason==='awaiting_publication');
  assert.equal(next.tasks[0]?.status,'failed');
  assert.equal(next.tasks[0]?.reason,'output_declined');
  assert.deepEqual(next.artifacts,[]);
  assert.equal(x.count('studio','turn/start'),2);
});

test('revocation immediately denies an unexpired asset ticket and subsequent capture, replay and restart',async t=>{
  const {x,body}=await baseline(t);
  const r=await x.req(publish,body);
  assert.equal(r.code,201);
  const {revision,sha256}=r.body.pin;
  const ticket=await fetch(x.base+x.prefix+'/previews/session',{method:'POST',
    headers:{authorization:'Bearer '+x.token,'content-type':'application/json'},body:JSON.stringify({revision,sha256})});
  assert.equal(ticket.status,200);
  const cookie=ticket.headers.get('set-cookie')!.split(';')[0]!;
  const read=async()=>fetch(x.base+r.body.surface.artifact.uri,{headers:{cookie}});
  const served=await read();
  assert.equal(served.status,200);
  assert.equal(await served.text(),html);
  const decision={requestId:'revoke',expectedProjectRevision:(await x.status()).projectRevision,
    revision,manifestSha256:sha256,publicationEventId:r.body.event.id};
  const path='/orchestration/revoke';
  assert.equal((await x.req(path,{...decision,manifestSha256:'c'.repeat(64)})).code,404);
  assert.equal((await x.req(path,decision,x.readToken)).code,403);
  assert.equal((await x.req(path,decision)).code,200);
  assert.equal((await x.req(path,decision)).body.replayed,true);
  assert.equal((await read()).ok,false);
  assert.equal((await x.req(publish,body)).body.error.code,'publication_revoked');
  assert.throws(()=>x.store.currentIntentPreview(x.projectId,'test-owner',revision,sha256),/unavailable/);
  await x.restart();
  const revoked=await x.status();
  assert.equal(revoked.artifacts[0]?.revoked,true);
  assert.equal(revoked.artifacts[0]?.current,false);
  assert.equal(revoked.tasks[0]?.status,'blocked');
  assert.equal((await x.req('/previews/session',{revision,sha256})).code,404);
});

test('installation binds opt-in to one reviewed fixture publisher before the first owner order',async()=>{
  const root=directories(),store=new CoreStore(join(root,'core','project.sqlite'));
  const owner='fixture-owner',id=store.createProject('Isolated',owner).id;
  const auth=createFixtureAuthenticator([{id:owner,token:'disposable-test-owner'}]);
  try{
    const invalid=configuration(root,id,owner);
    invalid.orchestration.reviewedOutputs='publish-and-verify';
    assert.throws(()=>createCoreServer({store,auth,...invalid}),/reviewed_fixture_publisher_required/);
    const config=configuration(root,id,owner,[sha]);
    const original=createCoreServer({store,auth,...config});
    await original.stop();
    config.orchestration.reviewedOutputs='publish-and-verify';
    assert.throws(()=>createCoreServer({store,auth,...config}),/scheduler_binding_changed/);
  } finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('unapproved bytes consume only one automatic attempt and never gain a surface',async t=>{
  const x=await lab(t,{html:['a'.repeat(64)],reviewedOutputs:'publish-and-verify'});
  let attempts=0;
  const check=x.store.orchestration.authorizePublication.bind(x.store.orchestration);
  x.store.orchestration.authorizePublication=(...args)=>{attempts++;return check(...args);};
  await x.order('website',web);
  const waiting=await x.until(s=>s.outputReservations.length===1&&attempts===1);
  assert.deepEqual(waiting.artifacts,[]);
  assert.equal(waiting.tasks[0]?.reason,'awaiting_publication');
  const observed=selected(waiting,'website');
  await x.order('audit',{kind:'start',capability:'audit',workerId:'inspector'});
  await x.until(s=>s.tasks[1]?.status==='running');
  assert.equal(attempts,1);
  await x.restart();
  await x.order('resume',{kind:'resume',sessionId:observed.sessionId,threadId:observed.threadId});
  const after=await x.until(s=>s.tasks[0]?.reason==='awaiting_publication');
  assert.deepEqual(after.outputReservations,waiting.outputReservations);
  assert.deepEqual(after.artifacts,[]);
  assert.equal(x.count('studio','turn/start'),1);
  await x.order('discard',{kind:'discard',observed});
  assert.equal((await x.status()).tasks[0]?.reason,'output_declined');
});
