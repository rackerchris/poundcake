# PoundCake Contracts

These are hard system invariants. Any change that could violate these rules must be reviewed carefully. They are extracted from the codebase and existing documentation to serve as a single reference for AI-assisted development.

---

## Contract Coverage Map

This document is an executable contract index. Each major invariant below must be backed by at least one automated test or static guardrail. When adding a new invariant, add or identify coverage in the same change.

| Contract area | Primary coverage |
| --- | --- |
| Workflow execution path | `tests/test_control_plane_contract.py`, `tests/test_cook_dispatch.py`, `tests/test_direct_recipe_runs.py`, `tests/test_expediter_runner.py`, `tests/test_dishwasher.py`, `tests/test_timer_contract.py`, `tests/test_dish_planner.py`, e2e shell harnesses |
| Database access | `tests/test_database_access.py`, `tests/test_adapter_db_boundary.py`, `tests/test_database_cleanup.py`, `tests/test_deployment_security.py` |
| RBAC and endpoint separation | `tests/test_control_plane_contract.py`, `tests/test_auth_integration.py`, `tests/test_auth_service.py`, `tests/test_direct_recipe_runs.py`, `tests/test_internal_hmac_auth.py`, `tests/test_webhook_auth.py` |
| Credential management | `tests/test_plugin_credentials.py`, `tests/test_external_plugin_credentials_contract.py`, `tests/test_internal_hmac_auth.py`, `tests/test_service_identity.py`, `tests/test_plugin_bootstrap.py` |
| Plugin contract | `tests/test_plugin_contract.py`, `tests/test_plugin_bootstrap.py`, `tests/test_plugin_capabilities.py`, per-plugin tests under `tests/test_*_plugin.py` |
| Service registry | `tests/test_service_registry.py`, `tests/test_ingredient_registry.py`, `tests/test_plugin_operations.py`, `tests/test_plugin_bootstrap.py` |
| UI and CLI contracts | `tests/test_control_plane_contract.py`, `tests/test_cli_contract_parity.py`, `tests/test_e2e_harness_contract.py`, `ui/tests/directRecipeApi.test.mjs` |
| Scheduled tasks | `tests/test_scheduled_tasks_api.py`, `tests/test_dishwasher.py`, `tests/test_control_plane_contract.py`, e2e shell harnesses |
| Communication policy | `tests/test_communications_policy.py`, `tests/test_dish_planner.py` |
| Communication activity access and projections | `tests/test_control_plane_contract.py`, `tests/test_auth_integration.py`, `tests/test_observability.py`, `tests/test_cli_contract_parity.py` |
| Helper capabilities | `tests/test_plugin_capabilities.py`, `tests/test_control_plane_contract.py`, per-plugin helper tests |

---

## 1. Workflow Execution Path

ALL execution MUST follow the singular order pipeline. There are no bypasses.

1. Intake creates or updates an `order` through `api.services.order_intake`.
2. Prep Chef claims dispatchable orders (`GET /orders?status=new`) and calls `POST /cook/orders/{id}`.
3. Cook creates a phase-scoped `dish`, seeds `dish_ingredients` via the dish planner, and marks ready execution rows with runner-owned receipts.
4. Expediter Runner claims `execution-pending` dish ingredients and calls `POST /expediter/execute/{dish_ingredient_id}`.
5. Expediter is the sole outbound service-plugin gateway. Only Expediter may call plugin adapter workload methods.
6. Timer polls in-flight runtime rows through Expediter read-only status/cancel endpoints, reconciles terminal results, and calls Cook to advance the dish.
7. Cook evaluates all runtime rows in the dish; if blocking, dish advances to terminal failure. If all succeed, dish becomes complete.
8. Final dish state rolls up to the order.

### Workflow Invariants

