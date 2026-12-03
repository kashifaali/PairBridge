# PairBridge privacy information

Effective November 28, 2026. This describes PairBridge Preview.

## Shared data

Starting or joining a session sends your chosen display name and session messages to the configured relay. After approval, reviewed sharing can send folder labels, relative file names, directory listings, language identifiers, file content and unsaved editor changes to the relay and the approved peer. Invite codes grant the ability to request access. Keep them private.

Each participant chooses their own folder. Exclusion rules reduce accidental sharing of known sensitive files. Review the folder and content yourself before sharing. Previously copied text can remain with a participant after access is withdrawn.

## Optional GitHub sign-in

When GitHub sign-in is enabled, Supabase Auth handles OAuth. PairBridge stores the Supabase user identifier, GitHub provider identifier, username, avatar URL, discoverability, session requests, recent connection records, and a last-seen timestamp in Supabase PostgreSQL. Search shows discoverable usernames and avatars to signed-in users. Request and connection history is visible to the two account holders. Supabase manages its own authentication records. The extension stores Supabase session credentials in VS Code SecretStorage and clears them on sign-out.

PairBridge application tables do not store source files, live invite codes, or credentials. Signed-in users can use invite-code sessions separately from username requests. See https://supabase.com/privacy.

## Relay and transport

The default relay is hosted on Render at https://pairbridge-relay.onrender.com. HTTPS/WSS encrypts transport. PairBridge does not provide end-to-end encryption. The relay processes shared content in memory and can read it.

The relay stores session state and active shared buffers in process memory. It has no application database and does not intentionally write shared content or invite codes to application logs. Host disconnect, session end or a relay restart clears the session. Closing a shared tab can release its subscription and cached buffer. This describes application behavior, not a guarantee about infrastructure-level data handling.

The relay also processes connection addresses and request counts for connection and abuse controls. Render and its infrastructure providers may process network metadata and operational logs under their policies. See https://render.com/privacy.

## Optional Codex reads

Owners explicitly allow a teammate to send eligible source from their reviewed folder and selected shares to Codex. This includes the latest editor content, including unsaved edits. PairBridge requests code on demand. The MCP connection uses a user-private local socket, and the relay forwards the authorized request through the active PairBridge session without creating a live-tab subscription. PairBridge applies the reviewed folder policy and checks for common credential patterns. Those checks can miss secrets.

Revoking Codex reads, withdrawing the folder, losing membership, or ending the session blocks future requests. Code already returned can remain in the teammate’s Codex chat or generated output and is subject to the teammate’s Codex account settings and OpenAI terms.

## Local diagnostics

PairBridge keeps up to 100 diagnostic code records in memory, expiring after 30 minutes. These records omit source text, paths and invite codes. You can clear them through Clear Diagnostics. VS Code and the operating system may have their own logs and policies.

## Choices and support

Stop sharing, leave, or end the session to withdraw access. The session creator can revoke the other participant. Recovery requires fresh approval. You can configure a different HTTPS relay in Settings → PairBridge: Server URL.

PairBridge does not add analytics or advertising SDKs. Marketplace, VS Code and hosting-provider data handling are governed by those services' policies.

Report privacy questions through https://github.com/kashifaali/PairBridge/issues. Use codes and synthetic reproduction steps. Avoid posting private code, invite codes or sensitive paths in a public issue.
