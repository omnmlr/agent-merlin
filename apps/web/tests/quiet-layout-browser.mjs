/** Production-build UX regression only. This browser-local fixture has no
 * provider, account or external connection; it must not count as live proof. */
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {preview} from 'vite';

const root=fileURLToPath(new URL('../',import.meta.url));
const web=await preview({root,configFile:false,preview:{host:'127.0.0.1',port:0}});
const addr=web.httpServer.address();
assert(addr&&typeof addr==='object');
const origin='http://127.0.0.1:'+addr.port;
const output=process.env.MERLIN_UX_SCREENSHOTS;
if(output)await mkdir(output,{recursive:true});
const viewports=[
  {width:320,height:568,touch:true},
  {width:390,height:844,touch:true},
  {width:844,height:390,touch:true},
  {width:1440,height:900,touch:false}
];
const contained=(box,w,h,label)=>{
  assert.ok(box,label+' must render');
  assert.ok(box.x>=-.5&&box.y>=-.5,label+' clipped above/left: '+JSON.stringify(box));
  assert.ok(box.x+box.width<=w+.5&&box.y+box.height<=h+.5,label+' clipped below/right: '+JSON.stringify(box));
};
const target=async(locator,label)=>{
  const b=await locator.boundingBox();
  assert(b&&b.width>=43.5&&b.height>=43.5,label+' is too small for touch: '+JSON.stringify(b));
};
let browser;
try{
  for(const {width,height,touch} of viewports){
    browser=await chromium.launch({headless:true,chromiumSandbox:true,
      ...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),
    });
    const context=await browser.newContext({viewport:{width,height},hasTouch:touch,isMobile:touch&&width<650,reducedMotion:'reduce',serviceWorkers:'block'});
    const page=await context.newPage(),errors=[],external=[];
    page.on('pageerror',e=>errors.push(e.message));
    await context.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin===origin&&!u.pathname.startsWith('/api/')||['blob:','data:','about:'].includes(u.protocol))return r.continue();
      external.push(u.href);
      return r.abort();
    });
    await page.goto(origin+'/?fixture=1');
    await page.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();
    await page.locator('.project-button').click();
    const menu=page.getByRole('menu',{name:'Switch workspace'});
    await menu.waitFor();
    contained(await menu.boundingBox(),width,height,'Project menu');
    if(output)await page.screenshot({path:output+'/'+width+'-project-menu.png'});
    await menu.getByRole('menuitem',{name:'Untitled workspace'}).click();
    await page.getByRole('heading',{name:'Empty canvas'}).waitFor();
    assert.equal(await page.getByRole('textbox',{name:'Direction for Merlin'}).count(),0,'typing is not forced on arrival');
    const mic=page.getByRole('button',{name:'Voice input',exact:true});
    const tools=page.getByRole('button',{name:'Workspace options',exact:true});
    await mic.waitFor();
    for(const [button,label] of [[mic,'Direct microphone'],[tools,'Workspace options']]){
      contained(await button.boundingBox(),width,height,label);
      if(touch)await target(button,label);
    }
    if(output)await page.screenshot({path:output+'/'+width+'-idle.png'});
    await tools.click();
    const options=page.getByRole('group',{name:'Workspace options'});
    contained(await options.boundingBox(),width,height,'Workspace options');
    await options.getByRole('button',{name:'Show activity'}).click();
    await page.getByRole('complementary',{name:'Activity'}).getByRole('button',{name:'Close panel'}).click();
    await page.keyboard.press('Control+k');
    const composer=page.getByRole('textbox',{name:'Direction for Merlin'});
    await composer.waitFor();
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Direction for Merlin');
    contained(await composer.boundingBox(),width,height,'Text composer');
    await page.keyboard.press('Escape');
    await composer.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'Open Merlin controls'}).waitFor();
    assert.deepEqual(errors,[],'page errors');
    assert.deepEqual(external,[],'local demo must not reach external services');
    console.log('PASS local quiet-layout fixture '+width+'×'+height+': menus, direct voice target, keyboard composer');
    await context.close();
    await browser.close();browser=null;
  }
}finally{await browser?.close();await new Promise((resolve,reject)=>web.httpServer.close(e=>e?reject(e):resolve()));}
