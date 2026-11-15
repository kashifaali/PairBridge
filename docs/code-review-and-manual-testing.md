# PairBridge — code review aur manual testing flow

> Historical review snapshot: the former one-file limit and command flow below
> have been superseded. Use the [current multi-file manual flow](multi-file-sharing.md)
> for session-aware commands, guest sharing, and multiple independent files.

Review date: 15 November 2026. Scope: existing PB-01 through PB-05 local prototype.
Yeh PB-06 ki manual demo completion ya production-readiness sign-off nahi hai.

## Review mein kya check/fix hua

Extension activation/commands, session client, native document providers, source
capture/coalescing, filesystem policy, protocol schemas, relay/session authority,
tests, workspace/build/debug configuration aur participant launcher review kiye.
Existing unrelated/uncommitted work preserve kiya; dependencies change nahi ki.

| Finding | Fix aur evidence |
| --- | --- |
| Cached shared URI native editor se dobara open ho to closed-tab unsubscribe ke baad updates restore nahi hoti thin | Opened tabs ab authorized latest snapshot fetch karke subscription restore karti hain. New native regression pehle stale text par fail hua, fix ke baad latest text aur subsequent live update dono pass |
| Share startup ke asynchronous gap mein controller dispose ho to file phir bhi announce ho sakti thi | Disposed controller rejects new/resuming operations; source close bhi final startup check par reject hota hai. Disposal-race regression pehle fail, ab pass |
| Active owner controller dispose hone par relay mein share reh sakta tha | Dispose withdraws its local share when the connection is still available; independent native test confirms file removed while both participants remain connected |
| Disposal refresh event unregister ke baad execute ho kar `unsupported uri-scheme` log kar sakta tha | Teardown no longer schedules provider refreshes immediately before unregistering. Error was observed in baseline logs and absent from final native suite |
| Owner ka language extension viewer mein installed na ho to forced language assignment open ko fail kar sakta tha | Unknown language now falls back to plain text; native test confirms readable text and subsequent updates. Known TSX/TypeScript highlighting remains covered |
| Server startup text ab bhi kehta tha ke files share nahi hotin | Startup message now describes approved, explicitly selected, read-only sharing |

Additional regressions cover simultaneous ownership, stopping one side without
stopping the other, oversized/binary source rejection, a live UTF-8 buffer crossing
256 KiB, and actual relay request/frame limits with session cleanup.

## Automated results

All final checks below passed:

| Check | Result |
| --- | --- |
| Compile, typecheck, ESLint | Pass |
| Protocol/server tests | **61 passed**, 0 failed; includes real loopback relay tests |
| Filesystem policy tests | **5 passed**, 0 failed |
| Native VS Code-host tests | **25 passed**, 0 failed |
| Total test cases | **91 passed** |
| Participant helper | `node --check scripts/launch-participant.cjs` passed |
| Watch task | Reached `Found 0 errors. Watching for file changes.`; stopped intentionally after 6 seconds (timeout exit 124) |
| Relay CLI smoke | Invalid port rejected; startup, HTTP health response and clean SIGTERM shutdown passed on a separate temporary port |
| Patch whitespace | `git diff --check` passed |

Policy tests were also invoked directly with
`node out/experiments/sharingPolicy.test.js` to see all five individual cases;
this environment's `node --test` output groups that file under one wrapper.

Native checks used installed VS Code **1.145.2**, an isolated test profile,
extension-host Node **v24.22.1**, and temporary loopback ports. Root CLI Node was
**v20.20.0**, pnpm **10.34.4**. The temporary test-runner configuration was removed.
The default VS Code download path was not exercised. Socket/desktop checks ran
outside the restricted sandbox; they did not use or stop your development relay.

Native coverage includes typing blocked in the remote editor, API selection,
language mode, editable local editor beside it, same-document refresh without
stealing focus, both sharing directions, cached-URI reopen, source policy,
stale/wrong-generation replay, dropped-update resync, held reply after revocation,
both-peer/viewer-only disconnect and explicit reapproval. This does not establish
physical clipboard/paste or visual UI results.

