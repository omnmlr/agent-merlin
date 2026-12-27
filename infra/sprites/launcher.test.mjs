import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,writeFileSync,chmodSync,symlinkSync,rmSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
const launcher=fileURLToPath(new URL("./run-private-fixture.mjs",import.meta.url));
const root=fileURLToPath(new URL("../../",import.meta.url));
const secret="SYNTHETIC_TEST_CREDENTIAL_SENTINEL_12345";
function run(args){return spawnSync(process.execPath,[launcher,...args],{encoding:"utf8",timeout:4000,env:{...process.env,OPENAI_API_KEY:secret,FLY_API_TOKEN:secret}});}
test("fixture launch refuses unspecified/unsafe mode, remote host, arbitrary commands and source-tree state",()=>{
  for(const args of [
    [],["--live"],["--fixture-only","--state-dir",root],
    ["--fixture-only","--state-dir","relative"],["--fixture-only","--state-dir","/tmp","--host","0.0.0.0"],
    ["--fixture-only","--state-dir","/tmp","--core-port","9999"],
    ["--fixture-only","--state-dir","/tmp","--check-only","--core-port","39171","--web-port","39171"]
  ]){
    const r=run(args);assert.equal(r.status,1);
    assert.doesNotMatch(r.stdout+r.stderr,new RegExp(secret));assert.doesNotMatch(r.stdout,/verified/);
  }
});
test("fixture refuses permissive state, token symlink, public token file and invalid token without outputting credentials",t=>{
  const dir=mkdtempSync(join(tmpdir(),"merlin-fixture-guard-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const base=["--fixture-only","--state-dir",dir,"--check-only"];
  chmodSync(dir,0o755);
  writeFileSync(join(dir,"owner-token"),secret,{mode:0o600});
  assert.equal(run(base).status,1);
  chmodSync(dir,0o700);chmodSync(join(dir,"owner-token"),0o644);
  assert.equal(run(base).status,1);
  rmSync(join(dir,"owner-token"));writeFileSync(join(dir,"elsewhere"),secret,{mode:0o600});
  symlinkSync("elsewhere",join(dir,"owner-token"));assert.equal(run(base).status,1);
  rmSync(join(dir,"owner-token"));writeFileSync(join(dir,"owner-token"),"short",{mode:0o600});
  const out=run(base);assert.equal(out.status,1);assert.doesNotMatch(out.stdout+out.stderr,new RegExp(secret));
});
