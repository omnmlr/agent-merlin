import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {prepareOwnerDesignChange,reviewOwnerDesignChange,reconcileOwnerDesignChange} from '../src/index.ts';

const scope={projectId:'owner-catalogue',tenantId:'owner-organization',actorId:'actual-design-owner'};
const digest=text=>createHash('sha256').update(text).digest('hex');
const artifact=(label,revision)=>{const sha256=digest(label);return {id:'catalogue-design',kind:'browser-bundle',uri:'merlin://bundle/'+sha256,revision,sha256};};
const sourceArtifact=artifact('owner design baseline',1),candidateArtifact=artifact('owner design revised',2);
const frame=(width=148,height=44,revision=1,a=sourceArtifact,heading='Explore collections')=>({
  id:'studio-surface',projectId:scope.projectId,kind:'preview',title:'Catalogue design',revision,actions:[],artifact:a,
  state:{objects:{cta:{width,height,text:'Explore',backgroundColor:'rgb(83, 73, 221)'},heading:{text:heading,width:280}}}
});
const baseline=frame();
function makeCapture(text='Set width to 180px and keep height'){
  const surface=structuredClone(baseline),selection={projectId:scope.projectId,surfaceId:surface.id,objectId:'cta',surfaceRevision:1,properties:{...surface.state.objects.cta}};
  const observation={projectId:scope.projectId,id:'observation-1',source:'system',type:'intent.observed',timestamp:'2026-12-27T08:00:00.000Z',
    payload:{objectId:'cta',projectRevision:7,surfaceId:surface.id,surfaceRevision:1,artifact:surface.artifact,objects:surface.state.objects,setupId:'design-measurement',initialRevision:1,status:'completed',steps:[]}};
  const correction={projectId:scope.projectId,id:'owner-correction-1',source:'user',type:'intent.corrected',timestamp:'2026-12-27T08:00:02.000Z',payload:{observationId:observation.id,channel:'text',text}};
  return {project:{id:scope.projectId,title:'Owner catalogue',revision:7},surface,selection,observation,correction,protected:[{objectId:'heading',property:'text'},{objectId:'cta',property:'backgroundColor'}]};
}
function planned(capture=makeCapture()){
  const p=prepareOwnerDesignChange(scope,capture);assert.equal(p.status,'proposed',JSON.stringify(p));return p.proposal;
}
const current=(p,capture=makeCapture())=>({scope,role:'owner',pin:p.pin,selection:capture.selection});
const approved=(p,overrides={})=>({projectId:scope.projectId,id:'owner-review-1',source:'user',type:'design.owner-approved',timestamp:'2026-12-27T08:00:04.000Z',
  payload:{tenantId:scope.tenantId,actorId:scope.actorId,proposalDigest:p.proposalDigest,selectionDigest:p.selectionDigest,decision:'approve'},...overrides});
function reviewed(capture=makeCapture()){
  const p=planned(capture);return reviewOwnerDesignChange(p,current(p,capture),approved(p));
}
const after=(r,a=candidateArtifact)=>({...r.proposal.pin,projectRevision:8,surfaceRevision:2,artifact:a});
const receipt=(r,overrides={})=>({schema:'merlin.owner-design-receipt/v1',status:'applied',scope,requestId:'reviewed-apply-1',
  proposalDigest:r.proposal.proposalDigest,reviewDigest:r.reviewDigest,approvalId:r.approval.id,change:r.proposal.change,
  before:r.proposal.pin,after:after(r),committedAt:'2026-12-27T08:00:06.000Z',...overrides});
