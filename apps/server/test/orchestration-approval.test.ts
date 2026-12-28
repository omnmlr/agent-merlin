import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { lab } from './orchestration-lab.ts';

async function pending(t:TestContext,flags=''){
  let current=true, refresh=true;
  const x=await lab(t,{flags:'review-hold '+flags,grant:{
    current:()=>current, refresh:async()=>refresh?{id:'test-owner',canCreateProject:false}:null,
  }});
  const responses=()=>readFileSync(join(x.root,'sessions','inspector.jsonl'),'utf8')
    .trim().split('\n').map(line=>JSON.parse(line))
    .filter(m=>!m.method&&String(m.id).startsWith('approval-wire')).map(m=>m.result.decision);
  await x.order('inspect',{kind:'start',workerId:'inspector',capability:'audit'});
  const observed=await x.until(s=>s.tasks[0]?.reviews.length===1);
  const task=observed.tasks[0]!;
  assert.equal(task.status,'reviewing');
  assert.doesNotMatch(JSON.stringify(observed),/echo synthetic-approval|SENTINEL|fixture approval/);
  const path='/agents/'+task.sessionId+'/approvals/'+task.reviews[0];
  const preview=async()=>{
    const r=await x.req(path);
    assert.equal(r.code,200,JSON.stringify(r.body));
    return r.body.approval;
  };
  const first=await preview();
  assert.equal(first.turnId,task.turnId);
  assert.equal(first.context.status,'verified');
  assert.equal(first.context.requestId,task.admissionId);
  assert.deepEqual(responses(),[]);
  const accept={requestId:'once',expectedDigest:first.digest,decision:'accept'};
  return {x,path,preview,first,responses,accept,decide:path+'/decide',
    revoke:()=>{current=false;}, denyRefresh:()=>{refresh=false;}};
}

test('enrolled provider review needs a separate exact owner decision, delivered once across retries',async t=>{
  const {x,first,accept,responses,path,decide}=await pending(t);
  assert.equal(first.canAccept,true);
  assert.equal((await x.req(path,undefined,x.readToken)).code,403);
  assert.equal((await x.req(decide,accept,x.readToken)).code,403);
  assert.equal((await x.req(decide,{...accept,requestId:'bad',expectedDigest:'0'.repeat(64)})).code,409);
  assert.equal((await x.req(decide,{...accept,decision:'acceptForSession'})).code,400);
  assert.deepEqual(responses(),[]);
  const result=await x.req(decide,accept);
  assert.equal(result.code,200,JSON.stringify(result.body));
  assert.equal(result.body.status,'decision-sent');
  await x.until(s=>s.tasks[0]?.terminal==='completed');
  assert.equal((await x.req(decide,accept)).body.replayed,true);
  assert.equal((await x.req(decide,{...accept,decision:'cancel'})).code,409);
  assert.equal((await x.req(decide,{...accept,requestId:'another'})).code,404);
  await x.restart();
  assert.equal((await x.req(decide,accept)).body.replayed,true);
  assert.deepEqual(responses(),['accept']);
});

test('revoking a task grant invalidates a previously observed accept digest, while decline remains available',async t=>{
  const {x,accept,first,responses,decide,preview,revoke}=await pending(t);
  assert.equal(first.canAccept,true);
  revoke();
  const blocked=await preview();
  assert.equal(blocked.canAccept,false);
  assert.notEqual(blocked.digest,first.digest);
  assert.equal((await x.req(decide,accept)).code,409);
  assert.equal((await x.req(decide,{...accept,expectedDigest:blocked.digest,requestId:'again'})).code,403);
  assert.deepEqual(responses(),[]);
  const decline={requestId:'decline',expectedDigest:blocked.digest,decision:'decline'};
  assert.equal((await x.req(decide,decline)).code,200);
  assert.equal((await x.req(decide,decline)).body.replayed,true);
  for(let i=0;i<50&&!responses().length;i++)await delay(20);
  assert.deepEqual(responses(),['decline']);
});

test('operator refresh is checked inside the adapter before an affirmative response',async t=>{
  const {x,first,denyRefresh,accept,decide,responses}=await pending(t);
  assert.equal(first.canAccept,true);
  denyRefresh();
  const denied=await x.req(decide,accept);
  assert.equal(denied.code,403,JSON.stringify(denied.body));
  assert.equal(denied.body.error.code,'approval_authorization_revoked');
  assert.deepEqual(responses(),[]);
  assert.equal((await x.status()).tasks[0]?.status,'reviewing');
});

test('an operator grant cannot make an unsupported permission amendment acceptable',async t=>{
  const {x,first,accept,decide,responses}=await pending(t,'amendment');
  assert.equal(first.canAccept,false);
  assert.equal((await x.req(decide,accept)).code,403);
  assert.deepEqual(responses(),[]);
});
