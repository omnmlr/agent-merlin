/** Durable, owner-private authority for one fixed structured design document.
 * No arbitrary HTML, action registry, browser command or provider operation.
 * CoreStore supplies the same transaction and event publisher used by all
 * canonical surfaces. The HTTP host reauthenticates before every admission. */
import { createHash,randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { PinnedBundle } from '@merlin/evidence-runtime';
import type { ObjectAnchor } from '@merlin/evidence-runtime';
import { parseEvent,parseSelection,parseSurface } from '@merlin/protocol';
import { prepareOwnerDesignChange,reviewOwnerDesignChange } from '@merlin/intelligence';
import type { CurrentOwnerDesign,OwnerDesignAppliedReceipt,OwnerDesignPin,OwnerDesignPlan,OwnerDesignScope,ReviewedOwnerDesign } from '@merlin/intelligence';
import type { CompileInput } from '@merlin/intent';
import { fail } from './errors.ts';
import { fingerprint,jsonObject,revision } from './validation.ts';
import type { Event,Principal,Project,Requirement,Surface } from './types.ts';

export const DESIGN_SURFACE='owner-structured-design-v1';
export const DESIGN_OBJECT='cta';
export const DESIGN_ENTRY='/index.html';
export const DESIGN_VIEWPORT=Object.freeze({width:1280,height:1200});
export const DESIGN_LIMITS=Object.freeze({minDimension:16,maxDimension:1024,maxProposals:64,maxCommits:32,maxText:80,maxInstruction:400});
export type DesignDocument={schema:'merlin.structured-design/v1';heading:string;buttonText:string;width:number;height:number};
type State={document:DesignDocument;project:Project;surface:Surface;pin:OwnerDesignPin};
type StoredPlan={requestId:string;fingerprint:string;scope:OwnerDesignScope;input:CompileInput;anchors:ObjectAnchor[];setupBaseId:string;plan:OwnerDesignPlan};
type StoredApply={requestId:string;fingerprint:string;review:ReviewedOwnerDesign;receipt:OwnerDesignAppliedReceipt};
type Row=Record<string,unknown>;
type Access={
  project(id:string):Project;scope(id:string):string|null;owner(id:string,subject:string):void;surface(id:string,surfaceId:string):Surface;
  requirements(id:string,subject:string):Requirement[];
  write<T>(fn:(events:Event[])=>T):T;
  publish(surface:Surface,previousRevision:number|null,events:Event[]):void;
};
const hash=(value:unknown)=>fingerprint(jsonObject(value));
const same=(a:unknown,b:unknown)=>hash(a)===hash(b);
const decode=<T>(row:Row,col='data')=>JSON.parse(String(row[col])) as T;
const escape=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
export const designDimension=(v:unknown):number=>{
  if(typeof v!=='number'||!Number.isSafeInteger(v)||v<DESIGN_LIMITS.minDimension||v>DESIGN_LIMITS.maxDimension)fail(400,'invalid_design_dimension','Dimensions must be integral CSS pixels from 16 to 1024');
  return v;
};
export const designText=(v:unknown):string=>{
  if(typeof v!=='string'||v!==v.trim()||!v.length||v.length>DESIGN_LIMITS.maxText||/[\x00-\x1f\x7f<>]/.test(v)||/^(?:javascript|vbscript|data):/i.test(v))fail(400,'invalid_design_text','Use plain text of 1–80 characters');
  return v;
};
function validatedDocument(v:DesignDocument):DesignDocument {
  if(v.schema!=='merlin.structured-design/v1')fail(500,'invalid_design_storage','Stored design schema is unavailable');
  return {schema:v.schema,heading:designText(v.heading),buttonText:designText(v.buttonText),width:designDimension(v.width),height:designDimension(v.height)};
}
/** Only fixed markup and a closed typed design schema; no CSS, external assets,
 * scripts, navigation, URL or filesystem paths from a caller. */
export function renderDesign(raw:DesignDocument):Buffer {
  const d=validatedDocument(raw);
  return Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Merlin structured design</title><style>
  *{box-sizing:border-box}body{margin:0;padding:40px;background:#f8f9fb;font:16px Arial,sans-serif;color:#192333}
  h1{margin:0 0 24px;font:700 32px Arial,sans-serif;overflow-wrap:anywhere}
  button{display:block;box-sizing:border-box;width:${d.width}px;height:${d.height}px;margin:0;padding:0;border:0;border-radius:8px;background:#5044c8;color:#fff;font:600 16px Arial,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  </style></head><body><main><h1 data-merlin-id="title">${escape(d.heading)}</h1><button type="button" data-merlin-id="primary-cta">${escape(d.buttonText)}</button></main></body></html>`,'utf8');
}
export function designBundle(bytes:Uint8Array):PinnedBundle {
  if(bytes.byteLength<1||bytes.byteLength>8192)fail(500,'invalid_design_storage','Stored design bytes are outside the fixed template bound');
  return new PinnedBundle(DESIGN_ENTRY,[{path:DESIGN_ENTRY,bytes}]);
}
export function designCandidate(state:State) {
  return {projectId:state.project.id,projectRevision:state.project.revision,surfaceId:DESIGN_SURFACE,initialRevision:state.surface.revision,artifact:state.pin.artifact};
}
export function initOwnerDesignSchema(db:DatabaseSync):void{
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_design_documents(
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,tenant_id TEXT NOT NULL,owner_id TEXT NOT NULL,
      revision INTEGER NOT NULL,creation_request_id TEXT NOT NULL,creation_fingerprint TEXT NOT NULL,creation_state TEXT NOT NULL,
      document_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS owner_design_artifacts(
      project_id TEXT NOT NULL REFERENCES owner_design_documents(project_id) ON DELETE CASCADE,revision INTEGER NOT NULL,
      sha256 TEXT NOT NULL,document_json TEXT NOT NULL,artifact_json TEXT NOT NULL,html_bytes BLOB NOT NULL,
      PRIMARY KEY(project_id,revision));
    CREATE TABLE IF NOT EXISTS owner_design_events(
      project_id TEXT NOT NULL REFERENCES owner_design_documents(project_id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,id TEXT NOT NULL UNIQUE,tenant_id TEXT NOT NULL,owner_id TEXT NOT NULL,data TEXT NOT NULL,
      PRIMARY KEY(project_id,seq));
    CREATE TABLE IF NOT EXISTS owner_design_proposals(
      project_id TEXT NOT NULL REFERENCES owner_design_documents(project_id) ON DELETE CASCADE,request_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,owner_id TEXT NOT NULL,fingerprint TEXT NOT NULL,digest TEXT,data_sha256 TEXT NOT NULL,data TEXT NOT NULL,
      PRIMARY KEY(project_id,request_id),UNIQUE(project_id,digest));
    CREATE TABLE IF NOT EXISTS owner_design_receipts(
      project_id TEXT NOT NULL REFERENCES owner_design_documents(project_id) ON DELETE CASCADE,request_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,owner_id TEXT NOT NULL,fingerprint TEXT NOT NULL,proposal_digest TEXT NOT NULL,
      review_digest TEXT NOT NULL,data_sha256 TEXT NOT NULL,data TEXT NOT NULL,
      PRIMARY KEY(project_id,request_id),UNIQUE(project_id,proposal_digest),UNIQUE(project_id,review_digest));
  `);
}
export class OwnerDesignState {
  private readonly db:DatabaseSync;private readonly access:Access;
  constructor(db:DatabaseSync,access:Access){this.db=db;this.access=access;}
  private authorize(projectId:string,who:Principal):OwnerDesignScope {
    if(!who.authScope||who.roleCeiling!=='owner'||this.access.scope(projectId)!==who.authScope)fail(403,'design_owner_required','Current owner authority in the verified organization is required');
    this.access.owner(projectId,who.id);
    return {projectId,actorId:who.id,tenantId:who.authScope};
  }
  private row(scope:OwnerDesignScope):Row|null {
    const r=this.db.prepare('SELECT * FROM owner_design_documents WHERE project_id=?').get(scope.projectId) as Row|undefined;
    if(!r)return null;
    if(r.owner_id!==scope.actorId||r.tenant_id!==scope.tenantId)fail(404,'design_not_found','Design document not found');
    return r;
  }
  private surface(projectId:string,doc:DesignDocument,artifact:OwnerDesignPin['artifact'],rev:number):Surface {
    return parseSurface({id:DESIGN_SURFACE,projectId,kind:'preview',title:'Structured design',revision:rev,artifact,actions:[],
      state:{structuredDesign:doc,objects:{cta:{width:doc.width,height:doc.height,text:doc.buttonText},heading:{text:doc.heading}},renderedMeasurements:false}}) as Surface;
  }
  private artifact(scope:OwnerDesignScope,rev:number):{document:DesignDocument;artifact:OwnerDesignPin['artifact'];bytes:Buffer;bundle:PinnedBundle}{
    const r=this.db.prepare('SELECT * FROM owner_design_artifacts WHERE project_id=? AND revision=?').get(scope.projectId,rev) as Row|undefined;
    if(!r)fail(500,'invalid_design_storage','Stored immutable design artifact is absent');
    const doc=validatedDocument(decode<DesignDocument>(r,'document_json')),artifact=decode<OwnerDesignPin['artifact']>(r,'artifact_json'),raw=r.html_bytes;
    if(!(raw instanceof Uint8Array))fail(500,'invalid_design_storage','Invalid immutable design bytes');
    const bytes=Buffer.from(raw),bundle=designBundle(bytes);
    if(!bytes.equals(renderDesign(doc))||bundle.digest!==r.sha256||!same(artifact,bundle.artifact(DESIGN_SURFACE,rev)))fail(500,'invalid_design_storage','Stored design artifact and document do not match');
    return {document:doc,artifact,bytes,bundle};
  }
  current(projectId:string,who:Principal):State|null {
    const scope=this.authorize(projectId,who),r=this.row(scope);
    if(!r)return null;
    const project=this.access.project(projectId),surface=this.access.surface(projectId,DESIGN_SURFACE),rev=Number(r.revision);
    const item=this.artifact(scope,rev),doc=decode<DesignDocument>(r,'document_json');
    if(!same(doc,item.document)||!same(surface,this.surface(projectId,item.document,item.artifact,rev))||project.revision!==this.access.project(projectId).revision)
      fail(409,'design_state_changed','Current structured design state changed or is unavailable');
    return {document:item.document,project,surface,pin:{projectRevision:project.revision,surfaceId:DESIGN_SURFACE,surfaceRevision:rev,objectId:DESIGN_OBJECT,artifact:item.artifact}};
  }
  requireCurrent(projectId:string,who:Principal):State {
    const state=this.current(projectId,who);if(!state)fail(404,'design_not_found','Create a structured design first');return state;
  }
  bundleFor(projectId:string,who:Principal,pin:OwnerDesignPin):PinnedBundle{
    const scope=this.authorize(projectId,who),state=this.requireCurrent(projectId,who);
    if(!same(state.pin,pin))fail(409,'stale_design','The selected design revision has changed');
    return this.artifact(scope,pin.surfaceRevision).bundle;
  }
  historicalArtifact(projectId:string,who:Principal,rev:number,sha256:string){
    const scope=this.authorize(projectId,who);
    if(!this.row(scope))return null;
    const exists=this.db.prepare('SELECT 1 FROM owner_design_artifacts WHERE project_id=? AND revision=? AND sha256=?').get(projectId,rev,sha256);
    if(!exists)return null;
    const item=this.artifact(scope,rev);
    return {artifact:item.artifact,document:item.document,contentType:'text/html; charset=utf-8',encoding:'base64',contentBase64:item.bytes.toString('base64'),
      rawHtmlSha256:createHash('sha256').update(item.bytes).digest('hex')};
  }
  private newArtifact(scope:OwnerDesignScope,doc:DesignDocument,rev:number){
    const bytes=renderDesign(doc),artifact=designBundle(bytes).artifact(DESIGN_SURFACE,rev);
    this.db.prepare('INSERT INTO owner_design_artifacts(project_id,revision,sha256,document_json,artifact_json,html_bytes) VALUES(?,?,?,?,?,?)')
      .run(scope.projectId,rev,artifact.sha256!,JSON.stringify(doc),JSON.stringify(artifact),bytes);
    return artifact;
  }
  create(projectId:string,who:Principal,input:{requestId:string;expectedProjectRevision:number;document:DesignDocument}):{state:State;replayed:boolean}{
    const document=validatedDocument(input.document),f=hash(input);
    return this.access.write(events=>{
      const scope=this.authorize(projectId,who),old=this.row(scope);
      if(old){
        if(old.creation_request_id!==input.requestId||old.creation_fingerprint!==f)fail(409,'design_exists','A structured design already exists or the request differs');
        const initial=decode<State>(old,'creation_state'),artifact=this.artifact(scope,0);
        if(initial.project.id!==projectId||initial.project.revision!==input.expectedProjectRevision+1||
           !same(initial.document,artifact.document)||!same(initial.surface,this.surface(projectId,artifact.document,artifact.artifact,0))||
           !same(initial.pin,{projectRevision:initial.project.revision,surfaceId:DESIGN_SURFACE,surfaceRevision:0,objectId:DESIGN_OBJECT,artifact:artifact.artifact}))
          fail(500,'invalid_design_storage','Historical design creation is inconsistent');
        return {state:initial,replayed:true};
      }
      const project=this.access.project(projectId);
      if(project.revision!==input.expectedProjectRevision)fail(409,'stale_design','Project revision changed before creation');
      this.db.prepare('INSERT INTO owner_design_documents(project_id,tenant_id,owner_id,revision,creation_request_id,creation_fingerprint,creation_state,document_json) VALUES(?,?,?,?,?,?,?,?)')
        .run(projectId,scope.tenantId,scope.actorId,0,input.requestId,f,'{}',JSON.stringify(document));
      const artifact=this.newArtifact(scope,document,0),surface=this.surface(projectId,document,artifact,0);
      this.access.publish(surface,null,events);
      const state=this.requireCurrent(projectId,who);
      this.db.prepare('UPDATE owner_design_documents SET creation_state=? WHERE project_id=?').run(JSON.stringify(state),projectId);
      return {state,replayed:false};
    });
  }
  ensurePin(state:State,expected:{projectRevision:number;surfaceRevision:number;artifactSha256:string}):void {
    if(state.pin.projectRevision!==expected.projectRevision||state.pin.surfaceRevision!==expected.surfaceRevision||state.pin.artifact.sha256!==expected.artifactSha256)
      fail(409,'stale_design','The selected design revision changed');
  }
  private eventMatches(scope:OwnerDesignScope,event:unknown):boolean{
    const e=parseEvent(event),row=this.db.prepare('SELECT seq,data FROM owner_design_events WHERE project_id=? AND tenant_id=? AND owner_id=? AND id=?')
      .get(scope.projectId,scope.tenantId,scope.actorId,e.id) as Row|undefined;
    return !!row&&row.seq===e.seq&&same(decode(row),e);
  }
  private planRow(row:Row,scope:OwnerDesignScope):StoredPlan{
    const data=decode<StoredPlan>(row);
    if(row.tenant_id!==scope.tenantId||row.owner_id!==scope.actorId||!same(data.scope,scope)||row.request_id!==data.requestId||row.fingerprint!==data.fingerprint||
      row.data_sha256!==hash(data)||row.digest!==(data.plan.status==='proposed'?data.plan.proposal.proposalDigest:null)||
      !this.eventMatches(scope,data.input.observation)||!this.eventMatches(scope,data.input.correction))
      fail(500,'invalid_design_storage','Stored owner proposal is inconsistent');
    return data;
  }
  priorProposal(projectId:string,who:Principal,requestId:string,f:string):StoredPlan|null{
    const scope=this.authorize(projectId,who);
    const row=this.db.prepare('SELECT * FROM owner_design_proposals WHERE project_id=? AND request_id=?').get(projectId,requestId) as Row|undefined;
    if(!row)return null;
    if(row.owner_id!==scope.actorId||row.tenant_id!==scope.tenantId||row.fingerprint!==f)fail(409,'idempotency_conflict','Proposal request identity differs');
    return this.planRow(row,scope);
  }
  lookupProposal(projectId:string,who:Principal,requestId:string):StoredPlan|null {
    const scope=this.authorize(projectId,who),row=this.db.prepare('SELECT * FROM owner_design_proposals WHERE project_id=? AND request_id=? AND owner_id=? AND tenant_id=?').get(projectId,requestId,scope.actorId,scope.tenantId) as Row|undefined;
    return row?this.planRow(row,scope):null;
  }
  assertProposalBudget(projectId:string,who:Principal):void {
    this.authorize(projectId,who);
    const count=Number(this.db.prepare('SELECT COUNT(*) AS count FROM owner_design_proposals WHERE project_id=?').get(projectId)?.count??0);
    if(count>=DESIGN_LIMITS.maxProposals)fail(409,'design_proposal_limit','Structured design proposal limit reached');
  }
  private privateEvent(scope:OwnerDesignScope,source:'user'|'system',type:string,payload:unknown,time:string,eventId:string=randomUUID()){
    const seq=Number(this.db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS seq FROM owner_design_events WHERE project_id=?').get(scope.projectId)?.seq);
    const e=parseEvent({id:eventId,projectId:scope.projectId,source,type,timestamp:time,seq,payload});
    this.db.prepare('INSERT INTO owner_design_events(project_id,seq,id,tenant_id,owner_id,data) VALUES(?,?,?,?,?,?)')
      .run(scope.projectId,seq,e.id,scope.tenantId,scope.actorId,JSON.stringify(e));
    return e;
  }
  commitProposal(projectId:string,who:Principal,request:{requestId:string;fingerprint:string;pin:OwnerDesignPin;instruction:string;setupBaseId:string},
    capture:Pick<CompileInput,'surface'|'selection'|'observation'>,anchors:ObjectAnchor[]):{data:StoredPlan;replayed:boolean}{
    return this.access.write(()=>{
      const scope=this.authorize(projectId,who),previous=this.priorProposal(projectId,who,request.requestId,request.fingerprint);
      if(previous)return {data:previous,replayed:true};
      const state=this.requireCurrent(projectId,who);
      if(!same(state.pin,request.pin))fail(409,'stale_design','The design changed while measuring');
      this.assertProposalBudget(projectId,who);
      const selection=parseSelection(capture.selection),surface=parseSurface(capture.surface);
      if(selection.projectId!==projectId||selection.surfaceId!==DESIGN_SURFACE||selection.objectId!==DESIGN_OBJECT||selection.surfaceRevision!==state.surface.revision||
        !same(surface.artifact,state.pin.artifact)||surface.revision!==state.surface.revision||selection.properties.width!==state.document.width||selection.properties.height!==state.document.height)
        fail(409,'design_observation_mismatch','Actual rendered selection did not match the structured document');
      const obs=this.privateEvent(scope,'system','intent.observed',capture.observation.payload,capture.observation.timestamp,capture.observation.id);
      const correction=this.privateEvent(scope,'user','intent.corrected',{observationId:obs.id,channel:'text',text:request.instruction},new Date(Math.max(Date.now(),Date.parse(obs.timestamp))).toISOString());
      // Current shared compiled requirements are carried when applicable.
      // Historical private approvals are operation receipts, not permanent constraints.
      // Fixed template content and color are always protected.
      const requirements=this.access.requirements(projectId,who.id).filter(r=>r.status==='approved'&&r.spec.format==='merlin.intent/v0');
      const input:CompileInput={project:state.project,surface,selection,observation:obs,correction,
        protected:[{objectId:'heading',property:'text'},{objectId:DESIGN_OBJECT,property:'text'},{objectId:DESIGN_OBJECT,property:'backgroundColor'},{objectId:DESIGN_OBJECT,property:'color'}],
        requirements};
      const plan=prepareOwnerDesignChange(scope,input),data:StoredPlan={requestId:request.requestId,fingerprint:request.fingerprint,scope,input,anchors,setupBaseId:request.setupBaseId,plan};
      this.db.prepare('INSERT INTO owner_design_proposals(project_id,request_id,tenant_id,owner_id,fingerprint,digest,data_sha256,data) VALUES(?,?,?,?,?,?,?,?)')
        .run(projectId,request.requestId,scope.tenantId,scope.actorId,request.fingerprint,plan.status==='proposed'?plan.proposal.proposalDigest:null,hash(data),JSON.stringify(data));
      return {data,replayed:false};
    });
  }
  private receiptRow(row:Row,scope:OwnerDesignScope):StoredApply {
    const data=decode<StoredApply>(row);
    if(row.tenant_id!==scope.tenantId||row.owner_id!==scope.actorId||!same(data.review.proposal.scope,scope)||!same(data.receipt.scope,scope)||row.request_id!==data.requestId||row.fingerprint!==data.fingerprint||
      row.data_sha256!==hash(data)||row.proposal_digest!==data.receipt.proposalDigest||row.review_digest!==data.review.reviewDigest||row.review_digest!==data.receipt.reviewDigest)
      fail(500,'invalid_design_storage','Stored owner receipt is inconsistent');
    const p=this.proposal(scope,data.receipt.proposalDigest),receipt=data.receipt,review=data.review;
    if(p.plan.status!=='proposed'||!same(p.plan.proposal,review.proposal)||!same(receipt.before,review.proposal.pin)||
      receipt.approvalId!==review.approval.id||!same(receipt.change,review.proposal.change)||!this.eventMatches(scope,review.approval)||
      receipt.after.surfaceRevision!==receipt.before.surfaceRevision+1||receipt.after.projectRevision<=receipt.before.projectRevision||
      receipt.after.objectId!==DESIGN_OBJECT||receipt.after.surfaceId!==DESIGN_SURFACE||
      !same(receipt.before.artifact,this.artifact(scope,receipt.before.surfaceRevision).artifact)||
      !same(receipt.after.artifact,this.artifact(scope,receipt.after.surfaceRevision).artifact))
      fail(500,'invalid_design_storage','Stored approval or immutable artifact provenance is inconsistent');
    return data;
  }
  private proposal(scope:OwnerDesignScope,digest:string):StoredPlan {
    const row=this.db.prepare('SELECT * FROM owner_design_proposals WHERE project_id=? AND digest=?').get(scope.projectId,digest) as Row|undefined;
    if(!row||row.owner_id!==scope.actorId||row.tenant_id!==scope.tenantId)fail(404,'design_proposal_not_found','Owner proposal not found');
    return this.planRow(row,scope);
  }
  apply(projectId:string,who:Principal,input:{requestId:string;proposalDigest:string;selectionDigest:string;decision:'approve'}):{receipt:OwnerDesignAppliedReceipt;replayed:boolean}{
    const f=hash(input);
    return this.access.write(events=>{
      const scope=this.authorize(projectId,who);
      const existing=this.db.prepare('SELECT * FROM owner_design_receipts WHERE project_id=? AND request_id=?').get(projectId,input.requestId) as Row|undefined;
      if(existing){
        if(existing.owner_id!==scope.actorId||existing.tenant_id!==scope.tenantId||existing.fingerprint!==f)fail(409,'idempotency_conflict','Approval request identity differs');
        return {receipt:this.receiptRow(existing,scope).receipt,replayed:true};
      }
      if(this.db.prepare('SELECT 1 FROM owner_design_receipts WHERE project_id=? AND proposal_digest=?').get(projectId,input.proposalDigest))
        fail(409,'design_already_applied','This exact proposal already has a historical receipt');
      const count=Number(this.db.prepare('SELECT COUNT(*) AS count FROM owner_design_receipts WHERE project_id=?').get(projectId)?.count??0);
      if(count>=DESIGN_LIMITS.maxCommits)fail(409,'design_commit_limit','Structured design commit limit reached');
      const stored=this.proposal(scope,input.proposalDigest),state=this.requireCurrent(projectId,who);
      if(stored.plan.status!=='proposed')fail(409,'design_not_proposed','No exact change is available to approve');
      const p=stored.plan.proposal;
      if(input.selectionDigest!==p.selectionDigest||!same(state.pin,p.pin))fail(409,'stale_design','The reviewed selection or design changed');
      const change=p.change;
      if((change.property!=='width'&&change.property!=='height')||change.before!==state.document[change.property]||designDimension(change.after)===change.before)
        fail(409,'invalid_design_change','Only one exact current dimension can change');
      const approval=this.privateEvent(scope,'user','design.owner-approved',{tenantId:scope.tenantId,actorId:scope.actorId,proposalDigest:p.proposalDigest,selectionDigest:p.selectionDigest,decision:'approve'},
        new Date(Math.max(Date.now(),Date.parse(p.requirement.spec.captured.timestamp))).toISOString());
      let review:ReviewedOwnerDesign;
      try{review=reviewOwnerDesignChange(p,{scope,role:'owner',pin:state.pin,selection:parseSelection(stored.input.selection)},approval);}
      catch{fail(409,'design_review_invalid','Exact current owner approval did not match the persisted proposal');}
      const next=revision(state.surface.revision+1),doc=validatedDocument({...state.document,[change.property]:change.after});
      const artifact=this.newArtifact(scope,doc,next);
      if(artifact.sha256===state.pin.artifact.sha256)fail(409,'invalid_design_change','Candidate bytes must change');
      const surface=this.surface(projectId,doc,artifact,next);
      const changed=this.db.prepare('UPDATE owner_design_documents SET revision=?,document_json=? WHERE project_id=? AND revision=? AND owner_id=? AND tenant_id=?')
        .run(next,JSON.stringify(doc),projectId,state.surface.revision,scope.actorId,scope.tenantId);
      if(Number(changed.changes)!==1)fail(409,'stale_design','Structured document changed');
      this.access.publish(surface,state.surface.revision,events);
      const after=this.requireCurrent(projectId,who).pin;
      const receipt:OwnerDesignAppliedReceipt={schema:'merlin.owner-design-receipt/v1',status:'applied',scope,requestId:input.requestId,proposalDigest:p.proposalDigest,reviewDigest:review.reviewDigest,
        approvalId:approval.id,change:structuredClone(change),before:state.pin,after,committedAt:approval.timestamp};
      const data:StoredApply={requestId:input.requestId,fingerprint:f,review,receipt};
      this.db.prepare('INSERT INTO owner_design_receipts(project_id,request_id,tenant_id,owner_id,fingerprint,proposal_digest,review_digest,data_sha256,data) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(projectId,input.requestId,scope.tenantId,scope.actorId,f,p.proposalDigest,review.reviewDigest,hash(data),JSON.stringify(data));
      return {receipt,replayed:false};
    });
  }
  historical(projectId:string,who:Principal,requestId:string,binding:{proposalDigest:string;selectionDigest:string}):OwnerDesignAppliedReceipt|null {
    const scope=this.authorize(projectId,who);
    const row=this.db.prepare('SELECT * FROM owner_design_receipts WHERE project_id=? AND request_id=? AND owner_id=? AND tenant_id=?').get(projectId,requestId,scope.actorId,scope.tenantId) as Row|undefined;
    if(!row||row.proposal_digest!==binding.proposalDigest)return null;
    const data=this.receiptRow(row,scope);
    return data.review.proposal.selectionDigest===binding.selectionDigest?data.receipt:null;
  }
  verification(projectId:string,who:Principal,requestId:string,reviewDigest:string):{receipt:OwnerDesignAppliedReceipt;review:ReviewedOwnerDesign;anchors:ObjectAnchor[];setupBaseId:string}|null {
    const scope=this.authorize(projectId,who),row=this.db.prepare('SELECT * FROM owner_design_receipts WHERE project_id=? AND request_id=? AND owner_id=? AND tenant_id=? AND review_digest=?').get(projectId,requestId,scope.actorId,scope.tenantId,reviewDigest) as Row|undefined;
    if(!row)return null;
    const data=this.receiptRow(row,scope),p=this.proposal(scope,data.receipt.proposalDigest);
    return {receipt:data.receipt,review:data.review,anchors:p.anchors,setupBaseId:p.setupBaseId};
  }
  forVerification(projectId:string,who:Principal):CurrentOwnerDesign {
    const scope=this.authorize(projectId,who),state=this.requireCurrent(projectId,who);
    return {scope,role:'owner',pin:state.pin};
  }
}
