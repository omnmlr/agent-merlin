/** Operator-only offline inference; produces inert design drafts, never actions. */
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream,lstatSync,realpathSync} from 'node:fs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {basename,isAbsolute,join} from 'node:path';
import {tmpdir} from 'node:os';

export const LOCAL_MODEL={name:'Qwen2.5-1.5B-Instruct-Q4_K_M',revision:'dd26da440ef0330c47919d1ecae0966d24022222',sha256:'6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',license:'Apache-2.0',runtimeRevision:'7b923e60af99239b876f33c192b736623ab573cf'} as const;
export const LOCAL_LIMITS={context:1024,outputTokens:64,threads:1,wallMs:45000,attempts:3,stdoutBytes:4096,stderrBytes:65536} as const;
export interface LocalDesignConfig {mode:'qwen-local-design';binaryPath:string;binarySha256:string;modelPath:string}
export type LocalDesignDraft={kind:'clarify'}|{kind:'width'|'height';value:number};
const grammar=String.raw`root ::= "{\"kind\":\"width\",\"value\":" number "}" | "{\"kind\":\"height\",\"value\":" number "}" | "{\"kind\":\"clarify\"}"
number ::= [1-9] [0-9]? [0-9]? [0-9]?`;
const unavailable=()=>new Error('Offline design suggestion unavailable');
function fixedFile(path:string,expected:string,executable:boolean){
  if(!isAbsolute(path)||basename(path)!==expected||realpathSync(path)!==path)throw unavailable();
  const st=lstatSync(path);
  if(!st.isFile()||(st.mode&0o022)!==0||(executable&&(st.mode&0o111)===0))throw unavailable();
  return path;
}
async function sha(path:string,signal:AbortSignal){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path,{signal,highWaterMark:64*1024})){hash.update(chunk);}
  return hash.digest('hex');
}
export function parseLocalDraft(output:string):LocalDesignDraft{
  const s=output.trim();
  if(s==='{"kind":"clarify"}')return {kind:'clarify'};
  const m=/^\{"kind":"(width|height)","value":([1-9][0-9]{0,3})\}$/.exec(s);
  if(!m)throw unavailable();
  const value=Number(m[2]);if(value<16||value>1024)throw unavailable();
  return {kind:m[1] as 'width'|'height',value};
}
export class LocalDesignInference{
  readonly #binary:string;readonly #model:string;readonly #binaryHash:string;
  #attempts=0;#active=false;
  constructor(config:LocalDesignConfig){
    if(config.mode!=='qwen-local-design'||!/^[0-9a-f]{64}$/.test(config.binarySha256))throw unavailable();
    this.#binary=fixedFile(config.binaryPath,'llama-completion',true);
    this.#model=fixedFile(config.modelPath,'qwen2.5-1.5b-instruct-q4_k_m.gguf',false);
    this.#binaryHash=config.binarySha256;
  }
  get available(){return this.#attempts<LOCAL_LIMITS.attempts&&!this.#active;}
  async suggest(text:string,width:number,height:number):Promise<LocalDesignDraft>{
    if(!this.available||!/^[\x20-\x7e]{1,400}$/.test(text)||/[<>]/.test(text)||
      ![width,height].every(n=>Number.isInteger(n)&&n>=16&&n<=1024))throw unavailable();
    this.#attempts++;this.#active=true;
    const signal=AbortSignal.timeout(LOCAL_LIMITS.wallMs);
    let dir:string|undefined;
    try{
      fixedFile(this.#binary,'llama-completion',true);
      fixedFile(this.#model,'qwen2.5-1.5b-instruct-q4_k_m.gguf',false);
      if(await sha(this.#binary,signal)!==this.#binaryHash||await sha(this.#model,signal)!==LOCAL_MODEL.sha256)throw unavailable();
      signal.throwIfAborted();
      dir=await mkdtemp(join(tmpdir(),'merlin-local-'));
      const promptPath=join(dir,'prompt.txt');
      const prompt='<|im_start|>system\nConvert the request to one JSON suggestion for a button dimension. A numeric width becomes {"kind":"width","value":N}; a numeric height becomes {"kind":"height","value":N}. Use the requested number. Keeping the other dimension unchanged is allowed. Ask for clarification only when no single dimension can be determined. Examples:\nRequest: make the button 220 pixels wide without changing height.\nJSON: {"kind":"width","value":220}\nRequest: set the height to 52 px.\nJSON: {"kind":"height","value":52}\nRequest: make it nicer.\nJSON: {"kind":"clarify"}\nUse numbers 16 to 1024. Return the JSON only. Never execute anything.<|im_end|>\n<|im_start|>user\nCurrent width: '+width+' px; current height: '+height+' px. Request: '+text+'<|im_end|>\n<|im_start|>assistant\n';
      await writeFile(promptPath,prompt,{mode:0o600,flag:'wx',signal});
      const args=['--model',this.#model,'--file',promptPath,'--no-conversation','--no-display-prompt','--simple-io','--color','off','--ctx-size',String(LOCAL_LIMITS.context),'--predict',String(LOCAL_LIMITS.outputTokens),'--threads','1','--threads-batch','1','--batch-size','64','--ubatch-size','64','--gpu-layers','0','--no-context-shift','--temp','0','--seed','42','--grammar',grammar];
      const result=await new Promise<string>((resolve,reject)=>{
        signal.throwIfAborted();
        const child=spawn(this.#binary,args,{cwd:dir,env:{PATH:'/usr/bin:/bin',LANG:'C',HOME:dir,OMP_NUM_THREADS:'1'},stdio:['ignore','pipe','pipe'],shell:false});
        let out='',outBytes=0,errBytes=0,failed=false;
        const stop=()=>{failed=true;child.kill('SIGKILL');};
        signal.addEventListener('abort',stop,{once:true});
        child.stdout!.on('data',(b:Buffer)=>{outBytes+=b.length;if(outBytes>LOCAL_LIMITS.stdoutBytes)stop();else out+=b.toString('utf8');});
        child.stderr!.on('data',(b:Buffer)=>{errBytes+=b.length;if(errBytes>LOCAL_LIMITS.stderrBytes)stop();});
        child.once('error',()=>{failed=true;});
        child.once('close',code=>{signal.removeEventListener('abort',stop);if(failed||signal.aborted||code!==0)reject(unavailable());else resolve(out);});
        if(signal.aborted)stop();
      });
      // Pinned llama-completion prints this exact terminal marker after EOG.
      // Strip only that runner marker, never arbitrary model output.
      return parseLocalDraft(result.replace(/ \[end of text\]\n\s*$/,''));
    }catch{throw unavailable();}
    finally{try{if(dir)await rm(dir,{recursive:true,force:true});}finally{this.#active=false;}}
  }
}
