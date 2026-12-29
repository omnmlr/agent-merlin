import { createHash } from 'node:crypto';
import { closeSync,constants,fstatSync,lstatSync,openSync,readSync,readdirSync,realpathSync } from 'node:fs';
import { isAbsolute,join,resolve } from 'node:path';
import type { IncomingMessage,ServerResponse } from 'node:http';
import type { Authenticator } from './types.ts';
import { fail } from './errors.ts';

const MAX_FILE=2*1024*1024,MAX_TOTAL=8*1024*1024,MAX_FILES=64;
const MANIFEST='staging-manifest.json';
type Entry={path:string;size:number;sha256:string};
type StaticAsset={bytes:Buffer;mime:string};
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const keys=(x:Record<string,unknown>,fields:string[])=>Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
function mime(path:string):string|null {
  if(path==='index.html')return 'text/html; charset=utf-8';
  if(path==='fonts/OFL-notices.json')return 'application/json; charset=utf-8';
  const match=/^(assets|brand|fonts)\/[A-Za-z0-9][A-Za-z0-9_.-]{0,160}\.(js|css|webp|png|svg|woff2)$/.exec(path);
  if(!match)return null;
  const [,directory,extension]=match;
  if(directory==='brand'&&extension!=='svg'||directory==='fonts'&&extension!=='woff2')return null;
  return ({js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',webp:'image/webp',png:'image/png',svg:'image/svg+xml',woff2:'font/woff2'} as Record<string,string>)[extension!]??null;
}
function readRegular(path:string,max:number):Buffer {
  if(realpathSync(path)!==path)throw Error('Invalid staging asset path');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||stat.size<1||stat.size>max)throw Error('Invalid regular staging asset');
    const bytes=Buffer.alloc(stat.size);
    let offset=0;
    while(offset<bytes.length){const n=readSync(fd,bytes,offset,bytes.length-offset,offset);if(n<=0)throw Error('Staging asset changed during snapshot');offset+=n;}
    if(readSync(fd,Buffer.alloc(1),0,1,offset)!==0)throw Error('Staging asset changed during snapshot');
    return bytes;
  }finally{closeSync(fd);}
}

/** Trusted startup-only static snapshot; no URL-derived path, arbitrary
 * directory or runtime artifact. It deliberately makes no TLS/proxy/account
 * claim: the operator must qualify a separate private HTTPS ingress. */
