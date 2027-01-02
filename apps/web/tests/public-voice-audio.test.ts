import test from 'node:test';
import assert from 'node:assert/strict';
import {decodePublicVoiceAudio} from '../src/public-voice-audio.ts';

test('browser decode consumption can detach its ArrayBuffer without failing playback',async()=>{
  const audio=new Uint8Array([82,73,70,70]);
  const result=await decodePublicVoiceAudio(audio,async buffer=>{
    const transferred=structuredClone(buffer,{transfer:[buffer]});
    assert.equal(buffer.byteLength,0);
    assert.deepEqual(Array.from(new Uint8Array(transferred)),[82,73,70,70]);
    return 'decoded audio';
  });
  assert.equal(result,'decoded audio');
  assert.deepEqual(Array.from(audio),[0,0,0,0]);
});

test('original bytes are cleared even if decoding fails after detaching',async()=>{
  const audio=new Uint8Array([1,2,3]);
  await assert.rejects(decodePublicVoiceAudio(audio,async buffer=>{
    structuredClone(buffer,{transfer:[buffer]});
    throw Error('invalid waveform');
  }),/invalid waveform/);
  assert.deepEqual(Array.from(audio),[0,0,0]);
});

test('only selected typed-array view is decoded and cleared',async()=>{
  const bytes=new Uint8Array([9,1,2,9]);
  await decodePublicVoiceAudio(bytes.subarray(1,3),async buffer=>assert.deepEqual(Array.from(new Uint8Array(buffer)),[1,2]));
  assert.deepEqual(Array.from(bytes),[9,0,0,9]);
});
