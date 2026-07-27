#!/usr/bin/env bash
# claude/reflect/install.sh — symlink source, jq-merge the hook, seed local config.
#
# Adoption is opt-in and gated: running this script enables a SessionEnd hook that
# reads transcripts to propose memory updates. Enabling it in a regulated or
# PII-sensitive environment requires appropriate risk/compliance sign-off —
# see the final message below.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# 1) Symlink the skill so it stays in lockstep with the repo.
mkdir -p "$HOME/.claude/skills"
ln -sfn "$SRC/skill/reflect-review" "$HOME/.claude/skills/reflect-review"
echo "symlink  $HOME/.claude/skills/reflect-review -> $SRC/skill/reflect-review"

# 2) Seed local config only if absent (never clobber operator edits).
CFG="$HOME/.claude/reflect/config"
mkdir -p "$CFG"
[ -e "$CFG/pii-patterns.json" ] || {
  echo '["(?<![0-9])\\d{6}-\\d{2}-\\d{4}(?![0-9])","(?<![0-9])\\d{12}(?![0-9])","\\+60\\d{8,10}"]' > "$CFG/pii-patterns.json"
  echo "seed     $CFG/pii-patterns.json"
}
[ -e "$CFG/topic-exclude.json" ] || {
  echo '["\\bAML\\b","\\bCFT\\b","credit\\s+decision","complaint","capital\\s+adequacy","liquidity"]' > "$CFG/topic-exclude.json"
  echo "seed     $CFG/topic-exclude.json"
}
[ -e "$CFG/repo-killlist.json" ] || {
  echo '[]' > "$CFG/repo-killlist.json"
  echo "seed     $CFG/repo-killlist.json"
}

# 3) Make sure the hook is executable.
chmod +x "$SRC/hook/reflect-hook.sh"

# 4) jq-merge the SessionEnd hook (async), idempotent — never double-adds.
S="$HOME/.claude/settings.json"
[ -e "$S" ] || echo '{}' > "$S"
TMP="$(mktemp)"
jq --arg cmd "$SRC/hook/reflect-hook.sh" '.hooks.SessionEnd = ((.hooks.SessionEnd // []) as $e | if any($e[]?.hooks[]?; .command == $cmd) then $e else $e + [{"hooks":[{"type":"command","command":$cmd,"async":true}]}] end)' "$S" > "$TMP" && mv "$TMP" "$S"
echo "hook     SessionEnd -> $SRC/hook/reflect-hook.sh (async)"

echo ""
echo "reflect installed. Restart Claude Code to load the hook."
echo ""
echo "NOTE: this hook reads session transcripts to propose memory updates."
echo "In a regulated environment, get the appropriate risk/compliance/legal sign-off before"
echo "turning it on for any team handling customer data, AML/CFT, credit, or PDPA-sensitive flows."
