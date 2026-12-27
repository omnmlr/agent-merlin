# @merlin/protocol

The shared, dependency-free runtime boundary for Agent Merlin's v0 data model.
It has no provider credentials, browser access, storage, side effects or inference.

## Package interface

Use named imports from the workspace package, for example:

    import { parseSurface, validateActionRequest, ProtocolError } from '@merlin/protocol';

    const surface = parseSurface(currentSurface);
    const { request, action } = validateActionRequest(surface, incomingRequest);

Types: Project, Surface, ActionDescriptor, ArtifactRef, Selection, Event,
ActionRequest, Requirement, JsonRecord, JsonValue, SurfaceKind, EventSource,
RequirementStatus. The parse functions are parseProject, parseSurface,
parseActionDescriptor, parseArtifactRef, parseSelection, parseEvent,
parseActionRequest and parseRequirement. Each accepts unknown input, checks
all required/allowed keys, validates nested data, and returns a fresh typed
copy. An extended field is rejected unless a later version explicitly adds it.

Error handling: ProtocolError has a machine-readable code and a structured
path. safeParse(parser, value) returns a success/data or failure/error
discriminated union. Unexpected programmer exceptions remain exceptions.
Messages do not include rejected raw values. Field paths should still be
treated as untrusted display data.

## Operational helpers

- parseId, parseRevision, nextRevision: stable ASCII identifiers and nonnegative
  safe integers; guard overflow.
- parseJson, parseJsonRecord: bounded plain JSON data. Copies the input without
  invoking its getters; rejects cycles, symbols, array holes/custom properties,
  non-finite numbers, non-data properties, and prototype-pollution keys.
- assertActionRevision and assertSelectionRevision: require same project,
  same surface, same observed revision.
- validateActionRequest(surface, request): validates both untrusted inputs,
  checks scope/revision, finds only a registered action, validates input against
  that descriptor's bounded schema, and returns {request, action}.
- parseActionSchema and validateActionInput(schema, input): bounded JSON Schema
  subset. Supports type (including unions), properties, required,
  additionalProperties (boolean/object), items, const, enum, string lengths,
  numeric inclusive/exclusive limits, array length and uniqueness, object
  property counts, allOf/anyOf/oneOf/not, title/description/$schema/default/examples.
  All schemas are objects; unknown keywords, regex/pattern (ReDoS risk),
  references (external dereference risk) and boolean schemas are rejected
  rather than dropped silently. Schema branch count, nesting, payload and
  evaluation steps are limited. Standard additionalProperties defaults to true;
  mutating actions should declare additionalProperties:false and explicitly
  name permissible inputs.
- parseEventStream(events, projectId?, after?): validates a bounded replay page,
  same project, distinct event IDs, present and increasing server sequence.
  Providing after requires a contiguous page starting at after+1.

## Safety boundary

These helpers validate syntax and consistency; they do **not** grant access.
Authenticate and authorize the actor/project on the server, use server-assigned
event identity/source/timestamp/sequence for external ingress, and compare
expectedRevision atomically with the database write (optimistic locking).
Only registered actions with independently authorized execution may run.
Protocol data never executes JS, shell code, HTML or generated instructions.
Generated/foreign artifact content belongs in an independently sandboxed
renderer, and text fields require escaping. A valid ArtifactRef URI is not
permission to fetch it, follow redirects or embed it. The URI parser permits
same-origin paths, absolute HTTP(S) and scoped artifact/merlin/box/sprite/URN
references, but rejects script/data/file schemes and embedded credentials.
The provider or renderer must separately enforce origin and access policies.

Use a separate requirement approval workflow: parsing an approved record
does not authorize a user to approve it. Never treat a client-supplied event
source or approval flag as proof of identity. Server journals should be
serialized from authorized, observed events; never include private model
reasoning or fabricate progress.

LIMITS publishes exact size/count limits; enforce request body and connection
limits before JSON parsing as well. A replay page uses the same cumulative
JSON budget; paginate by both item count and serialized size.

## Development

Node 22.6+ (or Node 24 recommended). From the package directory:

    npm install
    npm test
    npm run typecheck
    npm run build

The workspace exports types/source TS directly for Node type-stripping
or browser bundlers, and npm run build also emits JavaScript/declarations
in dist/. The tests are synthetic deterministic fixture data exercising the
same public package entry point. They do not test live providers, account
authorization, database transactions or deployment. No external dependencies
are used at runtime.
