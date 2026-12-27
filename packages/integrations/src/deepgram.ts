import { GatewayClient } from "./gateway.ts";
import { authorize, boundedText, invalid, record, projectScope, jsonBody, MiB, IntegrationError, badResponse, type AuthorizeOperation, type ProjectScope } from "./http.ts";

export const DEEPGRAM_AUDIO_LIMIT = 32_000_000; // Fly documents 32 MB (not MiB)
export interface TimedWord { word:string; punctuatedWord?:string; start:number; end:number; confidence:number; channel:number; speaker?:number }
export interface RecordedTranscript { mode:"prerecorded-http"; transcript:string; words:TimedWord[]; requestId?:string }
const supportedTypes = /^(?:audio\/(?:wav|x-wav|mpeg|mp3|mp4|ogg|webm|flac|aac|x-m4a)|video\/webm)(?:;\s*codecs=(?:opus|vorbis))?$/i;
function num(v:unknown): v is number {return typeof v==="number"&&Number.isFinite(v);}
// Match the existing strict reply playback envelope. This is NOT a general
// WAV repair utility: only the exact Deepgram buffered HTTP sentinel may be
// normalized, after the bounded HTTP body has finished.
const MAX_SPEECH_WAV_BYTES=2*MiB;
const MAX_SPEECH_WAV_MS=60_000;
const RIFF_STREAM_SENTINEL=0x7fff0024;
const PCM_STREAM_SENTINEL=0x7fff0000;
function validatedSpeechWav(bytes:Buffer):Buffer {
  const fail=()=>badResponse("deepgram","Expected complete bounded mono PCM16 WAV audio.");
  if(bytes.length<46||bytes.length>MAX_SPEECH_WAV_BYTES)return fail();
  const tag=(offset:number)=>bytes.toString("latin1",offset,offset+4);
  const u32=(offset:number)=>bytes.readUInt32LE(offset);
  const u16=(offset:number)=>bytes.readUInt16LE(offset);
  if(tag(0)!=="RIFF"||tag(8)!=="WAVE")return fail();
  const validFormat=(offset:number)=>{
    const rate=u32(offset+4);
    return u16(offset)===1&&u16(offset+2)===1&&rate>=8000&&rate<=48000&&
      u32(offset+8)===rate*2&&u16(offset+12)===2&&u16(offset+14)===16 ? rate : 0;
  };
  const validData=(length:number,rate:number)=>length>=2&&length%2===0&&rate>0&&
    length*500/rate<=MAX_SPEECH_WAV_MS;
  let wav=bytes;
  if(u32(4)===RIFF_STREAM_SENTINEL){
    // Exact 44-byte canonical header, exactly the observed sentinel pair.
    // There is no search for chunks or reinterpretation of trailing payload.
    // All bytes after the sole data header are opaque PCM samples.
    if(tag(12)!=="fmt "||u32(16)!==16||tag(36)!=="data"||u32(40)!==PCM_STREAM_SENTINEL||
      !validData(bytes.length-44,validFormat(20)))return fail();
    wav=Buffer.from(bytes);
    wav.writeUInt32LE(wav.length-8,4);
    wav.writeUInt32LE(wav.length-44,40);
  }
  // Ordinary complete RIFF (including the copied canonical sentinel form)
  // must still pass strict chunk validation. Never normalize other lengths.
  if(wav.readUInt32LE(4)!==wav.length-8)return fail();
  let pos=12,rate=0,data=0,extras=0,fmtSeen=false,dataSeen=false;
  const ancillary=new Set<string>();
  while(pos<wav.length){
    if(pos+8>wav.length)return fail();
    const kind=wav.toString("latin1",pos,pos+4),size=wav.readUInt32LE(pos+4),start=pos+8,end=start+size,next=end+size%2;
    if(next>wav.length||(size%2&&wav[end]!==0))return fail();
    if(kind==="fmt "){
      if(fmtSeen||dataSeen||(size!==16&&size!==18)||(size===18&&wav.readUInt16LE(start+16)!==0))return fail();
      // Only sentinel length fields were changed on the copy.
      rate=validFormat(start);
      if(!rate)return fail();
      fmtSeen=true;
    }else if(kind==="data"){
      if(!fmtSeen||dataSeen||!validData(size,rate))return fail();
      dataSeen=true;data=size;
    }else if(kind==="JUNK"||kind==="LIST"||kind==="fact"){
      extras+=size+8;if(extras>65_536||ancillary.has(kind))return fail();ancillary.add(kind);
    }else return fail();
    pos=next;
  }
  if(!fmtSeen||!dataSeen||!validData(data,rate))return fail();
  return wav;
}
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
    const response=await this.#gateway.request("/v1/speak?"+params.toString(),{method:"POST",headers:{"content-type":"application/json"},body,timeoutMs:120000,maxBytes:MAX_SPEECH_WAV_BYTES});
    const declared=response.headers.get("content-length"),encoding=response.headers.get("content-encoding");
    if(response.status!==200||response.headers.has("content-range")||
      !/^audio\/(?:wav|x-wav|wave)(?:;|$)/i.test(response.headers.get("content-type")??"")||
      (declared!==null&&(!/^\d+$/.test(declared)||((!encoding||encoding.toLowerCase()==="identity")&&Number(declared)!==response.bytes.length))))
      badResponse("deepgram","Expected a complete WAV HTTP response, not a partial or error payload.");
    const bytes=validatedSpeechWav(response.bytes);
    this.#gateway.markVerified(); return {mode:"buffered-http",mimeType:"audio/wav",bytes};
  }
}

