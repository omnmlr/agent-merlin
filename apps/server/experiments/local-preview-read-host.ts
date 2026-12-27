/** Isolated loopback-only experimental host. Deliberately not wired into Core,
 * the CLI, deployment, or production routes. The injected transport is only
 * exercised with locally generated keys and pinned HTTPS test peers. */
import { createHash,randomUUID } from 'node:crypto';
import type { IncomingMessage,ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import type { Authenticator } from '../src/types.ts';

export type PreviewReadInput=Readonly<{projectId:string;expectedRevision:number}>;
export type PreviewAuthority=Readonly<{actor:string;tenant:string;cookieFingerprint:string}>;
type ReadCall=Readonly<{requestId:string;phase:'prepare'|'finalize';input:PreviewReadInput;authority:PreviewAuthority}>;
type LocalTransport=(request:ReadCall)=>Promise<unknown>;
const deny=():never=>{throw Error('LOCAL_PREVIEW_READ_DENIED')};
function need(value:unknown):asserts value {if(!value)deny();}
const hash=(value:string)=>createHash('sha256').update(value).digest('base64url');
function shape(value:unknown,keys:readonly string[]):Record<string,unknown>{
  need(value!==null&&typeof value==='object'&&!Array.isArray(value));
  const row=value as Record<string,unknown>;
  need(Object.keys(row).sort().join('|')===[...keys].sort().join('|'));return row;
}
function input(value:unknown):PreviewReadInput{
  const v=shape(value,['projectId','expectedRevision']);
  need(typeof v.projectId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v.projectId));
  need(typeof v.expectedRevision==='number'&&Number.isSafeInteger(v.expectedRevision)&&v.expectedRevision>=0);
  return Object.freeze({projectId:v.projectId,expectedRevision:v.expectedRevision});
}
async function body(req:IncomingMessage):Promise<unknown>{
  need(req.headers['content-type']==='application/json');
  const chunks:Buffer[]=[];let size=0;
  for await(const part of req){const bytes=Buffer.from(part as Uint8Array);size+=bytes.length;need(size<=8192);chunks.push(bytes);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
function send(res:ServerResponse,status:number,payload:unknown){
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(JSON.stringify(payload));
}
function equal(a:PreviewAuthority,b:PreviewAuthority){return a.actor===b.actor&&a.tenant===b.tenant&&a.cookieFingerprint===b.cookieFingerprint;}
/** Never accepts a URL or credentials. The test peer implements cryptographic
 * request admission and independent Core ACL; browser input has two fields only.
 * Default-disabled. Only an explicitly provisioned loopback TLS fixture may
 * call the handler. No claim that a local proof qualifies actual provider auth. */
export function createLocalPreviewReadHost(options:{enabled?:boolean;auth:Authenticator;transport:LocalTransport}){
  const {auth,transport}=options;
  need(options.enabled===true&&auth.mode==='external'&&auth.provider==='workos-authkit-staging'&&auth.browserOrigin&&auth.handleAuth&&auth.assertRequest);
  const origin=new URL(auth.browserOrigin);
  need(origin.protocol==='https:'&&origin.hostname.endsWith('.invalid')&&origin.origin===auth.browserOrigin);
  async function authority(req:IncomingMessage):Promise<PreviewAuthority>{
    const a=await auth.authenticate(req.headers);
    need(a?.roleCeiling==='owner'&&typeof a.authScope==='string'&&typeof req.headers.cookie==='string');
    return Object.freeze({actor:a.id,tenant:a.authScope,cookieFingerprint:hash(req.headers.cookie)});
  }
  return async(req:IncomingMessage,res:ServerResponse):Promise<void>=>{
    try{
      need((req.socket as TLSSocket).encrypted===true&&req.socket.remoteAddress==='127.0.0.1'&&req.headers.host===origin.host);
      const url=new URL(req.url??'',origin);
      if(await auth.handleAuth!(req,res,url))return;
      need(req.method==='POST'&&req.url==='/test/read'&&!req.headers.authorization);
      auth.assertRequest!(req,false);
      const v=input(await body(req)),a=await authority(req),requestId=randomUUID();
      const call=(phase:ReadCall['phase'])=>transport(Object.freeze({phase,requestId,input:v,authority:a}));
      const ready=shape(await call('prepare'),['ready']);need(ready.ready===true);
      need(equal(await authority(req),a));
      const result=shape(await call('finalize'),['id','title','revision']);
      need(result.id===v.projectId&&result.revision===v.expectedRevision&&typeof result.title==='string');
      need(equal(await authority(req),a));
      send(res,200,result);
    }catch{
      if(!res.headersSent)send(res,403,{error:'TEST_READ_DENIED'});else res.destroy();
    }
  };
}
