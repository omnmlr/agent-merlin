import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CoreStore } from './store.ts';
import type { ArtifactPin, CanonicalArtifact, CanonicalMemory, CanonicalReply, CanonicalUtterance, MemoryKind, ProjectScope, SpeechConsent, SponsorEvidence, SponsorLimit, SponsorRecords, SponsorUsage, WorkflowAdmission } from '@merlin/integrations';
import { fail } from './errors.ts';
import { eventPayload, fingerprint, id, jsonObject } from './validation.ts';
import { currentSponsorPreview,type PreviewArchiveInput,type SponsorPreviewFixtureConfig,type SponsorPreviewAdmission } from './sponsor-preview-source.ts';

type Row=Record<string,unknown>;
type Provider='box'|'pinecone'|'deepgram';
type VoiceKind='capture'|'reply';
export interface SponsorBinding extends ProjectScope {ownerId:string}
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const parse=<T>(row:Row,field='data'):T=>JSON.parse(String(row[field])) as T;
const ZERO=():SponsorUsage=>({operations:0,bytes:0,records:0,audioMs:0,speechChars:0});
const keys=['operations','bytes','records','audioMs','speechChars'] as const;
const limitKeys=['maxOperations','maxBytes','maxRecords','maxAudioMs','maxSpeechChars'] as const;
export function sponsorTenant(projectScope:string|null,ownerId:string):string{return projectScope??'fixture:'+sha(ownerId).slice(0,32);}
function sameScope(a:ProjectScope,b:ProjectScope){return a.projectId===b.projectId&&a.tenantId===b.tenantId;}
function verifiedHash(value:string):string{if(!/^[a-f0-9]{64}$/.test(value))fail(400,'invalid_digest','Expected SHA256 digest');return value;}
function boundedRevision(value:number){if(!Number.isSafeInteger(value)||value<0)fail(400,'invalid_revision','Expected nonnegative revision');return value;}
export function initSponsorSchema(db:DatabaseSync):void{
  db.exec(`
    CREATE TABLE IF NOT EXISTS sponsor_admissions (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      request_id TEXT NOT NULL, provider TEXT NOT NULL, operation TEXT NOT NULL, fingerprint TEXT NOT NULL,
      resource_fence TEXT, mode TEXT NOT NULL CHECK(mode IN ('fixture','live')),
      status TEXT NOT NULL CHECK(status IN ('pending','complete','uncertain')), evidence TEXT,
      PRIMARY KEY(project_id,tenant_id,request_id), UNIQUE(project_id,tenant_id,resource_fence)
    );
    CREATE TABLE IF NOT EXISTS sponsor_usage (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL, provider TEXT NOT NULL,
      data TEXT NOT NULL, PRIMARY KEY(project_id,tenant_id,provider)
    );
    CREATE TABLE IF NOT EXISTS sponsor_artifacts (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL, revision INTEGER NOT NULL, surface_id TEXT NOT NULL, surface_revision INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(project_id,tenant_id,artifact_id,revision)
    );
    CREATE TABLE IF NOT EXISTS sponsor_pins (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(project_id,tenant_id,artifact_id,revision)
    );
    CREATE TABLE IF NOT EXISTS sponsor_box_checkpoints (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL, revision INTEGER NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('fixture','live')),
      data TEXT NOT NULL, content TEXT NOT NULL,
      PRIMARY KEY(project_id,tenant_id,artifact_id,revision)
    );
    CREATE TABLE IF NOT EXISTS sponsor_preview_artifacts (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL, revision INTEGER NOT NULL, source_fingerprint TEXT NOT NULL, selectors TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(project_id,tenant_id,artifact_id,revision), UNIQUE(project_id,tenant_id,source_fingerprint)
    );
    CREATE TABLE IF NOT EXISTS sponsor_preview_pins (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(project_id,tenant_id,artifact_id,revision)
    );
    CREATE TABLE IF NOT EXISTS sponsor_memory_grants (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      requirement_id TEXT NOT NULL, revision INTEGER NOT NULL, approval_event_id TEXT NOT NULL,
      grant_id TEXT NOT NULL, canonical_hash TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('approved','revoked')),
      PRIMARY KEY(project_id,tenant_id,requirement_id,revision)
    );
    CREATE TABLE IF NOT EXISTS sponsor_voice_sources (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('capture','reply')), resource_id TEXT NOT NULL, revision INTEGER NOT NULL,
      sha256 TEXT NOT NULL, consent_id TEXT NOT NULL UNIQUE, data TEXT NOT NULL,
      PRIMARY KEY(project_id,tenant_id,kind,resource_id,revision)
    );
    CREATE TABLE IF NOT EXISTS sponsor_voice_consents (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      consent_id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('pending','granted','revoked')), data TEXT NOT NULL
    );
  `);
}

/** Private host authority. No general Core events contain sponsor bytes,
 * private provider IDs, transcript text or reply content. */
