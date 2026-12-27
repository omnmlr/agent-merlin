import {cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {qualifySeparatePublicBuilds, qualifyPublicSite, assertReviewedDigest} from './qualify-public-site.mjs';
// Fixed repository paths and an exclusively owned temporary directory. The
// public fixture build must NEVER replace the ordinary authenticated web dist.
const repo=fileURLToPath(new URL('../../../',import.meta.url));
const landing=join(repo,'apps','landing','dist');
const ordinaryWorkspace=join(repo,'apps','web','dist');

// Fail closed if the ordinary output was created, removed, overwritten or
// otherwise changed. Do not follow symbolic links or inspect any private data.
function outputDigest(root){
  if(!existsSync(root))return null;
  if(!lstatSync(root).isDirectory())throw new Error('Expected ordinary web output directory');
  const hash=createHash('sha256');
  const walk=(relative='')=>{
    for(const name of readdirSync(join(root,relative)).sort()){
      const path=join(relative,name),absolute=join(root,path),st=lstatSync(absolute);
      if(st.isDirectory()){hash.update(JSON.stringify(['dir',path])+'\n');walk(path);}
      else if(st.isFile())hash.update(JSON.stringify(['file',path,createHash('sha256').update(readFileSync(absolute)).digest('hex')])+'\n');
      else throw new Error('Unexpected nonregular ordinary web output entry');
    }
  };
  walk();return hash.digest('hex');
}
function npm(args,env={}){
  const processResult=spawnSync(process.platform==='win32'?'npm.cmd':'npm',args,{cwd:repo,stdio:'inherit',env:{...process.env,...env},shell:process.platform==='win32'});
  if(processResult.error)throw processResult.error;
  if(processResult.status!==0)throw new Error('Composite build subprocess failed (status '+String(processResult.status)+')');
}
const ordinaryBefore=outputDigest(ordinaryWorkspace);
const temporary=mkdtempSync(join(tmpdir(),'merlin-public-workspace-'));
const workspace=join(temporary,'workspace');
try{
  npm(['run','build','-w','@merlin/landing']);
  // Vite writes the forced public /workspace build only to this private
  // scratch path. The ordinary authenticated build is never an input or
  // destination, regardless of whether it already exists.
  npm(['run','build','-w','@merlin/web','--','--base=/workspace/','--outDir',workspace,'--emptyOutDir'],{VITE_MERLIN_PUBLIC_FIXTURE:'1'});
  for(const root of [landing,workspace]){
    const entry=join(root,'index.html');
    if(!existsSync(entry)||!lstatSync(entry).isFile())throw new Error('Expected static index.html was not generated');
  }
  const content=readFileSync(join(workspace,'index.html'),'utf8');
  if(!/\/workspace\/assets\//.test(content))throw new Error('Workspace build does not use the required /workspace/ asset base');
  const destination=join(landing,'workspace');
  if(existsSync(destination))throw new Error('Landing build already contains workspace output; expected clean output');
  const reviewed=qualifySeparatePublicBuilds(landing,workspace);
  cpSync(workspace,destination,{recursive:true,errorOnExist:true,dereference:false});
  const assembled=qualifyPublicSite(landing);
  assertReviewedDigest(assembled,reviewed.treeSha256);
  console.log('Public fixture inventory: '+assembled.files.length+' files; '+assembled.byteLength+' bytes; SHA-256 '+assembled.treeSha256);
  if(outputDigest(ordinaryWorkspace)!==ordinaryBefore)throw new Error('Composite site build changed the ordinary authenticated web output');
  console.log('Verified: ordinary web dist '+(ordinaryBefore===null?'remains absent':'is byte-identical')+' after public site build.');
  console.log('Static landing + browser-local workspace fixture ready for local verification:',landing);
}finally{
  rmSync(temporary,{recursive:true,force:true});
}
