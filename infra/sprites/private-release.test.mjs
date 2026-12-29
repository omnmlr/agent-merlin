import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, symlinkSync, linkSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root=fileURLToPath(new URL('../../',import.meta.url));
const packageScript=fileURLToPath(new URL('./prepare-private-release.mjs',import.meta.url));
const reviewScript=fileURLToPath(new URL('./run-private-review.mjs',import.meta.url));
const syntheticSecret='SYNTHETIC_TEST_SECRET_SENTINEL_N0_EXTERNAL_CALLS';
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const run=(script,args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',cwd:root,timeout:15_000,env:{...process.env,OPENAI_API_KEY:syntheticSecret,FLY_API_TOKEN:syntheticSecret}});
function temp(t){const d=mkdtempSync(join(tmpdir(),'merlin-release-test-'));t.after(()=>rmSync(d,{recursive:true,force:true}));return d;}

test('release packaging requires immutable full commit and private outside-tree destination',t=>{
  const d=temp(t),commit=git('rev-parse','HEAD');
  for(const [pin,dir] of [['HEAD',d], [commit.slice(0,12),d], ['f'.repeat(40),d], [commit,root], [commit,'relative']]){
    const r=run(packageScript,[pin,dir]);assert.equal(r.status,1);assert.doesNotMatch(r.stdout+r.stderr,new RegExp(syntheticSecret));
  }
  chmodSync(d,0o755);assert.equal(run(packageScript,[commit,d]).status,1);chmodSync(d,0o700);
  const lease=run(packageScript,[commit,d]);assert.equal(lease.status,0,lease.stderr);
  const manifest=JSON.parse(lease.stdout);
  assert.equal(manifest.sourceCommit,commit);assert.equal(manifest.sourceTree,git('rev-parse',commit+'^{tree}'));
  const file=readFileSync(join(d,`merlin-${commit}.tar.gz`));
  assert.equal(manifest.sourceArchiveBytes,file.length);assert.equal(manifest.sourceArchiveSha256,createHash('sha256').update(file).digest('hex'));
  assert.equal(manifest.qualification.deployment,false);assert.equal(manifest.qualification.liveProviders,0);
  assert.equal(run(packageScript,[commit,d]).status,1); // no overwrite
  assert.equal(readFileSync(join(d,`merlin-${commit}.tar.gz`)).compare(file),0);
});

test('owner review refuses invalid options, insecure auth files, and existing review lease',t=>{
  const d=temp(t),token=join(d,'owner-token'); const args=['--owner-review','--state-dir',d,'--check-only'];
  for(const options of [[],['--fixture-only'],args.concat('--host','0.0.0.0'),['--owner-review','--state-dir',root,'--check-only'],args.concat('--core-port','49182','--web-port','49182')]){
    const r=run(reviewScript,options);assert.equal(r.status,1);assert.doesNotMatch(r.stdout+r.stderr,new RegExp(syntheticSecret));
  }
  writeFileSync(token,syntheticSecret,{mode:0o644});assert.equal(run(reviewScript,args).status,1);
  chmodSync(token,0o600);linkSync(token,join(d,'other-token'));assert.equal(run(reviewScript,args).status,1);
  rmSync(join(d,'other-token'));rmSync(token);writeFileSync(join(d,'other-token'),syntheticSecret,{mode:0o600});symlinkSync('other-token',token);
  assert.equal(run(reviewScript,args).status,1);rmSync(token);writeFileSync(token,syntheticSecret,{mode:0o600});
  const path=join(d,'.private-review.lock');writeFileSync(path,'prior-lease',{mode:0o600});
  assert.equal(run(reviewScript,args).status,1);assert.equal(readFileSync(path,'utf8'),'prior-lease');
  assert.equal(existsSync(join(d,'workspace.sqlite')),false);
});
