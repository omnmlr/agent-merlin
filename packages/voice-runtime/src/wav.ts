export const WAV_SAMPLE_RATE=16_000;
export const MAX_CAPTURE_MS=30_000;
export const MAX_WAV_BYTES=1024*1024;
export const MAX_SOURCE_RATE=96_000;
export const MIME_TYPE="audio/wav" as const;
export type CaptureEnd="user"|"limit";
export interface VoiceCaptureLimits {maxBytes:number;maxDurationMs:number;maxJsonBytes?:number;}
export const DEFAULT_CAPTURE_LIMITS:Readonly<VoiceCaptureLimits>=Object.freeze({maxBytes:MAX_WAV_BYTES,maxDurationMs:MAX_CAPTURE_MS});
export function normalizeCaptureLimits(input:Readonly<VoiceCaptureLimits>=DEFAULT_CAPTURE_LIMITS):Readonly<VoiceCaptureLimits>{
  if(!input||typeof input!=="object"||!Number.isSafeInteger(input.maxBytes)||input.maxBytes<46||input.maxBytes>MAX_WAV_BYTES||
     !Number.isSafeInteger(input.maxDurationMs)||input.maxDurationMs<1||input.maxDurationMs>MAX_CAPTURE_MS||
     (input.maxJsonBytes!==undefined&&(!Number.isSafeInteger(input.maxJsonBytes)||input.maxJsonBytes!==Math.ceil(input.maxBytes/3)*4+4096)))throw new VoiceRuntimeError("invalid-capture-limits","Core capture limits are unavailable or invalid.");
  return Object.freeze({maxBytes:input.maxBytes,maxDurationMs:input.maxDurationMs,...(input.maxJsonBytes===undefined?{}:{maxJsonBytes:input.maxJsonBytes})});
}
export function maxTargetFrames(limits:Readonly<VoiceCaptureLimits>=DEFAULT_CAPTURE_LIMITS):number{
  const l=normalizeCaptureLimits(limits);
  return Math.max(1,Math.min(Math.floor(l.maxDurationMs*WAV_SAMPLE_RATE/1000),Math.floor((l.maxBytes-44)/2)));
}
export interface MonoRecording {
  samples: Float32Array;
  sourceRate:number;
  end:CaptureEnd;
}
export interface EncodedRecording {
  bytes:Uint8Array;
  sha256:string;
  mimeType:typeof MIME_TYPE;
  sampleRate:number;
  channels:1;
  bitsPerSample:16;
  durationMs:number;
  sampleCount:number;
  byteLength:number;
  peak:number;
  clippedSamples:number;
  clippingRatio:number;
  endedBy:CaptureEnd;
}
export type CaptureMetadata=Omit<EncodedRecording,"bytes">;
export class VoiceRuntimeError extends Error{
  readonly code:string;
  constructor(code:string,message:string){super(message);this.name="VoiceRuntimeError";this.code=code;}
}
const bad=(code:string,message:string):never=>{throw new VoiceRuntimeError(code,message);};
function validRate(rate:number):boolean{return Number.isSafeInteger(rate)&&rate>=8_000&&rate<=MAX_SOURCE_RATE;}
function finiteSample(value:number|undefined):number{return value!==undefined&&Number.isFinite(value)?Math.max(-1,Math.min(1,value)):0;}
/** Fractional box filter for downsampling, linear interpolation for rare upsampling.
 * A requested 16 kHz AudioContext avoids unnecessary resampling when supported. */
