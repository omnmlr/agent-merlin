import { isAbsolute, normalize } from 'node:path';
import { createHash } from 'node:crypto';
import type { AppServerTransport } from './rpc.ts';
import { asRecord } from './types.ts';

const limit=25,turnLimit=4,messageLimit=6,textLimit=700;
const idPattern=/^[A-Za-z0-9_-]{1,128}$/;
const threadStatus=['notLoaded','idle','systemError','active'] as const;
const turnStatus=['completed','interrupted','failed','inProgress'] as const;
type ThreadStatus=typeof threadStatus[number];
type TurnStatus=typeof turnStatus[number];
export type ContextThread={id:string;name:string|null;status:ThreadStatus;updatedAt:number};
export type TaskContext={schema:'merlin-local-codex-context/v1';source:'owner-selected-local-codex';projectLabel:string;thread:ContextThread;turns:{id:string;status:TurnStatus}[];messages:{role:'user'|'assistant';text:string}[];reviewBeforeSharing:true;readOnly:true;mayBePartial:true};
const text=(v:unknown):v is string=>typeof v==='string';
const safeId=(v:unknown):v is string=>text(v)&&idPattern.test(v);
function scrub(value:string,max=textLimit):string{
  // A best-effort safety net, not a secret scanner. The owner must still
  // inspect the local output before optionally sharing it with Merlin.
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,'Bearer [redacted]')
    .replace(/\b(?:sk-(?:proj-|svcacct-|or-v1-)?[A-Za-z0-9_-]{15,}|gh[pousr]_[A-Za-z0-9_]{15,}|github_pat_[A-Za-z0-9_]{15,}|AIza[A-Za-z0-9_-]{25,}|xox[baprs]-[A-Za-z0-9_-]{12,})\b/g,'[redacted]')
    .replace(/\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,'[redacted]')
    .replace(/\b((?:[A-Z][A-Z0-9_]*_)?(?:API_KEY|ACCESS_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|PASSWORD))\s*=\s*[^\s]+/gi,'$1=[redacted]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').trim().slice(0,max);
}
function parseThread(raw:unknown,root:string):ContextThread {
  const r=asRecord(raw),s=asRecord(r?.status);
  if(!r||!safeId(r.id)||typeof r.cwd!=='string'||!isAbsolute(r.cwd)||normalize(r.cwd)!==root||
     r.ephemeral!==false||!s||!threadStatus.includes(s.type as ThreadStatus)||typeof r.updatedAt!=='number'||!Number.isSafeInteger(r.updatedAt)||r.updatedAt<0)
    throw Error('The thread is not verified for the selected exact project.');
  const name=typeof r.name==='string'?scrub(r.name,100):null;
  return {id:r.id,name,status:s.type as ThreadStatus,updatedAt:r.updatedAt};
}
/** A read-only client for the current user's local, already authorized Codex
 * runtime. It never calls thread/start, resume, turn/start, steer, approvals,
 * account/login, refresh, raw session files, cloud APIs or remote endpoints.
 * Pass only a trusted local app-server for which currentAccountOnly/cwd/
 * useStateDbOnly schema support was confirmed. */
