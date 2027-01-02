import { chromium } from 'playwright';
import {strict as a} from 'node:assert';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
const work=process.env.MERLIN_WORKSPACE||fileURLToPath(new URL('../../..',import.meta.url));
const {makeDemo}=await import(work+'/infra/public-demo/server.mjs');
const d=mkdtempSync(join(tmpdir(),'repo-browser-')),budget=join(d,'budget');writeFileSync(budget,'0');
const port=47912,origin='http://127.0.0.1:'+port;
const action={kind:'open-public-repository',repository:'omnmlr/open-chess',commit:'a'.repeat(40),readme:'# Actual source',freshness:'snapshot'};
const server=makeDemo({origin,staticRoot:work+'/apps/web/dist-public-live-demo',budgetFile:budget,complete:async()=>({reply:'OK'}),readOpenChess:async()=>action});
await new Promise(r=>server.listen(port,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 for(const viewport of [{width:390,height:844},{width:1440,height:900}]){
  const page=await browser.newPage({viewport}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://openchess.omnmlr.me/**',r=>r.fulfill({status:200,contentType:'text/html',body:'<h1>OpenChess test preview</h1>'}));
  await page.goto(origin);await page.getByRole('button',{name:'Open OpenChess'}).waitFor();
  a.equal(await page.locator('iframe[title="OpenChess live public website"]').count(),0);
  await page.getByRole('button',{name:'Open Merlin controls'}).click();
  await page.getByRole('textbox',{name:'Direction for Merlin'}).fill('Please pull up OpenChess');
  await page.getByRole('button',{name:'Ask Merlin',exact:true}).click();
  await page.getByRole('article',{name:'OpenChess public repository'}).waitFor();
  a.equal(await page.locator('iframe[title="OpenChess live public website"]').count(),1);
  await page.getByRole('button',{name:'Source',exact:true}).click();await page.getByText('# Actual source',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Website',exact:true}).click();
  await page.getByRole('button',{name:'Minimize OpenChess'}).click();a.equal(await page.locator('iframe[title="OpenChess live public website"]').count(),0);
  await page.getByRole('button',{name:'Expand OpenChess'}).click();
  await page.getByRole('button',{name:'Close OpenChess'}).click();await page.getByRole('button',{name:'Open OpenChess'}).waitFor();
  await page.getByRole('button',{name:'Open OpenChess'}).click();await page.getByRole('article',{name:'OpenChess public repository'}).waitFor();
  a.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);a.deepEqual(errors,[]);
  console.log(viewport.width,'repository canvas open, typed action, source tabs, controls and manual action passed');await page.close();
 }
}finally{await browser?.close();await new Promise(r=>server.close(r));rmSync(d,{recursive:true,force:true});}
