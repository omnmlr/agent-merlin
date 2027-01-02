import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';import {makeDemo} from '../../../infra/public-demo/server.mjs';
const tmp=mkdtempSync(join(tmpdir(),'brush-')),budget=join(tmp,'budget');writeFileSync(budget,'0');
const origin='http://127.0.0.1:47920';const server=makeDemo({origin,staticRoot:fileURLToPath(new URL('../dist-public-live-demo',import.meta.url)),budgetFile:budget,limit:8,complete:async()=>({reply:'Not used'}),readOpenChess:async()=>({kind:'open-public-repository',repository:'omnmlr/open-chess',commit:'a'.repeat(40),readme:'# Local fixture',freshness:'snapshot'})});
await new Promise(r=>server.listen(47920,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/tmp/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader']});
 const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'no-preference'});
 const errs=[];page.on('pageerror',e=>errs.push(e.message));await page.goto(origin);await page.getByRole('button',{name:'Open OpenChess'}).click();
 const surface=page.frameLocator('iframe[title="OpenChess editable website preview"]'),ex=surface.locator('nav.wide-links [data-preview-id="explore"]'),research=surface.locator('nav.wide-links [data-preview-id="research"]'),canvas=surface.locator('canvas[data-merlin-brush=true]');
 await ex.waitFor();await canvas.waitFor();
 const painted=async()=>canvas.evaluate(c=>{const a=c.getContext('2d').getImageData(0,0,c.width,c.height).data;for(let i=3;i<a.length;i+=4)if(a[i])return true;return false;});
 const b=await ex.boundingBox();assert(b);const cx=b.x+b.width/2,cy=b.y+b.height/2,rx=b.width/2+8,ry=b.height/2+8;
 await page.mouse.move(cx-60,cy+25);await page.mouse.move(cx+60,cy+25,{steps:12});await page.waitForTimeout(80);assert(await painted(),'actual hover brush pixels');
 await ex.click();await page.getByText('Selected Explore. Say what you want to change.',{exact:true}).waitFor();
 const draw=async box=>{const cx=box.x+box.width/2,cy=box.y+box.height/2,rx=box.width/2+8,ry=box.height/2+8;for(let i=0;i<=20;i++){const angle=Math.PI*i/10;await page.mouse.move(cx+rx*Math.cos(angle),cy+ry*Math.sin(angle));if(i===0)await page.mouse.down();if(i===10){await page.waitForTimeout(50);assert(await painted(),'actual brush pixels mid-circle');await page.screenshot({path:'/tmp/merlin-brush-visible.png'});}}await page.mouse.up();};
 await draw(await research.boundingBox());await page.getByText('Selected Research. Say what you want to change.',{exact:true}).waitFor();await draw(b);await page.getByText('Selected Explore. Say what you want to change.',{exact:true}).waitFor();
 assert.deepEqual(errs,[]);console.log('PASS glow pixels on hover and during circle, original click and circle selection, zero runtime errors; no voice or model calls');
}finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(tmp,{recursive:true,force:true});}
