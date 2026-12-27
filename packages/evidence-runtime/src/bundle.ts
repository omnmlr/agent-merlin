import { createHash } from 'node:crypto';
import type { ArtifactRef } from '@merlin/intent';
import { parseArtifactRef } from '@merlin/protocol';

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const mediaTypes: Record<string,string> = {
  '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
  '.woff':'font/woff','.woff2':'font/woff2','.ico':'image/x-icon',
};
export type Asset = {path:string; bytes:Uint8Array};
type Resource = {bytes:Buffer; contentType:string};
const validPath = (path:string) => /^\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(path)
  && !path.split('/').some(s=>s==='.'||s==='..');
/** Closed in-memory byte manifest. No host filesystem or network fetch at replay time. */
export class PinnedBundle {
  readonly digest:string;
  readonly entry:string;
  #files = new Map<string, Resource>();
  static assertNative(value:unknown):asserts value is PinnedBundle {
    if(typeof value!=='object'||value===null||!(#files in value)||Object.getPrototypeOf(value)!==PinnedBundle.prototype)throw Error('Expected native pinned bundle');
  }
  constructor(entry:string, files:readonly Asset[]) {
    if(new.target!==PinnedBundle)throw Error('Expected native pinned bundle');
    const [entryPath,query,...extra]=entry.split('?');
    if (!entryPath||!validPath(entryPath)||!entryPath.endsWith('.html')||extra.length||query!==undefined&&!/^[a-zA-Z0-9_-]+=[a-zA-Z0-9_-]+(?:&[a-zA-Z0-9_-]+=[a-zA-Z0-9_-]+)*$/.test(query)||files.length<1||files.length>512) throw Error('Invalid bundle entry or size');
    let total=0;
    for(const file of files) {
      const {path}=file;
      const extension=path.slice(path.lastIndexOf('.'));
      const contentType=mediaTypes[extension];
      if(!validPath(path)||!contentType||this.#files.has(path)||!(file.bytes instanceof Uint8Array)) throw Error('Invalid bundle path or media type');
      const bytes=Buffer.from(file.bytes);
      total+=bytes.length;
      if(total>32*1024*1024) throw Error('Bundle byte limit');
      this.#files.set(path,{bytes,contentType});
    }
    if(!this.#files.has(entryPath)) throw Error('Missing bundle entry');
    this.entry=entry;
    this.digest=sha256(JSON.stringify({format:'merlin.browser-bundle/v1',entry,files:[...this.#files.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,f])=>[path,f.contentType,f.bytes.length,sha256(f.bytes)])}));
    Object.freeze(this);
  }
  resource(path:string):Resource|undefined {
    const file=this.#files.get(path);
    return file && {bytes:Buffer.from(file.bytes),contentType:file.contentType};
  }
  artifact(id:string,revision:number):ArtifactRef {
    return parseArtifactRef({id,kind:'browser-bundle',revision,uri:'merlin://bundle/'+this.digest,sha256:this.digest});
  }
  assertPin(artifact:ArtifactRef):void {
    parseArtifactRef(artifact);
    if(artifact.kind!=='browser-bundle'||artifact.sha256!==this.digest||artifact.uri!=='merlin://bundle/'+this.digest) throw Error('Artifact bytes do not match pin');
  }
}

Object.freeze(PinnedBundle.prototype);
Object.freeze(PinnedBundle);