- **Every execution enters through the order pipeline.** Alertmanager webhooks, scheduled plugin work, manual run requests, and direct recipe runs all surface as orders. No component may execute provider work outside this path.
- **A direct order binds to one recipe ID at intake.** Only the scoped recipe run endpoint creates a `direct_recipe` order. Cook resolves its private binding before alert-group or catch-all lookup and plans one dish from eligible recipe-local steps. Alert correlation, suppression, resolving dispatch, and inherited communications apply to their existing order paths. Only the submitting service principal can use the run status endpoint. See [direct recipe execution](DIRECT_RECIPE_EXECUTION.md).
- **Expediter is the sole outbound gateway.** No component may call `adapter.dispatch`, `adapter.poll`, or `adapter.cancel` directly. Only Expediter invokes plugin adapter workload methods.
- **Order intake does not execute work.** One-off operator actions may submit manual orders, but order intake must not call Cook, Expediter, dish advancement, or runtime reconciliation locally.
- **Provider-mutating operator actions are order-backed.** Prometheus reloads, Genestack alert exports, Kubernetes PrometheusRule create/update, suppression lifecycle changes, plugin connection tests, and UI operator actions return order acceptance rather than inline provider execution.
- **Timer is a read-only observer.** Timer calls `/expediter/status/{type}/{id}` and `/expediter/cancel/{type}/{id}` only. It must never import provider plugins, call adapters directly, or dispatch new provider work.
- **Cook owns dish planning.** `api.services.dish_planner` is Cook's core decision engine. Plugins describe capabilities through ingredient templates but do not decide global workflow semantics or seed runtime rows.
- **Dish planning is the fallback communication door.** Catch-all/fallback communication steps are injected by the dish planner before Cook begins execution. Cook must not inject global communication rows during execution.
- **Dish advancement requires terminal prior state.** A resolving dish cannot be dispatched until all firing dishes for the same order are terminal. No segment dispatches while in-flight executions (`dispatched`/`running`) exist.
- **Blocking failures halt progress and cascade-cancel future segments.** When a step fails with `on_failure != "continue"`, all pending steps in later execution groups are cancelled automatically.
- **Status transitions are strictly enforced.** `service_exec_status` moves `pending → dispatched/running → terminal(succeeded/failed/errored/timeout/canceled)`. Terminal states are self-locking. Dish and order processing follow their own strict state machines.
- **Provider `poll()` is strictly read-only.** Poll must not start/retry work, mutate runtime state, perform catalog/bootstrap, or issue provider write operations. For sync-completing plugins, `poll` replays the dispatch result with `status="succeeded"` rather than returning `"errored"`.
- **Plugin health gates execution.** A plugin in `failed`, `disabled`, `unknown`, or `initializing` state blocks all execution (except health checks). Runner and Cook respect this gate.
- **Adapter results are validated for identity.** `ExecutionResult.service_type` must match the registered adapter that was dispatched. An adapter cannot spoof another service's identity.

Coverage: `tests/test_control_plane_contract.py::test_provider_execution_dispatch_stays_inside_expediter_boundary`, `tests/test_control_plane_contract.py::test_cook_does_not_call_expediter_execution_door_locally`, `tests/test_control_plane_contract.py::test_order_intake_does_not_drive_workflow_locally`, `tests/test_control_plane_contract.py::test_guarded_provider_mutators_return_order_acceptance`, `tests/test_cook_dispatch.py`, `tests/test_expediter_runner.py`, `tests/test_dish_planner.py`, `tests/test_dishwasher.py`, `tests/test_timer_contract.py`.

---

## 2. Database Access Contract

The rule is clear: **Plugins do not declare or receive database grants.**

Protected database work is exposed through PoundCake helper operations that check the caller's RBAC/service capability. Helm-managed MariaDB grants are the hard backstop if a pod tries to bypass the helper with raw SQL.

