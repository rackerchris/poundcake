# Direct recipe execution

This feature follows the [PoundCake contracts](CONTRACTS.md).

## Goal

Scoped automation clients can submit an existing PoundCake recipe for asynchronous execution. Alertmanager, scheduled work, manual requests, and direct API calls enter the same order pipeline. The direct API binds an order to a recipe ID at intake and leaves planning, provider execution, and reconciliation with the existing workers.

Dishwasher already inserts scheduled work through the service-only order endpoint. Cook currently selects recipes using the order's `alert_group_name` and can select a catch-all recipe. Direct execution reuses the worker queue with an explicit recipe binding and a one-run lifecycle. See [Dishwasher injection](../kitchen/dishwasher.py), [Cook dispatch](../api/api/orders.py), and the [architecture](ARCHITECTURE.md).

## API contract

### Submit a run

`POST /api/v1/recipes/{recipe_id}/runs`

The request uses internal HMAC and includes a signed `Idempotency-Key` header of 1–128 visible ASCII characters. The JSON body requires an `inputs` object and rejects other top-level fields. A recipe with zero inputs accepts `{"inputs": {}}`.

```json
{
  "inputs": {
    "region": "us-central",
    "include_inactive": false
  }
}
```

The server resolves the recipe by ID, checks the caller's recipe grant and the recipe's eligibility, and validates the inputs. It returns `202 Accepted` after the order and its run metadata commit. The `Location` header points to `/api/v1/recipes/{recipe_id}/runs/{order_id}`.

```json
{
  "order_id": 942,
  "recipe_id": 27,
  "req_id": "direct-recipe-c45da9a3",
  "status_url": "/api/v1/recipes/27/runs/942"
}
```

The request ID in the receipt is the server-generated order trace ID. The receipt acknowledges durable intake. Poll the status URL for execution progress.

| Response | Condition |
| --- | --- |
| `202 Accepted` | A new order was queued or a prior acceptance was replayed. |
| `401 Unauthorized` | Authentication is missing or invalid. |
| `403 Forbidden` | The authenticated principal lacks automation route permission or, for a new submission, the recipe grant. |
| `404 Not Found` | A granted recipe ID no longer identifies a recipe. |
| `409 Conflict` | The recipe is disabled, has opted out, or has no executable direct phase, or the key was reused with different request content. |
| `422 Unprocessable Entity` | The request is malformed, the idempotency key is missing or invalid, or the inputs fail validation. |

Rejected submissions create no order. A client can retry the same recipe ID and JSON input values with the same key to get the original receipt, even after the run finishes. Compare parsed input objects independently of property order, including nested objects. Use a fresh signed timestamp and nonce for each retry. After authenticating and checking route permission, resolve an existing key for the caller before checking current submission eligibility. Store the submitting principal ID, key, and request digest with a database uniqueness constraint on principal and key. Create the order and accepted-run record in one transaction. Concurrent matching requests return the same order ID. Different keys create independent runs subject to existing worker limits.

### Read run status

`GET /api/v1/recipes/{recipe_id}/runs/{order_id}`

A currently authenticated automation client can read its own run after the grant to submit new runs for that recipe is removed. Return `404` for a missing run, a recipe ID that differs from the stored binding, or a run owned by another client. The response includes the receipt identifiers, state, timestamps, and a stable error code when one applies. Inputs, hydrated step payloads, provider identifiers, and raw provider responses stay out of the receipt, status response, and routine logs.

```json
{
  "order_id": 942,
  "recipe_id": 27,
  "req_id": "direct-recipe-c45da9a3",
  "status_url": "/api/v1/recipes/27/runs/942",
  "state": "succeeded",
  "submitted_at": "2026-12-14T18:03:00Z",
  "updated_at": "2026-12-14T18:04:00Z",
  "finished_at": "2026-12-14T18:04:00Z",
  "error_code": null
}
```

`finished_at` is null while queued or running. Use a fixed set of public reason codes, for example `recipe_unavailable`, `invalid_plan`, `execution_failed`, `execution_error`, `execution_timeout`, and `execution_canceled`. Omit internal error details. The GET returns `200` for a found run, `401` for missing or invalid authentication, and `403` for an authenticated principal without automation route permission.

