# PB-09 / PB-10 — Lazy shared folders and native document identity

Sources: [PB-09 — Lazy shared file tree and file loading](https://app.notion.com/p/4174e873fb8c81afbeeecf46053c0ce3),
[PB-10 — Remote editor identity and buffer subscriptions](https://app.notion.com/p/4174e873fb8c8132a759d87687d16a54),
[architecture proposal](https://app.notion.com/p/4174e873fb8c8166a2eae2fbcc0bb070),
and [native flows design](https://app.notion.com/p/4174e873fb8c81a7bf83cec976c770f1).

## What changed

- **PairBridge activity-bar icon → Shared Files** is a native VS Code Tree View.
  Each peer's reviewed folder appears under their display name and session identity.
  Expanding a directory fetches one bounded page of metadata. Clicking a file
  fetches its content and opens a native read-only tab. No repository upload or
  recursive remote inventory is performed.
- Folder review now explicitly says it **exposes allowed names/paths for browsing**.
  Confirming a root authorizes its allowed saved files; individual Share commands
  are optional shortcuts. This updates PB-07/08's selected-file-only behavior.
- Both approved participants can review their own folder and expose it independently.
  Creating a session never grants access to a joining participant's folder.
  A guest can view without exposing any folder.
- `[Shared]` in the tab name distinguishes remote documents. Their URI includes
  session, owner, scope, file and lifecycle generation. The status bar and file
  decoration show owner/session, read-only and Live/Unavailable state. Display
  names are participant-supplied labels, not authenticated account identities.
- Opening reads the owner's **current editor buffer**, including unsaved changes.
  Live updates preserve the viewer's focus. The owner need not keep the source
  visible or follow the viewer's navigation.
- A second tab for the same document shares its subscription. Closing one tab
  keeps it live; closing the final tab unsubscribes and discards the provider's
  snapshot. For a tree-loaded file, relay cache and owner watch resources are also
  released. Reopening, including native cached-URI navigation, reads fresh content.
- **Stop Sharing Folder** withdraws your reviewed folder and its active files.
  **Refresh Shared Files** reloads directory metadata. Existing selected-file
  commands remain available, including explicit untitled-buffer sharing.

## Request flow and responsibilities

1. Owner confirms a reviewed root. `scope.set` carries policy, basename label and
   browsing consent, never the owner's absolute root path. Approved peers receive
   `scope.available`, without an inventory or content.
2. Viewer expands a directory: `tree.list` → relay checks current membership and
   scope → `source.request` to the owner → owner checks root identity, exclusions,
   directory identity and bounded pagination → `source.result` → `tree.entries`.
3. Viewer clicks a listed file: `file.read` uses opaque file ID/generation, not an
   arbitrary disk path. Owner resolves the ID against previously exposed metadata
   or an explicitly selected file, rechecks physical identity and policy, then
   reads a dirty buffer in preference to disk. Relay validates the result identity,
   policy and quotas before subscribing and returning `document.snapshot`.
4. Open buffers use the existing coalesced snapshot queue. Last-tab
   `file.unsubscribe` releases an on-demand buffer with `source.release`.
5. Scope replacement/clear, leave, revoke, disconnect and end invalidate resource
   access and settle pending reads. Late owner replies cannot restore old access.

Important files:

| File | Responsibility |
| --- | --- |
| `src/sharedTree.ts` | Native nodes, lazy expansion, pagination, empty/loading/error/retry states |
| `src/sharedFolderCatalog.ts` | Bounded metadata identities, safe directory traversal, no content loading |
| `src/fileSharing.ts` | Owner reads, dirty buffers, opened-file watchers and subscription lifetime |
| `src/sharedDocumentProvider.ts` | Native read-only content, resource URI and cached snapshot invalidation |
| `src/remoteEditorIdentity.ts` | Native tab decorations and active-document status |
| `src/sessionClient.ts` | Remote scope catalogue and typed request/push handling |
| `src/sessionCommands.ts` / `package.json` | View, commands, welcome actions and explicit folder consent |
| `packages/protocol/src/index.ts` | Validated tree/source messages and resource limits |
| `packages/server/src/sessionManager.ts` / `relay.ts` | Authorized asynchronous routing, bounded caches and cleanup |

## Rules and limits

PB-08 exclusions apply independently at owner and relay. Sensitive names, generated
paths by default, imported root .gitignore rules, custom exclusions, symlinks,
outside-root access, binary content and oversized files remain protected.
Unknown binary formats can appear as text candidates in metadata; opening them
returns an unsupported-file error without exposing their contents.

- 100 exposed entries per page; at most 1,000 new physical entries scanned per
  page; 10,000 physical entries per directory and 10,000 metadata identities per
  reviewed owner scope. Over-limit directories return an actionable error.
- 256 KiB UTF-8 per document, 10 active buffers per owner (including retained
  selected shares), 10 live subscriptions per viewer. Closing a tree-loaded tab
  frees capacity for another file; explicitly selected shares remain retained
  until stopped, as before.
- At most 8 pending source reads per viewer / 200 relay-wide; owner response timeout
  3.5 seconds, inside the existing 5-second client acknowledgement timeout.
- Existing frame, connection, invite and request-rate limits still apply.
- Tree pages are positional, not filesystem snapshots. Refresh after filesystem
  changes; automatic create/rename/delete tree maintenance belongs to PB-11.
- Transport remains the ephemeral single relay. No persistence, authentication,
  editing permissions or encryption claim was added. Already copied or received
  text cannot be recalled.

The protocol remains v2 with additional validated messages. **Restart both clients
and the relay together**; older PB-07/08 builds do not understand the new messages.

## Verification evidence

Environment: Linux x64, installed VS Code 1.146.0, Node v20.20.0, pnpm 10.34.4.

**178 automated cases passed: 136 Node tests + 42 native VS Code tests.** Compile,
lint and whitespace checks passed. New tests are in
`packages/server/src/test/pb0910.test.ts`, `src/test/pb0910.test.ts` and
`src/test/pb0910Guest.ts`; the guest helper is launched as a separate native
VS Code process with an isolated profile, not as a second client in one editor.

| Check | Evidence |
| --- | --- |
| No content on metadata browsing | Owner has no loaded source documents after guest browses root, subdirectory, empty folder and all 235 paginated files |
| Bounded large directory | Three metadata pages expose all 235 entries with distinct opaque IDs |
| Empty/loading/error states | Distinct provider rows, bounded completion and retry action for denied directory |
| Authorization and malformed input | Pending/outsider/old-scope reads denied; malformed directory IDs/cursors/fields rejected; guessed file IDs fail |
| Policy and identity | Excluded metadata and mismatched snapshot identities rejected; secret/generated/ignored/huge/symlink names hidden |
| Native TSX editor | Correct language ID, `[Shared]` URI, normal selection, actual Copy command/clipboard, typing and paste blocked, no dirty backing file |
| Unsaved source and focus | Current dirty buffer fetched before first open; later edits update same document without stealing local focus |
| Tab lifetime | Closing one of two native tabs keeps updates; final close releases owner buffer; native cached URI reopening fetches latest dirty content |
| Bidirectional sharing | Guest reviews own root and exposes an unsaved buffer to host without individual Share commands |
| Session isolation | End invalidates old documents; joining a second session with same relative path produces a different URI and no old content restoration |
| Cleanup and bounds | Clear/leave/end/disconnect cancel pending reads; late replies denied; timeout settles; 10-file quota releases capacity on close |

An additional isolated **actual UI walkthrough** exercised Start Session → workspace
selection → explicit folder-review consent → Join Session → waiting → host approval
→ Browse Shared Files → expand folder/subfolder → click file. The observed native
tab displayed `[Shared] demo.ts`, TypeScript coloring and owner/read-only/live
status. Ending that session cleared the tree and showed the native document as
unavailable. These observations are separate from the automated case count.

The first native run exposed a binary-error classification issue, which was fixed.
A repeated-run startup race in the test harness was also corrected: it now awaits
normal extension activation before registering its isolated document provider.
The full 42-case native suite and an additional fresh-profile end-to-end repeat
both passed after that correction.
All checks above describe the final implementation. No user window was closed;
UI test windows, relay and temporary profiles were separately created and removed.

To repeat automated checks from the repository:

```sh
pnpm run compile
pnpm run lint
pnpm run test:protocol
pnpm run test:policy
pnpm test
```

`pnpm test` normally uses the VS Code test runner's configured build. Verification
here used its `useInstallation.fromPath` option with the installed VS Code executable
and isolated `/tmp` user-data/extensions directories, avoiding a download. Linux
GUI and permission to bind loopback ports are required for native/relay tests.

## Your F5 test flow

1. Save your own unsaved work. Stop old debugging and the old relay. From the
   source workspace run `pnpm install --frozen-lockfile`, then `pnpm run server`.
2. Choose **PB-03: Two Participants**, press F5. Expect the original source window
   plus two development windows. Both development windows can create/save local
   files; on Linux the second uses the in-window file/folder picker.
3. In the first development window run **PairBridge: Start Session**. Select your
   test project folder, read the exposure/exclusions review, confirm and enter a
   display name. Copy its invite code.
4. In the second run **Join Session**. In the first use **Review Join Requests →
   Approve**. The guest does not need to share a folder to view the host's code.
5. Open the PairBridge activity-bar icon, or **Browse Shared Files**. Expand the
   peer root and folders, click any allowed file, and use **Load more…** on a
   directory with over 100 exposed entries. Check `[Shared]`, read-only/Live and
   syntax highlighting. Select/copy; verify typing/pasting cannot change it.
6. Keep a local editable file beside the shared tab. Edit the owner's source
   without saving: the viewer updates and keeps its current focus. Open several
   files and navigate independently.
7. Close/reopen one remote tab. With two tabs of the same remote URI, close one,
   then both; reopen and confirm latest content. The automated suite also checks
   that only the final close releases the subscription.
8. In the guest use **Select and Review Sharing Folder**, confirm a different
   test project. The host now browses that guest-owned folder in the same way.
   Create/save a local file inside it and refresh the peer tree to see it.
9. Try an empty directory, excluded files and an unsupported binary file. Use
   Refresh or the error row's retry action when appropriate. Changing exclusions
   requires a fresh root review. Use **Stop Sharing Folder** to withdraw only
   your own exposure, then verify leave/end cleanup.

Pending environment coverage: Windows/macOS UI, accessibility/screen-reader and
full keyboard-only usability review, two physical computers and deployed TLS relay.
The session controls continue to use native commands/welcome actions; full session
management UI and PB-11 lifecycle automation are outside these two steps.
