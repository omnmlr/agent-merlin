/**
 * Seed one synthetic local workspace through authenticated Core HTTP.
 * Owner token comes only from the caller's environment and is never printed.
 */
import { parseProject, parseSurface } from '@merlin/protocol';
const token=process.env.MERLIN_OWNER_TOKEN;
if(!token||token.length<16)throw new Error('Set a local MERLIN_OWNER_TOKEN first (see docs/integration-demo.md).');
const port=Number(process.env.MERLIN_PORT??'8787');
if(!Number.isSafeInteger(port)||port<1||port>65535)throw new Error('MERLIN_PORT must identify a local running listener');
const base='http://127.0.0.1:'+port;
const health=await fetch(base+'/health',{signal:AbortSignal.timeout(3000)});
if(!health.ok)throw new Error('Local Core is unavailable.');
const ready=await health.json();
if(ready.authMode!=='local-fixture'||ready.fixture!==true)throw new Error('Seed refused: endpoint is not an explicit local fixture.');
async function api(path,body){
  const response=await fetch(base+path,{headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw new Error('Local Core request failed with HTTP '+response.status);
  return response.json();
}
const title='Studio reservation — synthetic fixture';
const {projects}=await api('/api/projects');
const matches=projects.filter(p=>p.title===title);
if(matches.length>1)throw new Error('Multiple fixture projects have the same title; select one explicitly.');
const result=matches[0]??(await api('/api/projects',{title})).project;
const project=parseProject({id:result.id,title:result.title,revision:result.revision});
const boot=await api('/api/projects/'+encodeURIComponent(project.id)+'/fixture/bootstrap-message',{});
const surface=parseSurface(boot.surface);
console.log(JSON.stringify({mode:'synthetic_fixture',projectId:project.id,surfaceId:surface.id,reused:boot.replayed===true},null,2));
console.log('Open http://127.0.0.1:4711, select Connect, and enter your local owner token. No live agent is connected.');
