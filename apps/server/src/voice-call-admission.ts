import type {DatabaseSync} from 'node:sqlite';
import {validStreamId} from '../../../packages/voice-runtime/src/stream-types.ts';
import type {ConversationScope} from './provider-conversation.ts';

/** Dedicated offline broker ledger, not an endpoint, provider or task scheduler. */
export type VoiceCallScope=Readonly<ConversationScope & {consentId:string;consentRevision:number}>;
export interface SyntheticAllowance {
  id:string;evidenceId:string;verifiedNoCharge:true;expiresAt:number;
  totalMs:number;maxCallMs:number;maxConcurrent:number;leaseMs:number;
}
export interface VoiceCallLease {readonly fence:number;readonly scope:VoiceCallScope;readonly reservedMs:number;readonly hardDeadline:number;}
export interface VoiceCallGateOptions {
  enabled:true;mode:'local-synthetic';db:DatabaseSync;allowance:SyntheticAllowance;
  /** Trusted, synchronous host checks; not browser/provider claims. */
  verifyAllowance:(allowance:Readonly<SyntheticAllowance>)=>boolean;
  current:(scope:VoiceCallScope)=>boolean;
  /** Only independent transport closure observation, bound to exact fence. */
  verifyDisconnected:(lease:VoiceCallLease)=>boolean;
  clock?:()=>number;
}
type Status='held'|'stopping'|'uncertain'|'closed';
type Row={fence:number;scope:string;reserved_ms:number;hard_deadline:number;lease_until:number;status:Status;uncertain:number};
const safe=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const check=(fn:()=>boolean)=>{try{return fn()===true;}catch{return false;}};
function scopeOf(s:VoiceCallScope):VoiceCallScope {
  if(!s||![s.projectId,s.tenantId,s.actorId,s.sessionId,s.consentId].every(validStreamId)||
    !safe(s.sourceGeneration,1,Number.MAX_SAFE_INTEGER)||!safe(s.consentRevision,1,Number.MAX_SAFE_INTEGER))throw Error('Invalid voice scope.');
  return Object.freeze({projectId:s.projectId,tenantId:s.tenantId,actorId:s.actorId,sessionId:s.sessionId,sourceGeneration:s.sourceGeneration,consentId:s.consentId,consentRevision:s.consentRevision});
}
function allowanceOf(a:SyntheticAllowance):Readonly<SyntheticAllowance>{
  if(!a||a.verifiedNoCharge!==true||!validStreamId(a.id)||!validStreamId(a.evidenceId)||
    !safe(a.expiresAt,1,Number.MAX_SAFE_INTEGER)||!safe(a.totalMs,100,86_400_000)||
    !safe(a.maxCallMs,100,Math.min(60_000,a.totalMs))||!safe(a.maxConcurrent,1,8)||
    !safe(a.leaseMs,50,Math.min(10_000,a.maxCallMs)))throw Error('Explicit bounded synthetic allowance required.');
  return Object.freeze({id:a.id,evidenceId:a.evidenceId,verifiedNoCharge:true,expiresAt:a.expiresAt,totalMs:a.totalMs,maxCallMs:a.maxCallMs,maxConcurrent:a.maxConcurrent,leaseMs:a.leaseMs});
}
const leaseOf=(r:Row):VoiceCallLease=>Object.freeze({fence:r.fence,scope:scopeOf(JSON.parse(r.scope)),reservedMs:r.reserved_ms,hardDeadline:r.hard_deadline});

/** One immutable allowance per dedicated database. Whole requested time is
 * charged at admission; no refund based on an unverified disconnect/duration.
 * An uncertain source keeps its aggregate slot until observed termination. */
