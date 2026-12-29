#!/usr/bin/env node
/** Package reviewed committed source, not a working tree. No network/deployment. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, relative, resolve } from 'node:path';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
function privateOwnedDirectory(path) {
  const resolved = resolve(path), stat = lstatSync(resolved);
  if (resolved !== path || realpathSync(path) !== path || !stat.isDirectory() || stat.isSymbolicLink() ||
      (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) throw Error('A canonical owner-private release destination is required.');
  const a = relative(root, resolved), b = relative(resolved, root);
  if (!a.startsWith('..' + '/') || !b.startsWith('..' + '/')) throw Error('Keep the release archive and evidence outside the source tree.');
  return resolved;
}
function checkEntries(commit) {
  const entries = git('ls-tree','-rz','--full-tree',commit).toString('utf8').split('\0').filter(Boolean);
  if (!entries.length) throw Error('No committed source entries.');
  for (const entry of entries) {
    const parsed = /^(100644|100755) blob [0-9a-f]{40}\t([^\x00-\x1f\x7f]+)$/.exec(entry);
    if (!parsed) throw Error('Archive includes an unsupported Git object or path.');
    const path = parsed[2], pieces = path.split('/');
    if (isAbsolute(path) || path.includes('\\') || pieces.some(part=>!part||part==='.'||part==='..'||part==='.git'||part==='.local'||part==='.merlin'||part==='node_modules'||part==='recordings'||part==='artifacts') ||
        /(^|\/)\.env(?:\.|$)/i.test(path) || /\.(?:sqlite(?:-(?:wal|shm))?|db|pem|pfx|p12|key|log)$/i.test(path) ||
        /(?:^|\/)(?:owner-token|credentials\.json|private-state)(?:\/|$)/i.test(path)) throw Error('Archive includes a private or generated-state path; review the source pin.');
  }
  return entries.length;
}
try {
  const [commit, destination, ...extra] = process.argv.slice(2);
  if (extra.length || !/^[0-9a-f]{40}$/.test(commit || '') || !destination || !isAbsolute(destination)) throw Error('Usage: prepare-private-release.mjs FULL_COMMIT_SHA /ABSOLUTE/PRIVATE/DESTINATION');
  const output = privateOwnedDirectory(destination);
  if (git('rev-parse','--verify',`${commit}^{commit}`).toString().trim() !== commit) throw Error('An exact commit object is required.');
  const sourceTree = git('rev-parse',`${commit}^{tree}`).toString().trim();
  const trackedRegularFiles = checkEntries(commit);
  const archive = git('archive','--format=tar.gz',commit);
  const manifest = { version:1, sourceCommit:commit, sourceTree, sourceArchiveBytes:archive.length, sourceArchiveSha256:sha256(archive), trackedRegularFiles,
    qualification:{build:false, integration:false, browser:false, deployment:false, liveProviders:0}, note:'Packaging alone is not source review, test success or authorization to deploy.' };
  // Never overwrite a previous release or manifest. If writing either fails,
  // leave the partial candidate visible and use a fresh operator directory.
  writeFileSync(join(output,`merlin-${commit}.tar.gz`),archive,{flag:'wx',mode:0o600});
  writeFileSync(join(output,`merlin-${commit}.manifest.json`),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify(manifest));
} catch (error) {
  // Git errors and filesystem paths may be sensitive; do not print raw stderr.
  // A caller should independently inspect the supplied local private directory.
  console.error('Private release packaging refused or failed. Review exact source pin, private destination and archive inventory.');
  process.exitCode = 1;
}
