import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
const url=process.env.MERLIN_TEST_URL||'http://127.0.0.1:4723/';
const output=process.env.MERLIN_SCREENSHOTS||'test-results/background';
await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
const errors=[];
const snapshots=[];
const boot=async(variant,{mobile=false,reducedMotion='no-preference'}={})=>{
  const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1440,height:900},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:1,reducedMotion});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)||['data:','blob:','about:'].includes(u.protocol))return route.continue();
    return route.abort();
  });
  await page.goto(url+'?fixture=1&background='+variant);
  await page.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();
  await page.locator('.merlin-background[data-renderer="canvas"]').waitFor();
  assert.equal(await page.locator('.merlin-background').getAttribute('data-background'),variant);
  const css=await page.locator('.merlin-background').evaluate(el=>({black:getComputedStyle(el).backgroundColor,events:getComputedStyle(el).pointerEvents,aria:el.getAttribute('aria-hidden')}));
  assert.deepEqual(css,{black:'rgb(0, 0, 0)',events:'none',aria:'true'});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  return page;
};
const empty=async(page)=>{
  await page.locator('.project-button').click();
  await page.getByRole('menuitem',{name:'Untitled workspace'}).click();
  await page.getByRole('heading',{name:'Room for an idea.'}).waitFor();
};
const pixels=async(page)=>page.locator('.merlin-background canvas').evaluate(c=>{
  const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
  let dots=0,total=d.length/4,maxAlpha=0;
  for(let i=3;i<d.length;i+=4){if(d[i])dots++;maxAlpha=Math.max(maxAlpha,d[i]);}
  return {dotFraction:dots/total,maxAlpha,total};
});
try{
  for(const variant of ['field','drift']){
    const page=await boot(variant);
    await page.frameLocator('iframe[title="Website preview — isolated preview"]').getByRole('button',{name:'Explore collection'}).waitFor();
    await page.mouse.move(1434,25);await page.waitForTimeout(200);
    await page.screenshot({path:output+'/'+variant+'-desktop-workspace.png'});
    // Select through the real iframe: background layer must be inert.
    await page.frameLocator('iframe[title="Website preview — isolated preview"]').getByRole('button',{name:'Explore collection'}).click();
    await page.getByRole('complementary',{name:'Selected object inspector'}).waitFor();
    await page.getByRole('button',{name:'Close inspector'}).click();
    await empty(page);
    await page.mouse.move(1080,395);await page.waitForTimeout(350);
    await page.screenshot({path:output+'/'+variant+'-desktop-empty.png'});
    const pixelStats=await pixels(page);
    assert.ok(pixelStats.dotFraction>0&&pixelStats.dotFraction<0.018);
    assert.ok(pixelStats.maxAlpha>0&&pixelStats.maxAlpha<140);
    const initial=await page.locator('.merlin-background canvas').evaluate(c=>c.toDataURL());
    if(variant==='field')await page.mouse.move(1250,560);
    await page.waitForTimeout(1100);
    const later=await page.locator('.merlin-background canvas').evaluate(c=>c.toDataURL());
    assert.notEqual(initial,later,variant+' should breathe subtly');
    if(process.env.MERLIN_CAPTURE_FRAMES==='1'){
      await mkdir(output+'/motion-'+variant,{recursive:true});
      for(let i=0;i<26;i++){
        if(variant==='field')await page.mouse.move(760+i*19,260+i*10);
        if(i===10)await page.mouse.click(1220,490);
        await page.waitForTimeout(95);
        await page.screenshot({path:output+'/motion-'+variant+'/'+String(i).padStart(3,'0')+'.png'});
      }
    }
    snapshots.push({variant,desktop:pixelStats});
    await page.close();
    const phone=await boot(variant,{mobile:true});
    await phone.frameLocator('iframe[title="Website preview — isolated preview"]').getByRole('button',{name:'Explore collection'}).waitFor();
    await phone.screenshot({path:output+'/'+variant+'-mobile-workspace.png'});
    await empty(phone);await phone.screenshot({path:output+'/'+variant+'-mobile-empty.png'});
    assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    snapshots.at(-1).mobile=await pixels(phone);
    await phone.close();
    const reduced=await boot(variant,{reducedMotion:'reduce'});
    assert.equal(await reduced.locator('.merlin-background').getAttribute('data-motion'),'reduced');
    const still=await reduced.locator('.merlin-background canvas').evaluate(c=>c.toDataURL());
    await reduced.mouse.move(1200,450);await reduced.mouse.click(1200,450);await reduced.waitForTimeout(330);
    assert.equal(await reduced.locator('.merlin-background canvas').evaluate(c=>c.toDataURL()),still);
    await reduced.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: actual #000 background, sparse neutral dots, both live variants, reduced-motion freeze, inert layer with real preview selection, desktop/mobile no overflow, no page errors');
  console.log(JSON.stringify(snapshots,null,2));
}finally{await browser.close();}
