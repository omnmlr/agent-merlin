import { createHash,randomBytes } from 'node:crypto';
import { GatewayClient,pineconeNamespace } from '@merlin/integrations';
import type { FetchLike,ProjectScope } from '@merlin/integrations';
import { decodeVoiceCapture } from './voice-ingress.ts';
import { isObject } from './validation.ts';

// A finite, explicitly synthetic transport. The URI is merely a local
// routing key inside this function; it is never fetched over the network.
const uri=(provider:string)=>'http://sprite.internal/v1/gateway/'+provider+'/merlin-operator-fixture';
const reject=()=>new Response(null,{status:400});
const notFound=()=>new Response(null,{status:404});
function fixtureTransport(provider:'box'|'pinecone'|'deepgram',route:FetchLike):GatewayClient{
  const base=uri(provider);
  const fetcher:FetchLike=async(input,init)=>{
    if(!input.startsWith(base+'/')||init?.redirect!=='manual'||['authorization','api-key','x-api-key','cookie','proxy-authorization'].some(k=>new Headers(init?.headers).has(k)))return reject();
    try{return await route(input.slice(base.length),init);}catch{return reject();}
  };
  return new GatewayClient(provider,base,fetcher);
}
function jsonBody(init?:RequestInit):Record<string,unknown>|null{
  if(typeof init?.body!=='string'||Buffer.byteLength(init.body)>128*1024)return null;
  const raw:unknown=JSON.parse(init.body);return isObject(raw)?raw:null;
}
function bodyBytes(init?:RequestInit,cap=1024*1024):Buffer|null{
  if(!(init?.body instanceof Uint8Array)||!init.body.byteLength||init.body.byteLength>cap)return null;
  return Buffer.from(init.body);
}
const sha1=(b:Buffer)=>createHash('sha1').update(b).digest('hex');
export function fixtureBox(folderId:string):GatewayClient{
  const files=new Map<string,{name:string;bytes:Buffer}>();let retained=0;
  return fixtureTransport('box',async(path,init)=>{
    if(path==='/upload/files/content?fields=id,name,parent,size,sha1'&&init?.method==='POST'){
      const body=bodyBytes(init,96*1024),contentType=new Headers(init.headers).get('content-type');
      if(!body||!contentType||!/^multipart\/form-data; boundary=merlin-[0-9a-f-]{36}$/.test(contentType))return reject();
      const parts=await new Response(new Uint8Array(body),{headers:{'content-type':contentType}}).formData();
      const attributes=parts.get('attributes'),file=parts.get('file');
      if([...parts.keys()].join(',')!=='attributes,file'||typeof attributes!=='string'||!(file instanceof File))return reject();
      const metadata:unknown=JSON.parse(attributes);
      if(!isObject(metadata)||typeof metadata.name!=='string'||metadata.name!==file.name||!isObject(metadata.parent)||metadata.parent.id!==folderId||file.size<1||file.size>80*1024)return reject();
      if(files.size>=50||retained+file.size>4*1024*1024)return new Response(null,{status:413});
      const id=BigInt('0x'+randomBytes(12).toString('hex')).toString();
      if(files.has(id))return new Response(null,{status:409});
      const bytes=Buffer.from(await file.arrayBuffer());files.set(id,{name:metadata.name,bytes});retained+=bytes.length;
      return Response.json({entries:[{id}]},{status:201});
    }
    if(init?.method!==undefined&&init.method!=='GET')return reject();
    const match=/^\/2\.0\/files\/([0-9]{1,30})(\?fields=id,name,parent,size,sha1|\/content)$/.exec(path);
    if(!match)return notFound();const file=files.get(match[1]!);if(!file)return notFound();
    return match[2]==='/content'?new Response(new Uint8Array(file.bytes)):Response.json({id:match[1],name:file.name,parent:{id:folderId},size:file.bytes.length,sha1:sha1(file.bytes)});
  });
}
function terms(s:string):Set<string>{return new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]);}
export function fixturePinecone(scope:Readonly<ProjectScope>,indexName:string):GatewayClient{
  const records=new Map<string,Record<string,unknown>>(),namespace=pineconeNamespace(scope);
  const base='/indexes/'+indexName+'/namespaces/'+namespace+'/documents/';
  return fixtureTransport('pinecone',async(path,init)=>{
    if(init?.method!=='POST')return reject();const body=jsonBody(init);if(!body)return reject();
    if(path===base+'upsert'){
      if(!Array.isArray(body.documents)||body.documents.length<1||body.documents.length>16)return reject();
      const docs=body.documents;
      if(docs.some(d=>!isObject(d)||typeof d._id!=='string'||!/^[a-f0-9]{64}$/.test(d._id)||d.tenantId!==scope.tenantId||d.projectId!==scope.projectId||d.kind!=='correction'||typeof d.body!=='string'||typeof d.title!=='string'))return reject();
      if(records.size+docs.length>250)return new Response(null,{status:413});
      for(const d of docs)records.set(d._id,structuredClone(d));
      return Response.json({upserted_count:docs.length},{status:202});
    }
    if(path===base+'fetch'){
      if(!Array.isArray(body.ids)||body.ids.length!==1||typeof body.ids[0]!=='string'||!/^[a-f0-9]{64}$/.test(body.ids[0])||
        Object.keys(body).length!==2||JSON.stringify(body.include_fields)!==JSON.stringify(['tenantId','projectId','kind','sourceId','revision','title','body']))return reject();
      const id=body.ids[0],doc=records.get(id);
      return Response.json({namespace,documents:doc?{[id]:doc}:{}});
    }
    if(path===base+'search'){
      const top=body.top_k,search=Array.isArray(body.score_by)?body.score_by[0]:null;
      if(typeof top!=='number'||!Number.isSafeInteger(top)||top<1||top>20||!isObject(search)||typeof search.query!=='string'||!isObject(body.filter)||
        JSON.stringify(body.filter.$and)!==JSON.stringify([{tenantId:{$eq:scope.tenantId}},{projectId:{$eq:scope.projectId}},{kind:{$eq:'correction'}}]))return reject();
      // Deterministic lexical demonstration only, NOT vector or semantic search.
      const query=terms(search.query);
      const ranked=[...records.values()].map(d=>{
        const words=terms(String(d.title)+' '+String(d.body));let matching=0;for(const q of query)if(words.has(q))matching++;
        return {...d,_id:String(d._id),_score:query.size?matching/query.size:0};
      }).filter(d=>d._score>0).sort((a,b)=>b._score-a._score||String(a._id).localeCompare(String(b._id))).slice(0,top);
      return Response.json({namespace,matches:ranked});
    }
    return notFound();
  });
}
// Fixed synthetic output, not a live speech size/duration guarantee.
export const FIXTURE_REPLY_AUDIO_MS=100;
export const FIXTURE_REPLY_AUDIO_BYTES=44+32*FIXTURE_REPLY_AUDIO_MS;
function silentWav():Buffer {
  const bytes=FIXTURE_REPLY_AUDIO_BYTES-44,b=Buffer.alloc(FIXTURE_REPLY_AUDIO_BYTES);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(bytes,40);return b;
}
export function fixtureDeepgram():GatewayClient{
  return fixtureTransport('deepgram',async(path,init)=>{
    if(init?.method!=='POST')return reject();const [pathname,query]=path.split('?'),params=new URLSearchParams(query);
    if(params.get('mip_opt_out')!=='true')return reject();
    if(pathname==='/v1/listen'){
      const b=bodyBytes(init);if(!b||new Headers(init?.headers).get('content-type')!=='audio/wav')return reject();
      const {durationMs}=decodeVoiceCapture(b.toString('base64'));
      const end=Math.min(durationMs/1000,.2);
      return Response.json({metadata:{request_id:'merlin-synthetic-fixture'},results:{channels:[{alternatives:[{transcript:'Synthetic fixture',words:[{word:'Synthetic',start:0,end:end/2,confidence:1},{word:'fixture',start:end/2,end,confidence:1}]}]}]}});
    }
    if(pathname==='/v1/speak'){
      const b=jsonBody(init);if(typeof b?.text!=='string'||!b.text.length)return reject();
      // A valid short silent WAV; not a generated voice and never labeled as one.
      return new Response(new Uint8Array(silentWav()),{headers:{'content-type':'audio/wav'}});
    }
    return notFound();
  });
}
