// Local deterministic fixtures only. No credentials or provider calls.
import assert from "node:assert/strict";
import test from "node:test";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {GatewayClient,discoverGateway,connectorFromFind,validateGatewayBaseUrl,BoxArchive,BOX_UPLOAD_LIMIT,PineconeMemory,pineconeNamespace,DeepgramSpeech,DEEPGRAM_AUDIO_LIMIT,WorkOsSessionVerifier,authorizeProject,FlySpritesClient,IntegrationError,type FetchLike,type ProviderOperation} from "../src/index.ts";
import {requestBounded} from "../src/http.ts";

const scope={tenantId:"tenant-demo",projectId:"project-demo"};
const base=(provider:string)=>"http://sprite.internal/v1/gateway/"+provider+"/fixture";
const yes=()=>true;
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
const errorCode=(code:string)=>(e:unknown)=>e instanceof IntegrationError&&e.code===code;
const noCredentials=(init?:RequestInit)=>{
  const h=new Headers(init?.headers);assert.equal(h.has("authorization"),false);assert.equal(h.has("api-key"),false);assert.equal(init?.redirect,"manual");
};
function bufferBody(init?:RequestInit):Buffer{assert.ok(init?.body instanceof Uint8Array);return Buffer.from(init!.body);}
function eqDigest(algorithm:string,b:Uint8Array){return createHash(algorithm).update(b).digest("hex");}

test("connector discovery reports availability without credentials or fabricated operations",async()=>{
  assert.equal(connectorFromFind("box",{match:"restricted",connector:{access_reason:"private"}}).availability.state,"restricted");
  assert.equal(connectorFromFind("box",{match:"available"}).availability.state,"available");
  assert.equal(connectorFromFind("box",{match:"none"}).availability.state,"none");
  assert.equal(connectorFromFind("box",{match:"connected",connector:{gateway_base_url:base("box")}}).gatewayBaseUrl,base("box"));
  assert.equal(connectorFromFind("box",{match:"connected",connector:{gateway_base_url:base("box")},candidates:[1,2]}).availability.state,"ambiguous");
  assert.equal((await discoverGateway("box",async()=>{throw Error("KEY_NEVER_LOG");})).availability.state,"unavailable");
  assert.throws(()=>validateGatewayBaseUrl("https://elsewhere.test/v1/gateway/box","box"),errorCode("invalid_input"));
  assert.throws(()=>validateGatewayBaseUrl("http://sprite.internal/v1/gateway/box?secret=hidden","box"),errorCode("invalid_input"));
});
test("gateway rejects credential headers and unsafe paths before calling transport",async()=>{
  let calls=0;
  const g=new GatewayClient("box",base("box"),async()=>{calls++;return json({});});
  await assert.rejects(g.request("/2.0/files/1",{headers:{Authorization:"Bearer DUMMY"}}),errorCode("invalid_input"));
  await assert.rejects(g.request("/../secrets"),errorCode("invalid_input"));
  await assert.rejects(g.request("//evil.test/"),errorCode("invalid_input"));
  assert.equal(calls,0);
});
test("bounded transport retries opted-in GET but never a billed POST",async()=>{
  let calls=0;
  const f:FetchLike=async(_url,init)=>{calls++;assert.equal(init?.redirect,"manual");return calls===1?json({private:"NO_LEAK"},503):json({ok:true});};
  const r=await requestBounded("box",f,"http://fixture.test",{retryReads:true});
  assert.equal(r.status,200);assert.equal(calls,2);
  calls=0;
  await assert.rejects(requestBounded("deepgram",f,"http://fixture.test",{method:"POST",retryReads:true}),errorCode("upstream"));
  assert.equal(calls,1);
});
test("bounded transport refuses oversize/redirect; errors never echo provider body",async()=>{
  await assert.rejects(requestBounded("box",async()=>new Response("too big"),"http://fixture.test",{maxBytes:2}),errorCode("too_large"));
  await assert.rejects(requestBounded("box",async()=>new Response(null,{status:302,headers:{location:"https://example.test/private-token"}}),"http://fixture.test"),e=>{
    assert.ok(e instanceof IntegrationError);assert.equal(e.status,302);assert.doesNotMatch(JSON.stringify(e),/private-token/);return true;
  });
  await assert.rejects(requestBounded("box",async()=>json({error:"DUMMY_SECRET_IN_BODY"},403),"http://fixture.test"),e=>{
    assert.ok(e instanceof IntegrationError);assert.equal(e.code,"restricted");assert.doesNotMatch(JSON.stringify(e),/DUMMY_SECRET/);return true;
  });
});
test("bounded HTTP deadline aborts a stalled transport",async()=>{
  const stalled:FetchLike=async(_url,init)=>new Promise((_resolve,reject)=>{init?.signal?.addEventListener("abort",()=>reject(new Error("aborted")),{once:true});setTimeout(()=>reject(new Error("fixture stalled")),100);});
  await assert.rejects(requestBounded("box",stalled,"http://fixture.test",{timeoutMs:10}),errorCode("timeout"));
});

