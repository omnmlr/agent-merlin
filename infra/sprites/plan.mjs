import { createHash } from "node:crypto";

// This module only plans and validates. It intentionally imports no process
// execution, networking or Fly credential APIs. Live calls are operator-only.
export const RATES = Object.freeze({cpu:0.0385,memory:0.021875,hot:0.000683,cold:0.000027});
export const API_VERSION = "2026-12-01";
export const MIN_CLI = "0.5.34";
export const MIN_LARGE_PUSH_CLI = "0.5.39";
export const BOOTSTRAP_POLICY = Object.freeze({rules:[{domain:"registry.npmjs.org",action:"allow"}]});
export const DENY_POLICY = Object.freeze({rules:[{domain:"*",action:"deny"}]});
const MAX_SNAPSHOT_AGE_MS = 6 * 60_000;
const MAX_CREDIT_AGE_MS = 15 * 60_000;
const RESERVE_CENTS = 40; // margin for delayed metering, storage outside cap, other costs
const ROLE_CONFIG = {
  core:{maxCpus:1,maxRamGb:2,ephemeral:false,roleLabel:"merlin-role:core"},
  runner:{maxCpus:1,maxRamGb:1,ephemeral:true,roleLabel:"merlin-role:artifact"},
};
const isObject = x => x !== null && typeof x === "object" && !Array.isArray(x);
const validCents = x => Number.isSafeInteger(x) && x > 0 && x <= 100;
const slug = x => typeof x === "string" && /^[a-z][a-z0-9-]{1,62}$/.test(x) && !/^(fm2|fly-token|sk-)/.test(x);
const exactPin = x => typeof x === "string" && /^[a-f0-9]{40}$/.test(x);
const digest = x => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const iso = x => typeof x === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(x) && Number.isFinite(Date.parse(x));
const dollars = cents => (cents / 100).toFixed(2);
const specFields = new Set(["schema","organization","core","runner","sourceCommit","creditCents","coreCapCents","runnerCapCents","creditObservedAt","trialExpiresAt"]);
export function parseSpec(input) {
  if (!isObject(input) || Object.keys(input).some(k=>!specFields.has(k)) || Object.keys(input).length!==specFields.size ||
    input.schema!==1 || !slug(input.organization) || !slug(input.core) || !slug(input.runner) ||
    !input.core.startsWith("merlin-core-") || !input.runner.startsWith("merlin-artifact-") ||
    input.core===input.runner || !exactPin(input.sourceCommit) || !validCents(input.creditCents) ||
    !validCents(input.coreCapCents) || !validCents(input.runnerCapCents) ||
    input.creditCents-input.coreCapCents-input.runnerCapCents < RESERVE_CENTS ||
    !iso(input.creditObservedAt) || !iso(input.trialExpiresAt) ||
    Date.parse(input.trialExpiresAt)<=Date.parse(input.creditObservedAt) ||
    Date.parse(input.trialExpiresAt)-Date.parse(input.creditObservedAt)>7*24*60*60_000) {
    throw new Error("Invalid deployment spec; require exact 40-hex source pin, separate scoped names, actual <=100-cent credit, valid timestamps and >=40-cent reserve. No secrets or extra fields.");
  }
  return Object.freeze({...input});
}
export function cliSatisfies(value,minimum=MIN_CLI) {
  // Stable versions only, no alpha/rc or guessed version. Parse first line of fly version.
  if (typeof value!=="string") return false;
  const m=value.split(/\r?\n/)[0].match(/^(?:flyctl|fly)\s+v?(\d+)\.(\d+)\.(\d+)(?:\s|$)/);
  if (!m) return false;
  const actual=m.slice(1).map(Number), needed=minimum.split(".").map(Number);
  for(let i=0;i<3;i++) {if(actual[i]!==needed[i])return actual[i]>needed[i];}
  return true;
}
export function checkAccount(spec,now=Date.now()) {
  const s=parseSpec(spec);
  if (!Number.isFinite(now)) return {ok:false,reason:"invalid-clock"};
  if(now-Date.parse(s.creditObservedAt)>MAX_CREDIT_AGE_MS||now<Date.parse(s.creditObservedAt)-30_000)
    return {ok:false,reason:"credit-observation-stale"};
  if(Date.parse(s.trialExpiresAt)-now<15*60_000) return {ok:false,reason:"trial-expiring"};
  return {ok:true,reason:"operator-confirmed-credit-window"};
}
const audit = (org,name) => ["fly","sprites","api","-o",org,"/v1/sprites/"+name,"-H","Sprites-Api-Version: "+API_VERSION];
const inspectPolicy = (org,name) => ["fly","sprites","api","-o",org,"/v1/sprites/"+name+"/policy/network","-H","Sprites-Api-Version: "+API_VERSION];
const fly = (org,args) => ["fly","sprites",...args,"-o",org];
const targetedExec=(org,name,args,timeout="2m",dir)=>["fly","sprites","exec","-o",org,"-s",name,"--timeout",timeout,"--no-port-forward",...(dir?["--dir",dir]:[]),"--",...args];
const policyPath = (role,stage) => role==="core"&&stage==="bootstrap"?"infra/sprites/network-core-bootstrap.json":"infra/sprites/network-denied.json";
const createArgs=(s,role)=> {
  const cfg=ROLE_CONFIG[role];
  return fly(s.organization,["create",s[role],"--no-start","--skip-console","--max-cpus",String(cfg.maxCpus),"--max-ram-gb",String(cfg.maxRamGb),"--idle-timeout","30s","--label",cfg.roleLabel,"--required-label",cfg.roleLabel,...(cfg.ephemeral?["--ephemeral-disk"]:[])]);
};
const capArgs=(s,role)=>fly(s.organization,["spend-limit","set",s[role],dollars(s[role+"CapCents"])]);
const configArgs=(s,role)=>fly(s.organization,["config","update",s[role],"--auto-idle","--idle-timeout","30s","--url-auth","sprite","--private-access","admins"]);
const policyArgs=(s,role,stage)=>["fly","sprites","network-policy","set","-o",s.organization,"-s",s[role],"--file",policyPath(role,stage)];
const stopArgs=(s,role)=>fly(s.organization,["stop",s[role]]);
const cmd = (id,argv,requires) => ({id,argv,requires,execution:"manual-operator-only"});
export function createPlan(input) {
  const s=parseSpec(input), org=s.organization, pin=s.sourceCommit;
  const release="/home/sprite/merlin-"+pin;
  const filename="merlin-"+pin+".tar.gz", upload="/tmp/"+filename;
  // A plan is not an executable shell script. Each mutation has a hold point.
  // Operators copy each argv after confirming its gate, never eval plan output.
  const steps=[
    cmd("version",["fly","version"],"Trusted operator CLI >=0.5.34; use >=0.5.39 for file pushes >16 MiB."),
    cmd("list",fly(org,["list","--json"]),"Confirm dedicated Sprites 2 org and exact available names. Manually inspect real credit expiry and no payment method."),
    cmd("create-core",createArgs(s,"core"),"Names absent, budget approved, no-start and skip-console both required."),
    cmd("cap-core",capArgs(s,"core"),"Fresh creation confirmed; before exec, console, services, file push, or policy."),
    cmd("show-core-cap",fly(org,["spend-limit",s.core]),"Read operator-visible spend limit; no work if unknown."),
    cmd("inspect-core-cap",audit(org,s.core),"Read exact raw 2026-12-01 GET JSON; no work if unknown."),
    cmd("create-runner",createArgs(s,"runner"),"Core cap verified, runner name absent, no-start, isolated ephemeral disk."),
    cmd("cap-runner",capArgs(s,"runner"),"Fresh creation confirmed; before any waking operation."),
    cmd("show-runner-cap",fly(org,["spend-limit",s.runner]),"Read operator-visible spend limit; no work if unknown."),
    cmd("inspect-runner-cap",audit(org,s.runner),"Read exact raw GET; both limits must be known and unreached."),
    cmd("private-core",configArgs(s,"core"),"Fresh cap and scope read-back; no public URL."),
    cmd("private-runner",configArgs(s,"runner"),"Fresh cap and scope read-back; no public URL."),
    cmd("bootstrap-core-egress",policyArgs(s,"core","bootstrap"),"Verified cap; only npm registry temporarily; first policy can cold-restart."),
    cmd("deny-runner-egress",policyArgs(s,"runner","sealed"),"Verified cap; no connectors, service grants, cloud credentials or Core data."),
    cmd("inspect-core-policy",inspectPolicy(org,s.core),"Confirm exact registry-only policy, no unexpected grants."),
    cmd("inspect-runner-policy",inspectPolicy(org,s.runner),"Confirm deny-all, no connectors or service grants."),
    cmd("inspect-core-scope",fly(org,["info",s.core]),"Review private access, labels, service grants and connector access. This fixture stage has no grants or connectors."),
    cmd("inspect-runner-scope",fly(org,["info",s.runner]),"Review no services, no inbound/outbound service grants, no connectors including wildcard org grants."),
    cmd("check-source-pin",["git","cat-file","-e",pin+"^{commit}"],"Operator must review exact public candidate commit. No dirty checkout or moving branch reference."),
    cmd("archive",["git","archive","--format=tar.gz","--output",filename,pin],"Public committed release only; review committed paths for secrets and archive members; new local output path only."),
    cmd("local-archive-digest",["sha256sum",filename],"Record SHA-256 next to release commit; do not copy private local state."),
    cmd("core-node",targetedExec(org,s.core,["node","--version"]),"All cap/network/isolation gates pass and package runtime is Node >=22.13."),
    cmd("upload-core-release",["fly","sprites","file","push","-o",org,"-s",s.core,filename,upload],"Fresh cap, reviewed archive only; precheck file size and CLI version. No existing upload overwrite."),
    cmd("remote-archive-digest",targetedExec(org,s.core,["sha256sum",upload]),"Compare exact remote digest to local approved SHA-256. No extraction on mismatch."),
    cmd("release-directory",targetedExec(org,s.core,["mkdir",release]),"New immutable release directory; no overwrite. Reconcile if it already exists."),
    cmd("extract-release",targetedExec(org,s.core,["tar","-xzf",upload,"-C",release]),"Pinned archive digest matches, archive reviewed, empty release directory."),
    cmd("install",targetedExec(org,s.core,["npm","ci","--ignore-scripts","--no-audit","--no-fund"],"5m",release),"Fresh budget check; dependency domains restricted; no arbitrary postinstall."),
    cmd("build",targetedExec(org,s.core,["npm","run","build"],"5m",release),"Fresh cap and source digest; builds trusted committed code only."),
    cmd("integration-check",targetedExec(org,s.core,["npm","run","test:integration"],"5m",release),"Fresh cap; synthetic fixture only; run separately, not blind retry."),
    cmd("seal-core-egress",policyArgs(s,"core","sealed"),"Build checks pass; release pinned; seal egress before private fixture run."),
    cmd("inspect-sealed-core",inspectPolicy(org,s.core),"Confirm deny-all; verify caps and absence of grants again."),
    cmd("fixture-review",targetedExec(org,s.core,["node","infra/sprites/run-private-fixture.mjs","--fixture-only","--state-dir","/home/sprite/.merlin-state-"+pin],"11m",release),"Fresh cap. Operator prepared private owner-token file on trusted Core only. No real model or sponsor call."),
    cmd("private-proxy",["fly","sprites","proxy","-o",org,"-s",s.core,"4711:4711","8787:8787"],"While reviewed fixture runs; ensure localhost listeners and disconnect when finished."),
    cmd("show-private-url",fly(org,["url",s.core]),"Inspect only; URL must remain private, no HTTP endpoint registered for fixture."),
    cmd("stop-runner",stopArgs(s,"runner"),"After checkpoint/export of intended artifacts, or on budget hold. Graceful warm stop (ephemeral disk not durable)."),
    cmd("stop-core",stopArgs(s,"core"),"After disconnecting tunnel and confirming no active work. Graceful warm stop keeps durable data."),
    cmd("reconcile-runner",audit(org,s.runner),"Read back stopped status, spend and stop_reason."),
    cmd("reconcile-core",audit(org,s.core),"Read back stopped status, spend and stop_reason; storage still bills.")
  ];
  return {mode:"dry-run",liveCalls:0,organization:org,sourceCommit:pin,core:s.core,runner:s.runner,creditCents:s.creditCents,
    caps:{core:s.coreCapCents,runner:s.runnerCapCents,reserve:s.creditCents-s.coreCapCents-s.runnerCapCents},
    bounds:{monthlyGross:true,approxFiveMinuteEnforcement:true,coldStorageExcluded:true,notHardAccountCap:true},
    steps};
}
function canonicalPolicy(policy) {
  if(!isObject(policy)||!Array.isArray(policy.rules)||policy.rules.length!==1) return null;
  const rule=policy.rules[0];
  if(!isObject(rule)||Object.keys(rule).some(k=>k!=="domain"&&k!=="action"))return null;
  return JSON.stringify([{domain:rule.domain,action:rule.action}]);
}
function checkedSnapshot(raw) {
  if(!isObject(raw))return null;
  if(isObject(raw.data)){
    // API's data mirror is optional. Contradicting top-level identity is invalid.
    if(["name","organization","backend","status"].some(k=>raw[k]!==undefined&&raw[k]!==raw.data[k])) return null;
    return raw.data;
  }
  return raw;
}
function assessSprite(s,role,entry,stage,now) {
  const cfg=ROLE_CONFIG[role], amount=s[role+"CapCents"], observed=isObject(entry)?Date.parse(entry.readAt):NaN;
  const sprite=checkedSnapshot(entry?.snapshot), cap=sprite?.spend_limit;
  const hold=reason=>({role,decision:"hold",reason});
  const stop=reason=>({role,decision:"stop",reason});
  if(!isObject(entry)||!iso(entry.readAt)||!Number.isFinite(observed)||now-observed>MAX_SNAPSHOT_AGE_MS||observed>now+30_000) return hold("snapshot-stale");
  if(!sprite||sprite.name!==s[role]||sprite.organization!==s.organization||sprite.backend!=="sprites_2"||
     !["cold","warm","running","suspended","error","deleting"].includes(sprite.status)) return hold("identity-or-backend-unverified");
  if(sprite.stop_reason?.reason==="spend_limit"||cap?.reached===true) return stop("provider-spend-limit");
  if(!isObject(cap)||!Number.isInteger(cap.amount_cents)||cap.amount_cents!==amount||!Number.isInteger(cap.month_spend_cents)||
     cap.month_spend_cents<0||cap.reached!==false||!iso(cap.spend_estimated_at)) return hold("limit-or-usage-unknown");
  const estimatedAt=Date.parse(cap.spend_estimated_at);
  if(now-estimatedAt>MAX_SNAPSHOT_AGE_MS || estimatedAt>now+30_000 || new Date(estimatedAt).toISOString().slice(0,7)!==new Date(now).toISOString().slice(0,7)) return hold("meter-stale-or-month-changed");
  // Stop before provider enforcement. The final 5 cents or 20%, whichever is
  // larger, is not a running budget; the authoritative account still matters.
  const threshold=amount-Math.max(5,Math.ceil(amount*0.2));
  if(cap.month_spend_cents>=threshold) return stop("merlin-soft-threshold");
  if(!["cold","warm","running","suspended"].includes(sprite.status))return hold("sprite-unhealthy");
  if(!Array.isArray(sprite.labels)||!sprite.labels.includes(cfg.roleLabel)||
     !isObject(sprite.access_policy)||!Array.isArray(sprite.access_policy.required_labels)||
     sprite.access_policy.required_labels.length!==1||sprite.access_policy.required_labels[0]!==cfg.roleLabel) return hold("role-label-or-access-policy-missing");
  if(!isObject(sprite.config)||sprite.config.max_cpus!==cfg.maxCpus||sprite.config.max_ram_gb!==cfg.maxRamGb||
     sprite.config.ephemeral_disk!==cfg.ephemeral||sprite.config.auto_idle!==true||sprite.config.idle_timeout_ms!==30_000) return hold("resource-or-idle-unverified");
  if(!isObject(sprite.url_settings)||sprite.url_settings.auth!=="sprite"||
     (sprite.url_settings.private_access!==undefined&&sprite.url_settings.private_access!=="admins")||
     !isObject(sprite.services)||Object.keys(sprite.services).length!==0) return hold("private-unregistered-endpoint-required");
  if(entry.adminOnlyConfirmed!==true||entry.noGrantsConfirmed!==true||entry.noCredentialsConfirmed!==true) return hold("manual-scope-review-required");
  if(stage!=="configure"){
    const expected=role==="core"&&["bootstrap","extract"].includes(stage)?BOOTSTRAP_POLICY:DENY_POLICY;
    if(canonicalPolicy(entry.policy)!==canonicalPolicy(expected))return hold("network-policy-mismatch");
  }
  return {role,decision:"allow",reason:"read-back-consistent",status:sprite.status,limitCents:amount,estimatedCents:cap.month_spend_cents,softStopCents:threshold};
}
export function evaluateGate(input,evidence,{stage="bootstrap",now=Date.now()}={}) {
  const s=parseSpec(input);
  if(!["configure","bootstrap","extract","sealed"].includes(stage))throw new Error("Unknown guarded stage.");
  const account=checkAccount(s,now);
  if(!account.ok) return {mode:"offline-evidence-check",decision:"hold",reason:account.reason,liveCalls:0};
  if(!isObject(evidence)||!cliSatisfies(evidence.cliVersion)||evidence.noCardConfirmed!==true||evidence.dedicatedOrgConfirmed!==true||
     !Number.isSafeInteger(evidence.archiveBytes)||evidence.archiveBytes<0||
     (evidence.archiveBytes>16*1024*1024&&!cliSatisfies(evidence.cliVersion,MIN_LARGE_PUSH_CLI)))return {mode:"offline-evidence-check",decision:"hold",reason:"operator-or-cli-unverified",liveCalls:0};
  const results=["core","runner"].map(role=>assessSprite(s,role,evidence[role],stage,now));
  let decision=results.some(r=>r.decision==="stop")?"stop":results.every(r=>r.decision==="allow")?"allow":"hold";
  let releaseReason;
  if(["extract","sealed"].includes(stage)){
    const r=evidence.release;
    if(!isObject(r)||r.sourceCommit!==s.sourceCommit||!digest(r.localSha256)||!digest(r.remoteSha256)||
      r.localSha256!==r.remoteSha256||r.releaseDirectory!=="/home/sprite/merlin-"+s.sourceCommit||
      r.reviewed!==true||(stage==="sealed"&&(r.buildPassed!==true||r.integrationPassed!==true))){
      if(decision!=="stop")decision="hold";
      releaseReason="release-pin-digest-or-verification-mismatch";
    }
  }
  // Allow is consistency of manually supplied evidence, not remote attestation or authorization.
  return {mode:"offline-evidence-check",decision,stage,results,...(releaseReason?{releaseReason}:{}),sourceCommit:s.sourceCommit,liveCalls:0,notHardAccountCap:true};
}
// Pure calculator. Input measurements must be measured separately and labelled.
// CPU time uses cumulative CPU seconds; conservative RAM*wall-hours upper estimate.
export function estimateCost({cpuSeconds,activeSeconds,ramGiB,hotGiB,retainedGiB,retainedHours}) {
  if([cpuSeconds,activeSeconds,ramGiB,hotGiB,retainedGiB,retainedHours].some(x=>typeof x!=="number"||!Number.isFinite(x)||x<0))throw new Error("Invalid cost measurement.");
  const cpu=cpuSeconds/3600*RATES.cpu,mem=activeSeconds/3600*ramGiB*RATES.memory,hot=activeSeconds/3600*hotGiB*RATES.hot,cold=retainedGiB*retainedHours*RATES.cold;
  return {cpu,mem,hot,cold,subtotal:cpu+mem+hot+cold,excludes:"storage requests, egress, model/provider fees, tax and metering variance"};
}
export function pinDigest(plan) {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex");
}
