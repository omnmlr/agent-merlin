/**
 * Offline architectural experiment ONLY (not an Authenticator, BFF, endpoint,
 * token, signature scheme, service proof, transport or production authority).
 *
 * The entire harness is private to this test file. Object references stand in
 * for facts that a hypothetical authentication system has already verified.
 * They cannot cross process/serialization boundaries. Their possession is NOT
 * a proposal for a real credential or an identity protocol. Current provider
 * facts are intentionally synthetic. Only actual CoreStore read/ACL methods,
 * immutable scope derivation and role intersection are reused.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {TestContext} from 'node:test';
import {CoreStore} from '../src/store.ts';
import {capRole} from '../src/auth.ts';
import {workOSStagingScope} from '../src/workos-auth.ts';
import {fingerprint,jsonObject} from '../src/validation.ts';
import type {Project,Role} from '../src/types.ts';

const OP='mock-owner-project-metadata-read' as const;
const MAX_AGE=500; // Test-only short window, not a production timing recommendation.
const CLIENT='client_mock_preview';
const ISSUER='https://identity.mock.invalid/user_management/'+CLIENT;
const A='org_mock_alpha',B='org_mock_beta',USER='user_mock_owner',EDITOR='user_mock_editor';
const scope=(org:string)=>workOSStagingScope(CLIENT,ISSUER,org);
const subject=(org:string,user:string)=>scope(org)+':'+user;
const membershipKey=(org:string,user:string)=>org+'\0'+user;
const HOST_PIN=Object.freeze({
  issuer:'https://workload.mock.invalid',owner:'mock-deployment-owner',
  project:'mock-merlin-project',deployment:'mock-reviewed-deployment',
  environment:'preview',audience:'mock-owner-read-only',
});
type HostFacts={ [K in keyof typeof HOST_PIN]:string }&{active:boolean;expiresAt:number};
type SessionFacts={sessionId:string;orgId:string;userId:string;active:boolean;expiresAt:number;issuedRole:Role;impersonated:boolean};
type MemberFacts={active:boolean;role:Role};
type ReadInput={projectId:string;expectedRevision:number};
type MockRef=Readonly<Record<never,never>>;
type VerifiedFacts={tenantId:string;actorId:string;sessionId:string;roleCeiling:Role};
type BoundRead={kind:typeof OP;host:MockRef;session:MockRef;facts:VerifiedFacts;requestId:string;fingerprint:string;issuedAt:number;expiresAt:number};

function deny():never {throw new Error('MOCK_OWNER_READ_DENIED');}
function requireFact(condition:unknown):asserts condition {if(!condition)deny();}
const samePin=(v:HostFacts)=>Object.entries(HOST_PIN).every(([key,value])=>v[key as keyof typeof HOST_PIN]===value);
const sameFacts=(a:VerifiedFacts,b:VerifiedFacts)=>a.tenantId===b.tenantId&&a.actorId===b.actorId&&a.sessionId===b.sessionId&&a.roleCeiling===b.roleCeiling;
function normalize(raw:unknown):ReadInput {
  // Only a data-only record. The caller cannot claim role, identity, host,
  // session, operation, route, URL, header, or extra authority.
  requireFact(raw!==null&&typeof raw==='object'&&!Array.isArray(raw)&&Object.getPrototypeOf(raw)===Object.prototype);
  const descriptors=Object.getOwnPropertyDescriptors(raw);
  requireFact(Reflect.ownKeys(descriptors).length===2&&'projectId' in descriptors&&'expectedRevision' in descriptors);
  const p=descriptors.projectId,r=descriptors.expectedRevision;
  requireFact(p?.enumerable&&r?.enumerable&&'value' in p&&'value' in r&&typeof p.value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(p.value));
  requireFact(typeof r.value==='number'&&Number.isSafeInteger(r.value)&&r.value>=0);
  return {projectId:p.value,expectedRevision:r.value};
}
const inputHash=(input:ReadInput)=>fingerprint(jsonObject({operation:OP,...input}));

function harness(t:TestContext){
  const store=new CoreStore(':memory:');
  t.after(()=>store.close());
  let time=1000,sequence=0,available=true;
  let afterRead:()=>void|Promise<void>=()=>{};
  const hosts=new WeakMap<object,HostFacts>(),sessions=new WeakMap<object,SessionFacts>();
  const users=new Map<string,boolean>([[USER,true],[EDITOR,true]]);
  const memberships=new Map<string,MemberFacts>([
    [membershipKey(A,USER),{active:true,role:'owner'}],
    [membershipKey(B,USER),{active:true,role:'owner'}],
    [membershipKey(A,EDITOR),{active:true,role:'owner'}],
  ]);
  const requests=new WeakMap<object,BoundRead>();
  // Test harness setup only; no such minting method exists in Core or the app.
  function mockHost(overrides:Partial<HostFacts>={}):MockRef {
    const ref=Object.freeze({});
    hosts.set(ref,{...HOST_PIN,active:true,expiresAt:10000,...overrides});
    return ref;
  }
  function mockSession(overrides:Partial<SessionFacts>={}):MockRef {
    const ref=Object.freeze({});
    sessions.set(ref,{sessionId:'mock-session-'+(++sequence),orgId:A,userId:USER,issuedRole:'owner',active:true,expiresAt:10000,impersonated:false,...overrides});
    return ref;
  }
  const host=mockHost(),alpha=mockSession(),beta=mockSession({orgId:B}),editor=mockSession({userId:EDITOR}),signedReader=mockSession({issuedRole:'viewer'});
  // All records are actual isolated CoreStore fixtures, not existing user data.
  const alphaProject=store.createProject('Synthetic alpha owner project',subject(A,USER),scope(A));
  const betaProject=store.createProject('Synthetic beta owner project',subject(B,USER),scope(B));
  const legacy=store.createProject('Synthetic unscoped project',subject(A,USER));
  // Deliberately inconsistent seed: actor is local owner but tenant disagrees.
  // Independent scope verification must still deny, not trust an ACL alone.
  const mismatched=store.createProject('Synthetic mismatched ACL and tenant',subject(A,USER),scope(B));
  store.setMember(alphaProject.id,subject(A,USER),subject(A,EDITOR),'collaborator');
  // The same user has a separate scoped identity for each organization.
  assert.notEqual(subject(A,USER),subject(B,USER));
  const target=(projectId=alphaProject.id):ReadInput=>({projectId,expectedRevision:store.getProject(projectId).revision});

  function currentAuthority(h:unknown,s:unknown):VerifiedFacts {
    // Model a fresh trusted assertion/current-state read, **not** how to
    // establish workload identity, sign requests, or validate real sessions.
    requireFact(available&&typeof h==='object'&&h!==null&&typeof s==='object'&&s!==null);
    const workload=hosts.get(h),session=sessions.get(s);
    requireFact(workload&&samePin(workload)&&workload.active===true&&Number.isSafeInteger(workload.expiresAt)&&time<workload.expiresAt);
    requireFact(session&&session.active===true&&session.impersonated===false&&Number.isSafeInteger(session.expiresAt)&&time<session.expiresAt&&users.get(session.userId)===true);
    requireFact([A,B].includes(session.orgId)&&/^mock-session-[0-9]+$/.test(session.sessionId)&&['owner','collaborator','viewer'].includes(session.issuedRole));
    const member=memberships.get(membershipKey(session.orgId,session.userId));
    requireFact(member?.active===true&&['owner','collaborator','viewer'].includes(member.role));
    const roleCeiling=capRole(session.issuedRole,member.role);
    requireFact(roleCeiling==='owner');
    return {tenantId:scope(session.orgId),actorId:subject(session.orgId,session.userId),sessionId:session.sessionId,roleCeiling};
  }
  function currentOwner(input:ReadInput,facts:VerifiedFacts):Project {
    // Uses the same scope and role-ceiling intersection as current Core. No
    // operation registry, actor-supplied authorization or generic read surface.
    try {
      requireFact(store.projectScope(input.projectId)===facts.tenantId);
      const role=store.role(input.projectId,facts.actorId);
      requireFact(role&&capRole(role,facts.roleCeiling)==='owner');
      const project=store.getProject(input.projectId);
      requireFact(project.revision===input.expectedRevision);
      return project;
    } catch{deny();}
  }
  function prepare(h:unknown,s:unknown,raw:unknown):MockRef {
    const input=normalize(raw);
    const facts=currentAuthority(h,s);
    // In this tiny test harness the request reference stays in process.
    // No actual token, signed envelope or serialized credential is generated.
    const ref=Object.freeze({});
    requests.set(ref,{kind:OP,host:h as MockRef,session:s as MockRef,facts,requestId:'mock-read-'+(++sequence),
      fingerprint:inputHash(input),issuedAt:time,expiresAt:time+MAX_AGE});
    return ref;
  }
  function fresh(bound:BoundRead,input:ReadInput):Project {
    requireFact(bound.kind===OP&&time>=bound.issuedAt&&time<bound.expiresAt&&bound.fingerprint===inputHash(input));
    const facts=currentAuthority(bound.host,bound.session);
    requireFact(sameFacts(facts,bound.facts));
    return currentOwner(input,facts);
  }
  async function read(h:unknown,ref:unknown,raw:unknown):Promise<{qualification:'offline-mock-only';project:Project}> {
    requireFact(typeof ref==='object'&&ref!==null);
    const bound=requests.get(ref);
    requireFact(bound&&bound.host===h);
    // One-use in-process reference. No durable receipt/replay semantics or
    // production admission claimed, particularly on restart or lost response.
    requests.delete(ref);
    const input=normalize(raw);
    const before=fresh(bound,input);
    const held={id:before.id,title:before.title,revision:before.revision};
    await afterRead(); // Test-only simulated asynchronous hold, never caller input.
    const after=fresh(bound,input);
    requireFact(after.id===held.id&&after.title===held.title&&after.revision===held.revision);
    // Recheck immediately before releasing the *minimal* metadata. No project
    // event, surface, artifact, member list, identity record, approval or receipt.
    return {qualification:'offline-mock-only',project:held};
  }

  return {
    store,host,alpha,beta,editor,signedReader,target,alphaProject,betaProject,legacy,mismatched,
    prepare,read,mockHost,mockSession,
    advance:(ms:number)=>{time+=ms;},
    setAvailable:(v:boolean)=>{available=v;},
    changeHost:(ref:MockRef,delta:Partial<HostFacts>)=>Object.assign(hosts.get(ref)!,delta),
    changeSession:(ref:MockRef,delta:Partial<SessionFacts>)=>Object.assign(sessions.get(ref)!,delta),
    changeMember:(org:string,user:string,delta:Partial<MemberFacts>)=>Object.assign(memberships.get(membershipKey(org,user))!,delta),
    changeUser:(user:string,active:boolean)=>users.set(user,active),
    hold:(fn:()=>void|Promise<void>)=>{afterRead=fn;},
  };
}
const denied=/MOCK_OWNER_READ_DENIED/;

test('mock Preview owner read returns only actual minimal project metadata; no Core effect or event',async t=>{
  const h=harness(t),input=h.target(),before=h.store.getProject(input.projectId),seq=h.store.latestSeq(input.projectId);
  const request=h.prepare(h.host,h.alpha,input),result=await h.read(h.host,request,input);
  assert.deepEqual(result,{qualification:'offline-mock-only',project:before});
  assert.deepEqual(Object.keys(result).sort(),['project','qualification']);
  assert.deepEqual(Object.keys(result.project).sort(),['id','revision','title']);
  assert.deepEqual(h.store.getProject(input.projectId),before);
  assert.equal(h.store.latestSeq(input.projectId),seq);
  await assert.rejects(h.read(h.host,request,input),denied);
});

test('mock Preview rejects anonymous, unknown, cloned or wrong workload/session/operation references',async t=>{
  const h=harness(t),input=h.target();
  for(const wrongHost of [undefined,{},h.mockHost({issuer:'foreign'}),h.mockHost({owner:'foreign'}),h.mockHost({project:'foreign'}),
    h.mockHost({deployment:'other'}),h.mockHost({environment:'production'}),h.mockHost({audience:'other'}),h.mockHost({active:false})]){
    assert.throws(()=>h.prepare(wrongHost,h.alpha,input),denied);
  }
  for(const wrongSession of [undefined,{},h.mockSession({active:false}),h.mockSession({impersonated:true}),h.mockSession({userId:'user_unknown'}),h.mockSession({orgId:'org_unknown'}),h.mockSession({issuedRole:'unknown' as Role})]){
    assert.throws(()=>h.prepare(h.host,wrongSession,input),denied);
  }
  const valid=h.prepare(h.host,h.alpha,input);
  await assert.rejects(h.read(h.host,{},input),denied);
  // A serialization round-trip cannot preserve simulated verified-reference identity.
  await assert.rejects(h.read(h.host,JSON.parse(JSON.stringify(valid)),input),denied);
  await assert.rejects(h.read(h.mockHost(),valid,input),denied);
  await assert.rejects(h.read(h.host,undefined,input),denied);
  for(const extra of [{role:'owner'},{actorId:subject(A,USER)},{tenantId:scope(A)},{sessionId:'claimed'},{operation:'mutate'},
    {path:'/api/projects'},{headers:{}},{approval:true}]){
    assert.throws(()=>h.prepare(h.host,h.alpha,{...input,...extra}),denied);
  }
  assert.throws(()=>h.prepare(h.host,h.alpha,{...input,expectedRevision:-1}),denied);
  assert.throws(()=>h.prepare(h.host,h.alpha,{...input,expectedRevision:1.5}),denied);
  const accessor={projectId:input.projectId,get expectedRevision(){throw new Error('must not evaluate accessor');}};
  assert.throws(()=>h.prepare(h.host,h.alpha,accessor),denied);
  const changed=h.prepare(h.host,h.alpha,input);
  await assert.rejects(h.read(h.host,changed,{...input,expectedRevision:input.expectedRevision+1}),denied);
  await assert.rejects(h.read(h.host,changed,input),denied);
  // A new exact input must be explicitly prepared; never auto-retry.
  assert.deepEqual((await h.read(h.host,valid,input)).project,h.store.getProject(input.projectId));
});

test('mock Preview independently requires exact tenant and current Core owner, not provider role alone',async t=>{
  const h=harness(t);
  for(const project of [h.betaProject,h.legacy,h.mismatched]){
    const input=h.target(project.id),ref=h.prepare(h.host,h.alpha,input);
    await assert.rejects(h.read(h.host,ref,input),denied);
  }
  const input=h.target(h.alphaProject.id),ref=h.prepare(h.host,h.editor,input);
  // Editor has current signed/provider owner ceiling but only local collaborator.
  await assert.rejects(h.read(h.host,ref,input),denied);
  assert.throws(()=>h.prepare(h.host,h.signedReader,input),denied);
  const other=h.target(h.betaProject.id),bound=h.prepare(h.host,h.beta,other);
  assert.deepEqual((await h.read(h.host,bound,other)).project,h.store.getProject(other.projectId));
  const unknown={projectId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',expectedRevision:0};
  await assert.rejects(h.read(h.host,h.prepare(h.host,h.alpha,unknown),unknown),denied);
});

test('mock Preview request expiry/future time and changed project input are denied and consumed',async t=>{
  const h=harness(t),input=h.target();
  const first=h.prepare(h.host,h.alpha,input);
  h.advance(MAX_AGE);
  await assert.rejects(h.read(h.host,first,input),denied);
  const second=h.prepare(h.host,h.alpha,input);
  h.advance(-1);
  await assert.rejects(h.read(h.host,second,input),denied);
  h.advance(1);
  const third=h.prepare(h.host,h.alpha,input);
  await assert.rejects(h.read(h.host,third,h.target(h.betaProject.id)),denied);
  await assert.rejects(h.read(h.host,third,input),denied);
  const expiring=h.mockSession({expiresAt:1501});
  const expiry=h.prepare(h.host,expiring,input);h.advance(1);
  await assert.rejects(h.read(h.host,expiry,input),denied);
});

test('mock Preview denies stale canonical project revision at admission and before data release',async t=>{
  const h=harness(t),input=h.target(),seq=h.store.latestSeq(input.projectId);
  const request=h.prepare(h.host,h.alpha,input);
  h.store.setMember(input.projectId,subject(A,USER),subject(A,EDITOR),'viewer'); // controlled synthetic fixture evolution
  await assert.rejects(h.read(h.host,request,input),denied);
  await assert.rejects(h.read(h.host,request,input),denied);
  const next=h.target(),ref=h.prepare(h.host,h.alpha,next);
  h.hold(()=>{h.store.setMember(input.projectId,subject(A,USER),subject(A,EDITOR),'collaborator');});
  await assert.rejects(h.read(h.host,ref,next),denied);
  assert.equal(h.store.latestSeq(input.projectId),seq+2,'only the explicitly controlled fixture changes emit events');
});

type Harness=ReturnType<typeof harness>;
const transitions:ReadonlyArray<[string,(h:Harness)=>void]>=[
  ['session revoked',h=>{h.changeSession(h.alpha,{active:false});}],
  ['session expired',h=>{h.changeSession(h.alpha,{expiresAt:1000});}],
  ['session impersonated',h=>{h.changeSession(h.alpha,{impersonated:true});}],
  ['session identity changed',h=>{h.changeSession(h.alpha,{orgId:B});}],
  ['session subject changed',h=>{h.changeSession(h.alpha,{userId:EDITOR});}],
  ['session ID changed',h=>{h.changeSession(h.alpha,{sessionId:'mock-session-999'});}],
  ['provider user inactive',h=>{h.changeUser(USER,false);}],
  ['organization membership revoked',h=>{h.changeMember(A,USER,{active:false});}],
  ['organization role downgraded',h=>{h.changeMember(A,USER,{role:'viewer'});}],
  ['unknown organization role',h=>{h.changeMember(A,USER,{role:'unknown' as Role});}],
  ['workload revoked',h=>{h.changeHost(h.host,{active:false});}],
  ['workload expired',h=>{h.changeHost(h.host,{expiresAt:1000});}],
  ['workload deployment changed',h=>{h.changeHost(h.host,{deployment:'different'});}],
  ['current authority unavailable',h=>{h.setAvailable(false);}],
  ['short request expired',h=>{h.advance(MAX_AGE);}],
];
for(const [label,change] of transitions){
  test('mock Preview denies '+label+' before admission and after a simulated private-data hold',async t=>{
    for(const timing of ['pre-admission','before-release'] as const){
      const h=harness(t),input=h.target(),seq=h.store.latestSeq(input.projectId),ref=h.prepare(h.host,h.alpha,input);
      if(timing==='pre-admission')change(h);
      else h.hold(async()=>{await Promise.resolve();change(h);});
      await assert.rejects(h.read(h.host,ref,input),denied);
      await assert.rejects(h.read(h.host,ref,input),denied);
      assert.equal(h.store.latestSeq(input.projectId),seq);
    }
  });
}

test('mock Preview reference from a different test instance is never recognized',async t=>{
  const first=harness(t),second=harness(t),input=first.target();
  const outstanding=first.prepare(first.host,first.alpha,input);
  await assert.rejects(second.read(second.host,outstanding,second.target()),denied);
  // This is only in-memory reference identity, NOT a durable restart receipt.
  assert.deepEqual((await first.read(first.host,outstanding,input)).project,first.store.getProject(input.projectId));
});
