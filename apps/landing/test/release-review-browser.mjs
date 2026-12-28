// Additional QA-only tests against the exact composite public release.
// No Core, external traffic, credentials, or provider operations.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {preview} from 'vite';
const root=fileURLToPath(new URL('../',import.meta.url));
const output=resolve(process.env.MERLIN_LANDING_SCREENSHOTS);
await mkdir(output,{recursive:true});
const server=await preview({root,configFile:false,preview:{host:'127.0.0.1',port:0,strictPort:true}});
const address=server.httpServer.address();assert(address&&typeof address!=='string');
const origin='http://127.0.0.1:'+address.port;
const counts={external:[],api:[],websockets:[],failures:[],errors:[]};
const results=[];
let browser;
try {
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,chromiumSandbox:true,args:['--enable-automation','--disable-background-networking']});
  const cdp=await browser.newBrowserCDPSession();
  const {arguments:argv}=await cdp.send('Browser.getBrowserCommandLine');
  assert.deepEqual(argv.filter(a=>/^--(?:no-sandbox|disable-setuid-sandbox|disable-namespace-sandbox|disable-seccomp-filter-sandbox)(?:=|$)/.test(a)),[]);
  for (const [name,viewport] of [['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]]) {
    const page=await browser.newPage({viewport,deviceScaleFactor:1,reducedMotion:'reduce',hasTouch:name==='mobile',isMobile:name==='mobile'});
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>counts.errors.push(name+': '+e.message));
    page.on('response',response=>{if(response.status()>=400)counts.failures.push(response.status()+' '+new URL(response.url()).pathname);});
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(['data:','blob:','about:'].includes(url.protocol))return route.continue();
      if(url.origin!==origin){counts.external.push(url.origin);return route.abort();}
      if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/preview/')){counts.api.push(url.pathname);return route.abort();}
      return route.continue();
    });
    await page.routeWebSocket('**/*',socket=>{counts.websockets.push(socket.url());socket.close({code:1008,reason:'Static public fixture'});});
    await page.goto(origin);
    await page.evaluate(()=>document.fonts.ready);
    await page.locator('#merlin-presence[data-mounted=true] canvas[data-artwork=ready]').waitFor();
    await page.getByText('Interactive synthetic preview. No live AI or provider access in this public demo.',{exact:true}).waitFor();
    await page.getByRole('link',{name:'Try Merlin',exact:true}).click();
    await page.waitForURL(origin+'/workspace/?fixture=1');
    await page.getByRole('status',{name:'Local fixture',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:/Connection settings/}).count(),0);
    assert.equal(await page.getByLabel('Local bearer token').count(),0);
    await page.waitForFunction(()=>document.querySelector('.presence')?.dataset.renderer==='canvas2d'&&document.querySelector('.presence')?.dataset.artwork==='ready');
    assert.match(await page.locator('link[rel="icon"]').getAttribute('href'),/^\/workspace\/assets\/merlin-approved-blue.*\.webp$/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    const frame=page.frameLocator('iframe[title="Website preview — isolated preview"]');
    const target=frame.getByRole('button',{name:'Explore collection',exact:true});
    const ink=page.getByRole('button',{name:'Circle object',exact:true});
    const pick=page.getByRole('button',{name:'Choose object',exact:true});
    const inspector=page.getByRole('complementary',{name:'Selected object inspector'});
    console.log(name+': ready public workspace');
    await target.waitFor();
    await page.locator('.fixture-ink-wrap[data-preview-dom-ready="true"]').waitFor();
    await ink.waitFor();await pick.waitFor();
    assert.equal(await target.evaluate(el=>getComputedStyle(el).borderRadius),'7px');

    // The real desktop pointer carries the closed stroke, no fabricated
    // postMessage or synthetic DOM event. The stroke targets the exact visible
    // center of the registered CTA and should select, never change, it.
    if(name==='desktop'){
      await ink.click();
      await frame.locator('.ink-layer.armed').waitFor({state:'attached'});
      const b=await target.boundingBox();assert(b&&b.x>=0&&b.y>=0&&b.x+b.width<=viewport.width&&b.y+b.height<=viewport.height);
      const cx=b.x+b.width/2,cy=b.y+b.height/2,rx=Math.min(43,b.width*.35),ry=Math.min(19,b.height*.43);
      const pt=(angle)=>({x:cx+rx*Math.cos(angle),y:cy+ry*Math.sin(angle)});
      const start=pt(0);
      await page.mouse.move(start.x,start.y);
      await page.mouse.down();
      for(let i=1;i<=24;i++){const p=pt(i*Math.PI*2/24);await page.mouse.move(p.x,p.y);}
      await page.screenshot({path:join(output,'release-desktop-ink-stroke.png')});
      await page.mouse.up();
      console.log(name+': physical circle input complete');
      await inspector.waitFor();assert.match(await inspector.innerText(),/hero\.cta.*r0/s);
      assert.equal(await target.evaluate(el=>getComputedStyle(el).borderRadius),'7px');
      await page.screenshot({path:join(output,'release-desktop-ink-selection.png')});
      await inspector.getByRole('button',{name:'Clear selection',exact:true}).click();
      await inspector.waitFor({state:'hidden'});
    }
    // The named-object alternative deliberately does not auto-select.
    console.log(name+': choosing named object');
    await pick.scrollIntoViewIfNeeded();await pick.click();
    const choices=page.getByRole('group',{name:'Visible preview objects'});
    const named=choices.getByRole('button',{name:'Explore collection button',exact:true});
    await named.waitFor();assert.equal(await inspector.count(),0);
    await page.screenshot({path:join(output,'release-'+name+'-choose-object.png')});
    await named.click();
    await inspector.waitFor();assert.match(await inspector.innerText(),/hero\.cta.*r0/s);
    await inspector.getByLabel('Corner radius').fill('24');
    await inspector.getByRole('button',{name:'Apply to preview'}).click();
    await inspector.getByText(/hero\.cta.*r1/).waitFor();
    assert.equal(await target.evaluate(el=>getComputedStyle(el).borderRadius),'24px');
    await page.getByText('Applied to the local fixture.',{exact:true}).waitFor();
    await page.screenshot({path:join(output,'release-'+name+'-corrected.png')});
    await inspector.getByRole('button',{name:'Clear selection',exact:true}).click();
    await inspector.waitFor({state:'hidden'});

    // Actual typed festive command in a fresh blank workspace, local only.
    console.log(name+': local correction verified; opening festive test');
    await page.locator('.project-button').click();
    await page.getByRole('menuitem',{name:'New workspace'}).click();
    await page.getByLabel('Workspace name').fill('Untitled workspace');
    await page.getByRole('button',{name:'Create workspace',exact:true}).click();
    await page.locator('.app-shell[data-canvas=idle]').waitFor();
    await page.getByRole('button',{name:'Open Merlin controls',exact:true}).click();
    await page.getByRole('textbox',{name:'Direction for Merlin'}).fill('Turn on the Christmas lights');
    await page.getByRole('button',{name:'Submit direction'}).click();
    await page.locator('.app-shell[data-christmas=true]').waitFor();
    console.log(name+': festive mode on');
    await page.locator('.christmas-knit').waitFor();
    await page.locator('.christmas-decor').waitFor();
    await page.screenshot({path:join(output,'release-'+name+'-festive.png')});
    await page.getByRole('button',{name:'Workspace options',exact:true}).click();
    await page.getByRole('button',{name:'Turn Christmas mode off',exact:true}).click();
    await page.locator('.christmas-decor').waitFor({state:'detached'});
    assert.equal(await page.locator('.christmas-knit').count(),0);
    await page.screenshot({path:join(output,'release-'+name+'-restored.png')});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    results.push({viewport:name,approvedWizardMounted:true,closedCircle:name==='desktop'?'actual mouse stroke selected exact r0 CTA':'not requested for touch',namedSelection:true,radiusPx:24,actualRevision:1,festiveActivationAndRestoration:true,localFixture:true,noCredentials:true});
    await page.close();
  }
  for(const v of Object.values(counts))assert.deepEqual(v,[]);
  await writeFile(join(output,'release-review.json'),JSON.stringify({status:'PASS',sandbox:true,results,externalRequests:0,apiRequests:0,websocketRequests:0,failedRequests:0,pageErrors:0},null,2)+'\n');
  console.log(JSON.stringify({status:'PASS',results,requests:counts},null,2));
}finally{
  await browser?.close();
  await new Promise((yes,no)=>server.httpServer.close(error=>error?no(error):yes()));
}