function hostFor(r,opts={}){
  let reads=0,lookups=0,opens=0,closed=0,actions=0;
  const host={
    async current(){reads++;if(opts.current)return opts.current(reads);return {scope,role:'owner',pin:after(r)};},
    async lookup(id,hash){lookups++;assert.equal(id,'reviewed-apply-1');assert.equal(hash,r.reviewDigest);
      if(opts.lookup)return opts.lookup();return receipt(r);},
    async isolate(pin,setup){opens++;assert.deepEqual(pin,after(r));assert.equal(setup,'design-measurement');
      return {driver:{async reset(key,candidate){assert.equal(key,setup);assert.equal(candidate.initialRevision,2);assert.deepEqual(candidate.artifact,candidateArtifact);},
        async observe(){return opts.frame??frame(180,44,2,candidateArtifact);},
        async act(){actions++;throw Error('No action execution should ever happen');}},
        async close(){closed++;if(opts.closeFail)throw Error('Controlled renderer cleanup failure');}};
    }
  };
  return {host,counts:()=>({reads,lookups,opens,closed,actions})};
}
test('compiler grounds a single exact structural proposal, protects other dimension and existing constraints; no execution authority',()=>{
  const c=makeCapture(),p=planned(c);
  assert.deepEqual(p.change,{property:'width',before:148,after:180});assert.equal(p.effect,'not-authorized-or-executed');
  assert.equal(p.requirement.status,'proposed');assert.deepEqual(p.requirement.spec.replay.steps,[]);
  assert(p.preserves.some(x=>x.objectId==='cta'&&x.property==='height'&&x.expected===44));
  assert(p.preserves.some(x=>x.objectId==='heading'&&x.property==='text'&&x.expected==='Explore collections'));
  assert(p.preserves.some(x=>x.objectId==='cta'&&x.property==='backgroundColor'));
  assert.deepEqual(p,planned(c));assert.equal(Object.hasOwn(p,'execute'),false); // inert data, no callable transport
  const r=reviewOwnerDesignChange(p,current(p,c),approved(p));assert.equal(r.effect,'not-authorized-or-executed');
  assert.equal(r.proposal.requirement.status,'proposed');assert.equal(r.approval.id,'owner-review-1');
});
test('one exact reviewed change; ambiguity returns deterministic safe alternatives, missing preservation or unsupported values do not yield actions',()=>{
  const capture=makeCapture('Make it wider and keep height');const choice=prepareOwnerDesignChange(scope,capture);
  assert.equal(choice.status,'clarification');assert.equal(choice.choices.length,2);
  const chosen=choice.choices[1];assert(chosen.checks.some(x=>x.property==='width'&&x.expected===164));
  capture.answer={projectId:scope.projectId,id:'owner-choice-1',source:'user',type:'intent.answered',timestamp:'2026-12-27T08:00:03.000Z',payload:{correctionId:capture.correction.id,choiceId:chosen.id}};
  assert.equal(planned(capture).change.after,164);
  for(const t of ['Set width to 180px','Set width to 4px and keep height','Set width to 180.5px and keep height','Set width to 148px and keep height','Set width to 180px and set height to 50px','Set backgroundColor to "#FF0000" and keep height','Set width to at least 180px and keep height','Make it modern','Set width to 180px and keep width','Set width to 180px and keep height and delete file']){
    assert.notEqual(prepareOwnerDesignChange(scope,makeCapture(t)).status,'proposed',t);
  }
  const h=planned(makeCapture('Set height to 50px and keep width'));assert.deepEqual(h.change,{property:'height',before:44,after:50});
});
test('foreign, stale, wrong hash, missing anchor and observed action traces fail closed',()=>{
  const foreign=makeCapture();foreign.project.id='foreign';assert.equal(prepareOwnerDesignChange(scope,foreign).status,'rejected');
  const stale=makeCapture();stale.selection.surfaceRevision=0;assert.equal(prepareOwnerDesignChange(scope,stale).status,'rejected');
  const broken=makeCapture();broken.surface.artifact.uri='https://outside.invalid/';assert.equal(prepareOwnerDesignChange(scope,broken).status,'rejected');
  const missing=makeCapture();missing.selection.objectId='nonexistent';assert.equal(prepareOwnerDesignChange(scope,missing).status,'rejected');
  const traced=makeCapture();traced.observation.payload.steps=[{request:{},status:'completed',resultRevision:1}];assert.equal(prepareOwnerDesignChange(scope,traced).status,'rejected');
  const tampered=makeCapture();tampered.selection.properties.width=180;assert.equal(prepareOwnerDesignChange(scope,tampered).status,'rejected');
});
test('review binds exact current owner scope/selection/pin, approval ID, digest and chronology; cannot approve changed context',()=>{
  const c=makeCapture(),p=planned(c),a=approved(p),now=current(p,c);
  assert.throws(()=>reviewOwnerDesignChange(p,{...now,role:'viewer'},a));
  assert.throws(()=>reviewOwnerDesignChange(p,{...now,scope:{...scope,tenantId:'foreign'}},a));
  assert.throws(()=>reviewOwnerDesignChange(p,{...now,pin:{...p.pin,projectRevision:9}},a));
  assert.throws(()=>reviewOwnerDesignChange(p,{...now,selection:{...now.selection,objectId:'heading'}},a));
  assert.throws(()=>reviewOwnerDesignChange(p,now,{...a,payload:{...a.payload,decision:'reject'}}));
  assert.throws(()=>reviewOwnerDesignChange(p,now,{...a,payload:{...a.payload,proposalDigest:'0'.repeat(64)}}));
  assert.throws(()=>reviewOwnerDesignChange(p,now,{...a,timestamp:c.correction.timestamp}));
  const edited=structuredClone(p);edited.change.after=190;assert.throws(()=>reviewOwnerDesignChange(edited,now,a));
});
test('exact historical receipt + independent candidate observations verify only after current owner/current pin recheck',async()=>{
  // Simulate a serialized, restored review and a future trusted host's exact
  // historical receipt. This is a contract test, never actual Core admission.
  const r=JSON.parse(JSON.stringify(reviewed())),h=hostFor(r);
  const result=await reconcileOwnerDesignChange(r,'reviewed-apply-1',h.host);
  assert.equal(result.status,'verified');assert.deepEqual(result.receipt.after,after(r));assert.deepEqual(result.report.trace,[]);
  assert(result.report.checks.some(x=>x.property==='width'&&x.actual===180&&x.passed));
  assert(result.report.checks.some(x=>x.property==='height'&&x.actual===44&&x.passed));
  assert.deepEqual(h.counts(),{reads:3,lookups:1,opens:1,closed:1,actions:0});
});
test('independently measured wrong width, height regression or other protected property corruption fails',async()=>{
  for(const f of [frame(179,44,2,candidateArtifact),frame(180,45,2,candidateArtifact),frame(180,44,2,candidateArtifact,'Changed heading')]){
    const r=reviewed(),h=hostFor(r,{frame:f}),result=await reconcileOwnerDesignChange(r,'reviewed-apply-1',h.host);assert.equal(result.status,'failed');
    assert(result.report.checks.some(x=>!x.passed));assert.equal(h.counts().actions,0);assert.equal(h.counts().closed,1);
  }
});
test('missing/unknown/pending/lost receipts do not start verification or execute; exact request and review lookup only',async()=>{
  const r=reviewed();
  for(const raw of [null,undefined,{status:'pending',scope,requestId:'reviewed-apply-1',reviewDigest:r.reviewDigest},{status:'unknown',scope,requestId:'reviewed-apply-1',reviewDigest:r.reviewDigest}]){
    const h=hostFor(r,{lookup:()=>raw}),outcome=await reconcileOwnerDesignChange(r,'reviewed-apply-1',h.host);assert.equal(outcome.status,'uncertain');assert.equal(h.counts().lookups,1);assert.equal(h.counts().opens,0);
  }
  const lost=hostFor(r,{lookup:()=>{throw Error('lost controlled GET');}});assert.equal((await reconcileOwnerDesignChange(r,'reviewed-apply-1',lost.host)).status,'uncertain');assert.equal(lost.counts().opens,0);
});
test('mismatched scope/actor/review/approval/change/revision/artifact or request is blocked, even with tempting result-shaped receipt',async()=>{
  const r=reviewed(),base=receipt(r);
  const edits=[x=>x.scope.tenantId='different',x=>x.scope.actorId='different',x=>x.requestId='wrong',x=>x.reviewDigest='0'.repeat(64),x=>x.approvalId='wrong',
    x=>x.change.after=190,x=>x.before.projectRevision=9,x=>x.after.surfaceRevision=4,x=>x.after.artifact=sourceArtifact,x=>x.after.artifact.id='other'];
  for(const mutate of edits){
    const raw=structuredClone(base);mutate(raw);const h=hostFor(r,{lookup:()=>raw});assert.equal((await reconcileOwnerDesignChange(r,'reviewed-apply-1',h.host)).status,'blocked');assert.equal(h.counts().opens,0);
  }
});
test('stale candidate, revoked owner while verifying, missing evidence, or cleanup failure cannot fabricate verification',async()=>{
  const r=reviewed();
  const stale=hostFor(r,{current:()=>({scope,role:'owner',pin:{...after(r),projectRevision:9}})});
  assert.equal((await reconcileOwnerDesignChange(r,'reviewed-apply-1',stale.host)).reason,'historical_receipt_not_current_candidate');
  const changed=hostFor(r,{current:n=>({scope,role:n>=3?'viewer':'owner',pin:after(r)})});
  assert.equal((await reconcileOwnerDesignChange(r,'reviewed-apply-1',changed.host)).status,'blocked');assert.equal(changed.counts().closed,1);
  const missing=frame(180,44,2,candidateArtifact);delete missing.state.objects.cta;
  const m=hostFor(r,{frame:missing});assert.equal((await reconcileOwnerDesignChange(r,'reviewed-apply-1',m.host)).status,'blocked');
  const fail=hostFor(r,{closeFail:true});assert.equal((await reconcileOwnerDesignChange(r,'reviewed-apply-1',fail.host)).status,'blocked');
  const alreadyAborted=new AbortController();alreadyAborted.abort();const h=hostFor(r);assert.equal((await reconcileOwnerDesignChange(r,'reviewed-apply-1',h.host,alreadyAborted.signal)).status,'blocked');assert.equal(h.counts().lookups,0);
});
