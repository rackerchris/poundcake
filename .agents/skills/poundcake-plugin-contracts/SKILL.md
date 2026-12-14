---
name: poundcake-plugin-contracts
description: Apply PoundCake's plugin manifest, bootstrap, adapter, ingredient template, service registry, and helper capability contracts. Use when reviewing or changing a plugin, its health or catalog tasks, provider calls, operation schemas, registry synchronization, or cross-plugin capabilities.
---

# PoundCake plugin contracts

Read sections 5, 6, and 10 of [PoundCake Contracts](../../../docs/CONTRACTS.md) and the relevant execution and security sections when work crosses those boundaries.

- Keep manifests declarative. Declare health tasks and plugin capabilities. Leave reserved internal identities, registration and scheduling state, authorization and database grants under control-plane ownership. Require approval for the supported tier.
- Keep plugin bootstrap metadata-only, including checks of the plugin's own helpers. Dishwasher owns manifest synchronization and registry writes. Read registry and health endpoints from persisted state. Live health, catalog refresh, GitOps writes and Kubernetes reconciliation run through scheduled or order-backed service executions.
- Use Expediter for adapter workload calls. Dispatch starts provider work, poll only reads or reports an existing result, and cancel optionally cancels it. Return the registered adapter identity and use the existing credential and database boundaries. Provider modules and helper calls must respect adapter ownership. Kubernetes client imports belong inside the Kubernetes plugin.
- Preserve immutable ingredient revisions and resolve recipe steps by service identity. Operation schemas belong to the declaring plugin. Recipes choose operations and payload values. Compile managed communication steps through communication policy and reject arbitrary communications ingredients in recipe workflow authoring.
- Keep helper capabilities narrow and explicit. Route cross-adapter runtime composition through Expediter execution records. Keep workflow execution and provider writes behind their declared control-plane entry points.

Check [plugin contracts](../../../tests/test_plugin_contract.py), [bootstrap](../../../tests/test_plugin_bootstrap.py), [helper capabilities](../../../tests/test_plugin_capabilities.py), [plugin operations](../../../tests/test_plugin_operations.py), [ingredient registry](../../../tests/test_ingredient_registry.py), [service registry](../../../tests/test_service_registry.py), and the affected adapter tests.
