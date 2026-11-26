# PairBridge

## Current work — PB-17 private package

Build with Node.js 24: **`pnpm run package:private`**. Outputs are in `artifacts/`:
the private VSIX, standalone relay, setup guide and SHA-256 manifest.
**`pnpm run test:package`** verifies a fresh-profile installed VSIX and the
standalone relay outside the checkout. Normal VSIX users do not need F5 or pnpm.

See [private install/network/pilot instructions](docs/pb-17-private-install.md)
and [PB-17 packaging evidence and release gate](docs/pb-17-release-gate.md).
The physical two-laptop gate remains pending; packaging is not Marketplace publishing.

## PB-16 CI and regression checks baseline

Run **`pnpm run check`** for typecheck, strict lint, compile and all Node tests.
Run **`pnpm run check:all`** to include the full native VS Code suite.
Use **`pnpm run test:regression`** for the connected boundary/lifecycle/recovery
and UX regression group. Native tests need a desktop or Xvfb.

The local GitHub Actions workflow performs frozen installs and runs the same
checks plus headless native tests. Current hosted results are available in
[GitHub Actions](https://github.com/kashifaali/PairBridge/actions).
See [PB-16 commands, coverage and verification evidence](docs/pb-16-ci-regressions.md).

## Updated Figma session UI

The **PairBridge → Session** sidebar now uses the Figma card layout for Start,
Join, approval, participants, sharing and folder review. **Shared Files** remains
a native tree and received code opens in native read-only editors. Folder review
shows the actual local scope, policy, relay and limits before confirmation.

Run `pnpm run server`, select **PB-03: Two Participants**, then press F5. Restart
both development hosts after rebuilding. For installed testing, install the
rebuilt `artifacts/pairbridge-0.0.1.vsix` on both laptops and reload VS Code.
See [design coverage, verification and pending visual review](docs/figma-session-redesign.md).

## PB-14 / PB-15 session UX baseline

Open the **PairBridge icon → Session** to manage session actions, participants,
pending requests and your own sharing. **Shared Files** stays focused on the
peer's read-only code. Click the status bar for the native **Manage Session** picker.
States and errors include clear text and next steps; **Open Safe Diagnostics**
shows bounded codes without source, paths or invites. **Clear Diagnostics** clears it.

Run `pnpm run server`, choose **PB-03: Two Participants**, then F5. Restart both
development windows to load the new Session view. See the
[PB-14/15 design handoff, privacy policy and manual checks](docs/pb-14-15-native-ux.md).

## PB-12 / PB-13 recovery and cleanup baseline

An interrupted guest can use **PairBridge: Reconnect and Request Approval**.
Fresh host approval is required before still-authorized open tabs fetch the
latest full content and resume live updates. Own folder sharing needs review again.

Hosts can use **PairBridge: Revoke Participant Access**. Revoke withdraws the
guest's access and guest-owned sharing. Status now distinguishes disconnect,
revocation, leave and end. Late replies/updates cannot restore withdrawn content.

**Restart the relay and both F5 windows together.** Run `pnpm run server`, choose
**PB-03: Two Participants**, then F5. Start/review, join/approve, and browse from
the PairBridge sidebar in either window. Relay/host restart requires a new
session and invite; copied text cannot be recalled.

See the [PB-12/13 changes, focused tests and manual flow](docs/pb-12-13-recovery-cleanup.md).

## PB-11 file lifecycle baseline

Reviewed shared folders now refresh automatically for allowed create/delete events.
Renaming a file or directory through the owner's VS Code maps open shared tabs to
a fresh resource identity while preserving dirty text. Delete marks old content
unavailable; recreate cannot reuse old revisions. Both sharing directions work.
Moves outside the root or into excluded names withdraw access.

**Restart the relay and both F5 windows together.** See the
[PB-11 changes, tests, limitations and manual flow](docs/pb-11-file-lifecycle.md).
Automatic tab retargeting uses VS Code rename events; external renames are handled
as safe delete/create. A human Explorer/F5 walkthrough remains pending.


## PB-09 / PB-10 baseline

Open the **PairBridge activity-bar icon → Shared Files** to browse the other
participant's reviewed folder. Expand directories to load metadata; click a file
to fetch its current buffer into a native `[Shared]` read-only tab. Both approved
participants can expose their own folder independently. Folder confirmation now
explicitly authorizes read-only browsing of allowed saved files; individual Share
commands remain optional shortcuts, including for untitled buffers.

Unsaved source changes update open tabs. Selection/copy works. The tab/status show
shared identity and Live/Unavailable state. Closing the final tab unsubscribes;
reopening fetches current content. **Refresh Shared Files** reloads directory
metadata; **Stop Sharing Folder** withdraws only your own reviewed exposure.

**Restart the relay and both development windows together** to load the new v2
messages. Run `pnpm run server`, choose **PB-03: Two Participants**, press F5,
create/review a folder, join/approve, then open the PairBridge sidebar in either
window. A guest reviews their own folder only when they want to expose it.

The [PB-09/10 changes, flow, test evidence and F5 guide](docs/pb-09-10-shared-tree.md)
records **178 passing automated cases**, including two independent native VS Code
processes, plus an actual session/sidebar UI walkthrough and remaining platform checks.
The earlier [PB-07/08 report](docs/pb-07-08-sharing-scope.md) documents the scope and
privacy foundation; its selected-file-only restriction is superseded by PB-09/10.

## PB-01 — Native remote document experiment

This is a **local, in-memory simulation**, with one synthetic participant-owned
TSX file. This demo does not use connections, sessions, permissions, or actual shared files;
the separate PB-03 session flow is described below.
Either participant may eventually share their own files; session hosting and file
ownership are separate concepts.

The demo uses VS Code's native `TextDocumentContentProvider` to open
`pairbridge:/demo/StatusBadge.tsx` as a read-only editor document. Its content lives
in extension memory, with no saved local backing file. Normal selection and copying
are available. Each simulated update increments the revision and fires the
provider's change event to refresh the open document.

### Try it with F5

1. Open this repository in VS Code **1.145.0 or later** with pnpm on your PATH.
   If dependencies are missing, run `pnpm install --frozen-lockfile`.
2. In Run and Debug, choose **Run Extension**, then press **F5**.
   The **PairBridge: watch** background task runs `pnpm run watch`; its
   `$tsc-watch` problem matcher waits for compilation before launching an
   **Extension Development Host** window.
3. In that new window, open a local editable file (File → Open File). An untitled
   text editor also works; no workspace folder is required.
4. Open the Command Palette (`Ctrl+Shift+P`, or `Cmd+Shift+P` on macOS) and run
   **PairBridge: Open Demo Shared File**. The native demo tab opens beside the
   current editor, or in the first column when no text editor is active.
5. Run **PairBridge: Update Demo Shared File** repeatedly. The revision comment
   and TSX text should change in the existing tab without reopening it.
6. Stop debugging when finished. Restarting the extension resets the revision to 1.

Running **Update Demo Shared File** before opening the demo is supported: it
increments the in-memory revision and shows a notification. Opening the demo
afterwards shows that revision. Neither command needs a selected file.

### Manual verification checklist

Perform these checks in the Extension Development Host; automated checks do not
replace visual and clipboard verification.

- Confirm `StatusBadge.tsx` is a native editor tab with the **TypeScript React**
  language mode and TSX syntax highlighting.
- Select a snippet, copy it, and paste it into the local editable file.
- Try typing, pasting, and deleting in the shared document. The contents should
  remain unchanged and VS Code should indicate that the editor is read-only.
- Run the update command twice with the demo open. Each run should change the
  visible revision in the same tab; the document should not become dirty.
- Switch focus between the two editors. The local file should remain editable.
  Run an update with the local editor focused and confirm the demo also updates.
- Close the demo tab, run another update, and reopen it using the open command.
  Confirm it shows the latest revision from this extension session.
- Confirm the demo never requests saving or creates a local `StatusBadge.tsx`.

### Checks and limitations

Run `pnpm run compile` and `pnpm run lint`. `pnpm test` runs integration tests
inside a separate VS Code host and may download a compatible VS Code build.
The tests cover update-before-open, native TSX documents beside an editable
document, blocked native typing, live repeated updates, and closing/reopening.

Implementation findings: compile and lint passed, and the watch task reached
"Found 0 errors. Watching for file changes." All four integration tests passed
on the installed VS Code **1.145.2**, using a temporary test configuration and
isolated profile. The default test runner's VS Code download path was not tested.
The tests also confirmed selection through the editor API, updates while the
local editor has focus, and updates made while the shared tab is closed.

PB-01 only simulates source changes through the update command. It has no network
or persistence across extension restarts. Copying into another editor or using
Save As may create an independent editable copy; this experiment does not prevent
that. TSX dependency diagnostics may appear because the sample has no React project.
Provider refreshes are asynchronous, so a just-reopened cached tab may briefly
show its previous revision before the change event refreshes it. Read-only applies
to normal editor input; other extensions can still modify documents through APIs.

The API defines content-provider documents as read-only; see
[VS Code's virtual document guide](https://code.visualstudio.com/api/extension-guides/virtual-documents).
Visual syntax highlighting, physical keyboard/paste behavior, clipboard copying,
mouse/keyboard focus switching, the saved-local-file arrangement, and the F5 launch
flow remain **pending manual verification** using the checklist above. The host
tests used an untitled editable document beside the demo.

## PB-02 — Shared protocol foundation

The extension now belongs to a pnpm workspace with `packages/protocol` (shared
Zod schemas/types) and `packages/server` (client-message validation only). The
extension has a matching server-message validation boundary. PB-02 supplied the
contract; PB-03 below now adds session connections. Actual file sharing is now described in PB-04 below, and the PB-01 commands still run their independent local demo.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm run compile
pnpm run typecheck
pnpm run lint
pnpm run test:protocol
pnpm test
```

`test:protocol` runs without a desktop. `pnpm test` runs the native extension-host
checks. Compilation/watch cover all three projects; the F5 task name is unchanged.
See [PB-02 protocol and scaffold findings](docs/pb-02-protocol.md) for event payloads,
bidirectional ownership, limits, deferred runtime behavior, and validation rules.

## PB-03 — Sessions and host approval

PB-03 adds a **local relay and real session membership**. Approval does not share
any files automatically; PB-04 below adds explicitly selected files.

1. From this repository, run `pnpm install --frozen-lockfile`, then
   `pnpm run server`. Keep the relay terminal open.
2. Select **PB-03: Two Participants** in Run and Debug and press **F5** to launch
   two Extension Development Host windows (**three VS Code windows total**,
   including the original source workspace). The second participant uses a
   separate VS Code process. Run session commands in the two development windows.
3. In one window: **PairBridge: Start Session**, choose/review/confirm your sharing folder, enter a display name, then
   **PairBridge: Copy Invite Code** (or use the notification button).
4. In the other: **PairBridge: Join Session**, paste the invite and enter a name.
   The status should remain **Awaiting approval**.
5. In the host: **PairBridge: Review Join Requests**, select the applicant and
   choose **Approve** or **Reject**. Approval changes the applicant to **Joined**.
6. Pending applicants use **Cancel Join Request**, approved participants use
   **Leave Session**; the host uses **End Session**. Host
   disconnection ends the session. Old invites fail once a session ends.

**Show Session Status** is also available by command or status-bar click. The
relay defaults to `http://127.0.0.1:43123`; `pairbridge.serverUrl` configures the
extension endpoint. This prototype is for two editor windows on the same machine,
with no accounts, persistent sessions or automatic reconnect. PB-04 adds selected-file transmission.

`pnpm run test:protocol` now includes loopback relay tests and needs permission
to bind a temporary local port. `pnpm test` includes the extension session-client
flow and PB-01/PB-02 regressions.

See the [PB-03 changes, flow and verification report](docs/pb-03-sessions.md) for
file responsibilities, limitations and the pending manual UI checklist.

If an older launch opened only one development window, stop debugging with
**Shift+F5**, close the old development window, keep the relay terminal running,
and launch **PB-03: Two Participants** again.

The second participant starts with **No Folder Opened**. Both participants can
open local folders, create/save their own files and share them; received shared
documents remain read-only. On Linux, the second participant uses VS Code's
in-window file/folder picker (`files.simpleDialog.enable`) in its temporary
profile to avoid system-dialog failures. **File: Open Folder** accepts a folder
path; **Ctrl+N**, type, then **Ctrl+S** accepts a full destination file path.
This changes neither your normal VS Code settings nor file permissions. Before
stopping debugging, save your files: the participant's temporary profile is
removed when its process exits, so unsaved recovery data is not persistent.

## PB-04 — Actual selected-file sharing, both directions

**Restart the relay and both development windows** to load the updated protocol.
Stop the old debug session and relay, run `pnpm run server`, then F5 with
**PB-03: Two Participants** and create/join/approve a session as before.

1. In either approved participant's window, open your local code file, make an
   unsaved change, keep it active and run **PairBridge: Share Current File**.
2. In the other window run **PairBridge: Open Shared File**, or use the notification
   button. A native read-only tab opens alongside your local editor where possible.
3. Type in the owner's original file. The open shared tab updates automatically,
   including unsaved changes. Select/copy normally; viewer editing is blocked.
4. Reverse the roles and share the joining participant's own file to the host.
   Both participants may share multiple selected files; ownership is separate from hosting.
5. Use **PairBridge: Stop Sharing** to select and remove one of your files. Closing/reopening a viewer
   tab fetches the latest text. Leave/end/disconnect clears the relevant sharing.

The limit is 256 KiB of UTF-8 text per file, with coalesced full snapshots. There
is no shared file tree or permission-based editing. PB-01 demo commands remain
independent synthetic examples. See the [PB-04 changes, flow and verification
report](docs/pb-04-sharing.md) for limits, automated results and manual checks.

## PB-05 — Reliability, scope and performance experiments

Added **PairBridge: Resync Shared File** for the focused remote tab. Continuous
typing now uses a bounded 300 ms coalescing window; old session/connection replies
are discarded. Disconnect still requires an explicit rejoin and fresh approval.

Sharing now checks a canonical allowed root and protected exclusions before each
publish. `pairbridge.shareRoot` now suggests a picker location; an explicit folder review
is required. The earlier workspace/parent fallback is superseded by PB-07/08. `.git`,
`node_modules`, `.env`, `.env.*`, `*.pem` and `*.key` are excluded.
`pairbridge.excludedNames` adds basename patterns (`*` wildcard). Untitled buffers
remain explicitly shareable; this is not content-based secret detection.

Run `pnpm run test:policy` for filesystem policy tests and
`pnpm run experiment:pb05` for the synthetic loopback snapshot benchmark. Existing
`pnpm run test:protocol` and `pnpm test` cover the relay and native editor cases.
The [PB-05 findings and measured limits](docs/pb-05-experiments.md) explain the
changes, E2/E3/E4 evidence, replay/revoke experiments, manual steps and limitations.

Choose the intended local project folder in the review, using Browse even when
a development window has a dummy/unrelated workspace. Files outside the reviewed
root are rejected. Changing sharing policy stops publishing until another review.

## Code review and phased manual testing

The earlier [code review report](docs/code-review-and-manual-testing.md) records
the original 91-test review and performance evidence. Use the current
[multi-file sharing report and manual flow](docs/multi-file-sharing.md) for the
latest behavior, commands, checks and F5 instructions. Manual UI results remain pending.

## Multiple shared files and session-aware commands

Restart the relay and both development windows, then create/join/approve a fresh
session. Command Palette actions now follow your role: Start/Join while idle,
Cancel Join Request while pending, host management for the host, and Leave Session
for an approved participant. File actions depend on available files and the active editor.

- **Share Files** opens a local multi-select file picker for either approved participant.
- **Share Current File** adds the selected local/untitled buffer; existing shares remain.
- **Open Shared File** lists the other participant's selected files. Open several
  native read-only tabs and switch freely; source edits update the relevant tab.
- **Stop Sharing** selects one of your files to withdraw; other files stay available.

The local prototype permits **10 files per owner**, **256 KiB UTF-8 per file**,
with a fair, bounded publish queue. Re-sharing the same open buffer does not create
a duplicate. For a guest's own new buffer, use **File: New Text File** (Ctrl+N), type
text, then Share Current File after approval. The received remote tab remains read-only.
For saved files, open your own folder in that participant window or configure its
`pairbridge.shareRoot`; root/exclusion protection still applies to both owners.

Run `pnpm run test:commands` for role/action and manifest-wiring checks. See the
[current report](docs/multi-file-sharing.md) for the complete verification and manual flow.
