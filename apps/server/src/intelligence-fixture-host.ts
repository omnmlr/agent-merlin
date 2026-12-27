import { closeSync, constants, lstatSync, openSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { CoreHost, Intelligence } from '@merlin/intelligence';
import type { Command, CoreTransport, Host, UserInput } from '@merlin/intelligence';
import type { JsonRecord, Surface } from '@merlin/protocol';
import { CoreError, fail } from './errors.ts';
import { makeCounterFixture } from './fixtures.ts';
import { asObject, fingerprint, id, jsonObject, onlyKeys, revision } from './validation.ts';
import type { CoreStore } from './store.ts';
import type { Authenticator, Principal } from './types.ts';

/** A deliberately single-project, single-owner fixture; no model, managed worker,
 * browser evidence, arbitrary tool registration, or external endpoint. */
export interface FixtureIntelligenceConfig {
  mode:'fixture';
  projectId:string;
  ownerId:string;
  /** Existing dedicated, private, absolute, nonsymlink directory. */
  stateDirectory:string;
}

const SURFACE='local-counter', LABELS=['Counter A','Counter B'] as const;
const LABEL_QUESTION='use label {"label":"Counter A"} or use label {"label":"Counter B"}';
const MAX_INPUTS=64, MAX_RESPONSE=512*1024;
type Context={authorization:string; reauthorize:()=>Promise<Principal>; stepId?:string};
type Address=()=>AddressInfo|string|null;

function privateFile(directory:string,name:string):string {
  const path=join(directory,name);
  try{const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);closeSync(fd);}
  catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const s=lstatSync(path);
  if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||(process.getuid&&s.uid!==process.getuid()))throw Error('Intelligence fixture file must be private and regular');
  return path;
}
function privateDirectory(path:string):string {
  if(typeof path!=='string'||!isAbsolute(path)||realpathSync(path)!==path)throw Error('Use an existing dedicated absolute private intelligence directory');
  const s=lstatSync(path);
  if(!s.isDirectory()||(s.mode&0o077)!==0||(process.getuid&&s.uid!==process.getuid()))throw Error('Intelligence fixture directory must be owner-private');
  return path;
}

function scalarProjection(projectId:string,s:Surface):JsonRecord {
  const template=makeCounterFixture(projectId);
  const count=s.state.count,label=s.state.label;
  if(s.id!==SURFACE||s.projectId!==projectId||s.kind!==template.kind||s.title!==template.title||s.artifact||
    s.state.fixture!==true||Object.keys(s.state).length!==3||typeof label!=='string'||!label.length||label.length>80||
    typeof count!=='number'||!Number.isSafeInteger(count)||Math.abs(count)>1_000_000||
    fingerprint(jsonObject({actions:s.actions}))!==fingerprint(jsonObject({actions:template.actions})))
    fail(409,'fixture_scope_changed','The exact synthetic counter registration is no longer current');
  // This is an independently read canonical simulator value, not DOM evidence.
  return {counter:{count,label}};
}

export class FixtureIntelligenceHost {
  readonly projectId:string;
  readonly ownerId:string;
  #store:CoreStore;
  #address:Address;
  #engine:Intelligence;
  #lease:DatabaseSync;
  #context:Context|null=null;
  #active:Promise<unknown>|null=null;
  #closing=false;
  #closed=false;

