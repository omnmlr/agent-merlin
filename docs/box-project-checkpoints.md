# Owner-directed Box project checkpoints

The authenticated workspace menu offers **Box checkpoints** only when the
owner's actual Core exposes a live configured Box sponsor. The separate local
fixture is explicitly labelled **Checkpoint rehearsal**.

1. Prepare the current project's inert JSON checkpoint. The exact preview
   includes title/revision, registered surface identities, pinned artifact
   hashes and approved requirement directions. It does not copy app files,
   raw activity, voice recordings or provider/session credentials.
2. Review the full exact bytes. Approve the file. Core checks the preview
   hash and source revision again, then retains an immutable private copy.
3. Explicitly select **Save to Box**. The existing Box sponsor host dispatches
   only the approved bytes, through its configured non-root folder and
   operator policy/budget. Existing request and immutable-resource fences
   prevent repeated side effects. An uncertain archive is never retried.
4. Recover and verify. The browser independently recomputes SHA-256 after
   the existing adapter's metadata and byte verification. A verified JSON
   file is downloaded as data, not executed, and does not mutate/roll back
   the active project. Checkpoints and receipts survive a Core restart.

The actual Core endpoints are `GET /api/projects/:id/sponsors/artifacts/checkpoints`
and `POST` to its `prepare`, `approve`, `archive`, and `retrieve` children.
The owner is reauthorized, not inferred from the browser. HTTP callers cannot
supply arbitrary content, provider URLs, file IDs or a destination folder.
Preparations and approvals do not invoke Box. The archive/retrieve routes
use the existing immutable archive workflow with its standard operator
allowlist, durable budget, exact owner and tenant scope. Approval records
are kept in the private sponsor DB, not exposed in public events.
The list contains no provider IDs, credential material or file contents.

## Qualification

The standalone sponsor host tests exercise actual authenticated HTTP, durable
Core restart, explicit approval, checked bytes/receipt, uncertain fencing,
viewer denial, tampered readback and no alternate write. Use:

```sh
npm run build --workspace @merlin/evidence-runtime
node --experimental-strip-types --test apps/server/test/sponsor-host.test.ts
npm run build --workspace @merlin/web
CHROMIUM_PATH=/path/to/qualified/chrome node --experimental-strip-types apps/web/tests/box-checkpoint-browser.mjs
```

The browser test must use sandbox-enabled Chromium. All provider responses in
these tests are injected synthetic responses, not a real Box account.
Native Box needs the separately reviewed Sprite and **exact non-root dedicated
folder**, an operator-authorized live sponsor configuration, current eligible
owner identity, explicit safe cost ceiling, and a successful real archive and
recovery on that Sprite. Do not enumerate unrelated Box files or grant broader
permissions. A dashboard OAuth connection alone does not establish data-plane
qualification, a real app deployment or the award.

For the independently approved native adapter test, the dedicated Sprite's
operator can run `infra/sprites/qualify-box.mjs` in two separate invocations:
`archive` and `recover`. It requires an existing reviewed non-root folder
named `Merlin-qualification-<unique suffix>`, exact folder ID, an owner-only
state directory outside the checkout, matching environment settings
`MERLIN_BOX_FOLDER_ID`, `MERLIN_BOX_FOLDER_NAME`,
`MERLIN_BOX_QUALIFICATION_STATE_DIR` and explicit
`MERLIN_BOX_QUALIFY_CONFIRMED=1`. The script uses only the native connector
inside the Sprite, writes one fixed non-sensitive JSON blob, persists a
private once-only admission and pin, then recovers byte-identical content
in a separate process. It does not enumerate Box, create folders, request
keys or print provider identities. An uncertain write is held for manual
reconciliation and must not be retried. Successful script output is native
adapter evidence, separately from the authenticated application UI test.

If no dedicated folder exists, a separate operator-approved `create-folder`
phase can create exactly one uniquely named empty folder. Do not provide a
folder ID for creation. In addition to the settings above, require
`MERLIN_BOX_CREATE_FOLDER_CONFIRMED=1`; no root listing is performed. The
private once-only folder receipt is read by the later archive/recover phases
when no folder ID is supplied. A failed or uncertain POST prevents repeating
creation, including after restarts.

For the stronger native application HTTP qualification, use
`qualify-box-app.mjs` **instead of** the direct adapter archive/recover script
after the dedicated folder has been verified. It additionally requires
`MERLIN_BOX_APP_TEST_CONFIRMED=1`. The runner starts a temporary real Core
HTTP server bound to loopback only, with an ephemeral synthetic external
operator-test identity scoped to a new synthetic project and private
database. Its fixed operator policy permits one logical native archive and
one native recovery, in two process invocations, using the actual checkpoint
prepare/approve/archive/retrieve routes and durable records. It checks
unauthenticated denial, exact archive receipt after restart and matching
readback bytes. The same once-only journal prevents running both direct and
HTTP qualification uploads. This demonstrates the actual app data plane,
not a WorkOS login, user production identity or public deployment.
