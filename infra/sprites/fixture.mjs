// Entirely synthetic control-plane evidence; this is not a live Sprite.
import { createPlan,evaluateGate } from "./plan.mjs";
export const FIXTURE_NOW = Date.parse("2026-12-27T06:00:00Z");
export const FIXTURE_SPEC = Object.freeze({schema:1,organization:"merlin-demo-org",core:"merlin-core-demo",runner:"merlin-artifact-demo",
  sourceCommit:"91bbaf8ad6358547bbdf9aff52ae29d5db322593",creditCents:100,coreCapCents:35,runnerCapCents:15,
  creditObservedAt:"2026-12-27T05:58:00Z",trialExpiresAt:"2026-12-30T05:58:00Z"});
export function fixtureEvidence(stage="bootstrap"){
  const at="2026-12-27T05:59:00Z";
  function one(role,name,limit,ram,ephemeral,policy){
    return {readAt:at,adminOnlyConfirmed:true,noGrantsConfirmed:true,noCredentialsConfirmed:true,policy,
      snapshot:{name,organization:FIXTURE_SPEC.organization,backend:"sprites_2",status:"cold",
        labels:[role],access_policy:{required_labels:[role]},services:{},url_settings:{auth:"sprite",private_access:"admins"},
        config:{auto_idle:true,idle_timeout_ms:30000,max_cpus:1,max_ram_gb:ram,ephemeral_disk:ephemeral},
        spend_limit:{amount_cents:limit,month_spend_cents:0,reached:false,spend_estimated_at:at,reached_at:null}}};
  }
  return {cliVersion:"flyctl v0.5.39 linux/amd64",noCardConfirmed:true,dedicatedOrgConfirmed:true,archiveBytes:100_000,
    core:one("merlin-role:core",FIXTURE_SPEC.core,35,2,false,{rules:[{domain:["bootstrap","extract"].includes(stage)?"registry.npmjs.org":"*",action:["bootstrap","extract"].includes(stage)?"allow":"deny"}]}),
    runner:one("merlin-role:artifact",FIXTURE_SPEC.runner,15,1,true,{rules:[{domain:"*",action:"deny"}]}),
    release:{sourceCommit:FIXTURE_SPEC.sourceCommit,localSha256:"a".repeat(64),remoteSha256:"a".repeat(64),reviewed:true,
      releaseDirectory:"/home/sprite/merlin-"+FIXTURE_SPEC.sourceCommit,buildPassed:true,integrationPassed:true}};
}
export function offlineDemo(){
  const evidence=fixtureEvidence();
  const allowed=evaluateGate(FIXTURE_SPEC,evidence,{now:FIXTURE_NOW});
  const unknown=structuredClone(evidence);delete unknown.core.snapshot.spend_limit;
  const capReached=structuredClone(evidence);capReached.runner.snapshot.spend_limit.month_spend_cents=10;
  const denied=structuredClone(evidence);denied.runner.policy={rules:[{include:"defaults"}]};
  return {mode:"synthetic-offline-control-plane",liveCalls:0,planSteps:createPlan(FIXTURE_SPEC).steps.length,
    cases:{valid:allowed.decision,unknownCap:evaluateGate(FIXTURE_SPEC,unknown,{now:FIXTURE_NOW}).decision,
      softStop:evaluateGate(FIXTURE_SPEC,capReached,{now:FIXTURE_NOW}).decision,
      runnerEgressDrift:evaluateGate(FIXTURE_SPEC,denied,{now:FIXTURE_NOW}).decision}};
}
