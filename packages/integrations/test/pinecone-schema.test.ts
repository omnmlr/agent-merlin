// Offline fixtures exercising the documented Pinecone 2026-10 index describe response.
// No provider account, credentials, index creation, embedding or other external operation.
import assert from "node:assert/strict";
import test from "node:test";
import {GatewayClient,IntegrationError,PineconeMemory,type ProviderOperation} from "../src/index.ts";

const scope={tenantId:"tenant-fixture",projectId:"project-fixture"};
const base="http://sprite.internal/v1/gateway/pinecone/fixture";
const indexName="merlin-memory";
const body={type:"string",store_text:true,embed:{model:"llama-text-embed-v2",dimension:1024,metric:"cosine"}};
const describe=(fields:unknown,ready=true)=>({name:indexName,status:{ready},schema:{fields},host:"PRIVATE_UNTRUSTED_HOST"});
const wrong=(error:unknown)=>error instanceof IntegrationError&&error.provider==="pinecone"&&error.code==="invalid_response"&&
  !error.message.includes("PRIVATE_UNTRUSTED_HOST");
function fixture(response:unknown,allow=true){
  const calls:string[]=[];
  const authorizations:ProviderOperation[]=[];
  const gateway=new GatewayClient("pinecone",base,async(url,init)=>{
    calls.push(url);
    assert.equal(url,base+"/indexes/"+indexName);
    assert.equal(init?.method,"GET");
    assert.equal(init?.redirect,"manual");
    const headers=new Headers(init?.headers);
    assert.equal(headers.get("x-pinecone-api-version"),"2026-10");
    for(const header of ["authorization","api-key","x-api-key","cookie"])assert.equal(headers.has(header),false);
    return Response.json(response);
  });
  const adapter=new PineconeMemory(gateway,{scope,indexName,authorize:operation=>{authorizations.push(operation);return allow;}});
  return {adapter,calls,authorizations};
}
test("a ready document index with stored embedded body qualifies only its describe schema",async()=>{
  for(const fields of [{body},{body,title:{type:"string",store_text:true,full_text_search:{language:"en"}}}]){
    const f=fixture(describe(fields));
    assert.deepEqual(await f.adapter.checkIndex(),{name:indexName,ready:true});
    assert.equal(f.calls.length,1);
    assert.deepEqual(f.authorizations,[{provider:"pinecone",operation:"verify-index",scope}]);
    assert.equal(f.adapter.availability().state,"connected-unverified");
    assert.doesNotMatch(JSON.stringify(f.adapter.availability()),/PRIVATE_UNTRUSTED_HOST/);
  }
});
test("a pending index is not qualified or promoted to verified",async()=>{
  const f=fixture({name:indexName,status:{ready:false}});
  assert.deepEqual(await f.adapter.checkIndex(),{name:indexName,ready:false});
  assert.equal(f.calls.length,1);
  assert.equal(f.adapter.availability().state,"connected-unverified");
});
test("ready but missing or incompatible schema cannot qualify",async()=>{
  const malformed:unknown[]=[
    {name:indexName,status:{ready:true}},
    describe(null),
    describe({_values:{type:"dense_vector",dimension:1024,metric:"cosine"}}),
    describe({body:{type:"dense_vector",store_text:true,embed:body.embed}}),
    describe({body:{type:"semantic_text",store_text:true,embed:body.embed}}),
    describe({body:{type:"string",embed:body.embed}}),
    describe({body:{...body,store_text:false}}),
    describe({body:{...body,store_text:"true"}}),
    describe({body:{type:"string",store_text:true}}),
    describe({body:{...body,embed:null}}),
    describe({body:{...body,embed:{}}}),
    describe({body:{...body,embed:{model:" "}}}),
    describe({body:{type:"string",store_text:true,sparse_embed:{model:"pinecone-sparse-english-v0"}}}),
    describe({body,title:{type:"string",store_text:false}}),
    {...describe({body}),name:"other-index"},
    {...describe({body}),status:{ready:"true"}}
  ];
  for(const response of malformed){
    const f=fixture(response);
    await assert.rejects(f.adapter.checkIndex(),wrong);
    assert.equal(f.calls.length,1);
    assert.equal(f.adapter.availability().state,"connected-unverified");
  }
});
test("describe qualification requires scoped authorization before any dispatch",async()=>{
  const f=fixture(describe({body}),false);
  await assert.rejects(f.adapter.checkIndex(),error=>error instanceof IntegrationError&&error.code==="approval_required");
  assert.equal(f.calls.length,0);
  assert.deepEqual(f.authorizations,[{provider:"pinecone",operation:"verify-index",scope}]);
});
