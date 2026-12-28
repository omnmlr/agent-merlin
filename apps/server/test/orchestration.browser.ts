import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';
import { lab, selected } from './orchestration-lab.ts';
import type { WorkspaceStatus } from '../src/server.ts';

const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const original=`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Field study</title>
<style>
*{box-sizing:border-box}
body{font:16px sans-serif;margin:0;background:#f4f3ef;color:#1f2922}
main{display:flex;gap:40px;padding:56px 48px}
section{width:420px}
h1{font:38px Georgia;margin:8px 0 16px}
p{line-height:1.6;margin:8px 0 24px}
button{width:148px;height:44px;background:#194731;color:white;border:0;border-radius:5px;font:600 15px sans-serif}
button:hover{background:#27583e}
aside{width:212px;background:white;padding:20px;border-top:4px solid #ce9b39}
</style></head>
<body><main><section aria-label="Route"><small>FIELD NOTES / 04</small>
<h1>The forest trail</h1><p>Review the walking route and supplies for the morning survey.</p>
<button data-merlin-id="continue">Continue</button></section>
<aside data-merlin-id="summary">Route summary<p>4.2 km<br>90 minutes</p></aside></main></body></html>`;
const revised=original.replace('width:148px','width:164px');
const regression=revised.replace('height:44px','height:52px');

