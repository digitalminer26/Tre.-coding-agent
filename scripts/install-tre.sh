#!/bin/sh
# install-tre.sh — make `tre.` fully deployable from this offline bundle.
#
# This script is INSIDE the offline tarball (package root). It shows the exact
# commands to extract the bundle and every step needed to get a working `tre.`
# on this machine — and can run them for you.
#
# Usage:
#   ./install-tre.sh                show the extract command + all steps (no action)
#   ./install-tre.sh install [DIR] [--with-node]
#                                   actually deploy: extract to DIR (default
#                                   ~/.tre/tre) and put `tre.` on PATH.
#                                   --with-node (or TRE_WITH_NODE=1) opts in
#                                   to downloading Node.js from nodejs.org
#                                   into ~/.tre/node when node is missing
#                                   or too old (D1; default OFF, offline).
#
# Requirements: a Node.js runtime (>= 20; >= 22 recommended). No network, no
# npm, no GitHub, no build step — everything is in the tarball.
set -eu

ME=$(basename "$0")
TARBALL_HINT="tre-coding-agent-*-offline.tgz"

# --- shared node gate (single source of truth, D2) ---
# installer-node-gate.sh ships next to this script in the tarball (see
# build-offline-tarball.sh step 5). If it is missing the bundle is
# incomplete: fail loudly rather than silently install without hints.
# The generated one-command installer embeds the identical
# marker-delimited block (release-publish.py); a drift-pin test asserts
# the two copies stay byte-identical.
NODE_GATE_FILE="$(dirname "$0")/installer-node-gate.sh"
if [ ! -f "$NODE_GATE_FILE" ]; then
  echo "ERROR: installer-node-gate.sh not found next to $ME: $NODE_GATE_FILE" >&2
  echo "       The bundle is incomplete — re-extract the full tarball, then retry." >&2
  exit 1
fi
# shellcheck disable=SC1090
. "$NODE_GATE_FILE"

# Pinned LTS for the opt-in bootstrap (D1). Bump deliberately; the
# checksum is verified against nodejs.org's published SHASUMS256.txt.
NODE_BOOTSTRAP_VERSION="v22.14.0"

show() {
  cat <<'EOF'
========================================================================
 tre. offline deployment — required steps
========================================================================
 This bundle is self-contained: pre-built dist/ + the full prod
 node_modules (40 packages, pure JS + WASM, no native addons).
 The target machine needs ONLY a Node.js runtime (>= 20; >= 22
 recommended). No network, no npm, no GitHub, no build.

 STEP 1 — extract the tarball
 ------------------------------------------------------------------------
   tar xzf <this-tarball> -C <dest> --strip-components=1

   Example (dest = ~/.tre/tre):
     mkdir -p ~/.tre/tre          # tar does not create parent dirs
     tar xzf tre-coding-agent-X.Y.Z-offline.tgz -C ~/.tre/tre \
         --strip-components=1

   --strip-components=1 drops the leading "package/" directory so the
   result is <dest>/{dist,node_modules,package.json,install-tre.sh}.

 STEP 2 — make the entrypoint executable
 ------------------------------------------------------------------------
     chmod +x <dest>/dist/src/cli/main.js

 STEP 3 — put `tre.` on your PATH
 ------------------------------------------------------------------------
     mkdir -p ~/.local/bin
     ln -sf <dest>/dist/src/cli/main.js ~/.local/bin/tre.
     # make sure ~/.local/bin is on PATH (the install command does this
     # automatically for your shell rc; if you did the steps by hand):
     echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc     # or ~/.profile
     # then in THIS shell (a new terminal picks it up on its own):
     export PATH="$HOME/.local/bin:$PATH"

 STEP 3b — guardrail hook (ONLY when <dest> is a git clone)
 ------------------------------------------------------------------------
   The repo's pre-commit guardrail (scripts/git-hooks → guardrail-check.sh)
   protects the agent's own sandbox/approval files from model-driven
   commits. It is wired per-clone via:
     git -C <dest> config core.hooksPath scripts/git-hooks
   The install command runs this automatically when <dest> is a git repo;
   the offline tarball is NOT one, so there it stays a no-op (the tarball
   ships dist/ — nobody commits there).

 STEP 4 — point it at an LLM endpoint (per-machine config)
 ------------------------------------------------------------------------
   tre. finds models.json by walking up from the launch dir, then
   ~/.tre/models.json. Create one (template: models.json.example in the
   repo) with at least:
     { "default": "<model-id>",
       "models": [ { "id": "<model-id>",
                     "baseUrl": "http://<host>:<port>/v1",
                     "api": "openai-completions" } ] }
   With NO models.json, `tre.` prints a step-by-step setup guide and
   exits — that is the built-in onboarding.

 STEP 5 — verify
 ------------------------------------------------------------------------
     tre. --help                      # prints usage, exit 0
     tre. run "say hello"             # one-shot against your endpoint

 Uninstall: rm -rf <dest> and remove the ~/.local/bin/tre. symlink.
========================================================================
EOF
}

