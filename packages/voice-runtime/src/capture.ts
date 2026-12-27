import { MAX_CAPTURE_MS,MAX_SOURCE_RATE,WAV_SAMPLE_RATE,VoiceRuntimeError,maxTargetFrames,DEFAULT_CAPTURE_LIMITS } from "./wav.ts";
import type { MonoRecording,CaptureEnd,VoiceCaptureLimits } from "./wav.ts";
export interface CaptureProgress {durationMs:number;peak:number;clippingRatio:number;}
export interface CaptureRun {result:Promise<MonoRecording>;stop():void;cancel():void;}
/** Injectable boundary for deterministic fixtures; default is BrowserMicSource. */
export interface RecordingSource {
  begin(signal:AbortSignal,onProgress?:(progress:CaptureProgress)=>void,limits?:Readonly<VoiceCaptureLimits>):Promise<CaptureRun>;
}
function closeContext(context:AudioContext){void context.close().catch(()=>{});}
function classify(error:unknown):VoiceRuntimeError{
  if(error instanceof VoiceRuntimeError)return error;
  const name=typeof error==="object"&&error&&"name" in error?String(error.name):"";
  if(name==="NotAllowedError"||name==="SecurityError")return new VoiceRuntimeError("permission-denied","Microphone permission denied or not available in this context.");
  if(name==="NotFoundError"||name==="DevicesNotFoundError")return new VoiceRuntimeError("no-microphone","No microphone was found.");
  if(name==="NotReadableError"||name==="TrackStartError")return new VoiceRuntimeError("microphone-unavailable","Microphone is busy or unavailable.");
  return new VoiceRuntimeError("capture-unavailable","The browser could not start a microphone capture.");
}
export class BrowserMicSource implements RecordingSource{
  async begin(signal:AbortSignal,onProgress?:(progress:CaptureProgress)=>void,limits:Readonly<VoiceCaptureLimits>=DEFAULT_CAPTURE_LIMITS):Promise<CaptureRun>{
    const targetFrames=maxTargetFrames(limits);
    const durationLimit=Math.ceil(targetFrames/WAV_SAMPLE_RATE*1000);
    if(signal.aborted)throw new VoiceRuntimeError("cancelled","Recording cancelled.");
    if(typeof navigator==="undefined"||!navigator.mediaDevices?.getUserMedia||
       typeof AudioContext==="undefined"||typeof AudioWorkletNode==="undefined"||!globalThis.isSecureContext)
      throw new VoiceRuntimeError("capture-unavailable","Microphone capture requires a secure context with Web Audio and AudioWorklet support.");
    let context:AudioContext;
    try{context=new AudioContext({sampleRate:WAV_SAMPLE_RATE});}catch{try{context=new AudioContext();}catch(error){throw classify(error);}}
    // Start resume within the explicit user gesture, before awaiting the device.
    const resumed=context.resume().then(()=>true,()=>false);
    let stream:MediaStream|undefined;let node:AudioWorkletNode|undefined;
    let input:MediaStreamAudioSourceNode|undefined;let mute:GainNode|undefined;
    function cleanup(){
      try{input?.disconnect();}catch{}try{node?.disconnect();node?.port.close();}catch{}try{mute?.disconnect();}catch{}
      for(const track of stream?.getTracks()??[])track.stop();
      closeContext(context);
    }
    const permissionAbort=()=>cleanup();
    signal.addEventListener("abort",permissionAbort,{once:true});
    try{
      // Single speaker requested, but device constraints are not proof of identity
      // or consent. The user must confirm ownership before any upload.
      stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:{ideal:1},echoCancellation:true,noiseSuppression:true,autoGainControl:false},video:false});
      if(signal.aborted){cleanup();throw new VoiceRuntimeError("cancelled","Recording cancelled.");}
      if(!await resumed)throw new VoiceRuntimeError("capture-unavailable","The browser did not resume the audio context.");
      const sourceRate=context.sampleRate;
      if(!Number.isSafeInteger(sourceRate)||sourceRate<8000||sourceRate>MAX_SOURCE_RATE)throw new VoiceRuntimeError("capture-unavailable","Unsupported microphone context sample rate.");
      await context.audioWorklet.addModule(new URL("./pcm-worklet.js",import.meta.url));
      if(signal.aborted){cleanup();throw new VoiceRuntimeError("cancelled","Recording cancelled.");}
      const maxFrames=Math.max(1,Math.floor(sourceRate*targetFrames/WAV_SAMPLE_RATE));
      const chunks:Float32Array[]=[];let total=0,peak=0,clipped=0,done=false,stopping=false;
      let capTimer:ReturnType<typeof setTimeout>|undefined,flushTimer:ReturnType<typeof setTimeout>|undefined;
      let resolveResult!:(recording:MonoRecording)=>void,rejectResult!:(error:VoiceRuntimeError)=>void;
      const result=new Promise<MonoRecording>((resolve,reject)=>{resolveResult=resolve;rejectResult=reject;});
      // Prevent an unobserved rejection between permission resolution and the
      // controller attaching handlers; callers still receive the same rejection.
      void result.catch(()=>{});
      const teardown=()=>{
        if(capTimer)clearTimeout(capTimer);if(flushTimer)clearTimeout(flushTimer);
        signal.removeEventListener("abort",cancel);
        for(const track of stream?.getTracks()??[])track.removeEventListener("ended",deviceLost);
        cleanup();
      };
      const fail=(error:VoiceRuntimeError)=>{
        if(done)return;done=true;chunks.length=0;teardown();rejectResult(error);
      };
      const finish=(end:CaptureEnd,frames:number)=>{
        if(done)return;
        if(frames!==total||!total){fail(new VoiceRuntimeError("empty-recording","No complete microphone frames were captured."));return;}
        done=true;
        const samples=new Float32Array(total);
        let pos=0;for(const chunk of chunks){samples.set(chunk,pos);pos+=chunk.length;}
        chunks.length=0;teardown();resolveResult({samples,sourceRate,end});
      };
      const cancel=()=>fail(new VoiceRuntimeError("cancelled","Recording cancelled."));
      const deviceLost=()=>fail(new VoiceRuntimeError("microphone-lost","The microphone disconnected or access ended."));
      const stop=(cap=false)=>{
        if(done||stopping)return;stopping=true;
        try{node?.port.postMessage({type:"stop"});}catch{fail(new VoiceRuntimeError("capture-unavailable","Could not finalize microphone frames."));return;}
        // Don't release a silently truncated worklet result; wait only briefly.
        flushTimer=setTimeout(()=>fail(new VoiceRuntimeError("capture-unavailable","Microphone finalization timed out.")),1500);
        if(cap)endedAtWallLimit=true;
      };
      let endedAtWallLimit=false;
      input=context.createMediaStreamSource(stream);
      node=new AudioWorkletNode(context,"merlin-pcm-capture-v1",{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],processorOptions:{maxFrames}});
      mute=context.createGain();mute.gain.value=0;
      node.port.onmessage=event=>{
        if(done)return;
        const data=event.data as {type?:string;samples?:unknown;frames?:number;end?:string};
        if(data.type==="samples"){
          const samples=data.samples;
          if(!(samples instanceof Float32Array)||!samples.length||samples.length>2048||total+samples.length>maxFrames){
            fail(new VoiceRuntimeError("invalid-recording","Browser audio frames exceeded the capture bound."));return;
          }
          // Copy worker frame chunks to prevent later accidental mutation.
          const copy=new Float32Array(samples);chunks.push(copy);total+=copy.length;
          for(const sample of copy){if(Number.isFinite(sample)){const level=Math.abs(sample);peak=Math.max(peak,Math.min(level,1));if(level>=0.999)clipped++;}}
          try{onProgress?.({durationMs:Math.min(durationLimit,Math.floor(total/sourceRate*1000)),peak,clippingRatio:clipped/total});}catch{/* view callbacks cannot own capture */}
        }else if(data.type==="done"&&(data.end==="user"||data.end==="limit")&&Number.isSafeInteger(data.frames)){
          finish(endedAtWallLimit?"limit":data.end,data.frames!);
        }
      };
      node.onprocessorerror=()=>fail(new VoiceRuntimeError("capture-unavailable","Browser audio processor stopped unexpectedly."));
      signal.removeEventListener("abort",permissionAbort);signal.addEventListener("abort",cancel,{once:true});
      for(const track of stream.getAudioTracks())track.addEventListener("ended",deviceLost,{once:true});
      if(signal.aborted){cancel();return {result,stop:()=>stop(),cancel};}
      try{input.connect(node);node.connect(mute);mute.connect(context.destination);}
      catch(error){fail(classify(error));return {result,stop:()=>stop(),cancel};}
      capTimer=setTimeout(()=>stop(true),durationLimit);
      return {result,stop:()=>stop(),cancel};
    }catch(error){signal.removeEventListener("abort",permissionAbort);cleanup();throw signal.aborted?new VoiceRuntimeError("cancelled","Recording cancelled."):classify(error);}
  }
}