export class SponsorState {
  private readonly db:DatabaseSync;private readonly core:CoreStore;
  constructor(db:DatabaseSync,core:CoreStore){this.db=db;this.core=core;}
  private transaction<T>(fn:()=>T):T{
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.db.exec('COMMIT');return result;}
    catch(err){try{this.db.exec('ROLLBACK');}catch{}throw err;}
  }
  assertBinding(b:SponsorBinding):void{
    id(b.ownerId,'owner');id(b.projectId,'project');id(b.tenantId,'tenant');
    this.core.requireRole(b.projectId,b.ownerId,['owner']);
    if(sponsorTenant(this.core.projectScope(b.projectId),b.ownerId)!==b.tenantId)fail(404,'project_not_found','Project not found');
  }
  private scope(b:SponsorBinding,from:ProjectScope):void{this.assertBinding(b);if(!sameScope(b,from))fail(404,'project_not_found','Project not found');}
  private params(b:SponsorBinding):[string,string,string]{return [b.projectId,b.tenantId,b.ownerId];}

  claim(b:SponsorBinding,admission:Readonly<WorkflowAdmission>,mode:'fixture'|'live',preview?:SponsorPreviewAdmission):boolean{
    this.scope(b,admission);if(admission.actorId!==b.ownerId)fail(403,'forbidden','Owner authorization required');
    id(admission.requestId,'request');verifiedHash(admission.fingerprint);
    // Package fences the artifact and capture revisions. The host additionally
    // fences one canonical requirement index and one approved reply revision
    // (stable fingerprints), even when the caller switches request IDs.
    const fence=admission.resourceFence??(['index-approved-memory','speak-reply'].includes(admission.operation)?sha(JSON.stringify([admission.operation,admission.fingerprint])):null);
    if(fence!==null)verifiedHash(fence);
    return this.transaction(()=>{
      this.assertBinding(b);
      if(preview){
        const a=this.approvedPreview(b,preview).artifact,op=admission.operation;
        if(mode!=='fixture'||admission.provider!=='box'||(op!=='archive-artifact'&&op!=='retrieve-artifact')||
          admission.fingerprint!==sha(JSON.stringify([op,op==='archive-artifact'?[a.artifactId,a.revision,a.sha256]:[a.artifactId,a.revision]]))||
          (op==='archive-artifact'?fence!==sha(JSON.stringify([op,[a.artifactId],a.revision])):fence!==null))
          fail(409,'sponsor_stale_source','Admission differs from the exact approved preview');
      }
      const r=this.db.prepare(`INSERT OR IGNORE INTO sponsor_admissions(project_id,tenant_id,owner_id,request_id,provider,operation,fingerprint,resource_fence,mode,status)
        VALUES(?,?,?,?,?,?,?,?,?,'pending')`).run(...this.params(b),admission.requestId,admission.provider,admission.operation,admission.fingerprint,fence,mode);
      return Number(r.changes)===1;
    });
  }
  complete(b:SponsorBinding,requestId:string,e: SponsorEvidence,preview?:SponsorPreviewAdmission):void{
    this.scope(b,e);
    this.transaction(()=>{
      this.assertBinding(b);
      const row=this.db.prepare('SELECT * FROM sponsor_admissions WHERE project_id=? AND tenant_id=? AND owner_id=? AND request_id=?').get(...this.params(b),requestId) as Row|undefined;
      if(!row||row.status!=='pending'||e.schema!==1||e.actorId!==b.ownerId||e.requestId!==requestId||e.operation!==row.operation||e.provider!==row.provider||e.mode!==row.mode||
        e.result!==(row.mode==='fixture'?'synthetic-fixture':'provider-response-validated'))fail(409,'sponsor_outcome_uncertain','Sponsor evidence does not match durable admission');
      if(preview){
        const a=this.approvedPreview(b,preview).artifact,ref=e.refs[0];
        const pinned=this.db.prepare('SELECT data FROM sponsor_preview_pins WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?')
          .get(...this.params(b),a.artifactId,a.revision) as Row|undefined;
        const pin=pinned?parse<ArtifactPin>(pinned):null;
        if(e.mode!=='fixture'||e.provider!=='box'||(e.operation!=='archive-artifact'&&e.operation!=='retrieve-artifact')||
          e.refs.length!==1||!ref||ref.id!==a.artifactId||ref.revision!==a.revision||ref.approvalId!==a.approvalId||ref.sha256!==a.sha256||
          !pin||!sameScope(b,pin)||pin.artifactId!==a.artifactId||pin.revision!==a.revision||pin.approvalId!==a.approvalId||pin.sha256!==a.sha256||pin.size!==a.size||
          !sameScope(b,pin.privateBox)||pin.privateBox.id!==a.artifactId||pin.privateBox.kind!==a.kind||pin.privateBox.revision!==a.revision||pin.privateBox.sha256!==a.sha256||pin.privateBox.size!==a.size||
          e.metrics.pinId!==pin.pinId||e.metrics.bytes!==a.size||(e.operation==='archive-artifact'?e.metrics.metadataVerified!==true:e.metrics.digestVerified!==true))
          fail(409,'sponsor_stale_source','Receipt and immutable pin no longer match the exact approved preview');
      }
      // A readback receipt is independent of any write admission. Recheck
      // the current owner grant in the same transaction that seals its evidence.
      if(e.operation==='readback-approved-memory'){
        const ref=e.refs[0],current=ref&&this.memory(b,'correction',ref.id);
        if(e.mode!=='fixture'||e.refs.length!==1||!ref||!current||current.status!=='approved'||current.revision!==ref.revision||current.approvalId!==ref.approvalId||
          e.metrics.observed!==!e.metrics.notObserved||typeof e.metrics.observed!=='boolean'||typeof e.metrics.notObserved!=='boolean'||
          e.metrics.freshness!==(e.metrics.observed?'exact-documents-observed':'documents-not-observed'))
          fail(409,'sponsor_stale_source','Readback no longer matches a current canonical memory grant');
      }
      // Evidence contains only bounded refs and logical metrics from the
      // existing SponsorWorkflows validators; never provider/audio bytes.
      const evidence=jsonObject(e,'sponsor evidence');
      const r=this.db.prepare("UPDATE sponsor_admissions SET status='complete',evidence=? WHERE project_id=? AND tenant_id=? AND owner_id=? AND request_id=? AND status='pending'")
        .run(JSON.stringify(evidence),...this.params(b),requestId);
      if(Number(r.changes)!==1)fail(409,'sponsor_outcome_uncertain','Sponsor admission is no longer pending');
    });
  }
  uncertain(b:SponsorBinding,requestId:string):void{
    // An already-authorized pending operation may lose its owner session.
    // Retain the fence even when current auth is revoked; do not release it.
    this.db.prepare("UPDATE sponsor_admissions SET status='uncertain' WHERE project_id=? AND tenant_id=? AND owner_id=? AND request_id=? AND status='pending'").run(...this.params(b),requestId);
  }
  operation(b:SponsorBinding,requestId:string){
    this.assertBinding(b);
    const row=this.db.prepare('SELECT request_id,status,provider,operation,mode,evidence FROM sponsor_admissions WHERE project_id=? AND tenant_id=? AND owner_id=? AND request_id=?').get(...this.params(b),requestId) as Row|undefined;
    if(!row)fail(404,'sponsor_operation_not_found','Sponsor operation not found');
    return {requestId:row.request_id,status:row.status,provider:row.provider,operation:row.operation,mode:row.mode,evidence:row.evidence===null?null:parse<SponsorEvidence>(row,'evidence')};
  }
  usage(b:SponsorBinding,provider:Provider):SponsorUsage{
    this.assertBinding(b);
    const row=this.db.prepare('SELECT data FROM sponsor_usage WHERE project_id=? AND tenant_id=? AND owner_id=? AND provider=?').get(...this.params(b),provider) as Row|undefined;
    return row?parse<SponsorUsage>(row):ZERO();
  }
  reserve(b:SponsorBinding,provider:Provider,usage:SponsorUsage,limits:SponsorLimit,preview?:SponsorPreviewAdmission):void{
    this.transaction(()=>{
      this.assertBinding(b);
      if(preview){if(provider!=='box')fail(403,'sponsor_preview_unavailable','Only exact fixture Box preview operations are allowed');this.approvedPreview(b,preview);}
      const next=this.usage(b,provider);
      keys.forEach((key,i)=>{
        const n=usage[key]+next[key];if(!Number.isSafeInteger(usage[key])||usage[key]<0||!Number.isSafeInteger(n)||n>limits[limitKeys[i]!])
          fail(403,'sponsor_budget_exhausted','Durable sponsor operation ceiling exhausted; no provider call was made');
        next[key]=n;
      });
      const existing=this.db.prepare('SELECT owner_id FROM sponsor_usage WHERE project_id=? AND tenant_id=? AND provider=?').get(b.projectId,b.tenantId,provider) as Row|undefined;
      if(existing&&existing.owner_id!==b.ownerId)fail(403,'forbidden','Owner authorization required');
      this.db.prepare(`INSERT INTO sponsor_usage(project_id,tenant_id,owner_id,provider,data) VALUES(?,?,?,?,?)
        ON CONFLICT(project_id,tenant_id,provider) DO UPDATE SET data=excluded.data`).run(...this.params(b),provider,JSON.stringify(next));
    });
  }

  approveArtifact(b:SponsorBinding,input:{surfaceId:string;surfaceRevision:number;sha256:string;size:number;filename:string;mimeType:string}):CanonicalArtifact{
    return this.transaction(()=>{
      this.assertBinding(b);const surface=this.core.getSurface(b.projectId,input.surfaceId);const ref=surface.artifact;
      if(!ref||surface.revision!==input.surfaceRevision||ref.sha256!==input.sha256)fail(409,'sponsor_stale_source','Artifact does not match the exact current server-owned surface digest/revision');
      if(ref.id.startsWith('box-checkpoint-'))fail(409,'sponsor_conflict','Reserved checkpoint identity');
      const candidate:CanonicalArtifact={projectId:b.projectId,tenantId:b.tenantId,artifactId:ref.id,revision:ref.revision,kind:ref.kind,filename:input.filename,mimeType:input.mimeType,sha256:verifiedHash(input.sha256),size:input.size,approvalId:randomUUID(),status:'approved'};
      const old=this.db.prepare('SELECT * FROM sponsor_artifacts WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?').get(...this.params(b),ref.id,ref.revision) as Row|undefined;
      if(old){
        const a=parse<CanonicalArtifact>(old);
        if(a.status!=='approved'||old.surface_id!==surface.id||old.surface_revision!==surface.revision||fingerprint(jsonObject({...a,approvalId:candidate.approvalId}))!==fingerprint(jsonObject(candidate)))fail(409,'sponsor_conflict','Artifact revision is already bound; use a new revision');
        return a;
      }
      this.db.prepare('INSERT INTO sponsor_artifacts(project_id,tenant_id,owner_id,artifact_id,revision,surface_id,surface_revision,data) VALUES(?,?,?,?,?,?,?,?)').run(...this.params(b),ref.id,ref.revision,surface.id,surface.revision,JSON.stringify(candidate));
      return candidate;
    });
  }
  private artifact(b:SponsorBinding,artifactId:string,revision:number):CanonicalArtifact|null{
    this.assertBinding(b);
    const row=this.db.prepare('SELECT * FROM sponsor_artifacts WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?').get(...this.params(b),artifactId,revision) as Row|undefined;
    if(!row)return null;const a=parse<CanonicalArtifact>(row);
    try{const s=this.core.getSurface(b.projectId,String(row.surface_id));
      if(s.revision!==row.surface_revision||s.artifact?.id!==artifactId||s.artifact.revision!==revision||s.artifact.sha256!==a.sha256||s.artifact.kind!==a.kind)return {...a,status:'superseded'};
    }catch{return {...a,status:'superseded'};}
    return a;
  }
  revokeArtifact(b:SponsorBinding,artifactId:string,revision:number):void{
    this.transaction(()=>{
      this.assertBinding(b);const a=this.artifact(b,artifactId,revision);if(!a)fail(404,'sponsor_source_not_found','Artifact approval not found');
      this.db.prepare('UPDATE sponsor_artifacts SET data=? WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?').run(JSON.stringify({...a,status:'revoked'}),...this.params(b),artifactId,revision);
    });
  }
  private pin(b:SponsorBinding,artifactId:string,revision:number):ArtifactPin|null{
    this.assertBinding(b);
    const row=this.db.prepare('SELECT data FROM sponsor_pins WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?').get(...this.params(b),artifactId,revision) as Row|undefined;
    return row?parse<ArtifactPin>(row):null;
  }
  private insertPin(b:SponsorBinding,pin:Readonly<ArtifactPin>,checkpointMode?:'fixture'|'live'):boolean{
    this.scope(b,pin);
    return this.transaction(()=>{
      const a=checkpointMode?this.checkpoint(b,pin.artifactId,pin.revision,checkpointMode)?.artifact:this.artifact(b,pin.artifactId,pin.revision);
      if(!a||a.status!=='approved'||a.approvalId!==pin.approvalId||a.sha256!==pin.sha256||a.size!==pin.size||
        !sameScope(b,pin.privateBox)||pin.privateBox.id!==a.artifactId||pin.privateBox.revision!==a.revision||pin.privateBox.sha256!==a.sha256||pin.privateBox.size!==a.size)return false;
      const r=this.db.prepare('INSERT OR IGNORE INTO sponsor_pins(project_id,tenant_id,owner_id,artifact_id,revision,data) VALUES(?,?,?,?,?,?)').run(...this.params(b),pin.artifactId,pin.revision,JSON.stringify(pin));
      return Number(r.changes)===1;
    });
  }

  /** Owner-only, immutable project summary. Export only the visible reviewed
   * project description, surface identity/digest and approved requirement
   * directions explicitly reviewed on the owner-facing preview. Never automatically
   * add session/auth data, raw events, audio, provider identities or file URLs. */
  prepareCheckpoint(b:SponsorBinding,maxBytes:number){
    this.assertBinding(b);
    const {project,surfaces,requirements}=this.core.getView(b.projectId,b.ownerId);
    if(surfaces.length>100||requirements.filter(r=>r.status==='approved').length>100)
      fail(413,'sponsor_checkpoint_too_large','Too many project entries for a single checkpoint');
    const content=JSON.stringify({schema:'merlin.project-checkpoint/v1',project,
      surfaces:surfaces.map(({id,kind,title,revision,artifact})=>({id,kind,title,revision,...(artifact?.sha256?{artifact:{id:artifact.id,kind:artifact.kind,revision:artifact.revision,sha256:artifact.sha256}}:{})})),
      approvedRequirements:requirements.filter(r=>r.status==='approved').map(({id,title,spec})=>({id,title,spec}))
    },null,2)+'\n';
    const size=Buffer.byteLength(content),sha256=sha(content);
    if(size>maxBytes)fail(413,'sponsor_checkpoint_too_large','Project checkpoint exceeds the configured archive limit');
    return {projectId:b.projectId,artifactId:'box-checkpoint-'+sha256,revision:project.revision,sha256,size,filename:'merlin-checkpoint-r'+project.revision+'.json',content};
  }
  approveCheckpoint(b:SponsorBinding,mode:'fixture'|'live',input:{expectedProjectRevision:number;sha256:string;confirm:boolean},maxBytes:number){
    if(input.confirm!==true)fail(403,'sponsor_approval_required','Review and approve the exact checkpoint before sending it to Box');
    return this.transaction(()=>{
      const current=this.prepareCheckpoint(b,maxBytes);
      if(current.revision!==input.expectedProjectRevision||current.sha256!==verifiedHash(input.sha256))
        fail(409,'sponsor_stale_source','Project changed; review the current checkpoint again');
      const existing=this.checkpoint(b,current.artifactId,current.revision,mode);
      if(existing)return this.checkpointSummary(b,existing.artifact,mode);
      if(this.db.prepare('SELECT 1 FROM sponsor_artifacts WHERE project_id=? AND tenant_id=? AND artifact_id=? AND revision=?').get(b.projectId,b.tenantId,current.artifactId,current.revision))
        fail(409,'sponsor_conflict','Checkpoint identity is already occupied');
      const count=Number(this.db.prepare('SELECT COUNT(*) AS n FROM sponsor_box_checkpoints WHERE project_id=? AND tenant_id=? AND owner_id=?').get(...this.params(b))?.n??0);
      if(count>=50)fail(409,'sponsor_checkpoint_limit','Checkpoint capacity reached; no new archive admitted');
      const artifact:CanonicalArtifact={projectId:b.projectId,tenantId:b.tenantId,artifactId:current.artifactId,revision:current.revision,kind:'project-checkpoint',
        filename:current.filename,mimeType:'application/json',sha256:current.sha256,size:current.size,approvalId:randomUUID(),status:'approved'};
      this.db.prepare('INSERT INTO sponsor_box_checkpoints(project_id,tenant_id,owner_id,artifact_id,revision,mode,data,content) VALUES(?,?,?,?,?,?,?,?)')
        .run(...this.params(b),artifact.artifactId,artifact.revision,mode,JSON.stringify(artifact),current.content);
      return this.checkpointSummary(b,artifact,mode);
    });
  }
  private checkpoint(b:SponsorBinding,artifactId:string,revision:number,mode:'fixture'|'live'):{
    artifact:CanonicalArtifact;content:string
  }|null{
    this.assertBinding(b);
    const row=this.db.prepare('SELECT data,content,mode FROM sponsor_box_checkpoints WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?')
      .get(...this.params(b),artifactId,revision) as Row|undefined;
    if(!row||row.mode!==mode)return null;
    const artifact=parse<CanonicalArtifact>(row),content=String(row.content);
    if(!sameScope(b,artifact)||artifact.artifactId!==artifactId||artifact.revision!==revision||artifact.kind!=='project-checkpoint'||artifact.status!=='approved'||
      artifact.sha256!==sha(content)||artifact.size!==Buffer.byteLength(content)||artifact.artifactId!=='box-checkpoint-'+artifact.sha256)
      fail(409,'sponsor_checkpoint_corrupt','Checkpoint storage failed integrity verification');
    return {artifact,content};
  }
  private checkpointSummary(b:SponsorBinding,a:CanonicalArtifact,mode:'fixture'|'live'){
    const fence=sha(JSON.stringify(['archive-artifact',[a.artifactId],a.revision]));
    const row=this.db.prepare('SELECT status,mode,evidence FROM sponsor_admissions WHERE project_id=? AND tenant_id=? AND owner_id=? AND resource_fence=?')
      .get(...this.params(b),fence) as Row|undefined;
    const pin=this.pin(b,a.artifactId,a.revision);
    const e=row?.evidence?parse<SponsorEvidence>(row,'evidence'):null,ref=e?.refs[0];
    const complete=row?.status==='complete'&&row.mode===mode&&pin&&sameScope(b,pin)&&pin.artifactId===a.artifactId&&pin.revision===a.revision&&
      pin.approvalId===a.approvalId&&pin.sha256===a.sha256&&pin.size===a.size&&e&&sameScope(b,e)&&e.provider==='box'&&e.operation==='archive-artifact'&&
      e.actorId===b.ownerId&&e.mode===mode&&e.result===(mode==='fixture'?'synthetic-fixture':'provider-response-validated')&&
      e.refs.length===1&&ref?.id===a.artifactId&&ref.revision===a.revision&&ref.approvalId===a.approvalId&&ref.sha256===a.sha256&&
      e.metrics.metadataVerified===true&&e.metrics.bytes===a.size&&e.metrics.pinId===pin.pinId;
    return {projectId:b.projectId,artifactId:a.artifactId,revision:a.revision,filename:a.filename,sha256:a.sha256,size:a.size,mode,
      status:complete?'archived' as const:row||pin?'uncertain' as const:'approved' as const};
  }
  listCheckpoints(b:SponsorBinding,mode:'fixture'|'live'){
    this.assertBinding(b);
    const rows=this.db.prepare('SELECT artifact_id,revision FROM sponsor_box_checkpoints WHERE project_id=? AND tenant_id=? AND owner_id=? AND mode=? ORDER BY rowid DESC LIMIT 50')
      .all(...this.params(b),mode) as Row[];
    return rows.map(r=>this.checkpointSummary(b,this.checkpoint(b,String(r.artifact_id),Number(r.revision),mode)!.artifact,mode));
  }
  requireCheckpoint(b:SponsorBinding,artifactId:string,revision:number,mode:'fixture'|'live'){
    const c=this.checkpoint(b,artifactId,revision,mode);
    if(!c)fail(404,'sponsor_checkpoint_not_found','Checkpoint not found');
    return {...c,summary:this.checkpointSummary(b,c.artifact,mode)};
  }
  checkpointRecords(b:SponsorBinding,artifactId:string,revision:number,mode:'fixture'|'live'):SponsorRecords{
    const base=this.records(b);
    const requireExact=(scope:Readonly<ProjectScope>,id:string,rev:number)=>{
      this.scope(b,scope);
      if(id!==artifactId||rev!==revision)fail(403,'sponsor_checkpoint_scope','Exact approved checkpoint required');
      return this.requireCheckpoint(b,id,rev,mode);
    };
    return {...base,
      artifact:(scope,id,rev)=>requireExact(scope,id,rev).artifact,
      artifactPin:(scope,id,rev)=>{requireExact(scope,id,rev);return this.pin(b,id,rev);},
      insertArtifactPin:pin=>{requireExact(pin,pin.artifactId,pin.revision);return this.insertPin(b,pin,mode);}
    };
  }

  /** A distinct private source-kind. Ordinary surface artifact approvals and
   * their exact hash check above are unchanged; these records are reachable
   * only from the explicitly enabled fixture preview workflow. */
  preparePreview(b:SponsorBinding,config:Readonly<SponsorPreviewFixtureConfig>,selectors:PreviewArchiveInput,maxBytes:number){
    this.assertBinding(b);return currentSponsorPreview(this.core,b,config,selectors,maxBytes).descriptor;
  }
  approvePreview(b:SponsorBinding,config:Readonly<SponsorPreviewFixtureConfig>,selectors:PreviewArchiveInput,sourceFingerprint:string,maxBytes:number):CanonicalArtifact{
    return this.transaction(()=>{
      const descriptor=this.preparePreview(b,config,selectors,maxBytes);
      if(descriptor.sourceFingerprint!==verifiedHash(sourceFingerprint))fail(409,'sponsor_stale_source','Approve the exact current verified preview descriptor');
      const a=descriptor.artifact,candidate:CanonicalArtifact={...a,approvalId:randomUUID(),status:'approved'};
      const old=this.db.prepare('SELECT * FROM sponsor_preview_artifacts WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?')
        .get(...this.params(b),a.artifactId,a.revision) as Row|undefined;
      if(old){
        const prior=parse<CanonicalArtifact>(old);
        if(prior.status!=='approved'||old.source_fingerprint!==descriptor.sourceFingerprint||
          fingerprint(jsonObject({...prior,approvalId:candidate.approvalId}))!==fingerprint(jsonObject(candidate)))
          fail(409,'sponsor_conflict','Preview approval revision already bound');
        return prior;
      }
      this.db.prepare('INSERT INTO sponsor_preview_artifacts(project_id,tenant_id,owner_id,artifact_id,revision,source_fingerprint,selectors,data) VALUES(?,?,?,?,?,?,?,?)')
        .run(...this.params(b),a.artifactId,a.revision,descriptor.sourceFingerprint,JSON.stringify(selectors),JSON.stringify(candidate));
      return candidate;
    });
  }
  private previewRow(b:SponsorBinding,admission:SponsorPreviewAdmission):Row{
    this.assertBinding(b);
    if(this.core.projectScope(b.projectId)!==null)fail(403,'sponsor_preview_unavailable','Preview archive is local fixture only');
    const row=this.db.prepare('SELECT * FROM sponsor_preview_artifacts WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?')
      .get(...this.params(b),admission.artifactId,admission.revision) as Row|undefined;
    if(!row)fail(404,'sponsor_source_not_found','Preview approval not found');
    return row;
  }
  approvedPreview(b:SponsorBinding,admission:SponsorPreviewAdmission):{artifact:CanonicalArtifact;bytes:Buffer}{
    const row=this.previewRow(b,admission),a=parse<CanonicalArtifact>(row);
    if(!sameScope(b,a)||a.artifactId!==admission.artifactId||a.revision!==admission.revision||a.approvalId!==admission.approvalId||a.status!=='approved')
      fail(403,'sponsor_approval_required','Exact current preview grant required');
    const fresh=currentSponsorPreview(this.core,b,admission.config,parse<PreviewArchiveInput>(row,'selectors'),admission.maxBytes);
    if(fresh.descriptor.sourceFingerprint!==row.source_fingerprint||fingerprint(jsonObject({...fresh.descriptor.artifact,approvalId:a.approvalId,status:'approved'}))!==fingerprint(jsonObject(a)))
      fail(409,'sponsor_stale_source','Verified preview or evidence changed');
    return {artifact:a,bytes:fresh.bytes};
  }
  revokePreview(b:SponsorBinding,admission:SponsorPreviewAdmission):void{
    this.transaction(()=>{
      const row=this.previewRow(b,admission),a=parse<CanonicalArtifact>(row);
      if(!sameScope(b,a)||a.artifactId!==admission.artifactId||a.revision!==admission.revision||a.approvalId!==admission.approvalId)
        fail(403,'sponsor_approval_required','Exact preview grant required');
      this.db.prepare('UPDATE sponsor_preview_artifacts SET data=? WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?')
        .run(JSON.stringify({...a,status:'revoked'}),...this.params(b),admission.artifactId,admission.revision);
    });
  }
  previewRecords(b:SponsorBinding,admission:SponsorPreviewAdmission):SponsorRecords{
    this.assertBinding(b);
    const exact=(scope:Readonly<ProjectScope>,artifactId:string,revision:number)=>{this.scope(b,scope);return artifactId===admission.artifactId&&revision===admission.revision;};
    return {
      artifact:(scope,id,revision)=>exact(scope,id,revision)?this.approvedPreview(b,admission).artifact:null,
      artifactPin:(scope,id,revision)=>{
        if(!exact(scope,id,revision))return null;
        this.approvedPreview(b,admission);
        const row=this.db.prepare('SELECT data FROM sponsor_preview_pins WHERE project_id=? AND tenant_id=? AND owner_id=? AND artifact_id=? AND revision=?')
          .get(...this.params(b),id,revision) as Row|undefined;
        return row?parse<ArtifactPin>(row):null;
      },
      insertArtifactPin:pin=>this.transaction(()=>{
        const a=this.approvedPreview(b,admission).artifact;
        if(!exact(pin,pin.artifactId,pin.revision)||pin.approvalId!==a.approvalId||pin.sha256!==a.sha256||pin.size!==a.size||
          !sameScope(b,pin.privateBox)||pin.privateBox.id!==a.artifactId||pin.privateBox.kind!==a.kind||pin.privateBox.revision!==a.revision||
          pin.privateBox.sha256!==a.sha256||pin.privateBox.size!==a.size)return false;
        const result=this.db.prepare('INSERT OR IGNORE INTO sponsor_preview_pins(project_id,tenant_id,owner_id,artifact_id,revision,data) VALUES(?,?,?,?,?,?)')
          .run(...this.params(b),pin.artifactId,pin.revision,JSON.stringify(pin));
        return Number(result.changes)===1;
      }),
      memory:()=>null,utterance:()=>null,reply:()=>null,consent:()=>null
    };
  }

  /** The Core's canonical requirement approval is a distinct immutable event,
   * not a user-provided source ID or public lookalike event. */
  private requirement(b:SponsorBinding,requirementId:string){
    this.assertBinding(b);
    const row=this.db.prepare('SELECT data FROM requirements WHERE project_id=? AND id=?').get(b.projectId,requirementId) as Row|undefined;
    if(!row)return null;
    const current=this.core.getRequirement(b.projectId,requirementId);if(current.status!=='approved')return null;
    const approvals=this.db.prepare(`SELECT id,seq,payload FROM events WHERE project_id=? AND type='requirement.approved' AND source='user'
      AND json_extract(payload,'$.requirement.id')=? LIMIT 2`).all(b.projectId,requirementId) as Row[];
    if(approvals.length!==1)return null;
    const event=approvals[0]!,payload=parse<{subjectId:string;requirement:unknown}>(event,'payload');
    if(payload.subjectId!==b.ownerId||fingerprint(jsonObject(current))!==fingerprint(jsonObject(payload.requirement)))return null;
    try{eventPayload('system','sponsor.memory',current.spec);}catch{return null;}
    const body=JSON.stringify({spec:current.spec,evidenceIds:current.evidenceIds});
    if(Buffer.byteLength(body)>12000)return null;
    return {requirementId,revision:Number(event.seq),approvalEventId:String(event.id),title:current.title,body,canonicalHash:sha(JSON.stringify([current.title,body,event.id,event.seq]))};
  }
  eligibleRequirements(b:SponsorBinding){
    this.assertBinding(b);
    const rows=this.db.prepare('SELECT id FROM requirements WHERE project_id=? ORDER BY rowid LIMIT 100').all(b.projectId) as Row[];
    return rows.flatMap(row=>{
      const r=this.requirement(b,String(row.id));if(!r)return [];
      const grant=this.db.prepare('SELECT status,grant_id FROM sponsor_memory_grants WHERE project_id=? AND tenant_id=? AND owner_id=? AND requirement_id=? AND revision=?').get(...this.params(b),r.requirementId,r.revision) as Row|undefined;
      return [{requirementId:r.requirementId,revision:r.revision,title:r.title,approvalEventId:r.approvalEventId,grantStatus:grant?.status??'not-approved-for-memory'}];
    });
  }
  approveMemory(b:SponsorBinding,requirementId:string,revision:number){
    return this.transaction(()=>{
      const r=this.requirement(b,requirementId);if(!r||r.revision!==revision)fail(409,'sponsor_stale_source','Current canonical requirement approval revision is required');
      const old=this.db.prepare('SELECT * FROM sponsor_memory_grants WHERE project_id=? AND tenant_id=? AND owner_id=? AND requirement_id=? AND revision=?').get(...this.params(b),requirementId,revision) as Row|undefined;
      if(old){
        if(old.status!=='approved'||old.canonical_hash!==r.canonicalHash)fail(409,'sponsor_conflict','Memory approval revision is revoked or changed');
        return {requirementId,revision,approvalId:old.grant_id};
      }
      const grantId=randomUUID();
      this.db.prepare(`INSERT INTO sponsor_memory_grants(project_id,tenant_id,owner_id,requirement_id,revision,approval_event_id,grant_id,canonical_hash,status)
        VALUES(?,?,?,?,?,?,?,?,'approved')`).run(...this.params(b),requirementId,revision,r.approvalEventId,grantId,r.canonicalHash);
      return {requirementId,revision,approvalId:grantId};
    });
  }
  revokeMemory(b:SponsorBinding,requirementId:string,revision:number):void{
    this.transaction(()=>{this.assertBinding(b);const r=this.db.prepare("UPDATE sponsor_memory_grants SET status='revoked' WHERE project_id=? AND tenant_id=? AND owner_id=? AND requirement_id=? AND revision=?").run(...this.params(b),requirementId,revision);
      if(Number(r.changes)!==1)fail(404,'sponsor_source_not_found','Memory approval not found');});
  }
  private memory(b:SponsorBinding,kind:MemoryKind,sourceId:string):CanonicalMemory|null{
    if(kind!=='correction')return null;const r=this.requirement(b,sourceId);if(!r)return null;
    const grant=this.db.prepare('SELECT * FROM sponsor_memory_grants WHERE project_id=? AND tenant_id=? AND owner_id=? AND requirement_id=? AND revision=?').get(...this.params(b),sourceId,r.revision) as Row|undefined;
    if(!grant||grant.approval_event_id!==r.approvalEventId||grant.canonical_hash!==r.canonicalHash)return null;
    return {projectId:b.projectId,tenantId:b.tenantId,kind,sourceId,revision:r.revision,approvalId:String(grant.grant_id),status:grant.status==='approved'?'approved':'revoked',title:r.title,body:r.body};
  }

  private registerVoice(b:SponsorBinding,kind:VoiceKind,resourceId:string,revision:number,digest:string,data:CanonicalReply|CanonicalUtterance,consentId:string){
    this.assertBinding(b);id(resourceId,'voice resource');boundedRevision(revision);verifiedHash(digest);
    const existing=this.db.prepare('SELECT MAX(revision) AS latest FROM sponsor_voice_sources WHERE project_id=? AND tenant_id=? AND kind=? AND resource_id=?').get(b.projectId,b.tenantId,kind,resourceId) as Row;
    if(existing.latest!==null&&Number(existing.latest)>=revision)fail(409,'sponsor_conflict','Voice revision already registered or superseded; use a new revision');
    const consent:SpeechConsent={projectId:b.projectId,tenantId:b.tenantId,consentId,subjectId:b.ownerId,resourceId,revision,sha256:digest,purpose:kind==='capture'?'recorded-transcription':'buffered-speech-reply',status:'revoked',expiresAt:new Date(0).toISOString()};
    this.db.prepare('INSERT INTO sponsor_voice_sources(project_id,tenant_id,owner_id,kind,resource_id,revision,sha256,consent_id,data) VALUES(?,?,?,?,?,?,?,?,?)').run(...this.params(b),kind,resourceId,revision,digest,consentId,JSON.stringify(data));
    this.db.prepare("INSERT INTO sponsor_voice_consents(project_id,tenant_id,owner_id,consent_id,status,data) VALUES(?,?,?,?,'pending',?)").run(...this.params(b),consentId,JSON.stringify(consent));
    return {resourceId,revision,sha256:digest,consentId,consentStatus:'pending'};
  }
  registerCapture(b:SponsorBinding,input:{utteranceId:string;revision:number;sha256:string;size:number;durationMs:number}){
    return this.transaction(()=>{
      const consentId=randomUUID();
      const data:CanonicalUtterance={projectId:b.projectId,tenantId:b.tenantId,utteranceId:input.utteranceId,revision:input.revision,actorId:b.ownerId,sha256:input.sha256,size:input.size,mimeType:'audio/wav',durationMs:input.durationMs,participantIds:[b.ownerId],consentIds:[consentId]};
      return {...this.registerVoice(b,'capture',input.utteranceId,input.revision,input.sha256,data,consentId),durationMs:input.durationMs,mimeType:'audio/wav'};
    });
  }
  registerReply(b:SponsorBinding,input:{replyId:string;revision:number;text:string}){
    return this.transaction(()=>{
      const consentId=randomUUID(),approvalId=randomUUID(),digest=sha(input.text);
      const data:CanonicalReply={projectId:b.projectId,tenantId:b.tenantId,replyId:input.replyId,revision:input.revision,actorId:b.ownerId,approvalId,status:'approved',text:input.text,consentId};
      return {...this.registerVoice(b,'reply',input.replyId,input.revision,digest,data,consentId),approvalId};
    });
  }
  grantConsent(b:SponsorBinding,consentId:string,digest:string,now:number){
    return this.transaction(()=>{
      this.assertBinding(b);
      const row=this.db.prepare('SELECT * FROM sponsor_voice_consents WHERE project_id=? AND tenant_id=? AND owner_id=? AND consent_id=?').get(...this.params(b),consentId) as Row|undefined;
      if(!row)fail(404,'sponsor_consent_not_found','Consent not found');
      const consent=parse<SpeechConsent>(row);
      if(consent.sha256!==digest||consent.subjectId!==b.ownerId)fail(409,'sponsor_stale_source','Consent must match registered content digest and subject');
      if(row.status==='revoked'||row.status==='granted'&&Date.parse(consent.expiresAt)<=now)fail(409,'sponsor_conflict','Consent expired or revoked; register a new revision');
      if(row.status==='granted')return {consentId,status:'granted',expiresAt:consent.expiresAt};
      consent.status='granted';consent.expiresAt=new Date(now+10*60_000).toISOString();
      this.db.prepare("UPDATE sponsor_voice_consents SET status='granted',data=? WHERE project_id=? AND tenant_id=? AND owner_id=? AND consent_id=? AND status='pending'").run(JSON.stringify(consent),...this.params(b),consentId);
      return {consentId,status:'granted',expiresAt:consent.expiresAt};
    });
  }
  revokeConsent(b:SponsorBinding,consentId:string):void{
    this.transaction(()=>{
      this.assertBinding(b);
      const row=this.db.prepare('SELECT data FROM sponsor_voice_consents WHERE project_id=? AND tenant_id=? AND owner_id=? AND consent_id=?').get(...this.params(b),consentId) as Row|undefined;
      if(!row)fail(404,'sponsor_consent_not_found','Consent not found');
      const consent=parse<SpeechConsent>(row);consent.status='revoked';
      this.db.prepare("UPDATE sponsor_voice_consents SET status='revoked',data=? WHERE project_id=? AND tenant_id=? AND owner_id=? AND consent_id=?").run(JSON.stringify(consent),...this.params(b),consentId);
    });
  }
  // Workflows look up a single canonical revision by resource ID. A more
  // recent registered revision supersedes earlier ones; never guess a revision
  // from a browser-provided record.
  private voice<T>(b:SponsorBinding,kind:VoiceKind,resourceId:string):T|null{
    this.assertBinding(b);
    const row=this.db.prepare('SELECT data FROM sponsor_voice_sources WHERE project_id=? AND tenant_id=? AND owner_id=? AND kind=? AND resource_id=? ORDER BY revision DESC LIMIT 1').get(...this.params(b),kind,resourceId) as Row|undefined;
    return row?parse<T>(row):null;
  }
  private consent(b:SponsorBinding,consentId:string):SpeechConsent|null{
    this.assertBinding(b);
    const row=this.db.prepare('SELECT data,status FROM sponsor_voice_consents WHERE project_id=? AND tenant_id=? AND owner_id=? AND consent_id=?').get(...this.params(b),consentId) as Row|undefined;
    if(!row||row.status==='pending')return null;
    return parse<SpeechConsent>(row);
  }
  records(b:SponsorBinding):SponsorRecords{
    this.assertBinding(b);const check=(scope:Readonly<ProjectScope>)=>this.scope(b,scope);
    return {
      artifact:(scope,id,revision)=>{check(scope);return this.artifact(b,id,revision);},
      artifactPin:(scope,id,revision)=>{check(scope);return this.pin(b,id,revision);},
      insertArtifactPin:pin=>this.insertPin(b,pin),
      memory:(scope,kind,id)=>{check(scope);return this.memory(b,kind,id);},
      utterance:(scope,id)=>{check(scope);return this.voice<CanonicalUtterance>(b,'capture',id);},
      reply:(scope,id)=>{check(scope);return this.voice<CanonicalReply>(b,'reply',id);},
      consent:(scope,id)=>{check(scope);return this.consent(b,id);}
    };
  }
}
