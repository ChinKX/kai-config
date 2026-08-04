# reflect — design spec

> **Reconstructed 2026-07-28.** The original spec was never committed and is gone; only its
> section citations survived, in `apply.mjs` (`§12`/`§16.2`) and `run.mjs` (`§9`). This document
> is rebuilt from the task briefs, the build ledger, and the shipped code, and is numbered so
> those citations resolve. Where the shipped behaviour diverges from the original intent, the
> shipped behaviour is what is specified here, with the divergence noted.

## 1. Purpose

Claude Code forgets everything between sessions. A memory store fixes that only if something
keeps it current, and keeping it current by hand does not happen. `reflect` reads a **finished**
session, distils what is worth remembering, and queues it as a proposal for a human to approve.

The design constraint that shapes everything else: **an automated writer of memory is an
automated writer of your future context.** A bad memory is not a bad note, it is a persistent
instruction to every later session. So nothing reaches the memory store without a human saying
yes, and every stage before that point can only discard.

## 2. Non-goals

- **Not a live observer.** It reads transcripts after the fact. It never participates in a session.
- **Not automatic.** No proposal is ever applied without a human decision. There is no "trusted"
  class of proposal that bypasses review.
- **Not a knowledge base.** It maintains a small store of durable working facts, not documentation.
- **Not multi-user.** Single machine, single human, local files. No sync, no server.

## 3. Trust boundaries

| Boundary | Trusted? | Consequence |
|---|---|---|
| The transcript | No — contains whatever was pasted into a session | Parsed and filtered before it reaches a model |
| The distiller model | **No** | Output rebuilt from an allowlist; the child gets no tools |
| The distiller child process | **No** | Spawned with `--disallowedTools '*'`, no egress |
| The queue | No | Re-validated at review time; a corrupt entry is skipped, not fatal |
| The human at review | Yes | The only writer of memory |

The distiller is the sharp edge: it is a model holding session text, so its tool access is the
exfiltration surface (§9.3).

## 4. Architecture

Two phases either side of a queue.

**Producer** — automatic, detached, must never block the CLI. `SessionEnd` hook → gate → distiller
→ filter → enqueue. Every step can only discard; none can write memory.

**Consumer** — human-gated. `/reflect-review` → `decide.mjs` → apply. The only code that writes
memory files.

The queue is the seam and the security boundary. A proposal crossing it has already been
allowlisted, topic-filtered, and PII-scrubbed, and still cannot become a memory without a human.

## 5. Transcript parsing — `lib/transcript.mjs`

`parseTranscript(jsonlText) => { messages: {role, text}[], editCount, turnCount }`

- Drops `isSidechain: true` records and non-message record types.
- `editCount` counts assistant `tool_use` blocks whose name matches `/edit|write|str_replace|multiedit/i`.
  Scoped to assistant turns: a `tool_use` block on a user record is a result echo, not an edit.
  `TodoWrite` is excluded — it matches `write` but edits nothing.
- `turnCount` ignores user records carrying only a `tool_result` block.

## 6. Significance gate — `lib/gate.mjs`

`shouldReflect({ parsed, reason }) => { pass, why }`. Passes iff **all** hold:

- `reason ∉ {clear, resume}` — a cleared or resumed session has no meaningful end state.
- `turnCount >= 6`.
- `editCount >= 1` **or** a user message matches `/\bno,|don't|actually|not\b.*\binstead|wrong\b/i`.

The correction pattern is the point: a session where the human corrected the model is where the
durable lessons are, even if nothing was edited. `why` is recorded either way, so a session that
does not reflect still says why in `reflect.log`.

## 7. PII and topic filter — `lib/filter.mjs`

- `loadConfig(dir)` → `{ pii: RegExp[], topics: RegExp[] }` compiled case-insensitively from
  `pii-patterns.json` and `topic-exclude.json`. Both are machine-local and untracked.
- `scrub(text, cfg)` → `{ text, hadPII }`, replacing matches with `[REDACTED]`.
- `isExcludedTopic(text, cfg)` → boolean.

**Fail closed.** A missing or unreadable config stops the run. There is no default-permissive
path, because a filter that silently degrades to "allow everything" is worse than no filter.

**Patterns must use digit-boundary lookarounds**, e.g. `(?<![0-9])\d{12}(?![0-9])`, not `\b`
anchors. `\b` treats underscore as a word character, so an identifier glued into a filename —
`file_<12-digit-id>.md` — evades a `\b`-anchored pattern. This was a real bug, found by a test.

## 8. Paths and storage — `lib/paths.mjs`

