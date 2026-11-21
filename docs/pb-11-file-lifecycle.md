# PB-11 — Shared file lifecycle

Source: [PB-11](https://app.notion.com/p/4174e873fb8c81f9b95cda94070975c2).

## Behavior

Both participants receive automatic native tree invalidation when allowed files or
folders are created/deleted within the other owner's reviewed root. Notifications
are coalesced over 200 ms, carry only affected opaque identities, never paths/content, and are authorized by current
membership and owner scope. Directory listings remain lazy and bounded.

VS Code Explorer/WorkspaceEdit rename and move operations preserve captured dirty
text and map affected open shared documents to a replacement native tab. Directory
renames handle active descendant files as well. The old resource is withdrawn;
the replacement has a fresh file ID/generation. This deliberately uses a new
lifecycle rather than mutating an existing URI's meaning. Delayed old snapshots
cannot overwrite the replacement. A viewer focused on another local document is
restored to it after the automatic transition.

Moves outside the reviewed root or into excluded names withdraw access instead of
following the source. Deleted files are removed from the tree and open remote
content becomes unavailable. Same-path recreation receives a new identity; it
cannot reuse stale catalogue mappings. Physical checks include device, inode and
birth time. If a deleted file leaves a dirty orphan buffer, that buffer cannot be
served as the recreated file: the owner must explicitly save/reload/close it.

On-demand rename preserves the on-demand lifetime: final close releases the
replacement's resources; reopening resolves its current authorized contents.
Selected-file shares retain their prior explicit lifetime.

## Implementation

- `src/fileSharing.ts`: root create/delete watcher, VS Code rename capture,
  dirty-buffer preservation, serialized lifecycle work, relocation following,
  cancellation/cleanup and dirty-orphan guard.
- `src/sharedFolderCatalog.ts` / `sharingPolicy.ts`: invalidated path/subtree IDs,
  replacement registration and physical birth-time identity checks.
- `packages/protocol/src/index.ts`: strict `tree.changed`, `file.relocate` and
  `file.relocated` envelopes.
- `packages/server/src/sessionManager.ts`: connection-derived owner authorization,
  replacement validation, peer routing and cancellation of pending old reads.
- `src/sessionClient.ts` / `sharedTree.ts`: lifecycle notifications and lazy native
  tree refresh. No source repository upload, editing permission or dependency added.

The final two-process tests also caught and fixed over-broad invalidation: unrelated
creation events no longer cancel authorized file reads. Deleted opaque identities
still cancel their pending reads and invalidate retained relay resources. A bounded
viewer open-intent record handles relocation notifications that arrive before the
native tab list has finished updating.

The wire contract adds messages to v2. Restart the relay and both development
windows together; older builds do not implement these lifecycle messages.

## Verification

**142 Node tests and 44 native VS Code tests passed**, including existing two-process
PB-07/08 and PB-09/10 flows. The focused two-process PB-11 repeat also passed in
both owner directions. Compile and lint passed. No production or Marketplace build
was published.

New Node coverage in `packages/server/src/test/pb11.test.ts` checks:

- approved/current-scope owner authorization for tree changes;
- invalidating held directory requests and rejecting late replies;
- validated replacement routing, forged-owner denial, old-snapshot rejection;
- cancelling held reads when a file is unshared/deleted.

Native `src/test/pb11.test.ts` / `pb11Participant.ts` exercise two independent VS Code processes, real relay and native editor APIs for
both host-owned and guest-owned sources:

- actual create notifications and tree contents;
- dirty-file rename, replacement tab/text and retired-snapshot rejection;
- open-file deletion and same-path recreation with different identity;
- excluded creations/moves;
- on-demand rename, close and native cached-URI reopen;
- directory rename with a dirty child and outside-root move;
- a guard against serving a deleted dirty orphan as a recreated resource is implemented; its human save/reload UX remains part of the manual checks.

Recorded environment: Linux x64, installed VS Code **1.147.0**. Native runs used
isolated temporary profiles; the full final run disabled VS Code local history in
its test profile to avoid background history-copy races when fixtures are deleted.
The old PB-09 copy test now explicitly focuses the native shared editor before
opening a local editable buffer, avoiding testing a copy from the wrong editor.
Some fixture runs emitted VS Code watcher/history teardown warnings; these are
not claimed as clean logs or additional successful product checks.

## F5 manual test

1. Save work, stop old debug windows/relay, run `pnpm run server`, select
   **PB-03: Two Participants**, F5. Create/review a disposable root, join and approve.
2. In the viewer, expand the owner's folder. Create/save an allowed file in the
   owner window: it should appear without pressing Refresh.
3. Open it in the viewer. Edit it unsaved in the owner, then rename using the
   owner's VS Code Explorer. Check the viewer's new `[Shared]` tab and dirty text.
4. Rename its containing directory. Check descendant paths in the tree and the
   open document mapping. The viewer remains read-only and controls its own focus.
5. Delete an open file. Confirm unavailable content and removal from the tree.
   Recreate the same path; open it again and check only the new content appears.
6. Create `.env`, or move an exposed file into an excluded name/outside the root.
   It must not become exposed; the previous document becomes unavailable.
7. Repeat from guest to host. Close/reopen an on-demand renamed tab to verify its
   subscription lifetime. Test stop sharing/leave/end normally.

## Boundaries and pending checks

Automatic tab retargeting uses VS Code rename events (Explorer/WorkspaceEdit).
External terminal/file-manager renames are safely observed as delete/create:
old content is unavailable and the new allowed path is browsable, but an atomic
rename relationship and automatic tab retarget are not inferred outside VS Code.
Use Refresh if native filesystem notifications are unavailable or excluded by the
editor's watcher configuration. Watcher registration is asynchronous; fixture
setup waits for it, and the first lazy listing always reads current directory state.

The automated suite exercises native APIs and real sockets; a human F5/Explorer
walkthrough of PB-11, Windows/macOS, network filesystems and two physical machines
remain pending. Automatic reconnect and richer lifecycle/recovery UX are later
work. Existing read-only consent, exclusions and operational limits still apply.
