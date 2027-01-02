/** decodeAudioData consumes (and can detach) the supplied ArrayBuffer. Keep
 * the original bytes owned here, so successful decoding cannot turn into a
 * failure when transient bytes are cleared in finally. */
export async function decodePublicVoiceAudio<T>(bytes:Uint8Array<ArrayBuffer>,decode:(buffer:ArrayBuffer)=>Promise<T>):Promise<T>{
  try{return await decode(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));}
  finally{bytes.fill(0);}
}
