import { fail } from './errors.ts';

/** The existing JSON voice endpoints have a separate bounded ingress. Do not
 * use these larger limits for arbitrary API requests or artifact uploads. */
export const VOICE_CAPTURE_MAX_BYTES=1024*1024;
export const VOICE_CAPTURE_MAX_MS=30_000;
const JSON_FRAMING_BYTES=4096;
export function voiceCaptureJsonLimit(decodedBytes=VOICE_CAPTURE_MAX_BYTES):number{
  return Math.ceil(Math.min(VOICE_CAPTURE_MAX_BYTES,decodedBytes)/3)*4+JSON_FRAMING_BYTES;
}
export const VOICE_CAPTURE_MAX_JSON_BYTES=voiceCaptureJsonLimit();
export function isVoiceCaptureUpload(method:string|undefined,path:string):boolean{
  return method==='POST'&&/^\/api\/projects\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/sponsors\/voice\/(?:captures\/(?:register|transcribe)|call\/turn)$/.test(path);
}

/** Complete uncompressed mono 16-bit PCM WAV. Duration is measured from
 * validated sample frames, not metadata, a browser timer, or caller claims. */
function wavDuration(b:Buffer,maxMs:number):number{
  if(b.length<44||b.toString('latin1',0,4)!=='RIFF'||b.toString('latin1',8,12)!=='WAVE'||b.readUInt32LE(4)+8!==b.length)
    fail(400,'invalid_audio','Expected complete PCM WAV recording');
  let pos=12,rate=0,frameBytes=0,dataBytes=-1;
  while(pos+8<=b.length){
    const name=b.toString('latin1',pos,pos+4),length=b.readUInt32LE(pos+4);pos+=8;
    const padded=length+(length%2);
    if(pos+padded>b.length)fail(400,'invalid_audio','Truncated WAV chunk or padding');
    if(name==='fmt '){
      if(rate||dataBytes!==-1||length!==16||b.readUInt16LE(pos)!==1||b.readUInt16LE(pos+2)!==1||b.readUInt16LE(pos+14)!==16)
        fail(400,'invalid_audio','Expected mono 16-bit PCM WAV');
      rate=b.readUInt32LE(pos+4);frameBytes=b.readUInt16LE(pos+12);
      if(rate<8000||rate>48000||frameBytes!==2||b.readUInt32LE(pos+8)!==rate*frameBytes)
        fail(400,'invalid_audio','Invalid WAV sample rate or frame size');
    }else if(name==='data'){
      if(!rate||dataBytes!==-1)fail(400,'invalid_audio','Expected one WAV data chunk after PCM format');
      dataBytes=length;
    }
    pos+=padded;
  }
  if(pos!==b.length||!rate||dataBytes<=0||dataBytes%frameBytes!==0)
    fail(400,'invalid_audio','Invalid WAV frame data');
  // With the bounded buffer these integer products are safely representable.
  // Compare the exact frame duration before rounding it to whole milliseconds.
  const frameMillis=(dataBytes/frameBytes)*1000;
  if(frameMillis>maxMs*rate)fail(413,'sponsor_audio_limit','Recording exceeds configured duration');
  return Math.ceil(frameMillis/rate);
}
export function decodeVoiceCapture(value:unknown,byteCap=VOICE_CAPTURE_MAX_BYTES,durationCap=VOICE_CAPTURE_MAX_MS):{bytes:Buffer;durationMs:number}{
  const maxBytes=Math.min(VOICE_CAPTURE_MAX_BYTES,byteCap),maxMs=Math.min(VOICE_CAPTURE_MAX_MS,durationCap);
  if(!Number.isSafeInteger(maxBytes)||maxBytes<=0||!Number.isSafeInteger(maxMs)||maxMs<=0)fail(500,'sponsor_audio_configuration','Invalid voice capture limits');
  if(typeof value!=='string'||!value)fail(400,'invalid_bytes','Expected canonical base64 WAV bytes');
  // Validate expansion before allocating the decoded audio buffer.
  if(value.length>Math.ceil(maxBytes/3)*4)fail(413,'sponsor_audio_limit','Recording exceeds configured byte limit');
  if(value.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    fail(400,'invalid_bytes','Expected canonical base64 WAV bytes');
  const bytes=Buffer.from(value,'base64');
  if(bytes.length>maxBytes)fail(413,'sponsor_audio_limit','Recording exceeds configured byte limit');
  if(!bytes.length||bytes.toString('base64')!==value)
    fail(400,'invalid_bytes','Expected canonical base64 WAV bytes');
  return {bytes,durationMs:wavDuration(bytes,maxMs)};
}
