# Unmerged evidence UI checkpoint — release blocked

This lane is a candidate only. It must not be merged or released as verified.
The authenticated local synthetic Core successfully published a fixture, returned its
registered capabilities, and captured the selected object in isolated Chromium (HTTP
201). The browser correctly failed closed when validating the actual private evidence
source shape: the source stores `htmlSha256` separately from the durable lineage,
whereas this UI parser currently requires it inside the lineage as well. An attempted
parser schema correction has been held for independent integrity review. No required
checks have been relaxed. The rest of the E2E test is therefore not verified.

To reproduce only against the registered synthetic local host (not a live provider):

```
npm run build -w @merlin/web
CHROMIUM_PATH=/path/to/local/chromium npm run test:browser:intent-evidence-ui -w @merlin/web
```

The runner builds the evidence runtime prerequisite before starting Core. The known
failure is the capture stage. No credential, remote model, or deployed resource is
used. Keep this branch separate from the pending visual redesign.