export class StagingWeb {
  #assets=new Map<string,StaticAsset>();
  #host:string;
  #csp:string;
  constructor(auth:Authenticator,directory:string){
    if(auth.mode!=='external'||!['workos-authkit-staging','private-owner-review'].includes(auth.provider??'')||!auth.browserOrigin||
      typeof auth.assertRequest!=='function'||typeof auth.handleAuth!=='function')throw Error('Staging web requires explicit WorkOS staging or private owner review authentication');
    const buildMode=auth.provider==='private-owner-review'?'owner-review':'workos-staging';
    const origin=new URL(auth.browserOrigin);
    if(origin.protocol!=='https:'||origin.origin!==auth.browserOrigin)throw Error('Staging web requires exact HTTPS origin');
    this.#host=origin.host;
    this.#csp=["default-src 'none'","base-uri 'none'","object-src 'none'","frame-ancestors 'none'","script-src 'self'","style-src 'self' 'unsafe-inline'","img-src 'self' data: blob:","font-src 'self'","media-src 'self' blob:","worker-src 'self'","frame-src 'self'","form-action 'self'","connect-src 'self' wss://"+origin.host].join('; ');
    const root=resolve(directory);
    if(!isAbsolute(directory)||root!==directory||realpathSync(root)!==root||!lstatSync(root).isDirectory())throw Error('Staging web requires a canonical dedicated build directory');
    let manifest:unknown;try{manifest=JSON.parse(readRegular(join(root,MANIFEST),64*1024).toString('utf8'));}catch{throw Error('Invalid dedicated staging build manifest');}
    if(!object(manifest)||!keys(manifest,['version','mode','files'])||manifest.version!==1||manifest.mode!==buildMode||!Array.isArray(manifest.files)||manifest.files.length<3||manifest.files.length>MAX_FILES)
      throw Error('Missing dedicated WorkOS staging build manifest');
    const declarations=new Map<string,Entry>();
    for(const raw of manifest.files){
      if(!object(raw)||!keys(raw,['path','size','sha256'])||typeof raw.path!=='string'||!mime(raw.path)||declarations.has(raw.path)||
        !Number.isSafeInteger(raw.size)||Number(raw.size)<1||Number(raw.size)>MAX_FILE||typeof raw.sha256!=='string'||!/^[a-f0-9]{64}$/.test(raw.sha256))throw Error('Invalid staging asset inventory');
      declarations.set(raw.path,{path:raw.path,size:Number(raw.size),sha256:raw.sha256});
    }
    let total=0;
    const walk=(dir:string,relative='')=>{
      for(const name of readdirSync(dir)){
        const full=join(dir,name),p=relative?relative+'/'+name:name,s=lstatSync(full);
        if(!relative&&name===MANIFEST)continue;
        if(s.isDirectory()&&!s.isSymbolicLink()&&!relative&&['assets','brand','fonts'].includes(name)&&realpathSync(full)===full){walk(full,name);continue;}
        const declaration=declarations.get(p),contentType=mime(p);
        if(!declaration||!contentType||!s.isFile()||s.isSymbolicLink())throw Error('Unexpected staging output entry');
        const bytes=readRegular(full,MAX_FILE);total+=bytes.length;
        if(total>MAX_TOTAL||bytes.length!==declaration.size||createHash('sha256').update(bytes).digest('hex')!==declaration.sha256)throw Error('Staging output does not match pinned build inventory');
        this.#assets.set('/'+p,{bytes,mime:contentType});
      }
    };
    walk(root);
    const index=this.#assets.get('/index.html');
    if(this.#assets.size!==declarations.size||!index||!index.bytes.toString('utf8').includes('name="merlin-build" content="'+buildMode+'"')||
      ![...this.#assets.keys()].some(x=>x.startsWith('/assets/')&&x.endsWith('.js'))||![...this.#assets.keys()].some(x=>x.startsWith('/assets/')&&x.endsWith('.css')))
      throw Error('Incomplete or incorrect WorkOS staging build');
  }
  assertIngress(req:IncomingMessage):void {
    // Never treat X-Forwarded-Host, Fly headers or proxy auth as app identity.
    // A private proxy that rewrites Host is an explicit qualification blocker.
    const hostCount=req.rawHeaders.filter((value,index)=>index%2===0&&value.toLowerCase()==='host').length;
    if(hostCount!==1||req.headers.host!==this.#host)fail(403,'staging_host_denied','Use the configured private staging origin');
  }
  serve(req:IncomingMessage,res:ServerResponse,url:URL):boolean {
    const path=url.pathname;
    if(path!=='/'&&path!=='/index.html'&&!/^\/(?:assets|brand|fonts)(?:\/|$)/.test(path))return false;
    if(req.method!=='GET'&&req.method!=='HEAD')fail(405,'method_not_allowed','Staging assets are read-only');
    if(req.url?.split('?',1)[0]!==path||path.includes('%'))fail(400,'invalid_path','Staging asset path is invalid');
    const asset=this.#assets.get(path==='/'?'/index.html':path);
    if(!asset)fail(404,'not_found','Not found');
    res.statusCode=200;
    res.setHeader('Content-Type',asset.mime);
    res.setHeader('Content-Length',asset.bytes.length);
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',this.#csp);
    res.setHeader('Permissions-Policy','microphone=(self), camera=(), geolocation=(), payment=()');
    res.end(req.method==='HEAD'?undefined:asset.bytes);
    return true;
  }
}
