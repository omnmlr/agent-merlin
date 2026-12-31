import assert from 'node:assert/strict';
import {test} from 'node:test';
import {LocalCpuModel,LOCAL_CPU_LIMITS,LOCAL_CPU_MODEL} from '../src/local-cpu-model.ts';
import {OwnerModelHost} from '../src/owner-model.ts';
import type {Principal,Selection} from '../src/types.ts';

const owner:Principal={id:'owner',canCreateProject:true},other:Principal={id:'other',canCreateProject:true};
const config={provider:'local-cpu',model:LOCAL_CPU_MODEL,confirmLocalCompute:true};
const noFocus=()=>null,reauthorize=async()=>{};
const code=(expected:string)=>(error:unknown)=>!!error&&typeof error==='object'&&'code' in error&&error.code===expected;
const messages=[{role:'system' as const,content:'System instruction'},{role:'user' as const,content:'Hello'}];
const response=(reply='Example answer',overrides:Record<string,unknown>={})=>new Response(JSON.stringify({
  model:LOCAL_CPU_MODEL,choices:[{finish_reason:'stop',message:{role:'assistant',content:reply}}],...overrides
}),{headers:{'content-type':'application/json'}});

test('local CPU requires operator opt-in and user consent; no key, custom model or endpoint',async()=>{
  const disabled=new OwnerModelHost();
  try{assert.throws(()=>disabled.configure('p',owner,config),code('model_local_unavailable'));}finally{disabled.close();}
  let calls=0;
  const host=new OwnerModelHost({localCpu:true,allowByok:false,localFetch:async(url,init)=>{
    calls++;assert.equal(String(url),'http://127.0.0.1:18081/v1/chat/completions');
    assert.equal(init?.redirect,'error');assert.equal(init?.method,'POST');assert.equal(init?.cache,'no-store');
    const headers=new Headers(init?.headers);assert(!headers.has('authorization'));assert(!headers.has('x-goog-api-key'));
    const body=JSON.parse(String(init?.body));assert.equal(body.model,LOCAL_CPU_MODEL);assert.equal(body.max_tokens,128);
    assert(!('tools'in body));assert(!('apiKey'in body));assert(body.messages.at(-1).content==='Hello');
    return response();
  }});
  try{
    const status=host.status('p',owner);
    assert.equal(status.localAvailable,true);assert.equal(status.byokAvailable,false);assert.equal(status.source,'fixture');
    assert.throws(()=>host.configure('p',owner,{...config,confirmLocalCompute:false}),code('model_consent_required'));
    assert.throws(()=>host.configure('p',owner,{...config,model:'arbitrary-model'}),code('model_invalid'));
    assert.throws(()=>host.configure('p',owner,{...config,url:'https://example.com'}));
    assert.throws(()=>host.configure('p',owner,{...config,apiKey:'not-accepted'}));
    assert.throws(()=>host.configure('p',owner,{provider:'openai',model:'gpt-example',confirmCharges:true,confirmDataShare:true,apiKey:'not-a-real-secret'}),code('model_unavailable'));
    host.configure('p',owner,config);
    await assert.rejects(host.reply('p',other,{message:'Hello'},noFocus,reauthorize),code('model_disconnected'));
    const reply=await host.reply('p',owner,{message:'Hello'},noFocus,reauthorize);
    assert.equal(reply.reply,'Example answer');assert.equal(reply.source,'fixture');assert.equal(reply.provider,'local-cpu');
    assert.equal(host.status('p',owner).verified,false);assert.equal(calls,1);
  }finally{host.close();}
});

test('global host budget survives owner and project reconnections; concurrent requests reject',async()=>{
  let unblock:()=>void=()=>{};
  let calls=0;
  const host=new OwnerModelHost({localCpu:true,allowByok:false,localFetch:async()=>{
    calls++;if(calls===1)await new Promise<void>(resolve=>{unblock=resolve;});
    return response();
  }});
  try{
    host.configure('p',owner,config);host.configure('q',other,config);
    const first=host.reply('p',owner,{message:'Hello'},noFocus,reauthorize);
    while(!calls)await new Promise<void>(resolve=>setImmediate(resolve));
    await assert.rejects(host.reply('q',other,{message:'Hello'},noFocus,reauthorize),code('model_busy'));
    unblock();await first;
    for(let i=1;i<LOCAL_CPU_LIMITS.attempts;i++){
      host.disconnect('p',owner,{});host.configure('p',owner,config);
      await host.reply('p',owner,{message:'Hello'},noFocus,reauthorize);
    }
    assert.equal(calls,12);const exhausted=host.status('q',other);assert.ok('remainingAttempts' in exhausted);assert.equal(exhausted.remainingAttempts,0);
    await assert.rejects(host.reply('q',other,{message:'Hello'},noFocus,reauthorize),code('model_local_limit'));
    host.disconnect('p',owner,{});
    assert.throws(()=>host.configure('p',owner,config),code('model_local_limit'));
  }finally{unblock();host.close();}
});

