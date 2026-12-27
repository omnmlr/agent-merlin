#!/usr/bin/env node
/**
 * Trusted, explicitly synthetic local fixture launcher.
 * No external providers, no hosting API, no live agents, no public listeners.
 * Runs only a previously reviewed Merlin release already built by the operator.
 */
import { spawn } from "node:child_process";
import { constants, openSync, closeSync, fstatSync, readFileSync, lstatSync, realpathSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
const root = realpathSync(fileURLToPath(new URL("../../",import.meta.url)));
const loopback = "127.0.0.1";
const children=[];
let stopRequested=false;
let notifyStop;
const stopped=new Promise(resolve=>{notifyStop=resolve;});
function requestStop(){stopRequested=true;notifyStop("signal");}
process.once("SIGINT",requestStop);process.once("SIGTERM",requestStop);
const waitExit=child=>new Promise(resolve=>child.exited?resolve():child.once("exit",()=>resolve()));
function privatePath(st,kind) {
  if((kind==="dir"? !st.isDirectory():!st.isFile())||st.isSymbolicLink()||
     (st.mode&0o077)!==0||(typeof process.getuid==="function"&&st.uid!==process.getuid()))throw Error("Private owned fixture state required.");
}
function parse(args){
  if(args[0]!=="--fixture-only"||args[1]!=="--state-dir"||!args[2]||!isAbsolute(args[2]))throw Error("Explicit fixture-only and absolute state directory required.");
  const opts={stateDir:resolve(args[2]),checkOnly:false,corePort:8787,webPort:4711};
  let i=3;
  if(args[i]==="--check-only"){opts.checkOnly=true;i++;}
  if(i<args.length){
    if(!opts.checkOnly||args.length!==i+4||args[i]!=="--core-port"||args[i+2]!=="--web-port")throw Error("Unsupported option.");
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
    if(st.size<32||st.size>256)throw Error("Invalid fixture bearer.");
    const token=readFileSync(fd,"utf8").trim();
    if(!/^[A-Za-z0-9_-]{32,128}$/.test(token))throw Error("Invalid fixture bearer.");
    return token;
  }finally{closeSync(fd);}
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
    if(cp.exited||stopRequested)throw Error("Fixture process exited before verification.");
    try{if(await check())return;}catch{/* transient local startup only */}
    await sleep(100);
  }
  throw Error("Fixture loopback startup timed out.");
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
async function run(){
  const opts=parse(process.argv.slice(2));
  process.umask(0o077);
  const token=readToken(opts.stateDir);
  const db=join(opts.stateDir,"fixture.sqlite");
  for(const path of [db,db+"-wal",db+"-shm"])verifyExistingDb(path);
  await available(opts.corePort);await available(opts.webPort);
  if(stopRequested)throw Error("Fixture was stopped.");
  // No inheritance of FLY_*, OPENAI_*, sponsor credentials, loader flags,
  // user profile, or the operator's personal Codex state.
  const base={PATH:process.env.PATH??"/usr/bin:/bin",HOME:opts.stateDir,LANG:"C.UTF-8",NODE_ENV:"production"};
  const auth={...base,MERLIN_AUTH_MODE:"local-fixture",MERLIN_MANAGED_AGENT_MODE:"disabled",MERLIN_OWNER_TOKEN:token,
    MERLIN_HOST:loopback,MERLIN_PORT:String(opts.corePort),MERLIN_DB_PATH:db,MERLIN_ALLOWED_ORIGINS:"http://127.0.0.1:"+opts.webPort};
  const core=child(root,["--experimental-strip-types","apps/server/src/index.ts"],auth);
  await waitFor(async()=>{
    const r=await request(opts.corePort,"/health");
    if(!r.ok)return false;
    const data=await r.json();
    return data.authMode==="local-fixture"&&data.fixture===true;
  },core);
  const noAuth=await request(opts.corePort,"/api/projects");
  if(noAuth.status!==401&&noAuth.status!==403)throw Error("Core did not reject unauthenticated access.");
  const seed=child(root,["scripts/seed-demo.mjs"],auth);
  const seedResult=await Promise.race([new Promise(resolve=>{seed.once("exit",resolve);seed.once("error",()=>resolve(-1));}),sleep(10_000,-1,{ref:false}),stopped.then(()=>-1)]);
  if(seedResult!==0)throw Error("Fixture seed failed.");
  const projects=await request(opts.corePort,"/api/projects",{headers:{Authorization:"Bearer "+token}});
  if(!projects.ok||!(await projects.json()).projects.some(p=>p.title==="Studio reservation — synthetic fixture"))throw Error("Fixture project read-back failed.");
  const web=child(join(root,"apps/web"),[join(root,"node_modules/vite/bin/vite.js"),"preview","--host",loopback,"--port",String(opts.webPort),"--strictPort"],base);
  await waitFor(async()=>{
    const r=await request(opts.webPort,"/");
    return r.ok&&/text\/html/i.test(r.headers.get("content-type")??"")&&(await r.text()).includes("<html");
  },web);
  console.log(JSON.stringify({mode:"synthetic-private-fixture",core:"http://127.0.0.1:"+opts.corePort,web:"http://127.0.0.1:"+opts.webPort,
    authenticatedProjectReadback:true,unauthenticatedRejected:true,liveProviders:0,generatedAgentExecution:false,noPublicListener:true,verified:true}));
  if(opts.checkOnly)return;
  // Bounded foreground review; do not register an always-waking HTTP service or automation.
  const result=await Promise.race([stopped,sleep(600_000,"timeout",{ref:false}),waitExit(core).then(()=>"child"),waitExit(web).then(()=>"child")]);
  if(result==="child")throw Error("Fixture exited unexpectedly; inspect local trusted logs separately.");
}
try{await run();}catch{console.error("Private fixture failed or refused unsafe configuration. No live provider was contacted by the launcher.");process.exitCode=1;}
finally{await stopOwned();process.removeListener("SIGINT",requestStop);process.removeListener("SIGTERM",requestStop);}
