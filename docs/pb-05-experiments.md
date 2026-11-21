# PB-05 — Sync, reconnect, access and snapshot experiments

> Historical milestone snapshot. The [PB-07/08 guide](pb-07-08-sharing-scope.md) supersedes earlier implicit-root authorization, symlink policy, and protocol-v1 instructions.

Source: [PB-05 task](https://app.notion.com/p/4174e873fb8c8117be0ce78f55c6e9b9)
and [Validation — Experiments, QA & Private Pilot](https://app.notion.com/p/4174e873fb8c81e6a29cdae4fcb607f8).
This completes the local E2/E3/E4 experiment slice and the fixes supported by it.
It does not certify the complete private-pilot/release checklist or add collaborative editing.

## Findings and decisions

| Experiment | Evidence and outcome | Decision/change |
| --- | --- | --- |
| E2 reorder/resync | Dropped live snapshot recovered through a full `sync.resync`; old/equal revisions and unknown generations stayed rejected | Added **PairBridge: Resync Shared File** for an active shared tab |
| E2 transport interruption | Cached viewer text cleared on loss. Viewer-only reconnection received fresh identity, required approval and reopened the still-live owner's latest revision. Losing the host ended the old session | Retain explicit rejoin/reapproval; no silent restoration of permissions or request replay |
| E3 revoke/read race | Held a previously authorized read reply, revoked membership, then delivered it. The old response was discarded and the viewer/cache stayed unavailable; later reads were denied | Guard callbacks with connection identity and membership epoch; recheck file/session scope after async open/resync |
| E3 filesystem scope | Traversal/sibling-prefix/outside-root paths, external symlinks, excluded-name aliases and retargeted links denied; a live retarget stopped sharing before a new snapshot could publish | Define and enforce canonical owner-side roots and exclusions before sharing and every publish |
| E4 continuous typing | Code review found the old idle debounce could postpone every update until typing stopped. After bounded coalescing, both measured typing cases delivered four updates during typing | Keep a 300 ms periodic coalescing window and one in-flight snapshot; do not reset the timer for each edit |
| E4 payload/latency/memory | All 1–256 KiB synthetic cases converged. Over-limit content was rejected. Raw memory deltas were GC-sensitive | Keep the 256 KiB UTF-8 cap and one selected file per owner as provisional local prototype limits; do not increase caps or claim production capacity |

## E2 recovery and authority

Resync requests an authorized **complete current relay snapshot**, then refreshes
its native document. It does not restore an old session, bypass approval, change a
file lifecycle, grant editing, or force an older revision over a newer one. The
latest relay snapshot can trail an owner's pending edit by a coalescing window;
the next valid source update then converges normally.

Every client request captures the live connection and membership epoch. If the
socket or membership changes before the acknowledgement arrives, its result is
discarded. A pushed join cannot reinstate membership in an idle or unrelated
session. Remote opening checks current file availability after its asynchronous
request and before showing the editor. These checks prevent revoked/in-flight
responses from rehydrating a cleared viewer cache.

The held-read experiment starts with a request that was authorized when the
production session manager processed it. Already authorized bytes may still arrive
in flight; they cannot be recalled. The client discards the late result for its UI,
and the server denies subsequent unauthorized requests. This is not a claim that
received/copied bytes can be erased from an adversarial peer.

Connection loss clears membership and local sharing/view caches. A viewer may
reconnect to a still-live host's invite, but must obtain approval and open the file
again. A disconnected host ends the ephemeral session, requiring a new invite and
explicit sharing. There is no automated identity/session recovery. Socket transport
recovery alone would not establish application authorization; the prototype
continues to disable automatic reconnection and packet replay.

## E3 explicit sharing boundary

`src/sharingPolicy.ts` inspects paths, not file contents. The extension still sends
only the selected editor buffer; the relay never reads an owner filesystem path.

- `pairbridge.shareRoot`: optional absolute root. If empty, use open workspace
  folders; if no workspace is open, scope to the selected file's parent directory.
- Both the logical selected path and its resolved canonical path must remain
  inside the chosen root. This is a path-segment check, not a string-prefix check.
  A safe internal symlink is allowed; a file link escaping that root is denied.
- Built-in excluded file/directory basenames: `.git`, `node_modules`, `.env`,
  `.env.*`, `*.pem`, `*.key`. Matching is case-insensitive across path components,
  including the canonical target of an alias. These defaults cannot be removed.
- `pairbridge.excludedNames`: additional basename patterns using `*`, e.g.
  `secrets` or `*.local`. This is not a full gitignore/path-glob engine and does
  not import `.gitignore` or VS Code `files.exclude` settings. It is not content
  inspection or automatic secret detection.
- Only regular files are allowed. When revalidation observes source deletion, a root/target identity change,
  or a newly failing policy, it stops publishing and unshares the source. Policy
  configuration changes trigger a coalesced recheck. The source is checked again
  after asynchronously stopping a previous share. Buffer-version changes during
  a live policy check are coalesced into another attempt rather than publishing
  a different buffer than the one checked. Existing received bytes are
  not retractable during that interval.
- Untitled text is an explicitly selected in-memory buffer and has no filesystem
  path to resolve. Its existing size/binary-content rules still apply.

Revalidation uses canonical paths and stat, with no directory traversal/content
read. It is not a general operating-system filesystem sandbox or an atomic
open-file security primitive. A malicious owner client can send arbitrary bytes
under its own explicit share; the relay cannot inspect or verify that owner's
local root. Remote peers still cannot request arbitrary paths: file reads accept
opaque resource IDs only; unknown path fields are rejected, including after
membership denial. Future asynchronous filesystem-reading handlers must recheck
scope at use time and address filesystem races separately.

## E4 measured results

Synthetic fixtures only; no user source, invite token, private path or source
content is included in the result artifacts.

Transport environment: Linux x64, Node v20.20.0. One production relay and
two Socket.IO clients in the same Node process on loopback; no TLS, WAN or remote
editor rendering. Fifteen sequential full snapshots per size. Latency includes
receipt/validation and sender acknowledgement. Small-sample nearest-rank p95 is
the maximum of these fifteen observations, not a production percentile guarantee.

| Content | JSON message bytes | Receipt + ack p50 ms | p95 ms | Process RSS delta bytes |
| --- | --- | --- | --- | --- |
| 1 KiB | 1,440 | 0.660 | 1.819 | 262,144 |
| 16 KiB | 17,149 | 0.779 | 0.943 | 2,490,368 |
| 64 KiB | 67,418 | 1.726 | 3.141 | 5,795,840 |
| 256 KiB | 268,494 | 5.594 | 7.068 | 7,450,624 |

Raw results: [transport JSON](pb-05-transport-results.json). Memory deltas are
unforced-GC process observations including clients, relay, JIT and buffers; heap
can be negative when GC runs. They do not establish per-file retained memory,
absence of leaks, long-running stability, or safe capacity for 100 sessions.

Native source environment: VS Code 1.145.2, extension-host Node v24.22.1.
Thirty edits at approximately 40 ms intervals to a synthetic local editor. Uses
production FileSharing capture/coalescing and a fault-capable loopback test relay;
remote client receipt is measured, not painting a second physical editor window.

| Initial text | Edits | Snapshots delivered | During typing | Last edit to final convergence |
| --- | --- | --- | --- | --- |
| 8 KiB | 30 | 5 | 4 | 269.71 ms |
| 128 KiB | 30 | 5 | 4 | 269.41 ms |

Raw results: [native typing JSON](pb-05-editor-results.json). Times and memory vary
by run. The final receipt age includes the remaining coalescing window. Four
in-typing deliveries demonstrate that continuous input no longer starves updates.
The test relay's fault controls are test-only; it uses the production session
manager and does not replace the production relay's existing frame/rate limits.

Recommendation: retain **256 KiB UTF-8**, **300 ms bounded coalescing**, **one
in-flight snapshot**, **one selected file per owner**, and the existing **2 MiB
frame / 50 requests per five seconds** limits for local experiments. The measured
five snapshots per typing burst are below that request-rate budget. These are
provisional constraints, not WAN latency targets or production sizing. Incremental
patches, larger files, resumable sessions and scale changes need additional evidence.

## Repeatable checks

From the repository root:

```sh
pnpm run compile
pnpm run typecheck
pnpm run lint
pnpm run test:policy
pnpm run test:protocol
pnpm test
pnpm run experiment:pb05
```

`test:policy` is desktop/network independent. Protocol/server integration tests
and the benchmark bind temporary loopback ports and need no prestarted relay.
`experiment:pb05` regenerates `docs/pb-05-transport-results.json` from synthetic
fixtures; it deliberately fails if convergence or oversize rejection fails.

Native tests normally leave the repository unchanged. To record synthetic editor
metrics, set `PAIRBRIDGE_PB05_EDITOR_RESULTS` to a results file when invoking
`pnpm test`. The observed run used a temporary `.pairbridge-pb05-test.config.mjs`
with the installed VS Code, isolated user data and this environment variable; that
configuration was removed after verification. The test runner's default VS Code
download path was not exercised. Desktop/socket tests needed access outside the
restricted execution sandbox.

Observed verification: **59 protocol/server tests**, **5 path-policy tests**,
**19 VS Code-host tests** (12 earlier regressions + 7 PB-05 cases), compile,
typecheck and lint passed. The native cases cover dropped snapshots, duplicate/
old generation replay, a delayed reply after revoke, both-peer and viewer-only
transport interruption, actual source exclusion/symlink retargeting, and the two
sustained typing measurements. Additional server traversal-field assertions were
also rerun in the 15-test session-manager file. The first delayed-read experiment
exposed a harness reset mistake: a subsequent denied read was artificially held;
resetting the fault after releasing the original read fixed that test setup.

## Manual try-out and outstanding work

Restart the development windows to load the new client/controller. Use the
existing **PB-03: Two Participants** flow and share a disposable local file.
If a development window has an unrelated/dummy folder open, open the intended
folder before starting a session, or configure `pairbridge.shareRoot` for the
selected source. Files outside the active workspace roots are now deliberately
denied; opening another folder can reload that development window.

1. Keep typing continuously in the owner's file; the viewer should update during
   typing, not only after you pause.
2. Focus the viewer's shared tab and run **PairBridge: Resync Shared File**. It
   should refresh from the latest authorized snapshot while staying read-only.
3. Test `.env`/outside-root/symlink sources only with disposable synthetic fixtures.
   Set `pairbridge.shareRoot` to your fixture root in the owner's development
   window. A denied selection must not appear in the other participant's catalogue.
4. Stop the relay while both windows are connected. Received views should become
   unavailable. Restart it, create/join/approve a new session and explicitly share
   again. Disabling Wi-Fi alone does not interrupt a same-machine loopback relay.
5. Repeat sharing with the joining participant as owner. Root/exclusion policy
   applies to whichever participant owns the selected source.

Manual Command Palette/setting interactions, physical clipboard, two real
laptops, installed VSIX, WAN/network impairment, memory soak and exhaustive
rename/delete races remain pending. Revocation experiments invoke the existing
protocol handler; no new participant-management/revoke UI is added here. This
work does not mark the complete pilot/release checklist done.

No dependencies were added. Existing uncommitted changes were retained. No commit,
push, deployment, Marketplace publication, or GitHub/Notion modification was made.
