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
export class PineconeMemory {
  #gateway: GatewayClient; #index: string; #scope: Readonly<ProjectScope>; #namespace: string; #authorize: AuthorizeOperation;
  constructor(gateway: GatewayClient, config: {scope:ProjectScope; indexName:string; authorize:AuthorizeOperation}) {
    if (gateway.provider !== "pinecone") invalid("pinecone","Wrong gateway provider.");
    if (typeof config.indexName !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,43}[a-z0-9])?$/.test(config.indexName)) invalid("pinecone","Invalid Pinecone index name.");
    this.#gateway=gateway; this.#index=config.indexName; this.#scope=projectScope(config.scope,"pinecone");
    this.#namespace=pineconeNamespace(this.#scope); this.#authorize=config.authorize;
  }
  availability() { return this.#gateway.availability(); }
  #path(operation: "upsert" | "search") { return "/indexes/"+this.#index+"/namespaces/"+this.#namespace+"/documents/"+operation; }
  async checkIndex(): Promise<{name:string; ready:boolean}> {
    await authorize(this.#authorize,{provider:"pinecone",operation:"verify-index",scope:this.#scope});
    const result=record(await this.#gateway.json("/indexes/"+this.#index,{headers,retryReads:true}),"pinecone");
    if (result.name!==this.#index || !isRecord(result.status) || typeof result.status.ready!=="boolean") badResponse("pinecone","Index identity/status could not be verified.");
    // This is control-plane verification only. Schema compatibility, actual
    // embedding/search and freshness are verified during intended operations.
    return {name:this.#index,ready:result.status.ready};
  }
  #toDocument(input:MemoryRecord) {
    if (!kindOf(input.kind) || !Number.isSafeInteger(input.revision) || input.revision<0) invalid("pinecone","Invalid memory record.");
    // Unapproved corrections don't belong in trusted memory.
    if (input.kind==="correction" && input.approved!==true) throw new IntegrationError("pinecone","approval_required","Correction must be approved before semantic indexing.");
    if (input.kind==="tool" && input.approved!==true) throw new IntegrationError("pinecone","approval_required","Tool must be approved before semantic indexing.");
    const sourceId=boundedId(input.sourceId,"pinecone","source ID");
    return {_id:hash(JSON.stringify([this.#scope.tenantId,this.#scope.projectId,input.kind,sourceId,input.revision])),
      tenantId:this.#scope.tenantId,projectId:this.#scope.projectId,kind:input.kind,sourceId,revision:input.revision,
      title:boundedText(input.title,"pinecone",512,"title"),body:boundedText(input.body,"pinecone",12000,"summary")};
  }
  async upsert(inputs: readonly MemoryRecord[]): Promise<{ids:string[]; upsertedCount:number; freshness:"accepted-not-readback-verified"}> {
    if (!Array.isArray(inputs) || inputs.length<1 || inputs.length>16) invalid("pinecone","A batch must contain 1–16 memory records.");
    const documents=inputs.map(input=>this.#toDocument(input));
    const ids=documents.map(doc=>doc._id);
    if (new Set(ids).size!==ids.length) invalid("pinecone","Duplicate records in batch.");
    const body=jsonBody({documents},"pinecone");
    await authorize(this.#authorize,{provider:"pinecone",operation:"memory-upsert",scope:this.#scope,count:documents.length,bytes:Buffer.byteLength(body)});
    const result=record(await this.#gateway.json(this.#path("upsert"),{method:"POST",headers,body,timeoutMs:30000}),"pinecone");
    if (result.upserted_count!==documents.length) badResponse("pinecone","Pinecone did not acknowledge the expected record count.");
    this.#gateway.markVerified();
    return {ids,upsertedCount:documents.length,freshness:"accepted-not-readback-verified"};
  }
  async search(query:string, options:{kind?:MemoryKind; topK?:number}={}):Promise<MemoryHit[]> {
    const text=boundedText(query,"pinecone",4000,"search query"), topK=options.topK??5;
    if (!Number.isSafeInteger(topK)||topK<1||topK>20|| (options.kind!==undefined&&!kindOf(options.kind))) invalid("pinecone","Invalid search limits.");
    const filters:Record<string,unknown>[]=[{tenantId:{$eq:this.#scope.tenantId}},{projectId:{$eq:this.#scope.projectId}}];
    if(options.kind)filters.push({kind:{$eq:options.kind}});
    const body=jsonBody({top_k:topK,score_by:[{type:"embed",fields:["body"],query:text}],include_fields:["tenantId","projectId","kind","sourceId","revision","title","body"],filter:{$and:filters}},"pinecone");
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
      const expectedId=hash(JSON.stringify([this.#scope.tenantId,this.#scope.projectId,m.kind,m.sourceId,m.revision]));
      if(m._id!==expectedId) badResponse("pinecone","Memory match identity did not validate.");
      return {id:m._id,sourceId:m.sourceId,kind:m.kind,revision:Number(m.revision),title:m.title,body:m.body,score:m._score};
    });
    this.#gateway.markVerified(); return hits;
  }
}

