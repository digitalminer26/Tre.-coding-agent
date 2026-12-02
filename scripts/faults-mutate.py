#!/usr/bin/env python3
"""
findings-mutate.py — G1 step-5 (faults.ts) mutation sweep.

Targeted semantic mutations of selected guards and branches of
src/findings/faults.ts (the NDR-g/h/o/l rule implementations). For
each mutation: apply it, rebuild, run the faults suite (and the
disposition suite for the blocksEdge seam), require the suite to FAIL
(kill), then restore. Any surviving mutant is a hole in the test set:
it must be closed with a pin-test before this sweep passes.

Usage: python3 scripts/faults-mutate.py [suite ...]   # default: faults suite
Exit 0 only if EVERY mutant is killed and the source is restored
pristine.
"""
import subprocess
import sys
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
TARGET = ROOT / "src" / "findings" / "faults.ts"
DEFAULT_SUITES = ["dist/test/findings-faults.test.js"]

# name -> (anchor, replacement). Every anchor must occur EXACTLY once in
# TARGET (verified up front, so a drift between source and sweep fails
# loudly instead of mutating the wrong line).
MUTS = {
    # ── blocksEdge / failingCheckOfCode (the seam, step-4 NDR-n semantics) ──
    "damage-domestic-block-off": (
        '    if (kind === "intake-refusal") return edge === "accepted-fix";',
        '    if (kind === "intake-refusal") return true;',
    ),
    "intakerefusal-anyedge-block-off": (
        '    if (kind === "intake-refusal") return edge === "accepted-fix";',
        '    if (kind === "intake-refusal") return false;',
    ),
    "classof-guess-off": (
        "    return conditionByCode(code)?.faultClass ?? null;",
        "    return conditionByCode(code)?.faultClass ?? \"O\";",
    ),
    "kindvague-kind-off": (
        '  if (code === INTEGRITY_FAULT_OPEN_CODE) return "effect-record"; // kind-vague \u21d2 damage reading',
        '  if (code === INTEGRITY_FAULT_OPEN_CODE) return null;',
    ),
    "prefix-kind-check-off": (
        '    return (FAILING_CHECK_CLOSED_SET as readonly string[]).includes(kind)\n      ? (kind as FailingCheck)\n      : null;',
        "    return kind as FailingCheck;",
    ),
    "bare-kind-branch-off": (
        '  if ((FAILING_CHECK_CLOSED_SET as readonly string[]).includes(code)) {\n    return code as FailingCheck;\n  }',
        "",
    ),
    # ── NDR-g: the closed ONLY-list and the mint gate ──
    "onlylist-listed-member-off": (
        "  return (INTAKE_REFUSAL_FAULT_CAUSE_CLOSED_SET as readonly string[]).includes(cause);",
        "  return true;",
    ),
    "mint-cause-gate-off": (
        '  if (!intakeRefusalOnly(ctx.cause)) return "cause-not-listed";',
        "",
    ),
    "mint-live-refusal-off": (
        '  if (ctx.refusal === null) return "no-live-refusal";',
        "",
    ),
    "mint-class-coupling-off": (
        '  if (!causeAppliesToCheckClass(ctx.cause, ctx.refusal.checkClass)) {\n    return "cause-class-mismatch";\n  }',
        "",
    ),
    "mint-act-match-off": (
        '  if (ctx.refusal.refusedActId !== ctx.actId) return "refusal-act-mismatch";',
        "",
    ),
    "mint-evidence-off": (
        '  if (!ctx.evidenceRefs.includes(ctx.refusal.id)) return "refusal-not-evidenced";',
        "",
    ),
    "mint-identity-alive-off": (
        '  if (ctx.undispositionedIdentityExists) return "identity-alive";',
        "",
    ),
    "cause-bytes-logclass-on": (
        '      return checkClass === "draft-derivative" || checkClass === "mixed";',
        '      return true;',
    ),
    "cause-redraft-mixed-on": (
        '      return checkClass === "mixed";',
        '      return true;',
    ),
    "cause-log-mixed-on": (
        '      return checkClass === "log-derivative";',
        '      return checkClass === "log-derivative" || checkClass === "mixed";',
    ),
    "cause-draft-mixed-on": (
        '      return checkClass === "draft-derivative";',
        '      return checkClass === "draft-derivative" || checkClass === "mixed";',
    ),
    # ── NDR-h: identity, mint gates, class-B exclusion ──
    "eventful-identity-off": (
        '  return JSON.stringify(f.failingCheck === "intake-refusal"\n    ? [f.actId, f.failingCheck, f.refusalRecordId]\n    : [f.actId, f.failingCheck]);',
        "  return JSON.stringify([f.actId, f.failingCheck]);",
    ),
    "identity-delimiter-collision": (
        '  return JSON.stringify(f.failingCheck === "intake-refusal"\n    ? [f.actId, f.failingCheck, f.refusalRecordId]\n    : [f.actId, f.failingCheck]);',
        '  return f.failingCheck === "intake-refusal" ? `${f.actId}|${f.failingCheck}|${f.refusalRecordId}` : `${f.actId}|${f.failingCheck}`;',
    ),
    "identity-exists-off": (
        "  return existing.some((f) => faultIdentity(f) === key);",
        "  return false;",
    ),
    "damage-gate-closed-set-off": (
        '  if (!(FAILING_CHECK_CLOSED_SET as readonly string[]).includes(ctx.failingCheck)) {\n    return "bad-failing-check";\n  }',
        "",
    ),
    "damage-gate-route-off": (
        '  if (ctx.failingCheck === "intake-refusal") return "use-intake-refusal-gate";',
        "",
    ),
    "damage-gate-nullability-off": (
        '  if (!isFaultRecordNullabilityValid(ctx)) return "nullability-invalid";',
        "",
    ),
    "damage-gate-identity-off": (
        '  if (ctx.identityExists) return "identity-exists";',
        "",
    ),
    "exclusion-disposed-lift-off": (
        "  return isDamageKind(failingCheck) ? true : !disposed;",
        "  return isDamageKind(failingCheck) ? true : true;",
    ),
    "exclusion-damage-notalways-off": (
        "  return isDamageKind(failingCheck) ? true : !disposed;",
        "  return isDamageKind(failingCheck) ? !disposed : !disposed;",
    ),
    # ── NDR-l: the terminal taxonomy ──
    "terminal-damage-mask-open-refusal-on": (
        "  if (damage.length > 0) {\n    const openDamage = damage.some((f) => !f.disposed);",
        "  if (damage.length > 0 && intakeRefusals.every((f) => f.disposed)) {\n    const openDamage = damage.some((f) => !f.disposed);",
    ),
    "terminal-refusal-refiled-prefer-off": (
        '    const withdrawn = intakeRefusals.find(\n      (f) => f.dispositionOutcome === "withdrawn",\n    );',
        '    const withdrawn = intakeRefusals.find(\n      (f) => f.dispositionOutcome === "refiled",\n    );',
    ),
    "terminal-refusal-refiled-dominant-on": (
        '    const withdrawn = intakeRefusals.find(\n      (f) => f.dispositionOutcome === "withdrawn",\n    );',
        '    const withdrawn = intakeRefusals.every((f) => f.dispositionOutcome !== "refiled")\n      ? intakeRefusals.find((f) => f.dispositionOutcome === "withdrawn")\n      : undefined;',
    ),
    "terminal-cancel-dominate-off": (
        '  if (in_.cancelledCure) return { state: "terminal-by-cancellation", claimRetired: false, openConditions };',
        "",
    ),
    "terminal-open-damage-off": (
        '    if (openDamage) return { state: "open", claimRetired: false, openConditions }; // class O via the open fault condition',
        '    if (openDamage) return { state: "terminal-by-damage", claimRetired: false, openConditions };',
    ),
    "terminal-retire-some-off": (
        '    const anyWithdrew = damage.some((f) => f.dispositionOutcome === "withdrawn");',
        '    const anyWithdrew = damage.every((f) => f.dispositionOutcome === "withdrawn");',
    ),
    "terminal-refusal-open-off": (
        '    if (openRefusal !== undefined) return { state: "open", claimRetired: false, openConditions }; // class O',
        '    if (openRefusal !== undefined) return { state: "terminal-by-disposition", claimRetired: false, openConditions };',
    ),
    "terminal-refusal-branch-off": (
        "    if (withdrawn !== undefined) {",
        "    if (false) {",
    ),
    "terminal-outcome-refused-off": (
        '        case "refused":\n          return { state: "terminal-by-refusal", claimRetired: false, openConditions };',
        '        case "refused":\n          return { state: "terminal-by-disposition", claimRetired: false, openConditions };',
    ),
    "terminal-default-disposition-off": (
        '    return { state: "terminal-by-disposition", claimRetired: false, openConditions };',
        '    return { state: "terminal-by-damage", claimRetired: false, openConditions };',
    ),
    "terminal-permanent-refusal-off": (
        '  if (in_.permanentRefusalLive)\n    return { state: "terminal-by-refusal", claimRetired: false, openConditions };',
        "",
    ),
    "terminal-applied-off": (
        '  if (in_.applied) return { state: "applied", claimRetired: false, openConditions };',
        "",
    ),
    "membership-refusal-none-on": (
        '      return opts.permanentRefusalConditionOpen === false ? "none" : "O";',
        '      return "none";',
    ),
    "membership-readj-off": (
        '    case "readjudication-owed":\n      return "B";',
        '    case "readjudication-owed":\n      return "none";',
    ),
    "membership-open-fault-off": (
        '      return opts.openUndisposedFault === true ? "O" : "none";',
        '      return "none";',
    ),
    "totality-guard-true-off": (
        '    if (c.faultClass !== "A" && c.faultClass !== "B" && c.faultClass !== "O") {',
        "    if (true) {",
    ),
    "open-conditions-walk-off": (
        '  const openConditions = in_.faults.filter((f) => !f.disposed).map((f) => faultIdentity(f));',
        '  const openConditions: string[] = [];',
    ),
    "conditions-identity-downgrade": (
        '  const openConditions = in_.faults.filter((f) => !f.disposed).map((f) => faultIdentity(f));',
        '  const openConditions = in_.faults.filter((f) => !f.disposed).map((f) => f.failingCheck);',
    ),
    "conditions-eventful-branch-off": (
        '  const openConditions = in_.faults.filter((f) => !f.disposed).map((f) => faultIdentity(f));',
        '  const openConditions = in_.faults.filter((f) => !f.disposed).map((f) => `${f.actId}|${f.failingCheck}`);',
    ),
    "membership-conditions-off": (
        '  if (r.openConditions.length > 0) return "O";',
        '',
    ),
    "terminal-state-always-on": (
        '  return (TERMINAL_EFFECT_STATES as readonly ActEffectState[]).includes(s);',
        '  return true;',
    ),
    # ── NDR-o: the drift-resolution operator ──
    "drift-current-live-off": (
        '  if (view.currentLiveTarget !== true) return "resolution-target-not-live";',
        '',
    ),
    "drift-faultinvalid-off": (
        '  if (view.faultInvalid) return "resolution-target-fault-invalid";',
        "",
    ),
    "drift-already-resolved-off": (
        '  if (view.alreadyResolved) return "resolution-already-resolved";',
        "",
    ),
    "drift-withdrawn-newact-off": (
        '    return t.newActId === null ? null : "withdrawn-carries-new-act";',
        '    return null;',
    ),
    "drift-refiled-needs-newact-off": (
        '  if (t.newActId === null) return "drift-resolution-mismatch";',
        "",
    ),
    "drift-applied-check-off": (
        '  if (view.newAct.effectApplied !== true) return "drift-resolution-mismatch";',
        "",
    ),
    "drift-newact-null-off": (
        '  if (view.newAct === null) return "drift-resolution-mismatch";',
        "",
    ),
    "drift-claim-equal-off": (
        '  if (!claimEqual(view.refusedActClaim, view.newAct.claim)) {\n    return "drift-resolution-mismatch";\n  }',
        "",
    ),
    "drift-claim-equal-raw-off": (
        "  if (!claimEqual(view.refusedActClaim, view.newAct.claim)) {",
        "  if (view.refusedActClaim !== view.newAct.claim) {",
    ),
    # fail-closed guard removal with ""-coercion: a null claim then
    # compares equal to an empty claim (kills: both null-claim tests)
    "drift-claim-coerce-null-off": (
        "  if (view.refusedActClaim === null || view.newAct.claim === null) {\n    return \"drift-resolution-mismatch\";\n  }\n  if (!claimEqual(view.refusedActClaim, view.newAct.claim)) {\n    return \"drift-resolution-mismatch\";\n  }",
        "  if (!claimEqual(view.refusedActClaim ?? \"\", view.newAct.claim ?? \"\")) {\n    return \"drift-resolution-mismatch\";\n  }",
    ),
    "drift-target-unknown-off": (
        '  if (view.refusal === null) return "resolution-target-unknown";',
        "",
    ),
    "drift-act-agree-off": (
        '  if (view.refusal.refusedActId !== t.refusedActId) return "resolution-target-unknown";',
        "",
    ),
    "drift-record-agree-off": (
        '  if (view.refusal.id !== t.refusalRecordId) return "resolution-target-unknown";',
        "",
    ),
    "drift-filing-kind-off": (
        '  if (view.newAct.isAuditFiling !== true) return "drift-resolution-mismatch";', '',
    ),
    "drift-later-off": (
        '  if (view.newAct.laterThanRefusedAct !== true) return "drift-resolution-mismatch";', '',
    ),
    # ── cycle conditions (v35) ──
    "cycle-clear-nonzero-off": (
        "  return remainingCycleCount === 0;",
        "  return true;",
    ),
    "cycle-exit-mixed-on": (
        '  return cycleKind === "pure-correctionOf";',
        "  return true;",
    ),
    "cycle-classify-order-off": (
        '  if (hasCorrection && hasOther) return "mixed-kind";\n  if (hasCorrection) return "pure-correctionOf";',
        '  if (hasOther) return "mixed-kind";\n  if (hasCorrection) return "pure-correctionOf";',
    ),
    "cycle-detect-correction-off": (
        '  const hasCorrection = edgeKinds.includes("correctionOf");',
        '  const hasCorrection = false;',
    ),
    "cycle-detect-duplicate-off": (
        '    (k) => k === "duplicate" || k === "superseded",',
        '    (k) => k === "superseded",',
    ),
    "cycle-detect-superseded-off": (
        '    (k) => k === "duplicate" || k === "superseded",',
        '    (k) => k === "duplicate",',
    ),
    # ── NDR-v: the effect-binding exception closed set ──
    "effect-exc-member-off": (
        "  return (EFFECT_BINDING_EXCEPTION_CLOSED_SET as readonly string[]).includes(\n    exc,\n  );",
        "  return true;",
    ),
}


