/** Local, dependency-free asset serving plus the repository's existing Playwright. */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile, readdir, mkdir} from 'node:fs/promises';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';

const dir=dirname(fileURLToPath(import.meta.url));
const manifest=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));
const commands=['voice','selection','activity','approvals','expand','collapse','project','history','send'];
const svgFiles=['sigil.svg','sigil-mono.svg','sigil-micro.svg','sigil-ink.svg','wordmark.svg','wordmark-ink.svg','lockup.svg','lockup-ink.svg','symbols.svg',...commands.map(x=>`icons/${x}.svg`)];
assert.deepEqual((await readdir(join(dir,'icons'))).sort(),commands.map(x=>x+'.svg').sort());
const files=new Map();
for(const p of ['preview.html','tokens.css',...svgFiles])files.set('/'+p,await readFile(join(dir,p)));
for(const p of svgFiles){
 const s=files.get('/'+p).toString('utf8');
 assert(s.startsWith('<svg '),p+' valid root');
 assert(!/<(?:script|foreignObject|image|iframe|animate)\b/i.test(s),p+' static vector only');
 assert(!/\b(?:href|xlink:href)\s*=|url\s*\(/i.test(s),p+' no embedded loads');
 assert(!/\bon[a-z]+\s*=/i.test(s),p+' no event handlers');
 if(p!=='symbols.svg')assert(/<title id="title">[^<]+<\/title>/.test(s)&&/<desc id="desc">[^<]+<\/desc>/.test(s));
}
const fontDir=process.env.MERLIN_BRAND_FONT_DIR;
const fonts=[['InstrumentSerif-Regular.ttf','498efd461f6ddfcb7a111bf9a565709d2085d48201d501ead960d93e84ffbb88'],['InstrumentSans-Variable.ttf','b24f1812584816958afcf22e22d08e44318c5e51651e25d2438efdde389b33b1']];
if(fontDir){for(const [name,digest] of fonts){const bytes=await readFile(join(resolve(fontDir),name));assert.equal(createHash('sha256').update(bytes).digest('hex'),digest,'font must be verified local selection');files.set('/qa-fonts/'+name,bytes);}}
const server=createServer((req,res)=>{
 const path=new URL(req.url??'/', 'http://127.0.0.1').pathname;
 const key=path==='/'?'/preview.html':path;
 const data=files.get(key);if(!data||req.method!=='GET'){res.writeHead(404);res.end();return;}
 const type=key.endsWith('.html')?'text/html; charset=utf-8':key.endsWith('.css')?'text/css; charset=utf-8':key.endsWith('.ttf')?'font/ttf':'image/svg+xml';
 res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(data);
});
server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port,origin=`http://127.0.0.1:${port}`;
let browser;
const errors=[],external=[];
try{
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 async function pageAt(viewport){
  const page=await browser.newPage({viewport,deviceScaleFactor:1});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin===origin||['about:','data:','blob:'].includes(u.protocol))return route.continue();external.push(u.origin);return route.abort();});
  await page.goto(origin);if(fontDir){await page.addStyleTag({content:`@font-face{font-family:"Instrument Serif";src:url(${origin}/qa-fonts/InstrumentSerif-Regular.ttf) format("truetype");font-weight:400;font-style:normal;font-display:block}@font-face{font-family:"Instrument Sans";src:url(${origin}/qa-fonts/InstrumentSans-Variable.ttf) format("truetype");font-weight:400 700;font-style:normal;font-display:block}`});const result=await page.evaluate(async()=>{await document.fonts.ready;const serif=await document.fonts.load('400 42px "Instrument Serif"'),sans=await document.fonts.load('500 14px "Instrument Sans"');return [serif.length,sans.length];});assert.deepEqual(result,[1,1],'verified actual local font faces');}
  await page.waitForFunction(()=>[...document.images].every(i=>i.complete&&i.naturalWidth>0)&&[...document.querySelectorAll('svg use')].every(use=>{const b=use.getBBox();return b.width>0&&b.height>0;}));
  return page;
 }
 const page=await pageAt({width:1440,height:960});
 const symbolStats=await page.evaluate(async({svgFiles,expected})=>{
  const result={};for(const p of svgFiles){const txt=await (await fetch('/'+p)).text(),doc=new DOMParser().parseFromString(txt,'image/svg+xml');if(doc.querySelector('parsererror'))throw Error('Invalid XML '+p);}
  const xml=new DOMParser().parseFromString(await(await fetch('/symbols.svg')).text(),'image/svg+xml');
  result.symbols=[...xml.querySelectorAll('symbol')].map(el=>el.id).sort();
  if(JSON.stringify(result.symbols)!==JSON.stringify(expected))throw Error('Symbol manifest mismatch');
  result.rendered=[...document.querySelectorAll('.icon-cell button svg use')].map(use=>({id:(use.getAttribute('href')??'').split('#')[1],bounds:[use.getBBox().width,use.getBBox().height]}));
  result.compact=[...document.querySelectorAll('.micro-mark')].map(el=>[el.getBoundingClientRect().width,el.getBoundingClientRect().height]);
  result.hero=document.getElementById('hero-sigil').getBoundingClientRect().width;
  return result;
 },{svgFiles,expected:Object.keys(manifest.symbols).sort()});
 assert.equal(symbolStats.symbols.length,13);assert.deepEqual(symbolStats.rendered.map(x=>x.id),commands);assert(symbolStats.rendered.every(x=>x.bounds[0]>=10&&x.bounds[1]>=10));assert.deepEqual(symbolStats.compact,[[16,16],[20,20],[16,16]]);assert.equal(symbolStats.hero,168);
 // Real Chromium raster of the standalone micro master, at precisely 16px.
 // Inspect occupied pixels and the inner seed's separation from the sweep.
 const raster=await page.evaluate(async()=>{const img=new Image();img.src='/sigil-micro.svg';await img.decode();const c=document.createElement('canvas');c.width=c.height=16;const ctx=c.getContext('2d');ctx.drawImage(img,0,0,16,16);const pixels=ctx.getImageData(0,0,16,16).data;let solid=0,bright=0;const occupied=[];for(let i=0;i<256;i++){const p=i*4;if(pixels[p+3]>=128){solid++;if(pixels[p]+pixels[p+1]+pixels[p+2]>=650)bright++;occupied.push(i);}}const sides=new Set(occupied),components=[];while(sides.size){const q=[sides.values().next().value];sides.delete(q[0]);let n=0;while(q.length){const i=q.shift();n++;for(const delta of [-16,16,-1,1]){const j=i+delta;if((delta===1&&i%16===15)||(delta===-1&&i%16===0))continue;if(sides.delete(j))q.push(j);}}components.push(n);}return{solid,bright,components:components.sort((a,b)=>b-a)};});
 assert(raster.solid>=20&&raster.solid<=150,'micro mark has sufficient drawn pixels without filling counter');assert(raster.bright===raster.solid,'ice mark has bright foreground');assert(raster.components.filter(n=>n>=2).length===2,'micro seed is separately visible (ignore single-pixel tip antialiasing)');
 const iconRasters=await page.evaluate(async keys=>{const result=[];for(const id of keys){const image=new Image();image.src='/icons/'+id+'.svg';await image.decode();const canvas=document.createElement('canvas');canvas.width=canvas.height=16;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0,16,16);const raw=ctx.getImageData(0,0,16,16).data;let solid=0,bright=0,trace='';for(let i=0;i<256;i++){const p=i*4,occupied=raw[p+3]>=96;trace+=occupied?'1':'0';if(occupied){solid++;if(raw[p]+raw[p+1]+raw[p+2]>=650)bright++;}}result.push({id,solid,bright,trace});}return result;},commands);
 assert(iconRasters.every(x=>x.solid>=12&&x.solid<=120&&x.bright===x.solid),'each compact icon has visible bright geometry');assert.equal(new Set(iconRasters.map(x=>x.trace)).size,commands.length,'no two 16px command rasters coincide');
 for(const c of commands){const btn=page.getByRole('button',{name:manifest.symbols[c].label,exact:true});assert.equal(await btn.count(),1);const box=await btn.boundingBox();assert(box.width>=44&&box.height>=44);assert.equal(await btn.getAttribute('title'),manifest.symbols[c].label);}
 await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'Voice input');const focused=await page.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle);assert.equal(focused,'solid');await page.keyboard.press('Shift+Tab');
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 const screenshot=process.env.MERLIN_BRAND_SCREENSHOT;if(screenshot){await mkdir(dirname(resolve(screenshot)),{recursive:true});await page.screenshot({path:resolve(screenshot),fullPage:true});}
 const mobile=await pageAt({width:390,height:844});assert(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile page fits viewport');assert.equal(await mobile.getByRole('button').count(),9);for(const btn of await mobile.getByRole('button').all()){const b=await btn.boundingBox();assert(b.width>=44&&b.height>=44&&b.x>=0&&b.x+b.width<=390,'mobile command target fits');}
 if(process.env.MERLIN_BRAND_MOBILE_SCREENSHOT){const p=resolve(process.env.MERLIN_BRAND_MOBILE_SCREENSHOT);await mkdir(dirname(p),{recursive:true});await mobile.screenshot({path:p,fullPage:true});}
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log(JSON.stringify({status:'pass',staticVectorFiles:svgFiles.length,actualSymbolsRendered:symbolStats.symbols.length,commandIcons:commands.length,compactRaster16:raster,iconPixels16:iconRasters.map(({id,solid})=>({id,solid})),desktop:1440,mobile:390,focusVisible:true,minTouchTarget:44,fonts:fontDir?'verified self-hosted Instrument Serif + Instrument Sans':'system fallbacks',browserRequestsOutsideLoopback:0},null,2));
}finally{await browser?.close();await new Promise((yes,no)=>server.close(e=>e?no(e):yes()));}
