#!/usr/bin/env node
/** Local acceptance test of the actual private review entrypoint; no provider calls. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

const script=fileURLToPath(new URL('./run-private-review.mjs',import.meta.url));
const withByok=process.argv.length===3&&process.argv[2]==='--owner-byok';
if(process.argv.length!==2&&!withByok)throw Error('Only --owner-byok is supported.');
const state=mkdtempSync(join(tmpdir(),'merlin-owner-review-acceptance-'));
const token=randomBytes(32).toString('base64url');
writeFileSync(join(state,'owner-token'),token,{mode:0o600});
const auth={Authorization:'Bearer '+token,'Content-Type':'application/json'};
let child;
async function port(){const server=createServer().listen(0,'127.0.0.1');await once(server,'listening');const n=server.address().port;server.close();await once(server,'close');return n;}
const corePort=await port();let webPort=await port();while(webPort===corePort)webPort=await port();
const base='http://127.0.0.1:'+webPort;
async function launch(){
  child=spawn(process.execPath,[script,'--owner-review','--state-dir',state,...(withByok?['--owner-byok']:[]),'--core-port',String(corePort),'--web-port',String(webPort)],{stdio:['ignore','pipe','pipe']});
  let lines=''; child.stdout.on('data',d=>{lines+=d.toString();});
  for(let i=0;i<120;i++){
    if(child.exitCode!==null||child.signalCode!==null)throw Error('Private review exited during startup.');
    if(lines.includes('\n')){let h;try{h=JSON.parse(lines.split('\n')[0]);}catch{}if(h?.verified){assert.equal(h.actualWebProxyVerified,true);assert.equal(h.noPublicListener,true);assert.equal(h.ownerBYOKRequested,withByok);return h;}}
    await sleep(100);
  }
  throw Error('Private review startup timeout.');
}
async function stop(){if(!child)return;const cp=child;child=null;if(cp.exitCode===null&&cp.signalCode===null){const exited=once(cp,'exit');cp.kill('SIGTERM');await Promise.race([exited,sleep(5000)]);if(cp.exitCode===null&&cp.signalCode===null){cp.kill('SIGKILL');await exited;}}}
async function req(path,opts={}){return fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(2000),...opts});}
async function read(path){const res=await req(path,{headers:auth});assert.equal(res.status,200);return res.json();}
async function modelStatus(id){const res=await read('/api/projects/'+encodeURIComponent(id)+'/model/status');assert.equal(res.enabled,true);assert.equal(res.mode,'owner-byok');assert.equal(res.source,'provider');assert.equal(res.state,'disconnected');assert.equal(res.verified,false);}
try{
  await launch();
  const html=await req('/');assert.equal(html.status,200);assert.match(await html.text(),/<html/i);
  const denied=await req('/api/projects');assert.ok([401,403].includes(denied.status));
  assert.deepEqual((await read('/api/projects')).projects,[]); // No sample workspace is seeded.
  const created=await req('/api/projects',{method:'POST',headers:auth,body:JSON.stringify({title:'Private review acceptance workspace'})});
  assert.ok(created.ok);const {project}=await created.json();assert.ok(project.id);
  assert.equal((await read('/api/projects/'+encodeURIComponent(project.id))).project.title,'Private review acceptance workspace');
  if(withByok)await modelStatus(project.id);
  await stop();
  for(const p of [corePort,webPort])await assert.rejects(fetch('http://127.0.0.1:'+p,{signal:AbortSignal.timeout(1000)}));
  assert.equal(existsSync(join(state,'.private-review.lock')),false);
  const resumed=await launch();
  if(withByok){assert.equal(resumed.ownerBYOKRouteVerified,true);await modelStatus(project.id);}
  const roundtrip=await read('/api/projects/'+encodeURIComponent(project.id));assert.equal(roundtrip.project.id,project.id);assert.equal(roundtrip.project.title,'Private review acceptance workspace');
  console.log(JSON.stringify({status:'pass',privateBuiltWeb:true,authenticatedSameOriginApi:true,rejectsUnauthenticated:true,startsBlank:true,localWorkspaceSurvivesActualProcessRestart:true,ownerBYOKAdmissionVerified:withByok,liveInferenceCalls:0,flyDeployment:false,connectorCalls:0}));
}finally{await stop();rmSync(state,{recursive:true,force:true});}
