import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test} from 'node:test';
import {createFixtureAuthenticator} from '../src/auth.ts';
import {CoreStore} from '../src/store.ts';
import {createCoreServer} from '../src/server.ts';
import {OwnerModelHost,OWNER_MODEL_LIMITS} from '../src/owner-model.ts';
import type {Principal,Selection} from '../src/types.ts';

const syntheticKey='synthetic-test-key-not-a-real-secret';
const config={provider:'openrouter',model:'example/model',apiKey:syntheticKey,confirmCharges:true,confirmDataShare:true};
const owner:Principal={id:'owner',canCreateProject:true},outsider:Principal={id:'other',canCreateProject:true};
const fakeResult=(reply='Fixture response')=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:reply}}]}),{headers:{'content-type':'application/json'}});
const turn=(message='Hello Merlin',selection?:unknown)=>({message,selection});
const noFocus=()=>null,reauthorize=async()=>{};
const assertCode=(code:string)=>(error:unknown)=>!!error&&typeof error==='object'&&'code' in error&&error.code===code;

test('real HTTP entry point isolates project owner keys, sends bounded context, retains unselected conversation and suppresses secret exposure',async t=>{
  const auth=createFixtureAuthenticator([{id:'owner',token:'owner-token-secret',canCreateProject:true},{id:'viewer',token:'viewer-token-secret',canCreateProject:false},{id:'other',token:'other-token-secret',canCreateProject:true}]);
  const store=new CoreStore(':memory:'),p=store.createProject('Visual project','owner'),q=store.createProject('Separate project','owner'),r=store.createProject('Other owner','other');
  store.setMember(p.id,'owner','viewer','viewer');
  const selection:Selection={projectId:p.id,surfaceId:'preview',objectId:'button',surfaceRevision:0,properties:{label:'Learn about OpenChess',color:'#333'}};
  store.putSurface(p.id,{id:'preview',projectId:p.id,title:'Owned source',revision:0,kind:'preview',state:{selectableObjects:{button:selection.properties}},actions:[]});
  const requests:Record<string,unknown>[]=[];
  const injected:typeof fetch=async(url,init)=>{
    assert.equal(String(url),'https://openrouter.ai/api/v1/chat/completions');assert.equal(init?.method,'POST');assert.equal(init?.redirect,'error');
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer '+syntheticKey);
    const body=JSON.parse(String(init?.body));
    assert.equal(body.model,'example/model');assert.equal(body.max_completion_tokens,512);assert.deepEqual(body.provider,{data_collection:'deny',allow_fallbacks:false,require_parameters:true});
    assert(!JSON.stringify(body).includes(syntheticKey));assert(!('tools' in body));requests.push(body);
    return fakeResult('Response '+requests.length);
  };
  const core=createCoreServer({store,auth,ownerModel:{enabled:true,fetch:injected}});core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
  t.after(async()=>{await core.stop();store.close();});
  const address=core.server.address();assert(address&&typeof address==='object');const base='http://127.0.0.1:'+address.port;
  async function call(projectId:string,action:string,body?:unknown,token='owner-token-secret',origin?:string){
    const response=await fetch(base+'/api/projects/'+projectId+'/model/'+action,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',...(origin?{origin}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await response.json() as any;assert(!JSON.stringify(data).includes(syntheticKey));return {status:response.status,data};
  }
  assert.equal((await call(p.id,'status')).data.state,'disconnected');
  assert.equal((await call(p.id,'configure',config,'viewer-token-secret')).status,403);
  assert.equal((await call(r.id,'configure',config)).status,404);
  assert.equal((await call(p.id,'configure',config,'owner-token-secret','https://foreign.example')).status,403);
  assert.equal((await call(p.id,'configure',{...config,confirmCharges:false})).status,403);
  assert.equal((await call(p.id,'configure',{...config,url:'https://other.example'})).status,400);
  assert.equal((await call(p.id,'configure',{...config,model:'../../bad/path'})).status,400);
  const configured=await call(p.id,'configure',config);assert.equal(configured.status,200);assert.equal(configured.data.state,'configured');assert.equal(configured.data.source,'fixture');assert.equal(configured.data.verified,false);
  assert.equal(requests.length,0);assert.equal((await call(q.id,'status')).data.state,'disconnected');
  assert.equal((await call(p.id,'reply',{message:'Hello'},'viewer-token-secret')).status,403);
  assert.equal((await call(p.id,'reply',{message:syntheticKey})).status,400);
  assert.equal((await call(p.id,'reply',{message:'Fake selection',selection:{...selection,properties:{label:'fake'}}})).status,409);assert.equal(requests.length,0);
  const first=await call(p.id,'reply',{message:'Hello'});assert.equal(first.status,200);assert.equal(first.data.reply,'Response 1');assert.equal(first.data.remainingAttempts,19);assert.equal(first.data.source,'fixture');
  const selected=await call(p.id,'reply',{message:'What is this?',selection});assert.equal(selected.status,200);
  const messages=requests[1]!.messages as Record<string,string>[];
  assert(messages.at(-1)!.content!.includes('Learn about OpenChess'));assert(messages.some(m=>m.content==='Response 1'));
  const followup=await call(p.id,'reply',{message:'Tell me more'});assert.equal(followup.status,200);
  const later=requests[2]!.messages as Record<string,string>[];
  assert(later.some(m=>m.content==='Response 1'));assert(!later.some(m=>m.content?.includes('Learn about OpenChess')||m.content==='Response 2'));
  const state=await call(p.id,'status');assert.equal(state.data.state,'ready');assert.equal(state.data.verified,false);
  const stored=JSON.stringify(store.getView(p.id,'owner'));assert(!stored.includes(syntheticKey));assert(!stored.includes('Response 1'));assert(!stored.includes('What is this?'));
  assert.equal((await call(p.id,'disconnect',{})).data.state,'disconnected');assert.equal((await call(p.id,'reply',{message:'Again'})).status,409);assert.equal(requests.length,3);
});

test('fixed provider endpoints, Gemini roles/headers and OpenAI text-only request; no live traffic',async()=>{
  for(const provider of ['gemini','openai'] as const){
    let count=0;
    const host=new OwnerModelHost({fetch:async(url,init)=>{
      count++;const body=JSON.parse(String(init?.body)),headers=new Headers(init?.headers);
      if(provider==='gemini'){
        assert.equal(String(url),'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
        assert.equal(headers.get('x-goog-api-key'),syntheticKey);assert(!headers.has('authorization'));assert.equal(body.generationConfig.maxOutputTokens,512);
        assert.equal(body.contents.at(-1).role,'user');assert(!('tools' in body));assert(body.systemInstruction);
        return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{role:'model',parts:[{thought:true,text:'Hidden thoughts'},{text:'Gemini fixture'}]}}]}),{headers:{'content-type':'application/json'}});
      }
      assert.equal(String(url),'https://api.openai.com/v1/chat/completions');assert.equal(headers.get('authorization'),'Bearer '+syntheticKey);assert.equal(body.store,false);assert.equal(body.max_completion_tokens,512);assert(!('tools' in body));return fakeResult('OpenAI fixture');
    }});
    try{
      host.configure('p',owner,{...config,provider,model:provider==='gemini'?'gemini-2.5-flash':'gpt-4o-mini'});
      const answer=await host.reply('p',owner,turn(),noFocus,reauthorize);assert.equal(answer.reply,provider==='gemini'?'Gemini fixture':'OpenAI fixture');assert.equal(answer.source,'fixture');assert.equal(count,1);
    }finally{host.close();}
  }
});

