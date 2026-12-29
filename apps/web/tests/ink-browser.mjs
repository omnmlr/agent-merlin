import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {fileURLToPath} from 'node:url';
import {build,preview} from 'vite';
import {chromium} from 'playwright';
const root=fileURLToPath(new URL('../',import.meta.url)),temp=await mkdtemp(join(tmpdir(),'merlin-ink-'));
const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const port=s.address().port;await new Promise((y,n)=>s.close(e=>e?n(e):y()));
const origin='http://127.0.0.1:'+port;
let web,browser;
try{
 process.env.VITE_MERLIN_PUBLIC_FIXTURE='1';
 await build({root,configFile:false,build:{outDir:temp,emptyOutDir:true},logLevel:'warn'});
 web=await preview({root,configFile:false,build:{outDir:temp},preview:{host:'127.0.0.1',port,strictPort:true}});
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
 const page=await browser.newPage({viewport:{width:1440,height:900},hasTouch:true});
 const external=[],api=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>{const u=new URL(r.request().url());if(['data:','blob:','about:'].includes(u.protocol))return r.continue();if(u.origin!==origin){external.push(u.origin);return r.abort();}if(u.pathname.startsWith('/api/')){api.push(u.pathname);return r.abort();}return r.continue();});
 await page.goto(origin+'/?fixture=1');await page.getByRole('status',{name:'Local fixture',exact:true}).waitFor();
 const iframe=page.frameLocator('iframe[title="Website preview — isolated preview"]');
 const cta=iframe.getByRole('button',{name:'Explore collection'});
 await cta.waitFor();await page.getByRole('button',{name:'Workspace options',exact:true}).click();await page.getByRole('button',{name:'Inspect objects',exact:true}).click();
 const circle=page.getByRole('button',{name:'Circle object',exact:true});
 const trace=iframe.locator('.ink-trace');
 const center=async()=>{const b=await cta.boundingBox();assert(b);return b};
 const draw=async(box,touch=false,closed=true)=>{
  const client=touch?await page.context().newCDPSession(page):null;
  const radiusX=box.width/2+7,radiusY=box.height/2+7,cx=box.x+box.width/2,cy=box.y+box.height/2;
  const p=Array.from({length:25},(_,i)=>({x:cx+radiusX*Math.cos(i/24*(closed?2:1)*Math.PI),y:cy+radiusY*Math.sin(i/24*(closed?2:1)*Math.PI)}));
  if(client){await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p[0]]});for(const q of p.slice(1))await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[q]});await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await client.detach();}
  else{await page.mouse.move(p[0].x,p[0].y);await page.mouse.down();for(const q of p.slice(1))await page.mouse.move(q.x,q.y);await page.mouse.up();}
 };
 const b=await center();await page.mouse.move(b.x+10,b.y+10);await page.mouse.move(b.x+30,b.y+15);assert.notEqual(await trace.getAttribute('points'),'');
 await circle.click();await iframe.locator('.ink-layer.armed').waitFor();await draw(await center());
 const inspector=page.getByRole('complementary',{name:'Selected object inspector'});await inspector.waitFor();assert.match(await inspector.innerText(),/hero\.cta/);
 assert.equal(await iframe.locator('[data-object="hero.cta"]').getAttribute('data-merlin-selected'),'true');
 assert.equal(await circle.getAttribute('aria-pressed'),'false');
 // Capture actual second gesture; compare current object/viewport geometry and
 // protocol delivery instead of assuming a failed open loop is the same as Escape.
 const installOpenTrace=()=>{
  const events=[];window.__inkOpenTrace=events;
  const record=x=>{if(events.length<55)events.push(x)};
  const point=e=>({x:e.clientX,y:e.clientY});
  for(const kind of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])window.addEventListener(kind,e=>record({kind,...point(e),target:e.target?.tagName,primary:e.isPrimary,button:e.button,buttons:e.buttons}),true);
  window.addEventListener('resize',()=>record({kind:'resize',width:innerWidth,height:innerHeight}));
  window.addEventListener('scroll',()=>record({kind:'scroll'}),true);
  window.addEventListener('message',e=>{const d=e.data;if(['render','ink-cancel','ink-select'].includes(d?.type))record({kind:d.type,ink:d.payload?.ink,revision:d.payload?.revision,status:d.payload?.status})});
 };
 await page.evaluate(installOpenTrace);await iframe.locator('body').evaluate(installOpenTrace);
 const openSnapshot=async()=>({
  host:await page.evaluate(()=>({status:document.querySelector('.fixture-ink-status')?.textContent,pressed:document.querySelector('.fixture-ink-tools button')?.getAttribute('aria-pressed'),events:window.__inkOpenTrace})),
  frame:await iframe.locator('body').evaluate(()=>({armed:document.querySelector('.ink-layer')?.classList.contains('armed'),trace:document.querySelector('.ink-trace')?.getAttribute('points'),width:innerWidth,height:innerHeight,target:document.querySelector('[data-object="hero.cta"]')?.getBoundingClientRect().toJSON(),events:window.__inkOpenTrace}))
 });
 await circle.click();await iframe.locator('.ink-layer.armed').waitFor();
 const openBox=await center(),beforeOpen=await openSnapshot();
 // The armed UI is the readiness signal: geometry must already be settled,
 // not merely become stable after an arbitrary sleep.
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const stableBox=await center();
 for(const field of ['x','y','width','height'])assert(Math.abs(openBox[field]-stableBox[field])<=1,'Armed target geometry changed: '+field);
 await draw(openBox,false,false);
 try{await page.getByText('No single object selected.',{exact:true}).waitFor({timeout:5000});}
 catch(error){console.error('Open loop diagnostic',JSON.stringify({box:openBox,before:beforeOpen,after:await openSnapshot()}));throw error;}
 assert.equal(await circle.getAttribute('aria-pressed'),'false');
 await circle.click();await iframe.locator('.ink-layer.armed').waitFor();await draw(await center(),true);await page.getByText('Object selected. Review in the inspector.',{exact:true}).waitFor();
 // Diagnostics capture actual keyboard delivery and fixture protocol transitions,
 // not private input or arbitrary-preview data. Preserve the real Escape assertion.
 const installEscapeTrace=()=>{
  const events=[];window.__inkEscapeTrace=events;
  const record=x=>{if(events.length<40)events.push(x)};
  const target=()=>document.activeElement?.tagName+':'+(document.activeElement?.className?.baseVal||document.activeElement?.className||'');
  window.addEventListener('keydown',e=>record({kind:'keydown',key:e.key,active:target(),hasFocus:document.hasFocus()}),true);
  window.addEventListener('message',e=>{const d=e.data;if(['render','ink-cancel','ink-select'].includes(d?.type))record({kind:d.type,ink:d.payload?.ink,revision:d.payload?.revision,status:d.payload?.status})});
 };
 await page.evaluate(installEscapeTrace);await iframe.locator('body').evaluate(installEscapeTrace);
 const escapeSnapshot=async()=>({
  host:await page.evaluate(()=>({active:document.activeElement?.tagName,activeClass:document.activeElement?.className,hasFocus:document.hasFocus(),status:document.querySelector('.fixture-ink-status')?.textContent,pressed:document.querySelector('.fixture-ink-tools button')?.getAttribute('aria-pressed'),events:window.__inkEscapeTrace})),
  frame:await iframe.locator('body').evaluate(()=>({active:document.activeElement?.tagName,hasFocus:document.hasFocus(),armed:document.querySelector('.ink-layer')?.classList.contains('armed'),events:window.__inkEscapeTrace}))
 });
 await circle.click();await iframe.locator('.ink-layer.armed').waitFor();
 const beforeEscape=await escapeSnapshot();
 await iframe.locator('body').press('Escape');
 try{await page.getByText('No single object selected.',{exact:true}).waitFor({timeout:5000});}
 catch(error){console.error('Escape diagnostic',JSON.stringify({before:beforeEscape,after:await escapeSnapshot()}));throw error;}
 await circle.click();await iframe.locator('.ink-layer.armed').waitFor();await page.getByRole('button',{name:'Cancel circle',exact:true}).press('Escape');await page.getByText('No single object selected.',{exact:true}).waitFor();await iframe.locator('.ink-layer.armed').waitFor({state:'hidden'});
 await page.emulateMedia({reducedMotion:'reduce'});await cta.click();assert.match(await inspector.innerText(),/hero\.cta/);
 assert.deepEqual(api,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log('PASS actual scoped passive trail, deliberate mouse/touch circle, open loop rejection, Escape, direct inspection fallback; no external/API requests.');
}finally{await browser?.close();await web?.close();await rm(temp,{recursive:true,force:true});}
