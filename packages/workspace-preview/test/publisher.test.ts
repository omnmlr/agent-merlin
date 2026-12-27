import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, linkSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { parseArtifactRef, parseSurface } from '@merlin/protocol';
import { PreviewPublisher, makePreviewSurface, openLoopbackPreview, PREVIEW_LIMITS } from '../src/index.ts';

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'merlin-preview-test-'));
  const dir = join(root, 'agent-build');
  mkdirSync(join(dir, 'assets'), {recursive:true});
  writeFileSync(join(dir, 'assets', 'style.css'), 'button{color:teal}');
  writeFileSync(join(dir, 'index.html'), '<!doctype html><link rel="stylesheet" href="assets/style.css"><button>Before</button>');
  const publisher = new PreviewPublisher(root);
  publisher.registerProject({projectId:'project-a',relativeBuildDirectory:'agent-build'});
  return {root,dir,publisher,close:()=>rmSync(root,{recursive:true,force:true})};
}
test('canonical manifest, real file SHA checks, shared protocol descriptor and immutable pins', () => {
  const f=fixture();
  try {
    const r0=f.publisher.publish({projectId:'project-a',revision:0,requiredFiles:['assets/style.css']});
    const canonical=f.publisher.manifestBytes(r0.pin)!;
    assert.equal(hash(canonical),r0.pin.sha256);
    const decoded=JSON.parse(canonical.toString());
    assert.equal(decoded.version,1); assert.equal(decoded.scriptMode,'disabled');
    assert.deepEqual(decoded.files.map((x:{path:string})=>x.path),['assets/style.css','index.html']);
    for (const file of decoded.files) {
      const bytes=f.publisher.readPinned(r0.pin,file.path)!;
      assert.equal(bytes.length,file.bytes); assert.equal(hash(bytes),file.sha256);
    }
    assert.deepEqual(parseArtifactRef(r0.artifact),r0.artifact);
    const surface=makePreviewSurface(f.publisher,r0.pin,{surfaceId:'agent-preview',title:'Local generated preview'});
    assert.deepEqual(parseSurface(surface),surface);
    assert.equal(surface.revision,0);
    assert.equal(surface.artifact?.kind,'static-preview-manifest');
    assert.equal(surface.artifact?.uri,`/preview/project-a/0/${r0.pin.sha256}/index.html`);
    assert.equal(f.publisher.publish({projectId:'project-a',revision:0}).artifact.id,r0.artifact.id);
    // Copies returned from accessors cannot mutate stored bytes.
    canonical.fill(0); f.publisher.readPinned(r0.pin,'index.html')!.fill(0);
    assert.match(f.publisher.readPinned(r0.pin,'index.html')!.toString(),/Before/);
    writeFileSync(join(f.dir,'index.html'), '<button>After</button>');
    assert.throws(()=>f.publisher.publish({projectId:'project-a',revision:0}),/revision_already_pinned/);
    const r1=f.publisher.publish({projectId:'project-a',revision:1});
    assert.notEqual(r1.pin.sha256,r0.pin.sha256);
    assert.notEqual(r1.artifact.id,r0.artifact.id);
    assert.match(f.publisher.readPinned(r0.pin,'index.html')!.toString(),/Before/);
    assert.match(f.publisher.readPinned(r1.pin,'index.html')!.toString(),/After/);
    assert.equal(f.publisher.lookup({...r1.pin,sha256:r0.pin.sha256}),undefined);
    assert.equal(f.publisher.lookup({...r0.pin,projectId:'project-b'}),undefined);
    f.publisher.removeProject('project-a');
    assert.equal(f.publisher.lookup(r0.pin),undefined);
  } finally { f.close(); }
});

test('determinism across host directory and file creation order; supports preview.html entry', () => {
  const a=mkdtempSync(join(tmpdir(),'merlin-publish-a-'));
  const b=mkdtempSync(join(tmpdir(),'merlin-publish-b-'));
  try {
    const list=[['z.css','b'],['preview.html','<title>Fixture only</title>'],['a.js','a']] as const;
    for(const [root,entries] of [[a,list],[b,[...list].reverse()]] as const) {
      mkdirSync(join(root,'build'));
      for(const [file,data] of entries) writeFileSync(join(root,'build',file),data);
    }
    const pa=new PreviewPublisher(a); const pb=new PreviewPublisher(b);
    for(const p of [pa,pb]) p.registerProject({projectId:'same',relativeBuildDirectory:'build',entrypoint:'preview.html'});
    const aa=pa.publish({projectId:'same',revision:7}); const bb=pb.publish({projectId:'same',revision:7});
    assert.deepEqual(aa,bb); assert.deepEqual(pa.manifestBytes(aa.pin),pb.manifestBytes(bb.pin));
  } finally { rmSync(a,{recursive:true,force:true}); rmSync(b,{recursive:true,force:true}); }
});

