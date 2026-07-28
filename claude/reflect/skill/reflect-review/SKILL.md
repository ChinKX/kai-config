---
name: reflect-review
description: Review and apply reflect's queued memory proposals; run the periodic audit when due. Use when the user runs /reflect-review or asks to review reflect proposals.
---
# reflect-review
1. Resolve `<memoryDir>` via `lib/paths.mjs` from the cwd.
2. `readQueue` → for each entry show a diff + its evidence (pointer/paraphrase/score); ask accept / edit / skip / reject.
3. Record the answer by calling `decide(memoryDir, { file, proposal, decision, proposed, note })` — once per proposal, for **every** decision including skip and reject. It is the only supported way to act on a proposal: it applies the change, consumes the queue entry, and writes the ledger record as one step. Do not write memory files or the queue by any other route.
   - `edit` → pass the user's text as `proposed`.
   - `reject` → pass the user's reason as `note` if they gave one.
   - rule-kind → emit a diff for the user to commit themselves, then `skip`; never write the symlinked CLAUDE.md.
4. If `sessionsSinceAudit(memoryDir) ≥ 20` or `--audit`: run `audit/scan.mjs`, enqueue its candidates, review them the same way, then `recordAudit(memoryDir)`.
5. Print a summary incl. any failed reflections from `reflect.log`.
