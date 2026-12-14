---
name: poundcake-workflow-contracts
description: Apply PoundCake's order pipeline, worker ownership, workflow state, scheduled task, and communication policy contracts. Use when reviewing or changing intake, alert handling, recipe execution, dish planning, worker claims, scheduling, or communications.
---

# PoundCake workflow contracts

Read sections 1, 8, and 9 of [PoundCake Contracts](../../../docs/CONTRACTS.md) and the linked coverage for the path under review.

- Trace every execution from [order intake](../../../api/services/order_intake.py) through Prep Chef, Cook, Expediter Runner, Expediter, and Timer. Intake persists work. Cook plans dishes and advances workflow state. The runner claims execution rows and uses Expediter for dispatch. Timer reconciles provider work through Expediter's status and cancel endpoints. Keep inline provider execution, local Cook calls, and runtime reconciliation out of intake.
- Check that [Cook's planner](../../../api/services/dish_planner.py) owns step selection, hydration and runtime row creation. Preserve phase and segment gates, blocking failure behavior, terminal state locking, and plugin health gates. Check retry, concurrency and partial failure behavior before changing persistence or dispatch.
- Keep due-task claims and scheduled injection with Dishwasher. Run-now queues an enabled task declared in a plugin manifest. Operator cadence and enablement settings have dedicated configuration routes. Payloads, parameters, credentials, outcomes and runtime scheduling state remain outside operator run-now inputs.
- Keep policy mutation with admins and reads on the reader surface. Use the managed recipe communication path for local communications. Validate managed payloads, preserve local precedence over inheritance for the same route and put inherited steps in finalizer position during planning.
- For a new execution source, trace how it reaches Cook and identify where its recipe binding and lifecycle come from. Check existing alert correlation, catch-all, suppression, resolving and schedule paths separately.

Check [execution and route guardrails](../../../tests/test_control_plane_contract.py), [Cook dispatch](../../../tests/test_cook_dispatch.py), [dish planning](../../../tests/test_dish_planner.py), [runner](../../../tests/test_expediter_runner.py), [Timer](../../../tests/test_timer_contract.py), [Dishwasher](../../../tests/test_dishwasher.py), [scheduled tasks](../../../tests/test_scheduled_tasks_api.py), and [communications](../../../tests/test_communications_policy.py) as relevant.
