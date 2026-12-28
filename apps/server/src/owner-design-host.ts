/** Owner-only structured design workflow. The browser is only a read-only
 * independent measurer of closed, server-rendered bytes from the fixed
 * design schema. No managed agent, generic action, provider or arbitrary code. */
import { isAbsolute } from 'node:path';
import { lstatSync,realpathSync } from 'node:fs';
import { ChromiumEvidenceRuntime } from '@merlin/evidence-runtime';
import { reconcileOwnerDesignChange } from '@merlin/intelligence';
import type { OwnerDesignPin } from '@merlin/intelligence';
import type { Authenticator,Principal } from './types.ts';
import type { CoreStore } from './store.ts';
import { DESIGN_LIMITS,DESIGN_OBJECT,DESIGN_SURFACE,DESIGN_VIEWPORT,designCandidate,designDimension,designText } from './owner-design-state.ts';
import type { OwnerDesignState } from './owner-design-state.ts';
import { asObject,fingerprint,id,jsonObject,onlyKeys,revision,str } from './validation.ts';
import { CoreError,fail } from './errors.ts';

import {LocalDesignInference,LOCAL_MODEL} from './local-design-inference.ts';
import type {LocalDesignConfig} from './local-design-inference.ts';
export interface OwnerDesignHostConfig {mode:'workos-staging-structured';chromiumPath:string;localInference?:LocalDesignConfig}
type Reauthorize=()=>Promise<Principal>;
const MODE='workos-staging-structured' as const;
function digest(v:unknown):string {
  if(typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))fail(400,'invalid_design_digest','An exact SHA-256 digest is required');
  return v;
}
function instruction(v:unknown):string {
  const text=str(v,'instruction',DESIGN_LIMITS.maxInstruction);
  if(/[\x00-\x1f\x7f<>]/.test(text))fail(400,'invalid_design_instruction','Use a single plain-text dimension instruction');
  return text;
}
function planView(data:NonNullable<ReturnType<OwnerDesignState['lookupProposal']>>,replayed:boolean){
  return {requestId:data.requestId,plan:data.plan,selection:data.input.selection,replayed};
}
export class OwnerDesignHost {
  readonly #state:OwnerDesignState;
  readonly #chromiumPath:string;
  readonly #local:LocalDesignInference|null;
  #busy=false;
  constructor(store:CoreStore,auth:Authenticator,config:OwnerDesignHostConfig){
    if(auth.mode!=='external'||auth.provider!=='workos-authkit-staging'||!auth.browserOrigin||!auth.reauthorizeStreams||config.mode!==MODE)
      throw Error('Owner structured design requires authenticated WorkOS staging; no fixture mode');
    if(!isAbsolute(config.chromiumPath))throw Error('Owner design requires a fixed operator Chromium executable');
    const executable=realpathSync(config.chromiumPath),st=lstatSync(executable);
    if(!st.isFile()||(st.mode&0o111)===0||(st.mode&0o022)!==0)throw Error('Owner design browser must be an existing regular executable');
    this.#chromiumPath=executable;this.#state=store.ownerDesignState;this.#local=config.localInference?new LocalDesignInference(config.localInference):null;
  }
  async #fresh(who:Principal,reauthorize:Reauthorize):Promise<Principal>{
    const current=await reauthorize();
    if(!current.authScope||current.id!==who.id||current.authScope!==who.authScope||current.roleCeiling!=='owner')
      fail(403,'design_owner_required','Exact current verified owner is required');
    return current;
  }
  #enter():void{
    if(this.#busy)fail(409,'design_busy','One independent design measurement is already in progress');
    this.#busy=true;
  }
  async handle(projectId:string,who:Principal,method:string,parts:string[],raw:unknown,query:URLSearchParams,reauthorize:Reauthorize){
    const current=await this.#fresh(who,reauthorize);
    const historic=method==='GET'&&parts.length===2&&parts[0]==='receipts';
    if(!historic&&query.size)fail(400,'invalid_design_query','This design route does not accept query arguments');
    if(method==='GET'&&parts.length===0)return {status:200,body:{enabled:true,mode:MODE,limits:DESIGN_LIMITS,design:this.#state.current(projectId,current)}};
    if(method==='GET'&&parts.length===1&&parts[0]==='local-suggestion'){
      this.#state.requireCurrent(projectId,current);
      return {status:200,body:{available:!!this.#local?.available}};
    }
    if(method==='POST'&&parts.length===1&&parts[0]==='local-suggestion'){
      this.#state.requireCurrent(projectId,current);
      if(!this.#local?.available)fail(409,'local_suggestion_disabled','Offline suggestion is unavailable');
      const body=asObject(raw);onlyKeys(body,['expectedProjectRevision','expectedSurfaceRevision','artifactSha256','objectId','instruction']);
      if(body.objectId!==DESIGN_OBJECT)fail(400,'design_target_unregistered','Only the fixed primary button may be selected');
      const expected={projectRevision:revision(body.expectedProjectRevision,'expectedProjectRevision'),surfaceRevision:revision(body.expectedSurfaceRevision,'expectedSurfaceRevision'),artifactSha256:digest(body.artifactSha256)};
      const prompt=instruction(body.instruction);
      this.#enter();
      try{
        const state=this.#state.requireCurrent(projectId,current);
        this.#state.ensurePin(state,expected);
        const draft=await this.#local.suggest(prompt,state.document.width,state.document.height);
        const fresh=await this.#fresh(who,reauthorize);
        this.#state.ensurePin(this.#state.requireCurrent(projectId,fresh),expected);
        return {status:200,body:{model:LOCAL_MODEL.name,draft,effect:'not-authorized-or-executed'}};
      }catch(error){if(error instanceof CoreError)throw error;fail(409,'local_suggestion_blocked','Offline suggestion was unavailable');}
      finally{this.#busy=false;}
    }
    if(method==='POST'&&parts.length===0){
      const body=asObject(raw);onlyKeys(body,['requestId','expectedProjectRevision','heading','buttonText','width','height']);
      const requestId=id(body.requestId,'requestId'),expectedProjectRevision=revision(body.expectedProjectRevision,'expectedProjectRevision');
      const result=this.#state.create(projectId,current,{requestId,expectedProjectRevision,document:{schema:'merlin.structured-design/v1',heading:designText(body.heading),buttonText:designText(body.buttonText),width:designDimension(body.width),height:designDimension(body.height)}});
      return {status:result.replayed?200:201,body:result};
    }
    if(method==='POST'&&parts.length===1&&parts[0]==='proposals'){
      const body=asObject(raw);onlyKeys(body,['requestId','expectedProjectRevision','expectedSurfaceRevision','artifactSha256','objectId','instruction']);
      if(body.objectId!==DESIGN_OBJECT)fail(400,'design_target_unregistered','Only the fixed primary button may be selected');
      const requestId=id(body.requestId,'requestId'),expectedProjectRevision=revision(body.expectedProjectRevision,'expectedProjectRevision'),expectedSurfaceRevision=revision(body.expectedSurfaceRevision,'expectedSurfaceRevision'),
        artifactSha256=digest(body.artifactSha256),text=instruction(body.instruction);
      const f=fingerprint(jsonObject({requestId,expectedProjectRevision,expectedSurfaceRevision,artifactSha256,objectId:DESIGN_OBJECT,instruction:text}));
      const old=this.#state.priorProposal(projectId,current,requestId,f);
      if(old)return {status:200,body:planView(old,true)};
      this.#state.assertProposalBudget(projectId,current);
      this.#enter();
      try{
        const state=this.#state.requireCurrent(projectId,current);
        this.#state.ensurePin(state,{projectRevision:expectedProjectRevision,surfaceRevision:expectedSurfaceRevision,artifactSha256});
        const bundle=this.#state.bundleFor(projectId,current,state.pin),pin=designCandidate(state),setupBaseId='owner-structured-template-v1';
        const driver=new ChromiumEvidenceRuntime({setupId:setupBaseId,projectId,surfaceId:DESIGN_SURFACE,title:'Structured design',bundle,pin,viewport:DESIGN_VIEWPORT,actions:[],chromiumPath:this.#chromiumPath});
        const signal=AbortSignal.timeout(30_000);
        let capture:Awaited<ReturnType<ChromiumEvidenceRuntime['captureObservation']>>,anchors:ReturnType<ChromiumEvidenceRuntime['anchors']>;
        try{
          await driver.reset(driver.setupId,pin,signal);
          await driver.captureSemantic('heading','title',signal);
          await driver.captureSemantic(DESIGN_OBJECT,'primary-cta',signal);
          capture=await driver.captureObservation(DESIGN_OBJECT,signal);anchors=driver.anchors();
        }finally{await driver.close();}
        const fresh=await this.#fresh(who,reauthorize);
        const result=this.#state.commitProposal(projectId,fresh,{requestId,fingerprint:f,pin:state.pin,instruction:text,setupBaseId},capture,anchors);
        return {status:result.replayed?200:201,body:planView(result.data,result.replayed)};
      }catch(error){if(error instanceof CoreError)throw error;fail(409,'design_measurement_blocked','Independent structured design measurement was unavailable');}
      finally{this.#busy=false;}
    }
    if(method==='GET'&&parts.length===3&&parts[0]==='artifacts'){
      if(!/^(?:0|[1-9][0-9]{0,15})$/.test(parts[1]??''))fail(400,'invalid_design_revision','Exact artifact revision is required');
      const rev=revision(Number(parts[1]),'artifact revision'),artifact=this.#state.historicalArtifact(projectId,current,rev,digest(parts[2]));
      if(!artifact)fail(404,'design_artifact_not_found','Exact owner design artifact not found');
      // Data-only JSON response, never a same-origin HTML/script document.
      return {status:200,body:artifact};
    }
    if(method==='GET'&&parts.length===3&&parts[0]==='proposals'&&parts[1]==='requests'){
      const requestId=id(parts[2],'requestId'),stored=this.#state.lookupProposal(projectId,current,requestId);
      return {status:200,body:stored?planView(stored,true):{status:'unknown',requestId}};
    }
    if(method==='POST'&&parts.length===3&&parts[0]==='proposals'&&parts[2]==='approve'){
      const body=asObject(raw);onlyKeys(body,['requestId','selectionDigest','decision']);
      if(body.decision!=='approve')fail(400,'design_approval_required','An explicit owner approve decision is required');
      const result=this.#state.apply(projectId,current,{requestId:id(body.requestId,'requestId'),proposalDigest:digest(parts[1]),selectionDigest:digest(body.selectionDigest),decision:'approve'});
      return {status:result.replayed?200:201,body:{...result,verification:'not-run'}};
    }
    if(historic){
      if(query.size!==2||query.getAll('proposalDigest').length!==1||query.getAll('selectionDigest').length!==1)
        fail(400,'invalid_design_query','Historical design lookup needs the exact proposal and selection digests');
      const requestId=id(parts[1],'requestId'),receipt=this.#state.historical(projectId,current,requestId,{proposalDigest:digest(query.get('proposalDigest')),selectionDigest:digest(query.get('selectionDigest'))});
      return {status:200,body:receipt?{status:'applied',receipt}:{status:'unknown',requestId}};
    }
    if(method==='POST'&&parts.length===3&&parts[0]==='receipts'&&parts[2]==='verify'){
      const body=asObject(raw);onlyKeys(body,['reviewDigest']);
      const requestId=id(parts[1],'requestId'),reviewDigest=digest(body.reviewDigest),stored=this.#state.verification(projectId,current,requestId,reviewDigest);
      if(!stored)return {status:200,body:{status:'uncertain',requestId,reason:'no-exact-receipt'}};
      this.#enter();
      try{
        const outcome=await reconcileOwnerDesignChange(stored.review,requestId,{
          current:async signal=>{signal.throwIfAborted();return this.#state.forVerification(projectId,await this.#fresh(who,reauthorize));},
          lookup:async(request,review,signal)=>{signal.throwIfAborted();return this.#state.verification(projectId,await this.#fresh(who,reauthorize),request,review)?.receipt??null;},
          isolate:async(pin:OwnerDesignPin,setupId,signal)=>{
            signal.throwIfAborted();
            const fresh=await this.#fresh(who,reauthorize),state=this.#state.requireCurrent(projectId,fresh);
            const bundle=this.#state.bundleFor(projectId,fresh,pin);
            const driver=new ChromiumEvidenceRuntime({setupId:stored.setupBaseId,projectId,surfaceId:DESIGN_SURFACE,title:'Structured design',bundle,pin:designCandidate(state),viewport:DESIGN_VIEWPORT,anchors:stored.anchors,actions:[],chromiumPath:this.#chromiumPath});
            if(driver.setupId!==setupId){await driver.close();throw new Error('Design setup changed');}
            return {driver:{reset:(setup,candidate,abort)=>driver.reset(setup,candidate,abort),observe:abort=>driver.observe(abort)},close:()=>driver.close()};
          }
        },AbortSignal.timeout(30_000));
        // Never return private receipt/evidence after the verified authority is lost.
        await this.#fresh(who,reauthorize);
        return {status:200,body:outcome};
      }finally{this.#busy=false;}
    }
    fail(404,'not_found','Not found');
  }
}
