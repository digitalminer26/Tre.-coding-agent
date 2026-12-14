#!/bin/sh
# installer-node-gate.sh — shared Node.js gate for the tre. offline installers.
#
# Single source of truth (D2): install-tre.sh sources this file from the
# tarball, and release-publish.py embeds the marker-delimited block below
# verbatim into the generated one-command installer (which runs BEFORE
# extraction and therefore cannot source this file). A drift-pin test
# (test/installer.test.ts, t7) extracts both blocks and asserts they are
# byte-identical — edit the logic HERE, never a copy.
#
# This file is sourced, not executed: it defines functions only and must
# never exit the caller's shell or change its options.

# >>> installer-node-gate v1 >>>
# detect_pkg_manager — echo one of: brew | apt | dnf | apk | unknown.
# Preference order follows the platform: Homebrew on macOS, then the
# Linux distro managers in the order Debian/Ubuntu, Fedora/RHEL, Alpine
# ecosystems usually expose them.
detect_pkg_manager() {
  if command -v brew >/dev/null 2>&1; then
    echo brew
  elif command -v apt-get >/dev/null 2>&1 || command -v apt >/dev/null 2>&1; then
    echo apt
  elif command -v dnf >/dev/null 2>&1; then
    echo dnf
  elif command -v apk >/dev/null 2>&1; then
    echo apk
  else
    echo unknown
  fi
}

# node_gate_hints <required> <found> — print actionable, per-OS guidance
# for installing or upgrading Node.js. <required> is a human string such
# as ">= 20"; <found> is the detected version (e.g. v18.19.0) or the
# literal "not found". Output goes to stderr so callers can keep stdout
# for progress lines. Every applicable route is printed (version
# managers first, then the distro package manager, then the manual
# download) because the caller cannot know which the user can use —
# e.g. an air-gapped machine may only be able to use a distro package.
node_gate_hints() {
  _hint_required=${1:-">= 20"}
  _hint_found=${2:-"not found"}
  {
    echo "ERROR: Node.js $_hint_required is required (found: $_hint_found)."
    echo "       Install or upgrade Node.js, then re-run the installer:"
    # Version managers first: they need no admin rights and pin exactly
    # the LTS line tre. wants. nvm is a shell function in some setups,
    # so also probe the well-known install dir.
    if command -v fnm >/dev/null 2>&1; then
      echo "         fnm install 22 && fnm default 22   # fnm detected"
    fi
    if command -v nvm >/dev/null 2>&1 || [ -s "$HOME/.nvm/nvm.sh" ]; then
      echo "         nvm install 22 && nvm use 22       # nvm detected"
    fi
    case "$(detect_pkg_manager)" in
      brew)
        echo "         brew install node@22                # Homebrew"
        ;;
      apt)
        echo "         # Debian/Ubuntu: NodeSource 22.x (distro nodejs may be too old):"
        echo "         curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -"
        echo "         sudo apt-get install -y nodejs"
        echo "         # or upgrade the distro package if your release ships >= 20:"
        echo "         sudo apt-get install -y nodejs"
        ;;
      dnf)
        echo "         sudo dnf install -y nodejs          # Fedora/RHEL distro package"
        ;;
      apk)
        echo "         sudo apk add nodejs                 # Alpine distro package"
        ;;
      *)
        # Unknown manager: still name the mainstream routes by OS so the
        # user is never left with a bare "install Node" dead end.
        case "$(uname -s 2>/dev/null)" in
          Darwin)
            echo "         brew install node@22                # macOS (Homebrew)"
            ;;
          Linux)
            echo "         sudo apt-get install -y nodejs      # Debian/Ubuntu, or:"
            echo "         sudo dnf install -y nodejs          # Fedora/RHEL, or:"
            echo "         sudo apk add nodejs                 # Alpine"
            ;;
        esac
        ;;
    esac
    # macOS without brew on PATH still gets the brew route mentioned
    # (brew may live outside PATH in a fresh shell), and the manual
    # download is always the last resort — with the offline note the
    # bundle itself is designed around.
    case "$(uname -s 2>/dev/null)" in
      Darwin)
        if [ "$(detect_pkg_manager)" != brew ]; then
          echo "         brew install node@22                # or via Homebrew: https://brew.sh"
        fi
        ;;
    esac
    echo "         # Manual download (any OS): https://nodejs.org/en/download"
    echo "         # Offline/air-gapped machine: copy the Node.js tarball for your"
    echo "         # OS/arch from nodejs.org onto this machine, extract it, and put"
    echo "         # its bin/ directory first on PATH, then re-run the installer."
    echo "         # Opt-in automatic bootstrap (downloads from nodejs.org into"
    echo "         # ~/.tre/node, no sudo): re-run with --with-node (or TRE_WITH_NODE=1)."
  } >&2
}

# _node_gate_sha256 <file> — echo the sha256 hex digest of <file> using
# whichever tool the platform provides (shasum on macOS, sha256sum on
# Linux). Returns 1 when neither is available.
_node_gate_sha256() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    return 1
  fi
}

