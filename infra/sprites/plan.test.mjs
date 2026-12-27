import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,writeFileSync,existsSync,chmodSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {createPlan,parseSpec,evaluateGate,cliSatisfies,estimateCost,pinDigest} from "./plan.mjs";
import {FIXTURE_SPEC,FIXTURE_NOW,fixtureEvidence,offlineDemo} from "./fixture.mjs";
const entry=fileURLToPath(new URL("./operator.mjs",import.meta.url));
const gate=(e=fixtureEvidence(),stage="bootstrap")=>evaluateGate(FIXTURE_SPEC,e,{stage,now:FIXTURE_NOW});
test("plan is immutable-source-pinned, explicit org/names, no-start before cap, no public or destructive commands",()=>{
  const p=createPlan(FIXTURE_SPEC);
  const steps=p.steps;
  for(const role of ["core","runner"]){
    const created=steps.findIndex(x=>x.id==="create-"+role);
    const cap=steps.findIndex(x=>x.id==="cap-"+role);
    assert.ok(created>=0&&cap===created+1);
    assert.ok(steps[created].argv.includes("--no-start"));
    assert.ok(steps[created].argv.includes("--skip-console"));
    assert.deepEqual(steps[cap].argv.slice(2,6),["spend-limit","set",FIXTURE_SPEC[role],role==="core"?"0.35":"0.15"]);
  }
  const all=steps.flatMap(s=>s.argv);
  for(const bad of ["destroy","delete","remove","--force","--cold","--yes","--no-auto-idle","--access-token","--public-service","public","--image-auth"])assert.ok(!all.includes(bad),bad);
  for(const s of steps.filter(x=>x.argv[0]==="fly"&&x.id!=="version"))assert.ok(s.argv.includes("-o")&&s.argv.includes(FIXTURE_SPEC.organization));
  assert.equal(steps.find(s=>s.id==="archive").argv.at(-1),FIXTURE_SPEC.sourceCommit);
  assert.equal(steps.find(s=>s.id==="check-source-pin").argv.at(-1),FIXTURE_SPEC.sourceCommit+"^{commit}");
  assert.ok(steps.find(s=>s.id==="create-runner").argv.includes("--ephemeral-disk"));
  assert.ok(!steps.find(s=>s.id==="create-core").argv.includes("--ephemeral-disk"));
  assert.ok(steps.find(s=>s.id==="deny-runner-egress").argv.includes("infra/sprites/network-denied.json"));
  assert.ok(steps.find(s=>s.id==="private-proxy").argv.includes("8787:8787"));
  assert.ok(steps.find(s=>s.id==="fixture-review").argv.includes("--fixture-only"));
  assert.equal(p.mode,"dry-run");assert.equal(p.liveCalls,0);
  assert.equal(pinDigest(p),pinDigest(createPlan(FIXTURE_SPEC)));
});
test("reject mutable refs, injection, budget overflow, malformed time and secret/unknown fields",()=>{
  for(const bad of [
    {sourceCommit:"main"},{sourceCommit:"HEAD"},{sourceCommit:"91bbaf8"},{sourceCommit:"x".repeat(40)},
    {organization:"org;touch /tmp/z"},{core:"--yes"},{runner:FIXTURE_SPEC.core},{runner:"other-worker"},
    {creditCents:101},{creditCents:50},{coreCapCents:0},{runnerCapCents:20.4},{coreCapCents:55},
    {creditObservedAt:"bad"},{trialExpiresAt:"2027-01-15T00:00:00Z"},{apiKey:"SECRET"}, {command:"fly sprites destroy"}
  ]) assert.throws(()=>parseSpec({...FIXTURE_SPEC,...bad}),/Invalid deployment spec/);
});
test("current documented stable CLI bounds and larger archive rule",()=>{
  assert.equal(cliSatisfies("flyctl v0.5.34 linux/amd64"),true);
  assert.equal(cliSatisfies("flyctl v0.5.33 linux/amd64"),false);
  assert.equal(cliSatisfies("flyctl v0.5.34-alpha linux/amd64"),false);
  assert.equal(cliSatisfies("sprite v0.0.1-rc48"),false);
  const e=fixtureEvidence();e.archiveBytes=16*1024*1024+1;e.cliVersion="flyctl v0.5.34";
  assert.equal(gate(e).decision,"hold");
  e.cliVersion="flyctl v0.5.39";
  assert.equal(gate(e).decision,"allow");
});
test("cap evidence must exactly match backend, funds, amount, known usage, fresh current-month meter",()=>{
  for(const mutate of [
    e=>delete e.core.snapshot.spend_limit,e=>e.core.snapshot.backend="sprites_1",
    e=>e.core.snapshot.spend_limit.amount_cents=100,e=>delete e.core.snapshot.spend_limit.month_spend_cents,
    e=>e.core.snapshot.spend_limit.reached=null,e=>e.core.snapshot.spend_limit.month_spend_cents=-1,
    e=>e.runner.readAt="2026-12-27T05:00:00Z",e=>e.runner.snapshot.spend_limit.spend_estimated_at="2026-11-30T23:59:00Z",
    e=>e.runner.snapshot.organization="unrelated-org",e=>e.runner.snapshot.name="unrelated",
    e=>e.noCardConfirmed=false,e=>e.dedicatedOrgConfirmed=false
  ]){const e=fixtureEvidence();mutate(e);assert.equal(gate(e).decision,"hold")}
  assert.equal(gate().decision,"allow");
  assert.equal(evaluateGate(FIXTURE_SPEC,fixtureEvidence(),{now:FIXTURE_NOW+20*60_000}).decision,"hold");
});
test("provider reached and Merlin soft threshold require stop; no raising limit or retry",()=>{
  let e=fixtureEvidence();e.core.snapshot.spend_limit.reached=true;assert.equal(gate(e).decision,"stop");
  e=fixtureEvidence();e.runner.snapshot.stop_reason={reason:"spend_limit"};assert.equal(gate(e).decision,"stop");
  e=fixtureEvidence();e.runner.snapshot.spend_limit.month_spend_cents=10;assert.equal(gate(e).decision,"stop");
  e=fixtureEvidence();e.runner.snapshot.spend_limit.month_spend_cents=9;assert.equal(gate(e).decision,"allow");
});
test("runner isolation and private URL/grants/resource checks fail closed",()=>{
  for(const mutate of [
    e=>e.runner.policy={rules:[]},e=>e.runner.policy={rules:[{include:"defaults"}]},e=>e.runner.policy.rules[0].paths=["/limited"],
    e=>e.core.policy={rules:[]},e=>e.runner.noCredentialsConfirmed=false,e=>e.runner.noGrantsConfirmed=false,
    e=>e.core.snapshot.services={http:{}},e=>e.runner.snapshot.url_settings.auth="public",
    e=>e.core.snapshot.url_settings.private_access="org_users",e=>e.runner.snapshot.config.auto_idle=false,
    e=>e.runner.snapshot.config.ephemeral_disk=false,e=>e.core.snapshot.config.max_cpus=8,e=>e.core.adminOnlyConfirmed=false,
    e=>e.runner.snapshot.access_policy.required_labels=[],e=>e.core.snapshot.labels=["unrelated"]
  ]){const e=fixtureEvidence();mutate(e);assert.equal(gate(e).decision,"hold")}
  assert.equal(gate(fixtureEvidence("sealed"),"sealed").decision,"allow");
  assert.equal(gate(fixtureEvidence("sealed"),"bootstrap").decision,"hold");
});
test("output never exposes credential material from environment, evidence or invalid arguments",t=>{
  const dir=mkdtempSync(join(tmpdir(),"merlin-plan-tests-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const secret="CREDENTIAL_SENTINEL_DO_NOT_PRINT";
  const spec=join(dir,"spec.json");writeFileSync(spec,JSON.stringify(FIXTURE_SPEC));
  const fakeFly=join(dir,"fly"),marker=join(dir,"called");
  writeFileSync(fakeFly,"#!/bin/sh\nprintf 'called' > '"+marker+"'\n");chmodSync(fakeFly,0o700);
  const env={...process.env,PATH:dir+":"+process.env.PATH,FLY_API_TOKEN:secret,OPENAI_API_KEY:secret};
  for(const args of [["--dry-run","--spec",spec],["--offline-demo"]]){
    const result=spawnSync(process.execPath,[entry,...args],{env,encoding:"utf8"});
    assert.equal(result.status,0);assert.equal(JSON.parse(result.stdout).liveCalls,0);
    assert.doesNotMatch(result.stdout+result.stderr,new RegExp(secret));
  }
  for(const args of [["--apply"],["--execute","fly","sprites","destroy"],["--dry-run","--spec",spec,"--token",secret],["--destroy",secret]]){
    const result=spawnSync(process.execPath,[entry,...args],{env,encoding:"utf8"});
    assert.equal(result.status,1);assert.doesNotMatch(result.stdout+result.stderr,new RegExp(secret));
  }
  const raw=fixtureEvidence();raw.core.snapshot.config.image_auth=secret;raw.runner.snapshot.last_error_message=secret;
  assert.doesNotMatch(JSON.stringify(gate(raw)),new RegExp(secret));
  assert.equal(existsSync(marker),false,"dry-run invoked fake fly executable");
});
test("offline demo deliberately synthetic, deterministic and covers allow/hold/stop",()=>{
  const result=offlineDemo();
  assert.deepEqual(result,offlineDemo());assert.equal(result.liveCalls,0);
  assert.deepEqual(result.cases,{valid:"allow",unknownCap:"hold",softStop:"stop",runnerEgressDrift:"hold"});
});
test("pricing uses CPU seconds not allocated time, cold storage persists, measured input validated",()=>{
  const cost=estimateCost({cpuSeconds:3600,activeSeconds:3600,ramGiB:1,hotGiB:1,retainedGiB:1,retainedHours:1});
  assert.ok(Math.abs(cost.subtotal-0.061085)<1e-9);
  assert.throws(()=>estimateCost({cpuSeconds:NaN,activeSeconds:0,ramGiB:0,hotGiB:0,retainedGiB:0,retainedHours:0}));
});
test("policy files are the same explicit allow/deny expected by verifier",()=>{
  const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url),"utf8"));
  assert.deepEqual(read("./network-core-bootstrap.json"),fixtureEvidence().core.policy);
  assert.deepEqual(read("./network-denied.json"),fixtureEvidence().runner.policy);
});

test("extract and sealed stage need exact release pin, reviewed digest equality and build evidence",()=>{
  assert.equal(gate(fixtureEvidence("extract"),"extract").decision,"allow");
  assert.equal(gate(fixtureEvidence("sealed"),"sealed").decision,"allow");
  for(const mutate of [
    e=>delete e.release,e=>e.release.sourceCommit="b".repeat(40),e=>e.release.localSha256="c".repeat(64),
    e=>e.release.remoteSha256="not-a-digest",e=>e.release.releaseDirectory="/home/sprite/other",
    e=>e.release.reviewed=false,e=>e.release.buildPassed=false,e=>e.release.integrationPassed=false
  ]){const e=fixtureEvidence("sealed");mutate(e);assert.equal(gate(e,"sealed").decision,"hold")}
  const stop=fixtureEvidence("sealed");stop.runner.snapshot.spend_limit.reached=true;delete stop.release;
  assert.equal(gate(stop,"sealed").decision,"stop");
});