`memoryDirFor(cwd, { run })` resolves the git root via an injectable runner (default
`git rev-parse --show-toplevel`) and returns `~/.claude/projects/<slug>/memory`, where `slug`
maps `/` and `.` to `-`. Resolving from the **git root** rather than cwd is what makes a worktree
share the main checkout's memory instead of starting an empty one.

```
memory/
├── MEMORY.md              index, one line per topic file
├── <topic>.md             the memories
├── archive/               DELETEd memories, expiry-stamped
└── .reflect/
    ├── queue/*.json       proposals awaiting review
    ├── state.jsonl        append-only: session-end, review, audit records
    ├── dismissed.jsonl    rejected proposals, by digest
    ├── reflect.log        gate/distiller events, drops, redactions
    ├── backups/           MEMORY.md snapshot per apply
    └── cache/recall.json  transcript-index cache for audit scoring
```

`REFLECT_MEMORY_DIR` may redirect where state is written. It may **not** affect whether the kill
switch is checked (§11).

## 9. Distiller — `distiller/`

### 9.1 Input hygiene

The distiller is fed the **parsed, filtered conversation**, never the raw transcript JSONL, so
sidechain records, non-message records, and base64 tool payloads never reach the model. Both the
conversation and the existing memory store are size-capped before the call; the store is capped
too, because a large store would otherwise blow the budget the transcript cap exists to protect.

### 9.2 Invocation

A headless `claude -p` child under a 120s hard timeout, with `CLAUDE_REFLECT=1` set on the child
only — that variable is the recursion guard (§11), and setting it any wider would disable
reflection for the parent too.

### 9.3 Egress

Spawned with `--disallowedTools '*'`.

Two earlier attempts failed. A short enumerated denylist leaked immediately — with `Bash` denied
the model reached for `PowerShell`, which was not on the list; the list had been built from a
model's own account of its tools, which is not a sound source for a security control. Extending
it to 46 CLI-validated names (including `Artifact`, `SendUserFile`) closed the known holes but
stayed enumeration-dependent, so it could not cover a tool a future release adds.

`'*'` is not enumeration-dependent. It is verified against the live CLI: the wildcard is accepted,
it really blocks `Bash` and `Read`, and the distiller still produces parseable output under it.
Because this is a CLI behaviour rather than an architectural guarantee, an opt-in smoke test
(`REFLECT_SMOKE=1`) spawns the real CLI and asserts the block still holds — that is what catches
a change in wildcard semantics on upgrade.

### 9.4 Output handling — `processProposals`

Model output is untrusted, so proposals are **rebuilt from an allowlist**, not filtered:

- Top level: `verdict`, `origin`, `kind`, `scope`, `target`, `proposed`, `supersedes`, `source`,
  `confidence`, `sessionId`.
- Evidence: `pointer`, `paraphrase`, `sightings`, `auditScore`.

Anything not named is dropped by construction. This supersedes the original intent of stripping a
known `evidence.excerpt` field — an allowlist does not need to anticipate the field it is
excluding. Then: topic exclusion over all free text (pre-scrub), PII scrub of every string
anywhere in the object, enqueue. A malformed entry is dropped without taking the batch down.

## 10. Queue and ledgers — `lib/queue.mjs`

- `enqueue` writes `.reflect/queue/<sessionId>-<pid>-<seq>.json` via temp+rename. `sessionId`
  comes from model output, so it is reduced to an allowlisted charset — it can never widen the
  write path.
- `readQueue` skips an unreadable or non-JSON entry and logs it, so one corrupt file cannot block
  the whole review.
- `appendLedger` / `logLine` / `appendDismissed` append one JSON line to `state.jsonl`,
  `reflect.log`, `dismissed.jsonl`.

## 11. SessionEnd hook — `hook/`

`reflect-hook.sh` reads the hook JSON on stdin and detaches immediately with `nohup` + `disown`
(`setsid` is unavailable on macOS), returning 0 fast. **The CLI is never blocked.**

`run.mjs` is the detached dispatcher, in order:

1. **Kill switch**, per-repo, fail-closed, checked before the transcript is read — a disabled repo
   pays no cost. Unconditional: `REFLECT_MEMORY_DIR` cannot bypass it.
2. **Recursion guard** — refuses when `CLAUDE_REFLECT` is set, i.e. when this session *is* the
   distiller. An inverted guard here was a CRITICAL bug found in review.
3. Parse (§5), gate (§6), ledger the `session-end` record.
4. On pass, distil (§9); on any failure, log and stop.

