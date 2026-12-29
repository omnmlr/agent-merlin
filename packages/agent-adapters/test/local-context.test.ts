import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppServerTransport,WireNotification,WireRequest } from '../src/rpc.ts';
import type { JsonRecord,RpcId } from '../src/types.ts';
import { LocalCodexContextReader } from '../src/local-context.ts';
const root='/owned/project',threadId='selected-thread',other='other-thread';
function thread(id=threadId,cwd=root){return {id,cwd,ephemeral:false,status:{type:'active',activeFlags:[]},updatedAt:123,name:'Task title',preview:'Raw task preview must be omitted',path:'/private/session/path'};}
const account={account:{type:'chatgpt',email:'synthetic@example.invalid',workspaceName:'Test account',planType:'plus'},requiresOpenaiAuth:true};
class Transport implements AppServerTransport{
  onNotification?: (n:WireNotification)=>void;onRequest?: (r:WireRequest)=>void;onDisconnect?:()=>void;
  trace:{method:string;params:JsonRecord}[]=[];closed=false;
  listing:unknown={data:[thread()],nextCursor:'hidden-cursor'};
  read:unknown={thread:thread()};
  turns:unknown={data:[{id:'turn-1',status:'completed',items:[
    {type:'userMessage',content:[{type:'text',text:'Review this layout. API_KEY=synthetic-secret-token'},{type:'localImage',path:'/private/image'}]},
    {type:'reasoning',content:['hidden reasoning'],summary:['hidden summary']},
    {type:'commandExecution',command:'secret command',aggregatedOutput:'hidden command output'},
    {type:'mcpToolCall',arguments:{private:'tool argument'}},
    {type:'agentMessage',phase:'final_answer',text:'Visible result'},
    {type:'agentMessage',phase:'final_answer',text:'Blocked message',moderation:{moderated:true,display:{mode:'block'}}},
    {type:'agentMessage',phase:'commentary',text:'Commentary excluded'},
  ]}]};
  accountResult:unknown=account;
  async request(method:string,params:JsonRecord){this.trace.push({method,params});switch(method){
    case 'initialize':return {userAgent:'codex-fixture/0.172'};
    case 'account/read':return this.accountResult;
    case 'thread/list':return this.listing;
    case 'thread/read':return this.read;
    case 'thread/turns/list':return this.turns;
    default:throw Error('Unexpected write or unscoped method '+method);
  }}
  notify(method:string,params:JsonRecord={}){this.trace.push({method,params});}
  respond(_id:RpcId,_result:JsonRecord){throw Error('Context client must never grant a request.');}
  reject(_id:RpcId,_code:number,_message:string){}
  async close(){this.closed=true;}
}
const create=(rpc:Transport)=>new LocalCodexContextReader(rpc,{projectRoot:root,projectLabel:'project',confirmProject:true,verifiedScopedSchema:true});
test('scoped account-only listing and exact selected-context projection; no write or inference methods',async()=>{
  const rpc=new Transport(),reader=create(rpc);await reader.initialize();
  const listing=await reader.list();assert.deepEqual(listing,{threads:[{id:threadId,name:'Task title',status:'active',updatedAt:123}],hasMore:true});
  const snap=await reader.snapshot(threadId,{confirmThread:true,includeVisibleMessages:true});
  assert.equal(snap.source,'owner-selected-local-codex');assert.equal(snap.readOnly,true);assert.equal(snap.reviewBeforeSharing,true);assert.equal(snap.mayBePartial,true);
  assert.deepEqual(snap.messages,[{role:'user',text:'Review this layout. API_KEY=[redacted]'},{role:'assistant',text:'Visible result'}]);
  const publicData=JSON.stringify(snap);
  for(const raw of [root,'synthetic@example.invalid','hidden reasoning','hidden command output','secret command','tool argument','synthetic-secret-token','private/session','private/image','Blocked message','Commentary excluded','hidden-cursor','Raw task preview'])assert(!publicData.includes(raw),raw);
  for(const operation of rpc.trace){
    assert(['initialize','initialized','account/read','thread/list','thread/read','thread/turns/list'].includes(operation.method));
    if(operation.method==='account/read')assert.deepEqual(operation.params,{refreshToken:false});
    if(operation.method==='thread/list'){assert.equal(operation.params.cwd,root);assert.equal(operation.params.currentAccountOnly,true);assert.equal(operation.params.useStateDbOnly,true);assert.equal(operation.params.limit,25);}
    if(operation.method==='thread/read')assert.deepEqual(operation.params,{threadId,includeTurns:false});
    if(operation.method==='thread/turns/list')assert.deepEqual(operation.params,{threadId,limit:4,sortDirection:'desc',itemsView:'summary'});
  }
  await reader.close();assert(rpc.closed);
});
test('no visible text by default and no reads of unlisted IDs or other projects',async()=>{
  const rpc=new Transport(),r=create(rpc);await r.initialize();
  assert.deepEqual((await r.snapshot(threadId,{confirmThread:true,includeVisibleMessages:false})).messages,[]);
  assert.equal(rpc.trace.find(a=>a.method==='thread/turns/list')?.params.itemsView,'notLoaded');
  await assert.rejects(r.snapshot(other,{confirmThread:true,includeVisibleMessages:true}),/not present/);
  assert(!rpc.trace.some(a=>a.params.threadId===other));
  rpc.read={thread:thread(threadId,'/different/project')};
  await assert.rejects(r.snapshot(threadId,{confirmThread:true,includeVisibleMessages:true}),/not verified/);
  rpc.listing={data:[thread(other,'/different/project')]};
  await assert.rejects(r.list(),/not verified/);await r.close();
});
test('missing consent, wrong account and observed account change fail closed before history projection',async()=>{
  const rpc=new Transport();
  assert.throws(()=>new LocalCodexContextReader(rpc,{projectRoot:root,projectLabel:'project',confirmProject:false as true,verifiedScopedSchema:true}));
  const r=create(rpc);rpc.accountResult={account:{type:'apiKey'}};await assert.rejects(r.initialize(),/Sign in/);
  assert(!rpc.trace.some(t=>t.method==='thread/list'));await r.close();
  const rpc2=new Transport(),r2=create(rpc2);await r2.initialize();
  rpc2.accountResult={account:{...account.account,email:'another@example.invalid'}};
  await assert.rejects(r2.list(),/account changed/);assert(!rpc2.trace.some(t=>t.method==='thread/list'));await r2.close();
  const rpc3=new Transport(),r3=create(rpc3);await r3.initialize();
  rpc3.onNotification?.({method:'account/updated',params:{}});
  await assert.rejects(r3.list(),/Sign in|account changed/);await r3.close();
});
test('no wide context dump; malformed data cannot export',async()=>{
  const rpc=new Transport(),r=create(rpc);await r.initialize();
  rpc.turns={data:[{id:'turn-1',status:'completed',items:Array.from({length:130},()=>({type:'agentMessage',phase:'final_answer',text:'private'}))}]};
  await assert.rejects(r.snapshot(threadId,{confirmThread:true,includeVisibleMessages:true}),/bounded visible/);
  rpc.turns={data:Array.from({length:4},(_,i)=>({id:'t-'+i,status:'completed',items:Array.from({length:10},()=>({type:'agentMessage',phase:'final_answer',text:'a'.repeat(2000)}))}))};
  const snap=await r.snapshot(threadId,{confirmThread:true,includeVisibleMessages:true});assert(snap.messages.length<=6);assert(Buffer.byteLength(JSON.stringify(snap))<=6000);assert(snap.messages.every(m=>m.text.length<=700));
  await r.close();
});
