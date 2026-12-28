import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { Intelligence } from '@merlin/intelligence';
import { Lab } from './lab.mjs';
import { temporary } from './world.mjs';

const web = {kind:'start', workerId:'frontend', skill:'web', instruction:'approved local check', output:'preview'};
const check = {...web, output:'checkpoint'};
const film = {...check, workerId:'cut', skill:'film'};
const grant = {
  scope:'operator',mode:'fixture',maxTasks:16,maxConcurrent:2,maxTurns:16,maxInstructions:24,
  maxInputBytes:32000,maxDurationMs:60000,maxReadbacks:2,maxResumes:2,maxProviderUnits:0,unitsPerInstruction:0,
};
const hash = n => String(n).repeat(64);

async function setup(t) {
  const host = new Lab();
  const facts = host.world.managed = {publications:[],approved:[],verifications:[]};
  let now = 10;
  const database = join(temporary(t), 'managed.sqlite');
  const open = () => new Intelligence({
    host, database, projectId:'studio', actorId:'director', scheduling:grant, now:() => now, authorize:() => true,
    catalog:{workers:[{workerId:'frontend',skills:['web'],resource:'site'},
      {workerId:'cut',skills:['film'],resource:'studio'}],tools:[]},
  });
  let engine = open();
  t.after(() => engine.close());
  await engine.refresh();
  const message = (seq,direction) => ({projectId:'studio',actorId:'director',id:'job-'+seq,seq,
    expectedProjectRevision:host.world.project.revision,direction});
  const order = (seq,direction) => engine.order(message(seq, direction));
  const job = n => engine.snapshot().jobs.find(j => j.id === 'job-'+n);
  function seen(n) {
    const {id:jobId,sessionId,threadId,turnId} = job(n);
    return {jobId,sessionId,threadId,turnId};
  }
  async function publish(n) {
    const requestId = host.calls.find(c => c.kind === 'submit' && c.jobId === 'job-'+n).requestId;
    const revision = facts.publications.length, sha256 = hash(revision+1);
    const artifact = {id:'artifact-'+revision, kind:'static-preview-manifest',
      uri:'/preview/studio/'+revision+'/'+sha256+'/preview.html', sha256, revision};
    const surface = {id:'workspace-preview', projectId:'studio', kind:'preview', title:'Preview', artifact,
      revision, actions:[], state:{}};
    host.world.surfaces = [surface];
    host.world.project.revision++;
    host.world.cursor++;
    const pub = {...seen(n), workerId:'frontend', requestId, projectId:'studio', mode:'fixture', surfaceId:surface.id,
      artifact, htmlSha256:hash(7), bytes:95, acceptedEventId:'accept-'+n, completedEventId:'terminal-'+n,
      fileEventId:'file-'+n, publicationEventId:'publish-'+n, revoked:false};
    facts.publications.push(pub);
    await engine.refresh();
    return pub;
  }
  return {host,facts,order,message,job,seen,publish, get e() {return engine;},
    async restart() {engine.close(); engine = open(); await engine.refresh();},
    advance(ms) {now += ms;}};
}

test('owner order identities are exact, scope guarded and immutable across generation changes', async t => {
  const h = await setup(t);
  const m = h.message(1, web);
  for (const extra of [{actorId:'other'}, {projectId:'other'}, {expectedProjectRevision:3}, {seq:2},
    {direction:{...web,workerId:'other'}}, {direction:{...web,credential:'sentinel'}}]) {
    assert.throws(() => h.e.order({...m,...extra}));
  }
  assert.equal(h.e.order(m), 'recorded');
  await h.restart();
  assert.equal(h.e.order(m), 'replayed');
  assert.throws(() => h.order(1, film), /conflicting_delivery/);
  assert.equal(h.e.snapshot().jobs.length, 1);
  assert.equal(h.host.calls.length, 0);
});

test('a local queue and a steer preserve the selected turn, failure cannot start the queued request', async t => {
  const h = await setup(t);
  h.order(1, check);
  await h.e.run();
  const observed = h.seen(1);
  for (const bad of [{turnId:'elsewhere'}, {threadId:'other'}, {sessionId:'s-cut'}, {jobId:'no'}]) {
    assert.throws(() => h.order(2,{kind:'interrupt',observed:{...observed,...bad}}), /stale_turn/);
  }
  h.order(2,{...check,kind:'queue',observed});
  assert.throws(() => h.order(3,{...check,kind:'queue',observed}), /ambiguous_followup/);
  h.order(3,{kind:'steer',observed,instruction:'approved direction'});
  await h.e.run();
  assert.deepEqual(h.host.calls.map(c => c.kind), ['submit','steer']);
  assert.equal(h.host.calls[1].expectedTurnId, observed.turnId);
  h.host.finish('frontend','failed');
  await h.e.run();
  assert.equal(h.job(1).phase, 'failed');
  assert.equal(h.host.calls.length, 2);
  h.order(4,{kind:'cancel',jobId:'job-2'});
  assert.equal(h.job(2).phase, 'cancelled');
});

