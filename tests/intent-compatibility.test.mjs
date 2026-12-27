/**
 * Integration compatibility witnesses, not a production evidence authority.
 * These are original synthetic Astra fixtures, re-bound to canonical shared
 * artifact references on cloned inputs. No model, deployment or provider.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ProtocolError,parseProject,parseSurface,parseSelection,parseEvent,parseRequirement,
  parseArtifactRef,assertSelectionRevision,validateActionRequest,
} from '@merlin/protocol';
import { compileIntent,verifyRequirement } from '@merlin/intent';
import {chartInput,reservationInput} from '../packages/intent/test/fixtures/captures.mjs';
import {driverFor,nextBuild} from '../packages/intent/test/fixtures/replay.mjs';
import {openLocalDemo} from '../scripts/local-demo.ts';

function canonicalFixture(capture){
  const copy=structuredClone(capture);
  // Astra's offline fixtures use fixture://; the shared v0 protocol only
  // accepts supported inert references. Do not interpret either as fetch authority.
  copy.surface.artifact.uri='artifact://harbor/v6';
  copy.observation.payload.artifact.uri='artifact://harbor/v6';
  return copy;
}
function checkedCapture(capture){
  const project=parseProject(capture.project),surface=parseSurface(capture.surface),selection=parseSelection(capture.selection);
  assertSelectionRevision(surface,selection);
  assert.equal(surface.projectId,project.id);
  const observed=parseEvent(capture.observation),corrected=parseEvent(capture.correction);
  assert.equal(observed.projectId,project.id);
  assert.equal(corrected.projectId,project.id);
  parseArtifactRef(observed.payload.artifact);
  for(const step of observed.payload.steps)validateActionRequest({...surface,revision:step.request.expectedRevision},step.request);
  if(capture.answer)parseEvent(capture.answer);
  for(const req of capture.requirements??[])parseRequirement(req);
  return capture;
}
function compiled(input){
  const proposal=compileIntent(checkedCapture(input));
  assert.equal(proposal.status,'proposed',proposal.message);
  return proposal.requirement;
}
function canonicalCandidate(){
  const pin=nextBuild();
  pin.artifact.uri='artifact://harbor/v8';
  parseArtifactRef(pin.artifact);
  return pin;
}
function checkedDriver(kind,version){
  const raw=driverFor(kind,version);
  return {
    reset:(setup,pin)=>raw.reset(setup,pin),
    observe:()=>parseSurface(raw.observe()),
    act:(request)=>{
      validateActionRequest(parseSurface(raw.observe()),request);
      return raw.act(request);
    },
  };
}

test('canonical shared v0 chart and simulator captures, plans and independent replay interoperate',async()=>{
  for(const [capture,kind] of [[chartInput(),'preview'],[reservationInput(),'simulator']]){
    const req=parseRequirement(compiled(canonicalFixture(capture)));
    assert.equal(req.status,'proposed');
    assert.equal(req.spec.format,'merlin.intent/v0');
    // Synthetic owner approval only. The runtime must load server-owned approved
    // evidence and will assign its own immutable requirement identity.
    const approved=parseRequirement({...req,id:'core-owned-fixture-id',status:'approved'});
    for(const [version,want] of [['original','failed'],['fixed','passed'],['regression','failed']]){
      const result=await verifyRequirement(approved,canonicalCandidate(),checkedDriver(kind,version));
      assert.equal(result.status,want,result.message);
    }
  }
});

test('shared boundary rejects unsupported URI, noncanonical identifiers and extra fields even when structural intent input is broader',()=>{
  const original=chartInput();
  assert.equal(compileIntent(original).status,'proposed'); // offline-only fixture
  assert.throws(()=>checkedCapture(original),ProtocolError);
  const unusual=canonicalFixture(chartInput());
  const foreign='unicode-é/scope';
  for(const key of ['project','surface','selection','observation','correction']){
    if(key==='project')unusual[key].id=foreign;
    else unusual[key].projectId=foreign;
  }
  assert.throws(()=>checkedCapture(unusual),ProtocolError);
  const extra=canonicalFixture(chartInput());extra.surface.unexpected=true;
  assert.throws(()=>checkedCapture(extra),ProtocolError);
});

test('long correction text cannot be used directly as a shared display title; a bounded independent title preserves the plan',async()=>{
  const long=canonicalFixture(chartInput('Preference: '+ 'retain a handmade feel '.repeat(18)));
  const req=compiled(long);
  assert.ok(req.title.length>300);
  assert.throws(()=>parseRequirement(req),ProtocolError);
  // Title is display metadata, not the recorded correction or hashed plan.
  const bounded=parseRequirement({...req,title:'Preserve the recorded aesthetic preference',status:'approved'});
  assert.deepEqual(bounded.spec,req.spec);
  assert.equal(bounded.spec.correction.text,long.correction.payload.text);
});

test('legacy approved uncompiled feedback is not an executable intent constraint',()=>{
  const input=canonicalFixture(chartInput());
  const uncompiled=parseRequirement({id:'old-evidence',projectId:input.project.id,title:'Historical direction',status:'approved',
    evidenceIds:['old-feedback'],spec:{kind:'uncompiled-feedback',direction:'Keep historical direction',selection:input.selection}});
  // Host must supply the complete active compiled-intent set, not coerce
  // an uncompiled historic correction into an executable assertion.
  assert.notEqual(uncompiled.spec.format,'merlin.intent/v0');
  const result=compileIntent(checkedCapture({...input,requirements:[uncompiled]}));
  assert.equal(result.status,'rejected');
  const relevant=[uncompiled].filter(req=>req.status==='approved'&&req.spec.format==='merlin.intent/v0');
  assert.equal(compileIntent(checkedCapture({...input,requirements:relevant})).status,'proposed');
});

test('generic Core user ingress rejects intent-specific actor events; trusted evidence runtime is required',async t=>{
  const demo=await openLocalDemo();t.after(()=>demo.close());
  const owner=demo.client(),p=await owner.createProject('Synthetic intent compatibility');
  const before=await owner.getProject(p.id);
  // Do not weaken public user.* ingress or manufacture privileged observation
  // receipts via the generic route. A future evidence endpoint owns them.
  for(const type of ['intent.corrected','intent.answered','intent.reviewed','intent.observed']){
    await assert.rejects(owner.appendEvent(p.id,type,{text:'Synthetic event attempt'}),error=>error.status===400&&error.code==='invalid_event_type');
  }
  assert.deepEqual(await owner.getProject(p.id),before);
});
