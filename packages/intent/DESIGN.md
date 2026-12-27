# Intent compiler design

## Boundary

Merlin needs to preserve a correction after the conversation moves on. The compiler will take a v0 project, surface, object selection, system observation, user correction, and the project's active constraints. It will produce one of three outcomes.

- A proposed v0 requirement containing a versioned, data-only replay plan, explicit change and regression checks, and any human review criteria.
- A question with concrete, evidence-bound choices for the person. No implicit first choice.
- A rejection with a reason, for example stale evidence or incompatible constraints.

Use the same object/property checks for a rendered layout and the outcome of an action trace. Record stable identities and exact revisions at capture. On replay, pin a candidate separately and rebind action requests to its current revisions. A trusted adapter owns deterministic setup and actual execution in an isolated environment. Never execute text from a correction, assume a missing value passed, or use the worker's claim of success as evidence. Separate the owner's approval of a requirement from their later judgment of a particular aesthetic result.

## Pre-implementation validation cases

The original, synthetic scenarios in `test/fixtures` reserve the following outcomes for black-box replay. They have no model, network, or production data dependency.

| Scenario | Correction | Baseline | Accepted change | Deliberate regression |
| --- | --- | --- | --- | --- |
| Tide chart callout | Move it up by 13px and keep the width | y=47, width=138 | y=34, width=138 | y=34, width=136 |
| Locker reservations | Return 409 instead of 500 and keep remaining unchanged | Duplicate reservation gives 500 with 4 slots left | 409 with 4 left | 409 with 2 left |

Exercise each baseline and mutant, reordered and incomplete action traces, stale observations and decisions, a conflicting approved constraint, ambiguous dimensions, and mixed measurable and human judgments. Expect the same serialized plan and evidence links for the same input. The interpreter must work from the persisted requirement without the original conversation.

## Timeboxed source review

Read only, pinned to the revisions linked below. These are design influences. No third-party implementation, fixtures, assets, or model outputs were imported.

- Freefall's [input monitor](https://github.com/walidboulanouar/freefall/blob/58036f2a533be71d8ed27b0179b8b2abb2c1945e/src/freefall/act/interrupt.py) distinguishes human input from injected activity. Its [evaluation notes](https://github.com/walidboulanouar/freefall/blob/58036f2a533be71d8ed27b0179b8b2abb2c1945e/README.md) check the resulting application state. Use explicit user provenance, stop on interrupted work and check observed postconditions. [MIT](https://github.com/walidboulanouar/freefall/blob/58036f2a533be71d8ed27b0179b8b2abb2c1945e/LICENSE).
- Nimbalyst's [feedback protocol](https://github.com/nimbalyst/nimbalyst/blob/34f8263e8bc4d97892118651b289250c64e7815a/packages/collab-protocol/src/feedbackRequest.ts) associates artifacts with individual choices and separates asks from responses. Bind each alternative to observed objects and require a fresh user answer. [MIT](https://github.com/nimbalyst/nimbalyst/blob/34f8263e8bc4d97892118651b289250c64e7815a/LICENSE).
- Glimpse's [annotations](https://github.com/YushengAuggie/glimpse/blob/9f6cb9207adb41150df8e8b93b96f0c4df889839/canvas/glimpse-annotate.js) keep selection context and surface unresolved anchors. Preserve object identity and reject a detached selection rather than guessing from a nearby label. [MIT](https://github.com/YushengAuggie/glimpse/blob/9f6cb9207adb41150df8e8b93b96f0c4df889839/LICENSE).
- MCP Apps' [app interface](https://github.com/modelcontextprotocol/ext-apps/blob/28501ce9f6db6f3adf170915ebdbb2dac6915da3/src/app.ts) separates context updates, tool calls, results, and cancellation. Keep shared snapshots, registered actions, and execution outcomes distinct. Its [license notice](https://github.com/modelcontextprotocol/ext-apps/blob/28501ce9f6db6f3adf170915ebdbb2dac6915da3/LICENSE) covers new code and specification contributions under Apache-2.0, unconverted contributions under MIT, and new non-specification documentation under CC BY 4.0.
