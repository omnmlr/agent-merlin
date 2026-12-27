import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync, symlinkSync, linkSync, cpSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { qualifySeparatePublicBuilds, qualifyPublicSite, assertReviewedDigest } from '../scripts/qualify-public-site.mjs';

const landingPaths = ['index.html', 'assets/index-abcd1234.js', 'assets/index-WXyz1234.css',
  'assets/merlin-approved-blue-9XyZ1234.webp', 'fonts/Geist-OFL.txt', 'fonts/GeistMono-Variable.woff2',
  'fonts/GeistSans-Variable.woff2', 'proof/workspace-direction-desktop.png', 'proof/workspace-direction-mobile.png',
  'proof/workspace-ready-desktop.png', 'proof/workspace-ready-mobile.png'];
const workspacePaths = ['index.html', 'assets/index-PqrS1234.js', 'assets/index-UVwx1234.css',
  'assets/merlin-approved-blue-9XyZ1234.webp', 'brand/favicon.svg', 'brand/symbols.svg',
  'fonts/Geist-Variable.woff2', 'fonts/GeistMono-Variable.woff2', 'fonts/InstrumentSans-Variable.woff2',
  'fonts/InstrumentSerif-Italic.woff2', 'fonts/InstrumentSerif-Regular.woff2', 'fonts/OFL-notices.json'];
function put(root, path, bytes = 'disposable synthetic fixture bytes') {
  const target = join(root, path);
  mkdirSync(dirname(target), {recursive:true});
  writeFileSync(target, bytes);
}
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'merlin-public-inventory-test-'));
  t.after(() => rmSync(base, {recursive:true, force:true}));
  const landing = join(base, 'landing'), workspace = join(base, 'workspace');
  for (const path of landingPaths) put(landing, path);
  for (const path of workspacePaths) put(workspace, path);
  return {base, landing, workspace, combine: () => cpSync(workspace, join(landing, 'workspace'), {recursive:true})};
}

test('deterministic public inventory equals separately reviewed tree plus exact copy; changed bytes fail comparison', t => {
  const f = fixture(t), before = qualifySeparatePublicBuilds(f.landing, f.workspace);
  assert.equal(before.mode,'browser-local-public-fixture');
  assert.equal(before.files.length,23);
  assert.match(before.treeSha256,/^[a-f0-9]{64}$/);
  f.combine();
  const after = qualifyPublicSite(f.landing);
  assert.deepEqual(after,before);
  assertReviewedDigest(after,before.treeSha256);
  put(f.landing,'workspace/index.html','different synthetic fixture bytes');
  const modified = qualifyPublicSite(f.landing);
  assert.notEqual(modified.treeSha256,before.treeSha256);
  assert.throws(() => assertReviewedDigest(modified,before.treeSha256),/differ from the reviewed/);
});

test('public build rejects unknown files, stale staging output, and extra generated chunks before approval', t => {
  const f = fixture(t);
  for (const path of ['extra.txt','assets/index-Later123.js','proof/unreviewed.png','nested/extra.json']) {
    put(f.landing,path);
    assert.throws(() => qualifySeparatePublicBuilds(f.landing,f.workspace),/public fixture output/);
    rmSync(join(f.landing,path.split('/')[0] === 'nested' ? 'nested' : path),{recursive:true,force:true});
  }
  put(f.workspace,'staging-manifest.json');
  assert.throws(() => qualifySeparatePublicBuilds(f.landing,f.workspace),/public fixture output/);
  unlinkSync(join(f.workspace,'staging-manifest.json'));
  put(f.workspace,'index.html','<meta name="merlin-build" content="workos-staging">');
  assert.throws(() => qualifySeparatePublicBuilds(f.landing,f.workspace),/public fixture output/);
});

test('missing required output or unexpected entries after copying are denied', t => {
  const f = fixture(t);
  unlinkSync(join(f.workspace,'brand/favicon.svg'));
  assert.throws(() => qualifySeparatePublicBuilds(f.landing,f.workspace),/public fixture output/);
  put(f.workspace,'brand/favicon.svg');
  f.combine();
  put(f.landing,'workspace/unknown.json');
  assert.throws(() => qualifyPublicSite(f.landing),/public fixture output/);
});

test('reviewed paths cannot be links to any other file; output entry is rejected without traversing link', t => {
  const f = fixture(t);
  const other = join(f.base,'not-public.txt');
  writeFileSync(other,'dummy non-public fixture');
  const candidate = join(f.workspace,'index.html');
  unlinkSync(candidate);
  symlinkSync(other,candidate);
  assert.throws(() => qualifySeparatePublicBuilds(f.landing,f.workspace),/public fixture output/);
  unlinkSync(candidate);
  linkSync(other,candidate);
  assert.throws(() => qualifySeparatePublicBuilds(f.landing,f.workspace),/public fixture output/);
});


test('explicit per-file and aggregate release size bounds fail closed', t => {
  const f = fixture(t);
  truncateSync(join(f.landing,'assets/index-abcd1234.js'), 4*1024*1024+1);
  assert.throws(() => qualifySeparatePublicBuilds(f.landing,f.workspace),/public fixture output/);
  for (const path of ['assets/index-abcd1234.js','assets/index-WXyz1234.css','assets/merlin-approved-blue-9XyZ1234.webp'])
    truncateSync(join(f.landing,path), 3*1024*1024);
  assert.throws(() => qualifySeparatePublicBuilds(f.landing,f.workspace),/public fixture output/);
});
