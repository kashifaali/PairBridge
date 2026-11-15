# PB-04 — Bidirectional selected-file live view

## Current behavior update

This original PB-04 report describes the earlier single-file experiment. The
[multi-file sharing report](multi-file-sharing.md) supersedes its one-file limit,
replacement behavior, and command flow. Existing shares now remain when adding files.

This records the PB-04 milestone. [PB-05](pb-05-experiments.md) adds canonical
source-boundary/exclusion checks, bounded coalescing and explicit resync.

Source: [PB-04 task](https://app.notion.com/p/4174e873fb8c814d8eace22f18d61170).
The task's older host/guest wording is interpreted with the agreed product model:
either approved participant may share their own selected file. Session host and
file owner are independent roles. Shared documents are read-only to viewers;
permission-based editing remains future work.

## Try it

**Restart the relay and both development windows after this update.** A previously
running PB-03 relay has the older contract loaded and cannot handle file-sharing
messages. Stop debugging, close the old development windows, stop the relay with
Ctrl+C, then:

1. From the source repository, run `pnpm run server` and keep it running.
2. Select **PB-03: Two Participants** in Run and Debug and press F5. Its corrected
   launcher still opens the original workspace plus two development windows.
3. In one development window run **PairBridge: Start Session**, copy its invite.
   In the other run **Join Session**. The host approves through **Review Join Requests**.
4. In either development window open a local text/code file using File → Open File.
   Change some text without saving, keep that editor active, then run
   **PairBridge: Share Current File**.
5. In the other development window click **Open Shared File** in the notification,
   or run **PairBridge: Open Shared File**. The file opens beside the current text
   editor where possible, using the owner's language mode.
6. Type in the owner's original local editor. The viewer's existing tab updates
   automatically, normally after about 300 ms of idle typing plus transport time.
   Do not use **Update Demo Shared File**; that remains the separate PB-01 demo.
7. Select and copy a snippet in the shared tab, then paste it into your own local
   editable file. Typing/pasting/deleting inside the shared tab should be blocked.
8. Reverse the roles: the joining participant opens their own local file and uses
   **Share Current File**; the session host uses **Open Shared File**. Both may
   share one file each at the same time.
9. The owner can run **Stop Sharing**. The viewer's tab displays an unavailable
   message, and that source can no longer be opened/subscribed to. Sharing another
   file replaces that owner's previous share. The other participant's own share
   is unaffected.
10. Close the viewer tab, edit on the owner, then reopen with **Open Shared File**;
    it should show the latest buffer. End/leave the session and confirm sharing
    stops. Already copied text cannot be recalled.

No workspace folder is required in the development windows. Sharing a `file:`
text document or an untitled editor is supported. There is no remote file browser;
the open command offers only explicitly shared file metadata.

## Changes and flow

| Location | Responsibility |
| --- | --- |
| `src/fileSharing.ts` | Capture the selected editor's current buffer; coalesce changes; stop/unshare; open/unsubscribe remote documents |
| `src/sharedDocumentProvider.ts` | In-memory native read-only documents, lifecycle/revision validation, refresh and invalidation |
| `src/sessionClient.ts` | Shared-file metadata catalogue and validated file events for replies/pushes |
| `src/sessionCommands.ts`, `package.json` | Three new commands and file-available notification |
| `packages/protocol/src/index.ts` | Strict share/unshare/availability/ack schemas and inferred shared metadata type |
| `packages/server/src/sessionManager.ts` | Explicit owner-scoped sharing registry, snapshots, subscriptions, read/publish authorization and cleanup |
| `packages/server/src/relay.ts` | A bounded 2 MiB frame cap to allow JSON-escaped text within the existing 256 KiB content cap |
| Protocol/server/native-editor tests | Both ownership directions, selected unsaved text, live updates, scope, ordering and lifecycle checks |

The selected owner sends `file.share` with the initial complete buffer snapshot.
The relay verifies current membership and that `ownerId` matches the trusted
connection. It stores at most one file per owner in the current session and sends
`file.available` metadata to the approved peer. Pending/unrelated connections
receive no catalogue or content. Approval does not create any file share.

Opening (`file.open` / `file.subscribe`) rechecks membership and the exact shared
resource, adds a subscription and returns the latest complete snapshot. Source
changes send `document.snapshot`; the relay validates the owner, file lifecycle
and metadata, stores only newer revisions and forwards only to current approved
subscribers. Replies acknowledge the applied revision through `sync.ack`.

The viewer independently rejects older/equal revisions and unknown lifecycle
identities. It uses `pairbridge-shared:` URIs with session, owner, file and generation
identity, registered through `TextDocumentContentProvider`. PB-01's `pairbridge:`
provider remains unchanged. No local backing file is saved for the remote tab.

Closing the last viewer tab sends `file.unsubscribe`. Reopening fetches the latest
snapshot even if updates happened while closed. Stop/replacement/owner departure
removes the server share and subscriptions; received tabs are invalidated. Session
end/revoke/disconnect clears relevant scopes and client caches. Read-only is native
editor-input behavior; other extensions can still modify editor documents through
APIs, and selected/copied content is not revocable.

## Bounds and limitations

- One selected text file per owner, with the existing one-host/one-approved-peer
  session limit. Either participant has the same ability to share their own file.
- Each share gets fresh file/lifecycle IDs and starts at revision 1. File identity
  is not an absolute local path. Only the filename is sent as relative display
  metadata; the server never reads paths or browses the owner's filesystem.
- Full snapshots include unsaved text and empty files. The existing content limit
  is 256 KiB of UTF-8 bytes. NUL-containing binary-like source is rejected by the
  extension. If a live buffer grows too large, sharing stops and the owner is told.
- Changes are coalesced with a 300 ms debounce; one snapshot request is in flight
  at a time and subsequent changes collapse to the latest buffer. This is not
  simultaneous editing or incremental patch synchronization.
- Source text-document closure stops its share. Save As, rename/delete tracking,
  changing document language/lifecycle, and automatic reconnect/resync are not
  advanced lifecycle features in PB-04; explicitly stop and re-share when needed.
- Open documents can refresh asynchronously. A cached reopened tab may briefly
  show its last version before its content-provider change event is processed.
- Native selection/copy is available; copying to a local editor or Save As makes
  an independent copy. No permission-based editing, cursor following, shared tree,
  accounts, database, deployment, persistence, or cross-computer setup was added.
- The loopback relay can see plaintext source in memory while it is shared. This
  does not add end-to-end encryption or a production privacy claim. Restarting
  the relay loses all session/share state.

## Verification

Commands: `pnpm run compile`, `pnpm run typecheck`, `pnpm run lint`,
`pnpm run test:protocol`, `pnpm test`.

Observed checks:

- **59 protocol/server tests passed**, including strict new message fields,
  pending/unrelated viewer denial, owner impersonation, explicit scope in both
  directions, metadata without content, subscription routing, stale/duplicate
  revisions, generation mismatches, unsubscribe/reopen, replacement/stop and revoke.
- **12 VS Code-host tests passed** on installed VS Code 1.145.2: both ownership
  directions captured real dirty editor buffers while disk content stayed unchanged;
  edits streamed through the real relay. Native TSX mode, blocked native typing,
  selection API, local editor beside remote, same-tab updates, focus preservation,
  stale revisions, latest-content reopen and unavailable text after stopping passed.
  PB-01/PB-02/PB-03 regressions were included.
- Native tests used a temporary configuration targeting the installed VS Code and
  isolated profile. Local sockets/desktop tests required leaving the execution
  sandbox. The default test runner's download path was not exercised.

Pending manual checks: actual two-window Command Palette/pickers/notifications,
visual syntax colours, physical keyboard/paste restrictions, clipboard copying to
an editable local file, and both-direction sharing simultaneously through the UI.
The automated client/editor checks do not claim these interactions were manually
observed. Existing uncommitted work was retained; no commits, pushes, publications,
or GitHub/Notion modifications were made.
