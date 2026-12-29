import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import type { ActionDescriptor, ActionReceipt, ActionRequest, Candidate, Event, Objects, ObservationPayload, ReplayDriver, Selection, Surface } from '@merlin/intent';
import { parseId, parseRevision, parseSurface, parseSelection, parseEvent, parseActionRequest, validateActionRequest, nextRevision, safeParse } from '@merlin/protocol';
import { PinnedBundle, sha256 } from './bundle.js';
import { measureDOM } from './dom.js';
import { resolveAnchor, validateAnchor, type MeasuredObject, type ObjectAnchor, type Resolution } from './identity.js';

export type Viewport = {width:number;height:number};
export type BrowserAction =
  | {id:string;label:string;objectId:string;kind:'click'}
  | {id:string;label:string;objectId:string;kind:'fill';maxLength:number};
export interface RuntimeSetup {
  setupId:string; projectId:string; surfaceId:string; title:string;
  bundle:PinnedBundle; pin:Candidate; viewport:Viewport;
  anchors?:readonly ObjectAnchor[]; actions?:readonly BrowserAction[];
  /** Host-approved initial scroll in CSS px; part of replay setup identity. */
  scroll?:{x:number;y:number};
  /** Host-reviewed, bounded ordinary local click history. Never executes arbitrary selectors or remote actions. */
  replayClicks?:readonly string[];
  chromiumPath?:string;
}
type TraceStep=ObservationPayload['steps'][number];
type Measurement={objects:MeasuredObject[];hit:number|null};
export type EvidenceSnapshot={capturedAt:string;viewport:Viewport;bundleDigest:string;surface:Surface;projectionDigest:string;pngDigest?:string;png?:Uint8Array};
const ORIGIN='http://127.0.0.1:49159';
const CSP="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; manifest-src 'none'; media-src 'none'";
const invariant: (ok:unknown,message:string)=>asserts ok = (ok,message)=>{if(!ok)throw Error(message);};
function canonical(v:unknown):unknown {return Array.isArray(v)?v.map(canonical):v!==null&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;}
const exact=(a:unknown,b:unknown)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const plainId=(s:string)=>safeParse(parseId,s).success;
const alive=(signal?:AbortSignal)=>{if(signal?.aborted)throw Error('Interrupted');};
const timeout=8000;
// Leave room for Core's HTTP/event envelope under its 128 KiB body limit.
function coreWire<T>(value:T):T {invariant(Buffer.byteLength(JSON.stringify(value),'utf8')<=120*1024,'Evidence exceeds Core wire byte budget');return value;}
function descriptor(action:BrowserAction):ActionDescriptor {
  return {id:action.id,label:action.label,mutates:true,inputSchema:action.kind==='click'
    ? {type:'object',properties:{},required:[],additionalProperties:false}
    : {type:'object',properties:{value:{type:'string',maxLength:action.maxLength}},required:['value'],additionalProperties:false}};
}
/**
 * Single isolated replay session. Only local, closed bundle artifacts; no ambient
 * credentials, no caller JS, no navigation or external requests. Operator still
 * needs OS network-deny isolation for arbitrary hostile executable build code.
 */
