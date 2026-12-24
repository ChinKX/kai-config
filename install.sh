#!/usr/bin/env bash
# Idempotent setup for kai-config. Run from anywhere after cloning:
#   cd <repo> && ./install.sh
#
# Principle:
#   SYMLINK the files you hand-edit  -> they stay in lockstep with the repo (no drift).
#   COPY the files apps/installers write to -> their runtime writes never dirty,
#        or leak into, this public repo.
#     - ~/.zshrc                : tool installers append to it.
#     - ~/.claude/settings.json : Claude Code writes runtime state (prefs, approvals).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Relative path from a link's directory to its target, so the stored link carries no
# hardcoded home path. Falls back to an absolute target if python3 is unavailable.
relpath() { python3 -c 'import os,sys; print(os.path.relpath(sys.argv[1], sys.argv[2]))' "$1" "$2" 2>/dev/null || echo "$1"; }

symlink() {  # $1 = repo-relative source, $2 = destination
  local src="$REPO/$1" dest="$2" rel
  mkdir -p "$(dirname "$dest")"
  rel="$(relpath "$src" "$(dirname "$dest")")"
  if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$rel" ]; then echo "ok       $dest"; return; fi
  if [ -L "$dest" ]; then echo "replace  $dest (was -> $(readlink "$dest"))"; fi
  if [ -e "$dest" ] && [ ! -L "$dest" ]; then mv "$dest" "$dest.bak.$(date +%s)"; echo "backup   $dest -> .bak"; fi
  ln -sfn "$rel" "$dest"; echo "symlink  $dest -> $rel"
}

copy_baseline() {  # $1 = repo-relative source, $2 = destination; copy only if missing (preserve app state)
  local src="$REPO/$1" dest="$2"
  mkdir -p "$(dirname "$dest")"
  if [ -e "$dest" ]; then echo "skip     $dest exists (app-managed; baseline at $1)"; return; fi
  cp "$src" "$dest"; echo "copy     $dest (baseline)"
}

# Print the lines ~/.zshrc adds to the managed version it was installed from. That
# is the closest of the current zshrc and every committed one: comparing with only
# the current file would mistake lines since changed in the repo for local ones.
zshrc_extras() {
  local rev base diff_out best="" best_size=""
  for rev in "" $(git -C "$REPO" log --format=%H -- zshrc 2>/dev/null || true); do
    if [ -z "$rev" ]; then base="$(cat "$REPO/zshrc")"
    else base="$(git -C "$REPO" show "$rev:zshrc" 2>/dev/null)" || continue; fi
    diff_out="$(diff <(printf '%s\n' "$base") "$HOME/.zshrc" | grep '^[<>]' || true)"
    if [ -z "$best_size" ] || [ "${#diff_out}" -lt "$best_size" ]; then
      best="$diff_out"; best_size="${#diff_out}"
    fi
  done
  printf '%s\n' "$best" | sed -n 's/^> \{0,1\}//p'
}

migrate_zshrc_extras() {
  local extra local_rc="$HOME/.zshrc.local"
  extra="$(zshrc_extras)"
  [ -n "$extra" ] || return 0
  if [ -e "$local_rc" ] && [[ "$(cat "$local_rc")" == *"$extra"* ]]; then
    echo "skip     ~/.zshrc.local already has the extra lines"; return 0
  fi
  # Edits inside a managed block can leave a fragment; never source a broken file.
  if command -v zsh >/dev/null 2>&1 && ! printf '%s\n' "$extra" | zsh -n 2>/dev/null; then
    echo "warn     ~/.zshrc has local edits that can't be migrated automatically;"
    echo "         copy what you need from the backup below into ~/.zshrc.local"; return 0
  fi
  { echo ""; echo "# migrated from ~/.zshrc by install.sh on $(date +%F)"; printf '%s\n' "$extra"; } >> "$local_rc"
  echo "migrate  ~/.zshrc extra lines -> ~/.zshrc.local"
}

# 1) Symlinked — hand-edited, kept in lockstep with the repo.
symlink claude/CLAUDE.md "$HOME/.claude/CLAUDE.md"
#    Custom output styles, each symlinked like CLAUDE.md. Machine-local styles you
#    don't track can live alongside these in ~/.claude/output-styles/.
for style in "$REPO"/claude/output-styles/*.md; do
  symlink "claude/output-styles/$(basename "$style")" "$HOME/.claude/output-styles/$(basename "$style")"
done

# 2) Copied — app/installer write-targets, kept out of the repo.
#    zshrc: install your config, backing up any existing one first. Lines that
#    tool installers appended (bun, opencode, ...) are migrated to the untracked
#    ~/.zshrc.local, which the managed zshrc sources — so re-installs never
#    deactivate them.
if [ -e "$HOME/.zshrc" ] && ! cmp -s "$REPO/zshrc" "$HOME/.zshrc"; then
  migrate_zshrc_extras
  mv "$HOME/.zshrc" "$HOME/.zshrc.bak.$(date +%s)"; echo "backup   ~/.zshrc -> .bak"
fi
cp "$REPO/zshrc" "$HOME/.zshrc"; echo "copy     ~/.zshrc"
#    settings.json: bootstrap only if absent (never clobber accumulated Claude state).
copy_baseline claude/settings.json "$HOME/.claude/settings.json"

# 3) Machine-local file so the CLAUDE.md @import resolves (kept untracked).
#    Seeded from the tracked template — then adjust per machine.
[ -e "$HOME/.claude/local.md" ] || { cp "$REPO/claude/local.md.example" "$HOME/.claude/local.md"; echo "seed     ~/.claude/local.md (from claude/local.md.example)"; }

# 4) Enable the pre-commit leak gate for this clone.
git -C "$REPO" config core.hooksPath .githooks && echo "config   core.hooksPath=.githooks"

# 5) reflect tool: opt-in adoption, gated — see claude/reflect/install.sh for details.
#    Installing it enables a SessionEnd hook that reads session transcripts, so it
#    is never enabled by a plain `install.sh` run — the operator must ask for it.
if [ -n "${REFLECT_INSTALL:-}" ]; then
  bash "$REPO/claude/reflect/install.sh"
else
  echo "skip     reflect (opt-in) — enable with: REFLECT_INSTALL=1 bash claude/reflect/install.sh"
fi

# 6) Warn about optional tools zshrc guards for, so shells stay clean but you know what's missing.
missing=()
command -v cargo  >/dev/null 2>&1 || missing+=("cargo (rustup):  https://rustup.rs")
command -v fzf    >/dev/null 2>&1 || missing+=("fzf:              brew install fzf")
command -v zoxide >/dev/null 2>&1 || missing+=("zoxide:           brew install zoxide")
command -v nvim   >/dev/null 2>&1 || missing+=("nvim:             brew install neovim")
if [ "${#missing[@]}" -gt 0 ]; then
  echo ""
  echo "warn     zshrc guards these but they're not installed yet:"
  for m in "${missing[@]}"; do echo "           $m"; done
fi

echo ""
echo "Done. Restart Claude Code to load CLAUDE.md, then run: source ~/.zshrc"
echo "Per-machine / internal settings go directly in ~/.claude/settings.json (a local copy, never tracked)."
