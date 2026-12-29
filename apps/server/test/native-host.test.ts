import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { preflightNativeHost, startNativeHost } from '../src/native-host.ts';
import type { NativeOperator, NativePlan } from '../src/native-host.ts';
import type { LiveOperationAuthorization } from '../src/managed-agents.ts';
import { CoreStore } from '../src/store.ts';

function setup(t: TestContext) {
  const root=mkdtempSync(join(tmpdir(),'merlin-native-'));
  const dir=(name:string)=>join(root,name);
  for(const p of ['core','state','tasks','home','home/connector','work','bin'])mkdirSync(dir(p),{mode:0o700});
  const corePath=dir('core/core.sqlite'),store=new CoreStore(corePath);
  const owner={id:'disposable-owner',canCreateProject:false,authScope:'synthetic-tenant',roleCeiling:'owner' as const};
  const project=store.createProject('Controlled preflight only',owner.id,owner.authScope);
  store.close();
  const binary=dir('bin/codex'),marker=dir('unexpected-execution');
  // A disposable sentinel, never a provider binary. Every authorization
  // either fails preflight or denies before transport setup.
  writeFileSync(binary,'#!/usr/bin/env node\nrequire("node:fs").writeFileSync('+JSON.stringify(marker)+',"denial failed");\n',{mode:0o500});
  const plan:NativePlan={version:'merlin.native/v1',enabled:true,projectId:project.id,ownerId:owner.id,
    authScope:owner.authScope,corePath,database:dir('tasks/schedule.sqlite'),stateDirectory:dir('state'),
    workers:[{workerId:'test-worker',resource:'test-worktree',capabilities:['website','audit'],workspaceRoot:dir('work'),
      workerHome:dir('home'),codexHome:dir('home/connector'),binary}],
    budget:{scope:'disposable',maxTasks:2,maxConcurrent:1,maxTurns:1,maxInstructions:1,maxInputBytes:2048,
      maxDurationMs:60000,maxReadbacks:1,maxResumes:1,unitsPerInstruction:500,maxProviderUnits:500},
    connector:{kind:'fly-connector',credentialSource:'owner-api-key',credentialBindingId:randomUUID(),explicitlyEnabled:true,isolatedExecution:true,accountEntitled:true,
      hardLimitEnforced:true,maxProviderUnits:500,unitsPerInstruction:500,expiresAt:Date.now()+300000}};
  const calls:Readonly<LiveOperationAuthorization>[]=[];
  const proof=randomUUID();
  const operator:NativeOperator={
    auth:{mode:'external',authenticate:h=>h.authorization===proof?owner:null},
    grant:{current:()=>true,refresh:async()=>owner},
    confirmEntitlement:async()=>true,
    authorizeOperation:async r=>{calls.push(r);return false;},
  };
  t.after(()=>{
    try{assert.equal(existsSync(marker),false,'a denied operator must never spawn a process');}
    finally{rmSync(root,{recursive:true,force:true});}
  });
  return {plan,operator,calls,root,proof,dir};
}

test('operator defaults to disabled and a well-formed disk plan has zero authority on its own',async t=>{
  const {plan}=setup(t);
  const original=readFileSync(plan.corePath);
  assert.equal(preflightNativeHost().status,'unavailable');
  assert.deepEqual(await startNativeHost(),{status:'unavailable',reason:'disabled',inference:'NOT RUN'});
  assert.deepEqual(preflightNativeHost(plan),{status:'configured',mode:'live',workers:1,resume:false,
    operator:'required',inference:'NOT RUN'});
  assert.deepEqual(await startNativeHost(plan),{status:'unavailable',reason:'authorization',inference:'NOT RUN'});
  assert.deepEqual(readFileSync(plan.corePath),original);
  assert(!existsSync(plan.database));
});

test('preflight rejects unsupported connectors, hidden inputs, wrong scope, quota drift and unsafe placement',t=>{
  const {plan,dir}=setup(t);
  const worker=plan.workers[0]!;
  symlinkSync(worker.workspaceRoot,dir('alias'));
  for (const change of [
    {authScope:'another'}, {ownerId:'different'}, {operator:'auto'}, {credentials:'untrusted'}, {workers:[]},
    ...[{kind:'personal'},{credentialSource:undefined},{credentialSource:'shared-judge-key'},
      {credentialBindingId:undefined},{credentialBindingId:'key-is-not-an-id'},
      {apiKey:'test-only-marker'},{accountEntitled:false},{isolatedExecution:false},{explicitlyEnabled:false},
      {hardLimitEnforced:false},{maxProviderUnits:501},{expiresAt:Date.now()+500}].map(c=>({connector:{...plan.connector,...c}})),
    ...[{maxDurationMs:0},{maxConcurrent:30},{unitsPerInstruction:0},{maxInputBytes:-5},
      {mode:'fixture'},{maxProviderUnits:499}].map(c=>({budget:{...plan.budget,...c}})),
    ...[{providerEnv:{}},{argv:['arbitrary']},{workspaceRoot:dir('alias')},{workerHome:dir('state')},
      {codexHome:dir('work')},{capabilities:['revise']},{capabilities:['shell']},{binary:dir('absent')}]
      .map(c=>({workers:[{...worker,...c}]})),
  ]){
    assert.deepEqual(preflightNativeHost({...plan,...change}),{status:'unavailable',reason:'configuration',inference:'NOT RUN'});
  }
  const lock=join(plan.stateDirectory,'.merlin-managed-core.lock');
  writeFileSync(lock,'unresolved test lock');
  assert.equal(preflightNativeHost(plan).status,'unavailable');
  assert.equal(readFileSync(lock,'utf8'),'unresolved test lock');
});

