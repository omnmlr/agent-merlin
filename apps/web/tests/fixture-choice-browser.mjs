// Actual local controlled fixture, no remote or API calls, no sandbox bypass.
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {fileURLToPath} from 'node:url';
import {build,preview} from 'vite';
import {chromium} from 'playwright';
const root=fileURLToPath(new URL('../',import.meta.url)),tmp=await mkdtemp(join(tmpdir(),'merlin-choose-'));
const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const port=s.address().port;await new Promise((y,n)=>s.close(e=>e?n(e):y()));
const origin='http://127.0.0.1:'+port;let browser,web;
try{
 process.env.VITE_MERLIN_PUBLIC_FIXTURE='1';
 await build({root,configFile:false,build:{outDir:tmp,emptyOutDir:true},logLevel:'warn'});
 web=await preview({root,configFile:false,build:{outDir:tmp},preview:{host:'127.0.0.1',port,strictPort:true}});
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
 const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
 const errors=[],external=[],api=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>{const u=new URL(r.request().url());if(['data:','blob:','about:'].includes(u.protocol))return r.continue();if(u.origin!==origin){external.push(u.origin);return r.abort();}if(u.pathname.startsWith('/api/')){api.push(u.pathname);return r.abort();}return r.continue();});
 await page.goto(origin+'/?fixture=1');await page.getByRole('status',{name:'Local fixture',exact:true}).waitFor();await page.getByRole('button',{name:'Workspace options',exact:true}).click();await page.getByRole('button',{name:'Inspect objects',exact:true}).click();
 const frame=page.frameLocator('iframe[title="Website preview — isolated preview"]');
 const choose=page.getByRole('button',{name:'Choose object',exact:true});
 const group=page.getByRole('group',{name:'Visible preview objects'});
 const selected=page.getByRole('complementary',{name:'Selected object inspector'});
 await page.locator('.fixture-ink-wrap[data-preview-dom-ready="true"]').waitFor({state:'attached'});
 await choose.click();
 await group.getByRole('button',{name:'Explore collection button',exact:true}).waitFor();
 assert.equal(await selected.count(),0,'opening choices is not selection');
 // Workspace exit must invalidate the open list.
 await page.locator('.project-button').click();await page.getByRole('menuitem',{name:'Untitled workspace'}).click();
 await page.getByRole('heading',{name:'Empty canvas'}).waitFor();assert.equal(await group.count(),0);
 await page.getByRole('button',{name:'Open interactive example'}).click();
 await page.locator('.fixture-ink-wrap[data-preview-dom-ready="true"]').waitFor({state:'attached'});
 assert.equal(await group.count(),0);
 await choose.click();const named=group.getByRole('button',{name:'Explore collection button',exact:true});
 await named.waitFor();assert.equal(await selected.count(),0);
 await named.click();await selected.waitFor();
 assert.match(await selected.innerText(),/hero\.cta\s*·\s*r0/);
 await frame.locator('[data-object="hero.cta"][data-merlin-selected="true"]').waitFor({state:'attached'});
 assert.equal(await group.count(),0);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(api,[]);
 console.log('PASS explicit host choice is not a click: exact named fixture selection, workspace invalidation, no mutation or external requests');
}finally{await browser?.close();await web?.httpServer?.close();await rm(tmp,{recursive:true,force:true});}
