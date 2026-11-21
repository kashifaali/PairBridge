# PB-02 — Scaffold inspection and shared protocol

> Historical milestone snapshot. The [PB-07/08 guide](pb-07-08-sharing-scope.md) supersedes earlier implicit-root authorization, symlink policy, and protocol-v1 instructions.

This records the PB-02 milestone. [PB-03](pb-03-sessions.md) adds the local session
runtime and additional response events; statements about missing runtime below
describe the PB-02 state, not the current project.

Source: [PB-02 task](https://app.notion.com/p/4174e873fb8c81a7af66f359cff390c1)
and [Technical Proposal — Architecture & Sync Protocol](https://app.notion.com/p/4174e873fb8c8166a2eae2fbcc0bb070).
The proposal is a draft and calls its event names illustrative. The v1 names,
fields, and initial limits below are local PB-02 implementation choices, not a
claim that the draft has been approved or that live sharing is implemented.

## Scaffold findings and package boundaries

The repository started this task with the working PB-01 TypeScript extension,
two demo commands, pnpm lockfile, Mocha/VS Code integration tests, and the named
F5 background watch task. VS Code engine/types were already aligned to 1.145.x.
Existing uncommitted PB-01/configuration changes were retained.

| Location | Responsibility in PB-02 |
| --- | --- |
| Root package, `src/` | Existing VS Code extension; native in-memory demo; shared server-message validation entry point in `src/protocol.ts` |
| `packages/protocol` | Transport-independent Zod schemas, inferred TypeScript types, typed errors, safe parsers |
| `packages/server` | Shared client-message validation entry point only; no listening socket, HTTP app, sessions, or membership store |

The root remains the extension package to preserve F5, `out/extension.js`, and
existing source paths. `pnpm-workspace.yaml` links the two private packages via
`workspace:*`. TypeScript project references build protocol before its consumers.
No Express, Socket.IO, esbuild, database, CI workflow, or deployment was added.
Those were directions in the larger proposal, not PB-02 completion requirements.

## PB-01 assumptions carried forward

A `TextDocumentContentProvider` supplies native read-only text with no backing
file. Its change event refreshes an open document asynchronously. The demo's state
survives tab close/reopen, but not extension restart. Selection and native typing
restrictions were covered by host tests. The user also reported the demo working;
that does not individually verify every manual clipboard/focus check in the README.

PB-01 remains independent of this wire contract: its demo revision is not a real
session's document revision. PB-02 adds no new palette command or visible sharing UI.

## Envelope and validation

All messages are JSON-compatible objects:

```json
{
  "protocolVersion": 1,
  "requestId": "request_1",
  "type": "file.open",
  "payload": {
    "sessionId": "session_1",
    "ownerId": "participant_guest",
    "fileId": "file_1"
  }
}
```

Every envelope and nested payload is strict: missing required fields, unknown
fields (including `role`), unknown event types, wrong directions, and wrong value
types are rejected. `requestId` correlates a request and its responses; snapshot
pushes carry the originating source-update request ID. It is never an identity,
authorization token, or guaranteed delivery mechanism. Version 1 is the only
accepted version. A transport must parse JSON and enforce raw frame/rate limits
before handing an object to these validators; JSON decoding and transport limits
are not implemented here.

`parseClientMessage` and `parseServerMessage` accept `unknown` and return either
`{ ok: true, value }` or `{ ok: false, error: { code, message } }`. Malformed input
returns `INVALID_MESSAGE`; a numeric incompatible version returns
`UNSUPPORTED_PROTOCOL_VERSION`. No raw source, tokens, or Zod diagnostics are
included in these parser-generated errors. Oversized snapshot content currently
returns the generic `INVALID_MESSAGE`; `PAYLOAD_TOO_LARGE` is available for a
future transport's size-limit rejection.

## Message catalogue

All payload fields below are required. `resource` means
`sessionId, ownerId, fileId`; `decision` means `sessionId, joinRequestId`.

| Direction | Type | Payload |
| --- | --- | --- |
| Client → relay | `session.create` | `displayName` |
| Client → relay | `session.joinRequest` | `inviteCode, displayName` |
| Client → relay | `session.approve`, `session.reject` | `decision` |
| Client → relay | `session.leave`, `session.end` | `sessionId` |
| Client → relay | `session.revoke` | `sessionId, participantId` |
| Client → relay | `file.open`, `file.subscribe`, `file.unsubscribe`, `sync.resync` | `resource` |
| Client → relay | `sync.ack` | `resource, generation, revision` |
| Owner → relay → viewer | `document.snapshot` | `resource, generation, revision, relativePath, languageId, content` |
| Relay → client | `session.created` | `sessionId, participantId, hostId, inviteCode` |
| Relay → client | `session.joinPending`, `session.rejected` | `decision` |
| Relay → host | `session.approvalRequested` | `decision, displayName` |
| Relay → client | `session.joined` | `sessionId, participantId, hostId` |
| Relay → client | `session.ended` | `sessionId` |
| Relay → client | `session.revoked` | `sessionId, participantId` |
| Relay → client | `error` | `code, message` |

`document.snapshot` is valid in both directions: either participant may own and
publish a shared file. The session host is only the session creator; `hostId` in
server membership responses is separate from snapshot `ownerId`. A structurally
valid owner ID is still a claim until a future relay matches it to the trusted
connection. Session creation grants no automatic access to either participant's
files. Approval, scope, owner publishing rights, and every read/subscription need
runtime authorization in subsequent work; schema validation alone supplies none.

## Document identity and bounds

- IDs/invite codes: 1–128 ASCII letters, digits, underscores, or hyphens, beginning
  with a letter or digit. These are format constraints, not an invite-generation
  or entropy policy.
- Display names: 1–80 characters, not whitespace-only. Language IDs: 1–80 characters.
- File identity: `(sessionId, ownerId, fileId)`. A normalized relative path is
  display metadata, never a local absolute URI or permission to read disk.
- Relative paths: at most 1,024 characters, slash-separated nonempty segments;
  no `.`, `..`, backslashes, colons, or control characters. No path normalization,
  URL decoding, disk access, or filesystem authorization happens in the parser.
- `generation`: an opaque lifecycle ID. A newly shared/recreated lifecycle must
  get a fresh generation before revision numbering restarts. Renames retain file
  identity within a lifecycle; identity/path updates are later runtime work.
- `revision`: positive safe integer, monotonic within a document generation.
  Empty content and unsaved buffer text are valid. Snapshots contain the complete
  text, including unsaved content, rather than patches or local file references.
- Snapshot content: at most **256 KiB of UTF-8 bytes**, including multibyte text.
  This is an initial bounded experiment setting; whole-frame limits remain future
  transport work.

A future viewer must ignore older/equal revisions in the same generation and
request a full resync when lifecycle state is inconsistent. A future owner must
read open buffers before disk. These are documented protocol rules, not PB-02
revision reducers, live buffer capture, reconnect logic, or synchronization claims.

Typed error codes: `INVALID_MESSAGE`, `UNSUPPORTED_PROTOCOL_VERSION`,
`SESSION_NOT_FOUND`, `APPROVAL_REQUIRED`, `JOIN_REJECTED`, `NOT_AUTHORIZED`,
`FILE_NOT_SHARED`, `FILE_NOT_FOUND`, `PAYLOAD_TOO_LARGE`, `REVISION_MISMATCH`,
`SESSION_ENDED`, `INTERNAL_ERROR`. Domain errors are reserved for future handlers;
only validation/version errors are emitted by the current parsers. Future error
producers must keep their messages free of sensitive input as well.

## Reproducible commands

Use the repository root and pnpm 10.34.4 (recorded in `packageManager`):

```sh
pnpm install --frozen-lockfile
pnpm run compile
pnpm run typecheck
pnpm run lint
pnpm run test:protocol
pnpm test
pnpm run watch
```

Compile/typecheck build the extension, protocol, and server projects in dependency
order. `typecheck` uses TypeScript build mode and can emit incremental outputs.
`test:protocol` runs shared-protocol/server tests using Node's built-in test runner,
without a desktop or external service. PB-03 adds temporary loopback socket tests. `pnpm test` runs extension-host tests and may download
VS Code; its existing pretest compiles and lints first. F5 still uses **Run
Extension** and **PairBridge: watch** with `$tsc-watch`.

## Verification results

| Check | Observed result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline --ignore-scripts` | Lockfile up to date; all three workspace projects linked |
| `pnpm run compile` / `pnpm run typecheck` | All three TypeScript projects passed |
| `pnpm run lint` | Passed with no warnings; generated `out/` directories excluded |
| `pnpm run test:protocol` and direct execution of the compiled test files | 29 protocol assertions/tests and 2 server-boundary tests passed |
| VS Code integration tests | 5 passed on installed VS Code 1.145.2: four PB-01 regressions and one shared extension-boundary test |
| `pnpm run watch` | Reached zero errors; watcher deliberately stopped after the bounded check |

The desktop tests used `pnpm test --config .pairbridge-pb02-test.config.mjs`
with a temporary configuration pointing at the installed VS Code, isolated test
profile, and existing test-file glob. That configuration was removed afterwards.
The default VS Code download path, packaging, and Marketplace installation were
not tested. The source-only validators introduce no additional UI checks; PB-01's
remaining physical keyboard, clipboard, highlighting, and F5 checks stay documented
in the README. A passing parser is not evidence of session authorization or sync.

## Deferred decisions and handoff

No session/invite generation, approval handler, networking, credentials, shared
file tree, read routing, follow-cursor, editing permissions, or reconnection was
implemented. `tree.list`, tree results, rename/delete events, generic command
acknowledgements, rate limits, and timeout policy need concrete requirements when
those slices begin; their proposed names are not accepted v1 events yet. A schema
change must update the contract and examples/tests together. Use a new protocol
version for incompatible changes once live peers depend on v1.

PB-03 can now build trusted session membership and approval handlers on the server
boundary. PB-04 can use owner-scoped snapshot types for either participant. Do not
claim either flow works until its runtime and authorization tests are implemented.
GitHub and Notion were read-only during this task; no task statuses, commits, PRs,
or remote documents were changed.