test('native launch rejects a missing or shared key policy before entitlement or transport',async t=>{
  const {plan,operator}=setup(t);
  let consulted=0;
  const observed={...operator,confirmEntitlement:async()=>{consulted++;return true;}};
  for(const credentialSource of [undefined,'shared-judge-key','automatic-fallback']){
    const changed={...plan,connector:{...plan.connector,credentialSource}} as unknown as NativePlan;
    assert.deepEqual(await startNativeHost(changed,observed),{status:'unavailable',reason:'configuration',inference:'NOT RUN'});
  }
  assert.equal(consulted,0);
  assert(!existsSync(plan.database));
});

test('preflight CLI reads only a bounded, private JSON descriptor and emits no paths, IDs or secrets',t=>{
  const {plan,dir}=setup(t);
  const cli=fileURLToPath(new URL('../src/native-preflight.ts',import.meta.url));
  const file=dir('plan.json');
  const run=()=>spawnSync(process.execPath,['--experimental-strip-types',cli,file],{encoding:'utf8',timeout:12000});
  writeFileSync(file,JSON.stringify(plan),{mode:0o600});
  const result=run();
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),preflightNativeHost(plan));
  assert(!result.stdout.includes(plan.ownerId)&&!result.stdout.includes(plan.corePath));
  chmodSync(file,0o644);
  assert.equal(run().status,1);
  chmodSync(file,0o600);
  writeFileSync(file,JSON.stringify({...plan,privateKey:'test-only-redaction-marker'}));
  const rejected=run();
  assert.equal(rejected.status,1);
  assert(!rejected.stdout.includes('redaction-marker'));
  assert(!existsSync(plan.database));
});


test('opt-in preflight explanation is fixed, redacted, read-only and preserves default denial',t=>{
  const {plan,dir}=setup(t);
  const original=readFileSync(plan.corePath);
  const file=dir('private-diagnostic-plan.json');
  const cli=fileURLToPath(new URL('../src/native-preflight.ts',import.meta.url));
  const secret='private-value-never-print-diagnostic';
  const markers=[secret,plan.ownerId,plan.authScope,plan.projectId,plan.corePath,plan.database,
    plan.connector.credentialBindingId,file];
  const denied={status:'unavailable',reason:'configuration',inference:'NOT RUN'};
  const disabled={status:'unavailable',reason:'disabled',inference:'NOT RUN'};
  const run=(args:string[],status:number,expected:unknown)=>{
    const result=spawnSync(process.execPath,['--experimental-strip-types',cli,...args],{encoding:'utf8',timeout:12000});
    assert.equal(result.status,status);
    assert.deepEqual(JSON.parse(result.stdout),expected);
    for(const marker of markers){
      assert(!result.stdout.includes(marker),'stdout leaked a private value');
      assert(!result.stderr.includes(marker),'stderr leaked a private value');
    }
  };
  const explain=(diagnostic:string,...args:string[])=>run(['--explain',...args],1,{...denied,diagnostic});
  run(['--explain'],0,{...disabled,diagnostic:'disabled'});
  explain('invalid_arguments',secret,secret);
  explain('descriptor_path_invalid',secret);
  explain('descriptor_path_invalid',dir(secret));
  writeFileSync(file,JSON.stringify(plan),{mode:0o600});
  run([file],0,preflightNativeHost(plan));
  run(['--explain',file],0,{...preflightNativeHost(plan),diagnostic:'operator_authorization_required'});
  chmodSync(file,0o644);
  explain('descriptor_file_invalid',file);
  run([file],1,denied);
  chmodSync(file,0o600);
  writeFileSync(file,'{"invalid":"'+secret);
  explain('descriptor_json_invalid',file);
  symlinkSync(file,dir('plan-alias'));
  explain('descriptor_path_invalid',dir('plan-alias'));
  writeFileSync(file,JSON.stringify({...plan,connector:{...plan.connector,credentialSource:secret}}));
  explain('owner_api_key_required',file);
  run([file],1,denied);
  writeFileSync(file,JSON.stringify({...plan,connector:{...plan.connector,apiKey:secret}}));
  explain('invalid_plan',file);
  writeFileSync(file,JSON.stringify({...plan,ownerId:secret}));
  explain('local_installation_invalid',file);
  writeFileSync(file,JSON.stringify({...plan,connector:{...plan.connector,hardLimitEnforced:false}}));
  explain('local_installation_invalid',file);
  writeFileSync(file,JSON.stringify({enabled:false}));
  run(['--explain',file],0,{...disabled,diagnostic:'disabled'});
  assert.deepEqual(readFileSync(plan.corePath),original);
  assert(!existsSync(plan.database));
});

