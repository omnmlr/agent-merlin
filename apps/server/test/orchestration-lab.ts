import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync,mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { ObservedTurn, SchedulingPolicy } from '@merlin/intelligence';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { createCoreServer } from '../src/server.ts';
import type { CoreServerOptions, OrchestrationConfig, OwnerRequest, WorkspaceStatus } from '../src/server.ts';
import { CoreStore } from '../src/store.ts';
import type { Event } from '../src/types.ts';

const fake=fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url));
export function selected(s:WorkspaceStatus,jobId:string):ObservedTurn {
  const t=s.tasks.find(a=>a.jobId===jobId);
  assert(t?.sessionId && t.threadId && t.turnId,JSON.stringify(s));
  return {jobId,sessionId:t.sessionId,threadId:t.threadId,turnId:t.turnId};
}

export function configuration(root:string,projectId:string,ownerId:string,html?:string[],flags='') {
  const directory=(name:string)=>join(root,name);
  const policy:SchedulingPolicy={mode:'fixture',scope:'controlled-lab',maxTasks:20,maxConcurrent:2,maxTurns:16,
    maxInstructions:20,maxInputBytes:48000,maxDurationMs:180000,maxReadbacks:3,maxResumes:4,
    unitsPerInstruction:0,maxProviderUnits:0};
  const owner={id:ownerId,canCreateProject:false};
  const orchestration:OrchestrationConfig={projectId,owner,policy,database:join(root,'journal','tasks.sqlite'),
    grant:{refresh:async()=>owner,current:()=>true},
    workers:[{workerId:'studio',resource:'website',capabilities:html?['website','revise','rebuild']:['audit']},
      {workerId:'inspector',resource:'inspector',capabilities:['audit']}]};
  const workers=orchestration.workers.map(({workerId})=>({
    projectId,workerId,workspaceRoot:directory(workerId),command:process.execPath,args:[fake],
    fixtureEnv:{FIXTURE_STATE_PATH:join(root,'sessions',workerId+'.json'),FIXTURE_TRACE_PATH:join(root,'sessions',workerId+'.jsonl'),FIXTURE_FLAGS:flags},
    requestTimeoutMs:5000,
  }));
  return {
    managedAgents:{mode:'fixture' as const,stateDirectory:directory('sessions'),workers},orchestration,
    ...(html?{previewHost:{stagingRoot:directory('stage'),canvasOrigin:'http://127.0.0.1:4711'},
      intentEvidence:{mode:'fixture' as const,chromiumPath:process.env.CHROMIUM_PATH,projects:[
        {projectId,ownerId,workerId:'studio',viewport:{width:800,height:480},approvedHtmlSha256:html,
          semanticTargets:[{semanticId:'continue',objectId:'cta'},{semanticId:'summary',objectId:'panel',protect:['width']}]}]}}:{}),
  } satisfies Partial<CoreServerOptions>;
}

export function directories() {
  const root=mkdtempSync(join(tmpdir(),'merlin-orchestration-'));
  for(const dir of ['journal','core','studio','inspector','sessions','stage'])mkdirSync(join(root,dir),{mode:0o700});
  return root;
}

export async function lab(t:TestContext,opts:{html?:string[];flags?:string;disabled?:boolean;maxConcurrent?:number;
  grant?:OrchestrationConfig['grant'];reviewedOutputs?:OrchestrationConfig['reviewedOutputs']}={}) {
  const root=directories(),db=join(root,'core','project.sqlite');
  const owner='test-owner',viewer='test-viewer',outsider='test-other';
  const token=randomUUID(),readToken=randomUUID(),otherToken=randomUUID();
  const auth=createFixtureAuthenticator([{id:owner,token},{id:viewer,token:readToken},{id:outsider,token:otherToken}]);
  let store=new CoreStore(db);
  const projectId=store.createProject('Controlled local website',owner).id;
  const foreign=store.createProject('Other project',outsider).id;
  store.setMember(projectId,owner,viewer,'viewer');
  const prefix='/api/projects/'+projectId;
  const config=configuration(root,projectId,owner,opts.html,opts.flags);
  if(opts.grant)config.orchestration.grant=opts.grant;
  if(opts.reviewedOutputs)config.orchestration.reviewedOutputs=opts.reviewedOutputs;
  config.orchestration.policy.maxConcurrent=opts.maxConcurrent??2;
  let core:ReturnType<typeof createCoreServer>|undefined,base:string;
  async function open() {
    const instance=createCoreServer({store,auth,...(opts.disabled?{}:config)});
    core=instance;
    instance.server.listen(0,'127.0.0.1');
    await once(instance.server,'listening');
    const addr=instance.server.address();assert(addr&&typeof addr!=='string');
    base='http://127.0.0.1:'+addr.port;
  }
  async function close(){
    await core?.stop();core=undefined;
    store.close();
  }
  t.after(async()=>{try{await close();}finally{rmSync(root,{recursive:true,force:true});}});
  await open();
  async function req(path:string,body?:unknown,bearer:string|null=token) {
    const r=await fetch(base+(path.startsWith('/api/')?'':prefix)+path,{
      headers:{...(bearer?{authorization:'Bearer '+bearer}:{}),...(body!==undefined?{'content-type':'application/json'}:{})},
      method:body!==undefined?'POST':'GET',body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(50000),
    });
    return {code:r.status,body:await r.json() as any};
  }
  async function status():Promise<WorkspaceStatus>{
    const r=await req('/orchestration');assert.equal(r.code,200,JSON.stringify(r.body));
    return r.body;
  }
  async function until(fn:(s:WorkspaceStatus)=>boolean,ms=12000) {
    const end=Date.now()+ms;
    for (;;) {
      const s=await status();
      if(fn(s))return s;
      if(Date.now()>end)assert.fail(JSON.stringify(s));
      await delay(35);
    }
  }
  async function order(requestId:string,direction:OwnerRequest['direction']) {
    const s=await status();
    const body:OwnerRequest={requestId,seq:s.nextSeq,expectedProjectRevision:s.projectRevision!,direction};
    const result=await req('/orchestration/orders',body);
    assert.equal(result.code,202,JSON.stringify(result.body));
    return body;
  }
  async function events(after=0) {
    const controller=new AbortController();
    const response=await fetch(base+prefix+'/stream?after='+after,{headers:{authorization:'Bearer '+token},
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)])});
    assert.equal(response.status,200);
    const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const events:Event[]=[];
    const done=(async()=>{
      let rest='';
      for(;;){
        const chunk=await reader.read();
        if(chunk.done)return;
        const lines=(rest+chunk.value).split('\n');
        rest=lines.pop()!;
        for(const line of lines)if(line.startsWith('data: '))events.push(JSON.parse(line.slice(6)));
      }
    })().catch(e=>{if(!controller.signal.aborted)throw e;});
    const stop=async()=>{controller.abort();await done;};
    t.after(stop);
    return {events,stop};
  }
  return {root,db,projectId,token,readToken,otherToken,foreign,prefix,req,order,status,until,events,
    get store(){return store;},get base(){return base;},
    restart:async()=>{await close();store=new CoreStore(db);await open();},
    count:(worker:string,method:string)=>readFileSync(join(root,'sessions',worker+'.jsonl'),'utf8')
      .trim().split('\n').filter(line=>JSON.parse(line).method===method).length,
  };
}
