# PB-17 release gate and handoff

Source task: [PB-17 — Package VSIX and two-laptop release gate](https://app.notion.com/p/4174e873fb8c81e88195c6a753f3fc29).

## Build and inspect

Use Node.js 24 and the existing pnpm workspace:

```sh
pnpm install --frozen-lockfile
pnpm run package:private
pnpm run test:package
```

`package:private` runs the quality gate and bundles the extension plus relay using
esbuild, then packages a private VSIX with the official VS Code packager. F5 keeps
using `out/extension.js`; only the staged VSIX manifest points to the self-contained
`dist/extension.cjs`. Workspace dependencies are bundled, not copied as symlinks.
No runtime dependency on the repository or pnpm is required by the installed VSIX.
Build-only tools are locked dev dependencies; they are excluded from the archive.

Output is ignored by Git in `artifacts/`:

- `pairbridge-0.0.1.vsix`: private extension.
- `pairbridge-relay.cjs`: separate standalone Node relay; never auto-started by the extension.
- `PAIRBRIDGE-SETUP.md`: installation, network setup, privacy/limits and pilot flow.
- `THIRD_PARTY_NOTICES.txt`: licenses/notices collected from bundled third-party packages.
- `release-manifest.json`: artifact SHA-256 values, version and archive inventory.
- `installed-verification.json`: generated only after the installed smoke succeeds.

The build checks that no test sources entered either bundle, permits only known
built-in/optional runtime imports, and inspects the actual VSIX ZIP against an
exact eight-file allowlist. It does not package source tests, node_modules, build
maps, real project files or development scripts. No license is invented: this is
a private pilot artifact using the packager's skip-license option, not a claim
that legal/public Marketplace release review is complete.

`test:package` installs into fresh user-data/extensions directories. A separate
minimal test-driver extension runs the harness outside the checkout; PairBridge
is loaded from its installed VSIX directory, never its development path. That
means the automation process may say Extension Development Host for the driver,
while the tested PairBridge itself is the installed bundled extension. Normal
users install via Extensions → Install from VSIX and run without F5.

The standalone relay is copied outside the checkout and exercised there: create,
pending join, denied read before approval, approve, end and invalidated invite.
The installed native smoke checks activation, commands, TSX highlighting, current
demo revision updates, actual copy, rejected edits, local editable/saved file
beside it, close/reopen, session view and diagnostics. This is a package smoke,
not a substitute for the physical pilot or a claim that every session scenario
was driven through the installed UI automatically.

Node 24 is required for the packaging toolchain. VS Code 1.147.0 is the automated
editor default; `PAIRBRIDGE_TEST_VSCODE` can point to an installed executable.
Installation and verification affect only temporary test profiles, not the user's
normal VS Code installation. Temporary directories are removed after the run.

## Manual gate — still required

Follow [the complete private installation and two-laptop script](pb-17-private-install.md).
Both physical devices must use the same artifact hash. Record actual results:

| Gate | Result | Evidence |
| --- | --- | --- |
| Laptop A OS/editor/version + hash | Ubuntu reported; editor/hash pending | User reports Ubuntu |
| Laptop B OS/editor/version + hash | Ubuntu reported; editor/hash pending | User reports Ubuntu |
| Clean install on both devices | Pending | |
| Secure reachable relay/tunnel | Pending | |
| Reject, approve and read-only copy | Pending | |
| Independent sharing in both directions | Pending | |
| Dirty updates, independent focus and reopen | Pending | |
| Rename/delete/recreate | Pending | |
| Guest transport interruption and fresh approval | Pending | |
| Revoke during reads, denied retry | Pending | |
| Leave/end, invalid invite and restart | Pending | |
| Diagnostics/privacy/known limits reviewed | Pending | |

No physical second laptop is available to the agent. These rows are not marked
passed from local automated tests. PB-17 remains **awaiting physical pilot** until
all rows pass and no blocking access defect remains. No Marketplace publishing,
deployment, public relay exposure or new account/permission system is included.

## Verification results

Verified on 2026-11-22:

- Quality gate: **182 Node cases passed**, compile/typecheck and zero-warning lint passed.
- Full native source regression suite on isolated Xvfb: **61 passed**, zero failures.
  The regular desktop run had 60 pass and a clipboard-focus failure; its result
  is not counted as a pass. The final isolated run verifies the complete suite.
- Final eight-entry VSIX: archive allowlist, bundled dependency checks and
  third-party notice collection passed; no runtime node_modules dependency.
- Final artifact installed in a fresh profile outside the checkout: activation,
  production command registration, native TSX readonly/demo update, actual copy,
  denied type/paste, editable/saved local file alongside, close/reopen and native
  session/diagnostics commands all passed. A desktop smoke initially passed but
  a later final-artifact desktop attempt had clipboard focus interference; the
  final artifact passed on isolated Xvfb. No desktop-wide reliability claim.
- Standalone relay outside checkout: create, pending join, denied pre-approval
  read, approve, end and invalidated-invite checks passed.
- Modified VSIX negative probe: rejected by SHA-256 checks before installation;
  original bytes restored. Packaging with the older local Node runtime is rejected
  with an actionable Node 24 requirement.
- Frozen offline dependency install, script syntax and diff whitespace checks passed.
- Local CI configuration now includes the package/installed gate. It has not been
  pushed or executed on GitHub in this task.

[Machine-readable evidence](pb-17-local-results.json) records hashes and pending
checks. `artifacts/release-manifest.json` is authoritative for the built files;
`artifacts/installed-verification.json` ties the successful smoke to those hashes.
Any rebuild clears old installed verification so it cannot imply the new bytes
were already tested. The private artifacts are ignored by Git.

Temporary logs: `/tmp/pb17-release.log` (final build and desktop attempt),
`/tmp/pb17-final-installed.log` (successful isolated installed verification),
`/tmp/pb17-headless-native.log` (61 passed), `/tmp/pb17-final-lint.log` and
`/tmp/pb17-frozen.log`. Repeated Node runs are not added together as new cases.
VS Code startup/proposal/watcher messages may appear in successful test logs.
