import { GatewayClient } from "./gateway.ts";
import { authorize, boundedText, invalid, record, projectScope, jsonBody, MiB, IntegrationError, badResponse, type AuthorizeOperation, type ProjectScope } from "./http.ts";

export const DEEPGRAM_AUDIO_LIMIT = 32_000_000; // Fly documents 32 MB (not MiB)
export interface TimedWord { word:string; punctuatedWord?:string; start:number; end:number; confidence:number; channel:number; speaker?:number }
export interface RecordedTranscript { mode:"prerecorded-http"; transcript:string; words:TimedWord[]; requestId?:string }
const supportedTypes = /^(?:audio\/(?:wav|x-wav|mpeg|mp3|mp4|ogg|webm|flac|aac|x-m4a)|video\/webm)(?:;\s*codecs=(?:opus|vorbis))?$/i;
function num(v:unknown): v is number {return typeof v==="number"&&Number.isFinite(v);}
export class DeepgramSpeech {
  #gateway:GatewayClient; #scope:Readonly<ProjectScope>; #authorize:AuthorizeOperation; #model:string; #voice:string; #language?:string;
  constructor(gateway:GatewayClient, config:{scope:ProjectScope; authorize:AuthorizeOperation; model?:string; voice?:string; language?:string}) {
    if (gateway.provider!=="deepgram") invalid("deepgram","Wrong gateway provider.");
    this.#gateway=gateway; this.#scope=projectScope(config.scope,"deepgram"); this.#authorize=config.authorize;
    this.#model=config.model??"nova-3"; this.#voice=config.voice??"aura-2-thalia-en"; this.#language=config.language;
    if(!/^[a-zA-Z0-9-]{1,64}$/.test(this.#model)||!/^[a-zA-Z0-9-]{1,64}$/.test(this.#voice)|| (this.#language!==undefined&&!/^[A-Za-z0-9-]{1,24}$/.test(this.#language))) invalid("deepgram","Invalid speech model or language.");
  }
  availability() {return this.#gateway.availability();}
  capabilities() {return {recordedSpeech:true,wordTimestamps:true,httpSynthesis:true,streaming:false,voiceAgent:false};}
  // No automatic audio health probe: even the provider's connection test costs credits.
  async transcribe(input:{bytes:Uint8Array; mimeType:string; diarize?:boolean}):Promise<RecordedTranscript> {
    if(!(input.bytes instanceof Uint8Array)||input.bytes.byteLength===0||typeof input.mimeType!=="string"||!supportedTypes.test(input.mimeType)) invalid("deepgram","Expected supported, non-empty recorded audio.");
    if(input.bytes.byteLength>DEEPGRAM_AUDIO_LIMIT) throw new IntegrationError("deepgram","too_large","Audio exceeds the 32 MB gateway limit.");
    const body=new Uint8Array(input.bytes);
    await authorize(this.#authorize,{provider:"deepgram",operation:"transcribe-recorded",scope:this.#scope,bytes:body.byteLength});
    const params=new URLSearchParams({model:this.#model,smart_format:"true",punctuate:"true",mip_opt_out:"true"});
    if(this.#language)params.set("language",this.#language);
    if(input.diarize)params.set("diarize","true");
    const result=record(await this.#gateway.json("/v1/listen?"+params.toString(),{method:"POST",headers:{"content-type":input.mimeType},body,timeoutMs:120000,maxBytes:8*MiB}),"deepgram");
    const results=record(result.results,"deepgram");
    if(!Array.isArray(results.channels)||results.channels.length<1||results.channels.length>16) badResponse("deepgram","Transcription returned no channels.");
    const texts:string[]=[]; const words:TimedWord[]=[];
    for(let channel=0;channel<results.channels.length;channel++) {
      const c=record(results.channels[channel],"deepgram");
      if(!Array.isArray(c.alternatives)||!c.alternatives.length) badResponse("deepgram","Missing transcription alternative.");
      const alt=record(c.alternatives[0],"deepgram");
      if(typeof alt.transcript!=="string"||!Array.isArray(alt.words)||(alt.transcript.trim()&&!alt.words.length)) badResponse("deepgram","Missing transcript or word timing.");
      texts.push(alt.transcript);
      for(const item of alt.words) {
        const w=record(item,"deepgram");
        if(typeof w.word!=="string"||!num(w.start)||!num(w.end)||w.start<0||w.end<w.start||!num(w.confidence)||w.confidence<0||w.confidence>1) badResponse("deepgram","Invalid transcript word timing.");
        const word:TimedWord={word:w.word,start:w.start,end:w.end,confidence:w.confidence,channel};
        if(typeof w.punctuated_word==="string") word.punctuatedWord=w.punctuated_word;
        if(Number.isSafeInteger(w.speaker)&&Number(w.speaker)>=0) word.speaker=Number(w.speaker);
        words.push(word);
      }
    }
    words.sort((a,b)=>a.start-b.start||a.channel-b.channel);
    const metadata=result.metadata&&typeof result.metadata==="object"?result.metadata as Record<string,unknown>:{};
    this.#gateway.markVerified();
    return {mode:"prerecorded-http",transcript:texts.join("\n"),words,...(typeof metadata.request_id==="string"?{requestId:metadata.request_id}:{})};
  }
  async speak(text:string):Promise<{mode:"buffered-http";mimeType:"audio/wav";bytes:Buffer}> {
    const bounded=boundedText(text,"deepgram",8000,"speech text");
    if([...bounded].length>2000) invalid("deepgram","Speech input exceeds the 2,000-character per-request limit.");
    const body=jsonBody({text:bounded},"deepgram");
    await authorize(this.#authorize,{provider:"deepgram",operation:"synthesize-speech",scope:this.#scope,bytes:Buffer.byteLength(body)});
    const params=new URLSearchParams({model:this.#voice,encoding:"linear16",container:"wav",mip_opt_out:"true"});
    const response=await this.#gateway.request("/v1/speak?"+params.toString(),{method:"POST",headers:{"content-type":"application/json"},body,timeoutMs:120000,maxBytes:16*MiB});
    if(!/^audio\/(?:wav|x-wav|wave)(?:;|$)/i.test(response.headers.get("content-type")??"")||response.bytes.byteLength<44||response.bytes.subarray(0,4).toString()!=="RIFF"||response.bytes.subarray(8,12).toString()!=="WAVE") badResponse("deepgram","Expected WAV audio, not an error payload.");
    this.#gateway.markVerified(); return {mode:"buffered-http",mimeType:"audio/wav",bytes:response.bytes};
  }
}

