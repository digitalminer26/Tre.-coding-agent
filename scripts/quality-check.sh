#!/bin/sh
# quality-check.sh — source-level quality gate for the Tre Coding Agent repo.
#
# Scans TypeScript sources (default: <repo root>/src) and fails (exit 1) on:
#   1. console.log( in code          (console.error / console.warn are fine)
#   2. TODO or FIXME markers
#   3. trailing whitespace at end of line
#   4. import/export/require specifiers referencing node_modules/ or a bare
#      dist/ path (e.g. "./dist/x.js"). Only quoted specifiers are inspected,
#      so comments mentioning dist/ (e.g. in src/cli/main.ts) are NOT flagged.
#   5. tab characters (indent with spaces) — the one extra cheap check.
#   6. dependency freeze — node scripts/check-deps.mjs runs with CWD at the
#      repository root and rejects any package outside its embedded allowlist,
#      plus any drift between package.json and package-lock.json (see that
#      script for the exact rules).
#
# Usage:   scripts/quality-check.sh [dir]
#          dir defaults to $(dirname $(dirname $0))/src
# Exit:    0 = clean, 1 = violations found, 2 = usage error.
#
# Source-level scan plus the dependency-freeze step above (plain node reading
# two JSON files; never runs npm, never installs anything, nothing written to
# dist/). This script itself adds no dependencies (POSIX sh + find + awk).
# Safe to run in parallel with the build agent.
#
# Notes/limits (conservative choices):
#   - Scans *.ts files only.
#   - console.log( is flagged anywhere on a line, including inside string
#     literals (no such case in the current tree).
#   - Multi-line import statements are not supported by check 4 (none exist
#     in the current tree); the `from "spec"` line is what gets inspected.
#   - Filenames containing spaces are not supported (none exist).

set -u

if [ "$#" -gt 1 ]; then
  echo "usage: $0 [dir-to-scan]" >&2
  exit 2
fi

if [ "$#" -eq 1 ]; then
  DIR=$1
else
  DIR=$(dirname "$(dirname "$0")")/src
fi

if [ ! -d "$DIR" ]; then
  echo "quality-check: not a directory: $DIR" >&2
  exit 2
fi

# Check 6 — dependency freeze. The root is resolved from this script's own
# path in the same style as DIR above, so it works no matter where the gate
# is invoked from (npm test already runs with CWD at the repo root). Its
# status is aggregated with the scan below: either one failing fails the gate.
ROOT=$(dirname "$(dirname "$0")")
# Capture the subshell status DIRECTLY — under `if ! cmd`, `$?` is the
# inverted status (0) when cmd failed, so the old form never recorded a
# deps failure (D20 integration fix, caught by a from-elsewhere probe).
# check-deps.mjs reads package.json from the CWD, so the step must run with
# CWD=$ROOT; but /bin/sh's cd fails with ENOTDIR under the kernel sandbox
# (D12 note 8), while /bin/bash's cd passes the Seatbelt check (same note).
# So the one cd + node pair runs under bash — no behavior change outside
# the sandbox, and the gate now survives `npm test` from a sandboxed child
# (2026-09-19: this line was the dep-freeze false-fail in the loop).
(bash -c 'cd "$1" && exec node scripts/check-deps.mjs' _ "$ROOT")
DEPS_STATUS=$?

SCAN_STATUS=0
FILELIST=$(find "$DIR" -type f -name '*.ts' | sort)

# Single-quote character, passed to awk so the program can live inside shell
# single quotes without quoting acrobatics.
SQ="'"

if [ -z "$FILELIST" ]; then
  echo "quality-check: OK — no .ts files under $DIR (nothing to scan)."
