// Only this public repository can be retrieved. Never send user prompts or credentials to GitHub.
import {readFileSync} from 'node:fs';
const REPO='omnmlr/open-chess';
const COMMIT_URL='https://api.github.com/repos/omnmlr/open-chess/commits/main';
const README_URL=sha=>'https://raw.githubusercontent.com/omnmlr/open-chess/'+sha+'/README.md';
const SHA=/^[a-f0-9]{40}$/;
const MAX_README=10000;
let snapshot;
try{snapshot=JSON.parse(readFileSync(new URL('./openchess-source.json',import.meta.url),'utf8'));}catch{}
const valid=value=>value?.repository===REPO&&typeof value.commit==='string'&&SHA.test(value.commit)&&typeof value.readme==='string'&&value.readme.trim().length>0&&value.readme.length<=MAX_README;
export function requestsOpenChess(text){
  if(typeof text!=='string')return false;
  const t=text.toLowerCase().replace(/[^a-z0-9' -]/g,' ').replace(/\s+/g,' ').trim().replace(/\bopen[ -]chest\b/g,'open chess');
  if(/\b(?:don't|do not|never|without|how (?:do|can|would) (?:i|you))\b/.test(t))return false;
  // The spoken proper name is often transcribed as two words. Require an explicit action;
  // "What is Open Chess?" is not a command to open it.
  return /\bopen[ -]?chess\b/.test(t)&&/\b(?:pull up|bring up|show(?: me)?|open|load|fetch|display|inspect|read|access)\b.*\bopen[ -]?chess\b/.test(t)
    || /^(?:please )?open chess$/.test(t);
}
async function boundedText(response,max){
  if(!response.ok||!response.body)throw Error('Public repository unavailable');
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,out='';
  try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;
    if(bytes>max){out+=decoder.decode(value.subarray(0,Math.max(0,max-(bytes-value.byteLength))),{stream:true});break;}
    out+=decoder.decode(value,{stream:true});}out+=decoder.decode();return out;
  }finally{try{await reader.cancel();}catch{}}
}
export function createOpenChessReader({request=fetch,snapshotSource=snapshot,now=Date.now}={}){
  let cached=null,inflight=null;
  return async function readOpenChess(){
    if(cached&&now()-cached.at<5*60_000)return cached.action;
    if(inflight)return inflight;
    inflight=(async()=>{
      let result;
      try{
        const signal=AbortSignal.timeout(5500);
        const options={signal,redirect:'error',headers:{'User-Agent':'Merlin-Public-OpenChess-Reader','Accept':'application/json'}};
        const commit=JSON.parse(await boundedText(await request(COMMIT_URL,options),160000)).sha;
        if(typeof commit!=='string'||!SHA.test(commit))throw Error('Invalid public commit');
        const readme=(await boundedText(await request(README_URL(commit),{...options,headers:{'User-Agent':'Merlin-Public-OpenChess-Reader','Accept':'text/plain'}}),40000)).slice(0,MAX_README);
        const live={repository:REPO,commit,readme};
        if(!valid(live))throw Error('Invalid public source');
        result={kind:'open-public-repository',...live,freshness:'live'};
      }catch{
        if(!valid(snapshotSource))throw Error('The public repository could not be opened');
        result={kind:'open-public-repository',...snapshotSource,freshness:'snapshot'};
      }
      cached={at:now(),action:result};return result;
    })().finally(()=>{inflight=null;});
    return inflight;
  };
}
export function openChessReply(action){
  return action.freshness==='live'
    ?'I opened OpenChess from its public GitHub repository. The current README and live website are on your canvas.'
    :'I opened the saved, commit-pinned OpenChess repository README and its live website on your canvas. GitHub did not respond to the live source lookup.';
}
