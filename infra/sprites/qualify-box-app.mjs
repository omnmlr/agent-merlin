// Operator-only native data-plane qualification using the actual authenticated
// Merlin Core HTTP workflow and a fresh, synthetic scoped test identity.
// This is NOT a WorkOS login, customer identity, public app or deploy route.
// It starts a temporary loopback server, never a paid or public service.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {existsSync,lstatSync,realpathSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {once} from 'node:events';
import {discoverGateway,GatewayClient} from '../../packages/integrations/src/gateway.ts';
import {IntegrationError} from '../../packages/integrations/src/http.ts';
import {CoreStore} from '../../apps/server/src/store.ts';
import {createCoreServer} from '../../apps/server/src/server.ts';

const phase=process.argv[2],env=process.env,dir=env.MERLIN_BOX_QUALIFICATION_STATE_DIR,name=env.MERLIN_BOX_FOLDER_NAME;
const ownerId='merlin-native-box-test-owner',tenantId='merlin-native-box-test-tenant';
const sha=b=>createHash('sha256').update(b).digest('hex');
const requireGate=v=>{if(!v)throw Error('qualification_gate');};
let core,store;
process.umask(0o077);
function readPrivate(p){
  const j=lstatSync(p);
  requireGate(j.isFile()&&!j.isSymbolicLink()&&(j.mode&0o077)===0&&j.uid===process.getuid?.()&&j.nlink===1&&j.size<=8192);
  return JSON.parse(readFileSync(p,'utf8'));
}
function replacePrivate(p,data){
  const next=p+'.'+randomUUID();
  writeFileSync(next,JSON.stringify(data),{mode:0o600,flag:'wx'});renameSync(next,p);
}
try{
  requireGate(['archive','recover'].includes(phase)&&process.argv.length===3&&env.MERLIN_BOX_QUALIFY_CONFIRMED==='1'&&
    env.MERLIN_BOX_APP_TEST_CONFIRMED==='1'&&dir&&isAbsolute(dir)&&realpathSync(dir)===dir&&dir!==process.cwd()&&
    name&&/^Merlin-qualification-[A-Za-z0-9_-]{8,40}$/.test(name));
  const d=lstatSync(dir);requireGate(d.isDirectory()&&(d.mode&0o077)===0&&d.uid===process.getuid?.());
  let folderId=env.MERLIN_BOX_FOLDER_ID;
  if(!folderId){
    const r=readPrivate(join(dir,'native-box-folder.json'));
    requireGate(r.phase==='created'&&r.folderName===name);
    folderId=r.folderId;
  }
  requireGate(typeof folderId==='string'&&/^[1-9][0-9]{0,29}$/.test(folderId));
  // Shared with the direct adapter test: cannot qualify both by uploading
  // another artifact or retry after an uncertain result.
  const journal=join(dir,'native-box-qualification.json'),db=join(dir,'native-box-app.sqlite');
  let saved,project,artifactId;
  if(phase==='archive'){
    requireGate(!existsSync(journal)&&!existsSync(db));
    // Reserve before any remote dispatch; a process crash never enables
    // a retry. The dedicated DB and receipt survive restart.
    writeFileSync(journal,JSON.stringify({phase:'app-pending',folderId,folderName:name}),{mode:0o600,flag:'wx'});
    store=new CoreStore(db);project=store.createProject('Merlin Box native qualification',ownerId,tenantId);
  }else{
    saved=readPrivate(journal);requireGate(saved.phase==='app-archived'&&saved.folderId===folderId&&saved.folderName===name&&
      typeof saved.projectId==='string'&&typeof saved.artifactId==='string'&&saved.artifactId==='box-checkpoint-'+saved.sha256&&
      /^[a-f0-9]{64}$/.test(saved.sha256)&&Number.isSafeInteger(saved.size)&&saved.size>0&&saved.size<=4096&&
      Number.isSafeInteger(saved.revision)&&typeof saved.archiveRequest==='string');
    const dbStat=lstatSync(db);requireGate(dbStat.isFile()&&!dbStat.isSymbolicLink()&&dbStat.uid===process.getuid?.()&&(dbStat.mode&0o077)===0&&dbStat.nlink===1);
    store=new CoreStore(db);project=store.getProject(saved.projectId);artifactId=saved.artifactId;
    requireGate(store.projectScope(project.id)===tenantId&&store.role(project.id,ownerId)==='owner');
  }
  const discovery=await discoverGateway('box');
  requireGate(discovery.availability.state==='connected-unverified'&&discovery.gatewayBaseUrl);
  const gateway=new GatewayClient('box',discovery.gatewayBaseUrl);requireGate(gateway.transportKind()==='native');
  const folder=await gateway.json('/2.0/folders/'+folderId+'?fields=id,type,name',{maxBytes:8192,timeoutMs:10000});
  requireGate(folder?.id===folderId&&folder?.type==='folder'&&folder?.name===name);
  const token=randomBytes(32).toString('base64url');
  const sponsorPath='/api/projects/'+project.id+'/sponsors';
  const desired=phase==='archive'?'archive-artifact':'retrieve-artifact';
  const expectedProvider=phase==='archive'?'archive-upload':'archive-download';
  const zero={maxOperations:0,maxBytes:0,maxRecords:0,maxAudioMs:0,maxSpeechChars:0};
  const limit={...zero,maxOperations:2,maxBytes:16000};
  const allowed=phase==='archive'?new Set([
    sponsorPath,sponsorPath+'/artifacts/checkpoints/prepare',sponsorPath+'/artifacts/checkpoints/approve',sponsorPath+'/artifacts/checkpoints/archive',
    sponsorPath+'/artifacts/checkpoints'
  ]):new Set([sponsorPath,sponsorPath+'/artifacts/checkpoints',sponsorPath+'/operations/'+saved.archiveRequest,sponsorPath+'/artifacts/checkpoints/retrieve']);
  let dispatches=0;
  core=createCoreServer({store,
    // One-shot synthetic external authenticator. Never installed into the
    // production/fixture launcher, no browser credentials or public route.
    auth:{mode:'external',authenticate:h=>h.authorization==='Bearer '+token?{id:ownerId,authScope:tenantId,roleCeiling:'owner',canCreateProject:false}:null,
      assertRequest:(req,upgrade)=>requireGate(!upgrade&&allowed.has(req.url??'')&&['GET','POST'].includes(req.method??''))},
    sponsorHost:{mode:'live',projects:[{projectId:project.id,ownerId,connectors:{box:{gateway,folderId}},limits:{box:limit,deepgram:zero,pinecone:zero},caps:{artifactBytes:4096}}],
      authorize:a=>{
        if(a.actorId!==ownerId||a.tenantId!==tenantId||a.projectId!==project.id||a.provider!=='box'||a.operation!==desired||!artifactId||
          a.resourceIds.length!==1||a.resourceIds[0]!==artifactId)return false;
        if(a.stage==='admit'||a.stage==='deliver')return !a.providerOperation;
        const p=a.providerOperation;
        return a.stage==='provider'&&!!p&&p.provider==='box'&&p.operation===expectedProvider&&p.scope?.projectId===project.id&&
          p.scope?.tenantId===tenantId&&Number.isSafeInteger(p.bytes)&&p.bytes>0&&p.bytes<=8192&&++dispatches===1;
      }}});
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
  const addr=core.server.address();requireGate(addr&&typeof addr==='object'&&addr.address==='127.0.0.1');
  const url='http://127.0.0.1:'+addr.port;
  const request=async(suffix,body,authorized=true)=>{
    const response=await fetch(url+sponsorPath+suffix,{method:body===undefined?'GET':'POST',redirect:'error',headers:{
      ...(authorized?{authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'content-type':'application/json'})},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(150000)});
    requireGate(response.headers.get('cache-control')==='no-store');
    if(!authorized){requireGate(response.status===401);return null;}
    requireGate(response.ok);return await response.json();
  };
  await request('',undefined,false);
  const capability=await request('');requireGate(capability.enabled===true&&capability.box===true&&capability.mode==='live');
  function exactReceipt(receipt,descriptor,operation,requestId,metric){
    const e=receipt.evidence,ref=e?.refs?.[0];
    requireGate(receipt.checkpoint?.status==='archived'&&receipt.checkpoint?.mode==='live'&&receipt.checkpoint?.artifactId===descriptor.artifactId&&
      receipt.checkpoint?.revision===descriptor.revision&&receipt.checkpoint?.sha256===descriptor.sha256&&receipt.checkpoint?.size===descriptor.size&&
      e?.provider==='box'&&e.mode==='live'&&e.result==='provider-response-validated'&&e.operation===operation&&e.requestId===requestId&&
      e.projectId===project.id&&e.tenantId===tenantId&&e.actorId===ownerId&&e.refs.length===1&&ref?.id===descriptor.artifactId&&
      ref.revision===descriptor.revision&&ref.sha256===descriptor.sha256&&e.metrics?.[metric]===true&&e.metrics.bytes===descriptor.size);
  }
  if(phase==='archive'){
    const candidate=(await request('/artifacts/checkpoints/prepare',{})).candidate;
    const content=Buffer.from(candidate.content,'utf8');artifactId=candidate.artifactId;
    requireGate(JSON.parse(candidate.content).project.title==='Merlin Box native qualification'&&candidate.projectId===project.id&&
      candidate.size===content.length&&content.length<=4096&&candidate.sha256===sha(content)&&artifactId==='box-checkpoint-'+candidate.sha256);
    const approved=(await request('/artifacts/checkpoints/approve',{expectedProjectRevision:candidate.revision,sha256:candidate.sha256,confirm:true})).checkpoint;
    requireGate(approved.status==='approved'&&approved.artifactId===artifactId&&approved.sha256===candidate.sha256&&dispatches===0);
    const archiveRequest=randomUUID();
    const archived=await request('/artifacts/checkpoints/archive',{requestId:archiveRequest,artifactId,expectedRevision:candidate.revision});
    exactReceipt(archived,candidate,'archive-artifact',archiveRequest,'metadataVerified');requireGate(dispatches===1);
    replacePrivate(journal,{phase:'app-archived',folderId,folderName:name,projectId:project.id,artifactId,archiveRequest,revision:candidate.revision,sha256:candidate.sha256,size:candidate.size});
    console.log(JSON.stringify({mode:'native-core-http',identity:'synthetic-operator-test',operation:'archive',metadataVerified:true,bytes:candidate.size,sha256:candidate.sha256}));
  }else{
    const item=(await request('/artifacts/checkpoints')).checkpoints.find(c=>c.artifactId===saved.artifactId);
    requireGate(item?.status==='archived'&&item?.mode==='live'&&item.sha256===saved.sha256&&item.size===saved.size);
    const prior=(await request('/operations/'+saved.archiveRequest)).operation;
    requireGate(prior.status==='complete'&&prior.mode==='live'&&prior.evidence?.result==='provider-response-validated'&&prior.evidence.metrics.metadataVerified===true);
    const requestId=randomUUID();
    replacePrivate(journal,{...saved,phase:'app-recovery-pending',requestId});
    const recovered=await request('/artifacts/checkpoints/retrieve',{requestId,artifactId,expectedRevision:saved.revision});
    const bytes=Buffer.from(recovered.bytesBase64,'base64');
    requireGate(bytes.length===saved.size&&sha(bytes)===saved.sha256&&dispatches===1);
    exactReceipt(recovered,saved,'retrieve-artifact',requestId,'digestVerified');
    replacePrivate(journal,{...saved,phase:'app-recovered',requestId});
    console.log(JSON.stringify({mode:'native-core-http',identity:'synthetic-operator-test',operation:'recover',restartVerified:true,digestVerified:true,bytes:bytes.length,sha256:sha(bytes)}));
  }
}catch(error){
  console.error(JSON.stringify({mode:'native-core-http',operation:['archive','recover'].includes(phase)?phase:'invalid',status:'held',
    code:error instanceof IntegrationError?error.code:'qualification_gate',...(error instanceof IntegrationError&&error.status?{httpStatus:error.status}:{})}));
  process.exitCode=1;
}finally{
  await core?.stop();store?.close();
}
