# Connect Codex to Merlin: current options

There are three distinct capabilities:

| Capability | Current support |
| --- | --- |
| Talk about a user-selected existing local task | Explicit local read-only context exporter below. The user reviews and pastes the snapshot into a private Merlin Model conversation; not a live connection. |
| Run and manage a new Codex task inside Merlin | A genuine app-server adapter and tested owner-scoped lifecycle already exist. Live inference needs a separately qualified, isolated provider-enabled worker and explicit user usage authorization; the public fixture is not a live agent. |
| Sign into Codex and see all existing ChatGPT/Astra cloud conversations automatically | Not supported. Neither account sign-in nor an API key grants access to existing ChatGPT conversation history. Do not copy cookies, tokens or Codex session files to achieve this. |

## Local context handoff

On **your own** computer where the official Codex CLI is installed and the
intended ChatGPT account is already signed in, run this from a trusted Merlin
checkout (Node 22+). Specify the exact absolute path of the project you want to
review. Use the official Codex account sign-in on that device if needed.

```sh
node --experimental-strip-types scripts/local-codex-context.ts --project "/absolute/path/to/project" --confirm-project
```

On Windows use an absolute project path such as `"C:\Users\You\project"`.
If the trusted native `codex.exe` is not on PATH, pass its verified absolute
path using `--codex-bin`. The helper does not invoke shell wrappers.
The helper checks the installed app-server schema before reading anything,
then asks it for recent nonarchived local threads in the selected exact
working directory and current ChatGPT account. It does not print account
identity, other project data, paths, command output or raw thread files. It
never starts or resumes an inference turn. It lists at most 25 recent threads;
older threads outside that window are not acquired.

Choose one exact listed ID, and request a bounded metadata snapshot:

```sh
node --experimental-strip-types scripts/local-codex-context.ts --project "/absolute/path/to/project" --confirm-project --thread "<listed-id>" --confirm-thread
```

If you want the recent visible text included, explicitly add
`--include-visible-text`. This uses paginated official turn summaries, keeps
only ordinary user text and marked final assistant replies, excludes private
reasoning and tool output, and caps the snapshot below the usual Merlin prompt
allowance. The summary may omit text that the local app-server does not return.
Basic token-like redaction is applied, but it is **not** a comprehensive secret
scanner. Review the terminal output, remove anything sensitive, then copy the
material you actually want Merlin to see into your own private conversation,
with the question you want answered. No automatic upload or inference occurs.

The helper uses the exact installed local stdio app-server; its runtime status
describes that process's view of local state and may show notLoaded. It does
not subscribe to or steer a conversation in another running process. It does
not reach a cloud task such as an existing Astra web thread on another host.
A later live same-runtime bridge would require explicit local owner pairing
and separate reviewed turn control. Do not expose raw app-server ports or
credentials to the public web.

## Live, managed Codex (separate from context export)

The existing Merlin agent adapter uses the official [Codex app-server
protocol](https://learn.chatgpt.com/docs/app-server) to start, resume, steer
and interrupt its **own** project-bound sessions. See
[managed agent adapters](../packages/agent-adapters/README.md) and
[operator qualification](../packages/intelligence/NATIVE-OPERATOR.md).
The managed worker must run on the same dedicated authorized runtime and
workspace that owns the Codex session; it requires verified account/model
entitlement, isolation, a real usage cap and explicit authority. The current
standalone hosted judge demo does not enable this automatically. The existing
read-only preview selection path and BYOK conversation remain separate.

OpenAI also provides an official [Sign in with ChatGPT for open-source locally
hosted apps](https://developers.openai.com/siwc/token-sharing-open-source).
With the user's explicit OAuth consent and eligibility, a local app can use
their ChatGPT plan for eligible inference. The [Codex app-server
integration](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server)
describes how a locally hosted app can drive its own Codex threads with that
grant. This is not an existing-conversation import permission, and it consumes
the user's actual shared allowance; no separate usage pool is created. Users
can manage/revoke app usage in ChatGPT Settings. Remotely hosted or paid
applications must follow OpenAI's separate interest/partner process rather
than assuming the local OSS flow applies. Merlin does not yet implement that
OAuth flow; this context helper must not be used as a workaround.

For an explicitly approved dedicated Sprite, [Fly's documented Codex connector](https://fly.io/sprites/ecosystem/#use-sprites-with-codex)
is another possible managed-worker path if available on the organization.
Authorize it through Fly's own account flow, restrict access to the exact
Sprite, and use the connector's official API Usage instructions. It uses the
same ChatGPT plan limits and keeps credentials off the Sprite. Merlin's
current native operator launch requires independently verified API-key-backed
entitlement, so plan-backed connector support still needs its own explicit
qualification and authorization; do not relabel it as an API key. No user
credential should be copied from a personal machine or posted to Merlin.

## Verification

The context reader tests use an injected, deterministic local-app-server
transport. No actual private user history, credentials or model inference is
accessed by the test suite. The helper is intentionally read-only.
