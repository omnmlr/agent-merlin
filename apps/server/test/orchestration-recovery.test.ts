import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CoreStore } from '../src/store.ts';
import { writer } from './orchestration-crash-child.ts';
import { directories } from './orchestration-lab.ts';

const child=fileURLToPath(new URL('./orchestration-crash-child.ts',import.meta.url));

function read(path:string,sql:string) {
  const db=new DatabaseSync(path,{readOnly:true});
  try { return db.prepare(sql).get(); } finally { db.close(); }
}

for(const [point,exit,receipt,submits] of [
  ['reserved',71,undefined,0],
  ['sent',72,'pending',1],
  ['committed',73,'complete',1],
] as const) {
  test('unclean '+point+' exit recovers the durable prefix without taking the adapter lock or retrying',async t=>{
    const root=directories();
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const core=join(root,'core','project.sqlite'), journal=join(root,'journal','tasks.sqlite');
    const store=new CoreStore(core);
    const {id}=store.createProject('Disposable','test-owner');
    store.close();
    const crash=spawnSync(process.execPath,['--experimental-strip-types',child,root,id,point],
      {encoding:'utf8',timeout:15000});
    assert.ifError(crash.error);
    assert.equal(crash.status,exit,crash.stderr);
    // Inspect the committed prefix using a separate read-only SQLite connection.
    const state=()=>JSON.parse(String(read(journal,'SELECT body FROM intelligence')?.body));
    const before=state();
    assert.equal(before.pending.kind,'submit');
    assert.equal(before.schedule.turns,1);
    assert.deepEqual(before.uncertain,[]);
    const admission=read(core,"SELECT status,id FROM managed_operations WHERE operation='submit'");
    assert.equal(admission?.status,receipt);
    if(admission)assert.equal(admission.id,before.pending.requestId);
    const lock=join(root,'sessions','.merlin-managed-core.lock'), original=readFileSync(lock);
    const trace=()=>readFileSync(join(root,'sessions','inspector.jsonl'),'utf8').trim()
      .split('\n').map(line=>JSON.parse(line).method);
    const methods=trace();
    assert.equal(methods.filter(m=>m==='thread/start').length,1);
    assert.equal(methods.filter(m=>m==='turn/start').length,submits);
    for(let reopen=1;reopen<=4;reopen++) {
      const x=writer(root,id);
      try {
        await x.lane.start();
        await x.lane.settled();
        const s=await x.lane.status(), first=s.tasks[0]!;
        assert.equal(x.lane.lease().generation,before.schedule.generation+reopen);
        assert.equal(x.lane.lease().grantId,before.schedule.grantId);
        assert.deepEqual(s.unresolved,receipt==='complete'?[]:[before.pending.requestId]);
        assert.equal(first.status,'uncertain');
        assert.equal(first.admissionId,receipt==='complete'?before.pending.requestId:null);
        if(reopen===1) {
          await x.order(2,'resume');
          await x.lane.settled();
          await x.order(3);
          await x.lane.settled();
        }
        const after=await x.lane.status();
        assert.equal(after.tasks[1]?.status,'queued');
        assert.equal(after.agents[0]?.connection,'detached');
      } finally { await x.close(); }
      assert.ok(original.equals(readFileSync(lock)),'an old adapter lock must stay untouched');
      assert.deepEqual(trace(),methods);
      assert.equal(state().schedule.turns,1);
      assert.equal(state().schedule.readbacks[before.pending.requestId],receipt==='complete'?1:Math.min(reopen,3));
    }
  });
}
