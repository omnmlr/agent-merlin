// Local release inventory for the explicitly browser-local public fixture.
// Not a secrets scanner, runtime security proof, signature or deployment.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixed = {
  landing: [
    'index.html', 'fonts/Geist-OFL.txt', 'fonts/GeistMono-Variable.woff2',
    'fonts/GeistSans-Variable.woff2', 'proof/workspace-direction-desktop.png',
    'proof/workspace-direction-mobile.png', 'proof/workspace-ready-desktop.png',
    'proof/workspace-ready-mobile.png'
  ],
  workspace: [
    'index.html', 'brand/favicon.svg', 'brand/symbols.svg',
    'fonts/Geist-Variable.woff2', 'fonts/GeistMono-Variable.woff2',
    'fonts/InstrumentSans-Variable.woff2', 'fonts/InstrumentSerif-Italic.woff2',
    'fonts/InstrumentSerif-Regular.woff2', 'fonts/OFL-notices.json'
  ]
};
const directories = { landing: ['assets', 'fonts', 'proof'], workspace: ['assets', 'brand', 'fonts'] };
const generated = [
  /^assets\/index-[A-Za-z0-9_-]{8,24}\.js$/,
  /^assets\/index-[A-Za-z0-9_-]{8,24}\.css$/,
  /^assets\/merlin-approved-blue-[A-Za-z0-9_-]{8,24}\.webp$/
];
// Current reviewed public output is under 3.1 MB. Raising these bounds or
// adding a new public asset (including the final demo video) requires review.
const maxFileBytes = 4 * 1024 * 1024;
const maxSiteBytes = 8 * 1024 * 1024;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function reject() {
  // Never include the name/content of an unexpected entry in diagnostics.
  throw new Error('Unexpected or incomplete public fixture output; do not publish.');
}

function collect(root, kind, combined = false) {
  if (!fixed[kind] || !existsSync(root) || !lstatSync(root).isDirectory()) reject();
  const seenFixed = new Set(), counts = generated.map(() => 0), entries = [];
  function walk(dir, prefix = '') {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), rel = prefix ? prefix + '/' + name : name;
      const st = lstatSync(path);
      if (st.isDirectory()) {
        if (combined && kind === 'landing' && rel === 'workspace') continue;
        if (!directories[kind].includes(rel)) reject();
        walk(path, rel);
        continue;
      }
      // A symlink, hardlink, device or arbitrary file is never a release input.
      if (!st.isFile() || st.nlink !== 1 || st.size < 1 || st.size > maxFileBytes) reject();
      if (fixed[kind].includes(rel)) seenFixed.add(rel);
      else {
        const slot = generated.findIndex(pattern => pattern.test(rel));
        if (slot < 0 || ++counts[slot] !== 1) reject();
      }
      entries.push({ path: rel, absolute: path, byteLength: st.size });
    }
  }
  walk(root);
  if (seenFixed.size !== fixed[kind].length || counts.some(n => n !== 1)) reject();
  return entries;
}

function digest(entries) {
  const sorted = entries.slice().sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  let bytes = 0;
  const files = sorted.map(({path, absolute, byteLength}) => {
    bytes += byteLength;
    if (bytes > maxSiteBytes) reject();
    const data = readFileSync(absolute);
    if (data.length !== byteLength) reject();
    // The dedicated staging mode exports this explicit marker, which must
    // never appear in a public index. Behavioral sandbox tests still prove
    // the local-only runtime; an inventory alone cannot establish it.
    if (path.endsWith('index.html') && data.toString('utf8').includes('name="merlin-build" content="workos-staging"')) reject();
    return {path, byteLength, sha256: sha(data)};
  });
  const manifest = {version: 1, mode: 'browser-local-public-fixture', files};
  return {...manifest, byteLength: bytes, treeSha256: sha(JSON.stringify(manifest))};
}

export function qualifySeparatePublicBuilds(landingRoot, workspaceRoot) {
  // Validate all names/types before reading bytes or copying the workspace.
  const entries = collect(landingRoot, 'landing').concat(
    collect(workspaceRoot, 'workspace').map(entry => ({...entry, path: 'workspace/' + entry.path}))
  );
  return digest(entries);
}

export function qualifyPublicSite(root) {
  const entries = collect(root, 'landing', true).concat(
    collect(join(root, 'workspace'), 'workspace').map(entry => ({...entry, path: 'workspace/' + entry.path}))
  );
  return digest(entries);
}

export function assertReviewedDigest(result, expected) {
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected) || result.treeSha256 !== expected)
    throw new Error('Public fixture bytes differ from the reviewed inventory; do not publish.');
}

// Standalone read-only preflight: fixed public output only, no arbitrary
// source directory, credentials, network, provider or deployment operation.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 0 && (args.length !== 2 || args[0] !== '--verify-sha256')) reject();
    const result = qualifyPublicSite(fileURLToPath(new URL('../dist/', import.meta.url)));
    if (args.length) assertReviewedDigest(result, args[1]);
    console.log(JSON.stringify(result, null, 2));
  } catch {
    // Filesystem errors can contain arbitrary paths; never echo them here.
    console.error('Public fixture release inventory rejected. Rebuild and review locally before publishing.');
    process.exitCode = 1;
  }
}
