import type { Coordinator } from '@merlin/intelligence';
import { refreshWorkerGrant, type WorkerAuthorization } from './coordinator-port.ts';
import type { WorkspacePreviewHost } from './preview-host.ts';
import type { IntentEvidenceHost } from './intent-evidence-host.ts';
import type { CoreStore } from './store.ts';
import type { Principal } from './types.ts';

export interface ReviewedOutputHosts {
  previews:WorkspacePreviewHost;
  intents:IntentEvidenceHost;
}

interface Context extends ReviewedOutputHosts {
  store:CoreStore;
  owner:Principal;
  projectId:string;
  coordinator:Coordinator;
  grant:WorkerAuthorization;
}

/** A single consumer for reviewed fixture bytes. Long browser measurements
 * never hold the worker admission queue. No timer, HTTP credential or retry. */
export class ReviewedOutput {
  #context:Context;
  #active?:Promise<void>;
  #requested=false;
  #controller=new AbortController();

  constructor(context:Context){this.#context=context;}

  wake(){
    if(this.#controller.signal.aborted)return;
    this.#requested=true;
    if(this.#active)return;
    this.#active=this.#drain().catch(()=>{
      // Shutdown, pressure or unavailable canonical state. A later committed
      // change can wake the consumer. Reservations are never retransmitted.
    }).finally(()=>{
      this.#active=undefined;
      if(this.#requested)this.wake();
    });
  }

  async #drain(){
    const {coordinator,store,projectId,owner,grant,previews,intents}=this.#context;
    const {signal}=this.#controller;
    const lease=coordinator.lease();
    const current=()=>!signal.aborted && grant.current() &&
      store.orchestration.currentLease(projectId,owner.id,'fixture',lease);
    while(this.#requested&&!signal.aborted){
      this.#requested=false;
      if(!current())return;
      const operation=await coordinator.reserveOutput();
      if(!operation)continue;
      const {expectedProjectRevision,input}=operation;
      const reauthorize=async()=>{
        if(!current())throw Error('inactive_output_policy');
        const actor=await refreshWorkerGrant(grant,signal);
        if(!actor || !current() || actor.id!==owner.id || actor.authScope!==owner.authScope ||
          actor.roleCeiling!==undefined && actor.roleCeiling!=='owner' ||
          store.getProject(projectId).revision!==expectedProjectRevision)throw Error('stale_output');
        store.requireRole(projectId,owner.id,['owner']);
        return owner;
      };
      try{
        if(operation.kind==='publish'){
          await previews.publish(projectId,owner,input,reauthorize);
        }else{
          await reauthorize();
          await intents.handle(projectId,owner,'POST',['verify'],{...input,expectedProjectRevision},reauthorize);
        }
        // Re-read Core after one committed result. There may be several
        // independent plans protecting the same candidate.
        this.#requested=true;
      }catch{
        // An absent receipt remains visible as awaiting_publication or
        // independent_measurement_required. Never substitute a success.
        return;
      }
    }
  }

  async close(){
    this.#controller.abort();
    await this.#active;
  }
}
