// Browser speech services may send audio to the browser/OS vendor. Start is
// only called after informed user consent; nothing records in the background.
type SpeechEvent={resultIndex:number;results:ArrayLike<{isFinal:boolean;0:{transcript:string}}>};
export interface Recognition {
  lang:string;continuous:boolean;interimResults:boolean;
  onstart:(()=>void)|null;onend:(()=>void)|null;
  onerror:((event:{error:string})=>void)|null;onresult:((event:SpeechEvent)=>void)|null;
  start():void;abort():void;
}
export interface Utterance {
  lang:string;rate:number;voice:SpeechSynthesisVoice|null;
  onstart?:(()=>void)|null;onend:(()=>void)|null;onerror:(()=>void)|null;
}
export interface VoicePlatform {
  recognition():Recognition;
  utterance(text:string):Utterance;
  speak(utterance:Utterance):void;
  cancelSpeech():void;
  localVoice(lang:string):SpeechSynthesisVoice|null;
  language:string;
}
type BrowserSpeechRecognition=new()=>Recognition;
export function browserVoicePlatform():VoicePlatform|null {
  if(typeof window==='undefined'||!window.isSecureContext)return null;
  const w=window as typeof window & {SpeechRecognition?:BrowserSpeechRecognition;webkitSpeechRecognition?:BrowserSpeechRecognition};
  const C=w.SpeechRecognition??w.webkitSpeechRecognition;
  if(!C||!w.speechSynthesis||!w.SpeechSynthesisUtterance)return null;
  const language=navigator.language||'en-US';
  return {
    recognition:()=>new C(),
    utterance:text=>new SpeechSynthesisUtterance(text) as unknown as Utterance,
    speak:u=>w.speechSynthesis.speak(u as SpeechSynthesisUtterance),
    cancelSpeech:()=>w.speechSynthesis.cancel(),
    localVoice:lang=>{const voices=w.speechSynthesis.getVoices().filter(v=>v.localService);
      return voices.find(v=>v.lang===lang)??voices.find(v=>v.lang.split('-')[0]===lang.split('-')[0])??null;},
    language,
  };
}
export type BrowserVoicePhase='idle'|'connecting'|'listening'|'thinking'|'speaking'|'paused'|'error'|'closed';
export type BrowserVoiceSnapshot={phase:BrowserVoicePhase;muted:boolean;transcript?:string;reply?:string;error?:string;turn:number};
/** Model callback receives a single final utterance and the exact current
 * scope at capture time. Server-side owner/selection validation is required. */
