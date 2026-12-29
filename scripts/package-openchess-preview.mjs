#!/usr/bin/env node
/** Reproducible offline packaging of the explicitly reviewed OpenChess learning page.
 * Browser keeps the original UI and local lesson rules; only transport changes:
 * fold local ESM and SVGs into a self-contained, sandboxable document and assign
 * stable IDs to existing practice controls. No network, credentials or source edits.
 * The owner-provided source is not committed to Merlin or downloaded by this script. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, realpathSync, lstatSync } from 'node:fs';
import { resolve, join } from 'node:path';
const sourceCommit='a2ac16cdd5b1d667d7ad832de436d5a59d1a4c38';
const gitBlobs=[
  [
    "learn/learn.js",
    "ee14556b7c130eced437410847f74097ef900084"
  ],
  [
    "learn/positions.mjs",
    "4407a74e23c98705a60c1c6552f4bb9cbba75a1e"
  ],
  [
    "learn/index.html",
    "d2a7ca0b4a3dfe65c54dd1acc68da4e83300861b"
  ],
  [
    "learn/pieces/NOTICE.txt",
    "8cae2c2ffc7deff179cf1e2ac8ad76b26eb9b438"
  ],
  [
    "learn/learn.css",
    "e41fb50adf8333dda134e493cfcc691a09b51064"
  ],
  [
    "assets/mark.svg",
    "869787a14d91b034e539c6e497c987a197d8fd33"
  ],
  [
    "learn/pieces/COPYING.txt",
    "9efa6fbc962836e243e20f7f23db062e2c077d28"
  ],
  [
    "learn/pieces/wK.svg",
    "3370721dda45844f051b62692f301a29a862f5a6"
  ],
  [
    "learn/pieces/wQ.svg",
    "c40c4e0442773a9cd56967987b988cb28b7276fb"
  ],
  [
    "learn/pieces/wN.svg",
    "afd1fc8ca93c4028a1fbb4818f5ce68a9627407f"
  ],
  [
    "learn/pieces/bK.svg",
    "543b910beec2759f3a3b406469a30bdc45fd0daf"
  ],
  [
    "learn/pieces/bQ.svg",
    "0bd323342a09eade878f8b8ff9ad9d413c0f000b"
  ],
  [
    "learn/pieces/bN.svg",
    "fc29188687934dd4a3b2adeb1c1c0929b30088e1"
  ]
];
const sha=b=>createHash('sha256').update(b).digest('hex');
const [sourceArg,destArg]=process.argv.slice(2);
if(!sourceArg||!destArg||process.argv.length!==4)throw Error('Usage: package-openchess-preview.mjs <reviewed prototypes/a source directory> <new output directory>');
const source=realpathSync(sourceArg),dest=resolve(destArg);
const bytes=new Map();
for(const [path,expected] of gitBlobs){
  const full=join(source,path);
  if(realpathSync(full)!==full||!lstatSync(full).isFile())throw Error('Expected exact local source file: '+path);
  const b=readFileSync(full),blob=createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
  if(blob!==expected)throw Error('Reviewed source blob differs: '+path);
  bytes.set(path,b);
}
const text=p=>new TextDecoder('utf-8',{fatal:true}).decode(bytes.get(p));
const data=p=>'data:image/svg+xml;base64,'+bytes.get(p).toString('base64');
function replaceOne(s,from,to){
  if(s.split(from).length!==2)throw Error('Reviewed packaging marker mismatch: '+from);
  return s.replace(from,()=>to);
}
const pieces=Object.fromEntries(['wK','wQ','wN','bK','bQ','bN'].map(p=>[p,data('learn/pieces/'+p+'.svg')]));
let logic=replaceOne(text('learn/learn.js'),"import {lessons} from './positions.mjs';",replaceOne(text('learn/positions.mjs'),'export const lessons=','const lessons=')+'\nconst reviewedPieceImages=Object.freeze('+JSON.stringify(pieces)+');');
logic=replaceOne(logic,"img.src='pieces/'+piece+'.svg'","img.src=reviewedPieceImages[piece]");
logic=replaceOne(logic,'b.dataset.square=sq;',"b.dataset.square=sq;b.dataset.merlinId='square-'+sq;");
logic=replaceOne(logic,'b.dataset.move=c.to;',"b.dataset.move=c.to;b.dataset.merlinId='choice-'+c.to;");
if(/<\/script/i.test(logic))throw Error('Unexpected closing tag inside reviewed script');
let html=text('learn/index.html');
html=replaceOne(html,'<link rel="stylesheet" href="learn.css">','<style>'+text('learn/learn.css')+'</style>');
html=replaceOne(html,'src="../assets/mark.svg"','src="'+data('assets/mark.svg')+'"');
for(const id of ['hint','retry','next','restart'])html=replaceOne(html,'id="'+id+'"','id="'+id+'" data-merlin-id="control-'+id+'"');
html=replaceOne(html,'<script type="module" src="./learn.js"></script>','<script>(()=>{'+logic+'})();</script>');
// Credit remains visible, even in a private non-navigating single page.
html=replaceOne(html,'<a href="pieces/NOTICE.txt">Piece artwork credits</a>','<span title="Cburnett chess pieces by Colin M. L. Burnett; GPL v2 or later. Original notice and license retained with this review output.">Cburnett piece artwork · Colin M. L. Burnett</span>');
const output=Buffer.from(html);
mkdirSync(dest,{mode:0o700});
writeFileSync(join(dest,'index.html'),output,{mode:0o600,flag:'wx'});
for(const name of ['NOTICE','COPYING'])writeFileSync(join(dest,'pieces-'+name+'.txt'),bytes.get('learn/pieces/'+name+'.txt'),{mode:0o600,flag:'wx'});
const manifest={version:1,sourceCommit,sourceRepository:'omnmlr/open-chess-web',entry:'/index.html',revision:1,files:[{path:'/index.html',sha256:sha(output)}],
  replayClickIds:[...['e4','d2','f6','f2','d5','e7','e3','c3'].map(s=>'square-'+s),...['d2','f6','f2','e7','e3','c3'].map(s=>'choice-'+s),...['hint','retry','next','restart'].map(s=>'control-'+s)],
  sourceBlobs:gitBlobs.map(([path,gitSha])=>({path,gitSha,sha256:sha(bytes.get(path))}))};
const manifestBytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
writeFileSync(join(dest,'review-manifest.json'),manifestBytes,{mode:0o600,flag:'wx'});
console.log(JSON.stringify({sourceCommit,manifestSha256:sha(manifestBytes),entrySha256:sha(output),sourceFiles:gitBlobs.length,outputBytes:output.length}));