test('missing assets, registration and path scope fail closed without partial publications', () => {
  const f=fixture();
  try {
    assert.throws(()=>f.publisher.publish({projectId:'project-b',revision:0}),/unregistered_project/);
    assert.throws(()=>f.publisher.registerProject({projectId:'escape',relativeBuildDirectory:'../outside'}),/invalid_registration/);
    assert.throws(()=>f.publisher.registerProject({projectId:'escape',relativeBuildDirectory:'/etc'}),/invalid_registration/);
    assert.throws(()=>f.publisher.registerProject({projectId:'overlap',relativeBuildDirectory:'agent-build'}),/overlapping_project_directory/);
    assert.throws(()=>f.publisher.registerProject({projectId:'nest',relativeBuildDirectory:'agent-build/assets'}),/overlapping_project_directory/);
    assert.throws(()=>f.publisher.registerProject({projectId:'project-a',relativeBuildDirectory:'agent-build/assets'}),/registration_conflict/);
    assert.throws(()=>f.publisher.publish({projectId:'project-a',revision:0,requiredFiles:['missing.css']}),/missing_build_output/);
    rmSync(join(f.dir,'index.html'));
    assert.throws(()=>f.publisher.publish({projectId:'project-a',revision:0}),/missing_build_output/);
    writeFileSync(join(f.dir,'index.html'), '<title>Recovered</title>');
    const recovered=f.publisher.publish({projectId:'project-a',revision:0});
    assert.equal(f.publisher.readPinned(recovered.pin,'missing.css'),undefined);
    assert.equal(f.publisher.readPinned(recovered.pin,'../private.txt'),undefined);
    assert.equal(f.publisher.readPinned(recovered.pin,'assets/%2e%2e/index.html'),undefined);
  } finally { f.close(); }
});

test('refuses symlinks, linked files, hidden files, non-static types and oversize files', () => {
  const f=fixture();
  try {
    const external=join(f.root,'private.html'); writeFileSync(external,'private');
    let path=join(f.dir,'bad.html');
    symlinkSync(external,path);
    assert.throws(()=>f.publisher.publish({projectId:'project-a',revision:0}),/unsafe_build_entry/);
    rmSync(path);
    linkSync(external,path);
    assert.throws(()=>f.publisher.publish({projectId:'project-a',revision:0}),/unsafe_file/);
    rmSync(path);
    path=join(f.dir,'.env'); writeFileSync(path,'not a credential');
    assert.throws(()=>f.publisher.publish({projectId:'project-a',revision:0}),/unsafe_build_entry/);
    rmSync(path);
    path=join(f.dir,'source.ts'); writeFileSync(path,'const n=0;');
    assert.throws(()=>f.publisher.publish({projectId:'project-a',revision:0}),/unsupported_build_entry/);
    rmSync(path);
    path=join(f.dir,'large.png'); writeFileSync(path,''); truncateSync(path,PREVIEW_LIMITS.fileBytes+1);
    assert.throws(()=>f.publisher.publish({projectId:'project-a',revision:0}),/preview_size_limit/);
    rmSync(path);
    const symlinkDir=join(f.root,'other'); symlinkSync(f.dir,symlinkDir,'dir');
    assert.throws(()=>f.publisher.registerProject({projectId:'symlinked',relativeBuildDirectory:'other'}),/unsafe_directory/);
  } finally { f.close(); }
});

test('real loopback HTTP requires authorization on each exact pin and returns immutable bytes', async () => {
  const f=fixture();
  const one=f.publisher.publish({projectId:'project-a',revision:1});
  writeFileSync(join(f.dir,'index.html'),'<button>After</button>');
  const two=f.publisher.publish({projectId:'project-a',revision:2});
  const seen: string[]=[];
  const server=await openLoopbackPreview({publisher:f.publisher,authorize:(req,pin)=>{
    seen.push(`${pin.projectId}:${pin.revision}`);
    return req.headers['x-synthetic-preview-access']==='fixture' && pin.projectId==='project-a';
  }});
  const headers={'x-synthetic-preview-access':'fixture'};
  const get=(path:string,init:RequestInit={})=>fetch(server.origin+path,{headers,...init});
  const raw=(path:string)=>new Promise<{status:number;body:string}>((res,rej)=>{
    const req=httpRequest(server.origin,{path,headers},response=>{
      let body='';response.setEncoding('utf8');response.on('data',data=>body+=data);
      response.on('end',()=>res({status:response.statusCode??0,body}));
    });req.on('error',rej);req.end();
  });
  try {
    const uri=one.artifact.uri;
    assert.equal((await fetch(server.origin+uri)).status,403);
    const old=await get(uri); assert.equal(old.status,200); assert.match(await old.text(),/Before/);
    assert.match(old.headers.get('content-security-policy')??'',/sandbox;/);
    assert.match(old.headers.get('content-security-policy')??'',/script-src 'none'/);
    assert.match(old.headers.get('content-security-policy')??'',/connect-src 'none'/);
    assert.match(old.headers.get('content-security-policy')??'',new RegExp(one.pin.sha256));
    assert.equal(old.headers.get('cache-control'),'private, no-store');
    assert.equal(old.headers.get('x-content-type-options'),'nosniff');
    const after=await get(two.artifact.uri); assert.match(await after.text(),/After/);
    const style=uri.replace('index.html','assets/style.css');
    assert.equal((await get(style)).headers.get('content-type'),'text/css; charset=utf-8');
    assert.ok(seen.filter(x=>x==='project-a:1').length>=3);
    const head=await get(uri,{method:'HEAD'}); assert.equal(head.status,200); assert.equal(await head.text(),'');
    assert.equal((await get(uri,{method:'POST'})).status,405);
    assert.equal((await get(uri.replace('index.html','missing.css'))).status,404);
    assert.equal((await get(uri.replace('/1/','/2/'))).status,404);
    assert.equal((await get(uri.replace('project-a','project-b'))).status,403);
    for(const path of [uri+'?extra=1',uri.replace('index.html','../private.html'),uri.replace('index.html','%2e%2e/private.html'),uri.replace('index.html','assets%2fstyle.css'),uri.replace('/1/','/01/')]) {
      assert.equal((await raw(path)).status,404,path);
    }
    assert.equal((await get('/outside')).status,404);
  } finally { await server.close(); f.close(); }
});
