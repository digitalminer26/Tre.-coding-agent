#!/usr/bin/env python3
"""Failure-injection integration probe for the adjudication sweep wrapper.

Uses the real wrapper and hardened driver in a disposable workspace. Only the
specified driver operation is injected; baseline, mutation and verdict paths
remain real. Not used by production sweeps.
"""
import importlib.util
import os
import pathlib
import shutil
import sys
import tempfile

root = pathlib.Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("wrapper", root / "scripts/adjudicate-mutate.py")
wrapper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wrapper)
mode = sys.argv[1]
# A probe launched by node:test must not pass its internal runner context to
# the nested node --test process: it changes the output from TAP to IPC.
os.environ.pop("NODE_TEST_CONTEXT", None)
original_spec = importlib.util.spec_from_file_location

def inject(name, path, *args, **kwargs):
    s = original_spec(name, path, *args, **kwargs)
    if name != "findings_sweep":
        return s
    loader = s.loader
    original_exec = loader.exec_module
    def execute(module):
        original_exec(module)
        if mode == "runner":
            original_run = module.full_run
            calls = 0
            def run():
                nonlocal calls
                calls += 1
                if calls == 1:
                    return original_run()
                r = module.RunResult()
                r.rc = 1
                r.lines = []
                r.parse()
                return r
            module.full_run = run
        elif mode == "rebuild":
            module._final_rebuild_pristine = lambda: False
        else:
            raise ValueError(mode)
    loader.exec_module = execute
    return s

importlib.util.spec_from_file_location = inject
scratch = root / ".tre/adjudicate-mutation-scratch"
scratch.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(prefix="sweep-", dir=scratch) as tmp:
    work = pathlib.Path(tmp)
    for name in ("src", "test"):
        shutil.copytree(root / name, work / name)
    for name in ("package.json", "tsconfig.json"):
        shutil.copy2(root / name, work / name)
    os.symlink(root / "node_modules", work / "node_modules")
    os.chdir(work)
    sys.argv = ["probe", "leg-order-swap"]
    result = wrapper.worker()
    print("PROBE-EXIT", result)
    sys.exit(result)
