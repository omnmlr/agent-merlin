import assert from 'node:assert/strict';
import test from 'node:test';
import {admitProjectOutput,ProjectPreviewSession,sha256} from '@merlin/evidence-runtime';
const bytes=Buffer.from('<main><button>Play</button></main>');
const assets=[{path:'/index.html',bytes}];
const approved={projectId:'owned-project',surfaceId:'project-page',title:'Project',sourceCommit:'a'.repeat(40),entry:'/index.html',revision:1,projectRevision:4,files:[{path:'/index.html',sha256:sha256(bytes)}]};
test('project preview admits only exact reviewed local output and copies bytes',()=>{
  const supplied=Buffer.from(bytes);
  const output=admitProjectOutput(approved,[{path:'/index.html',bytes:supplied}]);
  supplied[0]=0;
  assert.deepEqual(output.bundle.resource('/index.html').bytes,bytes);
  assert.equal(output.pin.projectId,'owned-project');assert.equal(output.pin.initialRevision,1);
  assert.equal(output.sourceCommit,approved.sourceCommit);
  assert.equal(output.pin.artifact.sha256,output.bundle.digest);
  assert.throws(()=>admitProjectOutput(approved,[{path:'/index.html',bytes:Buffer.from('changed')}]),/digest/);
  assert.throws(()=>admitProjectOutput(approved,[{path:'/secret.html',bytes}]),/Unapproved/);
  assert.throws(()=>admitProjectOutput({...approved,files:[...approved.files,...approved.files]},[...assets,...assets]),/duplicate/);
  assert.throws(()=>admitProjectOutput({...approved,entry:'https://project.example'},assets),/Invalid bundle/);
  assert.throws(()=>admitProjectOutput(approved,[]),/file count/);
  assert.throws(()=>admitProjectOutput({...approved,sourceCommit:'branch'},assets),/source revision/);
});
test('project preview does not launch when owner authorization fails, and closes',async()=>{
  let calls=0;
  const session=new ProjectPreviewSession({approved,assets,viewport:{width:390,height:700},authorizeOwner:()=>{calls++;return false;}});
  try{await assert.rejects(()=>session.render(),/authorization/);assert.equal(calls,1);}
  finally{await session.close();}
  await assert.rejects(()=>session.render(),/closed|unavailable/);
});