test('local response validates body, model identity, text only and bounds; no fallback or retry',async()=>{
  const outcomes=[
    response('unused',{model:'wrong-model'}),
    response('unused',{choices:[{finish_reason:'stop',message:{role:'assistant',content:'unsafe',tool_calls:[{}]}}]}),
    new Response('x'.repeat(LOCAL_CPU_LIMITS.maxResponseBytes+1),{headers:{'content-type':'application/json'}}),
    new Response('not json',{status:503}),
    response('partial',{choices:[{finish_reason:'length',message:{role:'assistant',content:'partial'}}]}),
  ];
  let calls=0;const model=new LocalCpuModel({fetch:async()=>outcomes[calls++]!});
  const signal=new AbortController().signal;
  await assert.rejects(model.complete([{role:'system',content:'x'.repeat(LOCAL_CPU_LIMITS.maxInputBytes)},{role:'user',content:'Hi'}],signal),code('model_context_large'));
  assert.equal(calls,0);
  for(const err of ['model_response','model_response','model_response','model_local_unavailable'])
    await assert.rejects(model.complete(messages,signal),code(err));
  assert.deepEqual(await model.complete(messages,signal),{reply:'partial',partial:true});
  assert.equal(calls,5);assert.equal(model.remainingAttempts,7);
});

test('cancelled local request fails and consumes its reserved attempt without marking ready',async()=>{
  let calls=0;const host=new OwnerModelHost({localCpu:true,allowByok:false,localFetch:async(_url,init)=>{
    calls++;const signal=init?.signal!;
    await new Promise<void>((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
    return response();
  }});
  try{
    host.configure('p',owner,config);
    const pending=host.reply('p',owner,{message:'Hello'},noFocus,reauthorize);
    while(!calls)await new Promise<void>(resolve=>setImmediate(resolve));
    host.cancel('p',owner,{});
    await assert.rejects(pending,code('model_cancelled'));
    assert.equal(calls,1);const cancelled=host.status('p',owner);assert.ok('remainingAttempts' in cancelled);assert.equal(cancelled.remainingAttempts,11);
    assert.equal(host.status('p',owner).verified,false);
  }finally{host.close();}
});

test('local model can only propose the existing confirmed inert highlight, never execute a tool',async()=>{
  const host=new OwnerModelHost({localCpu:true,allowByok:false,localFetch:async()=>{
    return response('{"reply":"This is the title.","action":"highlight-selection"}');
  }});
  const focus={kind:'private-project-focus',token:'a'.repeat(32),requestId:'r',manifestSha:'b'.repeat(64),revision:7,nonce:'c'.repeat(32)};
  const selection:Selection={projectId:'p',surfaceId:'preview',surfaceRevision:7,objectId:'title',properties:{label:'Title',visible:true,inViewport:true,x:10,y:10,width:100,height:20}};
  const verify=()=>selection;
  try{
    host.configure('p',owner,config);
    const reply=await host.reply('p',owner,{message:'Highlight the selected title',selection:focus},verify,reauthorize);
    assert.equal(reply.proposal?.kind,'highlight-selection');assert.equal(reply.proposal?.label,'Title');
    assert(reply.proposal);assert.throws(()=>host.configure('p',owner,config),code('model_already_configured'));
    await assert.rejects(host.confirmAction('p',owner,{proposalId:reply.proposal.id,confirm:false},verify,reauthorize),code('model_action_confirmation_required'));
    const receipt=await host.confirmAction('p',owner,{proposalId:reply.proposal.id,confirm:true},verify,reauthorize);
    assert.equal(receipt.focusRequestId,'r');assert.equal(receipt.revision,7);assert.equal(receipt.kind,'highlight-selection');
    await assert.rejects(host.confirmAction('p',owner,{proposalId:reply.proposal.id,confirm:true},verify,reauthorize),code('model_action_stale'));
  }finally{host.close();}
});
