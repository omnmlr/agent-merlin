import { CoreError, fail } from './errors.ts';
import { isObject } from './validation.ts';

// Only the operator may enable this transport. The model service is fixed to
// loopback and is not a provider API or an arbitrary HTTP proxy.
export const LOCAL_CPU_MODEL='merlin-local';
export const LOCAL_CPU_LIMITS=Object.freeze({attempts:12,timeoutMs:30_000,maxOutputTokens:128,maxInputBytes:12_000,maxResponseBytes:32_768});
const LOCAL_ENDPOINT='http://127.0.0.1:18081/v1/chat/completions';
type LocalMessage={role:'system'|'user'|'assistant';content:string};
const obj=(value:unknown):Record<string,unknown>=>isObject(value)?value:{};

export class LocalCpuModel {
  readonly fixture:boolean;
  readonly #fetch:typeof fetch;
  #attempts=0;
  #busy=false;
  constructor(config:{fetch?:typeof fetch}={}){
    this.#fetch=config.fetch??globalThis.fetch;
    this.fixture=!!config.fetch;
  }
  get remainingAttempts(){return Math.max(0,LOCAL_CPU_LIMITS.attempts-this.#attempts);}
  async complete(messages:LocalMessage[],signal:AbortSignal):Promise<{reply:string;partial:boolean}>{
    if(signal.aborted)fail(409,'model_cancelled','The model request was cancelled.');
    const valid=messages.length>=2&&messages.length<=10&&messages[0]?.role==='system'&&messages.at(-1)?.role==='user'&&messages.every((m,i)=>
      m.role===(i===0?'system':i%2===1?'user':'assistant')&&typeof m.content==='string'&&m.content.trim().length>0);
    if(!valid||Buffer.byteLength(JSON.stringify(messages),'utf8')>LOCAL_CPU_LIMITS.maxInputBytes)
      fail(413,'model_context_large','Local model context is too large for this test. Start a new connection or shorten the message.');
    if(this.#busy)fail(409,'model_busy','The local CPU model is already answering.');
    if(!this.remainingAttempts)fail(429,'model_local_limit','The local CPU model has reached its host-wide test limit. Ask the operator to review the budget.');
    // Reservation is synchronous and global to this host instance. Errors and
    // cancellations after dispatch consume an attempt. Reconnect cannot reset it.
    this.#attempts++;this.#busy=true;
    const deadline=AbortSignal.timeout(LOCAL_CPU_LIMITS.timeoutMs);
    const combined=AbortSignal.any([signal,deadline]);
    try{
      const response=await this.#fetch(LOCAL_ENDPOINT,{
        method:'POST',headers:{'content-type':'application/json',accept:'application/json'},
        body:JSON.stringify({model:LOCAL_CPU_MODEL,messages,stream:false,max_tokens:LOCAL_CPU_LIMITS.maxOutputTokens,temperature:0}),
        redirect:'error',cache:'no-store',signal:combined
      });
      if(!response.ok){
        await response.body?.cancel().catch(()=>{});
        fail(502,'model_local_unavailable','The local CPU service rejected the request or is unavailable.');
      }
      if(!response.body||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??'')){
        await response.body?.cancel().catch(()=>{});
        fail(502,'model_response','The local CPU model did not return JSON.');
      }
      const length=response.headers.get('content-length');
      if(length!==null&&(!/^\d+$/.test(length)||Number(length)>LOCAL_CPU_LIMITS.maxResponseBytes)){
        await response.body.cancel().catch(()=>{});
        fail(502,'model_response','The local CPU response was too large.');
      }
      const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
      try{for(;;){const item=await reader.read();if(item.done)break;
        size+=item.value.byteLength;if(size>LOCAL_CPU_LIMITS.maxResponseBytes){await reader.cancel();fail(502,'model_response','The local CPU response was too large.');}
        chunks.push(item.value);
      }}finally{reader.releaseLock();}
      if(combined.aborted)fail(409,'model_cancelled','The model request was cancelled.');
      let raw:Record<string,unknown>;
      try{raw=obj(JSON.parse(Buffer.concat(chunks,size).toString('utf8')));}catch{fail(502,'model_response','The local CPU response was invalid.');}
      if(raw.error!==undefined||raw.model!==LOCAL_CPU_MODEL||!Array.isArray(raw.choices)||raw.choices.length!==1)
        fail(502,'model_response','The local CPU model returned an unexpected response.');
      const choice=obj(raw.choices[0]),message=obj(choice.message),reply=message.content;
      if(message.role!=='assistant'||!['stop','length'].includes(String(choice.finish_reason))||message.function_call!=null||message.tool_calls!=null||
        typeof reply!=='string'||!reply.trim()||Buffer.byteLength(reply,'utf8')>8_000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(reply))
        fail(502,'model_response','The local CPU model did not return a usable text answer.');
      return {reply:reply.trim(),partial:choice.finish_reason==='length'};
    }catch(error){
      if(signal.aborted)fail(409,'model_cancelled','The model request was cancelled.');
      if(deadline.aborted)fail(504,'model_timeout','The local CPU model did not reply within 30 seconds.');
      if(error instanceof CoreError)throw error;
      fail(502,'model_local_unavailable','The local CPU service could not be reached; no retry was made.');
    }finally{this.#busy=false;}
  }
}
