# GitHub sign-in and connections

PairBridge 0.1.1 adds optional GitHub sign-in to the Session sidebar. Install the same VSIX on both computers. Invite sessions also work with the Marketplace 0.1.0 client and require no GitHub account.

## Test the new flow

1. Choose **Continue with GitHub** on both computers. Finish browser authorization and allow the browser to return to VS Code. Check the verified GitHub username and avatar.
2. On one computer search for the other GitHub username and choose **Request session**. The other user can open PairBridge later and still see the pending request. Online indicates a heartbeat within the last 50 seconds.
3. The recipient accepts. Both users choose **Ready** within ten minutes. A relay session starts with a fresh ID once both sockets are available. Acceptance records the connection in both users' Recent Connections.
4. Each user selects and reviews their own sharing folder. Browse the peer's read-only files, verify live edits, and stop sharing or end the session.
5. Use **Connect again** to send a new request. The recipient accepts again and both users review their folders again. Username sessions use a fresh request after transport loss. Invite sessions retain their existing reconnect and approval flow.

## Supabase and Render setup

- Apply the versioned migration in `supabase/migrations` to the intended PairBridge project. The tables are `profiles`, `session_requests`, and `connections`. Authenticated users see their own profile and relationships through RLS. Search uses a bounded RPC for discoverable profiles. Request transitions and connection creation run in one transaction. The relay is the only caller allowed to claim an accepted request. Presence and rate counters are private.
- In GitHub's OAuth Apps settings, register the app with the **Authorization callback URL** displayed under Supabase **Authentication → Sign In / Providers → GitHub**, typically `https://<project-ref>.supabase.co/auth/v1/callback`. Use the PairBridge Marketplace listing as the homepage if needed. Enable GitHub in Supabase and paste the OAuth Client ID and Client Secret there.
- In Supabase **Authentication → URL Configuration**, add `vscode://KashifAli.pairbridge/auth/callback[?]pairbridge=*` and `vscode://kashifali.pairbridge/auth/callback[?]pairbridge=*`. Add the `vscode-insiders://` equivalents if testing VS Code Insiders. The pattern matches the callback with the one-time state query parameter. Supabase matches its redirect allow list against the URL including the query string.
- On the existing **pairbridge-relay** Render service set `SUPABASE_URL` to the project HTTPS origin, `SUPABASE_PUBLISHABLE_KEY` to the project's publishable key, and `SUPABASE_SERVER_KEY` to a dedicated secret API key. Enter the secret only in Render's environment editor. The relay serves the URL and publishable key at `/identity/config`. It uses the secret for the single-use request claim. OAuth credentials stay in Supabase. With no identity configuration, the relay runs invite sessions and returns 404 for identity configuration.
- Verify `/healthz`, `/identity/config` (public values only), and the two-account flow above. Run a legacy invite smoke test too. Render deployments end in-memory live sessions. Supabase records survive the restart.

Supabase stores GitHub provider identity, connection/request metadata and short-lived presence timestamps. Source code and live session state continue to use PairBridge's relay. The extension keeps rotating Supabase tokens in VS Code SecretStorage, and the relay verifies authenticated sockets with Supabase Auth. GitHub sign-in uses the hosted relay. Custom relays remain supported for invite sessions.

## Local checks

Run `pnpm run check`, `pnpm test`, and `pnpm run test:package` with Node 24 for package verification. The native suite exercises a synthetic PKCE exchange and token refresh. The Socket.IO suite uses a synthetic Auth response. For isolated PostgreSQL permission checks, install `@electric-sql/pglite@0.6.1` in a temporary package directory and run:

```sh
PAIRBRIDGE_PGLITE_MODULE=/absolute/path/to/node_modules/@electric-sql/pglite/dist/index.js \
  node scripts/test-identity-db.mjs supabase/migrations/*github_connections.sql
```

A real Supabase project and two GitHub accounts are required to verify the hosted OAuth callback and full desktop flow.
