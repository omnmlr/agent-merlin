import { VoiceRuntimeError } from './wav.ts';
/** Playback receives only validated local WAV. No fetch, external URL, or
 * speech fallback. Application must invoke play directly from user's gesture. */
export interface ReplyPlayback {
  play(bytes:Uint8Array,onEnded:()=>void,onError:()=>void):Promise<void>;
  stop():void;
}
export class BrowserReplyPlayback implements ReplyPlayback {
  #audio?:HTMLAudioElement;
  #url?:string;
  #generation=0;
  /** Optional owned element for host visibility or accessibility. Do not bind
   * native controls to another source; the session stays the sole controller. */
  readonly #element?:HTMLAudioElement;
  constructor(element?:HTMLAudioElement){this.#element=element;}
  async play(bytes:Uint8Array,onEnded:()=>void,onError:()=>void):Promise<void>{
    if(typeof navigator!=='undefined'&&navigator.userActivation&&navigator.userActivation.isActive!==true)
      throw new VoiceRuntimeError('user-gesture-required','Select Play to hear the approved reply.');
    this.stop();const generation=++this.#generation;
    const audio=this.#element??document.createElement('audio');
    audio.autoplay=false;audio.preload='none';audio.loop=false;audio.controls=false;
    const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'audio/wav'}));
    this.#audio=audio;this.#url=url;
    const ended=()=>{if(generation===this.#generation){this.stop();onEnded();}};
    const failed=()=>{if(generation===this.#generation){this.stop();onError();}};
    audio.onended=ended;audio.onerror=failed;audio.src=url;
    try{
      // This call happens before the first async yield, preserving user activation.
      await audio.play();
      if(generation!==this.#generation)throw new VoiceRuntimeError('playback-stopped','Reply playback was stopped.');
    }catch(error){
      if(generation===this.#generation)this.stop();
      throw new VoiceRuntimeError('playback-blocked','Reply playback could not start; no audio was retried.');
    }
  }
  stop():void{
    ++this.#generation;
    if(this.#audio){
      const a=this.#audio;this.#audio=undefined;a.onended=null;a.onerror=null;
      a.pause();a.removeAttribute('src');a.load();
    }
    if(this.#url){URL.revokeObjectURL(this.#url);this.#url=undefined;}
  }
}