Repeated synthetic performance checks also passed:

| Full snapshot size | Receipt + ack p50 / p95 |
| --- | --- |
| 1 KiB | 1.608 / 5.632 ms |
| 16 KiB | 1.986 / 3.050 ms |
| 64 KiB | 4.177 / 6.465 ms |
| 256 KiB | 13.259 / 16.992 ms |

Each size converged over 15 sequential updates; over-limit snapshots were denied.
Native sustained typing previously recorded for this review delivered 5 snapshots
for 30 edits, including 4 while typing, for both 8 KiB and 128 KiB buffers. Final
convergence was approximately 215 / 220 ms after the last edit in that measured
run. Later final native tests passed the same convergence assertions again.

These are small same-machine samples, not WAN or production guarantees. Memory
deltas are unforced-GC observations, not a leak/soak result. Raw synthetic evidence:
[transport](code-review-transport-results.json),
[native typing](code-review-editor-results.json). Earlier PB-05 records were preserved.

## Manual flow — order mein follow karein

Har phase ke baad **Pass / Fail / Pending** note karein. Failure ho to expected
aur actual behavior likhein; next dependent phase se pehle fresh session banaein.
Commands neeche Command Palette (`Ctrl+Shift+P`) mein run karni hain.

### Phase 0 — fixtures, server aur windows

Original project window ke terminal mein yeh optional Linux fixture command paste
karein. Yeh ek **new temporary folder** banati hai; existing files overwrite nahi karti.
Saara content synthetic hai.

```sh
node <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pairbridge-manual-'));
for (const name of ['owner-a', 'owner-b', 'outside']) {
  fs.mkdirSync(path.join(root, name));
}
fs.writeFileSync(path.join(root, 'owner-a', 'a.ts'), "export const messageA = 'A revision 1';\n");
fs.writeFileSync(path.join(root, 'owner-b', 'b.ts'), "export const messageB = 'B revision 1';\n");
fs.writeFileSync(path.join(root, 'owner-a', '.env'), 'SYNTHETIC_ONLY=example\n');
fs.writeFileSync(path.join(root, 'owner-a', 'private.local'), 'synthetic excluded example\n');
fs.writeFileSync(path.join(root, 'owner-a', 'oversized.txt'), 'x'.repeat(256 * 1024 + 1));
fs.writeFileSync(path.join(root, 'owner-a', 'near-limit.txt'), 'x'.repeat(256 * 1024 - 1));
fs.writeFileSync(path.join(root, 'outside', 'outside.ts'), '// synthetic outside root\n');
fs.symlinkSync('../outside/outside.ts', path.join(root, 'owner-a', 'outside-link.ts'));
fs.symlinkSync('.env', path.join(root, 'owner-a', 'env-alias.ts'));
console.log('A shareRoot:', path.join(root, 'owner-a'));
console.log('B shareRoot:', path.join(root, 'owner-b'));
console.log('Outside fixture:', path.join(root, 'outside', 'outside.ts'));
NODE
```

1. Purana debug session **Shift+F5** se stop karein. Old relay terminal mein
   **Ctrl+C**, phir project root se `pnpm run server` run karein; terminal running rakhein.
2. Run and Debug dropdown mein **PB-03: Two Participants** select karke **F5**.
   Name abhi PB-03 hai, lekin current PB-04/PB-05 code bhi isi se run hota hai.
3. Total **3 windows** honi chahiye: original code window + two Extension Development
   Host windows. Original window participant nahi hai.
4. Development windows ko **A (host)** aur **B (participant)** samjhein. A ki
   PairBridge settings mein `pairbridge.shareRoot` ko printed A path aur B mein
   printed B path set karein. Existing setting values note kar lein to restore later.
   Effective workspace settings agar override kar rahi hon to unhein bhi inspect karein.
5. A mein **File: Open File** se `owner-a/a.ts`, B mein `owner-b/b.ts` open karein.
   Is tarah dummy workspace folder ko replace/reload karna zaroori nahi.

**Expected:** relay running, two independent development windows, no active session.
Each participant can edit its own local file.

