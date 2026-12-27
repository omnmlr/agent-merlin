/**
 * Shared test/replay harness: actual loopback Core and browser HTTP adapter,
 * with ephemeral local-fixture credentials. Never starts a real model or
 * contacts sponsor APIs. Do not expose this harness as a remote service.
 */
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { CoreStore, createCoreServer, createFixtureAuthenticator } from '@merlin/server';
import { HttpWorkspace } from '../apps/web/src/api.ts';

export interface DemoTokens { owner: string; collaborator: string; viewer: string; outsider: string }
export function newDemoTokens(): DemoTokens {
  return { owner:randomBytes(32).toString('base64url'), collaborator:randomBytes(32).toString('base64url'),
    viewer:randomBytes(32).toString('base64url'), outsider:randomBytes(32).toString('base64url') };
}
export async function openLocalDemo(dbPath=':memory:', tokens=newDemoTokens()) {
  const store=new CoreStore(dbPath);
  const auth=createFixtureAuthenticator([
    {id:'fixture-owner',token:tokens.owner,canCreateProject:true},
    {id:'fixture-collaborator',token:tokens.collaborator},
    {id:'fixture-viewer',token:tokens.viewer},
    {id:'fixture-outsider',token:tokens.outsider},
  ]);
  const core=createCoreServer({store,auth});
  core.server.listen(0,'127.0.0.1');
  try { await once(core.server,'listening'); }
  catch(error){store.close();throw error;}
  const address=core.server.address();
  if(!address||typeof address==='string')throw new Error('Local fixture listener has no port');
  const base='http://127.0.0.1:'+address.port;
  const localFetch:typeof fetch=(input, init)=>{
    const path=String(input);
    if(!path.startsWith('/api/')||path.startsWith('//')||path.includes('\\'))throw new Error('Harness only accepts the local Core API');
    return fetch(base+path,init);
  };
  const client=(token=tokens.owner)=>new HttpWorkspace(token,localFetch);
  async function request(path:string,token:string|undefined,body?:unknown){
    if(!path.startsWith('/api/')&&!path.startsWith('/health'))throw new Error('Unexpected local Core route');
    const res=await fetch(base+path,{headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
    return {status:res.status,body:await res.json() as Record<string,unknown>};
  }
  async function bootstrap(projectId:string){
    return request('/api/projects/'+encodeURIComponent(projectId)+'/fixture/bootstrap-message',tokens.owner,{});
  }
  async function addMember(projectId:string,subjectId:string,role:'collaborator'|'viewer'){
    return request('/api/projects/'+encodeURIComponent(projectId)+'/members',tokens.owner,{subjectId,role});
  }
  let closed=false;
  return {core,store,base,tokens,client,request,bootstrap,addMember,async close(){
    if(closed)return;closed=true;
    try{await core.stop();}finally{store.close();}
  }};
}