  constructor(store:CoreStore,auth:Authenticator,config:FixtureIntelligenceConfig,address:Address) {
    if(auth.mode!=='local-fixture'||auth.provider||auth.browserOrigin||config.mode!=='fixture')throw Error('Intelligence host supports explicit local fixture authentication only');
    this.projectId=id(config.projectId,'intelligence project');
    this.ownerId=id(config.ownerId,'intelligence owner');
    this.#store=store;
    this.#address=address;
    this.#scope();
    const directory=privateDirectory(config.stateDirectory);
    const database=privateFile(directory,'intelligence.sqlite'),lease=privateFile(directory,'intelligence-writer.sqlite');
    this.#lease=new DatabaseSync(lease);
    try{
      // Separate SQLite OS lock held for the lifetime of this owner lane.
      // Crash/close releases it; no stale PID or lock-file deletion heuristic.
      this.#lease.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;');
      const base='/api/projects/'+this.projectId;
      const transport:CoreTransport=async(path,options)=>{
        const current=await this.#current();
        options.signal.throwIfAborted();
        const context=this.#context!,endpoint=this.#loopback();
        if(options.method==='GET'){
          if(path!=='/api/whoami'&&path!==base&&path!==base+'/agents'&&!path.startsWith(base+'/operations/'))throw Error('Intelligence fixture read not registered');
          if(path.startsWith(base+'/operations/')&&!/^\/operations\/[a-f0-9]{64}\?kind=action&fingerprint=[a-f0-9]{64}&jobId=[A-Za-z0-9][A-Za-z0-9._%:-]{0,383}&decisionFingerprint=[a-f0-9]{64}$/.test(path.slice(base.length)))throw Error('Invalid fixed fixture receipt lookup');
        }else if(path!==base+'/actions'||!context.stepId||options.body?.id!==context.stepId||
          options.body.projectId!==this.projectId||options.body.surfaceId!==SURFACE||
          !['fixture.increment','fixture.rename'].includes(String(options.body.actionId))||current.id!==this.ownerId)throw Error('Intelligence fixture write not registered');
        const bytes=options.body===undefined?undefined:JSON.stringify(options.body);
        return await new Promise((resolve,reject)=>{
          const client=request({hostname:endpoint.address,port:endpoint.port,path,method:options.method,signal:options.signal,agent:false,
            headers:{authorization:context.authorization,'content-type':'application/json',...(bytes?{'content-length':Buffer.byteLength(bytes)}:{})}},response=>{
            // Node HTTP does not follow redirects. Bound the bytes before parse.
            let size=0;const chunks:Buffer[]=[];
            response.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>MAX_RESPONSE){response.destroy(new Error('Fixture response too large'));return;}chunks.push(chunk);});
            response.once('error',reject);
            response.once('aborted',()=>reject(Error('Fixture response aborted')));
            response.once('end',()=>{try{resolve({status:response.statusCode??500,body:JSON.parse(Buffer.concat(chunks).toString('utf8'))});}catch(error){reject(error);}});
          });
          client.once('error',reject);client.end(bytes);
        });
      };
      const core=new CoreHost({projectId:this.projectId,actorId:this.ownerId,request:transport,managed:'fixture',lineage:'v1',receipts:'fixture-v1',
        projectObjects:s=>scalarProjection(this.projectId,s)});
      const host:Host={projectId:this.projectId,actorId:this.ownerId,
        read:async signal=>{const w=await core.read(signal);if(w.surfaces.length!==1||w.surfaces[0]?.id!==SURFACE||w.agents.length||w.requirements.length)throw Error('Unregistered fixture workspace');return w;},
        execute:(command,signal)=>this.#matches(command)?core.execute(command,signal):{status:'rejected',requestId:command.requestId,code:'denied'},
        lookup:(command,signal)=>this.#registered(command)?core.lookup!(command,signal):{status:'unknown'}};
      this.#engine=new Intelligence({projectId:this.projectId,actorId:this.ownerId,database,host,timeoutMs:2500,
        catalog:{workers:[],tools:[{capability:'increment',surfaceId:SURFACE,actionId:'fixture.increment'},
          {capability:'label',surfaceId:SURFACE,actionId:'fixture.rename',writes:[{input:'label',objectId:'counter',property:'label'}]}]},
        authorize:async({actorId,command},signal)=>{signal.throwIfAborted();await this.#current();signal.throwIfAborted();return actorId===this.ownerId&&this.#matches(command);}});
    }catch(error){this.#lease.close();throw error;}
  }

  #scope():Surface {
    if(this.#store.projectScope(this.projectId)!==null)fail(404,'not_found','Fixture intelligence not found');
    this.#store.requireRole(this.projectId,this.ownerId,['owner']);
    const view=this.#store.getView(this.projectId,this.ownerId);
    if(view.surfaces.length!==1||view.requirements.length||view.sessions.length||this.#store.listManagedAgents(this.projectId).length)fail(409,'fixture_scope_changed','Fixture intelligence requires only the registered local counter');
    const surface=view.surfaces[0]!;
    scalarProjection(this.projectId,surface);
    return surface;
  }
  #loopback():AddressInfo {
    const endpoint=this.#address();
    if(!endpoint||typeof endpoint==='string'||!['127.0.0.1','::1'].includes(endpoint.address)||!Number.isInteger(endpoint.port)||endpoint.port<1||endpoint.port>65535)
      fail(403,'fixture_loopback_required','Intelligence fixture requires an active exact loopback listener');
    return endpoint;
  }
  async #current():Promise<Principal> {
    if(this.#closing||!this.#context)throw Error('No active owner fixture request');
    this.#loopback();
    const who=await this.#context.reauthorize();
    if(who.id!==this.ownerId||who.authScope!==undefined||(who.roleCeiling!==undefined&&who.roleCeiling!=='owner'))fail(403,'forbidden','Exact fixture owner required');
    this.#scope();return who;
  }
  #registered(c:Command):boolean {
    if(c.projectId!==this.projectId||c.kind!=='action'||c.request.projectId!==this.projectId||c.request.surfaceId!==SURFACE||c.request.id!==c.requestId)return false;
    const input=c.request.input;
    return Object.keys(input).length===1&&(c.request.actionId==='fixture.increment'&&typeof input.amount==='number'&&Number.isSafeInteger(input.amount)&&Math.abs(input.amount)<=10&&input.amount!==0||
      c.request.actionId==='fixture.rename'&&LABELS.some(label=>label===input.label));
  }
  #matches(c:Command):boolean {
    return this.#registered(c)&&this.#context?.stepId===c.requestId;
  }
  #status() {
    const state=this.#engine.snapshot(),briefing=this.#engine.briefing(),next=this.#engine.next(),question=state.question;
    const object=state.workspace?.surfaces[0]?.state.objects as JsonRecord|undefined;
    const choice=!briefing.refreshRequired&&question&&question.choices.length===2&&question.choices.every((p,n)=>p.kind==='use'&&p.capability==='label'&&p.input.label===LABELS[n])?
      {questionId:question.id,options:LABELS.map((label,choice)=>({choice,label}))}:null;
    return {enabled:true,mode:'fixture',private:true,nextSeq:state.lastUserSeq+1,maxInputs:MAX_INPUTS,briefing,
      counter:briefing.refreshRequired?null:object?.counter??null,
      stepRequestId:next.kind==='dispatch'&&this.#registered(next.command)?next.command.requestId:null,
      choice,clarification:question&&!choice?'A new explicit instruction is required.':null};
  }
  async #input(raw:Record<string,unknown>):Promise<'recorded'|'stale-or-replay'> {
    onlyKeys(raw,['id','seq','direction']);
    const inputId=id(raw.id,'input id'),seq=revision(raw.seq,'owner sequence'),d=asObject(raw.direction,'direction');
    const state=this.#engine.snapshot(),fresh=seq>state.lastUserSeq;
    if(seq<1||seq>MAX_INPUTS||fresh&&seq!==state.lastUserSeq+1)fail(409,'invalid_sequence','Use the next durable owner sequence');
    let body:UserInput['body'];
    switch(d.kind){
      case 'increment': {
        onlyKeys(d,['kind','amount','expectedCount']);
        const {amount,expectedCount}=d;
        if(typeof amount!=='number'||!Number.isSafeInteger(amount)||amount===0||Math.abs(amount)>10||
          typeof expectedCount!=='number'||!Number.isSafeInteger(expectedCount)||Math.abs(expectedCount)>1_000_000||Math.abs(expectedCount+amount)>1_000_000)fail(400,'invalid_fixture_direction','Use a bounded whole-number increment and observed count');
        if(fresh&&this.#scope().state.count!==expectedCount)fail(409,'stale_fixture_count','Refresh the synthetic counter before submitting');
        body={kind:'use',capability:'increment',surfaceId:SURFACE,input:{amount},expect:[{surfaceId:SURFACE,objectId:'counter',property:'count',value:expectedCount+amount}]};break;
      }
      case 'propose-label':onlyKeys(d,['kind']);body={kind:'text',text:LABEL_QUESTION};break;
      case 'choose': {
        onlyKeys(d,['kind','questionId','choice']);
        const choice=revision(d.choice,'choice'),questionId=id(d.questionId,'questionId');
        if(choice>1||fresh&&(this.#status().choice?.questionId!==questionId))fail(409,'stale_choice','Choose an exact current fixture option');
        body={kind:'choose',questionId,choice};break;
      }
      case 'stop':onlyKeys(d,['kind']);body={kind:'stop'};break;
      case 'resume':onlyKeys(d,['kind']);body={kind:'resume'};break;
      default:fail(400,'fixture_direction_not_registered','Only fixed typed fixture directions are supported');
    }
    try{await this.#engine.input({projectId:this.projectId,actorId:this.ownerId,id:inputId,seq,body});}
    catch(error){if(error instanceof CoreError)throw error;fail(409,'fixture_direction_rejected','Direction conflicts with the current private fixture journal');}
    return fresh?'recorded':'stale-or-replay';
  }

  async handle(projectId:string,who:Principal,method:string,segments:string[],raw:Record<string,unknown>|null,authorization:string|undefined,reauthorize:()=>Promise<Principal>) {
    if(projectId!==this.projectId||who.id!==this.ownerId||who.authScope!==undefined||(who.roleCeiling!==undefined&&who.roleCeiling!=='owner'))fail(404,'not_found','Fixture intelligence not found');
    if(!authorization||!/^Bearer [^\s]{1,512}$/i.test(authorization))fail(401,'unauthenticated','Fixture bearer required');
    if(this.#closing||this.#active)fail(409,'fixture_intelligence_busy','Wait for the current private fixture operation');
    this.#context={authorization,reauthorize};
    const operation=(async()=>{
      await this.#current();
      if(method==='GET'&&!segments.length){
        await this.#engine.refresh();
        await this.#current();
        return this.#status();
      }
      if(method!=='POST'||segments.length!==1||!raw)fail(404,'not_found','Not found');
      if(!['input','step','reconcile'].includes(segments[0]!))fail(404,'not_found','Not found');
      await this.#engine.refresh();await this.#current();
      if(segments[0]==='input'){
        const delivery=await this.#input(raw);await this.#current();return {...this.#status(),delivery};
      }
      onlyKeys(raw,['requestId']);const requestId=id(raw.requestId,'requestId');
      if(segments[0]==='step'){
        const next=this.#engine.next();
        if(next.kind!=='dispatch'||next.command.requestId!==requestId||!this.#registered(next.command))fail(409,'stale_fixture_step','No matching current fixture action is ready');
        this.#context!.stepId=requestId;
        await this.#engine.step(); // exactly one bounded effect, never a background loop
      }else{
        if(!this.#engine.snapshot().uncertain.some(c=>c.requestId===requestId&&this.#registered(c)))fail(409,'unknown_fixture_request','No matching unresolved fixture request');
        await this.#engine.reconcileUnknown(requestId); // read-only, no execute
      }
      await this.#current();return this.#status();
    })();
    this.#active=operation;
    try{return await operation;}
    finally{this.#active=null;this.#context=null;}
  }
  async close():Promise<void>{
    if(this.#closed)return;
    this.#closing=true;
    await this.#active?.catch(()=>{});
    if(this.#closed)return;
    this.#closed=true;
    try{this.#engine.close();}finally{this.#lease.close();}
  }
}
