/** Opt-in development fixture only: no microphone, provider, audio or Core. */
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {fileURLToPath} from 'node:url';
const web=await createServer({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,optimizeDeps:{include:['react','react-dom/client','react/jsx-dev-runtime']},server:{host:'127.0.0.1',port:4968,strictPort:true}});
let browser;
try{
 await web.listen();
 const origin='http://127.0.0.1:4968';
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 let external=0,api=0,pageErrors=[];
 page.on('pageerror',e=>pageErrors.push(e.message));
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin!==origin){external++;return route.abort();}
   if(url.pathname.startsWith('/api/')){api++;return route.abort();}
   return route.continue();
 });
 await page.addInitScript(()=>{
   window.rehearsalMicCalls=0;
   if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{window.rehearsalMicCalls++;throw Error('test forbids mic');}});
 });
 await page.goto(origin+'/?fixture=1&call-demo=1');
 await page.getByRole('button',{name:'Open Merlin controls'}).click();
 await page.getByRole('button',{name:'Start local call rehearsal'}).click();
 const controls=page.getByRole('region',{name:'Local call rehearsal'});
 await controls.waitFor();
 assert.equal(await page.getByRole('textbox',{name:'Direction for Merlin'}).count(),0);
 assert.equal(await controls.getAttribute('data-call-phase'),'listening');
 assert.equal(await controls.evaluate(el=>getComputedStyle(el).pointerEvents),'auto');
 await controls.getByRole('button',{name:'Mute',exact:true}).click();
 assert(await controls.getByRole('button',{name:'Simulate turn'}).isDisabled());
 await controls.getByRole('button',{name:'Unmute',exact:true}).click();
 await controls.getByRole('button',{name:'Simulate turn'}).click();
 await page.waitForFunction(()=>document.querySelector('[data-call-phase]')?.getAttribute('data-call-phase')==='speaking');
 await controls.getByRole('button',{name:'Interrupt',exact:true}).press('Enter');
 assert.equal(await controls.getAttribute('data-call-phase'),'listening');
 await controls.getByRole('button',{name:'Quiet',exact:true}).click();
 assert.equal(await controls.getAttribute('data-call-phase'),'quiet');
 await controls.getByRole('button',{name:'Resume',exact:true}).click();
 await controls.getByRole('button',{name:'Simulate turn'}).click();
 await controls.getByRole('button',{name:'End',exact:true}).press('Enter');
 await page.getByRole('button',{name:'Open Merlin controls'}).waitFor();
 assert.equal(await controls.count(),0);
 assert.equal(await page.evaluate(()=>window.rehearsalMicCalls),0);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.goto(origin+'/?fixture=1');
 await page.getByRole('button',{name:'Open Merlin controls'}).click();
 assert.equal(await page.getByRole('button',{name:'Start local call rehearsal'}).count(),0);
 assert.deepEqual({external,api,pageErrors},{external:0,api:0,pageErrors:[]});
 console.log('PASS local opt-in mobile call controls, keyboard interrupt/end, no mic/provider/Core, no overflow');
}finally{await browser?.close();await web.close();}
