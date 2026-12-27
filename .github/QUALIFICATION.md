# Release candidate: qualification and legacy harness boundary

This branch is an isolated candidate, not a deployment. The release-candidate workflow
runs on standard public GitHub-hosted Ubuntu runners with read-only repository
permissions, and reports six independent lanes (root tests, strict builds,
fixture UI, evidence, owner guard, landing/auth). It does not trigger the normal
main-only push workflow. The normal workflow's existing commands/coverage are
retained, and its owner-guard step is also wired to the same reusable installer.

## Protected owner browser
`bash .github/scripts/qualify-owner-chrome.sh` is CI-only, after locked npm install.
It never reuses or modifies the runner's potentially writable Chrome executable.
It checks the active Google Linux public signing fingerprint, isolates package
source/key/list/cache in a root-owned tree, authenticates the official package
through apt, verifies the signed-index archive SHA and extracted executable SHA,
and preserves package modes under root-owned protected ancestors. The actual
Chrome sandbox report must confirm layer one, PID and network namespaces,
seccomp-BPF and TSYNC, and adequate sandboxing, with no disabling flags. Only then
are the exact protected executable path variables exported to the unchanged
owner-design browser test. Any failed check remains a failed job; there is no
permission rewriting, policy relaxation, untrusted-package fallback or skipped
guard.

## Legacy harnesses not invoked in the release-candidate workflow

These older existing browser commands explicitly pass a sandbox-disabling flag
in their harnesses. They remain intact in the repository and its original
quality workflow, but were **not run or counted as new sandboxed evidence** in
this candidate. Their migration requires a separate reviewed compatibility
change rather than pretending a pass here.

- `npm run test:browser --workspace @merlin/web` (production local fixture)
- `npm run test:browser:core`
- `npm run test:browser:managed`
- `npm run test:browser:preview`
- `npm run test:browser:voice`
- `npm run test:browser:visual`
- `npm run test:browser:voice-ui`
- `npm run test:browser:preview-client`
- `npm run test:browser:preview-canvas`
- `npm run test:browser:subpath`
- `npm run test:browser:stream`
- `npm run test:browser:reply`
- `npm run test:browser:reply-core`

The source-specific fixture call and Christmas tests, actual local owner reply
UI, independent intent/evidence/intelligence, brand/presence, protected owner
structured design, landing/site/power, and synthetic HTTPS staging auth harnesses
are invoked in the release-candidate workflow with the browser sandbox enabled.
A recording harness remains available for local compiled fixture capture; its
ad-hoc recording workflow has been removed from the release candidate.