### Phase 1 — PB-01 quick native-editor check

1. A mein **PairBridge: Update Demo Shared File**, phir **Open Demo Shared File**.
2. TSX demo ka revision notice karein; update twice aur same tab mein revision badalta dekhein.
3. Local `a.ts` ko focus karke demo update karein; focus local editor par rehna chahiye.
4. Demo tab close karke command se reopen karein: latest revision aaye.

**Expected:** native TypeScript React tab, read-only, no Save prompt/backing file.
Yeh independent local simulation hai. Iski Update command actual shared files ko
update nahi karti; unke liye owner ke source mein type karna hota hai.

### Phase 2 — session access aur approval

1. A: **Start Session**, name A, **Copy Invite Code**.
2. B: **Join Session** with `invalid_invite` — error aur No session expected.
3. B: valid code se join — **Awaiting approval** expected. **Share Current File**
   reject hona chahiye; **Open Shared File** mein accessible file nahi honi chahiye.
4. A: **Review Join Requests** → B → **Reject**. B No session par aaye.
5. B dobara join karke **Leave Session** kare; A ke pending requests clear hon.
6. B dobara join; A **Review Join Requests** → **Approve**.

**Expected:** A Host, B Joined. Approval se koi file automatically share nahi hui.
**Show Session Status** se verify kar sakte hain.

### Phase 3 — A → B live file, copy aur read-only

1. A ke `a.ts` mein `A revision 2` likhein, **save na karein**. Active local tab par
   **Share Current File** run karein.
2. B: **Open Shared File**. Unsaved revision 2 bhi visible honi chahiye.
3. A continuously type kare; B ka already-open tab typing ke dauran update ho.
4. B mein select → **Ctrl+C**; apni editable `b.ts` mein **Ctrl+V** karein.
5. Shared tab mein normal typing, paste aur Delete try karein.
6. B ke local editor ko focus dein; A edit kare. Remote update aaye, focus local rahe.

**Expected:** native highlighted tab beside editable local file, copying works,
shared text normal input se modify nahi hota, no dirty marker/Save prompt on remote.
Independent pasted copy editable hai; woh owner's original ko change nahi karti.

### Phase 4 — B → A aur simultaneous ownership

1. B apne local `b.ts` ko active karke **Share Current File**; A **Open Shared File**.
2. Dono apne original source mein edit karein. A ko B ke aur B ko A ke updates milein.
3. A **Stop Sharing** kare. B par A ka remote tab unavailable ho; B ki file A par
   update hoti rahe. Stop Sharing sirf command chalane wale ka share rokta hai.
4. A `a.ts` dobara share kare; B command se new share open kare.
5. A ek new untitled TypeScript buffer share kare. B ka old A-file tab unavailable
   ho aur **Open Shared File** latest selection khole. Phir A `a.ts` wapas share kare.

**Expected:** one selected file per owner, dono side sharing allowed, host hone se
viewer editing rights nahi milte. File replacement starts a fresh share lifecycle.

### Phase 5 — close/reopen, resync aur focus

1. B apna A-file shared tab close kare. A source mein new text type kare.
2. B **Open Shared File** se reopen kare — latest text aaye; A ki next edit live aaye.
3. B remote tab focus karke **Resync Shared File**; content latest rahe, still read-only.
4. B local tab focus karke Resync run kare — clear error expected; local file unchanged.
5. A stop sharing kare; old B tab unavailable. Old tab resync access restore na kare.
   A explicitly re-share kare to B **Open Shared File** se new share open kare.

**Expected:** stale text/new lifecycle mix nahi hota, existing live tab refresh par
close/reopen nahi hota. Supported user reopen path **Open Shared File** hai.
The automated native-URI reopen test is separate from VS Code's history command;
`Ctrl+Shift+T` did not restore the virtual tab in this test host and is not claimed
as verified functionality.

### Phase 6 — synthetic file boundaries aur limits

In A, current share **Stop Sharing** first. Share only these disposable fixtures:

