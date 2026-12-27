// Genuine CDP screencast, synthetic fixture, sandbox required. No audio.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {fileURLToPath} from 'node:url';
import {mkdtemp, mkdir, writeFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const target=resolve(process.env.CHRISTMAS_RECORDING_DIR||'christmas-recording');
const scratch=await mkdtemp(join(tmpdir(),'merlin-festive-'));
await mkdir(target,{recursive:true});
const server=await createServer({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,server:{host:'127.0.0.1',port:4972,strictPort:true}});
const origin='http://127.0.0.1:4972';
let browser;
const frames=[];
try{
 await server.listen();
 assert.ok(process.env.CHROMIUM_PATH,'Require the existing supported sandboxed Chrome binary');
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--enable-automation','--disable-background-networking']});
 const browserCdp=await browser.newBrowserCDPSession();
 const {arguments:argv}=await browserCdp.send('Browser.getBrowserCommandLine');
 assert.deepEqual(argv.filter(a=>/^--(?:no-sandbox|disable-setuid-sandbox|disable-namespace-sandbox|disable-seccomp-filter-sandbox)(?:=|$)/.test(a)),[]);
 const page=await browser.newPage({viewport:{width:960,height:720},deviceScaleFactor:1,reducedMotion:'no-preference'});
 const unexpected=[];page.on('pageerror',e=>unexpected.push(e.message));
 await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==origin||u.pathname.startsWith('/api/')){unexpected.push('Unexpected request');return route.abort();}return route.continue();});
 await page.goto(origin+'/?fixture=1');
 await page.getByRole('button',{name:'Forme — website study'}).click();
 await page.getByRole('menuitem',{name:'Untitled workspace'}).click();
 await page.getByRole('button',{name:'Open interactive example'}).waitFor();
 const shell=page.locator('.app-shell');
 const hash=async()=>createHash('sha256').update(await page.screenshot()).digest('hex');
 const cdp=await page.context().newCDPSession(page);
 cdp.on('Page.screencastFrame',event=>{
   // Retain the actual browser capture time; don't fabricate intermediate frames.
   frames.push({data:event.data,t:event.metadata.timestamp??Date.now()/1000});
   void cdp.send('Page.screencastFrameAck',{sessionId:event.sessionId});
 });
 await cdp.send('Page.startScreencast',{format:'jpeg',quality:86,maxWidth:960,maxHeight:720,everyNthFrame:1});
 const begin=Date.now();let on,off;
 await page.waitForTimeout(1000);
 assert.equal(await shell.getAttribute('data-christmas'),null);const defaultHash=await hash();
 async function command(text){
  await page.getByRole('button',{name:'Open Merlin controls'}).click();
  await page.getByRole('textbox',{name:'Direction for Merlin'}).pressSequentially(text,{delay:40});
  await page.getByRole('button',{name:'Submit direction'}).click();
 }
 await command('Turn on the Christmas lights');
 await page.locator('[data-christmas=true] .christmas-decor').waitFor();on=Date.now()-begin;
 assert.equal(await page.locator('.christmas-garland i').count(),20);assert.equal(await page.locator('.christmas-knit').count(),1);
 const flakes=page.locator('.christmas-flakes span').first();
 const animation=await flakes.evaluate(el=>getComputedStyle(el).animationName);
 assert.equal(animation,'merlin-festive-drift');
 const transform=await flakes.evaluate(el=>getComputedStyle(el).transform);
 const festiveHash=await hash();await page.waitForTimeout(1800);
 assert.notEqual(await flakes.evaluate(el=>getComputedStyle(el).transform),transform);
 assert.notEqual(await hash(),festiveHash);assert.notEqual(festiveHash,defaultHash);
 await page.waitForTimeout(2000);
 await command('Turn the Christmas lights off');
 await page.locator('.christmas-decor').waitFor({state:'detached'});off=Date.now()-begin;
 assert.equal(await shell.getAttribute('data-christmas'),null);assert.equal(await page.locator('.christmas-knit').count(),0);
 await page.waitForTimeout(1500);
 const restoredHash=await hash();
 await cdp.send('Page.stopScreencast');await cdp.detach();
 assert.deepEqual(unexpected,[]);
 assert.ok(frames.length>=30,'Expected genuine rendered frame sequence');
 const stable=frames.sort((a,b)=>a.t-b.t).filter((f,i,a)=>i===0||f.t>a[i-1].t);
 const span=stable.at(-1).t-stable[0].t;
 assert.ok(span>5&&span<40,'Actual captured time span outside expected bounds');
 const concat=[];
 for(let i=0;i<stable.length;i++){
  const name=String(i).padStart(5,'0')+'.jpg';await writeFile(join(scratch,name),Buffer.from(stable[i].data,'base64'));
  concat.push(`file '${name}'`);
  if(i<stable.length-1)concat.push('duration '+(stable[i+1].t-stable[i].t).toFixed(6));
 }
 concat.push(`file '${String(stable.length-1).padStart(5,'0')}.jpg'`);
 await writeFile(join(scratch,'frames.txt'),concat.join('\n')+'\n');
 const output=join(target,'merlin-christmas.mp4');
 execFileSync('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-y','-f','concat','-safe','0','-i',join(scratch,'frames.txt'),'-an','-vf','fps=30,scale=960:720:flags=lanczos','-c:v','libx264','-pix_fmt','yuv420p','-crf','22','-movflags','+faststart',output]);
 const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',output],{encoding:'utf8'}));
 assert.equal(probe.streams.length,1);assert.equal(probe.streams[0].codec_type,'video');assert.equal(probe.streams[0].width,960);assert.equal(probe.streams[0].height,720);
 assert.ok(Math.abs(Number(probe.format.duration)-span)<.5);
 assert.ok((await stat(output)).size<12_000_000);
 const report={kind:'actual browser CDP frames from typed public synthetic fixture',sandboxRequired:true,frames:stable.length,captureSeconds:span,duration:probe.format.duration,onAtMs:on,offAtMs:off,defaultHash,festiveHash,restoredHash,animation,videoOnly:true};
 await writeFile(join(target,'evidence.json'),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report));
}finally{await browser?.close();await server.close();await rm(scratch,{recursive:true,force:true});}