export class LocalVoiceCallGate {
  readonly #db:DatabaseSync;readonly #allowance:Readonly<SyntheticAllowance>;
  readonly #verifyAllowance:VoiceCallGateOptions['verifyAllowance'];readonly #current:VoiceCallGateOptions['current'];
  readonly #verifyDisconnected:VoiceCallGateOptions['verifyDisconnected'];readonly #clock:()=>number;
  #stops=new Map<number,()=>void>();
  constructor(o:VoiceCallGateOptions){
    if(o.enabled!==true||o.mode!=='local-synthetic'||typeof o.verifyAllowance!=='function'||typeof o.current!=='function'||typeof o.verifyDisconnected!=='function')throw Error('Local synthetic voice gate is disabled.');
    this.#allowance=allowanceOf(o.allowance);this.#db=o.db;this.#verifyAllowance=o.verifyAllowance;this.#current=o.current;this.#verifyDisconnected=o.verifyDisconnected;this.#clock=o.clock??Date.now;
    // Dedicated database only; never initialize this through Core.
    this.#db.exec('PRAGMA busy_timeout=5000;');
    this.#tx(()=>{
      const tables=this.#db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      if(tables.some(t=>!['local_voice_allowance','local_voice_leases'].includes(String(t.name))))throw Error('Voice ledger must use a dedicated local database.');
      this.#db.exec(`
        CREATE TABLE IF NOT EXISTS local_voice_allowance(id INTEGER PRIMARY KEY CHECK(id=1),config TEXT NOT NULL,last_clock INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS local_voice_leases(
          fence INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT NOT NULL,tenant TEXT NOT NULL,owner TEXT NOT NULL,project TEXT NOT NULL,
          session TEXT NOT NULL,generation INTEGER NOT NULL,reserved_ms INTEGER NOT NULL,hard_deadline INTEGER NOT NULL,
          lease_until INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN ('held','stopping','uncertain','closed')),
          uncertain INTEGER NOT NULL CHECK(uncertain IN (0,1)),
          UNIQUE(tenant,owner,project,session,generation)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS local_voice_one_owner ON local_voice_leases(tenant,owner) WHERE status!='closed';
      `);
      const encoded=JSON.stringify(this.#allowance),row=this.#db.prepare('SELECT config FROM local_voice_allowance WHERE id=1').get();
      if(row){if(row.config!==encoded)throw Error('Allowance cannot be changed or reset.');}
      else{
        if(!check(()=>this.#verifyAllowance(this.#allowance)))throw Error('No verified synthetic no-charge allowance.');
        const n=this.#clock();
        if(!safe(n,0,this.#allowance.expiresAt-1))throw Error('Allowance expired.');
        this.#db.prepare('INSERT INTO local_voice_allowance VALUES(1,?,?)').run(encoded,n);
      }
    });
  }
  #tx<T>(fn:()=>T):T {
    this.#db.exec('BEGIN IMMEDIATE');
    try{const v=fn();this.#db.exec('COMMIT');return v;}catch(e){try{this.#db.exec('ROLLBACK');}catch{}throw e;}
  }
  #now():number|null{
    let n:number;try{n=this.#clock();}catch{return null;}
    const old=Number(this.#db.prepare('SELECT last_clock FROM local_voice_allowance WHERE id=1').get()?.last_clock);
    if(!safe(n,old,Number.MAX_SAFE_INTEGER))return null;
    this.#db.prepare('UPDATE local_voice_allowance SET last_clock=? WHERE id=1').run(n);return n;
  }
  #rows(){return this.#db.prepare("SELECT * FROM local_voice_leases WHERE status!='closed'").all() as unknown as Row[];}
  #match(l:VoiceCallLease):Row|undefined{
    try{
      if(!l||!safe(l.fence,1,Number.MAX_SAFE_INTEGER))return;
      const row=this.#db.prepare('SELECT * FROM local_voice_leases WHERE fence=?').get(l.fence) as unknown as Row|undefined;
      return row&&row.scope===JSON.stringify(scopeOf(l.scope))&&row.reserved_ms===l.reservedMs&&row.hard_deadline===l.hardDeadline?row:undefined;
    }catch{return;}
  }
  #update(row:Row,status:Status,uncertain=0){this.#db.prepare('UPDATE local_voice_leases SET status=?,uncertain=MAX(uncertain,?) WHERE fence=?').run(status,uncertain,row.fence);}
  #valid(row:Row,now:number|null){
    return now!==null&&now<this.#allowance.expiresAt&&now<row.lease_until&&now<row.hard_deadline&&
      check(()=>this.#verifyAllowance(this.#allowance))&&check(()=>this.#current(leaseOf(row).scope));
  }
  #stop(fence:number){
    const stop=this.#stops.get(fence);if(!stop)return;this.#stops.delete(fence);
    try{stop();}catch{
      // Unknown termination outcome retains the entire reservation and slot.
      this.#tx(()=>{const row=this.#db.prepare('SELECT * FROM local_voice_leases WHERE fence=?').get(fence) as unknown as Row|undefined;if(row&&row.status!=='closed')this.#update(row,'uncertain',1);});
    }
  }
  /** Trusted owner host supplies termination hook before opening a source. */
  admit(scope:VoiceCallScope,requestedMs:number,terminate:()=>void):VoiceCallLease|null{
    const s=scopeOf(scope);
    if(!safe(requestedMs,100,this.#allowance.maxCallMs)||typeof terminate!=='function')return null;
    this.sweep();
    const row=this.#tx(()=>{
      const now=this.#now();
      if(now===null||requestedMs>this.#allowance.expiresAt-now||!check(()=>this.#verifyAllowance(this.#allowance))||!check(()=>this.#current(s)))return null;
      const usage=this.#db.prepare("SELECT COALESCE(SUM(reserved_ms),0) AS total, SUM(CASE WHEN status!='closed' THEN 1 ELSE 0 END) AS slots FROM local_voice_leases").get()!;
      if(Number(usage.total)+requestedMs>this.#allowance.totalMs||Number(usage.slots)>=this.#allowance.maxConcurrent)return null;
      const deadline=now+requestedMs,leaseUntil=Math.min(deadline,now+this.#allowance.leaseMs);
      const added=this.#db.prepare(`INSERT OR IGNORE INTO local_voice_leases(scope,tenant,owner,project,session,generation,reserved_ms,hard_deadline,lease_until,status,uncertain)
      VALUES(?,?,?,?,?,?,?,?,?,'held',0)`).run(JSON.stringify(s),s.tenantId,s.actorId,s.projectId,s.sessionId,s.sourceGeneration,requestedMs,deadline,leaseUntil);
      if(Number(added.changes)!==1)return null;
      return this.#db.prepare('SELECT * FROM local_voice_leases WHERE fence=?').get(added.lastInsertRowid) as unknown as Row;
    });
    if(!row)return null;
    this.#stops.set(row.fence,terminate);return leaseOf(row);
  }
  /** Check before opening, every send and every release. Renewal cannot extend
   * the hard call limit or revive a fenced/expired lease. */
  allowIO(lease:VoiceCallLease,renew=false):boolean {
    const ok=this.#tx(()=>{
      const row=this.#match(lease);if(!row||row.status!=='held'||!this.#stops.has(row.fence))return false;
      const now=this.#now();
      if(!this.#valid(row,now)){this.#update(row,'uncertain',1);return false;}
      if(renew)this.#db.prepare('UPDATE local_voice_leases SET lease_until=? WHERE fence=?').run(Math.min(row.hard_deadline,now!+this.#allowance.leaseMs),row.fence);
      return true;
    });
    // Only an exact matching lease can close its own in-process source.
    if(!ok&&this.#match(lease))this.#stop(lease.fence);
    return ok;
  }
  /** Owner hangup/revocation may stop without current consent; cleanup must
   * remain possible after auth disappears. Never grants further IO. */
  requestStop(lease:VoiceCallLease):boolean {
    const ok=this.#tx(()=>{
      const row=this.#match(lease);if(!row||row.status==='closed')return false;
      if(row.status==='held')this.#update(row,'stopping');return true;
    });
    if(ok)this.#stop(lease.fence);return ok;
  }
  /** Trusted host polls this even with no media. No slot is released by expiry. */
  sweep(){
    const stop=this.#tx(()=>{
      const now=this.#now(),ids:number[]=[];
      for(const row of this.#rows()){
        if(row.status!=='uncertain'&&!this.#valid(row,now)){this.#update(row,'uncertain',1);row.status='uncertain';}
        if(row.status!=='held')ids.push(row.fence);
      }
      return ids;
    });
    for(const id of stop)this.#stop(id);
  }
  /** Closure acknowledgement is independent of current owner auth, but must
   * be verified by trusted transport observation of this exact durable fence. */
  observeDisconnect(lease:VoiceCallLease):boolean {
    const ok=this.#tx(()=>{
      const row=this.#match(lease);if(!row)return false;
      if(row.status==='closed')return true;
      if(!check(()=>this.#verifyDisconnected(leaseOf(row))))return false;
      this.#update(row,'closed',this.#valid(row,this.#now())?0:1);return true;
    });
    if(ok)this.#stops.delete(lease.fence);return ok;
  }
  /** Private trusted host aggregate, no secret, transcript or audio. */
  totals(){
    const r=this.#db.prepare(`SELECT COALESCE(SUM(reserved_ms),0) AS reserved,COALESCE(SUM(CASE WHEN status!='closed' THEN 1 ELSE 0 END),0) AS occupied,
      COALESCE(SUM(CASE WHEN uncertain=1 THEN reserved_ms ELSE 0 END),0) AS uncertain FROM local_voice_leases`).get()!;
    return Object.freeze({reservedMs:Number(r.reserved),remainingMs:this.#allowance.totalMs-Number(r.reserved),occupiedSlots:Number(r.occupied),uncertainMs:Number(r.uncertain)});
  }
}