- **Distinct database session factories** with separate connection pools: main (general API), credential manager, auth verifier, plugin operation, per-service worker readers (prep-chef, timer, expediter-runner, dishwasher), and optional readonly.
- **Credential Manager database URL is required**, not optional. The system is not designed to run without it.
- **Plugin operation database URL is required** for adapter-mediated recipe/ingredient/scheduled-task database operations. Adapter database work must go through `api.services.plugin_operations`, not raw app sessions.
- **Application data sessions are centralized.** Production modules must not import or use `SessionLocal` directly outside `api.core.database`, `api.services.database_access`, and bootstrap script boundaries.
- **Database capabilities are enforced through a capability matrix.** The matrix grants role- and service-specific capabilities for adapter credentials, service identities, plugin status, migrations, application data, and Genestack recipe sync.
- **Adapters cannot write credential tables directly.** Adapter credential lifecycle is owned exclusively by Credential Manager (`credential-manager` service type). No other service may write `adapter_credentials`.
- **Credential Manager cannot write `internal_control_plane_hmac` credentials.** HMAC identity is owned exclusively by Service Identity Manager.
- **Worker readers can only read their own service identity credentials.** Timer can read its own `service-identity:read-own` but cannot read Dishwasher's. Service-scoped DB views enforce this.
- **`principal_for_internal_service()` may only be called from boundary modules:** `database_access.py`, `credential_manager.py`, `adapter_runtime.py`, `service_identity.py`, `plugin_bootstrap.py`, `plugin_operations.py`.
- **`allow_public_read` defaults to `false`** on all adapter credentials. Operators must explicitly enable unauthenticated public-read paths.

Coverage: `tests/test_database_access.py`, `tests/test_adapter_db_boundary.py`, `tests/test_database_cleanup.py`, `tests/test_control_plane_contract.py::test_sessionlocal_usage_stays_behind_database_access_boundary`, `tests/test_deployment_security.py`.

---

## 3. RBAC and Endpoint Separation

Service endpoints expose the runtime data each service needs. Reporting endpoints use redacted schemas. Human configuration and audit endpoints enforce the roles and data scopes documented below.

### Auth Layers
- **Public paths** bypass authentication: `/`, `/metrics`, `/docs`, `/redoc`, `/openapi.json`, `/livez`, `/readyz`, public auth entrypoint routes, `/api/v1/webhook` (guarded by route-level bearer), `/static/*`, `OPTIONS` preflight.
- **Human sessions** resolve to `reader`, `operator`, or `admin`.
- **Internal HMAC requests** resolve to `service` plus registered service plugin metadata.
- **Generic service tokens** (`X-Auth-Token`, `Authorization: Bearer <service-token>`) are rejected as internal service identity. Requests must use HMAC signatures mapped to registered service plugin rows.

### Route Classification
- `public`: unauthenticated probes, docs, public auth entrypoints, webhook ingress with bearer validation.
- `reporting/status`: redacted list and drilldown views for operators/readers. Must not expose raw alert labels/annotations, credentials, provider execution IDs, claim metadata, raw service payloads, expected/actual outcomes, provider error payloads, or `fingerprint`, `labels`, `annotations`, `raw_data`, `service_payload`, `claims_metadata`.
- `configuration/editor`: desired-state detail reads/writes. Operators author recipes and tune cadence/limits. Operators can inspect immutable ingredient templates. Admins own credentials, RBAC, and scheduled task payloads.
- `admin/observability`: read-only dish ingredient execution history and communication provider detail for audit and debugging. Redacts secret-bearing keys and delivery error text.
- `internal/runtime`: service-only observed-state detail, raw workflow rows, claims, reconciliation, and Expediter routes.
- Guarded routes under the configured prefixes must have an exact `route_surface_contract.py` entry for `GET`, `POST`, `PUT`, `PATCH`, and `DELETE`. Missing classification is a test failure.

### Endpoint Contracts
- **Reporting schemas** are audited against `SENSITIVE_STATUS_FIELDS`, which includes `labels`, `raw_data`, `service_payload`, `annotations`, `claims_metadata`, and `fingerprint`. Execution evidence projections limit nesting depth, collection size, and string length.
- **Internal endpoints:** scoped service identities can read raw runtime records under the route policy. Request and response schema validation still applies.
- **Admin execution history redacts secrets:** any dict key containing `authorization`, `credential`, `password`, `private_key`, `refresh_token`, `secret`, or `token` is replaced with `"[redacted]"`.
- **Execution evidence and delivery error strings are sanitized:** patterns like `token=<value>`, `password=<value>` are redacted before returning.
- **Communication activity separates status from provider detail:** reader views use `GET /communications/activity/status`. Both observability activity feeds use communication status and destination data. Only admins can read ticket, provider reference, and operation IDs and sanitized delivery errors from `GET /communications/activity`.
- **All input validated against JSON schemas** before processing. All output validated/serialized before returning. Query parameters validated against typed models (422 for unknown/out-of-range params).

