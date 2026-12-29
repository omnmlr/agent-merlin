/** Closed, operator-enrolled immutable projects. No URL/import or file API. */
import type { IncomingMessage,ServerResponse } from 'node:http';
import { ProjectPreviewHost,type ProjectPreviewHostConfig } from './project-preview-host.ts';
import type { CoreStore } from './store.ts';
import type { Authenticator } from './types.ts';
import { fail } from './errors.ts';
export const MAX_APPROVED_PREVIEWS=8;
export const MAX_APPROVED_BYTES=32*1024*1024;
export class ApprovedProjectRegistry{
  #hosts=new Map<string,ProjectPreviewHost>();
  constructor(store:CoreStore,auth:Authenticator,configs:readonly ProjectPreviewHostConfig[]){
    if(!configs.length||configs.length>MAX_APPROVED_PREVIEWS||new Set(configs.map(c=>c.approved.projectId)).size!==configs.length||
       configs.reduce((total,c)=>total+c.assets.reduce((sum,a)=>sum+a.bytes.byteLength,0),0)>MAX_APPROVED_BYTES)
      throw Error('Approved preview registry requires 1–8 distinct bounded projects');
    try{for(const c of configs)this.#hosts.set(c.approved.projectId,new ProjectPreviewHost(store,auth,c));}
    catch(error){void this.close();throw error;}
  }
  #need(projectId:string):ProjectPreviewHost{
    const host=this.#hosts.get(projectId);
    if(!host)fail(404,'project_preview_unavailable','No reviewed preview for this workspace');
    return host;
  }
  async serve(req:IncomingMessage,res:ServerResponse){
    const url=req.url??'';
    if(!url.startsWith('/preview/'))return false;
    const match=/^\/preview\/([^/]+)\//.exec(url);
    // The chosen host validates the full raw path, exact revision/digest,
    // owner and its own path-bound ticket. Unknown/malformed IDs receive
    // the same restricted denial from the normal preview handler.
    const host=(match?.[1]?this.#hosts.get(match[1]):undefined)??this.#hosts.values().next().value;
    return host?host.serve(req,res):false;
  }
  capabilities(...args:Parameters<ProjectPreviewHost['capabilities']>){
    return this.#hosts.get(args[0])?.capabilities(...args)??{enabled:false,mode:'disabled'};
  }
  open(...args:Parameters<ProjectPreviewHost['open']>){return this.#need(args[0]).open(...args);}
  render(...args:Parameters<ProjectPreviewHost['render']>){return this.#need(args[0]).render(...args);}
  select(...args:Parameters<ProjectPreviewHost['select']>){return this.#need(args[0]).select(...args);}
  focus(...args:Parameters<ProjectPreviewHost['focus']>){return this.#need(args[0]).focus(...args);}
  invalidateRequest(...args:Parameters<ProjectPreviewHost['invalidateRequest']>){return this.#need(args[0]).invalidateRequest(...args);}
  closeRequest(...args:Parameters<ProjectPreviewHost['closeRequest']>){return this.#need(args[0]).closeRequest(...args);}
  verifyPrivateFocus(...args:Parameters<ProjectPreviewHost['verifyPrivateFocus']>){return this.#hosts.get(args[0])?.verifyPrivateFocus(...args)??null;}
  async close(){const hosts=[...this.#hosts.values()];this.#hosts.clear();await Promise.all(hosts.map(h=>h.close()));}
}

