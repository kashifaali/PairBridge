# PairBridge private MVP installation

This is an unsigned, privately installed pilot extension, not a Marketplace release.
Extension ID: `kashifaali.pairbridge`. The publisher label does not imply a verified
Marketplace account. Received code is read-only; either participant can share
their own separately reviewed folder. Use synthetic projects for the pilot.

## Install without F5

Use VS Code 1.145.0 or newer (the automated installed smoke uses 1.147.0).
Copy `pairbridge-0.0.1.vsix` to each laptop. In VS Code open Extensions →
`…` → Install from VSIX → select the file. Reload when prompted. PairBridge
appears in the activity bar. A fresh VS Code profile is recommended for testing.
No repository checkout, pnpm or node_modules is needed on the viewer laptop.

Do not enable this extension in untrusted projects merely to inspect received
files. The pilot has no accounts, verified identities or remote editing.

## Start the relay

One machine needs Node.js 24 and the separate `pairbridge-relay.cjs` file. Keep
`THIRD_PARTY_NOTICES.txt` alongside it when sharing these artifacts:

```sh
node pairbridge-relay.cjs
```

The relay listens only on `127.0.0.1:43123`. Keep the terminal running.
`PAIRBRIDGE_PORT` optionally changes the port. Stop with Ctrl+C.
The bundle requires no pnpm, source checkout or external node_modules.

For two windows on one machine, both use `http://127.0.0.1:43123` in
Settings → PairBridge → Server URL. This verifies installation/local behavior,
not the physical two-laptop gate.

## Connect two physical laptops securely

`localhost` means the current laptop. Both participants must reach the same relay.
A simple private option uses an **already configured, trusted SSH connection**:

- Laptop A runs the relay and uses `http://127.0.0.1:43123`.
- On laptop B, forward a local port through SSH to laptop A:

```sh
ssh -N -L 127.0.0.1:43124:127.0.0.1:43123 USER@LAPTOP_A
```

Replace USER/LAPTOP_A with your own existing SSH login/address. Verify host identity
normally; do not bypass SSH warnings. Keep that terminal running. Laptop B uses
`http://127.0.0.1:43124`. The network hop is protected by SSH; HTTP remains local
on each endpoint. This does not add SSH administration to PairBridge or authorize
access to arbitrary files. No SSH service/account is installed by this package.

If you already operate an HTTPS/WSS reverse proxy, both laptops can instead use
its trusted HTTPS relay origin. Remote plaintext HTTP is deliberately rejected.
TLS/proxy deployment is not included or claimed verified here. Do not expose the
loopback relay publicly as an unauthenticated plaintext service.

## Ubuntu pilot quick start

On each laptop record these versions before testing:

```sh
lsb_release -ds
code --version
```

Install the same VSIX through Extensions → Install from VSIX. Use a fresh profile
from VS Code's Profiles menu for the pilot. Each laptop can use a disposable
folder such as `~/Documents/pairbridge-pilot`; do not select the whole home folder.

Laptop A checks `node --version` (24.x), starts `node pairbridge-relay.cjs`, and
keeps that terminal open. Laptop B does not need Node just to use the extension.
If trusted SSH access to A already works, B opens the tunnel shown above. Use
A's actual Ubuntu username/address; `whoami` and `hostname -I` on A can help
identify them. Those values are setup information, not invitation codes.
This task does not install or expose a new SSH server. If SSH is not already
configured, arrange a trusted connection with your administrator or use an
existing trusted HTTPS relay; do not disable the remote-HTTP guard.

In PairBridge settings use the two local relay URLs from the SSH section. Then
follow Start/Join/Approve below. To test B-only interruption, stop B's SSH command
with Ctrl+C, wait for Disconnected, restart that command and request approval
again. Do not stop A's relay for this case: that tests session restart instead.

## Session and sharing

1. A: PairBridge → Session → Start Session; review the exact local folder,
   exclusions and relay, then explicitly confirm. Copy the invite privately.
2. B: Join Session with that invite. Waiting/rejected participants have no file
   access. A reviews and approves the request.
3. B browses A's allowed files from Shared Files. Opening a file fetches its
   current buffer into a native read-only tab. Selection/copy are supported.
4. B independently reviews its own folder only if it wants to share back.
   A creating the session grants no automatic access to B's files.
5. Keep local editable files beside shared tabs. Unsaved owner edits update
   viewers. Remote editing, terminals and code execution are not shared.

## Physical two-laptop release gate — record actual results

Record OS, VS Code version, artifact SHA-256 from release-manifest.json, network
setup and result for each phase. Do not record real source, invite codes or tokens.

- Clean-profile installation/activation on both laptops.
- Reject a join; confirm no browsing. Rejoin and approve.
- Share three files in each direction; independently browse, select/copy and try
  typing/pasting into the received tab (must not edit it).
- Unsaved live edits, local editor focus, duplicate/final tab close and reopen.
- Create/rename/delete/recreate; old identities must not serve stale content.
- Interrupt **B's SSH tunnel only**. Wait for transport loss (the heartbeat may
  take tens of seconds). Confirm content becomes unavailable. Restore the tunnel,
  use Reconnect and Request Approval, approve again, verify latest content/live
  updates. B must review its own folder again to resume exposing it.
- Revoke B during an open/read; both directions stop. Retry access must be denied.
  An ordinary rejoin requires a fresh approval. Copied text remains copied.
- Leave, End Session, expired/old invite and relay restart. Host loss/relay restart
  ends the ephemeral session; create a new session/invite and review folders again.
- Inspect Safe Diagnostics and Clear Diagnostics; no code/path/invite logging.

Any unauthorized file access is a release blocker. Do not mark this gate passed
using two windows or automated source tests. The provided automated verification
covers installed activation and native demo behavior only; the physical network
and human checks above still need both devices.

## Limits and data handling

One host plus one approved participant; one reviewed root each. 256 KiB text file
limit, ten active owner files/viewer subscriptions, ten-minute invites. Mandatory
sensitive/internal exclusions apply; symlinks and binary files are unsupported.
No server database/history or permission persistence. The relay sees plaintext
application content in memory; there is no end-to-end encryption. Transport via
SSH/TLS does not change relay visibility. Display names are unverified.
Already received/copied/saved text cannot be recalled. VS Code/OS may retain their
own clipboard/history. Diagnostics keep bounded codes, not source/path/token dumps.

To uninstall: End/Leave, stop the relay/tunnel, uninstall PairBridge from the pilot
profile. Delete disposable pilot profiles and artifacts if no longer needed.
Do not delete your own real projects as part of cleanup.