test('authorization and entitlement are refreshed before opening the project',async t=>{
  const {plan,operator}=setup(t);
  for(const service of [
    {...operator,confirmEntitlement:async()=>false},
    {...operator,confirmEntitlement:async()=>{throw Error('not configured');}},
    {...operator,grant:{...operator.grant,refresh:async()=>null}},
    {...operator,grant:{...operator.grant,refresh:async()=>({id:plan.ownerId,canCreateProject:false,authScope:'other'})}},
    {...operator,grant:{...operator.grant,current:()=>false}},
  ])assert.deepEqual(await startNativeHost(plan,service),{status:'unavailable',reason:'authorization',inference:'NOT RUN'});
  assert(!existsSync(plan.database));
});

test('live control plane denies an operation before any process, restricts routes and closes idempotently',async t=>{
  const {plan,operator,calls,proof}=setup(t);
  let entitlementChecks=0;
  const observed={...operator,confirmEntitlement:async (scope:Parameters<NativeOperator['confirmEntitlement']>[0])=>{
    entitlementChecks++;
    assert.equal(scope.ownerId,plan.ownerId);
    assert.equal(scope.authScope,plan.authScope);
    assert.equal(scope.limits.credentialSource,'owner-api-key');
    assert.deepEqual(scope.limits,plan.connector);
    return true;
  }};
  const result=await startNativeHost(plan,observed);
  assert.equal(result.status,'listening');
  assert.equal(entitlementChecks,1);
  const {host}=result;
  try{
    assert.equal(host.address.host,'127.0.0.1');
    const origin='http://127.0.0.1:'+host.address.port;
    const prefix='/api/projects/'+plan.projectId;
    async function req(path:string,body?:unknown,authorized=true){
      const r=await fetch(origin+path,{method:body?'POST':'GET',
        headers:{...(authorized?{authorization:proof}:{}),'content-type':'application/json'},
        body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});
      return {code:r.status,body:await r.json() as any};
    }
    assert.equal((await req('/api/projects')).code,404);
    assert.equal((await req('/api/projects/other/orchestration')).code,404);
    assert.equal((await req(prefix+'/actions',{})).code,404);
    assert.equal((await req(prefix+'/agents',{})).code,404);
    assert.equal((await req(prefix+'/orchestration',undefined,false)).code,401);
    const s=await req(prefix+'/orchestration');
    assert.equal(s.code,200);assert.equal(s.body.mode,'live');assert.deepEqual(s.body.agents,[]);
    assert.equal(calls.length,0);
    const post=await req(prefix+'/orchestration/orders',{requestId:'check',seq:s.body.nextSeq,
      expectedProjectRevision:s.body.projectRevision,direction:{kind:'start',capability:'website'}});
    assert.equal(post.code,202);
    const after=await req(prefix+'/orchestration');
    assert.equal(after.body.tasks[0]?.reason,'admission_denied',JSON.stringify(after.body));
    assert.deepEqual(after.body.agents,[]);
    assert.equal(calls.length,1);
    assert.equal(calls[0]?.task?.capability,'website');
    assert.equal(calls[0]?.operation,'open');
    assert.equal(calls[0]?.task?.resource,'test-worktree');
    assert.doesNotMatch(JSON.stringify(calls),/Check the website|prompt|connector|workspaceRoot/);
  }finally{await Promise.all([host.stop(),host.stop()]);}
  assert.deepEqual(preflightNativeHost(plan),{status:'configured',mode:'live',workers:1,resume:true,
    operator:'required',inference:'NOT RUN'});
  assert.equal(preflightNativeHost({...plan,budget:{...plan.budget,maxTasks:3}}).status,'unavailable');
  assert.equal(preflightNativeHost({...plan,connector:{...plan.connector,credentialBindingId:randomUUID()}}).status,'unavailable');
  const again=await startNativeHost(plan,operator);
  assert.equal(again.status,'listening');
  await again.host.stop();
  assert.equal(calls.length,1);
});