export function resampleMono(samples:Float32Array,sourceRate:number):Float32Array {
  if(!(samples instanceof Float32Array)||!validRate(sourceRate)||samples.length<1||samples.length>Math.floor(sourceRate*MAX_CAPTURE_MS/1000))
    return bad("invalid-recording","Recording sample rate or frame count is outside the capture limit.");
  const count=Math.min(Math.floor(samples.length*WAV_SAMPLE_RATE/sourceRate),WAV_SAMPLE_RATE*MAX_CAPTURE_MS/1000);
  if(count<1)return bad("empty-recording","No usable microphone frames were captured.");
  const out=new Float32Array(count);
  const scale=sourceRate/WAV_SAMPLE_RATE;
  if(scale===1){for(let i=0;i<count;i++)out[i]=finiteSample(samples[i]);return out;}
  if(scale<1){
    for(let i=0;i<count;i++){
      const x=i*scale,left=Math.floor(x),part=x-left;
      out[i]=finiteSample(samples[left])*(1-part)+finiteSample(samples[Math.min(left+1,samples.length-1)])*part;
    }
    return out;
  }
  for(let i=0;i<count;i++){
    const from=i*scale,to=Math.min((i+1)*scale,samples.length);
    let weighted=0,index=Math.floor(from),cursor=from;
    while(cursor<to&&index<samples.length){
      const next=Math.min(to,index+1);
      weighted+=finiteSample(samples[index])*(next-cursor);
      cursor=next;index++;
    }
    out[i]=weighted/(to-from);
  }
  return out;
}
function ascii(view:DataView,offset:number,value:string){for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));}
export function encodePcm16(samples:Float32Array):Uint8Array {
  if(!(samples instanceof Float32Array)||samples.length<1||samples.length>WAV_SAMPLE_RATE*MAX_CAPTURE_MS/1000)
    return bad("invalid-recording","PCM frame count is outside the capture limit.");
  const byteLength=44+samples.length*2;
  if(byteLength>MAX_WAV_BYTES)return bad("too-large","Recording exceeds one MiB.");
  const bytes=new Uint8Array(byteLength),v=new DataView(bytes.buffer);
  ascii(v,0,"RIFF");v.setUint32(4,byteLength-8,true);ascii(v,8,"WAVE");ascii(v,12,"fmt ");
  v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
  v.setUint32(24,WAV_SAMPLE_RATE,true);v.setUint32(28,WAV_SAMPLE_RATE*2,true);
  v.setUint16(32,2,true);v.setUint16(34,16,true);ascii(v,36,"data");v.setUint32(40,samples.length*2,true);
  for(let i=0;i<samples.length;i++){
    const x=finiteSample(samples[i]);
    v.setInt16(44+i*2,Math.round(x<0?x*32768:x*32767),true);
  }
  return bytes;
}
export async function sha256Hex(bytes:Uint8Array):Promise<string>{
  if(!globalThis.crypto?.subtle) return bad("secure-context-required","Secure browser context is required to hash a recording.");
  // Fresh non-shared buffer prevents mutation during async hashing.
  const copy=new Uint8Array(bytes);
  const result=await globalThis.crypto.subtle.digest("SHA-256",copy);
  return Array.from(new Uint8Array(result),b=>b.toString(16).padStart(2,"0")).join("");
}
export async function encodeRecording(recording:MonoRecording):Promise<EncodedRecording>{
  if(recording.end!=="user"&&recording.end!=="limit")return bad("invalid-recording","Unknown recording end reason.");
  // Snapshot before async work: only encoded bytes survive in the session.
  const mono=resampleMono(recording.samples,recording.sourceRate),bytes=encodePcm16(mono);
  // Measure the actual exported recording. A source clipped near its peaks can
  // also be attenuated by resampling; report the maximum of both observations.
  let peak=0,clippedSamples=0,sourceClipped=0;
  for(const sample of mono){const level=Math.abs(sample);peak=Math.max(peak,level);if(level>=0.999)clippedSamples++;}
  for(const sample of recording.samples){if(Number.isFinite(sample)&&Math.abs(sample)>=0.999)sourceClipped++;}
  const clippingRatio=Math.max(clippedSamples/mono.length,sourceClipped/recording.samples.length);
  return {bytes,sha256:await sha256Hex(bytes),mimeType:MIME_TYPE,sampleRate:WAV_SAMPLE_RATE,channels:1,bitsPerSample:16,
    durationMs:Math.ceil(mono.length/WAV_SAMPLE_RATE*1000),sampleCount:mono.length,byteLength:bytes.byteLength,
    peak,clippedSamples,clippingRatio,endedBy:recording.end};
}
export function metadata(recording:EncodedRecording):CaptureMetadata {
  const {bytes:_,...meta}=recording;return {...meta};
}
export function canonicalBase64(bytes:Uint8Array):string {
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.byteLength>MAX_WAV_BYTES)
    return bad("too-large","Recording must contain bounded WAV bytes.");
  // Chunk at multiples of three; never use a spread over a 1 MiB array.
  const parts:string[]=[];
  for(let i=0;i<bytes.length;i+=24_576){const end=Math.min(i+24_576,bytes.length);let binary="";
    for(let j=i;j<end;j++)binary+=String.fromCharCode(bytes[j]!);parts.push(btoa(binary));}
  return parts.join("");
}