test('provider errors expose no raw body, no retries, bounded attempts and expiry; other owner cannot borrow credentials',async()=>{
  let now=Date.now(),calls=0;const host=new OwnerModelHost({now:()=>now,fetch:async()=>{calls++;return new Response('error '+syntheticKey,{status:429});}});
  try{
    host.configure('p',owner,config);
    assert.equal(host.status('p',outsider).state,'disconnected');await assert.rejects(host.reply('p',outsider,turn(),noFocus,reauthorize),assertCode('model_disconnected'));
    for(let i=0;i<OWNER_MODEL_LIMITS.maxAttempts;i++)await assert.rejects(host.reply('p',owner,turn(),noFocus,reauthorize),e=>assertCode('model_quota')(e)&&!String(e).includes(syntheticKey));
    const exhausted=host.status('p',owner);assert('remainingAttempts' in exhausted);assert.equal(exhausted.remainingAttempts,0);assert.equal(calls,20);
    await assert.rejects(host.reply('p',owner,turn(),noFocus,reauthorize),assertCode('model_session_limit'));assert.equal(calls,20);
    now+=OWNER_MODEL_LIMITS.sessionMs;assert.equal(host.status('p',owner).state,'disconnected');
  }finally{host.close();}
});

test('single in-flight turn, scope revocation/cancellation discards output before delivery',async()=>{
  let release:(r:Response)=>void=()=>{},calls=0;
  const host=new OwnerModelHost({fetch:async()=>{calls++;return new Promise<Response>(resolve=>release=resolve);}});
  try{
    host.configure('p',owner,config);const pending=host.reply('p',owner,turn(),noFocus,reauthorize);const abort=assert.rejects(pending,assertCode('model_cancelled'));
    while(calls===0)await new Promise(resolve=>setTimeout(resolve,1));
    assert.equal(host.status('p',owner).state,'busy');
    await assert.rejects(host.reply('p',owner,turn('duplicate'),noFocus,reauthorize),assertCode('model_busy'));
    host.cancel('p',owner,{});release(fakeResult('Must not deliver'));await abort;
    assert.equal(host.status('p',owner).state,'configured');assert.equal(calls,1);
    let checks=0;const revoked=host.reply('p',owner,turn(),noFocus,async()=>{if(++checks>1)throw Error('Revoked');});const rejection=assert.rejects(revoked);while(calls===1)await new Promise(resolve=>setTimeout(resolve,1));release(fakeResult('Again must not deliver'));await rejection;assert.equal(calls,2);
    host.disconnect('p',owner,{});assert.equal(host.status('p',owner).state,'disconnected');
  }finally{host.close();}
});

