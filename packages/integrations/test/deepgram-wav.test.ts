import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DeepgramSpeech,GatewayClient,IntegrationError} from '../src/index.ts';

const base='http://sprite.internal/v1/gateway/deepgram-fixture';
const scope={projectId:'merlin',tenantId:'fixture'};
function wav(dataBytes=274560,rate=24000,sentinel=true){
  const b=Buffer.alloc(44+dataBytes);
  b.write('RIFF',0);b.writeUInt32LE(sentinel?0x7fff0024:b.length-8,4);
  b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);
  b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);
  b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);
  b.writeUInt32LE(sentinel?0x7fff0000:dataBytes,40);
  if(dataBytes>=4)b.writeInt16LE(-1337,44);
  return b;
}
function fixture(b:Buffer,options:ResponseInit={},allow=true){
  let calls=0,gates=0;
  const gateway=new GatewayClient('deepgram',base,async(url,init)=>{
    calls++;assert.match(url,/\/v1\/speak\?/);assert.equal(init?.method,'POST');
    assert.equal(new URL(url).searchParams.get('encoding'),'linear16');
    return new Response(new Uint8Array(b),{headers:{'content-type':'audio/wav'},...options});
  });
  const speech=new DeepgramSpeech(gateway,{scope,authorize:()=>{gates++;return allow;}});
  return {speech,gateway,calls:()=>calls,gates:()=>gates};
}
const code=(name:string)=>(e:unknown)=>e instanceof IntegrationError&&e.code===name;
test('exact Deepgram sentinel pair is normalized only after complete bounded HTTP body',async()=>{
  const b=wav();assert.equal(b.length,274604);
  const original=Buffer.from(b);
  const f=fixture(b),result=await f.speech.speak('Test.');
  assert.equal(result.mode,'buffered-http');assert.equal(result.mimeType,'audio/wav');
  assert.equal(result.bytes.readUInt32LE(4),274596);
  assert.equal(result.bytes.readUInt32LE(40),274560);
  assert.deepEqual(result.bytes,wav(274560,24000,false));
  assert.deepEqual(b,original);assert.equal(f.calls(),1);assert.equal(f.gates(),1);
  assert.equal(f.gateway.availability().state,'connected-unverified');
});
test('valid ordinary RIFF retained byte for byte, including bounded ancillary chunk',async()=>{
  const raw=wav(8,16000,false);
  const extra=Buffer.alloc(10);extra.write('JUNK');extra.writeUInt32LE(1,4);
  const b=Buffer.concat([raw.subarray(0,36),extra,raw.subarray(36)]);b.writeUInt32LE(b.length-8,4);
  for(const value of [raw,b])assert.deepEqual((await fixture(value).speech.speak('Test.')).bytes,value);
});
test('sentinel variant, incomplete headers, incorrect sample formats and duration refused',async()=>{
  const cases:Buffer[]=[wav(1),wav(0),wav(3),wav(960002,8000),wav(2,7900),wav(2,48001),wav().subarray(0,43)];
  for(const [offset,value,width] of [[4,0x7fff0025,4],[40,0x7fff0001,4],[40,4,4],[16,18,4],[20,3,2],[22,2,2],[28,48001,4],[32,1,2],[34,8,2]]){
    const b=wav(8);if(width===4)b.writeUInt32LE(value!,offset!);else b.writeUInt16LE(value!,offset!);cases.push(b);
  }
  for(const [offset,tag] of [[12,'JUNK'],[36,'LIST']] as const){const b=wav(8);b.write(tag,offset);cases.push(b);}
  const ordinary=wav(8,24000,false);ordinary.writeUInt32LE(0x7fff0000,40);cases.push(ordinary);
  for(const b of cases){const f=fixture(b);await assert.rejects(f.speech.speak('Test.'),code('invalid_response'));assert.equal(f.calls(),1);}
});
test('ordinary malformed, truncated, duplicate or unknown chunks stay rejected',async()=>{
  const raw=wav(8,16000,false);
  const wrong=Buffer.from(raw);wrong.writeUInt32LE(12,40);
  const unknown=Buffer.from(raw);unknown.write('xxxx',36);
  const tail=Buffer.concat([raw,Buffer.from([5,6])]);tail.writeUInt32LE(tail.length-8,4);
  const dupe=Buffer.concat([raw,raw.subarray(36)]);dupe.writeUInt32LE(dupe.length-8,4);
  for(const b of [wrong,unknown,tail,dupe,raw.subarray(0,raw.length-2)])await assert.rejects(fixture(b).speech.speak('Test.'),code('invalid_response'));
});
test('transport limits, partial responses, MIME and authorization remain enforced with no retries',async()=>{
  const b=wav(8);
  const denied=fixture(b,{},false);await assert.rejects(denied.speech.speak('Test.'),code('approval_required'));assert.equal(denied.calls(),0);
  const oversized=fixture(Buffer.alloc(2*1024*1024+1));await assert.rejects(oversized.speech.speak('Test.'),code('too_large'));assert.equal(oversized.calls(),1);
  const variants:ResponseInit[]=[{status:206},{headers:{'content-type':'audio/wav','content-range':'bytes 0-51/123'}},{headers:{'content-type':'audio/wav','content-length':'54'}},{headers:{'content-type':'application/json'}}];for(const options of variants){
    const f=fixture(b,options);await assert.rejects(f.speech.speak('Test.'),code('invalid_response'));assert.equal(f.calls(),1);
  }
});
