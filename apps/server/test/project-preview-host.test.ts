import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { sha256 } from '@merlin/evidence-runtime';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';

async function reservePort(){
  const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert(address&&typeof address==='object');await new Promise<void>(resolve=>server.close(()=>resolve()));return address.port;
}
test('explicit owner local site serves exact HTML/CSS bytes with scoped ticket; no arbitrary URL or other project',async()=>{
  const store=new CoreStore(':memory:'),owner='local-owner',token='local-'+randomUUID(),other='other-'+randomUUID();
  const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true},{id:'viewer',token:other}]);
  const project=store.createProject('Owned site',owner);
  store.setMember(project.id,owner,'viewer','viewer');
  const revision=store.getProject(project.id).revision;
  const root=mkdtempSync(join(tmpdir(),'merlin-owned-site-')),port=await reservePort(),origin='http://127.0.0.1:'+port;
  const files=[{path:'/index.html',bytes:Buffer.from('<!doctype html><link rel="stylesheet" href="site.css"><details><summary>Open</summary>Real local content</details>')},{path:'/site.css',bytes:Buffer.from('details{margin:10px}') }];
  const core=createCoreServer({store,auth,projectPreview:{ownerId:owner,canvasOrigin:origin,stagingRoot:root,
    approved:{projectId:project.id,surfaceId:'site-preview',title:'Owned site',sourceCommit:'a'.repeat(40),entry:'/index.html',revision:1,projectRevision:revision,files:files.map(f=>({path:f.path,sha256:sha256(f.bytes)}))},assets:files}});
  core.server.listen(port,'127.0.0.1');await once(core.server,'listening');
  const base=origin+'/api/projects/'+project.id+'/project-preview';
  const get=(url:string,authorization:string)=>fetch(url,{headers:{authorization:'Bearer '+authorization}});
  const post=(suffix:string,body:unknown,authorization=token)=>fetch(base+suffix,{method:'POST',headers:{authorization:'Bearer '+authorization,'content-type':'application/json'},body:JSON.stringify(body)});
  try{
    assert.deepEqual(await (await get(base,token)).json(),{enabled:true,mode:'approved-local-site'});
    assert.equal((await get(base,other)).status,403);
    assert.equal((await post('/open',{url:'https://invalid.example'})).status,400);
    assert.equal((await post('/render',{width:0,height:720})).status,400);
    assert.equal((await post('/select',{frameDigest:'a'.repeat(64),x:1,y:1})).status,409);
    const opened=await post('/open',{});assert.equal(opened.status,200);
    const result=await opened.json() as {uri:string;scriptMode:string;pin:{sha256:string}};
    assert.equal(result.scriptMode,'disabled');
    assert.match(result.uri,/^\/preview\//);
    const cookie=opened.headers.get('set-cookie');assert(cookie);assert.match(cookie,/HttpOnly; SameSite=Strict/);
    const headers={cookie:cookie.split(';')[0]!};
    assert.equal((await fetch(origin+result.uri)).status,403);
    const page=await fetch(origin+result.uri,{headers});assert.equal(page.status,200);assert.equal(await page.text(),files[0]!.bytes.toString());
    assert.match(page.headers.get('content-security-policy')??'',/script-src 'none'/);
    assert.match(page.headers.get('content-security-policy')??'',/connect-src 'none'/);
    const css=await fetch(origin+result.uri.replace('index.html','site.css'),{headers});assert.equal(css.status,200);assert.equal(await css.text(),files[1]!.bytes.toString());
    assert.equal((await fetch(origin+result.uri.replace('index.html','not-reviewed.js'),{headers})).status,404);
    assert.equal((await post('/close',{})).status,200);
    assert.equal((await fetch(origin+result.uri,{headers})).status,403);
  }finally{await core.stop();store.close();rmSync(root,{recursive:true,force:true});}
});