# node_bootstrap <version> — OPT-IN install of the official Node.js
# tarball for <version> (e.g. v22.14.0) into $HOME/.tre/node, with
# sha256 verification against the published SHASUMS256.txt. This is the
# ONLY network-touching path in the installers (D1) and callers must
# never invoke it unless the user explicitly opted in (--with-node /
# TRE_WITH_NODE=1). On success the new bin/ is prepended to PATH for
# the remainder of the calling process. Returns 1 (without touching
# any system path, never sudo) on unsupported platforms — musl/libc
# unknowns and unknown architectures get guidance instead of a guess.
node_bootstrap() {
  _boot_version=${1:?usage: node_bootstrap <version>}
  _boot_dest="$HOME/.tre/node"
  _boot_os=$(uname -s 2>/dev/null)
  _boot_arch=$(uname -m 2>/dev/null)
  case "$_boot_os" in
    Linux)  _boot_platform=linux ;;
    Darwin) _boot_platform=darwin ;;
    *)
      echo "ERROR: cannot auto-install Node.js on OS '$_boot_os'." >&2
      echo "       Install Node.js >= 20 manually: https://nodejs.org/en/download" >&2
      return 1
      ;;
  esac
  case "$_boot_arch" in
    x86_64|amd64) _boot_arch=x64 ;;
    arm64|aarch64) _boot_arch=arm64 ;;
    *)
      echo "ERROR: cannot auto-install Node.js for architecture '$_boot_arch'." >&2
      echo "       Install Node.js >= 20 manually: https://nodejs.org/en/download" >&2
      return 1
      ;;
  esac
  if [ "$_boot_platform" = linux ]; then
    # Official tarballs link glibc; on musl (Alpine) the result would
    # not run. Detect via ldd banner / alpine-release and guide the
    # user to the distro package instead of fetching a broken binary.
    if [ -f /etc/alpine-release ] || { command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; }; then
      echo "ERROR: musl libc detected — the official Node.js tarball needs glibc." >&2
      echo "       Install the distro package instead: sudo apk add nodejs" >&2
      echo "       Manual download (glibc builds): https://nodejs.org/en/download" >&2
      return 1
    fi
  fi
  _boot_tarball="node-${_boot_version}-${_boot_platform}-${_boot_arch}.tar.gz"
  _boot_base="https://nodejs.org/dist/${_boot_version}"
  _boot_tmp=$(mktemp -d)
  echo "==> downloading Node.js $_boot_version ($_boot_platform-$_boot_arch) from nodejs.org ..."
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$_boot_base/$_boot_tarball" -o "$_boot_tmp/$_boot_tarball" || { rm -rf "$_boot_tmp"; return 1; }
    curl -fsSL "$_boot_base/SHASUMS256.txt" -o "$_boot_tmp/SHASUMS256.txt" || { rm -rf "$_boot_tmp"; return 1; }
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$_boot_tmp/$_boot_tarball" "$_boot_base/$_boot_tarball" || { rm -rf "$_boot_tmp"; return 1; }
    wget -q -O "$_boot_tmp/SHASUMS256.txt" "$_boot_base/SHASUMS256.txt" || { rm -rf "$_boot_tmp"; return 1; }
  else
    echo "ERROR: curl or wget is required to download Node.js." >&2
    rm -rf "$_boot_tmp"
    return 1
  fi
  _boot_expected=$(grep "[[:space:]]$_boot_tarball\$" "$_boot_tmp/SHASUMS256.txt" 2>/dev/null | head -1 | cut -d' ' -f1)
  if [ -z "$_boot_expected" ]; then
    echo "ERROR: no sha256 entry for $_boot_tarball in SHASUMS256.txt — refusing to install unverified bits." >&2
    rm -rf "$_boot_tmp"
    return 1
  fi
  _boot_actual=$(_node_gate_sha256 "$_boot_tmp/$_boot_tarball") || {
    echo "ERROR: shasum/sha256sum not found — cannot verify the Node.js download." >&2
    rm -rf "$_boot_tmp"
    return 1
  }
  if [ "$_boot_actual" != "$_boot_expected" ]; then
    echo "ERROR: sha256 mismatch for $_boot_tarball (expected $_boot_expected, got $_boot_actual) — refusing to install." >&2
    rm -rf "$_boot_tmp"
    return 1
  fi
  echo "==> sha256 verified; extracting to $_boot_dest"
  mkdir -p "$_boot_dest"
  tar xzf "$_boot_tmp/$_boot_tarball" -C "$_boot_dest" --strip-components=1 || { rm -rf "$_boot_tmp"; return 1; }
  rm -rf "$_boot_tmp"
  if [ ! -x "$_boot_dest/bin/node" ]; then
    echo "ERROR: bootstrap extraction did not produce $_boot_dest/bin/node." >&2
    return 1
  fi
  chmod +x "$_boot_dest/bin/node" 2>/dev/null || :
  PATH="$_boot_dest/bin:$PATH"
  export PATH
  echo "==> bootstrapped node: $($_boot_dest/bin/node --version 2>/dev/null)"
  return 0
}
# <<< installer-node-gate v1 <<<