install() {
  DEST="${1:-$HOME/.tre/tre}"
  echo "==> deploying tre. offline bundle to: $DEST"

  # --- prerequisite: node (shared gate; see installer-node-gate.sh) ---
  # Exit 2 (not 1) for a missing/too-old node: it is a user-actionable
  # environment problem with a printed fix, distinct from a broken
  # bundle/install (exit 1). --with-node / TRE_WITH_NODE=1 is the ONLY
  # opt-in that may bootstrap a runtime; it never runs implicitly (D1).
  _with_node=0
  [ "${TRE_WITH_NODE:-}" = "1" ] && _with_node=1
  case " ${*:2} " in
    *" --with-node "*) _with_node=1 ;;
  esac

  _node_ok=0
  _node_found="not found"
  if command -v node >/dev/null 2>&1; then
    _node_found=$(node --version 2>/dev/null || echo "unknown")
    _node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
    case "$_node_major" in
      ''|*[!0-9]*) _node_major=0 ;;
    esac
    if [ "$_node_major" -ge 20 ]; then
      _node_ok=1
    fi
  fi

  if [ "$_node_ok" -ne 1 ] && [ "$_with_node" -eq 1 ]; then
    echo "==> --with-node: bootstrapping Node.js $NODE_BOOTSTRAP_VERSION into \$HOME/.tre/node ..."
    if node_bootstrap "$NODE_BOOTSTRAP_VERSION"; then
      # Re-run the version check against the freshly bootstrapped node
      # (node_bootstrap already prepended its bin/ to PATH).
      _node_found=$(node --version 2>/dev/null || echo "unknown")
      _node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
      case "$_node_major" in
        ''|*[!0-9]*) _node_major=0 ;;
      esac
      if [ "$_node_major" -ge 20 ]; then
        _node_ok=1
      fi
    else
      echo "ERROR: Node.js bootstrap failed." >&2
      node_gate_hints ">= 20" "$_node_found"
      exit 2
    fi
  fi

  if [ "$_node_ok" -ne 1 ]; then
    echo "ERROR: node not found. Install Node.js >= 20 (>= 22 recommended) first." >&2
    echo "       This bundle has no Node runtime of its own." >&2
    node_gate_hints ">= 20" "$_node_found"
    exit 2
  fi
  NODE_MAJOR=$_node_major
  echo "==> node $_node_found detected"
  if [ "$NODE_MAJOR" -lt 22 ]; then
    echo "note: Node >= 22 recommended (ink declares engines >= 22);"
    echo "      Node 20 works (EBADENGINE warnings only)."
  fi

  # --- locate this bundle's source tarball (or the already-extracted tree) ---
  # This script runs from an EXTRACTED copy (step 1 already done by the
  # caller, or we are being run from the tarball's own extraction). The
  # extracted tree IS this directory:
  HERE=$(cd "$(dirname "$0")" && pwd)
  if [ ! -f "$HERE/dist/src/cli/main.js" ]; then
    echo "ERROR: $HERE/dist/src/cli/main.js not found." >&2
    echo "       Run this script from the EXTRACTED bundle (step 1 first):" >&2
    echo "         tar xzf $TARBALL_HINT -C $DEST --strip-components=1" >&2
    echo "         $DEST/$ME install" >&2
    exit 1
  fi

  # --- canonicalize DEST the same way HERE was resolved (cd + pwd) ---
  # $HOME may contain ".." or symlink components (e.g. $TMPDIR/../T), which
  # made HERE != DEST lexically even when they are the same directory —
  # the "move" below then removed the tree onto itself. Resolve DEST
  # itself (not parent+basename: dirname/basename arithmetic leaves a
  # degenerate basename like ".", "..", "/" unresolved, which again made
  # HERE != DEST for the same directory — DEST=".." resolved to
  # "<parent>/.." and DEST="/" to "//", both of which would have rm -rf'd
  # outside the intended tree). mkdir -p first so cd works for a fresh
  # DEST; the refuse-list below is belt-and-suspenders for the degenerate
  # lexical cases. The HERE check above already ran before any DEST mkdir,
  # so a failed HERE check creates nothing.
  case "$DEST" in
    /|.|..)
      echo "ERROR: refusing degenerate DEST: $DEST" >&2
      exit 1
      ;;
  esac
  mkdir -p "$DEST"
  # Physical resolution (pwd -P): logical pwd preserves the caller's
  # spelling, so a case-alias (APFS/Windows) or symlink path naming the
  # SAME directory as HERE compares unequal and the move below would
  # rm -rf the live tree (audit-c2 bug, empirically reproduced).
  DEST=$(cd "$DEST" && pwd -P)
  HERE=$(cd "$HERE" && pwd -P)
  # Post-resolution guards (same hazard class): DEST must not be the
  # filesystem root, an ancestor of the extracted tree (e.g. a trailing
  # "/.." — resolving it would make the move below rm -rf HERE's parent),
  # or inside HERE (moving a tree into itself). HERE == DEST (no-op) is
  # the only overlap allowed.
  case "$DEST" in
    /)
      echo "ERROR: refusing degenerate DEST: $DEST (filesystem root)" >&2
      exit 1
      ;;
  esac
  case "$HERE" in
    "$DEST"/*)
      echo "ERROR: refusing DEST $DEST: it contains the extracted bundle tree ($HERE)" >&2
      exit 1
      ;;
  esac
  # DEST must not be tre.'s own machine config dir: never replace a tree
  # carrying a live models.json (the catalog deleted itself this way once —
  # a smoke test with the real default DEST rm -rf'd ~/.tre/tre).
  if [ -f "$DEST/models.json" ] && [ "$DEST" != "$HERE" ]; then
    echo "ERROR: refusing DEST $DEST: it contains a live models.json (tre. would lose its model catalog)" >&2
    exit 1
  fi
  case "$DEST" in
    "$HERE"/*)
      echo "ERROR: refusing DEST $DEST: it is inside the extracted bundle tree ($HERE)" >&2
      exit 1
      ;;
  esac

  # --- if the caller passed a different DEST, move the tree there ---
  # -ef is the filesystem-identity backstop: same inode => same directory
  # no matter how it was spelled (case alias, symlink). Only equal paths
  # declared above may skip the move; identity-equal paths skip it too.
  if [ "$HERE" != "$DEST" ] && ! [ "$HERE" -ef "$DEST" ]; then
    echo "==> moving extracted tree: $HERE -> $DEST"
    mkdir -p "$(dirname "$DEST")"
    if [ -e "$DEST" ]; then
      echo "==> removing existing $DEST (previous install)"
      rm -rf "$DEST"
    fi
    mv "$HERE" "$DEST"
  fi

  chmod +x "$DEST/dist/src/cli/main.js"

  # --- guardrail hook (step 3b): only meaningful for a git clone ---
  # The offline tarball is not a repo; a source clone is. Wire the
  # version-controlled pre-commit guard when (and only when) .git exists,
  # so a fresh clone is not left without the guardrail (AUDIT info item).
  if [ -d "$DEST/.git" ] && command -v git >/dev/null 2>&1; then
    if git -C "$DEST" config core.hooksPath scripts/git-hooks; then
      echo "==> guardrail pre-commit wired: core.hooksPath=scripts/git-hooks"
    else
      echo "WARNING: could not set core.hooksPath — the guardrail pre-commit" >&2
      echo "         is NOT active in $DEST (set it by hand: git -C $DEST" >&2
      echo "         config core.hooksPath scripts/git-hooks)" >&2
    fi
  fi

  # --- PATH symlink ---
  BINDIR="$HOME/.local/bin"
  mkdir -p "$BINDIR"
  # D4: `ln -sf TARGET LINK` where LINK is an existing DIRECTORY silently
  # creates LINK/<basename of TARGET> instead of replacing LINK — a
  # misinstall that leaves `tre.` unresolvable. Refuse and tell the
  # user the exact removal command; never rm -rf a user's directory.
  # A symlink (even dangling) or a regular file is safely replaced.
  if [ -d "$BINDIR/tre." ] && [ ! -L "$BINDIR/tre." ]; then
    echo "ERROR: $BINDIR/tre. is a directory — refusing to overwrite it." >&2
    echo "       Remove it yourself, then re-run the installer:" >&2
    echo "         rm -rf $BINDIR/tre." >&2
    exit 1
  fi
  ln -sf "$DEST/dist/src/cli/main.js" "$BINDIR/tre."
  if [ ! -x "$BINDIR/tre." ]; then
    echo "ERROR: symlink $BINDIR/tre. -> $DEST/dist/src/cli/main.js does not resolve to an executable." >&2
    echo "       Check that $DEST/dist/src/cli/main.js exists and is executable (chmod +x)." >&2
    exit 1
  fi
  echo "==> symlink: $BINDIR/tre. -> $DEST/dist/src/cli/main.js"
  case ":$PATH:" in
    *":$BINDIR:"*) : ;;
    *)
      # D3 fish: fish does not source ~/.profile/.zshrc for PATH; the
      # durable store is the universal variable fish_user_paths, set
      # via fish_config. Guard on the current value so re-runs never
      # append a duplicate entry.
      if command -v fish >/dev/null 2>&1; then
        _fish_paths=$(fish -c 'echo $fish_user_paths' 2>/dev/null || echo "")
        case " $_fish_paths " in
          *" $BINDIR "*) : ;;
          *)
            fish -c "fish_config env set -U fish_user_paths $BINDIR \$fish_user_paths" 2>/dev/null \
              || fish -c 'fish_config env set -U fish_user_paths ~/.local/bin $fish_user_paths'
            echo "==> added: $BINDIR to fish_user_paths (fish_config)"
            ;;
        esac
        echo "==> for THIS shell:  export PATH=\"$BINDIR:\$PATH\"  (or: set -gx PATH $BINDIR \$PATH)"
      else
        # Pick the user's interactive shell rc. $SHELL (the login shell) is
        # inherited even when this script is launched via `sh`, so it beats
        # the ZSH_VERSION/BASH_VERSION check — those are empty under `sh`,
        # which would misfile the line into ~/.profile (unread by zsh).
        RC=""
        case "${SHELL:-}" in
          *zsh*)  RC="$HOME/.zshrc" ;;
          *bash*) RC="$HOME/.bashrc" ;;
          *)
            # An explicit non-zsh/bash login $SHELL (e.g. /bin/sh) wins
            # over the execution shell's version vars — macOS /bin/sh
            # is bash-as-sh and would otherwise misfile into ~/.bashrc.
            # Version vars are only a fallback when $SHELL is unset.
            if [ -n "${SHELL:-}" ]; then
              RC="$HOME/.profile"
            elif [ -n "${ZSH_VERSION:-}" ]; then
              RC="$HOME/.zshrc"
            elif [ -n "${BASH_VERSION:-}" ]; then
              RC="$HOME/.bashrc"
            else
              RC="$HOME/.profile"
            fi
            ;;
        esac
        if [ -f "$RC" ] && grep -F "$BINDIR" "$RC" >/dev/null 2>&1; then
          echo "note: $RC already mentions $BINDIR — if 'tre.' is still not"
          echo "      found, check that line reads: export PATH=\"$BINDIR:\$PATH\""
        else
          printf '\nexport PATH="%s:$PATH"\n' "$BINDIR" >> "$RC"
          echo "==> added: export PATH=\"$BINDIR:\$PATH\"  (to $RC)"
        fi
        echo "==> for THIS shell:  export PATH=\"$BINDIR:\$PATH\""
      fi
      ;;
  esac

  # --- smoke test ---
  echo "==> smoke test: tre. --help"
  "$BINDIR/tre." --help >/dev/null 2>&1 || "$DEST/dist/src/cli/main.js" --help >/dev/null
  echo "==> OK. Run:  tre. --help"
  echo "==> Next: create a models.json (see step 4 above) or run 'tre.'"
  echo "          with no config to get the built-in setup guide."
}

case "${1:-show}" in
  show|"") show ;;
  install)
    # install [DEST] [--with-node]: DEST is optional and --with-node may
    # appear in either position. Normalize here so install() sees a
    # clean [DEST] plus a trailing --with-node it can scan for.
    _dest=""
    _extra=""
    for _a in "$@"; do
      case "$_a" in
        install) : ;;
        --with-node) _extra="--with-node" ;;
        *) if [ -z "$_dest" ]; then _dest="$_a"; fi ;;
      esac
    done
    install "$_dest" $_extra
    ;;
  *) echo "usage: $ME [show | install [DEST] [--with-node]]" >&2; exit 2 ;;
esac
