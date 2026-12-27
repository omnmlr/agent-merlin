import { pathToFileURL, fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { ManagedAgentsConfig } from './managed-agents.ts';
import { createFixtureAuthenticator } from './auth.ts';
import { CoreStore } from './store.ts';
import { createCoreServer } from './server.ts';
import type { FixtureIdentity } from './auth.ts';

export { createCoreServer } from './server.ts';
export { CoreStore } from './store.ts';
export { createFixtureAuthenticator } from './auth.ts';
export { makeCounterFixture,counterFixtureActions } from './fixtures.ts';
export { makeMessageFixture,messageFixtureActions } from './message-fixture.ts';
export type * from './types.ts';
export type { ManagedAgentsConfig, FixtureManagedWorker, LiveManagedWorker, LiveOperationAuthorization } from './managed-agents.ts';

function start(): void {
  if(process.env.MERLIN_AUTH_MODE!=='local-fixture') throw new Error('No live authentication provider is configured. Set MERLIN_AUTH_MODE=local-fixture for local testing only.');
  const host=process.env.MERLIN_HOST??'127.0.0.1';
  if(!['127.0.0.1','localhost','::1'].includes(host))throw new Error('Local fixture mode must bind to loopback only');
  const port=Number(process.env.MERLIN_PORT??'8787');
  if(!Number.isInteger(port)||port<0||port>65535)throw new Error('Invalid MERLIN_PORT');
  const dbPath=process.env.MERLIN_DB_PATH??'merlin.sqlite';
  const identities:FixtureIdentity[]=[];
  for(const [role,env] of [['owner','MERLIN_OWNER_TOKEN'],['collaborator','MERLIN_COLLABORATOR_TOKEN'],['viewer','MERLIN_VIEWER_TOKEN']] as const){
    const token=process.env[env];
    if(token)identities.push({id:'fixture-'+role,token,canCreateProject:role==='owner'});
  }
  if(!identities.some(i=>i.canCreateProject))throw new Error('MERLIN_OWNER_TOKEN must be configured');
  const auth=createFixtureAuthenticator(identities);
  const store=new CoreStore(dbPath);
  const allowedOrigins=process.env.MERLIN_ALLOWED_ORIGINS?.split(',').map(o=>o.trim()).filter(Boolean);
  let managedAgents:ManagedAgentsConfig|undefined;
  const managedMode=process.env.MERLIN_MANAGED_AGENT_MODE??'disabled';
  if(managedMode==='fixture'){
    const projectId=process.env.MERLIN_MANAGED_PROJECT_ID;
    const stateDirectory=process.env.MERLIN_MANAGED_STATE_DIR;
    const workspaceRoot=process.env.MERLIN_MANAGED_WORKSPACE_DIR;
    if(!projectId||!stateDirectory||!workspaceRoot)throw new Error('Managed fixture requires MERLIN_MANAGED_PROJECT_ID, MERLIN_MANAGED_STATE_DIR and MERLIN_MANAGED_WORKSPACE_DIR');
    const fixture=fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url));
    managedAgents={mode:'fixture',stateDirectory,workers:[{
      projectId,workerId:process.env.MERLIN_MANAGED_WORKER_ID??'fixture-worker',workspaceRoot,
      command:process.execPath,args:[fixture],
      fixtureEnv:{FIXTURE_STATE_PATH:join(stateDirectory,'synthetic-provider.json'),FIXTURE_TRACE_PATH:join(stateDirectory,'synthetic-provider-trace.jsonl')},
      requestTimeoutMs:2000,approvalTimeoutMs:120000,
    }]};
  }else if(managedMode!=='disabled'){
    throw new Error('Standalone CLI permits only disabled or explicit local synthetic fixture agents. Live mode needs injected external auth and operator policy.');
  }
  const core=createCoreServer({store,auth,allowedOrigins,managedAgents});
  core.server.listen(port,host,()=>{const address=core.server.address();console.log('Merlin Core local fixture listening on '+host+':'+(typeof address==='object'&&address?address.port:port));});
  let closing=false;
  const shutdown=()=>{if(closing)return;closing=true;void core.stop().finally(()=>store.close());};
  process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) start();
