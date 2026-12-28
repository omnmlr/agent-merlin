import { test } from "node:test";
import type {TestContext} from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { openManagedCodex, FileSessionStore, TurnMismatchError } from "../src/index.ts";
import { openFixtureCodex } from "../src/testing.ts";
import type { AgentEvent, AdapterOpenOptions, ApprovalAuthorizer } from "../src/types.ts";
import type { CodexAdapter } from "../src/codex.ts";

const fixture = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));
async function until(fn: () => boolean, ms = 3500): Promise<void> {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for fixture event.");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
async function setup(t: TestContext, extra: {
  flags?: string; timeout?: number; approvalTimeoutMs?: number; authorizer?: ApprovalAuthorizer; includeAssistantText?: boolean
} = {}) {
  const dir = await mkdtemp(join(tmpdir(),"merlin-adapter-fixture-"));
  const workspaceRoot = join(dir,"project");
  const store = new FileSessionStore(join(dir,"sessions"));
  await mkdir(workspaceRoot);
  const statePath=join(dir,"fixture-state.json"); const tracePath=join(dir,"fixture-trace.jsonl");
  const events: AgentEvent[] = []; const adapters: CodexAdapter[] = [];
  const opts = {
    projectId:"project-1",workerId:"worker-1",workspaceRoot,store,
    onEvent:(e:AgentEvent)=>{events.push(e);},
    authorizeApproval:extra.authorizer,requestTimeoutMs:extra.timeout??1200,
    approvalTimeoutMs:extra.approvalTimeoutMs??1200,includeAssistantText:extra.includeAssistantText,
    fixture:true as const, command:process.execPath,args:[fixture],
    fixtureEnv:{FIXTURE_FLAGS:extra.flags??"",FIXTURE_STATE_PATH:statePath,FIXTURE_TRACE_PATH:tracePath}
  };
  t.after(async()=>{for(const a of adapters) await a.close(); await rm(dir,{recursive:true,force:true});});
  async function open(overrides:Partial<AdapterOpenOptions>={}) {
    const result=await openFixtureCodex({...opts,...overrides});
    if(result.status==="available") adapters.push(result.adapter);
    return result;
  }
  async function adapter(overrides:Partial<AdapterOpenOptions>={}) {
    const result=await open(overrides);
    assert.equal(result.status,"available",JSON.stringify(result));
    if(result.status!=="available") throw new Error("Fixture not available");
    assert.equal(result.mode,"fixture"); assert.equal(result.verification,"fixture");
    return result.adapter;
  }
  async function trace():Promise<any[]> {
    const text=await readFile(tracePath,"utf8").catch(()=>"");
    return text.trim()?text.trim().split("\n").map(line=>JSON.parse(line)):[];
  }
  return {dir,workspaceRoot,store,events,opts,open,adapter,trace};
}

test("live entry point refuses without explicit authorization, never starts a process",async(t)=>{
  const s=await setup(t);
  const result=await openManagedCodex({...s.opts,authorization:undefined,binary:"/nonexistent-codex",workerHome:"/not-present",codexHome:"/not-present"});
  assert.equal(result.status,"unavailable");
  if(result.status==="unavailable") assert.equal(result.reason,"disabled");
  assert.deepEqual(await s.trace(),[]);
});

test("fixture stdio starts real subprocess, publishes actual synthetic artifact metadata, never leaks private items",async(t)=>{
  const s=await setup(t);
  const a=await s.adapter();
  const initial=a.snapshot(); assert.equal(initial.phase,"idle");
  const turn=await a.submit("build preview");
  assert.equal(turn.disposition,"started");
  await until(()=>a.snapshot().phase==="completed" && s.events.some(e=>e.type==="agent.turn.completed"));
  assert.match(await readFile(join(s.workspaceRoot,"preview.html"),"utf8"),/Fixture only/);
  const file=s.events.find(e=>e.type==="agent.item.completed"&&e.payload.itemType==="fileChange");
  assert.deepEqual(file?.payload.files,[{path:"preview.html",kind:"add"}]);
  assert.ok(s.events.some(e=>e.type==="agent.turn.completed"));
  assert.ok(s.events.every(e=>e.payload.mode==="fixture"&&e.projectId==="project-1"));
  assert.doesNotMatch(JSON.stringify(s.events),/PRIVATE_|FOREIGN_|outside-project|escape\.txt|Synthetic public response/);
  assert.equal(a.snapshot().providerVerified,false);
  const wire=await s.trace();
  assert.deepEqual(wire.slice(0,4).map(w=>w.method),["initialize","initialized","account/read","thread/start"]);
  const record=await s.store.load(initial.sessionId);
  assert.equal(record?.lastTurnId,turn.turnId);
});

test("queue dispatches only after terminal completion; steer uses expected running ID",async(t)=>{
  const s=await setup(t); const a=await s.adapter();
  const first=await a.submit("hold"); await until(()=>s.events.some(e=>e.type==="agent.turn.started"));
  const queued=await a.submit("next work",{mode:"queue"});
  assert.equal(queued.disposition,"queued");
  assert.equal((await s.trace()).filter(w=>w.method==="turn/start").length,1);
  await assert.rejects(a.submit("queue implicitly"),/active/);
  const steered=await a.submit("finish",{mode:"steer"});
  assert.equal(steered.turnId,first.turnId);
  await until(()=>a.snapshot().phase==="completed"&&a.snapshot().lastTurnId!==first.turnId);
  assert.equal(a.snapshot().queue.length,0);
  const wire=await s.trace();
  assert.equal(wire.find(w=>w.method==="turn/steer")?.params.expectedTurnId,first.turnId);
  assert.equal(wire.filter(w=>w.method==="turn/start").length,2);
  assert.equal(wire.filter(w=>w.method==="turn/start")[1].params.input[0].text,"next work");
});

test("interrupt is distinct from terminal confirmation and holds queued work",async(t)=>{
  const s=await setup(t);const a=await s.adapter();
  const first=await a.submit("hold");const queued=await a.submit("not yet",{mode:"queue",expectedTurnId:first.turnId!});
  assert.equal(await a.interrupt(first.turnId!),"requested");
  await until(()=>a.snapshot().phase==="interrupted");
  const names=s.events.map(e=>e.type);
  assert.ok(names.indexOf("agent.turn.cancelRequested")<names.indexOf("agent.turn.interrupted"));
  assert.equal(a.snapshot().queue[0]?.id,queued.submissionId);
  assert.equal((await s.trace()).filter(w=>w.method==="turn/start").length,1);
  await a.advanceQueue();await until(()=>a.snapshot().phase==="completed");
});


// Test the actual exported error, including the stable machine-readable code used by Core.
function isTurnMismatch(error: unknown): boolean {
  return error instanceof TurnMismatchError && error.code === "TURN_MISMATCH";
}

test("bound steer, queue and interrupt cannot silently start work from an idle or terminal turn",async(t)=>{
  const s=await setup(t); const a=await s.adapter();
  await assert.rejects(a.submit("stale queue",{mode:"queue",expectedTurnId:"old-turn"}),isTurnMismatch);
  await assert.rejects(a.submit("stale steer",{mode:"steer",expectedTurnId:"old-turn"}),isTurnMismatch);
  await assert.rejects(a.interrupt("old-turn"),isTurnMismatch);
  await assert.rejects(a.submit("invalid",{mode:"start",expectedTurnId:"old-turn"}),/applies only/);
  assert.equal(a.snapshot().phase,"idle");
  assert.ok(!(await s.trace()).some(w=>w.method?.startsWith("turn/")));
  const first=await a.submit("build");
  await until(()=>a.snapshot().phase==="completed"&&s.events.some(e=>e.type==="agent.turn.completed"));
  await assert.rejects(a.submit("old queue",{mode:"queue",expectedTurnId:first.turnId!}),isTurnMismatch);
  await assert.rejects(a.submit("old steer",{mode:"steer",expectedTurnId:first.turnId!}),isTurnMismatch);
  await assert.rejects(a.interrupt(first.turnId!),isTurnMismatch);
  assert.equal(await a.interrupt(),"already-terminal"); // explicit legacy, unbound call
  assert.equal(a.snapshot().phase,"completed");
  assert.equal(a.snapshot().queue.length,0);
  assert.equal((await s.trace()).filter(w=>w.method?.startsWith("turn/")).length,1);
});

test("turn-bound mutations recheck inside serializer after queued turn advances",async(t)=>{
  const s=await setup(t); const a=await s.adapter();
  const first=await a.submit("hold"); const oldTurn=first.turnId!;
  const queued=await a.submit("hold",{mode:"queue",expectedTurnId:oldTurn});
  assert.equal(queued.disposition,"queued");
  // Pause the durable terminal write before persistedState is updated. At the
  // moment stale actions are submitted, the public snapshot still says oldTurn
  // is running. They must be checked only once the serialized new turn begins.
  const save=s.store.save.bind(s.store);
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  let blocked=false;
  s.store.save=async(record)=>{
    if(record.phase==="completed"&&record.lastTurnId===oldTurn){
      blocked=true;
      await gate;
    }
    await save(record);
  };
  try {
    assert.equal((await a.submit("finish",{mode:"steer",expectedTurnId:oldTurn})).turnId,oldTurn);
    await until(()=>blocked);
    assert.equal(a.snapshot().phase,"running");
    assert.equal(a.snapshot().activeTurnId,oldTurn);
    const stale=Promise.all([
      assert.rejects(a.submit("stale steer",{mode:"steer",expectedTurnId:oldTurn}),isTurnMismatch),
      assert.rejects(a.submit("stale queue",{mode:"queue",expectedTurnId:oldTurn}),isTurnMismatch),
      assert.rejects(a.interrupt(oldTurn),isTurnMismatch)
    ]);
    release();
    await stale;
    const current=a.snapshot();
    assert.equal(current.phase,"running");
    assert.notEqual(current.activeTurnId,oldTurn);
    assert.ok(current.activeTurnId);
    assert.equal(current.queue.length,0);
    const wire=await s.trace();
    assert.equal(wire.filter(w=>w.method==="turn/start").length,2);
    assert.equal(wire.filter(w=>w.method==="turn/steer").length,1);
    assert.equal(wire.filter(w=>w.method==="turn/interrupt").length,0);
    assert.equal(s.events.filter(e=>e.type==="agent.turn.completed").length,1);
    assert.equal(s.events.filter(e=>e.type==="agent.submission.queued").length,1);
    // Explicitly bound requests for the actual new turn still succeed.
    await a.submit("new queue",{mode:"queue",expectedTurnId:current.activeTurnId});
    await a.submit("do not finish",{mode:"steer",expectedTurnId:current.activeTurnId});
    assert.equal(await a.interrupt(current.activeTurnId),"requested");
    await until(()=>a.snapshot().phase==="interrupted");
    assert.equal(a.snapshot().queue.length,1);
    const after=await s.trace();
    assert.equal(after.filter(w=>w.method==="turn/steer")[1]?.params.expectedTurnId,current.activeTurnId);
    assert.equal(after.filter(w=>w.method==="turn/interrupt")[0]?.params.turnId,current.activeTurnId);
  } finally {release();}
});

test("repeated bound interrupt shares one acknowledgement without claiming a terminal outcome",async(t)=>{
  const s=await setup(t,{flags:"ack-only-interrupt"}); const a=await s.adapter();
  const {turnId}=await a.submit("hold");
  const outcomes=await Promise.all([a.interrupt(turnId!),a.interrupt(turnId!)]);
  assert.deepEqual(outcomes,["requested","requested"]);
  assert.equal(await a.interrupt(turnId!),"requested");
  await assert.rejects(a.interrupt("wrong-turn"),isTurnMismatch);
  assert.equal(a.snapshot().phase,"cancel-requested");
  assert.equal(a.snapshot().activeTurnId,turnId);
  assert.equal((await s.trace()).filter(w=>w.method==="turn/interrupt").length,1);
  assert.equal(s.events.filter(e=>e.type==="agent.turn.cancelRequested").length,1);
  assert.equal(s.events.filter(e=>e.type==="agent.turn.cancelAcknowledged").length,1);
  assert.ok(!s.events.some(e=>e.type==="agent.turn.interrupted"||e.type==="agent.turn.completed"));
});

test("lost bound interrupt remains uncertain and is not reissued",async(t)=>{
  const s=await setup(t,{flags:"lost-interrupt",timeout:250}); const a=await s.adapter();
  const {turnId}=await a.submit("hold");
  const outcomes=await Promise.all([a.interrupt(turnId!),a.interrupt(turnId!)]);
  assert.deepEqual(outcomes,["uncertain","uncertain"]);
  assert.equal(await a.interrupt(turnId!),"uncertain");
  assert.equal(a.snapshot().phase,"cancel-requested");
  assert.equal((await s.trace()).filter(w=>w.method==="turn/interrupt").length,1);
  assert.equal(s.events.filter(e=>e.type==="agent.turn.cancelUncertain").length,1);
  assert.ok(!s.events.some(e=>e.type==="agent.turn.interrupted"||e.type==="agent.turn.completed"));
});

test("durable managed IDs resume exact thread and reject cross-project/worker scope before spawn",async(t)=>{
  const s=await setup(t);const a=await s.adapter();
  const turn=await a.submit("hold");
  const session=a.snapshot(); await a.close();
  const traceCount=(await s.trace()).length;
  const denied=await s.open({resumeSessionId:session.sessionId,projectId:"different"});
  assert.equal(denied.status,"unavailable");
  if(denied.status==="unavailable") assert.equal(denied.reason,"resume-not-owned");
  assert.equal((await s.trace()).length,traceCount);
  const b=await s.adapter({resumeSessionId:session.sessionId});
  assert.equal(b.snapshot().sessionId,session.sessionId);
  assert.equal(b.snapshot().threadId,session.threadId);
  assert.equal(b.snapshot().activeTurnId,turn.turnId);
  await until(()=>s.events.some(e=>e.payload.itemId==="replayed-"+turn.turnId));
  await b.submit("finish",{mode:"steer"});
  await until(()=>b.snapshot().phase==="completed");
});

test("one-time approval requires exact digest and Core-authorized owner; raw details not streamed",async(t)=>{
  const s=await setup(t,{authorizer:r=>r.actorId==="owner"&&r.projectId==="project-1"});const a=await s.adapter();
  await a.submit("approve");
  await until(()=>s.events.some(e=>e.type==="agent.approval.requested"));
  const event=s.events.find(e=>e.type==="agent.approval.requested")!;
  const approvalId=String(event.payload.approvalId);
  const preview=a.getPendingApproval(approvalId)!;
  assert.equal(preview.details.command,"echo synthetic-approval");
  assert.equal(preview.canAccept,true);
  await assert.rejects(a.decideApproval({approvalId,expectedDigest:preview.digest,actorId:"viewer",decision:"accept"}),/owner/);
  await assert.rejects(a.decideApproval({approvalId,expectedDigest:"bad",actorId:"owner",decision:"accept"}),/matches/);
  assert.doesNotMatch(JSON.stringify(s.events),/echo synthetic-approval/);
  await a.decideApproval({approvalId,expectedDigest:preview.digest,actorId:"owner",decision:"accept"});
  await until(()=>a.snapshot().phase==="completed");
  assert.equal(a.getPendingApproval(approvalId),null);
  const response=(await s.trace()).find(w=>String(w.id).startsWith("approval-wire")&&!w.method);
  assert.deepEqual(response?.result,{decision:"accept"});
});

test("volatile review appears while its approval event sink is held before commit",async(t)=>{
  const s=await setup(t,{flags:"amendment",authorizer:()=>true,approvalTimeoutMs:120000});
  let observed:AgentEvent|undefined, release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const a=await s.adapter({onEvent:async(e:AgentEvent)=>{
    if(e.type==="agent.approval.requested"){observed=e;await gate;}
    s.events.push(e);
  }});
  let approvalId!:string, digest!:string;
  try {
    const turn=await a.submit("approve");
    await until(()=>observed!==undefined);
    assert(observed);
    approvalId=String(observed.payload.approvalId);
    const preview=a.getPendingApproval(approvalId)!;
    digest=preview.digest;
    assert.equal(preview.turnId,turn.turnId);
    assert.equal(preview.canAccept,false);
    assert.deepEqual(a.pendingReviewIds(),[approvalId]);
    assert.equal(s.events.some(e=>e.type==="agent.approval.requested"),false);
    assert.equal((await s.trace()).some(w=>String(w.id).startsWith("approval-wire")&&!w.method),false);
  } finally { release(); }
  await until(()=>s.events.some(e=>e.type==="agent.approval.requested"&&e.payload.approvalId===approvalId));
  await a.decideApproval({approvalId,expectedDigest:digest,actorId:"owner",decision:"decline"});
  await until(()=>a.snapshot().phase==="interrupted");
  assert.deepEqual((await s.trace()).filter(w=>String(w.id).startsWith("approval-wire")&&!w.method).map(w=>w.result),[{decision:"decline"}]);
});


test("incomplete file approval cannot be granted, owner can decline",async(t)=>{
  const s=await setup(t,{authorizer:()=>true});const a=await s.adapter();
  await a.submit("approve-file");
  await until(()=>s.events.some(e=>e.type==="agent.approval.requested"));
  const id=String(s.events.find(e=>e.type==="agent.approval.requested")?.payload.approvalId);
  const p=a.getPendingApproval(id)!;assert.equal(p.canAccept,false);
  await assert.rejects(a.decideApproval({approvalId:id,expectedDigest:p.digest,actorId:"owner",decision:"accept"}),/cannot be accepted/);
  await a.decideApproval({approvalId:id,expectedDigest:p.digest,actorId:"owner",decision:"decline"});
  await until(()=>a.snapshot().phase==="interrupted");
});

test("approval expires fail-closed with cancellation",async(t)=>{
  const s=await setup(t,{approvalTimeoutMs:70});const a=await s.adapter();
  await a.submit("expire");
  await until(()=>a.snapshot().phase==="interrupted");
  assert.ok(s.events.some(e=>e.type==="agent.approval.expired"));
  assert.deepEqual((await s.trace()).find(w=>String(w.id).startsWith("approval-wire")&&!w.method)?.result,{decision:"cancel"});
});

test("unsupported steer does not fall back to a duplicated prompt",async(t)=>{
  const s=await setup(t,{flags:"no-steer"});const a=await s.adapter();
  await a.submit("hold");
  await assert.rejects(a.submit("finish",{mode:"steer"}),/Steer rejected/);
  assert.equal((await s.trace()).filter(w=>w.method==="turn/start").length,1);
  assert.equal(a.snapshot().phase,"running");
});

test("signed-out and unsafe policy fail before sending inference turns",async(t)=>{
  const signedout=await setup(t,{flags:"signedout"});
  const auth=await signedout.open();assert.equal(auth.status,"unavailable");
  if(auth.status==="unavailable")assert.equal(auth.reason,"authorization");
  assert.ok(!(await signedout.trace()).some(w=>w.method==="thread/start"||w.method==="turn/start"));
  const bad=await setup(t,{flags:"badpolicy"});
  const policy=await bad.open();assert.equal(policy.status,"unavailable");
  if(policy.status==="unavailable")assert.equal(policy.reason,"configuration");
  assert.ok(!(await bad.trace()).some(w=>w.method==="turn/start"));
});

test("lost admission response produces uncertain state, blocks retries, resumes by saved thread ID",async(t)=>{
  const s=await setup(t,{timeout:200});const a=await s.adapter();
  await assert.rejects(a.submit("timeout"),/outcome unknown/);
  assert.equal(a.snapshot().phase,"uncertain");
  await assert.rejects(a.submit("must not resend"),/uncertain/);
  assert.equal((await s.trace()).filter(w=>w.method==="turn/start").length,1);
  const sessionId=a.snapshot().sessionId;await a.close();
  const b=await s.adapter({resumeSessionId:sessionId});assert.equal(b.snapshot().phase,"running");
  assert.equal(b.snapshot().activeTurnId,"turn-1");
  await b.submit("finish",{mode:"steer"});
  await until(()=>b.snapshot().phase==="completed");
});

test("disconnected active turn is not represented as completed or interrupted",async(t)=>{
  const s=await setup(t);const a=await s.adapter();
  await a.submit("disconnect");await until(()=>a.snapshot().phase==="disconnected");
  assert.ok(!s.events.some(e=>e.type==="agent.turn.completed"||e.type==="agent.turn.interrupted"));
  const saved=await s.store.load(a.snapshot().sessionId);
  assert.equal(saved?.phase,"disconnected");assert.equal(saved?.activeTurnId,"turn-1");
});

test("explicit private project text switch allows assistant text but not reasoning or secret tool content",async(t)=>{
  const s=await setup(t,{includeAssistantText:true});const a=await s.adapter();
  await a.submit("build");await until(()=>a.snapshot().phase==="completed");
  assert.match(JSON.stringify(s.events),/Synthetic public response/);
  assert.doesNotMatch(JSON.stringify(s.events),/PRIVATE_|FOREIGN_/);
});

test("queue cancellation and prompt validation do not send malformed or canceled requests",async(t)=>{
  const s=await setup(t);const a=await s.adapter();
  await assert.rejects(a.submit(" "),/Prompt/);
  const first=await a.submit("hold");
  const queued=await a.submit("discard",{mode:"queue"});
  assert.equal(await a.cancelQueued(queued.submissionId),true);
  await a.submit("finish",{mode:"steer"});
  await until(()=>a.snapshot().phase==="completed");
  assert.equal(a.snapshot().lastTurnId,first.turnId);
  assert.equal((await s.trace()).filter(w=>w.method==="turn/start").length,1);
});

test("malformed RPC stdout is rejected as protocol error instead of pretending ready",async(t)=>{
  const s=await setup(t,{flags:"malformed"});const result=await s.open();
  assert.equal(result.status,"unavailable");
  if(result.status==="unavailable") assert.equal(result.reason,"protocol");
});

test("a lost interrupt remains one request after closing and resuming the owned process", async t => {
  const s = await setup(t, {flags:"lost-interrupt",timeout:400});
  const a = await s.adapter();
  const {turnId} = await a.submit("hold");
  const {sessionId} = a.snapshot();
  assert.equal(await a.interrupt(turnId!), "uncertain");
  await a.close();
  const b = await s.adapter({resumeSessionId:sessionId});
  assert.equal(b.snapshot().phase, "cancel-requested");
  assert.equal(await b.interrupt(turnId!), "uncertain");
  await assert.rejects(b.submit("changed", {mode:"steer",expectedTurnId:turnId!}));
  assert.equal((await s.trace()).filter(w => w.method === "turn/interrupt").length, 1);
});

test("a stale predecessor and a lease expiring during persistence send no turn", async t => {
  const s = await setup(t);
  const a = await s.adapter();
  const first = await a.submit("first", {expectedPreviousTurnId:null});
  await until(() => a.snapshot().phase === "completed");
  await assert.rejects(a.submit("second", {expectedPreviousTurnId:null}), isTurnMismatch);
  let checks = 0;
  await assert.rejects(a.submit("second", {expectedPreviousTurnId:first.turnId, beforeDispatch:() => ++checks === 1}),
    {code:"DISPATCH_EXPIRED"});
  assert.equal(checks, 2);
  assert.equal(a.snapshot().phase, "completed");
  assert.equal((await s.trace()).filter(w => w.method === "turn/start").length, 1);
  const next = await a.submit("hold", {expectedPreviousTurnId:first.turnId, beforeDispatch:() => true});
  await assert.rejects(a.submit("edit", {mode:"steer",expectedTurnId:next.turnId!,beforeDispatch:() => false}),
    {code:"DISPATCH_EXPIRED"});
  await assert.rejects(a.interrupt(next.turnId!, () => false), {code:"DISPATCH_EXPIRED"});
  assert.equal(a.snapshot().phase, "running");
  assert.deepEqual((await s.trace()).filter(w => w.method?.startsWith("turn/")).map(w => w.method),
    ["turn/start","turn/start"]);
});

test("connection grants are checked both before process launch and before thread admission", async t => {
  const s = await setup(t);
  assert.equal((await s.open({beforeConnect:() => false})).status, "unavailable");
  assert.deepEqual(await s.trace(), []);
  let checks = 0;
  assert.equal((await s.open({beforeConnect:() => ++checks === 1})).status, "unavailable");
  assert.deepEqual((await s.trace()).map(w => w.method), ["initialize","initialized","account/read"]);
});

test("late started notifications cannot rewind work or inflate cumulative token usage", async t => {
  const s = await setup(t, {flags:"duplicate-activity"});
  const a = await s.adapter();
  await a.submit("first");
  await until(() => s.events.some(e => e.type === "agent.turn.completed"));
  assert.deepEqual(s.events.filter(e => e.payload.itemId === "done-first").map(e => e.type), ["agent.item.completed"]);
  assert.equal(s.events.filter(e => e.type === "agent.turn.started").length, 1);
  assert.deepEqual(s.events.filter(e => e.type === "agent.turn.usage").map(e => e.payload.threadTotalTokens), [21,58]);
  assert.equal((await s.store.load(a.snapshot().sessionId))?.observedTotalTokens, 58);
  assert.doesNotMatch(JSON.stringify(s.events), /PRIVATE_USAGE|unrelated/);
});

test("ambiguous provider history cannot attribute a different active turn or prior success", async t => {
  const s = await setup(t);
  const a = await s.adapter();
  const known = await a.submit("hold");
  const {sessionId, threadId} = a.snapshot();
  await a.close();
  const turn = {id:known.turnId, status:"inProgress", items:[]};
  const other = {...turn,id:"unrelated"};
  for (const turns of [[other], [turn,other], [turn,turn], [{...turn,status:"completed"},{...other,status:"completed"}], []]) {
    await writeFile(s.opts.fixtureEnv.FIXTURE_STATE_PATH, JSON.stringify({threadId,turnSeq:1,turns}));
    const b = await s.adapter({resumeSessionId:sessionId});
    assert.equal(b.snapshot().phase, "uncertain");
    await assert.rejects(b.submit("again"), /uncertain/);
    await b.close();
  }
  assert.equal((await s.trace()).filter(w => w.method === "turn/start").length, 1);
});

test("unreviewable amendments stay denied and a delayed authorization cannot change the chosen decision", async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const s = await setup(t, {flags:"amendment",authorizer:async () => { await gate; return true; }});
  const a = await s.adapter();
  await a.submit("approve");
  await until(() => s.events.some(e => e.type === "agent.approval.requested"));
  const approvalId = String(s.events.find(e => e.type === "agent.approval.requested")!.payload.approvalId);
  const preview = a.getPendingApproval(approvalId)!;
  assert.equal(preview.canAccept, false);
  const decision = {approvalId,expectedDigest:preview.digest,actorId:"owner",decision:"decline" as "decline"|"accept"};
  await assert.rejects(a.decideApproval({...decision,decision:"accept"}), /cannot be accepted/);
  const request = a.decideApproval(decision);
  decision.decision = "accept";
  release();
  await request;
  await until(() => a.snapshot().phase === "interrupted");
  assert.deepEqual((await s.trace()).filter(w => w.result?.decision).map(w => w.result.decision), ["decline"]);
  await assert.rejects(a.decideApproval(decision), /matches/);
});


