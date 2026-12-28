import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { parseJson, type Event } from '@merlin/protocol';
import { check, digest, id, parseAgent, parseWorkspace, type Workspace } from './boundary.ts';
import type { Command, Host, Receipt } from './types.ts';

/** Private opt-in synthetic checkpoint fixture only; no Core route,
 * provider, subprocess, shell, arbitrary instructions or real artifacts. */
export const FIXTURE_CHECKPOINT = 'Check the fixed synthetic workspace checkpoint';
const WORKER = 'checkpoint-worker', RESOURCE = 'fixture-workspace', CAPABILITY = 'checkpoint';
const SESSION = 'checkpoint-session', THREAD = 'checkpoint-thread';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.int().nonnegative();
const opaque = z.string().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/);
const scope = z.strictObject({ tenantId:id, projectId:id, actorId:id });
export type FixtureScope = Readonly<z.infer<typeof scope>>;
const grantId = z.uuid(); // Scheduler creates an immutable UUID with its first journal generation.
const fence = z.strictObject({ grantId,generation:z.int().positive(), binding:hash, workerId:z.literal(WORKER),
  resource:z.literal(RESOURCE), expiresAt:z.int().positive() });
const base = { requestId:hash,jobId:id,projectId:id,projectRevision:revision,basis:hash,
  capability:z.literal(CAPABILITY),fence };
const session = { sessionId:z.literal(SESSION),threadId:z.literal(THREAD) };
const command = z.discriminatedUnion('kind',[
  z.strictObject({...base,kind:z.literal('open'),workerId:z.literal(WORKER)}),
  z.strictObject({...base,...session,kind:z.literal('submit'),previousTurnId:opaque.nullable(),
    prompt:z.literal(FIXTURE_CHECKPOINT),target:z.null(),selection:z.null()}),
  z.strictObject({...base,...session,kind:z.literal('interrupt'),expectedTurnId:opaque}),
]);
type FixedCommand = z.infer<typeof command>;
const limits = z.strictObject({ scope,grantId,expiresAt:z.int().positive(),maxAdmissions:z.int().min(1).max(32),
  maxInterrupts:z.int().min(1).max(8) });
type Config = z.infer<typeof limits>;
type FixedReceipt = Extract<Receipt,{status:'accepted'}>;
type Wire = { schema:'scheduled-fixture-v2';scope:FixtureScope;command:FixedCommand };
export function scheduledFixtureWire(s:FixtureScope, raw:unknown) {
  const scoped=scope.parse(parseJson(s)),c=command.parse(parseJson(raw));
  check(c.projectId===scoped.projectId,'foreign_fixture_scope');
  const wire:Wire={schema:'scheduled-fixture-v2',scope:scoped,command:c};
  return {wire,fingerprint:digest(wire)};
}
const fixedAgent = z.strictObject({
  sessionId:z.literal(SESSION),projectId:id,workerId:z.literal(WORKER),threadId:z.literal(THREAD),
  activeTurnId:opaque.nullable(),lastTurnId:opaque.nullable(),
  phase:z.enum(['idle','running','cancel-requested','completed','interrupted']),
  connection:z.literal('attached'),mode:z.literal('fixture'),queue:z.array(z.never()).max(0),
});
const recordSchema = z.strictObject({
  wire:z.strictObject({schema:z.literal('scheduled-fixture-v2'),scope,command}),
  fingerprint:hash,
  receipt:z.strictObject({status:z.literal('accepted'),requestId:hash,agent:fixedAgent,turnId:opaque.optional()}),
});
type RecordValue={wire:Wire;fingerprint:string;receipt:FixedReceipt};
type TerminalIdentity={requestId:string;jobId:string;sessionId:string;threadId:string;turnId:string};
type TerminalEvidence=TerminalIdentity & {schema:'synthetic-checkpoint-v2';receiptFingerprint:string;terminal:'completed'|'interrupted';cursor:number};
const terminalIdentity=z.strictObject({requestId:hash,jobId:id,sessionId:z.literal(SESSION),threadId:z.literal(THREAD),turnId:opaque});
const terminalSchema=terminalIdentity.extend({schema:z.literal('synthetic-checkpoint-v2'),receiptFingerprint:hash,terminal:z.enum(['completed','interrupted']),cursor:z.int().positive()});
export interface ScheduledFixtureOptions {
  enabled:true;mode:'local-synthetic';db:DatabaseSync;scope:FixtureScope;
  grantId:string;expiresAt:number;maxAdmissions:number;maxInterrupts:number;
  /** Trusted synchronous host callbacks, never browser or model authorization. */
  currentOwner:(s:FixtureScope)=>boolean;
  currentFence:(c:Command)=>boolean;
  now?:()=>number;
}
const permitted=(fn:()=>boolean)=>{try{return fn()===true;}catch{return false;}};
const unknown=():Receipt=>({status:'unknown'});
const rejected=(requestId:string,code:'denied'|'stale'|'invalid'|'unavailable'):Receipt=>({status:'rejected',requestId,code});

