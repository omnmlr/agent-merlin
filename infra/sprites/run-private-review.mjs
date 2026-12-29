#!/usr/bin/env node
/**
 * Trusted, owner-only private release review launcher.
 * No bundled provider credentials, no hosting API, and no public listeners.
 * Optional BYOK admission is enabled only by the owner; no inferred allowance.
 * Runs only a previously reviewed Merlin release already built by the operator.
 */
import { spawn } from "node:child_process";
import { constants, openSync, closeSync, fstatSync, readFileSync, lstatSync, realpathSync, writeFileSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
const root = realpathSync(fileURLToPath(new URL("../../",import.meta.url)));
const loopback = "127.0.0.1";
const children=[];
let stopRequested=false;
let privateLease;
let notifyStop;
const stopped=new Promise(resolve=>{notifyStop=resolve;});
function requestStop(){stopRequested=true;notifyStop("signal");}
process.once("SIGINT",requestStop);process.once("SIGTERM",requestStop);
const waitExit=child=>new Promise(resolve=>child.exited?resolve():child.once("exit",()=>resolve()));
function privatePath(st,kind) {
  if((kind==="dir"? !st.isDirectory():!st.isFile())||st.isSymbolicLink()||
     (st.mode&0o077)!==0||(kind!=="dir"&&st.nlink!==1)||(typeof process.getuid==="function"&&st.uid!==process.getuid()))throw Error("Private owned review state required.");
}
function parse(args){
  if(args[0]!=="--owner-review"||args[1]!=="--state-dir"||!args[2]||!isAbsolute(args[2]))throw Error("Explicit owner-review and absolute state directory required.");
  const opts={stateDir:resolve(args[2]),checkOnly:false,byok:false,approvedPreview:false,corePort:8787,webPort:4711};
  let i=3;
  if(args[i]==="--owner-byok"){opts.byok=true;i++;}
  if(args[i]==="--approved-preview"){opts.approvedPreview=true;i++;}
  if(args[i]==="--check-only"){opts.checkOnly=true;i++;}
  if(i<args.length){
    if(args.length!==i+4||args[i]!=="--core-port"||args[i+2]!=="--web-port")throw Error("Unsupported option.");
    for(const [key,s] of [["corePort",args[i+1]],["webPort",args[i+3]]]){
      if(!/^\d{4,5}$/.test(s)||Number(s)<1024||Number(s)>65535)throw Error("Invalid loopback test port.");
      opts[key]=Number(s);
    }
  }
  if(opts.corePort===opts.webPort)throw Error("Separate loopback ports required.");
  return opts;
}
function readToken(stateDir){
  const actual=realpathSync(stateDir);
  if(actual!==stateDir||relative(root,stateDir)===""||!relative(root,stateDir).startsWith("../")||
    relative(stateDir,root)===""||!relative(stateDir,root).startsWith("../"))throw Error("State must reside outside the reviewed source tree.");
  privatePath(lstatSync(stateDir),"dir");
  const fd=openSync(join(stateDir,"owner-token"),constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const st=fstatSync(fd);privatePath(st,"file");
    if(st.size<32||st.size>256)throw Error("Invalid owner bearer.");
    const token=readFileSync(fd,"utf8").trim();
    if(!/^[A-Za-z0-9_-]{32,128}$/.test(token))throw Error("Invalid owner bearer.");
    return token;
  }finally{closeSync(fd);}
}
function approvedPreviewEnv(opts){
  if(!opts.approvedPreview)return {};
  const fd=openSync(join(opts.stateDir,"approved-preview.json"),constants.O_RDONLY|constants.O_NOFOLLOW);
  let data;
  try{
    const st=fstatSync(fd);privatePath(st,"file");
    if(st.size<2||st.size>16_384)throw Error("Invalid preview descriptor.");
    data=JSON.parse(readFileSync(fd,"utf8"));
  }finally{closeSync(fd);}
  const fields=["directory","manifestSha256","projectId","projectRevision","stagingRoot","chromiumPath"];
  if(!data||typeof data!=="object"||Array.isArray(data)||Object.keys(data).some(k=>!fields.includes(k)))throw Error("Invalid preview descriptor fields.");
  for(const dir of [data.directory,data.stagingRoot]){
    if(typeof dir!=="string"||!isAbsolute(dir)||realpathSync(dir)!==dir)throw Error("Noncanonical preview directory.");
    privatePath(lstatSync(dir),"dir");
    if(!relative(root,dir).startsWith("../")||!relative(dir,root).startsWith("../"))throw Error("Preview input and staging must be separate from reviewed release.");
  }
  if(data.directory===data.stagingRoot||!relative(data.directory,data.stagingRoot).startsWith("../")||!relative(data.stagingRoot,data.directory).startsWith("../"))throw Error("Preview input must be separate from staging.");
  if(typeof data.manifestSha256!=="string"||!/^[a-f0-9]{64}$/.test(data.manifestSha256)||typeof data.projectId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(data.projectId)||!Number.isSafeInteger(data.projectRevision)||data.projectRevision<0)throw Error("Invalid preview identity or pins.");
  // The Core's reviewed-output loader independently checks the exact manifest,
  // each file, current owner/revision and executable Chromium installation.
  // Never forward a user URL, arbitrary environment variables or a browser executable outside the explicit operator path.
  if(data.chromiumPath!==undefined){
    if(!["/usr/bin/chromium","/tmp/chromium"].includes(data.chromiumPath)||realpathSync(data.chromiumPath)!==data.chromiumPath)throw Error("Unsupported operator Chromium path.");
    const binary=lstatSync(data.chromiumPath);
    if(!binary.isFile()||binary.isSymbolicLink()||(binary.mode&0o022)!==0||(binary.mode&0o111)===0)throw Error("Chromium executable must be reviewed and not writable by other accounts.");
  }
  return {MERLIN_APPROVED_PREVIEW_DIR:data.directory,MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256:data.manifestSha256,MERLIN_APPROVED_PREVIEW_PROJECT_ID:data.projectId,
    MERLIN_APPROVED_PREVIEW_PROJECT_REVISION:String(data.projectRevision),MERLIN_APPROVED_PREVIEW_STAGING_ROOT:data.stagingRoot,MERLIN_APPROVED_PREVIEW_CANVAS_ORIGIN:"http://127.0.0.1:"+opts.webPort,
    ...(data.chromiumPath?{CHROMIUM_PATH:data.chromiumPath}:{})};
}
function verifyExistingDb(path){
  try {privatePath(lstatSync(path),"file");}catch(error){if(error?.code!=="ENOENT")throw error;}
}
function child(cwd,args,env){
  const cp=spawn(process.execPath,args,{cwd,env,shell:false,stdio:"ignore"});
  cp.exited=false;
  cp.once("error",()=>{cp.exited=true;});
  cp.once("exit",()=>{cp.exited=true;});
  children.push(cp);return cp;
}
async function available(port){
  const s=createServer();
  await new Promise((resolve,reject)=>{
    s.once("error",reject);
    s.listen(port,loopback,()=>s.close(resolve));
  });
}
async function waitFor(check,cp){
  for(let i=0;i<80;i++){
    if(cp.exited||stopRequested)throw Error("Review process exited before verification.");
    try{if(await check())return;}catch{/* transient local startup only */}
    await sleep(100);
  }
  throw Error("Review loopback startup timed out.");
}
async function request(port,path,init={}){
  const res=await fetch("http://127.0.0.1:"+port+path,{...init,redirect:"error",signal:AbortSignal.timeout(1000)});
  return res;
}
async function stopOwned(){
  for(const cp of [...children].reverse()){
    if(cp.exited)continue;
    const exit=waitExit(cp);cp.kill("SIGTERM");
    await Promise.race([exit,sleep(2000,undefined,{ref:false})]);
    if(!cp.exited){cp.kill("SIGKILL");await Promise.race([exit,sleep(1000,undefined,{ref:false})]);}
  }
}
function acquireLease(stateDir){
  const path=join(stateDir,".private-review.lock"),nonce=randomUUID();
  writeFileSync(path,nonce,{flag:"wx",mode:0o600});
  privateLease={path,nonce};
}
function releaseLease(){
  if(!privateLease)return;
  try{
    privatePath(lstatSync(privateLease.path),"file");
    if(readFileSync(privateLease.path,"utf8")===privateLease.nonce)unlinkSync(privateLease.path);
  }catch{/* A stale or replaced lease is for a trusted operator to reconcile. */}
}
async function run(){
  const opts=parse(process.argv.slice(2));
  process.umask(0o077);
  const token=readToken(opts.stateDir);
  acquireLease(opts.stateDir);
  const db=join(opts.stateDir,"workspace.sqlite");
  for(const path of [db,db+"-wal",db+"-shm"])verifyExistingDb(path);
  await available(opts.corePort);await available(opts.webPort);
  if(stopRequested)throw Error("Review was stopped.");
  // No inheritance of FLY_*, OPENAI_*, sponsor credentials, loader flags,
  // user profile, or the operator's personal Codex state.
  const base={PATH:process.env.PATH??"/usr/bin:/bin",HOME:opts.stateDir,LANG:"C.UTF-8",NODE_ENV:"production"};
  const previewConfiguration=approvedPreviewEnv(opts);
  const auth={...base,MERLIN_AUTH_MODE:"local-fixture",MERLIN_MANAGED_AGENT_MODE:"disabled",MERLIN_OWNER_TOKEN:token,
    MERLIN_HOST:loopback,MERLIN_PORT:String(opts.corePort),MERLIN_DB_PATH:db,MERLIN_ALLOWED_ORIGINS:"http://127.0.0.1:"+opts.webPort,
    MERLIN_BYOK_MODE:opts.byok?"owner-ephemeral":"disabled",...previewConfiguration};
  const core=child(root,["--experimental-strip-types","apps/server/src/index.ts"],auth);
  await waitFor(async()=>{
    const r=await request(opts.corePort,"/health");
    if(!r.ok)return false;
    const data=await r.json();
    return data.authMode==="local-fixture"&&data.fixture===true;
  },core);
  const noAuth=await request(opts.corePort,"/api/projects");
  if(noAuth.status!==401&&noAuth.status!==403)throw Error("Core did not reject unauthenticated access.");
  // Do not seed pretend work or send a model call. The owner may connect and
  // create their real workspace. Forward only through the private web origin.
  const web=child(join(root,"apps/web"),[join(root,"node_modules/vite/bin/vite.js"),"preview","--host",loopback,"--port",String(opts.webPort),"--strictPort"],{...base,MERLIN_DEV_API_TARGET:"http://127.0.0.1:"+opts.corePort});
  await waitFor(async()=>{
    const r=await request(opts.webPort,"/");
    return r.ok&&/text\/html/i.test(r.headers.get("content-type")??"")&&(await r.text()).includes("<html");
  },web);
  const noAuthViaWeb=await request(opts.webPort,"/api/projects");
  if(noAuthViaWeb.status!==401&&noAuthViaWeb.status!==403)throw Error("Private web origin did not reject unauthenticated API access.");
  const projectList=await request(opts.webPort,"/api/projects",{headers:{Authorization:"Bearer "+token}});
  if(!projectList.ok)throw Error("Real workspace project read-back through web origin failed.");
  const projects=(await projectList.json()).projects;
  if(!Array.isArray(projects))throw Error("Real workspace project read-back through web origin failed.");
  let ownerBYOKRouteVerified=false;
  if(opts.byok&&projects.length){
    const owned=projects.find(p=>p.role==="owner"&&typeof p.id==="string");
    if(owned){
      const model=await request(opts.webPort,"/api/projects/"+encodeURIComponent(owned.id)+"/model/status",{headers:{Authorization:"Bearer "+token}});
      if(!model.ok)throw Error("Configured BYOK status route is unavailable.");
      const data=await model.json();
      // A restart cannot retain an earlier provider key or imply inference.
      if(data.enabled!==true||data.mode!=="owner-byok"||data.state!=="disconnected"||data.verified!==false)throw Error("BYOK mode is not ready for explicit owner connection.");
      ownerBYOKRouteVerified=true;
    }
  }
  let approvedPreviewRouteVerified=false;
  if(opts.approvedPreview){
    const projectId=previewConfiguration.MERLIN_APPROVED_PREVIEW_PROJECT_ID;
    const response=await request(opts.webPort,"/api/projects/"+encodeURIComponent(projectId)+"/project-preview",{headers:{Authorization:"Bearer "+token}});
    if(!response.ok)throw Error("Approved preview route is unavailable.");
    const data=await response.json();
    if(data.enabled!==true||data.mode!=="approved-local-site")throw Error("Approved preview is not active for this project revision.");
    approvedPreviewRouteVerified=true;
  }
  console.log(JSON.stringify({mode:"private-owner-review",authMode:"local-fixture-bearer",core:"http://127.0.0.1:"+opts.corePort,web:"http://127.0.0.1:"+opts.webPort,
    authenticatedProjectReadback:true,unauthenticatedRejected:true,actualWebProxyVerified:true,ownerBYOKRequested:opts.byok,ownerBYOKRouteVerified,approvedPreviewRequested:opts.approvedPreview,approvedPreviewRouteVerified,
    modelCallsQualified:0,nativeConnectorQualified:false,generatedAgentExecution:false,noPublicListener:true,verified:true}));
  if(opts.checkOnly)return;
  // Bounded foreground review; do not register an always-waking HTTP service or automation.
  const result=await Promise.race([stopped,sleep(600_000,"timeout",{ref:false}),waitExit(core).then(()=>"child"),waitExit(web).then(()=>"child")]);
  if(result==="child")throw Error("Review exited unexpectedly; inspect local trusted logs separately.");
}
try{await run();}catch{console.error("Private review failed or refused unsafe configuration. The launcher made no provider call.");process.exitCode=1;}
finally{await stopOwned();releaseLease();process.removeListener("SIGINT",requestStop);process.removeListener("SIGTERM",requestStop);}
