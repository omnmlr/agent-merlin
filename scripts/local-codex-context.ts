import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioAppServer } from '../packages/agent-adapters/src/rpc.ts';
import { LocalCodexContextReader } from '../packages/agent-adapters/src/local-context.ts';

const usage='Usage: node --experimental-strip-types scripts/local-codex-context.ts --project <absolute local project directory> --confirm-project [--codex-bin <trusted absolute executable>] [--thread <exact listed ID> --confirm-thread [--include-visible-text]]';
type Options={project:string;thread?:string;include:boolean;binary?:string};
function args(values:string[]):Options {
  let project='',thread:string|undefined,binary:string|undefined,confirmed=false,threadConfirmed=false,include=false;
  const seen=new Set<string>();
  for(let i=0;i<values.length;i++){
    const flag=values[i]!;
    if(seen.has(flag))throw Error(usage);seen.add(flag);
    switch(flag){
      case '--project':project=values[++i]??'';break;
      case '--codex-bin':binary=values[++i];if(!binary||!isAbsolute(binary))throw Error(usage);break;
      case '--thread':thread=values[++i];if(!thread)throw Error(usage);break;
      case '--confirm-project':confirmed=true;break;
      case '--confirm-thread':threadConfirmed=true;break;
      case '--include-visible-text':include=true;break;
      default:throw Error(usage);
    }
  }
  if(!confirmed||!isAbsolute(project)||!!thread!==threadConfirmed||include&&!thread)throw Error(usage);
  return {project,thread,include,binary};
}
/** Generate schemas with the exact installed Codex CLI that this helper
 * launches. Older builds lacking the current-account/cwd/state-db filter
 * must fail closed instead of seeing another local account's history. */
function checkSchema(binary:string,env:NodeJS.ProcessEnv,cwd:string) {
  const dir=mkdtempSync(join(tmpdir(),'merlin-codex-schema-'));
  try{
    execFileSync(binary,['app-server','generate-json-schema','--out',dir],{cwd,env,timeout:20_000,stdio:'ignore'});
    const meta=JSON.parse(readFileSync(join(dir,'v2','ThreadListParams.json'),'utf8')) as {properties?:Record<string,unknown>};
    const turns=JSON.parse(readFileSync(join(dir,'v2','ThreadTurnsListParams.json'),'utf8')) as {properties?:Record<string,unknown>};
    if(!['cwd','currentAccountOnly','useStateDbOnly','limit'].every(k=>Object.hasOwn(meta.properties??{},k))||!['threadId','limit','itemsView'].every(k=>Object.hasOwn(turns.properties??{},k)))throw Error();
  }catch{throw Error('Installed Codex does not verify the required scoped history schema. Update using its official installer; no history read was attempted.');}
  finally{rmSync(dir,{recursive:true,force:true});}
}
async function main(){
  const options=args(process.argv.slice(2));let project:string;try{project=realpathSync(options.project);}catch{throw Error('The selected local project directory does not exist or is inaccessible.');}
  const home=homedir(),codexHome=process.env.CODEX_HOME??join(home,'.codex'),fromCodex=relative(codexHome,project);
  if(!statSync(project).isDirectory()||project===parse(project).root||project===home||fromCodex===''||(!fromCodex.startsWith('..'+sep)&&fromCodex!=='..'&&!isAbsolute(fromCodex)))throw Error('Select a single project directory, not a drive, home or credential location.');
  const binary=options.binary?realpathSync(options.binary):process.platform==='win32'?'codex.exe':'codex';
  if(options.binary&&(!statSync(binary).isFile()||!/^codex(?:\.exe)?$/i.test(basename(binary))))throw Error('Select the trusted native Codex executable, not another program.');
  // Run the official installed CLI from Merlin's trusted checkout, not from
  // the selected project's files. Only explicit local history operations.
  const cwd=dirname(dirname(fileURLToPath(import.meta.url)));
  const env:NodeJS.ProcessEnv={};
  // Retain only launch/platform and Codex-home location variables. The
  // installed CLI, not Merlin, authenticates the user's already signed-in
  // account by its official mechanism. Never read/export account files.
  for(const key of ['PATH','Path','PATHEXT','SystemRoot','SYSTEMROOT','WINDIR','HOME','USERPROFILE','HOMEDRIVE','HOMEPATH','APPDATA','LOCALAPPDATA','CODEX_HOME','TEMP','TMP','TMPDIR','LANG','LC_ALL','TERM','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_RUNTIME_DIR']){
    if(process.env[key]!==undefined)env[key]=process.env[key];
  }
  checkSchema(binary,env,cwd);
  const rpc=new StdioAppServer(binary,['app-server','--listen','stdio://'],{cwd,env,timeoutMs:12_000});
  const reader=new LocalCodexContextReader(rpc,{projectRoot:project,projectLabel:basename(project),confirmProject:true,verifiedScopedSchema:true});
  try{
    await reader.initialize();
    const result=options.thread?await reader.snapshot(options.thread,{confirmThread:true,includeVisibleMessages:options.include}):await reader.list();
    // Terminal output only. The owner explicitly reviews it before choosing
    // whether to paste any part into a private Merlin conversation.
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  }finally{await reader.close();}
}
void main().catch(error=>{process.stderr.write((error instanceof Error?error.message:'Local Codex context is unavailable.')+'\n');process.exitCode=1;});
