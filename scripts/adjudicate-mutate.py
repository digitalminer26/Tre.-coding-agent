#!/usr/bin/env python3
"""Run the adjudication mutants using the hardened findings sweep in isolation.

The worker uses a private copy of source and build artifacts. A killed worker
may leave that ignored scratch directory behind, but cannot leave mutants in
the checkout. Kill attribution and pristine rebuild are delegated to the
hardened findings driver; its results are never converted into a success.
Arguments filter mutant names, as in findings-mutate.py.
"""
from __future__ import annotations

import importlib.util
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent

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
    # survives the legacy collision vectors; both new characterization
    # tests kill it with their different append-time diagnostics.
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



def worker() -> int:
    """Configure the hardened driver for this module in the copied workspace."""
    # Refuse direct worker invocation in the checkout or any arbitrary cwd.
    work = pathlib.Path.cwd().resolve()
    scratch = (ROOT / ".tre" / "adjudicate-mutation-scratch").resolve()
    if work.parent != scratch or not work.name.startswith("sweep-"):
        print("worker requires a private sweep workspace", file=sys.stderr)
        return 1
    driver_path = ROOT / "scripts" / "findings-mutate.py"
    spec = importlib.util.spec_from_file_location("findings_sweep", driver_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("cannot load hardened findings sweep")
    driver = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(driver)
    driver.SRC = "src/findings/adjudicate.ts"
    driver.DIST = "dist/src/findings/adjudicate.js"
    driver.SUITES = ["dist/test/findings-adjudicate.test.js"]
    driver.MUTS = MUTS
    # Journal and lock live alongside this disposable source, so normal
    # workspace cleanup removes them and concurrent runs remain independent.
    journal_root = work / ".journal"
    journal_root.mkdir(exist_ok=True)
    driver._JOURNAL_ROOT = str(journal_root)
    # Refuse ambiguous anchors and no-op patches before invoking the driver.
    # Read bytes without newline conversion; tolerate CRLF checkouts.
    with open(driver.SRC, encoding="utf-8", newline="") as fh:
        original = fh.read()
    for name, (old, new) in MUTS.items():
        if "\n" in old and old not in original and "\r\n" in original:
            old, new = old.replace("\n", "\r\n"), new.replace("\n", "\r\n")
        if original.count(old) != 1 or old == new:
            print(f"invalid mutation anchor or no-op: {name}", file=sys.stderr)
            return 1
    # The hardened registry audit parses __file__ to detect duplicate keys.
    driver.__file__ = str(pathlib.Path(__file__).resolve())
    return driver.main()


def main() -> int:
    # Keep scratch under the checkout's ignored machine state, not /tmp: on
    # sandboxed hosts the latter may be unavailable. No checkout source or
    # dist path is ever passed to the worker for mutation/build.
    scratch_root = ROOT / ".tre" / "adjudicate-mutation-scratch"
    scratch_root.mkdir(parents=True, exist_ok=True)
    if scratch_root.is_symlink():
        raise RuntimeError("scratch root must not be a symlink")
    with tempfile.TemporaryDirectory(prefix="sweep-", dir=scratch_root) as tmp:
        work = pathlib.Path(tmp)
        print(f"isolated mutation workspace: {work}", flush=True)
        for name in ("src", "test"):
            shutil.copytree(ROOT / name, work / name, symlinks=False)
        for name in ("tsconfig.json", "package.json"):
            shutil.copy2(ROOT / name, work / name)
        os.symlink(ROOT / "node_modules", work / "node_modules", target_is_directory=True)
        # Worker inherits terminal signals; never mask a nonzero worker exit.
        result = subprocess.run([sys.executable, str(pathlib.Path(__file__).resolve()),
                                 "--worker", *sys.argv[1:]], cwd=work)
        return result.returncode if result.returncode >= 0 else 1


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--worker":
        del sys.argv[1]
        sys.exit(worker())
    sys.exit(main())
