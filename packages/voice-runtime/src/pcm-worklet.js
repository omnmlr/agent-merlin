/* This AudioWorklet receives actual browser media frames, and never opens
 * network connections, uses a device on its own or outputs captured sound. */
class MerlinPcmCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.maxFrames=Math.min(Math.floor(sampleRate*30),options.processorOptions?.maxFrames??Math.floor(sampleRate*30));
    this.chunk=new Float32Array(2048);this.offset=0;this.total=0;this.finished=false;
    this.port.onmessage=event=>{if(event.data?.type==="stop")this.finish("user");};
  }
  flush(){
    if(!this.offset)return;
    const samples=this.offset===this.chunk.length?this.chunk:this.chunk.slice(0,this.offset);
    this.port.postMessage({type:"samples",samples},[samples.buffer]);
    this.chunk=new Float32Array(2048);this.offset=0;
  }
  finish(end){
    if(this.finished)return;
    this.finished=true;this.flush();
    this.port.postMessage({type:"done",end,frames:this.total});
  }
  process(inputs,outputs){
    // Explicitly leave output muted: the main graph is also gain=0. No mic monitoring.
    for(const channel of outputs[0]??[])channel.fill(0);
    if(this.finished)return false;
    const channels=inputs[0]??[];
    if(!channels.length)return true;
    const count=channels[0].length;
    for(let i=0;i<count&&this.total<this.maxFrames;i++){
      let sample=0;
      for(const channel of channels){const value=channel[i];sample+=Number.isFinite(value)?value:0;}
      this.chunk[this.offset++]=Math.max(-1,Math.min(1,sample/channels.length));
      this.total++;
      if(this.offset===this.chunk.length)this.flush();
    }
    if(this.total>=this.maxFrames){this.finish("limit");return false;}
    return true;
  }
}
registerProcessor("merlin-pcm-capture-v1",MerlinPcmCapture);
