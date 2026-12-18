# Kitchen Services

This directory contains the background workers that drive execution. Cook and Expediter run inside the API.

## Services

- **prep-chef**: Claims ready orders and hands them to Cook.
- **expediter-runner**: Claims runner-dispatched dish ingredients and performs workload execution through Expediter's internal execute boundary.
- **timer**: Crawls in-flight dish ingredients, observes existing provider execution state only through Expediter, and reconciles outcomes.
- **dishwasher**: Syncs plugin manifests into immutable ingredient templates, recipes, and scheduled tasks.

## Flow (High Level)

1. Alertmanager posts `/api/v1/webhook`.
2. `prep-chef` polls `/api/v1/orders?processing_status=new` and calls `/api/v1/cook/orders/{order_id}`.
3. Cook creates the dish and snapshots hydrated service fields into `dish_ingredients`.
4. Cook records an Expediter Runner dispatch receipt for each ready dish ingredient.
5. `expediter-runner` claims runner receipts, asks Expediter to execute the row, and records either a terminal result or an external provider receipt.
6. Expediter is the only worker-facing gateway that calls plugin adapters for execution, status, and cancellation.
7. `timer` reads `/api/v1/dish-ingredients/in-flight`, polls `/api/v1/expediter/status/{service_type}/{service_exec_id}` as a read-only status check, reconciles outcomes, and calls `/api/v1/cook/dishes/{dish_id}/advance`.

Timer never imports plugin adapters or provider clients directly, never dispatches plugin work, and never expects status polling to perform work. Cancellation is a lifecycle reconciliation exception, but it still goes through `/api/v1/expediter/cancel/{service_type}/{service_exec_id}` so Expediter remains the provider boundary.

## Environment Variables

- `POUNDCAKE_API_URL` - PoundCake API base URL (default: `http://poundcake:8080`; workers append `/api/v1`).
- `PREP_INTERVAL`, `EXPEDITER_RUNNER_INTERVAL`, `TIMER_INTERVAL`, and `DISHWASHER_INTERVAL` set worker intervals in seconds. The Helm chart can override the defaults.

## Debug Tips

- List dishes: `cakectl --url http://localhost:8000 dishes list` with an authenticated reader session.
