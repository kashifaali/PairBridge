# Multiple selected files and session-aware commands

> Historical milestone snapshot. The [PB-07/08 guide](pb-07-08-sharing-scope.md) supersedes earlier implicit-root authorization, symlink policy, and protocol-v1 instructions.

Local implementation update, 15 November 2026. This supersedes the earlier
one-file-per-owner experiment; it does not mark the PB-06 manual demo complete.

## What changed

- Command Palette visibility follows idle, pending, host and approved-guest state.
  Start/Join disappear in a session; Copy Invite and End belong to the host.
  Pending applicants get **Cancel Join Request**. Review Requests appears when
  the host has a pending request. Busy actions are disabled.
- File actions follow available files, owner capacity and the active editor.
  Share Current File accepts local/untitled buffers; Resync is for a currently
  authorized received document. Handler guards and relay authorization remain.
- **Share Files** opens a native multi-select dialog for either approved participant.
  Partial failures report failed files and the number successfully shared.
- Additional shares preserve existing files. Server and client catalogue entries
  use owner plus file ID, with separate generations, revisions and subscriptions.
- Open Shared File lists every available peer file. Multiple native read-only tabs
  reuse a remote editor group. Viewer focus stays independent of owner activity.
- Stop Sharing selects one owned file. Source-close, oversize or policy failure
  stops only that file. Leave/revoke/disconnect removes all departed-owner files
  and subscriptions; host end/disconnect clears the whole session.
- Re-sharing an open local buffer does not duplicate it. Untitled buffers have
  distinct names. Outside-root errors explain the participant-window setup.
- Selected source tabs are pinned as normal editable tabs, so opening another
  preview cannot silently unload an earlier shared source.

The earlier guest report did not include an exact error or reproducible UI sequence,
so its historical cause is not confirmed. The previous backend already accepted
approved-guest ownership. This update adds the explicit file-picker entry point,
correct action availability, clearer root guidance and native regressions for
three guest-owned buffers and their edits. Local file creation remains native
VS Code functionality. Received tabs stay read-only.

## Limits

**10 explicitly selected files per owner, 256 KiB UTF-8 per file**, enforced by
both controller and relay. Root/exclusion protection applies equally to both owners.
A fair FIFO dirty-file set uses one in-flight live snapshot and a 300 ms coalescing
window across the owner. Other dirty files receive a turn during continuous typing;
several dirty files may take several windows to flush. This stays bounded under
the existing 50 requests/five seconds budget; shares/opens/control actions also count.
These are local prototype limits, not production capacity or WAN latency guarantees.

No automatic folder sharing, editing access, cursor following, sidebar/webview,
persistence, automatic reconnect or deployment was added. Existing protocol-v1
payload shapes remain; restart relay and both development windows together.

## Automated verification

Final results: **109 test cases passed**, with no failed assertions:

| Check | Result |
| --- | --- |
| Protocol/server (including real loopback relay) | 66 passed |
| Role/action matrix and command manifest wiring | 8 passed |
| Filesystem policy | 5 passed |
| Native VS Code-host integration | 30 passed |
| Compile, typecheck, ESLint, patch whitespace | Passed |

Tests cover:

- Three files in either direction; colliding file IDs remain isolated by owner.
- Per-file update/unshare, capacity/slot release and all-file lifecycle cleanup.
- Native dirty-buffer capture, three simultaneous read-only tabs, independent
  viewer focus, individual stop and session invalidation.
- One failing live file leaving other shares alive; fair queue convergence while
  another file receives continuous edits.
- Role/action matrix and manifest command visibility/enablement wiring.
- Existing PB-01 through PB-05 regressions, policy, resync, stale generations,
  revoked/late replies and interrupted transport.

~~~sh
pnpm run compile
pnpm run typecheck
pnpm run lint
pnpm run test:commands
pnpm run test:policy
pnpm run test:protocol
pnpm test
~~~

Native checks use installed VS Code 1.145.2 with an isolated profile and temporary
runner configuration. The default runner download path was not tested. Command
policy/manifest wiring are automated; visual palette presentation, native file
dialog interaction, physical clipboard and the F5 flow remain manual checks.
The temporary runner configuration was removed after verification. Earlier runner
attempts failed because its config was outside dependency resolution and overrode
test discovery; using the existing repository discovery corrected the harness.
Native teardown now closes editors before unregistering content providers; the
final run no longer logged the queued-refresh unsupported-scheme warning.

Visibility uses VS Code's standard [command menu/context and enablement APIs](https://code.visualstudio.com/api/extension-guides/command).

## Manual flow

**0 — Setup.** Stop old debugging (Shift+F5) and relay (Ctrl+C). Prepare two
disposable folders, one per participant, each containing three small TypeScript
files with distinguishable text. In the source repository run **pnpm run server**.
Select **PB-03: Two Participants**, then F5. Expect the original window plus two
Extension Development Host windows, three total. Open each participant's own folder
before joining, or set its effective **pairbridge.shareRoot** to that folder's
absolute path. A dummy workspace does not authorize arbitrary saved files.

**1 — Commands and approval.** Before a session, expect Start/Join/Show Status;
host/member management and file actions should be absent. Independent demo commands
remain. A starts: Start/Join disappear, Copy Invite/End appear. B joins: Cancel Join
Request appears while pending, sharing/host actions do not. Reject once, rejoin and
cancel once, then rejoin/approve. Approved B gets Leave Session and Share Files,
with no Start/Join/Copy Invite/End. A's pending-request action clears when requests clear.

**2 — Three host files.** A runs Share Files and multi-selects its three files.
B runs Open Shared File and should see all three. Open files 2, 1 and 3; all tabs
remain. B stays on file 3 while A edits file 1 without saving. B's focus stays put;
switching to received file 1 shows the edit. Test selection/copy into a local
editable buffer, and blocked typing/paste/delete in received tabs. No remote dirty
marker or Save prompt should appear.

**3 — Guest ownership.** B selects its own three local files through Share Files.
A opens them; both directions remain live. B edits each original without saving.
Also test B's native new-file route: Ctrl+N / File: New Text File, enter synthetic
text, then Share Current File after approval. A should see this additional share.
Do not create/edit inside the received host tab. If a saved source is outside-root,
inspect B's effective workspace/shareRoot and record the exact error.

**4 — Independent lifecycle.** A runs Stop Sharing and selects file 2. Only B's
file-2 view becomes unavailable; files 1/3 and B's shares stay live. A explicitly
re-shares file 2; B opens its new lifecycle. B closes received file 1, A edits it,
B reopens from the list: latest text and further updates should work. Resync is
available for an authorized received tab, absent on a local tab. Already-shared local
sources should not offer duplicate sharing.

**5 — Leave/end/disconnect.** B leaves: every B-owned file disappears from A;
B's received views become unavailable. A remains Host and retains its files.
B rejoins with fresh approval and can open A's current list; B must explicitly
re-share its own files. A ends: all views clear, idle commands return, old invite
fails. Repeat with a fresh session, then stop/restart the relay; obtain fresh
session/invite/approval and explicitly share again.

Record each phase **Pass / Fail / Pending**, with window, command, exact error
and expected versus actual behavior. All physical/manual rows remain Pending
until someone performs them. The historical review guide retains synthetic
exclusion/symlink/size fixture instructions; its old replacement and pending-Leave
flow is superseded by this guide.

## Boundaries

No dependencies added, commit, push, publication, deployment, GitHub or Notion write.
Existing unrelated work was preserved. Two physical machines, installed VSIX,
WAN/TLS, memory soak and exhaustive filesystem races remain unverified.
