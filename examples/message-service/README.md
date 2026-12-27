# Studio reservation message service — synthetic fixture

A deliberately small **actual backend** with no existing GUI. Merlin can create
an interactive surface around it, send synthetic commands to the service,
inspect actual state, and compare that behavior against a separately specified
contract. It is not WhatsApp, Oracle, production software, a real reservation
system or a live agent run. No external API, authentication credentials,
network egress, or customer data are needed.

## Run independently

Node 22+ (native type stripping; Node >=22.18 recommended), no dependencies:

```sh
cd examples/message-service
npm test              # fixture harness tests, not a claim the known defect is fixed
npm run inspect       # prints the actual/expected evidence
npm run regression    # assertion run; expected to exit 1 on the original baseline
npm start             # local loopback HTTP, default port 4201
```

In HTTP mode:

```sh
curl http://127.0.0.1:4201/health
curl http://127.0.0.1:4201/surface
curl -X POST http://127.0.0.1:4201/actions -H 'Content-Type: application/json' \
  -d '{"actionId":"fixture.send-message","expectedRevision":0,"input":{"message":"RESERVE CAMERA"}}'
curl -X POST http://127.0.0.1:4201/actions -H 'Content-Type: application/json' \
  -d '{"actionId":"fixture.send-message","expectedRevision":1,"input":{"message":"CANCEL"}}'
curl -X POST http://127.0.0.1:4201/actions -H 'Content-Type: application/json' \
  -d '{"actionId":"fixture.send-message","expectedRevision":2,"input":{"message":"STATUS"}}'
curl http://127.0.0.1:4201/regression
```

Use the latest `surface.revision` for each write; competing stale writes return
409. This standalone server uses in-memory state (not persisted); integrated
Core supplies authorization and durable lifecycle. Never expose this loopback
fixture service publicly.

## Interactive contract

`makeMessageSurface(projectId, surfaceId = 'message-service')` returns a surface
matching the v0 contract. It has kind `simulator`, state mode
`synthetic_fixture`, and these actions:

| Action | Input | Effect |
|---|---|---|
| `fixture.send-message` | `{message: string}` | Calls actual handler and separately computes expected outcome; appends observation |
| `fixture.reset` | `{}` | Resets both session states and observations |
| `fixture.run-regression` | `{}` | Runs independently declared scenarios on fresh actual backends |

`executeMessageAction(surface, actionId, input)` returns
`{surface, observation?, regression?}` without mutating its arguments,
performing I/O, or incrementing revision. The trusted Core owns role checks,
idempotency, optimistic revision validation and persistence. Never dispatch an
unregistered action. The state fields `actualReservation` and
`expectedReservation` are deliberately separate, so a success message cannot
alone establish correct state. Each `turns[]` row carries
`id,input,actual,expected,pass,mismatches`; `report` carries actual regression
outputs if requested. It is suitable for a trusted, local-only simulator view.
A generated UI should display the fixture label and not display an animated
fake agent run.

## Known open bug: cancellation reports success but does not release

Start fresh, then send RESERVE CAMERA → CANCEL → STATUS → RESERVE LIGHTING.

Expected after CANCEL: reservation null, STATUS reports no equipment reserved,
and lighting can be reserved. Actual baseline: CANCEL's success reply appears,
but it retains camera. STATUS and the new reservation fail the specified
outcomes. The reference expectations live in `src/reference.ts`; actual code
lives in `src/message-service.ts`.

This defect is intentionally present in the baseline. A real agent should review
the code and correct the actual state transition, not edit the reference tests,
skip the assertion suite or display a hardcoded successful outcome. Before a
real correction, expected regression report: 4/5 passing scenarios. Once actual
service clears its reservation appropriately, rerun the contract and verify all
five check groups, including existing exclusivity/unknown commands. The harness
tests do *not* require the bug to remain: they verify that comparisons are
faithful to actual execution, so the harness can pass both before and after a
valid correction.

No feedback compiler or model invocation is shipped here. A test result proves
only the behavior of this synthetic service under the supplied scenarios.
