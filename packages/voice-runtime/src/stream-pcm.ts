import { STREAM_PACKET_BYTES,STREAM_RATE,streamBytes,streamFault } from './stream-types.ts';
import type { StreamLimits,StreamingCapture,StreamingCaptureHandlers,StreamingPcmSource } from './stream-types.ts';
import { MAX_SOURCE_RATE,VoiceRuntimeError } from './wav.ts';
/** Bounded stateful area resampling. Integer time units carry fractional sample boundaries across worklet blocks. No whole take is retained. */
export class StreamingPcmPacketizer {
  readonly #sourceRate:number;readonly #maxFrames:number;readonly #emit:(pcm:Uint8Array)=>void;
  #remaining:number;#sum=0;#frames=0;#bytes=new Uint8Array(STREAM_PACKET_BYTES);#offset=0;#closed=false;
  constructor(sourceRate:number,maxInputMs:number,emit:(pcm:Uint8Array)=>void){
    if(!Number.isSafeInteger(sourceRate)||sourceRate<8000||sourceRate>MAX_SOURCE_RATE||!Number.isSafeInteger(maxInputMs)||maxInputMs<80||maxInputMs>30_000)streamFault('invalid-stream-format','Invalid streaming input format.');
    this.#sourceRate=sourceRate;this.#remaining=sourceRate;this.#maxFrames=streamBytes(maxInputMs)/2;this.#emit=emit;
  }
  get frames(){return this.#frames;}get full(){return this.#frames>=this.#maxFrames;}
  push(values:Float32Array){
    if(this.#closed)return;
    if(!(values instanceof Float32Array)||!values.length||values.length>8192)streamFault('invalid-stream-frame','Invalid bounded microphone block.');
    for(const raw of values){
      if(this.#closed||this.full)break;
      const sample=Number.isFinite(raw)?Math.max(-1,Math.min(1,raw)):0;
      let available=STREAM_RATE;
      while(available>0&&!this.#closed&&!this.full){const take=Math.min(available,this.#remaining);this.#sum+=sample*take;available-=take;this.#remaining-=take;
        if(this.#remaining===0){const x=Math.max(-1,Math.min(1,this.#sum/this.#sourceRate));new DataView(this.#bytes.buffer).setInt16(this.#offset,Math.round(x<0?x*32768:x*32767),true);this.#offset+=2;this.#frames++;this.#sum=0;this.#remaining=this.#sourceRate;
          if(this.#offset===this.#bytes.length)this.#flush();}
      }
    }
    if(this.full)this.finish();
  }
  #flush(){if(!this.#offset)return;const packet=this.#bytes.slice(0,this.#offset);this.#bytes.fill(0);this.#offset=0;try{this.#emit(packet);}finally{packet.fill(0);}}
  /** Used only when the explicitly authorized capture reaches its input cap. */
  finish(){if(this.#closed)return;this.#closed=true;this.#flush();this.#sum=0;this.#bytes.fill(0);}
  discard(){this.#closed=true;this.#offset=0;this.#sum=0;this.#bytes.fill(0);}
}
function captureError(error:unknown){
  if(error instanceof VoiceRuntimeError)return error;
  const name=typeof error==='object'&&error&&'name'in error?String(error.name):'';
  if(name==='NotAllowedError'||name==='SecurityError')return new VoiceRuntimeError('permission-denied','Microphone permission denied.');
  return new VoiceRuntimeError('stream-capture-unavailable','Real-time microphone capture is unavailable. Use the existing local recording flow.');
}
/** No data is read into JavaScript until start() connects the prepared graph. No mic monitoring. */
export class BrowserStreamingPcmSource implements StreamingPcmSource {
  async prepare(signal:AbortSignal,limits:Readonly<StreamLimits>):Promise<StreamingCapture>{
    if(signal.aborted)streamFault('cancelled','Streaming cancelled.');
    if(typeof navigator==='undefined'||!navigator.mediaDevices?.getUserMedia||typeof AudioContext==='undefined'||typeof AudioWorkletNode==='undefined'||!globalThis.isSecureContext)streamFault('stream-capture-unavailable','Streaming microphone requires secure Web Audio.');
    let context:AudioContext;try{context=new AudioContext({sampleRate:STREAM_RATE});}catch{context=new AudioContext();}
    const resumed=context.resume().then(()=>true,()=>false);let stream:MediaStream|undefined,source:MediaStreamAudioSourceNode|undefined,node:AudioWorkletNode|undefined,mute:GainNode|undefined,packetizer:StreamingPcmPacketizer|undefined;
    let handlers:StreamingCaptureHandlers|undefined,timer:ReturnType<typeof setTimeout>|undefined,stopped=false,started=false;
    const stop=()=>{if(stopped)return;stopped=true;if(timer)clearTimeout(timer);signal.removeEventListener('abort',stop);packetizer?.discard();try{source?.disconnect();}catch{}try{node?.port.close();node?.disconnect();}catch{}try{mute?.disconnect();}catch{}for(const t of stream?.getTracks()??[]){t.removeEventListener('ended',lost);t.stop();}void context.close().catch(()=>{});};
    const end=(reason:'limit'|'device-lost'|'capture-error')=>{if(stopped)return;if(reason==='limit'){try{packetizer?.finish();}catch{reason='capture-error';}}stop();handlers?.ended(reason);};
    const lost=()=>end('device-lost');
    signal.addEventListener('abort',stop,{once:true});
    try{stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:{ideal:1},echoCancellation:true,noiseSuppression:true,autoGainControl:false},video:false});
      if(signal.aborted||stopped){for(const t of stream.getTracks())t.stop();streamFault('cancelled','Streaming cancelled.');}
      if(!await resumed)streamFault('stream-capture-unavailable','Audio context could not resume.');
      const rate=context.sampleRate;if(!Number.isSafeInteger(rate)||rate<8000||rate>MAX_SOURCE_RATE)streamFault('invalid-stream-format','Unsupported microphone sample rate.');
      await context.audioWorklet.addModule(new URL('./stream-worklet.js',import.meta.url));
      if(signal.aborted||stopped)streamFault('cancelled','Streaming cancelled.');
      source=context.createMediaStreamSource(stream);node=new AudioWorkletNode(context,'merlin-stream-pcm-v1',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],processorOptions:{maxFrames:Math.floor(rate*limits.maxInputMs/1000)}});mute=context.createGain();mute.gain.value=0;
      for(const t of stream.getAudioTracks())t.addEventListener('ended',lost,{once:true});
      return {start(next){if(stopped||signal.aborted||started)streamFault('stream-capture-unavailable','Streaming input cannot be restarted.');started=true;handlers=next;
        packetizer=new StreamingPcmPacketizer(rate,limits.maxInputMs,bytes=>{if(!stopped&&!signal.aborted)handlers?.packet(bytes);});
        node!.port.onmessage=e=>{if(stopped)return;const d=e.data as {type?:string;samples?:unknown};if(d.type==='samples'&&d.samples instanceof Float32Array){try{packetizer!.push(d.samples);if(packetizer!.full)end('limit');}catch{end('capture-error');}finally{d.samples.fill(0);}}else if(d.type==='limit')end('limit');else end('capture-error');};
        node!.onprocessorerror=()=>end('capture-error');source!.connect(node!);node!.connect(mute!);mute!.connect(context.destination);timer=setTimeout(()=>end('limit'),limits.maxInputMs+80);
      },stop};
    }catch(error){stop();throw signal.aborted?new VoiceRuntimeError('cancelled','Streaming cancelled.'):captureError(error);}
  }
}