### Service Route Policy (per-service, exact-match)
- **prep-chef:** order queue reads, Cook dispatch, and own plugin record
- **expediter-runner:** execution-pending reads, execution claim/release/reconciliation, Expediter execute, Cook dish advance, and own plugin record
- **timer:** polling and cancellation queues, polling claim/release/reconciliation, dish ingredient status, suppression lifecycle, Expediter status/cancel, Cook dish advance, and own plugin record
- **dishwasher:** scoped ingredient registration, recipe and scheduled task sync, communication policy, order creation, and plugin registry reads
- **credential-manager:** plugin registry reads and own plugin record. Credential lifecycle uses the Credential Manager service layer.
- **External plugins:** no inbound PoundCake API authority by default. Execute through Expediter only.

### Security Effects
- A Timer key cannot modify recipes or auth bindings
- A Prep Chef key cannot reconcile runtime rows
- A Dishwasher key cannot call Timer-only reconciliation routes
- No sibling path prefix collisions (e.g., `/recipes-admin` must not match `/recipes`)
- Disabled service plugins are rejected from HMAC authentication
- Unique key_id must map to exactly one service plugin

Coverage: `tests/test_control_plane_contract.py`, `tests/test_auth_integration.py`, `tests/test_auth_service.py`, `tests/test_internal_hmac_auth.py`, `tests/test_webhook_auth.py`.

---

## 4. Credential Management Contract

ALL credential access flows through Credential Manager.

- **Credential Manager is the only service with token-generation authority** for plugin adapter-owned credentials.
- **Internal HMAC credentials are bootstrap-owned**, stored in `service_identity_credentials`, encrypted in storage, and not exposed as environment variables.
- **Credential requirements are service-ecosystem scoped**, not recipe scoped. A plugin uses `credential_key_id=default` unless it owns multiple independent credential identities.
- **Credential requirements are declared by adapters** but must be written through Credential Manager. No plugin may mint `internal_control_plane_hmac`.
- **Credential Manager bootstrap** runs at startup in its own Helm job with its own database principal, separate from plugin registry bootstrap and service identity bootstrap.
- **Credential scope check is mandatory** for internal HMAC auth: `credential_scope = "poundcake_control_plane"` is required. Any other scope is rejected.
- **HMAC authentication covers method, path, body, and timestamp.** Clock skew window is enforced. Nonce replay protection is atomic for mutating HTTP methods.
- **Webhook ingress is separate from internal HMAC.** Alertmanager uses `credential_scope="alertmanager_webhook"` with a bearer token, not HMAC signatures.

Coverage: `tests/test_plugin_credentials.py`, `tests/test_external_plugin_credentials_contract.py`, `tests/test_internal_hmac_auth.py`, `tests/test_service_identity.py`, `tests/test_plugin_bootstrap.py`, `tests/test_github_plugin.py`.

---

## 5. Plugin Contract

### Manifest
- Plugin manifests are declarative capability declarations, not authority boundaries. Registration records what a plugin can do; RBAC policy decides what it may call.
- Manifests must not include PoundCake-owned database or lifecycle fields (`id`, `is_active`, `deleted`, `deleted_at`, `created_at`, `updated_at`, `ingredient_id`).
- Manifests may not set `next_run_at`; bootstrap owns runtime scheduling.
- Manifests may not declare control-plane fields in ingredient templates or recipe steps.
- Each plugin must declare a scheduled task of type `plugin_health_check`. Plugin scheduled tasks can use `plugin_health_check` or `service_execution` and must name the owning plugin as their service type.
- Plugin manifests must not use reserved internal service types (`prep-chef`, `timer`, `dishwasher`, `credential-manager`, `expediter-runner`, and the `recipe-automation-` prefix).
- Supported tier requires PoundCake approval; all plugins default to community tier.