| Public state | Order state |
| --- | --- |
| `queued` | `new` |
| `running` | `processing` |
| `succeeded` | `complete` |
| `failed`, `errored`, `timeout`, `canceled` | Corresponding terminal outcome |

### Authorization

Extend the existing Service Identity Manager bootstrap to provision a separate enabled, registered internal service principal for each automation client. Use a distinct registered service type per client, as required by the existing registry uniqueness constraint. Reuse the existing `poundcake_control_plane` HMAC credential scope, signature verification, and nonce protection. Limit automation authority in service route policy to the two exact run operations. An administrator or deployment-managed policy grants specific recipe IDs to each automation principal. The grant and the recipe's opt-in are independent checks at submission. Bind ownership and idempotency to the stable registered service principal ID so credential rotation preserves access to prior runs. A retry for an already accepted request can replay its receipt under the same ownership rule as status reads. Disabling the principal revokes both operations.

| Method and path | Contract surface | Minimum role |
| --- | --- | --- |
| `POST /api/v1/recipes/{recipe_id}/runs` | `internal_runtime`, typed redacted order acceptance | `service` |
| `GET /api/v1/recipes/{recipe_id}/runs/{order_id}` | `reporting_status`, typed redacted owner-only automation status | `service` |

Register both exact method and path rules in the route inventory and service allowlist. Resolve them before generic recipe rules, explicitly excluding them from Dishwasher's recipe prefix access. Reject human sessions, Alertmanager credentials, existing worker identities, external adapter identities, and the synthetic admin context used with auth disabled. Apply the status schema guard to the owner-only GET and preserve reader access to the existing human reporting endpoints. Update the route inventory, RBAC documentation, and contract tests in the implementation. See [RBAC](AUTH_RBAC.md), the [route inventory](../api/services/route_surface_contract.py), and [HMAC authentication](../api/api/auth.py).

### Provision a client

Enable authentication and configure a service type beginning with `recipe-automation-` for each client. Helm passes `auth.directRecipeClients` to the API and Service Identity Manager bootstrap. For other deployments, supply the equivalent JSON map in `POUNDCAKE_DIRECT_RECIPE_CLIENTS` and run the service identity bootstrap.

```yaml
auth:
  enabled: true
  directRecipeClients:
    recipe-automation-inventory: [27]
```

From an environment with the Service Identity Manager database identity, its credential encryption key, and the same client configuration, export the provisioned credential to a new file. Deliver the file through your credential store.

```sh
python -m api.scripts.bootstrap_service_identities \
  --export-client recipe-automation-inventory --output inventory-hmac.json
```

The file contains `hmac_key_id` and `hmac_secret` and is created with owner-only permissions. Use `--rotate` with a new output path to replace the signing secret while retaining run ownership. Set a client's grant list to `[]` to retain owner polling and matching retries. Remove its entry or disable its service principal to revoke route access.

### Submit and check runs from the CLI or UI

Pass the exported credential to each CLI command. The inputs file contains the JSON object for the selected recipe. Omit it to submit an empty object.

```sh
poundcake --format json recipes run 27 \
  --credential-file inventory-hmac.json \
  --idempotency-key inventory-2026-12-18 \
  --inputs-file inventory-inputs.json

poundcake --format json recipes run-status 27 41 \
  --credential-file inventory-hmac.json
```

Use the order ID from the acceptance receipt in place of `41`. Reuse the same key, recipe ID, and inputs when retrying a submission.

In the UI, sign in as an operator or admin and open **Workflows → Direct recipe runs** over HTTPS or on localhost. Import the exported credential, enter the recipe ID and inputs, then select **Submit run**. The receipt fills in the recipe and order IDs for **Check status**. To look up an earlier run, enter its IDs in **Run status** and import the credential for the original submitting identity. Clear the idempotency key before starting a new run. The UI keeps the signing key in memory for the lifetime of the page.

Both clients sign each request with the provisioned automation identity. A submission requires the recipe grant. Status requires the submitting identity, including after its recipe grant is removed. The CLI does not send a human session token on these routes. The UI session gates access to the page, and the browser sends the signed API requests without the session cookie.

