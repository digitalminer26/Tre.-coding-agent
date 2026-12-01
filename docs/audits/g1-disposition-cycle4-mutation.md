# G1 disposition cycle-4 mutation evidence correction

The local single-suite sweep recorded in `scratch/c4/sweep8-single.out`
(scratch is not versioned) reported 82 mutants, zero survivors. Its runner
classified **80 as killed by a failing test process and 2 by a process
 timeout**, not 82 by observed assertion failures. The timeout classifications
were `own-correction-cycle-off` and `own-dup-cycle-off`; a timeout alone does
not establish the cause. Some failing mutants also produced TypeScript errors;
the log separately identifies their failing tests. The scratch runner's counts
must not be read as an independently verified 82 assertion kills.

Both cycle-walk vectors now run their synchronous walk in a directly spawned
child with a five-second deadline: `cycle 4 pin own-correction-cycle-off`
and `C2-F2e (bounded, own-dup-cycle-off)` (the cyclic own-chain probe, moved
out of `C2-F2`, which was the vector whose hang produced the sweep's
`own-dup-cycle-off` timeout) and `ROUND-3 F2e (bounded, own-dup-cycle-off)`
(the superseded-cycle probe, moved out of the ROUND-3 F1/F2 test). Targeted
reruns of `python3 scratch/c4/disposition-mutate.py
own-dup-cycle-off own-correction-cycle-off` now kill both via NORMAL failing
assertions (no `[HANG]` classification, no orphaned processes): the two
timeout classifications are reclassified as genuine behavioral kills.

The gate reported at commit `9fd194b` had **3,464 total tests: 3,450 passed,
14 skipped, and 0 failed**. The earlier statement that 3,464 passed was wrong.
No schema change-ledger entry was added for the test-only cycle.
