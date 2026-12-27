import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';

// Standard non-browser gate: the dedicated sandboxed browser suite is run
// explicitly by the browser job, never silently replaced with mocked proof.
test('default Core cannot mint compiled evidence or approve a forged intent plan through generic HTTP routes',async()=>{
  const store=new CoreStore(':memory:'),owner='fixture-owner',token='fixture-'+randomUUID(),auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true}]);
  const p=store.createProject('Synthetic unqualified project',owner),core=createCoreServer({store,auth});
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const address=core.server.address();assert(address&&typeof address==='object');
  const base='http://127.0.0.1:'+address.port+'/api/projects/'+p.id;
  async function req(path:string,body?:unknown){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json() as any};}
  try{
    assert.deepEqual((await req('/intents')).data,{enabled:false,mode:'disabled'});
    assert.equal((await req('/intents/capture',{})).status,503);
    assert.equal((await req('/events',{type:'intent.observed',payload:{objects:{fake:{width:999}}}})).status,400);
    assert.throws(()=>store.appendInternalEvent(p.id,'system','intent.verified',{claim:'passed'}),/authoritative/);
    const event=await req('/events',{type:'user.feedback',payload:{text:'Synthetic fake proof'}});assert.equal(event.status,201);
    const proposal=await req('/requirements',{title:'Fake proof',spec:{format:'merlin.intent/v0',planHash:'a'.repeat(64)},evidenceIds:[event.data.event.id]});assert.equal(proposal.status,400);assert.equal(proposal.data.error.code,'reserved_intent_plan');
    assert.equal((await req('/intents/verify',{requestId:randomUUID(),requirementId:'intent-'+'a'.repeat(64)})).status,503);
  }finally{await core.stop();store.close();}
});
