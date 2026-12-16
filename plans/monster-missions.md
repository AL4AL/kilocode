# Monster Missions

Request: “Create the plan so details wont miss during compactations and stick to it. Also we should make the agent be able to use most of parallel sub-agents too. Then start full implementation.”

## Delivery sequence

**Readiness checkpoint:** Empty inventory cannot be sealed; assertion-only delivery is rejected, including after all inventory is settled. Mission run exit fences the outgoing worker's claims; resume moves remaining running claims to reconciliation, not the pending queue. `mission_progress status` exposes unresolved keys and generations with a cursor. Missing or inconsistent ledger references block resume with a recovery diagnostic rather than replaying work. Verified completion remains unavailable until a trusted verifier is connected. Cross-process ownership and crash-window fault injection remain open. Package typecheck passed; the focused Mission and ordinary Goal run passed 12 tests (70 assertions), with 92 filtered out.

1. Start with a transactional, session/project/worktree-scoped ledger in Monster storage, not the target system. Preserve the original objective and stable work IDs. Track criteria, discovery provenance, checkpoints, blockers, failed approaches, attempts and evidence. Never persist raw customer data or secrets in the ledger.
2. Integrate into the existing Goal runner, with unchanged lightweight and timed goals. Restore bounded canonical context before model calls, including after compaction. Gate completion on sealed inventory, required criteria, no unresolved items and current evidence. Distinguish model assertions, runtime-observed checks and independent review. Neither a normal response stop nor a passing arbitrary command constitutes delivery.
3. Support bulk import, per-item batch outcomes, inventory reconciliation and bounded retries. After interruption reconcile side effects before retrying. User Stop remains authoritative. Start with explicit opt-in, then consider automatic promotion based on discovered scope.
4. Use existing internal subagents for dependency-ready, disjoint work. Bound concurrency by permissions, work isolation and budget. Generation-fenced claims prevent stale workers from reporting results. Expired work requires reconciliation, not blind replay. Keep the root responsible for acceptance; do not create Agent Manager sessions implicitly.
5. Add playbooks for exhaustive work and behavior tracing. For E2E, follow client validation, submit handler, server rules, prerequisites and observable outcome; require evidence the test exercised the workflow. For exhaustive data processing, inventory read-only, classify deterministically where possible, batch authorized operations and reconcile coverage/preservation. Ambiguity blocks destructive work.
6. Add progress and evidence UI, watchdog/budget controls, and independent review for high-risk changes. Unknown scope must not display a completion percentage. Changing the definition of done requires versioning and proper authorization.

## Release gates

- Synthetic 2,000-item run: duplicate claims and stale results rejected, premature completion rejected, evidence and counters survive compaction/restart, no per-item model turn required.
- Behavior-tracing fixture: a click-only or skipped test cannot satisfy behavior verification; fresh evidence becomes stale when its verified inputs change.
- Stop, budget, provider failure, and interrupted side effects are covered. Ordinary and timed Goals retain existing behavior. Track false completion, actual coverage, recovery and model calls against baseline.
- Product, UX, implementation, independent review, and first-use checks precede any release claim.

## Status

Implemented the standalone ledger and contention/reopen tests. Independent review found cross-mission claim reuse and stale fingerprint rollback; both were fixed with regression tests. Targeted suite: four tests, 39 assertions; opencode typecheck passed. The ledger is not wired to the agent yet.

Next: integrate the ledger with Goal ownership and completion, using Monster-owned storage and bounded context. Prove premature completion is rejected and Stop still wins. Then wire scoped worker dispatch and test abrupt worker exit and reconciliation before shipping. Keep changes fork-local wherever possible.
