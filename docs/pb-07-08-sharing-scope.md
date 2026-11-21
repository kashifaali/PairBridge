# PB-07 / PB-08 — Reviewed sharing scope and enforcement

Implementation and verification: 18 November 2026. Source tasks:
[PB-07](https://app.notion.com/p/4174e873fb8c8109a48ae2cc1f6302af),
[PB-08](https://app.notion.com/p/4174e873fb8c8145b0b9c78678e4b302),
and [sharing contract](https://app.notion.com/p/4174e873fb8c81518546d17cf6782764).
This is the local MVP foundation, not completion of PB-09 through PB-18 or a release certification.

## User flow

**Host:** Start Session → select an open workspace/configured folder or Browse →
review root, actual relay, exclusions and bounded preview → Confirm Folder → name →
create session/invite. Cancelling the picker, review or name does not create a session.

**Approved guest:** viewing does not require sharing a folder. Select and Review
Sharing Folder, Share Files or Share Current File prompts for the guest's own root
review before publishing its own source. Session creator and file owner remain separate.

Root selection does not upload the repository or automatically advertise every file.
PB-07/08 retains explicitly selected files and native read-only tabs. PB-09 will add
remote lazy directory browsing. Local review previews at most 200 entries, including
exclusion reasons; it is not a complete inventory or a secret-content scan.

## What changed

- Added native workspace/configured-folder/Browse selection and an explicit review
  Quick Pick. Preview/info rows cannot confirm; Confirm Folder is a separate action.
  Hard exclusions are split into readable rows; narrow UI/keyboard presentation still
  needs physical review.
- Review records an immutable canonical root, filesystem identity, policy, local
  gitignore hash, relevant settings fingerprint, and actual relay origin.
- Sharing requires that reviewed receipt. Workspace/parent-folder implicit authorization
  was removed. The shareRoot setting is now only an initial picker suggestion.
- Changing roots requires a new confirmation. Cancelling a change retains the existing
  scope unless an external settings/filesystem change already invalidated it.
- New scope identity atomically withdraws the owner's previous relay shares and
  subscriptions. Other participant-owned files remain available.
- Root identity, root .gitignore or policy-setting changes stop current owned sharing
  and require another review. Settings cannot silently expand an existing grant.
- Owner validates source type, path segments, real path and inode/device identity
  before initial sharing and live snapshots. Selected-source watchers stop deleted or
  retargeted files. Symlinks/junctions are unsupported, including safe internal links.
- Saved-file picker preflight checks policy/type/size before opening a previously
  unloaded file. Explicitly selected existing edited buffers use their current UTF-8
  content limit. Untitled text buffers remain separately explicit selections and are
  identified under an untitled/ namespace; review states that they are not automatically shared.
- Relay requires a registered owner scope and matching scope ID. It enforces current
  membership, ownership, relative-path policy and quotas on shares/reads/subscriptions/
  resync/snapshots. Paths are not accepted as remote read requests; opaque resource IDs are used.
- Scope ID is part of native document identity. Old cached requests, held read replies
  and delayed snapshots cannot rehydrate a withdrawn scope.
- Invites expire after 10 minutes. Host-only Refresh Invite Code invalidates the old
  invite without ending an approved participant's membership. Invalid/expired invite
  attempts are throttled at five per minute per transport address, surviving reconnect.
  This address-wide throttle is deliberately broader than the earlier per-IP/invite proposal;
  shared-NAT/private-pilot usability needs observation before public deployment.
- Plain HTTP is accepted only for loopback relays. Non-loopback clients require HTTPS/WSS;
  the relay CLI still binds loopback and does not install/deploy a TLS proxy. Browser-origin
  handshakes are rejected for this native-only MVP. Requests without ACK cannot bypass limits.
- Protocol upgraded to **v2** because scope identity is now required. Restart relay and
  both development windows together. Old v1 messages fail closed.

## Policy and limits

| Rule | Current behavior |
| --- | --- |
| Owner roots | One explicitly reviewed local root per sharing owner |
| Broad roots | Drive/filesystem root, whole home/home parent, system roots and whole temp root rejected; choose a project subfolder |
| Always excluded | .git/.hg/.svn, .env and .env.*, key/credential patterns, .ssh/.aws/.gnupg, credential config files; no normal override |
| Default excluded | node_modules, vendor, dist, build, out, coverage, .next, .cache |
| Generated override | includeGenerated requires explicit re-review; mandatory/custom/gitignore exclusions still win |
| Additional exclusions | At most 64 basename patterns, max 128 characters each, * wildcard; malformed patterns rejected |
| Gitignore | Selected root .gitignore only, default on, max 16 KiB UTF-8; standard pattern/negation parser; nested .gitignore files not imported |
| Gitignore privacy | Comments and blank lines excluded from relay policy; local hash still detects any raw file change |
| Content | Regular text/explicit untitled buffers; binary-like control content and known binary types denied |
| File size | 256 KiB UTF-8 per snapshot, including dirty buffers |
| Selected snapshot cache | 10 retained selected shares per owner; this is not a total-folder file-count limit |
| Viewer subscriptions | 10 active subscriptions per viewer; closing a tab releases its subscription |
| Live updates | Existing fair queue, one in-flight snapshot, 300 ms coalescing window |
| Transport | 2 MiB frame, 50 requests / 5 seconds / connection, including unacknowledged events |
| Existing relay caps | 200 connected peers, 100 sessions, 16 pending joins/session; no new scale claim |
| Invalid-join bookkeeping | At most 2,000 address windows; expired windows removed, saturation rejects new probes |

The ignore parser is one added direct dependency: **ignore 7.0.14**, already present
transitively and installed from cache. Root-only import is intentional and displayed
in review. Filename patterns are not complete secret detection; a normal source file
can still contain credentials. A malicious owner can send arbitrary bytes under its
own grant; the relay cannot independently inspect the owner's filesystem.

Filesystem checks are fail-closed application checks, not an atomic OS sandbox against
a malicious local process. Root/path identity is rechecked at use; arbitrary filesystem
race exhaustion and cross-platform junction behavior remain release-gate work.

## Verification results

**159 automated cases passed, 0 failed in final runs.**

| Suite/check | Final result |
| --- | --- |
| Node protocol/server/policy/action suites | 118 passed |
| Native VS Code-host suite | 41 passed |
| Actual second native VS Code process | Passed within the native suite; independent profile + real relay |
| Compile / typecheck / ESLint / patch whitespace | Passed |
| Offline frozen-lockfile install | Passed, no downloads |
| Synthetic v2 snapshot benchmark | 1, 16, 64, 256 KiB converged; over-limit rejected |

Environment: Linux x64, installed **VS Code 1.146.0**, CLI Node **v20.20.0**,
pnpm **10.34.4**. Minimum declared VS Code version remains 1.145.0; it was not
separately retested with this change. Tests used isolated profiles, temporary ports
and synthetic fixtures, and did not reuse/stop a user-started relay. The default
VS Code download path was not exercised. Temporary runner configuration was removed.

The second-process end-to-end case actually starts another VS Code test host and
checks: host root reviewed → invite → guest join/host approval → three host files
opened read-only → guest root reviewed → three guest files shared → dirty updates
in both directions without moving the guest's focus → host root switch → old
catalogue/documents unavailable and old reads denied → guest-owned files retained →
fresh root/same-name file opened → session end clears both scopes. Temporary control
metadata is private test-only data and removed with its fixture directory.

Additional cases cover cancelled/changed setup, settings changed during review,
settings changes while live, gitignore comments/policy updates, excluded and oversized
preflight before load, root replacement, symlink/retarget denial, quota release,
old-scope read held until after withdrawal, revoked late replies, invite expiry,
refresh, rate-limit reconnect, origin denial, no-ACK floods and existing PB-01–PB-05 regressions.

Earlier validation caught expected fixture/version mismatches and one unsupported
QuickPick property for the project's API types. Those were corrected before the final
passing runs; checks were not disabled or assertions removed to accommodate them.

Transport benchmark (15 sequential snapshots per size, real relay + two clients in
one Node process on loopback; excludes owner filesystem checks and remote rendering):

| Content | Receipt + ACK p50 / p95 ms |
| --- | --- |
| 1 KiB | 0.760 / 2.529 |
| 16 KiB | 0.833 / 1.209 |
| 64 KiB | 2.069 / 3.066 |
| 256 KiB | 7.682 / 22.131 |

[Raw synthetic benchmark](pb-07-08-transport-results.json). Times and unforced-GC
memory deltas vary; this is not a production percentile, capacity or leak guarantee.
Previous PB-05 measurements were preserved.

Repeat from repository root:

~~~sh
pnpm install --frozen-lockfile
pnpm run compile
pnpm run typecheck
pnpm run lint
pnpm run test:policy
pnpm run test:protocol
pnpm test
~~~

test:policy includes action-policy tests; test:commands reruns those same eight
cases separately, so do not add them twice when reporting the total.

## Manual test flow

### 0 — Fresh setup

Stop debugging with Shift+F5 and stop the old relay with Ctrl+C. Install dependencies
with pnpm install --frozen-lockfile; restart pnpm run server. Select **PB-03: Two
Participants**, F5. Expect the original source window plus two development windows.

Prepare disposable host, guest, replacement and outside folders with synthetic text.
Use three .ts files in host and guest, the same basename in replacement, and optional
.env, private.local, dist/generated.ts, a >256 KiB file and internal/external symlink
fixtures. Never use real credentials to test denial.

### 1 — Cancellation and review

In A: Start Session → cancel folder selection. Status must remain No session, with
no invite or sharing. Repeat and cancel review. Then select a folder from an open
workspace or Browse. Inspect root, actual relay, hard/default/custom exclusions,
root-gitignore status, candidate/exclusion reasons and limited-preview label.
Selecting an information/preview row must not start anything; explicitly choose
Confirm Folder. Cancel name entry once and verify no session, then complete setup.

Test a whole drive/home root and a symlink root: setup should reject. A real empty
project folder may be confirmed, but shares nothing automatically; an empty picker
selection is cancelled setup.

### 2 — Approval and both directions

Copy A's invite. B joins; before approval it cannot read/share. Reject once, then
rejoin and approve. B can view A's explicitly selected files without sharing its
own root. A uses Share Files to select three eligible sources. B sees them through
Open Shared File and opens several native read-only tabs.

B then uses Share Files/Share Current File: its own folder review must appear.
Confirm B's root and share its files toward A. Verify unsaved edits in both
originals update the corresponding received tabs, viewer focus stays independent,
and select/copy works while normal typing/paste/delete in received tabs is blocked.
Also test Ctrl+N text → explicit Share Current File after root review.

### 3 — Denial and policy updates

Select .env/.env.*, .git/credentials, a binary, symlink, outside-root file and
oversized unloaded file. No new peer file should appear. Mixed selections should
report successful/failed counts, preserving valid existing shares.

Generated paths should be excluded by default. Changing includeGenerated must stop
current owned sharing and require re-review. Mandatory exclusions must still deny.
Root gitignore/custom exclusions can continue denying generated files even when
the generated toggle is on. Change root .gitignore (even a comment): current owned
sharing must stop. Re-review, then check the newly excluded file remains denied.

### 4 — Root switch and in-flight state

Start reviewing a replacement folder, then Cancel: existing reviewed scope should
remain if no external policy/root change occurred. Confirm replacement: all old
A-owned catalogue entries/views become unavailable; B-owned shares remain live.
Explicitly select a replacement-root file with the same basename and open its new
identity. Old tabs must not silently become the new file.

Change settings while a review is open: confirming that obsolete review should
reject and ask for a new review. If the relay setting changes during a live session,
sharing stops; review shows the actual still-connected relay. Leave/end and start/join
again to actually switch relays. Non-loopback plaintext endpoints should be rejected.

### 5 — Limits and session cleanup

Open/close/reopen/resync selected peer files; each should retain latest permitted
text. Stop Sharing removes only the selected owned file. Attempt an eleventh retained
share: existing files stay available and the new one is denied.

Refresh Invite Code as host: old invite fails, new code joins with approval.
After ten minutes an invite expires without ending already-approved membership.
Five invalid/expired invite attempts from one address trigger a one-minute throttle;
reconnecting should not bypass it. Do not mistake that expected throttle for join failure.

B leaves, rejoins with fresh approval, and explicitly re-shares its own files.
A ends: all views/access clear and old invites fail. Stop/restart the relay while
live, then create a new session/invite/review. Do not expect automatic permission restoration.

Record each phase Pass / Fail / Pending, exact command/window, expected versus
actual result and error text. Actual Command Palette/Quick Pick presentation,
mouse/keyboard workflow, physical clipboard and full F5 manual run remain **Pending**;
the automated native API and two-process results do not substitute for those observations.

## Remaining scope and privacy boundaries

PB-09 lazy remote tree/paging, PB-11 complete create/rename/recreate lifecycle,
PB-12 richer recovery, PB-14 final sidebar/design, PB-16 CI rollout, PB-17 installed
VSIX/two physical laptops and PB-18 pilot remain separate gates. No automatic new-file
advertisement or a 200-entry remote paging API is claimed in PB-07/08.

Source snapshots are in bounded relay memory for explicitly selected files; no
source database/history/logging was added. The relay sees plaintext; do not describe
this as E2EE. A deployed secure endpoint needs TLS setup; this task did not deploy
one. Revoke cannot recall bytes already received/copied. No accounts/verified display
identity, shared terminal, remote editing or code execution was added.

No commit, push, publication, deployment, GitHub or Notion write was performed.
