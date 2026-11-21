# PB-12 / PB-13 — Recovery and access cleanup

Implemented against [PB-12](https://app.notion.com/p/4174e873fb8c81b09869f681b65fd511)
and [PB-13](https://app.notion.com/p/4174e873fb8c8185a5ead19f379f6698).
This remains a local relay MVP with one creator and one approved participant.
Both can own and share files; creating the session gives no access to the other person's unreviewed folder.

## Changes

- **PairBridge: Reconnect and Request Approval** appears after an approved guest loses transport, while the extension remains running. It reconnects to the same relay and sends a new join request using the earlier invite. The host must approve again. No request or permission is silently replayed.
- After approval, still-open shared tabs get a full current snapshot and a new subscription. Exact session, owner, scope, file and generation must still be valid. Closed tabs are not reopened; focus stays where it was. Recovery keeps at most ten metadata bookmarks and no old content. A changed/removed scope or file stays unavailable; browse the current tree instead.
- The guest's own reviewed folder and selected shares are cleared on loss. They must review their own folder again to resume sharing it.
- **PairBridge: Revoke Participant Access** is available only to a host with an approved participant. It names that participant and offers Revoke/Cancel. Revocation withdraws guest-owned sharing as well as the guest's access to host-owned sharing. Host-owned exposure remains reviewed for that session.
- Session status distinguishes disconnected, access revoked, left, ended and rejected. Shared editor status reflects the terminal reason and never labels invalidated content Live.
- Acknowledgements now validate operation type and matching identity fields, as well as request ID. Invalid acknowledgements close the connection. Unknown results after the five-second acknowledgement timeout close authority; mutating actions are not retried automatically.
- Delayed approvals from older join attempts cannot authorize a newer pending request. Old connection replies cannot restore a later connection's state or clear its recovered content.
- Revision watermarks survive content suspension. An older full read cannot replace a newer live update. Owner catalogue revisions remain monotonic after lazy buffers are released on final unsubscribe.
- The relay rechecks subscription capacity when an asynchronous read completes. Existing revoke/leave/end cleanup cancels pending reads, subscriptions and source routing; focused regressions now exercise all eight pending slots, late results and subsequent denied retries.

## Recovery and restart rules

| Situation | Result |
| --- | --- |
| Guest transport lost; host still online | Guest sees unavailable text and Disconnected status. Reconnect command requests fresh approval, then valid open tabs fetch full current content. |
| Invite expired/refreshed during loss | Recovery fails safely. Ask the host for its current invite and use Join Session. |
| Owner changed scope/file while guest was offline | Old identities remain unavailable after approval. Browse the new tree. |
| Guest was revoked or chose Leave | Recovery shortcut is cleared. Ordinary Join Session needs a fresh request and host approval. |
| Host transport lost | The ephemeral session ends; start a new session and distribute its new invite. |
| Relay restart | All sessions, memberships, invites and cached source content are gone. Create/join a new session and review folders again. |
| Extension/window reload or restart | In-memory recovery is gone. Join normally; the previous approvals and folder review are not restored. |
| End Session | All pending/approved memberships and the invite are invalidated, in both sharing directions. Old tabs stay unavailable. |

Shared text already copied to a clipboard, saved, photographed or otherwise received cannot be recalled. Cleanup stops further access and removes PairBridge's live content; it does not promise erasure of external copies or forensic memory erasure inside VS Code.

## Focused verification

Verified on 2026-11-21:

- Compile and TypeScript typecheck: passed.
- Lint: zero errors; nine pre-existing curly-brace warnings in PB-11 test files. No new warnings from this step.
- Focused Node tests: **41 passed, zero failures**.
- Focused native VS Code tests and connected regressions: **29 passed, zero failures**.
- **70 distinct focused cases passed**; the full project suite was not rerun.
- `git diff --check`: passed.

[Machine-readable results](pb-12-13-test-results.json) record the commands, counts and remaining manual checks. Temporary detailed logs for this session are `/tmp/pb1213-node.log`, `/tmp/pb1213-native-final.log` and `/tmp/pb1213-lint-final.log`.

Focused Node command, after `pnpm run compile`:

```sh
node --test packages/server/out/test/pb1213.test.js packages/server/out/test/pb11.test.js packages/server/out/test/pb0910.test.js out/experiments/sessionActions.test.js
```

Native integration command using the existing runner:

```sh
pnpm exec vscode-test --grep 'PB-12/13|PB-12 on-demand|PB-03 extension session client|PB-05 E2/E3/E4|PB-11 native lifecycle|PB-09/PB-10 lazy tree'
```

This machine's run uses installed VS Code 1.147.0, a separate temporary profile, and sequential native tests. Native cases include real editor documents, transport interruption, reapproval, latest snapshot/subscription restoration, held and malformed acknowledgements, revoke in both file ownership directions, delayed approval/update rejection, owner lazy revisions and server restart. PB-09/10 and PB-11 regressions use separate VS Code processes for the two participants, including copy/read-only checks, dirty updates, final-tab release, native reopen and renames in both directions.

The old PB-09/10 test's hardcoded first-group focus was corrected: it now focuses the active shared group, asserts its identity, and checks that the unrelated local document is unchanged after type/paste. Native document refresh assertions wait for VS Code's change event to settle.

These runs cover the changed areas and connected regressions; the entire project suite was not rerun for this step. Human F5 command-picker/status walkthrough and other operating systems remain pending. VS Code logs may contain unrelated agent startup/shutdown and temporary watcher messages; passing tests do not mean those logs are empty.

## Manual F5 flow

1. Stop old debug runs and the old relay. In the repository terminal run `pnpm run server`.
2. Choose **PB-03: Two Participants**, then **F5**. Use the two Extension Development Host windows as the participants; keep the repository window for debugging.
3. Host: **Start Session**, select/review a synthetic folder, then **Copy Invite Code**. Guest: **Join Session**. Host: **Review Join Requests → Approve**.
4. Open a host file from the guest's PairBridge sidebar. Guest can separately **Select and Review Sharing Folder**; host can browse that folder. Edit each owner's local file and confirm the other window updates read-only. Keep a local editable file alongside it.
5. Host: **Revoke Participant Access → Revoke access**. Guest must show Access revoked and unavailable shared content. Host's open guest-owned documents must also become unavailable. A copied snippet remains on the clipboard. No reconnect shortcut should appear for a revoked guest.
6. Guest: **Join Session** again. Before approval there is no file access. After approval browse current host files. Guest must review its own sharing folder again to expose it.
7. Guest: **Leave Session**. Its sidebar/subscriptions/sharing clear; host remains Host. Rejoin/approve once more, then host **End Session**. Both windows should show Session ended and old shared tabs unavailable. The old invite must fail.
8. Create another session, join/approve, then stop/restart the relay. Old content must not become live and the old invite must fail. Create a new session, use its new invite and review folders again.
9. For a naturally occurring guest-only transport interruption, keep its extension window running. Use **Reconnect and Request Approval**, approve from the host, and check that valid open tabs refresh to the latest source buffer without taking focus. This exact interruption is injected by the automated tests. Closing/reloading the guest window instead tests extension restart, where normal Join Session is required.

No server persistence, authentication, automatic host recovery, editing access, deployment or publishing was added. The existing read-only tree/editor and local pnpm scaffold remain in use.
