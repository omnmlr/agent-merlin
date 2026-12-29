/** Composite static site: actual CTA to the deliberately offline public workspace. */
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {preview} from 'vite';
const root=fileURLToPath(new URL('../',import.meta.url));
const output=resolve(process.env.MERLIN_LANDING_SCREENSHOTS||join(root,'test-results'));
await mkdir(output,{recursive:true});
const server=await preview({root,configFile:false,preview:{host:'127.0.0.1',port:0,strictPort:true}});
const address=server.httpServer.address();assert(address&&typeof address!=='string');
const origin='http://127.0.0.1:'+address.port;
let browser;const errors=[],failed=[],external=[],api=[],resources=[],sockets=[];
try{
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),chromiumSandbox:true});
  for(const [name,viewport] of [['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]]){
    const page=await browser.newPage({viewport,deviceScaleFactor:1});
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>errors.push(name+': '+e.message));
    page.on('response',r=>{if(r.status()>=400)failed.push(new URL(r.url()).pathname+' '+r.status());});
    await page.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(['data:','blob:','about:'].includes(u.protocol))return r.continue();
      if(u.origin!==origin){external.push(u.origin);return r.abort();}
      if(u.pathname.startsWith('/api/')||u.pathname.startsWith('/preview/')){api.push(u.pathname);return r.abort();}
      resources.push(u.pathname);return r.continue();
    });
    await page.routeWebSocket('**/*',socket=>{
      sockets.push(socket.url());socket.close({code:1008,reason:'Public fixture must not connect'});
    });
    await page.goto(origin);await page.evaluate(()=>document.fonts.ready);
    await page.getByRole('heading',{name:/See your AI work.*Direct what it makes/}).waitFor();
    await page.locator('#merlin-presence[data-mounted=true] canvas[data-merlin-presence=hero][data-artwork=ready]').waitFor();
    await page.screenshot({path:join(output,'site-'+name+'-landing.png')});
    await page.getByRole('link',{name:'Try Merlin'}).first().click();
    await page.waitForURL(origin+'/workspace/');
    await page.getByRole('status',{name:'Local fixture',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:/Connection settings/}).count(),0);
    assert.equal(await page.getByLabel('Local bearer token').count(),0);
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await page.evaluate(()=>document.fonts.check('14px "Instrument Sans"')));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    await page.locator('.app-shell[data-canvas=idle]').waitFor();assert.equal(await page.locator('iframe').count(),0,'Try Merlin opens a blank field');
    await page.screenshot({path:join(output,'site-'+name+'-workspace.png')});
    await page.getByRole('button',{name:'Open interactive example'}).click();
    // Actual click inside the isolated browser-local fixture, not a simulated
    // successful model response or live agent/provider claim.
    {
      const chosen=page.frameLocator('iframe[title="Website preview — isolated preview"]').getByRole('button',{name:'Explore collection'});
      await chosen.waitFor();
      assert.equal(await chosen.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(21, 59, 50)');
      assert.equal(await chosen.evaluate(el=>getComputedStyle(el).borderRadius),'7px');
      if(name==='mobile'){
        await chosen.scrollIntoViewIfNeeded();
        const b=await chosen.boundingBox();assert(b&&b.y>=0&&b.y+b.height<=viewport.height);
        await page.waitForTimeout(350);
        await page.screenshot({path:join(output,'site-mobile-visible-r0.png')});
      }
      await page.getByRole('button',{name:'Workspace options',exact:true}).click();await page.getByRole('button',{name:'Inspect objects',exact:true}).click();
      await chosen.click();
      const inspector=page.getByRole('complementary',{name:'Selected object inspector'});await inspector.waitFor();
      assert.match(await inspector.innerText(),/hero\.cta/);
      await page.waitForTimeout(450);
      await page.screenshot({path:join(output,'site-'+name+'-selected.png')});
      assert.equal(await chosen.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(21, 59, 50)');
      await inspector.getByLabel('Selected object color').fill('#a15e43');
      await inspector.getByLabel('Corner radius').fill('24');
      await inspector.getByRole('button',{name:'Apply to preview'}).click();
      await page.waitForFunction(()=>document.querySelector('[data-surface="forme-preview"] .surface-revision')?.textContent==='r1');
      await inspector.getByText(/hero\.cta.*r1/).waitFor();
      assert.equal(await chosen.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(161, 94, 67)');
      assert.equal(await chosen.evaluate(el=>getComputedStyle(el).borderRadius),'24px');
      await page.getByText('Applied to the local fixture.',{exact:true}).waitFor();
      await page.waitForTimeout(450);
      await page.screenshot({path:join(output,'site-'+name+'-corrected.png')});
      if(name==='mobile'){
        await inspector.getByRole('button',{name:'Clear selection',exact:true}).click();
        await page.mouse.move(viewport.width-6,10);
        await inspector.waitFor({state:'hidden'});
        await chosen.scrollIntoViewIfNeeded();
        const b=await chosen.boundingBox();assert(b&&b.y>=0&&b.y+b.height<=viewport.height);
        // Prove the correction survived dismissing the sheet and the button is
        // actually visible in the viewport, rather than editing screenshots. The
        // selection is cleared only after the exact r1 receipt was verified.
        assert.equal(await chosen.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(161, 94, 67)');
        assert.equal(await chosen.evaluate(el=>getComputedStyle(el).borderRadius),'24px');
        await page.waitForFunction(()=>document.querySelector('[data-surface="forme-preview"] .surface-revision')?.textContent==='r1');
        await page.waitForTimeout(400);
        await page.screenshot({path:join(output,'site-mobile-visible-r1.png')});
      }
    }
    // Capture the actual empty workspace, then the real direction controls;
    // no model starts and no fake screenshot is composed.
    await page.locator('.project-button').click();
    await page.getByRole('menuitem',{name:'New workspace'}).click();
    await page.getByLabel('Workspace name').fill('Untitled workspace');
    await page.getByRole('button',{name:'Create workspace',exact:true}).click();
    await page.locator('.app-shell[data-canvas=idle]').waitFor();
    await page.getByRole('button',{name:'Open interactive example'}).waitFor();
    await page.mouse.move(Math.max(1,viewport.width-8),8);
    await page.waitForTimeout(450);
    await page.screenshot({path:join(output,'site-'+name+'-blank.png')});
    await page.getByRole('button',{name:'Open Merlin controls',exact:true}).click();
    await page.getByRole('textbox',{name:'Direction for Merlin'}).waitFor();
    await page.waitForTimeout(350);
    await page.screenshot({path:join(output,'site-'+name+'-direction.png')});
    // Navigating to the workspace without the query must NOT re-enable connections.
    for(const suffix of ['', '?fixture=0']){
      await page.goto(origin+'/workspace/'+suffix);await page.getByRole('status',{name:'Local fixture',exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:/Connection settings/}).count(),0);
      assert.equal(await page.getByLabel('Local bearer token').count(),0);
    }
    await page.close();
  }
  assert.ok(resources.includes('/workspace/brand/symbols.svg'));
  assert.ok(resources.some(p=>p.startsWith('/workspace/fonts/')));
  assert.ok(resources.some(p=>p.startsWith('/workspace/assets/')&&p.endsWith('.js')));
  assert.deepEqual(api,[]);assert.deepEqual(sockets,[]);assert.deepEqual(external,[]);assert.deepEqual(failed,[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({status:'PASS',directLandingCTA:true,publicWorkspaceWithoutQuery:true,realFixtureSelection:true,verifiedRenderedRevision:true,realBlankWorkspaceCapture:true,localFontsAndBrand:true,noCredentialControls:true,externalRequests:0,apiRequests:0,socketRequests:0,failedRequests:0,viewports:['desktop','mobile'],screenshots:output},null,2));
}finally{await browser?.close();await new Promise((yes,no)=>server.httpServer.close(e=>e?no(e):yes()));}