test('queued work starts exactly once after successful terminal evidence and uses a predecessor fence', async t => {
  const h = await setup(t);
  h.order(1, check);
  await h.e.run();
  h.order(2, {...check,kind:'queue',observed:h.seen(1)});
  await h.restart();
  assert.equal((await h.e.run()).reason, 'awaiting_predecessor');
  h.host.finish();
  await h.e.run();
  assert.equal(h.host.calls.length, 2);
  assert.equal(h.host.calls[1].previousTurnId, h.seen(1).turnId);
  assert.equal(h.job(2).threadId, h.job(1).threadId);
  assert.throws(() => h.order(3,{kind:'interrupt',observed:h.seen(1)}), /stale_turn/);
});

test('change of goal interrupts one exact worker and withdraws only its queued descendants', async t => {
  const h = await setup(t);
  h.order(1, check); h.order(2, film);
  await h.e.run();
  const observed = h.seen(1);
  h.order(3,{...check,kind:'queue',observed});
  h.order(4,{...check,kind:'replace',observed});
  await h.e.run();
  assert.equal(h.job(1).phase, 'stopping');
  assert.equal(h.job(2).phase, 'running');
  assert.equal(h.job(3).phase, 'superseded');
  assert.equal(h.job(4).phase, 'queued');
  h.host.finish('frontend','interrupted');
  await h.e.run();
  assert.equal(h.job(4).phase, 'running');
  assert.deepEqual(h.host.calls.filter(c => c.kind === 'interrupt').map(c => c.expectedTurnId), [observed.turnId]);
});

test('only a matching admission can materialize a result, explicit acceptance grants no proof', async t => {
  const h = await setup(t);
  h.order(1, web); await h.e.run();
  h.host.finish(); await h.e.refresh();
  assert.equal(h.job(1).reason, 'awaiting_publication');
  const pub = await h.publish(1);
  const {requestId} = pub;
  pub.requestId = hash(0);
  await h.e.refresh();
  assert.equal(h.job(1).reason, 'publication_unavailable');
  pub.requestId = requestId;
  await h.e.refresh();
  assert.equal(h.job(1).phase, 'review');
  const decision = {kind:'accept',observed:h.seen(1),publicationEventId:pub.publicationEventId};
  assert.throws(() => h.order(2,{...decision,publicationEventId:'wrong'}), /stale_acceptance/);
  h.order(2, decision);
  assert.equal(h.job(1).phase, 'completed');
  assert.equal(h.e.briefing().commitments[0].eligibleAsDependency, false);
  assert.doesNotMatch(JSON.stringify(h.e.briefing()), /approved local check|\.html/);
  pub.revoked = true;
  await h.e.refresh();
  assert.equal(h.e.briefing().publications[0].current, false);
  assert.equal(h.job(1).phase, 'blocked');
});

test('an exact approved plan joins an admitted candidate, missing proof and later regression close dependencies', async t => {
  const h = await setup(t);
  h.order(1, web); await h.e.run(); h.host.finish();
  const baseline = await h.publish(1);
  const review = {requirementId:'intent-'+hash(5),planHash:hash(5),captureId:'cap',approvalEventId:'approval',
    surfaceId:baseline.surfaceId,objectId:'cta',revision:0,manifestSha256:baseline.artifact.sha256,selectionDigest:hash(3)};
  h.facts.approved.push(review);
  await h.e.refresh();
  const follow = {...web,kind:'queue',observed:h.seen(1),review};
  assert.throws(() => h.order(2,{...follow,review:{...review,objectId:'invented'}}), /unverified_review/);
  h.order(2, follow);
  assert.throws(() => h.order(3, follow), /conflicting_delivery|approval_used/);
  await h.e.run();
  assert.deepEqual(h.host.calls[1].review, review);
  h.host.finish();
  const result = await h.publish(2);
  assert.equal(h.job(2).reason, 'independent_measurement_required');
  const proof = {verificationId:'proof',requirementId:review.requirementId,approvalEventId:'approval',
    publicationEventId:result.publicationEventId,bundleSha256:hash(6),verdict:'passed',issues:[]};
  h.facts.verifications.push(proof);
  await h.e.refresh();
  assert.equal(h.job(2).phase, 'verified');
  h.order(3, web); await h.e.run(); h.host.finish();
  const regression = await h.publish(3);
  assert.equal(h.job(2).phase, 'waiting');
  assert.equal(h.job(2).evidence, undefined);
  h.order(4, {...film,after:['job-2']});
  h.facts.verifications[0] = {...proof,verificationId:'proof-new',publicationEventId:regression.publicationEventId,
    verdict:'failed',issues:['height']};
  await h.restart();
  await h.e.run();
  assert.equal(h.job(2).phase, 'regressed');
  assert.equal(h.job(3).phase, 'regressed');
  assert.throws(() => h.order(5,{kind:'accept',observed:h.seen(3),publicationEventId:regression.publicationEventId}),
    /stale_acceptance/);
  assert.equal(h.job(2).managed.publicationId, result.publicationEventId);
  assert.deepEqual(h.job(4).blockedBy,['job-2']);
  assert.equal(h.host.calls.length, 3);
});