## 12. Review and apply — `skill/reflect-review/`

`applyProposal(memoryDir, proposal) => { backup }`:

- `ADD`/`UPDATE` — atomic temp+rename write of the target topic file.
- `DELETE` — copy to `archive/` with an `expired` timestamp stamp, then remove the original.
- `kind === 'rule'` — refuses. Rule changes are staged as a diff for the human to commit; the
  symlinked `CLAUDE.md` is never written.
- `MEMORY.md` is copied to `.reflect/backups/` before every apply.

**Target validation.** A target must be a bare `*.md` filename and must not be `MEMORY.md` itself.
Forbidding separators outright means the join cannot escape the memory dir — stronger than a
`basename()`/`..` pair.

**Index maintenance.** `ADD`/`UPDATE` add a reference line if none exists; `DELETE` removes it.
Index lines are matched as whole references, so deleting `git.md` does not strip `legacy-git.md`,
and a markdown-link line `- [Build](project_build.md)` counts as already indexed. This is
deliberately minimal — see §16.2.

## 13. Decision recording

`decide.mjs` is the single entry point for a human decision, and the only supported way to act on
a proposal. It applies, consumes the queue entry, and appends the ledger record as one step:

| Verdict | Memory | Queue entry | Recorded |
|---|---|---|---|
| `accept` | applied | consumed | `review` record |
| `edit` | user's text applied | consumed | + `originalDigest` |
| `skip` | — | stays queued | `review` record |
| `reject` | — | consumed | + `dismissed.jsonl` |

A decision that fails to apply is recorded with `ok: false` and the error, **then** rethrown — a
decision made and attempted is still a decision.

An edit records a digest of the distiller's original wording, not the wording. Editing is
frequently how something sensitive gets stripped, so retaining the pre-edit text would defeat the
edit. `dismissed.jsonl` stores a digest for the same reason: enough to recognise a re-proposal
without keeping what was rejected.

Queue filenames are validated like apply targets, and **rejected rather than normalised**:
`basename()` alone would confine the path, but would make a traversing input look like a decision
that applied and consumed nothing.

## 14. Audit scanner — `audit/scan.mjs`

Runs when `sessionsSinceAudit(memoryDir) >= 20`, derived by counting `session-end` records since
the last `audit` marker in the ledger rather than stored in a counter file — nothing separate to
corrupt or reset.

`scoreMemory(mem, ctx)` sums six 0–2 axes — generality, relevance, currency, nonRedundancy,
frequency, specificity — to a 0–12 total: `>=9 KEEP`, `5–8 REVISE_MERGE`, `<5 DROP`.
`ctx.contradicted === true` overrides to `DROP`.

`recallCount` is the proven-use signal: how many past sessions mention a memory's rarest
distinctive term, via a cached transcript index. A memory nothing ever recalls is a memory that
is not earning its context budget.

Candidates re-enter as ordinary proposals and go through the same human review. The audit never
deletes anything itself.

## 15. Installation

Not enabled by installing the repo. `REFLECT_INSTALL=1 claude/reflect/install.sh` is a separate,
deliberate step that merges the `SessionEnd` hook and seeds the local PII/topic config. In a
regulated or PII-sensitive environment, the hook should not be enabled without the appropriate
risk/compliance sign-off.

## 16. Known gaps and deferred work

### 16.1 `applyProposal` is still a reachable export
Routing decisions through `decide.mjs` narrows the prose dependency from four instructions to one,
but does not make the old path impossible. `SKILL.md` no longer mentions it. Making it private
would break the `apply.test.mjs` seam.

### 16.2 `MEMORY.md` index maintenance is minimal
Add-a-line / remove-a-line only (§12). Not the budgeted rewrite — re-ordering, re-hooking, holding
a length ceiling — that the index deserves. Fast-follow.

### 16.3 The ledger is a plain local file
`state.jsonl` sits outside the repo with nothing rotating it and nothing protecting it from
truncation. Adequate as a personal audit trail; not evidence.

### 16.4 `danglingIndex` can false-flag prose
The audit's dangling-reference check uses a whole-file `.md` regex, so a prose mention of a
filename reads as an index reference. Tighten once the `MEMORY.md` index format is pinned down.

## 17. Testing

`node --test 'claude/reflect/test/*.test.mjs'` — 73 pass, 1 skipped. No external dependencies.

The glob matters: `node --test claude/reflect/test/` with a trailing slash errors on Node v24.

The skipped test is the `REFLECT_SMOKE=1` live-CLI egress check (§9.3). It is opt-in because it
costs a model call.
