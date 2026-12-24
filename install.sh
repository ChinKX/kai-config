#!/usr/bin/env bash
# Idempotent setup for kai-config. Run from anywhere after cloning:
#   cd <repo> && ./install.sh
# Read-only drift report (exits non-zero on drift, cron/CI-friendly):
#   ./install.sh check
# Detach this machine from the repo (materialise symlinks, restore backups):
#   ./install.sh uninstall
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
# hardcoded home path. Resolves both sides first: "../" is followed physically, so a
# path through a symlinked directory (macOS /var, /tmp) would otherwise dangle.
# Falls back to an absolute target if python3 is unavailable.
relpath() { python3 -c 'import os,sys; print(os.path.relpath(*map(os.path.realpath, sys.argv[1:3])))' "$1" "$2" 2>/dev/null || echo "$1"; }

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

check() {  # read-only: report repo vs machine drift, exit 1 if any
  local rc=0

  # Symlinks: CLAUDE.md and each tracked output style
  local src rel dest expected
  for src in "$REPO"/claude/CLAUDE.md "$REPO"/claude/output-styles/*.md; do
    rel="${src#"$REPO"/claude/}"
    dest="$HOME/.claude/$rel"
    expected="$(relpath "$src" "$(dirname "$dest")")"
    if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$expected" ]; then
      echo "ok       ~/.claude/$rel -> $expected"
    else
      echo "DRIFT    ~/.claude/$rel is not the expected repo symlink"; rc=1
    fi
  done

  # zshrc: separate "extra lines appended" from real divergence
  if [ ! -e "$HOME/.zshrc" ]; then
    echo "DRIFT    ~/.zshrc missing"; rc=1
  elif cmp -s "$REPO/zshrc" "$HOME/.zshrc"; then
    echo "ok       ~/.zshrc matches repo zshrc"
  else
    local extra missing
    extra="$(grep -Fxvf "$REPO/zshrc" "$HOME/.zshrc" | grep -c . || true)"
    missing="$(grep -Fxvf "$HOME/.zshrc" "$REPO/zshrc" | grep -c . || true)"
    if [ "$missing" -eq 0 ]; then
      echo "DRIFT    ~/.zshrc has $extra extra line(s) (installer appends?); repo lines all present"
    else
      echo "DRIFT    ~/.zshrc diverges ($missing repo line(s) absent, $extra extra)"
    fi
    rc=1
  fi

  # settings.json: every key in the tracked baseline should survive in the live file
  if [ ! -e "$HOME/.claude/settings.json" ]; then
    echo "DRIFT    ~/.claude/settings.json missing"; rc=1
  elif command -v python3 >/dev/null; then
    local sdrift
    sdrift="$(python3 - "$REPO/claude/settings.json" "$HOME/.claude/settings.json" <<'PY'
import json, sys
base = json.load(open(sys.argv[1])); live = json.load(open(sys.argv[2]))
for k, v in base.items():
    if k not in live: print(f"missing: {k}")
    elif live[k] != v: print(f"differs: {k}")
PY
)"
    if [ -z "$sdrift" ]; then
      echo "ok       ~/.claude/settings.json carries all baseline keys"
    else
      echo "DRIFT    ~/.claude/settings.json vs baseline (app-managed drift is expected; fold deliberate changes back into the repo):"
      printf '%s\n' "$sdrift" | sed 's/^/           /'; rc=1
    fi
  else
    echo "skip     settings.json comparison (python3 unavailable)"
  fi

  # leak gate + local.md
  if [ "$(git -C "$REPO" config core.hooksPath 2>/dev/null || true)" = ".githooks" ]; then
    echo "ok       core.hooksPath=.githooks (leak gate armed)"
  else
    echo "DRIFT    leak gate disabled: core.hooksPath unset"; rc=1
  fi
  if [ -e "$HOME/.claude/local.md" ]; then
    echo "ok       ~/.claude/local.md present"
  else
    echo "DRIFT    ~/.claude/local.md missing (CLAUDE.md @import dangles)"; rc=1
  fi

  echo ""
  if [ "$rc" -eq 0 ]; then echo "No drift. This machine matches the repo."
  else echo "Drift detected. Run ./install.sh to sync, or fold deliberate changes back into the repo."; fi
  exit "$rc"
}
[ "${1:-}" = "check" ] && check

uninstall() {  # detach this machine from the repo, restoring what install.sh replaced
  # CLAUDE.md and output styles: turn each repo symlink back into a standalone file
  # with the same content. Compare physical paths, since readlink -f resolves them.
  local repo_real target name real
  repo_real="$(cd "$REPO" && pwd -P)"
  for target in "$HOME"/.claude/CLAUDE.md "$HOME"/.claude/output-styles/*.md; do
    name="~${target#"$HOME"}"
    if [ -L "$target" ]; then
      real="$(readlink -f "$target" 2>/dev/null || true)"
      case "$real" in
        "$repo_real"/*) rm "$target"; cp "$real" "$target"; echo "restore  $name materialised (was repo symlink)";;
        *) echo "skip     $name is a symlink, but not into this repo";;
      esac
    elif [ -e "$target" ]; then
      echo "skip     $name is not a symlink"
    fi
  done

  # zshrc: put back the newest pre-install backup; keep the managed copy aside.
  local bak
  bak="$(ls -t "$HOME"/.zshrc.bak.* 2>/dev/null | head -n1 || true)"
  if [ -n "$bak" ]; then
    [ -e "$HOME/.zshrc" ] && { mv "$HOME/.zshrc" "$HOME/.zshrc.uninstalled.$(date +%s)"; echo "keep     managed copy -> ~/.zshrc.uninstalled.*"; }
    mv "$bak" "$HOME/.zshrc"; echo "restore  ~/.zshrc <- $(basename "$bak")"
  else
    echo "keep     ~/.zshrc (no .bak to restore; it's a plain copy, safe to keep or delete)"
  fi

  # Leak gate: this clone only.
  if git -C "$REPO" config --unset core.hooksPath 2>/dev/null; then
    echo "config   core.hooksPath unset (leak gate disarmed for this clone)"
  else
    echo "skip     core.hooksPath was not set"
  fi

  # reflect is opt-in and has its own installer; point at what it linked, don't undo it.
  if [ -L "$HOME/.claude/skills/reflect-review" ] || grep -qs 'reflect-hook\.sh' "$HOME/.claude/settings.json"; then
    echo "todo     reflect still points into this repo; before deleting the clone, remove"
    echo "         ~/.claude/skills/reflect-review and the reflect-hook.sh SessionEnd hook in ~/.claude/settings.json"
  fi

  echo ""
  echo "Left in place (plain files, not repo symlinks):"
  echo "  ~/.claude/settings.json, ~/.claude/local.md, ~/.zshrc.local (if any), *.bak.* backups"
  exit 0
}
[ "${1:-}" = "uninstall" ] && uninstall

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

# 6) Non-fatal checklist for the externally-installed pieces this config expects
#    (see README "External tools"). Informational only — never fails the install.
echo ""
echo "External tools (installed separately; ignore any you don't use):"
if command -v rtk >/dev/null; then echo "  ok     rtk CLI"; else echo "  todo   rtk CLI — install RTK, then add its hook to ~/.claude/settings.json (README: Machine-local config)"; fi
if [ -f "$HOME/.claude/hooks/rtk-rewrite.sh" ]; then echo "  ok     RTK PreToolUse hook"; else echo "  todo   ~/.claude/hooks/rtk-rewrite.sh — laid down by RTK's own setup"; fi
if [ -f "$HOME/.claude/rules/argent.md" ]; then echo "  ok     Argent rule"; else echo "  todo   ~/.claude/rules/argent.md — run: npx @swmansion/argent init"; fi

# 7) Warn about optional tools zshrc guards for, so shells stay clean but you know what's missing.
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
