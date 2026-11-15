# PB-03 — Sessions, joining and host approval

This records the PB-03 milestone. [PB-04](pb-04-sharing.md) adds explicitly
selected-file sharing; statements about no file sharing below describe PB-03.

Source: [PB-03 — Start, join and host approval](https://app.notion.com/p/4174e873fb8c819187bdd7d81ec402e5)
and the [architecture proposal](https://app.notion.com/p/4174e873fb8c8166a2eae2fbcc0bb070).
This implements the local prototype's session-membership flow. It does not
implement real file sharing; the PB-01 demo remains an independent simulation.

## What happens

1. Start the local relay with `pnpm run server`.
2. The creator runs **PairBridge: Start Session** and enters a display name.
   The relay assigns a participant ID, creates the session and generates a random
   32-character invite code. The creator becomes the session host.
3. Another participant runs **PairBridge: Join Session**, enters the invite and
   a display name. The relay records a **pending** request and notifies the host.
4. The host runs **PairBridge: Review Join Requests**, selects the applicant and
   chooses **Approve** or **Reject**. Dismissing the prompt leaves it pending.
5. Approval changes the applicant to **Joined**. Rejection clears the request and
   grants no membership. The status bar shows No session / Host / Awaiting approval
   / Joined and the host's pending-request count.
6. A pending or approved participant can run **Leave Session**. A host uses
   **End Session**. Ending invalidates the invite and clears approved and pending
   membership. Host disconnection also ends the session.

Approval gives membership only: it never shares the host's workspace or grants
access to another participant's files. The host and file owner remain separate
concepts; either participant may eventually share their own selected files.

## Try it with two editor windows

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm run server
```

Keep that terminal running. The relay should report
`http://127.0.0.1:43123`. No separately installed database is needed.

1. In the source workspace, select **PB-03: Two Participants** in Run and Debug,
   then press **F5**. The compound runs **PairBridge: watch** once and launches
   two Extension Development Host windows: the host uses the normal extension
   debugger; the second participant starts in a separate VS Code process with a
   temporary profile. You should have **three windows total**, including the
   original source workspace. Run session commands in the development windows,
   not the original source window.
   Use the compound, rather than launching its individual Host/Participant
   configurations without compiling first. The existing **Run Extension** entry
   is still available for single-window PB-01 experiments.
2. Choose either development window as host. Open the Command Palette and run
   **PairBridge: Start Session**. Enter a name. Click **Copy Invite Code**, or run
   **PairBridge: Copy Invite Code** later.
3. In the other development window, run **PairBridge: Join Session**, paste the
   code and enter another name. Confirm the status is **Awaiting approval**.
4. Back in the host window, click **Review Requests** in the notification or run
   **PairBridge: Review Join Requests**. Select the name and choose **Approve**.
5. Confirm the applicant's status becomes **Joined** and the host remains **Host**.
   There is deliberately no shared file tab from this approval.
6. Use **Leave Session** on the participant, then join again and try **Reject**.
   Try cancelling a pending request with **Leave Session** as well.
7. Use **End Session** on the host. The participant should return to **No session**;
   joining with the old code should fail.
8. Stop debugging when finished, then press `Ctrl+C` in the relay terminal.

The second participant's temporary profile is generated under ignored
`.vscode-test/manual-participant-*` and removed when that process exits. It is
not source code and stores no persistent PairBridge session membership. The
participant window runs the extension but is not attached to the source debugger;
the first development window still supports extension breakpoints.

If a previous run opened only one development window, press **Shift+F5** in the
original window, close any remaining development window, leave the relay terminal
running, then select **PB-03: Two Participants** and press **F5** again.

The `pairbridge.serverUrl` setting defaults to the loopback relay URL. If the
port is occupied, start the relay with `PAIRBRIDGE_PORT=43124 pnpm run server`
(Bash example) and set `pairbridge.serverUrl` to `http://127.0.0.1:43124` in both
development windows. The CLI binds to loopback; cross-computer testing, remote
hosting and TLS deployment are outside this local PB-03 implementation.

## Files changed and their purpose

| File | Purpose |
| --- | --- |
| `packages/server/src/sessionManager.ts` | In-memory sessions, invites, pending decisions, trusted membership and authorization checks |
| `packages/server/src/relay.ts` | Local HTTP + Socket.IO transport and connection cleanup |
| `packages/server/src/main.ts` | Relay command-line entry point and graceful shutdown |
| `packages/server/src/index.ts` | Exports the session manager, relay factory and existing protocol validator |
| `src/sessionClient.ts` | Validates relay replies/pushes, tracks client state and sends bounded requests |
| `src/sessionCommands.ts` | Native commands, input boxes, approval picker and status bar |
| `src/extension.ts` | Registers session commands alongside the unchanged PB-01 demo |
| `packages/protocol/src/index.ts` | Adds decision acknowledgements, cancellation/leave events and session error codes |
| `.vscode/launch.json`, `scripts/launch-participant.cjs` | Two-participant compound: normal host debugger plus an independent VS Code process for the second participant |
| Package manifests, lockfile, root TypeScript references | Socket.IO dependencies, local server command, dependency-ordered builds and test-only server import |
| Protocol/server/extension tests | Validate the contract, membership boundaries and real loopback client flows |

## State and authority

All session state is in relay memory. A live socket is assigned a fresh participant
ID by the server. Message payloads cannot choose a connection ID, participant ID
or role. `sessionId`, resource `ownerId` and target `participantId` are lookup
parameters, never credentials or proof of authority.

- Only the server-recorded host may approve, reject, end or revoke membership.
- Pending participants get `APPROVAL_REQUIRED` for reads/subscriptions and other
  membership-only actions. Unrelated connections get `NOT_AUTHORIZED`.
- Unknown sessions/invalid invites get `SESSION_NOT_FOUND`.
- After approval, file requests get `FILE_NOT_SHARED`: PB-03 has no shared-file
  registry and sends no source bytes. Client snapshots also cannot impersonate
  another owner.
- Leave/reject/revoke clears membership. A pending departure removes its request
  from the host's list. Guest departure frees the approved-guest slot. Host end
  or disconnect clears all session members, pending requests and the invite.
- There is no automatic reconnect, session restoration, request replay or content
  resync. After connection loss, start or join again. Relay restart loses sessions.
- Requests have a five-second reply timeout. An unknown outcome closes the client
  connection, which makes the server clean up membership; no action is silently
  retried. Transport shutdown of a broken connection can take a heartbeat timeout.

This prototype supports **one host + one approved participant** per session,
one session/pending request per connection, up to 16 pending requests per session,
100 sessions and 200 live connections. The transport bounds frames to 1 MiB and
disconnects a connection exceeding 50 requests per five-second window. These are
initial experiment limits, not production capacity claims. Pending requests have
no time-based expiry yet; they clear on decision, cancellation or disconnect.

Display names are self-reported, not authenticated identities. There are no user
accounts, database, persisted sessions or deployed transport. Invite generation
uses Node's cryptographic random bytes. The loopback prototype is not an
end-to-end encrypted or production authentication system.

## Protocol additions

All existing v1 envelopes remain strict. PB-03 adds these server events:

| Type | Payload | Use |
| --- | --- | --- |
| `session.approved` | `sessionId, joinRequestId, participantId` | Acknowledge host approval without changing the host's own role |
| `session.requestRejected` | `sessionId, joinRequestId` | Acknowledge the host's rejection decision |
| `session.joinCancelled` | `sessionId, joinRequestId` | Remove a departed pending applicant from the host's list |
| `session.left` | `sessionId, participantId` | Acknowledge departure and notify the host |

Existing `session.joined` / `session.rejected` pushes go to the applicant and keep
the original join request's correlation ID. Decision replies use the deciding
host's request ID. End/disconnect notifications need not correspond to a request
from the receiving peer. Acknowledgements and pushed messages share the same
Zod-validated server-message envelope.

Additional error codes: `ALREADY_IN_SESSION`, `SESSION_FULL`, `REQUEST_NOT_FOUND`.
`session.revoke` is supported and tested by the server contract; no participant
management sidebar or revoke UI was added in PB-03.

## Checks and remaining manual verification

Run `pnpm run compile`, `pnpm run typecheck`, `pnpm run lint`,
`pnpm run test:protocol` and `pnpm test`. Protocol/server tests include real
loopback sockets; they need permission to bind a local port, but no prestarted
relay. Extension tests start their own isolated relay as well.

Automated coverage includes valid invites, pending/approve/reject, invalid
invites/sessions, spoofed roles, unrelated/approved peers attempting host actions,
read-before-approval, no implicit file access, owner impersonation, cancellation,
leave/end/revoke, capacity, stale join decisions, host/guest disconnect cleanup,
and client pending/host/member state transitions. PB-01/PB-02 regressions remain.

Manual checks still required: the two-window F5 compound, actual Command Palette
input/pickers, copy-invite clipboard action, visible notifications/status changes,
server unavailable feedback, reject/rejoin/end flow through the UI, and stopping
the relay while both windows are connected. Automated socket/client tests do not
claim those UI interactions were manually observed. PB-04 file content, live
updates and copying across participants remain unimplemented.

Observed results for this implementation:

| Check | Result |
| --- | --- |
| Compile, typecheck and lint | Passed, no source lint warnings |
| Frozen/offline lockfile install | Passed for all three workspace projects |
| Protocol + server tests | **48 passed**: 33 protocol, 2 boundary, 10 session-manager, 3 real loopback relay tests |
| Installed VS Code 1.145.2 host tests | **8 passed**: 3 PB-03 session-client flows, 4 PB-01 regressions, 1 PB-02 boundary regression |
| `pnpm run server` smoke check | Started at loopback port 43123 and returned HTTP 200; stopped after the check |
| Watch task and debug configuration | Watch reached zero errors; compound references/profile separation checked statically |

The host tests used a temporary `.pairbridge-pb03-test.config.mjs` pointing at the
installed VS Code and an isolated test profile; that configuration was removed.
The test runner's default VS Code download path was not exercised. Test execution
needed access outside the restricted execution sandbox to bind loopback ports and
start the desktop host. The contract tests caught a possible invite-format mismatch;
using 32 hexadecimal characters makes every generated invite fit the shared schema.

Existing uncommitted work was retained. No commit, push, publication, Notion status
change or GitHub modification was performed.

## Follow-up: only one development window opened

The initial compound had two `extensionHost` configurations pointing at the same
extension path. VS Code reuses an existing development window for that path; the
second launch could replace/reload the first. Separate `--user-data-dir` arguments
inside that built-in debugger flow did not create separate application processes.
See the [VS Code window-launch implementation](https://github.com/microsoft/vscode/blob/main/src/vs/platform/windows/electron-main/windowsMainService.ts).

The corrected compound keeps the host's normal extension debugger and launches
the participant through a Node helper that starts the installed VS Code executable
in a separate process with a unique temporary profile. The helper waits for that
app to exit, forwards stop signals, and removes its generated profile afterwards.
The existing relay and session implementation were unchanged by this fix.

Verification: helper syntax, installed Node debugger options and compound linkage
passed. An independent VS Code startup smoke test loaded PairBridge and verified
that Start Session and Join Session were registered; its window closed and profile
was cleaned up. The full F5 compound and visible host/join UI flow still require
the manual steps above.
