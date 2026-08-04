# reflect

Reads a **finished** Claude Code session, distils durable lessons, and parks them as
proposals **you approve** before anything is written to memory. Nothing is auto-applied:
the human review step is the only code that writes memory files.

## How it works

The queue is the seam. Everything above it is automatic and can only ever *discard*;
everything below it needs a human, and is the only code that writes memory.

### Session → proposal (automatic, detached, never blocks you)

```mermaid
flowchart TD
    START(["Claude Code session ends"]) --> HOOK["reflect-hook.sh<br/>SessionEnd hook"]
    HOOK --> DONE(["CLI exits immediately"])
    HOOK -.->|"nohup + disown"| RUN["run.mjs · detached dispatcher"]

    STOP["run stops<br/>reason logged to reflect.log"]

    RUN --> KILL{"per-repo kill switch"}
    KILL -->|"killed"| STOP
    KILL -->|"ok"| GUARD{"recursion guard<br/>CLAUDE_REFLECT set?"}
    GUARD -->|"yes — this IS the distiller"| STOP
    GUARD -->|"no"| PARSE["parseTranscript<br/>drop sidechains + tool noise<br/>count turns and edits"]
    PARSE --> SIG{"significance gate<br/>turns · edits · exit reason"}
    SIG -->|"not significant"| STOP
    SIG -->|"significant"| LLM["claude -p headless child<br/>--disallowedTools '*' · 120s cap<br/>fed capped convo + existing memory"]
    LLM --> OK{"parseable JSON?<br/>PII + topic config loaded?"}
    OK -->|"no — fail closed"| STOP
    OK -->|"yes"| ALLOW["allowlist rebuild<br/>unknown fields dropped by construction"]
    ALLOW --> TOPIC{"isExcludedTopic<br/>over all free text"}
    TOPIC -->|"excluded"| DROP["proposal discarded"]
    TOPIC -->|"ok"| SCRUB["scrub · PII redaction on every string"]
    SCRUB ==>|"enqueue · tmp + rename"| QUEUE[(".reflect/queue/")]

    classDef stop fill:#f8d7da,stroke:#b02a37,color:#58151c
    classDef store fill:#e2e3e5,stroke:#41464b,color:#141619
    class STOP,DROP stop
    class QUEUE store
```

### Proposal → memory (human-gated)

```mermaid
flowchart TD
    QUEUE[(".reflect/queue/")] ==> SKILL["/reflect-review<br/>diff + evidence, one proposal at a time"]
    SKILL --> ASK{"accept · edit · skip · reject"}
    ASK ==> DECIDE["decide.mjs — the only entry point<br/>apply + consume + record as one step"]

    DECIDE -->|"accept"| APPLY["applyProposal<br/>atomic write · MEMORY.md index upkeep<br/>archive on DELETE · index backed up first"]
    DECIDE -->|"edit — the user's text"| APPLY
    DECIDE -->|"skip"| KEEP["stays queued for a later review"]
    DECIDE -->|"reject"| DIS[("dismissed.jsonl<br/>digest only — rejected text never kept")]

    APPLY ==> MEM[("memory/<br/>topic .md · MEMORY.md · archive/")]
    DECIDE -.->|"every decision, including<br/>ones that fail to apply"| LED[("state.jsonl<br/>append-only ledger")]

    LED -.-> COUNT{"sessionsSinceAudit ≥ 20?<br/>derived from the ledger"}
    COUNT -->|"yes"| SCAN["audit/scan.mjs<br/>score size · age · recall · distinctiveness<br/>flag MEMORY.md index drift"]
    SCAN ==>|"cleanup candidates re-enter as proposals"| QUEUE

    classDef store fill:#e2e3e5,stroke:#41464b,color:#141619
    classDef human fill:#d1e7dd,stroke:#0f5132,color:#0a3622
    class QUEUE,MEM,LED,DIS store
    class SKILL,ASK human
```

**Reading them:** thin arrows are control flow, thick arrows are a proposal moving between
stages, dotted arrows are records and reads. Red is a path that ends without proposing
anything; green is the human in the loop. The existing memory store is also read back into
the distiller as context, so it knows what it already knows.

## What lives where

Everything is under `~/.claude/projects/<repo-slug>/memory/` — outside the repo, never committed.

```
memory/
├── MEMORY.md              index, one line per topic file
├── <topic>.md             the memories themselves
├── archive/               DELETEd memories, kept with an expiry stamp
└── .reflect/
    ├── queue/*.json       proposals awaiting review
    ├── state.jsonl        append-only: session-end + every review decision
    ├── dismissed.jsonl    rejected proposals, by digest — no text retained
    ├── reflect.log        gate/distiller events, drops, redactions
    ├── backups/           MEMORY.md snapshot taken before each apply
    └── cache/recall.json  transcript-index cache for audit scoring
```

## What is recorded

Every decision that goes through `decide.mjs` appends one `review` record to `state.jsonl`:
the decision, target, kind, verdict, timestamp, whether the apply succeeded, and whether the
queue entry was consumed. A decision that *fails* to apply is recorded too, then rethrown.

An edit records that the text changed and a digest of the original — **not** the original
wording. Editing is frequently how something sensitive gets stripped, so retaining the
pre-edit text would defeat the edit. Same reasoning for `dismissed.jsonl`, which stores a
digest sufficient to recognise a re-proposal without keeping what you rejected.

## Safety properties

| Property | Mechanism |
|---|---|
| Never blocks the CLI | hook detaches with `nohup` + `disown`, returns immediately |
| Never recurses | distiller child runs with `CLAUDE_REFLECT` set; the gate refuses when it sees it |
| Distiller cannot exfiltrate | spawned with `--disallowedTools '*'`, verified against the live CLI |
| Unknown model fields cannot reach disk | proposals rebuilt from a key allowlist, not filtered |
| No filter, no proposals | missing PII/topic config stops the run rather than passing text through |
| Nothing escapes the memory dir | apply targets and queue names are bare-name validated, paths rebuilt |
| Per-repo opt out | kill switch checked before the transcript is even read |

## Tests

```sh
node --test 'claude/reflect/test/*.test.mjs'      # 73 pass, 1 skipped
REFLECT_SMOKE=1 node --test 'claude/reflect/test/*.test.mjs'   # + live-CLI egress check
```

The skipped test spawns the real CLI to assert `Bash` stays blocked under
`--disallowedTools '*'`. It is opt-in because it costs a model call, and it exists because
the wildcard is a CLI behaviour we depend on rather than an architectural guarantee — it is
what catches a change in wildcard semantics on upgrade.

## Install

Not enabled by installing this repo. Wiring the `SessionEnd` hook is deliberate and separate:

```sh
REFLECT_INSTALL=1 claude/reflect/install.sh
```
