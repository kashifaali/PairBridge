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

## Ask PairBridge

Ask PairBridge is a read-only debugging agent built into the VS Code sidebar. It finds and reads relevant lines from a teammate’s AI-approved shared folder and returns clickable file references.

1. Sign in to PairBridge with your GitHub account and join a session.
2. The file owner reviews and shares their folder, then selects **Allow Ask PairBridge**.
3. Ask a question in the sidebar. Optionally attach the active local workspace file shown beside **Attach**.
4. Open a cited file by selecting its reference. The owner can revoke future access from the same panel.

Configure `OPENAI_API_KEY` in Render before deploying the updated relay. Ask PairBridge is available to all verified GitHub users once the key is configured. The relay accepts ten questions per eligible account and forty total per process, with a 45-second deadline per question. Process restarts reset these counters. Use synthetic source for the demo.

## Development

Use Node.js 24 and pnpm 10.34.4.

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm run test:package
```

`test:package` builds the release VSIX and verifies it in an isolated VS Code profile. Linux headless checks need Xvfb. The artifact is `artifacts/pairbridge-0.3.0.vsix`. Packaging does not publish the extension.

For local F5 development, run `pnpm run server`, launch the two participant configuration, and set both development windows' **PairBridge: Server URL** to `http://127.0.0.1:43123`.

[Development history and prototype checks](https://github.com/kashifaali/PairBridge/blob/main/docs/development.md)

## License

MIT. Bundled dependency licenses are included in `THIRD_PARTY_NOTICES.txt`.