test("Box archive sends metadata before bytes, reads back and hashes immutable download",async()=>{
  const bytes=Buffer.from("original synthetic artifact");
  let name="";let uploaded=false;let folder="42";
  const operations:ProviderOperation[]=[];
  const calls:string[]=[];
  const f:FetchLike=async(url,init)=>{
    calls.push(url); noCredentials(init);
    if(url.endsWith("/2.0/folders/42?fields=id,type"))return json({id:"42",type:"folder"});
    if(url.includes("/upload/files/content")){
      assert.equal(init?.method,"POST");
      const upload=bufferBody(init).toString("utf8");assert.ok(upload.indexOf('name="attributes"')<upload.indexOf('name="file"'));
      assert.match(upload,/original synthetic artifact/);
      const attrs=upload.match(/\r\n\r\n(\{[^\r\n]+\})\r\n/);assert.ok(attrs);
      const parsed=JSON.parse(attrs![1]!);assert.deepEqual(parsed.parent,{id:"42"});name=parsed.name;
      uploaded=true;return json({entries:[{id:"123456"}]},201);
    }
    if(url.includes("/2.0/files/123456?fields=")){
      assert.equal(uploaded,true);return json({id:"123456",name,parent:{id:folder},size:bytes.length,sha1:eqDigest("sha1",bytes)});
    }
    if(url.endsWith("/2.0/files/123456/content"))return new Response(bytes);
    throw Error("Fixture route mismatch");
  };
  const archive=new BoxArchive(new GatewayClient("box",base("box"),f),{scope,folderId:"42",authorize:op=>{operations.push(op);return true;}});
  assert.equal(archive.availability().state,"connected-unverified");
  assert.deepEqual(await archive.checkFolder(),{folderId:"42",verified:true});
  const artifact=await archive.upload({id:"clip-one",kind:"media",revision:3,filename:"demo.txt",mimeType:"text/plain",bytes});
  assert.equal(artifact.sha256,eqDigest("sha256",bytes));assert.equal(artifact.uri,"box://files/123456");
  assert.equal(artifact.revision,3);assert.match(name,/r3-/);assert.deepEqual(await archive.download(artifact),bytes);
  assert.equal(calls.filter(x=>x.includes("/upload/")).length,1);
  assert.equal(operations.find(x=>x.operation==="archive-upload")!.bytes!>bytes.length,true);
  folder="99";
  await assert.rejects(archive.download(artifact),errorCode("restricted"));
  await assert.rejects(archive.download({...artifact,projectId:"other"}),errorCode("restricted"));
});
test("Box enforces non-root project folder and size before network",async()=>{
  let calls=0;
  const g=new GatewayClient("box",base("box"),async()=>{calls++;return json({});});
  assert.throws(()=>new BoxArchive(g,{scope,folderId:"0",authorize:yes}),errorCode("invalid_input"));
  const archive=new BoxArchive(g,{scope,folderId:"42",authorize:()=>false});
  const input={id:"file",kind:"asset",revision:1,filename:"x.txt",mimeType:"text/plain",bytes:new Uint8Array([1])};
  await assert.rejects(archive.upload(input),errorCode("approval_required"));
  await assert.rejects(archive.upload({...input,filename:"../../private"}),errorCode("invalid_input"));
  await assert.rejects(archive.upload({...input,bytes:new Uint8Array(BOX_UPLOAD_LIMIT)}),errorCode("too_large"));
  assert.equal(calls,0);
});
test("Box rejects a provider redirect to a signed URL without contacting it",async()=>{
  const bytes=Buffer.from("asset"),sha=eqDigest("sha256",bytes);let calls=0;
  const a=new BoxArchive(new GatewayClient("box",base("box"),async(url)=>{calls++;return url.includes("?fields=")?json({id:"11",name:"asset",parent:{id:"42"},size:bytes.length}):new Response(null,{status:302,headers:{location:"https://signed.test/token"}});}),{scope,folderId:"42",authorize:yes});
  await assert.rejects(a.download({id:"asset",kind:"file",revision:1,uri:"box://files/11",boxFileId:"11",folderId:"42",...scope,name:"asset",size:bytes.length,sha256:sha}),errorCode("upstream"));
  assert.equal(calls,2);
});