test("quota read is owner fenced, observes exhausted and normal reset without dispatch",async(t)=>{
  const s=await setup(t,{flags:"quota-chatgpt quota-reset"});
  const a=await s.adapter();
  assert.deepEqual(await a.readQuota(()=>false),{status:"unknown"});
  assert.ok(!(await s.trace()).some(w=>w.method==="account/rateLimits/read"));
  assert.equal((await a.readQuota(()=>true)).status,"exhausted");
  assert.equal(a.quotaSnapshot(()=>true).primary?.windowDurationMins,300);
  assert.deepEqual(a.quotaSnapshot(()=>false),{status:"unknown"});
  assert.doesNotMatch(JSON.stringify(a.quotaSnapshot(()=>true)),/PRIVATE_/);
  await until(()=>a.quotaSnapshot(()=>true).primary?.usedPercent===2);
  assert.equal(a.quotaSnapshot(()=>true).status,"available");
  const methods=(await s.trace()).map(w=>w.method);
  assert.equal(methods.filter(m=>m==="account/rateLimits/read").length,1);
  assert.ok(!methods.some(m=>m?.startsWith("turn/")||m?.includes("ResetCredit")));
});
test("account change invalidates in-flight quota response before publication",async(t)=>{
  const s=await setup(t,{flags:"quota-chatgpt quota-account-change"});
  const a=await s.adapter();
  assert.deepEqual(await a.readQuota(()=>true),{status:"unknown"});
  await until(()=>s.events.some(e=>e.type==="agent.authorization.changed"));
  assert.deepEqual(a.quotaSnapshot(()=>true),{status:"unknown"});
  await assert.rejects(a.submit("should not dispatch"),/not ready/);
  assert.ok(!(await s.trace()).some(w=>w.method?.startsWith("turn/")));
});
test("quota unknown, unsupported and API-key-only remain distinct",async(t)=>{
  for(const [flags,status,expectedReads] of [
    ["quota-chatgpt quota-invalid-data","unknown",1],
    ["quota-chatgpt quota-error","unknown",1],
    ["quota-chatgpt quota-unsupported","unsupported",1],
    ["","unsupported",0]
  ] as const) {
    const s=await setup(t,{flags});const a=await s.adapter();
    assert.equal((await a.readQuota(()=>true)).status,status);
    const wire=await s.trace();
    assert.equal(wire.filter(w=>w.method==="account/rateLimits/read").length,expectedReads);
    assert.ok(!wire.some(w=>w.method?.startsWith("turn/")));
  }
});
