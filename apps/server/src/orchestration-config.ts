import { constants, accessSync, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import type { SchedulingPolicy } from '@merlin/intelligence';
import type { WorkerAuthorization } from './coordinator-port.ts';
import type { ManagedAgentsConfig } from './managed-agents.ts';
import type { IntentEvidenceHostConfig } from './intent-evidence-host.ts';
import type { WorkspacePreviewHostConfig } from './preview-host.ts';
import type { Authenticator, Principal } from './types.ts';
import { fingerprint, id, jsonObject } from './validation.ts';
import { workerCatalog, type WorkerRegistration } from './worker-capabilities.ts';

export interface OrchestrationConfig {
  projectId: string;
  owner: Principal;
  database: string;
  policy: SchedulingPolicy;
  workers: readonly WorkerRegistration[];
  grant: WorkerAuthorization;
  /** Only for the sole publisher with a fixture HTML and evidence allowlist. */
  reviewedOutputs?: 'publish-and-verify';
  /** Required in addition to external identity and per-operation live authorization. */
  connector?: {
    kind:'fly-connector';
    /** The installed provider credential belongs to the authorized deployment owner. */
    credentialSource:'owner-api-key';
    /** Non-secret UUID, issued by the operator for this exact connector/key configuration. */
    credentialBindingId:string;
    explicitlyEnabled:true;
    isolatedExecution:true;
    accountEntitled:true;
    hardLimitEnforced:true;
    unitsPerInstruction:number;
    maxProviderUnits:number;
    expiresAt:number;
  };
}

function contains(parent:string,child:string) {
  const r=relative(parent,child);
  return !r || r!=='..' && !r.startsWith('..'+sep) && !isAbsolute(r);
}

function directory(path:string) {
  if (!isAbsolute(path) || realpathSync(path)!==path) throw Error('noncanonical_storage');
  const stat=lstatSync(path);
  if (!stat.isDirectory() || stat.mode & 0o077 || stat.uid!==process.getuid?.()) throw Error('private_directory_required');
  if (contains(realpathSync(process.cwd()),path) || contains(path,realpathSync(process.cwd())) ||
    contains(path,realpathSync(homedir()))) throw Error('dedicated_storage_required');
  return [stat.dev,stat.ino];
}

/** Qualifies operator-owned paths without opening a session or reading a provider profile. */
export function qualifyInstallation(
  corePath:string, auth:Authenticator, agents:ManagedAgentsConfig, config:OrchestrationConfig,
  preview?:WorkspacePreviewHostConfig, evidence?:IntentEvidenceHostConfig,
) {
  const mode=agents.mode, {policy,database,grant,connector}=config;
  const projectId=id(config.projectId,'projectId'), ownerId=id(config.owner.id,'ownerId');
  if (!isAbsolute(corePath)||!isAbsolute(database)||!isAbsolute(agents.stateDirectory)||
    mode!==policy.mode || !agents.workers.length || agents.workers.length>16 ||
    agents.workers.some(w=>w.projectId!==projectId) ||
    typeof grant?.current!=='function'||typeof grant.refresh!=='function' || !grant.current())
    throw Error('dedicated_worker_grant_required');
  if (config.owner.roleCeiling!==undefined && config.owner.roleCeiling!=='owner') throw Error('owner_required');
  const roots=[dirname(corePath),dirname(database),agents.stateDirectory,...agents.workers.map(w=>w.workspaceRoot)];
  if(preview)roots.push(preview.stagingRoot);
  if (mode==='fixture') {
    if (auth.mode!=='local-fixture'||config.owner.authScope!==undefined||connector) throw Error('fixture_auth_required');
  } else {
    if(auth.mode!=='external'||!config.owner.authScope||preview||evidence||typeof agents.authorizeLiveOperation!=='function'||
      connector?.kind!=='fly-connector'||connector.credentialSource!=='owner-api-key'||
      typeof connector.credentialBindingId!=='string'||!/^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.test(connector.credentialBindingId)||
      connector.explicitlyEnabled!==true||connector.isolatedExecution!==true||
      connector.accountEntitled!==true||connector.hardLimitEnforced!==true||
      !Number.isSafeInteger(connector.expiresAt)||connector.expiresAt<=Date.now()||
      connector.unitsPerInstruction!==policy.unitsPerInstruction||connector.maxProviderUnits!==policy.maxProviderUnits)
      throw Error('native_connector_entitlement_required');
    for(const w of agents.workers) {
      if(w.providerEnv!==undefined||w.authorization?.confirmed!==true||w.authorization.kind!=='fly-connector'||
        !w.binary||!isAbsolute(w.binary)||!contains(w.workerHome,w.codexHome)||w.workerHome===w.codexHome)
        throw Error('native_connector_configuration_required');
      roots.push(w.workerHome);
    }
  }
  for(const [index,a] of roots.entries()) {
    if(roots.slice(0,index).some(b=>contains(a,b)||contains(b,a)))throw Error('storage_overlap');
  }
  function identity() {
    const result=roots.map(directory);
    if(agents.mode==='live')for(const w of agents.workers) {
      result.push(directory(w.codexHome));
      const executable=w.binary!;
      const stat=lstatSync(executable);
      if(!stat.isFile()||realpathSync(executable)!==executable||stat.mode & 0o022||
        stat.uid!==0 && stat.uid!==process.getuid?.() || roots.some(root=>contains(root,executable)))
        throw Error('untrusted_connector_binary');
      accessSync(executable,constants.X_OK);
      result.push([stat.dev,stat.ino,stat.size,stat.mtimeMs]);
    }
    return JSON.stringify(result);
  }
  const originalIdentity=identity();
  const allowed=evidence?.projects[0];
  if(config.reviewedOutputs!==undefined && (config.reviewedOutputs!=='publish-and-verify' ||
    mode!=='fixture' || !preview || !allowed))throw Error('reviewed_fixture_publisher_required');
  const publishers=config.workers.filter(w=>w.capabilities.some(k=>k!=='audit'));
  if (mode==='fixture' && (publishers.length||preview||evidence) &&
    (!preview||!allowed||evidence?.projects.length!==1||allowed.projectId!==projectId||allowed.ownerId!==ownerId||
      publishers.length!==1||allowed.workerId!==publishers[0]!.workerId))throw Error('reviewed_fixture_publisher_required');
  const catalog=workerCatalog(config.workers,mode,!!preview && !!allowed);
  if (agents.workers.length!==catalog.workers.length||agents.workers.some(w=>!catalog.workers.some(v=>v.workerId===w.workerId)))
    throw Error('managed_catalog_mismatch');
  // Persist a binding digest only. Paths and operator callbacks stay private.
  const scope=fingerprint(jsonObject({version:1,scope:id(policy.scope,'grant scope'),corePath,roots,database,
    provider:agents.mode==='live'?agents.workers.map(w=>[w.workerId,w.codexHome,w.binary]):null,
    connector:connector??null, reviewed:allowed??null,
    ...(config.reviewedOutputs?{reviewedOutputs:config.reviewedOutputs}:{})}));
  const expiry=connector?.expiresAt;
  return {catalog,scheduling:{...policy,scope},grant:{
    refresh:(signal:AbortSignal)=>grant.refresh(signal),
    current:()=>{
      try {return (!expiry||Date.now()<expiry)&&grant.current()===true&&identity()===originalIdentity;}
      catch {return false;}
    },
  }};
}
