#!/usr/bin/env python3
"""
adjudicate-mutate.py — G1 step-6 (adjudicate.ts) mutation sweep.

Modeled on faults-mutate.py (per-module sweep, anchor-uniqueness
verified up front, restore-from-memory in finally). Target:
src/findings/adjudicate.ts — the append-legality gate, gate-refusal
fields, and the landing-shape builders.

Provenance (terra round-1 audit of `3dbd3fd`): the auditor SCRATCH-
proved that swapping the gate's two rederiveMixedStage calls (which
prefix is treated as pinned) IS killed by three focused tests, but
the registry contained no such target — this sweep closes that gap.

KILL DISCIPLINE (the g1s5-c1 audit finding 2 lesson, applied from day
one rather than after a masking incident): a mutation that fails to
COMPILE is NOT a kill — tsc reports errors and still emits JavaScript,
so only a behavioral test failure counts. Every mutant here is a
compile-clean patch; a build failure is reported as SURVIVED with a
BUILD-FAIL tag (it means the mutant patch is broken, and its behavior
was never exercised).

REGISTER HONESTY — items deliberately NOT in MUTS:
- guardedOutcomeFields guard-removal mutants are PROVABLY EQUIVALENT
  for the current three builders: every value they construct passes
  all four guards by construction (valid dependency shapes, derived
  bytesSource from refusalBytesSource which never returns the
  reserved "fresh-spool", and the pinned pair literals), so removing
  a guard changes no observable output. The guards stay as defense-
  in-depth for FUTURE builders through the same funnel; the guards
  themselves are pinned directly by findings-records tests. (Same
  disposition as findings-mutate.py's entrymode-supervisor-derived.)
- The P(W)-vs-append-time BINDING swap is a CALLER-boundary property:
  gateRefusalFields binds the lines it is given (it cannot know they
  are P(W)), so no helper-side mutant exists. It is pinned by the
  suite's explicit notEqual(binding, pinned-binding) assertion.

Usage: python3 scripts/adjudicate-mutate.py [suite ...]
  # default: dist/test/findings-adjudicate.test.js
Exit 0 only if EVERY mutant is behaviorally killed and the source is
restored pristine.
"""
import subprocess
import sys
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
TARGET = ROOT / "src" / "findings" / "adjudicate.ts"
DEFAULT_SUITES = ["dist/test/findings-adjudicate.test.js"]

# name -> (anchor, replacement). Every anchor must occur EXACTLY once
# in TARGET (verified up front, so drift between source and sweep
# fails loudly instead of mutating the wrong line).
MUTS = {
    # THE audit-proven target: swap which prefix is treated as pinned
    # vs then-current. Anchor includes the pinned-refusal line (unique
    # to evaluateAppendLegality — compareMixedStages shares the two
    # rederive lines but has no short-circuit). Killed by the pinned-
    # refusal vectors in the gate test.
    "leg-order-swap": (
        "  const pinned = rederiveMixedStage(pinnedPrefix, text, draftSha256);\n"
        '  if (pinned.status !== "checked") return { status: "invalid-evidence" };\n'
        '  if (pinned.diagnostic !== null) return { status: "pinned-refusal", diagnostic: pinned.diagnostic };\n'
        "  const current = rederiveMixedStage(currentPrefix, text, draftSha256);",
        "  const pinned = rederiveMixedStage(currentPrefix, text, draftSha256);\n"
        '  if (pinned.status !== "checked") return { status: "invalid-evidence" };\n'
        '  if (pinned.diagnostic !== null) return { status: "pinned-refusal", diagnostic: pinned.diagnostic };\n'
        "  const current = rederiveMixedStage(pinnedPrefix, text, draftSha256);",
    ),
    # Drop the pinned-refusal SHORT-CIRCUIT (the eligibility
    # precondition: P(W) refuses => the current prefix never runs).
    # Without it, a pinned refusal falls through to the current leg.
    "pinned-shortcircuit-off": (
        '  if (pinned.diagnostic !== null) return { status: "pinned-refusal", diagnostic: pinned.diagnostic };\n',
        "",
    ),
    # Collision must carry the STAGE'S OWN selected diagnostic (the
    # single-authority mandate). Hardcoding one code is type-clean and
    # survives every legacy vector (they select ambiguity anyway) —
    # killed ONLY by the forged-history characterization test
    # (terra round-1 MINOR-1), which pins bad-target selection.
    "collision-diagnostic-hardcode-off": (
        '    : { status: "collision", diagnostic: current.diagnostic };\n}\n\n/** The digest-constitutive',
        '    : { status: "collision", diagnostic: "correction-ambiguity" as FilingRefusalCode };\n}\n\n/** The digest-constitutive',
    ),
    # gateRefusalFields defense-in-depth: bytes must RE-VERIFY against
    # draftSha256 before embedding (tampered text must yield null).
    "gate-fields-bytes-reverify-off": (
        '  if (!verifiedEmbeddedDraft(text, draftSha256) || typeof text !== "string") return null;',
        '  if (typeof text !== "string") return null;',
    ),
    # gateRefusalFields: append-time lines must all be strings before
    # digesting (a null line must yield null, never a bound field set).
    "gate-fields-lines-validate-off": (
        "  if (!Array.isArray(appendTimeLines) || appendTimeLines.some((line) => typeof line !== \"string\")) return null;",
        "  if (!Array.isArray(appendTimeLines)) return null;",
    ),
}


