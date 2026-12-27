/** Judge-readable, repeatable actual service evidence through authenticated Core. */
import { randomUUID } from 'node:crypto';
import { openLocalDemo } from './local-demo.ts';
import { runRegression, handleMessage, expectedMessage, freshState } from '@merlin/demo-message-service';
import assert from 'node:assert/strict';

const harness=await openLocalDemo();
try {
  const client=harness.client();
  const project=await client.createProject('Replay · synthetic message service');
  const boot=await harness.bootstrap(project.id);
  assert.equal(boot.status,201);
  let surface=(await client.getProject(project.id)).surfaces[0]!;
  let actual=freshState(), expected=freshState();
  const script=['RESERVE CAMERA','CANCEL','STATUS','RESERVE LIGHTING'];
  for(const message of script){
    const changed=await client.applyAction({id:randomUUID(),projectId:project.id,surfaceId:surface.id,actionId:'fixture.send-message',expectedRevision:surface.revision,input:{message}});
    assert.ok(changed);
    const nextActual=handleMessage(actual,message),nextExpected=expectedMessage(expected,message);
    const observation=(changed.state.turns as Array<{actual:unknown;expected:unknown}>).at(-1)!;
    assert.deepEqual(observation.actual,nextActual);assert.deepEqual(observation.expected,nextExpected);
    actual={reservation:nextActual.reservation};expected={reservation:nextExpected.reservation};
    surface=changed;
  }
  const turns=surface.state.turns;
  const changed=await client.applyAction({id:randomUUID(),projectId:project.id,surfaceId:surface.id,actionId:'fixture.run-regression',expectedRevision:surface.revision,input:{}});
  assert.ok(changed);
  const report=runRegression();
  assert.deepEqual(changed.state.report,report);
  const feedback=await client.appendEvent(project.id,'user.feedback',{
    text:'Cancellation should release the reservation before requesting another item.',
    selection:{projectId:project.id,surfaceId:surface.id,objectId:'reservation-state',surfaceRevision:changed.revision,properties:{actual:changed.state.actualReservation,expected:changed.state.expectedReservation}}
  });
  const proposed=await client.proposeRequirement(project.id,'Preserve cancellation expectation',{kind:'uncompiled-feedback',direction:feedback.payload.text,selection:feedback.payload.selection},[feedback.id]);
  const approved=await client.approveRequirement(project.id,proposed.id);
  const final=await client.getProject(project.id);
  const events=await client.eventsSince(project.id,0);
  assert.equal(events.at(-1)?.seq,final.latestSeq);
  assert.equal(approved.status,'approved');
  assert.equal(approved.spec.kind,'uncompiled-feedback');
  console.log(JSON.stringify({mode:'synthetic_fixture',via:'real authenticated localhost Core via HttpWorkspace',
    script,turns,regression:{passed:report.passed,passedChecks:report.passedChecks,totalChecks:report.totalChecks,failedChecks:report.checks.filter(c=>!c.pass)},
    requirement:{status:approved.status,kind:approved.spec.kind,executable:false},
    committedEvents:events.length,harnessVerified:true,
    note:'An exit status of zero means the evidence harness worked, not that the service regression passed. No live model or sponsor calls occurred.'
  },null,2));
  if(process.argv.includes('--assert')&&!report.passed)process.exitCode=1;
}finally{await harness.close();}
