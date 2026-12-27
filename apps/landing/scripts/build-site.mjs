import {cpSync, existsSync, lstatSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
// Fixed paths in this repository. No user-selected directories, provider calls
// or secrets; the workspace build is deliberately forced to public fixture.
const repo=fileURLToPath(new URL('../../../',import.meta.url));
const landing=join(repo,'apps','landing','dist'),workspace=join(repo,'apps','web','dist');
function npm(args,env={}){
  const processResult=spawnSync(process.platform==='win32'?'npm.cmd':'npm',args,{cwd:repo,stdio:'inherit',env:{...process.env,...env},shell:process.platform==='win32'});
  if(processResult.error)throw processResult.error;
  if(processResult.status!==0)process.exit(processResult.status??1);
}
npm(['run','build','-w','@merlin/landing']);
npm(['run','build','-w','@merlin/web','--','--base=/workspace/'],{VITE_MERLIN_PUBLIC_FIXTURE:'1'});
for(const root of [landing,workspace]){
  const entry=join(root,'index.html');
  if(!existsSync(entry)||!lstatSync(entry).isFile())throw new Error('Expected static index.html was not generated');
}
const content=readFileSync(join(workspace,'index.html'),'utf8');
if(!/\/workspace\/assets\//.test(content))throw new Error('Workspace build does not use the required /workspace/ asset base');
const destination=join(landing,'workspace');
if(existsSync(destination))throw new Error('Landing build already contains workspace output; expected clean output');
cpSync(workspace,destination,{recursive:true,errorOnExist:true,dereference:false});
console.log('Static landing + browser-local workspace fixture ready for local verification:',landing);