export interface BrowserVoiceOptions {
  platform:VoicePlatform;
  valid:()=>boolean;
  respond:(text:string,signal:AbortSignal)=>Promise<{reply:string}>;
  cancel:(signal:AbortSignal)=>Promise<unknown>;
  onState:(state:BrowserVoiceSnapshot)=>void;
  maxCallMs?:number;
  maxTurns?:number;
}
const limitText=(v:string,max:number)=>Array.from(v.replace(/\s+/g,' ').trim()).slice(0,max).join('');
export class BrowserVoiceSession {
  private state:BrowserVoiceSnapshot={phase:'idle',muted:false,turn:0};
  private started=false;private closed=false;private generation=0;private silence=0;
  private recognition?:Recognition;private pending?:AbortController;
  private retry?:ReturnType<typeof setTimeout>;private deadline?:ReturnType<typeof setTimeout>;private micDeadline?:ReturnType<typeof setTimeout>;private speechDeadline?:ReturnType<typeof setTimeout>;private speechStartDeadline?:ReturnType<typeof setTimeout>;
  private readonly o:BrowserVoiceOptions;
  constructor(o:BrowserVoiceOptions){this.o=o;}
  snapshot(){return {...this.state};}
  private set(value:Partial<BrowserVoiceSnapshot>){Object.assign(this.state,value);this.o.onState(this.snapshot());}
  private valid(){if(this.closed)return false;try{return this.o.valid()===true;}catch{return false;}}
  private ensureValid(){if(!this.valid()){this.stop();return false;}return true;}
  start(confirmed:boolean){
    if(!confirmed||this.started||!this.ensureValid())return;
    this.started=true;
    this.deadline=setTimeout(()=>this.stop(),Math.min(this.o.maxCallMs??10*60_000,10*60_000));
    this.listen();
  }
  private clearRecognition(){
    clearTimeout(this.retry);clearTimeout(this.micDeadline);this.retry=undefined;
    const r=this.recognition;this.recognition=undefined;
    if(r){r.onstart=r.onend=null;r.onresult=r.onerror=null;try{r.abort();}catch{}}
  }
  private listen(){
    if(!this.started||!this.ensureValid()||this.state.muted||this.pending||this.state.phase==='speaking')return;
    if(this.state.turn>=Math.min(this.o.maxTurns??30,30)){this.stop();return;}
    this.clearRecognition();this.set({phase:'connecting',error:undefined});
    let r:Recognition;
    try{r=this.o.platform.recognition();this.recognition=r;r.lang=this.o.platform.language;r.continuous=false;r.interimResults=false;
      const generation=++this.generation;
      const current=()=>this.recognition===r&&generation===this.generation&&this.ensureValid()&&!this.state.muted;
      const retry=()=>{if(!current())return;this.clearRecognition();if(++this.silence>3){this.set({phase:'paused',error:'No speech detected. Tap to listen again.'});return;}
        this.set({phase:'listening'});this.retry=setTimeout(()=>this.listen(),250);};
      r.onstart=()=>{if(current()){clearTimeout(this.micDeadline);this.set({phase:'listening'});}};
      r.onend=retry;
      r.onerror=({error})=>{if(!current())return;
        if(error==='no-speech'||error==='aborted'){retry();return;}
        this.clearRecognition();this.set({phase:'paused',error:error==='not-allowed'||error==='service-not-allowed'?'Microphone or browser speech access denied. Check permissions and try again.':'Browser speech recognition is unavailable. Try again or use another supported browser.'});
      };
      r.onresult=e=>{
        if(!current())return;
        const pieces:string[]=[];for(let i=e.resultIndex;i<e.results.length;i++){const result=e.results[i];if(result?.isFinal&&typeof result[0]?.transcript==='string')pieces.push(result[0].transcript);}
        const text=limitText(pieces.join(' '),2000);if(!text)return;
        this.clearRecognition();this.silence=0;void this.submit(text);
      };
      this.micDeadline=setTimeout(()=>{if(current()){this.clearRecognition();this.set({phase:'paused',error:'Microphone connection timed out. Tap to listen again.'});}},30_000);
      r.start();
    }catch{this.clearRecognition();this.set({phase:'paused',error:'Could not start the microphone. Check browser permissions.'});}
  }
  private async submit(text:string){
    if(!this.ensureValid()||this.state.muted||this.pending)return;
    if(this.state.turn>=Math.min(this.o.maxTurns??30,30)){this.stop();return;}
    const generation=++this.generation,controller=new AbortController();this.pending=controller;
    this.set({phase:'thinking',turn:this.state.turn+1,transcript:text,reply:undefined,error:undefined});
    try{
      const result=await this.o.respond(text,controller.signal);
      if(generation!==this.generation||controller.signal.aborted||!this.ensureValid())return;
      if(typeof result.reply!=='string'||!result.reply.trim())throw Error('No reply');
      this.pending=undefined;
      this.speak(limitText(result.reply,8000));
    }catch{
      if(generation!==this.generation||controller.signal.aborted||!this.ensureValid())return;
      this.pending=undefined;this.set({phase:'paused',error:'Merlin could not reply. Check the model connection and try again.'});
    }finally{if(this.pending===controller)this.pending=undefined;}
  }
  private speak(text:string){
    this.clearRecognition();this.o.platform.cancelSpeech();
    const generation=++this.generation;
    this.set({phase:'speaking',reply:text,error:undefined});
    const failed=()=>{if(generation!==this.generation||!this.ensureValid())return;++this.generation;clearTimeout(this.speechDeadline);clearTimeout(this.speechStartDeadline);this.o.platform.cancelSpeech();this.set({phase:'paused',error:'Audio playback did not start. Replay the reply or resume listening.'});};
    try{
      const spoken=limitText(text,1100),u=this.o.platform.utterance(spoken+(spoken.length<text.length?' The rest of my reply is in Conversation.':''));u.lang=this.o.platform.language;u.rate=1.03;u.voice=this.o.platform.localVoice(u.lang);
      u.onstart=()=>{if(generation===this.generation)clearTimeout(this.speechStartDeadline);};
      u.onend=()=>{if(generation!==this.generation||!this.ensureValid())return;clearTimeout(this.speechDeadline);clearTimeout(this.speechStartDeadline);
        if(this.state.muted)this.set({phase:'paused'});
        else{this.set({phase:'listening'});this.listen();}};
      u.onerror=failed;
      this.speechStartDeadline=setTimeout(failed,10_000);this.speechDeadline=setTimeout(failed,75_000);
      this.o.platform.speak(u);
    }catch{failed();}
  }
  /** A tap interrupts speech instantly and cancels an outstanding model turn.
   * Recognition stays off during playback to avoid transcribing Merlin itself. */
  async interrupt(){
    if(!this.ensureValid())return;
    const hadPending=!!this.pending,generation=++this.generation;
    this.clearRecognition();clearTimeout(this.speechDeadline);clearTimeout(this.speechStartDeadline);
    this.pending?.abort();this.pending=undefined;this.o.platform.cancelSpeech();
    this.set({phase:'paused',error:undefined});
    if(hadPending){
      try{await this.o.cancel(AbortSignal.timeout(5000));}
      catch{if(generation===this.generation&&this.ensureValid())this.set({error:'Cancellation was not confirmed. Tap to retry when ready.'});return;}
    }
    if(generation===this.generation&&this.ensureValid()&&!this.state.muted)this.listen();
  }
  setMuted(value:boolean){
    if(!this.ensureValid()||this.state.muted===value)return;
    this.set({muted:value});
    if(value){this.clearRecognition();if(this.state.phase==='connecting'||this.state.phase==='listening')this.set({phase:'paused'});}
    else if(!this.pending&&this.state.phase!=='speaking'){this.silence=0;this.listen();}
  }
  resume(){if(!this.ensureValid()||this.pending||this.state.muted||this.state.phase==='speaking')return;this.silence=0;this.listen();}
  replay(){if(!this.ensureValid()||this.pending||!this.state.reply||this.state.phase==='speaking')return;this.speak(this.state.reply);}
  stop(){
    if(this.closed)return;this.closed=true;++this.generation;
    clearTimeout(this.deadline);clearTimeout(this.speechDeadline);clearTimeout(this.speechStartDeadline);this.clearRecognition();
    const hadPending=!!this.pending;this.pending?.abort();this.pending=undefined;
    this.o.platform.cancelSpeech();
    if(hadPending)void this.o.cancel(AbortSignal.timeout(5000)).catch(()=>{});
    this.set({phase:'closed',transcript:undefined,reply:undefined,error:undefined});
  }
}