test("Pinecone accepts scoped approved memory and returns strictly matched search documents",async()=>{
  let document:Record<string,unknown>|undefined;let badTenant=false;let calls=0;
  const f:FetchLike=async(url,init)=>{
    calls++;noCredentials(init);
    assert.equal(new Headers(init?.headers).get("x-pinecone-api-version"),"2026-10");
    if(url.endsWith("/indexes/merlin-memory"))return json({name:"merlin-memory",status:{ready:true},schema:{fields:{body:{type:"string",store_text:true,embed:{model:"llama-text-embed-v2",dimension:1024,metric:"cosine"}}}}});
    assert.match(url,new RegExp("/indexes/merlin-memory/namespaces/"+pineconeNamespace(scope)+"/documents/"));
    const payload=JSON.parse(String(init?.body));
    if(url.endsWith("/upsert")){document=payload.documents[0];return json({upserted_count:1,usage:{embed_total_tokens:5}},202);}
    assert.deepEqual(payload.score_by,[{type:"embed",fields:["body"],query:"find title"}]);
    assert.deepEqual(payload.filter.$and,[{tenantId:{$eq:scope.tenantId}},{projectId:{$eq:scope.projectId}}]);
    assert.equal(payload.top_k,5);
    return json({namespace:pineconeNamespace(scope),matches:[{...document,_score:.87,...(badTenant?{tenantId:"different"}:{})}]});
  };
  const m=new PineconeMemory(new GatewayClient("pinecone",base("pinecone"),f),{scope,indexName:"merlin-memory",authorize:yes});
  assert.notEqual(pineconeNamespace(scope),pineconeNamespace({...scope,tenantId:"different"}));
  assert.deepEqual(await m.checkIndex(),{name:"merlin-memory",ready:true});
  await assert.rejects(m.upsert([{kind:"correction",sourceId:"req-1",revision:1,body:"Sample",title:"Title"}]),errorCode("approval_required"));
  const receipt=await m.upsert([{kind:"correction",sourceId:"req-1",revision:1,body:"Keep spacing",title:"Title",approved:true}]);
  assert.equal(receipt.freshness,"accepted-not-readback-verified");
  assert.equal((await m.search("find title"))[0]?.sourceId,"req-1");
  badTenant=true;
  await assert.rejects(m.search("find title"),errorCode("restricted"));
  assert.equal(calls,4);
});
test("Pinecone authorization blocks paid search and upsert",async()=>{
  let calls=0;const m=new PineconeMemory(new GatewayClient("pinecone",base("pinecone"),async()=>{calls++;return json({});}),{scope,indexName:"merlin-memory",authorize:()=>false});
  await assert.rejects(m.search("query"),errorCode("approval_required"));
  await assert.rejects(m.upsert([{kind:"asset",sourceId:"asset1",revision:1,title:"Sample",body:"Sample"}]),errorCode("approval_required"));
  assert.equal(calls,0);
});

