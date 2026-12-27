import { pathToFileURL } from 'node:url';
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
  const core=createCoreServer({store,auth,allowedOrigins});
  core.server.listen(port,host,()=>{const address=core.server.address();console.log('Merlin Core local fixture listening on '+host+':'+(typeof address==='object'&&address?address.port:port));});
  let closing=false;
  const shutdown=()=>{if(closing)return;closing=true;void core.stop().finally(()=>store.close());};
  process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) start();