else
  # Feed the file list to awk ON STDIN instead of as argv: a large tree
  # (e.g. a scan rooted at ~/.tre) overflowed the exec argument list —
  # "/usr/bin/awk: Argument list too long" — and the early-exit path that
  # used to follow it skipped the contract gate below entirely (c28 audit
  # finding 5). One awk process reads one filename per input line and
  # getline-scans each file itself, so counters stay global.
  printf '%s\n' "$FILELIST" | awk -v sq="$SQ" -v dir="$DIR" '
    function report(reason) {
      cnt++
      printf "%s:%d: %s\n", FILENAME, FNR, reason > "/dev/stderr"
      bad = 1
    }
    function forbidden(spec,  d) {
      # any relative/import path into node_modules is wrong
      if (index(spec, "node_modules") > 0) return 1
      # bare dist/ path: strip leading ./ and ../, then check for dist/ prefix
      d = spec
      while (d ~ /^\.\.\//) sub(/^\.\.\//, "", d)
      while (d ~ /^\.\//)   sub(/^\.\//, "", d)
      if (d ~ /^dist\//) return 1
      return 0
    }
    # pos = position of the matched opening quote (regex consumed it)
    function checkspec(line, pos,  c, spec, p) {
      c = substr(line, pos)  # the quote character itself
      spec = substr(line, pos + 1)
      p = index(spec, c)
      if (p > 0) spec = substr(spec, 1, p - 1)
      if (forbidden(spec))
        report("import path \"" spec "\" — no node_modules/ or bare dist/ imports")
    }
    function scanfile(code) {
      # 1. no console.log(
      if (index(code, "console.log(") > 0)
        report("console.log( — debug output; use console.error/warn")
      # 2. no TODO / FIXME markers
      if (code ~ /TODO|FIXME/)
        report("TODO/FIXME marker — resolve or remove")
      # 3. no trailing whitespace
      if (code ~ /[ \t]+$/)
        report("trailing whitespace at end of line")
      # 5. no tab characters
      if (index(code, "\t") > 0)
        report("tab character — indent with spaces")
      # 4. no node_modules/ or bare dist/ in import/export/require specifiers
      line = code
      sub(/\/\/.*/, "", line)  # ignore // comments
      if (match(line, "from[ \t]*[\"" sq "]"))
        checkspec(line, RSTART + RLENGTH - 1)
      if (match(line, "require[ \t]*\\([ \t]*[\"" sq "]"))
        checkspec(line, RSTART + RLENGTH - 1)
      if (match(line, "import[ \t]*\\([ \t]*[\"" sq "]"))
        checkspec(line, RSTART + RLENGTH - 1)
    }
    {
      f = $0
      FILENAME = f
      FNR = 0
      files++
      while ((getline code < f) > 0) {
        FNR++
        scanfile(code)
      }
      close(f)
    }
    END {
      if (bad)
        printf "quality-check: FAILED — %d violation(s) under %s\n", cnt, dir > "/dev/stderr"
      else
        printf "quality-check: OK — %d file(s) scanned under %s, no violations\n", files, dir > "/dev/stderr"
      exit bad ? 1 : 0
    }
  '
  SCAN_STATUS=$?
fi

# 7. guardrail hook presence (AUDIT 2026-10-21, info item) — INFORMATIONAL
#    warning, never a failure: CI clones and tarball deployments legitimately
#    run the gate without the hook wired. In a working clone it should be on;
#    install-tre.sh now wires it for git clones.
REPO_ROOT=$(dirname "$(dirname "$0")")
if [ -d "$REPO_ROOT/.git" ] && command -v git >/dev/null 2>&1; then
  HOOKS_PATH=$(git -C "$REPO_ROOT" config core.hooksPath 2>/dev/null || true)
  if [ "$HOOKS_PATH" != "scripts/git-hooks" ]; then
    echo "quality-check: NOTE — this clone has no guardrail pre-commit wired" >&2
    echo "  (core.hooksPath is '${HOOKS_PATH:-unset}'); the sandbox/approval cage" >&2
    echo "  is NOT commit-protected. Fix: git config core.hooksPath scripts/git-hooks" >&2
  fi
fi

# Check 8 — contract consistency gate (c27, post-v31-audit option D): pure
#    node, reads docs/11-orchestrator-schema.md only, never writes; fails the
#    gate on any of the mechanically-detectable defect classes the audit arc
#    kept paying LLM rounds to find (status/version drift, ledger mechanics,
#    enum/kind closure, pinned-clause deletion). Informational when the doc
#    is absent (tarball deployments ship without docs/).
if [ -f "$ROOT/docs/11-orchestrator-schema.md" ]; then
  CC_OUT=$(mktemp)
  node "$ROOT/scripts/contract-check.mjs" "$ROOT/docs/11-orchestrator-schema.md" >"$CC_OUT" 2>&1
  CC_STATUS=$?
  if [ "$CC_STATUS" -ne 0 ]; then
    cat "$CC_OUT" >&2
  else
    tail -1 "$CC_OUT" >&2
  fi
  rm -f "$CC_OUT"
else
  CC_STATUS=0
fi

# Check 9 — G1 NDR register self-check (Plan B, v22): citation integrity,
#    no duplicate ids, §14.12.2 B/O cell budget; informational when the doc
#    is absent.
if [ -f "$ROOT/docs/11-orchestrator-schema.md" ]; then
  NDR_OUT=$(mktemp)
  node "$ROOT/scripts/g1-ndr-selfcheck.mjs" "$ROOT/docs/11-orchestrator-schema.md" >"$NDR_OUT" 2>&1
  NDR_STATUS=$?
  if [ "$NDR_STATUS" -ne 0 ]; then
    cat "$NDR_OUT" >&2
    CC_STATUS=1
  else
    tail -1 "$NDR_OUT" >&2
  fi
  rm -f "$NDR_OUT"
else
  NDR_STATUS=0
fi

# Check 10 — NDR id coverage (mapping Q4, CONFIRMED with the step-9
#    refinement; step-9 audit MINOR fold): every NDR id appears BOTH
#    in src/findings/ (the rule's implementation home) AND in a test
#    name (test("…") in test/*.ts, case-insensitive). HARD-ENFORCED
#    once src/findings/inventory.ts exists (step 9 closes the id set
#    — the mechanical analogue of NDR-q condition totality);
#    informational before it (a mid-build hard check would fail by
#    design and pressure skipping tests).
#    The id set is DERIVED FROM THE AUTHORITATIVE REGISTER (docs/11's
#    "- **NDR-x — …**" definition lines — the same regex
#    scripts/g1-ndr-selfcheck.mjs pins) — the audit of commit 6323b06
#    caught the old hard-coded a…v loop: a future NDR-w would be
#    silently un-inspected (coverage drift, mapping Q4). If the
#    register parses empty, the check FAILS (a register that yields
#    no ids is a register-scrape break, never a free pass).
NDR10_STATUS=0
NDR10_FAIL=""
if [ -d "$ROOT/src/findings" ]; then
  NDR10_IDS=$(grep -E '^- \*\*NDR-[a-z] — ' "$ROOT/docs/11-orchestrator-schema.md" 2>/dev/null \
    | sed -E 's/^- \*\*NDR-([a-z]) — .*/\1/' | sort -u | tr '\n' ' ')
  if [ -z "${NDR10_IDS// /}" ]; then
    NDR10_STATUS=1
    echo "quality-check: check 10 FAILED — the authoritative NDR register (docs/11 '- **NDR-x — ' lines) parsed EMPTY (scrape broken; refusing to certify coverage over an empty id set)" >&2
  else
    for l in $NDR10_IDS; do
      grep -qiE "ndr-${l}([^[:alpha:]]|$)" "$ROOT"/src/findings/*.ts 2>/dev/null \
        || NDR10_FAIL="$NDR10_FAIL ndr-$l(src)"
      grep -h '^test(' "$ROOT"/test/*.ts 2>/dev/null \
        | grep -qiE "ndr-${l}([^[:alpha:]]|$)" \
        || NDR10_FAIL="$NDR10_FAIL ndr-$l(test-name)"
    done
    if [ -n "$NDR10_FAIL" ]; then
      if [ -f "$ROOT/src/findings/inventory.ts" ]; then
        NDR10_STATUS=1
        echo "quality-check: check 10 FAILED — NDR id coverage gaps (register-derived id set):$NDR10_FAIL" >&2
      else
        echo "quality-check: NOTE (informational, pre-step-9) — NDR id coverage gaps:$NDR10_FAIL" >&2
      fi
    else
      # shellcheck disable=SC2086
      set -- $NDR10_IDS
      echo "quality-check: check 10 OK — all $# register-derived NDR ids covered in src/findings and a test name" >&2
    fi
  fi
fi

# Check 11 — G5 GR coverage (mapping Q4=A; HARD-ENFORCED from
#    step 9 — the check-10 graduated shape): every GR id AND every
#    mapped vector id appears in src/partition/ AND in a test name.
#    The derivation lives in scripts/g5-gr-selfcheck.mjs (register-
#    derived from the mapping, empty derivation fails closed).
GR11_STATUS=0
if [ ! -f "$ROOT/scripts/g5-gr-selfcheck.mjs" ]; then
  # Missing selfcheck script FAILS check 11 (cycle-1 UA-7): the
  # hard-enforced gate must never silently skip.
  GR11_STATUS=1
  echo "quality-check: check 11 FAILED — scripts/g5-gr-selfcheck.mjs is MISSING (hard-enforced gate cannot skip)" >&2
elif true; then
  if ! node "$ROOT/scripts/g5-gr-selfcheck.mjs" "$ROOT" >/dev/null 2>&1; then
    GR11_STATUS=1
    echo "quality-check: check 11 FAILED — G5 GR coverage gaps (see scripts/g5-gr-selfcheck.mjs)" >&2
    node "$ROOT/scripts/g5-gr-selfcheck.mjs" "$ROOT" >&2 2>&1 | head -5
  else
    echo "quality-check: check 11 OK — G5 GR rows + vectors covered in src/partition and test names" >&2
  fi
fi

# Check 12 — partition dependency policy (structural, fail-closed).
# Contract: .tre/delegation/partition-capability-contract.md. Missing
# checker FAILS (never silently skips), mirroring check 11.
DEP14_STATUS=0
if [ ! -f "$ROOT/scripts/partition-dependency-check.mjs" ]; then
  DEP14_STATUS=1
  echo "quality-check: check 12 FAILED — scripts/partition-dependency-check.mjs is MISSING (hard-enforced gate cannot skip)" >&2
elif ! node "$ROOT/scripts/partition-dependency-check.mjs" >/dev/null 2>&1; then
  DEP14_STATUS=1
  echo "quality-check: check 12 FAILED — partition dependency-policy violations" >&2
  node "$ROOT/scripts/partition-dependency-check.mjs" >&2 2>&1 | head -20
else
  echo "quality-check: check 12 OK — partition dependency policy holds" >&2
fi

if [ "$DEPS_STATUS" -ne 0 ] || [ "$SCAN_STATUS" -ne 0 ] || [ "$CC_STATUS" -ne 0 ] || [ "$NDR10_STATUS" -ne 0 ] || [ "$GR11_STATUS" -ne 0 ] || [ "$DEP14_STATUS" -ne 0 ]; then
  echo "quality-check: FAILED — dependency freeze, source scan, contract, NDR/GR coverage, and/or partition dependency policy failed (see messages above)" >&2
  exit 1
fi
exit 0
