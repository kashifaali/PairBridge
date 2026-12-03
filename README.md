# PairBridge

Share reviewed code folders with a teammate inside VS Code. Either participant can share their own folder. Browse shared files independently, see live updates, and select or copy code in native read-only editor tabs.

Each PairBridge session supports one host and one teammate.

## Get started

1. Install PairBridge on both computers using VS Code 1.145.0 or newer.
2. Open the PairBridge icon in the Activity Bar.
3. Choose **Start session**, select a folder, review the sharing preview, and confirm.
4. Copy the six-digit invite code and send it privately. It expires after ten minutes and admits one teammate.
5. Your teammate chooses **Join session** and enters the code. GitHub users join with their GitHub username. Signed-out users enter a display name.
6. Use **Shared Files** to browse and open their files. Either participant can select and review their own folder to share back.

The default relay is `https://pairbridge-relay.onrender.com`. Both participants must use the same relay in **Settings → PairBridge: Server URL**. Existing installations may retain an earlier custom relay setting. New users can connect using the hosted relay directly.

## Sharing and access

- You choose and review the folder you share. A session creator receives access to another participant's files only when that participant shares them.
- Shared tabs are read-only. Select and copy text normally. Only the file owner edits their local files.
- Live changes from the owner's editor appear in subscribed shared tabs, including unsaved text.
- Sharing excludes sensitive names such as `.env`, credentials, private keys and version-control metadata. Generated and dependency folders are excluded by default. Review your folder before sharing.
- Text files are limited to 256 KiB each. Binary files and symlinks are excluded.
- Stop your sharing to withdraw access. The host can revoke a participant or end the session. A participant can leave.

## Connection and privacy

The hosted relay uses Render's Free service. An idle relay can take about a minute to wake up. Try again after it becomes available if the first connection fails. Relay restarts end active sessions. Create a new session and invite afterward.

Shared paths, file content and unsaved changes pass through the relay. Transport is encrypted with HTTPS/WSS. The relay can read this information in memory. Display names are self-reported. Confirm your teammate through a trusted channel before approval.

Read the [privacy information](https://github.com/kashifaali/PairBridge/blob/main/PRIVACY.md) before sharing private code.

## Help

Use the Session menu **Help & diagnostics** to open safe diagnostic codes. These diagnostics omit source text, file paths and invites. Share codes and reproduction steps through the [issue tracker](https://github.com/kashifaali/PairBridge/issues). Redact private information from screenshots.

## Read a teammate’s shared files with Codex

PairBridge provides two read-only MCP tools, `list_shared_files` and `read_shared_file`. Either participant can grant access to their own reviewed folder and selected files, including unsaved edits and eligible files added while the grant is active. The teammate granting access can use PairBridge without installing Codex.

1. Install the MCP-enabled PairBridge build in both VS Code windows. For local development, run `pnpm install`, then `pnpm run server`. In both windows, set **PairBridge: Server URL** to `http://127.0.0.1:43123`. Start a session and join using its six-digit invite.
2. In the owner’s window, review a folder and run **PairBridge: Allow Teammate Codex Reads** from the Command Palette. Read the confirmation and choose **Allow Codex Reads**.
3. In the reader’s local Linux or macOS VS Code window, run **PairBridge: Connect Codex**. Paste the copied command into a terminal with Node.js and the Codex CLI. It has the form `codex mcp add pairbridge -- node '<MCP script>' '<session socket>'`.
4. Start a new Codex session and ask “Use PairBridge to list my teammate’s shared files. Open the API client and tell me which endpoint it calls, with the file and line number.” Codex can open nested directories and continue through pages or long lines using the returned IDs and cursors.
5. Run **PairBridge: Revoke Teammate Codex Reads** in the owner’s window and retry the read. Future requests should fail. Ending the session or disconnecting stops access. When starting a new PairBridge session, run **Connect Codex** again, apply the new command, and start a fresh Codex session.

Both extensions and the relay need this feature update. The MCP subprocess runs locally and uses the active PairBridge session. Existing sharing exclusions still apply, and reads block common credential patterns. Review the folder before granting access. See [privacy details](PRIVACY.md) and the [Codex MCP setup guide](https://developers.openai.com/codex/mcp).

## Development

Use Node.js 24 and pnpm 10.34.4.

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm run test:package
```

`test:package` builds the release VSIX and verifies it in an isolated VS Code profile. Linux headless checks need Xvfb. The artifact is `artifacts/pairbridge-0.2.0.vsix`. Packaging does not publish the extension.

For local F5 development, run `pnpm run server`, launch the two participant configuration, and set both development windows' **PairBridge: Server URL** to `http://127.0.0.1:43123`.

[Development history and prototype checks](https://github.com/kashifaali/PairBridge/blob/main/docs/development.md)

## License

MIT. Bundled dependency licenses are included in `THIRD_PARTY_NOTICES.txt`.
