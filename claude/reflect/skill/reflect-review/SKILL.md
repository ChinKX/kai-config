---
name: reflect-review
description: Review and apply reflect's queued memory proposals; run the periodic audit when due. Use when the user runs /reflect-review or asks to review reflect proposals.
---
# reflect-review
1. Resolve `<memoryDir>` via `lib/paths.mjs` from the cwd.
2. `readQueue` → for each proposal show a diff + its evidence (pointer/paraphrase/score); ask accept / edit / skip / reject.
   - reject → append to `.reflect/dismissed.jsonl`.
   - accept/edit → `applyProposal` (rule-kind: emit a diff for the user to commit themselves; never write the symlinked CLAUDE.md).
3. If `sessionsSinceAudit ≥ 20` or `--audit`: run `audit/scan.mjs`, enqueue its candidates, review them the same way.
4. Print a summary incl. any failed reflections from `reflect.log`.