### Plugin Bootstrap
- Bootstrap hooks are metadata-stage only. They may validate local helpers or report metadata-safe readiness but must not write credentials, mint HMAC identities, or perform registry writes.
- Bootstrap hooks must not require external helper capabilities. They may only depend on their own helpers.
- External catalog sync, repository writes, and Kubernetes reconciliation must run through service-execution ingredients, not startup hooks.
- Bootstrap must not own manifest sync writes. Dishwasher owns ingredients, recipes, scheduled tasks, and communication-route policy sync.
- Cross-adapter composition belongs behind Expediter execution records, not startup hooks or read-only router views.

### Plugin Adapters
- `dispatch()` starts work. `poll()` only reads it.
- `validate_credential_payload()` validates credential inputs for the adapter.
- `health_check()` returns plugin control-plane health without exposing secrets.
- `cancel()` optionally cancels provider work.
- `credential_requirements()` optionally declares credential needs.
- **Adapters may not import `kubernetes` client outside `api/plugins/k8s/`.**
- **Adapters may not call `/run-now` for scheduled tasks.** Dishwasher is the only service that runs scheduled tasks.
- **GitOps writes must go through the `git` plugin.** Legacy API helpers must not push branches or open PRs directly.
- **Core Prometheus rule APIs must not patch CRDs directly.** Use `service_type=k8s`, `service_exec=prometheus_rule` executions.

### Ingredient Templates
- Ingredients are immutable. Changes create new revisions; Dishwasher sync retires active revisions on contract drift (the internal registration endpoint returns 409 for conflicts). Disabled ingredients are historical and never reactivated.
- Recipe steps refer to ingredient templates by service identity, not by `ingredient_id`.
- Operation-specific `operation_metadata[operation].payload_schema` is plugin-owned capability metadata. Recipe authors choose operation and payload values; they cannot redefine which fields an operation accepts.
- Recipe CRUD rejects communication ingredients in authored steps. Managed communication routes materialize validated `recipe_ingredients` through the communication policy service.

Coverage: `tests/test_plugin_contract.py`, `tests/test_plugin_bootstrap.py`, `tests/test_plugin_capabilities.py`, `tests/test_plugin_operations.py`, `tests/test_dish_planner.py`, and per-plugin tests including `tests/test_k8s_plugin.py`, `tests/test_prometheus_plugin.py`, `tests/test_github_plugin.py`, `tests/test_stackstorm_plugin_contract.py`, `tests/test_alertmanager_plugin.py`, `tests/test_bakery_plugin.py`, `tests/test_dummy_plugin.py`.

---

## 6. Service Registry Contract

- Service-registry mutation is an internal service surface owned by Dishwasher. Not a human UI authoring surface.
- Plugin bootstrap hooks must not own ingredient registration.
- `GET /api/v1/plugins` and `GET /api/v1/plugins/{service_type}/health` must not call plugin adapters or live providers. Health probes belong in plugin-owned scheduled tasks or health-check ingredients.
- Guarded route families require explicit `route_surface` entries classifying the route as one of: `reporting_status`, `configuration_editor`, `admin_observability`, or `internal_runtime`.
- Removed execution routes must stay removed. The route surface is an allowlist model.

Coverage: `tests/test_service_registry.py`, `tests/test_ingredient_registry.py`, `tests/test_plugin_operations.py`, `tests/test_plugin_bootstrap.py`, `tests/test_control_plane_contract.py::test_removed_execution_routes_stay_removed`, `tests/test_control_plane_contract.py::test_route_surface_inventory_references_registered_routes`.

---

## 7. UI and CLI Contracts

