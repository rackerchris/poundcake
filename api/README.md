# API

FastAPI service exposing PoundCake's control-plane and reporting endpoints. See
[Auth and RBAC](../docs/AUTH_RBAC.md) for route permissions and
[the CLI reference](../docs/CLI.md) for authenticated command examples.
The OpenAPI schema is available at `/openapi.json`. Debug mode also enables
the interactive reference at `/docs` and `/redoc`.

## Key endpoints

| Endpoint | Purpose |
| --- | --- |
| `POST /api/v1/webhook` | Alertmanager intake |
| `GET /api/v1/orders/status`, `GET /api/v1/orders/{order_id}/status`, `GET /api/v1/orders/{order_id}/timeline` | Reader order reporting |
| `GET /api/v1/dishes/status`, `GET /api/v1/dishes/{dish_id}/ingredient-status` | Reader dish and step reporting |
| `GET /api/v1/recipes/status`, `GET /api/v1/recipes/{recipe_id}/status` | Reader recipe reporting |
| `/api/v1/recipes/`, `/api/v1/recipes/{recipe_id}` | Operator recipe definitions and configuration |
| `GET /api/v1/service-registry/ingredients/status`, `GET /api/v1/service-registry/ingredients` | Reader capability status and operator ingredient templates |
| `GET /api/v1/dishes/{dish_id}/ingredient-history`, `GET /api/v1/orders/{order_id}/execution-history` | Admin execution history |
| `GET /api/v1/dishes/{dish_id}/ingredients` | Legacy admin execution-history alias |
| `GET /api/v1/health/status` | Reader health reporting |

Automation clients submit to `POST /api/v1/recipes/{recipe_id}/runs` and poll
`GET /api/v1/recipes/{recipe_id}/runs/{order_id}`. See
[Direct recipe execution](../docs/DIRECT_RECIPE_EXECUTION.md) for signing,
recipe grants, input validation, and idempotency.

## Communications and observability activity

| Endpoint | Minimum human role | Response |
| --- | --- | --- |
| `GET /api/v1/communications/activity/status` | Reader | Communication ID, internal reference, channel, destination, lifecycle and remote state, and update time |
| `GET /api/v1/communications/activity` | Admin | The status fields plus ticket ID, provider reference ID, operation ID, writable and reopenable flags, and sanitized delivery error when available. Provider detail for direct recipe orders remains redacted. |
| `GET /api/v1/observability/activity/status` | Reader | Activity feed with communication status, destination summaries, and links to related incidents or suppressions |
| `GET /api/v1/observability/activity` | Reader | Compatibility activity feed. Communication metadata contains only the internal reference type and ID. |

Use the status endpoints for reader-facing clients. Both Communications
endpoints accept `status`, `channel`, `limit` (default 100, maximum 1,000),
and `offset` (default 0). Both observability feeds accept `type`,
`order_scope`, `order_type`, `exclude_plugin_health_checks`, `limit`
(default 50, maximum 250), and `offset` (default 0).

## Internal execution

Prep Chef reads the raw order queue and calls
`POST /api/v1/cook/orders/{order_id}`. Cook plans and creates the dish
ingredients and records dispatch receipts for Expediter Runner. The runner
claims the pending rows and calls
`POST /api/v1/expediter/execute/{dish_ingredient_id}` to run provider work.

Timer claims in-flight rows and reconciles the results. It polls via
`GET /api/v1/expediter/status/{service_type}/{service_exec_id}` and, if
supported, cancels via
`POST /api/v1/expediter/cancel/{service_type}/{service_exec_id}`. Timer
and the runner can ask Cook to advance the dish through
`POST /api/v1/cook/dishes/{dish_id}/advance`.

Dishwasher registers plugin capability templates through
`POST /api/v1/internal/service-registry/ingredients/bulk`.

## Environment and authentication

The API runtime uses `POUNDCAKE_DATABASE_URL` for application data and
`POUNDCAKE_AUTH_VERIFIER_DATABASE_URL` for internal HMAC verification.
See the [database guide](../docs/DATABASE.md) for startup jobs and database
principals and the [operator guide](../docs/OPERATOR.md) for Helm configuration
and secret wiring.

The public application paths include `/`, `/metrics`, `/livez`, `/readyz`, webhook
intake, and login, OIDC, and device-flow entrypoints. The versioned `/api/v1/live`,
`/api/v1/ready`, `/api/v1/health`, and `/api/v1/health/status` routes remain under
API authentication. Scoped internal routes require PoundCake HMAC-signed
requests from registered and enabled service identities.
