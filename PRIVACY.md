# PairBridge privacy information

Effective November 28, 2026. This describes PairBridge 0.1.0 Preview.

## Shared data

Starting or joining a session sends your chosen display name and session messages to the configured relay. After approval, reviewed sharing can send folder labels, relative file names, directory listings, language identifiers, file content and unsaved editor changes to the relay and the approved peer. Invite codes grant the ability to request access. Keep them private.

Each participant chooses their own folder. Exclusion rules reduce accidental sharing of known sensitive files. Review the folder and content yourself before sharing. Previously copied text can remain with a participant after access is withdrawn.

## Relay and transport

The default relay is hosted on Render at https://pairbridge-relay.onrender.com. HTTPS/WSS encrypts transport. PairBridge does not provide end-to-end encryption. The relay processes shared content in memory and can read it.

The relay stores session state and active shared buffers in process memory. It has no application database and does not intentionally write shared content or invite codes to application logs. Host disconnect, session end or a relay restart clears the session. Closing a shared tab can release its subscription and cached buffer. This describes application behavior, not a guarantee about infrastructure-level data handling.

The relay also processes connection addresses and request counts for connection and abuse controls. Render and its infrastructure providers may process network metadata and operational logs under their policies. See https://render.com/privacy.

## Local diagnostics

PairBridge keeps up to 100 diagnostic code records in memory, expiring after 30 minutes. These records omit source text, paths and invite codes. You can clear them through Clear Diagnostics. VS Code and the operating system may have their own logs and policies.

## Choices and support

Stop sharing, leave, or end the session to withdraw access. The session creator can revoke the other participant. Recovery requires fresh approval. You can configure a different HTTPS relay in Settings → PairBridge: Server URL.

PairBridge does not add analytics or advertising SDKs. Marketplace, VS Code and hosting-provider data handling are governed by those services' policies.

Report privacy questions through https://github.com/kashifaali/PairBridge/issues. Use codes and synthetic reproduction steps. Avoid posting private code, invite codes or sensitive paths in a public issue.
