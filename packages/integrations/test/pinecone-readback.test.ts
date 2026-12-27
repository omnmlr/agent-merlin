// A real loopback HTTP transport to a deterministic provider-shaped fixture.
// Never contact Pinecone or Sprite gateways, nor perform semantic inference.
import assert from "node:assert/strict";
import test, {type TestContext} from "node:test";
import {createHash} from "node:crypto";
import {createServer, type IncomingMessage} from "node:http";
import {GatewayClient, PineconeMemory, pineconeNamespace, IntegrationError, type MemoryRecord, type FetchLike, type ProviderOperation} from "../src/index.ts";

const scope={tenantId:"tenant-fixture",projectId:"project-fixture"};
const namespace=pineconeNamespace(scope);
const base="http://sprite.internal/v1/gateway/pinecone/fixture";
const root="/indexes/merlin-memory/namespaces/"+namespace+"/documents/";
const fields=["tenantId","projectId","kind","sourceId","revision","title","body"];
const correction:MemoryRecord={kind:"correction",sourceId:"req-a",revision:5,title:"Spacing",body:"Keep the approved spacing.",approved:true};
const next:MemoryRecord={...correction,sourceId:"req-b",title:"Width",body:"Keep the current width."};
function document(input:MemoryRecord){
  const {kind,sourceId,revision,title,body}=input;
  const _id=createHash("sha256").update(JSON.stringify([scope.tenantId,scope.projectId,kind,sourceId,revision])).digest("hex");
  return {_id,...scope,kind,sourceId,revision,title,body};
}
const errorCode=(code:string)=>(error:unknown)=>error instanceof IntegrationError&&error.code===code;
type WireRequest={path:string;method:string;body:Record<string,unknown>};
type Reply={status?:number;body:unknown;raw?:string};
async function loopback(t:TestContext,respond:(wire:WireRequest)=>Reply|Promise<Reply>,allow:(op:Readonly<ProviderOperation>)=>boolean=()=>true){
  const wire:WireRequest[]=[];const operations:Readonly<ProviderOperation>[]=[];const failures:unknown[]=[];
  const server=createServer(async(req:IncomingMessage,res)=>{
    try{
      assert.equal(req.method,"POST");
      assert.equal(req.headers["x-pinecone-api-version"],"2026-10");
      assert.equal(req.headers["content-type"],"application/json");
      for(const key of ["api-key","authorization","cookie"])assert.equal(req.headers[key],undefined);
      const parts:Buffer[]=[];let bytes=0;
      for await(const chunk of req){const p=Buffer.from(chunk);bytes+=p.length;assert.ok(bytes<=2*1024*1024);parts.push(p);}
      const parsed=JSON.parse(Buffer.concat(parts).toString("utf8")) as Record<string,unknown>;
      const request={path:req.url!,method:req.method!,body:parsed};
      wire.push(request);const reply=await respond(request);
      res.writeHead(reply.status??200,{"content-type":"application/json","connection":"close"});
      res.end(reply.raw??JSON.stringify(reply.body));
    }catch(e){failures.push(e);res.writeHead(500);res.end("{}");}
  });
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const local="http://127.0.0.1:"+address.port;
  t.after(async()=>{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));assert.deepEqual(failures,[]);});
  const injected:FetchLike=async(url,init)=>{
    assert.ok(url.startsWith(base+root));
    assert.equal(init?.redirect,"manual");
    return fetch(local+url.slice(base.length),init);
  };
  const memory=new PineconeMemory(new GatewayClient("pinecone",base,injected),{scope,indexName:"merlin-memory",authorize:op=>{operations.push(op);return allow(op);}});
  return {memory,wire,operations};
}

test("approved memory checks eventual visibility by ID without retrying an embedding write",async t=>{
  const docs=new Map<string,unknown>();let fetched=0;
  const {memory,wire,operations}=await loopback(t,r=>{
    if(r.path===root+"upsert"){
      assert.deepEqual(r.body,{documents:[document(correction),document(next)]});
      for(const d of [document(correction),document(next)])docs.set(d._id,d);
      return {status:202,body:{upserted_count:2}};
    }
    assert.equal(r.path,root+"fetch");
    assert.deepEqual(r.body,{ids:[document(correction)._id,document(next)._id],include_fields:fields});
    fetched++;
    const visible=fetched===1?Object.fromEntries([...docs].slice(0,1)):Object.fromEntries(docs);
    return {body:{namespace,documents:visible,usage:{read_units:1}}};
  });
  const ack=await memory.upsert([correction,next]);
  assert.equal(ack.freshness,"accepted-not-readback-verified");
  const pending=await memory.verifyReadback([correction,next]);
  assert.deepEqual(pending,{observedIds:[ack.ids[0]],notObservedIds:[ack.ids[1]],freshness:"documents-not-observed"});
  assert.equal(wire.length,2,"no retry or implicit second embedding");
  const verified=await memory.verifyReadback([correction,next]);
  assert.deepEqual(verified,{observedIds:ack.ids,notObservedIds:[],freshness:"exact-documents-observed"});
  assert.deepEqual(wire.map(r=>r.path),[root+"upsert",root+"fetch",root+"fetch"]);
  assert.deepEqual(operations.map(op=>[op.operation,op.count,op.scope]),[["memory-upsert",2,scope],["memory-readback",2,scope],["memory-readback",2,scope]]);
  assert.doesNotMatch(JSON.stringify(verified),/Keep the|Spacing|Width/);
  assert.equal(memory.availability().state,"connected-unverified","loopback validation never claims a live connector");
});

