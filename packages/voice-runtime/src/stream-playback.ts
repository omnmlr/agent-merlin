import { STREAM_RATE,boundedPcm,streamFault } from './stream-types.ts';
import type { PlaybackState,StreamingReplyPlayback } from './stream-types.ts';
/** Local output only. Every scheduled source is tracked; stop() halts all pending and audible nodes synchronously. */
export class BrowserStreamingReplyPlayback implements StreamingReplyPlayback {
  #context?:AudioContext;#nodes=new Map<AudioBufferSourceNode,{start:number;duration:number}>();#replyId?:string;#end=0;#played=0;#scheduled=0;#stopped=0;#drain?:(id:string)=>void;#closed=false;
  async arm(signal:AbortSignal,onDrain:(replyId:string)=>void){
    if(signal.aborted||this.#closed||this.#context||typeof AudioContext==='undefined'||!globalThis.isSecureContext)streamFault('stream-playback-unavailable','A secure audio context must be enabled by the owner.');
    const ctx=new AudioContext();this.#context=ctx;this.#drain=onDrain;
    const abort=()=>this.close();signal.addEventListener('abort',abort,{once:true});
    try{await ctx.resume();if(signal.aborted||ctx.state!=='running')streamFault('stream-playback-unavailable','Audio playback was not unlocked.');}
    catch(error){this.close();throw error;}
  }
  enqueue(replyId:string,pcm:Uint8Array,maxBufferedMs:number){
    const ctx=this.#context;if(!ctx||this.#closed||ctx.state!=='running'||!boundedPcm(pcm))streamFault('stream-playback-unavailable','Reply playback is not ready.');
    if(this.#replyId!==replyId){if(this.#nodes.size)streamFault('reply-mismatch','Another reply is active.');this.#replyId=replyId;this.#end=0;this.#played=0;}
    const frames=pcm.byteLength/2,duration=frames/STREAM_RATE,start=Math.max(ctx.currentTime,this.#end);
    if((start+duration-ctx.currentTime)*1000>maxBufferedMs+0.05)streamFault('reply-buffer-limit','Reply playback exceeds the bounded local buffer.');
    const data=ctx.createBuffer(1,frames,STREAM_RATE),channel=data.getChannelData(0),view=new DataView(pcm.buffer,pcm.byteOffset,pcm.byteLength);
    for(let i=0;i<frames;i++)channel[i]=view.getInt16(i*2,true)/32768;
    const source=ctx.createBufferSource();source.buffer=data;source.connect(ctx.destination);this.#end=start+duration;this.#nodes.set(source,{start,duration});this.#scheduled++;
    source.onended=()=>{if(this.#nodes.delete(source))this.#played+=duration;try{source.disconnect();}catch{}if(!this.#nodes.size&&this.#replyId===replyId)this.#drain?.(replyId);};
    try{source.start(start);}catch{this.#nodes.delete(source);source.disconnect();streamFault('stream-playback-unavailable','Could not start reply audio.');}
  }
  snapshot():PlaybackState{const now=this.#context?.currentTime??0;return{...(this.#replyId?{replyId:this.#replyId}:{}),bufferedMs:this.#nodes.size?Math.max(0,Math.ceil((this.#end-now)*1000)):0,playedMs:Math.round((this.#played+[...this.#nodes.values()].reduce((sum,n)=>sum+Math.max(0,Math.min(n.duration,now-n.start)),0))*1000),scheduledChunks:this.#scheduled,stoppedChunks:this.#stopped};}
  stop(replyId?:string):number{if(replyId&&replyId!==this.#replyId)return 0;const played=this.snapshot().playedMs;const nodes=[...this.#nodes.keys()];this.#nodes.clear();this.#replyId=undefined;this.#end=0;this.#played=0;for(const node of nodes){node.onended=null;try{node.stop();}catch{}try{node.disconnect();}catch{}this.#stopped++;}return played;}
  close(){if(this.#closed)return;this.#closed=true;this.stop();const ctx=this.#context;this.#context=undefined;this.#drain=undefined;void ctx?.close().catch(()=>{});}
}
