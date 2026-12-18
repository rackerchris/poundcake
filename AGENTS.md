# PoundCake agent instructions

Use [PoundCake Contracts](docs/CONTRACTS.md) as the contract index for design, implementation, and review. Consult its coverage map and check the relevant runtime code and tests when a change crosses a contract boundary.

## Git workflow

Use the [PoundCake Git skill](.agents/skills/poundcake-git/SKILL.md) when committing or pushing. Run `pre-commit run --all-files` from the repository root before each commit and again before each push. Proceed only after the checks pass.

## Contract skills

Use the relevant repo-local skills when the task matches their descriptions. Read their `SKILL.md` files directly if your agent does not discover skills automatically.

| Skill | Applies to |
| --- | --- |
| [poundcake-workflow-contracts](.agents/skills/poundcake-workflow-contracts/SKILL.md) | Orders, Cook, worker handoffs, workflow execution, scheduling, and communications |
| [poundcake-security-contracts](.agents/skills/poundcake-security-contracts/SKILL.md) | API routes and schemas, authentication, RBAC, credentials, database boundaries, and UI or CLI reporting |
| [poundcake-plugin-contracts](.agents/skills/poundcake-plugin-contracts/SKILL.md) | Manifests, bootstrap, adapter operations, ingredient templates, registries, and helper capabilities |

Use each matching skill for work that spans multiple areas. For example, a new execution endpoint uses the workflow and security skills. Include the plugin skill when it changes an adapter or capability contract.

## Contract reviews and changes

- For reviews and plan-only work, trace the proposed path through the code and tests. Record conflicts, decisions and needed coverage in the requested artifact.
- For implementation, preserve existing invariants or make an intentional contract change explicit. When adding an invariant, add or identify automated coverage in the same change and update the coverage map.
- If runtime behavior, tests, and contract text disagree, identify the discrepancy in the review. Use the affected callers and guardrails to establish what needs to be preserved or corrected.
