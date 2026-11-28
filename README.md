# PairBridge

Share reviewed code folders with a teammate inside VS Code. Either participant can share their own folder. Browse shared files independently, see live updates, and select or copy code in native read-only editor tabs.

PairBridge is an early Preview release for one host and one approved participant.

## Get started

1. Install PairBridge on both computers using VS Code 1.145.0 or newer.
2. Open the PairBridge icon in the Activity Bar.
3. Choose **Start session**, select a folder, review the sharing preview, and confirm.
4. Copy the invite code and send it privately to your teammate.
5. Your teammate chooses **Join session**, enters the invite and a display name, and waits for your approval.
6. Review the join request and approve the expected teammate.
7. Use **Shared Files** to browse and open their files. Either participant can select and review their own folder to share back.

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

## Development

Use Node.js 24 and pnpm 10.34.4.

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm run test:package
```

`test:package` builds the release VSIX and verifies it in an isolated VS Code profile. Linux headless checks need Xvfb. The artifact is `artifacts/pairbridge-0.1.0.vsix`. Packaging does not publish the extension.

For local F5 development, run `pnpm run server`, launch the two participant configuration, and set both development windows' **PairBridge: Server URL** to `http://127.0.0.1:43123`.

[Development history and prototype checks](https://github.com/kashifaali/PairBridge/blob/main/docs/development.md)

## License

MIT. Bundled dependency licenses are included in `THIRD_PARTY_NOTICES.txt`.
