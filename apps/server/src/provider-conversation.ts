import {validStreamId,streamText,streamBytes} from '../../../packages/voice-runtime/src/stream-types.ts';
import type {StreamScope} from '../../../packages/voice-runtime/src/stream-types.ts';

/** Scope and sequence are stamped by the trusted host, never provider JSON.
 * No transport, provider credentials, routes, tools or persistent transcripts. */
export type ConversationScope=Readonly<StreamScope & {sessionId:string;sourceGeneration:number}>;
export type Phase='connecting'|'listening'|'thinking'|'speaking'|'draining'|'interrupted'|'closed'|'error';
type Payload={kind:'status';phase:Phase}|{kind:'user-draft';text:string}|{kind:'assistant-text';text:string;delivery:'unverified'}|{kind:'audio';pcm:Uint8Array}|{kind:'interrupt';requireFreshSource:true};
export type ConversationEvent=Payload & {scope:ConversationScope;turn:number};
export interface ProviderFrame {scope:ConversationScope;sequence:number;payload:string|Uint8Array;}
const same=(a:ConversationScope,b:ConversationScope)=>a?.sessionId===b.sessionId&&a.projectId===b.projectId&&a.tenantId===b.tenantId&&a.actorId===b.actorId&&a.sourceGeneration===b.sourceGeneration;
const text=(v:unknown):v is string=>streamText(v)&&v.trim().length>0&&Buffer.byteLength(v,'utf8')<=4096;
const MAX_BUFFER=streamBytes(800),MAX_TOTAL=streamBytes(15000);

