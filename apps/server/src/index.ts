import { pathToFileURL, fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { ManagedAgentsConfig } from './managed-agents.ts';
import { createFixtureAuthenticator } from './auth.ts';
import { createWorkOSStagingAuthenticator,workOSStagingScope } from './workos-auth.ts';
import { resolveSponsorOperator } from './sponsor-operator.ts';
import { SponsorHost } from './sponsor-host.ts';
import type { Authenticator, Role } from './types.ts';
import { CoreStore } from './store.ts';
import { createCoreServer } from './server.ts';
import type { FixtureIdentity } from './auth.ts';
import type { FixtureIntelligenceConfig } from './intelligence-fixture-host.ts';
export type { FixtureIntelligenceConfig } from './intelligence-fixture-host.ts';
export type { OwnerDesignHostConfig } from './owner-design-host.ts';
export type { DesignDocument } from './owner-design-state.ts';

export { createCoreServer } from './server.ts';
export { CoreStore } from './store.ts';
export { createFixtureAuthenticator } from './auth.ts';
export { createWorkOSStagingAuthenticator,workOSStagingScope } from './workos-auth.ts';
export { resolveSponsorOperator,SPONSOR_OPERATOR_MAX_LIMITS } from './sponsor-operator.ts';
export type { SponsorOperatorMode,SponsorOperatorContext,SponsorOperatorResult,SponsorOperatorSummary } from './sponsor-operator.ts';
export type { WorkOSStagingConfig } from './workos-auth.ts';
export { makeCounterFixture,counterFixtureActions } from './fixtures.ts';
export { makeMessageFixture,messageFixtureActions } from './message-fixture.ts';
export type * from './types.ts';
export type { SponsorHostConfig, SponsorHostProject } from './sponsor-host.ts';
export type { WorkspacePreviewHostConfig } from './preview-host.ts';
export type { IntentEvidenceHostConfig,IntentEvidenceProjectConfig,RegisteredSemanticTarget } from './intent-evidence-host.ts';
export type { IntentEvidenceSource,IntentCapture,IntentCorrectionReceipt,IntentVerification } from './intent-evidence-contract.ts';
export type { FixtureDecisionBinding,FixtureOperationBindingRecord,FixtureOperationKind,OperationLookupIdentity,HistoricalOperationReceipt } from './fixture-operation-receipt.ts';
export type { ManagedPreviewReceipt,ManagedPreviewLineage } from './preview-contract.ts';
export { VOICE_CAPTURE_MAX_BYTES, VOICE_CAPTURE_MAX_MS, VOICE_CAPTURE_MAX_JSON_BYTES } from './voice-ingress.ts';
export type { ApprovalContext, VerifiedApprovalContext } from './managed-lineage.ts';
export type { ManagedAgentsConfig, FixtureManagedWorker, LiveManagedWorker, LiveOperationAuthorization, ManagedApprovalPreview } from './managed-agents.ts';

async function start(): Promise<void> {
  const authMode=process.env.MERLIN_AUTH_MODE;
  if(authMode!=='local-fixture'&&authMode!=='workos-staging')throw new Error('Explicit authentication mode required: local-fixture or workos-staging');
  const fixture=authMode==='local-fixture';
  const host=process.env.MERLIN_HOST??'127.0.0.1';
  const stagingWebMode=process.env.MERLIN_STAGING_WEB??'0';
  if(stagingWebMode!=='0'&&stagingWebMode!=='1')throw new Error('MERLIN_STAGING_WEB must be 0 or 1');
  const stagingWeb=stagingWebMode==='1';
  if(stagingWeb&&(fixture||!['127.0.0.1','::1','localhost','0.0.0.0'].includes(host)))throw new Error('Staging web requires WorkOS staging and an explicitly bounded listener');
  if(stagingWeb&&process.env.MERLIN_WORKOS_SUCCESS_PATH&&process.env.MERLIN_WORKOS_SUCCESS_PATH!=='/')throw new Error('Staging web returns only to the fixed root application');
  const stagingWebDirectory=stagingWeb?fileURLToPath(new URL('../../web/dist-staging',import.meta.url)):undefined;
  if(fixture&&!['127.0.0.1','localhost','::1'].includes(host))throw new Error('Local fixture mode must bind to loopback only');
  const port=Number(process.env.MERLIN_PORT??'8787');
  if(!Number.isInteger(port)||port<0||port>65535)throw new Error('Invalid MERLIN_PORT');
  const dbPath=process.env.MERLIN_DB_PATH??(fixture?'merlin.sqlite':null);
  if(!dbPath)throw new Error('WorkOS staging requires an explicit separate MERLIN_DB_PATH');
  let auth:Authenticator;
  let stagingScopes:readonly string[]|undefined;
  if(fixture){
    const identities:FixtureIdentity[]=[];
    for(const [role,env] of [['owner','MERLIN_OWNER_TOKEN'],['collaborator','MERLIN_COLLABORATOR_TOKEN'],['viewer','MERLIN_VIEWER_TOKEN']] as const){
      const token=process.env[env];
      if(token)identities.push({id:'fixture-'+role,token,canCreateProject:role==='owner'});
    }
    if(!identities.some(i=>i.canCreateProject))throw new Error('MERLIN_OWNER_TOKEN must be configured');
    auth=createFixtureAuthenticator(identities);
  }else{
    if(['MERLIN_OWNER_TOKEN','MERLIN_COLLABORATOR_TOKEN','MERLIN_VIEWER_TOKEN'].some(k=>process.env[k]))throw new Error('Do not mix fixture credentials with WorkOS staging');
    const required=(key:string):string=>{const value=process.env[key];if(!value)throw new Error('Missing required '+key);return value;};
    let roleMap:Record<string,Role>;
    try{
      const raw=JSON.parse(required('MERLIN_WORKOS_ROLE_MAP')) as unknown;
      if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error();
      roleMap=raw as Record<string,Role>;
    }catch{throw new Error('MERLIN_WORKOS_ROLE_MAP must be a JSON object of role slugs and project privilege ceilings');}
    const clientId=required('MERLIN_WORKOS_CLIENT_ID'),expectedIssuer=required('MERLIN_WORKOS_EXPECTED_ISSUER');
    const organizationIds=required('MERLIN_WORKOS_ORGANIZATION_IDS').split(',').map(x=>x.trim());
    if(stagingWeb&&organizationIds.length!==1)throw new Error('Staging web requires one explicitly enrolled organization');
    auth=createWorkOSStagingAuthenticator({
      clientId,apiKey:required('MERLIN_WORKOS_API_KEY'),expectedIssuer,appOrigin:required('MERLIN_WORKOS_APP_ORIGIN'),organizationIds,
      roleMap,successPath:process.env.MERLIN_WORKOS_SUCCESS_PATH,
    });
    stagingScopes=organizationIds.map(org=>workOSStagingScope(clientId,expectedIssuer,org));
  }
  const store=new CoreStore(dbPath);
  const allowedOrigins=process.env.MERLIN_ALLOWED_ORIGINS?.split(',').map(o=>o.trim()).filter(Boolean);
  let managedAgents:ManagedAgentsConfig|undefined;
  const managedMode=process.env.MERLIN_MANAGED_AGENT_MODE??'disabled';
  if(managedMode==='fixture'){
    if(!fixture)throw new Error('Synthetic managed agents cannot run in WorkOS staging');
    const projectId=process.env.MERLIN_MANAGED_PROJECT_ID;
    const stateDirectory=process.env.MERLIN_MANAGED_STATE_DIR;
    const workspaceRoot=process.env.MERLIN_MANAGED_WORKSPACE_DIR;
    if(!projectId||!stateDirectory||!workspaceRoot)throw new Error('Managed fixture requires MERLIN_MANAGED_PROJECT_ID, MERLIN_MANAGED_STATE_DIR and MERLIN_MANAGED_WORKSPACE_DIR');
    const fixtureProcess=fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url));
    managedAgents={mode:'fixture',stateDirectory,workers:[{
      projectId,workerId:process.env.MERLIN_MANAGED_WORKER_ID??'fixture-worker',workspaceRoot,
      command:process.execPath,args:[fixtureProcess],
      fixtureEnv:{FIXTURE_STATE_PATH:join(stateDirectory,'synthetic-provider.json'),FIXTURE_TRACE_PATH:join(stateDirectory,'synthetic-provider-trace.jsonl')},
      requestTimeoutMs:2000,approvalTimeoutMs:120000,
    }]};
  }else if(managedMode!=='disabled'){
    throw new Error('Standalone CLI permits only disabled or explicit local synthetic fixture agents. Live mode needs injected external auth and operator policy.');
  }
  let intelligenceFixture:FixtureIntelligenceConfig|undefined;
  const intelligenceMode=process.env.MERLIN_INTELLIGENCE_MODE??'disabled';
  if(intelligenceMode==='fixture'){
    const projectId=process.env.MERLIN_INTELLIGENCE_PROJECT_ID,stateDirectory=process.env.MERLIN_INTELLIGENCE_STATE_DIR;
    if(!fixture||!projectId||!stateDirectory)throw new Error('Explicit local intelligence fixture requires MERLIN_INTELLIGENCE_PROJECT_ID and MERLIN_INTELLIGENCE_STATE_DIR');
    intelligenceFixture={mode:'fixture',projectId,ownerId:'fixture-owner',stateDirectory};
  }else if(intelligenceMode!=='disabled')throw new Error('Intelligence mode must be disabled or fixture');
  const designMode=process.env.MERLIN_OWNER_DESIGN_MODE??'disabled';
  const localMode=process.env.MERLIN_LOCAL_DESIGN_MODE??'disabled';
  if(localMode!=='disabled'&&(localMode!=='qwen-local-design'||designMode!=='workos-staging-structured'))
    throw Error('Local design inference requires explicit owner structured design');
  const localInference=localMode==='qwen-local-design'?{
    mode:'qwen-local-design' as const,binaryPath:process.env.MERLIN_LOCAL_DESIGN_BINARY??'',binarySha256:process.env.MERLIN_LOCAL_DESIGN_BINARY_SHA256??'',modelPath:process.env.MERLIN_LOCAL_DESIGN_MODEL??''
  }:undefined;
  const ownerDesign=designMode==='workos-staging-structured'?{
    mode:'workos-staging-structured' as const,chromiumPath:process.env.MERLIN_OWNER_DESIGN_CHROMIUM_PATH??'',...(localInference?{localInference}:{})
  }:undefined;
  if(designMode!=='disabled'&&(!ownerDesign||!stagingWeb||fixture||!ownerDesign.chromiumPath))
    throw Error('Owner structured design requires explicit WorkOS staging web and fixed operator Chromium path');
  let core:ReturnType<typeof createCoreServer>;
  try{
    const sponsor=await resolveSponsorOperator(process.env,{store,auth,stagingScopes});
    if(sponsor.summary.validateOnly){
      // Constructor validation only: no listening server, auth handshake,
      // managed process, provider operation, token or connector URL output.
      if(sponsor.host)new SponsorHost(store,auth,sponsor.host);
      console.log('Merlin sponsor configuration validated '+JSON.stringify(sponsor.summary));
      store.close();return;
    }
    core=createCoreServer({store,auth,allowedOrigins,managedAgents,sponsorHost:sponsor.host,intelligenceFixture,stagingWebDirectory,ownerDesign});
    if(sponsor.host)console.log('Merlin sponsor operator configured '+JSON.stringify(sponsor.summary));
  }catch(error){store.close();throw error;}
  core.server.listen(port,host,()=>{const address=core.server.address();console.log('Merlin Core '+authMode+' listening on '+host+':'+(typeof address==='object'&&address?address.port:port));});
  let closing=false;
  const shutdown=()=>{if(closing)return;closing=true;void core.stop().finally(()=>store.close());};
  process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)void start().catch(error=>{console.error(error instanceof Error?error.message:'Merlin Core startup rejected');process.exitCode=1;});
