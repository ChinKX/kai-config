# reflect — implementation plan

> **Reconstructed 2026-07-28** from the task briefs and the build ledger, both of which lived in
> untracked build scaffolding. Design rationale is in
> [the spec](../specs/2026-07-28-reflect-design.md). Status is recorded as built, so this doubles
> as the build record.

## Approach

Ten tasks, each a vertical slice with its own tests, built TDD with a review pass per task and a
review of the whole branch at the end. Dependencies run bottom-up: pure library functions first,
then the pieces that compose them, then the hook and the human-facing skill, then the installer.

Everything is dependency-free Node (`node:*` only) plus one bash entry point, so there is no
install step and nothing to keep patched.

## Tasks

| # | Task | Produces | Status |
|---|---|---|---|
| 1 | Transcript parser | `lib/transcript.mjs` | done — 1 review fix |
| 2 | Significance gate | `lib/gate.mjs` | done — 1 test-hardening fix |
| 3 | PII + topic filter | `lib/filter.mjs` | done — security-critical |
| 4 | Path resolution | `lib/paths.mjs` | done — worktree fix |
| 5 | Queue + ledgers | `lib/queue.mjs` | done |
| 6 | Distiller | `distiller/` | done — 2 Critical, 2 Important fixed |
| 7 | Audit scanner | `audit/scan.mjs` | done — `ageDays` bug fixed |
| 8 | SessionEnd hook | `hook/` | done — 1 Critical fixed |
| 9 | Review + apply | `skill/reflect-review/` | done — 1 Critical fixed |
| 10 | Installer + wiring | `install.sh` | done — not executed |

### Task 1 — Transcript parser
`parseTranscript(jsonlText) => { messages, editCount, turnCount }`. Drops sidechains and
non-message records. Spec §5.

### Task 2 — Significance gate
`shouldReflect({ parsed, reason }) => { pass, why }`. Spec §6.

### Task 3 — PII + topic filter *(security-critical)*
`loadConfig` / `scrub` / `isExcludedTopic`. Spec §7. Config is machine-local and untracked.

### Task 4 — Path resolution *(worktree fix)*
`slugify` / `memoryDirFor`, git-root based with an injectable runner so it is testable without a
real repo. Spec §8.

### Task 5 — Queue + ledgers *(atomicity)*
`enqueue` (temp+rename) / `readQueue` / `appendLedger` / `logLine`. Spec §10.

### Task 6 — Distiller
`prompt.md` + `processProposals`. The `claude -p` call itself is integration-tested; this task
unit-tests the safety-critical post-processing. Spec §9.

### Task 7 — Audit scanner
`scoreMemory` / `recallCount` / `gather`. Spec §14.

### Task 8 — SessionEnd hook
`reflect-hook.sh` + `gate-cli.mjs` + `run.mjs`. Detach fast, guard against recursion, fail closed.
Spec §11.

### Task 9 — `/reflect-review` skill + apply
`SKILL.md` + `applyProposal`. Spec §12.

### Task 10 — Installer + wiring
`claude/reflect/install.sh`, called from the repo installer, gated behind `REFLECT_INSTALL`.
Spec §15.

## Post-build work

Not in the original ten tasks; all landed after the branch review.

- **Distiller egress (H2).** Three attempts to stop the distiller child exfiltrating: a short
  denylist that leaked to `PowerShell` on first smoke test, a 46-name CLI-validated list that was
  still enumeration-dependent and shipped marked *unclosed*, and finally `--disallowedTools '*'`
  verified against the live CLI. Spec §9.3.
- **Decision recording.** The review step had no code path — everything after `readQueue` was
  prose. Added `decide.mjs` as the single entry point so every decision is applied, consumed, and
  recorded as one step. Spec §13.
- **Hardening.** Installer gated behind `REFLECT_INSTALL`; queue filenames confined; index
  references matched as whole tokens; shared helpers de-duplicated.
- **Docs.** `claude/reflect/README.md` with the two flowcharts; this plan and the spec.

## Verification

- `node --test 'claude/reflect/test/*.test.mjs'` — 73 pass, 1 skipped.
- `REFLECT_SMOKE=1` additionally runs the live-CLI egress check.
- The hook is **not enabled**. Installing the repo does not wire it; that is a separate deliberate
  step (spec §15).

## Deferred

Tracked in spec §16: `applyProposal` still reachable, minimal `MEMORY.md` index maintenance,
ledger durability, `danglingIndex` prose false-flags.
