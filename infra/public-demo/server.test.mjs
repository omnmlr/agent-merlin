import {test} from 'node:test';import {strict as a} from 'node:assert';import {mkdtempSync,writeFileSync,mkdirSync,readFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {makeDemo} from './server.mjs';import http from 'node:http';
test('only public build and bounded same-origin prompt route; restart retains capacity',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'demo-test-'));const root=join(dir,'public');mkdirSync(root);writeFileSync(join(root,'index.html'),'Demo');writeFileSync(join(dir,'secret.txt'),'private');const budget=join(dir,'budget');writeFileSync(budget,'0');let origin='http://localhost';let host='example.test';let calls=0;const s=makeDemo({origin:'https://'+host,staticRoot:root,budgetFile:budget,limit:1,complete:async(msg)=>{calls++;a.match(msg[0].content,/OpenChess/);return {reply:'A clear button.',partial:false};}});
 await new Promise(r=>s.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+s.address().port;
 try{const request=(p,options={})=>new Promise((resolve,reject)=>{const q=http.request(origin+p,{method:options.method||'GET',headers:{host,...options.headers}},r=>{const c=[];r.on('data',b=>c.push(b));r.on('end',()=>{const body=Buffer.concat(c).toString();resolve({status:r.statusCode,text:async()=>body,json:async()=>JSON.parse(body)});});});q.on('error',reject);q.end(options.body);});const get=(p,h={})=>request(p,{headers:h});a.equal(await(await get('/')).text(),'Demo');a.equal((await get('/secret.txt')).status,404);a.equal((await get('/api/whoami')).status,404);a.equal((await get('/api/projects/private/model/status')).status,404);a.equal((await get('/api/projects/local-forme/model/status')).status,404);a.equal((await get('/api/projects/public-demo/model/status')).status,200);a.equal((await get('/',{authorization:'Bearer secret'})).status,403);
  const post=(p,body,source)=>request(p,{method:'POST',headers:{origin:source,'content-type':'application/json'},body:JSON.stringify(body)});
  const path='/api/projects/public-openchess/model/reply';a.equal((await post(path,{message:'Test'},'https://evil.test')).status,403);a.equal((await post(path,{message:'Test',url:'file:///secret'},'https://'+host)).status,400);
  const r=await post(path,{message:'What is selected?',selection:{objectId:'hero.cta'}},'https://'+host);a.equal(r.status,200);a.equal((await r.json()).source,'local-cpu');a.equal((await post(path,{message:'again'},'https://'+host)).status,429);a.equal(calls,1);a.equal(readFileSync(budget,'utf8').trim(),'1');
 }finally{await new Promise(r=>s.close(r));rmSync(dir,{recursive:true,force:true});}
});

test('native voice route requires same origin, explicit consent and canonical WAV; shares durable budget',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'demo-voice-test-'));const root=join(dir,'public');mkdirSync(root);writeFileSync(join(root,'index.html'),'Demo');const budget=join(dir,'budget');writeFileSync(budget,'0');
 const wav=Buffer.alloc(44+160*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
 let stt=0,model=0,tts=0;
 const origin='https://example.test',host='example.test';
 const s=makeDemo({origin,staticRoot:root,budgetFile:budget,limit:1,voice:{open:async()=>({transcribe:async b=>{stt++;a.equal(b.length,wav.length);return 'What is OpenChess?';},speak:async text=>{tts++;a.equal(text,'A chess connector.');return Buffer.from(wav);}})},complete:async m=>{model++;a.equal(m.at(-1).content,'What is OpenChess?');return {reply:'A chess connector.'};}});
 await new Promise(r=>s.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+s.address().port;
 const req=(body,headers)=>new Promise((resolve,reject)=>{const q=http.request(url+'/api/projects/public-openchess/model/voice',{method:'POST',headers:{host,'content-type':'audio/wav',...headers}},r=>{const chunks=[];r.on('data',b=>chunks.push(b));r.on('end',()=>resolve({status:r.statusCode,value:JSON.parse(Buffer.concat(chunks).toString())}));});q.on('error',reject);q.end(body);});
 try{
  a.equal((await req(wav,{origin})).status,403);
  a.equal((await req(wav,{origin:'https://evil.test','x-merlin-voice-consent':'own-voice-v1'})).status,403);
  a.equal((await req(Buffer.from('invalid'),{origin,'x-merlin-voice-consent':'own-voice-v1'})).status,400);
  a.equal(stt,0);a.equal(readFileSync(budget,'utf8').trim(),'0');
  const success=await req(wav,{origin,'x-merlin-voice-consent':'own-voice-v1'});a.equal(success.status,200);a.equal(success.value.transcription,'deepgram');a.equal(success.value.speech,'deepgram');a.equal(success.value.transcript,'What is OpenChess?');a.equal(success.value.reply,'A chess connector.');a.equal(stt,1);a.equal(model,1);a.equal(tts,1);a.equal(readFileSync(budget,'utf8').trim(),'1');
  a.equal((await req(wav,{origin,'x-merlin-voice-consent':'own-voice-v1'})).status,429);a.equal(stt,1);
 }finally{await new Promise(r=>s.close(r));rmSync(dir,{recursive:true,force:true});}
});
