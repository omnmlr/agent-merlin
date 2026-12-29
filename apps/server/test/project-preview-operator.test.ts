import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {CoreStore} from '../src/store.ts';
import {createFixtureAuthenticator} from '../src/auth.ts';
import {resolveApprovedProjectPreview} from '../src/project-preview-operator.ts';
const sha=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
test('approved project CLI resolves no preview by default, checks exact source output and pinned owner revision',()=>{
 const root=mkdtempSync(join(tmpdir(),'merlin-reviewed-package-'));
 const store=new CoreStore(':memory:');
 const auth=createFixtureAuthenticator([{id:'fixture-owner',token:'private-local-owner-token',canCreateProject:true}]);
 const project=store.createProject('Own reviewed app','fixture-owner');
 const ctx={store,auth};
 const html='<html><head></head><body><button data-merlin-id="safe-choice">Select</button></body></html>';
 const manifest={version:1,sourceCommit:'a'.repeat(40),entry:'/index.html',revision:1,files:[{path:'/index.html',sha256:sha(html)}],replayClickIds:['safe-choice']};
 const raw=JSON.stringify(manifest);
 writeFileSync(join(root,'review-manifest.json'),raw);writeFileSync(join(root,'index.html'),html);
 const env={MERLIN_APPROVED_PREVIEW_DIR:root,MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256:sha(raw),MERLIN_APPROVED_PREVIEW_PROJECT_ID:project.id,MERLIN_APPROVED_PREVIEW_PROJECT_REVISION:String(project.revision),MERLIN_APPROVED_PREVIEW_CANVAS_ORIGIN:'http://127.0.0.1:4711',MERLIN_APPROVED_PREVIEW_STAGING_ROOT:root};
 try{
  assert.equal(resolveApprovedProjectPreview({},ctx),undefined);
  assert.throws(()=>resolveApprovedProjectPreview({MERLIN_APPROVED_PREVIEW_DIR:root},ctx),/Complete/);
  assert.throws(()=>resolveApprovedProjectPreview({...env,MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256:'b'.repeat(64)},ctx),/manifest digest mismatch/);
  assert.throws(()=>resolveApprovedProjectPreview({...env,MERLIN_APPROVED_PREVIEW_PROJECT_REVISION:'100'},ctx),/exact current project revision/);
  const config=resolveApprovedProjectPreview(env,ctx)!;
  assert.equal(config.approved.sourceCommit,'a'.repeat(40));assert.equal(config.ownerId,'fixture-owner');
  assert.deepEqual(config.replayClickIds,['safe-choice']);assert.equal(Buffer.from(config.assets[0]!.bytes).toString(),html);
  writeFileSync(join(root,'index.html'),'tampered');
  assert.throws(()=>resolveApprovedProjectPreview(env,ctx),/output digest mismatch/);
  rmSync(join(root,'index.html'));writeFileSync(join(root,'other.html'),html);symlinkSync(join(root,'other.html'),join(root,'index.html'));
  assert.throws(()=>resolveApprovedProjectPreview(env,ctx),/ordinary exact files/);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