test('deadline interrupts only known turns and a completed race is never reported as cancelled', async t => {
  const h = await setup(t);
  h.order(1, check); await h.e.run();
  h.advance(grant.maxDurationMs);
  await h.e.run();
  assert.equal(h.job(1).phase, 'stopping');
  assert.equal(h.host.calls[1].kind, 'interrupt');
  h.host.finish();
  await h.e.refresh();
  assert.equal(h.job(1).managed.terminal, 'completed');
  assert.equal(h.job(1).phase, 'review');
});

test('local output is reserved once per exact admission or plan and candidate, including a crash before Core', async t => {
  const h=await setup(t);
  h.order(1,web); await h.e.run();
  assert.equal(h.e.reserveOutput(),null);
  h.host.finish(); await h.e.refresh();
  const pin=h.e.reserveOutput();
  assert.equal(pin.kind,'publish');
  assert.equal(pin.input.expectedRevision,null);
  assert.equal(pin.input.sessionId,h.seen(1).sessionId);
  assert.equal(pin.input.expectedTurnId,h.seen(1).turnId);
  assert.equal(h.e.reserveOutput(),null);
  await h.restart();
  assert.equal(h.e.reserveOutput(),null);
  assert.equal(h.e.status().tasks[0].reason,'awaiting_publication');
  const baseline=await h.publish(1);
  const review={requirementId:'intent-'+hash(5),planHash:hash(5),captureId:'cap',approvalEventId:'approval',
    surfaceId:baseline.surfaceId,objectId:'cta',revision:0,manifestSha256:baseline.artifact.sha256,selectionDigest:hash(3)};
  h.facts.approved.push(review);
  await h.e.refresh();
  assert.equal(h.e.reserveOutput(),null);
  h.order(2,{...web,kind:'queue',observed:h.seen(1),review});
  await h.e.run(); h.host.finish(); await h.e.refresh();
  const second=h.e.reserveOutput();
  assert.equal(second.input.expectedRevision,0);
  assert.notEqual(second.input.requestId,pin.input.requestId);
  const result=await h.publish(2);
  const proof=h.e.reserveOutput();
  assert.equal(proof.kind,'verify');
  assert.equal(proof.input.requirementId,review.requirementId);
  assert.equal(proof.input.manifestSha256,result.artifact.sha256);
  await h.restart();
  assert.equal(h.e.reserveOutput(),null);
  assert.equal(h.e.status().tasks[1].evidence,null);
  assert.equal(h.e.status().tasks[1].reason,'independent_measurement_required');
  assert.deepEqual(h.e.status().outputReservations.map(a=>a.kind),['publish','publish','verify']);
  h.order(3,web); await h.e.run(); h.host.finish();
  await h.publish(3);
  baseline.revoked=true; await h.e.refresh();
  assert.equal(h.e.reserveOutput(),null);
  assert.equal(h.e.status().tasks[2].status,'blocked');
});

test('disconnected, uncertain and expired output has no background publication grant',async t=>{
  const h=await setup(t);
  h.order(1,web);await h.e.run();h.host.finish();
  const worker=h.host.world.agents[0];
  worker.connection='detached';
  await h.e.refresh();
  assert.equal(h.e.reserveOutput(),null);
  worker.connection='attached';await h.e.refresh();
  h.advance(grant.maxDurationMs);
  await h.e.refresh();
  assert.equal(h.e.reserveOutput(),null);
  assert.deepEqual(h.e.status().outputReservations,[]);
});
