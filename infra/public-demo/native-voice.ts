// Only the existing Sprites gateway is used; no API keys, provider URLs or
// account data cross the public interface. The server's shared persistent
// attempt counter is reserved before this adapter is invoked.
import {discoverGateway,GatewayClient} from '../../packages/integrations/src/gateway.ts';
import {DeepgramSpeech} from '../../packages/integrations/src/deepgram.ts';
export async function nativeVoice(){
  const d=await discoverGateway('deepgram');
  if(d.availability.state!=='connected-unverified'||!d.gatewayBaseUrl)return null;
  const gateway=new GatewayClient('deepgram',d.gatewayBaseUrl);
  const scope={projectId:'merlin-public-voice',tenantId:'merlin-public-demo'};
  return {
    async open(){
      let stt=0,tts=0;
      const speech=new DeepgramSpeech(gateway,{scope,voice:'aura-2-draco-en',model:'nova-3',authorize:a=>
        a.provider==='deepgram'&&a.scope?.projectId===scope.projectId&&a.scope?.tenantId===scope.tenantId&&
        Number.isSafeInteger(a.bytes)&&a.bytes!>0&&
        (a.operation==='transcribe-recorded'?a.bytes!<=960044&&++stt===1:a.operation==='synthesize-speech'?a.bytes!<=4096&&++tts===1:false)});
      return {transcribe:async(bytes:Uint8Array)=>(await speech.transcribe({bytes,mimeType:'audio/wav'})).transcript,
        speak:async(text:string)=>(await speech.speak(text)).bytes};
    }
  };
}
