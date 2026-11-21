# PB-16 — CI checks and targeted regressions

Implements [PB-16](https://app.notion.com/p/4174e873fb8c81f7a68fc61ed2840011):
automated typecheck/lint/build, relevant unit/integration checks, and boundary,
lifecycle, revision and revoke regression coverage.

## Commands

| Command | Use |
| --- | --- |
| `pnpm install --frozen-lockfile` | Install exactly the workspace lockfile. |
| `pnpm run check` | Typecheck, zero-warning lint, compile and all Node tests; no desktop needed. |
| `pnpm test` | Compile/lint, then all native VS Code tests on a desktop or Xvfb. |
| `pnpm run check:all` | Complete local gate: check plus all native tests. |
| `pnpm run test:boundary` | Focused protocol, policy, malformed payload and denied-access Node checks. |
| `pnpm run test:lifecycle` | Focused tree, lifecycle, revision, membership and cleanup Node checks. |
| `pnpm run test:regression` | Focused Node suite plus native tree, lifecycle, recovery and session UX suites. |

Commands compile before executing tests. The Node runner discovers compiled tests
without relying on shell wildcard expansion. Missing compiled directories, empty
Node groups and unknown group names fail. Native commands use `--fail-zero`.
New `.test.ts` files join the full suites automatically; intentionally focused
regression groups should be reviewed when adding features.

Native tests run sequentially, with retries disabled. Each invocation has its own
user-data/extensions directories and settings, never the normal user profile.
Profiles are deleted at CLI exit; set `PAIRBRIDGE_KEEP_TEST_PROFILE=1` only when
investigating synthetic fixtures. That override may retain temporary test data.
Local history is off in these profiles to avoid background save/delete history
races. The existing PB-11 test warnings were fixed with braces; strict lint now
rejects warnings rather than silently accumulating them.

The default downloaded editor is pinned to VS Code **1.147.0**. To use a local
installation, set `PAIRBRIDGE_TEST_VSCODE` to its executable path. For an intentional
compatibility check set `PAIRBRIDGE_TEST_VERSION` to another editor version; an
explicit installed-editor override takes priority. No machine-specific executable
path is committed in the configuration.

Example for this development machine:

```sh
PAIRBRIDGE_TEST_VSCODE=/snap/code/current/usr/share/code/code pnpm test
```

On headless Linux, install Xvfb/xauth and the editor's GTK/NSS/audio/GBM libraries,
then use:

```sh
xvfb-run -a -s '-screen 0 1920x1080x24' pnpm run check:all
```

The Linux test launch includes `--no-sandbox` inside the isolated test process;
this is not a production editor launch setting. Windows/macOS, the minimum engine
version, installed VSIX and real two-laptop/network tests remain separate release
gates. Tests use synthetic local files and temporary loopback relays.

## Workflow

`.github/workflows/ci.yml` runs on pull requests, pushes and manual dispatch:

1. Ubuntu 24.04, Node 24, pnpm 10.34.4; frozen install then `pnpm run check`.
2. After that passes: a fresh frozen install and the full native suite under Xvfb.

Both jobs have timeouts; obsolete runs are canceled. Permissions are read-only,
checkout does not persist credentials, and checkout/setup-node actions are pinned
to verified immutable commit IDs. No deploy, publish, push, secret requirement or
automatic diagnostic artifact upload is included. Test output stays in the normal
CI console; use only synthetic test fixtures, never real source or tokens.

Workflow syntax/expression validation uses actionlint locally. The test/display
approach follows [VS Code's official CI guidance](https://code.visualstudio.com/api/working-with-extensions/continuous-integration);
Node provisioning follows the [official setup-node action](https://github.com/actions/setup-node).

## Regression coverage

| Risk | Existing executable evidence |
| --- | --- |
| Invalid/extra/missing payload fields, traversal, binary and oversized source | Protocol tests, server `boundary` / `pb08`, `sharingPolicy` |
| Pending, rejected, unauthorized, cross-session or out-of-scope reads | Server membership/routing/boundary suites; native reviewed setup |
| Delete/recreate and dirty file/directory rename in both directions | Server `pb11`; two-process native `pb11` |
| Duplicate/out-of-order snapshots, stale generation, held reads, ACK timeout | Server/native `pb1213`, native `pb05` |
| Revoke/leave/end during pending reads; resubscription denial | Server `pb1213`, membership suites and native recovery/cleanup |
| Native read-only/copy, final-tab release, cached URI reopen and two-way sharing | Native `pb0910` and selected-file suites |
| Action availability and diagnostics privacy/retention | `sessionActions`, `pb1415` Node and native suites |

## Verification evidence

Verified on 2026-11-21:

- `pnpm run check`: **181 Node cases passed**, typecheck/compile passed and lint
  passed with **zero warnings/errors**.
- Full native suite: **61 passed**, zero failures/retries. **242 distinct cases**
  across Node and native tests. Repeats below are not added to this count.
- Clean working-tree copy: frozen offline install passed without copied dependencies
  or build output; Node 24.22.3 ran all 181 Node cases successfully. The installed
  editor's Node 24.22.1 runtime also passed this check during setup.
- Clean-copy full native run on Xvfb: **61 passed**. Normal desktop full native run
  also passed. Editor version: 1.147.0, Linux x64.
- `test:regression` under Xvfb: **173 Node + 20 native cases passed**. These are
  subsets of the full suite, not additional distinct cases.
- Negative guard checks: unknown Node group and missing compiled tests returned
  nonzero; deliberately empty native grep returned exit 1 with zero passing tests.
- Gate sensitivity: in a separate disposable protocol build, deliberately bypassing
  client-payload validation caused **four boundary assertions to fail**. The mutation
  was restored; no application source was changed by that experiment.
- actionlint **1.7.12**, script syntax and `git diff --check`: passed.

[Machine-readable results](pb-16-test-results.json) record commands/counts and hashes.
Temporary logs: `/tmp/pb16-check.log`, `/tmp/pb16-native-full.log`,
`/tmp/pb16-fresh-install.log`, `/tmp/pb16-fresh-node24-check.log`,
`/tmp/pb16-headless-fresh.log`, `/tmp/pb16-regression.log`,
`/tmp/pb16-negative-gate.log` and `/tmp/pb16-empty-native.log`.
Native logs contain VS Code proposal/startup/watcher messages; successful tests
are not a claim that unrelated editor logs are empty.

The verification snapshot is a **clean copy of the current working tree**, with
`.git`, `node_modules`, `out` and `.vscode-test` excluded. It is not a claim that
these uncommitted MVP files already exist in a remote Git checkout. All required
source/new test files must be included when the user eventually commits them.
No commit, push, GitHub run or Notion edit was performed by this task.

Local and clean-copy runs do not claim the hosted GitHub runner has passed. Its
first execution remains pending after the user commits/pushes the complete tree.
Human theme/accessibility review and remaining packaging/pilot gates are unchanged.
