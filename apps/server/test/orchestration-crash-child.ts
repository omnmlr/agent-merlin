/** Disposable writer for the independent recovery suite. No listener or live mode. */
import { pathToFileURL } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectSchedule } from '@merlin/intelligence';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { attachCoordinator } from '../src/coordinator-port.ts';
import { ManagedAgentManager } from '../src/managed-agents.ts';
import { workerCatalog } from '../src/worker-capabilities.ts';
import { CoreStore } from '../src/store.ts';
import { configuration } from './orchestration-lab.ts';

export function writer(root:string,projectId:string) {
  if(dirname(root)!==tmpdir()||!basename(root).startsWith('merlin-orchestration-'))throw Error('disposable test only');
  const {managedAgents,orchestration}=configuration(root,projectId,'test-owner');
  const {owner,policy,database,grant,workers}=orchestration;
  const auth=createFixtureAuthenticator([{id:owner.id,token:'disposable-crash-recovery'}]);
  const store=new CoreStore(join(root,'core','project.sqlite'));
  const manager=new ManagedAgentManager(store,auth,managedAgents);
  const catalog=workerCatalog(workers,'fixture',false);
  const scheduling=inspectSchedule(policy,catalog).policy;
  const lane=attachCoordinator(store,manager,{owner,projectId,grant,database,scheduling,catalog});
  async function order(seq:number,kind:'start'|'resume'='start') {
    const [session]=manager.list(projectId,owner).agents;
    return lane.order({id:'task-'+seq,seq,expectedProjectRevision:store.getProject(projectId).revision,actorId:owner.id,projectId,
      direction:kind==='resume'?{kind,sessionId:session!.sessionId,threadId:session!.threadId}:
        {kind,workerId:'inspector',instruction:'hold',skill:'audit',output:'checkpoint'}},async()=>true);
  }
  return {store,lane,order,close:async()=>{await lane.close();await manager.close();store.close();}};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [root,projectId,point]=process.argv.slice(2);
  if(!root||!projectId||!['reserved','sent','committed'].includes(point??''))throw Error('missing isolated test inputs');
  const {store,lane,order}=writer(root,projectId);
  const check=store.orchestration.check.bind(store.orchestration);
  const commit=store.completeManagedOperation.bind(store);
  const lookup=store.orchestration.lookup.bind(store.orchestration);
  // Exit without awaiting cleanup at three distinct durable boundaries.
  store.orchestration.check=(who,scope)=>{
    check(who,scope);
    if(point==='reserved'&&scope.command.kind==='submit')process.exit(71);
  };
  store.completeManagedOperation=(project,id,res)=>{
    if(point==='sent'&&res.body.operation==='submit')process.exit(72);
    commit(project,id,res);
  };
  store.orchestration.lookup=(who,mode,c)=>{
    const row=lookup(who,mode,c);
    if(point==='committed'&&c.kind==='submit'&&row?.httpStatus===200)process.exit(73);
    return row;
  };
  await lane.start();
  await order(1);
  await lane.settled();
  throw Error('expected crash point was not reached');
}
