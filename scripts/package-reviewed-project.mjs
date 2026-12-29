#!/usr/bin/env node
/** Stage one exact operator-reviewed, already self-contained HTML build.
 * Does not fetch URLs, run a build command, crawl a checkout or add credentials.
 * The unchanged server publisher and independent replay retain final admission. */
import {createHash} from 'node:crypto';
import {constants,openSync,closeSync,fstatSync,readFileSync,writeFileSync,mkdirSync,realpathSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
const [reviewFile,approvedHtml,outputArg]=process.argv.slice(2);
if(!reviewFile||!approvedHtml||!outputArg||process.argv.length!==5)throw Error('Usage: package-reviewed-project.mjs <reviewed-metadata.json> <reviewed-self-contained.html> <new-private-output-directory>');
const sha=b=>createHash('sha256').update(b).digest('hex');
function read(path,max){
 const file=resolve(path);
 if(realpathSync(file)!==file||!lstatSync(file).isFile())throw Error('Expected ordinary independently reviewed local file');
 const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const st=fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size<1||st.size>max)throw Error('Reviewed file size or type rejected');const b=readFileSync(fd);if(b.length!==st.size)throw Error('Reviewed file changed during read');return b;}finally{closeSync(fd);}
}
const review=JSON.parse(read(reviewFile,16*1024).toString('utf8'));
if(!review||typeof review!=='object'||Array.isArray(review)||Object.keys(review).some(k=>!['sourceCommit','sha256','revision','replayClickIds'].includes(k))||typeof review.sourceCommit!=='string'||!(/^[a-f0-9]{40}$|^[a-f0-9]{64}$/).test(review.sourceCommit)||typeof review.sha256!=='string'||!(/^[a-f0-9]{64}$/).test(review.sha256)||!Number.isSafeInteger(review.revision)||review.revision<0)throw Error('Exact reviewed source revision and HTML digest required');
const replayClickIds=review.replayClickIds??[];
if(!Array.isArray(replayClickIds)||replayClickIds.length>64||new Set(replayClickIds).size!==replayClickIds.length||replayClickIds.some(v=>typeof v!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(v)))throw Error('Invalid independently reviewed click vocabulary');
const bytes=read(approvedHtml,8*1024*1024);
if(sha(bytes)!==review.sha256)throw Error('Approved HTML digest mismatch');
const html=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
if((html.match(/<\/body\s*>/gi)??[]).length!==1||!/<html\b/i.test(html)||/<base\b|<script\b[^>]*\bsrc\s*=|<script\b[^>]*\btype\s*=\s*["']?module|<link\b[^>]*\brel\s*=\s*["']?stylesheet|<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy/i.test(html))throw Error('Supply an independently reviewed self-contained HTML build with classic inline scripts and inline resources');
const output=resolve(outputArg);
const manifest={version:1,sourceCommit:review.sourceCommit,entry:'/index.html',revision:review.revision,files:[{path:'/index.html',sha256:review.sha256}],replayClickIds};
const manifestBytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
mkdirSync(output,{mode:0o700});
writeFileSync(join(output,'index.html'),bytes,{flag:'wx',mode:0o600});
writeFileSync(join(output,'review-manifest.json'),manifestBytes,{flag:'wx',mode:0o600});
console.log(JSON.stringify({manifestSha256:sha(manifestBytes),entrySha256:review.sha256,bytes:bytes.byteLength}));