- UI reporting surfaces must use **status routes** (e.g., `/dishes/status`), not raw routes (e.g., `/dishes`).
- UI operator reads must not call raw routes like `/api/v1/health`, `/api/v1/dishes?limit=100`, or `/api/v1/stats` for observed state.
- UI must not call `/test-connection` or `/sync-content` directly.
- UI must not contain `operatorCredentialInput`, `operatorCredentialKeyIdInput`, or `/credentials` in scheduled task run-now mutations.
- The UI exposes RBAC policy management at `/config/access` for admin users, using `/api/v1/auth/principals` and `/api/v1/auth/bindings`.
- UI numeric fields must match API contracts.
- Reader workflow and ingredient inventories use `/api/v1/recipes/status` and `/api/v1/service-registry/ingredients/status`.
- The CLI sends its human session to `/api/v1/ready`. The deployment probe is `/readyz`.
- Suppression mutations return HTTP 202 receipts containing an order ID. Clients show acceptance, and suppression status is reported separately by the status routes.
- Human recipe authors can configure direct execution in the UI or with the CLI recipe file commands. Human reporting uses order and dish status routes.
- The CLI and UI sign both direct-run routes using an exported recipe automation credential and omit human sessions. The API requires a recipe grant for new runs and the submitting service identity for status. The browser keeps the signing key in memory while the run page is open. See [direct recipe execution](DIRECT_RECIPE_EXECUTION.md).

Coverage: `tests/test_control_plane_contract.py::test_ui_reporting_surfaces_use_status_routes`, `tests/test_control_plane_contract.py::test_ui_plugin_connection_test_uses_only_saved_adapter_state`, `tests/test_control_plane_contract.py::test_ui_form_numeric_values_match_api_contracts`, `tests/test_cli_contract_parity.py`, `tests/test_e2e_harness_contract.py`, `tests/test_direct_recipe_runs.py`, `ui/tests/directRecipeApi.test.mjs`.

---

## 8. Scheduled Tasks Contract

- Dishwasher is the only service that claims due scheduled tasks and injects orders.
- Operators may `run-now` only predeclared plugin manifest tasks (`plugin_health_check` or `service_execution`) when enabled. Run-now is a runtime command: the requester cannot provide payloads, parameters, credentials, expected outcome, cadence, adapter configuration, or any execution override.
- `next_run_at` is not part of the operator patch contract.
- Scheduled task `due` claim is service-only.
- Operators may tune `is_enabled` and `run_interval_seconds` only.
- Admins own task definitions, payloads, parameters, expected outcomes, and adapter credentials.
- Operator mutation allowlists exclude credential/secret/payload/parameter/outcome fields.

Coverage: `tests/test_scheduled_tasks_api.py`, `tests/test_dishwasher.py`, `tests/test_control_plane_contract.py::test_human_control_plane_routes_keep_configuration_writes_admin_only`, `tests/test_control_plane_contract.py::test_operator_mutation_allowlists_exclude_payload_and_secret_fields`, e2e shell harnesses.

---

## 9. Communication Policy Contract

- Communication policy reads (`GET`) require reader access. Human updates (`PUT`) require admin access. Dishwasher has scoped access for policy sync.
- Communication ingredients are identified by `ingredient_purpose == "comms"`.
- Managed communication recipe steps use prefix `pcmcomms.`.
- Managed recipe communication steps must validate service payload against ingredient payload schema before creating `RecipeIngredient`.
- When a recipe has a local communication step, inherited policy steps for the same route must not be seeded.
- Communication steps from inherited policy are deferred to finalizer position.

Coverage: `tests/test_communications_policy.py`, `tests/test_dish_planner.py`.

---

## 10. Helper Capabilities Contract

- Helpers declare narrow reusable provider/catalog functions as capabilities for bootstrap or cross-plugin composition.
- Helpers must not own hidden workflow execution, broad provider mutation outside declared capabilities, or bypass service-execution ingredients for cross-adapter runtime work.
- Cross-adapter composition must go through Expediter execution records.
- Kubernetes Python client is owned exclusively by the `k8s` plugin boundary.

Coverage: `tests/test_plugin_capabilities.py`, `tests/test_control_plane_contract.py::test_kubernetes_python_client_imports_stay_inside_k8s_plugin`, `tests/test_k8s_plugin.py`, `tests/test_genestack_recipe_evidence_contract.py`.
