---
name: poundcake-git
description: Run PoundCake's required Git checks when creating a commit or pushing a branch.
---

# PoundCake Git

Run `pre-commit run --all-files` from the repository root before creating a commit. If a hook modifies files, review the changes, stage only the intended edits, and rerun the checks. Commit only after all configured hooks pass.

Before pushing, run `pre-commit run --all-files` again from the checkout of the branch you intend to push. Push only after the checks pass for the changes being pushed. Use the hook versions and options in the [pre-commit configuration](../../../.pre-commit-config.yaml).