test("readback refuses invalid snapshots, unapproved records, duplicates and denied budgets before wire",async t=>{
  const {memory,wire,operations}=await loopback(t,()=>{throw new Error("must not dispatch");},()=>false);
  await assert.rejects(memory.verifyReadback([]),errorCode("invalid_input"));
  await assert.rejects(memory.verifyReadback([null as unknown as MemoryRecord]),errorCode("invalid_input"));
  await assert.rejects(memory.verifyReadback([{...correction,approved:false}]),errorCode("approval_required"));
  await assert.rejects(memory.verifyReadback([{...correction,kind:"asset",approved:false}]),errorCode("approval_required"));
  await assert.rejects(memory.verifyReadback([correction,correction]),errorCode("invalid_input"));
  await assert.rejects(memory.verifyReadback([{...correction,title:"é".repeat(257)}]),errorCode("invalid_input"));
  await assert.rejects(memory.verifyReadback([correction]),errorCode("approval_required"));
  assert.equal(wire.length,0);assert.equal(operations.length,1);
});

test("readback rejects namespace/scope mismatch, foreign IDs, changed exact content and pagination without releasing raw documents",async t=>{
  const d=document(correction),valid={namespace,documents:{[d._id]:d}};
  const cases:readonly [string,unknown][]=[
    ["invalid_response",{...valid,namespace:"foreign"}],
    ["invalid_response",{...valid,documents:[]}],
    ["invalid_response",{...valid,pagination:{next:"unexpected"}}],
    ["invalid_response",{...valid,documents:{...valid.documents,[document(next)._id]:document(next)}}],
    ["restricted",{...valid,documents:{[d._id]:{...d,tenantId:"foreign"}}}],
    ["restricted",{...valid,documents:{[d._id]:{...d,projectId:"foreign"}}}],
    ["integrity",{...valid,documents:{[d._id]:{...d,_id:document(next)._id}}}],
    ["integrity",{...valid,documents:{[d._id]:{...d,revision:4}}}],
    ["integrity",{...valid,documents:{[d._id]:{...d,title:"RAW_PRIVATE_SENTINEL"}}}],
    ["integrity",{...valid,documents:{[d._id]:{...d,body:"RAW_PRIVATE_SENTINEL"}}}],
    ["integrity",{...valid,documents:{[d._id]:{...d,body:undefined}}}]
  ];
  let index=0;const {memory,wire}=await loopback(t,r=>{assert.equal(r.path,root+"fetch");return {body:cases[index++]![1]};});
  for(const [code] of cases)await assert.rejects(memory.verifyReadback([correction]),e=>errorCode(code)(e)&&!/RAW_PRIVATE_SENTINEL/.test(JSON.stringify(e)));
  assert.equal(wire.length,cases.length);
});

test("an ambiguous metered readback error is not retried and no re-upsert is sent",async t=>{
  const {memory,wire}=await loopback(t,r=>{assert.equal(r.path,root+"fetch");return {status:503,body:{detail:"RAW_PRIVATE_SENTINEL"}};});
  await assert.rejects(memory.verifyReadback([correction]),e=>errorCode("upstream")(e)&&!/RAW_PRIVATE_SENTINEL/.test(JSON.stringify(e)));
  assert.equal(wire.length,1);
});

test("semantic candidates enforce admitted identifier/text/score bounds without making up a similarity range",async t=>{
  const d=document(correction);
  const malformed=[{...document({...correction,sourceId:"outside id"}),_score:1},
    {...d,title:"é".repeat(257),_score:0.5},
    {...d,body:"你".repeat(4001),_score:0.5},
    {...d,body:" ",_score:0.5},
    {...d,_score:null},
    {...d,_score:-0.4}];
  let index=0;const {memory,wire}=await loopback(t,r=>{
    assert.equal(r.path,root+"search");
    assert.deepEqual(r.body.score_by,[{type:"embed",fields:["body"],query:"spacing"}]);
    return {body:{namespace,matches:[malformed[index++]]}};
  });
  for(let i=0;i<5;i++)await assert.rejects(memory.search("spacing"),errorCode("invalid_response"));
  const hits=await memory.search("spacing");
  assert.equal(hits[0]?.score,-0.4,"finite provider scores are rankings, not assumed normalized confidence");
  assert.equal(wire.length,6);
});