def sh(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)


def build() -> tuple[bool, str]:
    r = sh(["npx", "tsc"])
    return r.returncode == 0, (r.stdout + r.stderr).strip()


def main() -> int:
    suites = sys.argv[1:] or DEFAULT_SUITES
    original = TARGET.read_text()

    # 0. The sweep's own baseline: pristine source builds and passes.
    ok, err = build()
    if not ok:
        print("FAIL: pristine build does not compile")
        print(err[-1000:])
        return 1
    base = sh(["node", "--test", *suites])
    if base.returncode != 0:
        print("FAIL: baseline suite run does not pass on pristine source")
        print(base.stdout[-2000:])
        return 1

    # 1. Every anchor must occur exactly once (fail loudly on drift).
    bad = []
    for name, (old, _) in MUTS.items():
        n = original.count(old)
        if n != 1:
            bad.append(f"{name} (anchor count {n})")
    if bad:
        print("FAIL: anchor drift — sweep out of sync with the source:")
        for b in bad:
            print("  " + b)
        return 1

    survivors: list[str] = []
    try:
        for i, (name, (old, new)) in enumerate(MUTS.items(), 1):
            mutated = original.replace(old, new, 1)
            if mutated == original:
                survivors.append(name)
                print(f"[{i}/{len(MUTS)}] {name}: NO-OP MUTATION (survivor)")
                continue
            TARGET.write_text(mutated)
            ok, err = build()
            if not ok:
                # g1s5-c1 lesson: tsc emits JS even on errors AND a
                # non-compiling patch was never behaviorally proven —
                # treat as survivor, never as a free kill.
                survivors.append(name)
                print(f"[{i}/{len(MUTS)}] {name}: BUILD-FAIL — NOT a kill "
                      f"(mutant patch must compile; behavior unexercised)")
                for line in err.splitlines()[-3:]:
                    print("      " + line)
                continue
            r = sh(["node", "--test", *suites])
            if r.returncode != 0:
                print(f"[{i}/{len(MUTS)}] {name}: killed (suite)")
            else:
                survivors.append(name)
                print(f"[{i}/{len(MUTS)}] {name}: SURVIVED")
    finally:
        TARGET.write_text(original)
        ok, _ = build()
        if not ok:
            print("WARN: restored source did not rebuild cleanly")

    total = len(MUTS)
    print(f"\nMUTATION SWEEP: {total} mutants, {total - len(survivors)} killed, "
          f"{len(survivors)} survived")
    if survivors:
        print("survivors (each needs a pin-test or a mutant fix):")
        for s in survivors:
            print("  " + s)
        return 1
    print(f"all {total} mutants behaviorally killed by the adjudicate suites")
    return 0


if __name__ == "__main__":
    sys.exit(main())
