#!/usr/bin/env bash
# reflect-hook.sh — SessionEnd. Fast, detached, side-effect-only.
set -euo pipefail
[ -n "${CLAUDE_REFLECT:-}" ] && exit 0            # recursion guard
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
payload="$(cat)"
cwd="$(printf '%s' "$payload" | jq -r '.cwd // empty')"
tpath="$(printf '%s' "$payload" | jq -r '.transcript_path // empty')"
reason="$(printf '%s' "$payload" | jq -r '.reason // "other"')"
CLAUDE_REFLECT=1 nohup node "$DIR/run.mjs" --cwd "$cwd" --transcript "$tpath" --reason "$reason" >/dev/null 2>&1 &
disown 2>/dev/null || true
exit 0