export class LocalCodexContextReader {
  readonly #rpc:AppServerTransport;
  readonly #root:string;
  readonly #projectLabel:string;
  #initialized=false;
  #closed=false;
  #accountStamp:string|undefined;
  #accountChanged=false;
  constructor(rpc:AppServerTransport,config:{projectRoot:string;projectLabel:string;confirmProject:true;verifiedScopedSchema:true}){
    if(config.confirmProject!==true||config.verifiedScopedSchema!==true||!isAbsolute(config.projectRoot)||normalize(config.projectRoot)!==config.projectRoot||!config.projectLabel.trim()||config.projectLabel.length>100)
      throw Error('Choose one explicit canonical project directory and confirm the supported scoped interface.');
    this.#rpc=rpc;this.#root=config.projectRoot;this.#projectLabel=scrub(config.projectLabel,100);
    // No handler for notifications, raw agent output or approvals.
    rpc.onNotification=n=>{if(this.#accountStamp!==undefined&&(n.method==='account/updated'||n.method==='account/login/completed'))this.#accountChanged=true;};
    rpc.onRequest=r=>rpc.reject(r.id,-32601,'Read-only context client does not handle server requests.');
  }
  async initialize(){
    if(this.#closed||this.#initialized)throw Error('Context connection is not available.');
    const handshake=asRecord(await this.#rpc.request('initialize',{clientInfo:{name:'agent-merlin-context',title:'Merlin Local Context',version:'0.1.0'},capabilities:{experimentalApi:false,requestAttestation:false,optOutNotificationMethods:['item/reasoning/textDelta','item/reasoning/summaryTextDelta','item/reasoning/summaryPartAdded','rawResponseItem/completed']}}));
    if(!handshake||typeof handshake.userAgent!=='string')throw Error('Unrecognized local app-server.');
    this.#rpc.notify('initialized');
    await this.#checkAccount();
    this.#initialized=true;
  }
  async #checkAccount(){
    const result=asRecord(await this.#rpc.request('account/read',{refreshToken:false})),account=asRecord(result?.account);
    // Local history filter is specifically the current ChatGPT account. Do
    // not export identity/email or silently fall back to other local accounts.
    if(this.#accountChanged||account?.type!=='chatgpt'||typeof account.email!=='string'||!account.email)throw Error('Sign in to the intended local Codex ChatGPT account using its official sign-in first.');
    const stamp=createHash('sha256').update(JSON.stringify([account.email,account.workspaceName??null])).digest('hex');
    if(this.#accountStamp!==undefined&&stamp!==this.#accountStamp)throw Error('The local Codex account changed; restart this read-only selection.');
    this.#accountStamp=stamp;
  }
  #assertOpen(){if(!this.#initialized||this.#closed)throw Error('Read-only context reader is not initialized.');}
  async list(){
    this.#assertOpen();
    await this.#checkAccount();
    const result=asRecord(await this.#rpc.request('thread/list',{cwd:this.#root,currentAccountOnly:true,useStateDbOnly:true,limit,sourceKinds:['cli','vscode','appServer','exec'],archived:false,sortKey:'updated_at',sortDirection:'desc'}));
    if(!result||!Array.isArray(result.data)||result.data.length>limit)throw Error('Unrecognized scoped thread listing.');
    const threads=result.data.map(r=>parseThread(r,this.#root));
    if(new Set(threads.map(r=>r.id)).size!==threads.length)throw Error('Ambiguous local thread identity.');
    await this.#checkAccount();
    return {threads,hasMore:typeof result.nextCursor==='string'&&result.nextCursor.length>0};
  }
  async #admit(id:string){
    if(!safeId(id))throw Error('Choose the exact thread ID from the project list.');
    if(!(await this.list()).threads.some(thread=>thread.id===id))throw Error('Thread not present in the selected project/account page.');
    const read=asRecord(await this.#rpc.request('thread/read',{threadId:id,includeTurns:false}));
    const thread=parseThread(read?.thread,this.#root);
    if(thread.id!==id)throw Error('Unexpected local thread identity.');
    return thread;
  }
  async snapshot(id:string,options:{includeVisibleMessages:boolean;confirmThread:true}):Promise<TaskContext>{
    this.#assertOpen();
    if(options.confirmThread!==true)throw Error('Confirm the exact local thread before reading it.');
    await this.#admit(id);
    const turns=asRecord(await this.#rpc.request('thread/turns/list',{threadId:id,limit:turnLimit,sortDirection:'desc',itemsView:options.includeVisibleMessages?'summary':'notLoaded'}));
    if(!turns||!Array.isArray(turns.data)||turns.data.length>turnLimit)throw Error('Unrecognized bounded turn list.');
    const safeTurns:TaskContext['turns']=[],messages:TaskContext['messages']=[];
    for(const entry of [...turns.data].reverse()){
      const t=asRecord(entry);
      if(!t||!safeId(t.id)||!turnStatus.includes(t.status as TurnStatus)||safeTurns.some(previous=>previous.id===t.id))throw Error('Malformed local turn data.');
      safeTurns.push({id:t.id,status:t.status as TurnStatus});
      if(!options.includeVisibleMessages)continue;
      if(!Array.isArray(t.items)||t.items.length>128)throw Error('Unrecognized bounded visible turn summary.');
      // Only normal user text and final agent messages. Never return raw
      // reasoning, tool arguments/results, commands, file diffs, paths,
      // attachments, private annotations or hidden/moderated text.
      for(const value of t.items){
        const item=asRecord(value);
        if(item?.type==='userMessage'&&Array.isArray(item.content)&&item.content.length<=16){
          const parts=item.content.map(asRecord).filter((part):part is NonNullable<typeof part>=>part!==null&&part.type==='text'&&typeof part.text==='string').map(part=>part.text as string);
          const value=scrub(parts.join('\n'));if(value)messages.push({role:'user',text:value});
        }else if(item?.type==='agentMessage'&&item.phase==='final_answer'&&typeof item.text==='string'&&
          (item.moderation==null||asRecord(item.moderation)?.moderated===false)){
          const value=scrub(item.text);if(value)messages.push({role:'assistant',text:value});
        }
      }
    }
    // Re-check current account and exact selected thread membership before
    // returning even the reduced snapshot. No automatic upload happens.
    const thread=await this.#admit(id);
    const context:TaskContext={schema:'merlin-local-codex-context/v1',source:'owner-selected-local-codex',projectLabel:this.#projectLabel,thread,turns:safeTurns,messages:messages.slice(-messageLimit),reviewBeforeSharing:true,readOnly:true,mayBePartial:true};
    // Fit inside Merlin's ordinary user message allowance after reviewing.
    while(context.messages.length&&Buffer.byteLength(JSON.stringify(context),'utf8')>6000)context.messages.shift();
    return context;
  }
  async close(){if(this.#closed)return;this.#closed=true;this.#accountStamp=undefined;await this.#rpc.close();}
}
