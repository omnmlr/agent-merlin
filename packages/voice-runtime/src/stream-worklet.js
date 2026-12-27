/* Local microphone input only. Small worklet packets, no network, no retained take, no monitoring. */
class MerlinStreamingPcm extends AudioWorkletProcessor {
  constructor(options){super();this.maxFrames=Math.min(Math.floor(sampleRate*30),options.processorOptions?.maxFrames??Math.floor(sampleRate*30));this.buffer=new Float32Array(Math.max(128,Math.min(4096,Math.floor(sampleRate*.04))));this.offset=0;this.total=0;this.done=false;}
  flush(){if(!this.offset)return;const out=this.buffer.slice(0,this.offset);this.buffer.fill(0);this.offset=0;this.port.postMessage({type:'samples',samples:out},[out.buffer]);}
  process(inputs,outputs){for(const channel of outputs[0]??[])channel.fill(0);if(this.done)return false;const channels=inputs[0]??[];if(!channels.length)return true;
    for(let i=0;i<channels[0].length&&this.total<this.maxFrames;i++){let s=0;for(const channel of channels)s+=Number.isFinite(channel[i])?channel[i]:0;this.buffer[this.offset++]=Math.max(-1,Math.min(1,s/channels.length));this.total++;if(this.offset===this.buffer.length)this.flush();}
    if(this.total>=this.maxFrames){this.flush();this.done=true;this.port.postMessage({type:'limit'});return false;}return true;
  }
}
registerProcessor('merlin-stream-pcm-v1',MerlinStreamingPcm);