### Sign requests

On submission, pass the idempotency key to [`build_internal_hmac_headers`](../shared/internal_hmac.py) with the HTTP method, path, exact body bytes, and exported key. Clients implementing the protocol append a newline followed by `Idempotency-Key:` and the exact header value to the existing signing payload. Add the JSON content type to submissions. Sign each poll using its own timestamp and nonce and an empty body.

```python
body = b'{"inputs":{"region":"us-central","include_inactive":false}}'
path = "/api/v1/recipes/27/runs"
headers = build_internal_hmac_headers(
    key_id=credential["hmac_key_id"], secret=credential["hmac_secret"],
    method="POST", url_or_path=path, body=body, idempotency_key=submission_key,
)
headers["Content-Type"] = "application/json"
```

## Recipe opt-in and inputs

Add optional `direct_execution` configuration to authorable recipes. Existing recipes start opted out. Keep platform-managed health, sync, and operator-action recipes on their existing entry points. Preserve the configuration across recipe create, update, and Git import/export. Omitted configuration on updates preserves the existing setting, including when importing older workflow documents. An explicit disable rejects new submissions and any queued run that Cook has yet to plan.

```yaml
direct_execution:
  enabled: true
  input_schema:
    type: object
    additionalProperties: false
    required: [region, include_inactive]
    properties:
      region:
        type: string
        enum: [us-central, us-east]
      include_inactive:
        type: boolean
```

Validate the schema when the recipe is saved, using the existing JSON Schema validation support. Require an object schema that rejects undeclared input fields and resolves any references locally. Validate the submitted values at intake without coercion.

Expose the accepted values to ordinary recipe step payloads with references such as `{{ run.inputs.region | default "us-central" }}`. A whole-value reference preserves the JSON type. Each reference requires a JSON fallback because an opted-in recipe remains eligible for its existing entry points. The same fallback applies when a direct request omits an optional input. Recipe save-time validation checks the declared input paths and validates the payload with its defaults against the ingredient and plugin-owned operation schemas. Cook validates the hydrated values again before dispatching any step. Service identity, operation selection, credential selection, schedule settings, and managed communications routing keep their existing authoring and control-plane contracts. See [recipe validation](../api/api/recipes.py) and the [dish planner](../api/services/dish_planner.py).

An opted-in recipe must have at least one `firing` or `both` step with `run_condition: always`. Direct runs use a single firing phase and run eligible recipe-local steps in their configured order. Existing managed local communication routes create resolving steps. Direct runs skip those steps and inherited global communications.

## Cook recipe lookup and lifecycle

1. **Queue.** A dedicated operation in `api.services.order_intake` creates a `new` order classified as `direct_recipe`. In the same transaction it creates the private run record with the immutable recipe ID binding, submitting principal, validated inputs and idempotency metadata. Keep those values out of generic incident context fields such as `Order.raw_data`. Reserve the direct type and binding to this intake operation. Reject generic order writes that would create or reclassify a direct order, alter its binding, or apply alert updates to it. The HTTP handler authenticates, validates and submits through intake. Prep Chef picks up the order through the existing queue.
2. **Resolve by ID.** Under Cook's existing order lock, branch on the direct order type before reading `alert_group_name`. Read the recipe by the bound ID and check that it still exists, is enabled, and is opted in. Alert-group matching and catch-all lookup apply to the existing path. A missing binding is a terminal planning error. Preserve the historical recipe ID on the run record if the recipe is removed so the owner can still poll or replay acceptance.
3. **Plan one dish.** Use the recipe definition current at planning time and revalidate the stored input values. A rename preserves the binding. A recipe that has become ineligible or a plan that fails deterministic validation produces a terminal order with a redacted reason. A transient database error follows the existing retry path. Create the dish and its runtime rows atomically so a retry cannot dispatch partially planned work.
4. **Execute and finish.** Reuse Cook, Expediter Runner, Expediter, and Timer. Preserve step order, health gates, blocking failures, and terminal transition rules. The dish contains only eligible steps configured on the recipe. A terminal dish outcome closes the order and preserves `canceled` as an explicit outcome for direct runs. Direct runs have no inherited global communications, incident correlation, alert suppression, alert-clear deadlines, or resolving phase. Exclude direct orders explicitly from alert correlation, Bakery incident reconciliation, and Timer's alert-clear cancellation query. Keep scheduled-task claims and run-now behavior with Dishwasher.