test('malformed large or tool-call provider output is never accepted; assistant text cannot echo key',async()=>{
  const results=[new Response(JSON.stringify({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[{}]}}]}),{headers:{'content-type':'application/json'}}),
    new Response('x'.repeat(OWNER_MODEL_LIMITS.maxResponseBytes+1),{headers:{'content-type':'application/json'}}),fakeResult('Credential '+syntheticKey)];
  const host=new OwnerModelHost({fetch:async()=>results.shift()!});
  try{
    host.configure('p',owner,config);
    await assert.rejects(host.reply('p',owner,turn(),noFocus,reauthorize),assertCode('model_response'));
    await assert.rejects(host.reply('p',owner,turn(),noFocus,reauthorize),assertCode('model_response'));
    assert.equal((await host.reply('p',owner,turn(),noFocus,reauthorize)).reply,'Credential [redacted]');
  }finally{host.close();}
});

test('model selects only inert current-focus highlight, exact owner confirmation is one-use and revalidates scope',async()=>{
  const focus={kind:'private-project-focus',token:'a'.repeat(32),nonce:'b'.repeat(32),requestId:'focus-a',manifestSha:'c'.repeat(64),revision:3};
  const observed:Selection={projectId:'p',surfaceId:'site',objectId:'button',surfaceRevision:3,properties:{label:'OpenChess practice',x:12,y:30,width:180,height:44,visible:true,inViewport:true}};
  let current:Selection|null=observed,now=Date.now(),requests=0,proposeValue:unknown={reply:'I did it',action:'highlight-selection'};
  const verify=(raw:unknown)=>JSON.stringify(raw)===JSON.stringify(focus)?current:null;
  const host=new OwnerModelHost({now:()=>now,fetch:async(_url,init)=>{
    requests++;const body=JSON.parse(String(init?.body));const instruction=body.messages[0].content as string;
    assert(!JSON.stringify(body).includes(focus.token));
    assert(!('tools' in body));if(requests===1)assert(instruction.includes('highlight-selection'));
    return fakeResult(JSON.stringify(proposeValue));
  }});
  try{
    host.configure('p',owner,config);
    const first=await host.reply('p',owner,turn('Highlight this button',focus),verify,reauthorize);
    assert(first.proposal);assert.equal(first.proposal.kind,'highlight-selection');assert.equal(first.proposal.label,'OpenChess practice');assert(!first.reply.includes('I did it'));
    assert.equal(requests,1);
    await assert.rejects(host.confirmAction('p',owner,{proposalId:first.proposal.id,confirm:false},verify,reauthorize),assertCode('model_action_confirmation_required'));
    await assert.rejects(host.confirmAction('p',outsider,{proposalId:first.proposal.id,confirm:true},verify,reauthorize),assertCode('model_action_stale'));
    await assert.rejects(host.confirmAction('p',owner,{proposalId:first.proposal.id,confirm:true,action:'arbitrary'},verify,reauthorize),assertCode('unknown_field'));
    const receipt=await host.confirmAction('p',owner,{proposalId:first.proposal.id,confirm:true},verify,reauthorize);
    assert.equal(receipt.id,first.proposal.id);assert.equal(receipt.kind,'highlight-selection');assert.equal(receipt.focusRequestId,focus.requestId);assert.equal(receipt.label,'OpenChess practice');assert(!JSON.stringify(receipt).includes(focus.token));assert.equal(requests,1);
    await assert.rejects(host.confirmAction('p',owner,{proposalId:first.proposal.id,confirm:true},verify,reauthorize),assertCode('model_action_stale'));
    const second=await host.reply('p',owner,turn('Highlight again',focus),verify,reauthorize);assert(second.proposal);
    current={...observed,properties:{...observed.properties,x:200}};
    await assert.rejects(host.confirmAction('p',owner,{proposalId:second.proposal.id,confirm:true},verify,reauthorize),assertCode('model_focus_stale'));
    current=observed;
    const third=await host.reply('p',owner,turn('One more',focus),verify,reauthorize);assert(third.proposal);now=third.proposal.expiresAt+1;
    await assert.rejects(host.confirmAction('p',owner,{proposalId:third.proposal.id,confirm:true},verify,reauthorize),assertCode('model_action_stale'));
    // No arbitrary action arguments or selected-context-free proposals.
    proposeValue={reply:'Unsupported',action:'highlight-selection',selector:'#anything'};
    assert(!('proposal' in await host.reply('p',owner,turn('Highlight',focus),verify,reauthorize)));
    proposeValue={reply:'Unsupported',action:'navigate'};
    assert(!('proposal' in await host.reply('p',owner,turn('Navigate',focus),verify,reauthorize)));
    proposeValue={reply:'Retain text only',action:'highlight-selection'};
    assert(!('proposal' in await host.reply('p',owner,turn('Highlight'),verify,reauthorize)));
    assert.equal(requests,6);
  }finally{host.close();}
});
