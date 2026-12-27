// This is a deterministic synthetic worker fixture, NOT Codex output or a
// model call. The test invokes it twice as a real subprocess.
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
const [directory,revision]=process.argv.slice(2);
if(!directory||!['before','after'].includes(revision))throw new Error('expected isolated build dir and before/after');
const corrected=revision==='after';
mkdirSync(join(directory,'assets'),{recursive:true});
writeFileSync(join(directory,'index.html'),`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lumen — fieldnotes</title><link rel="stylesheet" href="assets/site.css"><script defer src="assets/site.js"></script></head>
<body><header><a class="wordmark" href="#top">lumen<span>.</span></a><span class="tiny">AN INDEPENDENT FIELD JOURNAL</span></header>
<main id="top"><section class="hero"><div class="copy"><p class="eyebrow">ISSUE 01 / STILLNESS</p><h1>A little room<br>to breathe.</h1>
<p class="lede">Fieldnotes from quiet places. A curated pause for the everyday.</p>
<button id="cta" data-object="hero.cta">Save this issue <span aria-hidden="true" class="arrow"></span></button><p id="saved" aria-live="polite">Not saved yet</p></div>
<div class="illustration"><img src="assets/field.svg" alt="Abstract mountain, sun and water illustration"><small>01 — A fictional landscape, drawn for this demo.</small></div></section>
<section class="notes"><span>THE NEXT NOTE</span><h2>Where the light lands.</h2><p>A synthetic website workspace. No real subscriptions or personal data.</p></section></main>
<footer><span>LUMEN / FIELDNOTES</span><span>DESIGN STUDY 01</span></footer></body></html>`);
writeFileSync(join(directory,'assets','site.css'),`
:root{font-family:system-ui,sans-serif;background:#f8f3e8;color:#26322e}*{box-sizing:border-box}body{margin:0}header,footer{display:flex;justify-content:space-between;align-items:center;padding:22px 6%;border-bottom:1px solid #d9d9c8}.wordmark{font:800 30px Georgia,serif;letter-spacing:-.05em;color:#26322e;text-decoration:none}.wordmark span{color:#b85f36}.tiny,.eyebrow,.notes span,footer{font-size:11px;font-weight:660;letter-spacing:.12em}.hero{display:grid;grid-template-columns:.92fr 1.08fr;gap:5%;padding:7% 6%;align-items:center;min-height:390px}.eyebrow{color:#69796e}.copy h1{font:400 clamp(44px,7vw,86px)/.95 Georgia,serif;letter-spacing:-.055em;margin:20px 0}.lede{max-width:285px;line-height:1.55;color:#53635a}.copy button{font:650 14px system-ui,sans-serif;color:white;background:${corrected?'#1764a8':'#a85435'};border:0;border-radius:${corrected?'22px':'2px'};padding:14px 20px;cursor:pointer}.copy button .arrow{display:inline-block;margin-left:21px;width:8px;height:8px;border-top:1.5px solid currentColor;border-right:1.5px solid currentColor;transform:translateY(-1px) rotate(45deg)}.copy button:focus-visible{outline:3px solid #718c9f;outline-offset:3px}#saved{font-size:11px;color:#69796e}.illustration{border-radius:12px;background:#dee4d5;overflow:hidden}.illustration img{width:100%;display:block;aspect-ratio:4/3}.illustration small{display:block;padding:10px 14px;background:#e8ebde;color:#53635a}.notes{border-top:1px solid #d9d9c8;margin:0 6%;padding:26px 0}.notes h2{font:400 30px Georgia,serif;margin:10px 0}.notes p{color:#53635a;font-size:13px}footer{border-top:1px solid #d9d9c8;border-bottom:0;color:#53635a}
@media(max-width:600px){.hero{grid-template-columns:1fr;gap:22px}.tiny{display:none}.copy h1{font-size:54px}.illustration img{aspect-ratio:16/10}}
`);
writeFileSync(join(directory,'assets','site.js'),`document.querySelector('#cta').addEventListener('click',()=>{document.querySelector('#saved').textContent='Saved locally';});`);
writeFileSync(join(directory,'assets','field.svg'),`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480" role="img">
<defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#f4ddab"/><stop offset="1" stop-color="#e6c0a0"/></linearGradient></defs><rect width="640" height="480" fill="url(#s)"/>
<circle cx="468" cy="114" r="66" fill="#e7a66f"/><path d="M0 292 176 89 348 288 460 173 640 350V480H0Z" fill="#849b83"/><path d="M0 330 211 180 372 331 526 250 640 360V480H0Z" fill="#4e7165"/>
<path d="M0 381Q162 335 316 397T640 368V480H0Z" fill="#b3c5b3"/><path d="M0 440Q153 386 319 449T640 415V480H0Z" fill="#8ba39a"/><g fill="none" stroke="#dce2d2" stroke-width="2" opacity=".85"><path d="M44 425h110m207-22h89m-215 58h104m174-16h67"/></g>
</svg>`);
console.log(JSON.stringify({source:'synthetic_fixture_builder',revision,files:['index.html','assets/site.css','assets/site.js','assets/field.svg']}));
