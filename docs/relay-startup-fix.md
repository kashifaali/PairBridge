# Relay startup diagnosis — 2026-11-23

The session startup report showed CONNECTION_LOST while the UI remained Ready to
connect. No process was listening on the default 127.0.0.1:43123 relay port.
The user-level settings had no server URL override. Starting the existing local
relay restored connect/create/end, and the user confirmed Start Session now works.
No sharing scope or user file was opened by the connection check.

The private extension does not auto-start a relay. Keep the relay running before
Start/Join; after a reboot, start it again from its artifact folder (Node 24),
or run `pnpm run server` from the source project. The two-laptop guide still
applies when the relay lives on another computer.

A startup connection failure now carries RELAY_UNAVAILABLE with explicit relay
startup and URL guidance. CONNECTION_LOST remains for an established transport
loss. No server wire protocol, access permissions or automatic retries changed.
The updated private VSIX was rebuilt and its installed verification regenerated.
The user's current working installation can connect to the restored relay; the
new diagnostic wording appears after installing the rebuilt artifact.

Verification: 183 Node cases passed with typecheck/compile/zero-warning lint;
19 focused native session/recovery cases passed on isolated Xvfb. The earlier
foreground native test host exited before completion; it is not counted as a
passed run. The final installed VSIX and standalone relay smoke passed on Xvfb.
A focused native regression covers unreachable relay, idle state without lost
membership and a successful retry once a reachable relay is used. Diagnostic
redaction and established-disconnect classification are also covered.

Temporary logs: /tmp/pb-relay-fix-check.log, /tmp/pb-relay-fix-isolated.log,
/tmp/pb-relay-fix-installed.log. The loopback relay was left running for the user's
active session; its log and PID record are /tmp/pairbridge-user-relay.log and
/tmp/pairbridge-user-relay.pid. These are local process records, not a permanent
system service. No commit/push or physical-pilot completion is claimed.