export class ProviderConversation {
  readonly #scope:ConversationScope;readonly #current:(scope:ConversationScope)=>boolean;
  readonly #clock:()=>number;readonly #start:number;#last:number;#observed:number;
  #phase:Phase='connecting';#queue:ConversationEvent[]=[];#buffered=0;#sequence=0;#turn=0;
  #welcomed=false;#user?:string;#assistant?:string;#replyBytes=0;#totalBytes=0;
  constructor(opts:{scope:ConversationScope;confirmSynthetic:true;current:(scope:ConversationScope)=>boolean;clock?:()=>number}){
    const s=opts.scope;
    if(opts.confirmSynthetic!==true||!s||![s.projectId,s.tenantId,s.actorId,s.sessionId].every(validStreamId)||!Number.isSafeInteger(s.sourceGeneration)||s.sourceGeneration<1)throw Error('Scoped synthetic confirmation required.');
    this.#scope=Object.freeze({...s});this.#current=opts.current;this.#clock=opts.clock??Date.now;
    this.#start=this.#last=this.#observed=this.#clock();if(!this.#guard())throw Error('Current owner scope required.');
  }
  #clear(){for(const e of this.#queue)if(e.kind==='audio')e.pcm.fill(0);this.#queue=[];this.#buffered=0;this.#user=undefined;this.#assistant=undefined;}
  #end(phase:'closed'|'error'){this.#clear();this.#phase=phase;}
  #guard(){
    if(this.#phase==='closed'||this.#phase==='error')return false;
    try{
      if(this.#current(this.#scope)!==true){this.#end('closed');return false;}
      const now=this.#clock();if(!Number.isFinite(now)||now<this.#observed){this.#end('error');return false;}
      this.#observed=now;if(now-this.#start>=60000||now-this.#last>=10000){this.#end('closed');return false;}
      return true;
    }catch{this.#end('closed');return false;}
  }
  snapshot(){this.#guard();return Object.freeze({phase:this.#phase,turn:this.#turn,queuedAudioBytes:this.#buffered});}
  close(){this.#end('closed');}
  #push(e:Payload){if(this.#queue.length>=64)throw Error();this.#queue.push({...e,scope:this.#scope,turn:this.#turn});}
  #status(phase:Phase){this.#phase=phase;this.#push({kind:'status',phase});this.#last=this.#observed;}
  receive(frame:ProviderFrame){
    if(!this.#guard()||this.#phase==='interrupted'||!frame||!same(frame.scope,this.#scope))return;
    if(!Number.isSafeInteger(frame.sequence)||frame.sequence<1){this.#end('error');return;}
    if(frame.sequence<=this.#sequence)return;
    if(frame.sequence!==this.#sequence+1){this.#end('error');return;}
    this.#sequence=frame.sequence;
    try{
      if(frame.payload instanceof Uint8Array){
        const n=frame.payload.length;
        if(this.#phase!=='speaking'||!n||n%2||n+this.#buffered>MAX_BUFFER||n+this.#totalBytes>MAX_TOTAL)throw Error();
        this.#push({kind:'audio',pcm:new Uint8Array(frame.payload)});this.#buffered+=n;this.#replyBytes+=n;this.#totalBytes+=n;this.#last=this.#observed;return;
      }
      if(typeof frame.payload!=='string'||Buffer.byteLength(frame.payload,'utf8')>16384)throw Error();
      const v=JSON.parse(frame.payload);if(!v||typeof v!=='object'||Array.isArray(v))throw Error();
      if(v.type==='Error'){this.#end('error');return;}
      if(v.type==='Welcome'){if(this.#welcomed||this.#phase!=='connecting'||!validStreamId(v.request_id))throw Error();this.#welcomed=true;this.#last=this.#observed;return;}
      if(v.type==='SettingsApplied'){if(!this.#welcomed||this.#phase!=='connecting')throw Error();this.#status('listening');return;}
      if(this.#phase==='connecting')throw Error();
      if(v.type==='Warning'||v.type==='LatencyReport')return;
      if(v.type==='AgentThinking'){
        // The documented speculative window may precede confirmed user
        // ConversationText. Observe only the event on an active pending turn:
        // stay listening, publish no reasoning/status, renew no idle deadline.
        if(this.#phase!=='thinking'&&!(this.#phase==='listening'&&this.#turn>0&&this.#user===undefined))throw Error();
        return;
      }
      if(v.type==='UserStartedSpeaking'){
        if(['thinking','speaking','draining'].includes(this.#phase)){
          // Untagged provider PCM cannot be attributed across an interruption.
          this.#clear();this.#phase='interrupted';this.#push({kind:'interrupt',requireFreshSource:true});return;
        }
        if(this.#phase!=='listening')throw Error();
        // A resumed speculative turn has no confirmed text or audio to
        // release. It remains pending, as does an ordinary duplicate start.
        if(this.#turn&&!this.#user)return;
        if(this.#turn>=8){this.#end('closed');return;}
        this.#turn++;this.#user=undefined;this.#assistant=undefined;this.#replyBytes=0;this.#status('listening');return;
      }
      if(v.type==='ConversationText'){
        // The fixed English, non-Think-Live protocol supports only standard
        // ConversationText. Reject unrecognized fields or a nondefault
        // conversational behavior instead of interpreting a partial as final.
        if(!this.#turn||!text(v.content)||
           Object.keys(v).some(k=>!['type','role','content','conversational_behavior'].includes(k))||
           (v.conversational_behavior!==undefined&&v.conversational_behavior!=='default'))throw Error();
        if(v.role==='user'){
          if(this.#user!==undefined){if(this.#user===v.content)return;throw Error();}
          if(this.#phase!=='listening')throw Error();
          this.#user=v.content;this.#push({kind:'user-draft',text:v.content});this.#status('thinking');return;
        }
        if(v.role==='assistant'){
          if(!this.#user||!['thinking','speaking','draining'].includes(this.#phase))throw Error();
          if(this.#assistant!==undefined){if(this.#assistant===v.content)return;throw Error();}
          this.#assistant=v.content;this.#push({kind:'assistant-text',text:v.content,delivery:'unverified'});this.#last=this.#observed;return;
        }
        throw Error();
      }
      if(v.type==='AgentStartedSpeaking'){if(this.#phase!=='thinking'||!this.#user)throw Error();this.#status('speaking');return;}
      if(v.type==='AgentAudioDone'){if(this.#phase!=='speaking'||!this.#replyBytes)throw Error();this.#status('draining');return;}
      throw Error(); // Includes function calls, generic settings and tool requests.
    }catch{this.#end('error');}
  }
  /** Trusted playback acknowledgement; provider wire completion isn't drain. */
  playbackDrained(scope:ConversationScope,turn:number){
    if(!this.#guard()||!same(scope,this.#scope)||turn!==this.#turn||this.#phase!=='draining'||this.#buffered!==0)return false;
    try{this.#status('listening');return true;}catch{this.#end('error');return false;}
  }
  /** Caller must clear already-released playback on revocation/interruption. */
  take(scope:ConversationScope){
    if(!this.#guard()||!same(scope,this.#scope))return;
    const e=this.#queue.shift();if(e?.kind==='audio')this.#buffered-=e.pcm.length;return e;
  }
}