test("Deepgram recorded audio returns real word times represented by fixture; speech is buffered",async()=>{
  let calls=0;
  const f:FetchLike=async(url,init)=>{
    calls++;noCredentials(init);assert.equal(init?.method,"POST");
    if(url.includes("/v1/listen?")){
      assert.equal(new Headers(init?.headers).get("content-type"),"audio/webm");
      assert.equal(new URL(url).searchParams.get("model"),"nova-3");
      assert.equal(new URL(url).searchParams.get("mip_opt_out"),"true");
      assert.deepEqual(bufferBody(init),Buffer.from([1,2,3]));
      return json({metadata:{request_id:"fixture-run"},results:{channels:[{alternatives:[{transcript:"Hello.",words:[{word:"hello",punctuated_word:"Hello.",start:0.12,end:0.66,confidence:0.98}]}]}]}});
    }
    assert.ok(url.includes("/v1/speak?"));assert.deepEqual(JSON.parse(String(init?.body)),{text:"Hello"});
    const wav=Buffer.alloc(46);wav.write("RIFF",0);wav.writeUInt32LE(38,4);wav.write("WAVEfmt ",8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(2,40);
    return new Response(wav,{headers:{"content-type":"audio/wav"}});
  };
  const d=new DeepgramSpeech(new GatewayClient("deepgram",base("deepgram"),f),{scope,authorize:yes});
  assert.equal(d.availability().state,"connected-unverified");assert.equal(d.capabilities().streaming,false);assert.equal(calls,0);
  const transcript=await d.transcribe({bytes:new Uint8Array([1,2,3]),mimeType:"audio/webm"});
  assert.equal(transcript.mode,"prerecorded-http");assert.equal(transcript.requestId,"fixture-run");
  assert.deepEqual(transcript.words,[{word:"hello",punctuatedWord:"Hello.",start:.12,end:.66,confidence:.98,channel:0}]);
  const audio=await d.speak("Hello");assert.equal(audio.mode,"buffered-http");assert.equal(audio.bytes.toString("ascii",0,4),"RIFF");assert.equal(calls,2);
});
test("Deepgram enforces bounds and no-cost denial before request; malformed response is not speech",async()=>{
  let calls=0;
  const d=new DeepgramSpeech(new GatewayClient("deepgram",base("deepgram"),async()=>{calls++;return json({fake:"not audio"});}),{scope,authorize:yes});
  await assert.rejects(d.transcribe({bytes:new Uint8Array(DEEPGRAM_AUDIO_LIMIT+1),mimeType:"audio/wav"}),errorCode("too_large"));
  await assert.rejects(d.transcribe({bytes:new Uint8Array(1),mimeType:"text/plain"}),errorCode("invalid_input"));
  await assert.rejects(d.speak("x".repeat(2001)),errorCode("invalid_input"));
  assert.equal(calls,0);
  await assert.rejects(d.speak("x"),errorCode("invalid_response"));
  assert.equal(calls,1);
});

const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const {privateKey:otherPrivate}=generateKeyPairSync("rsa",{modulusLength:2048});
const now=1_800_000_000_000;
const clientId="client_fixture";
const issuer="https://api.workos.com/user_management/client_fixture";
const jwksUrl="https://api.workos.com/sso/jwks/client_fixture";
const claimFixture={sub:"user_fixture",sid:"session_fixture",iss:issuer,client_id:clientId,org_id:"tenant-demo",permissions:["merlin:project:read","merlin:project:edit","merlin:requirements:approve","merlin:project:manage"],role:"org-admin",iat:now/1000-20,exp:now/1000+600,aud:"https://merlin.fixture"};
function jwt(claims:Record<string,unknown>=claimFixture,key=privateKey,alg="RS256") {
  const head=Buffer.from(JSON.stringify({alg,kid:"fixture-key"})).toString("base64url"),payload=Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature=sign("RSA-SHA256",Buffer.from(head+"."+payload),key).toString("base64url");return head+"."+payload+"."+signature;
}
function workosFixture(){
  let count=0;
  const verifier=new WorkOsSessionVerifier({clientId,audience:"https://merlin.fixture",now:()=>now,fetch:async(url,init)=>{
    count++;assert.equal(init?.redirect,"manual");assert.equal(new Headers(init?.headers).has("authorization"),false);
    if(url.includes("/.well-known/"))return json({issuer,jwks_uri:jwksUrl});
    assert.equal(url,jwksUrl);return json({keys:[{...publicKey.export({format:"jwk"}),kid:"fixture-key",alg:"RS256",use:"sig"}]});
  }});
  return {verifier,count:()=>count};
}
test("WorkOS authenticates signed JWT with pinned discovery, cached keys and required claims",async()=>{
  const {verifier,count}=workosFixture();
  const session=await verifier.verifyAuthorizationHeader("Bearer "+jwt());
  assert.equal(session.userId,"user_fixture");assert.equal(session.organizationId,"tenant-demo");assert.equal(count(),2);
  await verifier.verifyAccessToken(jwt());assert.equal(count(),2);assert.equal(verifier.availability().state,"verified");
  await assert.rejects(verifier.verifyAccessToken(jwt(claimFixture,otherPrivate)),errorCode("unauthorized"));
  await assert.rejects(verifier.verifyAccessToken(jwt({...claimFixture,iss:"https://evil.test"})),errorCode("unauthorized"));
  await assert.rejects(verifier.verifyAccessToken(jwt({...claimFixture,client_id:"client_other"})),errorCode("unauthorized"));
  await assert.rejects(verifier.verifyAccessToken(jwt({...claimFixture,aud:"https://other.fixture"})),errorCode("unauthorized"));
  await assert.rejects(verifier.verifyAccessToken(jwt({...claimFixture,exp:now/1000-10})),errorCode("expired"));
  await assert.rejects(verifier.verifyAccessToken(jwt(claimFixture,privateKey,"none")),errorCode("unauthorized"));
});
test("WorkOS local project authorization denies viewer mutation, cross-tenant access and forged sessions",async()=>{
  const {verifier}=workosFixture();const session=await verifier.verifyAccessToken(jwt());
  const owner=()=>({userId:session.userId,...scope,role:"owner" as const});
  const viewer=()=>({...owner(),role:"viewer" as const});const collaborator=()=>({...owner(),role:"collaborator" as const});
  const clock={now:()=>now};
  assert.equal((await authorizeProject(session,scope,"approve",owner,clock)).role,"owner");
  assert.equal((await authorizeProject(session,scope,"read",viewer,clock)).role,"viewer");
  await assert.rejects(authorizeProject(session,scope,"edit",viewer,clock),errorCode("restricted"));
  await assert.rejects(authorizeProject(session,scope,"approve",collaborator,clock),errorCode("restricted"));
  await assert.rejects(authorizeProject(session,{...scope,tenantId:"other"},"read",owner,clock),errorCode("restricted"));
  await assert.rejects(authorizeProject({...session},scope,"read",owner,clock),errorCode("unauthorized"));
  const noPerms=await verifier.verifyAccessToken(jwt({...claimFixture,permissions:[]}));
  await assert.rejects(authorizeProject(noPerms,scope,"read",owner,clock),errorCode("restricted"));
  const impersonated=await verifier.verifyAccessToken(jwt({...claimFixture,act:{sub:"other"}}));
  await assert.rejects(authorizeProject(impersonated,scope,"edit",owner,clock),errorCode("restricted"));
});
test("WorkOS rejects untrusted JWKS origin rather than following provider-supplied URLs",async()=>{
  let calls=0;
  const verifier=new WorkOsSessionVerifier({clientId,now:()=>now,fetch:async()=>{calls++;return json({issuer,jwks_uri:"https://evil.test/keys"});}});
  await assert.rejects(verifier.verifyAccessToken(jwt()),errorCode("unavailable"));assert.equal(calls,1);
});

test("Fly lifecycle calls v2 API using scoped operator token and read-back checkpoints",async()=>{
  let status="cold",checkpoint=false;const methods:string[]=[];
  const f:FetchLike=async(url,init)=>{
    const h=new Headers(init?.headers);assert.equal(h.get("Sprites-Api-Version"),"2026-12-01");assert.equal(h.get("authorization"),"Bearer fm2_fixture_token");assert.equal(init?.redirect,"manual");
    methods.push(String(init?.method)+" "+url);
    if(url.endsWith("/start")){status="running";return new Response('{"type":"sprite_status","accepted":"start"}\n{"type":"vm"}\n');}
    if(url.endsWith("/stop")){status="warm";return new Response('{"type":"sprite_stopped"}\n');}
    if(url.endsWith("/checkpoint")){checkpoint=true;assert.deepEqual(JSON.parse(String(init?.body)),{id:"v-demo",comment:"demo"});return new Response('{"type":"checkpoint","id":"v-demo"}\n');}
    if(url.endsWith("/checkpoints"))return json(checkpoint?[{id:"v-demo",create_time:null,comment:"demo"}]:[]);
    if(url.endsWith("/checkpoints/v-demo"))return json({id:"v-demo",create_time:null,comment:"demo"});
    return json({name:"merlin-worker",organization:"fixture-org",backend:"sprites_2",status});
  };
  const client=new FlySpritesClient({token:"fm2_fixture_token",organization:"fixture-org",allowedSprites:["merlin-worker"],authorize:yes,fetch:f});
  assert.equal((await client.inspect("merlin-worker")).status,"cold");
  assert.equal((await client.start("merlin-worker")).status,"running");
  assert.equal((await client.checkpoint("merlin-worker","v-demo","demo")).id,"v-demo");
  await assert.rejects(client.checkpoint("merlin-worker","v-demo","demo"),errorCode("conflict"));
  assert.equal((await client.stop("merlin-worker")).status,"warm");
  await assert.rejects(client.inspect("other"),errorCode("restricted"));
  assert.equal(methods.filter(m=>m.startsWith("POST")&&m.endsWith("/checkpoint")).length,1);
});
test("Fly refuses unapproved mutations and a failed NDJSON result",async()=>{
  let calls=0;const make=(allow:boolean)=>new FlySpritesClient({token:"fm2_fixture_token",organization:"fixture-org",allowedSprites:["merlin-worker"],authorize:()=>allow,fetch:async()=>{calls++;return new Response('{"type":"error","error":"DUMMY_SECRET"}\n');}});
  await assert.rejects(make(false).start("merlin-worker"),errorCode("approval_required"));assert.equal(calls,0);
  await assert.rejects(make(true).start("merlin-worker"),e=>{assert.ok(e instanceof IntegrationError);assert.equal(e.code,"upstream");assert.doesNotMatch(JSON.stringify(e),/DUMMY_SECRET/);return true;});
  assert.equal(calls,1);
});

test("Box refuses corrupted decoded bytes and validates gateway multipart framing length",async()=>{
  const bytes=Buffer.from("asset"),sha=eqDigest("sha256",bytes);
  let calls=0;
  const a=new BoxArchive(new GatewayClient("box",base("box"),async(url)=>{calls++;return url.includes("?fields=")?json({id:"11",name:"asset",parent:{id:"42"},size:bytes.length}):new Response(Buffer.from("wrong"));}),{scope,folderId:"42",authorize:yes});
  await assert.rejects(a.download({id:"asset",kind:"file",revision:1,uri:"box://files/11",boxFileId:"11",folderId:"42",...scope,name:"asset",size:bytes.length,sha256:sha}),errorCode("integrity"));
  assert.equal(calls,2);
  await assert.rejects(a.upload({id:"asset",kind:"file",revision:1,filename:"x",mimeType:"text/plain",bytes:new Uint8Array(BOX_UPLOAD_LIMIT-1)}),errorCode("too_large"));
  assert.equal(calls,2);
});
test("Box large imported artifact requires exact bounded Range response",async()=>{
  const size=64*1024*1024+1;let calls=0;
  const a=new BoxArchive(new GatewayClient("box",base("box"),async(url,init)=>{calls++;if(url.includes("?fields="))return json({id:"11",name:"big",parent:{id:"42"},size});assert.equal(new Headers(init?.headers).get("range"),"bytes=0-33554431");return new Response("invalid response",{status:206,headers:{"content-range":"bytes 0-2/"+size}});}),{scope,folderId:"42",authorize:yes});
  await assert.rejects(a.download({id:"asset",kind:"file",revision:1,uri:"box://files/11",boxFileId:"11",folderId:"42",...scope,name:"big",size,sha256:"a".repeat(64)}),errorCode("invalid_response"));
  assert.equal(calls,2);
});
test("a nonempty Deepgram transcript without word timings is not accepted",async()=>{
  const d=new DeepgramSpeech(new GatewayClient("deepgram",base("deepgram"),async()=>json({results:{channels:[{alternatives:[{transcript:"hello",words:[]}]}]}})),{scope,authorize:yes});
  await assert.rejects(d.transcribe({bytes:new Uint8Array([1]),mimeType:"audio/wav"}),errorCode("invalid_response"));
});

