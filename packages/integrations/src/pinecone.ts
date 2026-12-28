import { createHash } from "node:crypto";
import { GatewayClient } from "./gateway.ts";
import { authorize, boundedId, boundedText, invalid, record, projectScope, jsonBody, IntegrationError, badResponse, isRecord, type AuthorizeOperation, type ProjectScope } from "./http.ts";

export type MemoryKind = "asset" | "correction" | "tool";
export interface MemoryRecord { kind: MemoryKind; sourceId: string; revision: number; body: string; title: string; approved?: boolean }
export interface MemoryHit { id: string; sourceId: string; kind: MemoryKind; revision: number; title: string; body: string; score: number }
function kindOf(v: unknown): v is MemoryKind { return v === "asset" || v === "correction" || v === "tool"; }
function hash(input: string) { return createHash("sha256").update(input).digest("hex"); }
export function pineconeNamespace(scope: ProjectScope): string {
  const p = projectScope(scope,"pinecone");
  return "merlin-" + hash(JSON.stringify([p.tenantId,p.projectId]));
}
const headers = {"X-Pinecone-Api-Version":"2026-10","content-type":"application/json"};
const documentFields = ["tenantId","projectId","kind","sourceId","revision","title","body"] as const;
export class PineconeMemory {
  #gateway: GatewayClient; #index: string; #scope: Readonly<ProjectScope>; #namespace: string; #authorize: AuthorizeOperation;
  constructor(gateway: GatewayClient, config: {scope:ProjectScope; indexName:string; authorize:AuthorizeOperation}) {
    if (gateway.provider !== "pinecone") invalid("pinecone","Wrong gateway provider.");
    if (typeof config.indexName !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,43}[a-z0-9])?$/.test(config.indexName)) invalid("pinecone","Invalid Pinecone index name.");
    this.#gateway=gateway; this.#index=config.indexName; this.#scope=projectScope(config.scope,"pinecone");
    this.#namespace=pineconeNamespace(this.#scope); this.#authorize=config.authorize;
  }
  availability() { return this.#gateway.availability(); }
  #path(operation: "upsert" | "search" | "fetch") { return "/indexes/"+this.#index+"/namespaces/"+this.#namespace+"/documents/"+operation; }
  async checkIndex(): Promise<{name:string; ready:boolean}> {
    await authorize(this.#authorize,{provider:"pinecone",operation:"verify-index",scope:this.#scope});
    const result=record(await this.#gateway.json("/indexes/"+this.#index,{headers,retryReads:true}),"pinecone");
    if (result.name!==this.#index || !isRecord(result.status) || typeof result.status.ready!=="boolean") badResponse("pinecone","Index identity/status could not be verified.");
    // A pending index is still unqualified. For a ready index, require the
    // documented 2026-10 describe schema to confirm the exact text field
    // that our upserts, embedded search and fetch-by-ID contract use.
    // An old vector schema or a body whose source text is not stored cannot
    // support this workload, even when the index itself reports ready.
    if(!result.status.ready)return {name:this.#index,ready:false};
    const schema=result.schema;
    const fields=isRecord(schema)?schema.fields:undefined;
    const body=isRecord(fields)&&Object.hasOwn(fields,"body")?fields.body:undefined;
    const embed=isRecord(body)?body.embed:undefined;
    if(!isRecord(body)||body.type!=="string"||body.store_text!==true||
      !isRecord(embed)||typeof embed.model!=="string"||embed.model.trim().length===0)
      badResponse("pinecone","Index document body storage and embedding could not be verified.");
    // Explicitly non-stored named string fields also cannot be requested in
    // include_fields. A field omitted from the schema may be stored as
    // metadata; that remains valid. Do not use the returned public host.
    if(isRecord(fields)&&documentFields.some(field=>{
      const declared=Object.hasOwn(fields,field)?fields[field]:undefined;
      return isRecord(declared)&&declared.type==="string"&&declared.store_text===false;
    }))badResponse("pinecone","An index document field required for readback is not stored.");
    // Control-plane evidence only, not an actual embedding/search/readback,
    // an authorization grant, a spending assurance or provider verification.
    return {name:this.#index,ready:true};
  }
  #toDocument(input:MemoryRecord) {
    if (!isRecord(input) || !kindOf(input.kind) || !Number.isSafeInteger(input.revision) || input.revision<0) invalid("pinecone","Invalid memory record.");
    // Unapproved corrections don't belong in trusted memory.
    if (input.kind==="correction" && input.approved!==true) throw new IntegrationError("pinecone","approval_required","Correction must be approved before semantic indexing.");
    if (input.kind==="tool" && input.approved!==true) throw new IntegrationError("pinecone","approval_required","Tool must be approved before semantic indexing.");
    const sourceId=boundedId(input.sourceId,"pinecone","source ID");
    return {_id:hash(JSON.stringify([this.#scope.tenantId,this.#scope.projectId,input.kind,sourceId,input.revision])),
      tenantId:this.#scope.tenantId,projectId:this.#scope.projectId,kind:input.kind,sourceId,revision:input.revision,
      title:boundedText(input.title,"pinecone",512,"title"),body:boundedText(input.body,"pinecone",12000,"summary")};
  }
  #documents(inputs: readonly MemoryRecord[]) {
    if (!Array.isArray(inputs) || inputs.length<1 || inputs.length>16) invalid("pinecone","A batch must contain 1–16 memory records.");
    const documents=inputs.map(input=>this.#toDocument(input));
    if (new Set(documents.map(doc=>doc._id)).size!==documents.length) invalid("pinecone","Duplicate records in batch.");
    return documents;
  }
  async upsert(inputs: readonly MemoryRecord[]): Promise<{ids:string[]; upsertedCount:number; freshness:"accepted-not-readback-verified"}> {
    const documents=this.#documents(inputs);
    const ids=documents.map(doc=>doc._id);
    const body=jsonBody({documents},"pinecone");
    await authorize(this.#authorize,{provider:"pinecone",operation:"memory-upsert",scope:this.#scope,count:documents.length,bytes:Buffer.byteLength(body)});
    const result=record(await this.#gateway.json(this.#path("upsert"),{method:"POST",headers,body,timeoutMs:30000}),"pinecone");
    if (result.upserted_count!==documents.length) badResponse("pinecone","Pinecone did not acknowledge the expected record count.");
    this.#gateway.markVerified();
    return {ids,upsertedCount:documents.length,freshness:"accepted-not-readback-verified"};
  }
  /**
   * Verify a trusted host's exact approved snapshots using the Documents API
   * fetch-by-ID operation, not another embedded search or write. Missing IDs
   * are not evidence of failure, success, or a reason to re-upsert. A separate
   * explicit authorized request can reconcile later. The host must obtain
   * snapshots from canonical storage and revalidate approvals before delivery.
   */
  async verifyReadback(inputs: readonly MemoryRecord[]): Promise<{
    observedIds:string[];notObservedIds:string[];
    freshness:"exact-documents-observed"|"documents-not-observed"
  }> {
    const documents=this.#documents(inputs);
    if(inputs.some(input=>input.approved!==true))throw new IntegrationError("pinecone","approval_required","Readback requires currently approved memory snapshots.");
    const expected=new Map(documents.map(doc=>[doc._id,doc]));
    const body=jsonBody({ids:[...expected.keys()],include_fields:documentFields},"pinecone");
    await authorize(this.#authorize,{provider:"pinecone",operation:"memory-readback",scope:this.#scope,count:documents.length,bytes:Buffer.byteLength(body)});
    // Fetch-by-ID is an HTTP POST (read units may be billed). Never auto-retry,
    // paginate, or resend an earlier upsert after an error or missing ID.
    const result=record(await this.#gateway.json(this.#path("fetch"),{method:"POST",headers,body,timeoutMs:30000}),"pinecone");
    if(result.namespace!==this.#namespace||!isRecord(result.documents)||(result.pagination!==undefined&&result.pagination!==null))
      badResponse("pinecone","Readback returned an unexpected namespace or document map.");
    const seen=new Set<string>();
    for(const [id,value] of Object.entries(result.documents)){
      const wanted=expected.get(id);
      if(!wanted)badResponse("pinecone","Readback returned an unrequested document.");
      const doc=record(value,"pinecone");
      if(doc.tenantId!==this.#scope.tenantId||doc.projectId!==this.#scope.projectId)
        throw new IntegrationError("pinecone","restricted","Memory readback returned data outside its project scope.");
      if(doc._id!==id||documentFields.some(field=>doc[field]!==wanted[field]))
        throw new IntegrationError("pinecone","integrity","Readback document did not match its approved snapshot.");
      seen.add(id);
    }
    const observedIds=documents.map(doc=>doc._id).filter(id=>seen.has(id));
    const notObservedIds=documents.map(doc=>doc._id).filter(id=>!seen.has(id));
    this.#gateway.markVerified();
    return {observedIds,notObservedIds,freshness:notObservedIds.length?"documents-not-observed":"exact-documents-observed"};
  }
  async search(query:string, options:{kind?:MemoryKind; topK?:number}={}):Promise<MemoryHit[]> {
    const text=boundedText(query,"pinecone",4000,"search query"), topK=options.topK??5;
    if (!Number.isSafeInteger(topK)||topK<1||topK>20|| (options.kind!==undefined&&!kindOf(options.kind))) invalid("pinecone","Invalid search limits.");
    const filters:Record<string,unknown>[]=[{tenantId:{$eq:this.#scope.tenantId}},{projectId:{$eq:this.#scope.projectId}}];
    if(options.kind)filters.push({kind:{$eq:options.kind}});
    const body=jsonBody({top_k:topK,score_by:[{type:"embed",fields:["body"],query:text}],include_fields:documentFields,filter:{$and:filters}},"pinecone");
    await authorize(this.#authorize,{provider:"pinecone",operation:"memory-search",scope:this.#scope,count:topK,bytes:Buffer.byteLength(body)});
    const result=record(await this.#gateway.json(this.#path("search"),{method:"POST",headers,body,timeoutMs:30000}),"pinecone");
    if (result.namespace!==this.#namespace || !Array.isArray(result.matches) || result.matches.length>topK) badResponse("pinecone","Search returned an unexpected namespace or result count.");
    const hits:MemoryHit[]=result.matches.map((value:unknown)=>{
      const m=record(value,"pinecone");
      // Defensive local isolation. The API's metadata filter is never considered
      // the sole security boundary, and authoritative objects still come from Core.
      if(m.tenantId!==this.#scope.tenantId||m.projectId!==this.#scope.projectId) throw new IntegrationError("pinecone","restricted","Memory search returned data outside its project scope.");
      if(!kindOf(m.kind)||(options.kind&&m.kind!==options.kind)||typeof m.sourceId!=="string"||typeof m._id!=="string"||typeof m._score!=="number"||!Number.isFinite(m._score)||
        !Number.isSafeInteger(m.revision)||Number(m.revision)<0||typeof m.title!=="string"||typeof m.body!=="string") badResponse("pinecone","Malformed memory match.");
      // Match fields originate at the provider; enforce the same byte/ID
      // bounds used at admission before returning candidates to the host.
      try {
        boundedId(m.sourceId,"pinecone","source ID");
        boundedText(m.title,"pinecone",512,"title");
        boundedText(m.body,"pinecone",12000,"summary");
      } catch { badResponse("pinecone","Memory match exceeds its admitted field bounds."); }
      const expectedId=hash(JSON.stringify([this.#scope.tenantId,this.#scope.projectId,m.kind,m.sourceId,m.revision]));
      if(m._id!==expectedId) badResponse("pinecone","Memory match identity did not validate.");
      return {id:m._id,sourceId:m.sourceId,kind:m.kind,revision:Number(m.revision),title:m.title,body:m.body,score:m._score};
    });
    this.#gateway.markVerified(); return hits;
  }
}

