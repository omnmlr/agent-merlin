#!/usr/bin/env bash
# CI-only official Chrome qualification for guarded owner browser evidence.
# Run after locked npm ci on an ephemeral standard GitHub-hosted Linux runner.
# No external service credentials, package trust globals, browser chmod or policy changes.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_OS:-}" = Linux
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ ]]
[[ "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]]
test -n "${GITHUB_ENV:-}"
test -n "${RUNNER_TEMP:-}"
test "$(stat -Lc '%u:%a' /)" = '0:755'
# Diagnose runner image's installed browser without executing or trusting it.
if test -e /opt/google/chrome/chrome; then
  namei -l /opt/google/chrome/chrome
  stat -Lc 'runner browser type=%F mode=%a uid=%u gid=%g' /opt/google/chrome/chrome
fi

trust() {
  node --input-type=module <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
const requested=process.env.CHROMIUM_PATH;
const real=fs.realpathSync(requested), file=fs.lstatSync(real);
const guard=file.isFile()&&(file.mode&0o111)!==0&&(file.mode&0o022)===0;
let protectedPath=true;
for(const candidate of new Set([requested,real])){
  for(let parent=path.dirname(candidate);;parent=path.dirname(parent)){
    const st=fs.lstatSync(parent);
    console.log(parent, 'uid='+st.uid, 'mode='+((st.mode&0o7777).toString(8)));
    if(!st.isDirectory()||st.uid!==0||(st.mode&0o022)!==0)protectedPath=false;
    if(parent==='/')break;
  }
}
console.log(JSON.stringify({requested,real,regular:file.isFile(),uid:file.uid,mode:(file.mode&0o7777).toString(8),guard,protectedPath}));
process.exit(guard&&file.uid===0&&protectedPath?0:1);
NODE
}

# Signed, official Google Linux repository, scoped to one source.
# Public primary fingerprint: https://www.google.com/linuxrepositories/
# No unsigned packages, trusted=yes, permission rewriting or copied executable.
scratch=$(mktemp -d "$RUNNER_TEMP/google-stock-XXXXXX")
mkdir -m 0700 "$scratch/gpg"
curl --fail --silent --show-error --proto '=https' https://dl.google.com/linux/linux_signing_key.pub -o "$scratch/google.pub"
gpg --homedir "$scratch/gpg" --batch --import "$scratch/google.pub"
fingerprint=EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796
gpg --homedir "$scratch/gpg" --batch --with-colons --fingerprint "$fingerprint" | grep -Fx "fpr:::::::::$fingerprint:"
gpg --homedir "$scratch/gpg" --batch --export "$fingerprint" > "$scratch/google.gpg"
test -s "$scratch/google.gpg"
stock="/merlin-google-stock-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
test ! -e "$stock"
sudo install -d -o root -g root -m 0755 "$stock" "$stock/archives" "$stock/extracted" "$stock/lists"
sudo install -d -o _apt -g root -m 0700 "$stock/archives/partial" "$stock/lists/partial"
sudo install -o root -g root -m 0644 "$scratch/google.gpg" "$stock/google.gpg"
printf '%s\n' "deb [arch=amd64 signed-by=$stock/google.gpg] https://dl.google.com/linux/chrome/deb/ stable main" > "$scratch/google.list"
sudo install -o root -g root -m 0644 "$scratch/google.list" "$stock/google.list"
opts=(-o Dir::Etc::sourcelist="$stock/google.list" -o Dir::State::lists="$stock/lists" -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0 -o Acquire::AllowInsecureRepositories=false -o Acquire::AllowDowngradeToInsecureRepositories=false -o APT::Get::AllowUnauthenticated=false)
sudo apt-get "${opts[@]}" update
apt-cache "${opts[@]}" policy google-chrome-stable
version=$(apt-cache "${opts[@]}" madison google-chrome-stable | awk -F'|' '$3 ~ /https:\/\/dl\.google\.com\/linux\/chrome\/deb/ {gsub(/^[ \t]+|[ \t]+$/, "", $2); print $2; exit}')
test -n "$version"
echo "Installing official signed Google Chrome package $version"
# The runner's /opt ancestor chain was measured as 0777, so use a fresh
# genuinely protected root-owned tree directly under trusted /.
# Download through signed apt into root-controlled archive storage.
sudo apt-get "${opts[@]}" -o Dir::Cache::archives="$stock/archives" install --download-only --no-install-recommends --reinstall -y "google-chrome-stable=$version"
archive="$stock/archives/google-chrome-stable_${version}_amd64.deb"
test -f "$archive"
expected=$(apt-cache "${opts[@]}" show "google-chrome-stable=$version" | awk '/^SHA256: / {print $2; exit}')
test "${#expected}" -eq 64
printf 'Official signed package SHA256: %s\n' "$expected"
printf '%s  %s\n' "$expected" "$archive" | sha256sum --check -
test "$(dpkg-deb -f "$archive" Package)" = google-chrome-stable
test "$(dpkg-deb -f "$archive" Version)" = "$version"
# Root extracts the authentic package directly, not a copied runner binary.
# Preserve package modes, no chmod or sandbox policy modifications.
sudo bash -c 'set -euo pipefail; /usr/bin/dpkg-deb --fsys-tarfile "$1" | /usr/bin/tar -x --same-owner --same-permissions --numeric-owner --no-overwrite-dir -f - -C "$2"' merlin-extract "$archive" "$stock/extracted"
export CHROMIUM_PATH="$stock/extracted/opt/google/chrome/chrome"
member=$(dpkg-deb --fsys-tarfile "$archive" | tar -tf - | awk '$0=="./opt/google/chrome/chrome"||$0=="opt/google/chrome/chrome" {print}')
test -n "$member"
binary_hash=$(dpkg-deb --fsys-tarfile "$archive" | tar -xOf - "$member" | sha256sum | awk '{print $1}')
printf 'Official executable SHA256: %s\n' "$binary_hash"
printf '%s  %s\n' "$binary_hash" "$CHROMIUM_PATH" | sha256sum --check -
namei -l "$CHROMIUM_PATH"
stat -Lc 'stock extraction type=%F mode=%a owner=%U:%G uid=%u gid=%g inode=%i' "$CHROMIUM_PATH"
trust

test -x "$CHROMIUM_PATH"
"$CHROMIUM_PATH" --version
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,chromiumSandbox:true,args:['--enable-automation','--disable-background-networking'],timeout:15000});
try {
  const session=await browser.newBrowserCDPSession(),{arguments:argv}=await session.send('Browser.getBrowserCommandLine');
  assert.deepEqual(argv.filter(a=>/^--(?:no-sandbox|disable-setuid-sandbox|disable-namespace-sandbox|disable-seccomp-filter-sandbox)(?:=|$)/.test(a)),[]);
  const page=await browser.newPage({offline:true});await page.setContent('<button>Sandbox fixture</button>');
  assert.equal(await page.getByRole('button').textContent(),'Sandbox fixture');
  const sandbox=await browser.newPage();
  await sandbox.goto('chrome://sandbox/');
  const report=await sandbox.locator('body').innerText();
  console.log('Actual Chrome sandbox diagnostics:\n'+report);
  assert.match(report,/^Layer 1 Sandbox\s+(?:SUID|Namespace)$/im);
  assert.match(report,/^PID namespaces\s+Yes$/im);
  assert.match(report,/^Network namespaces\s+Yes$/im);
  assert.match(report,/^Seccomp-BPF sandbox\s+Yes$/im);
  assert.match(report,/^Seccomp-BPF sandbox supports TSYNC\s+Yes$/im);
  assert.match(report,/adequately sandboxed/i);
  console.log('Official executable launched with required namespace and seccomp sandbox, no weakening flags.');
} finally {await browser.close();}
NODE
echo "CHROMIUM_PATH=$CHROMIUM_PATH" >> "$GITHUB_ENV"
echo "MERLIN_OWNER_DESIGN_TEST_CHROMIUM=$CHROMIUM_PATH" >> "$GITHUB_ENV"
