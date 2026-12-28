import { createHash,randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { RuntimeSetup,Viewport } from '@merlin/evidence-runtime';
import type { Candidate,Target } from '@merlin/intent';
import { parseSelection as sharedSelection } from '@merlin/protocol';
import type { CoreStore } from './store.ts';
import type { Authenticator,Principal } from './types.ts';
import { asObject,fingerprint,id,jsonObject,onlyKeys,protocolBoundary,revision,str,surface as parseSurface } from './validation.ts';
import { CoreError,fail } from './errors.ts';
import { MANAGED_PREVIEW_ENTRYPOINT,MANAGED_PREVIEW_SURFACE_ID } from './preview-contract.ts';
import { INTENT_CORRECTION_MAX_CHARS } from './intent-evidence-contract.ts';
import type { IntentCapture,IntentEvidenceSource,IntentVerification } from './intent-evidence-contract.ts';

export interface RegisteredSemanticTarget {semanticId:string;objectId:string;protect?:readonly string[]}
export interface IntentEvidenceProjectConfig {
  projectId:string;ownerId:string;workerId:string;viewport:Viewport;
  /** Exact reviewed script-free synthetic fixture HTML bytes, NOT manifest hashes. */
  approvedHtmlSha256:readonly string[];
  semanticTargets?:readonly RegisteredSemanticTarget[];
}
export interface IntentEvidenceHostConfig {
  mode:'fixture';projects:readonly IntentEvidenceProjectConfig[];
  /** Trusted operator executable only; never taken from a request or artifact. */
  chromiumPath?:string;
}
type Reauthorize=()=>Promise<Principal>;
type Binding={projectId:string;ownerId:string;workerId:string;viewport:Readonly<Viewport>;allow:ReadonlySet<string>;targets:readonly RegisteredSemanticTarget[];digest:string};
type TargetInput={kind:'coordinate';x:number;y:number}|{kind:'semantic';semanticId:string}|
  {kind:'ink';x:number;y:number;semanticId:string};
const sha=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex');
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function digest(v:unknown):string{if(!hex(v))fail(400,'invalid_intent_digest','Expected exact SHA-256 digest');return v;}
function targetInput(raw:unknown,viewport:Viewport):TargetInput{
  const t=asObject(raw,'target');
  if(t.kind==='semantic'){onlyKeys(t,['kind','semanticId']);return {kind:'semantic',semanticId:id(t.semanticId,'semanticId')};}
  if(t.kind==='coordinate'||t.kind==='ink'){
    onlyKeys(t,t.kind==='ink'?['kind','x','y','semanticId']:['kind','x','y']);const {x,y}=t;
    if(typeof x!=='number'||typeof y!=='number'||!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>=viewport.width||y>=viewport.height)fail(400,'invalid_intent_coordinate','Use coordinates in the registered CSS viewport');
    return t.kind==='ink'?{kind:'ink',x,y,semanticId:id(t.semanticId,'semanticId')}:{kind:'coordinate',x,y};
  }
  fail(400,'invalid_intent_target','Use registered semantic ID or CSS viewport coordinate');
}
function projectConfig(store:CoreStore,v:IntentEvidenceProjectConfig):Binding{
  const projectId=id(v.projectId,'projectId'),ownerId=id(v.ownerId,'ownerId'),workerId=id(v.workerId,'workerId');
  if(store.projectScope(projectId)!==null||store.role(projectId,ownerId)!=='owner')throw new Error('Intent evidence requires exact unscoped fixture owner and project');
  const {width,height}=v.viewport;
  if(!Number.isSafeInteger(width)||width<240||width>1920||!Number.isSafeInteger(height)||height<240||height>1440)throw new Error('Invalid fixed evidence viewport');
  if(!Array.isArray(v.approvedHtmlSha256)||!v.approvedHtmlSha256.length||v.approvedHtmlSha256.length>16||v.approvedHtmlSha256.some(x=>!hex(x))||new Set(v.approvedHtmlSha256).size!==v.approvedHtmlSha256.length)
    throw new Error('Configure 1–16 distinct reviewed exact fixture HTML hashes');
  const supplied=v.semanticTargets??[];
  if(!Array.isArray(supplied)||supplied.length>8)throw new Error('Too many registered semantic targets');
  const targets=supplied.map(t=>{
    const objectId=id(t.objectId,'objectId'),semanticId=id(t.semanticId,'semanticId'),protect=t.protect??[];
    if(!Array.isArray(protect)||protect.length>8||new Set(protect).size!==protect.length||protect.some(p=>typeof p!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(p)))throw new Error('Invalid protected measured property registry');
    return Object.freeze({objectId,semanticId,protect:Object.freeze([...protect])});
  });
  if(new Set(targets.map(t=>t.objectId)).size!==targets.length||new Set(targets.map(t=>t.semanticId)).size!==targets.length)throw new Error('Duplicate semantic or logical target');
  const viewport=Object.freeze({width,height});
  return {projectId,ownerId,workerId,viewport,allow:new Set(v.approvedHtmlSha256),targets:Object.freeze(targets),digest:fingerprint(jsonObject({projectId,ownerId,workerId,viewport,targets}))};
}
function captureView(c:IntentCapture,replayed=false){
  return {captureId:c.captureId,source:c.source,viewport:c.viewport,setupId:c.setupId,surface:c.surface,selection:c.selection,observation:c.observation,protected:c.protected,replayed};
}
function verificationView(v:IntentVerification){const {ownerId:_,requestFingerprint:__,...result}=v;return result;}
/** Narrow host authority for controlled local static preview scenarios. Raw
 * fingerprints remain owner-private durable records; never run arbitrary page
 * code, URL, CLI command, caller selectors, credentials or unreviewed bundle. */
export class IntentEvidenceHost {
  #store:CoreStore;#bindings=new Map<string,Binding>();#chromiumPath:string|undefined;#busy=false;
  constructor(store:CoreStore,auth:Authenticator,config:IntentEvidenceHostConfig){
    if(config.mode!=='fixture'||auth.mode!=='local-fixture')throw new Error('Intent evidence host requires explicit local fixture mode');
    if(!Array.isArray(config.projects)||config.projects.length<1||config.projects.length>4)throw new Error('Configure 1–4 exact fixture evidence projects');
    if(config.chromiumPath!==undefined&&(!isAbsolute(config.chromiumPath)||config.chromiumPath.length>512))throw new Error('Evidence Chromium path must be a trusted absolute operator path');
    this.#store=store;this.#chromiumPath=config.chromiumPath;
    for(const p of config.projects){const binding=projectConfig(store,p);if(this.#bindings.has(binding.projectId))throw new Error('Ambiguous evidence project binding');this.#bindings.set(binding.projectId,binding);}
  }
  #binding(projectId:string,who:Principal):Binding{
    const b=this.#bindings.get(projectId);if(!b)fail(503,'intent_disabled','No configured evidence host for this project');
    if(who.id!==b.ownerId||who.authScope!==undefined||this.#store.projectScope(projectId)!==null||who.roleCeiling!==undefined&&who.roleCeiling!=='owner')fail(403,'forbidden','Current exact fixture owner authorization required');
    this.#store.requireRole(projectId,who.id,['owner']);return b;
  }
  async #fresh(projectId:string,who:Principal,reauthorize:Reauthorize):Promise<Binding>{
    const current=await reauthorize();if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');return this.#binding(projectId,current);
  }
  capabilities(projectId:string,who:Principal){
    if(!this.#bindings.has(projectId))return {enabled:false,mode:'disabled'};
    const b=this.#binding(projectId,who);return {enabled:true,mode:'fixture',viewport:b.viewport,semanticTargets:b.targets.map(t=>({semanticId:t.semanticId,objectId:t.objectId,protect:t.protect??[]})),capture:'measured-static-preview',replay:'isolated-chromium',humanReview:'exact-owner-review-replay'};
  }
  async #pin(b:Binding,expectedProjectRevision:number,expectedSurfaceRevision:number,manifestSha256:string){
    // Dynamic dependency: ordinary disabled Core startup does not launch or
    // even load Chromium. The approved bytes come only from the durable pin.
    const {PinnedBundle,ChromiumEvidenceRuntime}=await import('@merlin/evidence-runtime');
    const project=this.#store.getProject(b.projectId);
    if(project.revision!==expectedProjectRevision)fail(409,'stale_intent_project','Project changed; refresh exact source');
    const retained=this.#store.currentIntentPreview(b.projectId,b.ownerId,expectedSurfaceRevision,manifestSha256),htmlSha256=sha(retained.htmlBytes);
    if(retained.lineage.workerId!==b.workerId||!b.allow.has(htmlSha256))fail(403,'intent_fixture_unapproved','Exact HTML bytes and worker are not in the reviewed fixture registry');
    // The exact hash registry is the trust boundary. This conservative
    // additional filter refuses known active markup; it is not a sanitizer.
    const html=retained.htmlBytes.toString('utf8');
    if(/<\s*\/?\s*(?:script|iframe|object|embed|applet|base|link|audio|video|form|svg|math)\b|\bon[a-z0-9_-]+\s*=|javascript\s*:|<\s*meta\b[^>]*http-equiv/i.test(html))
      fail(403,'intent_active_markup','Only reviewed script-free static fixture HTML is eligible');
    const bundle=new PinnedBundle('/'+MANAGED_PREVIEW_ENTRYPOINT,[{path:'/'+MANAGED_PREVIEW_ENTRYPOINT,bytes:retained.htmlBytes}]);
    // The static preview manifest ID changes on each publication. The browser
    // artifact has a stable logical identity and a separate real bundle hash.
    const artifact=bundle.artifact('managed-browser-'+sha(JSON.stringify([b.projectId,MANAGED_PREVIEW_SURFACE_ID])),expectedSurfaceRevision);
    const candidate:Candidate={projectId:b.projectId,projectRevision:project.revision,surfaceId:MANAGED_PREVIEW_SURFACE_ID,initialRevision:expectedSurfaceRevision,artifact};
    const source:IntentEvidenceSource={project,pin:retained.published.pin,staticArtifact:retained.published.artifact,htmlSha256,lineage:retained.lineage,publicationEventId:retained.eventId,candidate};
    return {source,bundle,ChromiumEvidenceRuntime};
  }
  #enter(){if(this.#busy)fail(409,'intent_runtime_busy','Another local evidence run is active; retry after it finishes');this.#busy=true;}
  async #capture(projectId:string,who:Principal,b:Binding,raw:unknown,reauthorize:Reauthorize){
    const body=asObject(raw);onlyKeys(body,['requestId','expectedProjectRevision','expectedSurfaceRevision','manifestSha256','target']);
    const requestId=id(body.requestId,'requestId'),expectedProjectRevision=revision(body.expectedProjectRevision,'expectedProjectRevision'),expectedSurfaceRevision=revision(body.expectedSurfaceRevision,'expectedSurfaceRevision'),manifestSha256=digest(body.manifestSha256),target=targetInput(body.target,b.viewport);
    const requestFingerprint=fingerprint(jsonObject({requestId,expectedProjectRevision,expectedSurfaceRevision,manifestSha256,target}));
    const previous=this.#store.existingIntentCapture(projectId,who.id,requestId,requestFingerprint);
    if(previous)return {status:200,body:{capture:captureView(previous,true)}};
    const enrolled=this.#store.orchestration.enrolled(projectId);
    const semantic=target.kind!=='coordinate'?b.targets.find(t=>t.semanticId===target.semanticId):undefined;
    if((enrolled||target.kind!=='coordinate')&&!semantic)fail(400,'intent_target_unregistered','Semantic target is not registered by host');
    this.#enter();
    try{
      const {source,bundle,ChromiumEvidenceRuntime}=await this.#pin(b,expectedProjectRevision,expectedSurfaceRevision,manifestSha256);
      const current=await this.#fresh(projectId,who,reauthorize);
      if(current.digest!==b.digest)fail(409,'intent_setup_changed','Evidence setup changed');
      // Preserve the registered projection across builds for the compiler's
      // existing requirement guards. Every observation still has a fresh ID.
      const captureId=randomUUID(),setupBaseId='intent-setup-'+(enrolled?b.digest:captureId),objectId=semantic?.objectId??'selected-'+captureId;
      const setup:RuntimeSetup={setupId:setupBaseId,projectId,surfaceId:MANAGED_PREVIEW_SURFACE_ID,title:'Managed worker measured preview',bundle,pin:source.candidate,viewport:b.viewport,actions:[],chromiumPath:this.#chromiumPath};
      const driver=new ChromiumEvidenceRuntime(setup),signal=AbortSignal.timeout(30_000);
      try{
        await driver.reset(driver.setupId,source.candidate,signal);
        if(target.kind==='semantic')await driver.captureSemantic(objectId,target.semanticId,signal);
        else await driver.captureAt(objectId,{x:target.x,y:target.y},signal);
        const selectedStableId=driver.anchors()[0]?.fingerprint.stableId,protectedTargets:Target[]=[];
        if(target.kind==='ink' && selectedStableId!==target.semanticId)
          fail(409,'intent_target_mismatch','The measured point is not the selected control');
        for(const t of b.targets){
          const props=t.protect??[];if(!enrolled&&!props.length)continue;
          let protectedId=t.objectId;
          if(t.semanticId===selectedStableId)protectedId=objectId;
          else await driver.captureSemantic(protectedId,t.semanticId,signal);
          for(const property of props)protectedTargets.push({objectId:protectedId,property});
        }
        const observation=await driver.captureObservation(objectId,signal),anchors=driver.anchors();
        await this.#fresh(projectId,who,reauthorize);
        const capture=this.#store.commitIntentCapture(projectId,who.id,{captureId,ownerId:who.id,requestId,requestFingerprint,bindingDigest:b.digest,setupBaseId,setupId:driver.setupId,viewport:b.viewport,
          source,surface:parseSurface(observation.surface,projectId),selection:protocolBoundary(sharedSelection,observation.selection,'measured selection'),observationPayload:observation.observation.payload,anchors,protected:protectedTargets});
        return {status:201,body:{capture:captureView(capture)}};
      }catch(error){if(error instanceof CoreError)throw error;fail(409,'intent_capture_blocked','No unambiguous stable selected object could be measured in isolated Chromium');}
      finally{await driver.close();}
    }finally{this.#busy=false;}
  }
  async #verify(projectId:string,who:Principal,b:Binding,raw:unknown,reauthorize:Reauthorize){
    const body=asObject(raw);onlyKeys(body,['requestId','requirementId','expectedProjectRevision','expectedSurfaceRevision','manifestSha256']);
    const requestId=id(body.requestId,'requestId'),requirementId=id(body.requirementId,'requirementId'),expectedProjectRevision=revision(body.expectedProjectRevision,'expectedProjectRevision'),expectedSurfaceRevision=revision(body.expectedSurfaceRevision,'expectedSurfaceRevision'),manifestSha256=digest(body.manifestSha256);
    const requestFingerprint=fingerprint(jsonObject({requestId,requirementId,expectedProjectRevision,expectedSurfaceRevision,manifestSha256}));
    const previous=this.#store.existingIntentVerification(projectId,who.id,requestId,requestFingerprint);
    if(previous)return {status:200,body:{verification:verificationView(previous)}};
    this.#enter();
    try{
      const approved=this.#store.approvedIntent(projectId,who.id,requirementId),capture=approved.capture;
      if(capture.bindingDigest!==b.digest||!b.allow.has(capture.source.htmlSha256))fail(409,'intent_setup_changed','Original approved capture is no longer in the reviewed fixture setup');
      if(expectedSurfaceRevision<capture.source.pin.revision)fail(409,'stale_intent_source','Candidate revision cannot precede baseline');
      const {source,bundle,ChromiumEvidenceRuntime}=await this.#pin(b,expectedProjectRevision,expectedSurfaceRevision,manifestSha256);
      const {verifyRequirement}=await import('@merlin/intent');await this.#fresh(projectId,who,reauthorize);
      const driver=new ChromiumEvidenceRuntime({setupId:capture.setupBaseId,projectId,surfaceId:MANAGED_PREVIEW_SURFACE_ID,title:capture.surface.title,bundle,pin:source.candidate,viewport:capture.viewport,anchors:capture.anchors,actions:[],chromiumPath:this.#chromiumPath});
      const signal=AbortSignal.timeout(30_000);
      try{
        if(driver.setupId!==capture.setupId)fail(409,'intent_setup_changed','Registered replay scenario no longer matches capture');
        // Fresh driver, exact candidate bytes, actual observed properties. A
        // subjective plan yields needs_review, never an automatic pass.
        const report=await verifyRequirement(approved.requirement,source.candidate,driver,{signal});
        await this.#fresh(projectId,who,reauthorize);
        const verification=this.#store.commitIntentVerification(projectId,who.id,{verificationId:randomUUID(),ownerId:who.id,requestId,requestFingerprint,requirementId,approvalEventId:approved.approvalEventId,captureId:capture.captureId,source,report});
        return {status:201,body:{verification:verificationView(verification)}};
      }finally{await driver.close();}
    }finally{this.#busy=false;}
  }
  async #review(projectId:string,who:Principal,b:Binding,verificationId:string,raw:unknown,reauthorize:Reauthorize){
    const body=asObject(raw);onlyKeys(body,['requestId','reviewId','decision']);
    const requestId=id(body.requestId,'requestId'),reviewId=digest(body.reviewId),decision=body.decision;
    if(decision!=='approve'&&decision!=='reject')fail(400,'invalid_intent_review','Explicit approve or reject is required');
    const requestFingerprint=fingerprint(jsonObject({verificationId,requestId,reviewId,decision}));
    this.#enter();
    try{
      const previous=this.#store.getIntentVerification(projectId,who.id,verificationId),approved=this.#store.approvedIntent(projectId,who.id,previous.requirementId),capture=approved.capture;
      if(capture.bindingDigest!==b.digest||!b.allow.has(capture.source.htmlSha256)||!b.allow.has(previous.source.htmlSha256))fail(409,'intent_setup_changed','Review no longer belongs to the reviewed fixture setup');
      await this.#fresh(projectId,who,reauthorize);
      const admission=this.#store.beginIntentReview(projectId,who.id,verificationId,requestId,requestFingerprint,reviewId,decision);
      if(admission.replayed)return {status:200,body:{verification:verificationView({...admission.replayed,replayed:true})}};
      const original=admission.previous.source;
      const {source,bundle,ChromiumEvidenceRuntime}=await this.#pin(b,original.project.revision,original.pin.revision,original.pin.sha256);
      if(fingerprint(jsonObject(source))!==fingerprint(jsonObject(original)))fail(409,'stale_intent_review','Candidate changed after subjective observation');
      const {verifyRequirement}=await import('@merlin/intent');await this.#fresh(projectId,who,reauthorize);
      const driver=new ChromiumEvidenceRuntime({setupId:capture.setupBaseId,projectId,surfaceId:MANAGED_PREVIEW_SURFACE_ID,title:capture.surface.title,bundle,pin:source.candidate,viewport:capture.viewport,anchors:capture.anchors,actions:[],chromiumPath:this.#chromiumPath});
      const signal=AbortSignal.timeout(30_000);
      try{
        if(driver.setupId!==capture.setupId)fail(409,'intent_setup_changed','Registered review scenario no longer matches capture');
        const report=await verifyRequirement(approved.requirement,source.candidate,driver,{signal,review:admission.event});
        await this.#fresh(projectId,who,reauthorize);
        const verification=this.#store.commitIntentVerification(projectId,who.id,{verificationId:randomUUID(),ownerId:who.id,requestId,requestFingerprint,requirementId:approved.requirement.id,approvalEventId:approved.approvalEventId,captureId:capture.captureId,source,report,review:admission.binding});
        return {status:201,body:{verification:verificationView(verification)}};
      }finally{await driver.close();}
    }finally{this.#busy=false;}
  }
  async handle(projectId:string,who:Principal,method:string,segments:readonly string[],raw:unknown,reauthorize:Reauthorize):Promise<{status:number;body:unknown}>{
    const path=segments.join('/');if(method==='GET'&&!path)return {status:200,body:this.capabilities(projectId,who)};
    const b=await this.#fresh(projectId,who,reauthorize);
    if(method==='GET'){
      if(segments.length===3&&segments[0]==='captures'&&segments[2]==='correction')return {status:200,body:this.#store.getIntentCorrection(projectId,who.id,id(segments[1],'captureId'))};
      if(segments.length===2&&segments[0]==='captures')return {status:200,body:{capture:captureView(this.#store.getIntentCapture(projectId,who.id,id(segments[1],'captureId')))}};
      if(segments.length===3&&segments[0]==='verifications'&&segments[2]==='review')return {status:200,body:{review:this.#store.getIntentReviewEvent(projectId,who.id,id(segments[1],'verificationId'))}};
      if(segments.length===2&&segments[0]==='verifications')return {status:200,body:{verification:verificationView(this.#store.getIntentVerification(projectId,who.id,id(segments[1],'verificationId')))}};
      if(segments.length===2&&segments[0]==='requirements'){const a=this.#store.approvedIntent(projectId,who.id,id(segments[1],'requirementId'));return {status:200,body:{requirement:a.requirement,capture:captureView(a.capture),proposalEventId:a.proposalEventId,approvalEventId:a.approvalEventId}};}
      fail(404,'not_found','Not found');
    }
    if(method!=='POST')fail(404,'not_found','Not found');
    if(path==='capture')return this.#capture(projectId,who,b,raw,reauthorize);
    if(path==='verify')return this.#verify(projectId,who,b,raw,reauthorize);
    if(segments.length===3&&segments[0]==='verifications'&&segments[2]==='review')return this.#review(projectId,who,b,id(segments[1],'verificationId'),raw,reauthorize);
    const body=asObject(raw);
    if(path==='correct'||path==='answer'){
      const grounded=path==='correct' && this.#store.orchestration.enrolled(projectId);
      onlyKeys(body,path==='correct'?['requestId','captureId','text',...(grounded?['channel','final','selection']:[])]:['requestId','captureId','choiceId']);
      const requestId=id(body.requestId,'requestId'),captureId=id(body.captureId,'captureId');
      const capture=this.#store.getIntentCapture(projectId,who.id,captureId);
      if(grounded){
        if((body.channel!=='voice' && body.channel!=='text')||body.final!==true)
          fail(400,'final_required','Corrections require final typed or voice input');
        const selected=protocolBoundary(sharedSelection,body.selection,'exact measured selection');
        if(fingerprint(jsonObject(selected))!==fingerprint(jsonObject(capture.selection)))
          fail(409,'stale_selection','Use the exact measured selection');
      }
      if(capture.bindingDigest!==b.digest||!b.allow.has(capture.source.htmlSha256))fail(409,'intent_setup_changed','Capture no longer belongs to the reviewed fixture setup');
      const {compileIntent}=await import('@merlin/intent');await this.#fresh(projectId,who,reauthorize);
      const receipt=path==='correct'
        ?this.#store.correctIntent(projectId,who.id,captureId,requestId,fingerprint(jsonObject(body)),str(body.text,'text',INTENT_CORRECTION_MAX_CHARS),compileIntent,grounded&&body.channel==='voice'?'voice':'text')
        :this.#store.answerIntent(projectId,who.id,captureId,requestId,fingerprint(jsonObject(body)),digest(body.choiceId),compileIntent);
      return {status:receipt.replayed?200:201,body:receipt};
    }
    if(segments.length===3&&segments[0]==='requirements'&&segments[2]==='approve'){
      onlyKeys(body,['requestId','planHash']);const requirementId=id(segments[1],'requirementId'),requestId=id(body.requestId,'requestId'),planHash=digest(body.planHash);
      const {capture}=this.#store.getIntentProposal(projectId,who.id,requirementId);
      if(capture.bindingDigest!==b.digest||!b.allow.has(capture.source.htmlSha256))fail(409,'intent_setup_changed','Proposal no longer belongs to the reviewed fixture setup');
      await this.#fresh(projectId,who,reauthorize);
      return {status:200,body:this.#store.approveIntent(projectId,who.id,requirementId,requestId,planHash)};
    }
    fail(404,'not_found','Not found');
  }
}