/**
 * One canonical local synthetic checkpoint authority. A durable accepted
 * receipt and the deterministic state transition commit atomically. This
 * does not replace Core v1 receipts or implement preview/publication joins.
 */
export class ScheduledFixtureHost implements Host {
  readonly actorId:string;readonly projectId:string;
  readonly #db:DatabaseSync;readonly #config:Readonly<Config>;
  readonly #owner:ScheduledFixtureOptions['currentOwner'];readonly #fence:ScheduledFixtureOptions['currentFence'];readonly #clock:()=>number;
  #listener?: (event:Event)=>void;
  constructor(o:ScheduledFixtureOptions){
    check(o.enabled===true&&o.mode==='local-synthetic'&&typeof o.currentOwner==='function'&&typeof o.currentFence==='function','fixture_host_disabled');
    const config=limits.parse(parseJson({scope:o.scope,grantId:o.grantId,expiresAt:o.expiresAt,maxAdmissions:o.maxAdmissions,maxInterrupts:o.maxInterrupts}));
    this.#config=Object.freeze({...config,scope:Object.freeze(config.scope)});
    this.actorId=config.scope.actorId;this.projectId=config.scope.projectId;this.#db=o.db;this.#owner=o.currentOwner;this.#fence=o.currentFence;this.#clock=o.now??Date.now;
    this.#tx(()=>{
      const tables=this.#db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      check(tables.every(t=>['scheduled_fixture_meta','scheduled_fixture_receipts','scheduled_fixture_terminal'].includes(String(t.name))),'dedicated_fixture_db_required');
      this.#db.exec(`
        CREATE TABLE IF NOT EXISTS scheduled_fixture_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), config TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS scheduled_fixture_receipts(request_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS scheduled_fixture_terminal(turn_id TEXT PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,body TEXT NOT NULL);
      `);
      const existing=this.#db.prepare('SELECT config FROM scheduled_fixture_meta WHERE singleton=1').get();
      const encoded=JSON.stringify(this.#config);
      if(existing)check(existing.config===encoded,'fixture_grant_changed');
      else{
        check(this.#authorized(),'owner_required');
        const now=this.#clock();check(Number.isSafeInteger(now)&&now>=0&&now<config.expiresAt&&config.expiresAt-now<=86_400_000,'fixture_grant_expired');
        const state:Workspace={project:{id:this.projectId,title:'Synthetic coding checkpoint',revision:0},cursor:0,agents:[],surfaces:[],requirements:[]};
        this.#db.prepare('INSERT INTO scheduled_fixture_meta VALUES(1,?,?,?)').run(encoded,JSON.stringify(state),now);
      }
    });
  }
  #tx<T>(fn:()=>T):T {this.#db.exec('BEGIN IMMEDIATE');try{const v=fn();this.#db.exec('COMMIT');return v;}catch(e){try{this.#db.exec('ROLLBACK');}catch{}throw e;}}
  #authorized(){return permitted(()=>this.#owner(this.#config.scope));}
  #state(){const row=this.#db.prepare('SELECT state,at FROM scheduled_fixture_meta WHERE singleton=1').get()!;return {workspace:parseWorkspace(JSON.parse(String(row.state)),this.projectId),at:Number(row.at)};}
  #now(prior:number){const n=this.#clock();check(Number.isSafeInteger(n)&&n>=prior,'fixture_clock_regressed');return n;}
  #save(w:Workspace,at:number){this.#db.prepare('UPDATE scheduled_fixture_meta SET state=?,at=? WHERE singleton=1').run(JSON.stringify(w),at);}
  #notify(w:Workspace,at:number){
    // Committed, redacted wake hint only. The coordinator re-reads canonical state.
    try{this.#listener?.({id:'fixture-change-'+w.cursor,projectId:this.projectId,seq:w.cursor,timestamp:new Date(at).toISOString(),
      type:'fixture.checkpoint.changed',source:'system',payload:{mode:'local-synthetic'}});}catch{/* A failed hint cannot undo a committed receipt. */}
  }
  subscribe(notice:(event:Event)=>void){check(!this.#listener,'fixture_listener_exists');this.#listener=notice;return()=>{if(this.#listener===notice)this.#listener=undefined;};}
  read(signal:AbortSignal):Workspace {signal.throwIfAborted();check(this.#authorized(),'owner_required');return this.#state().workspace;}
  #record(requestId:string):RecordValue|undefined {
    const row=this.#db.prepare('SELECT * FROM scheduled_fixture_receipts WHERE request_id=?').get(requestId);
    if(!row)return;
    const r=recordSchema.parse(JSON.parse(String(row.body)));
    const {wire,fingerprint}=scheduledFixtureWire(this.#config.scope,r.wire.command);
    check(r.wire.schema===wire.schema&&digest(r.wire)===digest(wire)&&r.fingerprint===fingerprint&&row.fingerprint===fingerprint&&
      row.kind===wire.command.kind&&wire.command.requestId===requestId&&wire.command.fence.grantId===this.#config.grantId,'fixture_receipt_binding');
    const receipt=r.receipt;
    check(receipt.status==='accepted'&&receipt.requestId===requestId,'fixture_receipt_identity');
    const a=parseAgent(receipt.agent,this.projectId),c=wire.command;
    check(a.mode==='fixture'&&a.workerId===WORKER&&a.sessionId===SESSION&&a.threadId===THREAD,'fixture_receipt_scope');
    if(c.kind==='open')check(a.phase==='idle'&&!a.activeTurnId&&receipt.turnId===undefined,'fixture_open_receipt');
    if(c.kind==='submit')check(a.phase==='running'&&!!receipt.turnId&&a.activeTurnId===receipt.turnId&&receipt.turnId!==c.previousTurnId,'fixture_submit_receipt');
    if(c.kind==='interrupt')check(a.phase==='cancel-requested'&&receipt.turnId===c.expectedTurnId&&a.activeTurnId===c.expectedTurnId,'fixture_interrupt_receipt');
    return {wire,fingerprint,receipt:{status:'accepted',requestId,agent:a,...(receipt.turnId?{turnId:receipt.turnId}:{})}};
  }
  lookup(raw:Command,signal:AbortSignal):Receipt {
    try{
      signal.throwIfAborted();if(!this.#authorized())return unknown();
      const original=scheduledFixtureWire(this.#config.scope,raw);
      if(original.wire.command.fence.grantId!==this.#config.grantId)return unknown();
      const saved=this.#record(original.wire.command.requestId);
      return saved&&saved.fingerprint===original.fingerprint&&this.#authorized()?structuredClone(saved.receipt):unknown();
    }catch{return unknown();}
  }
  execute(raw:Command,signal:AbortSignal):Receipt {
    let proposed:ReturnType<typeof scheduledFixtureWire>;
    try{proposed=scheduledFixtureWire(this.#config.scope,raw);}catch{return typeof raw?.requestId==='string'&&hash.safeParse(raw.requestId).success?rejected(raw.requestId,'invalid'):unknown();}
    const {wire,fingerprint}=proposed,c=wire.command;
    try{
      const result=this.#tx(()=>{
        const {workspace:w,at}=this.#state(),now=this.#now(at);
        if(signal.aborted||!this.#authorized()||!permitted(()=>this.#fence(structuredClone(c))))return {receipt:rejected(c.requestId,'denied')};
        if(c.fence.grantId!==this.#config.grantId||c.fence.expiresAt!==this.#config.expiresAt||c.projectRevision!==w.project.revision||
          (c.kind!=='interrupt'&&now>=this.#config.expiresAt))return {receipt:rejected(c.requestId,'stale')};
        // A duplicate or ambiguous admission never executes again. Lookup is
        // the only path for authoritative historical reconciliation.
        if(this.#record(c.requestId))return {receipt:unknown()};
        const count=Number(this.#db.prepare(c.kind==='interrupt'?
          "SELECT count(*) n FROM scheduled_fixture_receipts WHERE kind='interrupt'":
          "SELECT count(*) n FROM scheduled_fixture_receipts WHERE kind!='interrupt'").get()!.n);
        if(count>=(c.kind==='interrupt'?this.#config.maxInterrupts:this.#config.maxAdmissions))return {receipt:rejected(c.requestId,'unavailable')};
        let a=w.agents[0],turnId:string|undefined;
        if(c.kind==='open'){
          if(a)return {receipt:rejected(c.requestId,'stale')};
          a={workerId:WORKER,projectId:this.projectId,sessionId:SESSION,threadId:THREAD,phase:'idle',connection:'attached',mode:'fixture',queue:[],activeTurnId:null,lastTurnId:null};
          w.agents.push(a);
        }else{
          if(!a||a.sessionId!==c.sessionId||a.threadId!==c.threadId)return {receipt:rejected(c.requestId,'stale')};
          if(c.kind==='submit'){
            if(a.activeTurnId||!['idle','completed','interrupted'].includes(a.phase)||a.lastTurnId!==c.previousTurnId)return {receipt:rejected(c.requestId,'stale')};
            turnId='fixture-turn-'+(w.cursor+1);a.activeTurnId=turnId;a.phase='running';
          }else{
            if(a.phase!=='running'||a.activeTurnId!==c.expectedTurnId)return {receipt:rejected(c.requestId,'stale')};
            turnId=c.expectedTurnId;a.phase='cancel-requested';
          }
        }
        // Fresh owner and exact pending coordinator admission rechecked at the
        // atomic fixture effect; no asynchronous/external execution exists.
        if(signal.aborted||!this.#authorized()||!permitted(()=>this.#fence(structuredClone(c))))return {receipt:rejected(c.requestId,'denied')};
        const committedAt=this.#now(now);
        if(c.kind!=='interrupt'&&committedAt>=this.#config.expiresAt)return {receipt:rejected(c.requestId,'stale')};
        const receipt:FixedReceipt={status:'accepted',requestId:c.requestId,agent:structuredClone(a),...(turnId?{turnId}:{})};
        const record:RecordValue={wire,fingerprint,receipt};recordSchema.parse(record);
        w.cursor++;this.#save(w,committedAt);
        this.#db.prepare('INSERT INTO scheduled_fixture_receipts VALUES(?,?,?,?)').run(c.requestId,fingerprint,c.kind,JSON.stringify(record));
        return {receipt,w,now:committedAt};
      });
      if(result.w)this.#notify(result.w,result.now!);
      return structuredClone(result.receipt);
    }catch{return unknown();}
  }
  #terminalSource(raw:TerminalIdentity){
    const identity=terminalIdentity.parse(parseJson(raw)),saved=this.#record(identity.requestId);
    check(saved&&saved.wire.command.kind==='submit'&&saved.wire.command.jobId===identity.jobId&&
      saved.receipt.turnId===identity.turnId&&saved.receipt.agent.sessionId===identity.sessionId&&saved.receipt.agent.threadId===identity.threadId,'foreign_terminal');
    return {identity,saved};
  }
  /** Explicit synthetic local observation. No caller-supplied verdict or
   * artifact: terminal derives only from the exact canonical fixture turn. */
  observeTerminal(raw:TerminalIdentity):TerminalEvidence {
    const result=this.#tx(()=>{
      check(this.#authorized(),'owner_required');
      const {identity,saved}=this.#terminalSource(raw),{workspace:w,at}=this.#state(),now=this.#now(at);
      const a=w.agents[0];
      check(a&&a.activeTurnId===identity.turnId&&['running','cancel-requested'].includes(a.phase),'stale_terminal');
      const terminal=a.phase==='cancel-requested'?'interrupted':'completed';
      a.activeTurnId=null;a.lastTurnId=identity.turnId;a.phase=terminal;w.cursor++;
      const proof:TerminalEvidence={...identity,schema:'synthetic-checkpoint-v2',receiptFingerprint:saved.fingerprint,terminal,cursor:w.cursor};
      this.#save(w,now);
      this.#db.prepare('INSERT INTO scheduled_fixture_terminal VALUES(?,?,?)').run(identity.turnId,identity.requestId,JSON.stringify(proof));
      return {proof,w,now};
    });
    this.#notify(result.w,result.now);return structuredClone(result.proof);
  }
  /** Historical checkpoint evidence, never a preview or verification verdict. */
  terminalEvidence(raw:TerminalIdentity):TerminalEvidence|null {
    try{
      if(!this.#authorized())return null;
      const {identity,saved}=this.#terminalSource(raw);
      const row=this.#db.prepare('SELECT * FROM scheduled_fixture_terminal WHERE turn_id=? AND request_id=?').get(identity.turnId,identity.requestId);
      if(!row)return null;
      const p=terminalSchema.parse(JSON.parse(String(row.body)));
      check(p.schema==='synthetic-checkpoint-v2'&&p.receiptFingerprint===saved.fingerprint&&
        digest(terminalIdentity.parse({requestId:p.requestId,jobId:p.jobId,sessionId:p.sessionId,threadId:p.threadId,turnId:p.turnId}))===digest(identity)&&
        ['completed','interrupted'].includes(p.terminal)&&Number.isSafeInteger(p.cursor)&&p.cursor>0&&p.cursor<=this.#state().workspace.cursor,'terminal_evidence_binding');
      return this.#authorized()?{...identity,schema:'synthetic-checkpoint-v2',receiptFingerprint:saved.fingerprint,terminal:p.terminal,cursor:p.cursor}:null;
    }catch{return null;}
  }
}
