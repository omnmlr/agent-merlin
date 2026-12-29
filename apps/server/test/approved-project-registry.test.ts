import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync,realpathSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {request} from 'node:http';
import {execFileSync} from 'node:child_process';
import {CoreStore} from '../src/store.ts';
import {createCoreServer} from '../src/server.ts';
import {createFixtureAuthenticator} from '../src/auth.ts';
import {createHostedOwnerReviewAuthenticator,hostedReviewIdentity} from '../src/owner-review-auth.ts';
import {parseHostedApprovedProjects,enrollHostedApprovedProjects} from '../src/owner-review-projects.ts';
const sha=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const script=fileURLToPath(new URL('../../../scripts/package-reviewed-project.mjs',import.meta.url));
function packageDemo(root:string,name:string,text:string,commit:string){
 const html='<html><head></head><body><h1>'+text+'</h1><button>Keep exploring</button></body></html>';
 const source=join(root,name+'.html'),metadata=join(root,name+'.json'),output=join(root,name);
 writeFileSync(source,html);writeFileSync(metadata,JSON.stringify({sourceCommit:commit.repeat(40),sha256:sha(html),revision:1,replayClickIds:[]}));
 execFileSync(process.execPath,[script,metadata,source,output],{stdio:'ignore'});
 return {title:name,bundleDirectory:output,manifestSha256:sha(readFileSync(join(output,'review-manifest.json'))),html};
}
function directory(value:unknown){assert.equal(typeof value,'string');return realpathSync(value as string);}
test('hosted registry accepts only distinct separately reviewed directories and exact builds; failed enrollment creates no project',()=>{
 const root=mkdtempSync(join(tmpdir(),'merlin-multi-review-'));const staging=join(root,'staging');mkdirSync(staging,{mode:0o700});
 const a=packageDemo(root,'Studio','Studio approved build','a'),b=packageDemo(root,'Portfolio','Portfolio approved build','b');
 const descriptor={version:2,stagingRoot:staging,projects:[{title:a.title,bundleDirectory:a.bundleDirectory,manifestSha256:a.manifestSha256},{title:b.title,bundleDirectory:b.bundleDirectory,manifestSha256:b.manifestSha256}]};
 const store=new CoreStore(':memory:');const reviewId=randomBytes(16).toString('hex'),owner=hostedReviewIdentity(reviewId),now=Date.now();
 const origin='https://merlin-private-test.sprites.app';const auth=createHostedOwnerReviewAuthenticator({origin,reviewId,codeSha256:sha('safe-local-test'),expiresAt:now+60_000,codeExpiresAt:now+30_000});
 try{
  const parsed=parseHostedApprovedProjects(descriptor,directory);
  assert.equal(parsed.projects.length,2);
  const v1=parseHostedApprovedProjects({version:1,stagingRoot:staging,bundleDirectory:a.bundleDirectory,manifestSha256:a.manifestSha256},directory);assert.equal(v1.projects[0]!.title,'OpenChess');
  for(const invalid of [
   {...descriptor,projects:[descriptor.projects[0],{...descriptor.projects[1],title:'studio'}]},
   {...descriptor,projects:[descriptor.projects[0],{...descriptor.projects[1],bundleDirectory:a.bundleDirectory}]},
   {...descriptor,projects:[{...descriptor.projects[0],bundleDirectory:staging}]},
   {...descriptor,projects:[{...descriptor.projects[0],url:'https://example.invalid'}]},
   {...descriptor,projects:[]},
  ])assert.throws(()=>parseHostedApprovedProjects(invalid,directory));
  const bad=[parsed.projects[0]!,{...parsed.projects[1]!,manifestSha256:'0'.repeat(64)}];
  assert.throws(()=>enrollHostedApprovedProjects({store,auth,owner,projects:bad,staging,origin}),/manifest digest mismatch/);
  assert.equal(store.listProjects(owner.id,owner.authScope).length,0);
  const actual=enrollHostedApprovedProjects({store,auth,owner,projects:parsed.projects,staging,origin});
  assert.equal(actual.length,2);assert.equal(actual[0]!.approved.title,'Studio');assert.equal(actual[1]!.approved.title,'Portfolio');
  const repeat=enrollHostedApprovedProjects({store,auth,owner,projects:parsed.projects,staging,origin});
  assert.deepEqual(repeat.map(p=>p.approved.projectId),actual.map(p=>p.approved.projectId));
  assert.throws(()=>enrollHostedApprovedProjects({store,auth,owner,projects:parsed.projects.slice(0,1),staging,origin}),/unapproved/);
 }finally{auth.revoke();store.close();rmSync(root,{recursive:true,force:true});}
});
test('two separate owner previews retain exact per-project tickets and deny unregistered and foreign scopes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'merlin-multi-fixture-'));const staging=join(root,'staging');mkdirSync(staging,{mode:0o700});
 const a=packageDemo(root,'Studio','Studio approved build','a'),b=packageDemo(root,'Portfolio','Portfolio approved build','b');
 const store=new CoreStore(':memory:'),owner='owner-local',foreign='other-owner',token='local-owner-token-here-123',otherToken='another-owner-token-here-123';
 const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true},{id:foreign,token:otherToken,canCreateProject:true}]);
 const pa=store.createProject('Studio',owner),pb=store.createProject('Portfolio',owner),unreviewed=store.createProject('Unreviewed',owner),other=store.createProject('Foreign',foreign);
 const origin='http://127.0.0.1:4711';
 const config=(project:{id:string;revision:number;title:string},html:string,sourceCommit:string)=>({ownerId:owner,canvasOrigin:origin,stagingRoot:staging,allowReviewedScripts:false,approved:{projectId:project.id,projectRevision:project.revision,revision:1,surfaceId:'approved-site-preview',title:project.title,entry:'/index.html',sourceCommit,files:[{path:'/index.html',sha256:sha(html)}]},assets:[{path:'/index.html',bytes:Buffer.from(html)}]});
 const core=createCoreServer({store,auth,projectPreviews:[config(pa,a.html,'a'.repeat(40)),config(pb,b.html,'b'.repeat(40))]});
 try{
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const address=core.server.address();assert(address&&typeof address==='object');
  const base='http://127.0.0.1:'+address.port;
  const get=(path:string,bearer=token,cookie?:string)=>fetch(base+path,{headers:{authorization:'Bearer '+bearer,...(cookie?{cookie}:{})}});
  const post=(project:string,operation:string,body:unknown={},bearer=token)=>fetch(base+'/api/projects/'+project+'/project-preview/'+operation,{method:'POST',headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await get('/api/projects/'+other.id+'/project-preview')).status,404);
  assert.equal((await get('/api/projects/'+pa.id+'/project-preview',otherToken)).status,404);
  assert.deepEqual(await (await get('/api/projects/'+unreviewed.id+'/project-preview')).json(),{enabled:false,mode:'disabled'});
  assert.equal((await post(unreviewed.id,'open')).status,404);
  assert.equal((await post(pa.id,'open',{url:'https://invalid.example'})).status,400);
  const ra=await post(pa.id,'open'),rb=await post(pb.id,'open');assert.equal(ra.status,200);assert.equal(rb.status,200);
  const va=await ra.json(),vb=await rb.json(),ca=ra.headers.get('set-cookie')!.split(';')[0]!,cb=rb.headers.get('set-cookie')!.split(';')[0]!;
  assert.notEqual(va.pin.projectId,vb.pin.projectId);assert.notEqual(va.pin.sha256,vb.pin.sha256);assert.notEqual(ca,cb);
  assert.equal(await (await get(va.uri,token,ca)).text(),a.html);
  assert.equal(await (await get(vb.uri,token,cb)).text(),b.html);
  assert.equal((await get(vb.uri,token,ca)).status,403);
  assert.equal((await get(va.uri,token,cb)).status,403);
  assert.equal((await get(vb.uri.replace(pb.id,pa.id),token,cb)).status,403);
  assert.equal((await get(va.uri.replace('index.html','secret.env'),token,ca)).status,404);
  assert.equal((await post(pa.id,'close')).status,200);
  assert.equal((await get(va.uri,token,ca)).status,403);
  assert.equal((await get(vb.uri,token,cb)).status,200);
 }finally{await core.stop();store.close();rmSync(root,{recursive:true,force:true});}
});