def sh(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)


def build_ok() -> bool:
    r = sh(["npx", "tsc"])
    if r.returncode != 0:
        tail = (r.stdout + r.stderr).strip().splitlines()
        for line in tail[-5:]:
            print("      " + line)
        return False
    return True


def main() -> int:
    suites = sys.argv[1:] or DEFAULT_SUITES
    original = TARGET.read_text()

    # 0. The sweep's own baseline: pristine source builds and passes.
    if not build_ok():
        print("FAIL: pristine build does not compile")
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
            if not build_ok():
                # a mutation that breaks compilation cannot survive:
                # the compiler kills it.
                print(f"[{i}/{len(MUTS)}] {name}: killed (build)")
                continue
            r = sh(["node", "--test", *suites])
            if r.returncode != 0:
                print(f"[{i}/{len(MUTS)}] {name}: killed (suite)")
            else:
                survivors.append(name)
                print(f"[{i}/{len(MUTS)}] {name}: SURVIVED")
    finally:
        TARGET.write_text(original)
        if not build_ok():
            print("WARN: restored source did not rebuild cleanly")

    total = len(MUTS)
    print(f"\n{sweep_line(len(survivors))}")
    if survivors:
        print("survivors (each needs a pin-test):")
        for s in survivors:
            print("  " + s)
        return 1
    print(f"all {total} mutants killed by the findings suites")
    return 0


def sweep_line(survivors: int) -> str:
    return (
        f"MUTATION SWEEP: {len(MUTS)} mutants, {len(MUTS) - survivors} killed, "
        f"{survivors} survived"
    )


if __name__ == "__main__":
    sys.exit(main())