Legacy order fields required for storage or serialization are compatibility data for this path. Intake must not call Cook, the dish planner, Expediter, adapter code, or reconciliation handlers. Cook owns planning and payload hydration, Expediter Runner claims and executes via Expediter, and Timer polls or cancels provider work through Expediter.

Keep the run record private to API intake, owner status, and planning. Human reporting can show direct-run lifecycle and step status. Direct orders expose only their classification in timeline context, and direct steps omit hydrated payloads, provider output, receipts, and provider error text from human reports. Workers receive the runtime payload through their existing service routes. Existing SQL permissions on dish ingredient runtime data still apply to hydrated payloads.

## Implementation plan

1. Add the recipe configuration, private run record, transactional intake, and order-type guards. Use existing control-plane database access and the existing migration principal for the schema upgrade. Cover fresh installs and upgrades without adding caller or adapter database grants. Carry recipe configuration through the recipe APIs and Git workflow documents. Extend order-type filters and reporting projections to recognize `direct_recipe`.
2. Add the submit and status routes, bootstrap-managed automation identities, per-recipe grants, and audit metadata containing the caller, recipe ID, and order ID. Define typed redacted receipt and status schemas. Update the RBAC and contract documentation alongside the route inventory and guardrail tests.
3. Add Cook's ID-based selection branch and direct input hydration. Add one-dish finalization and alert-specific lifecycle exclusions. Treat deterministic planning failures as terminal so Prep Chef does not continually pick up invalid orders.
4. Document the signing, grant, recipe authoring, submission, and polling flow. Implement the tests below before enabling a recipe for production automation.

## Test plan

| Area | Coverage |
| --- | --- |
| Intake and status | `202` and `Location` after commit, queue pickup, expected status transitions, stable terminal error codes, and redacted responses. Reject generic creation or reclassification of direct orders. Check the owner-only schema and verify private metadata is absent from order reports and timelines. Rejected requests leave no queued order. |
| Authorization | Valid automation identity plus recipe grant. Verify exact route classification and role resolution. Reject ungranted and disabled automation principals, human sessions, auth-disabled requests, Alertmanager credentials, Dishwasher, other workers, and provider adapters. Exercise cross-client reads, mismatched recipe IDs, credential rotation, and owner polling after a submit grant is removed. Verify automation identities cannot use recipe editing, raw order, or worker endpoints. |
| Inputs | Missing, extra, and mistyped fields. Empty input object for a zero-input recipe. Typed hydration, rejected unresolved references, hydrated payload validation before dispatch, and alert and schedule paths for shared templates. |
| Idempotency | Same request before and after completion and grant removal, reordered nested JSON properties, concurrent requests for the same key, changed recipe or input values, and independent keys. HMAC replay rejects a reused nonce. Confirm a failed transaction leaves neither an order nor an accepted key. |
| Cook lookup | Rename a queued recipe and verify Cook still selects the bound ID. Set up a different recipe matching `alert_group_name` and an enabled catch-all. Neither is selected. Disable the bound recipe or remove its opt-in while queued and verify terminal failure without provider dispatch. |
| Lifecycle | A parameterized utility recipe runs end to end through the shared workers. Verify recipe-local eligible steps, blocking and provider health behavior, terminal success, failure and cancellation, and exclusion from alert suppression, inherited communications, incident reconciliation, and resolving dispatch. |
| Compatibility | Existing Alertmanager matching, catch-all, and resolving behavior still work. Dishwasher scheduled orders, run-now, and provider-specific operator actions still dispatch. Verify fresh database bootstrap, upgrade under existing database principals, Git recipe configuration round trips, and import of older documents. Run the [contract coverage map](CONTRACTS.md#contract-coverage-map) guardrails for execution, authorization, schemas, database access, scheduling, and communications. |

The first release covers one stored recipe and one asynchronous run per accepted request. Recipe version pinning, caller-driven cancellation, and migration of scheduled-task submission are follow-up designs.
