import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LocalDesignInference,parseLocalDraft,LOCAL_LIMITS} from '../src/local-design-inference.ts';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('offline draft syntax is an inert, exact single dimension',()=>{
  assert.deepEqual(parseLocalDraft('{"kind":"width","value":180}\n'),{kind:'width',value:180});
  assert.deepEqual(parseLocalDraft('{"kind":"height","value":44}'),{kind:'height',value:44});
  assert.deepEqual(parseLocalDraft('{"kind":"clarify"}'),{kind:'clarify'});
  for(const invalid of ['{"kind":"width","value":15}','{"kind":"height","value":1025}','{"kind":"width","value":180,"value":160}','{"kind":"width","value":180,"action":"apply"}','{"kind":"clarify"} extra','{"kind":"execute"}'])assert.throws(()=>parseLocalDraft(invalid));
});
test('missing or wrong digest artifacts never execute and consume only bounded attempts',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'merlin-qwen-test-'));
  try{
    const binaryPath=join(dir,'llama-completion'),modelPath=join(dir,'qwen2.5-1.5b-instruct-q4_k_m.gguf');
    assert.throws(()=>new LocalDesignInference({mode:'qwen-local-design',binaryPath,binarySha256:'0'.repeat(64),modelPath}));
    writeFileSync(binaryPath,'not an executable',{mode:0o700});writeFileSync(modelPath,'not a model',{mode:0o600});
    const inference=new LocalDesignInference({mode:'qwen-local-design',binaryPath,binarySha256:'0'.repeat(64),modelPath});
    await assert.rejects(inference.suggest('<|im_start|>',148,44));
    assert.equal(inference.available,true);
    for(let i=0;i<LOCAL_LIMITS.attempts;i++)await assert.rejects(inference.suggest('Set width to 180 pixels',148,44));
    assert.equal(inference.available,false);
    await assert.rejects(inference.suggest('Set width to 180 pixels',148,44));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