test('controlled site, exact Ink correction, restart, independent proof and protected regression across real transports',
  {timeout:120000},async t=>{
  const x=await lab(t,{html:[original,revised,regression].map(sha),flags:'controlled-site duplicate-activity'});
  const input=join(x.root,'studio','site.html'),output=join(x.root,'studio','preview.html');
  writeFileSync(input,original);
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH??'/usr/bin/chromium',headless:true,chromiumSandbox:true,timeout:15000,
    env:{PATH:process.env.PATH??'/usr/bin:/bin',HOME:'/tmp',LANG:'C.UTF-8'},
    args:['--disable-background-networking','--disable-sync','--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  t.after(()=>browser.close());
  const viewport={width:800,height:480};
  const task=(s:WorkspaceStatus,jobId:string)=>s.tasks.find(t=>t.jobId===jobId)!;
  async function post(path:string,body:unknown,expected=201) {
    const r=await x.req(path,body);
    assert.equal(r.code,expected,path+' '+JSON.stringify(r.body).slice(0,380));
    return r.body;
  }
  async function publish(jobId:string,previous:number|null){
    const waiting=await x.until(s=>task(s,jobId)?.reason==='awaiting_publication');
    const observed=selected(waiting,jobId);
    const pin=await post('/previews/publish',{requestId:'pin-'+jobId,sessionId:observed.sessionId,
      expectedTurnId:observed.turnId,expectedRevision:previous});
    const status=await x.until(s=>task(s,jobId).artifact?.current===true);
    const material=status.artifacts.find(a=>a.jobId===jobId)!;
    assert.equal(material.requestId,task(status,jobId).admissionId);
    assert.equal(material.artifact.sha256,pin.pin.sha256);
    assert.equal(material.publicationEventId,pin.event.id);
    assert.equal(material.sessionId,observed.sessionId);
    assert.equal(material.turnId,observed.turnId);
    assert.equal(material.workerId,'studio');
    assert.equal(material.mode,'fixture');
    return {observed,material};
  }
  type Output=Awaited<ReturnType<typeof publish>>;
  async function render({material:m}:Output,exact:string,width:number,height:number){
    const context=await browser.newContext({viewport,serviceWorkers:'block',acceptDownloads:false,permissions:[]});
    try{
      const res=await context.request.post(x.base+x.prefix+'/previews/session',{
        headers:{authorization:'Bearer '+x.token},data:{revision:m.artifact.revision,sha256:m.artifact.sha256}});
      assert.equal(res.status(),200);
      const {uri}=await res.json();
      assert.equal(uri,'/preview/'+x.projectId+'/'+m.artifact.revision+'/'+m.artifact.sha256+'/preview.html');
      await context.route('**/*',r=>r.request().url()===x.base+uri?r.continue():r.abort());
      const page=await context.newPage();
      const response=await page.goto(x.base+uri,{waitUntil:'load',timeout:10000});
      assert.equal(response?.status(),200);
      const loaded=await response!.body();
      assert.equal(loaded.toString(),exact);
      assert.equal(m.htmlSha256,sha(loaded));
      assert.equal(m.bytes,loaded.length);
      assert.notEqual(m.htmlSha256,m.artifact.sha256);
      const control=page.getByRole('button',{name:'Continue',exact:true});
      const box=await control.boundingBox({timeout:4000});
      const panel=await page.locator('aside').boundingBox({timeout:4000});
      assert(box&&panel);
      assert.deepEqual([box.width,box.height,panel.width],[width,height,212]);
      const point={x:box.x+box.width/2,y:box.y+box.height/2};
      await page.mouse.click(point.x,point.y);
      t.diagnostic('served revision '+m.artifact.revision+' | '+m.bytes+' bytes | '+width+' x '+height+
        ' | panel '+panel.width+' | HTML '+m.htmlSha256);
      return {kind:'ink' as const,...point,semanticId:'continue'};
    } finally {await context.close();}
  }
  async function reference(p:Output){
    return {expectedProjectRevision:(await x.status()).projectRevision,
      expectedSurfaceRevision:p.material.artifact.revision,manifestSha256:p.material.artifact.sha256};
  }

  const feed=await x.events();
  const proposal=await post('/orchestration/interpret',{channel:'text',final:true,text:'check the website'},200);
  assert.deepEqual(proposal.status.tasks,[]);
  await x.order('check',proposal.suggestion.direction);
  const initial=await publish('check',null);
  const target=await render(initial,original,148,44);
  await x.order('keep',{kind:'accept',observed:initial.observed,publicationEventId:initial.material.publicationEventId});
  await x.order('parallel',{kind:'start',workerId:'inspector',capability:'audit'});
  const active=await x.until(s=>task(s,'parallel').status==='running');
  const other=selected(active,'parallel');
  const snapshot=await post('/orchestration/interpret',{channel:'voice',final:true,text:'What are the workers doing?'},200);
  assert.match(snapshot.status.recap,/parallel/);
  const exact=await reference(initial);
  const captureBody={...exact,requestId:'capture',target};
  await post('/intents/capture',{...captureBody,requestId:'wrong',target:{...target,semanticId:'summary'}},409);
  const {capture}=await post('/intents/capture',captureBody);
  assert.equal(capture.selection.objectId,'cta');
  assert.equal(capture.selection.properties.width,148);
  assert.equal(capture.selection.properties.height,44);
  assert.equal(capture.source.publicationEventId,initial.material.publicationEventId);
  assert.notEqual(capture.source.candidate.artifact.sha256,initial.material.artifact.sha256);
  const correction={requestId:'correction',captureId:capture.captureId,selection:capture.selection,
    text:"This should be wider; don't change the height.",channel:'voice',final:true};
  await post('/intents/correct',{...correction,final:false},400);
  await post('/intents/correct',{...correction,selection:{...capture.selection,objectId:'panel'}},409);
  await post('/intents/correct',{...correction,selection:{...capture.selection,surfaceRevision:5}},409);
  const clarified=await post('/intents/correct',correction);
  assert.equal(clarified.correction.payload.channel,'voice');
  assert.equal(clarified.result.status,'clarification');
  assert.equal(clarified.result.choices.length,2);
  const reconnectClarification=await x.status();
  assert.deepEqual(reconnectClarification.pendingDecisions,[{kind:'clarification',captureId:capture.captureId,
    publicationEventId:initial.material.publicationEventId,choiceIds:clarified.result.choices.map((c:any)=>c.id)}]);
  assert.match(reconnectClarification.recap,/1 owner decision pending/);
  assert.doesNotMatch(JSON.stringify(reconnectClarification),/This should be wider/);
  assert.equal(x.count('studio','turn/start'),1);
  const chosen=clarified.result.choices.find((c:any)=>c.checks.some((k:any)=>k.property==='width'&&k.expected===164));
  assert(chosen);
  const proposal2=await post('/intents/answer',{requestId:'choose',captureId:capture.captureId,choiceId:chosen.id});
  const {requirement}=proposal2.proposal;
  assert.equal(requirement.status,'proposed');
  const reconnectReview=await x.status();
  assert.deepEqual(reconnectReview.pendingDecisions,[{kind:'plan-review',captureId:capture.captureId,
    publicationEventId:initial.material.publicationEventId,requirementId:requirement.id,planHash:requirement.spec.planHash}]);
  assert.deepEqual(requirement.spec.checks.map((c:any)=>[c.objectId,c.property,c.expected]),[
    ['cta','width',164],['cta','height',44],['panel','width',212]]);
  const approval='/intents/requirements/'+requirement.id+'/approve';
  await post(approval,{requestId:'forged',planHash:'0'.repeat(64)},409);
  await post(approval,{requestId:'approve',planHash:requirement.spec.planHash},200);
  const approved=await x.until(s=>s.requirements.length===1);
  assert.deepEqual(approved.pendingDecisions,[]);
  assert.equal(approved.requirements[0]?.baselineAvailable,true);
  const review=approved.requirements[0]!.review;
  assert.equal(review.captureId,capture.captureId);
  assert.equal(review.manifestSha256,initial.material.artifact.sha256);
  const direction={kind:'queue' as const,capability:'revise' as const,workerId:'studio',observed:initial.observed,review};
  const stale={requestId:'bad',expectedProjectRevision:approved.projectRevision,seq:approved.nextSeq,direction};
  await post('/orchestration/orders',{...stale,direction:{...direction,review:{...review,objectId:'invented'}}},409);
  await post('/orchestration/orders',{...stale,direction:{...direction,observed:{...initial.observed,turnId:'old-turn'}}},409);
  assert.equal(x.count('studio','turn/start'),1);

  // Lose only the receipt delivered back to Intelligence. Core and the
  // app-server both committed it. Keep the real HTTP and worker paths intact.
  const read=x.store.orchestration.lookup.bind(x.store.orchestration);
  x.store.orchestration.lookup=(who,mode,c)=>c.kind==='submit'&&c.jobId==='correct'?null:read(who,mode,c);
  const recorded=await x.order('correct',direction);
  const lost=await x.until(s=>s.unresolved.length===1&&s.agents.some(a=>a.workerId==='studio'&&a.phase==='completed'));
  assert.equal(task(lost,'correct').status,'uncertain');
  assert.equal(x.count('studio','turn/start'),2);
  assert.equal(readFileSync(output,'utf8'),revised);
  assert.equal((await x.req('/orchestration/orders',recorded)).body.delivery,'replayed');
  await x.order('interrupt',{kind:'interrupt',observed:other});
  await x.until(s=>task(s,'parallel').phase==='cancelled');
  assert.equal(x.count('inspector','turn/interrupt'),1);
  assert.equal(x.count('studio','turn/interrupt'),0);
  await feed.stop();
  assert(feed.events.some(e=>e.type==='agent.turn.accepted' && e.payload.sessionId===initial.observed.sessionId));
  assert(feed.events.some(e=>e.type==='agent.item.completed' && e.payload.itemType==='fileChange'));
  assert.equal(feed.events.filter(e=>e.type==='agent.turn.completed' && e.payload.sessionId===initial.observed.sessionId).length,2);
  assert.doesNotMatch(JSON.stringify(feed.events),/PRIVATE_|SENTINEL|Synthetic public response/);
  const cursor=feed.events.at(-1)!.seq;
  await x.restart();
  const reconnected=await x.events(cursor);
  const restored=await x.until(s=>s.unresolved.length===0);
  assert.equal(task(restored,'correct').admissionId,lost.unresolved[0]);
  assert.equal(task(restored,'correct').status,'uncertain');
  assert.equal(restored.requirements[0]?.approvalEventId,review.approvalEventId);
  assert.equal(x.count('studio','turn/start'),2);
  await x.order('reconnect',{kind:'resume',sessionId:initial.observed.sessionId,threadId:initial.observed.threadId});
  const fixed=await publish('correct',0);
  assert.equal(fixed.observed.sessionId,initial.observed.sessionId);
  assert.notEqual(fixed.observed.turnId,initial.observed.turnId);
  assert.equal(x.count('studio','thread/resume'),1);
  const waiting=await x.status();
  assert.equal(task(waiting,'correct').reason,'independent_measurement_required');
  assert.equal(task(waiting,'correct').evidence,null);
  assert.equal(waiting.artifacts[0]?.current,false);
  assert.equal(waiting.artifacts[1]?.current,true);
  await render(initial,original,148,44);
  const nextTarget=await render(fixed,revised,164,44);
  const verify={requestId:'verify-change',requirementId:review.requirementId,...await reference(fixed)};
  const {verification}=await post('/intents/verify',verify);
  assert.equal(verification.report.status,'passed');
  assert.deepEqual(verification.report.checks.map((k:any)=>[k.actual,k.passed]),[[164,true],[44,true],[212,true]]);
  assert.equal((await post('/intents/verify',verify,200)).verification.verificationId,verification.verificationId);
  const verified=await x.until(s=>task(s,'correct').phase==='verified');
  assert.equal(task(verified,'correct').evidence?.verificationId,verification.verificationId);
  assert.equal(verified.requirements[0]?.verification?.bundleSha256,verification.source.candidate.artifact.sha256);
  assert.equal(verified.requirements[0]?.verification?.publicationEventId,fixed.material.publicationEventId);
  assert.notEqual(verified.requirements[0]?.verification?.bundleSha256,fixed.material.artifact.sha256);
  await post('/orchestration/orders',{...recorded,requestId:'reuse',seq:verified.nextSeq,
    expectedProjectRevision:verified.projectRevision},409);
  assert.equal(x.count('studio','turn/start'),2);
  await post('/intents/capture',{...captureBody,requestId:'stale-source'},409);
  const {capture:again}=await post('/intents/capture',{...await reference(fixed),requestId:'capture-again',target:nextTarget});
  assert.equal(again.setupId,capture.setupId);
  const conflict=await post('/intents/correct',{requestId:'conflict',captureId:again.captureId,selection:again.selection,
    text:'Set height to 52px',channel:'text',final:true});
  assert.equal(conflict.result.status,'rejected');
  assert.equal(conflict.result.code,'conflict');
  assert.equal((await x.status()).requirements.length,1);

  // A disposable project input now regresses height without touching width.
  // A real new worker admission loads it from disk and emits a new artifact.
  writeFileSync(input,readFileSync(output,'utf8').replace('height:44px','height:52px'));
  await x.order('rebuild',{kind:'start',capability:'rebuild',workerId:'studio',after:['correct']});
  const bad=await publish('rebuild',1);
  const unverified=await x.status();
  assert.equal(task(unverified,'correct').evidence,null);
  assert.equal(task(unverified,'rebuild').reason,'independent_measurement_required');
  await render(bad,regression,164,52);
  await post('/intents/verify',{...verify,requestId:'stale-verification'},409);
  const failed=await post('/intents/verify',{requestId:'verify-regression',requirementId:review.requirementId,...await reference(bad)});
  assert.equal(failed.verification.report.status,'failed');
  assert.deepEqual(failed.verification.report.checks.filter((c:any)=>!c.passed)
    .map((c:any)=>[c.objectId,c.property,c.expected,c.actual]),[['cta','height',44,52]]);
  const stopped=await x.until(s=>task(s,'correct').phase==='regressed');
  assert.equal(task(stopped,'rebuild').status,'blocked');
  assert.deepEqual(task(stopped,'correct').evidence?.issues,['height']);
  assert.match(stopped.recap,/failed a protected check/);
  await x.order('dependent',{kind:'start',capability:'audit',workerId:'inspector',after:['correct']});
  assert.deepEqual(task(await x.status(),'dependent').blockedBy,['correct']);
  assert.equal(x.count('inspector','turn/start'),1);
  assert.equal(x.count('studio','turn/start'),3);
  assert.equal(x.count('studio','thread/start'),1);
  await reconnected.stop();
  assert.equal(reconnected.events[0]?.seq,cursor+1);
  assert.equal(reconnected.events.filter(e=>e.type==='agent.session.resumed').length,1);
  await x.restart();
  const reopened=await x.status();
  assert.equal(task(reopened,'correct').evidence?.verdict,'failed');
  assert.equal(task(reopened,'correct').evidence?.revision,2);
  assert.deepEqual(reopened.artifacts.map(p=>p.current),[false,false,true]);
  assert.deepEqual(task(reopened,'dependent').blockedBy,['correct']);
  assert.doesNotMatch(JSON.stringify(reopened),/PRIVATE_|SENTINEL|This should be wider|approved layout change|preview\.html/);
  const transitions=await x.req('/orchestration/changes?after=0&limit=64');
  assert.equal(transitions.code,200);
  const changes=transitions.body.changes;
  assert(changes.some((c:any)=>c.task.jobId==='correct'&&c.cause==='lookup.accepted'));
  assert.equal(x.count('studio','thread/resume'),1);
  t.diagnostic('Synthetic stdio | studio 3 starts, 1 resume | independent inspector 1 start, 1 interrupt | protected height failed on revision 2');
});

test('opted-in consumer pins and independently measures reviewed output with no connected client',
  {timeout:120000},async t=>{
  const x=await lab(t,{html:[original,revised,regression].map(sha),flags:'controlled-site',
    reviewedOutputs:'publish-and-verify'});
  const source=join(x.root,'studio','site.html');
  writeFileSync(source,original);
  async function unattended(eventType:string,order:()=>Promise<unknown>){
    // Observe Core's post-commit hook. No HTTP status, subscription, publish
    // or verification request is made while the worker and verifier run.
    let unsubscribe=()=>{},timer:NodeJS.Timeout|undefined;
    const committed=new Promise<void>((resolve,reject)=>{
      unsubscribe=x.store.subscribe(e=>{if(e.type===eventType&&e.projectId===x.projectId)resolve();});
      timer=setTimeout(()=>reject(Error('missing committed '+eventType)),40000);
    });
    try{await Promise.all([order(),committed]);}finally{unsubscribe();clearTimeout(timer);}
    return x.status();
  }
  const s=await unattended('surface.created',()=>x.order('check',{kind:'start',capability:'website'}));
  assert.equal(s.outputPolicy,'publish-and-verify');
  assert.equal(s.tasks[0]?.status,'reviewing');
  assert.equal(s.tasks[0]?.acceptedBy,null);
  assert.equal(s.artifacts[0]?.htmlSha256,sha(original));
  const observed=selected(s,'check');
  const captured=await x.req('/intents/capture',{requestId:'initial',expectedProjectRevision:s.projectRevision,
    expectedSurfaceRevision:0,manifestSha256:s.artifacts[0]?.artifact.sha256,target:{kind:'semantic',semanticId:'continue'}});
  assert.equal(captured.code,201,JSON.stringify(captured.body));
  const {capture}=captured.body;
  const correction=await x.req('/intents/correct',{requestId:'exact',captureId:capture.captureId,selection:capture.selection,
    channel:'text',final:true,text:"Set width to 164px; don't change the height."});
  assert.equal(correction.body.result.status,'proposed',JSON.stringify(correction.body.result));
  const {requirement}=correction.body.proposal;
  const approval=await x.req('/intents/requirements/'+requirement.id+'/approve',
    {requestId:'confirm',planHash:requirement.spec.planHash});
  assert.equal(approval.code,200,JSON.stringify(approval.body));
  const {review}=(await x.status()).requirements[0]!;
  const pass=await unattended('intent.verificationRecorded',()=>x.order('wider',
    {kind:'queue',workerId:'studio',capability:'revise',observed,review}));
  assert.equal(pass.artifacts[1]?.htmlSha256,sha(revised));
  assert.equal(pass.tasks[1]?.phase,'verified',JSON.stringify(pass.tasks));
  const id=pass.tasks[1]?.evidence?.verificationId;
  assert(id);
  const readback=await x.req('/intents/verifications/'+id);
  assert.deepEqual(readback.body.verification.report.checks.map((c:any)=>c.actual),[164,44,212]);
  writeFileSync(source,regression);
  const fail=await unattended('intent.verificationRecorded',()=>x.order('later',
    {kind:'start',capability:'rebuild',after:['wider']}));
  assert.equal(fail.tasks[1]?.phase,'regressed');
  assert.equal(fail.tasks[2]?.status,'blocked');
  assert.deepEqual(fail.tasks[2]?.evidence?.issues,['height']);
  assert.deepEqual(fail.outputReservations.map(v=>v.kind),['publish','publish','verify','publish','verify']);
  await x.restart();
  const restored=await x.status();
  assert.deepEqual(restored.outputReservations,fail.outputReservations);
  assert.deepEqual(restored.tasks[2]?.evidence,fail.tasks[2]?.evidence);
  assert.equal(x.store.getEvents(x.projectId,0).events.filter(e=>e.type==='intent.verificationRecorded').length,2);
  assert.equal(x.count('studio','turn/start'),3);
  const baseline=restored.artifacts[0]!;
  const revoked=await x.req('/orchestration/revoke',{requestId:'revoke-baseline',publicationEventId:baseline.publicationEventId,
    expectedProjectRevision:restored.projectRevision,revision:baseline.artifact.revision,manifestSha256:baseline.artifact.sha256});
  assert.equal(revoked.code,200,JSON.stringify(revoked.body));
  const unavailable=await x.status();
  assert.equal(unavailable.requirements[0]?.baselineAvailable,false);
  assert.equal(unavailable.requirements[0]?.verification,null);
  assert.equal(unavailable.tasks[1]?.status,'blocked');
  assert.deepEqual(unavailable.pendingDecisions,[]);
  await x.restart();
  const revokedAfterRestart=await x.status();
  assert.equal(revokedAfterRestart.requirements[0]?.baselineAvailable,false);
  assert.equal(revokedAfterRestart.requirements[0]?.verification,null);
  t.diagnostic('3 unattended fixture pins, 2 independent verifications, 1 protected regression, no browser client');
});