export class ChromiumEvidenceRuntime implements ReplayDriver {
  #config:RuntimeSetup;
  readonly setupId:string;
  #anchors=new Map<string,ObjectAnchor>();
  #actions:BrowserAction[];
  #trace:TraceStep[]=[];
  #revision=0;
  #browser:Browser|undefined;
  #context:BrowserContext|undefined;
  #page:Page|undefined;
  #cdp:CDPSession|undefined;
  #world:number|undefined;
  #blocked=false;
  #busy=false;
  #seen=new Set<string>();
  constructor(setup:RuntimeSetup) {
    const {width,height}=setup.viewport;
    invariant(Number.isSafeInteger(width)&&width>=240&&width<=1920&&Number.isSafeInteger(height)&&height>=240&&height<=1440,'Invalid viewport');
    invariant([setup.setupId,setup.projectId,setup.surfaceId].every(plainId)&&setup.pin.projectId===setup.projectId&&setup.pin.surfaceId===setup.surfaceId&&Number.isSafeInteger(setup.pin.initialRevision)&&setup.pin.initialRevision>=0,'Invalid setup scope');
    parseRevision(setup.pin.projectRevision);
    invariant(typeof setup.title==='string'&&setup.title.length<=140,'Invalid Core surface title');
    PinnedBundle.assertNative(setup.bundle);
    setup.bundle.assertPin(setup.pin.artifact);
    if(setup.scroll)invariant([setup.scroll.x,setup.scroll.y].every(v=>Number.isSafeInteger(v)&&v>=0&&v<=100000),'Invalid initial scroll');
    if(setup.replayClicks)invariant(setup.replayClicks.length<=16&&setup.replayClicks.every(v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(v)),'Invalid reviewed click history');
    this.#config={...setup,viewport:structuredClone(setup.viewport),pin:structuredClone(setup.pin),...(setup.scroll?{scroll:structuredClone(setup.scroll)}:{}),...(setup.replayClicks?{replayClicks:[...setup.replayClicks]}:{})};
    for(const a of setup.anchors??[])this.#addAnchor(a);
    this.#actions=structuredClone([...(setup.actions??[])]);
    invariant(this.#actions.length<=32&&new Set(this.#actions.map(a=>a.id)).size===this.#actions.length,'Invalid action registry');
    for(const a of this.#actions){
      invariant(plainId(a.id)&&plainId(a.objectId)&&typeof a.label==='string'&&a.label.length<=128&&['click','fill'].includes(a.kind),'Invalid registered action');
      if(a.kind==='fill')invariant(Number.isSafeInteger(a.maxLength)&&a.maxLength>=1&&a.maxLength<=512,'Invalid fill limit');
    }
    parseSurface({id:setup.surfaceId,projectId:setup.projectId,kind:'preview',title:setup.title,revision:setup.pin.initialRevision,state:{objects:{}},actions:this.#actions.map(descriptor),artifact:setup.pin.artifact});
    this.setupId='browser-setup:'+sha256(JSON.stringify(canonical({id:setup.setupId,projectId:setup.projectId,surfaceId:setup.surfaceId,viewport:setup.viewport,actions:this.#actions,...(setup.scroll?{scroll:setup.scroll}:{}),...(setup.replayClicks?.length?{replayClicks:setup.replayClicks}:{})})));
  }
  #addAnchor(anchor:ObjectAnchor):void {
    validateAnchor(anchor);
    invariant(!this.#anchors.has(anchor.objectId)&&this.#anchors.size<64,'Duplicate object or anchor limit');
    this.#anchors.set(anchor.objectId,structuredClone(anchor));
  }
  anchors():ObjectAnchor[]{return structuredClone([...this.#anchors.values()]);}
  async close():Promise<void>{
    const browser=this.#browser; this.#browser=undefined;this.#context=undefined;this.#page=undefined;this.#cdp=undefined;this.#world=undefined;
    await browser?.close();
  }
  async reset(setupId:string,pin:Candidate,signal?:AbortSignal):Promise<void>{
    alive(signal);
    invariant(!this.#busy,'Replay busy');
    this.#busy=true;
    try{
      invariant(setupId===this.setupId&&exact(pin,this.#config.pin),'Unregistered setup or stale candidate');
      this.#config.bundle.assertPin(pin.artifact);
      await this.close();
      this.#blocked=false;this.#revision=this.#config.pin.initialRevision;this.#trace=[];this.#seen.clear();
      this.#browser=await chromium.launch({executablePath:this.#config.chromiumPath??process.env.CHROMIUM_PATH??'/usr/bin/chromium',chromiumSandbox:true,headless:true,timeout:15000,
        env:{PATH:process.env.PATH??'/usr/bin:/bin',HOME:'/tmp',LANG:'C.UTF-8'},
        args:['--disable-background-networking','--disable-sync','--no-first-run','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
      this.#context=await this.#browser.newContext({viewport:this.#config.viewport,deviceScaleFactor:1,offline:true,serviceWorkers:'block',acceptDownloads:false,permissions:[],reducedMotion:'reduce'});
      this.#context.setDefaultTimeout(timeout);
      const entry=ORIGIN+this.#config.bundle.entry;
      await this.#context.route('**/*',async route=>{
        const req=route.request();const url=new URL(req.url());
        const file=url.origin===ORIGIN&&(!url.search||req.url()===entry)&&!url.hash&&req.method()==='GET'?this.#config.bundle.resource(url.pathname):undefined;
        if(!file||(req.isNavigationRequest()&&req.url()!==entry)){this.#blocked=true;await route.abort('blockedbyclient');return;}
        await route.fulfill({status:200,body:file.bytes,headers:{'content-type':file.contentType,'content-security-policy':CSP,'x-content-type-options':'nosniff','cache-control':'no-store','referrer-policy':'no-referrer'}});
      });
      await this.#context.routeWebSocket('**/*',ws=>{this.#blocked=true;void ws.close({code:1008,reason:'Offline evidence'});});
      this.#page=await this.#context.newPage();
      this.#context.on('page',page=>{if(page!==this.#page){this.#blocked=true;void page.close();}});
      this.#page.on('download',download=>{this.#blocked=true;void download.cancel();});
      this.#page.on('dialog',dialog=>{this.#blocked=true;void dialog.dismiss();});
      this.#page.on('framenavigated',frame=>{if(frame===this.#page?.mainFrame()&&frame.url()!==entry)this.#blocked=true;});
      await this.#page.goto(entry,{waitUntil:'load',timeout});
      this.#cdp=await this.#context.newCDPSession(this.#page);
      const tree=await this.#cdp.send('Page.getFrameTree');
      const world=await this.#cdp.send('Page.createIsolatedWorld',{frameId:tree.frameTree.frame.id,worldName:'merlin-measure'});
      this.#world=world.executionContextId;
      for(const reviewedId of this.#config.replayClicks??[]){
        alive(signal);this.#healthy();
        const button=this.#page.locator('button[data-merlin-id="'+reviewedId+'"]');
        invariant(await button.count()===1&&await button.isVisible()&&await button.isEnabled(),'Reviewed replay button unavailable or ambiguous');
        await button.click({timeout:1500});
        this.#healthy();
      }
      if(this.#config.scroll){
        const {x,y}=this.#config.scroll;
        // Fixed host-owned routine, numeric validated inputs; no caller JS.
        const result=await this.#cdp.send('Runtime.evaluate',{expression:'(()=>{window.scrollTo({left:'+x+',top:'+y+',behavior:"instant"});return {x:window.scrollX,y:window.scrollY}})()',contextId:this.#world,returnByValue:true,timeout});
        invariant(!result.exceptionDetails&&result.result.value?.x===x&&result.result.value?.y===y,'Approved initial scroll could not be reproduced');
      }
      alive(signal);
      this.#healthy();
    }catch(e){await this.close();throw e;}finally{this.#busy=false;}
  }
  #healthy():void{
    invariant(this.#page&&this.#cdp&&this.#world&&!this.#blocked&&this.#page.url()===ORIGIN+this.#config.bundle.entry,'Evidence browser unavailable or attempted forbidden navigation/resource');
  }
  async #measure(point?:{x:number;y:number},signal?:AbortSignal):Promise<Measurement>{
    alive(signal);this.#healthy();
    const expression='('+measureDOM.toString()+')('+JSON.stringify(point??null)+')';
    // A bounded, fixed host-owned function. No caller-passed source or selector.
    const result=await this.#cdp!.send('Runtime.evaluate',{expression,contextId:this.#world!,returnByValue:true,timeout});
    alive(signal);this.#healthy();
    invariant(!result.exceptionDetails&&result.result.value,'Measurement failed');
    return result.result.value as Measurement;
  }
  async #settled(signal?:AbortSignal):Promise<Measurement>{
    // Reject moving or nondeterministic geometry; never silently freeze animation
    // by modifying the program's DOM/CSS.
    const projection=(m:Measurement)=>[...this.#resolved(m)].map(([id,r])=>[id,r.status==='matched'?{status:r.status,method:r.method,fingerprint:r.candidate.fingerprint,properties:r.candidate.properties}:r]);
    let a=await this.#measure(undefined,signal);
    for(let attempt=0;attempt<4;attempt++){
      await new Promise(r=>setTimeout(r,80));
      const b=await this.#measure(undefined,signal);
      if(exact(projection(a),projection(b)))return b;
      a=b;
    }
    throw Error('Unstable observed projection');
  }
  #resolved(m:Measurement):Map<string,Resolution>{
    const found=new Map([...this.#anchors].map(([id,anchor])=>[id,resolveAnchor(anchor,m.objects)]));
    const reverse=new Map<number,string[]>();
    for(const [id,r] of found)if(r.status==='matched'){const list=reverse.get(r.candidate.index)??[];list.push(id);reverse.set(r.candidate.index,list);}
    for(const list of reverse.values())if(list.length>1)for(const id of list)found.set(id,{status:'blocked',reason:'identity-conflict'});
    return found;
  }
  /** Private host-only inventory; never use as a user/agent authority or broadcast it. */
  async survey(signal?:AbortSignal):Promise<MeasuredObject[]>{invariant(!this.#busy,'Replay busy');return structuredClone((await this.#measure(undefined,signal)).objects);}
  /** A trusted host supplies a click in viewport CSS pixels and a canonical logical ID. */
  async captureAt(objectId:string,point:{x:number;y:number},signal?:AbortSignal):Promise<Selection>{
    invariant(!this.#busy&&plainId(objectId)&&Number.isFinite(point.x)&&Number.isFinite(point.y)&&point.x>=0&&point.y>=0&&point.x<this.#config.viewport.width&&point.y<this.#config.viewport.height,'Invalid selection');
    point={x:point.x,y:point.y};
    const measurement=await this.#measure(point,signal);
    const candidate=measurement.hit===null?undefined:measurement.objects[measurement.hit];
    invariant(candidate&&candidate.properties.visible,'No visible object at point');
    await new Promise(r=>setTimeout(r,80));
    const confirmed=await this.#measure(point,signal);
    const same=confirmed.hit===null?undefined:confirmed.objects[confirmed.hit];
    invariant(same&&exact(same.fingerprint,candidate.fingerprint)&&exact(same.properties,candidate.properties),'Selection changed while capturing');
    return this.#capture(objectId,same,confirmed);
  }
  async captureSemantic(objectId:string,semanticId:string,signal?:AbortSignal):Promise<Selection>{
    invariant(!this.#busy&&plainId(semanticId),'Invalid semantic ID');
    const measurement=await this.#measure(undefined,signal);
    const candidates=measurement.objects.filter(c=>c.fingerprint.stableId===semanticId);
    invariant(candidates.length===1&&candidates[0]!.properties.visible,'Missing, hidden or duplicate semantic ID');
    await new Promise(r=>setTimeout(r,80));
    const confirmed=await this.#measure(undefined,signal);
    const same=confirmed.objects.filter(c=>c.fingerprint.stableId===semanticId);
    invariant(same.length===1&&exact(same[0]!.fingerprint,candidates[0]!.fingerprint)&&exact(same[0]!.properties,candidates[0]!.properties),'Selection changed while capturing');
    return this.#capture(objectId,same[0]!,confirmed);
  }
  #capture(objectId:string,candidate:MeasuredObject,m:Measurement):Selection{
    const anchor={objectId,fingerprint:candidate.fingerprint};
    const resolved=resolveAnchor(anchor,m.objects);
    invariant(resolved.status==='matched'&&resolved.candidate.index===candidate.index,'Selected object cannot be identified unambiguously');
    for(const a of this.#anchors.values()){
      const prior=resolveAnchor(a,m.objects);
      invariant(prior.status!=='matched'||prior.candidate.index!==candidate.index,'Object already bound');
    }
    const selection=parseSelection({projectId:this.#config.projectId,surfaceId:this.#config.surfaceId,objectId,surfaceRevision:this.#revision,properties:structuredClone(candidate.properties)});
    this.#addAnchor(anchor);
    return selection;
  }
  async observe(signal?:AbortSignal):Promise<Surface>{
    invariant(!this.#busy,'Replay busy');
    return this.#surface(await this.#settled(signal));
  }
  #surface(m:Measurement):Surface{
    const objects:Objects=Object.create(null);const identity:Record<string,unknown>=Object.create(null);
    for(const [id,r] of this.#resolved(m)){
      if(r.status==='matched'){
        objects[id]=structuredClone(r.candidate.properties);
        identity[id]={status:r.status,method:r.method};
      }else identity[id]=r;
    }
    return coreWire(parseSurface({id:this.#config.surfaceId,projectId:this.#config.projectId,kind:'preview',title:this.#config.title,
      revision:this.#revision,artifact:structuredClone(this.#config.pin.artifact),actions:this.#actions.map(descriptor),
      state:{objects,identity,viewport:structuredClone(this.#config.viewport),bundleDigest:this.#config.bundle.digest}}));
  }
  async act(request:ActionRequest,signal?:AbortSignal):Promise<ActionReceipt>{
    // Snapshot and validate own plain JSON at entry; no use of mutable caller data after await.
    const parsed=safeParse(parseActionRequest,request);
    if(!parsed.success){if(!this.#busy)this.#blocked=true;return {status:'failed',requestId:'invalid-request'};}
    request=parsed.data;
    const id=request.id;
    if(signal?.aborted)return {status:'interrupted',requestId:id};
    if(this.#busy)return {status:'failed',requestId:id};
    this.#busy=true;
    try{
      invariant(plainId(id)&&!this.#seen.has(id)&&this.#seen.size<64&&request.projectId===this.#config.projectId&&request.surfaceId===this.#config.surfaceId&&request.expectedRevision===this.#revision,'Action scope or revision mismatch');
      const action=this.#actions.find(a=>a.id===request.actionId);
      invariant(action&&request.input&&typeof request.input==='object'&&!Array.isArray(request.input),'Unknown action');
      const keys=Object.keys(request.input);
      if(action.kind==='click')invariant(keys.length===0,'Unexpected click input');
      else invariant(keys.length===1&&keys[0]==='value'&&typeof request.input.value==='string'&&[...request.input.value].length<=action.maxLength&&!/[\u0000-\u001f]/.test(request.input.value),'Invalid fill input');
      this.#seen.add(id);
      const m=await this.#measure(undefined,signal);
      validateActionRequest(this.#surface(m),request);
      const resultRevision=nextRevision(this.#revision);
      const r=this.#resolved(m).get(action.objectId);
      invariant(r?.status==='matched'&&r.candidate.properties.visible&&r.candidate.properties.enabled,'Unresolved action object');
      const p=r.candidate.properties;
      invariant(typeof p.x==='number'&&typeof p.y==='number'&&typeof p.width==='number'&&typeof p.height==='number','Invalid action geometry');
      const x=p.x+p.width/2,y=p.y+p.height/2;
      const at=await this.#measure({x,y},signal);
      const selected=this.#resolved(at).get(action.objectId);
      invariant(selected?.status==='matched'&&at.hit===selected.candidate.index,'Action point obscured or object drifted');
      if(action.kind==='fill')invariant(['textbox','searchbox'].includes(r.candidate.fingerprint.role)&&typeof p.value==='string','Not a supported text input');
      await this.#page!.mouse.click(x,y);
      if(action.kind==='fill'){
        const focused=this.#resolved(await this.#measure(undefined,signal)).get(action.objectId);
        invariant(focused?.status==='matched'&&focused.candidate.properties.focused===true,'Input focus changed before typing');
        await this.#page!.keyboard.press('Control+a');await this.#page!.keyboard.insertText(request.input.value as string);
        const filled=this.#resolved(await this.#measure(undefined,signal)).get(action.objectId);
        invariant(filled?.status==='matched'&&filled.candidate.properties.value===request.input.value,'Input did not accept the registered value');
      }
      this.#healthy();alive(signal);
      await this.#settled(signal);
      this.#revision=resultRevision;
      this.#trace.push({request:structuredClone(request),status:'completed',resultRevision:this.#revision});
      return {status:'completed',requestId:id,resultRevision:this.#revision};
    }catch{
      // Following a failed side-effect, the run is tainted; a fresh reset is required.
      this.#blocked=true;
      return {status:signal?.aborted?'interrupted':'failed',requestId:id};
    }finally{this.#busy=false;}
  }
  /** Fresh browser observation; selected properties are re-read at this exact revision. */
  async captureObservation(objectId:string,signal?:AbortSignal):Promise<{surface:Surface;selection:Selection;observation:Event}>{
    const surface=await this.observe(signal);
    const objects=surface.state.objects as Objects;
    invariant(Object.hasOwn(objects,objectId),'Selected object missing or ambiguous');
    const selection=parseSelection({projectId:surface.projectId,surfaceId:surface.id,objectId,surfaceRevision:surface.revision,properties:structuredClone(objects[objectId]!)});
    const payload:ObservationPayload={objectId,projectRevision:this.#config.pin.projectRevision,surfaceId:surface.id,surfaceRevision:surface.revision,artifact:structuredClone(this.#config.pin.artifact),objects,setupId:this.setupId,initialRevision:this.#config.pin.initialRevision,status:'completed',steps:structuredClone(this.#trace)};
    return {surface,selection,observation:coreWire(parseEvent({id:randomUUID(),projectId:surface.projectId,source:'system',type:'intent.observed',timestamp:new Date().toISOString(),payload}))};
  }
  async snapshot(includePng=false,signal?:AbortSignal):Promise<EvidenceSnapshot>{
    const surface=await this.observe(signal);
    const result:EvidenceSnapshot={capturedAt:new Date().toISOString(),viewport:structuredClone(this.#config.viewport),bundleDigest:this.#config.bundle.digest,surface,projectionDigest:sha256(JSON.stringify(surface))};
    if(includePng){const png=await this.#page!.screenshot({timeout});this.#healthy();alive(signal);
      invariant(exact(surface,await this.observe(signal)),'Projection changed while capturing screenshot');
      result.png=png;result.pngDigest=sha256(png);}
    return result;
  }
}
