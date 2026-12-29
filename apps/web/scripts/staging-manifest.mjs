// Trusted build-only inventory. Do not serve this manifest or accept it from
// a browser; the server reads the separate stage output once at startup.
import { createHash } from 'node:crypto';
import { lstatSync,readdirSync,readFileSync,writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const review=process.argv.length===3&&process.argv[2]==='--owner-review';
if(process.argv.length!==2&&!review)throw Error('Unsupported build mode');
const mode=review?'owner-review':'workos-staging';
const root=fileURLToPath(new URL(review?'../dist-owner-review/':'../dist-staging/',import.meta.url));
const files=[];
function walk(folder,relative=''){
  for(const name of readdirSync(folder).sort()){
    const path=join(folder,name),rel=relative?relative+'/'+name:name,s=lstatSync(path);
    if(s.isSymbolicLink()||(!s.isDirectory()&&!s.isFile()))throw Error('Unsafe staging output entry');
    if(s.isDirectory()){walk(path,rel);continue;}
    if(rel==='staging-manifest.json')throw Error('Staging output must be freshly built');
    const data=readFileSync(path);
    files.push({path:rel,size:data.length,sha256:createHash('sha256').update(data).digest('hex')});
  }
}
walk(root);
if(!readFileSync(join(root,'index.html'),'utf8').includes('name="merlin-build" content="'+mode+'"'))
  throw Error('Not the dedicated WorkOS staging build');
writeFileSync(join(root,'staging-manifest.json'),JSON.stringify({version:1,mode,files},null,2)+'\n',{flag:'wx',mode:0o644});
console.log('Qualified inventory of '+files.length+' dedicated staging assets (no credentials).');
