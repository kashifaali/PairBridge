# PB-14 / PB-15 — Native session experience and safe diagnostics

## Product flow

Open the PairBridge activity-bar icon. **Session** manages the collaboration;
**Shared Files** contains the other participant's read-only code. No webview or
HTML editor replica is used. Command Palette actions remain available.

Session uses this hierarchy:

1. Text status with explanatory tooltip and accessible label.
2. Session actions appropriate to the current role and state.
3. Participants, including unverified display names and pending requests.
4. Your sharing: review status, file actions and Stop Sharing Folder.
5. Collapsed Help and diagnostics section.

The status-bar item opens **Manage Session**, a keyboard-friendly native picker.
The session view title also offers this picker. Standard ThemeIcon glyphs and
native tree/input/Quick Pick surfaces inherit VS Code theme styling. No custom
colors, tiny inline icon-only controls or fixed-width panels are introduced.
Long labels truncate natively; tooltips and accessibility labels preserve meaning.

Host and guest share in both directions. Host creation and approval never expose
another participant's files automatically. Received documents remain read-only.

## State and interaction handoff

| State | Feedback and next step |
| --- | --- |
| Idle | Ready to connect; Start or Join. |
| Connecting | Spinner plus Connecting text while relay connection is pending. Setup actions are guarded against overlapping requests. Connection timeout returns guidance. |
| Waiting | Waiting for approval; Cancel Join; no file access. |
| Rejected | Explicit rejected state; contact host before joining again. |
| Host active | Copy/refresh invite, review pending requests, revoke an approved participant, End Session. |
| Participant active | Browse peer files; independently review own folder to share back; Leave Session. |
| Live remote document | Read-only plus Live text, identity and file context. |
| Suspended/resyncing document | Read-only plus Stale / refresh required; never falsely marked Live. |
| Disconnected | Content unavailable; fresh approval or new session as required by PB-12. |
| Revoked / Left / Ended | Separate textual terminal reason, stopped access, valid Start/Join actions. |
| Missing/changed/excluded/unsupported/large file | Stable error code, plain explanation and a safe next step. Directory errors offer retry. |

End Session has a native confirmation picker because it affects everyone. Revoke
keeps its participant-specific confirmation. Copy Invite copies explicitly; a
session-created notification no longer prints the invite. Canceling a picker
makes no change. During a request actions are disabled; connecting cancellation
is bounded by the existing five-second timeout (no transport-abort button).

Native API feasibility is demonstrated by the running TreeView, Quick Pick,
ThemeIcon, status bar, decoration and OutputChannel integrations. This document
is the implementation/design handoff. **No editable Figma artifact was created**;
that deliverable and human narrow-layout/theme/screen-reader review remain pending.
No pixel-perfect or cross-platform accessibility sign-off is claimed.

## Safe diagnostics policy

**Open Safe Diagnostics** opens the dedicated Output panel. Failures show a stable
code, explanation and next step, with a button to open diagnostics.

- Only timestamp, allowlisted operation category and allowlisted error code enter
  the diagnostic buffer. Unknown errors become ACTION_FAILED; raw messages and
  stacks are never rendered or retained in it.
- Source bodies, invite codes/tokens, participant names, IDs, URLs, relative and
  absolute paths are excluded. Known local error messages are classified only to
  choose fixed guidance. No raw payload dump or remote telemetry is added.
- At most 100 entries; entries expire after 30 minutes. Pruning happens when
  adding/rendering and once per minute. **Clear Diagnostics** clears the buffer and
  replaces the Output panel contents. Disposal clears memory and stops the timer.
- The application does not explicitly write diagnostic files. VS Code/OS may keep
  their own output/history; this is not forensic erasure of previously displayed
  output. Copied/shared reports remain receiver-controlled.
- Directory errors use the same sanitized guidance. Selected-file batch failures
  report counts and one safe explanation rather than filenames/raw OS errors.
- Relay startup failures show fixed guidance instead of an OS error string.
  Synthetic experiment/test scripts remain developer tools, outside this runtime
  diagnostic buffer; their test fixtures should contain no real source/secrets.

## Verification and manual walkthrough

Verified on 2026-11-21: **58 distinct focused checks passed** — 40 Node cases
and 18 native cases across focused runs. Compile, typecheck and diff whitespace
checks passed. Lint has zero errors and the nine existing PB-11 test warnings.
The full project suite was not rerun.

The native group passed 17 cases (new session UI plus PB-12/13 recovery); the
PB-09/10 two-process case initially failed at clipboard copy. The test now copies
before readonly type/paste attempts can display a focus-changing notification,
uses a sentinel to prevent a no-op copy from passing, restores the clipboard,
and awaits propagation. Its isolated final run passed all stages: copy, readonly
editing rejection, dirty updates, close/reopen, sharing both ways and session
isolation. Earlier failed runs are superseded by this focused verification, not
counted as passing.

Detailed temporary logs: `/tmp/pb1415-node-final.log` (40 pass),
`/tmp/pb1415-native-release.log` (17 pass plus the earlier clipboard failure),
`/tmp/pb1415-copy-check.log` (corrected two-process regression, 1 pass),
`/tmp/pb1415-lint.log`. No claim of empty VS Code startup/shutdown logs.
[Machine-readable results](pb-14-15-test-results.json) summarize the evidence.

```sh
pnpm run compile
pnpm run lint
node --test out/experiments/pb1415.test.js out/experiments/sessionActions.test.js
pnpm exec vscode-test --grep 'PB-14/15|PB-12/13|PB-12 on-demand|PB-09/PB-10 lazy tree'
```

For F5:

1. Restart the relay (`pnpm run server`) and both development windows using
   **PB-03: Two Participants → F5**.
2. Open PairBridge → Session. Start/join using its rows rather than Command Palette.
   Confirm host/member actions differ and pending requests appear before approval.
3. Review a folder independently in each window. Browse the peer's Shared Files,
   check dirty live updates, read-only status, copying and local editing beside it.
4. Click the status bar to open Manage Session. Try keyboard arrows/Enter/Escape.
   Check End Session → Cancel and Revoke → Cancel do nothing.
5. Revoke, rejoin/approve, Leave and End. Check each terminal label and valid actions.
6. Try an expired invite or unavailable relay. Confirm error code and next action;
   open Safe Diagnostics and verify it contains no invite, path or source text.
   Clear Diagnostics; only its explanatory header should remain.
7. Narrow the sidebar; test light, dark and high-contrast themes. Check hover text,
   screen-reader labels and keyboard-only navigation. These human checks remain
   pending until performed, even though native action/state tests pass.