| Selection/action in A | Expected in A/B |
| --- | --- |
| `owner-a/.env` | Excluded error; B gets no new shared file |
| printed `outside/outside.ts` | Outside-root error; no new share |
| `owner-a/outside-link.ts` | Canonical outside-root error; no new share |
| `owner-a/env-alias.ts` | Resolved excluded target error; no new share |
| Add `*.local` to `pairbridge.excludedNames`, select `private.local` | Excluded error; preserve/restore prior configuration afterward |
| `owner-a/oversized.txt` | 256 KiB limit error; no new share |
| Share `near-limit.txt`, then insert two ASCII characters without saving | Initial share succeeds; live oversize stops sharing and B's tab becomes unavailable |
| Restore/select `a.ts` and explicitly share | Normal sharing works again |

**Expected:** rejected content other side par advertise/open nahi hota. Limit
UTF-8 **bytes** ka hai. These exclusions are basename globs, not full path globs,
gitignore import or automatic content/secret detection. Untitled buffers have no
filesystem root; use saved fixtures for boundary tests.

### Phase 7 — leave, end, disconnect aur fresh start

1. Both sides share again. B **Leave Session**: B's owned file disappears from A;
   B's received tabs become unavailable. A remains Host.
2. B same invite se rejoin kare: approval again required. After approval B opens A's
   still-shared latest file; B's own old share automatically restore na ho.
3. A **End Session**: both idle, received tabs unavailable. B old invite se join
   kare — invalid/ended error expected.
4. New start/join/approve/share flow karein. Original terminal mein relay **Ctrl+C**.
   Both development windows lose membership, received views become unavailable.
5. Relay `pnpm run server` se restart. A new session banaye, new invite, B join,
   approval, explicit sharing/open again. Old session silently restore na ho.
6. Host-window-close failure check separately: approved session mein A development
   window close karein; B (agar window running rahe) session ended/unavailable dikhaye.
   Compound has `stopAll: true`, so debugger stopping both windows can prevent
   observing B; that case needs a fresh launch, not a conclusion that cleanup failed.

**Expected:** old access is not restored by reconnect/resync. Loopback test mein
sirf Wi-Fi off karna relay disconnection test nahi hai. There is no Revoke Participant
UI command; revoke authorization/races were tested at the protocol/native test level.

### Phase 8 — repeat aur result record

Phases 2–5 ka complete positive flow twice repeat karein, including role reversal.
Phases 6–7 ke failure checks bhi record karein. Result ke liye yeh template use karein:

| Phase/case | Pass / Fail / Pending | Actual observation / error | Retry result |
| --- | --- | --- | --- |
| 0 setup | Pending | | |
| 1 demo | Pending | | |
| 2 approval/rejection/cancel | Pending | | |
| 3 A → B / copy / read-only | Pending | | |
| 4 B → A / simultaneous / replace | Pending | | |
| 5 reopen / resync / focus | Pending | | |
| 6 exclusions / size limits | Pending | | |
| 7 leave / end / disconnect / restart | Pending | | |
| 8 repeat twice | Pending | | |

Failure report: window A/B, exact command, steps, expected vs actual, error text,
and whether a fresh session reproduces it. Invite codes/private source ki zaroorat
nahi. Actual observations ke bina rows ko Pass na karein.

## Remaining limitations / pending evidence

- All manual rows above are **pending**: no physical keyboard/clipboard or visual
  syntax/focus checks are claimed. F5 compound was inspected and watch verified;
  this review did not manually drive the two-window demo.
- Two actual computers, installed VSIX/packaged workspace dependencies, WAN/TLS,
  network impairment and long-running memory soak remain unverified. Current
  tests establish local source/development-host behavior only.
- One host + one approved participant, one file per owner, 256 KiB UTF-8 full
  snapshots, approximately 300 ms bounded coalescing. No remote editing, persisted
  sessions or automatic reconnect. Previously copied/received text cannot be recalled.
- Root/symlink checks inspect selected paths and buffers; they are not an atomic
  operating-system filesystem sandbox. Exhaustive rename/delete races are not covered.

No commit, push, publish, deployment, GitHub or Notion write was performed.
