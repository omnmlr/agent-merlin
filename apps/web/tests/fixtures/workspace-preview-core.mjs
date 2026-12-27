// Disposable real Core + actual synthetic adapter subprocess; no live provider.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {CoreStore} from '../../../server/src/store.ts';
import {createCoreServer} from '../../../server/src/server.ts';
import {createFixtureAuthenticator} from '../../../server/src/auth.ts';
import {HttpWorkspace} from '../../src/api.ts';

export async function openPreviewCoreFixture(canvasOrigin,{designedOutput=false,previewEnabled=true}={}){
  const tmp=await mkdtemp(join(tmpdir(),'merlin-preview-client-'));
  const root=join(tmp,'work'),privateState=join(tmp,'private-state'),db=join(tmp,'workspace.sqlite');
  const token='preview-owner-'+randomUUID(),viewerToken='preview-viewer-'+randomUUID();
  const auth=createFixtureAuthenticator([{id:'fixture-owner',token,canCreateProject:true},{id:'fixture-viewer',token:viewerToken}]);
  await mkdir(root,{mode:0o700});
  const store=new CoreStore(db);
  const project=store.createProject('Synthetic preview client','fixture-owner');
  const other=store.createProject('Other empty project','fixture-owner');
  store.setMember(project.id,'fixture-owner','fixture-viewer','viewer');
  const fake=fileURLToPath(new URL('../../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url));
  const marker='writeFileSync(join(process.cwd(),"preview.html"), "<!doctype html><title>Synthetic preview</title><button>Fixture only</button>");';
  const worker=join(tmp,'changing-fixture.mjs');
  const source=await readFile(fake,'utf8');
  assert.equal(source.split(marker).length,2);
  const minimal='writeFileSync(join(process.cwd(),"preview.html"), "<!doctype html><title>Synthetic preview "+turn.id+"</title><h1>Fixture only</h1><button>Rendered "+turn.id+"</button>");';
  // An original, deterministic test site actually written by the subprocess.
  // This is neither inference nor a screenshot substituted for the HTML.
  const designed=`writeFileSync(join(process.cwd(),"preview.html"), \`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic preview \${turn.id}</title><style>*{box-sizing:border-box}body{margin:0;background:#f3f0e6;color:#2d382c;font-family:system-ui,sans-serif}header{display:flex;justify-content:space-between;padding:24px 7%;border-bottom:1px solid #d5dacd;font-size:13px;font-weight:600}main{display:grid;grid-template-columns:1.1fr 1fr;gap:28px;align-items:center;padding:38px 7%;min-height:330px}.eyebrow{font-size:10px;text-transform:uppercase;letter-spacing:.16em;font-weight:bold}h1{font-size:clamp(36px,6vw,69px);line-height:.98;font-family:Georgia,serif;font-weight:400;letter-spacing:-.055em;margin:17px 0}p{line-height:1.7;color:#515d50;max-width:350px;font-size:14px}button{border:0;background:#263d2e;color:#fff;border-radius:4px;padding:13px 18px;font:inherit;font-size:12px}.art{position:relative;aspect-ratio:1.08;border-radius:4px;background:\${turn.id.endsWith('-2')?'#dfb998':'#c9d2bd'};overflow:hidden;display:grid;place-items:center}.art:before{content:'';position:absolute;width:62%;height:47%;background:\${turn.id.endsWith('-2')?'#aa664b':'#718568'};border-radius:45% 55% 41% 48%;transform:rotate(-17deg);box-shadow:0 17px 32px #283d3540,inset 7px 7px 15px #e3ecd570}.art:after{content:'';position:absolute;width:40%;height:20%;border-radius:50%;border:1px solid #dce6d2;transform:rotate(-17deg);box-shadow:inset 3px 4px 12px #293b3350}footer{padding:14px 7%;border-top:1px solid #d5dacd;font-size:10px;letter-spacing:.08em}@media(max-width:500px){header{padding:18px 6%}main{grid-template-columns:1fr;padding:24px 6%;gap:16px}h1{font-size:42px}.art{max-height:220px}}</style></head><body><header><span>STILL / STUDIO</span><span>Synthetic design study</span></header><main><div><span class="eyebrow">A material idea</span><h1>\${turn.id.endsWith('-2')?'Made for stillness.':'Less, but better.'}</h1><p>A quiet space for considered forms. This original synthetic fixture was written by the local test worker; no model ran.</p><button>Rendered \${turn.id}</button></div><div class="art" role="img" aria-label="Abstract green ceramic study"></div></main><footer>FIXTURE ONLY / \${turn.id}</footer></body></html>\`);`;
  await writeFile(worker,source.replace(marker,designedOutput?designed:minimal),{mode:0o600});
  const config={mode:'fixture',stateDirectory:privateState,workers:[{projectId:project.id,workerId:'fixture-worker',workspaceRoot:root,command:process.execPath,args:[worker],
    fixtureEnv:{FIXTURE_STATE_PATH:join(privateState,'synthetic-provider.json'),FIXTURE_TRACE_PATH:join(privateState,'trace.jsonl')},requestTimeoutMs:1500,approvalTimeoutMs:3500}]};
  let handle,base;
  async function start(current){
    const core=createCoreServer({store:current,auth,managedAgents:config,
      ...(previewEnabled?{previewHost:{stagingRoot:join(tmp,'preview-staging'),canvasOrigin}}:{})});
    core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
    const address=core.server.address();assert(address&&typeof address!=='string');
    base='http://127.0.0.1:'+address.port;handle={core,store:current};
  }
  await start(store);
  const cookieJar=new Map();
  function transport(cookies=cookieJar){
    return async(input,init={})=>{
      assert.equal(typeof input,'string');
      assert(input.startsWith('/')&&!input.startsWith('//'),'same-origin only');
      const h=new Headers(init.headers);
      // Node fetch is not a browser; this test bridge models path-scoped
      // HttpOnly cookies, without ever exposing the cookie to frontend code.
      const match=[...cookies].find(([path])=>input.startsWith(path));
      if(match)h.set('cookie',match[1]);
      const response=await fetch(base+input,{...init,headers:h});
      const cookie=response.headers.get('set-cookie');
      if(cookie){const [value,path]=cookie.split(';').map(x=>x.trim());assert(path.startsWith('Path=/preview/'));assert(cookie.includes('HttpOnly; SameSite=Strict'));cookies.set(path.slice(5),value);}
      return response;
    }
  }
  const api=new HttpWorkspace(token,transport());
  const viewer=new HttpWorkspace(viewerToken,transport(new Map()));
  const session=await api.openAgent(project.id,randomUUID(),'fixture-worker');
  async function completed(prompt='build synthetic preview'){
    const current=await api.getAgent(project.id,session.sessionId);
    const submitted=await api.controlAgent(current,'submit',randomUUID(),{prompt,selection:null});
    const turn=submitted.submission?.turnId;
    assert(turn);
    const deadline=Date.now()+3500;
    for(;;){
      const agent=await api.getAgent(project.id,session.sessionId);
      if(agent.phase==='completed'&&agent.lastTurnId===turn)return{agent,snapshot:await api.getProject(project.id)};
      if(Date.now()>deadline)throw Error('Timed out waiting for observed completion');
      await new Promise(r=>setTimeout(r,15));
    }
  }
  return {
    project,other,session,root,token,viewerToken,api,viewer,transport,completed,
    get base(){return base;},
    actualHtml:()=>readFile(join(root,'preview.html'),'utf8'),
    async restart(){await handle.core.stop();handle.store.close();await start(new CoreStore(db));},
    async close(){await handle.core.stop();handle.store.close();await rm(tmp,{recursive:true,force:true});},
  };
}
