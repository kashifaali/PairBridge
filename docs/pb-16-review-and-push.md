# Review through PB-16

Scope: review and verify all current PairBridge work through PB-16, fix issues,
and push the complete reviewed source and CI workflow. PB-17 packaging and the
physical two-laptop release gate are explicitly excluded.

## Review fixes

- Reviewed sharing roots now compare creation time as well as canonical path,
  device and inode. A replaced root with a reused inode cannot retain the old
  review. A regression also verifies that ordinary folder content changes remain
  valid and do not force unnecessary review.
- Session → Your sharing displays the reviewed folder's basename instead of only
  a generic reviewed indicator. The Stop Sharing Folder action stays available.
- The native session UX test no longer re-registers the production Session view.
  It activates the real extension first, verifies folder identity/action data,
  then exercises the real Session view focus command. This avoids masking or
  replacing the product's view in the test process.

## Verification on 2026-11-21

- Node 24 full quality gate: **182 tests passed**, zero failures.
- Full native VS Code 1.147.0 suite under Xvfb: **61 tests passed**, zero failures,
  zero retries. Includes two-process copying/read-only behavior, sharing in both
  directions, dirty updates, create/rename/delete/recreate, subscription cleanup,
  reconnect/reapproval, held replies, revocation and diagnostics/state checks.
- **243 distinct passing cases** in this final review run.
- Typecheck, compile, zero-warning lint, workflow actionlint and diff whitespace
  checks passed. A recognizable credential-pattern scan found no matches; this is
  not a claim of a comprehensive secret audit.
- Existing synthetic fixtures and local changes are included; no replacement
  scaffold, remote editing, packaging or deployment is introduced.

The hosted run for the pushed commit is linked in the delivery message. Current
runs are visible in [GitHub Actions](https://github.com/kashifaali/PairBridge/actions).
Earlier PB-16 reports describe pre-push evidence and remain historical records.

Human theme/screen-reader visual sign-off, Windows/macOS, installed VSIX and real
two-laptop testing remain separate gates. Automated native view checks do not
claim those manual checks passed. Temporary watcher and VS Code startup messages
may still appear in successful native-test logs.
