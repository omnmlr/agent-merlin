// Explicit operator-only native connector data-plane qualification. Run in the
// dedicated authorized Sprites 2 Core, never a generated worker or on the
// public browser/fixture. The explicitly authorized create phase makes one
// new uniquely named folder only. Never lists files, alters access,
// request credentials or enable additional network/billing capabilities.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync,realpathSync,readFileSync,writeFileSync,renameSync,existsSync } from 'node:fs';
import { isAbsolute,join } from 'node:path';
import { BoxArchive } from '../../packages/integrations/src/box.ts';
import { discoverGateway,GatewayClient } from '../../packages/integrations/src/gateway.ts';
import { IntegrationError } from '../../packages/integrations/src/http.ts';

const phase=process.argv[2],e=process.env;
let folder=e.MERLIN_BOX_FOLDER_ID;const name=e.MERLIN_BOX_FOLDER_NAME,dir=e.MERLIN_BOX_QUALIFICATION_STATE_DIR;
const scope={projectId:'merlin-box-qualification',tenantId:'dedicated-sprite-box-qualification'};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=()=>{throw Error('qualification_gate');};
const body=Buffer.from(JSON.stringify({schema:'merlin.box-qualification/v1',purpose:'Non-sensitive native connector test',value:'Merlin recovers the same bytes.'})+'\n');
try{
  if(!['create-folder','archive','recover'].includes(phase)||process.argv.length!==3||e.MERLIN_BOX_QUALIFY_CONFIRMED!=='1'||
     (folder!==undefined&&!/^[1-9][0-9]{0,29}$/.test(folder))||!name||!/^Merlin-qualification-[A-Za-z0-9_-]{8,40}$/.test(name)||
     !dir||!isAbsolute(dir)||realpathSync(dir)!==dir||dir===process.cwd())fail();
  const d=lstatSync(dir);
  if(!d.isDirectory()||d.isSymbolicLink()||(d.mode&0o077)!==0||d.uid!==process.getuid?.())fail();
  const folderReceipt=join(dir,'native-box-folder.json');
  if(phase==='create-folder'){
    // A separate operator-approved write; never an automatic response to a
    // missing folder, never discover or reuse other folders in the account.
    if(folder!==undefined||e.MERLIN_BOX_CREATE_FOLDER_CONFIRMED!=='1'||existsSync(folderReceipt))fail();
  }else if(folder===undefined){
    const j=lstatSync(folderReceipt);
    if(!j.isFile()||j.isSymbolicLink()||(j.mode&0o077)!==0||j.uid!==process.getuid?.()||j.nlink!==1||j.size>8192)fail();
    const r=JSON.parse(readFileSync(folderReceipt,'utf8'));
    if(r?.phase!=='created'||r.folderName!==name||typeof r.folderId!=='string'||!/^[1-9][0-9]{0,29}$/.test(r.folderId))fail();
    folder=r.folderId;
  }
  const journal=join(dir,'native-box-qualification.json');
  let existing=null;
  if(phase==='create-folder'||phase==='archive'){
    // The pending marker survives any uncertain upload failure; no replay.
    if(existsSync(journal))fail();
  }else{
    const j=lstatSync(journal);
    if(!j.isFile()||j.isSymbolicLink()||(j.mode&0o077)!==0||j.uid!==process.getuid?.()||j.nlink!==1||j.size>8192)fail();
    existing=JSON.parse(readFileSync(journal,'utf8'));
    if(existing?.phase!=='archived'||existing?.folderId!==folder||existing.folderName!==name||
       existing.pin?.folderId!==folder||existing.pin?.projectId!==scope.projectId||existing.pin?.tenantId!==scope.tenantId||
       existing.pin?.sha256!==sha(body)||existing.pin?.size!==body.length)fail();
  }
  const discovery=await discoverGateway('box');
  if(discovery.availability.state!=='connected-unverified'||!discovery.gatewayBaseUrl)fail();
  const gateway=new GatewayClient('box',discovery.gatewayBaseUrl);
  if(gateway.transportKind()!=='native')fail();
  if(phase==='create-folder'){
    // Known official Box create-folder endpoint. Pending marker fences any
    // uncertain POST. Only a new empty folder under root, not a root listing.
    writeFileSync(folderReceipt,JSON.stringify({phase:'pending',folderName:name}),{mode:0o600,flag:'wx'});
    const created=await gateway.json('/2.0/folders?fields=id,type,name',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({name,parent:{id:'0'}}),maxBytes:8192,timeoutMs:10000});
    if(typeof created?.id!=='string'||!/^[1-9][0-9]{0,29}$/.test(created.id)||created?.type!=='folder'||created?.name!==name)fail();
    const observed=await gateway.json('/2.0/folders/'+created.id+'?fields=id,type,name',{maxBytes:8192,timeoutMs:10000});
    if(observed?.id!==created.id||observed?.type!=='folder'||observed?.name!==name)fail();
    const next=folderReceipt+'.complete';
    writeFileSync(next,JSON.stringify({phase:'created',folderId:created.id,folderName:name}),{mode:0o600,flag:'wx'});
    renameSync(next,folderReceipt);
    console.log(JSON.stringify({operation:'create-folder',mode:'native',folderVerified:true}));
  }else{
  // A root_readwrite connector grant is not a folder grant. Restrict this
  // check to the exact new operator-reviewed non-root folder ID and name.
  const selected=await gateway.json('/2.0/folders/'+folder+'?fields=id,type,name',{maxBytes:8192,timeoutMs:10000});
  if(selected?.id!==folder||selected?.type!=='folder'||selected?.name!==name)fail();
  let operations=0;
  const desired=phase==='archive'?'archive-upload':'archive-download';
  const archive=new BoxArchive(gateway,{scope,folderId:folder,authorize:a=>
    a.provider==='box'&&a.operation===desired&&a.scope?.tenantId===scope.tenantId&&a.scope?.projectId===scope.projectId&&
    Number.isSafeInteger(a.bytes)&&a.bytes>0&&a.bytes<=8192&&++operations===1});
  if(phase==='archive'){
    const id='merlin-native-qualification-'+randomUUID();
    writeFileSync(journal,JSON.stringify({phase:'pending',folderId:folder,folderName:name,sha256:sha(body),id}),{mode:0o600,flag:'wx'});
    const pin=await archive.upload({id,kind:'text',revision:1,filename:'qualification.json',mimeType:'application/json',bytes:body});
    if(pin.sha256!==sha(body)||pin.size!==body.length||operations!==1)fail();
    const next=journal+'.complete';
    writeFileSync(next,JSON.stringify({phase:'archived',folderId:folder,folderName:name,pin}),{mode:0o600,flag:'wx'});
    renameSync(next,journal);
    console.log(JSON.stringify({operation:'archive',mode:'native',metadataVerified:true,bytes:body.length,sha256:sha(body)}));
  }else{
    const bytes=await archive.download(existing.pin);
    if(!bytes.equals(body)||sha(bytes)!==existing.pin.sha256||operations!==1)fail();
    console.log(JSON.stringify({operation:'recover',mode:'native',digestVerified:true,bytes:bytes.length,sha256:sha(bytes)}));
  }
  }
}catch(error){
  // Never print private gateway URLs, folder/file IDs or upstream bodies.
  console.error(JSON.stringify({operation:['create-folder','archive','recover'].includes(phase)?phase:'invalid',status:'held',
    code:error instanceof IntegrationError?error.code:'qualification_gate',...(error instanceof IntegrationError&&error.status?{httpStatus:error.status}:{})}));
  process.exitCode=1;
}
