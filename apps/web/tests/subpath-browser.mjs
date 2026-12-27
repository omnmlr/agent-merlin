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
 assert.equal(await page.getByRole('button',{name:/Connection settings/}).count(),0);assert.equal(await page.getByLabel('Local bearer token').count(),0);
 await page.goto(origin+base+'?fixture=1');await page.getByRole('status',{name:'Local fixture',exact:true}).waitFor();
 await page.getByRole('button',{name:'Workspace options',exact:true}).click();assert.equal(await page.getByRole('button',{name:'Create structured design',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'Review structured design',exact:true}).count(),0);await page.getByRole('button',{name:'Workspace options',exact:true}).click();
 await page.evaluate(()=>document.fonts.ready);assert(await page.evaluate(()=>document.fonts.check('14px "Geist Sans"')&&document.fonts.check('12px "Geist Mono"')));
 await page.waitForFunction(()=>document.querySelector('.presence')?.dataset.renderer==='canvas2d'&&document.querySelector('.presence')?.dataset.artwork==='ready');
 const out=process.env.MERLIN_PUBLIC_FIXTURE_SCREENSHOTS;if(out){await mkdir(out,{recursive:true});await page.waitForTimeout(300);await page.screenshot({path:join(out,'workspace-public-current.png')});}
 const notices=await page.evaluate(async path=>(await fetch(path)).json(),base+'fonts/OFL-notices.json');
 for(const family of ['InstrumentSans','InstrumentSerif','Geist'])assert.equal(notices.noticeText[family],await readFile(join(root,'licenses',family+'-OFL.txt'),'utf8'));
 assert.equal(await page.locator('.brand-lockup').count(),0);assert.match(await page.locator('link[rel="icon"]').getAttribute('href'),/^\/workspace\/assets\/merlin-approved-blue.*\.webp$/);const sprite=await page.locator('.compact-caption use').getAttribute('href');assert.equal(sprite,base+'brand/symbols.svg#activity');
 await page.frameLocator('iframe[title="Website preview — isolated preview"]').getByRole('button',{name:'Explore collection'}).click();
 const inspector=page.getByRole('complementary',{name:'Selected object inspector'});await inspector.waitFor();assert.match(await inspector.innerText(),/hero\.cta/);
 if(out){await page.waitForTimeout(400);await page.screenshot({path:join(out,'workspace-public-selection.png')});}
 assert.equal(await page.getByRole('textbox',{name:'Direction for Merlin'}).count(),0);await expandComposer(page);
 await page.getByRole('button',{name:'Voice input',exact:true}).click();await page.getByRole('dialog',{name:'Voice input'}).waitFor();await page.getByText('Local only · no transcription',{exact:true}).waitFor();
 assert(resources.some(r=>r===base+'brand/symbols.svg'));assert(resources.some(r=>r===base+'fonts/Geist-Variable.woff2'));assert(resources.some(r=>r===base+'fonts/GeistMono-Variable.woff2'));assert(resources.some(r=>r.startsWith(base+'assets/')&&r.includes('merlin-approved-blue')&&r.endsWith('.webp')));assert(resources.every(r=>r.startsWith(base)||r==='/favicon.ico'));
 assert.deepEqual(api,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log('PASS actual public /workspace/ and /workspace/?fixture=1 standalone, no credential connection UI: local fonts and symbols, exact interactive selection, compact controls and local-only voice, zero Core/provider/external requests');
}finally{await browser?.close();await web?.close();await rm(temp,{recursive:true,force:true});}
