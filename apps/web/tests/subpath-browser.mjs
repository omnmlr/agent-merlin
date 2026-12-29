/** Verify actual interactive standalone application from a landing-site subpath.
 * Build to disposable storage, no Core/provider or network fallbacks. */
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {fileURLToPath} from 'node:url';
import {build,preview} from 'vite';
import {chromium} from 'playwright';
import {expandComposer} from './fixtures/aurora-ui.mjs';
const temp=await mkdtemp(join(tmpdir(),'merlin-subpath-'));
const root=fileURLToPath(new URL('../',import.meta.url)),base='/workspace/';
const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const a=s.address();assert(a&&typeof a!=='string');const port=a.port;await new Promise((y,n)=>s.close(e=>e?n(e):y()));
const origin='http://127.0.0.1:'+port;
let web,browser;
try{
 process.env.VITE_MERLIN_PUBLIC_FIXTURE='1';
 await build({root,base,configFile:false,build:{outDir:temp,emptyOutDir:true},logLevel:'warn'});
 web=await preview({root,base,configFile:false,build:{outDir:temp},preview:{host:'127.0.0.1',port,strictPort:true}});
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:1440,height:900}}),external=[],api=[],resources=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>{const u=new URL(r.request().url());if(u.protocol==='data:'||u.protocol==='blob:'||u.protocol==='about:')return r.continue();if(u.origin!==origin){external.push(u.origin);return r.abort();}if(u.pathname.startsWith('/api/')||u.pathname.startsWith('/preview/')){api.push(u.pathname);return r.abort();}resources.push(u.pathname);return r.continue();});
 await page.goto(origin+base);await page.getByRole('status',{name:'Local fixture',exact:true}).waitFor();
 await page.locator('.app-shell[data-canvas=idle]').waitFor();assert.equal(await page.locator('iframe').count(),0,'default workspace has no sample page');await page.getByRole('button',{name:'Open interactive example'}).waitFor();
 assert.equal(await page.getByRole('button',{name:/Connection settings/}).count(),0);assert.equal(await page.getByLabel('Local bearer token').count(),0);
 await page.goto(origin+base+'?fixture=1');await page.getByRole('status',{name:'Local fixture',exact:true}).waitFor();
 await page.getByRole('button',{name:'Workspace options',exact:true}).click();assert.equal(await page.getByRole('button',{name:'Create structured design',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'Review structured design',exact:true}).count(),0);await page.getByRole('button',{name:'Workspace options',exact:true}).click();
 await page.evaluate(()=>document.fonts.ready);assert(await page.evaluate(()=>document.fonts.check('14px "Geist Sans"')&&document.fonts.check('12px "Geist Mono"')));
 await page.waitForFunction(()=>document.querySelector('.presence')?.dataset.renderer==='canvas2d'&&document.querySelector('.presence')?.dataset.artwork==='ready');
 const out=process.env.MERLIN_PUBLIC_FIXTURE_SCREENSHOTS;if(out){await mkdir(out,{recursive:true});await page.waitForTimeout(300);await page.screenshot({path:join(out,'workspace-public-current.png')});}
 const notices=await page.evaluate(async path=>(await fetch(path)).json(),base+'fonts/OFL-notices.json');
 for(const family of ['InstrumentSans','InstrumentSerif','Geist'])assert.equal(notices.noticeText[family],await readFile(join(root,'licenses',family+'-OFL.txt'),'utf8'));
 assert.equal(await page.locator('.brand-lockup').count(),0);assert.match(await page.locator('link[rel="icon"]').getAttribute('href'),/^\/workspace\/assets\/merlin-approved-blue.*\.webp$/);const sprite=await page.locator('.compact-caption use').getAttribute('href');assert.equal(sprite,base+'brand/symbols.svg#activity');
 const previewFrame=page.frameLocator('iframe[title="Website preview — isolated preview"]');
 const cta=previewFrame.getByRole('button',{name:'Explore collection'});
 await cta.waitFor();
 assert.equal(await page.getByRole('button',{name:'Circle object',exact:true}).count(),0,'normal preview has no drawing toolbar');
 assert.equal(await page.getByRole('dialog').count(),0);
 await cta.click();await previewFrame.getByText('Considered essentials.').waitFor();
 await previewFrame.getByRole('button',{name:'Home',exact:true}).click();await cta.waitFor();
 const ellipse=box=>Array.from({length:35},(_,i)=>({x:box.x+box.width/2+(box.width/2+6)*Math.cos(i/34*2*Math.PI),y:box.y+box.height/2+(box.height/2+6)*Math.sin(i/34*2*Math.PI)}));
 const target=await cta.boundingBox();assert(target);
 const points=ellipse(target);
 await page.keyboard.down('Shift');await page.mouse.move(points[0].x,points[0].y);await page.mouse.down();for(const p of points.slice(1))await page.mouse.move(p.x,p.y);await page.mouse.up();await page.keyboard.up('Shift');
 const focusedObject=page.getByRole('button',{name:'Open selected object details'});
 await focusedObject.waitFor();
 assert.equal(await page.getByRole('complementary',{name:'Selected object inspector'}).count(),0,'drawing does not open an inspector');
 assert.equal(await cta.getAttribute('data-merlin-selected'),'true');
 await focusedObject.click();
 const inspector=page.getByRole('complementary',{name:'Selected object inspector'});await inspector.waitFor();assert.match(await inspector.innerText(),/hero\.cta/);
 if(out){await page.waitForTimeout(400);await page.screenshot({path:join(out,'workspace-public-selection.png')});}
 assert.equal(await page.getByRole('textbox',{name:'Direction for Merlin'}).count(),0);
 await page.getByRole('button',{name:'Voice input',exact:true}).click();await page.getByRole('dialog',{name:'Voice input'}).waitFor();await page.getByText('Local only · no transcription',{exact:true}).waitFor();
 assert.equal(await page.getByRole('textbox',{name:'Direction for Merlin'}).count(),0,'voice is directly reachable');
 await page.getByRole('button',{name:'Close dialog'}).click();
 // Real Chromium touch input (not DOM-dispatched pointer events). A short
 // swipe scrolls normally; hold, then circle, selects without an inspector.
 const phone=await browser.newPage({viewport:{width:360,height:760},isMobile:true,hasTouch:true,deviceScaleFactor:1});
 phone.on('pageerror',e=>errors.push(e.message));
 await phone.route('**/*',r=>{const u=new URL(r.request().url());if(['data:','blob:','about:'].includes(u.protocol))return r.continue();if(u.origin!==origin){external.push(u.origin);return r.abort();}if(u.pathname.startsWith('/api/')||u.pathname.startsWith('/preview/')){api.push(u.pathname);return r.abort();}return r.continue();});
 await phone.goto(origin+base+'?fixture=1');
 const pf=phone.frameLocator('iframe[title="Website preview — isolated preview"]'),pt=pf.getByRole('button',{name:'Explore collection'});
 await pt.waitFor();
 assert.equal(await phone.getByRole('button',{name:'Circle object',exact:true}).count(),0);
 // A swipe that starts moving before the hold threshold must scroll the
 // frame, whereas the following held circle must only select.
 const scrollBefore=await pf.locator('body').evaluate(()=>document.scrollingElement.scrollTop);
 const frameBox=await phone.locator('iframe').boundingBox(),swipe=await phone.context().newCDPSession(phone);
 assert(frameBox);
 const sx=frameBox.x+frameBox.width-22,sy=frameBox.y+frameBox.height-40;
 await swipe.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:sx,y:sy}]});
 for(let i=1;i<=8;i++)await swipe.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:sx,y:sy-i*14}]});
 await swipe.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await swipe.detach();
 await phone.waitForTimeout(250);
 assert.ok(await pf.locator('body').evaluate(()=>document.scrollingElement.scrollTop)>scrollBefore,'ordinary touch moves scroll the page');
 assert.equal(await phone.getByRole('button',{name:'Open selected object details'}).count(),0);
 await pt.scrollIntoViewIfNeeded();
 const b=await pt.boundingBox();assert(b&&b.y>=0&&b.y+b.height<=760);
 const touch=await phone.context().newCDPSession(phone),p=ellipse(b);
 await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p[0]]});
 await pf.locator('.ink-primer[opacity="1"]').waitFor({state:'attached',timeout:3000});
 for(const q of p.slice(1))await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[q]});
 await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await touch.detach();
 await phone.getByRole('button',{name:'Open selected object details'}).waitFor({timeout:8000});
 assert.equal(await pt.getAttribute('data-merlin-selected'),'true');
 assert.equal(await phone.getByRole('complementary',{name:'Selected object inspector'}).count(),0);
 await phone.getByRole('button',{name:'Open selected object details'}).click();
 assert.match(await phone.getByRole('complementary',{name:'Selected object inspector'}).innerText(),/hero\.cta/);
 if(out)await phone.screenshot({path:join(out,'workspace-mobile-circle-details.png')});
 await phone.close();
 assert(resources.some(r=>r===base+'brand/symbols.svg'));assert(resources.some(r=>r===base+'fonts/Geist-Variable.woff2'));assert(resources.some(r=>r===base+'fonts/GeistMono-Variable.woff2'));assert(resources.some(r=>r.startsWith(base+'assets/')&&r.includes('merlin-approved-blue')&&r.endsWith('.webp')));assert(resources.every(r=>r.startsWith(base)||r==='/favicon.ico'));
 assert.deepEqual(api,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log('PASS actual public /workspace/ and /workspace/?fixture=1 standalone, no credential connection UI: local fonts and symbols, exact interactive selection, compact controls and local-only voice, zero Core/provider/external requests');
}finally{await browser?.close();await web?.close();await rm(temp,{recursive:true,force:true});}
